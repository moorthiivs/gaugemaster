import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Company } from './entities/company.entity';
import { CreateCompanyDto } from './dto/create-company.dto';
import { UsersService } from 'src/users/users.service';
import { RolesService } from 'src/roles/roles.service';
import { User } from 'src/users/user.entity';

@Injectable()
export class CompanyService {
  constructor(
    private readonly usersService: UsersService,
    private readonly rolesService: RolesService,
    @InjectRepository(Company)
    private readonly companyRepository: Repository<Company>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) { }

  async create(createCompanyDto: CreateCompanyDto, userId: string): Promise<Company> {
    const owner = await this.userRepository.findOne({ where: { id: userId } });
    if (!owner) {
      throw new UnauthorizedException('User not found');
    }
    if (owner.isSuperAdmin) {
      throw new ForbiddenException('A super admin creates companies from the super admin page');
    }
    if (owner.companyId) {
      throw new ConflictException('You already belong to a company');
    }

    const now = new Date();
    const defaultExpiry = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000); // Default 30-day trial

    // 1. Create new company entity with default 30-day time-limited trial access
    const company = this.companyRepository.create({
      accessStatus: 'time_limited',
      accessStartDate: now,
      accessExpiryDate: defaultExpiry,
      companyName: createCompanyDto.companyName,
      companySize: createCompanyDto.companySize,
      industry: createCompanyDto.industry,
      role: createCompanyDto.role,
      // Always the caller: never an id or email sent in the request
      registeredUserId: owner.id,
      registeredEmail: owner.email,
    });

    // 2. Save to generate company.id
    const savedCompany = await this.companyRepository.save(company);

    // 3. Seed dedicated company-scoped default roles for 100% tenant isolation
    const companyRoles = await this.rolesService.seedCompanyRoles(savedCompany.id);
    const adminRole = companyRoles.find(r => r.name === 'Admin');

    // 4. Update the user with the new companyId & company Admin role
    if (savedCompany.registeredUserId) {
      await this.usersService.updateCompany(
        savedCompany.id,
        savedCompany.registeredUserId,
      );

      if (adminRole) {
        await this.userRepository.update(savedCompany.registeredUserId, {
          roleId: adminRole.id,
          designation: createCompanyDto.role || 'Admin',
        });
      }
    }

    return {
      ...savedCompany,
      adminRole: adminRole || null,
    } as any;
  }

  /** Without a companyId (super admin only) every company is returned. */
  async findAll(companyId?: string): Promise<Company[]> {
    return this.companyRepository.find(companyId ? { where: { id: companyId } } : undefined);
  }
}
