import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Res,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  ForbiddenException,
  UseGuards,
  Req,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CalibrationTemplatesService } from './calibration-templates.service';
import { CreateCalibrationTemplateDto } from './dto/create-calibration-template.dto';
import { UpdateCalibrationTemplateDto } from './dto/update-calibration-template.dto';
import { BulkDeleteCalibrationTemplatesDto } from './dto/bulk-delete-calibration-templates.dto';
import { TemplateExportService } from './services/template-export.service';
import { TemplateImportService } from './services/template-import.service';
import { TemplateAuditLogService } from './services/template-audit-log.service';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { resolveCompanyScope } from '../common/tenant';
import { TenantRecord } from '../common/tenant.decorators';
import { CalibrationTemplate } from './entities/calibration-template.entity';

@UseGuards(AuthGuard('jwt'), PermissionsGuard)
@Controller('api/calibration-templates')
export class CalibrationTemplatesController {
  constructor(
    private readonly templatesService: CalibrationTemplatesService,
    private readonly exportService: TemplateExportService,
    private readonly importService: TemplateImportService,
    private readonly auditLogService: TemplateAuditLogService,
  ) {}

  @Post()
  @RequirePermission('templates', 'create')
  async create(@Body() dto: CreateCalibrationTemplateDto, @Req() req: any) {
    dto.companyId = resolveCompanyScope(req.user, dto.companyId);
    dto.userId = (req.user.isSuperAdmin && dto.userId) || req.user.userId;
    return this.templatesService.create(dto);
  }

  @Get()
  @RequirePermission('templates', 'view')
  async findAll(
    @Req() req: any,
    @Query('userId') userId?: string,
    @Query('companyId') companyId?: string,
    @Query('calibrationType') calibrationType?: string,
  ) {
    const isSuperAdmin = !!req.user?.isSuperAdmin;
    const effectiveCompanyId = isSuperAdmin ? (companyId || req.user?.companyId) : req.user?.companyId;
    const effectiveUserId = isSuperAdmin ? (userId || req.user?.userId || req.user?.id) : (req.user?.userId || req.user?.id);
    return this.templatesService.findAll({ userId: effectiveUserId, companyId: effectiveCompanyId, calibrationType });
  }

  @Post('export')
  @TenantRecord(CalibrationTemplate, { in: 'body', key: 'templateIds', allowShared: true })
  @RequirePermission('template_export', 'view')
  async exportTemplates(
    @Body() body: { templateIds?: string[]; companyId?: string; userId?: string; userName?: string },
    @Res() res: Response,
    @Req() req: any,
  ) {
    const { zipBuffer, filename, count } = await this.exportService.exportTemplates({
      ...body,
      companyId: resolveCompanyScope(req.user, body.companyId),
      userId: req.user.userId,
      userName: req.user.name,
    });

    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': zipBuffer.length.toString(),
      'X-Template-Count': count.toString(),
    });

    return res.status(200).send(zipBuffer);
  }

  @Post('import/validate')
  @RequirePermission('template_import', 'create')
  @UseInterceptors(FileInterceptor('file'))
  async validateImport(
    @UploadedFile() file?: any,
    @Body('fileBase64') fileBase64?: string,
    @Body('companyId') companyId?: string,
    @Req() req?: any,
  ) {
    let buffer: Buffer;
    if (file) {
      buffer = file.buffer;
    } else if (fileBase64) {
      const cleanBase64 = fileBase64.replace(/^data:.*?;base64,/, '');
      buffer = Buffer.from(cleanBase64, 'base64');
    } else {
      throw new BadRequestException('No template package file uploaded.');
    }

    return this.importService.validatePackage(buffer, resolveCompanyScope(req.user, companyId));
  }

  @Post('import')
  @RequirePermission('template_import', 'create')
  @UseInterceptors(FileInterceptor('file'))
  async importTemplates(
    @UploadedFile() file?: any,
    @Body('fileBase64') fileBase64?: string,
    @Body('duplicateStrategy') duplicateStrategy: any = 'SKIP',
    @Body('companyId') companyId?: string,
    @Body('userId') userId?: string,
    @Body('userName') userName?: string,
    @Req() req?: any,
  ) {
    let buffer: Buffer;
    if (file) {
      buffer = file.buffer;
    } else if (fileBase64) {
      const cleanBase64 = fileBase64.replace(/^data:.*?;base64,/, '');
      buffer = Buffer.from(cleanBase64, 'base64');
    } else {
      throw new BadRequestException('No template package file uploaded.');
    }

    return this.importService.importTemplates({
      fileBuffer: buffer,
      duplicateStrategy,
      targetCompanyId: resolveCompanyScope(req.user, companyId),
      userId: req.user.userId,
      userName: req.user.name,
    });
  }

  @Get('audit-logs')
  @RequirePermission('templates', 'view')
  async getAuditLogs(@Req() req: any, @Query('companyId') companyId?: string) {
    const isSuperAdmin = !!req.user?.isSuperAdmin;
    const effectiveCompanyId = isSuperAdmin ? (companyId || req.user?.companyId) : req.user?.companyId;
    return this.auditLogService.findAll(effectiveCompanyId);
  }

  @Post('bulk-delete')
  @TenantRecord(CalibrationTemplate, { in: 'body', key: 'ids', allowShared: true })
  @RequirePermission('templates', 'delete')
  async bulkRemove(
    @Body() dto: BulkDeleteCalibrationTemplatesDto,
    @Req() req: any,
  ) {
    return this.templatesService.bulkRemove(dto, req.user);
  }

  @Get(':id')
  @TenantRecord(CalibrationTemplate, { allowShared: true })
  @RequirePermission('templates', 'view')
  async findOne(@Param('id') id: string) {
    return this.templatesService.findOne(id);
  }

  @Put(':id')
  @TenantRecord(CalibrationTemplate, { allowShared: true })
  @RequirePermission('templates', 'edit')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateCalibrationTemplateDto,
    @Req() req: any,
  ) {
    const template = await this.templatesService.findOne(id);
    if (!template.companyId && !req.user.isSuperAdmin) {
      // Saving would take the shared template away from every other company
      throw new ForbiddenException(
        'This is a shared system template and cannot be changed. Save it under a new name instead.',
      );
    }
    if (!req.user.isSuperAdmin) {
      dto.companyId = req.user.companyId;
    }
    return this.templatesService.update(id, dto);
  }

  @Delete(':id')
  @TenantRecord(CalibrationTemplate, { allowShared: true })
  @RequirePermission('templates', 'delete')
  async remove(
    @Param('id') id: string,
    @Req() req: any,
    @Query('reason') queryReason?: string,
    @Body('reason') bodyReason?: string,
  ) {
    const reason = bodyReason || queryReason;
    await this.templatesService.remove(id, req.user, reason);
    return { message: 'Template moved to Recovery Center successfully' };
  }
}

