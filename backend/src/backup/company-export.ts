/**
 * Exports the data of ONE company as SQL. Tables are listed in an order that
 * satisfies their foreign keys, so the file can be replayed from top to bottom.
 */
interface ExportTable {
  table: string;
  /** Condition on `t` that selects the company ($1). */
  where: string;
  /** Row expression; default is the full row. Used to leave secrets out. */
  row?: string;
}

const own = '"companyId" = $1';
const companyTable = (table: string, row?: string): ExportTable => ({ table, where: `t.${own}`, row });
const childOf = (table: string, column: string, parent: string): ExportTable => ({
  table,
  where: `t."${column}" IN (SELECT id FROM "${parent}" WHERE ${own})`,
});

export const COMPANY_TABLES: ExportTable[] = [
  // registeredUserId points to a user that is only inserted further down; it is set at the end
  { table: 'companies', where: 't.id = $1', row: `to_jsonb(t) - 'registeredUserId'` },
  companyTable('roles'),
  companyTable('users', `to_jsonb(t) - 'password'`),
  companyTable('settings', `to_jsonb(t) #- '{smtpConfig,password}' #- '{aiConfig,apiKey}'`),
  companyTable('location_emails'),
  companyTable('validation_rules'),
  companyTable('report_templates'),
  companyTable('calibration_templates'),
  companyTable('instruments'),
  childOf('calibration_history', 'instrument_id', 'instruments'),
  companyTable('calibrations'),
  childOf('calibration_audit_logs', 'calibration_id', 'calibrations'),
  childOf('calibration_drafts', 'user_id', 'users'),
  companyTable('calibration_procedures'),
  companyTable('calibration_procedure_history'),
  companyTable('work_instructions'),
  companyTable('work_instruction_history'),
  companyTable('gauge_diagrams'),
  companyTable('gauge_diagram_history'),
  companyTable('standards'),
  companyTable('standard_history'),
  companyTable('ReminderFrequncy'),
  companyTable('label_print_histories'),
  companyTable('notifications'),
  companyTable('audit_logs'),
  companyTable('backup_schedules'),
];

/** Tables left out on purpose. */
export const NOT_EXPORTED: Record<string, string> = {
  drive_tokens: 'holds Google access secrets',
  backup_records: 'points to files on the server',
  upload_jobs: 'progress of finished imports',
  template_audit_logs: 'platform log that spans companies',
  copilot_conversations: 'assistant chats, private to each user',
  copilot_messages: 'assistant chats, private to each user',
  copilot_daily_quotas: 'usage counters',
};

const BATCH = 200;
const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

export async function* exportCompanySql(
  db: { query(sql: string, params?: any[]): Promise<any[]> },
  companyId: string,
): AsyncGenerator<string> {
  yield `-- GaugeMaster backup of one company (${companyId}), created ${new Date().toISOString()}\n`;
  yield `-- Passwords and mail/AI/Drive secrets are not included; users set a new password after a restore.\n`;
  yield `SET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\nBEGIN;\n`;

  for (const { table, where, row = 'to_jsonb(t)' } of COMPANY_TABLES) {
    let last: string | null = null;
    for (;;) {
      const rows = await db.query(
        `SELECT t.id::text AS key, (${row})::text AS row FROM "${table}" t
         WHERE ${where} AND ($2::uuid IS NULL OR t.id > $2::uuid) ORDER BY t.id LIMIT ${BATCH}`,
        [companyId, last],
      );
      for (const r of rows) {
        yield `INSERT INTO "${table}" SELECT * FROM jsonb_populate_record(NULL::"${table}", ${quote(r.row)}::jsonb) ON CONFLICT DO NOTHING;\n`;
      }
      if (rows.length < BATCH) break;
      last = rows[rows.length - 1].key;
    }
  }

  const [company] = await db.query(
    `SELECT t."registeredUserId" AS "userId" FROM companies t WHERE t.id = $1`,
    [companyId],
  );
  if (company?.userId) {
    yield `UPDATE companies SET "registeredUserId" = ${quote(company.userId)} WHERE id = ${quote(companyId)} AND "registeredUserId" IS NULL AND EXISTS (SELECT 1 FROM users WHERE id = ${quote(company.userId)});\n`;
  }
  yield 'COMMIT;\n';
}
