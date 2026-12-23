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

    jest.useFakeTimers({ advanceTimers: false });
    jest.setSystemTime(new Date('2026-12-12T06:00:00Z')); // 11:30 AM Asia/Kolkata
    try {
      await expect(
        service.initiateOutboundCall({
          phoneNumber: '+919876543210',
          crmContactId: 'c-dnd',
        }),
      ).rejects.toThrow('Customer has opted out / DND enabled');
    } finally {
      jest.useRealTimers();
    }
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

  it('enforces single Sarvam bulbul:v3 voice, zero Polly fallback, dedup, StatusCallback, and latency logging in Twilio webhook', async () => {
    const prevKey = process.env.SARVAM_API_KEY;
    const prevBase = process.env.PUBLIC_BASE_URL;
    const prevTwilio = process.env.TWILIO_AUTH_TOKEN;
    process.env.SARVAM_API_KEY = 'sarvam-test-key';
    process.env.PUBLIC_BASE_URL = 'https://example.test';
    process.env.TWILIO_AUTH_TOKEN = 'twilio-test-token';

    const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ');
    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ audios: [wavBytes.toString('base64')] }),
    });
    global.fetch = fetchMock as never;

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const mockService = {
        getProvider: jest.fn(() => ({ verifyWebhookSignature: () => true })),
        getOrCreateSettings: jest.fn().mockResolvedValue({
          agentName: 'Priya - Jarvis Technolabs BDE',
          speakingSpeed: 1.0,
          greetingMessage: 'Hi, I am Priya calling on behalf of Jarvis Technolabs. Is this the right time to talk?',
          extraConfig: { personaMode: 'jarvis_bde', sarvamSpeaker: 'priya' },
        }),
        handleInboundCall: jest.fn().mockResolvedValue({ id: 'call-tw-1' }),
        processCustomerUtterance: jest.fn().mockResolvedValue({
          call: { id: 'call-tw-1' },
          turnNumber: 1,
          turn: {
            replyText: 'Sure. Are you planning to build something new or improve an existing system?',
            detectedLanguage: 'en',
            geminiMs: 12,
          },
        }),
        handleTwilioTerminalCallback: jest.fn().mockResolvedValue({ id: 'call-tw-1', status: 'completed' }),
      };

      const controller = new VoiceCallingController(mockService as never, {} as never);
      const sendRes = () => {
        const out: { statusCode?: number; body?: string; contentType?: string } = {};
        const res = {
          status(code: number) {
            out.statusCode = code;
            return res;
          },
          type(t: string) {
            out.contentType = t;
            return res;
          },
          send(b: string) {
            out.body = b;
            return out;
          },
          setHeader: jest.fn(),
        };
        return { res, out };
      };

      // Turn 0: initial greeting uses Sarvam bulbul:v3 and zero Polly
      const r0 = sendRes();
      await controller.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': 'sig' },
        { CallSid: 'CA-1', CallStatus: 'in-progress', SpeechResult: '' },
        { query: {} } as never,
        r0.res as never,
      );
      expect(r0.out.body).toContain('<Play>https://example.test/api/voice/tts/');
      expect(r0.out.body).not.toContain('Polly.');
      expect(r0.out.body).toContain('speechTimeout="auto"');

      // Turn 1: Sarvam TTS uses priya + bulbul:v3 + 8000 Hz
      const r1 = sendRes();
      await controller.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': 'sig' },
        { CallSid: 'CA-1', CallStatus: 'in-progress', SpeechResult: 'AI development', From: '+919876543210' },
        { query: {} } as never,
        r1.res as never,
      );
      expect(r1.out.body).toContain('<Play>https://example.test/api/voice/tts/');
      expect(r1.out.body).not.toContain('<Say');

      const sarvamCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes('sarvam.ai'));
      for (const callArgs of sarvamCalls) {
        const parsedBody = JSON.parse(String((callArgs[1] as { body: string }).body));
        expect(parsedBody.model).toBe('bulbul:v3');
        expect(parsedBody.speaker).toBe('priya');
        expect(parsedBody.speech_sample_rate).toBe(8000);
      }

      // Retry of identical (CallSid, SpeechResult) is deduplicated without hitting Sarvam/AI again
      const callsBeforeDup = fetchMock.mock.calls.length;
      const r1Dup = sendRes();
      await controller.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': 'sig' },
        { CallSid: 'CA-1', CallStatus: 'in-progress', SpeechResult: 'AI development', From: '+919876543210' },
        { query: {} } as never,
        r1Dup.res as never,
      );
      expect(fetchMock.mock.calls.length).toBe(callsBeforeDup);
      expect(r1Dup.out.body).toBe(r1.out.body);

      // Sarvam failure NEVER falls back to Polly
      fetchMock.mockResolvedValue({ ok: false, status: 503 });
      const rFail = sendRes();
      await controller.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': 'sig' },
        { CallSid: 'CA-2', CallStatus: 'in-progress', SpeechResult: 'Hello', From: '+919876543210' },
        { query: {} } as never,
        rFail.res as never,
      );
      expect(rFail.out.body).not.toContain('Polly.');
      expect(rFail.out.body).not.toContain('<Say');

      // StatusCallback updates terminal status cleanly without triggering TTS
      const rStat = sendRes();
      await controller.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': 'sig' },
        { CallSid: 'CA-1', CallStatus: 'completed', CallDuration: '42' },
        { query: { callback: 'status' } } as never,
        rStat.res as never,
      );
      expect(mockService.handleTwilioTerminalCallback).toHaveBeenCalledWith('CA-1', 'completed', 42);
      expect(rStat.out.body).toContain('<Response/>');

      // Diagnostics emitted
      const latencyLogs = logSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((s) => s.includes('VoiceLatency'));
      expect(latencyLogs.length).toBeGreaterThanOrEqual(3);
    } finally {
      global.fetch = originalFetch;
      logSpy.mockRestore();
      if (prevKey === undefined) delete process.env.SARVAM_API_KEY;
      else process.env.SARVAM_API_KEY = prevKey;
      if (prevBase === undefined) delete process.env.PUBLIC_BASE_URL;
      else process.env.PUBLIC_BASE_URL = prevBase;
      if (prevTwilio === undefined) delete process.env.TWILIO_AUTH_TOKEN;
      else process.env.TWILIO_AUTH_TOKEN = prevTwilio;
    }
  });

  describe('Phase 14 - Repetition Guard, Call Ending, Full CRM Sync & Resilience', () => {
    it('extracts multilingual requirements, spoken numbers, and preserves prior slots on updates', () => {
      const turn1 = aiEngine.extractRequirementsFromText(
        'We want a Goa trip in January from Ahmedabad for four people under 50k in a 4 star hotel with private cab, callback tomorrow at 11 am',
      );
      expect(turn1.destination).toBe('Goa');
      expect(turn1.departureCity).toBe('Ahmedabad');
      expect(turn1.travelStartDate).toMatch(/january/i);
      expect(turn1.adults).toBe(4);
      expect(turn1.totalTravellers).toBe(4);
      expect(turn1.budget).toBe(50000);
      expect(turn1.hotelPreference).toBe('4 star');
      expect(turn1.transportPreference).toBe('private cab');
      expect(turn1.callbackTime).toMatch(/11 am|tomorrow/i);
      expect(turn1.callbackTimezone).toBe('Asia/Kolkata');

      const turn2 = aiEngine.extractRequirementsFromText('Actually make it five adults and 2 children with flights', turn1);
      expect(turn2.destination).toBe('Goa');
      expect(turn2.travelStartDate).toMatch(/january/i);
      expect(turn2.budget).toBe(50000);
      expect(turn2.adults).toBe(5);
      expect(turn2.children).toBe(2);
      expect(turn2.totalTravellers).toBe(7);
      expect(turn2.flightRequirements).toBe('Flights requested');
    });

    it('detects call-ending and DND intents without looping and prevents repetitive AI replies', async () => {
      const prevGem = process.env.GEMINI_API_KEY;
      process.env.GEMINI_API_KEY = 'fake-key';
      try {
        const dupReply = 'Bas thik chhe, hu huve travel specialist ne kahu chhu ke te tamne jaldi call kare.';
        const mockGemini = {
          generateResponse: jest.fn().mockResolvedValue({ text: dupReply }),
        };
        const engineWithGem = new VoiceAiEngineService(mockPackagesService as never, mockGemini as never);
        const call = {
          id: 'call-p14-1',
          language: 'gu-en',
          conversationStage: 'requirements',
          extractedRequirements: { destination: 'Goa' },
        } as unknown as VoiceCall;

        // 1. Repetition guard replaces near-identical reassurance when Gemini repeats itself
        const history = [
          { speaker: 'customer', text: 'Send specialist call' },
          { speaker: 'ai', text: dupReply },
        ] as never[];
        const nonDupTurn = await engineWithGem.processTurn({
          call,
          utterance: 'When will they call me?',
          history,
          contact: null,
        });
        expect(nonDupTurn.replyText).not.toBe(dupReply);
        expect(nonDupTurn.shouldHangup).toBe(false);

        // 2. "Yes ok and call" after AI promised callback ends call immediately
        const confirmEndTurn = await engineWithGem.processTurn({
          call,
          utterance: 'Yes ok and call',
          history,
          contact: null,
        });
        expect(confirmEndTurn.shouldHangup).toBe(true);
        expect(confirmEndTurn.nextStage).toBe('completed');

        // 3. Explicit "Call cut karo" triggers clean hangup
        const cutTurn = await engineWithGem.processTurn({
          call,
          utterance: 'Call cut karo',
          history: [],
          contact: null,
        });
        expect(cutTurn.shouldHangup).toBe(true);
        expect(cutTurn.optOutRequested).toBe(false);
        expect(cutTurn.nextStage).toBe('completed');

        // 4. DND triggers optOutRequested + hangup
        const dndTurn = await engineWithGem.processTurn({
          call,
          utterance: "Don't call again, put me on DND",
          history: [],
          contact: null,
        });
        expect(dndTurn.shouldHangup).toBe(true);
        expect(dndTurn.optOutRequested).toBe(true);

        // 5. Gemini error/timeout falls back gracefully without crashing
        mockGemini.generateResponse.mockRejectedValueOnce(new Error('Gemini timeout'));
        const fallbackTurn = await engineWithGem.processTurn({
          call,
          utterance: 'What budget should I keep for Goa?',
          history: [],
          contact: null,
        });
        expect(fallbackTurn.usedFallbackReply).toBe(true);
        expect(fallbackTurn.replyText.length).toBeGreaterThan(5);
      } finally {
        if (prevGem === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGem;
      }
    });

    it('returns <Hangup/> without <Gather> on call ending and recovers via Sarvam retry without Polly', async () => {
      const prevKey = process.env.SARVAM_API_KEY;
      const prevBase = process.env.PUBLIC_BASE_URL;
      process.env.SARVAM_API_KEY = 'sarvam-test-key';
      process.env.PUBLIC_BASE_URL = 'https://example.test';

      const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ');
      const originalFetch = global.fetch;
      let sarvamAttempt = 0;
      const fetchMock = jest.fn().mockImplementation(async () => {
        sarvamAttempt++;
        if (sarvamAttempt === 1) {
          return { ok: false, status: 503 };
        }
        return {
          ok: true,
          json: async () => ({ audios: [wavBytes.toString('base64')] }),
        };
      });
      global.fetch = fetchMock as never;
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

      try {
        const mockService = {
          getProvider: jest.fn(() => ({ verifyWebhookSignature: () => true })),
          getOrCreateSettings: jest.fn().mockResolvedValue({
            agentName: 'Aarav',
            speakingSpeed: 1.0,
            greetingMessage: 'Namaste!',
            extraConfig: { sarvamSpeaker: 'priya' },
          }),
          handleInboundCall: jest.fn().mockResolvedValue({ id: 'call-hang-1' }),
          processCustomerUtterance: jest.fn().mockResolvedValue({
            call: { id: 'call-hang-1', status: 'completed' },
            turnNumber: 3,
            turn: {
              replyText: 'Certainly, I have noted your details and will wrap up the call here. Goodbye!',
              detectedLanguage: 'en',
              shouldHangup: true,
              optOutRequested: false,
              geminiMs: 14,
            },
          }),
        };

        const controller = new VoiceCallingController(mockService as never, {} as never);
        const out: { statusCode?: number; body?: string } = {};
        const res = {
          status(code: number) {
            out.statusCode = code;
            return res;
          },
          type() {
            return res;
          },
          send(b: string) {
            out.body = b;
            return out;
          },
        };

        await controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'sig' },
          { CallSid: 'CA-HANG-1', CallStatus: 'in-progress', SpeechResult: 'Call cut karo', From: '+919876543210' },
          { query: {} } as never,
          res as never,
        );

        expect(out.body).toContain('<Play>https://example.test/api/voice/tts/');
        expect(out.body).toContain('<Hangup/>');
        expect(out.body).not.toContain('<Gather');
        expect(out.body).not.toContain('<Redirect');
        expect(out.body).not.toContain('Polly.');
        expect(sarvamAttempt).toBe(2);

        const logJson = logSpy.mock.calls
          .map((c) => String(c[0]))
          .find((s) => s.startsWith('[VoiceLatency] '));
        expect(logJson).toBeTruthy();
        const parsedLog = JSON.parse((logJson as string).replace(/^\[VoiceLatency\]\s*/, ''));
        expect(parsedLog.shouldHangup).toBe(true);
        expect(parsedLog.retryCount).toBe(1);
        expect(parsedLog.mode).toBe('twilio_gather_http');
        expect(parsedLog.geminiFirstTokenMs).toBeNull();
        expect(parsedLog.totalResponseOnsetMs).toBeGreaterThanOrEqual(0);
      } finally {
        global.fetch = originalFetch;
        logSpy.mockRestore();
        if (prevKey === undefined) delete process.env.SARVAM_API_KEY;
        else process.env.SARVAM_API_KEY = prevKey;
        if (prevBase === undefined) delete process.env.PUBLIC_BASE_URL;
        else process.env.PUBLIC_BASE_URL = prevBase;
      }
    });

    it('creates/links CRM contact without duplicates, syncs all requirement columns with retry, and deduplicates follow-ups', async () => {
      const callRepo = createMockRepo<VoiceCall>([
        {
          id: 'call-crm-1',
          provider: 'twilio',
          direction: 'outbound',
          status: 'in_progress',
          phoneNumber: '+919876500001',
          phoneE164: '+919876500001',
          language: 'en',
          conversationStage: 'greeting',
          startedAt: new Date(Date.now() - 10_000),
          extractedRequirements: {},
          recommendedPackageIds: [],
          durationSeconds: 0,
          recordingConsent: false,
          whatsappShared: false,
        } as unknown as VoiceCall,
      ]);
      const transcriptRepo = createMockRepo();
      const settingsRepo = createMockRepo([
        {
          id: 'set-crm-1',
          provider: 'twilio',
          workingHoursStart: '09:00',
          workingHoursEnd: '21:00',
          timezone: 'Asia/Kolkata',
          greetingMessage: 'Namaste!',
          extraConfig: {},
        },
      ]);
      const campaignRepo = createMockRepo();
      const webhookLogRepo = createMockRepo();

      const contactStore: Record<string, Record<string, unknown>> = {};
      let updateAttempt = 0;
      const mockContactsService = {
        list: jest.fn(async () => ({ items: Object.values(contactStore), total: Object.keys(contactStore).length })),
        create: jest.fn(async (dto: Record<string, unknown>) => {
          const id = 'contact-new-1';
          contactStore[id] = { id, leadStatus: 'new', ...dto };
          return contactStore[id];
        }),
        findById: jest.fn(async (id: string) => contactStore[id] || null),
        update: jest.fn(async (id: string, dto: Record<string, unknown>) => {
          updateAttempt++;
          if (updateAttempt === 1) throw new Error('Transient DB connection drop');
          contactStore[id] = { ...contactStore[id], ...dto };
          return contactStore[id];
        }),
      };
      const mockFollowUpsService = {
        create: jest.fn(async () => ({ id: 'fu-1' })),
      };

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
      );

      // Turn 1: Extracts full requirements including customerName/returnDate/rooms/specialRequests, creates contact once, retries transient update failure, creates 1 confirmed follow-up
      await service.processCustomerUtterance(
        'call-crm-1',
        'My name is Rahul Patel. We want Goa from 10 Jan to 15 Jan for 5 days from Ahmedabad for four adults with 2 rooms under fifty thousand per person in 4 star hotel with private cab and Jain food, please call me back tomorrow at 11 am',
      );
      expect(mockContactsService.create).toHaveBeenCalledTimes(1);
      expect(updateAttempt).toBe(2);
      expect(contactStore['contact-new-1'].name).toBe('Rahul Patel');
      expect(contactStore['contact-new-1'].destination).toBe('Goa');
      expect(contactStore['contact-new-1'].travelStartDate).toMatch(/10 Jan/i);
      expect(contactStore['contact-new-1'].returnDate).toMatch(/15 Jan/i);
      expect(contactStore['contact-new-1'].tripDuration).toBe('5 Days');
      expect(contactStore['contact-new-1'].adults).toBe(4);
      expect(contactStore['contact-new-1'].rooms).toBe(2);
      expect(contactStore['contact-new-1'].budget).toBe(50000);
      expect(contactStore['contact-new-1'].hotelPreference).toBe('4 star');
      expect(contactStore['contact-new-1'].transportPreference).toBe('private cab');
      expect(contactStore['contact-new-1'].specialRequirements).toContain('Departure: Ahmedabad');
      expect(contactStore['contact-new-1'].specialRequirements).toContain('Jain food');
      expect(contactStore['contact-new-1'].lastContactAt).toBeTruthy();
      expect(contactStore['contact-new-1'].lastMessagePreview).toBeTruthy();
      expect(callRepo.store[0].intelligenceData?.crmSync).toEqual(
        expect.objectContaining({ status: 'synced', attempts: 2 }),
      );
      expect(mockFollowUpsService.create).toHaveBeenCalledTimes(1);

      // Turn 2: Updating group size + DND preserves Goa/budget/date, sets optOut: true, does NOT duplicate contact or follow-up
      await service.processCustomerUtterance('call-crm-1', "Actually five adults, also don't call again DND");
      expect(mockContactsService.create).toHaveBeenCalledTimes(1);
      expect(mockFollowUpsService.create).toHaveBeenCalledTimes(1);
      expect(contactStore['contact-new-1'].adults).toBe(5);
      expect(contactStore['contact-new-1'].destination).toBe('Goa');
      expect(contactStore['contact-new-1'].optOut).toBe(true);
      expect(callRepo.store[0].status).toBe('completed');

      // Exhaustion check: persistent CRM update error records observable failed crmSync status and does not throw
      mockContactsService.update.mockRejectedValue(new Error('Persistent DB down'));
      const warnSpy = jest.spyOn((service as unknown as { logger: { warn: jest.Mock } }).logger, 'warn');
      await expect(service.processCustomerUtterance('call-crm-1', 'Call disconnect karo')).resolves.toBeDefined();
      expect(warnSpy).toHaveBeenCalled();
      expect(callRepo.store[0].intelligenceData?.crmSync).toEqual(
        expect.objectContaining({ status: 'failed', lastError: 'Persistent DB down' }),
      );
    });

    it('parses compound spoken money without corrupting English words, blocks opted-out CrmContact in outbound & campaigns, handles topic pivots, regenerates repeated Gemini drafts once, and validates Sarvam speaker', async () => {
      // 1. Compound spoken money + "Do you have" preservation + topic pivot non-hangup
      const compoundReqs = aiEngine.extractRequirementsFromText(
        'Do you have packages in Dubai? Not interested in Goa, want Bali for 4 days with budget around fifty thousand total and two rooms, honeymoon decor',
      );
      expect(compoundReqs.destination).toBe('Bali');
      expect(compoundReqs.budget).toBe(50000);
      expect(compoundReqs.budgetType).toBe('total');
      expect(compoundReqs.rooms).toBe(2);
      expect(compoundReqs.specialRequests).toContain('honeymoon decor');

      const pivotEnd = aiEngine.detectCallEndingIntent('I am not interested in Goa, want Dubai instead', []);
      expect(pivotEnd.shouldHangup).toBe(false);

      const dontStopEnd = aiEngine.detectCallEndingIntent("Please don't stop explaining the itinerary", []);
      expect(dontStopEnd.shouldHangup).toBe(false);

      const lakhReqs = aiEngine.extractRequirementsFromText('Budget is 2.5 lakh INR');
      expect(lakhReqs.budget).toBe(250000);
      const gujBudgetReqs = aiEngine.extractRequirementsFromText('Budget pachas hajar chhe');
      expect(gujBudgetReqs.budget).toBe(50000);
      const lakhOnlyReqs = aiEngine.extractRequirementsFromText('Around two lakh INR');
      expect(lakhOnlyReqs.budget).toBe(200000);

      // 2. Context-aware 1-retry Gemini repetition regeneration
      const prevGem = process.env.GEMINI_API_KEY;
      process.env.GEMINI_API_KEY = 'fake-gem-key';
      try {
        const dup = 'Certainly, let me check our Goa options for you.';
        const fresh = 'Got it! Would you prefer North Goa or South Goa resorts for your 4-day trip?';
        const mockGemini = {
          generateResponse: jest
            .fn()
            .mockResolvedValueOnce({ text: dup })
            .mockResolvedValueOnce({ text: fresh }),
        };
        const regenEngine = new VoiceAiEngineService(mockPackagesService as never, mockGemini as never);
        const turn = await regenEngine.processTurn({
          call: { id: 'call-regen', language: 'en', conversationStage: 'requirements', extractedRequirements: { destination: 'Goa' } } as VoiceCall,
          utterance: '4 days please',
          history: [{ speaker: 'ai', text: dup }] as never[],
          contact: null,
        });
        expect(mockGemini.generateResponse).toHaveBeenCalledTimes(2);
        expect(turn.replyText).toBe(fresh);
      } finally {
        if (prevGem === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGem;
      }

      // 3. Validated Sarvam speaker fallback & monotonic telemetry separation (live_call vs test)
      const { resolveSarvamSpeaker } = require('../voice-calling.controller');
      expect(resolveSarvamSpeaker('elevenlabs-invalid-voice', undefined)).toBe('priya');
      expect(resolveSarvamSpeaker('Neha', 'priya')).toBe('neha');

      const callRepo = createMockRepo<VoiceCall>();
      const transcriptRepo = createMockRepo();
      const settingsRepo = createMockRepo([
        {
          id: 'set-dnd-1',
          provider: 'twilio',
          workingHoursStart: '00:00',
          workingHoursEnd: '23:59',
          timezone: 'UTC',
          dndCheckEnabled: true,
          greetingMessage: 'Namaste!',
        },
      ]);
      const campaignRepo = createMockRepo([
        {
          id: 'camp-dnd-1',
          name: 'January Campaign',
          status: 'draft',
          targetContactIds: ['c-optout-real'],
          optOutContactIds: [],
          activityLog: [],
        },
      ]);
      const webhookLogRepo = createMockRepo();
      const optOutContactsSvc = {
        list: jest.fn().mockResolvedValue({ items: [], total: 0 }),
        findById: jest.fn().mockResolvedValue({
          id: 'c-optout-real',
          name: 'Opted Out Lead',
          whatsappNumber: '919876543211',
          phoneE164: '+919876543211',
          optOut: true,
        }),
        create: jest.fn(),
        update: jest.fn(),
      };
      const dndService = new VoiceCallingService(
        callRepo as never,
        transcriptRepo as never,
        settingsRepo as never,
        campaignRepo as never,
        webhookLogRepo as never,
        new BolnaVoiceProvider(),
        new TwilioVoiceProvider(),
        new PlivoVoiceProvider(),
        aiEngine,
        optOutContactsSvc as never,
        { create: jest.fn() } as never,
        mockPackagesService as never,
      );

      // Actual CrmContact.optOut === true must block individual call AND skip in campaign
      await expect(
        dndService.initiateOutboundCall({ phoneNumber: '+919876543211', crmContactId: 'c-optout-real' }),
      ).rejects.toThrow('Customer has opted out / DND enabled');
      const launchRes = await dndService.launchCampaign('camp-dnd-1');
      expect(launchRes.initiated).toBe(0);

      // Telemetry separates live_call vs test metrics accurately
      dndService.recordLatencyMetric({
        callSid: 'CA-TEST-1',
        turnNumber: 1,
        sttDurationMs: 0,
        geminiFirstTokenMs: null,
        geminiDurationMs: 10,
        ttsFirstAudioMs: 12,
        ttsDurationMs: 12,
        audioDeliveryMs: 25,
        totalResponseOnsetMs: 25,
        provider: 'sarvam',
        language: 'en-IN',
        retryCount: 0,
        deduplicated: false,
        source: 'test',
        recordedAt: new Date().toISOString(),
      });
      expect(dndService.getLatencyStats('live_call').measuredTurns).toBe(0);
      dndService.recordLatencyMetric({
        callSid: 'CA-LIVE-1',
        turnNumber: 1,
        sttDurationMs: 0,
        geminiFirstTokenMs: null,
        geminiDurationMs: 420,
        ttsFirstAudioMs: 380,
        ttsDurationMs: 380,
        audioDeliveryMs: 840,
        totalResponseOnsetMs: 840,
        provider: 'sarvam',
        model: 'bulbul:v3',
        speaker: 'priya',
        language: 'gu-IN',
        retryCount: 0,
        deduplicated: false,
        source: 'live_call',
        recordedAt: new Date().toISOString(),
      });
      const liveStats = dndService.getLatencyStats('live_call');
      expect(liveStats.measuredTurns).toBe(1);
      expect(liveStats.successfulCalls).toBe(1);
      expect(liveStats.p95Ms).toBe(840);
    });

    it('serializes deferred CRM writes across call completion so in-flight CRM data is never lost', async () => {
      const callRepo = createMockRepo<VoiceCall>([
        {
          id: 'call-race-1',
          provider: 'twilio',
          providerCallId: 'CA-RACE-1',
          direction: 'inbound',
          status: 'in_progress',
          phoneNumber: '+919876500099',
          phoneE164: '+919876500099',
          language: 'en',
          conversationStage: 'greeting',
          startedAt: new Date(Date.now() - 5000),
          extractedRequirements: {},
          recommendedPackageIds: [],
          durationSeconds: 0,
          recordingConsent: false,
          whatsappShared: false,
        } as unknown as VoiceCall,
      ]);
      const transcriptRepo = createMockRepo();
      const settingsRepo = createMockRepo([
        {
          id: 'set-race-1',
          provider: 'twilio',
          workingHoursStart: '00:00',
          workingHoursEnd: '23:59',
          timezone: 'UTC',
          greetingMessage: 'Namaste!',
          extraConfig: {},
        },
      ]);
      const savedContact: Record<string, unknown> = {};
      const slowContactsSvc = {
        list: jest.fn(async () => ({ items: [], total: 0 })),
        create: jest.fn(async (dto: Record<string, unknown>) => {
          await new Promise((r) => setTimeout(r, 40));
          Object.assign(savedContact, { id: 'c-race-1', leadStatus: 'new', ...dto });
          return savedContact;
        }),
        findById: jest.fn(async () => (savedContact.id ? savedContact : null)),
        update: jest.fn(async (_id: string, dto: Record<string, unknown>) => {
          Object.assign(savedContact, dto);
          return savedContact;
        }),
      };

      const raceSvc = new VoiceCallingService(
        callRepo as never,
        transcriptRepo as never,
        settingsRepo as never,
        createMockRepo() as never,
        createMockRepo() as never,
        new BolnaVoiceProvider(),
        new TwilioVoiceProvider(),
        new PlivoVoiceProvider(),
        aiEngine,
        slowContactsSvc as never,
        { create: jest.fn() } as never,
        mockPackagesService as never,
      );

      // Simulate live webhook turn with deferCrmSync + immediate Twilio StatusCallback complete
      await raceSvc.processCustomerUtterance('call-race-1', 'Dubai 4 days for 2 adults around fifty thousand', 0.95, {
        deferCrmSync: true,
      });
      await raceSvc.handleTwilioTerminalCallback('CA-RACE-1', 'completed', 25);

      expect(savedContact.destination).toBe('Dubai');
      expect(savedContact.budget).toBe(50000);
      expect(callRepo.store[0].status).toBe('completed');
      expect(callRepo.store[0].intelligenceData?.crmSync).toEqual(
        expect.objectContaining({ status: 'synced' }),
      );
    });

    it('prevents multi-turn deferred CRM sync overwrite/duplicates, resolves IST callbacks across UTC midnight, blocks duplicate-row DND, validates DTO dates, and secures /telemetry', async () => {
      // 1. Multi-turn deferred CRM sync overlap never overwrites newer turn or creates duplicate follow-up
      const callRepo = createMockRepo<VoiceCall>([
        {
          id: 'call-overlap-1',
          provider: 'twilio',
          direction: 'inbound',
          status: 'in_progress',
          phoneNumber: '+919876500111',
          phoneE164: '+919876500111',
          language: 'en',
          conversationStage: 'greeting',
          startedAt: new Date(Date.now() - 8000),
          extractedRequirements: {},
          recommendedPackageIds: [],
          durationSeconds: 0,
          recordingConsent: false,
          whatsappShared: false,
        } as unknown as VoiceCall,
      ]);
      const settingsRepo = createMockRepo([
        {
          id: 'set-ov-1',
          provider: 'twilio',
          workingHoursStart: '00:00',
          workingHoursEnd: '23:59',
          timezone: 'UTC',
          dndCheckEnabled: true,
          greetingMessage: 'Namaste!',
          extraConfig: {},
        },
      ]);
      const contactsDb: Record<string, Record<string, unknown>> = {
        'c-dup-clean': { id: 'c-dup-clean', whatsappNumber: '919876543299', phoneE164: '+919876543299', optOut: false, leadStatus: 'new' },
        'c-dup-dnd': { id: 'c-dup-dnd', whatsappNumber: '919876543299', phoneE164: '+919876543299', optOut: true, leadStatus: 'lost' },
      };
      const followUpCalls: Array<{ scheduledAt: string }> = [];
      const mockContactsSvc = {
        list: jest.fn(async ({ search }: { search?: string }) => {
          const all = Object.values(contactsDb).filter((c) => !search || String(c.whatsappNumber).includes(search));
          return { items: all, total: all.length };
        }),
        create: jest.fn(async (dto: Record<string, unknown>) => {
          await new Promise((r) => setTimeout(r, 35));
          const id = 'c-overlap-created';
          contactsDb[id] = { id, leadStatus: 'new', ...dto };
          return contactsDb[id];
        }),
        findById: jest.fn(async (id: string) => contactsDb[id] || null),
        update: jest.fn(async (id: string, dto: Record<string, unknown>) => {
          contactsDb[id] = { ...contactsDb[id], ...dto };
          return contactsDb[id];
        }),
      };
      const mockFollowUpsSvc = {
        create: jest.fn(async (dto: { scheduledAt: string }) => {
          followUpCalls.push(dto);
          return { id: `fu-${followUpCalls.length}`, ...dto };
        }),
      };

      const svc = new VoiceCallingService(
        callRepo as never,
        createMockRepo() as never,
        settingsRepo as never,
        createMockRepo() as never,
        createMockRepo() as never,
        new BolnaVoiceProvider(),
        new TwilioVoiceProvider(),
        new PlivoVoiceProvider(),
        aiEngine,
        mockContactsSvc as never,
        mockFollowUpsSvc as never,
        mockPackagesService as never,
      );

      // Pin clock to 2026-12-12T20:00:00Z = 2026-12-13 01:30 AM IST (cross-UTC-midnight boundary!)
      jest.useFakeTimers({ advanceTimers: true });
      jest.setSystemTime(new Date('2026-12-12T20:00:00Z'));
      try {
        await svc.processCustomerUtterance(
          'call-overlap-1',
          'Goa for 4 days under fifty thousand, please call me tomorrow afternoon',
          0.95,
          { deferCrmSync: true },
        );
        // Immediate Turn 2 before deferred Turn 1 sync finishes
        await svc.processCustomerUtterance(
          'call-overlap-1',
          'Actually make it 6 days budget 60000 and kal evening',
          0.95,
          { deferCrmSync: true },
        );
        await svc.flushPendingCrmSync('call-overlap-1');
      } finally {
        jest.useRealTimers();
      }

      // Newer requirements preserved (never overwritten by Turn 1 background save), 1 contact created, 1 follow-up created
      expect(callRepo.store[0].extractedRequirements.days).toBe(6);
      expect(callRepo.store[0].extractedRequirements.budget).toBe(60000);
      expect(mockContactsSvc.create).toHaveBeenCalledTimes(1);
      expect(mockFollowUpsSvc.create).toHaveBeenCalledTimes(1);
      // Wait: Turn 1's "tomorrow afternoon" at 2026-12-13 01:30 IST = 2026-12-14 15:00+05:30 = 2026-12-14T09:30:00.000Z
      expect(followUpCalls[0].scheduledAt).toBe('2026-12-14T09:30:00.000Z');

      // Direct IST boundary check for evening vs morning helper
      const resolvedMorning = (svc as unknown as { resolveCallbackDate: (v: unknown, now?: Date) => string }).resolveCallbackDate(
        'morning',
        new Date('2026-12-12T20:00:00Z'), // 2026-12-13 01:30 IST
      );
      expect(resolvedMorning).toBe('2026-12-13T04:30:00.000Z'); // 10:00 IST on Dec 13

      const resolvedKale = (svc as unknown as { resolveCallbackDate: (v: unknown, now?: Date) => string }).resolveCallbackDate(
        'kale evening',
        new Date('2026-12-12T20:00:00Z'), // 2026-12-13 01:30 IST
      );
      expect(resolvedKale).toBe('2026-12-14T12:30:00.000Z'); // 18:00 IST on Dec 14

      // 2. Duplicate CRM row with optOut=true blocks outbound even when linked to optOut=false sibling row
      await expect(
        svc.initiateOutboundCall({ phoneNumber: '+919876543299', crmContactId: 'c-dup-clean' }),
      ).rejects.toThrow('Customer has opted out / DND enabled');

      // 3. ValidationPipe + CrmContactsService.update reject invalid dates with 400 and accept whitelisted UpdateCrmContactDto fields
      const { ValidationPipe, BadRequestException } = require('@nestjs/common');
      const { GLOBAL_VALIDATION_OPTIONS } = require('../../../config/app-validation');
      const { UpdateCrmContactDto } = require('../../crm/dto/crm.dto');
      const { CrmContactsService } = require('../../crm/services/crm-contacts.service');
      const pipe = new ValidationPipe(GLOBAL_VALIDATION_OPTIONS);

      await expect(
        pipe.transform({ lastContactAt: 'not-a-valid-date' }, { type: 'body', metatype: UpdateCrmContactDto }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform({ id: 'disallowed-pk', name: 'Aarav' }, { type: 'body', metatype: UpdateCrmContactDto }),
      ).rejects.toThrow(BadRequestException);

      const validDto = await pipe.transform(
        { name: 'Aarav Patel', destination: 'Dubai', optOut: false, lastContactAt: '2026-12-12T10:00:00.000Z' },
        { type: 'body', metatype: UpdateCrmContactDto },
      );
      expect(validDto.name).toBe('Aarav Patel');

      const crmSvc = new CrmContactsService(
        {
          findOne: jest.fn().mockResolvedValue({ id: 'c-1', leadStatus: 'new', assignedAgentId: null, name: 'Test' }),
          save: jest.fn(async (e: unknown) => e),
        },
        { create: jest.fn((x: unknown) => x), save: jest.fn(async (x: unknown) => x) },
        { create: jest.fn(), save: jest.fn() },
        { get: jest.fn() },
      );
      await expect(crmSvc.update('c-1', { lastContactAt: 'invalid-date' })).rejects.toThrow(BadRequestException);

      // 4. /api/voice/telemetry requires VIEWER role & Gujarati recovery warms in same speaker
      expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, VoiceCallingController.prototype.getTelemetry)).toBe(ApiKeyRole.VIEWER);

      const prevKey = process.env.SARVAM_API_KEY;
      const prevBase = process.env.PUBLIC_BASE_URL;
      process.env.SARVAM_API_KEY = 'sarvam-gu-key';
      process.env.PUBLIC_BASE_URL = 'https://example.test';
      const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ');
      const origFetch = global.fetch;
      let fetchCalls = 0;
      const guFetch = jest.fn().mockImplementation(async () => {
        fetchCalls++;
        if (fetchCalls > 3) {
          // Subsequent turn fails Sarvam TTS -> must use pre-warmed gu-IN recovery clip cleanly without Polly
          return { ok: false, status: 503 };
        }
        return { ok: true, json: async () => ({ audios: [wavBytes.toString('base64')] }) };
      });
      global.fetch = guFetch as never;
      try {
        const guMockSvc = {
          getProvider: jest.fn(() => ({ verifyWebhookSignature: () => true })),
          getOrCreateSettings: jest.fn().mockResolvedValue({
            agentName: 'Aarav',
            speakingSpeed: 1.0,
            greetingMessage: 'Namaste!',
            extraConfig: { sarvamSpeaker: 'ritu' },
          }),
          handleInboundCall: jest.fn().mockResolvedValue({ id: 'call-gu-1' }),
          processCustomerUtterance: jest.fn().mockResolvedValue({
            call: { id: 'call-gu-1' },
            turnNumber: 1,
            turn: { replyText: 'દુબઈ માટે વિગતો જણાવો.', detectedLanguage: 'gu', shouldHangup: false, geminiMs: 5 },
          }),
        };
        const guCtrl = new VoiceCallingController(guMockSvc as never, {} as never);
        const mkRes = () => {
          const out: { body?: string } = {};
          const res = { status: () => res, type: () => res, send: (b: string) => { out.body = b; return out; } };
          return { res, out };
        };

        // Turn 1 in Gujarati succeeds & warms recovery:ritu:gu-IN
        const g1 = mkRes();
        await guCtrl.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'sig' },
          { CallSid: 'CA-GU-1', SpeechResult: 'દુબઈ જવું છે', From: '+919876543210' },
          { query: {} } as never,
          g1.res as never,
        );
        expect(g1.out.body).toContain('<Play>https://example.test/api/voice/tts/');

        // Turn 2 in Gujarati when Sarvam returns 503 uses cached Gujarati recovery clip (not Polly!)
        const g2 = mkRes();
        await guCtrl.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'sig' },
          { CallSid: 'CA-GU-1', SpeechResult: 'બજેટ 50000', From: '+919876543210' },
          { query: {} } as never,
          g2.res as never,
        );
        expect(g2.out.body).toContain('<Play>https://example.test/api/voice/tts/');
        expect(g2.out.body).not.toContain('Polly.');
      } finally {
        global.fetch = origFetch;
        if (prevKey === undefined) delete process.env.SARVAM_API_KEY;
        else process.env.SARVAM_API_KEY = prevKey;
        if (prevBase === undefined) delete process.env.PUBLIC_BASE_URL;
        else process.env.PUBLIC_BASE_URL = prevBase;
      }
    });
  });

  describe('Sarvam Bulbul V3 & Bulbul V4 Flash Model Integration', () => {
    it('preserves V3 default, rejects invalid Gujarati V4 presets, validates verified Hindi/English V4 presets, and rejects incompatible combos', () => {
      const {
        GUJARATI_V4_UNVERIFIED_MESSAGE,
        VERIFIED_SARVAM_V4_PERSONAS,
        resolveSarvamModel,
        resolveSarvamSpeakerForModel,
        validateV4PersonaId,
      } = require('../voice-calling.controller');

      // 1. Missing/default V3, explicit V3, explicit V4, invalid model rejection
      expect(resolveSarvamModel(undefined)).toBe('bulbul:v3');
      expect(resolveSarvamModel('')).toBe('bulbul:v3');
      expect(resolveSarvamModel('bulbul:v3')).toBe('bulbul:v3');
      expect(resolveSarvamModel('bulbul:v4-flash')).toBe('bulbul:v4-flash');
      expect(() => resolveSarvamModel('bulbul:v99')).toThrow('Unsupported Sarvam TTS model');

      // 2. V3 default preservation & V3 rejects V4 persona format
      expect(resolveSarvamSpeakerForModel({ model: 'bulbul:v3', rawSpeaker: undefined }).speaker).toBe('priya');
      expect(resolveSarvamSpeakerForModel({ model: 'bulbul:v3', rawSpeaker: 'Priya' }).speaker).toBe('priya');
      expect(() =>
        resolveSarvamSpeakerForModel({ model: 'bulbul:v3', rawSpeaker: 'kavya_hi_conversational' }),
      ).toThrow('incompatible with bulbul:v3');

      // 3. Only live-verified Gujarati, Hindi and English V4 presets are exposed
      expect(VERIFIED_SARVAM_V4_PERSONAS.map((p: { id: string }) => p.id)).toEqual([
        'pooja_gu_conversational',
        'pooja_gu_customer',
        'simran_en_customer',
        'kavya_hi_conversational',
      ]);
      expect(resolveSarvamSpeakerForModel({ model: 'bulbul:v4-flash', rawSpeaker: undefined }).speaker).toBe(
        'simran_en_customer',
      );
      expect(validateV4PersonaId('kavya_hi_conversational').valid).toBe(true);
      expect(validateV4PersonaId('simran_en_customer').valid).toBe(true);

      // 4. V4 rejects legacy V3 short speaker IDs
      expect(() => resolveSarvamSpeakerForModel({ model: 'bulbul:v4-flash', rawSpeaker: 'priya' })).toThrow(
        'legacy Bulbul V3 voice ID',
      );
      expect(() => resolveSarvamSpeakerForModel({ model: 'bulbul:v4-flash', rawSpeaker: 'ritu' })).toThrow(
        'legacy Bulbul V3 voice ID',
      );

      // 5. Invalid Gujarati V4 preset rejection & unverified Gujarati rejection
      const invalidGuCheck = validateV4PersonaId('simran_gu_conversational');
      expect(invalidGuCheck.valid).toBe(false);
      expect(invalidGuCheck.error).toBe(GUJARATI_V4_UNVERIFIED_MESSAGE);
      expect(() =>
        resolveSarvamSpeakerForModel({ model: 'bulbul:v4-flash', rawSpeaker: 'simran_gu_conversational' }),
      ).toThrow(GUJARATI_V4_UNVERIFIED_MESSAGE);
      expect(
        resolveSarvamSpeakerForModel({
          model: 'bulbul:v4-flash',
          rawSpeaker: 'pooja_gu_conversational',
          targetLanguageCode: 'gu-IN',
          enforceLanguageCompatibility: true,
        }),
      ).toMatchObject({ speaker: 'pooja_gu_conversational', verified: true });
      expect(
        resolveSarvamSpeakerForModel({
          model: 'bulbul:v4-flash',
          rawSpeaker: 'pooja_gu_customer',
          targetLanguageCode: 'gu-IN',
          enforceLanguageCompatibility: true,
        }),
      ).toMatchObject({ speaker: 'pooja_gu_customer', verified: true });
      expect(() =>
        resolveSarvamSpeakerForModel({
          model: 'bulbul:v4-flash',
          rawSpeaker: 'simran_en_customer',
          targetLanguageCode: 'gu-IN',
          enforceLanguageCompatibility: true,
        }),
      ).toThrow(/not compatible with gu-IN/i);
      expect(validateV4PersonaId('invalid_format').valid).toBe(false);
      expect(validateV4PersonaId('foo_xx_ads').valid).toBe(false);
      expect(() =>
        resolveSarvamSpeakerForModel({
          model: 'bulbul:v4-flash',
          rawSpeaker: 'kavya_hi_conversational',
          targetLanguageCode: 'en-IN',
          enforceLanguageCompatibility: true,
        }),
      ).toThrow('not compatible with en-IN');
    });

    it('builds distinct static cache keys across models, speakers, languages, and prompts', () => {
      const { buildSarvamStaticCacheKey } = require('../voice-calling.controller');

      const kV3 = buildSarvamStaticCacheKey({
        model: 'bulbul:v3',
        speaker: 'priya',
        language: 'gu-IN',
        promptId: 'recovery',
      });
      const kV4 = buildSarvamStaticCacheKey({
        model: 'bulbul:v4-flash',
        speaker: 'kavya_hi_conversational',
        language: 'hi-IN',
        promptId: 'recovery',
      });
      const kDiffSpeaker = buildSarvamStaticCacheKey({
        model: 'bulbul:v3',
        speaker: 'ritu',
        language: 'gu-IN',
        promptId: 'recovery',
      });
      const kDiffLang = buildSarvamStaticCacheKey({
        model: 'bulbul:v3',
        speaker: 'priya',
        language: 'hi-IN',
        promptId: 'recovery',
      });

      expect(new Set([kV3, kV4, kDiffSpeaker, kDiffLang]).size).toBe(4);
    });

    it('parses structured Sarvam errors, extracts full speaker lists beyond 240 chars, and redacts secrets', () => {
      const {
        extractSarvamAvailableSpeakers,
        parseSarvamErrorResponse,
      } = require('../voice-calling.controller');

      const secret = 'sk_live_secret_token_9988';
      const longSpeakers = [
        'aayan_hi_conversational',
        'amit_hi_conversational',
        'ashutosh_hi_conversational',
        'kabir_hi_conversational',
        'kavya_hi_conversational',
        'priya_hi_customer',
        'ritu_en_conversational',
        'rohan_en_narration',
        'simran_en_customer',
        'varun_hi_banking',
        'vidya_en_banking',
        'sumit_hi_ads',
        'dev_en_ads',
        'shreya_hi_customer',
      ];
      const rawJsonError = JSON.stringify({
        error: {
          message: `Speaker 'bad_custom_speaker' is not recognized with Authorization: Bearer ${secret} (api-subscription-key=${secret}). Available speakers for bulbul:v4-flash are: ${longSpeakers.join(', ')}`,
          code: 'invalid_request_error',
          request_id: 'req-v4-err-1',
        },
      });
      expect(rawJsonError.length).toBeGreaterThan(240);

      const extracted = extractSarvamAvailableSpeakers(rawJsonError);
      expect(extracted).toEqual(longSpeakers);

      const parsed = parseSarvamErrorResponse(400, rawJsonError, [secret]);
      expect(parsed.status).toBe(400);
      expect(parsed.code).toBe('invalid_request_error');
      expect(parsed.availableSpeakers).toEqual(longSpeakers);
      expect(parsed.userMessage).toContain('Provider returned 14 available speaker(s):');
      expect(parsed.userMessage).toContain('(+2 more)');
      expect(parsed.userMessage).not.toContain(secret);
      expect(parsed.message).not.toContain(secret);
    });

    it('supports V3 + V4 Hindi/English in testSarvam, extracts provider speakers on 400, rejects Gujarati V4 fallback, and redacts secrets', async () => {
      const prevKey = process.env.SARVAM_API_KEY;
      const secretKey = 'sk_test_sarvam_super_secret_9876';
      process.env.SARVAM_API_KEY = secretKey;

      const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ');
      const origFetch = global.fetch;
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ audios: [wavBytes.toString('base64')] }),
      });
      global.fetch = fetchMock as never;

      try {
        const mockSvc = {
          getOrCreateSettings: jest.fn().mockResolvedValue({
            speakingSpeed: 1.0,
            extraConfig: { sarvamSpeaker: 'priya' },
          }),
        };
        const controller = new VoiceCallingController(mockSvc as never, {} as never);

        // Omitted model keeps bulbul:v3 + priya default + explicit wav output
        const resDefault = await controller.testSarvam({ text: 'Hello', language: 'en' });
        expect(resDefault).toMatchObject({ ok: true, model: 'bulbul:v3', speaker: 'priya', language: 'en-IN' });

        // Verified Hindi V4 preset
        const resV4Hi = await controller.testSarvam({
          text: 'नमस्ते',
          language: 'hi',
          model: 'bulbul:v4-flash',
          speaker: 'kavya_hi_conversational',
        });
        expect(resV4Hi).toMatchObject({
          ok: true,
          model: 'bulbul:v4-flash',
          speaker: 'kavya_hi_conversational',
          language: 'hi-IN',
        });

        // Verified English V4 preset
        const resV4En = await controller.testSarvam({
          text: 'Hello there',
          language: 'en',
          model: 'bulbul:v4-flash',
          speaker: 'simran_en_customer',
        });
        expect(resV4En).toMatchObject({
          ok: true,
          model: 'bulbul:v4-flash',
          speaker: 'simran_en_customer',
          language: 'en-IN',
        });

        const body0 = JSON.parse(String((fetchMock.mock.calls[0][1] as { body: string }).body));
        const body1 = JSON.parse(String((fetchMock.mock.calls[1][1] as { body: string }).body));
        const body2 = JSON.parse(String((fetchMock.mock.calls[2][1] as { body: string }).body));
        expect(body0).toMatchObject({ model: 'bulbul:v3', speaker: 'priya', output_audio_codec: 'wav' });
        expect(body1).toMatchObject({
          model: 'bulbul:v4-flash',
          speaker: 'kavya_hi_conversational',
          output_audio_codec: 'wav',
        });
        expect(body2).toMatchObject({
          model: 'bulbul:v4-flash',
          speaker: 'simran_en_customer',
          output_audio_codec: 'wav',
        });

        // Invalid model, V3 speaker on V4, and unverified Gujarati V4 rejected before network call
        await expect(controller.testSarvam({ text: 'Hi', model: 'bulbul:invalid' })).rejects.toThrow();
        await expect(
          controller.testSarvam({ text: 'Hi', model: 'bulbul:v4-flash', speaker: 'priya' }),
        ).rejects.toThrow();
        await expect(
          controller.testSarvam({
            text: 'નમસ્તે',
            language: 'gu',
            model: 'bulbul:v4-flash',
            speaker: 'simran_gu_conversational',
          }),
        ).rejects.toThrow('Gujarati V4 voice not yet verified. Please use Bulbul V3 + Priya.');

        // Provider 400 error extracts available speakers list without exposing secrets
        fetchMock.mockResolvedValueOnce({
          ok: false,
          status: 400,
          text: async () =>
            JSON.stringify({
              error: {
                message: `Speaker 'custom_hi_speaker' is not recognized for api-subscription-key=${secretKey}. Available speakers for bulbul:v4-flash are: aayan_hi_conversational, amit_hi_conversational, kavya_hi_conversational, simran_en_customer`,
                code: 'invalid_request_error',
              },
            }),
        });
        const resBadPersona = await controller.testSarvam({
          text: 'नमस्ते',
          language: 'hi',
          model: 'bulbul:v4-flash',
          speaker: 'custom_hi_speaker',
        });
        expect(resBadPersona.ok).toBe(false);
        expect(resBadPersona.error).toContain('Sarvam API error (400)');
        expect(resBadPersona.availableSpeakers).toEqual([
          'aayan_hi_conversational',
          'amit_hi_conversational',
          'kavya_hi_conversational',
          'simran_en_customer',
        ]);
        expect(resBadPersona.error).not.toContain(secretKey);
        expect(JSON.stringify(resBadPersona)).not.toContain(secretKey);
      } finally {
        global.fetch = origFetch;
        if (prevKey === undefined) delete process.env.SARVAM_API_KEY;
        else process.env.SARVAM_API_KEY = prevKey;
      }
    });

    it('isolates webhook cached prompts between V3 and V4, enforces updateSettings rules, and verifies UI Gujarati fallback without removed preset', async () => {
      const fs = require('fs');
      const path = require('path');
      const settingsUiSrc = fs.readFileSync(
        path.resolve(__dirname, '../../../../dashboard/src/pages/crm/VoiceSettingsTab.tsx'),
        'utf8',
      );
      expect(settingsUiSrc).not.toContain('simran_gu_conversational');
      expect(settingsUiSrc).toContain('pooja_gu_conversational');
      expect(settingsUiSrc).toContain('pooja_gu_customer');
      expect(settingsUiSrc).toContain('kavya_hi_conversational');
      expect(settingsUiSrc).toContain('simran_en_customer');

      const configSrc = fs.readFileSync(path.resolve(__dirname, '../sarvam-tts.config.ts'), 'utf8');
      expect(configSrc).not.toContain('simran_gu_conversational');

      const prevKey = process.env.SARVAM_API_KEY;
      const prevBase = process.env.PUBLIC_BASE_URL;
      const secretKey = 'sk_sarvam_webhook_secret_4321';
      process.env.SARVAM_API_KEY = secretKey;
      process.env.PUBLIC_BASE_URL = 'https://example.test';

      const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ');
      const origFetch = global.fetch;
      let mode: 'v3' | 'v4' = 'v3';
      let callCount = 0;
      const fetchMock = jest.fn().mockImplementation(async (_url: string, init?: { body?: string }) => {
        callCount++;
        const parsed = JSON.parse(String(init?.body || '{}'));
        if (callCount > 6) {
          return { ok: false, status: 503 };
        }
        return {
          ok: true,
          json: async () => ({
            audios: [Buffer.from(`${wavBytes.toString()}-${parsed.model}-${parsed.speaker}`).toString('base64')],
          }),
        };
      });
      global.fetch = fetchMock as never;
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);

      try {
        const mockWebhookService = {
          getProvider: jest.fn(() => ({ verifyWebhookSignature: () => true })),
          getOrCreateSettings: jest.fn().mockImplementation(async () => ({
            agentName: 'Priya - Jarvis Technolabs BDE',
            speakingSpeed: 1.0,
            greetingMessage: 'Hi!',
            extraConfig:
              mode === 'v3'
                ? { sarvamModel: 'bulbul:v3', sarvamSpeaker: 'priya', personaMode: 'jarvis_bde' }
                : { sarvamModel: 'bulbul:v4-flash', sarvamSpeaker: 'simran_en_customer', personaMode: 'jarvis_bde' },
          })),
          handleInboundCall: jest.fn().mockResolvedValue({ id: 'call-v3v4-1' }),
          processCustomerUtterance: jest.fn().mockResolvedValue({
            call: { id: 'call-v3v4-1' },
            turnNumber: 1,
            turn: {
              replyText: 'Great, how can we help with your software or travel plan?',
              detectedLanguage: 'en',
              geminiMs: 18,
              shouldHangup: false,
            },
          }),
        };

        const controller = new VoiceCallingController(mockWebhookService as never, {} as never);
        const mkRes = () => {
          const out: { body?: string } = {};
          const res = {
            status: () => res,
            type: () => res,
            send: (b: string) => {
              out.body = b;
              return out;
            },
          };
          return { res, out };
        };

        // 1. V3 turn warms V3 silence & recovery caches
        const v3Res = mkRes();
        await controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'sig' },
          { CallSid: 'CA-V3', SpeechResult: 'Hello V3', From: '+919876543210' },
          { query: {} } as never,
          v3Res.res as never,
        );
        expect(fetchMock).toHaveBeenCalledTimes(3);

        // 2. Switch settings to V4 Flash -> MUST NOT reuse V3 cache
        mode = 'v4';
        const v4Res = mkRes();
        await controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'sig' },
          { CallSid: 'CA-V4', SpeechResult: 'Hello V4', From: '+919876543210' },
          { query: {} } as never,
          v4Res.res as never,
        );
        expect(fetchMock).toHaveBeenCalledTimes(6);

        const v4Bodies = fetchMock.mock.calls.slice(3, 6).map((c) => JSON.parse(String((c[1] as { body: string }).body)));
        for (const b of v4Bodies) {
          expect(b.model).toBe('bulbul:v4-flash');
          expect(b.speaker).toBe('simran_en_customer');
          expect(b.speech_sample_rate).toBe(8000);
          expect(b.output_audio_codec).toBe('wav');
        }

        // 3. Subsequent V4 outage uses V4-scoped same-speaker recovery clip without Polly fallback
        const v4FailRes = mkRes();
        await controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'sig' },
          { CallSid: 'CA-V4-FAIL', SpeechResult: 'Retry check', From: '+919876543210' },
          { query: {} } as never,
          v4FailRes.res as never,
        );
        expect(v4FailRes.out.body).toContain('<Play>https://example.test/api/voice/tts/');
        expect(v4FailRes.out.body).not.toContain('Polly.');

        // Verify [VoiceLatency] fields & no secret exposure
        const allLogs = logSpy.mock.calls.map((c) => String(c[0]));
        const latencyLines = allLogs.filter((l) => l.startsWith('[VoiceLatency] '));
        expect(latencyLines.length).toBeGreaterThanOrEqual(3);
        const v4Latency = JSON.parse(latencyLines[1].replace(/^\[VoiceLatency\]\s*/, ''));
        expect(v4Latency).toEqual(
          expect.objectContaining({
            model: 'bulbul:v4-flash',
            speaker: 'simran_en_customer',
            language: 'en-IN',
            geminiDurationMs: 18,
            shouldHangup: false,
          }),
        );
        expect(allLogs.join('\n')).not.toContain(secretKey);

        // 4. VoiceCallingService.updateSettings rejects unverified Gujarati V4 preset and accepts verified V4 Hindi/English
        const settingsRepo = createMockRepo([
          {
            id: 'set-upd-1',
            provider: 'twilio',
            speakingSpeed: 1.0,
            workingHoursStart: '09:00',
            workingHoursEnd: '21:00',
            timezone: 'Asia/Kolkata',
            extraConfig: {
              personaMode: 'jarvis_bde',
              customNote: 'keep-me',
            },
          },
        ]);
        const svc = new VoiceCallingService(
          createMockRepo() as never,
          createMockRepo() as never,
          settingsRepo as never,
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

        await expect(
          svc.updateSettings({ extraConfig: { sarvamModel: 'bulbul:v99' } }),
        ).rejects.toThrow('Unsupported Sarvam TTS model');

        await expect(
          svc.updateSettings({ extraConfig: { sarvamModel: 'bulbul:v4-flash', sarvamSpeaker: 'priya' } }),
        ).rejects.toThrow('legacy Bulbul V3 voice ID');

        await expect(
          svc.updateSettings({ extraConfig: { sarvamModel: 'bulbul:v4-flash', sarvamSpeaker: 'simran_gu_conversational' } }),
        ).rejects.toThrow('Gujarati V4 voice not yet verified. Please use Bulbul V3 + Priya.');

        const updatedV4 = await svc.updateSettings({
          extraConfig: { sarvamModel: 'bulbul:v4-flash', sarvamSpeaker: 'kavya_hi_conversational' },
        });
        expect(updatedV4.extraConfig).toMatchObject({
          personaMode: 'jarvis_bde',
          customNote: 'keep-me',
          sarvamModel: 'bulbul:v4-flash',
          sarvamSpeaker: 'kavya_hi_conversational',
        });
      } finally {
        global.fetch = origFetch;
        logSpy.mockRestore();
        if (prevKey === undefined) delete process.env.SARVAM_API_KEY;
        else process.env.SARVAM_API_KEY = prevKey;
        if (prevBase === undefined) delete process.env.PUBLIC_BASE_URL;
        else process.env.PUBLIC_BASE_URL = prevBase;
      }
    });
  });

  describe('Phase 15 - STT Preservation, Hindi/Gujarati Parsing, Disambiguation & Human-Level Travel Conversation', () => {
    const createHarness = (geminiGenerate?: jest.Mock) => {
      const callRows: any[] = [];
      const transcriptRows: any[] = [];
      const settingsRows: any[] = [
        {
          id: 'set-p15',
          agentName: 'Aarav',
          greetingMessage: 'Namaste, thank you for calling Jainam Tours & Travellers.',
          provider: 'twilio',
          speakingSpeed: 1.0,
          workingHoursStart: '09:00',
          workingHoursEnd: '21:00',
          timezone: 'Asia/Kolkata',
          extraConfig: {
            personaMode: 'travel_consultant',
            sarvamModel: 'bulbul:v3',
            sarvamSpeaker: 'priya',
          },
        },
      ];
      const contactRows: any[] = [];

      const packagesService = {
        list: jest.fn(async ({ destination }: { destination?: string } = {}) => {
          const catalog = [
            {
              id: 'pkg-goa-1',
              packageCode: 'GOA-4D',
              name: 'Goa Beach Escape',
              destination: 'Goa',
              duration: '4 Days / 3 Nights',
              pricePerPerson: 18000,
              startingPrice: 18000,
              currency: 'INR',
              hotelCategory: '4 star',
              category: 'Family Packages',
              itinerary: [{ title: 'North Goa Beaches' }],
            },
            {
              id: 'pkg-manali-1',
              packageCode: 'MAN-5D',
              name: 'Manali Snow Retreat',
              destination: 'Manali',
              duration: '5 Days / 4 Nights',
              pricePerPerson: 22000,
              startingPrice: 22000,
              currency: 'INR',
              hotelCategory: '4 star',
              category: 'Family Packages',
              itinerary: [{ title: 'Solang Valley' }],
            },
          ];
          if (destination) {
            const matched = catalog.filter((p) => p.destination.toLowerCase() === destination.toLowerCase());
            return { items: matched };
          }
          return { items: catalog };
        }),
        findById: jest.fn(),
      };

      const geminiService = geminiGenerate ? { generateResponse: geminiGenerate } : undefined;
      const aiEngine = new VoiceAiEngineService(packagesService as never, geminiService as never);

      const contactsSvc = {
        list: jest.fn(async ({ search }: { search?: string } = {}) => ({
          items: search
            ? contactRows.filter(
                (c) => String(c.whatsappNumber || '').includes(search) || String(c.phoneE164 || '').includes(search),
              )
            : contactRows,
        })),
        findById: jest.fn(async (id: string) => contactRows.find((c) => c.id === id) || null),
        findAllByPhone: jest.fn(async (phone: string) => contactRows.filter((c) => c.whatsappNumber === phone)),
        findByPhone: jest.fn(async (phone: string) => contactRows.find((c) => c.whatsappNumber === phone) || null),
        create: jest.fn(async (dto: Record<string, unknown>) => {
          const created = { id: `cnt-${contactRows.length + 1}`, whatsappNumber: dto.whatsappNumber, ...dto };
          contactRows.push(created);
          return created;
        }),
        update: jest.fn(async (id: string, dto: Record<string, unknown>) => {
          const row = contactRows.find((c) => c.id === id);
          if (row) Object.assign(row, dto);
          return row;
        }),
      };

      const callRepo = createMockRepo(callRows);
      const transcriptRepo = createMockRepo(transcriptRows);
      const settingsRepo = createMockRepo(settingsRows);
      const followUpsSvc = { create: jest.fn(async (dto: Record<string, unknown>) => ({ id: 'fu-1', ...dto })) };

      const svc = new VoiceCallingService(
        callRepo as never,
        transcriptRepo as never,
        settingsRepo as never,
        createMockRepo() as never,
        createMockRepo() as never,
        new BolnaVoiceProvider(),
        new TwilioVoiceProvider(),
        new PlivoVoiceProvider(),
        aiEngine,
        contactsSvc as never,
        followUpsSvc as never,
        packagesService as never,
      );

      return { svc, aiEngine, callRepo, transcriptRepo, callRows, transcriptRows, contactRows, settingsRows };
    };

    it('Scenario 1: extracts Devanagari "तीन एडल्ट!" accurately, preserves verbatim transcript, and avoids repeating adults question', async () => {
      const { svc, callRepo, transcriptRepo } = createHarness();
      const call = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-1',
        fromPhone: '+919876543210',
      });

      const res = await svc.processCustomerUtterance(call.id, 'तीन एडल्ट!', 0.91);
      expect(res.turn.extractedRequirements.adults).toBe(3);
      expect(res.turn.extractedRequirements.totalTravellers).toBe(3);
      expect(['hi', 'hi-en']).toContain(res.turn.detectedLanguage);
      expect(res.turn.replyText).toMatch(/3\s*एडल्ट|तीन/);
      expect(res.turn.replyText).not.toMatch(/कितने एडल्ट/);

      const savedTranscripts = await transcriptRepo.find({ where: { callId: call.id } });
      const customerTranscript = savedTranscripts.find((t: any) => t.speaker === 'customer');
      expect(customerTranscript?.text).toBe('तीन एडल्ट!');
      expect(customerTranscript?.confidence).toBe(0.91);
      const savedCall = await callRepo.findOne({ where: { id: call.id } });
      expect(savedCall?.intelligenceData?.sttAudit?.[0]).toMatchObject({
        rawSttText: 'तीन एडल्ट!',
        confidence: 0.91,
        confidenceAvailable: true,
        needsClarification: false,
      });
    });

    it('Scenario 2: extracts "सात स्टार होटल चाहिए" as hotelCategory="7 star" without inventing hotelName', async () => {
      const { svc, contactRows } = createHarness();
      const call = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-2',
        fromPhone: '+919876543211',
      });

      const res = await svc.processCustomerUtterance(call.id, 'सात स्टार होटल चाहिए', 0.88);
      expect(res.turn.extractedRequirements.hotelCategory).toBe('7 star');
      expect(res.turn.extractedRequirements.hotelName ?? null).toBeNull();
      expect(res.turn.needsClarification).toBe(false);
      expect(res.turn.replyText).toMatch(/7\s*star/i);
      expect(contactRows[0]?.hotelPreference).toBe('7 star');
    });

    it('Scenario 3: flags ambiguous "Star Utsav hotel" for clarification, never guesses 7-star or jumps to flight booking, and stores null confidence when omitted', async () => {
      const { svc, callRepo, transcriptRepo } = createHarness();
      const call = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-3',
        fromPhone: '+919876543212',
      });

      const res = await svc.processCustomerUtterance(call.id, 'Star Utsav hotel', null);
      expect(res.turn.needsClarification).toBe(true);
      expect(res.turn.uncertainEntities?.[0]).toMatchObject({
        field: 'hotel',
        rawPhrase: 'Star Utsav',
      });
      expect(res.turn.extractedRequirements.hotelName ?? null).toBeNull();
      expect(res.turn.extractedRequirements.hotelCategory ?? null).toBeNull();
      expect(res.turn.replyText).not.toMatch(/Rajkot|Goa|flight|book kar/i);
      expect(res.turn.replyText).toMatch(/seven-star|sevan star|7 star|ख़ास होटल|खास होटल|होटल का नाम/i);

      const savedTranscripts = await transcriptRepo.find({ where: { callId: call.id } });
      const savedCustomer = savedTranscripts.find((t: any) => t.speaker === 'customer');
      expect(savedCustomer?.text).toBe('Star Utsav hotel');
      expect(savedCustomer?.confidence).toBeNull();
      const savedCall = await callRepo.findOne({ where: { id: call.id } });
      expect(savedCall?.intelligenceData?.sttAudit?.[0]).toMatchObject({
        rawSttText: 'Star Utsav hotel',
        confidence: null,
        confidenceAvailable: false,
        needsClarification: true,
      });
    });

    it('Scenario 4: extracts Devanagari budget "मेरा बजट एक लाख रुपये है" as 100000 INR', async () => {
      const { svc, contactRows, transcriptRepo } = createHarness();
      const call = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-4',
        fromPhone: '+919876543213',
      });

      const res = await svc.processCustomerUtterance(call.id, 'मेरा बजट एक लाख रुपये है', 0.9);
      expect(res.turn.extractedRequirements.budget).toBe(100000);
      expect(res.turn.extractedRequirements.budgetCurrency).toBe('INR');
      const savedTranscripts = await transcriptRepo.find({ where: { callId: call.id } });
      expect(savedTranscripts.find((t: any) => t.speaker === 'customer')?.text).toBe('मेरा बजट एक लाख रुपये है');
      expect(contactRows[0]?.budget).toBe(100000);
      expect(res.turn.replyText).toMatch(/1,00,000|बजट/);
    });

    it('Scenario 5: extracts "राजकोट से गोवा जाना है" cleanly into departureCity and destination without re-asking either', async () => {
      const { svc, contactRows } = createHarness();
      const call = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-5',
        fromPhone: '+919876543214',
      });

      const res = await svc.processCustomerUtterance(call.id, 'राजकोट से गोवा जाना है', 0.92);
      expect(res.turn.extractedRequirements.departureCity).toBe('Rajkot');
      expect(res.turn.extractedRequirements.destination).toBe('Goa');
      expect(contactRows[0]?.destination).toBe('Goa');
      expect(contactRows[0]?.specialRequirements).toContain('Departure: Rajkot');
      expect(res.turn.replyText).toContain('Rajkot');
      expect(res.turn.replyText).toContain('Goa');
      expect(res.turn.replyText).not.toMatch(/किस डेस्टिनेशन/);
    });

    it('Scenario 6: handles Gujarati/English mixed speech and replies in Gujarati without re-asking shared slots', async () => {
      const { svc, contactRows } = createHarness();
      const call = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-6',
        fromPhone: '+919876543215',
      });

      const res = await svc.processCustomerUtterance(call.id, 'રાજકોટ થી ગોવા જવું છે, budget 1.5 lakh, 2 એડલ્ટ', 0.89);
      expect(res.turn.extractedRequirements.departureCity).toBe('Rajkot');
      expect(res.turn.extractedRequirements.destination).toBe('Goa');
      expect(res.turn.extractedRequirements.budget).toBe(150000);
      expect(res.turn.extractedRequirements.adults).toBe(2);
      expect(['gu', 'gu-en']).toContain(res.turn.detectedLanguage);
      expect(res.turn.replyText).toMatch(/[\u0A80-\u0AFF]/);
      expect(res.turn.replyText).not.toMatch(/કયા ડેસ્ટિનેશન/);
      expect(contactRows[0]?.destination).toBe('Goa');
      expect(contactRows[0]?.budget).toBe(150000);
    });

    it('Scenario 7: handles customer correcting an earlier answer cleanly ("गोवा नहीं मनाली जाना है, 2 नहीं 4 एडल्ट")', async () => {
      const { svc, contactRows } = createHarness();
      const call = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-7',
        fromPhone: '+919876543216',
      });

      await svc.processCustomerUtterance(call.id, 'गोवा जाना है, 2 एडल्ट, 4 स्टार होटल', 0.9);
      const t2 = await svc.processCustomerUtterance(call.id, 'नहीं गोवा नहीं मनाली जाना है, और 2 नहीं 4 एडल्ट हैं', 0.9);

      expect(t2.turn.extractedRequirements.destination).toBe('Manali');
      expect(t2.turn.extractedRequirements.adults).toBe(4);
      expect(contactRows[0]?.destination).toBe('Manali');
      expect(contactRows[0]?.adults).toBe(4);
      expect(t2.turn.replyText).toContain('Manali');
      expect(t2.turn.replyText).not.toMatch(/Goa/);
    });

    it('Scenario 8: handles vague hotel phrase and low STT confidence (<0.65) without fabricating or saving uncertain values', async () => {
      const { svc } = createHarness();
      const callA = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-8A',
        fromPhone: '+919876543217',
      });
      const vagueRes = await svc.processCustomerUtterance(callA.id, 'कोई अच्छा सा होटल चलेगा', 0.88);
      expect(vagueRes.turn.extractedRequirements.hotelName ?? null).toBeNull();

      const callB = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-8B',
        fromPhone: '+919876543218',
      });
      const lowConfRes = await svc.processCustomerUtterance(callB.id, 'Kutch resort', 0.42);
      expect(lowConfRes.turn.needsClarification).toBe(true);
      expect(lowConfRes.turn.uncertainEntities?.some((e) => e.field === 'speech')).toBe(true);
      expect(lowConfRes.turn.extractedRequirements.hotelName ?? null).toBeNull();
      expect(lowConfRes.turn.replyText).toMatch(/फिर से|दोबारा|repeat|clarity/i);
    });

    it('Scenario 9: handles same information repeated differently without re-asking already captured slots', async () => {
      const { svc } = createHarness();
      const call = await svc.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-P15-9',
        fromPhone: '+919876543219',
      });

      const t1 = await svc.processCustomerUtterance(call.id, 'Goa 3 adults', 0.94);
      expect(t1.turn.extractedRequirements.destination).toBe('Goa');
      expect(t1.turn.extractedRequirements.adults).toBe(3);

      const t2 = await svc.processCustomerUtterance(call.id, 'हम तीन लोग हैं गोवा ट्रिप के लिए', 0.91);
      expect(t2.turn.extractedRequirements.destination).toBe('Goa');
      expect(t2.turn.extractedRequirements.adults).toBe(3);
      expect(t2.turn.replyText).toMatch(/कितने दिन|ट्रिप प्लान/i);
      expect(t2.turn.replyText).not.toMatch(/किस डेस्टिनेशन|कितने एडल्ट/);
    });

    it('Scenario 10: supports structured Gemini JSON updates, blocks premature booking jumps, and aligns Twilio Gather + Sarvam script', async () => {
      const prevGeminiKey = process.env.GEMINI_API_KEY;
      const prevSarvamKey = process.env.SARVAM_API_KEY;
      const prevBaseUrl = process.env.PUBLIC_BASE_URL;
      const origFetch = global.fetch;

      try {
        process.env.GEMINI_API_KEY = 'test-gemini-p15';
        const geminiMock = jest
          .fn()
          // Turn 1: Gemini hallucinates a premature booking jump while core details are missing -> guard blocks & replaces it
          .mockResolvedValueOnce({
            text: JSON.stringify({
              replyText: 'Star Utsav hotel ke sath Rajkot se Goa ki flight book kar dein?',
              confirmedUpdates: { hotelName: '7 Star' },
              needsClarification: false,
            }),
          })
          // Turn 2: Customer interrupts and updates requirements -> structured confirmedUpdates merge cleanly
          .mockResolvedValueOnce({
            text: JSON.stringify({
              replyText: 'जी, दुबई के 6 दिन और 2,00,000 रुपये का बजट नोट कर लिया है। आप किस होटल कैटेगरी को पसंद करेंगे?',
              confirmedUpdates: { destination: 'Dubai', days: 6, budget: 200000 },
              needsClarification: false,
            }),
          });

        const { svc, contactRows } = createHarness(geminiMock);
        const call = await svc.handleInboundCall({
          provider: 'twilio',
          providerCallId: 'CA-P15-10A',
          fromPhone: '+919876543220',
        });

        const t1 = await svc.processCustomerUtterance(call.id, 'गोवा जाना है', 0.93);
        expect(t1.turn.replyText).not.toMatch(/Star Utsav|book kar/i);
        expect(t1.turn.extractedRequirements.hotelName ?? null).toBeNull();
        expect(t1.turn.extractedRequirements.hotelCategory).toBe('7 star');

        const t2 = await svc.processCustomerUtterance(call.id, 'अरे रुको, गोवा नहीं दुबई 6 दिन और बजट दो लाख कर दो', 0.93);
        expect(t2.turn.extractedRequirements.destination).toBe('Dubai');
        expect(t2.turn.extractedRequirements.days).toBe(6);
        expect(t2.turn.extractedRequirements.budget).toBe(200000);
        expect(contactRows[0]?.destination).toBe('Dubai');

        // Verify Gemini was asked for application/json
        expect(geminiMock.mock.calls[0][0].responseMimeType).toBe('application/json');

        // Controller webhook check: outbound Hindi call Turn 0 language + non-deprecated <Gather> + omitted Confidence -> null
        process.env.SARVAM_API_KEY = 'test-sarvam-p15';
        process.env.PUBLIC_BASE_URL = 'https://example.test';
        delete process.env.GEMINI_API_KEY;
        const sarvamLangCalls: string[] = [];
        global.fetch = jest.fn(async (_url: unknown, init?: { body?: string }) => {
          const parsed = JSON.parse(String(init?.body || '{}')) as { target_language_code?: string };
          if (parsed.target_language_code) sarvamLangCalls.push(parsed.target_language_code);
          return {
            ok: true,
            status: 200,
            json: async () => ({ audios: [Buffer.from('RIFFdemo').toString('base64')] }),
          } as Response;
        }) as never;

        const wHarness = createHarness();
        const outboundCall = await wHarness.svc.handleInboundCall({
          provider: 'twilio',
          providerCallId: 'CA-P15-OUT',
          fromPhone: '+919876543221',
        });
        await wHarness.callRepo.save({ ...outboundCall, language: 'hi' });
        const controller = new VoiceCallingController(wHarness.svc as never, {} as never);
        const mkRes = () => {
          const out: { body?: string } = {};
          const res = {
            status: () => res,
            type: () => res,
            send: (b: string) => {
              out.body = b;
              return out;
            },
          };
          return { res, out };
        };

        // Turn 0 on Hindi call emits language="hi-IN", experimental_conversations, domain hints, no enhanced="true"
        const turn0 = mkRes();
        await controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'sig' },
          { CallSid: 'CA-P15-OUT', CallStatus: 'in-progress', SpeechResult: '' },
          { query: {} } as never,
          turn0.res as never,
        );
        expect(turn0.out.body).toContain('language="hi-IN"');
        expect(turn0.out.body).toContain('speechModel="experimental_conversations"');
        expect(turn0.out.body).toContain('hints="');
        expect(turn0.out.body).not.toContain('enhanced="true"');
        expect(turn0.out.body).not.toContain('phone_call');

        // Turn 1 with omitted Confidence preserves null confidence and aligns Sarvam TTS language to hi-IN
        const turn1 = mkRes();
        await controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'sig' },
          { CallSid: 'CA-P15-OUT', CallStatus: 'in-progress', SpeechResult: 'सात स्टार होटल चाहिए', From: '+919876543221' },
          { query: {} } as never,
          turn1.res as never,
        );
        expect(sarvamLangCalls).toContain('hi-IN');
        const wTranscripts = await wHarness.transcriptRepo.find({ where: { callId: outboundCall.id } });
        const savedTx = wTranscripts.find((t: any) => t.speaker === 'customer');
        expect(savedTx?.text).toBe('सात स्टार होटल चाहिए');
        expect(savedTx?.confidence).toBeNull();
        const wCall = await wHarness.callRepo.findOne({ where: { id: outboundCall.id } });
        expect(wCall?.intelligenceData?.sttAudit?.[0]?.confidence).toBeNull();
      } finally {
        global.fetch = origFetch;
        if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevGeminiKey;
        if (prevSarvamKey === undefined) delete process.env.SARVAM_API_KEY;
        else process.env.SARVAM_API_KEY = prevSarvamKey;
        if (prevBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
        else process.env.PUBLIC_BASE_URL = prevBaseUrl;
      }
    });

    it('rejects truncated Gemini JSON preambles like "Here is the JSON requested" and "Here is"', () => {
      const engine = new VoiceAiEngineService();
      const ambiguity = { uncertainEntities: [], needsClarification: false };

      const p1 = (engine as any).parseStructuredGeminiPayload('Here is the JSON requested', ambiguity);
      expect(p1.replyText).toBe('');

      const p2 = (engine as any).parseStructuredGeminiPayload('Here is', ambiguity);
      expect(p2.replyText).toBe('');

      const p3 = (engine as any).parseStructuredGeminiPayload(
        'Here is the JSON requested:\n```json\n{"replyText": "Namaste! Kahan jaana hai?", "confirmedUpdates": {}}\n```',
        ambiguity,
      );
      expect(p3.replyText).toBe('Namaste! Kahan jaana hai?');
    });

    it('uses thinkingBudget=0 and falls back to Hindi when BDE Gemini replies in pure English for hi-en input', async () => {
      const prevKey = process.env.GEMINI_API_KEY;
      process.env.GEMINI_API_KEY = 'test-gemini-key';
      try {
        const generateResponse = jest.fn().mockResolvedValue({
          text: "Hi there! Plans depend entirely on what you're building, whether it's custom software, AI, or mobile apps.",
        });
        const engine = new VoiceAiEngineService(undefined, { generateResponse } as never);
        const res = await engine.processTurn({
          call: {
            id: 'call-bde-lang-1',
            language: 'en',
            conversationStage: 'greeting',
            extractedRequirements: {},
          } as never,
          utterance: 'Aapke paas kaunse kaunse plan hai? Hello, hello.',
          history: [],
          settings: {
            agentName: 'Priya',
            extraConfig: { personaMode: 'jarvis_bde' },
          } as never,
        });

        expect(generateResponse).toHaveBeenCalledWith(
          expect.objectContaining({
            thinkingBudget: 0,
            timeoutMs: 2000,
            systemPrompt: expect.stringContaining('CRITICAL LANGUAGE RULE'),
          }),
        );
        expect(res.detectedLanguage).toBe('hi-en');
        expect(res.replyText).not.toContain('Hi there! Plans depend entirely');
        expect(res.replyText).toMatch(/aap|hamari|jarvis|dhanyavaad|kya|bata/i);
      } finally {
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevKey;
      }
    });

    it('answers general package questions immediately even when travel_packages is empty and contact has prior destination', async () => {
      const mockPackages = { list: jest.fn().mockResolvedValue({ items: [] }) };
      const engine = new VoiceAiEngineService(mockPackages as never);
      const res = await engine.processTurn({
        call: {
          id: 'call-pkg-empty-1',
          language: 'en',
          conversationStage: 'greeting',
          extractedRequirements: {},
        } as never,
        utterance: 'Aapke paas kaunsa kaunsa package hai?',
        history: [],
        contact: { destination: 'Singapore' } as never,
        settings: {
          agentName: 'Jainam AI',
          extraConfig: { personaMode: 'travel' },
        } as never,
      });

      expect(res.geminiMs).toBe(0);
      expect(res.detectedLanguage).toBe('hi-en');
      expect(res.replyText).toContain('गोवा');
      expect(res.replyText).toContain('दुबई');
    });
  });
});
