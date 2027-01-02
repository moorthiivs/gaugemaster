// src/app.module.ts
import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { PGBossModule } from '@loctax/nest-pg-boss';

import { TenantInterceptor } from './common/tenant.interceptor';
import { UsersModule } from './users/users.module';
import { InstrumentsModule } from './instruments/instruments.module';
import { ReportsModule } from './reports/reports.module';
import { AuthModule } from './auth/auth.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { CompanyModule } from './company/company.module';
import { SettingsModule } from './settings/settings.module';
import { ReminderModule } from './reminder/reminder.module';
import { ValidationModule } from './validation/validation.module';
import { UploadJobsModule } from './upload-jobs/upload-jobs.module';
import { BackupModule } from './backup/backup.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ReportTemplatesModule } from './report-templates/report-templates.module';
import { CalibrationModule } from './calibration/calibration.module';
import { CalibrationTemplatesModule } from './calibration-templates/calibration-templates.module';
import { RolesModule } from './roles/roles.module';
import { SuperAdminModule } from './super-admin/super-admin.module';
import { AuditLogsModule } from './audit-logs/audit-logs.module';
import { LabelPrintHistoryModule } from './label-print-history/label-print-history.module';
import { CalibrationProceduresModule } from './calibration-procedures/calibration-procedures.module';
import { GaugeDiagramsModule } from './gauge-diagrams/gauge-diagrams.module';
import { WorkInstructionsModule } from './work-instructions/work-instructions.module';
import { StandardsModule } from './standards/standards.module';
import { RecoveryModule } from './recovery/recovery.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),

    ConfigModule.forRoot({
      isGlobal: true,
    }),

    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT!, 10),
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      entities: [__dirname + '/**/*.entity{.ts,.js}'],
      migrations: [__dirname + '/migrations/*{.ts,.js}'],
      migrationsRun: false,
      synchronize: process.env.NODE_ENV !== 'production' && process.env.DB_SYNCHRONIZE !== 'false',
      ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
      uuidExtension: 'pgcrypto',
      extra: {
        max: parseInt(process.env.DB_POOL_MAX || '30', 10),
        min: parseInt(process.env.DB_POOL_MIN || '5', 10),
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
        options: '-c timezone=UTC',
      },
    }),

    AuthModule,
    UsersModule,
    RolesModule,
    InstrumentsModule,
    ReportsModule,
    DashboardModule,
    CompanyModule,
    SettingsModule,
    ReminderModule,
    ValidationModule,
    UploadJobsModule,
    BackupModule,
    NotificationsModule,
    ReportTemplatesModule,
    CalibrationModule,
    CalibrationTemplatesModule,
    SuperAdminModule,
    AuditLogsModule,
    LabelPrintHistoryModule,
    CalibrationProceduresModule,
    GaugeDiagramsModule,
    WorkInstructionsModule,
    StandardsModule,
    RecoveryModule,

    // ⭐ PgBoss correct async config (NO ERRORS)
    PGBossModule.forRootAsync({
      useFactory: (config: ConfigService) => ({
        application_name: "default",

        host: config.get<string>("DB_HOST"),
        port: parseInt(config.get<string>("DB_PORT") || "5432", 10),
        user: config.get<string>("DB_USERNAME"),
        password: config.get<string>("DB_PASSWORD"),
        database: config.get<string>("DB_NAME"),

        schema: "public",
        max: config.get<number>("DB_POOL_MAX") || 10,
        ssl: config.get<string>("DB_SSL") === 'true' ? { rejectUnauthorized: false } : false,
        // Required by PgBoss
        onError: (err: Error) => {
          console.error("PgBoss Error:", err.message);
        },
      }),

      inject: [ConfigService],
    }),

  ],
  providers: [{ provide: APP_INTERCEPTOR, useClass: TenantInterceptor }],
})
export class AppModule { }

