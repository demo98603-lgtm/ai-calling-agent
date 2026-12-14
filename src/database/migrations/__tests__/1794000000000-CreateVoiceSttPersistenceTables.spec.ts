import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import { DataSource, QueryRunner } from 'typeorm';
import { VoiceSttUsageCounter } from '../../../modules/voice-calling/entities/voice-stt-usage-counter.entity';
import { VoiceStreamNonce } from '../../../modules/voice-calling/entities/voice-stream-nonce.entity';
import { TwilioVoiceProvider } from '../../../modules/voice-calling/providers/twilio.provider';
import { SarvamSttService } from '../../../modules/voice-calling/services/sarvam-stt.service';
import {
  VOICE_STT_MIGRATION_NAME,
  VOICE_STT_USAGE_TABLE,
  VOICE_STREAM_NONCE_EXPIRES_INDEX,
  VOICE_STREAM_NONCE_TABLE,
  ensureOrValidateVoiceSttUsageCounters,
  ensureOrValidateVoiceStreamNonces,
} from '../../../modules/voice-calling/utils/voice-stt-schema';
import { CreateVoiceSttPersistenceTables1794000000000 } from '../1794000000000-CreateVoiceSttPersistenceTables';

describe('CreateVoiceSttPersistenceTables1794000000000 migration & schema parity', () => {
  const migration = new CreateVoiceSttPersistenceTables1794000000000();
  const envBackup = { ...process.env };
  let ds: DataSource;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [VoiceSttUsageCounter, VoiceStreamNonce],
    });
    await ds.initialize();
  });

  afterEach(async () => {
    process.env = { ...envBackup };
    if (ds?.isInitialized) await ds.destroy();
  });

  it('follows migration naming and ordering after CreateOneTravelaCrmTables1793000000000', () => {
    const files = readdirSync(join(__dirname, '..'))
      .filter(f => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .sort();
    const crmIdx = files.indexOf('1793000000000-CreateOneTravelaCrmTables.ts');
    const sttIdx = files.indexOf('1794000000000-CreateVoiceSttPersistenceTables.ts');
    expect(crmIdx).toBeGreaterThanOrEqual(0);
    expect(sttIdx).toBeGreaterThan(crmIdx);
    expect(migration.name).toBe(VOICE_STT_MIGRATION_NAME);
  });

  it('creates both tables with exact columns, PKs, defaults, index, and ZERO entity-vs-migration drift', async () => {
    const runner = ds.createQueryRunner();
    try {
      await migration.up(runner);
      // Idempotent retry on same schema
      await expect(migration.up(runner)).resolves.toBeUndefined();

      const usageCols = await ds.query<
        Array<{
          name: string;
          type: string;
          notnull: number;
          dflt_value: string | null;
          pk: number;
        }>
      >(`PRAGMA table_info("${VOICE_STT_USAGE_TABLE}")`);
      expect(usageCols.map(c => c.name)).toEqual([
        'scope',
        'usedSeconds',
        'activeLeasesJson',
        'totalSessionsStarted',
        'updatedAt',
      ]);
      expect(usageCols.find(c => c.name === 'scope')?.pk).toBe(1);
      expect(usageCols.find(c => c.name === 'usedSeconds')?.dflt_value).toBe('0');
      expect(usageCols.find(c => c.name === 'activeLeasesJson')?.dflt_value).toBe("'{}'");
      expect(usageCols.find(c => c.name === 'totalSessionsStarted')?.dflt_value).toBe('0');
      expect(usageCols.find(c => c.name === 'updatedAt')).toMatchObject({
        notnull: 1,
        dflt_value: 'CURRENT_TIMESTAMP',
      });

      const nonceCols = await ds.query<
        Array<{
          name: string;
          type: string;
          notnull: number;
          dflt_value: string | null;
          pk: number;
        }>
      >(`PRAGMA table_info("${VOICE_STREAM_NONCE_TABLE}")`);
      expect(nonceCols.map(c => c.name)).toEqual(['jti', 'callId', 'callSid', 'expiresAtMs', 'consumedAt']);
      expect(nonceCols.find(c => c.name === 'jti')?.pk).toBe(1);
      expect(nonceCols.find(c => c.name === 'callId')?.notnull).toBe(1);
      expect(nonceCols.find(c => c.name === 'callSid')?.notnull).toBe(1);
      expect(nonceCols.find(c => c.name === 'expiresAtMs')?.notnull).toBe(1);
      expect(nonceCols.find(c => c.name === 'consumedAt')).toMatchObject({
        notnull: 1,
        dflt_value: 'CURRENT_TIMESTAMP',
      });

      const indexes = await ds.query<Array<{ name: string }>>(`PRAGMA index_list("${VOICE_STREAM_NONCE_TABLE}")`);
      expect(indexes.map(i => i.name)).toContain(VOICE_STREAM_NONCE_EXPIRES_INDEX);

      // Zero entity-vs-migration drift via TypeORM SchemaBuilder
      const builder = ds.driver.createSchemaBuilder() as unknown as {
        log: () => Promise<{ upQueries: Array<{ query: string }> }>;
      };
      const { upQueries } = await builder.log();
      const nonBookkeeping = upQueries.map(q => q.query).filter(sql => !/typeorm_metadata/i.test(sql));
      expect(nonBookkeeping).toEqual([]);

      // Enforce PK uniqueness on jti and scope
      await ds.query(
        `INSERT INTO "${VOICE_STREAM_NONCE_TABLE}" ("jti", "callId", "callSid", "expiresAtMs") VALUES ('j-1', 'c1', 'CA1', 9999999999999)`,
      );
      await expect(
        ds.query(
          `INSERT INTO "${VOICE_STREAM_NONCE_TABLE}" ("jti", "callId", "callSid", "expiresAtMs") VALUES ('j-1', 'c2', 'CA2', 9999999999999)`,
        ),
      ).rejects.toThrow(/UNIQUE constraint failed/i);

      await ds.query(`INSERT INTO "${VOICE_STT_USAGE_TABLE}" ("scope") VALUES ('sarvam_stt_global')`);
      await expect(
        ds.query(`INSERT INTO "${VOICE_STT_USAGE_TABLE}" ("scope") VALUES ('sarvam_stt_global')`),
      ).rejects.toThrow(/UNIQUE constraint failed/i);

      // Verify expiresAtMs prune query uses index instead of full table scan
      const plan = await ds.query<Array<{ detail: string }>>(
        `EXPLAIN QUERY PLAN SELECT "jti" FROM "${VOICE_STREAM_NONCE_TABLE}" WHERE "expiresAtMs" <= ?`,
        [1000],
      );
      const detail = plan.map(p => p.detail).join(' ');
      expect(detail).toContain(VOICE_STREAM_NONCE_EXPIRES_INDEX);
      expect(detail).not.toContain('SCAN');
    } finally {
      await runner.release();
    }
  });

  it('works cleanly at runtime in NODE_ENV=production against migrated tables without running CREATE TABLE', async () => {
    const runner = ds.createQueryRunner();
    await migration.up(runner);
    await runner.release();

    process.env.NODE_ENV = 'production';
    process.env.VOICE_STT_PROVIDER = 'sarvam_saaras';
    process.env.SARVAM_STT_ENABLED = 'true';
    process.env.SARVAM_STT_API_KEY = 'stt-secret';
    process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '1';
    process.env.TWILIO_AUTH_TOKEN = 'twilio-secret';
    process.env.PUBLIC_BASE_URL = 'https://voice.example.test';

    const querySpy = jest.spyOn(ds, 'query');
    const stt = new SarvamSttService(ds);
    await stt.onModuleInit();
    expect(stt.getUsagePersistenceMode()).toBe('typeorm_sqlite');

    const resv = await stt.reserveAudioBudget('call-mig-1', 5, { strictExact: true });
    expect(resv.allowed).toBe(true);

    const twilio = new TwilioVoiceProvider(ds);
    const tok = twilio.createStreamToken('call-mig-1', 'CA-MIG-1');
    expect((await twilio.consumeStreamTokenAsync(tok, 'call-mig-1', 'CA-MIG-1')).valid).toBe(true);
    expect(await twilio.consumeStreamTokenAsync(tok, 'call-mig-1', 'CA-MIG-1')).toMatchObject({
      valid: false,
      reason: 'stream_token_replayed',
    });

    const ddlCalls = querySpy.mock.calls.filter(([sql]) => /CREATE TABLE|CREATE INDEX/i.test(String(sql)));
    expect(ddlCalls).toHaveLength(0);
  });

  it('adopts compatible pre-existing tables created by runtime DDL and adds missing nonce index', async () => {
    await ds.query(`
      CREATE TABLE "${VOICE_STT_USAGE_TABLE}" (
        "scope" TEXT PRIMARY KEY NOT NULL,
        "usedSeconds" REAL NOT NULL DEFAULT 0,
        "activeLeasesJson" TEXT NOT NULL DEFAULT '{}',
        "totalSessionsStarted" INTEGER NOT NULL DEFAULT 0,
        "updatedAt" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await ds.query(`
      CREATE TABLE "${VOICE_STREAM_NONCE_TABLE}" (
        "jti" TEXT PRIMARY KEY NOT NULL,
        "callId" TEXT NOT NULL,
        "callSid" TEXT NOT NULL,
        "expiresAtMs" INTEGER NOT NULL,
        "consumedAt" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    // Intentionally omit index before migration.up() to verify index backfill
    const runner = ds.createQueryRunner();
    await migration.up(runner);
    await runner.release();

    const indexes = await ds.query<Array<{ name: string }>>(`PRAGMA index_list("${VOICE_STREAM_NONCE_TABLE}")`);
    expect(indexes.map(i => i.name)).toContain(VOICE_STREAM_NONCE_EXPIRES_INDEX);
  });

  it('refuses incompatible pre-existing schemas rather than silently accepting them', async () => {
    // 1. Missing activeLeasesJson column in voice_stt_usage_counters
    await ds.query(`
      CREATE TABLE "${VOICE_STT_USAGE_TABLE}" (
        "scope" TEXT PRIMARY KEY NOT NULL,
        "usedSeconds" REAL NOT NULL DEFAULT 0,
        "totalSessionsStarted" INTEGER NOT NULL DEFAULT 0,
        "updatedAt" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const r1 = ds.createQueryRunner();
    await expect(migration.up(r1)).rejects.toThrow(/missing required column "activeLeasesJson"/i);
    await r1.release();

    // 2. Replace with compatible usage table, then create voice_stream_nonces with wrong PK / missing column
    await ds.query(`DROP TABLE "${VOICE_STT_USAGE_TABLE}"`);
    await ds.query(`
      CREATE TABLE "${VOICE_STREAM_NONCE_TABLE}" (
        "jti" TEXT NOT NULL,
        "callId" TEXT PRIMARY KEY NOT NULL,
        "callSid" TEXT NOT NULL,
        "expiresAtMs" BIGINT NOT NULL,
        "consumedAt" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const r2 = ds.createQueryRunner();
    await expect(migration.up(r2)).rejects.toThrow(/primary key/i);
    await r2.release();

    // 3. Existing index name pointing to wrong column must also be rejected
    await ds.query(`DROP TABLE "${VOICE_STREAM_NONCE_TABLE}"`);
    await ds.query(`
      CREATE TABLE "${VOICE_STREAM_NONCE_TABLE}" (
        "jti" TEXT PRIMARY KEY NOT NULL,
        "callId" TEXT NOT NULL,
        "callSid" TEXT NOT NULL,
        "expiresAtMs" BIGINT NOT NULL,
        "consumedAt" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await ds.query(`CREATE INDEX "${VOICE_STREAM_NONCE_EXPIRES_INDEX}" ON "${VOICE_STREAM_NONCE_TABLE}" ("callId")`);
    const r3 = ds.createQueryRunner();
    await expect(migration.up(r3)).rejects.toThrow(/Incompatible index/i);
    await r3.release();
  });

  it('drops ONLY the two STT tables in down() and preserves other Voice Calling & CRM tables', async () => {
    await ds.query(`CREATE TABLE "voice_calls" ("id" varchar(36) PRIMARY KEY NOT NULL, "status" varchar(30) NOT NULL)`);
    await ds.query(`CREATE TABLE "voice_agent_settings" ("id" varchar(36) PRIMARY KEY NOT NULL)`);
    await ds.query(`CREATE TABLE "crm_contacts" ("id" varchar(36) PRIMARY KEY NOT NULL, "name" varchar(150) NOT NULL)`);
    await ds.query(`INSERT INTO "voice_calls" ("id", "status") VALUES ('vc-1', 'completed')`);
    await ds.query(`INSERT INTO "crm_contacts" ("id", "name") VALUES ('c-1', 'Asha')`);

    const runner = ds.createQueryRunner();
    try {
      await migration.up(runner);
      await migration.down(runner);
      await expect(migration.down(runner)).resolves.toBeUndefined();

      const remaining = await ds.query<Array<{ name: string }>>(
        `SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`,
      );
      const names = remaining.map(r => r.name);
      expect(names).not.toContain(VOICE_STT_USAGE_TABLE);
      expect(names).not.toContain(VOICE_STREAM_NONCE_TABLE);
      expect(names).toContain('voice_calls');
      expect(names).toContain('voice_agent_settings');
      expect(names).toContain('crm_contacts');

      expect(await ds.query(`SELECT * FROM "voice_calls"`)).toEqual([{ id: 'vc-1', status: 'completed' }]);
      expect(await ds.query(`SELECT * FROM "crm_contacts"`)).toEqual([{ id: 'c-1', name: 'Asha' }]);
    } finally {
      await runner.release();
    }
  });

  it('generates unqualified PostgreSQL DDL matching entity types, rejects 32-bit expiresAtMs, and enforces schema in production', async () => {
    const executedSql: string[] = [];
    const pgRunner = {
      dataSource: { options: { type: 'postgres' } },
      query: jest.fn((sql: string) => {
        executedSql.push(sql);
        return Promise.resolve([]);
      }),
    } as unknown as QueryRunner;

    await migration.up(pgRunner);

    const createUsageSql = executedSql.find(s => s.includes(`CREATE TABLE IF NOT EXISTS "${VOICE_STT_USAGE_TABLE}"`));
    const createNonceSql = executedSql.find(s =>
      s.includes(`CREATE TABLE IF NOT EXISTS "${VOICE_STREAM_NONCE_TABLE}"`),
    );
    const createIdxSql = executedSql.find(s =>
      s.includes(`CREATE INDEX IF NOT EXISTS "${VOICE_STREAM_NONCE_EXPIRES_INDEX}"`),
    );

    expect(createUsageSql).toBeDefined();
    expect(createUsageSql).toContain('"scope" VARCHAR(64) PRIMARY KEY NOT NULL');
    expect(createUsageSql).toContain('"usedSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0');
    expect(createUsageSql).toContain('"activeLeasesJson" TEXT NOT NULL DEFAULT \'{}\'');
    expect(createUsageSql).toContain('"totalSessionsStarted" INTEGER NOT NULL DEFAULT 0');
    expect(createUsageSql).toContain('"updatedAt" TIMESTAMP NOT NULL DEFAULT NOW()');
    expect(createUsageSql).not.toContain('"public".');

    expect(createNonceSql).toBeDefined();
    expect(createNonceSql).toContain('"jti" VARCHAR(96) PRIMARY KEY NOT NULL');
    expect(createNonceSql).toContain('"callId" VARCHAR(64) NOT NULL');
    expect(createNonceSql).toContain('"callSid" VARCHAR(64) NOT NULL');
    expect(createNonceSql).toContain('"expiresAtMs" BIGINT NOT NULL');
    expect(createNonceSql).toContain('"consumedAt" TIMESTAMP NOT NULL DEFAULT NOW()');
    expect(createNonceSql).not.toContain('"public".');

    expect(createIdxSql).toBe(
      `CREATE INDEX IF NOT EXISTS "${VOICE_STREAM_NONCE_EXPIRES_INDEX}" ON "${VOICE_STREAM_NONCE_TABLE}" ("expiresAtMs")`,
    );

    // Inspection queries must scope to current_schema() so custom POSTGRES_SCHEMA / search_path works
    const colInspectQueries = executedSql.filter(s => /information_schema/i.test(s));
    expect(colInspectQueries.length).toBeGreaterThanOrEqual(2);
    expect(colInspectQueries.every(s => s.includes('current_schema()'))).toBe(true);

    // Reject 32-bit integer expiresAtMs on PostgreSQL
    const badPgRunner = {
      dataSource: { options: { type: 'postgres' } },
      query: jest.fn((sql: string, params: unknown[] = []) => {
        if (/information_schema.*columns/i.test(sql) && params[0] === VOICE_STT_USAGE_TABLE) {
          return Promise.resolve([]);
        }
        if (/information_schema.*columns/i.test(sql) && params[0] === VOICE_STREAM_NONCE_TABLE) {
          return Promise.resolve([
            {
              name: 'jti',
              dataType: 'character varying',
              charLength: 96,
              isNullable: 'NO',
              defaultExpr: null,
              isPrimary: true,
            },
            {
              name: 'callId',
              dataType: 'character varying',
              charLength: 64,
              isNullable: 'NO',
              defaultExpr: null,
              isPrimary: false,
            },
            {
              name: 'callSid',
              dataType: 'character varying',
              charLength: 64,
              isNullable: 'NO',
              defaultExpr: null,
              isPrimary: false,
            },
            {
              name: 'expiresAtMs',
              dataType: 'integer',
              charLength: null,
              isNullable: 'NO',
              defaultExpr: null,
              isPrimary: false,
            },
            {
              name: 'consumedAt',
              dataType: 'timestamp without time zone',
              charLength: null,
              isNullable: 'NO',
              defaultExpr: 'now()',
              isPrimary: false,
            },
          ]);
        }
        return Promise.resolve([]);
      }),
    } as unknown as QueryRunner;
    await expect(migration.up(badPgRunner)).rejects.toThrow(/64-bit bigint/i);

    // Runtime validation rejects missing table / missing index on PostgreSQL without running DDL
    const runtimeSql: string[] = [];
    const pgMissingIdxExecutor = {
      query: jest.fn((sql: string) => {
        runtimeSql.push(sql);
        if (/information_schema.*columns/i.test(sql)) {
          return Promise.resolve([
            {
              name: 'jti',
              dataType: 'character varying',
              charLength: 96,
              isNullable: 'NO',
              defaultExpr: null,
              isPrimary: true,
            },
            {
              name: 'callId',
              dataType: 'character varying',
              charLength: 64,
              isNullable: 'NO',
              defaultExpr: null,
              isPrimary: false,
            },
            {
              name: 'callSid',
              dataType: 'character varying',
              charLength: 64,
              isNullable: 'NO',
              defaultExpr: null,
              isPrimary: false,
            },
            {
              name: 'expiresAtMs',
              dataType: 'bigint',
              charLength: null,
              isNullable: 'NO',
              defaultExpr: null,
              isPrimary: false,
            },
            {
              name: 'consumedAt',
              dataType: 'timestamp without time zone',
              charLength: null,
              isNullable: 'NO',
              defaultExpr: 'now()',
              isPrimary: false,
            },
          ]);
        }
        return Promise.resolve([]);
      }),
    };
    await expect(ensureOrValidateVoiceStreamNonces(pgMissingIdxExecutor, true, { allowCreate: false })).rejects.toThrow(
      /Missing required index/i,
    );
    await expect(
      ensureOrValidateVoiceSttUsageCounters({ query: () => Promise.resolve([]) }, true, { allowCreate: false }),
    ).rejects.toThrow(/Missing required table/i);
    expect(runtimeSql.some(s => /CREATE TABLE|CREATE INDEX/i.test(s))).toBe(false);

    // down() drops ONLY the two tables + index unconditionally on PG
    const downSql: string[] = [];
    const pgDownRunner = {
      dataSource: { options: { type: 'postgres' } },
      query: jest.fn((sql: string) => {
        downSql.push(sql);
        return Promise.resolve([]);
      }),
    } as unknown as QueryRunner;
    await migration.down(pgDownRunner);
    expect(downSql).toEqual([
      `DROP INDEX IF EXISTS "${VOICE_STREAM_NONCE_EXPIRES_INDEX}"`,
      `DROP TABLE IF EXISTS "${VOICE_STREAM_NONCE_TABLE}"`,
      `DROP TABLE IF EXISTS "${VOICE_STT_USAGE_TABLE}"`,
    ]);
  });
});

// PostgreSQL live integration test (executes ONLY when DATABASE_TYPE=postgres in CI; skips locally)
const POSTGRES_ENABLED = process.env.DATABASE_TYPE === 'postgres';

(POSTGRES_ENABLED ? describe : describe.skip)(
  'CreateVoiceSttPersistenceTables1794000000000 (live Postgres schema)',
  () => {
    const schema = `voice_stt_p166_${randomUUID().replace(/-/g, '')}`;
    const baseOpts = {
      type: 'postgres' as const,
      host: process.env.DATABASE_HOST || 'localhost',
      port: Number(process.env.DATABASE_PORT || 5432),
      username: process.env.DATABASE_USERNAME || 'openwa',
      password: process.env.DATABASE_PASSWORD || 'openwa',
      database: process.env.DATABASE_NAME || 'openwa',
    };
    let admin: DataSource;
    let pgDs: DataSource;

    beforeEach(async () => {
      admin = await new DataSource(baseOpts).initialize();
      await admin.query(`CREATE SCHEMA "${schema}"`);
      pgDs = await new DataSource({
        ...baseOpts,
        schema,
        extra: { options: `-c search_path=${schema},public` },
      }).initialize();
    });

    afterEach(async () => {
      if (pgDs?.isInitialized) await pgDs.destroy();
      if (admin?.isInitialized) {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await admin.destroy();
      }
    });

    it('migrates cleanly into configured schema, validates at runtime, and drops cleanly in down()', async () => {
      const mig = new CreateVoiceSttPersistenceTables1794000000000();
      const runner = pgDs.createQueryRunner();
      try {
        await mig.up(runner);
        await expect(
          ensureOrValidateVoiceSttUsageCounters(pgDs, true, { allowCreate: false }),
        ).resolves.toBeUndefined();
        await expect(ensureOrValidateVoiceStreamNonces(pgDs, true, { allowCreate: false })).resolves.toBeUndefined();
        await mig.down(runner);
        expect(await runner.hasTable(VOICE_STT_USAGE_TABLE)).toBe(false);
        expect(await runner.hasTable(VOICE_STREAM_NONCE_TABLE)).toBe(false);
      } finally {
        await runner.release();
      }
    });
  },
);
