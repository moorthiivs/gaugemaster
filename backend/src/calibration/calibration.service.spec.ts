import { Test, TestingModule } from '@nestjs/testing';
import { CalibrationService } from './calibration.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Calibration } from './calibration.entity';
import { CalibrationDraft } from './calibration-draft.entity';
import { CalibrationAuditLog } from './calibration-audit-log.entity';
import { User } from '../users/user.entity';
import { CalibrationTemplate } from '../calibration-templates/entities/calibration-template.entity';
import { SettingsService } from '../settings/settings.service';
import { InstrumentsService } from '../instruments/instruments.service';
import { NumberingService } from '../numbering/numbering.service';
import { DataSource } from 'typeorm';
import { ConflictException } from '@nestjs/common';
import { createMockRepository } from '../../test/utils/repository.mock';
import { Instrument } from '../instruments/instrument.entity';

describe('CalibrationService', () => {
  let service: CalibrationService;
  let mockCalibrationRepo: ReturnType<typeof createMockRepository>;
  let mockDataSource: any;
  let numbering: { next: jest.Mock };
  // Repository used by the duplicate-calibration guard (both pre-check and in-transaction check)
  let guardRepo: ReturnType<typeof createMockRepository>;
  let mockManager: any;
  // Instrument lookups made by the early-recalibration check
  let instrumentRepo: ReturnType<typeof createMockRepository>;
  const repoFor = (entity: any) => (entity === Instrument ? instrumentRepo : guardRepo);

  beforeEach(async () => {
    mockCalibrationRepo = createMockRepository();
    guardRepo = createMockRepository();
    instrumentRepo = createMockRepository();
    (mockCalibrationRepo as any).manager = { getRepository: jest.fn(repoFor) };
    mockManager = {
      create: jest.fn((entity, data) => ({ ...data })),
      save: jest.fn((entity, data) => Promise.resolve({ id: 'cal-uuid-123', ...data })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn(repoFor),
    };
    numbering = { next: jest.fn(async (_manager, kind) => (kind === 'cert' ? 'CERT/2026/0010' : 'ULR/2026/0003')) };
    mockDataSource = {
      transaction: jest.fn(async (cb) => cb(mockManager)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CalibrationService,
        { provide: getRepositoryToken(Calibration), useValue: mockCalibrationRepo },
        { provide: getRepositoryToken(CalibrationDraft), useValue: createMockRepository() },
        { provide: getRepositoryToken(CalibrationAuditLog), useValue: createMockRepository() },
        { provide: getRepositoryToken(User), useValue: createMockRepository() },
        { provide: getRepositoryToken(CalibrationTemplate), useValue: createMockRepository() },
        {
          provide: SettingsService,
          useValue: {
            findOne: jest.fn().mockResolvedValue({
              certificateConfig: {
                certPrefix: 'CERT',
                certSeparator: '/',
                certYearFormat: 'YYYY',
                certSeqLength: 4,
                certNextSeq: 10,
              },
            }),
            create: jest.fn().mockResolvedValue({}),
            findRawForAi: jest.fn().mockResolvedValue({ dueReminderThresholdDays: 15 }),
          },
        },
        {
          provide: InstrumentsService,
          useValue: {
            findOne: jest.fn().mockResolvedValue({ id: 'inst-1', frequency: '1 Year' }),
            update: jest.fn().mockResolvedValue({}),
            calculateDueDateFromFrequency: jest.fn().mockReturnValue(new Date('2027-01-01')),
          },
        },
        { provide: DataSource, useValue: mockDataSource },
        { provide: NumberingService, useValue: numbering },
      ],
    }).compile();

    service = module.get<CalibrationService>(CalibrationService);
  });

  describe('duplicate calibration guard', () => {
    const baseDto: any = {
      instrument_id: 'inst-1',
      calibration_date: '2026-10-30',
      created_by: 'user-1',
      companyId: 'comp-1',
      verdict: 'PASS',
      approval_status: 'Calibration Completed',
      calibration_points: [{ nominal: 10, tolerance: 0.02, ascending_reading: 10 }],
    };

    it('rejects a new calibration while another one is still pending review/approval', async () => {
      guardRepo.findOne.mockResolvedValue({
        id: 'cal-old',
        certificate_number: 'CAL/CERT/2026/00362',
        approval_status: 'Pending Review',
      });

      await expect(service.create(baseDto)).rejects.toThrow(ConflictException);
      expect(numbering.next).not.toHaveBeenCalled();
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });

    it('rejects a second non-rejected calibration on the same calibration date', async () => {
      guardRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue({ id: 'cal-old', certificate_number: 'CAL/CERT/2026/00362' }),
      } as any);

      await expect(service.create(baseDto)).rejects.toThrow(/same calibration date/);
      expect(numbering.next).not.toHaveBeenCalled();
    });

    it('re-checks under an advisory lock inside the transaction and generates the number only after', async () => {
      const result = await service.create(baseDto);

      expect(mockManager.query).toHaveBeenCalledWith(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        ['calibration-create:inst-1'],
      );
      const lockOrder = mockManager.query.mock.invocationCallOrder[0];
      const certOrder = numbering.next.mock.invocationCallOrder[0];
      expect(lockOrder).toBeLessThan(certOrder);
      expect(result.certificate_number).toBe('CERT/2026/0010');
    });

    it('blocks the second of two concurrent requests when the in-transaction check finds the first', async () => {
      // Pre-check (outside the transaction) sees nothing: both requests raced past it.
      // The re-check inside the transaction, after the advisory lock, sees the first request's record.
      const txCalibrationRepo = createMockRepository();
      txCalibrationRepo.findOne.mockResolvedValue({
        id: 'cal-first', certificate_number: 'CERT/2026/0010', approval_status: 'Calibration Completed',
      });
      mockManager.getRepository = jest.fn((entity: any) => (entity === Instrument ? instrumentRepo : txCalibrationRepo));

      await expect(service.create(baseDto)).rejects.toThrow(ConflictException);
      expect(numbering.next).not.toHaveBeenCalled();
    });
  });

  describe('early recalibration (already calibrated, not yet due)', () => {
    const daysFromToday = (n: number) => {
      const d = new Date();
      d.setDate(d.getDate() + n);
      return d;
    };
    const baseDto: any = {
      instrument_id: 'inst-1',
      calibration_date: new Date().toISOString().slice(0, 10),
      created_by: 'user-1',
      companyId: 'comp-1',
      verdict: 'PASS',
      approval_status: 'Calibration Completed',
      calibration_points: [{ nominal: 10, tolerance: 0.02, ascending_reading: 10 }],
    };

    it('reports "not_due" when the due date is beyond the reminder window', async () => {
      instrumentRepo.findOne.mockResolvedValue({
        id: 'inst-1', companyId: 'comp-1', due_date: daysFromToday(200), last_calibration_date: daysFromToday(-165),
      });
      const e = await service.getCalibrationEligibility('inst-1');
      expect(e.status).toBe('not_due');
    });

    it('reports "ok" when the instrument is due within the window or overdue', async () => {
      instrumentRepo.findOne.mockResolvedValue({
        id: 'inst-1', companyId: 'comp-1', due_date: daysFromToday(10), last_calibration_date: daysFromToday(-355),
      });
      expect((await service.getCalibrationEligibility('inst-1')).status).toBe('ok');

      instrumentRepo.findOne.mockResolvedValue({
        id: 'inst-1', companyId: 'comp-1', due_date: daysFromToday(-5), last_calibration_date: daysFromToday(-370),
      });
      expect((await service.getCalibrationEligibility('inst-1')).status).toBe('ok');
    });

    it('reports "pending" when a calibration is awaiting review/approval', async () => {
      guardRepo.findOne.mockResolvedValue({ id: 'c1', certificate_number: 'CAL/1', approval_status: 'Reviewed' });
      const e: any = await service.getCalibrationEligibility('inst-1');
      expect(e.status).toBe('pending');
      expect(e.pending.certificate_number).toBe('CAL/1');
    });

    it('blocks creating a calibration for a not-due instrument without a reason', async () => {
      instrumentRepo.findOne.mockResolvedValue({
        id: 'inst-1', companyId: 'comp-1', due_date: daysFromToday(200), last_calibration_date: daysFromToday(-165),
      });
      const err: any = await service.create(baseDto).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse().code).toBe('EARLY_RECALIBRATION_REASON_REQUIRED');
      expect(numbering.next).not.toHaveBeenCalled();
    });

    it('rejects a too-short reason', async () => {
      instrumentRepo.findOne.mockResolvedValue({
        id: 'inst-1', companyId: 'comp-1', due_date: daysFromToday(200), last_calibration_date: daysFromToday(-165),
      });
      await expect(service.create({ ...baseDto, early_recalibration_reason: ' ok ' })).rejects.toThrow(ConflictException);
    });

    it('allows it with a confirmed reason and records the reason in the audit log', async () => {
      instrumentRepo.findOne.mockResolvedValue({
        id: 'inst-1', companyId: 'comp-1', due_date: daysFromToday(200), last_calibration_date: daysFromToday(-165),
      });
      const result = await service.create({ ...baseDto, early_recalibration_reason: 'Instrument dropped on floor' });
      expect(result.id).toBe('cal-uuid-123');
      const auditCall = mockManager.save.mock.calls.find(
        ([entity, data]: any[]) => entity === CalibrationAuditLog && String(data?.remarks).includes('Instrument dropped on floor'),
      );
      expect(auditCall).toBeDefined();
    });

    it('does not require a reason when recalibrating a rejected calibration', async () => {
      instrumentRepo.findOne.mockResolvedValue({
        id: 'inst-1', companyId: 'comp-1', due_date: daysFromToday(200), last_calibration_date: daysFromToday(-165),
      });
      const result = await service.create({ ...baseDto, recalibration_of_id: 'rejected-cal-1' });
      expect(result.id).toBe('cal-uuid-123');
    });
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should execute calibration creation within an atomic database transaction', async () => {
    const dto: any = {
      instrument_id: 'inst-1',
      calibration_date: '2026-10-01',
      created_by: 'user-1',
      companyId: 'comp-1',
      verdict: 'PASS',
      approval_status: 'Approved',
      calibration_points: [{ nominal: 10, tolerance: 0.02, ascending_reading: 10 }],
    };

    const result = await service.create(dto);

    expect(mockDataSource.transaction).toHaveBeenCalledTimes(1);
    expect(result).toBeDefined();
    expect(result.id).toBe('cal-uuid-123');
    expect(result.certificate_number).toContain('CERT/');
  });

  it('should recalculate layout blocks and enforce FAIL verdict when measurements are out of tolerance', async () => {
    const dto: any = {
      instrument_id: 'inst-1',
      calibration_date: '2026-10-01',
      created_by: 'user-1',
      companyId: 'comp-1',
      verdict: 'PASS', // Client claims PASS falsely
      layout_blocks: [
        {
          type: 'table_grid',
          tolerance: 0.01,
          columns: [
            { id: 'nominal', label: 'Nominal', type: 'nominal' },
            { id: 'actual', label: 'Actual', type: 'reading' },
            { id: 'deviation', label: 'Deviation', type: 'formula', formula: 'actual - nominal' },
            { id: 'status', label: 'Status', type: 'status' },
          ],
          rows: [
            { nominal: 10.0, actual: 10.05 }, // Out of tolerance (0.05 > 0.01)
          ],
        },
      ],
    };

    const result = await service.create(dto);
    expect(result.calculated_verdict).toBe('FAIL');
    expect(result.verdict).toBe('FAIL'); // Overruled client claim
    expect(result.is_verdict_overridden).toBe(false);
    expect(result.layout_blocks![0].rows[0].deviation).toBe('+0.050');
  });

  it('should preserve manual verdict override when is_verdict_overridden is true with reason', async () => {
    const dto: any = {
      instrument_id: 'inst-1',
      calibration_date: '2026-10-01',
      created_by: 'user-1',
      companyId: 'comp-1',
      verdict: 'PASS', // Technician overrode to PASS under concession
      is_verdict_overridden: true,
      verdict_override_reason: 'Accepted under customer concession MRB-101',
      layout_blocks: [
        {
          type: 'table_grid',
          tolerance: 0.01,
          columns: [
            { id: 'nominal', label: 'Nominal', type: 'nominal' },
            { id: 'actual', label: 'Actual', type: 'reading' },
            { id: 'status', label: 'Status', type: 'status' },
          ],
          rows: [
            { nominal: 10.0, actual: 10.05 },
          ],
        },
      ],
    };

    const result = await service.create(dto);
    expect(result.calculated_verdict).toBe('FAIL'); // Raw math is FAIL
    expect(result.verdict).toBe('PASS'); // Preserved manual override
    expect(result.is_verdict_overridden).toBe(true);
    expect(result.verdict_override_reason).toBe('Accepted under customer concession MRB-101');
  });

  it('preserves manual verdict override when is_verdict_manually_overridden is true', async () => {
    const dto: any = {
      instrument_id: 'inst-1',
      calibration_date: '2026-10-01',
      created_by: 'user-1',
      companyId: 'comp-1',
      verdict: 'PASS',
      is_verdict_manually_overridden: true,
      verdict_override_reason: 'Accepted with customer concession',
      is_canvas_template: true,
      layout_blocks: [
        {
          id: 'tbl-1',
          type: 'table_grid',
          tolerance: 0.005,
          columns: [
            { id: 'nominal', type: 'nominal', label: 'Nominal' },
            { id: 'reading', type: 'reading', label: 'Reading' },
            { id: 'status', type: 'status', role: 'JUDGEMENT', label: 'Judgement' },
          ],
          rows: [{ nominal: 10, reading: 10.05, status: 'FAIL' }],
        },
      ],
    };

    const result = await service.create(dto);
    expect(result.calculated_verdict).toBe('FAIL');
    expect(result.verdict).toBe('PASS');
    expect(result.is_verdict_overridden).toBe(true);
  });

  it('computes PASS for Plunger Dial canvas when Evaluation Summary is PASS despite stale sl_no limits and client FAIL verdict', async () => {
    const dto: any = {
      instrument_id: 'inst-1',
      calibration_date: '2026-10-01',
      created_by: 'user-1',
      companyId: 'comp-1',
      verdict: 'FAIL',
      calculated_verdict: 'FAIL',
      is_verdict_overridden: false,
      is_canvas_template: true,
      layout_blocks: [
        {
          id: 'cw_tbl',
          type: 'table_grid',
          tableKey: 't1',
          title: 'Clock wise Direction',
          tolerance: 0.005,
          decimal_places: 3,
          columns: [
            { id: 'sl_no', label: 'Parameter / Sl no', type: 'nominal' },
            { id: 'nominal', label: 'Nominal Value', type: 'nominal' },
            { id: 'reading', label: 'DRO / Height Master Reading', type: 'reading' },
            { id: 'error', label: 'Error', type: 'formula', formula: 'reading - nominal' },
          ],
          rows: [
            { sl_no: 1, nominal: '0.000', reading: '0.000', lower_limit: 0.995, upper_limit: 1.005, status: 'FAIL' },
            { sl_no: 2, nominal: '0.010', reading: '0.010', lower_limit: 1.995, upper_limit: 2.005, status: 'FAIL' },
          ],
        },
        {
          id: 'ccw_tbl',
          type: 'table_grid',
          tableKey: 't2',
          title: 'Counter Clockwise Direction',
          tolerance: 0.005,
          decimal_places: 3,
          columns: [
            { id: 'sl_no', label: 'Parameter / Sl no', type: 'nominal' },
            { id: 'nominal', label: 'Nominal Value', type: 'nominal' },
            { id: 'reading', label: 'DRO / Height Master Reading', type: 'reading' },
            { id: 'error', label: 'Error', type: 'formula', formula: 'reading - nominal' },
          ],
          rows: [
            { sl_no: 1, nominal: '0.000', reading: '0.000', lower_limit: 0.995, upper_limit: 1.005, status: 'FAIL' },
            { sl_no: 2, nominal: '0.010', reading: '0.010', lower_limit: 1.995, upper_limit: 2.005, status: 'FAIL' },
          ],
        },
        {
          id: 'summary_tbl',
          type: 'table_grid',
          tableKey: 't3',
          title: 'Evaluation Summary & Limits of Error (IS 2092:1983)',
          tolerance: 0.01,
          decimal_places: 3,
          columns: [
            { id: 'parameter', label: 'Parameter', type: 'text' },
            { id: 'limit_of_error', label: 'Limit Of Error', type: 'nominal' },
            { id: 'observed_error', label: 'Observed Error', type: 'reading' },
            {
              id: 'judgement',
              label: 'Judgement',
              type: 'status',
              role: 'JUDGEMENT',
              formula: 'IF(observed_error <= limit_of_error, "PASS", "FAIL")',
            },
          ],
          rows: [
            { parameter: 'Sensitivity 0.002Dial', limit_of_error: '0.001', observed_error: '0.000', judgement: 'PASS' },
            {
              parameter: 'Total Error',
              limit_of_error: '0.010',
              observed_error: '0.000',
              judgement: 'PASS',
              cellFormulas: { observed_error: '=MAX(t1.error) + MAX(t2.error)' },
            },
          ],
        },
      ],
    };

    const result = await service.create(dto);
    expect(result.calculated_verdict).toBe('PASS');
    expect(result.verdict).toBe('PASS');
  });

  describe('revertStage', () => {
    it('should revert a rejected calibration back to Pending Review and restore instrument stage with audit log', async () => {
      const mockRecord: any = {
        id: 'cal-rejected-1',
        instrument_id: 'inst-1',
        approval_status: 'Rejected',
        rejection_reason: 'Measurement drift exceeds tolerance limits',
        rejected_by: 'Reviewer Shivakumar',
        rejected_at: new Date(),
      };

      jest.spyOn(service, 'findOne').mockResolvedValue(mockRecord);
      mockCalibrationRepo.save.mockImplementation((rec: any) => Promise.resolve({ ...rec }));

      const result = await service.revertStage(
        'cal-rejected-1',
        'Customer clarified tolerance spec via addendum',
        'Pending Review',
        { userId: 'user-1', name: 'Approver Quality' },
      );

      expect(result.approval_status).toBe('Pending Review');
      expect(result.rejection_reason).toBeUndefined();
      expect(result.rejected_by).toBeUndefined();
      expect(mockCalibrationRepo.save).toHaveBeenCalled();
    });

    it('should throw NotFoundException if calibration is not found', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue(null as any);

      await expect(
        service.revertStage('non-existent', 'Note text', 'Pending Review'),
      ).rejects.toThrow();
    });
  });

  describe('unique certificate and ULR numbers', () => {
    const dto: any = {
      instrument_id: 'inst-1', calibration_date: '2026-10-30', created_by: 'user-1', companyId: 'comp-1',
      calibration_points: [{ nominal: 10, tolerance: 0.02, ascending_reading: 10 }],
    };
    const order = (fn: any) => fn.mock.invocationCallOrder[0];

    it('takes both numbers in the transaction that saves the calibration, and ignores numbers sent by the browser', async () => {
      const saved = await service.create({ ...dto, ulr_enabled: true, certificate_number: 'FAKE', ulr_number: 'FAKE' });
      const owner = { companyId: 'comp-1', userId: 'user-1' };
      expect(numbering.next.mock.calls).toEqual([[mockManager, 'cert', owner], [mockManager, 'ulr', owner]]);
      expect(saved).toMatchObject({ certificate_number: 'CERT/2026/0010', ulr_number: 'ULR/2026/0003' });
    });

    it('without ULR, a ULR number sent by the browser is not saved', async () => {
      const saved = await service.create({ ...dto, ulr_number: 'FAKE' });
      expect(saved.ulr_number).toBeUndefined();
    });

    it('needs no second database connection while the number is held', async () => {
      const instruments = (service as any).instrumentsService;
      const templates = (service as any).templateRepository;
      let open = false;
      const duringTransaction: string[] = [];
      mockDataSource.transaction.mockImplementation(async (cb: any) => {
        open = true;
        try { return await cb(mockManager); } finally { open = false; }
      });
      const watch = (name: string, target: any, method: string) => {
        const original = target[method];
        target[method] = jest.fn((...args: any[]) => { if (open) duringTransaction.push(name); return original(...args); });
      };
      watch('instrument read', instruments, 'findOne');
      watch('instrument update', instruments, 'update');
      watch('template', templates, 'findOne');
      watch('user', (service as any).userRepository, 'findOne');
      watch('drafts', (service as any).draftRepository, 'delete');
      watch('settings', (service as any).settingsService, 'findRawForAi');

      await service.create({ ...dto, template_id: 'tpl-1' });
      expect(instruments.update).toHaveBeenCalled();
      expect(duringTransaction).toEqual([]);
    });

    it('turning ULR on later gives one number, also when two people do it together', async () => {
      const existing = { id: 'cal-1', companyId: 'comp-1', created_by: { id: 'user-1' }, calibration_points: [] };
      jest.spyOn(service, 'findOne').mockImplementation(async () => ({ ...existing }) as any);
      expect((await service.update('cal-1', { ulr_enabled: true })).ulr_number).toBe('ULR/2026/0003');
      expect(numbering.next).toHaveBeenCalledWith(mockManager, 'ulr', { companyId: 'comp-1', userId: 'user-1' });

      mockManager.query.mockResolvedValue([{ ulr_number: 'ULR/2026/0003' }]); // the other person was first
      numbering.next.mockClear();
      expect((await service.update('cal-1', { ulr_enabled: true })).ulr_number).toBe('ULR/2026/0003');
      expect(numbering.next).not.toHaveBeenCalled();
    });

    it('deleting a calibration leaves the numbers of all other calibrations alone', async () => {
      const calibration = { id: 'cal-1', companyId: 'comp-1', certificate_number: 'CERT/2026/0001', approval_status: 'Reviewed' };
      mockCalibrationRepo.findOne.mockResolvedValue(calibration as any);
      await service.remove('cal-1', { userId: 'admin' }, 'typing mistake');
      expect(mockManager.update.mock.calls.map((c: any[]) => c[1])).toEqual(['cal-1']);
      expect(mockManager.update.mock.calls[0][2]).not.toHaveProperty('certificate_number');
      expect((service as any).settingsService.create).not.toHaveBeenCalled();
    });
  });

  describe('Bugs 6 and 7: the saved verdict comes from the readings', () => {
    const base: any = { instrument_id: 'inst-1', calibration_date: '2026-10-01', created_by: 'user-1', companyId: 'comp-1' };
    const measured = (reading?: number) => [{ nominal: 10, tolerance: 0.02, ascending_reading: reading, status: 'PASS' }];

    it('does not save a calibration without readings, even as an override', async () => {
      await expect(service.create({ ...base, verdict: 'PASS' })).rejects.toThrow(/reading/i);
      await expect(
        service.create({ ...base, verdict: 'PASS', is_verdict_overridden: true, calibration_points: measured() }),
      ).rejects.toThrow(/reading/i);
      expect(mockManager.save).not.toHaveBeenCalled();
      expect(numbering.next).not.toHaveBeenCalled();
    });

    it('ignores the verdict sent by the browser', async () => {
      const r = await service.create({ ...base, verdict: 'PASS', calculated_verdict: 'PASS', calibration_points: measured(12) });
      expect([r.verdict, r.calculated_verdict]).toEqual(['FAIL', 'FAIL']);
    });

    it('calculates again when readings are edited, and ignores a verdict sent on its own', async () => {
      const stored = () => ({ id: 'c1', approval_status: 'Calibration Completed', verdict: 'PASS', calculated_verdict: 'PASS', calibration_points: measured(10) });
      mockCalibrationRepo.save.mockImplementation((rec: any) => Promise.resolve({ ...rec }));
      jest.spyOn(service, 'findOne').mockImplementation(async () => stored() as any);

      expect((await service.update('c1', { verdict: 'PASS', calibration_points: measured(12) } as any)).verdict).toBe('FAIL');
      expect((await service.update('c1', { verdict: 'FAIL', calculated_verdict: 'FAIL' } as any)).verdict).toBe('PASS');
      await expect(service.update('c1', { calibration_points: measured() } as any)).rejects.toThrow(/reading/i);
      expect((await service.update('c1', { remarks: 'typo' } as any)).verdict).toBe('PASS');
    });
  });

  describe('Bug 8: approval cannot be bypassed', () => {
    const at = (approval_status: any) => {
      jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'c1', approval_status } as any);
      mockCalibrationRepo.save.mockClear();
      mockCalibrationRepo.save.mockImplementation((rec: any) => Promise.resolve({ ...rec }));
    };
    const who = { id: 'u1', name: 'Approver' };

    it('a new calibration always starts at the first stage', async () => {
      const r: any = await service.create({
        instrument_id: 'inst-1', calibration_date: '2026-10-01', created_by: 'user-1', companyId: 'comp-1',
        calibration_points: [{ nominal: 10, tolerance: 0.02, ascending_reading: 10 }],
        approval_status: 'Approved', approved_by: 'Boss', approved_by_id: 'u9', approved_by_signature: 'data:image/png;base64,x',
      } as any);
      expect(r.approval_status).toBe('Calibration Completed');
      expect(r.certificate_generated).toBe(false);
      expect([r.approved_by, r.approved_by_id, r.approved_by_signature]).toEqual([undefined, undefined, undefined]);
    });

    it.each([
      ['approve', 'Calibration Completed'],
      ['approve', 'Pending Review'],
      ['approve', 'Rejected'],
      ['approve', 'Approved'],
      ['approve', null],
      ['review', 'Rejected'],
      ['review', 'Approved'],
      ['review', 'Reviewed'],
      ['reject', 'Approved'],
      ['reject', 'Rejected'],
      ['revertStage', 'Approved'],
    ])('%s is refused when the calibration is at "%s"', async (action, stage) => {
      at(stage);
      const call = {
        approve: () => service.approve('c1', who),
        review: () => service.review('c1', who),
        reject: () => service.reject('c1', who, 'reason'),
        revertStage: () => service.revertStage('c1', 'note', 'Pending Review', who),
      }[action]!;
      await expect(call()).rejects.toThrow(ConflictException);
      expect(mockCalibrationRepo.save).not.toHaveBeenCalled();
    });

    it.each(['Approved', 'Reviewed', 'Pending Approval', 'Banana'])('a record cannot be moved to "%s" with "return stage"', async (stage) => {
      at('Rejected');
      await expect(service.revertStage('c1', 'note', stage, who)).rejects.toThrow(/stage/i);
      expect(mockCalibrationRepo.save).not.toHaveBeenCalled();
    });

    it('the normal route still works: review, then approve', async () => {
      at('Calibration Completed');
      expect((await service.review('c1', who)).approval_status).toBe('Reviewed');
      at('Reviewed');
      expect((await service.approve('c1', who)).approval_status).toBe('Approved');
      at('Reviewed');
      expect((await service.reject('c1', who, 'reason')).approval_status).toBe('Rejected');
    });
  });
});

