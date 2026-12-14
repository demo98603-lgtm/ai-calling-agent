import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  VOICE_STT_MIGRATION_NAME,
  VOICE_STT_USAGE_TABLE,
  VOICE_STREAM_NONCE_EXPIRES_INDEX,
  VOICE_STREAM_NONCE_TABLE,
  buildVoiceSttUsageCountersCreateTableSql,
  buildVoiceStreamNoncesCreateTableSql,
  buildVoiceStreamNoncesIndexSql,
  inspectVoiceSttTableSchema,
  validateVoiceSttUsageCountersSchema,
  validateVoiceStreamNoncesSchema,
} from '../../modules/voice-calling/utils/voice-stt-schema';

/**
 * Creates the Voice Calling STT persistence tables:
 * 1. `voice_stt_usage_counters` (atomic Sarvam STT minute quota reservations & leases)
 * 2. `voice_stream_nonces` (shared multi-replica Twilio Media Stream token replay guard)
 *
 * Unqualified double-quoted table/index names follow the repository's `search_path` /
 * `POSTGRES_SCHEMA` convention. Existing compatible tables created earlier are validated rather
 * than recreated; incompatible pre-existing schemas fail explicitly.
 */
export class CreateVoiceSttPersistenceTables1794000000000 implements MigrationInterface {
  name = VOICE_STT_MIGRATION_NAME;

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPostgres = queryRunner.dataSource.options.type === 'postgres';

    const usageSchema = await inspectVoiceSttTableSchema(queryRunner, isPostgres, VOICE_STT_USAGE_TABLE);
    if (usageSchema.exists) {
      validateVoiceSttUsageCountersSchema(usageSchema, isPostgres);
    } else {
      await queryRunner.query(buildVoiceSttUsageCountersCreateTableSql(isPostgres));
    }

    const nonceSchema = await inspectVoiceSttTableSchema(queryRunner, isPostgres, VOICE_STREAM_NONCE_TABLE);
    if (nonceSchema.exists) {
      validateVoiceStreamNoncesSchema(nonceSchema, isPostgres, { requireIndex: false });
      await queryRunner.query(buildVoiceStreamNoncesIndexSql());
    } else {
      await queryRunner.query(buildVoiceStreamNoncesCreateTableSql(isPostgres));
      await queryRunner.query(buildVoiceStreamNoncesIndexSql());
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "${VOICE_STREAM_NONCE_EXPIRES_INDEX}"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "${VOICE_STREAM_NONCE_TABLE}"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "${VOICE_STT_USAGE_TABLE}"`);
  }
}
