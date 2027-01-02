import { ConflictException } from '@nestjs/common';
import { Calibration } from '../calibration/calibration.entity';
import { RecoveryService } from './recovery.service';

describe('restoring a calibration never creates a duplicate number', () => {
  const deleted = {
    id: 'cal-1', companyId: 'comp-1', certificate_number: 'CERT/1', ulr_number: 'ULR/1',
    deleted_at: new Date(), instrument: { id: 'inst-1', id_code: 'VC-01' },
  };

  function setup(active: any[]) {
    const manager = {
      findOne: jest.fn(async (_entity: any, options: any) =>
        options.withDeleted
          ? { ...deleted }
          : active.find((a) => Object.entries(options.where).every(([k, v]) => a[k] === v)) || null),
      update: jest.fn().mockResolvedValue({}),
    };
    const runner = {
      manager, connect: jest.fn(), startTransaction: jest.fn(), commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(), release: jest.fn(), isTransactionActive: false,
    };
    const numbering = { next: jest.fn(async (_m: any, kind: string) => (kind === 'cert' ? 'CERT/9' : 'ULR/9')) };
    const service: any = Object.create(RecoveryService.prototype);
    Object.assign(service, {
      assertOwnRecord: jest.fn(), dataSource: { createQueryRunner: () => runner }, numbering,
      auditLogsService: { createLog: jest.fn() }, calibrationRepo: { findOne: jest.fn().mockResolvedValue(null) },
      logger: { warn: jest.fn() }, instrumentsService: { update: jest.fn() },
    });
    const saved = () => manager.update.mock.calls.find((c) => c[0] === Calibration)?.[2];
    return { service, numbering, manager, saved };
  }
  const user = { id: 'u', companyId: 'comp-1' };

  it('gives the record its own numbers back', async () => {
    const t = setup([]);
    await t.service.restoreRecord('calibrations', 'cal-1', user);
    expect(t.saved()).not.toHaveProperty('certificate_number');
    expect(t.saved()).not.toHaveProperty('ulr_number');
    expect(t.numbering.next).not.toHaveBeenCalled();
  });

  it('stops when the ULR number is in use by another record', async () => {
    const t = setup([{ id: 'other', companyId: 'comp-1', certificate_number: 'CERT/2', ulr_number: 'ULR/1' }]);
    await expect(t.service.restoreRecord('calibrations', 'cal-1', user)).rejects.toThrow(ConflictException);
    expect(t.saved()).toBeUndefined();
  });

  it('on request, gives a new number only for the one that is in use', async () => {
    const t = setup([{ id: 'other', companyId: 'comp-1', certificate_number: 'CERT/2', ulr_number: 'ULR/1' }]);
    await t.service.restoreRecord('calibrations', 'cal-1', user, true);
    expect(t.numbering.next).toHaveBeenCalledTimes(1);
    expect(t.numbering.next).toHaveBeenCalledWith(t.manager, 'ulr', { companyId: 'comp-1', userId: 'u' });
    expect(t.saved()).toMatchObject({ ulr_number: 'ULR/9' });
    expect(t.saved()).not.toHaveProperty('certificate_number');
  });
});
