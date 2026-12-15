import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CrmContact } from '../../crm/entities/crm-contact.entity';
import { CrmFollowUp } from '../../crm/entities/crm-follow-up.entity';
import { VoiceCall } from '../entities/voice-call.entity';
import { VoiceCallTranscript } from '../entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from '../entities/voice-agent-settings.entity';
import { VoiceCampaign } from '../entities/voice-campaign.entity';
import { VoiceWebhookLog } from '../entities/voice-webhook-log.entity';
import { VoiceCallingService } from '../services/voice-calling.service';
import { VoiceCallingController } from '../voice-calling.controller';
import { ApiKeyRole } from '../../auth/entities/api-key.entity';
import { REQUIRED_ROLE_KEY } from '../../auth/decorators/auth.decorators';

describe('Voice Calling Phase C — Reports Accuracy, IST Timezone & Analytics', () => {
  let dataSource: DataSource;
  let voiceService: VoiceCallingService;

  const mockContactsService = {
    findOrCreateByPhone: jest.fn(),
    findById: jest.fn(),
    list: jest.fn().mockResolvedValue({ items: [] }),
    update: jest.fn(),
    isPhoneOptedOut: jest.fn().mockResolvedValue(false),
  };
  const mockFollowUpsService = {
    create: jest.fn(),
    list: jest.fn().mockResolvedValue({ items: [] }),
  };
  const mockPackagesService = {
    findAll: jest.fn().mockResolvedValue([]),
  };
  const mockAiEngine = {
    analyzeCompletedCall: jest.fn(),
  };

  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        CrmContact,
        CrmFollowUp,
        VoiceCall,
        VoiceCallTranscript,
        VoiceAgentSettings,
        VoiceCampaign,
        VoiceWebhookLog,
      ],
      synchronize: true,
    });
    await dataSource.initialize();

    await dataSource.getRepository(VoiceAgentSettings).save({
      id: 'settings-1',
      agentName: 'Global Priya',
      activeProvider: 'twilio',
    });

    voiceService = new VoiceCallingService(
      dataSource.getRepository(VoiceCall),
      dataSource.getRepository(VoiceCallTranscript),
      dataSource.getRepository(VoiceAgentSettings),
      dataSource.getRepository(VoiceCampaign),
      dataSource.getRepository(VoiceWebhookLog),
      {} as never,
      {} as never,
      {} as never,
      mockAiEngine as never,
      mockContactsService as never,
      mockFollowUpsService as never,
      mockPackagesService as never,
    );
  });

  afterEach(async () => {
    jest.clearAllMocks();
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  describe('Asia/Kolkata Date Boundaries & Validation', () => {
    it('handles IST midnight, UTC midnight, and month/year transitions accurately in SQLite', async () => {
      const qr = dataSource.createQueryRunner();
      // 2026-12-31 18:29:59.000Z => 2026-12-31 23:59:59 IST (belongs to 2026-12-31)
      await qr.query(
        `INSERT INTO "voice_calls" ("id", "phoneNumber", "direction", "status", "language", "durationSeconds", "createdAt")
         VALUES ('c-dec31-ist', '+911111111111', 'inbound', 'completed', 'gu', 60, '2026-12-31 18:29:59')`,
      );
      // 2026-12-31 18:30:00.000Z => 2027-01-01 00:00:00 IST (belongs to 2027-01-01!)
      await qr.query(
        `INSERT INTO "voice_calls" ("id", "phoneNumber", "direction", "status", "language", "durationSeconds", "createdAt")
         VALUES ('c-jan1-ist', '+912222222222', 'outbound', 'completed', 'hi', 90, '2026-12-31T18:30:00.000Z')`,
      );
      // 2027-01-01 18:30:00.000Z => 2027-01-02 00:00:00 IST (belongs to 2027-01-02)
      await qr.query(
        `INSERT INTO "voice_calls" ("id", "phoneNumber", "direction", "status", "language", "durationSeconds", "createdAt")
         VALUES ('c-jan2-ist', '+913333333333', 'outbound', 'failed', 'en', 0, '2027-01-01 18:30:00')`,
      );
      await qr.release();

      const decReport = await voiceService.getReportsSummary({
        range: 'custom',
        startDate: '2026-12-31',
        endDate: '2026-12-31',
      });
      expect(decReport.kpis.totalCalls).toBe(1);
      expect(decReport.dailyTrends).toEqual([
        { date: '2026-12-31', total: 1, inbound: 1, outbound: 0, answered: 1, missed: 0, failed: 0 },
      ]);

      const janReport = await voiceService.getReportsSummary({
        range: 'custom',
        startDate: '2027-01-01',
        endDate: '2027-01-02',
      });
      expect(janReport.kpis.totalCalls).toBe(2);
      expect(janReport.dailyTrends).toEqual([
        { date: '2027-01-01', total: 1, inbound: 0, outbound: 1, answered: 1, missed: 0, failed: 0 },
        { date: '2027-01-02', total: 1, inbound: 0, outbound: 1, answered: 0, missed: 0, failed: 1 },
      ]);
    });

    it('rejects invalid dates, reversed ranges, incomplete custom ranges, and >366 day ranges with HTTP 400', async () => {
      await expect(
        voiceService.getReportsSummary({ range: 'custom', startDate: '2026-02-30', endDate: '2026-03-01' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        voiceService.getReportsSummary({ range: 'custom', startDate: 'not-a-date', endDate: '2026-12-10' }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        voiceService.getReportsSummary({ range: 'custom', startDate: '2026-12-15', endDate: '2026-12-10' }),
      ).rejects.toThrow(BadRequestException);

      await expect(voiceService.getReportsSummary({ range: 'custom', startDate: '2026-12-10' })).rejects.toThrow(
        BadRequestException,
      );

      await expect(
        voiceService.getReportsSummary({ range: 'custom', startDate: '2025-01-01', endDate: '2026-12-31' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('uses native Date comparison when database type is postgres', async () => {
      const fakeQb = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      };
      const pgService = new VoiceCallingService(
        {
          manager: { connection: { options: { type: 'postgres' } } },
          createQueryBuilder: jest.fn().mockReturnValue(fakeQb),
        } as never,
        {} as never,
        dataSource.getRepository(VoiceAgentSettings),
        dataSource.getRepository(VoiceCampaign),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        mockAiEngine as never,
        mockContactsService as never,
        mockFollowUpsService as never,
        mockPackagesService as never,
      );

      await pgService.getReportsSummary({ range: 'custom', startDate: '2026-12-01', endDate: '2026-12-02' });
      expect(fakeQb.where).toHaveBeenCalledWith(
        'COALESCE(c."createdAt", c."startedAt") >= :start AND COALESCE(c."createdAt", c."startedAt") <= :end',
        {
          start: expect.any(Date) as Date,
          end: expect.any(Date) as Date,
        },
      );
    });
  });

  describe('Accurate Metrics, Outcomes, Agents, Campaigns & CSV Export', () => {
    it('computes accurate KPIs, real follow-ups, outcomes, multi-agent breakdown, daily trends, campaigns, and reconciled CSV', async () => {
      const followUpRepo = dataSource.getRepository(CrmFollowUp);
      await followUpRepo.save({
        id: 'fu-real-1',
        contactId: 'contact-1',
        scheduledAt: new Date('2026-12-11T10:00:00Z'),
        status: 'pending',
      });

      await dataSource.getRepository(VoiceCampaign).save({
        id: 'camp-dec',
        name: 'Goa, "Winter" Special\nBatch',
        objective: 'lead_qualification',
        status: 'running',
        targetContactIds: ['c1', 'c2', 'c3'],
        answeredCount: 40,
        qualifiedCount: 15,
        failedCount: 5,
        completedCount: 50,
      });

      const callRepo = dataSource.getRepository(VoiceCall);
      await callRepo.save([
        {
          id: 'call-1',
          phoneNumber: '+919800000001',
          direction: 'outbound',
          status: 'completed',
          language: 'gu',
          durationSeconds: 120,
          outcome: 'Interested – requirement identified',
          crmContactId: 'contact-1',
          assignedEmployeeId: 'agent-asha',
          campaignId: 'camp-dec',
          followUpId: 'fu-real-1',
          bookingId: 'bk-1',
          createdAt: new Date('2026-12-10T06:00:00Z'), // 11:30 IST on 2026-12-10
        },
        {
          id: 'call-2',
          phoneNumber: '+919800000001',
          direction: 'inbound',
          status: 'completed',
          language: 'hi',
          durationSeconds: 60,
          outcome: 'Interested – requirement identified',
          crmContactId: 'contact-1', // Same contact -> deduped in qualifiedLeads
          assignedEmployeeId: 'agent-raj',
          followUpId: 'fu-missing-orphan', // Does NOT exist in crm_follow_ups -> not counted
          createdAt: new Date('2026-12-10T09:00:00Z'),
        },
        {
          id: 'call-3',
          phoneNumber: '+919800000002',
          direction: 'outbound',
          status: 'no_answer',
          language: 'en',
          durationSeconds: 0,
          outcome: null,
          assignedEmployeeId: null,
          campaignId: 'camp-dec',
          createdAt: new Date('2026-12-12T05:00:00Z'),
        },
        {
          id: 'call-4',
          phoneNumber: '+919800000003',
          direction: 'outbound',
          status: 'initiated', // Not answered merely because record exists
          language: 'en',
          durationSeconds: 0,
          outcome: 'Not interested',
          assignedEmployeeId: null,
          createdAt: new Date('2026-12-12T07:00:00Z'),
        },
      ]);

      const report = await voiceService.getReportsSummary({
        range: 'custom',
        startDate: '2026-12-10',
        endDate: '2026-12-12',
      });

      // KPIs
      expect(report.kpis.totalCalls).toBe(4);
      expect(report.kpis.answeredCalls).toBe(2);
      expect(report.kpis.missedCalls).toBe(1);
      expect(report.kpis.completedCalls).toBe(2);
      expect(report.kpis.failedCalls).toBe(0);
      expect(report.kpis.totalTalkSeconds).toBe(180);
      expect(report.kpis.avgDurationSeconds).toBe(90);
      expect(report.kpis.qualifiedLeads).toBe(1); // Deduped by contact-1
      expect(report.kpis.confirmedBookings).toBe(1);
      expect(report.kpis.followUpsCreated).toBe(1); // Only fu-real-1 verified in crm_follow_ups
      expect(report.kpis.bookingConversionRate).toBe(100);

      // Outcomes preserve distinct labels + explicit Unknown
      expect(report.outcomeBreakdown).toEqual([
        { outcome: 'Interested – requirement identified', count: 2, percentage: 50 },
        { outcome: 'Not interested', count: 1, percentage: 25 },
        { outcome: 'Unknown / Not Recorded', count: 1, percentage: 25 },
      ]);
      const pctSum = report.outcomeBreakdown.reduce((s, o) => s + o.percentage, 0);
      expect(pctSum).toBeCloseTo(100, 1);

      // Multi-agent breakdown (not global settings.agentName) + separate Unassigned
      expect(report.agentBreakdown.map(a => ({ name: a.agentName, total: a.totalCalls }))).toEqual([
        { name: 'Unassigned', total: 2 },
        { name: 'agent-asha', total: 1 },
        { name: 'agent-raj', total: 1 },
      ]);

      // Daily trends include 0-filled 2026-12-11 and sum to totalCalls
      expect(report.dailyTrends).toHaveLength(3);
      expect(report.dailyTrends.map(d => ({ date: d.date, total: d.total }))).toEqual([
        { date: '2026-12-10', total: 2 },
        { date: '2026-12-11', total: 0 },
        { date: '2026-12-12', total: 2 },
      ]);
      expect(report.dailyTrends.reduce((s, d) => s + d.total, 0)).toBe(report.kpis.totalCalls);

      // Campaign period vs lifetime metrics
      expect(report.campaigns[0]).toMatchObject({
        id: 'camp-dec',
        periodCalls: 2,
        periodAnswered: 1,
        periodQualified: 1,
        periodFailed: 0,
        completedCount: 50,
        lifetimeTotalContacts: 3,
      });

      // CSV export matches metrics & escapes commas, quotes, and newlines
      const csv = await voiceService.exportReportsCsv({
        range: 'custom',
        startDate: '2026-12-10',
        endDate: '2026-12-12',
      });
      expect(csv).toContain('"Total Calls","4"');
      expect(csv).toContain('"Follow-ups Created","1"');
      expect(csv).toContain('"Interested – requirement identified","2","50"');
      expect(csv).toContain('"agent-asha","1","1","1","0","1","120"');
      expect(csv).toContain('"Goa, ""Winter"" Special\nBatch"');
    });

    it('enforces @RequireRole(ApiKeyRole.VIEWER) on both reports summary and export endpoints', () => {
      const summaryRole = Reflect.getMetadata(
        REQUIRED_ROLE_KEY,
        Object.getOwnPropertyDescriptor(VoiceCallingController.prototype, 'getReportsSummary')?.value as object,
      ) as ApiKeyRole | undefined;
      const exportRole = Reflect.getMetadata(
        REQUIRED_ROLE_KEY,
        Object.getOwnPropertyDescriptor(VoiceCallingController.prototype, 'exportReports')?.value as object,
      ) as ApiKeyRole | undefined;
      expect(summaryRole).toBe(ApiKeyRole.VIEWER);
      expect(exportRole).toBe(ApiKeyRole.VIEWER);
    });

    it('includes calls with NULL createdAt and valid startedAt in both Overview and Reports', async () => {
      const callRepo = dataSource.getRepository(VoiceCall);
      const started = new Date('2026-12-11T09:00:00.000Z');
      const saved = await callRepo.save(
        callRepo.create({
          provider: 'twilio',
          providerCallId: 'CA-NULL-CREATED-1',
          direction: 'outbound',
          status: 'completed',
          phoneNumber: '+919900011223',
          phoneE164: '+919900011223',
          language: 'gu',
          conversationStage: 'closing',
          durationSeconds: 45,
          startedAt: started,
          answeredAt: started,
          endedAt: new Date('2026-12-11T09:00:45.000Z'),
        }),
      );
      await dataSource.query('UPDATE voice_calls SET createdAt = NULL WHERE id = ?', [saved.id]);

      const report = await voiceService.getReportsSummary({
        range: 'custom',
        startDate: '2026-12-11',
        endDate: '2026-12-11',
      });
      expect(report.kpis.totalCalls).toBe(1);
      expect(report.kpis.completedCalls).toBe(1);

      const overview = await voiceService.getOverviewStats({
        range: 'custom',
        startDate: '2026-12-11',
        endDate: '2026-12-11',
      });
      expect(overview.totalCalls).toBe(1);
      expect(overview.completedCalls).toBe(1);
    });
  });
});
