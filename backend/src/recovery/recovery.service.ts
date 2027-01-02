import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, IsNull, Not } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';

import { Calibration } from '../calibration/calibration.entity';
import { Instrument } from '../instruments/instrument.entity';
import { CalibrationTemplate } from '../calibration-templates/entities/calibration-template.entity';
import { CalibrationProcedure } from '../calibration-procedures/calibration-procedure.entity';
import { WorkInstruction } from '../work-instructions/work-instruction.entity';
import { GaugeDiagram } from '../gauge-diagrams/gauge-diagram.entity';
import { Standard } from '../standards/standard.entity';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { NumberingService } from '../numbering/numbering.service';
import { InstrumentsService } from '../instruments/instruments.service';
import { assertSameCompany, TenantUser } from '../common/tenant';
import { RecoveryQueryDto } from './dto/recovery-query.dto';

export interface RecoveryItemDto {
  id: string;
  module:
    | 'instruments'
    | 'calibrations'
    | 'templates'
    | 'calibration_procedures'
    | 'work_instructions'
    | 'gauge_diagrams'
    | 'standards';
  moduleLabel: string;
  recordName: string;
  identifier: string;
  recordDetails: Record<string, any>;
  deletedAt: Date;
  deletedById?: string;
  deletedByName?: string;
  deletionReason?: string | null;
  deletedWithParentId?: string;
  canRestore: boolean;
  conflictWarning?: string;
}

@Injectable()
export class RecoveryService {
  private readonly logger = new Logger(RecoveryService.name);

  constructor(
    @InjectRepository(Calibration)
    private readonly calibrationRepo: Repository<Calibration>,
    @InjectRepository(Instrument)
    private readonly instrumentRepo: Repository<Instrument>,
    @InjectRepository(CalibrationTemplate)
    private readonly templateRepo: Repository<CalibrationTemplate>,
    @InjectRepository(CalibrationProcedure)
    private readonly procedureRepo: Repository<CalibrationProcedure>,
    @InjectRepository(WorkInstruction)
    private readonly instructionRepo: Repository<WorkInstruction>,
    @InjectRepository(GaugeDiagram)
    private readonly diagramRepo: Repository<GaugeDiagram>,
    @InjectRepository(Standard)
    private readonly standardRepo: Repository<Standard>,
    private readonly auditLogsService: AuditLogsService,
    private readonly instrumentsService: InstrumentsService,
    private readonly numbering: NumberingService,
    private readonly dataSource: DataSource,
  ) {}

  /** Refuses a deleted record that belongs to another company. */
  private async assertOwnRecord(module: string, id: string, user: TenantUser): Promise<void> {
    const entities: Record<string, any> = {
      instruments: Instrument,
      calibrations: Calibration,
      templates: CalibrationTemplate,
      calibration_procedures: CalibrationProcedure,
      work_instructions: WorkInstruction,
      gauge_diagrams: GaugeDiagram,
      standards: Standard,
    };
    const entity = entities[module.toLowerCase()];
    if (!entity) return; // unknown modules are refused by the callers
    const record = await this.dataSource.getRepository(entity).findOne({
      where: { id },
      withDeleted: true,
      loadEagerRelations: false,
    });
    if (record) assertSameCompany(user, (record as any).companyId);
  }

  /**
   * Retrieves aggregated statistics of soft-deleted records per module
   */
  async getStats(companyId?: string): Promise<{
    total: number;
    instruments: number;
    calibrations: number;
    templates: number;
    calibration_procedures: number;
    work_instructions: number;
    gauge_diagrams: number;
    standards: number;
  }> {
    const whereCompany = (qb: any, alias: string) => {
      if (companyId) {
        qb.andWhere(`${alias}."companyId" = :companyId`, { companyId });
      }
    };

    const instQb = this.instrumentRepo.createQueryBuilder('i').withDeleted().where('i.deleted_at IS NOT NULL');
    whereCompany(instQb, 'i');
    const instruments = await instQb.getCount();

    const calQb = this.calibrationRepo.createQueryBuilder('c').withDeleted().where('c.deleted_at IS NOT NULL');
    whereCompany(calQb, 'c');
    const calibrations = await calQb.getCount();

    const tplQb = this.templateRepo.createQueryBuilder('t').withDeleted().where('t.deleted_at IS NOT NULL');
    whereCompany(tplQb, 't');
    const templates = await tplQb.getCount();

    const procQb = this.procedureRepo.createQueryBuilder('p').withDeleted().where('p.deleted_at IS NOT NULL');
    whereCompany(procQb, 'p');
    const calibration_procedures = await procQb.getCount();

    const wiQb = this.instructionRepo.createQueryBuilder('w').withDeleted().where('w.deleted_at IS NOT NULL');
    whereCompany(wiQb, 'w');
    const work_instructions = await wiQb.getCount();

    const diagQb = this.diagramRepo.createQueryBuilder('d').withDeleted().where('d.deleted_at IS NOT NULL');
    whereCompany(diagQb, 'd');
    const gauge_diagrams = await diagQb.getCount();

    const stdQb = this.standardRepo.createQueryBuilder('s').withDeleted().where('s.deleted_at IS NOT NULL');
    whereCompany(stdQb, 's');
    const standards = await stdQb.getCount();

    const total =
      instruments +
      calibrations +
      templates +
      calibration_procedures +
      work_instructions +
      gauge_diagrams +
      standards;

    return {
      total,
      instruments,
      calibrations,
      templates,
      calibration_procedures,
      work_instructions,
      gauge_diagrams,
      standards,
    };
  }

