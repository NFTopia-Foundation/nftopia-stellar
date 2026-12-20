import { MigrationInterface, QueryRunner } from "typeorm";

export class AddCounterOfferSupport1797716653996 implements MigrationInterface {
    name = 'AddCounterOfferSupport1797716653996'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "offers" ADD "parentOfferId" uuid`);
        await queryRunner.query(`CREATE INDEX "IDX_ca237bae3ee742ce4d927c773a" ON "offers" ("parentOfferId") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_ca237bae3ee742ce4d927c773a"`);
        await queryRunner.query(`ALTER TABLE "offers" DROP COLUMN "parentOfferId"`);
    }

}
