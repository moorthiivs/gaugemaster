import { BadRequestException, ForbiddenException } from '@nestjs/common';
import * as crypto from 'crypto';
import { readdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { BackupController } from './backup.controller';
import { BackupService } from './backup.service';
import { GoogleDriveService } from './google-drive.service';
import { COMPANY_TABLES, exportCompanySql, NOT_EXPORTED } from './company-export';

const COMPANY = '11111111-1111-4111-8111-111111111111';

describe('Bug 5: a backup holds only the data of its own company', () => {
  const tablesInCode = (function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (e.isDirectory()) return walk(join(dir, e.name));
      if (!e.name.endsWith('.entity.ts')) return [];
      const m = readFileSync(join(dir, e.name), 'utf8').match(/@Entity\((?:\{ name: )?['"](\w+)['"]/);
      return m ? [m[1]] : [];
    });
  })(join(__dirname, '..'));

  it('every table of the application is either exported or left out on purpose', () => {
    const known = [...COMPANY_TABLES.map((t) => t.table), ...Object.keys(NOT_EXPORTED)].sort();
    expect(tablesInCode.length).toBeGreaterThan(20);
    expect([...tablesInCode].sort()).toEqual(known);
  });

  it('reads every table for this company only, and keeps secrets out', async () => {
    const queries: { sql: string; params: any[] }[] = [];
    const db = {
      query: async (sql: string, params: any[] = []) => {
        queries.push({ sql, params });
        return sql.includes('FROM "instruments"') && !params[1]
          ? [{ key: 'i1', row: `{"id":"i1","name":"O'Ring \\\\ gauge"}` }]
          : [];
      },
    };
    let sql = '';
    for await (const chunk of exportCompanySql(db, COMPANY)) sql += chunk;

    expect(queries.length).toBeGreaterThanOrEqual(COMPANY_TABLES.length);
    for (const q of queries.filter((q) => !q.sql.includes('pg_constraint'))) {
      expect(q.params[0]).toBe(COMPANY);
      expect(q.sql).toMatch(/WHERE .*\$1/s);
    }
    expect(queries.find((q) => q.sql.includes('FROM "users"'))!.sql).toContain("- 'password'");
    expect(queries.find((q) => q.sql.includes('FROM "settings"'))!.sql).toMatch(/smtpConfig,password.*aiConfig,apiKey/);
    // quotes are escaped for SQL, backslashes are left alone
    expect(sql).toContain(`'{"id":"i1","name":"O''Ring \\\\ gauge"}'`);
  });

  it('empties links to records outside the backup, so that it can always be restored', async () => {
    const queries: string[] = [];
    const db = {
      query: async (sql: string) => {
        queries.push(sql);
        return sql.includes('pg_constraint')
          ? [
              { table: 'instruments', column: 'userId', ref: 'users', required: false },
              { table: 'instruments', column: 'jobId', ref: 'upload_jobs', required: false },
              { table: 'companies', column: 'registeredUserId', ref: 'users', required: false },
            ]
          : [];
      },
    };
    for await (const _ of exportCompanySql(db, COMPANY)) void _;
    const instruments = queries.find((q) => q.includes('FROM "instruments" t'))!;
    expect(instruments).toContain(`t."userId" IN (SELECT t.id FROM "users" t WHERE t."companyId"::text = $1)`);
    expect(instruments).toContain(`'jobId', NULL`);
    expect(queries.find((q) => q.includes('FROM "companies" t'))).toContain(`'registeredUserId', NULL`);
  });

  it('a company user cannot download an old whole-database backup; a super admin can', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-backup-'));
    try {
      const file = join(dir, 'f.gz');
      writeFileSync(file, 'x');
      const record: any = { id: 'b', companyId: COMPANY, status: 'completed', storagePath: file, fileName: `backup_${COMPANY}_2026.sql.gz` };
      const service: any = Object.create(BackupService.prototype);
      service.backupRecordRepo = { findOne: async () => record };
      const c = new BackupController(service, {} as any, { get: () => undefined } as any);
      const sent: string[] = [];
      const res: any = { setHeader: () => undefined, sendFile: (p: string) => sent.push(p) };
      const admin = { user: { companyId: COMPANY } };

      await expect(c.downloadBackup('b', COMPANY, res, admin)).rejects.toThrow(ForbiddenException);
      expect(sent).toEqual([]);
      await c.downloadBackup('b', COMPANY, res, { user: { isSuperAdmin: true } });
      expect(sent).toHaveLength(1);
      record.fileName = `company-backup_${COMPANY}_2027.sql.gz`;
      await c.downloadBackup('b', COMPANY, res, admin);
      expect(sent).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe('Bug 5: Google Drive can only be connected by the company itself', () => {
  const secret = 'test-secret';
  const service = new GoogleDriveService({} as any, { get: (k: string) => (k === 'JWT_SECRET' ? secret : undefined) } as any);
  const exchange = jest.fn(async () => {
    throw new Error('reached Google');
  });
  (service as any).createOAuth2Client = () => ({ getToken: exchange });
  const sign = (payload: any) => {
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${p}.${crypto.createHmac('sha256', secret).update(p).digest('base64url')}`;
  };
  beforeEach(() => exchange.mockClear());

  it.each([
    ['a plain company id', COMPANY],
    ['an empty state', ''],
    ['a forged signature', sign({ companyId: COMPANY, ts: Date.now() }).replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) + 'x'],
    ['an expired link', sign({ companyId: COMPANY, ts: Date.now() - 60 * 60 * 1000 })],
    ['a link without a time', sign({ companyId: COMPANY })],
  ])('refuses %s', async (_, state) => {
    await expect(service.handleCallback('code', state)).rejects.toThrow(BadRequestException);
    expect(exchange).not.toHaveBeenCalled();
  });

  it('accepts a fresh signed link', async () => {
    await expect(service.handleCallback('code', sign({ companyId: COMPANY, ts: Date.now() }))).rejects.toThrow('reached Google');
  });
});