  /**
   * Retrieves paginated, filtered, searchable soft-deleted records across all 6 modules
   */
  async getDeletedItems(companyId: string | undefined, query: RecoveryQueryDto): Promise<{
    items: RecoveryItemDto[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const moduleFilter = query.module?.toLowerCase() || 'all';
    const search = query.search?.trim()?.toLowerCase();
    const deletedBy = query.deletedBy?.trim()?.toLowerCase();
    const startDate = query.startDate ? new Date(query.startDate) : null;
    const endDate = query.endDate ? new Date(query.endDate) : null;
    const page = Math.max(1, query.page || 1);
    const limit = Math.max(1, query.limit || 10);

    const allItems: RecoveryItemDto[] = [];

    // 1. Instruments
    if (moduleFilter === 'all' || moduleFilter === 'instruments') {
      const qb = this.instrumentRepo
        .createQueryBuilder('inst')
        .withDeleted()
        .where('inst.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('inst."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('inst.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('inst.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(inst.deleted_by_name) LIKE :dBy OR inst.deleted_by_id = :dById)', {
          dBy: `%${deletedBy}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere('(LOWER(inst.name) LIKE :s OR LOWER(inst.id_code) LIKE :s OR LOWER(inst.make) LIKE :s)', {
          s: `%${search}%`,
        });
      }

      const rows = await qb.orderBy('inst.deleted_at', 'DESC').getMany();
      for (const inst of rows) {
        allItems.push({
          id: inst.id,
          module: 'instruments',
          moduleLabel: 'Instrument Master',
          recordName: inst.name || 'Unnamed Instrument',
          identifier: inst.id_code || inst.id,
          recordDetails: {
            id_code: inst.id_code,
            make: inst.make,
            range: inst.range,
            location: inst.location,
            item_status: inst.item_status || inst.status,
            serial_no: inst.serial_no,
          },
          deletedAt: inst.deleted_at!,
          deletedById: inst.deleted_by_id,
          deletedByName: inst.deleted_by_name,
          deletionReason: inst.deletion_reason,
          canRestore: true,
        });
      }
    }

    // 2. Calibrations
    if (moduleFilter === 'all' || moduleFilter === 'calibrations') {
      const qb = this.calibrationRepo
        .createQueryBuilder('cal')
        .withDeleted()
        .leftJoinAndSelect('cal.instrument', 'inst')
        .where('cal.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('cal."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('cal.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('cal.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(cal.deleted_by_name) LIKE :dBy OR cal.deleted_by_id = :dById)', {
          dBy: `%${deletedBy}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(cal.certificate_number) LIKE :s OR LOWER(cal.ulr_number) LIKE :s OR LOWER(inst.name) LIKE :s OR LOWER(inst.id_code) LIKE :s)',
          { s: `%${search}%` },
        );
      }

      const rows = await qb.orderBy('cal.deleted_at', 'DESC').getMany();
      const activeCals = await this.calibrationRepo.find({
        where: companyId ? { companyId } : {},
        select: ['certificate_number', 'ulr_number'],
      });
      const activeCertSet = new Set(activeCals.map(c => c.certificate_number).filter(Boolean));
      const activeUlrSet = new Set(activeCals.map(c => c.ulr_number).filter(Boolean));

      for (const cal of rows) {
        const parentInst = cal.instrument;
        const isParentDeleted = parentInst?.deleted_at != null;
        const isCertConflict = !!cal.certificate_number && activeCertSet.has(cal.certificate_number);

        const isUlrConflict = !!cal.ulr_number && activeUlrSet.has(cal.ulr_number);

        const canRestore = !isParentDeleted && !isCertConflict && !isUlrConflict;
        let conflictWarning: string | undefined = undefined;
        if (isParentDeleted) {
          conflictWarning = `Parent instrument (${parentInst?.id_code || parentInst?.name}) is in Recovery Center. Restore instrument first.`;
        } else if (isCertConflict) {
          conflictWarning = `Certificate number "${cal.certificate_number}" is currently active on another instrument.`;
        } else if (isUlrConflict) {
          conflictWarning = `ULR number "${cal.ulr_number}" is currently active on another instrument.`;
        }

        allItems.push({
          id: cal.id,
          module: 'calibrations',
          moduleLabel: 'Calibration Record',
          recordName: `Certificate ${cal.certificate_number || cal.id}`,
          identifier: cal.certificate_number || cal.id,
          recordDetails: {
            certificate_number: cal.certificate_number,
            ulr_number: cal.ulr_number,
            verdict: cal.verdict,
            calibration_date: cal.calibration_date,
            instrument_name: parentInst?.name,
            instrument_id_code: parentInst?.id_code,
            instrument_deleted: isParentDeleted,
          },
          deletedAt: cal.deleted_at!,
          deletedById: cal.deleted_by_id,
          deletedByName: cal.deleted_by_name,
          deletionReason: cal.deletion_reason,
          deletedWithParentId: cal.deleted_with_parent_id,
          canRestore,
          conflictWarning,
        });
      }
    }

    // 3. Calibration Templates
    if (moduleFilter === 'all' || moduleFilter === 'templates') {
      const qb = this.templateRepo
        .createQueryBuilder('tpl')
        .withDeleted()
        .where('tpl.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('tpl."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('tpl.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('tpl.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(tpl.deleted_by_name) LIKE :dBy OR tpl.deleted_by_id = :dById)', {
          dBy: `%${deletedBy}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(tpl.name) LIKE :s OR LOWER(tpl.instrument_type) LIKE :s OR LOWER(tpl.calibration_type) LIKE :s)',
          { s: `%${search}%` },
        );
      }

      const rows = await qb.orderBy('tpl.deleted_at', 'DESC').getMany();
      for (const tpl of rows) {
        allItems.push({
          id: tpl.id,
          module: 'templates',
          moduleLabel: 'Calibration Template',
          recordName: tpl.name || 'Unnamed Template',
          identifier: tpl.name,
          recordDetails: {
            name: tpl.name,
            instrument_type: tpl.instrument_type,
            calibration_type: tpl.calibration_type,
            version: tpl.version || 1,
            is_canvas_template: tpl.is_canvas_template,
          },
          deletedAt: tpl.deleted_at!,
          deletedById: tpl.deleted_by_id,
          deletedByName: tpl.deleted_by_name,
          deletionReason: tpl.deletion_reason,
          canRestore: true,
        });
      }
    }

    // 4. Calibration Procedures
    if (moduleFilter === 'all' || moduleFilter === 'calibration_procedures') {
      const qb = this.procedureRepo
        .createQueryBuilder('proc')
        .withDeleted()
        .where('proc.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('proc."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('proc.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('proc.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(proc.deleted_by_name) LIKE :dBy OR proc.deleted_by_id = :dById)', {
          dBy: `%${deletedBy}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere('(LOWER(proc.process) LIKE :s OR LOWER(proc.document_name) LIKE :s)', {
          s: `%${search}%`,
        });
      }

      const rows = await qb.orderBy('proc.deleted_at', 'DESC').getMany();
      for (const proc of rows) {
        allItems.push({
          id: proc.id,
          module: 'calibration_procedures',
          moduleLabel: 'Calibration Procedure',
          recordName: proc.process || proc.document_name || 'Procedure',
          identifier: proc.document_name || proc.process,
          recordDetails: {
            process: proc.process,
            document_name: proc.document_name,
            version: proc.version,
            file_type: proc.file_type,
            file_path: proc.file_path,
          },
          deletedAt: proc.deleted_at!,
          deletedById: proc.deleted_by_id,
          deletedByName: proc.deleted_by_name,
          deletionReason: proc.deletion_reason,
          canRestore: true,
        });
      }
    }

