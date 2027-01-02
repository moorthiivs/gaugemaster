import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { buildNumber, legacyCounter, NumberConfig, NumberKind, NumberPlan, numberPlan, sequenceOf } from './number-format';
import { NUMBERING_TABLES } from './numbering.schema';

export interface NumberOwner {
  companyId?: string;
  userId?: string;
}

const COLUMN: Record<NumberKind, string> = { cert: 'certificate_number', ulr: 'ulr_number' };

/** Gives out certificate and ULR numbers. A number is given out once per company and never again. */
@Injectable()
export class NumberingService implements OnModuleInit {
  constructor(private readonly dataSource: DataSource) {}

  /** Deploys do not run migrations, and no calibration can be saved without these tables. */
  async onModuleInit(): Promise<void> {
    for (const sql of NUMBERING_TABLES) await this.dataSource.query(sql);
  }

  /**
   * Takes the next number. Call it inside the transaction that saves the record, as late as possible:
   * other saves of the same company wait here until that transaction ends, and when it fails
   * the number is free again.
   */
  async next(manager: EntityManager, kind: NumberKind, owner: NumberOwner): Promise<string> {
    const companyId = await this.scope(manager, owner);
    const config = await this.config(manager, companyId, owner.userId);
    const plan = numberPlan(config, kind);
    const key = [companyId, kind, plan.periodKey];

    const [existing] = await manager.query(
      `SELECT 1 FROM number_sequences WHERE "companyId" = $1 AND kind = $2 AND "periodKey" = $3`, key,
    );
    const first = existing ? 0 : (await this.firstCounter(manager, companyId, kind, plan, config)) + 1;

    for (;;) {
      const [{ lastNumber }] = await manager.query(
        `INSERT INTO number_sequences ("companyId", kind, "periodKey", "lastNumber") VALUES ($1, $2, $3, $4)
         ON CONFLICT ("companyId", kind, "periodKey") DO UPDATE SET "lastNumber" = number_sequences."lastNumber" + 1
         RETURNING "lastNumber"`,
        [...key, first],
      );
      const number = buildNumber(plan, lastNumber);
      const [issued] = await manager.query(
        `INSERT INTO issued_numbers ("companyId", kind, number)
         SELECT $1::uuid, $2::varchar, $3::varchar
         WHERE NOT EXISTS (SELECT 1 FROM calibrations WHERE "companyId" = $1::uuid AND ${COLUMN[kind]} = $3::varchar)
         ON CONFLICT DO NOTHING RETURNING number`,
        [companyId, kind, number],
      );
      if (issued) return number;
    }
  }

  /** Next numbers for display. Nothing is reserved. */
  async preview(owner: NumberOwner) {
    const manager = this.dataSource.manager;
    const companyId = await this.scope(manager, owner);
    const config = await this.config(manager, companyId, owner.userId);
    const look = async (kind: NumberKind) => {
      const plan = numberPlan(config, kind);
      const last = (await this.counter(manager, companyId, kind, plan)) ?? (await this.firstCounter(manager, companyId, kind, plan, config));
      return { last, next: buildNumber(plan, last + 1) };
    };
    const [cert, ulr] = [await look('cert'), await look('ulr')];
    return {
      nextCertNumber: cert.next,
      nextUlrNumber: ulr.next,
      certLastNumber: cert.last,
      ulrLastNumber: ulr.last,
    };
  }

  /** Lets the admin continue from another system. Never goes below a number that is already used. */
  async setLastNumber(kind: NumberKind, lastNumber: number, owner: NumberOwner): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const companyId = await this.scope(manager, owner);
      const config = await this.config(manager, companyId, owner.userId);
      const plan = numberPlan(config, kind);
      if (!Number.isInteger(lastNumber) || lastNumber < 0 || lastNumber >= plan.maxSeq) {
        throw new BadRequestException('Enter a whole number.');
      }
      // Take the row first: from here on no new number can be given out until this is done
      await manager.query(
        `INSERT INTO number_sequences ("companyId", kind, "periodKey", "lastNumber") VALUES ($1, $2, $3, $4)
         ON CONFLICT ("companyId", kind, "periodKey") DO UPDATE SET "lastNumber" = EXCLUDED."lastNumber"`,
        [companyId, kind, plan.periodKey, lastNumber],
      );
      const used = Math.max(
        legacyCounter(config, kind, plan),
        await this.highestUsed(manager, companyId, kind, plan),
      );
      if (lastNumber < used) {
        throw new BadRequestException(`Number ${used} is already used. The last used number cannot be lower than ${used}.`);
      }
    });
  }

  private async counter(manager: EntityManager, companyId: string, kind: NumberKind, plan: NumberPlan): Promise<number | undefined> {
    const [row] = await manager.query(
      `SELECT "lastNumber" FROM number_sequences WHERE "companyId" = $1 AND kind = $2 AND "periodKey" = $3`,
      [companyId, kind, plan.periodKey],
    );
    return row?.lastNumber;
  }

  private async firstCounter(manager: EntityManager, companyId: string, kind: NumberKind, plan: NumberPlan, config: NumberConfig | null) {
    return Math.max(plan.startSeq, legacyCounter(config, kind, plan), await this.highestUsed(manager, companyId, kind, plan));
  }

  /** Highest running number on any record, deleted ones included. */
  private async highestUsed(manager: EntityManager, companyId: string, kind: NumberKind, plan: NumberPlan): Promise<number> {
    const rows: { number: string }[] = await manager.query(
      `SELECT ${COLUMN[kind]} AS number FROM calibrations WHERE "companyId" = $1::uuid AND ${COLUMN[kind]} IS NOT NULL
       UNION SELECT number FROM issued_numbers WHERE "companyId" = $1::uuid AND kind = $2`,
      [companyId, kind],
    );
    return rows.reduce((max, row) => Math.max(max, sequenceOf(plan, row.number)), 0);
  }

  private async config(manager: EntityManager, companyId: string, userId?: string): Promise<NumberConfig | null> {
    const [row] = await manager.query(
      `SELECT "certificateConfig" AS config FROM settings
       WHERE "companyId"::text = $1 OR "userId"::text = $2
       ORDER BY ("companyId"::text = $1) DESC NULLS LAST LIMIT 1`,
      [companyId, userId || null],
    );
    return row?.config ?? null;
  }

  /** Numbers belong to a company; a user without a company has a series of their own. */
  private async scope(manager: EntityManager, { companyId, userId }: NumberOwner): Promise<string> {
    if (companyId) return companyId;
    if (!userId) throw new BadRequestException('A company is needed to give out a number.');
    const [user] = await manager.query(`SELECT "companyId" FROM users WHERE id = $1`, [userId]);
    return user?.companyId || userId;
  }
}
