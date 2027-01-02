import { ForbiddenException } from '@nestjs/common';
import { assertSameCompany } from './tenant';

describe('assertSameCompany', () => {
  const ok = (user: any, company: any) => expect(() => assertSameCompany(user, company)).not.toThrow();
  const no = (user: any, company: any) => expect(() => assertSameCompany(user, company)).toThrow(ForbiddenException);

  it('allows the own company and super admins', () => {
    ok({ companyId: 'a' }, 'a');
    ok({ isSuperAdmin: true }, 'a');
    ok({ isSuperAdmin: true }, null);
  });
  it('refuses another company and every case where a company is missing', () => {
    no({ companyId: 'a' }, 'b');
    no({ companyId: 'a' }, null);
    no({ companyId: null }, 'b');
    no({}, undefined);
    no(undefined, 'a');
  });
});
