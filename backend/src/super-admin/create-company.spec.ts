import { BadRequestException, ConflictException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateCompanyByAdminDto } from './dto/super-admin.dto';
import { SuperAdminService } from './super-admin.service';

function setup() {
  const users: any[] = [
    { id: 'b1', email: 'moorthi@gaugemaster.com', name: 'Moorthi B', companyId: 'B', roleId: 'rb', password: 'old' },
    { id: 'free', email: 'free@x.test', name: 'Free', companyId: null, password: 'old' },
    { id: 'root', email: 'root@x.test', name: 'Root', companyId: null, isSuperAdmin: true, password: 'old' },
  ];
  const companies: any[] = [{ id: 'B', companyName: 'Beta Ltd', registeredEmail: 'office@beta.test' }];
  const table = (rows: any[], idPrefix: string) => ({
    create: (x: any) => x,
    save: async (x: any) => {
      if (!rows.includes(x)) rows.push(Object.assign(x, { id: `${idPrefix}${rows.length}` }));
      return x;
    },
    findOne: async ({ where }: any) =>
      rows.find((r) => [where].flat().some((w: any) => Object.keys(w).every((k) => r[k] === w[k]))) ?? null,
    createQueryBuilder: () => {
      let p: any = {};
      const match = (r: any) =>
        (p.name && r.companyName?.toLowerCase() === p.name.toLowerCase()) ||
        (p.email && (r.registeredEmail ?? r.email)?.toLowerCase() === p.email.toLowerCase());
      const qb: any = {
        where: (_: string, q: any) => ((p = { ...p, ...q }), qb),
        orWhere: (_: string, q: any) => ((p = { ...p, ...q }), qb),
        getOne: async () => rows.find(match) ?? null,
      };
      return qb;
    },
  });
  const tables: any = { User: table(users, 'user-'), Company: table(companies, 'company-'), Role: {} };
  const manager = { getRepository: (entity: any) => tables[entity.name] };
  const dataSource = { transaction: (work: any) => work(manager) };
  const roles = {
    seedCompanyRoles: async (id: string) => [{ id: `admin-of-${id}`, name: 'Admin', companyId: id }],
  };
  const service = new (SuperAdminService as any)(
    dataSource, tables.Company, tables.User, {}, {}, {}, roles,
  ) as SuperAdminService;
  return { service, users, companies };
}
const dto = { companyName: 'Alpha Ltd', registeredEmail: 'owner@alpha.test', adminPassword: 'Strong-pass-1' };
const invalidFields = async (x: any) =>
  (await validate(plainToInstance(CreateCompanyByAdminDto, x))).map((e) => e.property);

describe('Super admin creates a company', () => {
  it.each([undefined, '', '   ', 'short'])('refuses a missing or short password (%p): no default password', async (adminPassword) => {
    expect(await invalidFields({ ...dto, adminPassword })).toContain('adminPassword');
    const { service, companies, users } = setup();
    await expect(service.createCompany({ ...dto, adminPassword } as any)).rejects.toThrow(BadRequestException);
    expect([companies.length, users.length]).toEqual([1, 3]);
  });

  it('refuses a wrong email and an empty company name', async () => {
    expect(await invalidFields({ ...dto, registeredEmail: 'owner', companyName: '  ' })).toEqual(
      expect.arrayContaining(['registeredEmail', 'companyName']),
    );
    expect(await invalidFields(dto)).toEqual([]);
  });

  it.each(['moorthi@gaugemaster.com', 'Moorthi@Gaugemaster.com'])(
    'refuses %s, used in another company, and leaves that account alone',
    async (registeredEmail) => {
      const { service, users, companies } = setup();
      await expect(service.createCompany({ ...dto, registeredEmail })).rejects.toThrow(ConflictException);
      expect(companies).toHaveLength(1);
      expect(users[0]).toMatchObject({ companyId: 'B', roleId: 'rb', password: 'old' });
    },
  );

  it('refuses the email of a super admin', async () => {
    const { service } = setup();
    await expect(service.createCompany({ ...dto, registeredEmail: 'root@x.test' })).rejects.toThrow(ConflictException);
  });

  it('refuses a company name that exists, whatever the letter case', async () => {
    const { service } = setup();
    await expect(service.createCompany({ ...dto, companyName: 'BETA ltd' })).rejects.toThrow(ConflictException);
  });

  it('creates the admin with the typed password and the Admin role of the new company', async () => {
    const { service, users, companies } = setup();
    const result: any = await service.createCompany({ ...dto, registeredEmail: 'Owner@Alpha.test' });
    const admin = users[3];
    expect(admin).toMatchObject({ email: 'owner@alpha.test', companyId: companies[1].id, roleId: `admin-of-${companies[1].id}` });
    expect(await bcrypt.compare('Strong-pass-1', admin.password)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(admin.password);
  });

  it('an old account without a company is reused and gets the typed password', async () => {
    const { service, users, companies } = setup();
    await service.createCompany({ ...dto, registeredEmail: 'free@x.test' });
    expect(users).toHaveLength(3);
    expect(users[1].companyId).toBe(companies[1].id);
    expect(await bcrypt.compare('Strong-pass-1', users[1].password)).toBe(true);
  });
});
