import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddContentHashToContentFlags1797751000000 implements MigrationInterface {
  name = 'AddContentHashToContentFlags1797751000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "content_flags" ADD "content_hash" character varying(64)`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_content_flags_entity_content_hash" ON "content_flags" ("entity_type", "entity_id", "content_hash")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "IDX_content_flags_entity_content_hash"`,
    );
    await queryRunner.query(
      `ALTER TABLE "content_flags" DROP COLUMN "content_hash"`,
    );
  }
}
