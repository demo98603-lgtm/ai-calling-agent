export const VOICE_STT_MIGRATION_NAME = 'CreateVoiceSttPersistenceTables1794000000000';
export const VOICE_STT_USAGE_TABLE = 'voice_stt_usage_counters';
export const VOICE_STREAM_NONCE_TABLE = 'voice_stream_nonces';
export const VOICE_STREAM_NONCE_EXPIRES_INDEX = 'IDX_voice_stream_nonces_expiresAtMs';

export interface SqlQueryExecutor {
  query(sql: string, parameters?: unknown[]): Promise<unknown>;
}

export interface InspectedColumn {
  name: string;
  dataType: string;
  charLength: number | null;
  isNullable: boolean;
  defaultExpr: string | null;
  isPrimary: boolean;
}

export interface InspectedIndex {
  name: string;
  columnNames: string[];
  isUnique: boolean;
}

export interface InspectedTableSchema {
  exists: boolean;
  columns: InspectedColumn[];
  indices: InspectedIndex[];
}

const ALLOWED_TABLES = new Set([VOICE_STT_USAGE_TABLE, VOICE_STREAM_NONCE_TABLE]);

function assertAllowedTableName(tableName: string): void {
  if (!ALLOWED_TABLES.has(tableName)) {
    throw new Error(`Unsupported table for Voice STT schema inspection: ${tableName}`);
  }
}

export function buildVoiceSttUsageCountersCreateTableSql(isPostgres: boolean): string {
  if (isPostgres) {
    return `
      CREATE TABLE IF NOT EXISTS "${VOICE_STT_USAGE_TABLE}" (
        "scope" VARCHAR(64) PRIMARY KEY NOT NULL,
        "usedSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "activeLeasesJson" TEXT NOT NULL DEFAULT '{}',
        "totalSessionsStarted" INTEGER NOT NULL DEFAULT 0,
        "updatedAt" TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `.trim();
  }
  return `
    CREATE TABLE IF NOT EXISTS "${VOICE_STT_USAGE_TABLE}" (
      "scope" varchar(64) PRIMARY KEY NOT NULL,
      "usedSeconds" float NOT NULL DEFAULT 0,
      "activeLeasesJson" text NOT NULL DEFAULT '{}',
      "totalSessionsStarted" integer NOT NULL DEFAULT 0,
      "updatedAt" text NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `.trim();
}

export function buildVoiceStreamNoncesCreateTableSql(isPostgres: boolean): string {
  if (isPostgres) {
    return `
      CREATE TABLE IF NOT EXISTS "${VOICE_STREAM_NONCE_TABLE}" (
        "jti" VARCHAR(96) PRIMARY KEY NOT NULL,
        "callId" VARCHAR(64) NOT NULL,
        "callSid" VARCHAR(64) NOT NULL,
        "expiresAtMs" BIGINT NOT NULL,
        "consumedAt" TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `.trim();
  }
  return `
    CREATE TABLE IF NOT EXISTS "${VOICE_STREAM_NONCE_TABLE}" (
      "jti" varchar(96) PRIMARY KEY NOT NULL,
      "callId" varchar(64) NOT NULL,
      "callSid" varchar(64) NOT NULL,
      "expiresAtMs" bigint NOT NULL,
      "consumedAt" text NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `.trim();
}

export function buildVoiceStreamNoncesIndexSql(): string {
  return `CREATE INDEX IF NOT EXISTS "${VOICE_STREAM_NONCE_EXPIRES_INDEX}" ON "${VOICE_STREAM_NONCE_TABLE}" ("expiresAtMs")`;
}

function asScalarText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function asNullableScalarText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = asScalarText(value);
  return text || typeof value === 'string' ? text : null;
}

function parseSqliteColumnType(rawType: string): { dataType: string; charLength: number | null } {
  const clean = asScalarText(rawType).trim().toLowerCase();
  const match = clean.match(/^([a-z\s]+?)\s*\(\s*(\d+)\s*\)$/);
  if (match) {
    return { dataType: match[1].trim(), charLength: Number(match[2]) };
  }
  return { dataType: clean, charLength: null };
}

