import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Res,
  Delete,
  UseGuards,
  Req,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Response } from 'express';
import { CalibrationService } from './calibration.service';
import { CertificateService } from './certificate.service';
import { NumberingService } from '../numbering/numbering.service';
import type { NumberKind } from '../numbering/number-format';
import { CreateCalibrationDto } from './dto/create-calibration.dto';
import * as fs from 'fs';
import * as path from 'path';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { resolveCompanyScope } from '../common/tenant';
import { TenantRecord } from '../common/tenant.decorators';
import { Instrument } from '../instruments/instrument.entity';
import { CalibrationTemplate } from '../calibration-templates/entities/calibration-template.entity';
import { ReportTemplate } from '../report-templates/entities/report-template.entity';
import { Calibration } from './calibration.entity';
import { CalibrationDraft } from './calibration-draft.entity';

@UseGuards(AuthGuard('jwt'), PermissionsGuard)
@Controller('api/calibrations')
export class CalibrationController {
  constructor(
    private readonly calibrationService: CalibrationService,
    private readonly certificateService: CertificateService,
    private readonly numbering: NumberingService,
  ) {}

  @Post()
  @RequirePermission('calibrations', 'create')
  @TenantRecord(Instrument, { in: 'body', key: 'instrument_id' })
  @TenantRecord(CalibrationTemplate, { in: 'body', key: 'template_id', allowShared: true })
  async create(@Body() dto: CreateCalibrationDto, @Req() req: any) {
    if (!req.user?.isSuperAdmin) {
      dto.companyId = resolveCompanyScope(req.user);
      dto.created_by = req.user.userId;
    }
    return this.calibrationService.create(dto);
  }

  @Get('signatories')
  @RequirePermission('calibrations', 'view')
  async getSignatories(@Req() req: any, @Query('companyId') queryCompanyId?: string) {
    const isSuperAdmin = !!req?.user?.isSuperAdmin;
    const effectiveCompanyId = isSuperAdmin ? (queryCompanyId || req?.user?.companyId) : req?.user?.companyId;
    return this.calibrationService.getSignatories(effectiveCompanyId);
  }

  @Get('eligibility/:instrumentId')
  @TenantRecord(Instrument, { key: 'instrumentId' })
  async getEligibility(@Param('instrumentId') instrumentId: string) {
    return this.calibrationService.getCalibrationEligibility(instrumentId);
  }

  @Get('latest/:instrumentId')
  @TenantRecord(Instrument, { key: 'instrumentId' })
  async getLatest(@Param('instrumentId') instrumentId: string) {
    return this.calibrationService.getLatestByInstrument(instrumentId);
  }

  // ── Drafts ──
  @Get('drafts/instrument/:instrumentId')
  async getDraftByInstrument(@Req() req: any, @Param('instrumentId') instrumentId: string) {
    const userId = req.user?.userId || req.user?.id || req.user?.sub;
    return this.calibrationService.getDraftByInstrument(userId, instrumentId);
  }

  @Delete('drafts/instrument/:instrumentId')
  async deleteDraftsByInstrument(@Req() req: any, @Param('instrumentId') instrumentId: string) {
    const userId = req.user?.userId || req.user?.id || req.user?.sub;
    return this.calibrationService.deleteDraftsByInstrument(userId, instrumentId);
  }

  @Get('drafts/:userId')
  async getAllDrafts(@Param('userId') userId: string, @Req() req: any) {
    const callerId = req.user?.userId || req.user?.id;
    if (!req.user?.isSuperAdmin && userId !== callerId) {
      throw new ForbiddenException('Cannot view drafts of another user');
    }
    return this.calibrationService.getAllDrafts(userId);
  }

  @Get('draft/:id')
  @TenantRecord(CalibrationDraft, { via: 'user' })
  async getDraft(@Param('id') id: string) {
    return this.calibrationService.getDraft(id);
  }

