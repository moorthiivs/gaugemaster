import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';
const ROLE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROLE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROLE_SYSTEM = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** Matches a TypeORM `where` (object or list of objects, IsNull supported) against a row. */
const matches = (row: any, where: any): boolean =>
  (Array.isArray(where) ? where : [where]).some((w) =>
    Object.entries(w).every(([k, v]: [string, any]) =>
      v && v._type === 'isNull' ? row[k] == null : row[k] === v,
    ),
  );

function setup() {
  const users: any[] = [
    { id: 'super', email: 'super@x.test', name: 'Super', companyId: null, isSuperAdmin: true },
    { id: 'adminA', email: 'a@x.test', name: 'Admin A', companyId: COMPANY_A, isSuperAdmin: false },
    { id: 'staffA', email: 'sa@x.test', name: 'Staff A', companyId: COMPANY_A, isSuperAdmin: false },
    { id: 'staffB', email: 'sb@x.test', name: 'Staff B', companyId: COMPANY_B, isSuperAdmin: false },
    { id: 'newcomer', email: 'n@x.test', name: 'Newcomer', companyId: null, isSuperAdmin: false },
  ];
  const roles: any[] = [
    { id: ROLE_B, name: 'Admin', companyId: COMPANY_B },
    { id: ROLE_SYSTEM, name: 'Viewer', companyId: null, isSystemDefault: true },
    { id: ROLE_A, name: 'Admin', companyId: COMPANY_A },
  ];
  const companies: any[] = [{ id: COMPANY_B }, { id: COMPANY_A }];

  const qb = () => {
    let filter = (_: any) => true;
    const b: any = {
      leftJoinAndSelect: () => b,
      addSelect: () => b,
      orderBy: () => b,
      where: (_: string, p: any) => {
        filter = (u) => Object.entries(p).every(([k, v]) => u[k] === v);
        return b;
      },
      getMany: async () => users.filter(filter),
      getOne: async () => users.find(filter) ?? null,
    };
    return b;
  };
  const repo = (rows: any[]) => ({
    findOne: async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null,
    create: (x: any) => x,
    save: async (x: any) => {
      if (!rows.includes(x)) rows.push(x);
      return x;
    },
    update: async () => undefined,
    remove: async (x: any) => void rows.splice(rows.indexOf(x), 1),
    createQueryBuilder: qb,
  });
  const service = new UsersService(repo(users) as any, repo(companies) as any, repo(roles) as any);
  return { controller: new UsersController(service), users, roles };
}

const asAdminA = { user: { userId: 'adminA', companyId: COMPANY_A, isSuperAdmin: false } };
const asNobody = { user: { userId: 'newcomer', companyId: null, isSuperAdmin: false } };
const asSuper = { user: { userId: 'super', companyId: null, isSuperAdmin: true } };

describe('Bug 1: no cross-company or super-admin account takeover', () => {
  it('a company admin cannot change a super admin', async () => {
    const { controller, users } = setup();
    await expect(
      controller.updateUser('super', { email: 'evil@x.test', password: 'Hacked123!' }, asAdminA),
    ).rejects.toThrow(ForbiddenException);
    expect(users[0].email).toBe('super@x.test');
    expect(users[0].password).toBeUndefined();
  });

  it('a company admin cannot change, view or delete a user without a company', async () => {
    const { controller, users } = setup();
    await expect(controller.updateUser('newcomer', { password: 'x' }, asAdminA)).rejects.toThrow(ForbiddenException);
    await expect(controller.findOne('newcomer', asAdminA)).rejects.toThrow(ForbiddenException);
    await expect(controller.removeUser('newcomer', asAdminA)).rejects.toThrow(ForbiddenException);
    expect(users).toHaveLength(5);
  });

  it('a user without a company cannot list, view, change, create or delete users', async () => {
    const { controller, users } = setup();
    await expect(controller.findAll(asNobody)).rejects.toThrow(ForbiddenException);
    await expect(controller.findOne('staffB', asNobody)).rejects.toThrow(ForbiddenException);
    await expect(controller.updateUser('staffB', { password: 'x' }, asNobody)).rejects.toThrow(ForbiddenException);
    await expect(controller.removeUser('staffB', asNobody)).rejects.toThrow(ForbiddenException);
    await expect(controller.createUser({ name: 'E', email: 'e@x.test' }, asNobody)).rejects.toThrow(ForbiddenException);
    expect(users).toHaveLength(5);
  });

  it('a company admin cannot touch another company', async () => {
    const { controller } = setup();
    await expect(controller.updateUser('staffB', { password: 'x' }, asAdminA)).rejects.toThrow(ForbiddenException);
    await expect(controller.removeUser('staffB', asAdminA)).rejects.toThrow(ForbiddenException);
  });

  it('a role that belongs to another company is refused', async () => {
    const { controller, users } = setup();
    await expect(controller.updateUser('staffA', { roleId: ROLE_B }, asAdminA)).rejects.toThrow(BadRequestException);
    await expect(
      controller.createUser({ name: 'E', email: 'e@x.test', roleId: ROLE_B }, asAdminA),
    ).rejects.toThrow(BadRequestException);
    expect(users.find((u) => u.id === 'staffA').roleId).toBeUndefined();
  });

  it('a role given by name resolves to the own company role', async () => {
    const { controller } = setup();
    const u = await controller.updateUser('staffA', { roleId: 'Admin' }, asAdminA);
    expect(u.roleId).toBe(ROLE_A);
  });

  it('a new user is never put in an arbitrary company', async () => {
    const { controller, users } = setup();
    await expect(controller.createUser({ name: 'E', email: 'e@x.test' }, asSuper)).rejects.toThrow(BadRequestException);
    expect(users).toHaveLength(5);
  });

  it('normal work still succeeds', async () => {
    const { controller } = setup();
    expect((await controller.findAll(asAdminA)).map((u) => u.id)).toEqual(['adminA', 'staffA']);
    expect(await controller.findAll(asSuper)).toHaveLength(5);
    expect((await controller.updateUser('staffA', { designation: 'QA', roleId: ROLE_SYSTEM }, asAdminA)).roleId).toBe(ROLE_SYSTEM);
    expect((await controller.updateUser('staffB', { name: 'Renamed' }, asSuper)).name).toBe('Renamed');
    const created = await controller.createUser({ name: 'E', email: 'e@x.test', password: 'Secret123!', roleId: ROLE_A }, asAdminA);
    expect(created.companyId).toBe(COMPANY_A);
    await controller.removeUser('staffA', asAdminA);
  });
});
