import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ReminderService } from './reminder.service';
import { Instrument } from '../instruments/instrument.entity';
import { Setting } from '../settings/entities/setting.entity';
import { ReminderFrequncy } from './reminder.entity';
import { Calibration } from '../calibration/calibration.entity';
import { MailerService } from '../mail/mailer.service';
import { NotificationsService } from '../notifications/notifications.service';
import { createMockRepository } from '../../test/utils/repository.mock';

describe('ReminderService (Single & Bulk Frequency + Recipient Matching)', () => {
  let service: ReminderService;
  let instrumentRepo: ReturnType<typeof createMockRepository>;
  let settingRepo: ReturnType<typeof createMockRepository>;
  let reminderRepo: ReturnType<typeof createMockRepository>;
  let calibrationRepo: ReturnType<typeof createMockRepository>;
  let mockMailerService: { sendMail: jest.Mock };
  let mockReminderJobService: { insert: jest.Mock; unschedule: jest.Mock };
  let mockNotificationsService: { createNotification: jest.Mock };

  beforeEach(async () => {
    instrumentRepo = createMockRepository();
    settingRepo = createMockRepository();
    reminderRepo = createMockRepository();
    calibrationRepo = createMockRepository();
    mockMailerService = { sendMail: jest.fn().mockResolvedValue(undefined) };
    mockReminderJobService = {
      insert: jest.fn().mockResolvedValue(undefined),
      unschedule: jest.fn().mockResolvedValue(undefined),
    };
    mockNotificationsService = { createNotification: jest.fn().mockResolvedValue({}) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReminderService,
        { provide: getRepositoryToken(Instrument), useValue: instrumentRepo },
        { provide: getRepositoryToken(Setting), useValue: settingRepo },
        { provide: getRepositoryToken(ReminderFrequncy), useValue: reminderRepo },
        { provide: getRepositoryToken(Calibration), useValue: calibrationRepo },
        { provide: MailerService, useValue: mockMailerService },
        { provide: 'JobService<reminder.check>', useValue: mockReminderJobService },
        { provide: NotificationsService, useValue: mockNotificationsService },
      ],
    })
      .overrideProvider(ReminderService)
      .useFactory({
        factory: () =>
          new ReminderService(
            instrumentRepo as any,
            settingRepo as any,
            reminderRepo as any,
            mockMailerService as any,
            mockReminderJobService as any,
            mockNotificationsService as any,
            calibrationRepo as any,
          ),
      })
      .compile();

    service = module.get<ReminderService>(ReminderService);
  });

  it('schedules future BULK jobs across company instruments even when old overdue instruments exist', async () => {
    const oldOverdue = {
      id: 'inst-old',
      name: 'Old Gauge',
      status: 'Overdue',
      due_date: new Date('2024-04-06T18:30:00.000Z'),
      companyId: 'comp-1',
    };
    const futureInst = {
      id: 'inst-future',
      name: 'Digital Micrometer',
      status: 'OK',
      due_date: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
      companyId: 'comp-1',
    };

    instrumentRepo.find.mockResolvedValue([oldOverdue, futureInst]);
    reminderRepo.create.mockImplementation((x) => ({ id: 'rem-bulk-1', ...x }));
    reminderRepo.save.mockImplementation((x) => Promise.resolve(x));

    const res = await service.saveReminder({
      items: [
        {
          no_of_mails: 1,
          when: 'before',
          reminder_start: 5,
          reminder_start_unit: 'Days',
          reminder_field: 'due_date',
          mail_template: 'Due list',
          created_by: 'admin-1',
          companyId: 'comp-1',
          mail_times: [{ time: '09:30' }],
          priority: 'normal',
          recipient_role: 'Calibration Junior/Engineer',
          email_mode: 'bulk',
        },
      ],
    });

    expect(res.reminders).toHaveLength(1);
    expect(instrumentRepo.find).toHaveBeenCalledWith({ where: { companyId: 'comp-1' } });
    expect(mockReminderJobService.insert).toHaveBeenCalledTimes(1);
    const inserted = mockReminderJobService.insert.mock.calls[0][0];
    expect(inserted).toHaveLength(1);
    expect(inserted[0].data).toEqual({ reminderId: 'rem-bulk-1', instrumentId: 'ALL' });
  });

  it('dispatches SINGLE and BULK reminder emails to { email, location } recipients resolved by companyId', async () => {
    const dueTomorrow = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000);
    const dueFarFuture = new Date(Date.now() + 200 * 24 * 60 * 60 * 1000);

    settingRepo.findOne.mockResolvedValue({
      id: 'set-1',
      companyId: 'comp-1',
      userId: 'other-admin',
      juniorRecipients: [
        { email: 'moorthi832002@gmail.com', location: '' },
        { email: 'plant2@example.com', location: 'Plant 2' },
      ],
      seniorRecipients: [],
      supervisorRecipients: [],
    });

    const singleReminder = {
      id: 'rem-single-1',
      isactive: true,
      companyId: 'comp-1',
      created_by: { id: 'admin-1' },
      recipient_role: 'Calibration Junior/Engineer',
      email_mode: 'single',
      priority: 'normal',
      when: 'before',
      reminder_start: 1,
      reminder_start_unit: 'Days',
      reminder_field: 'due_date',
      mail_template: 'Gauge {{device_name}} ({{serial_number}}) due {{calibration_date}}',
    };

    const inst1 = {
      id: 'inst-1',
      name: 'Plunger Dial',
      id_code: 'ADTY19',
      location: 'QC STD ROOM',
      status: 'OK',
      due_date: dueTomorrow,
      companyId: 'comp-1',
    };

    reminderRepo.findOne
      .mockResolvedValueOnce(singleReminder)
      .mockResolvedValueOnce(singleReminder);
    instrumentRepo.findOne.mockResolvedValueOnce(inst1);

    const singleRes = await service.triggerReminderTest('rem-single-1', 'comp-1', false, 'inst-1');
    expect(singleRes.mode).toBe('single');
    expect(mockMailerService.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ['moorthi832002@gmail.com'],
        companyId: 'comp-1',
      }),
    );

    mockMailerService.sendMail.mockClear();

    const bulkReminder = {
      ...singleReminder,
      id: 'rem-bulk-1',
      email_mode: 'bulk',
      bulk_columns: ['sino', 'name', 'id_code', 'location', 'due_date'],
    };

    reminderRepo.findOne.mockResolvedValueOnce(bulkReminder);
    reminderRepo.findOne.mockResolvedValueOnce(bulkReminder);
    instrumentRepo.find.mockResolvedValueOnce([
      inst1,
      { id: 'inst-far', name: 'Far Gauge', id_code: 'FG-1', location: 'QC STD ROOM', status: 'OK', due_date: dueFarFuture, companyId: 'comp-1' },
      { id: 'inst-inactive', name: 'Dead Gauge', id_code: 'DG-1', location: 'QC STD ROOM', status: 'Inactive', due_date: dueTomorrow, companyId: 'comp-1' },
    ]);

    const bulkRes = await service.triggerReminderTest('rem-bulk-1', 'comp-1', false);
    expect(bulkRes.mode).toBe('bulk');
    expect(mockMailerService.sendMail).toHaveBeenCalledTimes(1);
    const bulkCall = mockMailerService.sendMail.mock.calls[0][0];
    expect(bulkCall.to).toEqual(['moorthi832002@gmail.com']);
    expect(bulkCall.subject).toContain('1 instrument due');
    expect(bulkCall.html).toContain('Plunger Dial');
    expect(bulkCall.html).not.toContain('Far Gauge');
    expect(bulkCall.html).not.toContain('Dead Gauge');
  });

  it('skips PgBoss instrument scheduling when saving review_pending or approval_pending frequencies', async () => {
    reminderRepo.create.mockImplementation((x) => ({ id: 'rem-workflow-1', ...x }));
    reminderRepo.save.mockImplementation((x) => Promise.resolve(x));

    const res = await service.saveReminder({
      items: [
        {
          no_of_mails: 1,
          reminder_field: 'review_pending',
          mail_template: 'Pending review list',
          created_by: 'admin-1',
          companyId: 'comp-1',
          mail_times: [{ time: '08:00' }],
          priority: 'normal',
          recipient_role: 'Calibration Senior',
          email_mode: 'bulk',
        },
      ],
    });

    expect(res.reminders).toHaveLength(1);
    expect(res.reminders[0].reminder_field).toBe('review_pending');
    expect(instrumentRepo.find).not.toHaveBeenCalled();
    expect(mockReminderJobService.insert).not.toHaveBeenCalled();
  });

  it('dispatches daily bulk emails for review_pending and approval_pending at matching HH:mm IST and dedupes same slot', async () => {
    settingRepo.findOne.mockResolvedValue({
      id: 'set-1',
      companyId: 'comp-1',
      juniorRecipients: [{ email: 'moorthi832002@gmail.com', location: '' }],
      seniorRecipients: [{ email: 'moorthi832002@gmail.com', location: '' }],
      supervisorRecipients: [{ email: 'moorthi832002@gmail.com', location: 'Plant 1' }],
    });

    const reviewReminder = {
      id: 'rem-rev-1',
      isactive: true,
      companyId: 'comp-1',
      created_by: { id: 'admin-1' },
      recipient_role: 'Calibration Senior',
      email_mode: 'bulk',
      priority: 'high',
      reminder_field: 'review_pending',
      mail_times: [{ time: '08:00' }],
      mail_template: 'Pending review items:',
      reminder_date: new Date(0),
    };

    const approvalReminder = {
      id: 'rem-app-1',
      isactive: true,
      companyId: 'comp-1',
      created_by: { id: 'admin-1' },
      recipient_role: 'Supervisor',
      email_mode: 'bulk',
      priority: 'normal',
      reminder_field: 'approval_pending',
      mail_times: [{ time: '08:00' }],
      mail_template: 'Pending approval items:',
      reminder_date: new Date(0),
    };

    const reviewCal = {
      id: 'cal-1',
      certificate_number: 'CAL/CERT/2026/00401',
      instrument: { name: 'Vernier Caliper', id_code: 'VC-01' },
      calibrated_by: 'Tech A',
      calibration_date: new Date('2026-12-23T06:00:00Z'),
      verdict: 'PASS',
      approval_status: 'Calibration Completed',
    };

    const approvalCal = {
      id: 'cal-2',
      certificate_number: 'CAL/CERT/2026/00402',
      instrument: { name: 'Micrometer', id_code: 'MIC-02' },
      calibrated_by: 'Tech B',
      reviewed_by: 'Reviewer <X>',
      calibration_date: new Date('2026-12-22T06:00:00Z'),
      verdict: 'PASS',
      approval_status: 'Reviewed',
    };

    reminderRepo.find.mockResolvedValue([reviewReminder, approvalReminder]);
    calibrationRepo.find
      .mockResolvedValueOnce([reviewCal])
      .mockResolvedValueOnce([approvalCal]);
    reminderRepo.update.mockResolvedValue({ affected: 1 });

    // Non-matching minute sends nothing
    const skippedCount = await service.processDailyApprovalFieldReminders('2026-12-24', '07:59');
    expect(skippedCount).toBe(0);
    expect(mockMailerService.sendMail).not.toHaveBeenCalled();

    // Matching 08:00 IST dispatches both
    const sentCount = await service.processDailyApprovalFieldReminders('2026-12-24', '08:00');
    expect(sentCount).toBe(2);
    expect(mockMailerService.sendMail).toHaveBeenCalledTimes(2);

    const revMail = mockMailerService.sendMail.mock.calls[0][0];
    expect(revMail.to).toEqual(['moorthi832002@gmail.com']);
    expect(revMail.subject).toContain('Review Pending List: 1 calibration pending');
    expect(revMail.html).toContain('CAL/CERT/2026/00401');
    expect(revMail.html).toContain('#991b1b');
    expect(revMail.html).toContain('HIGH PRIORITY');
    expect(revMail.html).not.toContain('Reviewed By');
    expect(revMail.html.indexOf('Total Pending:')).toBeLessThan(revMail.html.indexOf('>#<'));
    expect(revMail.html.indexOf('Priority:')).toBeLessThan(revMail.html.indexOf('>#<'));

    const appMail = mockMailerService.sendMail.mock.calls[1][0];
    expect(appMail.to).toEqual(['moorthi832002@gmail.com']);
    expect(appMail.subject).toContain('Approval Pending List: 1 calibration pending');
    expect(appMail.html).toContain('CAL/CERT/2026/00402');
    expect(appMail.html).toContain('#1e3a8a');
    expect(appMail.html).toContain('Reviewed By');
    expect(appMail.html).toContain('Reviewer &lt;X&gt;');
    expect(appMail.html.indexOf('Total Pending:')).toBeLessThan(appMail.html.indexOf('>#<'));
    expect(appMail.html.indexOf('Priority:')).toBeLessThan(appMail.html.indexOf('>#<'));

    // Re-running in the same slot is deduplicated
    const dupCount = await service.processDailyApprovalFieldReminders('2026-12-24', '08:00');
    expect(dupCount).toBe(0);
    expect(mockMailerService.sendMail).toHaveBeenCalledTimes(2);
  });

  it('skips sending when 0 pending records exist and supports triggerReminderTest in single & bulk modes', async () => {
    settingRepo.findOne.mockResolvedValue({
      id: 'set-1',
      companyId: 'comp-1',
      juniorRecipients: [{ email: 'moorthi832002@gmail.com', location: '' }],
      seniorRecipients: [],
      supervisorRecipients: [],
    });

    const singleWorkflowReminder = {
      id: 'rem-rev-single',
      isactive: true,
      companyId: 'comp-1',
      created_by: { id: 'admin-1' },
      recipient_role: 'Calibration Junior/Engineer',
      email_mode: 'single',
      priority: 'normal',
      reminder_field: 'review_pending',
      mail_times: [{ time: '08:00' }],
      mail_template: 'Check {{certificate_number}} for {{device_name}}',
    };

    // Empty pending list during cron -> no email sent
    reminderRepo.find.mockResolvedValueOnce([singleWorkflowReminder]);
    calibrationRepo.find.mockResolvedValueOnce([]);
    const sentWhenEmpty = await service.processDailyApprovalFieldReminders('2026-12-25', '08:00');
    expect(sentWhenEmpty).toBe(0);
    expect(mockMailerService.sendMail).not.toHaveBeenCalled();

    // Test dispatch in single mode
    const pendingCal = {
      id: 'cal-single-1',
      certificate_number: 'CAL/CERT/2026/00499',
      instrument: { name: 'Dial Gauge', id_code: 'DG-99' },
      calibrated_by: 'Engineer 1',
      calibration_date: new Date('2026-12-24T06:00:00Z'),
      verdict: 'PASS',
      approval_status: 'Pending Review',
    };
    reminderRepo.findOne.mockResolvedValueOnce(singleWorkflowReminder);
    calibrationRepo.find
      .mockResolvedValueOnce([pendingCal])
      .mockResolvedValueOnce([pendingCal]);

    const res = await service.triggerReminderTest('rem-rev-single', 'comp-1', false);
    expect(res).toEqual(
      expect.objectContaining({
        mode: 'single',
        reminderField: 'review_pending',
        count: 1,
        recipients: ['moorthi832002@gmail.com'],
      }),
    );
    expect(mockMailerService.sendMail).toHaveBeenCalledTimes(1);
    expect(mockMailerService.sendMail.mock.calls[0][0].html).toContain('Check CAL/CERT/2026/00499 for Dial Gauge');
  });
});