export async function inspectVoiceSttTableSchema(
  executor: SqlQueryExecutor,
  isPostgres: boolean,
  tableName: string,
): Promise<InspectedTableSchema> {
  assertAllowedTableName(tableName);

  if (isPostgres) {
    const colRows = (await executor.query(
      `
      SELECT
        c.column_name AS "name",
        c.data_type AS "dataType",
        c.character_maximum_length AS "charLength",
        c.is_nullable AS "isNullable",
        c.column_default AS "defaultExpr",
        EXISTS (
          SELECT 1
          FROM "information_schema"."table_constraints" tc
          JOIN "information_schema"."key_column_usage" kcu
            ON tc.constraint_name = kcu.constraint_name
           AND tc.table_schema = kcu.table_schema
           AND tc.table_name = kcu.table_name
          WHERE tc.table_schema = current_schema()
            AND tc.table_name = c.table_name
            AND tc.constraint_type = 'PRIMARY KEY'
            AND kcu.column_name = c.column_name
        ) AS "isPrimary"
      FROM "information_schema"."columns" c
      WHERE c.table_schema = current_schema()
        AND c.table_name = $1
      ORDER BY c.ordinal_position
      `,
      [tableName],
    )) as Array<Record<string, unknown>> | undefined;

    if (!Array.isArray(colRows) || colRows.length === 0) {
      return { exists: false, columns: [], indices: [] };
    }

    const columns: InspectedColumn[] = colRows.map(row => ({
      name: asScalarText(row.name),
      dataType: asScalarText(row.dataType).trim().toLowerCase(),
      charLength: row.charLength === null || row.charLength === undefined ? null : Number(row.charLength),
      isNullable: asScalarText(row.isNullable).toUpperCase() === 'YES',
      defaultExpr: asNullableScalarText(row.defaultExpr),
      isPrimary: Boolean(row.isPrimary),
    }));

    const idxRows = (await executor.query(
      `
      SELECT
        i.relname AS "indexName",
        a.attname AS "columnName",
        ix.indisunique AS "isUnique"
      FROM pg_class t
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_index ix ON ix.indrelid = t.oid
      JOIN pg_class i ON i.oid = ix.indexrelid
      JOIN unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE n.nspname = current_schema()
        AND t.relname = $1
      ORDER BY i.relname, k.ord
      `,
      [tableName],
    )) as Array<Record<string, unknown>> | undefined;

    const indexMap = new Map<string, InspectedIndex>();
    if (Array.isArray(idxRows)) {
      for (const row of idxRows) {
        const indexName = asScalarText(row.indexName);
        const columnName = asScalarText(row.columnName);
        if (!indexName || !columnName) continue;
        const entry = indexMap.get(indexName) ?? {
          name: indexName,
          columnNames: [],
          isUnique: Boolean(row.isUnique),
        };
        entry.columnNames.push(columnName);
        indexMap.set(indexName, entry);
      }
    }

    return { exists: true, columns, indices: Array.from(indexMap.values()) };
  }

  // SQLite
  const colRows = (await executor.query(`PRAGMA table_info("${tableName}")`)) as
    Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(colRows) || colRows.length === 0) {
    return { exists: false, columns: [], indices: [] };
  }

  const columns: InspectedColumn[] = colRows.map(row => {
    const parsedType = parseSqliteColumnType(asScalarText(row.type));
    return {
      name: asScalarText(row.name),
      dataType: parsedType.dataType,
      charLength: parsedType.charLength,
      isNullable: Number(row.notnull ?? 0) === 0 && Number(row.pk ?? 0) === 0,
      defaultExpr: asNullableScalarText(row.dflt_value),
      isPrimary: Number(row.pk ?? 0) > 0,
    };
  });

  const idxListRows = (await executor.query(`PRAGMA index_list("${tableName}")`)) as
    Array<Record<string, unknown>> | undefined;
  const indices: InspectedIndex[] = [];
  if (Array.isArray(idxListRows)) {
    for (const idx of idxListRows) {
      const idxName = asScalarText(idx.name);
      if (!idxName) continue;
      const escapedIdxName = idxName.replace(/"/g, '""');
      const idxInfoRows = (await executor.query(`PRAGMA index_info("${escapedIdxName}")`)) as
        Array<Record<string, unknown>> | undefined;
      const columnNames = Array.isArray(idxInfoRows)
        ? [...idxInfoRows]
            .sort((a, b) => Number(a.seqno ?? 0) - Number(b.seqno ?? 0))
            .map(r => asScalarText(r.name))
            .filter(Boolean)
        : [];
      indices.push({
        name: idxName,
        columnNames,
        isUnique: Number(idx.unique ?? 0) !== 0,
      });
    }
  }

  return { exists: true, columns, indices };
}

function getColumnMap(inspected: InspectedTableSchema): Map<string, InspectedColumn> {
  return new Map(inspected.columns.map(c => [c.name, c]));
}

function assertStringColumn(
  table: string,
  col: InspectedColumn | undefined,
  colName: string,
  isPostgres: boolean,
  minLength: number,
): void {
  if (!col) {
    throw new Error(`Incompatible "${table}" schema: missing required column "${colName}"`);
  }
  const allowed = new Set(['varchar', 'character varying', 'text']);
  if (!allowed.has(col.dataType)) {
    throw new Error(
      `Incompatible "${table}"."${colName}" column type "${col.dataType}" (expected string/varchar/text)`,
    );
  }
  if (
    isPostgres &&
    (col.dataType === 'varchar' || col.dataType === 'character varying') &&
    col.charLength !== null &&
    col.charLength < minLength
  ) {
    throw new Error(`Incompatible "${table}"."${colName}" length ${col.charLength} (expected >= ${minLength})`);
  }
  if (col.isNullable) {
    throw new Error(`Incompatible "${table}"."${colName}": column must be NOT NULL`);
  }
}

