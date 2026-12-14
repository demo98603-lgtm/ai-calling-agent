import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Additive, reversible migration adding `archivedAt` soft-archive timestamp
 * to `voice_calls` for historical call archive/restore without hard deletion.
 */
export class AddArchivedAtToVoiceCalls1796000000000 implements MigrationInterface {
  name = 'AddArchivedAtToVoiceCalls1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPostgres = queryRunner.dataSource.options.type === 'postgres';
    const tsType = isPostgres ? 'TIMESTAMP' : 'datetime';

    if (await queryRunner.hasTable('voice_calls')) {
      const hasCol = await queryRunner.hasColumn('voice_calls', 'archivedAt');
      if (!hasCol) {
        await queryRunner.query(`ALTER TABLE "voice_calls" ADD COLUMN "archivedAt" ${tsType} NULL`);
      }
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "IDX_voice_calls_archivedAt" ON "voice_calls" ("archivedAt")`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('voice_calls')) {
      await queryRunner.query(`DROP INDEX IF EXISTS "IDX_voice_calls_archivedAt"`);
      const hasCol = await queryRunner.hasColumn('voice_calls', 'archivedAt');
      if (hasCol) {
        await queryRunner.query(`ALTER TABLE "voice_calls" DROP COLUMN "archivedAt"`);
      }
    }
  }
}
