import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { Company } from '../company/entities/company.entity';
import { User } from '../users/user.entity';
import { Instrument } from '../instruments/instrument.entity';
import { CalibrationHistory } from '../instruments/calibration-history.entity';
import { Calibration } from '../calibration/calibration.entity';
import { CalibrationAuditLog } from '../calibration/calibration-audit-log.entity';
import { CalibrationDraft } from '../calibration/calibration-draft.entity';
import { CalibrationTemplate } from '../calibration-templates/entities/calibration-template.entity';
import { TemplateAuditLog } from '../calibration-templates/entities/template-audit-log.entity';
import { Role } from '../roles/role.entity';
import { RolesService } from '../roles/roles.service';
import { EMAIL_IN_USE, requirePassword, requireValidEmail, rethrowEmailInUse } from '../common/account';
import { Setting } from '../settings/entities/setting.entity';
import { Notification } from '../notifications/notification.entity';
import { ReminderFrequncy } from '../reminder/reminder.entity';
import { UpdateCompanyAccessDto, UpdateCompanyDto, CreateCompanyByAdminDto } from './dto/super-admin.dto';

@Injectable()
export class SuperAdminService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Company)
    private readonly companyRepository: Repository<Company>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Instrument)
    private readonly instrumentRepository: Repository<Instrument>,
    @InjectRepository(Calibration)
    private readonly calibrationRepository: Repository<Calibration>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    private readonly rolesService: RolesService,
  ) {}

  async createCompany(dto: CreateCompanyByAdminDto) {
    const companyName = dto.companyName.trim();
    const email = requireValidEmail(dto.registeredEmail);
    const password = await bcrypt.hash(requirePassword(dto.adminPassword), 10);

    // All or nothing: a failure never leaves a company without an admin
    return this.dataSource
      .transaction(async (manager) => {
        const companies = manager.getRepository(Company);
        const users = manager.getRepository(User);

        const existing = await companies
          .createQueryBuilder('company')
          .where('LOWER(company.companyName) = LOWER(:name)', { name: companyName })
          .orWhere('LOWER(company.registeredEmail) = :email', { email })
          .getOne();
        if (existing) {
          throw new ConflictException(
            existing.companyName?.toLowerCase() === companyName.toLowerCase()
              ? 'A company with this name already exists'
              : 'A company with this registered email already exists',
          );
        }

        // An account of another company is never moved. Only an account without a company can be reused.
        let adminUser = await users
          .createQueryBuilder('user')
          .where('LOWER(user.email) = :email', { email })
          .getOne();
        if (adminUser && (adminUser.companyId || adminUser.isSuperAdmin)) {
          throw new ConflictException(EMAIL_IN_USE);
        }
        adminUser ??= users.create({ email, isSuperAdmin: false });
        adminUser.name = dto.adminName?.trim() || adminUser.name || 'Company Admin';
        adminUser.password = password;
        adminUser.onboarded = true;
        adminUser = await users.save(adminUser);

        const now = new Date();
        const expiry = dto.accessExpiryDate
          ? new Date(dto.accessExpiryDate)
          : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
        const company = await companies.save(
          companies.create({
            companyName,
            registeredEmail: email,
            companySize: dto.companySize,
            industry: dto.industry,
            role: 'admin',
            registeredUserId: adminUser.id,
            accessStatus: dto.accessStatus || 'enabled',
            accessStartDate: now,
            accessExpiryDate: (dto.accessStatus === 'time_limited' ? expiry : null) as any,
          }),
        );

        // The company gets its own roles, so the admin never works with a role shared between tenants
        const roles = await this.rolesService.seedCompanyRoles(company.id, manager.getRepository(Role));
        adminUser.companyId = company.id;
        adminUser.roleId = roles.find((role) => role.name === 'Admin')!.id;
        await users.save(adminUser);

        return {
          message: 'Company created successfully',
          company,
          adminUser: { id: adminUser.id, email: adminUser.email, name: adminUser.name },
        };
      })
      .catch(rethrowEmailInUse);
  }

  async listCompanies() {
    const companies = await this.companyRepository.find({
      order: { createdAt: 'DESC' },
    });

    const result: any[] = [];
    for (const company of companies) {
      const userCount = await this.userRepository.count({ where: { companyId: company.id } });
      const instrumentCount = await this.instrumentRepository.count({ where: { companyId: company.id } });
      const calibrationCount = await this.calibrationRepository.count({ where: { companyId: company.id } });

      result.push({
        id: company.id,
        companyName: company.companyName,
        companySize: company.companySize,
        industry: company.industry,
        registeredEmail: company.registeredEmail,
        role: company.role,
        accessStatus: company.accessStatus || 'enabled',
        accessStartDate: company.accessStartDate,
        accessExpiryDate: company.accessExpiryDate,
        createdAt: company.createdAt,
        updatedAt: company.updatedAt,
        userCount,
        instrumentCount,
        calibrationCount,
      });
    }

    return result;
  }

  async getCompanyDetails(companyId: string) {
    const company = await this.companyRepository.findOne({ where: { id: companyId } });
    if (!company) {
      throw new NotFoundException(`Company with ID ${companyId} not found`);
    }

    const users = await this.userRepository.find({
      where: { companyId },
      relations: ['role'],
      order: { createdAt: 'DESC' },
      select: ['id', 'name', 'email', 'roleId', 'designation', 'createdAt', 'updatedAt', 'onboarded'],
    });

    const instrumentCount = await this.instrumentRepository.count({ where: { companyId } });
    const calibrationCount = await this.calibrationRepository.count({ where: { companyId } });
    const roleCount = await this.roleRepository.count({ where: { companyId } });

    return {
      ...company,
      users,
      stats: {
        userCount: users.length,
        instrumentCount,
        calibrationCount,
        roleCount,
      },
    };
  }

  async updateCompany(companyId: string, dto: UpdateCompanyDto) {
    const company = await this.companyRepository.findOne({ where: { id: companyId } });
    if (!company) {
      throw new NotFoundException(`Company with ID ${companyId} not found`);
    }

    if (dto.companyName !== undefined) company.companyName = dto.companyName;
    if (dto.industry !== undefined) company.industry = dto.industry;
    if (dto.companySize !== undefined) company.companySize = dto.companySize;

    return this.companyRepository.save(company);
  }

  async updateAccess(companyId: string, dto: UpdateCompanyAccessDto) {
    const company = await this.companyRepository.findOne({ where: { id: companyId } });
    if (!company) {
      throw new NotFoundException(`Company with ID ${companyId} not found`);
    }

    company.accessStatus = dto.accessStatus;

    if (dto.accessStatus === 'time_limited') {
      if (!dto.accessStartDate || !dto.accessExpiryDate) {
        throw new BadRequestException('Start date and expiry date are required for time-limited access');
      }
      company.accessStartDate = new Date(dto.accessStartDate);
      company.accessExpiryDate = new Date(dto.accessExpiryDate);
    } else {
      company.accessStartDate = null as any;
      company.accessExpiryDate = null as any;
    }

    return this.companyRepository.save(company);
  }

  async getCompanyStats(companyId: string) {
    const company = await this.companyRepository.findOne({ where: { id: companyId } });
    if (!company) {
      throw new NotFoundException(`Company with ID ${companyId} not found`);
    }

    // Get user IDs for this company
    const users = await this.userRepository.find({
      where: { companyId },
      select: ['id'],
    });
    const userIds = users.map(u => u.id);

    const instrumentCount = await this.instrumentRepository.count({ where: { companyId } });
    const calibrationCount = await this.calibrationRepository.count({ where: { companyId } });
    const roleCount = await this.roleRepository.count({ where: { companyId } });

    return {
      companyId,
      companyName: company.companyName,
      userCount: users.length,
      instrumentCount,
      calibrationCount,
      roleCount,
    };
  }

  async deleteCompany(companyId: string, confirmationName: string) {
    const company = await this.companyRepository.findOne({ where: { id: companyId } });
    if (!company) {
      throw new NotFoundException(`Company with ID ${companyId} not found`);
    }

    // Validate confirmation name
    if (!confirmationName || company.companyName.trim().toLowerCase() !== confirmationName.trim().toLowerCase()) {
      throw new BadRequestException('Company name confirmation does not match. Deletion aborted.');
    }

    // Get all user IDs for this company
    const users = await this.userRepository.find({
      where: { companyId },
      select: ['id'],
    });
    const userIds = users.map(u => u.id);

    const deleteSummary: Record<string, number> = {};

    await this.dataSource.transaction(async (manager) => {
      // 1. Calibration audit logs (FK → calibrations)
      const calAuditResult = await manager
        .createQueryBuilder()
        .delete()
        .from('calibration_audit_logs')
        .where('"calibration_id" IN (SELECT id FROM calibrations WHERE "companyId" = :companyId)', { companyId })
        .execute();
      deleteSummary['calibration_audit_logs'] = calAuditResult.affected || 0;

      // 2. Calibrations
      const calibrationResult = await manager
        .createQueryBuilder()
        .delete()
        .from('calibrations')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['calibrations'] = calibrationResult.affected || 0;

      // 3. Calibration drafts (FK → users)
      if (userIds.length > 0) {
        const draftResult = await manager
          .createQueryBuilder()
          .delete()
          .from('calibration_drafts')
          .where('"user_id" IN (:...userIds)', { userIds })
          .execute();
        deleteSummary['calibration_drafts'] = draftResult.affected || 0;
      }

      // 4. Calibration history (FK → instruments)
      const historyResult = await manager
        .createQueryBuilder()
        .delete()
        .from('calibration_history')
        .where('"instrument_id" IN (SELECT id FROM instruments WHERE "companyId" = :companyId)', { companyId })
        .execute();
      deleteSummary['calibration_history'] = historyResult.affected || 0;

      // 5. Template audit logs (sourceCompanyId / destinationCompanyId)
      const templateAuditResult = await manager
        .createQueryBuilder()
        .delete()
        .from('template_audit_logs')
        .where('"sourceCompanyId" = :companyId OR "destinationCompanyId" = :companyId', { companyId })
        .execute();
      deleteSummary['template_audit_logs'] = templateAuditResult.affected || 0;

      // 6. Calibration templates
      const templateResult = await manager
        .createQueryBuilder()
        .delete()
        .from('calibration_templates')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['calibration_templates'] = templateResult.affected || 0;

      // 7. Instruments
      const instrumentResult = await manager
        .createQueryBuilder()
        .delete()
        .from('instruments')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['instruments'] = instrumentResult.affected || 0;

      // 8. Notifications
      const notifResult = await manager
        .createQueryBuilder()
        .delete()
        .from('notifications')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['notifications'] = notifResult.affected || 0;

      // 9. Settings
      const settingsResult = await manager
        .createQueryBuilder()
        .delete()
        .from('settings')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['settings'] = settingsResult.affected || 0;

      // 10. Reminder Frequency
      const reminderResult = await manager
        .createQueryBuilder()
        .delete()
        .from('ReminderFrequncy')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['reminders'] = reminderResult.affected || 0;

      // 11. Upload jobs
      const uploadResult = await manager
        .createQueryBuilder()
        .delete()
        .from('upload_jobs')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['upload_jobs'] = uploadResult.affected || 0;

      // 12. Backup schedules
      const backupSchedResult = await manager
        .createQueryBuilder()
        .delete()
        .from('backup_schedules')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['backup_schedules'] = backupSchedResult.affected || 0;

      // 13. Users (never delete platform Super Admin accounts!)
      await manager
        .createQueryBuilder()
        .update('users')
        .set({ companyId: null })
        .where('"companyId" = :companyId AND "isSuperAdmin" = true', { companyId })
        .execute();

      const usersResult = await manager
        .createQueryBuilder()
        .delete()
        .from('users')
        .where('"companyId" = :companyId AND "isSuperAdmin" = false', { companyId })
        .execute();
      deleteSummary['users'] = usersResult.affected || 0;

      // 14. Roles (deleted after users so users.roleId does not violate FK)
      const rolesResult = await manager
        .createQueryBuilder()
        .delete()
        .from('roles')
        .where('"companyId" = :companyId', { companyId })
        .execute();
      deleteSummary['roles'] = rolesResult.affected || 0;

      // Certificate and ULR counters
      for (const table of ['number_sequences', 'issued_numbers']) {
        const result = await manager
          .createQueryBuilder()
          .delete()
          .from(table)
          .where('"companyId" = :companyId', { companyId })
          .execute();
        deleteSummary[table] = result.affected || 0;
      }

      // 15. Company itself
      await manager
        .createQueryBuilder()
        .delete()
        .from('companies')
        .where('id = :companyId', { companyId })
        .execute();
      deleteSummary['companies'] = 1;
    });

    return {
      message: `Company "${company.companyName}" and all associated data deleted successfully.`,
      deleteSummary,
    };
  }
}