function assertTimestampDefaultOrNullable(table: string, col: InspectedColumn | undefined, colName: string): void {
  if (!col) {
    throw new Error(`Incompatible "${table}" schema: missing required column "${colName}"`);
  }
  const allowed = new Set([
    'timestamp',
    'timestamp without time zone',
    'timestamp with time zone',
    'timestamptz',
    'text',
    'datetime',
  ]);
  if (!allowed.has(col.dataType)) {
    throw new Error(
      `Incompatible "${table}"."${colName}" column type "${col.dataType}" (expected timestamp/text/datetime)`,
    );
  }
  if (!col.isNullable && !col.defaultExpr) {
    throw new Error(`Incompatible "${table}"."${colName}": NOT NULL column requires a DEFAULT expression`);
  }
}

export function validateVoiceSttUsageCountersSchema(inspected: InspectedTableSchema, isPostgres: boolean): void {
  if (!inspected.exists) {
    throw new Error(`Missing required table "${VOICE_STT_USAGE_TABLE}" (apply migration ${VOICE_STT_MIGRATION_NAME})`);
  }

  const cols = getColumnMap(inspected);
  const pkCols = inspected.columns.filter(c => c.isPrimary).map(c => c.name);
  if (pkCols.length !== 1 || pkCols[0] !== 'scope') {
    throw new Error(`Incompatible "${VOICE_STT_USAGE_TABLE}" primary key [${pkCols.join(', ')}] (expected ["scope"])`);
  }

  assertStringColumn(VOICE_STT_USAGE_TABLE, cols.get('scope'), 'scope', isPostgres, 64);

  const usedCol = cols.get('usedSeconds');
  if (!usedCol) {
    throw new Error(`Incompatible "${VOICE_STT_USAGE_TABLE}" schema: missing column "usedSeconds"`);
  }
  const floatTypes = isPostgres
    ? new Set(['double precision', 'float8', 'real', 'float', 'numeric', 'decimal'])
    : new Set(['float', 'real', 'double', 'double precision', 'numeric']);
  if (!floatTypes.has(usedCol.dataType)) {
    throw new Error(
      `Incompatible "${VOICE_STT_USAGE_TABLE}"."usedSeconds" type "${usedCol.dataType}" (expected floating-point numeric)`,
    );
  }
  if (usedCol.isNullable) {
    throw new Error(`Incompatible "${VOICE_STT_USAGE_TABLE}"."usedSeconds": must be NOT NULL`);
  }

  assertStringColumn(VOICE_STT_USAGE_TABLE, cols.get('activeLeasesJson'), 'activeLeasesJson', isPostgres, 0);

  const sessionsCol = cols.get('totalSessionsStarted');
  if (!sessionsCol) {
    throw new Error(`Incompatible "${VOICE_STT_USAGE_TABLE}" schema: missing column "totalSessionsStarted"`);
  }
  const intTypes = new Set(['integer', 'int4', 'int', 'bigint', 'int8', 'smallint', 'int2']);
  if (!intTypes.has(sessionsCol.dataType)) {
    throw new Error(
      `Incompatible "${VOICE_STT_USAGE_TABLE}"."totalSessionsStarted" type "${sessionsCol.dataType}" (expected integer)`,
    );
  }
  if (sessionsCol.isNullable) {
    throw new Error(`Incompatible "${VOICE_STT_USAGE_TABLE}"."totalSessionsStarted": must be NOT NULL`);
  }

  assertTimestampDefaultOrNullable(VOICE_STT_USAGE_TABLE, cols.get('updatedAt'), 'updatedAt');
}

