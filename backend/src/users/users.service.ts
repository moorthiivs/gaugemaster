import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { User } from './user.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { isUUID } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import { Company } from 'src/company/entities/company.entity';
import { EMAIL_IN_USE, normalizeEmail, requirePassword, requireValidEmail, rethrowEmailInUse } from '../common/account';

import { Role } from '../roles/role.entity';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Company)
    private readonly companyRepository: Repository<Company>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
  ) {}

  async findAll(companyId?: string): Promise<User[]> {
    const query = this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.role', 'role')
      .leftJoinAndSelect('user.company', 'company')
      .orderBy('user.createdAt', 'DESC');

    if (companyId) {
      query.where('user.companyId = :companyId', { companyId });
    }

    return query.getMany();
  }

  async findOne(id: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { id },
      relations: ['role', 'company'],
    });
    if (!user) {
      throw new NotFoundException(`User with ID ${id} not found`);
    }
    return user;
  }

  async findByEmail(email: string) {
    const user = await this.userRepository
      .createQueryBuilder('user')
      .addSelect('user.password')
      .leftJoinAndSelect('user.role', 'role')
      .leftJoinAndSelect('user.company', 'company')
      .where('LOWER(user.email) = :email', { email: normalizeEmail(email) })
      .getOne();

    if (user && user.companyId && !user.roleId) {
      const adminRole = await this.roleRepository.findOne({
        where: [{ companyId: user.companyId, name: 'Admin' }, { name: 'Admin', isSystemDefault: true, companyId: IsNull() }],
      });
      if (adminRole) {
        user.roleId = adminRole.id;
        user.role = adminRole;
        await this.userRepository.update(user.id, { roleId: adminRole.id });
      }
    }

    return user;
  }

  /**
   * Finds a role (by id or name) that a user of this company may have: one of the
   * company's own roles, or a shared system role. Roles of other companies are refused.
   */
  private async resolveAssignableRole(roleIdOrName: string, companyId?: string | null): Promise<Role> {
    const key = isUUID(roleIdOrName) ? { id: roleIdOrName } : { name: roleIdOrName };
    const role =
      (companyId && (await this.roleRepository.findOne({ where: { ...key, companyId } }))) ||
      (await this.roleRepository.findOne({ where: { ...key, companyId: IsNull() } }));
    if (!role) {
      throw new BadRequestException('The selected role does not exist in this company');
    }
    return role;
  }

  /** Only looks: unlike findByEmail it never touches the account, which may belong to another company. */
  private async assertEmailIsFree(email: string): Promise<void> {
    const existing = await this.userRepository
      .createQueryBuilder('user')
      .where('LOWER(user.email) = :email', { email })
      .getOne();
    if (existing) {
      throw new ConflictException(EMAIL_IN_USE);
    }
  }

  async createUser(data: {
    name: string;
    email: string;
    password?: string;
    roleId?: string;
    designation?: string;
    signature?: string;
    additionalEmails?: string[];
    companyId?: string;
  }): Promise<User> {
    const email = requireValidEmail(data.email);
    const password = requirePassword(data.password);
    await this.assertEmailIsFree(email);

    const targetCompanyId = data.companyId;
    if (!targetCompanyId) {
      throw new BadRequestException('A company is required to create a user');
    }

    if (!data.roleId) {
      throw new BadRequestException('Select a role for the user');
    }
    const assignedRole = await this.resolveAssignableRole(data.roleId, targetCompanyId);

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = this.userRepository.create({
      name: data.name,
      email,
      password: hashedPassword,
      roleId: assignedRole.id,
      role: assignedRole,
      designation: data.designation,
      signature: data.signature,
      additionalEmails: data.additionalEmails || [],
      companyId: targetCompanyId,
      onboarded: true,
    });

    return this.userRepository.save(user).catch(rethrowEmailInUse);
  }

  async updateUser(
    id: string,
    data: {
      name?: string;
      email?: string;
      password?: string;
      roleId?: string;
      designation?: string;
      signature?: string;
      additionalEmails?: string[];
      companyId?: string;
    },
  ): Promise<User> {
    const user = await this.findOne(id);

    if (data.email && normalizeEmail(data.email) !== normalizeEmail(user.email)) {
      const email = requireValidEmail(data.email);
      await this.assertEmailIsFree(email);
      user.email = email;
    }

    if (data.name) user.name = data.name;
    if (data.designation !== undefined) user.designation = data.designation;
    if (data.signature !== undefined) user.signature = data.signature;
    if (data.additionalEmails !== undefined) user.additionalEmails = data.additionalEmails;
    if (data.companyId && !user.isSuperAdmin) user.companyId = data.companyId;

    if (data.roleId !== undefined && data.roleId !== '') {
      const role = await this.resolveAssignableRole(data.roleId, user.companyId);
      user.roleId = role.id;
      user.role = role;
    }

    if (data.password && data.password.trim() !== '') {
      user.password = await bcrypt.hash(requirePassword(data.password), 10);
    }

    await this.userRepository.save(user).catch(rethrowEmailInUse);
    return this.findOne(id);
  }

  async removeUser(id: string): Promise<void> {
    const user = await this.findOne(id);
    if (user.isSuperAdmin) {
      throw new BadRequestException('Cannot delete Super Admin platform account');
    }

    // Safely clear registeredUserId reference on any company where this user was the registered contact
    await this.companyRepository.update(
      { registeredUserId: user.id },
      { registeredUserId: null as any },
    );

    await this.userRepository.remove(user);
  }

}
