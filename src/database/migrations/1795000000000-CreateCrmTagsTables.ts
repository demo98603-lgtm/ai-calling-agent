import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Additive, reversible migration creating normalized CRM Tag tables:
 * - `crm_tags`
 * - `crm_contact_tags`
 * - `voice_call_tags`
 * - `voice_campaign_tags`
 *
 * Compatible with both SQLite and PostgreSQL (respecting `search_path` / `POSTGRES_SCHEMA`).
 */
export class CreateCrmTagsTables1795000000000 implements MigrationInterface {
  name = 'CreateCrmTagsTables1795000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPostgres = queryRunner.dataSource.options.type === 'postgres';
    const tsType = isPostgres ? 'TIMESTAMP' : 'datetime';
    const tsDefault = isPostgres ? 'CURRENT_TIMESTAMP' : 'CURRENT_TIMESTAMP';

    if (!(await queryRunner.hasTable('crm_tags'))) {
      await queryRunner.query(`
        CREATE TABLE "crm_tags" (
          "id" varchar(36) PRIMARY KEY NOT NULL,
          "name" varchar(64) NOT NULL,
          "slug" varchar(64) NOT NULL,
          "color" varchar(16) NOT NULL DEFAULT '#2563eb',
          "createdAt" ${tsType} DEFAULT ${tsDefault},
          "updatedAt" ${tsType} DEFAULT ${tsDefault}
        )
      `);
    }
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_crm_tags_slug" ON "crm_tags" ("slug")`);

    if (!(await queryRunner.hasTable('crm_contact_tags'))) {
      await queryRunner.query(`
        CREATE TABLE "crm_contact_tags" (
          "id" varchar(36) PRIMARY KEY NOT NULL,
          "tagId" varchar(36) NOT NULL,
          "contactId" varchar(36) NOT NULL,
          "createdAt" ${tsType} DEFAULT ${tsDefault},
          CONSTRAINT "FK_crm_contact_tags_tag" FOREIGN KEY ("tagId") REFERENCES "crm_tags" ("id") ON DELETE CASCADE,
          CONSTRAINT "FK_crm_contact_tags_contact" FOREIGN KEY ("contactId") REFERENCES "crm_contacts" ("id") ON DELETE CASCADE
        )
      `);
    }
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_crm_contact_tags_tag_contact" ON "crm_contact_tags" ("tagId", "contactId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_crm_contact_tags_contactId" ON "crm_contact_tags" ("contactId")`,
    );
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_crm_contact_tags_tagId" ON "crm_contact_tags" ("tagId")`);

    if (!(await queryRunner.hasTable('voice_call_tags'))) {
      await queryRunner.query(`
        CREATE TABLE "voice_call_tags" (
          "id" varchar(36) PRIMARY KEY NOT NULL,
          "tagId" varchar(36) NOT NULL,
          "callId" varchar(36) NOT NULL,
          "createdAt" ${tsType} DEFAULT ${tsDefault},
          CONSTRAINT "FK_voice_call_tags_tag" FOREIGN KEY ("tagId") REFERENCES "crm_tags" ("id") ON DELETE CASCADE,
          CONSTRAINT "FK_voice_call_tags_call" FOREIGN KEY ("callId") REFERENCES "voice_calls" ("id") ON DELETE CASCADE
        )
      `);
    }
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_voice_call_tags_tag_call" ON "voice_call_tags" ("tagId", "callId")`,
    );
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_voice_call_tags_callId" ON "voice_call_tags" ("callId")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_voice_call_tags_tagId" ON "voice_call_tags" ("tagId")`);

    if (!(await queryRunner.hasTable('voice_campaign_tags'))) {
      await queryRunner.query(`
        CREATE TABLE "voice_campaign_tags" (
          "id" varchar(36) PRIMARY KEY NOT NULL,
          "tagId" varchar(36) NOT NULL,
          "campaignId" varchar(36) NOT NULL,
          "createdAt" ${tsType} DEFAULT ${tsDefault},
          CONSTRAINT "FK_voice_campaign_tags_tag" FOREIGN KEY ("tagId") REFERENCES "crm_tags" ("id") ON DELETE CASCADE,
          CONSTRAINT "FK_voice_campaign_tags_campaign" FOREIGN KEY ("campaignId") REFERENCES "voice_campaigns" ("id") ON DELETE CASCADE
        )
      `);
    }
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_voice_campaign_tags_tag_campaign" ON "voice_campaign_tags" ("tagId", "campaignId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_voice_campaign_tags_campaignId" ON "voice_campaign_tags" ("campaignId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_voice_campaign_tags_tagId" ON "voice_campaign_tags" ("tagId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "voice_campaign_tags"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "voice_call_tags"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "crm_contact_tags"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "crm_tags"`);
  }
}
