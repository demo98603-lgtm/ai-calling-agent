import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { CrmContact } from '../../crm/entities/crm-contact.entity';
import { CrmFollowUp } from '../../crm/entities/crm-follow-up.entity';
import { CrmTag } from '../../crm/entities/crm-tag.entity';
import { CrmContactTag } from '../../crm/entities/crm-contact-tag.entity';
import { VoiceCall } from '../entities/voice-call.entity';
import { VoiceCallTranscript } from '../entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from '../entities/voice-agent-settings.entity';
import { VoiceCampaign } from '../entities/voice-campaign.entity';
import { VoiceWebhookLog } from '../entities/voice-webhook-log.entity';
import { VoiceCallTag } from '../entities/voice-call-tag.entity';
import { VoiceCampaignTag } from '../entities/voice-campaign-tag.entity';
import { VoiceTagsService } from '../services/voice-tags.service';
import { VoiceAiEngineService } from '../services/voice-ai-engine.service';
import { VoiceCallingService } from '../services/voice-calling.service';
import { VoiceCallingController } from '../voice-calling.controller';

describe('Voice Calling Phase E — Production Hardening (E1, E3, E4, E5)', () => {
  let dataSource: DataSource;
  let tagsService: VoiceTagsService;
  let voiceService: VoiceCallingService;
  let controller: VoiceCallingController;

  const mockContactsService = {
    findOrCreateByPhone: jest.fn(),
    findById: jest.fn(async (id: string) => dataSource.getRepository(CrmContact).findOne({ where: { id } })),
    list: jest.fn(async () => ({ items: await dataSource.getRepository(CrmContact).find() })),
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
        CrmTag,
        CrmContactTag,
        VoiceCall,
        VoiceCallTranscript,
        VoiceAgentSettings,
        VoiceCampaign,
        VoiceWebhookLog,
        VoiceCallTag,
        VoiceCampaignTag,
      ],
      synchronize: true,
    });
    await dataSource.initialize();

    await dataSource.getRepository(VoiceAgentSettings).save({
      id: 'settings-1',
      agentName: 'Priya',
      activeProvider: 'twilio',
    });

    tagsService = new VoiceTagsService(
      dataSource.getRepository(CrmTag),
      dataSource.getRepository(CrmContactTag),
      dataSource.getRepository(VoiceCallTag),
      dataSource.getRepository(VoiceCampaignTag),
      dataSource.getRepository(CrmContact),
      dataSource.getRepository(VoiceCall),
      dataSource.getRepository(VoiceCampaign),
    );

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
      undefined,
      undefined,
      tagsService,
    );

    controller = new VoiceCallingController(
      voiceService,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      tagsService,
    );
  });

  afterEach(async () => {
    jest.clearAllMocks();
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  describe('E1 — Archived Campaign Calls Exclusion', () => {
    it('excludes archived calls from campaign details by default and includes them when includeArchived=true', async () => {
      await dataSource.getRepository(VoiceCampaign).save({
        id: 'camp-e1',
        name: 'Kerala Promo',
        status: 'running',
        completedCount: 10,
      });
      await dataSource.getRepository(VoiceCall).save([
        {
          id: 'c-active',
          phoneNumber: '+919800000001',
          campaignId: 'camp-e1',
          status: 'completed',
          archivedAt: null,
          createdAt: new Date(),
        },
        {
          id: 'c-archived',
          phoneNumber: '+919800000002',
          campaignId: 'camp-e1',
          status: 'completed',
          archivedAt: new Date(),
          createdAt: new Date(),
        },
      ]);

      const defaultDetails = await voiceService.getCampaignDetails('camp-e1');
      expect(defaultDetails.calls.map(c => c.id)).toEqual(['c-active']);
      expect(defaultDetails.campaign.completedCount).toBe(10);

      const withArchived = await voiceService.getCampaignDetails('camp-e1', { includeArchived: true });
      expect(withArchived.calls.map(c => c.id).sort()).toEqual(['c-active', 'c-archived']);
    });
  });

  describe('E3 — Overview DB Aggregates & Pre-Limit SQL Tag Filtering', () => {
    it('computes DB-side aggregates and applies tag filters in SQL before take(10) even past 25 newer calls', async () => {
      const vipTag = await tagsService.createTag({ name: 'VIP' });
      const now = Date.now();
      const rows: Partial<VoiceCall>[] = [];
      for (let i = 0; i < 30; i++) {
        rows.push({
          id: `call-${String(i).padStart(2, '0')}`,
          phoneNumber: `+9198000001${String(i).padStart(2, '0')}`,
          direction: i % 2 === 0 ? 'outbound' : 'inbound',
          status: 'completed',
          language: 'gu',
          durationSeconds: 60,
          createdAt: new Date(now - (30 - i) * 60_000),
        });
      }
      // Also insert an archived call that must be excluded from Overview KPIs
      rows.push({
        id: 'call-archived-ignored',
        phoneNumber: '+919899999999',
        direction: 'outbound',
        status: 'completed',
        language: 'gu',
        durationSeconds: 120,
        archivedAt: new Date(now),
        createdAt: new Date(now),
      });
      await dataSource.getRepository(VoiceCall).save(rows);

      // Tag the OLDEST call (#00), which is beyond the newest 25 calls!
      await tagsService.addCallTag('call-00', { tagId: vipTag.id });

      const overview = await voiceService.getOverviewStats({ range: '7d', tagIds: [vipTag.id], tagMatch: 'any' });
      expect(overview.totalCalls).toBe(30); // Excluded archived call, counted all 30 active calls
      expect(overview.completedCalls).toBe(30);
      expect(overview.avgDurationSeconds).toBe(60);
      // SQL EXISTS filtered BEFORE take(10), so call-00 is found!
      expect(overview.recentCalls.map((c: { id: string }) => c.id)).toEqual(['call-00']);
    });
  });

  describe('E4 & E5 — Pagination Clamping & Filter SQL Injection Safety', () => {
    it('clamps oversized/invalid take and skip parameters and paginates deterministically without gaps', async () => {
      const base = new Date('2026-12-10T10:00:00Z').getTime();
      await dataSource.getRepository(VoiceCall).save([
        { id: 'p-1', phoneNumber: '1', status: 'completed', createdAt: new Date(base + 1000) },
        { id: 'p-2', phoneNumber: '2', status: 'completed', createdAt: new Date(base + 2000) },
        { id: 'p-3', phoneNumber: '3', status: 'completed', createdAt: new Date(base + 3000) },
        { id: 'p-4', phoneNumber: '4', status: 'completed', createdAt: new Date(base + 4000) },
      ]);

      const spy = jest.spyOn(voiceService, 'listCalls');
      await controller.listCalls(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        '9999',
        '-50',
      );
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ take: 200, skip: 0 }));

      await controller.listCalls(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        'not-a-number',
        'abc',
      );
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ take: 50, skip: 0 }));

      const page1 = await voiceService.listCalls({ take: 2, skip: 0 });
      const page2 = await voiceService.listCalls({ take: 2, skip: 2 });
      expect(page1.items.map(c => c.id)).toEqual(['p-4', 'p-3']);
      expect(page2.items.map(c => c.id)).toEqual(['p-2', 'p-1']);
    });

    it('neutralizes SQL-injection-like search and tagIds inputs safely', async () => {
      await dataSource.getRepository(VoiceCall).save({
        id: 'safe-1',
        phoneNumber: '+919800001111',
        status: 'completed',
      });

      const res = await voiceService.listCalls({
        search: "'; DROP TABLE voice_calls; --",
        tagIds: "bad'; DROP TABLE crm_tags; --",
      });
      expect(res.items).toEqual([]);
      expect(await dataSource.getRepository(VoiceCall).count()).toBe(1);
    });
  });

  describe('AI Engine Raw JSON Leak & Language Guard', () => {
    it('extracts replyText safely from fenced/truncated JSON and never leaks raw JSON to transcript/TTS', () => {
      const engine = new VoiceAiEngineService(mockPackagesService as never);
      const parse = (engine as unknown as {
        parseStructuredGeminiPayload: (
          raw: string,
          amb: { uncertainEntities: unknown[]; needsClarification: boolean },
        ) => { replyText: string };
      }).parseStructuredGeminiPayload.bind(engine);

      const fenced = '```json { "replyText": "Aap kahan jaana chahte hain?", "confirmedUpdates": { "destination": null } } ```';
      expect(parse(fenced, { uncertainEntities: [], needsClarification: false }).replyText).toBe(
        'Aap kahan jaana chahte hain?',
      );

      const truncated = '```json\n{\n  "replyText": "Koi baat nahi, aapka budget kya hai?",\n  "confirmedUpdates": {';
      expect(parse(truncated, { uncertainEntities: [], needsClarification: false }).replyText).toBe(
        'Koi baat nahi, aapka budget kya hai?',
      );

      const noReplyText = '```json { "confirmedUpdates": {} } ```';
      expect(parse(noReplyText, { uncertainEntities: [], needsClarification: false }).replyText).toBe('');

      const fixBudget = (engine as unknown as {
        fixMismatchedBudgetInReply: (reply: string, reqs: Record<string, unknown>) => string;
      }).fixMismatchedBudgetInReply.bind(engine);
      expect(fixBudget('₹3,000,000 budget note kar liya hai.', { budget: 300000 })).toBe(
        '₹3,00,000 budget note kar liya hai.',
      );
      expect(fixBudget('₹3 lakh budget confirm hai.', { budget: 300000 })).toBe('₹3 lakh budget confirm hai.');
    });
  });
});