  @Post('draft')
  @TenantRecord(CalibrationDraft, { in: 'body', key: 'draftId', via: 'user' })
  async saveDraft(@Body() body: { userId: string; data: any; draftId?: string }, @Req() req: any) {
    const callerId = req.user?.userId || req.user?.id;
    const effectiveUserId = req.user?.isSuperAdmin ? (body.userId || callerId) : callerId;
    return this.calibrationService.saveDraft(effectiveUserId, body.data, body.draftId);
  }

  @Delete('draft/:id')
  @TenantRecord(CalibrationDraft, { via: 'user' })
  async deleteDraft(@Param('id') id: string) {
    return this.calibrationService.deleteDraft(id);
  }

  @Get()
  @RequirePermission('calibrations', 'view')
  async findAll(
    @Req() req: any,
    @Query('userId') userId?: string,
    @Query('companyId') companyId?: string,
    @Query('instrumentId') instrumentId?: string,
    @Query('calibrationType') calibrationType?: string,
    @Query('verdict') verdict?: string,
    @Query('pendingCertsOnly') pendingCertsOnly?: string,
    @Query('approvalStatus') approvalStatus?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('search') search?: string,
    @Query('latestOnly') latestOnly?: string,
    @Query('page') page: string = '1',
    @Query('pageSize') pageSize: string = '10',
  ) {
    const isSuperAdmin = !!req?.user?.isSuperAdmin;
    const effectiveCompanyId = isSuperAdmin ? (companyId || req?.user?.companyId) : req?.user?.companyId;
    const effectiveUserId = isSuperAdmin ? (userId || req?.user?.userId || req?.user?.id) : (req?.user?.userId || req?.user?.id);

    return this.calibrationService.findAll({
      userId: effectiveUserId,
      companyId: effectiveCompanyId,
      instrumentId,
      calibrationType,
      verdict,
      pendingCertsOnly,
      approvalStatus,
      dateFrom,
      dateTo,
      search,
      latestOnly,
      page: parseInt(page, 10),
      pageSize: parseInt(pageSize, 10),
    });
  }

  @Post(':id/review')
  @TenantRecord(Calibration)
  @RequirePermission('calibration_approvals', 'edit')
  async review(
    @Param('id') id: string,
    @Body()
    body: {
      reviewerId?: string;
      reviewerName?: string;
      reviewerDesignation?: string;
      signature?: string;
      remarks?: string;
    },
    @Req() req: any,
  ) {
    const reviewerId = body.reviewerId || req?.user?.userId || req?.user?.id;
    const reviewerName = body.reviewerName || req?.user?.name || 'Reviewed By';
    const reviewerDesignation = body.reviewerDesignation || 'Reviewed By';

    return this.calibrationService.review(
      id,
      { id: reviewerId, name: reviewerName, designation: reviewerDesignation },
      body.signature,
      body.remarks,
    );
  }

  @Post(':id/approve')
  @TenantRecord(Calibration)
  @RequirePermission('calibration_approvals', 'edit')
  async approve(
    @Param('id') id: string,
    @Body()
    body: {
      approverId?: string;
      reviewerId?: string;
      approverName?: string;
      reviewerName?: string;
      approverDesignation?: string;
      reviewerDesignation?: string;
      signature?: string;
      remarks?: string;
      approverRemarks?: string;
    },
    @Req() req: any,
  ) {
    const approverId = body.approverId || body.reviewerId || req?.user?.userId || req?.user?.id;
    const approverName = body.approverName || body.reviewerName || req?.user?.name || 'Approved By';
    const approverDesignation = body.approverDesignation || body.reviewerDesignation || 'Approved By';
    const remarks = body.approverRemarks || body.remarks;

    return this.calibrationService.approve(
      id,
      { id: approverId, name: approverName, designation: approverDesignation },
      body.signature,
      remarks,
    );
  }

  @Post(':id/reject')
  @TenantRecord(Calibration)
  @RequirePermission('calibration_approvals', 'edit')
  async reject(
    @Param('id') id: string,
    @Body()
    body: {
      reviewerId?: string;
      userId?: string;
      reviewerName?: string;
      userName?: string;
      rejectionReason: string;
    },
    @Req() req: any,
  ) {
    const userId = body.reviewerId || body.userId || req?.user?.userId || req?.user?.id;
    const userName = body.reviewerName || body.userName || req?.user?.name || 'Reviewer / Approver';

    return this.calibrationService.reject(
      id,
      { id: userId, name: userName },
      body.rejectionReason,
    );
  }

