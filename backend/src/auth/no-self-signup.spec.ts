import { ForbiddenException } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import * as bcrypt from 'bcryptjs';
import { CompanyController } from '../company/company.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

const routes = (controller: any) =>
  Object.getOwnPropertyNames(controller.prototype)
    .map((m) => controller.prototype[m])
    .filter((f) => Reflect.hasMetadata(METHOD_METADATA, f))
    .map((f) => Reflect.getMetadata(PATH_METADATA, f));

function authWith(user: any) {
  const users = { findByEmail: async () => user, findOne: async () => user };
  const jwt = { sign: () => 'token', verify: () => ({ type: 'refresh', sub: user.id }) };
  const config = { get: (k: string) => (k === 'JWT_SECRET' ? 'test' : undefined) };
  return new AuthService(jwt as any, config as any, users as any, {} as any);
}

describe('Only the super admin creates companies: there is no self sign-up', () => {
  it('has no public sign-up route', () => {
    expect(routes(AuthController)).toContain('login');
    expect(routes(AuthController)).not.toContain('register');
  });

  it('has no route where a user registers a company', () => {
    expect(routes(CompanyController)).not.toContain('register');
  });

  it('an account without a company cannot log in, refresh or load its profile', async () => {
    const password = await bcrypt.hash('Right-pass-1', 4);
    const auth = authWith({ id: 'u1', email: 'old@x.test', name: 'Old', password, companyId: null });
    await expect(auth.login({ email: 'old@x.test', password: 'Right-pass-1' })).rejects.toThrow(ForbiddenException);
    await expect(auth.refreshToken('r')).rejects.toThrow(ForbiddenException);
    await expect(auth.getMe('u1')).rejects.toThrow(ForbiddenException);
  });

  it('a super admin has no company and can still log in', async () => {
    const password = await bcrypt.hash('Right-pass-1', 4);
    const auth = authWith({ id: 's1', email: 's@x.test', name: 'S', password, companyId: null, isSuperAdmin: true });
    await expect(auth.login({ email: 's@x.test', password: 'Right-pass-1' })).resolves.toBeDefined();
    await expect(auth.getMe('s1')).resolves.toMatchObject({ isSuperAdmin: true });
  });
});
