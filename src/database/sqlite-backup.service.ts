import { Injectable, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { createLogger } from '../common/services/logger.service';
import { tightenSqliteFilePermissions } from './sqlite-file-permissions';

const INITIAL_BACKUP_DELAY_MS = 2 * 60 * 1000;
const MAX_TIMER_MS = 2_147_483_647;
const DEFAULT_BACKUP_INTERVAL_HOURS = 24;
const DEFAULT_BACKUP_KEEP_COUNT = 2;
const BACKUP_SIZE_SAFETY_MULTIPLIER = 1.15;
const MIN_FREE_DISK_HEADROOM_BYTES = 32 * 1024 * 1024;

export interface SqliteBackupResult {
  success: boolean;
  backups: string[];
  skipped?: Array<{ database: string; reason: string }>;
  message?: string;
}

@Injectable()
export class SqliteBackupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = createLogger('SqliteBackup');
  private initialTimer?: NodeJS.Timeout;
  private backupTimer?: NodeJS.Timeout;
  private inFlightBackup?: Promise<SqliteBackupResult>;

  constructor(
    private readonly config: ConfigService,
    @Optional() @InjectDataSource('main') private readonly mainDataSource?: DataSource,
    @Optional() @InjectDataSource('data') private readonly dataDataSource?: DataSource,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.isBackupEnabled()) {
      this.logger.log('Automated SQLite backups disabled via SQLITE_BACKUP_ENABLED=false');
      return;
    }

    const intervalMs = this.getBackupIntervalMs();

    // Trigger first backup 2 minutes after boot to ensure clean startup
    this.initialTimer = setTimeout(() => {
      this.initialTimer = undefined;
      this.createBackupSafe().catch(err => {
        this.logger.warn(`Initial automated backup failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, INITIAL_BACKUP_DELAY_MS);
    this.initialTimer.unref?.();

    this.backupTimer = setInterval(() => {
      this.createBackupSafe().catch(err => {
        this.logger.warn(`Scheduled automated backup failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, intervalMs);
    this.backupTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = undefined;
    }
    if (this.backupTimer) {
      clearInterval(this.backupTimer);
      this.backupTimer = undefined;
    }
  }

  isBackupEnabled(): boolean {
    const raw = this.readRawConfigValue('SQLITE_BACKUP_ENABLED');
    return raw !== 'false';
  }

  /**
   * Perform an atomic, consistent VACUUM INTO snapshot of both main and data SQLite databases.
   */
  async createBackupSafe(options?: { force?: boolean }): Promise<SqliteBackupResult> {
    if (!options?.force && !this.isBackupEnabled()) {
      return {
        success: false,
        backups: [],
        message: 'SQLite backups are disabled (SQLITE_BACKUP_ENABLED=false)',
      };
    }

    if (this.inFlightBackup) {
      return this.inFlightBackup;
    }

    this.inFlightBackup = this.runBackupPass();
    try {
      return await this.inFlightBackup;
    } finally {
      this.inFlightBackup = undefined;
    }
  }

  private async runBackupPass(): Promise<SqliteBackupResult> {
    const backupPaths: string[] = [];
    const skipped: Array<{ database: string; reason: string }> = [];
    const keepCount = this.getBackupKeepCount();
    const prePruneKeepCount = Math.max(1, keepCount - 1);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    const sources = [
      { name: 'main', ds: this.mainDataSource, defaultPath: './data/main.sqlite' },
      { name: 'data', ds: this.dataDataSource, defaultPath: './data/openwa.sqlite' },
    ];

    for (const source of sources) {
      if (!source.ds || !source.ds.isInitialized) continue;
      const dbType = String(source.ds.options.type);
      if (dbType !== 'better-sqlite3' && dbType !== 'sqlite') continue;

      const dbFile = (source.ds.options as { database?: string }).database;
      if (!dbFile || dbFile === ':memory:') continue;

      const resolvedDbPath = path.resolve(dbFile);
      const dir = path.dirname(resolvedDbPath);
      const backupDir = path.join(dir, 'backups');
      const prefix = path.basename(dbFile, path.extname(dbFile));

      try {
        if (!fs.existsSync(backupDir)) {
          fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
        }
      } catch (err) {
        const reason = `failed to prepare backup directory: ${err instanceof Error ? err.message : String(err)}`;
        this.logger.error(`Failed to prepare backup directory for ${dbFile}: ${reason}`);
        skipped.push({ database: dbFile, reason });
        continue;
      }

      // Reclaim excess old snapshots before space checks and VACUUM INTO while retaining the latest snapshot.
      this.rotateOldBackups(backupDir, prefix, prePruneKeepCount);

      const { dbBytes, walBytes, requiredBytes } = this.estimateRequiredBackupBytes(resolvedDbPath);
      const availableBytes = this.getAvailableDiskBytes(backupDir);
      if (availableBytes !== null && availableBytes < requiredBytes) {
        const toMiB = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);
        const reason = `insufficient free disk space (available ${toMiB(availableBytes)} MiB < required ${toMiB(requiredBytes)} MiB; db ${toMiB(dbBytes)} MiB + wal ${toMiB(walBytes)} MiB)`;
        this.logger.warn(`Skipping SQLite backup for ${dbFile}: ${reason}`);
        skipped.push({ database: dbFile, reason });
        continue;
      }

      const backupFilename = `${prefix}_backup_${timestamp}.sqlite`;
      const targetPath = path.join(backupDir, backupFilename);

      try {
        // SQLite safe online backup via VACUUM INTO
        await source.ds.query(`VACUUM INTO '${targetPath.replace(/'/g, "''")}'`);
        tightenSqliteFilePermissions([targetPath], msg => this.logger.warn(msg));
        backupPaths.push(targetPath);
        this.logger.log(`Created automated SQLite backup: ${targetPath}`);

        // Enforce final retention limit after new snapshot succeeds
        this.rotateOldBackups(backupDir, prefix, keepCount);
      } catch (err) {
        this.logger.error(
          `Failed to create VACUUM INTO backup for ${dbFile}: ${err instanceof Error ? err.message : String(err)}`,
        );
        this.removePartialFile(targetPath);
      }
    }

    return {
      success: backupPaths.length > 0,
      backups: backupPaths,
      ...(skipped.length > 0 ? { skipped } : {}),
    };
  }

  private readRawConfigValue(key: string): string | undefined {
    const fromConfig = this.config?.get<string | number | boolean>(key);
    if (typeof fromConfig === 'string' || typeof fromConfig === 'number' || typeof fromConfig === 'boolean') {
      return String(fromConfig);
    }
    return process.env[key];
  }

  private getBackupKeepCount(): number {
    const raw = this.readRawConfigValue('SQLITE_BACKUP_KEEP_COUNT')?.trim();
    if (!raw) return DEFAULT_BACKUP_KEEP_COUNT;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : DEFAULT_BACKUP_KEEP_COUNT;
  }

  private getBackupIntervalMs(): number {
    const raw = this.readRawConfigValue('SQLITE_BACKUP_INTERVAL_HOURS')?.trim();
    const parsed = raw ? Number.parseInt(raw, 10) : DEFAULT_BACKUP_INTERVAL_HOURS;
    const hours = Number.isFinite(parsed) && parsed >= 1 ? parsed : DEFAULT_BACKUP_INTERVAL_HOURS;
    return Math.min(MAX_TIMER_MS, hours * 60 * 60 * 1000);
  }

  private estimateRequiredBackupBytes(resolvedDbPath: string): {
    dbBytes: number;
    walBytes: number;
    requiredBytes: number;
  } {
    let dbBytes = 0;
    let walBytes = 0;
    try {
      if (fs.existsSync(resolvedDbPath)) {
        dbBytes = fs.statSync(resolvedDbPath).size;
      }
    } catch {
      // ignore stat failure; minimum reserve headroom still applies
    }
    const walPath = `${resolvedDbPath}-wal`;
    try {
      if (fs.existsSync(walPath)) {
        walBytes = fs.statSync(walPath).size;
      }
    } catch {
      // ignore WAL stat failure
    }
    const requiredBytes =
      Math.ceil((dbBytes + walBytes) * BACKUP_SIZE_SAFETY_MULTIPLIER) + MIN_FREE_DISK_HEADROOM_BYTES;
    return { dbBytes, walBytes, requiredBytes };
  }

  private getAvailableDiskBytes(targetDir: string): number | null {
    if (typeof fs.statfsSync !== 'function') {
      return null;
    }
    try {
      const stat = fs.statfsSync(targetDir);
      const bavail = Number(stat.bavail);
      const bsize = Number(stat.bsize);
      if (!Number.isFinite(bavail) || !Number.isFinite(bsize) || bavail < 0 || bsize <= 0) {
        return null;
      }
      return bavail * bsize;
    } catch (err) {
      this.logger.warn(
        `Unable to check free disk space for ${targetDir}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private removePartialFile(filePath: string): void {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // ignore cleanup failure
    }
  }

  private rotateOldBackups(dir: string, prefix: string, keepCount: number): void {
    try {
      const files = fs
        .readdirSync(dir)
        .filter(f => f.startsWith(`${prefix}_backup_`) && f.endsWith('.sqlite'))
        .map(f => ({
          name: f,
          path: path.join(dir, f),
          time: fs.statSync(path.join(dir, f)).mtimeMs,
        }))
        .sort((a, b) => b.time - a.time);

      if (files.length > keepCount) {
        const toDelete = files.slice(keepCount);
        for (const file of toDelete) {
          try {
            fs.unlinkSync(file.path);
            this.logger.log(`Pruned old backup snapshot: ${file.name}`);
          } catch {
            // ignore cleanup failure
          }
        }
      }
    } catch {
      // ignore rotation listing error
    }
  }
}
