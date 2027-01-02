jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
}));

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import PdfPrinter from 'pdfmake';
import { CertificateService } from './certificate.service';
import { CalibrationController } from './calibration.controller';
import { NumberingService } from '../numbering/numbering.service';
import { CalibrationService } from './calibration.service';
import { Calibration } from './calibration.entity';
import { TENANT_RECORD_KEY } from '../common/tenant.decorators';
import { SettingsService } from '../settings/settings.service';
import { ReportTemplatesService } from '../report-templates/report-templates.service';
import { User } from '../users/user.entity';
import { CalibrationTemplate } from '../calibration-templates/entities/calibration-template.entity';
import { PermissionsGuard } from '../auth/permissions.guard';
import { createMockRepository } from '../../test/utils/repository.mock';

describe('CertificateService & CalibrationController (Company Certificate Config)', () => {
  let service: CertificateService;
  let controller: CalibrationController;
  let mockSettingsService: any;
  let mockCalibrationService: any;
  let mockReportTemplatesService: any;
  let mockTemplateRepo: ReturnType<typeof createMockRepository>;

  const atIndiaCompanyConfig = {
    headerCompanyName: 'AT India',
    headerCompanySubtitle: '(CALIBRATION LABORATORY)',
    footerLine1: 'AT-IA In House Calibration',
    footerLine2: 'Plot no - 33 & 34, Bidadi Industrial Area, Bidadi, Karnataka - 562 109.',
    footerLine3: 'Email: shivakumar.p@atiautoparts.co.in | Phone: +91 7022093234',
  };

  beforeEach(async () => {
    mockSettingsService = {
      findOne: jest.fn(),
      findOneByUserId: jest.fn(),
    };
    mockReportTemplatesService = {
      findOne: jest.fn(),
    };
    mockCalibrationService = {
      findOne: jest.fn(),
      markCertificateGenerated: jest.fn().mockResolvedValue({}),
    };
    mockTemplateRepo = createMockRepository();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CalibrationController],
      providers: [
        CertificateService,
        { provide: CalibrationService, useValue: mockCalibrationService },
        { provide: NumberingService, useValue: {} },
        { provide: SettingsService, useValue: mockSettingsService },
        { provide: ReportTemplatesService, useValue: mockReportTemplatesService },
        { provide: getRepositoryToken(User), useValue: createMockRepository() },
        { provide: getRepositoryToken(CalibrationTemplate), useValue: mockTemplateRepo },
      ],
    })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    service = module.get<CertificateService>(CertificateService);
    controller = module.get<CalibrationController>(CalibrationController);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('applies latest company certificateConfig for old calibrations created by a different company user', async () => {
    mockSettingsService.findOne.mockResolvedValue({
      userId: 'admin-user-1',
      companyId: 'comp-at-india',
      certificateConfig: atIndiaCompanyConfig,
    });
    mockSettingsService.findOneByUserId.mockResolvedValue(null);

    const createPdfSpy = jest.spyOn(PdfPrinter.prototype, 'createPdfKitDocument');

    const oldCalibration: any = {
      id: 'cal-old-001',
      certificate_number: 'CAL/CERT/2026/00029',
      companyId: 'comp-at-india',
      created_by: { id: 'old-tech-user', companyId: 'comp-at-india', name: 'Manju T P' },
      calibration_date: new Date('2026-03-10'),
      verdict: 'PASS',
      approval_status: 'Approved',
      calibration_points: [
        { point_number: 1, nominal: 10, ascending_reading: 10.001, error: 0.001, unit: 'mm', tolerance: 0.005, status: 'PASS' },
      ],
      instrument: {
        name: 'Vernier Caliper',
        id_code: 'VC-001',
        least_count: '0.01 mm',
        device_type: 'Instrument',
        companyId: 'comp-at-india',
      },
    };

    const pdfBuffer = await service.generateCertificate(oldCalibration, 'old-tech-user');

    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.slice(0, 5).toString('utf8')).toBe('%PDF-');
    expect(mockSettingsService.findOne).toHaveBeenCalledWith('old-tech-user', 'comp-at-india');
    expect(mockSettingsService.findOneByUserId).not.toHaveBeenCalled();

    const docDef: any = createPdfSpy.mock.calls[0][0];
    const headerStr = JSON.stringify(docDef.header(1, 1));
    const footerStr = JSON.stringify(docDef.footer(1, 1));

    expect(headerStr).toContain('AT India');
    expect(footerStr).toContain('AT-IA In House Calibration');
    expect(footerStr).toContain('Bidadi Industrial Area');
    expect(footerStr).toContain('shivakumar.p@atiautoparts.co.in');
    expect(footerStr).not.toContain('440024');
    expect(footerStr).not.toContain('info@gaugemaster.com');
  });

  it('passes companyId and created_by/user fallback when downloading certificate through controller and blocks cross-tenant access', async () => {
    const oldCalibration: any = {
      id: 'cal-old-002',
      certificate_number: 'CAL/CERT/2026/00043',
      companyId: 'comp-at-india',
      created_by: { id: 'old-tech-user', companyId: 'comp-at-india' },
      instrument: { companyId: 'comp-at-india' },
    };
    mockCalibrationService.findOne.mockResolvedValue(oldCalibration);

    const genSpy = jest
      .spyOn(service, 'generateCertificate')
      .mockResolvedValue(Buffer.from('%PDF-1.4\n%mock\n'));

    const res: any = {
      set: jest.fn(),
      end: jest.fn(),
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await controller.downloadCertificate(
      'cal-old-002',
      undefined,
      res,
      { user: { id: 'current-admin', companyId: 'comp-at-india', isSuperAdmin: false } },
    );

    expect(genSpy).toHaveBeenCalledWith(
      oldCalibration,
      'old-tech-user',
      undefined,
      'comp-at-india',
    );
    expect(res.end).toHaveBeenCalled();

    // Other companies are stopped by the TenantInterceptor, which reads this rule from the route
    const rules = Reflect.getMetadata(TENANT_RECORD_KEY, CalibrationController.prototype.downloadCertificate);
    expect(rules).toContainEqual({ entity: Calibration, in: 'params', key: 'id' });
  });

  it('always displays Reviewed By and Approved By instead of Quality Head / Technical Director / Reviewer / Approver designations', async () => {
    mockSettingsService.findOne.mockResolvedValue({
      userId: 'admin-user-1',
      companyId: 'comp-at-india',
      certificateConfig: atIndiaCompanyConfig,
    });
    const createPdfSpy = jest.spyOn(PdfPrinter.prototype, 'createPdfKitDocument');

    // Case 1: Reviewed only (not yet approved) with legacy designation values
    const reviewedOnlyCal: any = {
      id: 'cal-rev-only',
      certificate_number: 'CAL/CERT/2026/00366',
      companyId: 'comp-at-india',
      approval_status: 'Reviewed',
      calibrated_by: 'Iviewsense',
      calibrated_by_designation: 'Admin',
      reviewed_by: 'Iviewsense',
      reviewed_by_designation: 'Quality Head',
      approved_by: null,
      approved_by_designation: 'Technical Director',
      calibration_date: new Date('2026-12-02'),
      verdict: 'PASS',
      calibration_points: [],
      instrument: { name: 'Plunger Type Dial', id_code: 'ADTY19', companyId: 'comp-at-india' },
    };

    await service.generateCertificate(reviewedOnlyCal, 'admin-user-1', undefined, 'comp-at-india');
    const revFooter: any = createPdfSpy.mock.calls[0][0].footer(1, 1);
    const revCols = revFooter.stack[0].table.body[0];

    expect(revCols[0].stack[1].text).toBe('Iviewsense');
    expect(revCols[0].stack[2].text).toBe('Admin');
    expect(revCols[1].stack[1].text).toBe('Iviewsense');
    expect(revCols[1].stack[2].text).toBe('Reviewed By');
    expect(revCols[2].stack[1].text).toBe('Approved By');
    expect(revCols[2].stack[2].text).toBe(' ');

    const revFooterJson = JSON.stringify(revFooter);
    expect(revFooterJson).not.toContain('Quality Head');
    expect(revFooterJson).not.toContain('Technical Director');
    expect(revFooterJson).not.toContain('Calibration Reviewer');
    expect(revFooterJson).not.toContain('Quality Manager');

    // Case 2: Approved with legacy approver designation
    const approvedCal: any = {
      ...reviewedOnlyCal,
      id: 'cal-approved',
      approval_status: 'Approved',
      approved_by: 'Nagesh Nuggekeri',
      approved_by_designation: 'AGM-Quality',
    };

    await service.generateCertificate(approvedCal, 'admin-user-1', undefined, 'comp-at-india');
    const appFooter: any = createPdfSpy.mock.calls[1][0].footer(1, 1);
    const appCols = appFooter.stack[0].table.body[0];

    expect(appCols[1].stack[1].text).toBe('Iviewsense');
    expect(appCols[1].stack[2].text).toBe('Reviewed By');
    expect(appCols[2].stack[1].text).toBe('Nagesh Nuggekeri');
    expect(appCols[2].stack[2].text).toBe('Approved By');
  });

  it('re-evaluates stale "-" status cells when status column has an active formula (code-only healing for saved records)', async () => {
    mockSettingsService.findOne.mockResolvedValue({
      userId: 'admin-user-1',
      companyId: 'comp-at-india',
      certificateConfig: atIndiaCompanyConfig,
    });
    const createPdfSpy = jest.spyOn(PdfPrinter.prototype, 'createPdfKitDocument');

    const calWithStaleDash: any = {
      id: 'cal-flatness-00367',
      certificate_number: 'CAL/CERT/2026/00367',
      companyId: 'comp-at-india',
      calibration_date: new Date('2026-11-23'),
      verdict: 'PASS',
      approval_status: 'Calibration Completed',
      is_canvas_template: true,
      layout_blocks: [
        {
          id: 'table_1',
          type: 'table_grid',
          title: 'Calibration measuring anvils',
          tolerance: 0.005,
          decimal_places: 3,
          columns: [
            { id: 'sl_no', type: 'number', label: 'SL.NO.' },
            { id: 'std_value', type: 'number', label: 'Std.value in mm' },
            { id: 'read_1', type: 'reading', label: '1' },
            { id: 'read_2', type: 'reading', label: '2' },
            { id: 'avg', type: 'formula', label: 'Avg', formula: '(read_1 + read_2) / 2' },
            {
              id: 'judgement',
              role: 'JUDGEMENT',
              type: 'status',
              label: 'Judgement',
              formula: 'IF(ISBLANK(avg), "-", IF(ABS(error) <= tolerance, "PASS", "FAIL"))',
            },
          ],
          rows: [
            { sl_no: '1', std_value: '25.000', read_1: '', read_2: '', avg: '-', judgement: '-', status: '-' },
          ],
        },
        {
          id: 'split_row_1',
          type: 'split_row',
          children: [
            {
              id: 'table_2',
              type: 'table_grid',
              title: 'Flatness of the anvils',
              tolerance: 0.001,
              decimal_places: 4,
              columns: [
                { id: 'std_spec', role: 'SPECIFICATION', type: 'nominal', label: 'Std spec.' },
                { id: 'actual', role: 'READING', type: 'reading', label: 'Actual' },
                { id: 'error', role: 'CALCULATED', type: 'formula', label: 'Error', formula: 'actual - std_spec' },
                {
                  id: 'judge',
                  role: 'JUDGEMENT',
                  type: 'status',
                  label: 'Judge.',
                  formula: 'IF(ISBLANK(avg), "-", IF(ABS(error) <= tolerance, "PASS", "FAIL"))',
                },
              ],
              rows: [
                { std_spec: '0.0000', actual: '0.0010', error: '+0.0010', judge: '-', status: '-', judgement: '-' },
              ],
            },
          ],
        },
      ],
      instrument: {
        name: 'Digital External Micrometer',
        id_code: '45126833',
        least_count: '0.001mm',
        device_type: 'Instrument',
        companyId: 'comp-at-india',
      },
    };

    const pdfBuffer = await service.generateCertificate(calWithStaleDash, 'admin-user-1', undefined, 'comp-at-india');
    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);

    const docDefStr = JSON.stringify(createPdfSpy.mock.calls[0][0].content);
    expect(docDefStr).toContain('Flatness of the anvils');
    expect(docDefStr).toContain('"PASS"');
    expect(docDefStr).not.toContain('"OK"');
  });

  describe('Standard Reference column visibility (Company default + Template override)', () => {
    const baseCal: any = {
      id: 'cal-std-ref-1',
      certificate_number: 'CAL/CERT/2026/00367',
      template_id: 'tpl-1',
      companyId: 'comp-at-india',
      calibration_date: new Date('2026-11-23'),
      verdict: 'PASS',
      approval_status: 'Approved',
      standard_reference: 'Standard calibration per ISO/IEC 17025',
      calibration_points: [
        { point_number: 1, nominal: 25, ascending_reading: 25.001, error: 0.001, unit: 'mm', tolerance: 0.005, status: 'PASS' },
      ],
      instrument: {
        name: 'Digital External Micrometer',
        id_code: '45126833',
        least_count: '0.001mm',
        device_type: 'Instrument',
        companyId: 'comp-at-india',
      },
    };

    const extractProcedureTable = (content: any[]): any => {
      return content.find(
        (node) =>
          node?.table?.body &&
          Array.isArray(node.table.body[0]) &&
          node.table.body[0].some((cell: any) => cell?.text === 'Procedure No, Name & Rev-Date'),
      );
    };

    it('hides Standard Reference column by default (company flag unset/false, template null) and expands to 3 columns', async () => {
      mockSettingsService.findOne.mockResolvedValue({
        userId: 'admin-1',
        companyId: 'comp-at-india',
        certificateConfig: { ...atIndiaCompanyConfig },
      });
      mockTemplateRepo.findOne.mockResolvedValue({ id: 'tpl-1', show_standard_reference: null });
      const createPdfSpy = jest.spyOn(PdfPrinter.prototype, 'createPdfKitDocument');

      await service.generateCertificate(baseCal, 'admin-1', undefined, 'comp-at-india');

      const docDef = createPdfSpy.mock.calls[0][0];
      const procTable = extractProcedureTable(docDef.content as any[]);
      expect(procTable).toBeDefined();
      expect(procTable.table.widths).toHaveLength(3);
      expect(procTable.table.body[0]).toHaveLength(3);
      expect(procTable.table.body[1]).toHaveLength(3);
      expect(procTable.table.body[2]).toHaveLength(3);
      expect(procTable.table.body[2][0].colSpan).toBe(3);
      expect(JSON.stringify(procTable)).not.toContain('Standard Reference');
      expect(JSON.stringify(procTable)).not.toContain('ISO/IEC 17025');
    });

    it('shows Standard Reference column when company is OFF but template override is true (Always Show)', async () => {
      mockSettingsService.findOne.mockResolvedValue({
        userId: 'admin-1',
        companyId: 'comp-at-india',
        certificateConfig: { ...atIndiaCompanyConfig, showStandardReference: false },
      });
      mockTemplateRepo.findOne.mockResolvedValue({ id: 'tpl-1', show_standard_reference: true });
      const createPdfSpy = jest.spyOn(PdfPrinter.prototype, 'createPdfKitDocument');

      await service.generateCertificate(baseCal, 'admin-1', undefined, 'comp-at-india');

      const docDef = createPdfSpy.mock.calls[0][0];
      const procTable = extractProcedureTable(docDef.content as any[]);
      expect(procTable.table.widths).toHaveLength(4);
      expect(procTable.table.body[0]).toHaveLength(4);
      expect(procTable.table.body[1]).toHaveLength(4);
      expect(procTable.table.body[2]).toHaveLength(4);
      expect(procTable.table.body[2][0].colSpan).toBe(4);
      expect(JSON.stringify(procTable)).toContain('Standard Reference');
      expect(JSON.stringify(procTable)).toContain('ISO/IEC 17025');
    });

    it('shows Standard Reference column when company is ON and template inherits (null)', async () => {
      mockSettingsService.findOne.mockResolvedValue({
        userId: 'admin-1',
        companyId: 'comp-at-india',
        certificateConfig: { ...atIndiaCompanyConfig, showStandardReference: true },
      });
      mockTemplateRepo.findOne.mockResolvedValue({ id: 'tpl-1', show_standard_reference: null });
      const createPdfSpy = jest.spyOn(PdfPrinter.prototype, 'createPdfKitDocument');

      await service.generateCertificate(baseCal, 'admin-1', undefined, 'comp-at-india');

      const docDef = createPdfSpy.mock.calls[0][0];
      const procTable = extractProcedureTable(docDef.content as any[]);
      expect(procTable.table.body[0]).toHaveLength(4);
      expect(JSON.stringify(procTable)).toContain('Standard Reference');
    });

    it('hides Standard Reference column when company is ON but template override is false (Always Hide)', async () => {
      mockSettingsService.findOne.mockResolvedValue({
        userId: 'admin-1',
        companyId: 'comp-at-india',
        certificateConfig: { ...atIndiaCompanyConfig, showStandardReference: true },
      });
      mockTemplateRepo.findOne.mockResolvedValue({ id: 'tpl-1', show_standard_reference: false });
      const createPdfSpy = jest.spyOn(PdfPrinter.prototype, 'createPdfKitDocument');

      await service.generateCertificate(baseCal, 'admin-1', undefined, 'comp-at-india');

      const docDef = createPdfSpy.mock.calls[0][0];
      const procTable = extractProcedureTable(docDef.content as any[]);
      expect(procTable.table.body[0]).toHaveLength(3);
      expect(procTable.table.body[2][0].colSpan).toBe(3);
      expect(JSON.stringify(procTable)).not.toContain('Standard Reference');
    });
  });
});
