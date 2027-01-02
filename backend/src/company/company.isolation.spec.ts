import { CompanyController } from './company.controller';
import { CompanyService } from './company.service';

it('the company list shows only the own company, all for a super admin', async () => {
  const companies = [{ id: 'company-b' }, { id: 'company-c' }];
  const repo = {
    find: async (o?: any) => (o?.where?.id ? companies.filter((c) => c.id === o.where.id) : companies),
  };
  const controller = new CompanyController(new CompanyService(repo as any));
  expect(await controller.findAll({ user: { companyId: 'company-b' } })).toEqual([{ id: 'company-b' }]);
  expect(await controller.findAll({ user: { isSuperAdmin: true } })).toHaveLength(2);
});
