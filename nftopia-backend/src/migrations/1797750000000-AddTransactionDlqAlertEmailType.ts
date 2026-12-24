import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTransactionDlqAlertEmailType1797750000000 implements MigrationInterface {
  name = 'AddTransactionDlqAlertEmailType1797750000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."email_logs_type_enum" RENAME TO "email_logs_type_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."email_logs_type_enum" AS ENUM('verification', 'password_reset', 'password_changed', 'account_deletion_verification', 'bid_notification', 'auction_won', 'moderation_exhausted_alert', 'ai_platform_spend_alert', 'indexer_lag_alert', 'transaction_dlq_alert')`,
    );
    await queryRunner.query(
      `ALTER TABLE "email_logs" ALTER COLUMN "type" TYPE "public"."email_logs_type_enum" USING "type"::"text"::"public"."email_logs_type_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."email_logs_type_enum_old"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."email_logs_type_enum_old" AS ENUM('verification', 'password_reset', 'password_changed', 'account_deletion_verification', 'bid_notification', 'auction_won', 'moderation_exhausted_alert', 'ai_platform_spend_alert', 'indexer_lag_alert')`,
    );
    await queryRunner.query(
      `ALTER TABLE "email_logs" ALTER COLUMN "type" TYPE "public"."email_logs_type_enum_old" USING "type"::"text"::"public"."email_logs_type_enum_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."email_logs_type_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."email_logs_type_enum_old" RENAME TO "email_logs_type_enum"`,
    );
  }
}
