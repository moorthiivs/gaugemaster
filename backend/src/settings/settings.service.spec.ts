import { Test, TestingModule } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Setting } from './entities/setting.entity';
import { LocationEmail } from './entities/location-email.entity';
import { createMockRepository } from '../../test/utils/repository.mock';
import { CreateSettingDto } from './dto/create-setting.dto';

describe('SettingsService & CreateSettingDto', () => {
  let service: SettingsService;
  let mockSettingRepo: ReturnType<typeof createMockRepository>;

  beforeEach(async () => {
    mockSettingRepo = createMockRepository();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SettingsService,
        {
          provide: getRepositoryToken(Setting),
          useValue: mockSettingRepo,
        },
        {
          provide: getRepositoryToken(LocationEmail),
          useValue: createMockRepository(),
        },
      ],
    }).compile();

    service = module.get<SettingsService>(SettingsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('accepts both plain string emails and { email, location } objects in CreateSettingDto through ValidationPipe', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidUnknownValues: false });
    const payload = {
      userId: 'd33e573e-0785-4ff0-b297-3e33ef822fa3',
      companyId: '8e3c597c-cd93-47db-a903-076276192e4d',
      reminderFrequency: 'normal',
      juniorRecipients: [
        { email: 'moorthi832002@gmail.com', location: '' },
        { email: 'plant1@gaugemaster.com', location: 'QC STD ROOM' },
      ],
      seniorRecipients: ['senior@gaugemaster.com'],
      supervisorRecipients: [{ email: 'sup@gaugemaster.com', location: 'Plant 2' }],
    };

    const validated = await pipe.transform(payload, { type: 'body', metatype: CreateSettingDto });
    expect(validated.juniorRecipients).toEqual(payload.juniorRecipients);
    expect(validated.seniorRecipients).toEqual(payload.seniorRecipients);
    expect(validated.supervisorRecipients).toEqual(payload.supervisorRecipients);
  });

  it('rejects invalid email values in CreateSettingDto recipient objects', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidUnknownValues: false });
    const payload = {
      userId: 'd33e573e-0785-4ff0-b297-3e33ef822fa3',
      companyId: '8e3c597c-cd93-47db-a903-076276192e4d',
      juniorRecipients: [{ email: 'not-an-email', location: '' }],
    };

    await expect(
      pipe.transform(payload, { type: 'body', metatype: CreateSettingDto }),
    ).rejects.toThrow();
  });

  it('persists trimmed { email, location } recipients in SettingsService.create', async () => {
    mockSettingRepo.findOne
      .mockResolvedValueOnce({ id: 'set-1', companyId: 'comp-1', userId: 'user-1', certificateConfig: {} })
      .mockResolvedValueOnce({
        id: 'set-1',
        companyId: 'comp-1',
        userId: 'user-1',
        juniorRecipients: [{ email: 'moorthi832002@gmail.com', location: '' }],
      });

    const saved = await service.create({
      userId: 'user-1',
      companyId: 'comp-1',
      juniorRecipients: [{ email: '  moorthi832002@gmail.com ', location: '' }],
    });

    expect(mockSettingRepo.update).toHaveBeenCalledWith(
      'set-1',
      expect.objectContaining({
        juniorRecipients: [{ email: 'moorthi832002@gmail.com', location: '' }],
      }),
    );
    expect(saved?.juniorRecipients).toEqual([{ email: 'moorthi832002@gmail.com', location: '' }]);
  });

  describe('certificate and ULR number settings', () => {
    const save = (certificateConfig: any) => service.create({ companyId: 'c', userId: 'u', certificateConfig } as any);
    beforeEach(() => mockSettingRepo.findOne.mockResolvedValue({ id: 's', certificateConfig: { certPrefix: 'A', certNextSeq: 827 } } as any));

    it('a settings page that was left open cannot move the counters', async () => {
      await save({ certPrefix: 'B', certNextSeq: 3, ulrNextSeq: 1, certLastResetPeriod: '2020' });
      expect(mockSettingRepo.update.mock.calls[0][1].certificateConfig).toEqual({ certPrefix: 'B', certNextSeq: 827 });
    });

    it('refuses a wrong NABL accreditation number', async () => {
      await expect(save({ ulrAccreditationNo: 'CC-12' })).rejects.toThrow(/accreditation number/);
      await save({ ulrAccreditationNo: 'CC-1234' });
      expect(mockSettingRepo.update.mock.calls[0][1].certificateConfig.ulrAccreditationNo).toBe('CC-1234');
    });
  });
});
