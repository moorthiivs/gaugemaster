import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';

const make = (row: any) =>
  new JwtStrategy({ get: () => 'test-secret' } as any, { findOne: async () => row } as any);

describe('JwtStrategy: identity comes from the database, not from the token', () => {
  it('uses the current company and super-admin flag', async () => {
    const strategy = make({ id: 'u1', email: 'u@x.test', name: 'Real Name', companyId: 'company-new', isSuperAdmin: false, role: { id: 'r', name: 'Viewer' } });
    const user = await strategy.validate({ sub: 'u1', companyId: 'company-old', isSuperAdmin: true, name: 'Old', role: 'Admin' });
    expect(user).toMatchObject({ id: 'u1', userId: 'u1', companyId: 'company-new', isSuperAdmin: false, name: 'Real Name', role: 'Viewer' });
  });

  it('rejects the token of a deleted user', async () => {
    await expect(make(null).validate({ sub: 'gone' })).rejects.toThrow(UnauthorizedException);
  });
});