export function validateVoiceStreamNoncesSchema(
  inspected: InspectedTableSchema,
  isPostgres: boolean,
  options: { requireIndex?: boolean } = {},
): void {
  if (!inspected.exists) {
    throw new Error(
      `Missing required table "${VOICE_STREAM_NONCE_TABLE}" (apply migration ${VOICE_STT_MIGRATION_NAME})`,
    );
  }

  const cols = getColumnMap(inspected);
  const pkCols = inspected.columns.filter(c => c.isPrimary).map(c => c.name);
  if (pkCols.length !== 1 || pkCols[0] !== 'jti') {
    throw new Error(`Incompatible "${VOICE_STREAM_NONCE_TABLE}" primary key [${pkCols.join(', ')}] (expected ["jti"])`);
  }

  assertStringColumn(VOICE_STREAM_NONCE_TABLE, cols.get('jti'), 'jti', isPostgres, 96);
  assertStringColumn(VOICE_STREAM_NONCE_TABLE, cols.get('callId'), 'callId', isPostgres, 64);
  assertStringColumn(VOICE_STREAM_NONCE_TABLE, cols.get('callSid'), 'callSid', isPostgres, 64);

  const expCol = cols.get('expiresAtMs');
  if (!expCol) {
    throw new Error(`Incompatible "${VOICE_STREAM_NONCE_TABLE}" schema: missing column "expiresAtMs"`);
  }
  const allowedExpTypes = isPostgres ? new Set(['bigint', 'int8']) : new Set(['bigint', 'integer', 'int', 'int8']);
  if (!allowedExpTypes.has(expCol.dataType)) {
    throw new Error(
      `Incompatible "${VOICE_STREAM_NONCE_TABLE}"."expiresAtMs" type "${expCol.dataType}" (expected 64-bit bigint)`,
    );
  }
  if (expCol.isNullable) {
    throw new Error(`Incompatible "${VOICE_STREAM_NONCE_TABLE}"."expiresAtMs": must be NOT NULL`);
  }

  assertTimestampDefaultOrNullable(VOICE_STREAM_NONCE_TABLE, cols.get('consumedAt'), 'consumedAt');

  const namedIndex = inspected.indices.find(i => i.name === VOICE_STREAM_NONCE_EXPIRES_INDEX);
  if (namedIndex && (namedIndex.columnNames.length !== 1 || namedIndex.columnNames[0] !== 'expiresAtMs')) {
    throw new Error(
      `Incompatible index "${VOICE_STREAM_NONCE_EXPIRES_INDEX}" on "${VOICE_STREAM_NONCE_TABLE}" columns [${namedIndex.columnNames.join(', ')}] (expected ["expiresAtMs"])`,
    );
  }

  if (options.requireIndex) {
    const hasExpiresIndex = inspected.indices.some(
      i => i.columnNames.length >= 1 && i.columnNames[0] === 'expiresAtMs',
    );
    if (!hasExpiresIndex) {
      throw new Error(
        `Missing required index "${VOICE_STREAM_NONCE_EXPIRES_INDEX}" on "${VOICE_STREAM_NONCE_TABLE}"("expiresAtMs") (apply migration ${VOICE_STT_MIGRATION_NAME})`,
      );
    }
  }
}

export async function ensureOrValidateVoiceSttUsageCounters(
  executor: SqlQueryExecutor,
  isPostgres: boolean,
  options: { allowCreate: boolean; seedScope?: string },
): Promise<void> {
  const inspected = await inspectVoiceSttTableSchema(executor, isPostgres, VOICE_STT_USAGE_TABLE);
  if (inspected.exists) {
    validateVoiceSttUsageCountersSchema(inspected, isPostgres);
    return;
  }
  if (!options.allowCreate) {
    throw new Error(
      `Missing required table "${VOICE_STT_USAGE_TABLE}" (run migration ${VOICE_STT_MIGRATION_NAME}; runtime DDL is disabled)`,
    );
  }

  await executor.query(buildVoiceSttUsageCountersCreateTableSql(isPostgres));
  if (options.seedScope) {
    if (isPostgres) {
      await executor.query(
        `INSERT INTO "${VOICE_STT_USAGE_TABLE}" ("scope", "usedSeconds", "activeLeasesJson", "totalSessionsStarted") VALUES ($1, 0, $2, 0) ON CONFLICT ("scope") DO NOTHING`,
        [options.seedScope, '{}'],
      );
    } else {
      await executor.query(
        `INSERT OR IGNORE INTO "${VOICE_STT_USAGE_TABLE}" ("scope", "usedSeconds", "activeLeasesJson", "totalSessionsStarted") VALUES (?, 0, ?, 0)`,
        [options.seedScope, '{}'],
      );
    }
  }
}

export async function ensureOrValidateVoiceStreamNonces(
  executor: SqlQueryExecutor,
  isPostgres: boolean,
  options: { allowCreate: boolean },
): Promise<void> {
  const inspected = await inspectVoiceSttTableSchema(executor, isPostgres, VOICE_STREAM_NONCE_TABLE);
  if (inspected.exists) {
    validateVoiceStreamNoncesSchema(inspected, isPostgres, {
      requireIndex: !options.allowCreate,
    });
    if (options.allowCreate) {
      await executor.query(buildVoiceStreamNoncesIndexSql());
    }
    return;
  }
  if (!options.allowCreate) {
    throw new Error(
      `Missing required table "${VOICE_STREAM_NONCE_TABLE}" (run migration ${VOICE_STT_MIGRATION_NAME}; runtime DDL is disabled)`,
    );
  }

  await executor.query(buildVoiceStreamNoncesCreateTableSql(isPostgres));
  await executor.query(buildVoiceStreamNoncesIndexSql());
}
