import { ConflictException, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { CompanyController } from './company.controller';
import { CompanyService } from './company.service';

function setup() {
  const users: any[] = [
    { id: 'owner', email: 'owner@x.test', companyId: null },
    { id: 'staffB', email: 'b@x.test', companyId: 'company-b' },
    { id: 'super', email: 's@x.test', companyId: null, isSuperAdmin: true },
  ];
  const companies: any[] = [{ id: 'company-b' }, { id: 'company-c' }];
  const companyRepo = {
    create: (x: any) => ({ id: 'company-new', ...x }),
    save: async (x: any) => (companies.push(x), x),
    find: async (o?: any) => (o?.where?.id ? companies.filter((c) => c.id === o.where.id) : companies),
  };
  const userRepo = {
    findOne: async ({ where }: any) => users.find((u) => u.id === where.id) ?? null,
    update: async (id: string, patch: any) => Object.assign(users.find((u) => u.id === id), patch),
  };
  const usersService = {
    updateCompany: async (c: string, id: string) => Object.assign(users.find((u) => u.id === id), { companyId: c }),
  };
  const rolesService = { seedCompanyRoles: async () => [{ id: 'role-admin', name: 'Admin' }] };
  const service = new CompanyService(usersService as any, rolesService as any, companyRepo as any, userRepo as any);
  return { controller: new CompanyController(service), users, companies };
}
const dto = { companyName: 'New Co', role: 'Admin', registeredUserId: 'staffB', registeredEmail: 'b@x.test' };

describe('Bug 3: company registration needs a login and only affects the caller', () => {
  it('requires a login', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, CompanyController.prototype.create);
    expect(guards?.length).toBeGreaterThan(0);
  });

  it('ignores the user id and email in the request', async () => {
    const { controller, users } = setup();
    const res = await controller.create(dto as any, { user: { userId: 'owner' } });
    expect(res).toMatchObject({ registeredUserId: 'owner', registeredEmail: 'owner@x.test', accessStatus: 'time_limited' });
    expect(users[0]).toMatchObject({ companyId: 'company-new', roleId: 'role-admin' });
    expect(users[1]).toEqual({ id: 'staffB', email: 'b@x.test', companyId: 'company-b' });
  });

  it('a user who already has a company cannot register another', async () => {
    const { controller, companies } = setup();
    await expect(controller.create(dto as any, { user: { userId: 'staffB' } })).rejects.toThrow(ConflictException);
    expect(companies).toHaveLength(2);
  });

  it('a super admin cannot be bound to a company', async () => {
    const { controller, companies } = setup();
    await expect(controller.create(dto as any, { user: { userId: 'super' } })).rejects.toThrow(ForbiddenException);
    expect(companies).toHaveLength(2);
  });

  it('access dates cannot be chosen by the caller', async () => {
    const { controller } = setup();
    const res: any = await controller.create({ ...dto, accessStatus: 'enabled' } as any, { user: { userId: 'owner' } });
    expect(res.accessStatus).toBe('time_limited');
  });

  it('the company list shows only the own company, all for a super admin', async () => {
    const { controller } = setup();
    expect(await controller.findAll({ user: { companyId: 'company-b' } })).toEqual([{ id: 'company-b' }]);
    expect(await controller.findAll({ user: { isSuperAdmin: true } })).toHaveLength(2);
  });
});
