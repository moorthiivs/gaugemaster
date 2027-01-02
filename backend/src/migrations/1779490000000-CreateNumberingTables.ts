import { MigrationInterface, QueryRunner } from 'typeorm';
import { NUMBERING_TABLES } from '../numbering/numbering.schema';

export class CreateNumberingTables1779490000000 implements MigrationInterface {
  name = 'CreateNumberingTables1779490000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const sql of NUMBERING_TABLES) await queryRunner.query(sql);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "issued_numbers"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "number_sequences"`);
  }
}
