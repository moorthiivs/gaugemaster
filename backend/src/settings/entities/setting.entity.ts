import { Entity, Column, PrimaryColumn } from "typeorm";
import { v4 as uuidv4 } from "uuid";

export interface ReminderRecipientConfig {
    email: string;
    location?: string;
}

@Entity({ name: "settings" })
export class Setting {
    @PrimaryColumn("uuid")
    id: string = uuidv4();

    @Column({ type: "uuid" })
    userId: string;

    @Column({ type: "uuid" })
    companyId: string;

    // SMTP configuration
    @Column({ type: "jsonb", nullable: true })
    smtpConfig: {
        smtpPort: number;
        encryption: string;
        username: any;
        password: any;
        smtpServer: any;
        secure: boolean;
    };

    @Column({ type: "varchar", length: 50, default: "normal", nullable: true })
    reminderFrequency: string;

    @Column({ type: "jsonb", default: () => "'[]'", nullable: true })
    juniorRecipients: (string | ReminderRecipientConfig)[];

    // Calibration Senior recipients
    @Column({ type: "jsonb", default: () => "'[]'", nullable: true })
    seniorRecipients: (string | ReminderRecipientConfig)[];

    // Supervisor recipients
    @Column({ type: "jsonb", default: () => "'[]'", nullable: true })
    supervisorRecipients: (string | ReminderRecipientConfig)[];

    @Column({ type: "jsonb", nullable: true })
    defaultBulkReminderColumns?: string[];

    @Column({ type: "jsonb", nullable: true })
    themeSettings: {
        primaryColor: string;
        sidebarColor: string;
        sidebarTextColor: string;
        sidebarIconColor: string;
        accentColor: string;
        isGlassmorphism: boolean;
    };

    @Column({ type: "jsonb", nullable: true })
    reportConfig: {
        headerText: string;
        footerText: string;
    };

    @Column({ type: "jsonb", nullable: true })
    certificateConfig: {
        // Certificate Number Format
        certPrefix: string;       // Default: "CAL/CERT"
        certSeparator: string;    // Default: "/"
        certYearFormat: string;   // Default: "YYYY" (or "YY")
        certSeqLength: number;    // Default: 5
        certNextSeq?: number;     // Old counter, only read once. Counters are in number_sequences
        certResetFrequency?: 'never' | 'monthly' | 'yearly' | 'financial_year' | 'custom'; // Default: "never"
        certCustomResetMonths?: number; // In months if custom
        certStartSeq?: number;    // Starting sequence (e.g. 0, so next is 1)
        certLastResetPeriod?: string; // e.g. "2026-10", "2026", "FY2026"

        // ULR Number Format
        ulrAccreditationNo?: string; // NABL accreditation no.; when set, the ULR follows the NABL format
        ulrPrefix: string;        // Default: "ULR"
        ulrSeparator: string;     // Default: "/"
        ulrYearFormat: string;    // Default: "YYYY"
        ulrSeqLength: number;     // Default: 5
        ulrNextSeq?: number;      // Old counter, only read once
        ulrResetFrequency?: 'never' | 'monthly' | 'yearly' | 'financial_year' | 'custom'; // Default: "never"
        ulrCustomResetMonths?: number;
        ulrStartSeq?: number;
        ulrLastResetPeriod?: string;

        headerCompanyName?: string;
        headerCompanySubtitle?: string;
        headerRightBoxText1?: string;
        headerRightBoxText2?: string;
        footerLine1?: string;
        footerLine2?: string;
        footerLine3?: string;

        // Certificate Appearance
        borderColor?: string;          // Default: "#0369a1" — top/bottom strip color
        headerBgColor?: string;        // Default: "#54c6f3" — header/footer banner background color
        headerDisplayMode?: string;    // "name" | "logo" | "both"
        companyLogoPath?: string;      // Path to uploaded logo image

        // Certificate Typography & Font Sizes (pt)
        titleFontSize?: number;
        tableHeaderFontSize?: number;
        contentFontSize?: number;
        labelFontSize?: number;
        valueFontSize?: number;
        signatureFontSize?: number;

        // Signature Dimensions & Table Spacing (pt)
        signatureImageWidth?: number;
        signatureImageHeight?: number;
        tableGap?: number;
        showStandardReference?: boolean;
    };

    @Column({ type: "jsonb", nullable: true })
    dashboardConfig: {
        warningDays?: number;
        widgets?: Record<string, boolean>;
    };

    @Column({ type: "integer", default: 15, nullable: true })
    dueReminderThresholdDays: number;

    @Column({ type: "varchar", length: 10, default: "09:00", nullable: true })
    reminderDispatchTime: string;

    @Column({ type: "varchar", length: 20, nullable: true })
    lastReminderSentDate: string;

    @Column({ type: "jsonb", nullable: true })
    summaryReportConfig: {
        enabled: boolean;
        frequency: string; // 'daily' | 'weekly' | 'monthly'
        managementRecipients?: string[];
    };

    @Column({ type: "jsonb", nullable: true })
    aiConfig: {
        apiKey?: string;
        defaultModel?: string;
        enabled?: boolean;
        floatingBotEnabled?: boolean;
    };

    @Column({ type: "jsonb", nullable: true, default: () => "'[]'" })
    customInstrumentStatuses: string[];
}

