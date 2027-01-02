import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { TenantInterceptor } from './tenant.interceptor';
import { AllowWithoutCompany, TenantRecord } from './tenant.decorators';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const OWN = 'aaaaaaaa-0000-4000-8000-000000000001';
const FOREIGN = 'bbbbbbbb-0000-4000-8000-000000000001';
const SHARED = 'cccccccc-0000-4000-8000-000000000001';
const FOREIGN_DRAFT = 'dddddddd-0000-4000-8000-000000000001';

class Thing {}
class Draft {}
class Routes {
  plain() {}
  @TenantRecord(Thing) byId() {}
  @TenantRecord(Thing, { allowShared: true }) readShared() {}
  @TenantRecord(Thing, { in: 'body', key: 'ids' }) bulk() {}
  @TenantRecord(Thing, { in: 'body', key: 'dto.thing_id' }) nested() {}
  @TenantRecord(Thing) @TenantRecord(Thing, { in: 'query', key: 'other' }) two() {}
  @TenantRecord(Draft, { via: 'user' }) draft() {}
  @AllowWithoutCompany() open() {}
}

const rows: Record<string, any> = {
  [OWN]: { companyId: A },
  [FOREIGN]: { companyId: B },
  [SHARED]: { companyId: null },
  [FOREIGN_DRAFT]: { user: { companyId: B } },
};
const dataSource: any = { getRepository: () => ({ findOne: async ({ where }: any) => rows[where.id] ?? null }) };
const interceptor = new TenantInterceptor(new Reflector(), dataSource);

const call = (route: keyof Routes, req: any) =>
  interceptor.intercept(
    {
      getType: () => 'http',
      getHandler: () => Routes.prototype[route],
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => ({ params: {}, query: {}, ...req }) }),
    } as any,
    { handle: () => of('ok') },
  );
const user = { userId: 'u', companyId: A };
const allowed = (p: Promise<any>) => expect(p).resolves.toBeDefined();
const refused = (p: Promise<any>) => expect(p).rejects.toThrow(ForbiddenException);

describe('Bug 4: TenantInterceptor', () => {
  it('leaves public routes and super admins alone', async () => {
    await allowed(call('plain', {}));
    await allowed(call('byId', { user: { isSuperAdmin: true }, params: { id: FOREIGN }, query: { companyId: B } }));
  });

  it('refuses an account without a company, except on marked routes', async () => {
    await refused(call('plain', { user: { userId: 'u', companyId: null } }));
    await allowed(call('open', { user: { userId: 'u', companyId: null } }));
  });

  it('refuses any request that names another company', async () => {
    await refused(call('plain', { user, query: { companyId: B } }));
    await refused(call('plain', { user, query: { companyId: [A, B] } }));
    await refused(call('plain', { user, params: { companyId: B } }));
    await refused(call('plain', { user, body: { companyId: B } }));
    await refused(call('plain', { user, body: { dto: { companyId: B } } }));
    await refused(call('plain', { user, body: [{ companyId: A }, { companyId: B }] }));
    await refused(call('plain', { user, body: { instruments: [{ companyId: B }] } }));
  });

  it('accepts the own company and empty values the frontend may send', async () => {
    for (const companyId of [A, '', 'undefined', 'null', null, undefined]) {
      await allowed(call('plain', { user, query: { companyId }, body: { companyId } }));
    }
  });

  it('refuses a record of another company wherever its id is sent', async () => {
    await refused(call('byId', { user, params: { id: FOREIGN } }));
    await refused(call('bulk', { user, body: { ids: [OWN, FOREIGN] } }));
    await refused(call('nested', { user, body: { dto: { thing_id: FOREIGN } } }));
    await refused(call('two', { user, params: { id: OWN }, query: { other: FOREIGN } }));
    await refused(call('draft', { user, params: { id: FOREIGN_DRAFT } }));
  });

  it('accepts own records; an unknown id is left to the route (404)', async () => {
    await allowed(call('byId', { user, params: { id: OWN } }));
    await allowed(call('bulk', { user, body: { ids: [OWN, OWN] } }));
    await allowed(call('byId', { user, params: { id: 'eeeeeeee-0000-4000-8000-000000000001' } }));
    await allowed(call('nested', { user, body: {} }));
  });

  it('shared system records are only open where the route allows it', async () => {
    await refused(call('byId', { user, params: { id: SHARED } }));
    await allowed(call('readShared', { user, params: { id: SHARED } }));
    await refused(call('readShared', { user, params: { id: FOREIGN } }));
  });
});
