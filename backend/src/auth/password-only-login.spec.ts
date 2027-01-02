import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { AuthController } from './auth.controller';
import { AuthModule } from './auth.module';

describe('Sign-in is by email and password only', () => {
  it('has no Google sign-in route', () => {
    const paths = Object.getOwnPropertyNames(AuthController.prototype)
      .map((m) => (AuthController.prototype as any)[m])
      .filter((f) => Reflect.hasMetadata(METHOD_METADATA, f))
      .map((f) => Reflect.getMetadata(PATH_METADATA, f));
    expect(paths).toContain('login');
    expect(paths.filter((p) => /google/i.test(p))).toEqual([]);
  });

  it('registers no Google strategy', () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AuthModule).map((p: any) => p.name);
    expect(providers).toContain('JwtStrategy');
    expect(providers.filter((n: string) => /google/i.test(n))).toEqual([]);
  });

});
