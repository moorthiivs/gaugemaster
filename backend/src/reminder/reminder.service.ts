import { Injectable, Logger, NotFoundException, ForbiddenException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Instrument } from 'src/instruments/instrument.entity';
import { Setting } from 'src/settings/entities/setting.entity';
import { MailerService } from 'src/mail/mailer.service';
import { ReminderFrequncy } from './reminder.entity';
import { Calibration } from 'src/calibration/calibration.entity';

import { ReminderJob } from './reminder.job';
import { JobService } from '@loctax/nest-pg-boss';
import * as PGBoss from 'pg-boss';


import { NotificationsService } from 'src/notifications/notifications.service';

type ApprovalWorkflowField = 'review_pending' | 'approval_pending';

function escapeHtml(str: unknown): string {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

@Injectable()
export class ReminderService {
    private readonly logger = new Logger(ReminderService.name);
    private readonly dispatchedWorkflowSlots = new Map<string, string>();

    private static readonly APPROVAL_STAGE_CONFIG: Record<
        ApprovalWorkflowField,
        {
            label: string;
            statuses: string[];
            notificationType: string;
            notificationTitle: string;
            defaultIntro: string;
        }
    > = {
        review_pending: {
            label: 'Review Pending',
            statuses: ['Calibration Completed', 'Pending Review'],
            notificationType: 'calibration_review_pending',
            notificationTitle: 'Calibration Review Pending List',
            defaultIntro: 'Please find the list of calibration records pending review.',
        },
        approval_pending: {
            label: 'Approval Pending',
            statuses: ['Reviewed', 'Pending Approval'],
            notificationType: 'calibration_approval_pending',
            notificationTitle: 'Calibration Approval Pending List',
            defaultIntro: 'Please find the list of calibration records reviewed and pending approval.',
        },
    };

    private static readonly PRIORITY_EMAIL_THEMES: Record<
        string,
        {
            label: string;
            headerBg: string;
            tableHeaderBg: string;
            bannerBg: string;
            bannerBorder: string;
            badgeBg: string;
            badgeText: string;
            headerPillBg: string;
            headerPillText: string;
            urgentNotice?: string;
        }
    > = {
        high: {
            label: 'HIGH',
            headerBg: '#991b1b',
            tableHeaderBg: '#b91c1c',
            bannerBg: '#fef2f2',
            bannerBorder: '#fecaca',
            badgeBg: '#dc2626',
            badgeText: '#ffffff',
            headerPillBg: '#fee2e2',
            headerPillText: '#991b1b',
            urgentNotice: 'Action Required: Immediate attention requested.',
        },
        normal: {
            label: 'NORMAL',
            headerBg: '#1e3a8a',
            tableHeaderBg: '#1d4ed8',
            bannerBg: '#eff6ff',
            bannerBorder: '#bfdbfe',
            badgeBg: '#2563eb',
            badgeText: '#ffffff',
            headerPillBg: '#dbeafe',
            headerPillText: '#1e3a8a',
        },
        low: {
            label: 'LOW',
            headerBg: '#334155',
            tableHeaderBg: '#475569',
            bannerBg: '#f8fafc',
            bannerBorder: '#cbd5e1',
            badgeBg: '#64748b',
            badgeText: '#ffffff',
            headerPillBg: '#e2e8f0',
            headerPillText: '#334155',
        },
    };

    constructor(
        @InjectRepository(Instrument)
        private readonly instrumentRepository: Repository<Instrument>,

        @InjectRepository(Setting)
        private readonly settingRepository: Repository<Setting>,

        @InjectRepository(ReminderFrequncy)
        private readonly remainderRepository: Repository<ReminderFrequncy>,

        private readonly mailerService: MailerService,

        @ReminderJob.Inject()
        private readonly reminderJobService: JobService<{ reminderId: string, instrumentId: string }>,
        
        private readonly notificationsService: NotificationsService,

        @Optional()
        @InjectRepository(Calibration)
        private readonly calibrationRepository?: Repository<Calibration>,

    ) { }

    private convertToDays(value: number, unit: string): number {
        switch (unit.toLowerCase()) {
            case "day":
            case "days": return value;
            case "week":
            case "weeks": return value * 7;
            case "month":
            case "months": return value * 30;
            default: return value;
        }
    }

    private getMatchCondition(dueDate: Date, today: Date, offsetDays: number, when: string): boolean {
        // ... (Not used in job handler, keeping for reference)
        const d1 = Date.UTC(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate());
        const d2 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());

        const diffDays = Math.floor((d1 - d2) / (1000 * 60 * 60 * 24));

        if (when === "before") return diffDays === offsetDays;
        if (when === "after") return diffDays === -offsetDays;

        return false;
    }

    private static readonly SKIPPED_STATUSES = new Set([
        'sent for calibration',
        'inactive',
        'scrapped',
        'rejected',
        'not in use',
        'spare',
        'not working',
    ]);

    private isInstrumentActiveForReminder(status?: string | null): boolean {
        const s = (status || '').toLowerCase().trim();
        return !ReminderService.SKIPPED_STATUSES.has(s);
    }

    private getTargetDateForReminder(inst: Instrument, reminderField?: string): Date | null {
        const raw = reminderField === 'calibration_date' ? inst.last_calibration_date : inst.due_date;
        if (!raw) return null;
        const d = new Date(raw);
        return isNaN(d.getTime()) ? null : d;
    }

    private getLocalDayDiff(targetDate: Date, refDate: Date, tzOffsetMinutes: number): number {
        const offsetMs = tzOffsetMinutes * 60000;
        const targetLocal = new Date(targetDate.getTime() + offsetMs);
        const refLocal = new Date(refDate.getTime() + offsetMs);
        const d1 = Date.UTC(targetLocal.getUTCFullYear(), targetLocal.getUTCMonth(), targetLocal.getUTCDate());
        const d2 = Date.UTC(refLocal.getUTCFullYear(), refLocal.getUTCMonth(), refLocal.getUTCDate());
        return Math.floor((d1 - d2) / (1000 * 60 * 60 * 24));
    }

    private buildScheduledSlot(
        anchorDate: Date,
        dayDelta: number,
        timeString: string,
        tzOffsetMinutes: number,
    ): { scheduledTime: Date; dateKey: string; timeKey: string } | null {
        if (!timeString || !/^\d{1,2}:\d{2}$/.test(timeString.trim())) {
            return null;
        }
        const [hours, minutes] = timeString.trim().split(':').map(Number);
        if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
            return null;
        }
        const offsetMs = tzOffsetMinutes * 60000;
        const localAnchor = new Date(anchorDate.getTime() + offsetMs);
        const targetUtcMs =
            Date.UTC(
                localAnchor.getUTCFullYear(),
                localAnchor.getUTCMonth(),
                localAnchor.getUTCDate() + dayDelta,
                hours,
                minutes,
                0,
                0,
            ) - offsetMs;

        const scheduledTime = new Date(targetUtcMs);
        const localSlot = new Date(targetUtcMs + offsetMs);
        const yyyy = localSlot.getUTCFullYear();
        const mm = String(localSlot.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(localSlot.getUTCDate()).padStart(2, '0');
        const dateKey = `${yyyy}-${mm}-${dd}`;
        const timeKey = `${String(hours).padStart(2, '0')}${String(minutes).padStart(2, '0')}`;
        return { scheduledTime, dateKey, timeKey };
    }

    private async findCompanyInstruments(companyId?: string, createdById?: string): Promise<Instrument[]> {
        if (companyId) {
            return this.instrumentRepository.find({ where: { companyId } });
        }
        if (createdById) {
            return this.instrumentRepository.find({ where: { created_by: { id: createdById } } });
        }
        return [];
    }

    private async findCompanySettings(companyId?: string, userId?: string): Promise<Setting | null> {
        let config: Setting | null = null;
        if (companyId) {
            config = await this.settingRepository.findOne({ where: { companyId } });
        }
        if (!config && userId) {
            config = await this.settingRepository.findOne({ where: { userId } });
        }
        return config;
    }

    private isApprovalWorkflowField(field?: string | null): field is ApprovalWorkflowField {
        return field === 'review_pending' || field === 'approval_pending';
    }

    private normalizeTimeHHmm(val?: string | null): string | null {
        if (!val) return null;
        const match = String(val).trim().match(/^(\d{1,2}):(\d{2})/);
        if (!match) return null;
        const h = Number(match[1]);
        const m = Number(match[2]);
        if (h < 0 || h > 23 || m < 0 || m > 59) return null;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }

    private formatIstDate(val?: Date | string | null): string {
        if (!val) return '-';
        const d = new Date(val);
        if (isNaN(d.getTime())) return '-';
        return new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Asia/Kolkata',
            day: '2-digit',
            month: 'short',
            year: 'numeric',
        }).format(d);
    }

    private formatIstDateTimeSlot(val?: Date | string | null): string | null {
        if (!val) return null;
        const d = new Date(val);
        if (isNaN(d.getTime())) return null;
        const dateStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).format(d);
        const timeStr = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
        }).format(d);
        return `${dateStr} ${timeStr}`;
    }

    private getRoleRawRecipients(config: Setting, recipientRole?: string | null): any[] {
        const role = (recipientRole || '').toLowerCase();
        if (role.includes('junior')) return config.juniorRecipients || [];
        if (role.includes('senior')) return config.seniorRecipients || [];
        return config.supervisorRecipients || [];
    }

    private extractAllRecipientEmails(rawRecipients: any[]): string[] {
        if (!Array.isArray(rawRecipients) || rawRecipients.length === 0) return [];
        const emails = new Set<string>();
        for (const item of rawRecipients) {
            if (!item) continue;
            if (typeof item === 'string') {
                const email = item.trim();
                if (email) emails.add(email);
            } else if (typeof item === 'object' && item.email) {
                const email = String(item.email).trim();
                if (email) emails.add(email);
            }
        }
        return Array.from(emails);
    }

    private parseMailTimesList(raw: any): { time?: string }[] {
        if (Array.isArray(raw)) return raw;
        if (typeof raw === 'string') {
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed;
            } catch {
                return [{ time: raw }];
            }
        }
        return [];
    }

    // Core scheduling helper - timezone-safe single & bulk scheduling
    private async scheduleReminderJobs(reminder: ReminderFrequncy) {
        if (this.isApprovalWorkflowField(reminder.reminder_field)) {
            this.logger.log(
                `[SCHEDULER SKIP] Approval workflow reminder ${reminder.id} (${reminder.reminder_field}) runs daily at configured mail_times.`,
            );
            return;
        }

        const isBulk = (reminder.email_mode || 'single') === 'bulk';

        const instruments = await this.findCompanyInstruments(reminder.companyId, reminder.created_by?.id);
        const activeInstruments = instruments.filter(
            (i) => this.isInstrumentActiveForReminder(i.status) && !!this.getTargetDateForReminder(i, reminder.reminder_field),
        );

        const offsetDays = this.convertToDays(reminder.reminder_start, reminder.reminder_start_unit);
        const when = (reminder.when || 'before').toLowerCase();
        const now = new Date();
        const tzOffsetMinutes = parseInt(process.env.TIMEZONE_OFFSET || '330', 10);

        this.logger.log(
            `[SCHEDULER START] Mode=${isBulk ? 'BULK' : 'SINGLE'} | ${activeInstruments.length}/${instruments.length} active instruments | Reminder: ${reminder.id}`,
        );

        const jobsToInsert: any[] = [];
        const bulkDedupKeys = new Set<string>();

        const computeDayDeltas = (): number[] => {
            if (when === 'before' && offsetDays > 0) {
                const maxMails = reminder.no_of_mails && reminder.no_of_mails > 0 ? reminder.no_of_mails : offsetDays;
                const limit = Math.max(1, offsetDays - maxMails + 1);
                const deltas: number[] = [];
                for (let daysBefore = offsetDays; daysBefore >= limit; daysBefore--) {
                    deltas.push(-daysBefore);
                }
                return deltas;
            }
            if (when === 'after') {
                return [offsetDays];
            }
            return [0];
        };

        const dayDeltas = computeDayDeltas();

        for (const inst of activeInstruments) {
            const targetDate = this.getTargetDateForReminder(inst, reminder.reminder_field);
            if (!targetDate) continue;

            for (const dayDelta of dayDeltas) {
                for (const mt of reminder.mail_times || []) {
                    const slot = this.buildScheduledSlot(targetDate, dayDelta, mt?.time || '', tzOffsetMinutes);
                    if (!slot || slot.scheduledTime <= now) continue;

                    if (isBulk) {
                        const bulkKey = `${reminder.id}_ALL_${slot.dateKey}_${slot.timeKey}`;
                        if (!bulkDedupKeys.has(bulkKey)) {
                            bulkDedupKeys.add(bulkKey);
                            jobsToInsert.push({
                                data: { reminderId: reminder.id, instrumentId: 'ALL' },
                                startAfter: slot.scheduledTime,
                                singletonKey: bulkKey,
                            });
                        }
                    } else {
                        const singleKey = `${reminder.id}_${inst.id}_${slot.dateKey}_${slot.timeKey}`;
                        jobsToInsert.push({
                            data: { reminderId: reminder.id, instrumentId: inst.id },
                            startAfter: slot.scheduledTime,
                            singletonKey: singleKey,
                        });
                    }
                }
            }
        }

        if (jobsToInsert.length > 0) {
            const chunkSize = 1000;
            for (let i = 0; i < jobsToInsert.length; i += chunkSize) {
                const chunk = jobsToInsert.slice(i, i + chunkSize);
                try {
                    await this.reminderJobService.insert(chunk, {});
                    this.logger.log(`[JOB BATCH] Inserted ${chunk.length} reminder jobs. Chunk ${i / chunkSize + 1}`);
                } catch (err) {
                    this.logger.error(`[JOB BATCH] Error inserting chunk: ${err?.message}`);
                }
            }
        } else {
            this.logger.log(`[JOB BATCH] No future jobs to schedule.`);
        }

        this.logger.log(`[SCHEDULER END] All instruments processed.`);
    }


    /**
     * Filters recipient entries by instrument location.
     * Recipient entry can be:
     * 1. A plain email string: "user@example.com" -> Treated as Global (matches all locations).
     * 2. An object: { email: "user@example.com", location?: "Plant 1" }
     *    - If location is empty, null, undefined, "ALL", or "GLOBAL", matches all locations.
     *    - If location matches targetLocation (case-insensitive trimmed), matches.
     *    - Otherwise filtered out.
     */
    private filterRecipientsByLocation(rawRecipients: any[], targetLocation?: string): string[] {
        if (!Array.isArray(rawRecipients) || rawRecipients.length === 0) return [];
        const normalizedTarget = (targetLocation || '').toLowerCase().trim();

        const matchingEmails = new Set<string>();

        for (const item of rawRecipients) {
            if (!item) continue;
            if (typeof item === 'string') {
                const email = item.trim();
                if (email) matchingEmails.add(email);
                continue;
            }

            if (typeof item === 'object' && item.email) {
                const email = String(item.email).trim();
                if (!email) continue;

                const loc = (item.location || '').toLowerCase().trim();
                const isGlobal = !loc || loc === 'all' || loc === 'global' || loc === 'all locations';

                if (isGlobal || (normalizedTarget && loc === normalizedTarget)) {
                    matchingEmails.add(email);
                }
            }
        }

        return Array.from(matchingEmails);
    }

    /**
     * Builds customized HTML table for bulk calibration reminder emails.
     */
    private buildBulkInstrumentsTableHtml(instruments: Instrument[], customColumns?: string[]): string {
        const AVAILABLE_COLUMNS: Record<string, { label: string; getValue: (inst: Instrument, idx: number) => string }> = {
            sino: { label: '#', getValue: (inst, idx) => String(idx + 1) },
            name: { label: 'Device / Gauge Name', getValue: (inst) => inst.name || '-' },
            id_code: { label: 'Gauge ID / Serial No', getValue: (inst) => inst.id_code || inst.serial_no || '-' },
            location: { label: 'Location', getValue: (inst) => inst.location || '-' },
            module: { label: 'Department / Module', getValue: (inst) => inst.module || '-' },
            due_date: { label: 'Due Date', getValue: (inst) => inst.due_date ? new Date(inst.due_date).toDateString() : '-' },
            last_calibration_date: { label: 'Last Cal. Date', getValue: (inst) => inst.last_calibration_date ? new Date(inst.last_calibration_date).toDateString() : '-' },
            frequency: { label: 'Frequency', getValue: (inst) => inst.frequency || '-' },
            make: { label: 'Make / Model', getValue: (inst) => inst.make || '-' },
            range: { label: 'Range / Size', getValue: (inst) => inst.range || '-' },
            least_count: { label: 'Least Count', getValue: (inst) => inst.least_count || '-' },
            item_status: { label: 'Status', getValue: (inst) => inst.item_status || inst.status || '-' },
            calibration_source: { label: 'Cal. Source', getValue: (inst) => inst.calibration_source || '-' },
        };

        const activeColumnKeys = Array.isArray(customColumns) && customColumns.length > 0
            ? customColumns.filter(k => AVAILABLE_COLUMNS[k])
            : ['sino', 'name', 'id_code', 'location', 'due_date'];

        const activeCols = activeColumnKeys.map(k => ({ key: k, ...AVAILABLE_COLUMNS[k] }));

        const headerCells = activeCols
            .map(c => `<th style="padding:10px;border:1px solid #ddd;text-align:left;">${c.label}</th>`)
            .join('');

        const tableRows = instruments.map((inst, i) => {
            const rowBg = i % 2 === 0 ? '#f9f9f9' : '#ffffff';
            const cells = activeCols
                .map(c => `<td style="padding:8px;border:1px solid #ddd;">${c.getValue(inst, i)}</td>`)
                .join('');
            return `<tr style="background:${rowBg}">${cells}</tr>`;
        }).join('');

        return `
            <table style="width:100%;border-collapse:collapse;margin-top:12px;font-family:sans-serif;font-size:14px;">
                <thead>
                    <tr style="background:#2563eb;color:#fff;">
                        ${headerCells}
                    </tr>
                </thead>
                <tbody>${tableRows}</tbody>
            </table>`;
    }

    private buildApprovalStageTableHtml(
        calibrations: Calibration[],
        stage: ApprovalWorkflowField,
        tableHeaderBg = '#1d4ed8',
    ): string {
        const columns: Array<{ label: string; cellStyle?: string; headerStyle?: string; render: (cal: Calibration, idx: number) => string }> = [
            {
                label: '#',
                headerStyle: 'width:34px;text-align:center;',
                cellStyle: 'text-align:center;color:#64748b;',
                render: (_cal, idx) => escapeHtml(idx + 1),
            },
            {
                label: 'Certificate No',
                cellStyle: 'font-weight:600;color:#0f172a;white-space:nowrap;',
                render: (cal) => escapeHtml(cal.certificate_number || '-'),
            },
            { label: 'Instrument', render: (cal) => escapeHtml(cal.instrument?.name || '-') },
            { label: 'ID Code / Serial No', render: (cal) => escapeHtml(cal.instrument?.id_code || cal.instrument?.serial_no || '-') },
            { label: 'Calibrated By', render: (cal) => escapeHtml(cal.calibrated_by || '-') },
            {
                label: 'Cal. Date',
                cellStyle: 'white-space:nowrap;',
                render: (cal) => escapeHtml(this.formatIstDate(cal.calibration_date)),
            },
            ...(stage === 'approval_pending'
                ? [{ label: 'Reviewed By', render: (cal: Calibration) => escapeHtml(cal.reviewed_by || '-') }]
                : []),
            {
                label: 'Verdict',
                cellStyle: 'white-space:nowrap;',
                render: (cal) => {
                    const verdict = (cal.verdict || '-').toUpperCase();
                    const pill =
                        verdict === 'PASS'
                            ? 'background:#dcfce7;color:#166534;'
                            : verdict === 'FAIL'
                              ? 'background:#fee2e2;color:#991b1b;'
                              : 'background:#f1f5f9;color:#374151;';
                    return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;${pill}">${escapeHtml(cal.verdict || '-')}</span>`;
                },
            },
            {
                label: 'Approval Status',
                cellStyle: 'white-space:nowrap;',
                render: (cal) => {
                    const rawStatus = cal.approval_status || '-';
                    const lower = rawStatus.toLowerCase();
                    const pill = lower.includes('review') && !lower.includes('pending review')
                        ? 'background:#dbeafe;color:#1e40af;'
                        : 'background:#fef3c7;color:#92400e;';
                    return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;${pill}">${escapeHtml(rawStatus)}</span>`;
                },
            },
        ];

        const headerCells = columns
            .map(
                (c) =>
                    `<th style="padding:8px 10px;text-align:left;font-size:12px;font-weight:600;color:#ffffff;border-right:1px solid rgba(255,255,255,0.16);${c.headerStyle || ''}">${escapeHtml(c.label)}</th>`,
            )
            .join('');

        const tableRows = calibrations
            .map((cal, i) => {
                const rowBg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
                const cells = columns
                    .map(
                        (c) =>
                            `<td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;border-right:1px solid #f1f5f9;font-size:12.5px;color:#1e293b;${c.cellStyle || ''}">${c.render(cal, i)}</td>`,
                    )
                    .join('');
                return `<tr style="background:${rowBg};">${cells}</tr>`;
            })
            .join('');

        return [
            '<table style="width:100%;border-collapse:collapse;margin:0;font-family:\'Segoe UI\',Roboto,Arial,sans-serif;">',
            `<thead><tr style="background:${tableHeaderBg};">${headerCells}</tr></thead>`,
            `<tbody>${tableRows}</tbody>`,
            '</table>',
        ].join('');
    }

    private async findPendingCalibrationsForStage(
        stage: ApprovalWorkflowField,
        companyId?: string,
        createdById?: string,
        calibrationId?: string,
    ): Promise<Calibration[]> {
        if (!this.calibrationRepository) return [];
        const stageConfig = ReminderService.APPROVAL_STAGE_CONFIG[stage];
        const where: any = {
            approval_status: In(stageConfig.statuses),
        };
        if (companyId) where.companyId = companyId;
        else if (createdById) where.created_by = { id: createdById };
        if (calibrationId) where.id = calibrationId;

        return this.calibrationRepository.find({
            where,
            relations: ['instrument'],
            order: { calibration_date: 'DESC', created_at: 'DESC' },
        });
    }

    private formatApprovalTemplateHtml(template: string, cal?: Calibration): string {
        const normalized = String(template || '')
            .replace(/\r\n/g, '\n')
            .trim()
            .replace(/\n{2,}/g, '\n');
        let safe = escapeHtml(normalized);
        if (cal) {
            const instName = escapeHtml(cal.instrument?.name || '-');
            const idCode = escapeHtml(cal.instrument?.id_code || cal.instrument?.serial_no || '-');
            const calDate = escapeHtml(this.formatIstDate(cal.calibration_date));
            const certNo = escapeHtml(cal.certificate_number || '-');
            const approvalStatus = escapeHtml(cal.approval_status || '-');
            safe = safe
                .replace(/\{\{device_name\}\}/g, instName)
                .replace(/\{\{serial_number\}\}/g, idCode)
                .replace(/\{\{calibration_date\}\}/g, calDate)
                .replace(/\{\{certificate_number\}\}/g, certNo)
                .replace(/\{\{approval_status\}\}/g, approvalStatus);
        }
        return safe.replace(/\n/g, '<br/>');
    }

    private buildApprovalWorkflowEmailHtml(params: {
        stage: ApprovalWorkflowField;
        stageLabel: string;
        priority: string;
        totalPending: number;
        introHtml: string;
        tableHtml: string;
        scheduledTimeLabel?: string;
    }): string {
        const themeKey = (params.priority || 'normal').toLowerCase();
        const theme = ReminderService.PRIORITY_EMAIL_THEMES[themeKey] || ReminderService.PRIORITY_EMAIL_THEMES.normal;
        const scheduleMeta = params.scheduledTimeLabel
            ? ` &bull; Daily ${escapeHtml(params.scheduledTimeLabel)} IST`
            : '';
        const urgentCallout = theme.urgentNotice
            ? `<span style="margin-left:8px;color:#b91c1c;font-weight:700;">&#9888; ${escapeHtml(theme.urgentNotice)}</span>`
            : '';

        return [
            '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:980px;border:1px solid #cbd5e1;border-collapse:collapse;font-family:\'Segoe UI\',Roboto,Arial,sans-serif;background:#ffffff;">',
            // Header Banner
            `<tr><td style="background:${theme.headerBg};padding:11px 14px;color:#ffffff;">`,
            '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;"><tr>',
            '<td style="vertical-align:middle;">',
            `<div style="font-size:15px;font-weight:700;letter-spacing:0.2px;color:#ffffff;margin:0;line-height:1.25;">Calibration ${escapeHtml(params.stageLabel)} List</div>`,
            `<div style="font-size:11px;color:rgba(255,255,255,0.86);margin-top:2px;line-height:1.2;">Gaugemaster Calibration Workflow${scheduleMeta}</div>`,
            '</td>',
            '<td style="text-align:right;vertical-align:middle;white-space:nowrap;">',
            `<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${theme.headerPillBg};color:${theme.headerPillText};font-size:11px;font-weight:800;letter-spacing:0.4px;">${themeKey === 'high' ? '&#9650; ' : ''}${escapeHtml(theme.label)} PRIORITY</span>`,
            '</td>',
            '</tr></table>',
            '</td></tr>',
            // Compact Intro + Summary Bar
            `<tr><td style="background:${theme.bannerBg};border-bottom:1px solid ${theme.bannerBorder};padding:9px 14px;color:#1e293b;font-size:13px;line-height:1.45;">`,
            `<div>${params.introHtml}</div>`,
            '<div style="margin-top:6px;font-size:12.5px;">',
            `<span style="display:inline-block;padding:2px 9px;border-radius:4px;background:#ffffff;border:1px solid ${theme.bannerBorder};color:#0f172a;font-weight:600;">Total Pending: <b style="color:${theme.headerBg};">${params.totalPending}</b></span>`,
            `<span style="display:inline-block;margin-left:6px;padding:2px 9px;border-radius:4px;background:${theme.badgeBg};color:${theme.badgeText};font-size:11.5px;font-weight:700;">Priority: ${escapeHtml(theme.label)}</span>`,
            urgentCallout,
            '</div>',
            '</td></tr>',
            // Data Table Flush Below
            `<tr><td style="padding:0;">${params.tableHtml}</td></tr>`,
            // Compact Footer
            '<tr><td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:7px 14px;font-size:11px;color:#64748b;">',
            'Automated notification from Gaugemaster Calibration Management System.',
            '</td></tr>',
            '</table>',
        ].join('');
    }

    private async dispatchApprovalWorkflowReminder(
        r: ReminderFrequncy,
        targetCalibrationId?: string,
        scheduledTimeLabel?: string,
    ): Promise<{ sent: boolean; recordCount: number; recipients: string[]; stageLabel: string }> {
        const stage = r.reminder_field as ApprovalWorkflowField;
        const stageCfg = ReminderService.APPROVAL_STAGE_CONFIG[stage];

        const config = await this.findCompanySettings(r.companyId, r.created_by?.id);
        if (!config) {
            this.logger.warn(`Missing mail config for company=${r.companyId} / user=${r.created_by?.id}`);
            return { sent: false, recordCount: 0, recipients: [], stageLabel: stageCfg.label };
        }

        const rawRecipients = this.getRoleRawRecipients(config, r.recipient_role);
        const recipients = this.extractAllRecipientEmails(rawRecipients);
        if (recipients.length === 0) {
            this.logger.warn(`[APPROVAL REMINDER SKIP] No recipients configured for role "${r.recipient_role}"`);
            return { sent: false, recordCount: 0, recipients: [], stageLabel: stageCfg.label };
        }

        const pending = await this.findPendingCalibrationsForStage(stage, r.companyId, r.created_by?.id, targetCalibrationId);
        if (pending.length === 0) {
            this.logger.log(`[APPROVAL REMINDER SKIP] 0 records in stage "${stageCfg.label}" for reminder ${r.id}`);
            return { sent: false, recordCount: 0, recipients, stageLabel: stageCfg.label };
        }

        const priority = (r.priority || 'normal').toLowerCase();
        const theme = ReminderService.PRIORITY_EMAIL_THEMES[priority] || ReminderService.PRIORITY_EMAIL_THEMES.normal;
        const priorityLabel =
            priority === 'high' ? '[HIGH PRIORITY]' : priority === 'normal' ? '[NORMAL]' : '[LOW]';
        const isBulk = (r.email_mode || 'single') === 'bulk';

        if (isBulk) {
            const introHtml = this.formatApprovalTemplateHtml(r.mail_template || stageCfg.defaultIntro);
            const tableHtml = this.buildApprovalStageTableHtml(pending, stage, theme.tableHeaderBg);
            const html = this.buildApprovalWorkflowEmailHtml({
                stage,
                stageLabel: stageCfg.label,
                priority,
                totalPending: pending.length,
                introHtml,
                tableHtml,
                scheduledTimeLabel,
            });
            const subject = `${priorityLabel} ${stageCfg.label} List: ${pending.length} calibration${pending.length > 1 ? 's' : ''} pending`;

            await this.mailerService.sendMail({
                to: recipients,
                subject,
                html,
                userId: r.created_by?.id,
                companyId: r.companyId,
            });
            this.logger.log(`[APPROVAL BULK SENT - ${stage}] ${pending.length} record(s) -> ${recipients.join(', ')}`);
        } else {
            for (const cal of pending) {
                const bodyHtml = this.formatApprovalTemplateHtml(r.mail_template || stageCfg.defaultIntro, cal);
                const tableHtml = this.buildApprovalStageTableHtml([cal], stage, theme.tableHeaderBg);
                const html = this.buildApprovalWorkflowEmailHtml({
                    stage,
                    stageLabel: stageCfg.label,
                    priority,
                    totalPending: 1,
                    introHtml: bodyHtml,
                    tableHtml,
                    scheduledTimeLabel,
                });
                const certLabel = cal.certificate_number || cal.instrument?.id_code || 'Calibration';
                const subject = `${priorityLabel} ${stageCfg.label}: ${certLabel} (${cal.instrument?.name || 'Instrument'})`;

                await this.mailerService.sendMail({
                    to: recipients,
                    subject,
                    html,
                    userId: r.created_by?.id,
                    companyId: r.companyId,
                });
            }
            this.logger.log(`[APPROVAL SINGLE SENT - ${stage}] ${pending.length} email(s) -> ${recipients.join(', ')}`);
        }

        await this.notificationsService.createNotification({
            companyId: r.companyId,
            userId: r.created_by?.id,
            type: stageCfg.notificationType,
            title: stageCfg.notificationTitle,
            message: `${pending.length} calibration record(s) are currently in ${stageCfg.label}.`,
        });

        return { sent: true, recordCount: pending.length, recipients, stageLabel: stageCfg.label };
    }

    async processDailyApprovalFieldReminders(dateKey: string, timeStr: string): Promise<number> {
        if (!this.calibrationRepository) return 0;

        const reminders = await this.remainderRepository.find({
            where: {
                isactive: true,
                reminder_field: In(Object.keys(ReminderService.APPROVAL_STAGE_CONFIG)),
            },
            relations: ['created_by'],
        });

        const normalizedNow = this.normalizeTimeHHmm(timeStr) || timeStr;
        const slotKey = `${dateKey} ${normalizedNow}`;
        let sentCount = 0;

        for (const r of reminders) {
            const times = this.parseMailTimesList(r.mail_times)
                .map((mt) => this.normalizeTimeHHmm(mt?.time))
                .filter((t): t is string => !!t);
            if (!times.includes(normalizedNow)) continue;

            if (this.dispatchedWorkflowSlots.get(r.id) === slotKey || this.formatIstDateTimeSlot(r.reminder_date) === slotKey) {
                continue;
            }

            this.dispatchedWorkflowSlots.set(r.id, slotKey);
            try {
                const res = await this.dispatchApprovalWorkflowReminder(r, undefined, normalizedNow);
                if (res.sent) {
                    const dispatchedAt = new Date();
                    await this.remainderRepository.update(r.id, { reminder_date: dispatchedAt });
                    sentCount++;
                }
            } catch (err: any) {
                this.dispatchedWorkflowSlots.delete(r.id);
                this.logger.error(
                    `Failed approval workflow reminder ${r.id} (${r.reminder_field}): ${err?.message}`,
                    err?.stack,
                );
            }
        }

        return sentCount;
    }

    async saveReminder(data: any) {
        const savedReminders: ReminderFrequncy[] = [];
        for (const item of data.items) {
            const isApprovalWorkflow = this.isApprovalWorkflowField(item.reminder_field);
            const saveData = {
                no_of_mails: item.no_of_mails || 1,
                when: item.when || 'before',
                reminder_start: item.reminder_start ?? 0,
                reminder_start_unit: item.reminder_start_unit || 'Days',
                reminder_field: item.reminder_field,
                mail_template: item.mail_template,
                created_by: item.created_by,
                companyId: item.companyId,
                mail_times: item.mail_times,
                priority: item.priority || 'normal',
                recipient_role: item.recipient_role,
                email_mode: item.email_mode || (isApprovalWorkflow ? 'bulk' : 'single'),
                bulk_columns: item.bulk_columns || ['sino', 'name', 'id_code', 'location', 'due_date'],
                reminder_date: item.reminder_date || (isApprovalWorkflow ? new Date(0) : new Date()),
                isactive: true
            };

            const entity = this.remainderRepository.create(saveData);
            const saved = await this.remainderRepository.save(entity);
            savedReminders.push(saved);

            await this.scheduleReminderJobs(saved);
        }

        return { message: "Reminder saved successfully", reminders: savedReminders };
    }


    async updateReminder(payload: any) {
        const reminder = await this.remainderRepository.findOne({ where: { id: payload.id } });
        if (!reminder) throw new NotFoundException('Reminder not found');

        const updated = Object.assign(reminder, payload);
        const result = await this.remainderRepository.save(updated);

        // Unschedule previous jobs
        try {
            await this.reminderJobService.unschedule().catch(() => null);
        } catch (err) {
            this.logger.debug('Unschedule error: ' + err?.message);
        }

        // Reschedule with updated data
        await this.scheduleReminderJobs(result);

        return result;
    }

    // Delete reminder
    async deleteReminder(id: string) {
        const reminder = await this.remainderRepository.findOne({ where: { id } });
        if (!reminder) throw new NotFoundException('Reminder not found');

        reminder.isactive = false;
        reminder.updated_at = new Date();
        await this.remainderRepository.save(reminder);

        try {
            await this.reminderJobService.unschedule().catch(() => null);
            this.logger.log(`Unschedule called for reminder jobs`);
        } catch (err) {
            this.logger.debug('Unschedule error: ' + err?.message);
        }

        return { message: 'Reminder deleted' };
    }


    // ------------------------
    // Worker handler: executes when PgBoss fires the job
    // ------------------------
    @ReminderJob.Handle()
    async handleReminderJob(job: PGBoss.Job<{ reminderId: string, instrumentId: string }>) {
        const reminderId = job.data.reminderId;
        this.logger.log(`PgBoss triggered reminder job → id: ${job.id}`);

        await this.processSingleReminder(job.data.reminderId, job.data.instrumentId);
    }

    // Core logic: handles both single-instrument and bulk (grouped) email modes
    private async processSingleReminder(reminderId: string, instrumentId: string) {
        const r = await this.remainderRepository.findOne({
            where: { id: reminderId, isactive: true },
            relations: ['created_by', 'company'],
        });

        if (!r) {
            this.logger.warn(`Reminder ${reminderId} not found or inactive`);
            return;
        }

        if (!r.created_by) {
            this.logger.warn(`Reminder skipped — created_by missing: ${r.id}`);
            return;
        }

        const when = (r.when || 'before').toLowerCase();
        const offsetDays = this.convertToDays(r.reminder_start, r.reminder_start_unit);
        const priority = r.priority || 'normal';
        const isBulk = (r.email_mode || 'single') === 'bulk';

        if (this.isApprovalWorkflowField(r.reminder_field)) {
            await this.dispatchApprovalWorkflowReminder(r, instrumentId === 'ALL' ? undefined : instrumentId);
            return;
        }

        const config = await this.findCompanySettings(r.companyId, r.created_by.id);
        if (!config) {
            this.logger.warn(`Missing mail config for company=${r.companyId} / user=${r.created_by.id}`);
            return;
        }

        const rawRecipients = this.getRoleRawRecipients(config, r.recipient_role);

        if ((rawRecipients || []).length === 0) {
            this.logger.warn(`No recipients configured for role: ${r.recipient_role}`);
            return;
        }

        const priorityLabel =
            priority === 'high' ? '[HIGH PRIORITY]' : priority === 'normal' ? '[NORMAL]' : '[LOW]';
        const tzOffsetMinutes = parseInt(process.env.TIMEZONE_OFFSET || '330', 10);
        const now = new Date();

        // ── BULK MODE ──────────────────────────────────────────────────────────────────
        if (isBulk || instrumentId === 'ALL') {
            const instruments = await this.findCompanyInstruments(r.companyId, r.created_by.id);

            const dueInstruments = instruments
                .filter((i) => {
                    if (!this.isInstrumentActiveForReminder(i.status)) return false;
                    const targetDate = this.getTargetDateForReminder(i, r.reminder_field);
                    if (!targetDate) return false;
                    const diffDays = this.getLocalDayDiff(targetDate, now, tzOffsetMinutes);
                    if (when === 'after') {
                        return diffDays <= -offsetDays;
                    }
                    return diffDays >= 0 && diffDays <= offsetDays;
                })
                .sort((a, b) => {
                    const da = this.getTargetDateForReminder(a, r.reminder_field)?.getTime() || 0;
                    const db = this.getTargetDateForReminder(b, r.reminder_field)?.getTime() || 0;
                    return da - db;
                });

            if (dueInstruments.length === 0) {
                this.logger.warn(`[BULK] No active instruments due within window (${when} ${offsetDays}d) for reminder ${r.id}`);
                return;
            }

            // Categorize recipients into global vs location-specific
            const globalRecipients = new Set<string>();
            const locationRecipientsMap = new Map<string, Set<string>>();

            for (const item of rawRecipients) {
                if (!item) continue;
                if (typeof item === 'string') {
                    if (item.trim()) globalRecipients.add(item.trim());
                    continue;
                }
                if (typeof item === 'object' && item.email) {
                    const email = String(item.email).trim();
                    if (!email) continue;
                    const loc = (item.location || '').trim();
                    const isGlobal = !loc || loc.toLowerCase() === 'all' || loc.toLowerCase() === 'global' || loc.toLowerCase() === 'all locations';
                    if (isGlobal) {
                        globalRecipients.add(email);
                    } else {
                        const locKey = loc.toLowerCase();
                        if (!locationRecipientsMap.has(locKey)) {
                            locationRecipientsMap.set(locKey, new Set<string>());
                        }
                        locationRecipientsMap.get(locKey)!.add(email);
                    }
                }
            }

            const bulkCols = r.bulk_columns || config.defaultBulkReminderColumns || ['sino', 'name', 'id_code', 'location', 'due_date'];
            const renderedTemplate = (r.mail_template || 'Please find the list of instruments due for calibration.').replace(/\n/g, '<br/>');

            // 1. Send to Global Recipients (all due instruments across all locations)
            if (globalRecipients.size > 0) {
                const globalRecipList = Array.from(globalRecipients);
                const tableHtml = this.buildBulkInstrumentsTableHtml(dueInstruments, bulkCols);
                const html = `
                    <div style="font-family:sans-serif;">
                        <p>${renderedTemplate}</p>
                        ${tableHtml}
                        <br/>
                        <p>Priority: <b>${priority.toUpperCase()}</b></p>
                        <p>Reminder: ${when.toUpperCase()} ${offsetDays} days</p>
                    </div>`;
                const subject = `${priorityLabel} Calibration Reminder: ${dueInstruments.length} instrument${dueInstruments.length > 1 ? 's' : ''} due`;

                await this.mailerService.sendMail({
                    to: globalRecipList,
                    subject,
                    html,
                    userId: r.created_by.id,
                    companyId: r.companyId,
                });
                this.logger.log(`[BULK EMAIL SENT - GLOBAL] ${dueInstruments.length} instruments → ${globalRecipList.join(', ')}`);
            }

            // 2. Send to Location-Specific Recipients (filtered strictly by recipient location)
            for (const [locKey, emailsSet] of locationRecipientsMap.entries()) {
                const locEmails = Array.from(emailsSet);
                const locInstruments = dueInstruments.filter(
                    i => (i.location || '').toLowerCase().trim() === locKey
                );

                if (locInstruments.length > 0 && locEmails.length > 0) {
                    const tableHtml = this.buildBulkInstrumentsTableHtml(locInstruments, bulkCols);
                    const html = `
                        <div style="font-family:sans-serif;">
                            <p>${renderedTemplate}</p>
                            ${tableHtml}
                            <br/>
                            <p>Priority: <b>${priority.toUpperCase()}</b></p>
                            <p>Reminder: ${when.toUpperCase()} ${offsetDays} days</p>
                        </div>`;
                    const subject = `${priorityLabel} Calibration Reminder [Location: ${locInstruments[0]?.location || locKey}]: ${locInstruments.length} instrument${locInstruments.length > 1 ? 's' : ''} due`;

                    await this.mailerService.sendMail({
                        to: locEmails,
                        subject,
                        html,
                        userId: r.created_by.id,
                        companyId: r.companyId,
                    });
                    this.logger.log(`[BULK EMAIL SENT - LOCATION: ${locKey}] ${locInstruments.length} instruments → ${locEmails.join(', ')}`);
                }
            }

            await this.notificationsService.createNotification({
                companyId: r.companyId,
                userId: r.created_by.id,
                type: 'gauge_due',
                title: 'Gauge Due Alert (Bulk)',
                message: `${dueInstruments.length} instrument(s) are due for calibration.`,
            });

            return;
        }

        // ── SINGLE MODE ────────────────────────────────────────────────────────────────
        const inst = await this.instrumentRepository.findOne({
            where: r.companyId
                ? { id: instrumentId, companyId: r.companyId }
                : { id: instrumentId, created_by: { id: r.created_by.id } },
        });

        if (!inst) {
            this.logger.warn(`Instrument ${instrumentId} not found or belongs to a different company.`);
            return;
        }

        if (!this.isInstrumentActiveForReminder(inst.status)) {
            this.logger.log(`[SKIPPED REMINDER] Instrument ${inst.id_code} has status "${inst.status}" — reminders paused.`);
            return;
        }

        // Location-based recipient matching:
        const recipients = this.filterRecipientsByLocation(rawRecipients, inst.location);
        if (recipients.length === 0) {
            this.logger.warn(`[SKIPPED REMINDER] No matching recipients for role "${r.recipient_role}" at location "${inst.location || 'N/A'}" (Gauge: ${inst.name} / ${inst.id_code})`);
            return;
        }

        const singleDate = this.getTargetDateForReminder(inst, r.reminder_field);
        const html =
            (r.mail_template || '')
                .replace(/\{\{device_name\}\}/g, inst.name || '')
                .replace(/\{\{serial_number\}\}/g, inst.id_code || inst.serial_no || '')
                .replace(/\{\{calibration_date\}\}/g, singleDate ? singleDate.toDateString() : '')
                .replace(/\n/g, '<br/>') +
            `<br/><br/>Location: <b>${inst.location || 'N/A'}</b>` +
            `<br/>Priority: <b>${priority.toUpperCase()}</b>` +
            `<br/>Reminder: ${when.toUpperCase()} ${offsetDays} days`;

        await this.mailerService.sendMail({
            to: recipients,
            subject: `${priorityLabel} Reminder: ${inst.name}`,
            html,
            userId: r.created_by.id,
            companyId: r.companyId,
        });

        await this.notificationsService.createNotification({
            companyId: r.companyId,
            userId: r.created_by.id,
            type: 'gauge_due',
            title: 'Gauge Due Alert',
            message: `Instrument "${inst.name}" (S/N: ${inst.id_code}) is due for calibration on ${inst.due_date ? inst.due_date.toDateString() : 'N/A'}.`,
        });

        this.logger.log(`[SINGLE EMAIL SENT] ${inst.name} → ${recipients.join(', ')}`);
    }

    async triggerReminderTest(
        reminderId: string,
        companyId?: string,
        isSuperAdmin: boolean = false,
        instrumentId?: string,
    ) {
        const reminder = await this.remainderRepository.findOne({
            where: { id: reminderId, isactive: true },
            relations: ['created_by'],
        });
        if (!reminder) {
            throw new NotFoundException('Active reminder not found');
        }
        if (reminder.companyId && !isSuperAdmin && companyId && reminder.companyId !== companyId) {
            throw new ForbiddenException('Access denied to reminder from another company');
        }

        const isBulk = (reminder.email_mode || 'single') === 'bulk';

        if (this.isApprovalWorkflowField(reminder.reminder_field)) {
            let targetCalibrationId: string | undefined = instrumentId && instrumentId !== 'ALL' ? instrumentId : undefined;
            if (!isBulk && !targetCalibrationId) {
                const pending = await this.findPendingCalibrationsForStage(
                    reminder.reminder_field,
                    reminder.companyId,
                    reminder.created_by?.id,
                );
                if (pending.length === 0) {
                    throw new NotFoundException(
                        `No ${ReminderService.APPROVAL_STAGE_CONFIG[reminder.reminder_field].label.toLowerCase()} calibration records found for test`,
                    );
                }
                targetCalibrationId = pending[0].id;
            }

            const dispatched = await this.dispatchApprovalWorkflowReminder(reminder, targetCalibrationId);
            if (!dispatched.sent) {
                if (dispatched.recipients.length === 0) {
                    throw new NotFoundException(`No recipients configured for role "${reminder.recipient_role}"`);
                }
                throw new NotFoundException(
                    `No ${dispatched.stageLabel.toLowerCase()} calibration records found for test`,
                );
            }

            return {
                message: `${isBulk ? 'Bulk' : 'Single'} ${dispatched.stageLabel} reminder executed successfully`,
                mode: isBulk ? 'bulk' : 'single',
                reminderField: reminder.reminder_field,
                count: dispatched.recordCount,
                recipients: dispatched.recipients,
            };
        }

        let targetInstrumentId = instrumentId || 'ALL';

        if (!isBulk && !instrumentId) {
            const instruments = await this.findCompanyInstruments(reminder.companyId, reminder.created_by?.id);
            const candidate = instruments.find(
                (i) => this.isInstrumentActiveForReminder(i.status) && !!this.getTargetDateForReminder(i, reminder.reminder_field),
            );
            if (!candidate) {
                throw new NotFoundException('No active instrument with target date found for single test');
            }
            targetInstrumentId = candidate.id;
        }

        await this.processSingleReminder(reminderId, targetInstrumentId);
        return {
            message: `${isBulk ? 'Bulk' : 'Single'} reminder executed successfully`,
            mode: isBulk ? 'bulk' : 'single',
            instrumentId: targetInstrumentId,
        };
    }

    // Helper for listing reminders (company-scoped when companyId is provided)
    async fetchrequencyData(query: any) {
        return this.remainderRepository.find({
            where: query.companyId
                ? {
                    companyId: query.companyId,
                    recipient_role: query.recipient_role,
                    isactive: true,
                }
                : {
                    created_by: { id: query.created_by },
                    recipient_role: query.recipient_role,
                    isactive: true,
                },
        });
    }

}