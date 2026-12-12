import * as crypto from 'crypto';
import { VoiceAiEngineService } from '../services/voice-ai-engine.service';
import { isVoiceCallWithinWorkingHours, VoiceCallingService } from '../services/voice-calling.service';
import { BolnaVoiceProvider } from '../providers/bolna.provider';
import { TwilioVoiceProvider } from '../providers/twilio.provider';
import { PlivoVoiceProvider } from '../providers/plivo.provider';
import { VoiceCall } from '../entities/voice-call.entity';
import { VoiceCallingController } from '../voice-calling.controller';
import { ApiKeyRole } from '../../auth/entities/api-key.entity';
import { REQUIRED_ROLE_KEY } from '../../auth/decorators/auth.decorators';

function createMockRepo<T extends { id?: string }>(initial: T[] = []) {
  const store: T[] = [...initial];
  return {
    store,
    create: jest.fn((data: Partial<T>) => ({ id: `id-${store.length + 1}`, ...data }) as unknown as T),
    save: jest.fn(async (entity: T) => {
      const idx = store.findIndex((item) => item.id === entity.id);
      if (idx >= 0) store[idx] = entity;
      else store.push(entity);
      return entity;
    }),
    findOne: jest.fn(async ({ where }: { where: Partial<T> }) => {
      const keys = Object.keys(where || {}) as (keyof T)[];
      if (keys.length === 0) return store[0] || null;
      return store.find((item) => keys.every((k) => item[k] === where[k])) || null;
    }),
    find: jest.fn(async () => store),
  };
}