    // 5. Work Instructions
    if (moduleFilter === 'all' || moduleFilter === 'work_instructions') {
      const qb = this.instructionRepo
        .createQueryBuilder('wi')
        .withDeleted()
        .where('wi.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('wi."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('wi.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('wi.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(wi.deleted_by_name) LIKE :dBy OR wi.deleted_by_id = :dById)', {
          dBy: `%${deletedBy}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(wi.title) LIKE :s OR LOWER(wi.document_name) LIKE :s OR LOWER(wi.id_code) LIKE :s)',
          { s: `%${search}%` },
        );
      }

      const rows = await qb.orderBy('wi.deleted_at', 'DESC').getMany();
      for (const wi of rows) {
        allItems.push({
          id: wi.id,
          module: 'work_instructions',
          moduleLabel: 'Work Instruction',
          recordName: wi.title || wi.document_name || 'Work Instruction',
          identifier: wi.id_code || wi.document_name || wi.title,
          recordDetails: {
            title: wi.title,
            document_name: wi.document_name,
            id_code: wi.id_code,
            part_name: wi.part_name,
            version: wi.version,
            file_path: wi.file_path,
          },
          deletedAt: wi.deleted_at!,
          deletedById: wi.deleted_by_id,
          deletedByName: wi.deleted_by_name,
          deletionReason: wi.deletion_reason,
          canRestore: true,
        });
      }
    }

    // 6. Gauge Diagrams
    if (moduleFilter === 'all' || moduleFilter === 'gauge_diagrams') {
      const qb = this.diagramRepo
        .createQueryBuilder('gd')
        .withDeleted()
        .where('gd.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('gd."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('gd.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('gd.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(gd.deleted_by_name) LIKE :dBy OR gd.deleted_by_id = :dById)', {
          dBy: `%${deletedBy}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(gd.gauge_name) LIKE :s OR LOWER(gd.document_name) LIKE :s OR LOWER(gd.id_code) LIKE :s)',
          { s: `%${search}%` },
        );
      }

      const rows = await qb.orderBy('gd.deleted_at', 'DESC').getMany();
      for (const gd of rows) {
        allItems.push({
          id: gd.id,
          module: 'gauge_diagrams',
          moduleLabel: 'Gauge Diagram',
          recordName: gd.gauge_name || gd.document_name || 'Diagram',
          identifier: gd.id_code || gd.document_name || gd.gauge_name,
          recordDetails: {
            gauge_name: gd.gauge_name,
            document_name: gd.document_name,
            id_code: gd.id_code,
            part_name: gd.part_name,
            version: gd.version,
            file_path: gd.file_path,
          },
          deletedAt: gd.deleted_at!,
          deletedById: gd.deleted_by_id,
          deletedByName: gd.deleted_by_name,
          deletionReason: gd.deletion_reason,
          canRestore: true,
        });
      }
    }

    // 7. Standards
    if (moduleFilter === 'all' || moduleFilter === 'standards') {
      const qb = this.standardRepo
        .createQueryBuilder('st')
        .withDeleted()
        .where('st.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('st."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('st.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('st.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(st.deleted_by_name) LIKE :dBy OR st.deleted_by_id = :dById)', {
          dBy: `%${deletedBy}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(st.standard_number) LIKE :s OR LOWER(st.standard_name) LIKE :s OR LOWER(st.standard_type) LIKE :s OR LOWER(st.document_name) LIKE :s)',
          { s: `%${search}%` },
        );
      }

      const rows = await qb.orderBy('st.deleted_at', 'DESC').getMany();
      for (const st of rows) {
        allItems.push({
          id: st.id,
          module: 'standards',
          moduleLabel: 'Standard',
          recordName: st.standard_name || st.standard_number || 'Standard',
          identifier: st.standard_number || st.standard_name,
          recordDetails: {
            standard_number: st.standard_number,
            standard_name: st.standard_name,
            standard_type: st.standard_type,
            document_name: st.document_name,
            version: st.version,
            file_path: st.file_path,
            description: st.description,
          },
          deletedAt: st.deleted_at!,
          deletedById: st.deleted_by_id,
          deletedByName: st.deleted_by_name,
          deletionReason: st.deletion_reason,
          canRestore: true,
        });
      }
    }

    // Sort descending by deletedAt
    allItems.sort((a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime());

    const total = allItems.length;
    const totalPages = Math.ceil(total / limit) || 1;
    const paginatedItems = allItems.slice((page - 1) * limit, page * limit);

    return {
      items: paginatedItems,
      total,
      page,
      limit,
      totalPages,
    };
  }

  /**
   * Fast retrieval of all item IDs and modules matching active recovery filters for select-all operations
   */
  async getDeletedItemIds(
    companyId: string | undefined,
    query: RecoveryQueryDto,
  ): Promise<Array<{ id: string; module: string }>> {
    const { module: moduleFilter = 'all', search, deletedBy, startDate, endDate } = query;
    const allItems: Array<{ id: string; module: string }> = [];

    // 1. Instruments
    if (moduleFilter === 'all' || moduleFilter === 'instruments') {
      const qb = this.instrumentRepo
        .createQueryBuilder('inst')
        .withDeleted()
        .select(['inst.id'])
        .where('inst.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('inst."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('inst.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('inst.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(inst.deleted_by_name) LIKE :dBy OR inst.deleted_by_id = :dById)', {
          dBy: `%${deletedBy.toLowerCase()}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere('(LOWER(inst.name) LIKE :s OR LOWER(inst.id_code) LIKE :s OR LOWER(inst.make) LIKE :s)', {
          s: `%${search.toLowerCase()}%`,
        });
      }
      const rows = await qb.getMany();
      for (const row of rows) {
        allItems.push({ id: row.id, module: 'instruments' });
      }
    }

    // 2. Calibrations
    if (moduleFilter === 'all' || moduleFilter === 'calibrations') {
      const qb = this.calibrationRepo
        .createQueryBuilder('cal')
        .withDeleted()
        .select(['cal.id'])
        .leftJoin('cal.instrument', 'inst')
        .where('cal.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('cal."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('cal.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('cal.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(cal.deleted_by_name) LIKE :dBy OR cal.deleted_by_id = :dById)', {
          dBy: `%${deletedBy.toLowerCase()}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(cal.certificate_number) LIKE :s OR LOWER(cal.ulr_number) LIKE :s OR LOWER(inst.name) LIKE :s OR LOWER(inst.id_code) LIKE :s)',
          { s: `%${search.toLowerCase()}%` },
        );
      }
      const rows = await qb.getMany();
      for (const row of rows) {
        allItems.push({ id: row.id, module: 'calibrations' });
      }
    }

    // 3. Templates
    if (moduleFilter === 'all' || moduleFilter === 'templates') {
      const qb = this.templateRepo
        .createQueryBuilder('tpl')
        .withDeleted()
        .select(['tpl.id'])
        .where('tpl.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('tpl."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('tpl.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('tpl.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(tpl.deleted_by_name) LIKE :dBy OR tpl.deleted_by_id = :dById)', {
          dBy: `%${deletedBy.toLowerCase()}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere('(LOWER(tpl.name) LIKE :s OR LOWER(tpl.id_code) LIKE :s)', {
          s: `%${search.toLowerCase()}%`,
        });
      }
      const rows = await qb.getMany();
      for (const row of rows) {
        allItems.push({ id: row.id, module: 'templates' });
      }
    }

    // 4. Procedures
    if (moduleFilter === 'all' || moduleFilter === 'calibration_procedures') {
      const qb = this.procedureRepo
        .createQueryBuilder('proc')
        .withDeleted()
        .select(['proc.id'])
        .where('proc.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('proc."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('proc.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('proc.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(proc.deleted_by_name) LIKE :dBy OR proc.deleted_by_id = :dById)', {
          dBy: `%${deletedBy.toLowerCase()}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere('(LOWER(proc.process) LIKE :s OR LOWER(proc.document_name) LIKE :s)', {
          s: `%${search.toLowerCase()}%`,
        });
      }
      const rows = await qb.getMany();
      for (const row of rows) {
        allItems.push({ id: row.id, module: 'calibration_procedures' });
      }
    }

    // 5. Work Instructions
    if (moduleFilter === 'all' || moduleFilter === 'work_instructions') {
      const qb = this.instructionRepo
        .createQueryBuilder('wi')
        .withDeleted()
        .select(['wi.id'])
        .where('wi.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('wi."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('wi.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('wi.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(wi.deleted_by_name) LIKE :dBy OR wi.deleted_by_id = :dById)', {
          dBy: `%${deletedBy.toLowerCase()}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(wi.title) LIKE :s OR LOWER(wi.document_name) LIKE :s OR LOWER(wi.id_code) LIKE :s)',
          { s: `%${search.toLowerCase()}%` },
        );
      }
      const rows = await qb.getMany();
      for (const row of rows) {
        allItems.push({ id: row.id, module: 'work_instructions' });
      }
    }

    // 6. Gauge Diagrams
    if (moduleFilter === 'all' || moduleFilter === 'gauge_diagrams') {
      const qb = this.diagramRepo
        .createQueryBuilder('gd')
        .withDeleted()
        .select(['gd.id'])
        .where('gd.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('gd."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('gd.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('gd.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(gd.deleted_by_name) LIKE :dBy OR gd.deleted_by_id = :dById)', {
          dBy: `%${deletedBy.toLowerCase()}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(gd.gauge_name) LIKE :s OR LOWER(gd.document_name) LIKE :s OR LOWER(gd.id_code) LIKE :s)',
          { s: `%${search.toLowerCase()}%` },
        );
      }
      const rows = await qb.getMany();
      for (const row of rows) {
        allItems.push({ id: row.id, module: 'gauge_diagrams' });
      }
    }

    // 7. Standards
    if (moduleFilter === 'all' || moduleFilter === 'standards') {
      const qb = this.standardRepo
        .createQueryBuilder('st')
        .withDeleted()
        .select(['st.id'])
        .where('st.deleted_at IS NOT NULL');
      if (companyId) {
        qb.andWhere('st."companyId" = :companyId', { companyId });
      }
      if (startDate) qb.andWhere('st.deleted_at >= :startDate', { startDate });
      if (endDate) qb.andWhere('st.deleted_at <= :endDate', { endDate });
      if (deletedBy) {
        qb.andWhere('(LOWER(st.deleted_by_name) LIKE :dBy OR st.deleted_by_id = :dById)', {
          dBy: `%${deletedBy.toLowerCase()}%`,
          dById: deletedBy,
        });
      }
      if (search) {
        qb.andWhere(
          '(LOWER(st.standard_number) LIKE :s OR LOWER(st.standard_name) LIKE :s OR LOWER(st.standard_type) LIKE :s OR LOWER(st.document_name) LIKE :s)',
          { s: `%${search.toLowerCase()}%` },
        );
      }
      const rows = await qb.getMany();
      for (const row of rows) {
        allItems.push({ id: row.id, module: 'standards' });
      }
    }

    return allItems;
  }

  /**
   * Retrieves single soft-deleted record details and runs conflict analysis
   */
  async getDeletedItemDetail(
    module: string,
    id: string,
    companyId?: string,
  ): Promise<{
    item: RecoveryItemDto;
    conflicts: string[];
    canRestore: boolean;
  }> {
    // Only a super admin has no company here (see TenantInterceptor)
    await this.assertOwnRecord(module, id, { companyId, isSuperAdmin: !companyId });
    const conflicts: string[] = [];
    let item: RecoveryItemDto | null = null;

    switch (module.toLowerCase()) {
      case 'instruments': {
        const inst = await this.instrumentRepo.findOne({
          where: { id },
          withDeleted: true,
        });
        if (!inst || !inst.deleted_at) throw new NotFoundException('Deleted instrument not found');

        // Check if an active instrument with the same id_code exists in the company
        if (inst.id_code) {
          const activeConflict = await this.instrumentRepo.findOne({
            where: {
              id_code: inst.id_code,
              companyId: inst.companyId || companyId,
            },
          });
          if (activeConflict && activeConflict.id !== inst.id) {
            conflicts.push(`An active instrument with ID Code "${inst.id_code}" already exists.`);
          }
        }

        // Count dependent child calibrations that will be restored along with the instrument
        const childCalibrations = await this.calibrationRepo.count({
          where: {
            instrument_id: inst.id,
            deleted_with_parent_id: inst.id,
          },
          withDeleted: true,
        });

        item = {
          id: inst.id,
          module: 'instruments',
          moduleLabel: 'Instrument Master',
          recordName: inst.name || 'Unnamed Instrument',
          identifier: inst.id_code || inst.id,
          recordDetails: {
            ...inst,
            restorableChildCalibrationsCount: childCalibrations,
          },
          deletedAt: inst.deleted_at,
          deletedById: inst.deleted_by_id,
          deletedByName: inst.deleted_by_name,
          deletionReason: inst.deletion_reason,
          canRestore: conflicts.length === 0,
          conflictWarning: conflicts.length > 0 ? conflicts.join(' ') : undefined,
        };
        break;
      }

      case 'calibrations': {
        const cal = await this.calibrationRepo.findOne({
          where: { id },
          withDeleted: true,
          relations: ['instrument'],
        });
        if (!cal || !cal.deleted_at) throw new NotFoundException('Deleted calibration not found');

        const parentInst = cal.instrument;
        if (!parentInst) {
          conflicts.push('Parent instrument associated with this calibration no longer exists.');
        } else if (parentInst.deleted_at != null) {
          conflicts.push(
            `Parent instrument "${parentInst.id_code || parentInst.name}" is currently in the Recovery Center. You must restore the instrument first.`,
          );
        }

        item = {
          id: cal.id,
          module: 'calibrations',
          moduleLabel: 'Calibration Record',
          recordName: `Certificate ${cal.certificate_number || cal.id}`,
          identifier: cal.certificate_number || cal.id,
          recordDetails: {
            ...cal,
            parent_instrument_name: parentInst?.name,
            parent_instrument_id_code: parentInst?.id_code,
            parent_instrument_status: parentInst?.deleted_at ? 'DELETED' : 'ACTIVE',
          },
          deletedAt: cal.deleted_at,
          deletedById: cal.deleted_by_id,
          deletedByName: cal.deleted_by_name,
          deletionReason: cal.deletion_reason,
          deletedWithParentId: cal.deleted_with_parent_id,
          canRestore: conflicts.length === 0,
          conflictWarning: conflicts.length > 0 ? conflicts.join(' ') : undefined,
        };
        break;
      }

      case 'templates': {
        const tpl = await this.templateRepo.findOne({
          where: { id },
          withDeleted: true,
        });
        if (!tpl || !tpl.deleted_at) throw new NotFoundException('Deleted template not found');

        // Check if an active template with the same name exists
        const activeNameConflict = await this.templateRepo.findOne({
          where: {
            name: tpl.name,
            companyId: tpl.companyId || companyId,
          },
        });
        if (activeNameConflict && activeNameConflict.id !== tpl.id) {
          conflicts.push(`An active template with the name "${tpl.name}" already exists.`);
        }

        item = {
          id: tpl.id,
          module: 'templates',
          moduleLabel: 'Calibration Template',
          recordName: tpl.name,
          identifier: tpl.name,
          recordDetails: tpl,
          deletedAt: tpl.deleted_at,
          deletedById: tpl.deleted_by_id,
          deletedByName: tpl.deleted_by_name,
          deletionReason: tpl.deletion_reason,
          canRestore: conflicts.length === 0,
          conflictWarning: conflicts.length > 0 ? conflicts.join(' ') : undefined,
        };
        break;
      }

      case 'calibration_procedures': {
        const proc = await this.procedureRepo.findOne({
          where: { id },
          withDeleted: true,
        });
        if (!proc || !proc.deleted_at) throw new NotFoundException('Deleted procedure not found');

        if (proc.file_path && !fs.existsSync(path.resolve(process.cwd(), proc.file_path.replace(/^\//, '')))) {
          conflicts.push('Underlying procedure file could not be verified in server storage.');
        }

        item = {
          id: proc.id,
          module: 'calibration_procedures',
          moduleLabel: 'Calibration Procedure',
          recordName: proc.process || proc.document_name,
          identifier: proc.document_name || proc.process,
          recordDetails: proc,
          deletedAt: proc.deleted_at,
          deletedById: proc.deleted_by_id,
          deletedByName: proc.deleted_by_name,
          deletionReason: proc.deletion_reason,
          canRestore: conflicts.length === 0,
          conflictWarning: conflicts.length > 0 ? conflicts.join(' ') : undefined,
        };
        break;
      }

      case 'work_instructions': {
        const wi = await this.instructionRepo.findOne({
          where: { id },
          withDeleted: true,
        });
        if (!wi || !wi.deleted_at) throw new NotFoundException('Deleted work instruction not found');

        if (wi.file_path && !fs.existsSync(path.resolve(process.cwd(), wi.file_path.replace(/^\//, '')))) {
          conflicts.push('Underlying work instruction file could not be verified in server storage.');
        }

        item = {
          id: wi.id,
          module: 'work_instructions',
          moduleLabel: 'Work Instruction',
          recordName: wi.title || wi.document_name,
          identifier: wi.id_code || wi.document_name,
          recordDetails: wi,
          deletedAt: wi.deleted_at,
          deletedById: wi.deleted_by_id,
          deletedByName: wi.deleted_by_name,
          deletionReason: wi.deletion_reason,
          canRestore: conflicts.length === 0,
          conflictWarning: conflicts.length > 0 ? conflicts.join(' ') : undefined,
        };
        break;
      }

      case 'gauge_diagrams': {
        const gd = await this.diagramRepo.findOne({
          where: { id },
          withDeleted: true,
        });
        if (!gd || !gd.deleted_at) throw new NotFoundException('Deleted gauge diagram not found');

        if (gd.file_path && !fs.existsSync(path.resolve(process.cwd(), gd.file_path.replace(/^\//, '')))) {
          conflicts.push('Underlying gauge diagram file could not be verified in server storage.');
        }

        item = {
          id: gd.id,
          module: 'gauge_diagrams',
          moduleLabel: 'Gauge Diagram',
          recordName: gd.gauge_name || gd.document_name,
          identifier: gd.id_code || gd.document_name,
          recordDetails: gd,
          deletedAt: gd.deleted_at,
          deletedById: gd.deleted_by_id,
          deletedByName: gd.deleted_by_name,
          deletionReason: gd.deletion_reason,
          canRestore: conflicts.length === 0,
          conflictWarning: conflicts.length > 0 ? conflicts.join(' ') : undefined,
        };
        break;
      }

      case 'standards': {
        const st = await this.standardRepo.findOne({
          where: { id },
          withDeleted: true,
        });
        if (!st || !st.deleted_at) throw new NotFoundException('Deleted standard not found');

        if (st.file_path && !fs.existsSync(path.resolve(process.cwd(), st.file_path.replace(/^\//, '')))) {
          conflicts.push('Underlying standard document file could not be verified in server storage.');
        }

        item = {
          id: st.id,
          module: 'standards',
          moduleLabel: 'Standard',
          recordName: st.standard_name || st.standard_number,
          identifier: st.standard_number || st.standard_name,
          recordDetails: st,
          deletedAt: st.deleted_at,
          deletedById: st.deleted_by_id,
          deletedByName: st.deleted_by_name,
          deletionReason: st.deletion_reason,
          canRestore: conflicts.length === 0,
          conflictWarning: conflicts.length > 0 ? conflicts.join(' ') : undefined,
        };
        break;
      }

      default:
        throw new BadRequestException(`Unsupported module: ${module}`);
    }

    if (!item) {
      throw new NotFoundException(`Deleted item of module ${module} with ID ${id} not found.`);
    }

    return {
      item,
      conflicts,
      canRestore: conflicts.length === 0,
    };
  }

  /**
   * Atomic Restoration of a soft-deleted record with parent-child coordination & conflict checks
   */
  async restoreRecord(
    module: string,
    id: string,
    user: any,
    reassignOnConflict: boolean = false,
  ): Promise<{
    success: boolean;
    message: string;
    restoredId: string;
    affectedChildCount?: number;
  }> {
    await this.assertOwnRecord(module, id, user);
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const companyId = user?.companyId;
      const userId = user?.id || user?.userId;
      const userName = user?.name || user?.email || 'User';

      let affectedChildCount = 0;

      switch (module.toLowerCase()) {
        case 'instruments': {
          const inst = await queryRunner.manager.findOne(Instrument, {
            where: { id },
            withDeleted: true,
          });
          if (!inst || !inst.deleted_at) {
            throw new NotFoundException('Deleted instrument not found in Recovery Center.');
          }

          // Check unique id_code conflict
          if (inst.id_code) {
            const conflict = await queryRunner.manager.findOne(Instrument, {
              where: {
                id_code: inst.id_code,
                companyId: inst.companyId || companyId,
              },
            });
            if (conflict && conflict.id !== inst.id) {
              throw new BadRequestException(
                `Cannot restore instrument: Active instrument with ID Code "${inst.id_code}" already exists.`,
              );
            }
          }

          // Restore instrument
          await queryRunner.manager.update(Instrument, id, {
            deleted_at: null as any,
            deleted_by_id: null as any,
            deleted_by_name: null as any,
            deletion_reason: null as any,
          });

          // Restore ONLY child calibrations that were deleted as part of this parent's deletion
          const childCals = await queryRunner.manager.find(Calibration, {
            where: {
              instrument_id: id,
              deleted_with_parent_id: id,
            },
            withDeleted: true,
          });

          if (childCals.length > 0) {
            for (const c of childCals) {
              await queryRunner.manager.update(Calibration, c.id, {
                deleted_at: null as any,
                deleted_by_id: null as any,
                deleted_by_name: null as any,
                deletion_reason: null as any,
                deleted_with_parent_id: null as any,
              });
            }
            affectedChildCount = childCals.length;
          }

          // Write audit log
          await this.auditLogsService.createLog({
            userId,
            companyId: inst.companyId || companyId,
            action: 'INSTRUMENT_RESTORE',
            resource: `/api/recovery/instruments/${id}/restore`,
            resourceType: 'Instrument',
            description: `Restored instrument "${inst.name}" (${inst.id_code || inst.id}) from Recovery Center.`,
            details: {
              instrumentId: inst.id,
              restoredCalibrationsCount: affectedChildCount,
              restoredBy: userName,
            },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Instrument "${inst.name}" restored successfully.${
              affectedChildCount > 0 ? ` Restored ${affectedChildCount} associated calibration records.` : ''
            }`,
            restoredId: inst.id,
            affectedChildCount,
          };
        }

        case 'calibrations': {
          const cal = await queryRunner.manager.findOne(Calibration, {
            where: { id },
            withDeleted: true,
            relations: ['instrument'],
          });
          if (!cal || !cal.deleted_at) {
            throw new NotFoundException('Deleted calibration not found in Recovery Center.');
          }

          const parentInst = cal.instrument;
          if (!parentInst) {
            throw new BadRequestException(
              'Cannot restore calibration: Associated parent instrument no longer exists.',
            );
          }
          if (parentInst.deleted_at != null) {
            throw new BadRequestException(
              `Cannot restore calibration: Parent instrument "${parentInst.id_code || parentInst.name}" is currently deleted. Please restore the parent instrument first.`,
            );
          }

          // A number that another record uses in the meantime is never given to two records
          const owner = { companyId: cal.companyId || companyId, userId };
          const numbers = { certificate_number: cal.certificate_number, ulr_number: cal.ulr_number };
          const replaced: Partial<typeof numbers> = {};

          for (const [field, kind, label] of [
            ['certificate_number', 'cert', 'certificate number'],
            ['ulr_number', 'ulr', 'ULR number'],
          ] as const) {
            const number = numbers[field];
            if (!number) continue;
            const other = await queryRunner.manager.findOne(Calibration, {
              where: { [field]: number, companyId: owner.companyId },
              relations: ['instrument'],
            });
            if (!other || other.id === cal.id) continue;

            if (!reassignOnConflict) {
              const occupiedBy = other.instrument?.id_code || other.instrument?.name || other.id;
              throw new ConflictException({
                message: `Cannot restore calibration: Original ${label} "${number}" is currently active on instrument "${occupiedBy}". You can restore and assign the next available ${label}.`,
                code: 'CERTIFICATE_COLLISION',
                occupiedCertificateNumber: number,
                conflictingInstrument: occupiedBy,
              });
            }
            replaced[field] = await this.numbering.next(queryRunner.manager, kind, owner);
          }

          const finalCertNumber = replaced.certificate_number || cal.certificate_number;
          const newNumbers = Object.values(replaced).map((n) => `"${n}"`).join(' and ');

          await queryRunner.manager.update(Calibration, id, {
            deleted_at: null as any,
            deleted_by_id: null as any,
            deleted_by_name: null as any,
            deletion_reason: null as any,
            deleted_with_parent_id: null as any,
            ...replaced,
          });

          // Write audit log
          await this.auditLogsService.createLog({
            userId,
            companyId: cal.companyId || companyId,
            action: 'CALIBRATION_RESTORE',
            resource: `/api/recovery/calibrations/${id}/restore`,
            resourceType: 'Calibration',
            description: newNumbers
              ? `Restored calibration for instrument "${parentInst.id_code}" with new number ${newNumbers} (the original was in use).`
              : `Restored calibration certificate "${cal.certificate_number}" for instrument "${parentInst.id_code}".`,
            details: {
              calibrationId: cal.id,
              certificateNumber: finalCertNumber,
              ...(newNumbers
                ? { originalNumbers: numbers, newNumbers: replaced, reassigned: true, reason: 'Original number was in use' }
                : {}),
              instrumentId: parentInst.id,
              restoredBy: userName,
            },
          });

          await queryRunner.commitTransaction();

          // Sync parent instrument dates outside the lock
          try {
            const latestCal = await this.calibrationRepo.findOne({
              where: { instrument_id: parentInst.id },
              order: { calibration_date: 'DESC' },
            });

            if (latestCal) {
              const today = new Date();
              today.setHours(0, 0, 0, 0);
              const isOverdue = latestCal.next_calibration_date
                ? new Date(latestCal.next_calibration_date) <= today
                : false;

              await this.instrumentsService.update(parentInst.id, {
                last_calibration_date: latestCal.calibration_date
                  ? new Date(latestCal.calibration_date).toISOString()
                  : undefined,
                due_date: latestCal.next_calibration_date
                  ? new Date(latestCal.next_calibration_date).toISOString()
                  : undefined,
                status: latestCal.verdict === 'FAIL' ? 'REJECTED' : isOverdue ? 'Overdue' : 'OK',
                calibration_source: 'In-House',
                cert_no: latestCal.certificate_number,
              } as any);
            }
          } catch (e) {
            this.logger.warn(`Could not sync instrument dates on calibration restore: ${e}`);
          }

          return {
            success: true,
            message: newNumbers
              ? `Calibration restored successfully with new number ${newNumbers} (the original was in use).`
              : `Calibration certificate "${finalCertNumber}" restored successfully.`,
            restoredId: cal.id,
          };
        }

        case 'templates': {
          const tpl = await queryRunner.manager.findOne(CalibrationTemplate, {
            where: { id },
            withDeleted: true,
          });
          if (!tpl || !tpl.deleted_at) {
            throw new NotFoundException('Deleted template not found in Recovery Center.');
          }

          // Check active name conflict
          const conflict = await queryRunner.manager.findOne(CalibrationTemplate, {
            where: {
              name: tpl.name,
              companyId: tpl.companyId || companyId,
            },
          });
          if (conflict && conflict.id !== tpl.id) {
            throw new BadRequestException(
              `Cannot restore template: Active template with name "${tpl.name}" already exists.`,
            );
          }

          await queryRunner.manager.update(CalibrationTemplate, id, {
            deleted_at: null as any,
            deleted_by_id: null as any,
            deleted_by_name: null as any,
            deletion_reason: null as any,
          });

          await this.auditLogsService.createLog({
            userId,
            companyId: tpl.companyId || companyId,
            action: 'TEMPLATE_RESTORE',
            resource: `/api/recovery/templates/${id}/restore`,
            resourceType: 'CalibrationTemplate',
            description: `Restored calibration template "${tpl.name}".`,
            details: { templateId: tpl.id, restoredBy: userName },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Calibration template "${tpl.name}" restored successfully.`,
            restoredId: tpl.id,
          };
        }

        case 'calibration_procedures': {
          const proc = await queryRunner.manager.findOne(CalibrationProcedure, {
            where: { id },
            withDeleted: true,
          });
          if (!proc || !proc.deleted_at) {
            throw new NotFoundException('Deleted procedure not found in Recovery Center.');
          }

          await queryRunner.manager.update(CalibrationProcedure, id, {
            deleted_at: null as any,
            deleted_by_id: null as any,
            deleted_by_name: null as any,
            deletion_reason: null as any,
          });

          await this.auditLogsService.createLog({
            userId,
            companyId: proc.companyId || companyId,
            action: 'PROCEDURE_RESTORE',
            resource: `/api/recovery/calibration_procedures/${id}/restore`,
            resourceType: 'CalibrationProcedure',
            description: `Restored calibration procedure "${proc.process || proc.document_name}".`,
            details: { procedureId: proc.id, restoredBy: userName },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Calibration procedure "${proc.process || proc.document_name}" restored successfully.`,
            restoredId: proc.id,
          };
        }

        case 'work_instructions': {
          const wi = await queryRunner.manager.findOne(WorkInstruction, {
            where: { id },
            withDeleted: true,
          });
          if (!wi || !wi.deleted_at) {
            throw new NotFoundException('Deleted work instruction not found in Recovery Center.');
          }

          await queryRunner.manager.update(WorkInstruction, id, {
            deleted_at: null as any,
            deleted_by_id: null as any,
            deleted_by_name: null as any,
            deletion_reason: null as any,
          });

          await this.auditLogsService.createLog({
            userId,
            companyId: wi.companyId || companyId,
            action: 'WORK_INSTRUCTION_RESTORE',
            resource: `/api/recovery/work_instructions/${id}/restore`,
            resourceType: 'WorkInstruction',
            description: `Restored work instruction "${wi.title || wi.document_name}".`,
            details: { instructionId: wi.id, restoredBy: userName },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Work instruction "${wi.title || wi.document_name}" restored successfully.`,
            restoredId: wi.id,
          };
        }

        case 'gauge_diagrams': {
          const gd = await queryRunner.manager.findOne(GaugeDiagram, {
            where: { id },
            withDeleted: true,
          });
          if (!gd || !gd.deleted_at) {
            throw new NotFoundException('Deleted gauge diagram not found in Recovery Center.');
          }

          await queryRunner.manager.update(GaugeDiagram, id, {
            deleted_at: null as any,
            deleted_by_id: null as any,
            deleted_by_name: null as any,
            deletion_reason: null as any,
          });

          await this.auditLogsService.createLog({
            userId,
            companyId: gd.companyId || companyId,
            action: 'GAUGE_DIAGRAM_RESTORE',
            resource: `/api/recovery/gauge_diagrams/${id}/restore`,
            resourceType: 'GaugeDiagram',
            description: `Restored gauge diagram "${gd.gauge_name || gd.document_name}".`,
            details: { diagramId: gd.id, restoredBy: userName },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Gauge diagram "${gd.gauge_name || gd.document_name}" restored successfully.`,
            restoredId: gd.id,
          };
        }

        case 'standards': {
          const st = await queryRunner.manager.findOne(Standard, {
            where: { id },
            withDeleted: true,
          });
          if (!st || !st.deleted_at) {
            throw new NotFoundException('Deleted standard not found in Recovery Center.');
          }

          await queryRunner.manager.update(Standard, id, {
            deleted_at: null as any,
            deleted_by_id: null as any,
            deleted_by_name: null as any,
            deletion_reason: null as any,
          });

          await this.auditLogsService.createLog({
            userId,
            companyId: st.companyId || companyId,
            action: 'STANDARD_RESTORE',
            resource: `/api/recovery/standards/${id}/restore`,
            resourceType: 'Standard',
            description: `Restored standard "${st.standard_number} - ${st.standard_name}".`,
            details: { standardId: st.id, restoredBy: userName },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Standard "${st.standard_number} - ${st.standard_name}" restored successfully.`,
            restoredId: st.id,
          };
        }

        default:
          throw new BadRequestException(`Unsupported module: ${module}`);
      }
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Bulk restore multiple records
   */
  async bulkRestore(
    items: Array<{ id: string; module: string }>,
    user: any,
  ): Promise<{
    restoredCount: number;
    failedCount: number;
    errors: Array<{ id: string; module: string; message: string }>;
  }> {
    let restoredCount = 0;
    let failedCount = 0;
    const errors: Array<{ id: string; module: string; message: string }> = [];

    for (const item of items) {
      try {
        await this.restoreRecord(item.module, item.id, user);
        restoredCount++;
      } catch (err: any) {
        failedCount++;
        errors.push({
          id: item.id,
          module: item.module,
          message: err?.message || 'Failed to restore',
        });
      }
    }

    return {
      restoredCount,
      failedCount,
      errors,
    };
  }

  /**
   * Permanent Hard Deletion of a soft-deleted record from the Recovery Center
   */
  async permanentDelete(
    module: string,
    id: string,
    user: any,
  ): Promise<{
    success: boolean;
    message: string;
    deletedId: string;
  }> {
    await this.assertOwnRecord(module, id, user);
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const companyId = user?.companyId;
      const userId = user?.id || user?.userId;
      const userName = user?.name || user?.email || 'User';

      let recordName = id;

      switch (module.toLowerCase()) {
        case 'instruments': {
          const inst = await queryRunner.manager.findOne(Instrument, {
            where: { id },
            withDeleted: true,
          });
          if (!inst || !inst.deleted_at) {
            throw new NotFoundException('Deleted instrument not found in Recovery Center.');
          }
          recordName = inst.name || inst.id_code || id;

          // Guard: Cannot permanently delete if active calibrations exist
          const activeCalCount = await queryRunner.manager.count(Calibration, {
            where: { instrument_id: id },
          });
          if (activeCalCount > 0) {
            throw new BadRequestException(
              `Cannot permanently delete instrument: ${activeCalCount} active calibration(s) still exist. Delete them first.`,
            );
          }

          // Cascade delete any soft-deleted child calibrations associated with this instrument
          const childCals = await queryRunner.manager.find(Calibration, {
            where: { instrument_id: id },
            withDeleted: true,
          });
          for (const c of childCals) {
            await queryRunner.manager
              .createQueryBuilder()
              .delete()
              .from('calibration_audit_logs')
              .where('calibration_id = :calId', { calId: c.id })
              .execute();
            await queryRunner.manager.delete(Calibration, c.id);
          }

          // Clean up related calibration history to avoid FK constraint issues
          await queryRunner.manager
            .createQueryBuilder()
            .delete()
            .from('calibration_history')
            .where('instrument_id = :id', { id })
            .execute();

          // Hard delete the instrument
          await queryRunner.manager.delete(Instrument, id);

          await this.auditLogsService.createLog({
            userId,
            companyId: inst.companyId || companyId,
            action: 'INSTRUMENT_PERMANENT_DELETE',
            resource: `/api/recovery/instruments/${id}/permanent`,
            resourceType: 'Instrument',
            description: `Permanently deleted instrument "${recordName}" (${inst.id_code || inst.id}) and all associated records.`,
            details: {
              instrumentId: id,
              idCode: inst.id_code,
              purgedBy: userName,
              purgedChildCalibrationsCount: childCals.length,
            },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Instrument "${recordName}" permanently deleted.`,
            deletedId: id,
          };
        }

        case 'calibrations': {
          const cal = await queryRunner.manager.findOne(Calibration, {
            where: { id },
            withDeleted: true,
            relations: ['instrument'],
          });
          if (!cal || !cal.deleted_at) {
            throw new NotFoundException('Deleted calibration not found in Recovery Center.');
          }
          recordName = cal.certificate_number || id;

          // Delete calibration audit logs
          await queryRunner.manager
            .createQueryBuilder()
            .delete()
            .from('calibration_audit_logs')
            .where('calibration_id = :calId', { calId: id })
            .execute();

          // Hard delete the calibration
          await queryRunner.manager.delete(Calibration, id);

          await this.auditLogsService.createLog({
            userId,
            companyId: cal.companyId || companyId,
            action: 'CALIBRATION_PERMANENT_DELETE',
            resource: `/api/recovery/calibrations/${id}/permanent`,
            resourceType: 'Calibration',
            description: `Permanently deleted calibration certificate "${recordName}" for instrument "${cal.instrument?.id_code || 'Unknown'}".`,
            details: {
              calibrationId: id,
              certificateNumber: cal.certificate_number,
              instrumentId: cal.instrument_id,
              purgedBy: userName,
            },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Calibration certificate "${recordName}" permanently deleted.`,
            deletedId: id,
          };
        }

        case 'templates': {
          const tpl = await queryRunner.manager.findOne(CalibrationTemplate, {
            where: { id },
            withDeleted: true,
          });
          if (!tpl || !tpl.deleted_at) {
            throw new NotFoundException('Deleted template not found in Recovery Center.');
          }
          recordName = tpl.name || id;

          await queryRunner.manager.delete(CalibrationTemplate, id);

          await this.auditLogsService.createLog({
            userId,
            companyId: tpl.companyId || companyId,
            action: 'TEMPLATE_PERMANENT_DELETE',
            resource: `/api/recovery/templates/${id}/permanent`,
            resourceType: 'CalibrationTemplate',
            description: `Permanently deleted calibration template "${recordName}".`,
            details: {
              templateId: id,
              purgedBy: userName,
            },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Calibration template "${recordName}" permanently deleted.`,
            deletedId: id,
          };
        }

        case 'calibration_procedures': {
          const proc = await queryRunner.manager.findOne(CalibrationProcedure, {
            where: { id },
            withDeleted: true,
          });
          if (!proc || !proc.deleted_at) {
            throw new NotFoundException('Deleted procedure not found in Recovery Center.');
          }
          recordName = proc.process || proc.document_name || id;

          try {
            await queryRunner.query(
              `DELETE FROM calibration_procedure_history WHERE procedure_id = $1`,
              [id],
            );
          } catch (e) {
            this.logger.warn(`Could not delete procedure history: ${e}`);
          }

          if (proc.file_path && fs.existsSync(proc.file_path)) {
            try {
              fs.unlinkSync(proc.file_path);
            } catch (err) {
              this.logger.warn(`Could not unlink file ${proc.file_path}: ${err}`);
            }
          }

          await queryRunner.manager.delete(CalibrationProcedure, id);

          await this.auditLogsService.createLog({
            userId,
            companyId: proc.companyId || companyId,
            action: 'PROCEDURE_PERMANENT_DELETE',
            resource: `/api/recovery/calibration_procedures/${id}/permanent`,
            resourceType: 'CalibrationProcedure',
            description: `Permanently deleted calibration procedure "${recordName}".`,
            details: {
              procedureId: id,
              purgedBy: userName,
            },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Calibration procedure "${recordName}" permanently deleted.`,
            deletedId: id,
          };
        }

        case 'work_instructions': {
          const wi = await queryRunner.manager.findOne(WorkInstruction, {
            where: { id },
            withDeleted: true,
          });
          if (!wi || !wi.deleted_at) {
            throw new NotFoundException('Deleted work instruction not found in Recovery Center.');
          }
          recordName = wi.title || wi.document_name || id;

          await queryRunner.manager
            .createQueryBuilder()
            .delete()
            .from('work_instruction_history')
            .where('instruction_id = :id', { id })
            .execute();

          if (wi.file_path && fs.existsSync(wi.file_path)) {
            try {
              fs.unlinkSync(wi.file_path);
            } catch (err) {
              this.logger.warn(`Could not unlink file ${wi.file_path}: ${err}`);
            }
          }

          await queryRunner.manager.delete(WorkInstruction, id);

          await this.auditLogsService.createLog({
            userId,
            companyId: wi.companyId || companyId,
            action: 'WORK_INSTRUCTION_PERMANENT_DELETE',
            resource: `/api/recovery/work_instructions/${id}/permanent`,
            resourceType: 'WorkInstruction',
            description: `Permanently deleted work instruction "${recordName}".`,
            details: {
              instructionId: id,
              purgedBy: userName,
            },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Work instruction "${recordName}" permanently deleted.`,
            deletedId: id,
          };
        }

        case 'gauge_diagrams': {
          const gd = await queryRunner.manager.findOne(GaugeDiagram, {
            where: { id },
            withDeleted: true,
          });
          if (!gd || !gd.deleted_at) {
            throw new NotFoundException('Deleted gauge diagram not found in Recovery Center.');
          }
          recordName = gd.gauge_name || gd.document_name || id;

          await queryRunner.manager
            .createQueryBuilder()
            .delete()
            .from('gauge_diagram_history')
            .where('diagram_id = :id', { id })
            .execute();

          if (gd.file_path && fs.existsSync(gd.file_path)) {
            try {
              fs.unlinkSync(gd.file_path);
            } catch (err) {
              this.logger.warn(`Could not unlink file ${gd.file_path}: ${err}`);
            }
          }

          await queryRunner.manager.delete(GaugeDiagram, id);

          await this.auditLogsService.createLog({
            userId,
            companyId: gd.companyId || companyId,
            action: 'GAUGE_DIAGRAM_PERMANENT_DELETE',
            resource: `/api/recovery/gauge_diagrams/${id}/permanent`,
            resourceType: 'GaugeDiagram',
            description: `Permanently deleted gauge diagram "${recordName}".`,
            details: {
              diagramId: id,
              purgedBy: userName,
            },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Gauge diagram "${recordName}" permanently deleted.`,
            deletedId: id,
          };
        }

        case 'standards': {
          const st = await queryRunner.manager.findOne(Standard, {
            where: { id },
            withDeleted: true,
          });
          if (!st || !st.deleted_at) {
            throw new NotFoundException('Deleted standard not found in Recovery Center.');
          }
          recordName = `${st.standard_number || ''} ${st.standard_name || ''}`.trim() || id;

          await queryRunner.manager
            .createQueryBuilder()
            .delete()
            .from('standard_history')
            .where('standard_id = :id', { id })
            .execute();

          if (st.file_path && fs.existsSync(st.file_path)) {
            try {
              fs.unlinkSync(st.file_path);
            } catch (err) {
              this.logger.warn(`Could not unlink file ${st.file_path}: ${err}`);
            }
          }

          await queryRunner.manager.delete(Standard, id);

          await this.auditLogsService.createLog({
            userId,
            companyId: st.companyId || companyId,
            action: 'STANDARD_PERMANENT_DELETE',
            resource: `/api/recovery/standards/${id}/permanent`,
            resourceType: 'Standard',
            description: `Permanently deleted standard "${recordName}".`,
            details: {
              standardId: id,
              purgedBy: userName,
            },
          });

          await queryRunner.commitTransaction();

          return {
            success: true,
            message: `Standard "${recordName}" permanently deleted.`,
            deletedId: id,
          };
        }

        default:
          throw new BadRequestException(`Unsupported module: ${module}`);
      }
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Bulk permanent hard deletion of multiple records from the Recovery Center
   */
  async bulkPermanentDelete(
    items: Array<{ id: string; module: string }>,
    user: any,
  ): Promise<{
    deletedCount: number;
    failedCount: number;
    errors: Array<{ id: string; module: string; message: string }>;
  }> {
    let deletedCount = 0;
    let failedCount = 0;
    const errors: Array<{ id: string; module: string; message: string }> = [];

    for (const item of items) {
      try {
        await this.permanentDelete(item.module, item.id, user);
        deletedCount++;
      } catch (err: any) {
        failedCount++;
        errors.push({
          id: item.id,
          module: item.module,
          message: err?.message || 'Failed to permanently delete',
        });
      }
    }

    return {
      deletedCount,
      failedCount,
      errors,
    };
  }
}

