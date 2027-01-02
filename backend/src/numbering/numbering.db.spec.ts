import { randomUUID } from 'crypto';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { NumberingService } from './numbering.service';
import { numberPlan } from './number-format';

/**
 * Runs against a real PostgreSQL, because only a real database can show that two people never get
 * the same number. Set TEST_DATABASE_URL to a local database; without it these tests are skipped.
 * Everything happens in a schema of its own, which is made again on every run.
 */
const url = process.env.TEST_DATABASE_URL;
const local = !!url && ['localhost', '127.0.0.1'].includes(new URL(url).hostname);
const describeDb = local ? describe : describe.skip;

describeDb('unique certificate and ULR numbers (real database)', () => {
  let db: DataSource;
  let service: NumberingService;
  let who: { companyId: string; userId: string };
  const year = new Date(Date.now() + 5.5 * 3600e3).getUTCFullYear();

  const next = (kind: 'cert' | 'ulr', fail = false) =>
    db.transaction(async (m) => {
      const number = await service.next(m, kind, who);
      if (fail) throw new Error('save failed');
      return number;
    });
  const configure = (config: any) =>
    db.query(
      `INSERT INTO settings (id, "userId", "companyId", "certificateConfig") VALUES (gen_random_uuid(), $1, $2, $3)`,
      [who.userId, who.companyId, config],
    );
  const addCalibration = (certificate: string, ulr: string | null = null, deleted = false) =>
    db.query(
      `INSERT INTO calibrations (id, "companyId", certificate_number, ulr_number, calibration_date, deleted_at)
       VALUES (gen_random_uuid(), $1, $2, $3, now(), CASE WHEN $4 THEN now() END)`,
      [who.companyId, certificate, ulr, deleted],
    );

  beforeAll(async () => {
    const setup = await new DataSource({ type: 'postgres', url }).initialize();
    await setup.query(`DROP SCHEMA IF EXISTS numbering_test CASCADE`);
    await setup.query(`CREATE SCHEMA numbering_test`);
    await setup.destroy();
    db = new DataSource({
      type: 'postgres', url, schema: 'numbering_test', synchronize: true, uuidExtension: 'pgcrypto',
      extra: { max: 30, options: '-c search_path=numbering_test,public' },
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await db.initialize();
    // these tests only need the number columns; links to other records are not the subject
    for (const { conname, tab } of await db.query(
      `SELECT conname, conrelid::regclass::text AS tab FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('settings'::regclass, 'calibrations'::regclass)`,
    )) await db.query(`ALTER TABLE ${tab} DROP CONSTRAINT "${conname}"`);
    for (const { column_name, table_name } of await db.query(
      `SELECT column_name, table_name FROM information_schema.columns
       WHERE table_schema = 'numbering_test' AND table_name IN ('settings', 'calibrations') AND is_nullable = 'NO' AND column_default IS NULL AND column_name NOT IN ('id')`,
    )) await db.query(`ALTER TABLE ${table_name} ALTER COLUMN "${column_name}" DROP NOT NULL`);
    service = new NumberingService(db);
    await service.onModuleInit();
  }, 60000);
  afterAll(() => db?.destroy());
  beforeEach(() => { who = { companyId: randomUUID(), userId: randomUUID() }; });

  it('50 people at the same time get 50 different numbers without gaps', async () => {
    const pairs = await Promise.all(Array.from({ length: 50 }, () =>
      db.transaction(async (m) => [await service.next(m, 'cert', who), await service.next(m, 'ulr', who)])));
    for (const i of [0, 1]) {
      const numbers = pairs.map((p) => p[i]).sort();
      expect(new Set(numbers).size).toBe(50);
      expect(numbers[49]).toMatch(/00050$/);
    }
  }, 30000);

  it('a failed save does not use up a number', async () => {
    expect(await next('cert')).toBe(`CAL/CERT/${year}/00001`);
    await expect(next('cert', true)).rejects.toThrow('save failed');
    expect(await next('cert')).toBe(`CAL/CERT/${year}/00002`);
  });

  it('starts after the highest number ever used, also when that record was deleted', async () => {
    await addCalibration('CAL/CERT/2026/00823');
    await addCalibration('CAL/CERT/2026/00830', null, true);
    expect(await next('cert')).toBe(`CAL/CERT/${year}/00831`);
  });

  it('continues after the counter of the old settings', async () => {
    await configure({ certNextSeq: 827, ulrNextSeq: 4 });
    expect(await next('cert')).toBe(`CAL/CERT/${year}/00828`);
    expect(await next('ulr')).toBe(`ULR/${year}/00005`);
  });

  it('never gives a number again after the record is deleted for good', async () => {
    const first = await next('cert');
    await addCalibration(first);
    await db.query(`DELETE FROM calibrations WHERE "companyId" = $1`, [who.companyId]);
    await expect(service.setLastNumber('cert', 0, who)).rejects.toThrow(/already used/i);
    expect(await next('cert')).not.toBe(first);
  });

  it('skips a number that is already in use', async () => {
    await next('cert');
    await addCalibration(`CAL/CERT/${year}/00002`);
    expect(await next('cert')).toBe(`CAL/CERT/${year}/00003`);
  });

  it('the admin can move the counter up, and back only as far as no number is used', async () => {
    await next('cert');
    await service.setLastNumber('cert', 1500, who);
    await service.setLastNumber('cert', 150, who); // corrects a typing mistake
    expect(await next('cert')).toBe(`CAL/CERT/${year}/00151`);
    await expect(service.setLastNumber('cert', 100, who)).rejects.toThrow(/already used/i);
    await expect(service.setLastNumber('cert', 1.5, who)).rejects.toThrow();
  });

  it('the preview shows the next number and does not use it', async () => {
    await configure({ certNextSeq: 9, ulrAccreditationNo: 'CC-1234' });
    const preview = await service.preview(who);
    expect(preview).toMatchObject({ nextCertNumber: `CAL/CERT/${year}/00010`, certLastNumber: 9, nextUlrNumber: `CC1234${String(year).slice(2)}00000001` });
    expect(await next('cert')).toBe(preview.nextCertNumber);
    expect(await next('ulr')).toBe(preview.nextUlrNumber);
    expect((await service.preview(who)).certLastNumber).toBe(10);
  });

  it('a monthly counter starts again with a different number', async () => {
    const config = { certResetFrequency: 'monthly' as const };
    await configure(config);
    const last = new Date(); last.setUTCDate(1); last.setUTCDate(-5);
    await db.query(`INSERT INTO number_sequences ("companyId", kind, "periodKey", "lastNumber") VALUES ($1, 'cert', $2, 40)`,
      [who.companyId, numberPlan(config, 'cert', last).periodKey]);
    expect(await next('cert')).toMatch(/\/\d{4}\/\d{2}\/00001$/);
  });

  it('two companies have their own counter', async () => {
    await next('cert');
    who = { companyId: randomUUID(), userId: who.userId };
    expect(await next('cert')).toMatch(/00001$/);
  });

  it('the database itself refuses a number that was issued before', async () => {
    const number = await next('ulr');
    await expect(db.query(`INSERT INTO issued_numbers ("companyId", kind, number) VALUES ($1, 'ulr', $2)`, [who.companyId, number]))
      .rejects.toThrow(/unique/i);
  });
});
