import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAiUsageCacheTokens1797741719370 implements MigrationInterface {
  name = 'AddAiUsageCacheTokens1797741719370';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ai_usage_records" ADD "cache_creation_input_tokens" integer NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_records" ADD "cache_read_input_tokens" integer NOT NULL DEFAULT '0'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ai_usage_records" DROP COLUMN "cache_read_input_tokens"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_usage_records" DROP COLUMN "cache_creation_input_tokens"`,
    );
  }
}
