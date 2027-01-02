import { readdirSync } from 'fs';
import { join } from 'path';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { SuperAdminGuard } from '../auth/super-admin.guard';
import { TENANT_RECORD_KEY } from './tenant.decorators';

/**
 * Every route that takes a record id must either declare @TenantRecord or be listed here
 * with the reason it is safe. A new route without protection fails this test.
 */
const SAFE: Record<string, string> = {
  'UsersController.findOne': 'assertSameCompany in the controller',
  'UsersController.updateUser': 'assertSameCompany in the controller',
  'UsersController.removeUser': 'assertSameCompany in the controller',
  'DashboardController.fetch': 'user id replaced by the caller',
  'DashboardController.fetchList': 'user id replaced by the caller',
  'InstrumentsController.getFilterParams': 'scoped by the caller company',
  'InstrumentsController.getCalendarDue': 'scoped by the caller company',
  'CalibrationController.getStats': 'user id replaced by the caller',
  'CalibrationController.getNextNumbers': 'user and company replaced by the caller',
  'CalibrationController.getAllDrafts': 'only own drafts',
  'CalibrationController.getDraftByInstrument': 'searches drafts of the own company only',
  'CalibrationController.deleteDraftsByInstrument': 'searches drafts of the own company only',
  'SettingsController.getSettings': 'scoped by the caller company',
  'SettingsController.deleteLocationEmail': 'service compares the company',
  'LabelPrintHistoryController.findOne': 'service filters by company',
  'LabelPrintHistoryController.delete': 'service filters by company',
  'NotificationsController.markAsRead': 'service filters by company',
  'NotificationsController.deleteNotification': 'service filters by company',
  'AiController.getConversationMessages': 'service filters by company and user',
  'AiController.deleteConversation': 'service filters by company and user',
  'BackupController.downloadBackup': 'service filters by company',
  'BackupController.deleteBackup': 'service filters by company',
  'RecoveryController.getDeletedItemDetail': 'service checks the record company',
  'RecoveryController.restoreRecord': 'service checks the record company',
  'RecoveryController.permanentDelete': 'service checks the record company',
};
for (const c of ['CalibrationProcedures', 'GaugeDiagrams', 'Standards', 'WorkInstructions']) {
  for (const m of ['findOne', 'update', 'remove', 'getHistory']) {
    SAFE[`${c}Controller.${m}`] = 'service filters by company';
  }
}

/** Routes that take record ids in the body or query. */
const MUST_DECLARE = [
  'CalibrationController.create',
  'CalibrationController.update',
  'CalibrationController.saveDraft',
  'CalibrationController.generateCertificate',
  'CalibrationController.downloadCertificate',
  'CalibrationTemplatesController.exportTemplates',
  'CalibrationTemplatesController.bulkRemove',
  'InstrumentsController.bulkRemove',
  'ReminderController.deleteReminder',
  'ReminderController.updateReminder',
  'ReportsController.getReport',
];

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? controllerFiles(join(dir, e.name))
      : e.name.endsWith('.controller.ts')
        ? [join(dir, e.name)]
        : [],
  );
}

const routes = controllerFiles(join(__dirname, '..')).flatMap((file) =>
  Object.values(require(file)).flatMap((cls: any) => {
    if (typeof cls !== 'function' || Reflect.getMetadata(PATH_METADATA, cls) === undefined) return [];
    const superOnly = (Reflect.getMetadata(GUARDS_METADATA, cls) || []).includes(SuperAdminGuard);
    return Object.getOwnPropertyNames(cls.prototype)
      .filter((m) => m !== 'constructor' && Reflect.hasMetadata(METHOD_METADATA, cls.prototype[m]))
      .map((m) => ({
        name: `${cls.name}.${m}`,
        takesId: /:(?!companyId|module)\w+/.test([Reflect.getMetadata(PATH_METADATA, cls.prototype[m])].flat().join()),
        declared: (Reflect.getMetadata(TENANT_RECORD_KEY, cls.prototype[m]) || []).length > 0,
        superOnly,
      }));
  }),
);

describe('Bug 4: every route that takes a record id checks its company', () => {
  it('finds the routes of the application', () => {
    expect(routes.length).toBeGreaterThan(100);
  });
  it('no id route is unprotected', () => {
    const open = routes.filter((r) => r.takesId && !r.declared && !r.superOnly && !SAFE[r.name]).map((r) => r.name);
    expect(open).toEqual([]);
  });
  it('ids in the body or query are protected', () => {
    const open = MUST_DECLARE.filter((n) => !routes.find((r) => r.name === n)?.declared);
    expect(open).toEqual([]);
  });
  it('the reasons list has no stale entries', () => {
    const names = new Set(routes.map((r) => r.name));
    expect(Object.keys(SAFE).filter((n) => !names.has(n))).toEqual([]);
  });
});
