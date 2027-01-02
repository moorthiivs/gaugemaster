import { BadRequestException, ConflictException } from '@nestjs/common';
import { UsersService } from './users.service';

/** Tenant B already has moorthi@gaugemaster.com. */
function setup(saveError?: any) {
  const users: any[] = [
    { id: 'b1', email: 'moorthi@gaugemaster.com', name: 'Moorthi B', companyId: 'B', roleId: 'rb' },
    { id: 'a1', email: 'anu@a.test', name: 'Anu', companyId: 'A', roleId: 'ra' },
  ];
  const repo = {
    createQueryBuilder: () => {
      let wanted = '';
      let exact = true;
      const qb: any = {
        addSelect: () => qb,
        leftJoinAndSelect: () => qb,
        where: (sql: string, p: any) => ((wanted = p.email), (exact = !/LOWER/i.test(sql)), qb),
        getOne: async () =>
          users.find((u) => (exact ? u.email === wanted : u.email.toLowerCase() === wanted.toLowerCase())) ?? null,
      };
      return qb;
    },
    findOne: async ({ where }: any) => users.find((u) => u.id === where.id) ?? null,
    create: (x: any) => x,
    update: async (id: string, patch: any) => Object.assign(users.find((u) => u.id === id), patch),
    save: async (x: any) => {
      if (saveError) throw saveError;
      if (!users.includes(x)) users.push(x);
      return x;
    },
  };
  const service = new UsersService(repo as any, {} as any, { findOne: async ({ where }: any) => ({ id: 'role-1', name: 'Admin', ...where }) } as any);
  return { service, users };
}
const inA = { name: 'Moorthi', password: 'Secret-123', companyId: 'A', roleId: 'Viewer' };

describe('An email address belongs to one account in the whole system', () => {
  it.each(['moorthi@gaugemaster.com', 'Moorthi@GaugeMaster.com', '  moorthi@gaugemaster.com '])(
    'tenant A cannot create "%s" when tenant B already uses it',
    async (email) => {
      const { service, users } = setup();
      await expect(service.createUser({ ...inA, email })).rejects.toThrow(ConflictException);
      expect(users).toHaveLength(2);
    },
  );

  it('the error does not say which company uses the address', async () => {
    const { service } = setup();
    const error: any = await service.createUser({ ...inA, email: 'moorthi@gaugemaster.com' }).catch((e) => e);
    expect(error.message).toBe('This email address is already used by another account. Use a different one.');
  });

  it('tenant A cannot change a user to an address of tenant B', async () => {
    const { service, users } = setup();
    await expect(service.updateUser('a1', { email: 'MOORTHI@gaugemaster.com' })).rejects.toThrow(ConflictException);
    expect(users[1].email).toBe('anu@a.test');
  });

  it('two requests at the same moment give the same clear error', async () => {
    const { service } = setup({ code: '23505' });
    await expect(service.createUser({ ...inA, email: 'new@a.test' })).rejects.toThrow(ConflictException);
  });

  it('a free address is saved in lower case, in the company of the caller', async () => {
    const { service, users } = setup();
    await service.createUser({ ...inA, email: ' New.User@A.test ' });
    expect(users[2]).toMatchObject({ email: 'new.user@a.test', companyId: 'A' });
  });

  it('login finds the account whatever the letter case', async () => {
    const { service } = setup();
    expect((await service.findByEmail('MOORTHI@gaugemaster.com'))?.id).toBe('b1');
  });

  it('refuses an address that is not valid', async () => {
    const { service } = setup();
    await expect(service.createUser({ ...inA, email: 'moorthi' })).rejects.toThrow(BadRequestException);
  });

  it.each([undefined, '', 'short'])('never creates a user with a default or short password (%s)', async (password) => {
    const { service, users } = setup();
    await expect(service.createUser({ ...inA, email: 'new@a.test', password })).rejects.toThrow(BadRequestException);
    expect(users).toHaveLength(2);
  });

  it('checking an address never changes the account that uses it', async () => {
    const { service, users } = setup();
    users[0].roleId = null;
    await service.createUser({ ...inA, email: 'moorthi@gaugemaster.com' }).catch(() => undefined);
    await service.updateUser('a1', { email: 'moorthi@gaugemaster.com' }).catch(() => undefined);
    expect(users[0].roleId).toBeNull();
  });

  it('a new user needs a role (without one the login would make them Admin)', async () => {
    const { service, users } = setup();
    await expect(service.createUser({ ...inA, email: 'new@a.test', roleId: undefined })).rejects.toThrow(BadRequestException);
    expect(users).toHaveLength(2);
  });
});
