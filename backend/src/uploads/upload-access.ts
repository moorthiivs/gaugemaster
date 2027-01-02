import { DataSource } from 'typeorm';
import { User } from '../users/user.entity';

/** Every place that stores a path under /uploads, with the company that owns it. */
const FILE_OWNERS_SQL = `
  SELECT 1 FROM (
    SELECT "companyId"::text FROM instruments WHERE certificate_file = $1
    UNION ALL SELECT "companyId"::text FROM calibrations WHERE certificate_file = $1
    UNION ALL SELECT i."companyId"::text FROM calibration_history h
      JOIN instruments i ON i.id = h.instrument_id WHERE h.certificate_file = $1
    UNION ALL SELECT "companyId"::text FROM gauge_diagrams WHERE file_path = $1
    UNION ALL SELECT "companyId"::text FROM gauge_diagram_history WHERE file_path = $1
    UNION ALL SELECT "companyId"::text FROM calibration_procedures WHERE file_path = $1
    UNION ALL SELECT "companyId"::text FROM calibration_procedure_history WHERE file_path = $1
    UNION ALL SELECT "companyId"::text FROM standards WHERE file_path = $1
    UNION ALL SELECT "companyId"::text FROM standard_history WHERE file_path = $1
    UNION ALL SELECT "companyId"::text FROM work_instructions WHERE file_path = $1
    UNION ALL SELECT "companyId"::text FROM work_instruction_history WHERE file_path = $1
  ) owners
  WHERE owners."companyId" = $2
  LIMIT 1`;

/** A file may be opened only by a user of a company that owns a record pointing to it. */
export function createUploadAccessCheck(dataSource: DataSource) {
  return async (userId: string, filePath: string): Promise<boolean> => {
    const user = await dataSource.getRepository(User).findOne({
      where: { id: userId },
      select: { id: true, companyId: true, isSuperAdmin: true },
      loadEagerRelations: false,
    });
    if (!user) return false;
    if (user.isSuperAdmin) return true;
    if (!user.companyId) return false;
    const rows = await dataSource.query(FILE_OWNERS_SQL, [filePath, user.companyId]);
    return rows.length > 0;
  };
}