  @Post(':id/revert-stage')
  @TenantRecord(Calibration)
  @RequirePermission('calibration_approvals', 'edit')
  async revertStage(
    @Param('id') id: string,
    @Body() body: { note: string; targetStage?: string },
    @Req() req: any,
  ) {
    if (!body?.note || !body.note.trim()) {
      throw new BadRequestException('Note is required to move certificate back to previous stage');
    }
    return this.calibrationService.revertStage(
      id,
      body.note.trim(),
      body.targetStage || 'Pending Review',
      req?.user,
    );
  }


  @Get('approval-stats')
  async getApprovalStats(
    @Req() req: any,
    @Query('companyId') companyId?: string,
    @Query('userId') userId?: string,
  ) {
    const isSuperAdmin = !!req?.user?.isSuperAdmin;
    const effectiveCompanyId = isSuperAdmin ? (companyId || req?.user?.companyId) : req?.user?.companyId;
    const effectiveUserId = isSuperAdmin ? (userId || req?.user?.userId || req?.user?.id) : (req?.user?.userId || req?.user?.id);

    return this.calibrationService.getApprovalStats(effectiveUserId, effectiveCompanyId);
  }

  @Get('stats/:userId')
  @RequirePermission('calibrations', 'view')
  async getStats(@Param('userId') userId: string, @Req() req: any) {
    return this.calibrationService.getStats(req.user?.isSuperAdmin ? userId : req.user.userId);
  }

  @Get('next-numbers/:userId')
  @RequirePermission('calibrations', 'create')
  async getNextNumbers(
    @Param('userId') userId: string,
    @Query('companyId') companyId: string,
    @Req() req: any,
  ) {
    return this.numbering.preview(
      req.user?.isSuperAdmin ? { userId, companyId } : this.numberOwner(req),
    );
  }

  /** Counters of the caller's own company, for the settings screen. */
  @Get('number-counter')
  @RequirePermission('settings', 'view')
  async getNumberCounter(@Req() req: any) {
    return this.numbering.preview(this.numberOwner(req));
  }

  @Post('number-counter')
  @RequirePermission('settings', 'edit')
  async setNumberCounter(@Body() body: { kind: NumberKind; lastNumber: number }, @Req() req: any) {
    if (body?.kind !== 'cert' && body?.kind !== 'ulr') throw new BadRequestException('Unknown kind of number.');
    await this.numbering.setLastNumber(body.kind, body.lastNumber, this.numberOwner(req));
    return this.numbering.preview(this.numberOwner(req));
  }

  private numberOwner(req: any) {
    return { userId: req.user.userId, companyId: resolveCompanyScope(req.user) || undefined };
  }

  @Get('instrument/:instrumentId')
  @TenantRecord(Instrument, { key: 'instrumentId' })
  @RequirePermission('calibrations', 'view')
  async findByInstrument(@Param('instrumentId') instrumentId: string) {
    return this.calibrationService.findByInstrument(instrumentId);
  }

  @Get(':id')
  @TenantRecord(Calibration)
  @RequirePermission('calibrations', 'view')
  async findOne(@Param('id') id: string) {
    return this.calibrationService.findOne(id);
  }

  @Put(':id')
  @TenantRecord(Calibration)
  @TenantRecord(CalibrationTemplate, { in: 'body', key: 'template_id', allowShared: true })
  @TenantRecord(CalibrationTemplate, { in: 'body', key: 'dto.template_id', allowShared: true })
  @RequirePermission('calibrations', 'edit')
  async update(
    @Param('id') id: string,
    @Body() body: { dto: any; editedByUserId?: string; editedByName?: string },
    @Req() req: any,
  ) {
    const user = req.user || {};
    const dto = body.dto || body;
    return this.calibrationService.update(
      id,
      dto,
      body.editedByUserId || user.userId || user.id,
      body.editedByName || user.name,
    );
  }

