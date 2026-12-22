import { MigrationInterface, QueryRunner } from "typeorm";

export class AddShowStandardReferenceToTemplates1779480000000 implements MigrationInterface {
    name = 'AddShowStandardReferenceToTemplates1779480000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "calibration_templates"
            ADD COLUMN IF NOT EXISTS "show_standard_reference" boolean DEFAULT NULL;
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE "calibration_templates"
            DROP COLUMN IF EXISTS "show_standard_reference";
        `);
    }
}
