import { SetMetadata, Type } from '@nestjs/common';

export const TENANT_RECORD_KEY = 'tenant_record';
export const ALLOW_WITHOUT_COMPANY_KEY = 'allow_without_company';

export interface TenantRecordRule {
  entity: Type<unknown>;
  /** Where the id is sent. Default: the route parameter `id`. */
  in: 'params' | 'query' | 'body';
  /** Name of the field; dots reach into objects (`dto.template_id`). May hold a list of ids. */
  key: string;
  /** Relation that holds the company, for entities without their own companyId. */
  via?: string;
  /** Also allow shared system records (no company). Use for reading only. */
  allowShared?: boolean;
}

/** The record(s) this route works on must belong to the caller's company. Can be repeated. */
export function TenantRecord(
  entity: Type<unknown>,
  options: Partial<Omit<TenantRecordRule, 'entity'>> = {},
): MethodDecorator {
  return (_target, _name, descriptor: PropertyDescriptor) => {
    const rules = Reflect.getMetadata(TENANT_RECORD_KEY, descriptor.value) || [];
    Reflect.defineMetadata(
      TENANT_RECORD_KEY,
      [...rules, { in: 'params', key: 'id', ...options, entity }],
      descriptor.value,
    );
  };
}

/** Route that an account may use before it belongs to a company (sign-in, onboarding). */
export const AllowWithoutCompany = () => SetMetadata(ALLOW_WITHOUT_COMPANY_KEY, true);
