import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { DataSource } from 'typeorm';
import { ALLOW_WITHOUT_COMPANY_KEY, TENANT_RECORD_KEY, TenantRecordRule } from './tenant.decorators';
import { assertSameCompany } from './tenant';

/**
 * Keeps every logged-in request inside the caller's own company:
 * 1. an account without a company can only sign in and finish onboarding,
 * 2. a request that names another company is refused,
 * 3. records declared with @TenantRecord must belong to the caller's company.
 * Super admins are not restricted. Runs after the guards, so `request.user` is set.
 */
@Injectable()
export class TenantInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest();
    const user = request.user;
    if (!user || user.isSuperAdmin) return next.handle();

    if (!user.companyId) {
      const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_WITHOUT_COMPANY_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (!allowed) {
        throw new ForbiddenException('Your account is not assigned to a company');
      }
      return next.handle();
    }

    for (const companyId of this.namedCompanies(request)) {
      assertSameCompany(user, companyId, 'Access denied to another company');
    }

    const rules = this.reflector.get<TenantRecordRule[]>(TENANT_RECORD_KEY, context.getHandler()) || [];
    for (const rule of rules) {
      await this.assertOwnRecords(request, rule);
    }
    return next.handle();
  }

  private namedCompanies(request: any): string[] {
    const body = request.body;
    const sources = [
      request.params,
      request.query,
      ...(Array.isArray(body) ? body : [body, body?.dto]),
      ...(Array.isArray(body?.instruments) ? body.instruments : []),
      ...(Array.isArray(body?.items) ? body.items : []),
    ];
    return sources
      .flatMap((source) => source?.companyId)
      .filter((id) => id && id !== 'undefined' && id !== 'null');
  }

  private async assertOwnRecords(request: any, rule: TenantRecordRule): Promise<void> {
    const value = rule.key.split('.').reduce((obj, key) => obj?.[key], request[rule.in]);
    const repository = this.dataSource.getRepository(rule.entity);

    for (const id of new Set([value].flat())) {
      // An id that cannot exist is left to the route, which answers 400 or 404
      if (!isUUID(id)) continue;
      const record: any = await repository.findOne({
        where: { id } as any,
        select: (rule.via
          ? { id: true, [rule.via]: { id: true, companyId: true } }
          : { id: true, companyId: true }) as any,
        relations: rule.via ? [rule.via] : undefined,
        loadEagerRelations: false,
        withDeleted: true,
      });
      if (!record) continue;
      const companyId = rule.via ? record[rule.via]?.companyId : record.companyId;
      if (!companyId && rule.allowShared) continue;
      assertSameCompany(request.user, companyId);
    }
  }
}
