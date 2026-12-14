jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs');
  return {
    ...actual,
    statfsSync: jest.fn(actual.statfsSync),
  };
});

import * as fs from 'fs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { SqliteBackupService } from './sqlite-backup.service';

describe('SqliteBackupService', () => {
  let rootDir: string;
  let mainDbPath: string;
  let dataDbPath: string;
  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = ['SQLITE_BACKUP_ENABLED', 'SQLITE_BACKUP_INTERVAL_HOURS', 'SQLITE_BACKUP_KEEP_COUNT'] as const;

  const mockConfig = (values: Record<string, unknown> = {}): ConfigService =>
    ({
      get: jest.fn((key: string) => values[key]),
    }) as unknown as ConfigService;

  const createMockDataSource = (dbPath: string, queryImpl?: jest.Mock): DataSource =>
    ({
      isInitialized: true,
      options: { type: 'better-sqlite3', database: dbPath },
      query: queryImpl ?? jest.fn(),
    }) as unknown as DataSource;

  const extractTargetPath = (sql: string): string => {
    const match = /^VACUUM INTO '(.*)'$/.exec(sql);
    if (!match) throw new Error(`Unexpected SQL: ${sql}`);
    return match[1].replace(/''/g, "'");
  };

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    rootDir = mkdtempSync(join(tmpdir(), 'owa-sqlite-backup-'));
    mainDbPath = join(rootDir, 'main.sqlite');
    dataDbPath = join(rootDir, 'openwa.sqlite');
    writeFileSync(mainDbPath, Buffer.alloc(1024));
    writeFileSync(dataDbPath, Buffer.alloc(4096));
    (fs.statfsSync as jest.Mock).mockReset();
    (fs.statfsSync as jest.Mock).mockReturnValue({
      bavail: 1024 * 1024,
      bsize: 4096, // 4 GiB available
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(rootDir, { recursive: true, force: true });
  });

  it('skips scheduling and backup execution when SQLITE_BACKUP_ENABLED=false', async () => {
    jest.useFakeTimers();
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const query = jest.fn();
    const service = new SqliteBackupService(
      mockConfig({ SQLITE_BACKUP_ENABLED: 'false' }),
      createMockDataSource(mainDbPath, query),
      createMockDataSource(dataDbPath, query),
    );

    service.onApplicationBootstrap();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();

    const result = await service.createBackupSafe();
    expect(result.success).toBe(false);
    expect(result.backups).toEqual([]);
    expect(result.message).toContain('SQLITE_BACKUP_ENABLED=false');
    expect(query).not.toHaveBeenCalled();
  });

  it('skips VACUUM INTO without error when free disk space is below required DB+WAL reserve', async () => {
    // 20 MiB free vs 32 MiB minimum reserve + DB + WAL
    writeFileSync(`${dataDbPath}-wal`, Buffer.alloc(10 * 1024 * 1024));
    (fs.statfsSync as jest.Mock).mockReturnValue({
      bavail: 5120,
      bsize: 4096, // 20 MiB
    });

    const query = jest.fn();
    const service = new SqliteBackupService(
      mockConfig(),
      createMockDataSource(mainDbPath, query),
      createMockDataSource(dataDbPath, query),
    );

    const result = await service.createBackupSafe();

    expect(query).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.backups).toEqual([]);
    expect(result.skipped).toHaveLength(2);
    expect(result.skipped?.[1]?.reason).toContain('insufficient free disk space');
  });

  it('prunes excess old snapshots before running disk checks while preserving the latest prior snapshot', async () => {
    const backupDir = join(rootDir, 'backups');
    mkdirSync(backupDir, { recursive: true });
    const oldFiles = [
      'openwa_backup_2026-12-10T01-00-00-000Z.sqlite',
      'openwa_backup_2026-12-11T01-00-00-000Z.sqlite',
      'openwa_backup_2026-12-12T01-00-00-000Z.sqlite',
      'openwa_backup_2026-12-13T01-00-00-000Z.sqlite',
    ];
    oldFiles.forEach((file, index) => {
      const fullPath = join(backupDir, file);
      writeFileSync(fullPath, 'old-snapshot');
      const mtime = new Date(1_700_000_000_000 + index * 60_000);
      utimesSync(fullPath, mtime, mtime);
    });

    // Simulate insufficient disk space so VACUUM INTO does not run
    (fs.statfsSync as jest.Mock).mockReturnValue({ bavail: 1024, bsize: 4096 });
    const query = jest.fn();
    const service = new SqliteBackupService(
      mockConfig({ SQLITE_BACKUP_KEEP_COUNT: '2' }),
      undefined,
      createMockDataSource(dataDbPath, query),
    );

    const result = await service.createBackupSafe();
    expect(query).not.toHaveBeenCalled();
    expect(result.success).toBe(false);

    // Pre-backup pruning (keepCount - 1 = 1) deletes the 3 oldest snapshots and keeps only the newest prior one
    const remaining = readdirSync(backupDir);
    expect(remaining).toEqual(['openwa_backup_2026-12-13T01-00-00-000Z.sqlite']);
  });

  it('creates backups when disk space is sufficient and enforces SQLITE_BACKUP_KEEP_COUNT', async () => {
    const backupDir = join(rootDir, 'backups');
    mkdirSync(backupDir, { recursive: true });
    const olderBackup = join(backupDir, 'openwa_backup_2026-12-12T01-00-00-000Z.sqlite');
    const newerBackup = join(backupDir, 'openwa_backup_2026-12-13T01-00-00-000Z.sqlite');
    writeFileSync(olderBackup, 'older');
    writeFileSync(newerBackup, 'newer');
    utimesSync(olderBackup, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    utimesSync(newerBackup, new Date(1_700_000_060_000), new Date(1_700_000_060_000));

    const query = jest.fn((sql: string) => {
      const target = extractTargetPath(sql);
      writeFileSync(target, 'vacuum-snapshot');
      return Promise.resolve();
    });

    const service = new SqliteBackupService(
      mockConfig({ SQLITE_BACKUP_KEEP_COUNT: '2' }),
      undefined,
      createMockDataSource(dataDbPath, query),
    );

    const result = await service.createBackupSafe();
    expect(result.success).toBe(true);
    expect(result.backups).toHaveLength(1);
    expect(existsSync(result.backups[0])).toBe(true);

    const remaining = readdirSync(backupDir).filter(f => f.startsWith('openwa_backup_'));
    expect(remaining).toHaveLength(2);
    expect(existsSync(olderBackup)).toBe(false);
    expect(existsSync(newerBackup)).toBe(true);
  });

  it('removes partial backup files if VACUUM INTO throws', async () => {
    let attemptedTarget = '';
    const query = jest.fn((sql: string) => {
      attemptedTarget = extractTargetPath(sql);
      writeFileSync(attemptedTarget, 'partial');
      return Promise.reject(new Error('SqliteError: database or disk is full'));
    });

    const service = new SqliteBackupService(mockConfig(), undefined, createMockDataSource(dataDbPath, query));
    const result = await service.createBackupSafe();

    expect(result.success).toBe(false);
    expect(result.backups).toEqual([]);
    expect(attemptedTarget).not.toBe('');
    expect(existsSync(attemptedTarget)).toBe(false);
  });

  it('clears timers cleanly on module destroy', () => {
    jest.useFakeTimers();
    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');

    const service = new SqliteBackupService(mockConfig({ SQLITE_BACKUP_INTERVAL_HOURS: '12' }));
    service.onApplicationBootstrap();
    service.onModuleDestroy();

    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  });
});
