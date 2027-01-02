import { createUploadAccessCheck } from './upload-access';

describe('createUploadAccessCheck', () => {
  const run = async (user: any, rows: any[] = []) => {
    const query = jest.fn(async (_sql: string, _params: any[]) => rows);
    const check = createUploadAccessCheck({ getRepository: () => ({ findOne: async () => user }), query } as any);
    return { allowed: await check('u1', '/uploads/certificates/a.pdf'), query };
  };

  it('opens a file only for the company that owns a record of it', async () => {
    expect((await run({ companyId: 'c1' }, [{}])).allowed).toBe(true);
    expect((await run({ companyId: 'c1' }, [])).allowed).toBe(false);
    expect((await run({ companyId: null }, [{}])).allowed).toBe(false);
    expect((await run(null, [{}])).allowed).toBe(false);
    expect((await run({ isSuperAdmin: true })).allowed).toBe(true);
  });

  it('compares company ids as text, because the tables store them as uuid or as text', async () => {
    const sql = (await run({ companyId: 'c1' })).query.mock.calls[0][0];
    const selected = sql.match(/SELECT (i\.)?"companyId"(::text)?/g)!;
    expect(selected.length).toBeGreaterThan(5);
    expect(selected.filter((s) => !s.endsWith('::text'))).toEqual([]);
  });
});
