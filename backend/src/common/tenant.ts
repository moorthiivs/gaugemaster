import { ForbiddenException } from '@nestjs/common';

export interface TenantUser {
  companyId?: string | null;
  isSuperAdmin?: boolean;
}

/**
 * Throws unless the record belongs to the caller's own company.
 * Super admins may access every company. A missing company on either side is refused:
 * "no company" must never behave like "any company".
 */
export function assertSameCompany(
  user: TenantUser | null | undefined,
  recordCompanyId: string | null | undefined,
  message = 'This record does not belong to your company',
): void {
  if (user?.isSuperAdmin) return;
  if (!user?.companyId || !recordCompanyId || user.companyId !== recordCompanyId) {
    throw new ForbiddenException(message);
  }
}

/**
 * Company whose data the caller may list. Super admins may pick one (undefined = all);
 * everyone else always gets their own, and an account without a company is refused.
 */
export function resolveCompanyScope(
  user: TenantUser | null | undefined,
  requestedCompanyId?: string | null,
): string | undefined {
  if (user?.isSuperAdmin) return requestedCompanyId || user.companyId || undefined;
  if (!user?.companyId) {
    throw new ForbiddenException('Your account is not assigned to a company');
  }
  return user.companyId;
}
