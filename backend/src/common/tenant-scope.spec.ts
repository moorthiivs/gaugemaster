import { ForbiddenException } from '@nestjs/common';
import { CalibrationController } from '../calibration/calibration.controller';
import { CalibrationTemplatesController } from '../calibration-templates/calibration-templates.controller';
import { InstrumentsController } from '../instruments/instruments.controller';
import { LabelPrintHistoryController } from '../label-print-history/label-print-history.controller';
import { RecoveryService } from '../recovery/recovery.service';
import { SettingsController } from '../settings/settings.controller';

const A = 'company-a';
const B = 'company-b';
const req = { user: { userId: 'me', id: 'me', name: 'Me', companyId: A, role: 'Admin' } };
const superReq = { user: { userId: 'su', id: 'su', isSuperAdmin: true, companyId: null } };
/** Any service: every method records its arguments. */
const spyService = () => {
  const calls: Record<string, any[]> = {};
  const service: any = new Proxy({}, { get: (_, m: string) => async (...a: any[]) => ((calls[m] = a), { zipBuffer: Buffer.alloc(0), count: 0 }) });
  return { service, calls };
};

describe('Bug 4: company and user always come from the login', () => {
  it('settings are read and saved for the own company only', async () => {
    const { service, calls } = spyService();
    const c = new SettingsController(service, service);
    await c.getSettingsByQuery('victim', B, req);
    expect(calls.findOne).toEqual(['me', A]);
    await c.saveSettings({ companyId: B, userId: 'victim' } as any, req);
    expect(calls.create[0]).toMatchObject({ companyId: A, userId: 'me' });
    await c.sendTestEmail('victim', 'to@x.test', undefined, req);
    expect(calls.sendTestMail[0]).toBe('me');
    await c.getInstrumentStatuses(B, req);
    expect(calls.getCustomInstrumentStatuses).toEqual([A]);
    await c.addInstrumentStatus(B, 'X', req);
    expect(calls.addCustomInstrumentStatus).toEqual([A, 'X']);
    await c.getSettingsByQuery('someone', B, superReq);
    expect(calls.findOne).toEqual(['someone', B]);
  });

  it('label print history', async () => {
    const { service, calls } = spyService();
    const c = new LabelPrintHistoryController(service);
    await c.create(req, {} as any, B, 'victim');
    expect(calls.create.slice(0, 2)).toEqual(['me', A]);
    await c.findAll(req, B);
    expect(calls.findAll[0]).toBe(A);
    await c.findOne(req, 'id', B);
    expect(calls.findOne).toEqual([A, 'id']);
    await c.delete(req, 'id', B);
    expect(calls.delete).toEqual([A, 'id']);
  });

  it('calibration create, statistics and next numbers', async () => {
    const { service, calls } = spyService();
    const numbering = spyService();
    const c = new CalibrationController(service, service, numbering.service);
    await c.create({ companyId: B, created_by: 'victim' } as any, req);
    expect(calls.create[0]).toMatchObject({ companyId: A, created_by: 'me' });
    await c.getStats('victim', req);
    expect(calls.getStats).toEqual(['me']);
    await c.getNextNumbers('victim', B, req);
    expect(numbering.calls.preview).toEqual([{ userId: 'me', companyId: A }]);
    await c.setNumberCounter({ kind: 'cert', lastNumber: 5, companyId: B } as any, req);
    expect(numbering.calls.setLastNumber).toEqual(['cert', 5, { userId: 'me', companyId: A }]);
  });

  it('templates: create, export, import', async () => {
    const { service, calls } = spyService();
    const c = new CalibrationTemplatesController(service, service, service, service);
    await c.create({ companyId: B, userId: 'victim' } as any, req);
    expect(calls.create[0]).toMatchObject({ companyId: A, userId: 'me' });
    const res: any = { set: () => res, status: () => res, send: () => res };
    await c.exportTemplates({ companyId: B, userId: 'victim' }, res, req);
    expect(calls.exportTemplates[0]).toMatchObject({ companyId: A, userId: 'me' });
    await c.validateImport({ buffer: Buffer.alloc(1) }, undefined, B, req);
    expect(calls.validatePackage[1]).toBe(A);
    await c.importTemplates({ buffer: Buffer.alloc(1) }, undefined, 'SKIP', B, 'victim', 'V', req);
    expect(calls.importTemplates[0]).toMatchObject({ targetCompanyId: A, userId: 'me', userName: 'Me' });
  });

  it('instruments: author and mail account are the caller, repair job is super admin only', async () => {
    const { service, calls } = spyService();
    const c = new InstrumentsController(service, service);
    await c.create({ companyId: B, created_by: 'victim' } as any, req);
    expect(calls.create[0]).toMatchObject({ companyId: A, created_by: 'me' });
    await c.bulkUpload([{ companyId: B, created_by: 'victim' }] as any, req);
    expect(calls.bulkUpload[0][0]).toMatchObject({ companyId: A, created_by: 'me' });
    await c.sendCalibagency({ userId: 'victim' }, req);
    expect(calls.sendCalibagency[0].userId).toBe('me');
    await expect(c.backfillSino(req)).rejects.toThrow(ForbiddenException);
    await c.backfillSino(superReq);
    expect(calls.backfillSino).toBeDefined();
  });

  it.each(['getDeletedItemDetail', 'restoreRecord', 'permanentDelete'] as const)(
    'recovery %s refuses a record of another company',
    async (method) => {
      const row = { id: 'x', companyId: B, deleted_at: new Date() };
      const repo = { findOne: async () => row };
      const service: any = Object.create(RecoveryService.prototype);
      const manager = { findOne: async () => row, count: async () => 0 };
      const ok = async () => undefined;
      Object.assign(service, {
        instrumentRepo: repo,
        dataSource: {
          getRepository: () => repo,
          createQueryRunner: () => ({ connect: ok, startTransaction: ok, rollbackTransaction: ok, commitTransaction: ok, release: ok, manager }),
        },
      });
      const third: any = method === 'getDeletedItemDetail' ? A : req.user;
      await expect(service[method]('instruments', 'x', third)).rejects.toThrow(ForbiddenException);
    },
  );
});