  @Get(':id/audit-logs')
  @TenantRecord(Calibration)
  @RequirePermission('calibrations', 'view')
  async getAuditLogs(@Param('id') id: string) {
    return this.calibrationService.getAuditLogs(id);
  }

  @Delete(':id')
  @TenantRecord(Calibration)
  @RequirePermission('calibrations', 'delete')
  async remove(
    @Param('id') id: string,
    @Req() req: any,
    @Query('reason') queryReason?: string,
    @Body('reason') bodyReason?: string,
  ) {
    const reason = bodyReason || queryReason;
    return this.calibrationService.remove(id, req.user, reason);
  }

  private async generateAndStoreCertificatePdf(
    calibration: any,
    req: any,
    templateId: string | undefined,
    fileName: string,
  ): Promise<Buffer> {
    const user = req?.user || {};
    const resolvedCompanyId =
      calibration.companyId ||
      calibration.company?.id ||
      calibration.instrument?.companyId ||
      calibration.created_by?.companyId ||
      user.companyId;

    const userId = calibration.created_by?.id || user.userId || user.id;
    const pdfBuffer = await this.certificateService.generateCertificate(
      calibration,
      userId,
      templateId,
      resolvedCompanyId,
    );

    const uploadsDir = path.join(process.cwd(), 'uploads', 'certificates');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    const filePath = path.join(uploadsDir, fileName);
    fs.writeFileSync(filePath, pdfBuffer);

    const fileUrl = `/uploads/certificates/${fileName}`;
    await this.calibrationService.markCertificateGenerated(calibration.id, fileUrl);

    return pdfBuffer;
  }

  /**
   * Generate and download a calibration certificate PDF.
   * ULR gate: if calibration.ulr_enabled is false and no ulr_number, return 403.
   */
  @Post(':id/certificate')
  @TenantRecord(Calibration)
  @TenantRecord(ReportTemplate, { in: 'query', key: 'templateId' })
  @TenantRecord(CalibrationTemplate, { in: 'query', key: 'templateId', allowShared: true })
  @RequirePermission('calibrations', 'view')
  async generateCertificate(
    @Param('id') id: string,
    @Query('templateId') templateId?: string,
    @Res() res?: any,
    @Req() req?: any,
  ) {
    const calibration = await this.calibrationService.findOne(id);
    const certNumSafe = (calibration.certificate_number || 'CERT').replace(/[\/\\]/g, '-');
    const fileName = `cert-${certNumSafe}-${calibration.id.slice(0, 8)}-${Date.now()}.pdf`;
    const pdfBuffer = await this.generateAndStoreCertificatePdf(
      calibration,
      req,
      templateId,
      fileName,
    );

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Content-Length': pdfBuffer.length.toString(),
    });
    res.end(pdfBuffer);
  }

  @Get(':id/certificate/download')
  @TenantRecord(Calibration)
  @TenantRecord(ReportTemplate, { in: 'query', key: 'templateId' })
  @TenantRecord(CalibrationTemplate, { in: 'query', key: 'templateId', allowShared: true })
  @RequirePermission('calibrations', 'view')
  async downloadCertificate(
    @Param('id') id: string,
    @Query('templateId') templateId?: string,
    @Res() res?: any,
    @Req() req?: any,
  ) {
    const calibration = await this.calibrationService.findOne(id);
    if (!calibration) {
      return res.status(404).json({ error: 'Calibration not found.' });
    }

    const certNumSafe = (calibration.certificate_number || 'CERT').replace(/[\/\\]/g, '-');
    // Certificate numbers repeat between companies, so the stored file also carries the record id
    const fileName = `Certificate-${certNumSafe}-${calibration.id.slice(0, 8)}.pdf`;
    const pdfBuffer = await this.generateAndStoreCertificatePdf(
      calibration,
      req,
      templateId,
      fileName,
    );

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="Certificate-${certNumSafe}.pdf"`,
      'Content-Length': pdfBuffer.length.toString(),
    });
    res.end(pdfBuffer);
  }
}
