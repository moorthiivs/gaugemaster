import { InstrumentsService } from './instruments.service';

const INJECTION = "id_code,(select case when (select substr(password,1,1) from users limit 1)='$' then pg_sleep(3) end)";

function setup() {
  const captured: any = {};
  const qb: any = new Proxy({}, {
    get: (_, name: string) => {
      if (name === 'then') return undefined;
      if (name === 'getRawMany') return async () => [{ id: 'i1' }];
      if (name === 'getCount') return async () => 0;
      if (name === 'getMany') return async () => [];
      if (name === 'orderBy') return (...args: any[]) => ((captured.orderBy = args), qb);
      return () => qb;
    },
  });
  const instrumentRepo = {
    createQueryBuilder: () => qb,
    findAndCount: async (o: any) => ((captured.order = o.order), [[], 0]),
  };
  const any: any = {};
  const service: any = Object.create(InstrumentsService.prototype);
  Object.assign(service, {
    instrumentRepository: instrumentRepo,
    calibrationHistoryRepository: { createQueryBuilder: () => qb },
    userRepository: any,
  });
  service.resolveTargetCompanyId = async () => 'company-a';
  service.getCompanyUserIds = async () => ['u1'];
  return { service, captured };
}
const base = { page: 1, pageSize: 10, createdBy: 'u1', companyId: 'company-a' };
const range = { calibrated_in_range_start: '2026-01-01', calibrated_in_range_end: '2026-12-31' };

describe('Bug 2: instrument sorting cannot carry SQL', () => {
  it('ignores SQL in sortBy on the calibrated-in-range list', async () => {
    const { service, captured } = setup();
    await service.findAll({ ...base, ...range, sortBy: INJECTION, sortOrder: 'ASC' });
    expect(captured.orderBy).toEqual(['instrument.sino', 'ASC']);
  });

  it('ignores SQL in sortOrder', async () => {
    const { service, captured } = setup();
    await service.findAll({ ...base, ...range, sortBy: 'name', sortOrder: 'ASC; drop table users' });
    expect(captured.orderBy).toEqual(['instrument.name', 'ASC']);
  });

  it('ignores an unknown column on the normal list', async () => {
    const { service, captured } = setup();
    await service.findAll({ ...base, sortBy: INJECTION, sortOrder: 'bad' });
    expect(captured.order).toEqual({ sino: 'ASC' });
  });

  it('still sorts by real columns, in both directions', async () => {
    const { service, captured } = setup();
    await service.findAll({ ...base, ...range, sortBy: 'due_date', sortOrder: 'desc' });
    expect(captured.orderBy).toEqual(['instrument.due_date', 'DESC']);
    await service.findAll({ ...base, sortBy: 'name', sortOrder: 'DESC' });
    expect(captured.order).toEqual({ name: 'DESC' });
  });
});