describe('VoiceCalling Module - Phase 5 Comprehensive Suite', () => {
  it('evaluates inside, before, and after working hours in the configured timezone', () => {
    const settings = {
      workingHoursStart: '09:00',
      workingHoursEnd: '21:00',
      timezone: 'Asia/Kolkata',
    };

    expect(isVoiceCallWithinWorkingHours(settings, new Date('2026-12-12T04:30:00Z'))).toBe(true);
    expect(isVoiceCallWithinWorkingHours(settings, new Date('2026-12-12T03:29:00Z'))).toBe(false);
    expect(isVoiceCallWithinWorkingHours(settings, new Date('2026-12-12T15:31:00Z'))).toBe(false);
  });

  it('fails closed for missing, invalid, or equal working-hours configuration', () => {
    expect(isVoiceCallWithinWorkingHours({
      workingHoursStart: '09:00',
      workingHoursEnd: '21:00',
      timezone: '',
    }, new Date('2026-12-12T10:00:00Z'))).toBe(false);
    expect(isVoiceCallWithinWorkingHours({
      workingHoursStart: '09:00',
      workingHoursEnd: '21:00',
      timezone: 'Mars/Olympus',
    }, new Date('2026-12-12T10:00:00Z'))).toBe(false);
    expect(isVoiceCallWithinWorkingHours({
      workingHoursStart: '25:00',
      workingHoursEnd: '21:00',
      timezone: 'Asia/Kolkata',
    }, new Date('2026-12-12T10:00:00Z'))).toBe(false);
    expect(isVoiceCallWithinWorkingHours({
      workingHoursStart: '09:00',
      workingHoursEnd: '09:00',
      timezone: 'Asia/Kolkata',
    }, new Date('2026-12-12T10:00:00Z'))).toBe(false);
  });

  it('restricts outbound and settings mutations to authorized API-key roles', () => {
    expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, VoiceCallingController.prototype.initiateOutbound))
      .toBe(ApiKeyRole.OPERATOR);
    expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, VoiceCallingController.prototype.updateSettings))
      .toBe(ApiKeyRole.ADMIN);
  });
  const mockPackagesService = {
    list: jest.fn().mockResolvedValue({
      items: [
        {
          id: 'pkg-dubai-1',
          packageCode: 'DXB-001',
          name: 'Dubai Splendor 5D/4N',
          destination: 'Dubai',
          duration: '4 Nights / 5 Days',
          pricePerPerson: 45000,
          startingPrice: 45000,
          currency: 'INR',
          hotelCategory: '4 Star',
          description: 'Burj Khalifa, Desert Safari, Marina Cruise',
        },
      ],
      total: 1,
    }),
    findById: jest.fn().mockResolvedValue({
      id: 'pkg-dubai-1',
      packageCode: 'DXB-001',
      name: 'Dubai Splendor 5D/4N',
      destination: 'Dubai',
      duration: '4 Nights / 5 Days',
      pricePerPerson: 45000,
      currency: 'INR',
      hotelCategory: '4 Star',
      description: 'Burj Khalifa, Desert Safari, Marina Cruise',
    }),
  };

  const aiEngine = new VoiceAiEngineService(mockPackagesService as never);

  it('detects English, Hindi, Gujarati, Arabic, and mixed languages', () => {
    expect(aiEngine.detectLanguage('Show me Dubai packages')).toBe('en');
    expect(aiEngine.detectLanguage('नमस्ते मुझे दुबई जाना है')).toBe('hi');
    expect(aiEngine.detectLanguage('નમસ્તે મારે દુબઈ જવું છે')).toBe('gu');
    expect(aiEngine.detectLanguage('مرحبا أريد رحلة إلى دبي')).toBe('ar');
    expect(aiEngine.detectLanguage('Kem cho bhai, Dubai package ketla nu chhe?')).toBe('gu-en');
    expect(aiEngine.detectLanguage('Namaste, Dubai package kitne ka hai?')).toBe('hi-en');
  });

  it('extracts travel requirements from natural speech', () => {
    const reqs = aiEngine.extractRequirementsFromText(
      'We are 4 adults looking for a Dubai family trip for 5 days under 50k',
    );
    expect(reqs.destination).toBe('Dubai');
    expect(reqs.adults).toBe(4);
    expect(reqs.days).toBe(5);
    expect(reqs.budget).toBe(50000);
    expect(reqs.tripType).toBe('Family Packages');
  });

  it('detects human handover triggers', () => {
    expect(aiEngine.detectHandoverTrigger('Please transfer me to a human agent').trigger).toBe(true);
    expect(aiEngine.detectHandoverTrigger('I want a special discount').trigger).toBe(true);
    expect(aiEngine.detectHandoverTrigger('Tell me about Dubai').trigger).toBe(false);
  });

  it('grounds package recommendations in TravelPackagesService', async () => {
    const call = {
      id: 'call-1',
      language: 'en',
      conversationStage: 'greeting',
      extractedRequirements: {},
    } as VoiceCall;

    const turn = await aiEngine.processTurn({
      call,
      utterance: 'Show me Dubai packages for 5 days for 2 adults under 50k',
      history: [],
      contact: null,
    });

    expect(mockPackagesService.list).toHaveBeenCalled();
    expect(turn.recommendedPackages).toHaveLength(1);
    expect(turn.replyText).toContain('Dubai Splendor 5D/4N');
    expect(turn.replyText).toContain('45000');
  });

  it('verifies Bolna, Twilio, and Plivo webhook signatures', () => {
    process.env.BOLNA_WEBHOOK_SECRET = 'bolna-secret';
    const bolna = new BolnaVoiceProvider();
    const raw = JSON.stringify({ event: 'call.started' });
    const sig = crypto.createHmac('sha256', 'bolna-secret').update(raw).digest('hex');
    expect(bolna.verifyWebhookSignature({ 'x-bolna-signature': sig }, raw)).toBe(true);
    expect(bolna.verifyWebhookSignature({ 'x-bolna-signature': 'bad-sig' }, raw)).toBe(false);

    const twilio = new TwilioVoiceProvider();
    expect(twilio.isConfigured()).toBe(false);

    const plivo = new PlivoVoiceProvider();
    expect(plivo.isConfigured()).toBe(false);
  });

  it('enforces DND/opt-out and business-hours restrictions on outbound calls', async () => {
    const callRepo = createMockRepo<VoiceCall>();
    const transcriptRepo = createMockRepo();
    const settingsRepo = createMockRepo([
      {
        id: 'set-1',
        provider: 'bolna',
        workingHoursStart: '09:00',
        workingHoursEnd: '21:00',
        timezone: 'Asia/Kolkata',
        greetingMessage: 'Namaste!',
      },
    ]);
    const campaignRepo = createMockRepo();
    const webhookLogRepo = createMockRepo();

    const mockContactsService = {
      list: jest.fn().mockResolvedValue({
        items: [{ id: 'c-dnd', name: 'DND User', whatsappNumber: '919876543210', tags: ['dnd'] }],
        total: 1,
      }),
      findById: jest.fn().mockResolvedValue({
        id: 'c-dnd',
        name: 'DND User',
        whatsappNumber: '919876543210',
        tags: ['dnd'],
      }),
      update: jest.fn(),
      create: jest.fn(),
    };
    const mockFollowUpsService = { create: jest.fn() };
    const mockWhatsappService = { sendCloudTextMessage: jest.fn() };

    const service = new VoiceCallingService(
      callRepo as never,
      transcriptRepo as never,
      settingsRepo as never,
      campaignRepo as never,
      webhookLogRepo as never,
      new BolnaVoiceProvider(),
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      mockContactsService as never,
      mockFollowUpsService as never,
      mockPackagesService as never,
      mockWhatsappService as never,
    );

    await expect(
      service.initiateOutboundCall({
        phoneNumber: '+919876543210',
        crmContactId: 'c-dnd',
      }),
    ).rejects.toThrow('Customer has opted out / DND enabled');
  });

  it('rejects an opted-out contact', async () => {
    const callRepo = createMockRepo<VoiceCall>();
    const settingsRepo = createMockRepo([
      {
        id: 'set-1',
        provider: 'bolna',
        workingHoursStart: '00:00',
        workingHoursEnd: '23:59',
        timezone: 'UTC',
      },
    ]);
    const contactsService = {
      findById: jest.fn().mockResolvedValue({
        id: 'c-opt-out',
        name: 'Opted Out',
        whatsappNumber: '919876543210',
        tags: ['opt_out'],
      }),
      list: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    };
    const service = new VoiceCallingService(
      callRepo as never,
      createMockRepo() as never,
      settingsRepo as never,
      createMockRepo() as never,
      createMockRepo() as never,
      new BolnaVoiceProvider(),
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      contactsService as never,
      { create: jest.fn() } as never,
      mockPackagesService as never,
      { sendCloudTextMessage: jest.fn() } as never,
    );

    await expect(
      service.initiateOutboundCall({
        phoneNumber: '+919876543210',
        crmContactId: 'c-opt-out',
      }),
    ).rejects.toThrow('Customer has opted out / DND enabled');
  });

  it('does not allow an outbound call to bypass working-hours restrictions', async () => {
    const callRepo = createMockRepo<VoiceCall>();
    const transcriptRepo = createMockRepo();
    const settingsRepo = createMockRepo([
      {
        id: 'set-1',
        provider: 'bolna',
        workingHoursStart: '00:00',
        workingHoursEnd: '00:01',
        timezone: 'Asia/Kolkata',
      },
    ]);
    const campaignRepo = createMockRepo();
    const webhookLogRepo = createMockRepo();

    const service = new VoiceCallingService(
      callRepo as never,
      transcriptRepo as never,
      settingsRepo as never,
      campaignRepo as never,
      webhookLogRepo as never,
      new BolnaVoiceProvider(),
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      {
        findById: jest.fn(),
        list: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      } as never,
      { create: jest.fn() } as never,
      mockPackagesService as never,
      { sendCloudTextMessage: jest.fn() } as never,
    );

    await expect(
      service.initiateOutboundCall({
        phoneNumber: '+919876543210',
      }),
    ).rejects.toThrow('Outbound calls are restricted outside business hours');
  });

  it('prevents repeated outbound requests while an active call exists', async () => {
    const callRepo = createMockRepo<VoiceCall>([
      {
        id: 'active-call',
        provider: 'bolna',
        direction: 'outbound',
        status: 'ringing',
        phoneNumber: '+919876543210',
        phoneE164: '+919876543210',
        language: 'en',
        conversationStage: 'greeting',
      } as VoiceCall,
    ]);
    const settingsRepo = createMockRepo([
      {
        id: 'set-1',
        provider: 'bolna',
        workingHoursStart: '00:00',
        workingHoursEnd: '23:59',
        timezone: 'UTC',
      },
    ]);
    const service = new VoiceCallingService(
      callRepo as never,
      createMockRepo() as never,
      settingsRepo as never,
      createMockRepo() as never,
      createMockRepo() as never,
      new BolnaVoiceProvider(),
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      { findById: jest.fn(), list: jest.fn(), update: jest.fn(), create: jest.fn() } as never,
      { create: jest.fn() } as never,
      mockPackagesService as never,
      { sendCloudTextMessage: jest.fn() } as never,
    );

    await expect(
      service.initiateOutboundCall({ phoneNumber: '+919876543210' }),
    ).rejects.toThrow('An active outbound call already exists');
  });

  it('handles inbound call, CRM sync, WhatsApp share (with dedup), and webhook idempotency', async () => {
    const callRepo = createMockRepo<VoiceCall>();
    const transcriptRepo = createMockRepo();
    const settingsRepo = createMockRepo([
      { id: 'set-1', provider: 'bolna', greetingMessage: 'Namaste! AI Assistant here.' },
    ]);
    const campaignRepo = createMockRepo();
    const webhookLogRepo = createMockRepo();

    const mockContactsService = {
      list: jest.fn().mockResolvedValue({
        items: [
          {
            id: 'c-1',
            name: 'Rohan Patel',
            whatsappNumber: '919876543210',
            leadStatus: 'new',
            destination: null,
            budget: null,
          },
        ],
        total: 1,
      }),
      findById: jest.fn().mockResolvedValue({
        id: 'c-1',
        name: 'Rohan Patel',
        whatsappNumber: '919876543210',
        leadStatus: 'new',
      }),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn(),
    };
    const mockFollowUpsService = { create: jest.fn().mockResolvedValue({ id: 'fu-1' }) };
    const mockWhatsappService = { sendCloudTextMessage: jest.fn().mockResolvedValue({ ok: true }) };

    const service = new VoiceCallingService(
      callRepo as never,
      transcriptRepo as never,
      settingsRepo as never,
      campaignRepo as never,
      webhookLogRepo as never,
      new BolnaVoiceProvider(),
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      mockContactsService as never,
      mockFollowUpsService as never,
      mockPackagesService as never,
      mockWhatsappService as never,
    );

    // 1. Webhook idempotency
    expect(await service.recordWebhookIdempotency('bolna', 'evt-1', 'call.started', '{}')).toBe(true);
    expect(await service.recordWebhookIdempotency('bolna', 'evt-1', 'call.started', '{}')).toBe(false);

    // 2. Inbound call + CRM match
    const call = await service.handleInboundCall({
      provider: 'bolna',
      providerCallId: 'bolna-123',
      fromPhone: '+919876543210',
      recordingConsent: true,
    });
    expect(call.crmContactId).toBe('c-1');
    expect(call.customerName).toBe('Rohan Patel');

    // 3. Utterance processing
    const { turn } = await service.processCustomerUtterance(call.id, 'Show me Dubai packages under 50k');
    expect(turn.recommendedPackages[0].name).toBe('Dubai Splendor 5D/4N');

    // 4. WhatsApp share + duplicate prevention
    const share1 = await service.sharePackageOnWhatsApp(call.id, 'pkg-dubai-1');
    expect(share1.sent).toBe(true);
    expect(mockWhatsappService.sendCloudTextMessage).toHaveBeenCalledTimes(1);

    const share2 = await service.sharePackageOnWhatsApp(call.id, 'pkg-dubai-1');
    expect(share2.sent).toBe(false);

    // 5. Complete call + CRM sync
    const completed = await service.completeCall(call.id, { durationSeconds: 125 });
    expect(completed.status).toBe('completed');
    expect(completed.summary).toBeTruthy();
    expect(mockContactsService.update).toHaveBeenCalledWith(
      'c-1',
      expect.objectContaining({ destination: 'Dubai', budget: 50000, leadStatus: 'qualified' }),
    );
  });

  it('neutralizes spreadsheet formulas in call history CSV exports', async () => {
    const service = new VoiceCallingService(
      createMockRepo<VoiceCall>() as never,
      createMockRepo() as never,
      createMockRepo() as never,
      createMockRepo() as never,
      createMockRepo() as never,
      new BolnaVoiceProvider(),
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      { list: jest.fn(), findById: jest.fn(), update: jest.fn(), create: jest.fn() } as never,
      { create: jest.fn() } as never,
      mockPackagesService as never,
    );
    jest.spyOn(service, 'listCalls').mockResolvedValue({
      items: [
        {
          id: 'call-formula',
          customerName: '=HYPERLINK("https://example.test")',
          phoneNumber: '@SUM(1+1)',
          direction: 'inbound',
          status: 'completed',
          language: 'en',
          durationSeconds: 1,
          conversationStage: 'greeting',
          outcome: '',
          createdAt: new Date('2026-12-12T10:00:00Z'),
        } as VoiceCall,
      ],
      total: 1,
    });

    const csv = await service.exportCallsCsv({});

    expect(csv).toContain('"\'=HYPERLINK(""https://example.test"")"');
    expect(csv).toContain('"\'@SUM(1+1)"');
    expect(csv).not.toContain('"=HYPERLINK');
    expect(csv).not.toContain('"@SUM');
  });

  it('returns an explicit failed result when the provider rejects an outbound call', async () => {
    const callRepo = createMockRepo<VoiceCall>();
    const settingsRepo = createMockRepo([
      { id: 'set-1', provider: 'bolna', workingHoursStart: '00:00', workingHoursEnd: '23:59', timezone: 'UTC' },
    ]);
    const provider = new BolnaVoiceProvider();
    jest.spyOn(provider, 'isConfigured').mockReturnValue(true);
    jest.spyOn(provider, 'initiateOutboundCall').mockResolvedValue({
      providerCallId: '',
      status: 'failed',
      raw: 'Recipient phone number is not valid',
    });
    const service = new VoiceCallingService(
      callRepo as never,
      createMockRepo() as never,
      settingsRepo as never,
      createMockRepo() as never,
      createMockRepo() as never,
      provider,
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      { findById: jest.fn(), list: jest.fn().mockResolvedValue({ items: [] }), update: jest.fn(), create: jest.fn() } as never,
      { create: jest.fn() } as never,
      mockPackagesService as never,
      { sendCloudTextMessage: jest.fn() } as never,
    );

    const result = await service.initiateOutboundCall({ phoneNumber: '+919876543210' });

    expect(result).toMatchObject({ ok: false, initiated: false, status: 'failed' });
    expect(result.error).toBeTruthy();
  });

  it('rejects an invalid phone number before creating a call record', async () => {
    const callRepo = createMockRepo<VoiceCall>();
    const settingsRepo = createMockRepo([
      { id: 'set-1', provider: 'bolna', workingHoursStart: '00:00', workingHoursEnd: '23:59', timezone: 'UTC' },
    ]);
    const service = new VoiceCallingService(
      callRepo as never,
      createMockRepo() as never,
      settingsRepo as never,
      createMockRepo() as never,
      createMockRepo() as never,
      new BolnaVoiceProvider(),
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      { findById: jest.fn(), list: jest.fn(), update: jest.fn(), create: jest.fn() } as never,
      { create: jest.fn() } as never,
      mockPackagesService as never,
      { sendCloudTextMessage: jest.fn() } as never,
    );

    await expect(service.initiateOutboundCall({ phoneNumber: '123' })).rejects.toThrow('valid phone number');
    expect(callRepo.store).toHaveLength(0);
  });

  it('rejects campaigns with a blank name and invalid retry limits', async () => {
    const campaignRepo = createMockRepo();
    const service = new VoiceCallingService(
      createMockRepo<VoiceCall>() as never,
      createMockRepo() as never,
      createMockRepo() as never,
      campaignRepo as never,
      createMockRepo() as never,
      new BolnaVoiceProvider(),
      new TwilioVoiceProvider(),
      new PlivoVoiceProvider(),
      aiEngine,
      { findById: jest.fn(), list: jest.fn(), update: jest.fn(), create: jest.fn() } as never,
      { create: jest.fn() } as never,
      mockPackagesService as never,
      { sendCloudTextMessage: jest.fn() } as never,
    );

    await expect(service.createCampaign({ name: '   ' })).rejects.toThrow('Campaign name is required');
    await expect(service.createCampaign({ name: 'Test', maxRetries: 99 })).rejects.toThrow('Max retries');
  });

  it('reports Gemini provider errors without returning success', async () => {
    process.env.GEMINI_API_KEY = 'AIzaTest';
    const gemini = {
      generateResponse: jest.fn().mockRejectedValue(new Error('Gemini API error [404] on v1beta/models/gemini-2.5-flash')),
    };
    const controller = new VoiceCallingController({} as never, gemini as never);

    const result = await controller.testGemini({ message: 'Dubai package', language: 'en' });

    expect(result).toMatchObject({ ok: false });
    expect(result.error).toContain('Gemini API error');
  });

  it('handles Priya (Jarvis Technolabs BDE) opening, requirement discovery, founder request, busy callback/WhatsApp, and Gujarati responses', async () => {
    const bdeSettings = {
      id: 'set-bde',
      agentName: 'Priya - Jarvis Technolabs BDE',
      extraConfig: { personaMode: 'jarvis_bde' },
    } as never;

    const baseCall = {
      id: 'call-bde-1',
      language: 'en',
      conversationStage: 'greeting',
      extractedRequirements: {},
    } as VoiceCall;

    // 1. Permission granted -> Intro + discovery
    const t1 = await aiEngine.processTurn({
      call: baseCall,
      utterance: 'Yes, you can talk right now.',
      history: [],
      settings: bdeSettings,
    });
    expect(t1.replyText).toContain('Jarvis Technolabs');
    expect(t1.replyText).toContain('nine years');

    // 2. Technology requirement -> New vs existing
    const history1 = [{ speaker: 'ai', text: t1.replyText }] as never;
    const t2 = await aiEngine.processTurn({
      call: { ...baseCall, conversationStage: t1.nextStage, extractedRequirements: t1.extractedRequirements },
      utterance: 'We are looking for AI development and automation.',
      history: history1,
      settings: bdeSettings,
    });
    expect(t2.extractedRequirements.technologyRequirement).toBe('AI & Automation');
    expect(t2.replyText).toContain('build something new');
    expect(t2.outcome).toBe('Interested – requirement identified');

    // 3. Founder request -> politely gather topic instead of abrupt disconnect
    const t3 = await aiEngine.processTurn({
      call: baseCall,
      utterance: 'I want to speak with the founder.',
      history: [],
      settings: bdeSettings,
    });
    expect(t3.shouldTransferToHuman).toBe(false);
    expect(t3.outcome).toBe('Founder / Director discussion requested');
    expect(t3.replyText.toLowerCase()).toContain('topic');

    // 4. Busy customer -> callback -> WhatsApp
    const t4Busy = await aiEngine.processTurn({
      call: baseCall,
      utterance: 'I am busy right now, no time.',
      history: [],
      settings: bdeSettings,
    });
    expect(t4Busy.outcome).toBe('Busy – follow-up needed');
    expect(t4Busy.replyText.toLowerCase()).toContain('tomorrow');

    const t4Wa = await aiEngine.processTurn({
      call: { ...baseCall, extractedRequirements: t4Busy.extractedRequirements },
      utterance: 'I will share details on WhatsApp.',
      history: history1,
      settings: bdeSettings,
    });
    expect(t4Wa.outcome).toBe('WhatsApp follow-up requested');
    expect(t4Wa.offerWhatsAppShare).toBe(true);

    // 5. Gujarati requirement turn
    const tGu = await aiEngine.processTurn({
      call: baseCall,
      utterance: 'અમારે AI અને automation માટે વાત કરવી છે',
      history: history1,
      settings: bdeSettings,
    });
    expect(tGu.detectedLanguage).toBe('gu-en');
    expect(tGu.replyText).toContain('existing system improve');
  });
});
