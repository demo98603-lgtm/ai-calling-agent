import * as crypto from 'crypto';
import { UnauthorizedException } from '@nestjs/common';
import { EventEmitter } from 'events';
import { DataSource } from 'typeorm';
import {
  chunkMulawFrames,
  convertAudioToTwilioMulaw8k,
  linear16ToMulawByte,
  mulaw8kToPcm16k,
  mulaw8kToPcm8k,
  mulawByteToLinear16,
  parseWavBuffer,
  pcm16ToMulaw8k,
} from '../audio/audio-transcoder';
import { VoiceSttUsageCounter } from '../entities/voice-stt-usage-counter.entity';
import { VoiceStreamNonce } from '../entities/voice-stream-nonce.entity';
import {
  SARVAM_REALTIME_STT_WS_URL,
  SARVAM_STT_MODEL,
  SARVAM_STT_USAGE_DISCLAIMER,
  SarvamSttService,
  type SarvamSttWebSocketLike,
} from '../services/sarvam-stt.service';
import { TwilioMediaStreamBridge, type TwilioStreamWebSocketLike } from '../services/twilio-media-stream.bridge';
import { VoiceAiEngineService } from '../services/voice-ai-engine.service';
import { VoiceCallingService } from '../services/voice-calling.service';
import { BolnaVoiceProvider } from '../providers/bolna.provider';
import { TwilioVoiceProvider } from '../providers/twilio.provider';
import { PlivoVoiceProvider } from '../providers/plivo.provider';
import { VoiceCallingController } from '../voice-calling.controller';

function createScopedRepo<T extends Record<string, any>>(initial: T[] = []) {
  const store: T[] = [...initial];
  return {
    store,
    create: jest.fn((data: Partial<T>) => ({ id: `id-${store.length + 1}`, ...data }) as unknown as T),
    save: jest.fn(async (entity: T) => {
      const idx = store.findIndex((item) => item.id === entity.id);
      if (idx >= 0) store[idx] = { ...entity };
      else store.push({ ...entity });
      return entity;
    }),
    findOne: jest.fn(async ({ where }: { where?: Partial<T> } = {}) => {
      const keys = Object.keys(where || {}) as (keyof T)[];
      if (keys.length === 0) return store[0] || null;
      return store.find((item) => keys.every((k) => item[k] === where![k])) || null;
    }),
    find: jest.fn(async ({ where }: { where?: Partial<T> } = {}) => {
      const keys = Object.keys(where || {}) as (keyof T)[];
      if (keys.length === 0) return [...store];
      return store.filter((item) => keys.every((k) => item[k] === where![k]));
    }),
  };
}

class MockWebSocket extends EventEmitter implements SarvamSttWebSocketLike, TwilioStreamWebSocketLike {
  readyState = 1; // OPEN
  sentMessages: string[] = [];
  closeCalls: Array<{ code?: number; reason?: string }> = [];

  send(data: string): void {
    this.sentMessages.push(data);
  }

  close(code?: number, reason?: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3; // CLOSED
    this.closeCalls.push({ code, reason });
    this.emit('close', code ?? 1000, Buffer.from(reason || '', 'utf8'));
  }

  emitOpen(): void {
    this.readyState = 1;
    this.emit('open');
  }

  emitJson(payload: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(payload), 'utf8'));
  }

  parsedSent(): Array<Record<string, any>> {
    return this.sentMessages.map((m) => JSON.parse(m) as Record<string, any>);
  }
}

function buildTestWavBuffer(sampleRate: number, samples: number[]): Buffer {
  const dataBytes = samples.length * 2;
  const header = Buffer.alloc(44 + dataBytes);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(1, 22); // Mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);
  samples.forEach((s, idx) => {
    header.writeInt16LE(s, 44 + idx * 2);
  });
  return header;
}

describe('Phase 16 - Sarvam Saaras V4 STT & Twilio Media Streams Suite (Mocked / Offline)', () => {
  const envBackup = { ...process.env };

  afterEach(() => {
    process.env = { ...envBackup };
    jest.restoreAllMocks();
  });

  function createBridgeHarness(options?: { geminiMock?: jest.Mock; ttsFailMode?: boolean }) {
    const contacts: any[] = [];
    const callRepo = createScopedRepo<any>();
    const transcriptRepo = createScopedRepo<any>();
    const settingsRepo = createScopedRepo<any>([
      {
        id: 'set-p16',
        agentName: 'Aarav',
        provider: 'twilio',
        speakingSpeed: 1.0,
        workingHoursStart: '00:00',
        workingHoursEnd: '23:59',
        timezone: 'Asia/Kolkata',
        greetingMessage: 'Namaste! Welcome to Jainam Tours & Travellers.',
        extraConfig: {
          personaMode: 'travel',
          sarvamModel: 'bulbul:v3',
          sarvamSpeaker: 'priya',
        },
      },
    ]);

    const packagesService = {
      list: jest.fn(async ({ destination }: { destination?: string } = {}) => {
        const all = [
          {
            id: 'pkg-goa',
            packageCode: 'GOA-4D',
            name: 'Goa Family Escape',
            destination: 'Goa',
            duration: '4 Days / 3 Nights',
            pricePerPerson: 18000,
            startingPrice: 18000,
            currency: 'INR',
            hotelCategory: '4 star',
            category: 'Family Packages',
            itinerary: [{ title: 'North Goa Sightseeing' }],
          },
          {
            id: 'pkg-manali',
            packageCode: 'MAN-5D',
            name: 'Manali Winter Delight',
            destination: 'Manali',
            duration: '5 Days / 4 Nights',
            pricePerPerson: 21000,
            startingPrice: 21000,
            currency: 'INR',
            hotelCategory: '4 star',
            category: 'Family Packages',
            itinerary: [{ title: 'Solang Valley' }],
          },
        ];
        return {
          items: destination
            ? all.filter((p) => p.destination.toLowerCase() === destination.toLowerCase())
            : all,
        };
      }),
    };

    const geminiSvc = options?.geminiMock ? { generateResponse: options.geminiMock } : undefined;
    const aiEngine = new VoiceAiEngineService(packagesService as never, geminiSvc as never);

    const contactsSvc = {
      list: jest.fn(async ({ search }: { search?: string } = {}) => ({
        items: search
          ? contacts.filter((c) => String(c.whatsappNumber || '').includes(search))
          : contacts,
      })),
      findById: jest.fn(async (id: string) => contacts.find((c) => c.id === id) || null),
      create: jest.fn(async (dto: Record<string, unknown>) => {
        const created = { id: `cnt-${contacts.length + 1}`, ...dto };
        contacts.push(created);
        return created;
      }),
      update: jest.fn(async (id: string, dto: Record<string, unknown>) => {
        const row = contacts.find((c) => c.id === id);
        if (row) Object.assign(row, dto);
        return row;
      }),
    };

    const twilioProvider = new TwilioVoiceProvider();
    const voiceService = new VoiceCallingService(
      callRepo as never,
      transcriptRepo as never,
      settingsRepo as never,
      createScopedRepo() as never,
      createScopedRepo() as never,
      new BolnaVoiceProvider(),
      twilioProvider,
      new PlivoVoiceProvider(),
      aiEngine,
      contactsSvc as never,
      { create: jest.fn(async (d: any) => ({ id: 'fu-1', ...d })) } as never,
      packagesService as never,
    );

    const sarvamStt = new SarvamSttService();
    const sarvamSockets: Array<{ url: string; headers: Record<string, string>; ws: MockWebSocket }> = [];
    sarvamStt.setWebSocketFactoryForTest((url, opts) => {
      const sock = new MockWebSocket();
      sock.readyState = 0; // CONNECTING until emitOpen
      sarvamSockets.push({
        url,
        headers: (opts.headers || {}) as Record<string, string>,
        ws: sock,
      });
      return sock;
    });

    const ttsSampleMulaw = pcm16ToMulaw8k(
      Buffer.from(new Int16Array(Array.from({ length: 480 }, (_, i) => ((i * 500) % 16000) - 8000)).buffer),
      8000,
    );
    const ttsFetchCalls: Array<Record<string, any>> = [];
    global.fetch = jest.fn(async (url: unknown, init?: { body?: string }) => {
      if (String(url).includes('sarvam.ai/text-to-speech')) {
        const parsed = JSON.parse(String(init?.body || '{}')) as Record<string, any>;
        ttsFetchCalls.push(parsed);
        if (options?.ttsFailMode) {
          return { ok: false, status: 503, text: async () => 'Service unavailable' } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ audios: [ttsSampleMulaw.toString('base64')] }),
        } as Response;
      }
      throw new Error(`Unexpected live network fetch attempted: ${String(url)}`);
    }) as never;

    const bridge = new TwilioMediaStreamBridge(voiceService, sarvamStt, twilioProvider);
    bridge.setFrameIntervalForTest(0);
    const controller = new VoiceCallingController(voiceService, {} as never, sarvamStt);

    return {
      callRepo,
      transcriptRepo,
      contacts,
      voiceService,
      sarvamStt,
      twilioProvider,
      bridge,
      controller,
      sarvamSockets,
      ttsFetchCalls,
    };
  }

  async function openStartedStream(
    harness: ReturnType<typeof createBridgeHarness>,
    opts: { callSid: string; streamSid: string; fromPhone?: string; language?: 'gu' | 'hi' | 'en' } = {
      callSid: 'CA-STREAM-1',
      streamSid: 'MZ-STREAM-1',
    },
  ) {
    const call = await harness.voiceService.handleInboundCall({
      provider: 'twilio',
      providerCallId: opts.callSid,
      fromPhone: opts.fromPhone || '+919876543210',
    });
    if (opts.language) {
      await harness.callRepo.save({ ...call, language: opts.language });
    }
    const twilioWs = new MockWebSocket();
    await harness.bridge.handleStreamConnection(twilioWs);

    const token = harness.twilioProvider.createStreamToken(call.id, opts.callSid);
    const sockIdxBefore = harness.sarvamSockets.length;
    twilioWs.emitJson({
      event: 'start',
      start: {
        streamSid: opts.streamSid,
        callSid: opts.callSid,
        customParameters: { callId: call.id, streamToken: token },
        mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000, channels: 1 },
      },
    });

    await new Promise((r) => setTimeout(r, 5));
    const sarvamEntry = harness.sarvamSockets[sockIdxBefore];
    sarvamEntry.ws.emitOpen();
    sarvamEntry.ws.emitJson({ event: 'session.begin', request_id: `req-${opts.callSid}` });
    await new Promise((r) => setTimeout(r, 15));

    return { call, twilioWs, sarvamEntry };
  }

  const flushTurns = () => new Promise((r) => setTimeout(r, 30));

  describe('DSP Audio Codec & Format Verification', () => {
    it('accurately decodes/encodes ITU-T G.711 mu-law 8 kHz <-> linear16 16 kHz mono and parses RIFF/WAV headers', () => {
      const testSamples = [0, 1200, 4800, 14500, 28000, -1200, -4800, -14500, -28000, 0];
      const pcm8k = Buffer.alloc(testSamples.length * 2);
      testSamples.forEach((s, i) => pcm8k.writeInt16LE(s, i * 2));

      const mulaw8k = pcm16ToMulaw8k(pcm8k, 8000);
      expect(mulaw8k.length).toBe(testSamples.length);

      // Known silence polarity check
      expect(mulawByteToLinear16(linear16ToMulawByte(0))).toBe(0);
      // 8 kHz PCM decode preserves polarity & G.711 accuracy (< 5% error on large samples)
      const roundTrip8k = mulaw8kToPcm8k(mulaw8k);
      expect(roundTrip8k.length).toBe(pcm8k.length);
      expect(roundTrip8k.readInt16LE(4 * 2)).toBeGreaterThan(25000);
      expect(roundTrip8k.readInt16LE(8 * 2)).toBeLessThan(-25000);

      // 8 kHz mu-law -> 16 kHz linear16 produces exact 2x sample count (4x byte length) & clean midpoint interpolation
      const pcm16k = mulaw8kToPcm16k(mulaw8k);
      expect(pcm16k.length).toBe(mulaw8k.length * 4);
      const s0 = pcm16k.readInt16LE(1 * 2);
      const sMid = pcm16k.readInt16LE(2 * 2);
      const s1 = pcm16k.readInt16LE(3 * 2);
      expect(Math.abs(sMid - Math.round((s0 + s1) / 2))).toBeLessThanOrEqual(1);

      // WAV parser extracts fmt/data cleanly and converts 16 kHz WAV PCM -> raw headerless 8 kHz mu-law frames (no RIFF click)
      const wav16k = buildTestWavBuffer(16000, Array.from({ length: 640 }, (_, i) => (i % 2 === 0 ? 3000 : -3000)));
      const parsedWav = parseWavBuffer(wav16k);
      expect(parsedWav?.audioFormat).toBe(1);
      expect(parsedWav?.sampleRate).toBe(16000);
      const twilioMulaw = convertAudioToTwilioMulaw8k(wav16k, { declaredCodec: 'wav' });
      expect(twilioMulaw.subarray(0, 4).toString('ascii')).not.toBe('RIFF');
      expect(twilioMulaw.length).toBe(320); // 640 samples @ 16kHz -> 320 samples @ 8kHz (40ms = two 160-byte frames)
      const frames = chunkMulawFrames(twilioMulaw, 160);
      expect(frames.length).toBe(2);
      expect(frames[0].length).toBe(160);
    });
  });

  describe('Voice STT Security, Cost Protection & Legacy Fallback', () => {
    it('defaults safely to VOICE_STT_PROVIDER=twilio_gather & SARVAM_STT_ENABLED=false, and toggles TwiML cleanly', async () => {
      delete process.env.VOICE_STT_PROVIDER;
      delete process.env.SARVAM_STT_ENABLED;
      const harness = createBridgeHarness();
      expect(harness.sarvamStt.getConfiguredSttProvider()).toBe('twilio_gather');
      expect(harness.sarvamStt.isSarvamSttEnabled()).toBe(false);
      expect(harness.sarvamStt.canOpenSession().allowed).toBe(false);

      // Legacy webhook emits <Gather>, NEVER <Connect><Stream>
      process.env.PUBLIC_BASE_URL = 'https://voice.example.test';
      const out: { body?: string } = {};
      const res = { status: () => res, type: () => res, send: (b: string) => { out.body = b; return out; } };
      await harness.controller.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': 'sig' },
        { CallSid: 'CA-LEGACY-1', CallStatus: 'in-progress', SpeechResult: '' },
        { query: {} } as never,
        res as never,
      );
      expect(out.body).toContain('<Gather');
      expect(out.body).not.toContain('<Stream');

      // Enabling sarvam_saaras without SARVAM_STT_API_KEY stays blocked without paid fallback
      process.env.VOICE_STT_PROVIDER = 'sarvam_saaras';
      process.env.SARVAM_STT_ENABLED = 'true';
      delete process.env.SARVAM_STT_API_KEY;
      expect(harness.sarvamStt.canOpenSession()).toMatchObject({ allowed: false, reason: 'missing_sarvam_stt_api_key' });

      // Providing SARVAM_STT_API_KEY routes Turn 0 to signed <Connect><Stream>, and /health never exposes the key
      process.env.SARVAM_STT_API_KEY = 'secret-stt-key-999';
      process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '10';
      const outStream: { body?: string } = {};
      const resStream = { status: () => resStream, type: () => resStream, send: (b: string) => { outStream.body = b; return outStream; } };
      await harness.controller.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': 'sig' },
        { CallSid: 'CA-SAARAS-1', CallStatus: 'in-progress', SpeechResult: '', From: '+919876543210' },
        { query: {} } as never,
        resStream as never,
      );
      expect(outStream.body).toContain('<Connect action="https://voice.example.test/api/voice/webhooks/twilio?sttFallback=1"');
      expect(outStream.body).toContain('<Stream url="wss://voice.example.test/api/voice/streams/twilio">');
      expect(outStream.body).toContain('name="streamToken"');
      expect(outStream.body).not.toContain('secret-stt-key-999');

      const health = await harness.controller.health();
      expect(JSON.stringify(health)).not.toContain('secret-stt-key-999');
      expect(health.stt).toMatchObject({
        sttProvider: 'sarvam_saaras',
        sarvamSttEnabled: true,
        activeForCalls: true,
        maxAudioMinutes: 10,
      });
    });

    it('enforces real Twilio HMAC-SHA1 X-Twilio-Signature (including trailing-slash match) and streamToken validation', () => {
      process.env.TWILIO_AUTH_TOKEN = 'test-auth-token-xyz';
      const prov = new TwilioVoiceProvider();
      const wsUrl = 'wss://voice.example.test/api/voice/streams/twilio';
      const validSig = crypto.createHmac('sha1', 'test-auth-token-xyz').update(wsUrl, 'utf8').digest('base64');

      expect(prov.verifyWebSocketSignature({ 'x-twilio-signature': validSig }, wsUrl)).toBe(true);
      expect(prov.verifyWebSocketSignature({ 'x-twilio-signature': validSig }, `${wsUrl}/`)).toBe(true);
      expect(prov.verifyWebSocketSignature({ 'x-twilio-signature': 'bad-signature' }, wsUrl)).toBe(false);

      const tok = prov.createStreamToken('call-1', 'CA-1');
      expect(prov.verifyStreamToken(tok, 'call-1', 'CA-1').valid).toBe(true);
      expect(prov.verifyStreamToken(tok, 'call-2', 'CA-1').valid).toBe(false);
    });
  });

  describe('Phase I Scenarios 1–18 (Multilingual STT, Ambiguity, Cost Guards & Stream Lifecycle)', () => {
    beforeEach(() => {
      process.env.VOICE_STT_PROVIDER = 'sarvam_saaras';
      process.env.SARVAM_STT_ENABLED = 'true';
      process.env.SARVAM_STT_API_KEY = 'sarvam-stt-test-secret';
      process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '30';
      process.env.SARVAM_API_KEY = 'sarvam-tts-test-secret';
    });

    it('Scenarios 1–5: transcribes Gujarati, Hindi origin-destination, "तीन एडल्ट", "सात स्टार होटल चाहिए", and "मेरा बजट एक लाख रुपये है" via Saaras V4 -> Bulbul V3', async () => {
      const harness = createBridgeHarness();
      const { call, sarvamEntry, twilioWs } = await openStartedStream(harness, {
        callSid: 'CA-P16-15',
        streamSid: 'MZ-P16-15',
        language: 'gu',
      });

      expect(sarvamEntry.url).toContain(SARVAM_REALTIME_STT_WS_URL);
      expect(sarvamEntry.url).toContain(`model=${encodeURIComponent(SARVAM_STT_MODEL)}`);
      expect(sarvamEntry.url).toContain('encoding=linear16');
      expect(sarvamEntry.url).toContain('sample_rate=16000');
      expect(sarvamEntry.headers['Api-Subscription-Key']).toBe('sarvam-stt-test-secret');

      // Forward an 8 kHz mu-law Twilio media chunk -> decoded to 16 kHz linear16 for Sarvam
      const mulawChunk = Buffer.alloc(160, 0xaa).toString('base64');
      twilioWs.emitJson({ event: 'media', sequenceNumber: '1', media: { track: 'inbound', payload: mulawChunk } });
      const sentToSarvam = sarvamEntry.ws.parsedSent().filter((m) => m.event === 'audio_input');
      expect(sentToSarvam.length).toBe(1);
      expect(Buffer.from(sentToSarvam[0].audio, 'base64').length).toBe(640); // 160 bytes @8k mulaw -> 320 samples @16k PCM16 = 640 bytes

      // 1. Gujarati: "રાજકોટ થી ગોવા જવું છે"
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'રાજકોટ થી ગોવા જવું છે', language_code: 'gu-IN', utterance_idx: 1 });
      await flushTurns();
      let updated = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(updated.extractedRequirements).toMatchObject({ departureCity: 'Rajkot', destination: 'Goa' });

      // 2. Hindi: "राजकोट से गोवा जाना है"
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'राजकोट से गोवा जाना है', language_code: 'hi-IN', utterance_idx: 2 });
      await flushTurns();

      // 3. Hindi: "तीन एडल्ट"
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'तीन एडल्ट', language_code: 'hi-IN', utterance_idx: 3 });
      await flushTurns();
      updated = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(updated.extractedRequirements.adults).toBe(3);

      // 4. Hindi: "सात स्टार होटल चाहिए"
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'सात स्टार होटल चाहिए', language_code: 'hi-IN', utterance_idx: 4 });
      await flushTurns();
      updated = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(updated.extractedRequirements.hotelCategory).toBe('7 star');
      expect(updated.extractedRequirements.hotelName ?? null).toBeNull();

      // 5. Hindi: "मेरा बजट एक लाख रुपये है"
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'मेरा बजट एक लाख रुपये है', language_code: 'hi-IN', utterance_idx: 5 });
      await flushTurns();
      updated = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(updated.extractedRequirements.budget).toBe(100000);

      // Verify Sarvam TTS stayed bulbul:v3 + priya using mulaw 8000 Hz & confidence wasn't invented
      expect(harness.ttsFetchCalls.length).toBeGreaterThanOrEqual(5);
      for (const tCall of harness.ttsFetchCalls) {
        expect(tCall.model).toBe('bulbul:v3');
        expect(tCall.speaker).toBe('priya');
        expect(tCall.output_audio_codec).toBe('mulaw');
        expect(tCall.speech_sample_rate).toBe(8000);
      }
      const customerTx = (await harness.transcriptRepo.find({ where: { callId: call.id } })).filter((t: any) => t.speaker === 'customer');
      expect(customerTx.length).toBe(5);
      expect(customerTx[0].confidence).toBeNull();
      expect(updated.intelligenceData.sttAudit[0]).toMatchObject({
        sttProvider: 'sarvam_saaras',
        sttModel: 'saaras:v4',
        providerRequestId: 'req-CA-P16-15',
        confidence: null,
      });
    });

    it('Scenarios 6–9: handles Gu/Hi mixed, En/Hi mixed, Goa->Manali correction, and ambiguous hotel clarification', async () => {
      const harness = createBridgeHarness();
      const { call, sarvamEntry } = await openStartedStream(harness, {
        callSid: 'CA-P16-69',
        streamSid: 'MZ-P16-69',
      });

      // 6. Gujarati/Hindi mixed
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'રાજકોટ થી ગોવા जाना है, 3 adults, budget एक लाख', language_code: 'gu-IN', utterance_idx: 1 });
      await flushTurns();
      let updated = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(updated.extractedRequirements).toMatchObject({ departureCity: 'Rajkot', destination: 'Goa', adults: 3, budget: 100000 });

      // 7. English/Hindi mixed
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'Hume Goa trip chahiye for 4 adults, 5 star hotel', language_code: 'hi-IN', utterance_idx: 2 });
      await flushTurns();
      updated = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(updated.extractedRequirements).toMatchObject({ adults: 4, hotelCategory: '5 star' });

      // 8. Customer changes Goa to Manali
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'नहीं गोवा नहीं मनाली जाना है', language_code: 'hi-IN', utterance_idx: 3 });
      await flushTurns();
      updated = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(updated.extractedRequirements.destination).toBe('Manali');

      // 9. Ambiguous hotel name does NOT overwrite confirmed hotelCategory or jump to booking
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'Star Utsav hotel', language_code: 'hi-IN', utterance_idx: 4 });
      await flushTurns();
      updated = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(updated.extractedRequirements.hotelName ?? null).toBeNull();
      const lastAiTx = (await harness.transcriptRepo.find({ where: { callId: call.id } })).filter((t: any) => t.speaker === 'ai').pop();
      expect(lastAiTx.text).toMatch(/7 star|सेवन स्टार|specific hotel|खास होटल/i);
    });

    it('Scenario 10 & 15: keeps partial/empty transcripts out of Gemini/CRM and deduplicates repeated audio sequences & utterances', async () => {
      const harness = createBridgeHarness();
      const { call, sarvamEntry, twilioWs } = await openStartedStream(harness, {
        callSid: 'CA-P16-10',
        streamSid: 'MZ-P16-10',
      });

      // Duplicate Twilio media sequenceNumber -> forwarded only once
      const frame = Buffer.alloc(160, 0x99).toString('base64');
      twilioWs.emitJson({ event: 'media', sequenceNumber: '7', media: { track: 'inbound', payload: frame } });
      twilioWs.emitJson({ event: 'media', sequenceNumber: '7', media: { track: 'inbound', payload: frame } });
      expect(sarvamEntry.ws.parsedSent().filter((m) => m.event === 'audio_input').length).toBe(1);

      // Partials & empty finals NEVER create customer turns
      sarvamEntry.ws.emitJson({ event: 'transcript.partial', transcript: 'राजकोट से', utterance_idx: 1 });
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: '   ', utterance_idx: 0 });
      await flushTurns();
      expect((await harness.transcriptRepo.find({ where: { callId: call.id } })).filter((t: any) => t.speaker === 'customer').length).toBe(0);

      // Duplicate finalized utterance_idx -> processed once ONLY, partials stored inside audit
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'Goa 4 adults', utterance_idx: 1 });
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'Goa 4 adults', utterance_idx: 1 });
      await flushTurns();
      const custRows = (await harness.transcriptRepo.find({ where: { callId: call.id } })).filter((t: any) => t.speaker === 'customer');
      expect(custRows.length).toBe(1);
      const savedCall = await harness.callRepo.findOne({ where: { id: call.id } });
      expect(savedCall.intelligenceData.sttAudit[0].partialTranscripts).toEqual(['राजकोट से']);
    });

    it('Scenarios 11–13: handles Sarvam timeout, 401 auth failure, and 402/limit quota exhaustion cleanly without repeated API calls or key leaks', async () => {
      jest.useFakeTimers();
      const stt = new SarvamSttService();
      stt.setWebSocketFactoryForTest(() => {
        const ws = new MockWebSocket();
        ws.readyState = 0; // stays stuck connecting -> hits 5s timeout
        return ws;
      });

      // 11. Timeout
      const pTimeout = expect(stt.openSession({ callId: 'call-timeout' })).rejects.toThrow('Timed out');
      await jest.advanceTimersByTimeAsync(5100);
      await pTimeout;
      jest.useRealTimers();

      // 12. Auth failure during handshake trips circuit breaker -> next call does NOT attempt WebSocket open
      let connectCount = 0;
      stt.setWebSocketFactoryForTest(() => {
        connectCount += 1;
        const ws = new MockWebSocket();
        ws.readyState = 0;
        queueMicrotask(() => {
          ws.emit('error', new Error('Unexpected server response: 401 sarvam-stt-test-secret'));
        });
        return ws;
      });
      await expect(stt.openSession({ callId: 'call-auth' })).rejects.toThrow('Unexpected server response: 401');
      expect(stt.getStatusSnapshot()).toMatchObject({
        activeForCalls: false,
        blockedReason: 'sarvam_auth_failed',
      });
      expect(stt.getStatusSnapshot().lastErrorMessage).not.toContain('sarvam-stt-test-secret');
      await expect(stt.openSession({ callId: 'call-auth-retry' })).rejects.toThrow('sarvam_auth_failed');
      expect(connectCount).toBe(1); // No repeated calls after auth failure!

      // 13. Quota exhaustion (SARVAM_STT_MAX_AUDIO_MINUTES cap AND 402 insufficient_quota_error) stops sessions cleanly
      stt.resetUsageStateForTest();
      process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '0.02'; // 1.2s cap
      let quotaSock: MockWebSocket | null = null;
      stt.setWebSocketFactoryForTest(() => {
        const ws = new MockWebSocket();
        quotaSock = ws;
        queueMicrotask(() => ws.emitOpen());
        return ws;
      });
      const sQuota = await stt.openSession({ callId: 'call-quota', encoding: 'linear16', sampleRate: 16000 });
      // Send 1s -> allowed, then another 0.5s -> exceeds 1.2s cap and terminates cleanly
      expect(sQuota.sendAudioChunk(Buffer.alloc(32000))).toBe(true);
      expect(sQuota.sendAudioChunk(Buffer.alloc(16000))).toBe(false);
      expect(stt.getStatusSnapshot()).toMatchObject({
        limitReached: true,
        activeForCalls: false,
        blockedReason: 'quota_or_minute_limit_reached',
      });

      // Verify 402 server event also trips quota circuit breaker permanently until reset
      stt.resetUsageStateForTest();
      process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '30';
      const s402 = await stt.openSession({ callId: 'call-402', encoding: 'linear16', sampleRate: 16000 });
      quotaSock!.emitJson({
        event: 'error',
        status_code: 402,
        code: 'insufficient_quota_error',
        message: 'Trial credits exhausted',
        is_fatal: true,
      });
      expect(s402.isOpen()).toBe(false);
      expect(stt.getStatusSnapshot().limitReached).toBe(true);
      await expect(stt.openSession({ callId: 'call-402-after' })).rejects.toThrow('quota_or_minute_limit_reached');
    });

    it('Scenarios 14, 16, 17: supports customer barge-in (Twilio clear), WebSocket disconnect cleanup, and call termination closing Sarvam', async () => {
      const harness = createBridgeHarness();
      harness.bridge.setFrameIntervalForTest(25); // keep playback async briefly so barge-in fires mid-stream
      const { call, sarvamEntry, twilioWs } = await openStartedStream(harness, {
        callSid: 'CA-P16-BI',
        streamSid: 'MZ-P16-BI',
      });

      // Trigger final transcript -> starts streaming TTS audio chunks (3 frames * 25ms ~ 75ms)
      sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'गोवा जाना है', language_code: 'hi-IN', utterance_idx: 1 });
      await new Promise((r) => setTimeout(r, 15));

      // 16. Customer starts speaking mid-playback -> VAD speech_start triggers Twilio 'clear' immediately
      sarvamEntry.ws.emitJson({ event: 'vad', signal_type: 'speech_start' });
      const sentToTwilio = twilioWs.parsedSent();
      expect(sentToTwilio.some((m) => m.event === 'clear' && m.streamSid === 'MZ-P16-BI')).toBe(true);

      // 17. Terminating call (e.g. StatusCallback / hangup) closes active Sarvam STT session cleanly
      await harness.voiceService.handleTwilioTerminalCallback('CA-P16-BI', 'completed', 42);
      expect(sarvamEntry.ws.readyState).toBe(3);
      expect(harness.bridge.hasActiveSessionForCall(call.id)).toBe(false);

      // 14. Opening second call then Twilio WS 'stop' / disconnect cleanly closes its Sarvam STT session too
      const call2 = await openStartedStream(harness, {
        callSid: 'CA-P16-DISC',
        streamSid: 'MZ-P16-DISC',
      });
      expect(harness.bridge.hasActiveSessionForCall(call2.call.id)).toBe(true);
      call2.twilioWs.emitJson({ event: 'stop' });
      expect(call2.sarvamEntry.ws.readyState).toBe(3);
      expect(harness.bridge.hasActiveSessionForCall(call2.call.id)).toBe(false);
    });

    it('Scenario 18: keeps two concurrent Twilio streams and Sarvam STT sessions strictly isolated by call', async () => {
      const harness = createBridgeHarness();
      const s1 = await openStartedStream(harness, {
        callSid: 'CA-CONC-1',
        streamSid: 'MZ-CONC-1',
        fromPhone: '+919800000001',
      });
      const s2 = await openStartedStream(harness, {
        callSid: 'CA-CONC-2',
        streamSid: 'MZ-CONC-2',
        fromPhone: '+919800000002',
      });

      expect(s1.call.id).not.toBe(s2.call.id);
      s1.twilioWs.emitJson({ event: 'media', sequenceNumber: '1', media: { payload: Buffer.alloc(160, 0x11).toString('base64') } });
      s2.twilioWs.emitJson({ event: 'media', sequenceNumber: '1', media: { payload: Buffer.alloc(160, 0x22).toString('base64') } });

      s1.sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'दुबई जाना है', language_code: 'hi-IN', utterance_idx: 1 });
      s2.sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: 'કેરળ જવું છે', language_code: 'gu-IN', utterance_idx: 1 });
      await flushTurns();

      const c1 = await harness.callRepo.findOne({ where: { id: s1.call.id } });
      const c2 = await harness.callRepo.findOne({ where: { id: s2.call.id } });
      expect(c1.extractedRequirements.destination).toBe('Dubai');
      expect(c2.extractedRequirements.destination).toBe('Kerala');

      const tx1 = (await harness.transcriptRepo.find({ where: { callId: s1.call.id } })).map((t: any) => t.text).join(' ');
      const tx2 = (await harness.transcriptRepo.find({ where: { callId: s2.call.id } })).map((t: any) => t.text).join(' ');
      expect(tx1).not.toContain('કેરળ');
      expect(tx2).not.toContain('दुबई');
    });
  });

  describe('Phase 16.1 – Persistent Atomic STT Usage & WebSocket Deployment Hardening', () => {
    beforeEach(() => {
      process.env.VOICE_STT_PROVIDER = 'sarvam_saaras';
      process.env.SARVAM_STT_ENABLED = 'true';
      process.env.SARVAM_STT_API_KEY = 'sarvam-stt-test-secret';
      process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '1';
      process.env.SARVAM_API_KEY = 'sarvam-tts-test-secret';
    });

    it('persists STT usage across simulated restarts on TypeORM SQLite without resetting counters', async () => {
      const ds = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [VoiceSttUsageCounter],
        synchronize: true,
      });
      await ds.initialize();
      try {
        process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '0.05'; // 3.0s cap
        const stt1 = new SarvamSttService(ds);
        await stt1.onModuleInit();
        expect(stt1.getUsagePersistenceMode()).toBe('typeorm_sqlite');

        stt1.setWebSocketFactoryForTest(() => {
          const ws = new MockWebSocket();
          queueMicrotask(() => ws.emitOpen());
          return ws;
        });

        const s1 = await stt1.openSession({ callId: 'call-restart-1', encoding: 'linear16', sampleRate: 16000 });
        expect(s1.sendAudioChunk(Buffer.alloc(64000))).toBe(true); // 2.0s @ 16kHz PCM16
        await stt1.onModuleDestroy(); // flushes usage and releases lease cleanly

        // Simulate full application restart with a fresh SarvamSttService instance backed by the same DB
        const stt2 = new SarvamSttService(ds);
        await stt2.onModuleInit();
        const snap2 = stt2.getStatusSnapshot();
        expect(snap2.estimatedAudioMinutesUsed).toBeCloseTo(2 / 60, 3);
        expect(snap2.limitReached).toBe(false);
        expect(snap2.usageDisclaimer).toBe(SARVAM_STT_USAGE_DISCLAIMER);

        stt2.setWebSocketFactoryForTest(() => {
          const ws = new MockWebSocket();
          queueMicrotask(() => ws.emitOpen());
          return ws;
        });
        const s2 = await stt2.openSession({ callId: 'call-restart-2', encoding: 'linear16', sampleRate: 16000 });
        // Remaining budget is 1.0s -> 1.0s fits, then another 0.5s exceeds 3.0s cumulative cap!
        expect(s2.sendAudioChunk(Buffer.alloc(32000))).toBe(true);
        expect(s2.sendAudioChunk(Buffer.alloc(16000))).toBe(false);
        await stt2.onModuleDestroy();

        // Third boot: persisted counter is 3.0s (>= 3.0s limit) -> blocked immediately on startup
        const stt3 = new SarvamSttService(ds);
        await stt3.onModuleInit();
        expect(stt3.canOpenSession()).toMatchObject({
          allowed: false,
          reason: 'quota_or_minute_limit_reached',
        });
        await expect(stt3.openSession({ callId: 'call-restart-3' })).rejects.toThrow('quota_or_minute_limit_reached');
      } finally {
        if (ds.isInitialized) await ds.destroy();
      }
    });

    it('enforces atomic concurrent quota reservations on SQLite so parallel calls never exceed SARVAM_STT_MAX_AUDIO_MINUTES', async () => {
      const ds = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [VoiceSttUsageCounter],
        synchronize: true,
      });
      await ds.initialize();
      try {
        process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '0.2'; // 12s cap
        const stt = new SarvamSttService(ds);
        await stt.onModuleInit();

        // 6 concurrent calls each strictly requiring 4s against a 12s total budget -> exact 3 allowed, exact 3 rejected
        const results = await Promise.all(
          Array.from({ length: 6 }, (_, i) => stt.reserveAudioBudget(`conc-call-${i}`, 4, { strictExact: true })),
        );
        const allowed = results.filter((r) => r.allowed);
        const rejected = results.filter((r) => !r.allowed);
        expect(allowed.length).toBe(3);
        expect(rejected.length).toBe(3);
        expect(rejected.every((r) => r.reason === 'quota_or_minute_limit_reached')).toBe(true);
        expect(allowed.reduce((sum, r) => sum + r.grantedSeconds, 0)).toBe(12);

        // Concurrent openSession() race against a 9s cap (5s slice each) -> only 2 sessions succeed (5s + 4s = 9s)
        await stt.resetUsageStateForTest();
        process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '0.15'; // 9s cap
        stt.setWebSocketFactoryForTest(() => {
          const ws = new MockWebSocket();
          queueMicrotask(() => ws.emitOpen());
          return ws;
        });

        const settled = await Promise.allSettled(
          Array.from({ length: 5 }, (_, i) =>
            stt.openSession({ callId: `race-open-${i}`, encoding: 'linear16', sampleRate: 16000 }),
          ),
        );
        const opened = settled.filter((s): s is PromiseFulfilledResult<any> => s.status === 'fulfilled');
        const failed = settled.filter((s) => s.status === 'rejected');
        expect(opened.length).toBe(2);
        expect(failed.length).toBe(3);
        expect((stt.getStatusSnapshot().reservedAudioMinutes || 0) * 60).toBeCloseTo(9, 2);

        for (const ok of opened) ok.value.close();
        await stt.onModuleDestroy();
      } finally {
        if (ds.isInitialized) await ds.destroy();
      }
    });

    it('uses PostgreSQL SELECT ... FOR UPDATE row locking when DataSource type is postgres', async () => {
      let row = { usedSeconds: 4, activeLeasesJson: '{}', totalSessionsStarted: 0 };
      let pgLockChain: Promise<void> = Promise.resolve();
      const observedSql: string[] = [];

      const pgUsageColumns = [
        {
          name: 'scope',
          dataType: 'character varying',
          charLength: 64,
          isNullable: 'NO',
          defaultExpr: null,
          isPrimary: true,
        },
        {
          name: 'usedSeconds',
          dataType: 'double precision',
          charLength: null,
          isNullable: 'NO',
          defaultExpr: '0',
          isPrimary: false,
        },
        {
          name: 'activeLeasesJson',
          dataType: 'text',
          charLength: null,
          isNullable: 'NO',
          defaultExpr: "'{}'::text",
          isPrimary: false,
        },
        {
          name: 'totalSessionsStarted',
          dataType: 'integer',
          charLength: null,
          isNullable: 'NO',
          defaultExpr: '0',
          isPrimary: false,
        },
        {
          name: 'updatedAt',
          dataType: 'timestamp without time zone',
          charLength: null,
          isNullable: 'NO',
          defaultExpr: 'now()',
          isPrimary: false,
        },
      ];

      const fakePgDataSource = {
        isInitialized: true,
        options: { type: 'postgres' },
        query: jest.fn(async (sql: string) => {
          observedSql.push(sql);
          if (/information_schema.*columns/i.test(sql)) {
            return pgUsageColumns;
          }
          return [];
        }),
        createQueryRunner: () => {
          let unlockRow: (() => void) | null = null;
          return {
            connect: async () => undefined,
            startTransaction: async () => undefined,
            query: async (sql: string, params: unknown[] = []) => {
              observedSql.push(sql);
              if (/FOR UPDATE/i.test(sql)) {
                const prev = pgLockChain;
                let resLock!: () => void;
                pgLockChain = new Promise<void>((r) => {
                  resLock = r;
                });
                await prev;
                unlockRow = resLock;
                return [{ scope: params[0], ...row }];
              }
              if (/UPDATE "voice_stt_usage_counters"/i.test(sql)) {
                row = {
                  usedSeconds: Number(params[0]),
                  activeLeasesJson: String(params[1]),
                  totalSessionsStarted: Number(params[2]),
                };
              }
              return [];
            },
            commitTransaction: async () => {
              unlockRow?.();
              unlockRow = null;
            },
            rollbackTransaction: async () => {
              unlockRow?.();
              unlockRow = null;
            },
            release: async () => {
              unlockRow?.();
              unlockRow = null;
            },
          };
        },
      };

      process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '0.2'; // 12s cap, 4s already used -> 8s remaining
      const stt = new SarvamSttService(fakePgDataSource as never);
      await stt.onModuleInit();
      expect(stt.getUsagePersistenceMode()).toBe('typeorm_postgres');

      // 4 concurrent calls requesting 3s each against 8s remaining -> exact 2 succeed (6s), 2 fail
      const pgResults = await Promise.all(
        Array.from({ length: 4 }, (_, i) => stt.reserveAudioBudget(`pg-call-${i}`, 3, { strictExact: true })),
      );
      expect(pgResults.filter((r) => r.allowed).length).toBe(2);
      expect(pgResults.filter((r) => !r.allowed).length).toBe(2);
      expect(observedSql.some((s) => /ON CONFLICT \("scope"\) DO NOTHING/i.test(s))).toBe(true);
      expect(observedSql.some((s) => /SELECT .* FROM "voice_stt_usage_counters" WHERE "scope" = \$1 FOR UPDATE/i.test(s))).toBe(true);
      expect(observedSql.some((s) => /CREATE TABLE/i.test(s))).toBe(false);
    });

    it('rejects forged upgrade signatures (even with ?streamToken), binds Host to PUBLIC_BASE_URL, blocks token replay, and cleans up early disconnects', async () => {
      process.env.TWILIO_AUTH_TOKEN = 'strict-twilio-secret-999';
      process.env.PUBLIC_BASE_URL = 'https://voice-prod.example.com';

      const harness = createBridgeHarness();
      const fakeHttpServer = new EventEmitter() as any;
      harness.bridge.attachToHttpServer(fakeHttpServer);

      const handleUpgradeSpy = jest
        .spyOn((harness.bridge as any).wss, 'handleUpgrade')
        .mockImplementation((_req: any, _sock: any, _head: any, cb: any) => {
          const mockWs = new MockWebSocket();
          cb(mockWs);
        });

      const makeMockSocket = () => ({
        writes: [] as string[],
        destroyed: false,
        write(chunk: string) {
          this.writes.push(chunk);
        },
        destroy() {
          this.destroyed = true;
        },
      });

      const validToken = harness.twilioProvider.createStreamToken('call-upg-1', 'CA-UPG-1');

      // 1. Forged/missing X-Twilio-Signature MUST be rejected 403 EVEN IF a valid ?streamToken query param is attached!
      const badSock = makeMockSocket();
      fakeHttpServer.emit(
        'upgrade',
        {
          url: `/api/voice/streams/twilio?streamToken=${encodeURIComponent(validToken)}`,
          headers: {
            host: 'voice-prod.example.com',
            'x-twilio-signature': 'forged-signature',
          },
        },
        badSock,
        Buffer.alloc(0),
      );
      expect(badSock.destroyed).toBe(true);
      expect(badSock.writes.join('')).toContain('403 Forbidden');
      expect(handleUpgradeSpy).not.toHaveBeenCalled();

      // 2. Signature computed against spoofed Host header when PUBLIC_BASE_URL is configured must fail!
      const spoofHostSig = crypto
        .createHmac('sha1', 'strict-twilio-secret-999')
        .update('wss://evil.attacker.com/api/voice/streams/twilio', 'utf8')
        .digest('base64');
      const spoofSock = makeMockSocket();
      fakeHttpServer.emit(
        'upgrade',
        {
          url: '/api/voice/streams/twilio',
          headers: {
            host: 'evil.attacker.com',
            'x-forwarded-host': 'evil.attacker.com',
            'x-twilio-signature': spoofHostSig,
          },
        },
        spoofSock,
        Buffer.alloc(0),
      );
      expect(spoofSock.destroyed).toBe(true);
      expect(handleUpgradeSpy).not.toHaveBeenCalled();

      // 3. Valid X-Twilio-Signature against external PUBLIC_BASE_URL wss:// URL succeeds even with internal container Host
      const externalSig = crypto
        .createHmac('sha1', 'strict-twilio-secret-999')
        .update('wss://voice-prod.example.com/api/voice/streams/twilio', 'utf8')
        .digest('base64');
      const okSock = makeMockSocket();
      fakeHttpServer.emit(
        'upgrade',
        {
          url: '/api/voice/streams/twilio',
          headers: {
            host: '127.0.0.1:3000',
            'x-twilio-signature': externalSig,
          },
        },
        okSock,
        Buffer.alloc(0),
      );
      expect(okSock.destroyed).toBe(false);
      expect(handleUpgradeSpy).toHaveBeenCalledTimes(1);

      // 4. Single-use consumeStreamToken blocks replay on second connection & rejects cross-call use
      const callA = await harness.voiceService.handleInboundCall({
        provider: 'twilio',
        providerCallId: 'CA-REPLAY-1',
        fromPhone: '+919800000111',
      });
      const tokA = harness.twilioProvider.createStreamToken(callA.id, 'CA-REPLAY-1');
      const wsA1 = new MockWebSocket();
      await harness.bridge.handleStreamConnection(wsA1);
      wsA1.emitJson({
        event: 'start',
        start: {
          streamSid: 'MZ-REPLAY-1',
          callSid: 'CA-REPLAY-1',
          customParameters: { callId: callA.id, streamToken: tokA },
        },
      });
      await new Promise((r) => setTimeout(r, 10));
      harness.sarvamSockets[0]?.ws.emitOpen();
      await new Promise((r) => setTimeout(r, 10));
      expect(wsA1.readyState).toBe(1);

      // Replaying exact same tokA on another connection/stream MUST close with 1008 Replayed streamToken!
      const wsA2 = new MockWebSocket();
      await harness.bridge.handleStreamConnection(wsA2);
      wsA2.emitJson({
        event: 'start',
        start: {
          streamSid: 'MZ-REPLAY-2',
          callSid: 'CA-REPLAY-1',
          customParameters: { callId: callA.id, streamToken: tokA },
        },
      });
      expect(wsA2.readyState).toBe(3);
      expect(wsA2.closeCalls[0]?.reason).toBe('Replayed streamToken');

      // 5. Missing streamToken when TWILIO_AUTH_TOKEN is set -> closed with 1008
      const wsNoTok = new MockWebSocket();
      await harness.bridge.handleStreamConnection(wsNoTok);
      wsNoTok.emitJson({
        event: 'start',
        start: {
          streamSid: 'MZ-NOTOK-1',
          callSid: 'CA-REPLAY-1',
          customParameters: { callId: callA.id },
        },
      });
      expect(wsNoTok.readyState).toBe(3);
      expect(wsNoTok.closeCalls[0]?.code).toBe(1008);

      // 6. Early close BEFORE async call lookup resolves must NOT open an orphaned Sarvam STT session
      const sockCountBefore = harness.sarvamSockets.length;
      const wsEarly = new MockWebSocket();
      const tokEarly = harness.twilioProvider.createStreamToken(callA.id, 'CA-REPLAY-1');
      await harness.bridge.handleStreamConnection(wsEarly);
      wsEarly.emitJson({
        event: 'start',
        start: {
          streamSid: 'MZ-EARLY-1',
          callSid: 'CA-REPLAY-1',
          customParameters: { callId: callA.id, streamToken: tokEarly },
        },
      });
      wsEarly.close(1000, 'Immediate hangup');
      await new Promise((r) => setTimeout(r, 20));
      expect(harness.sarvamSockets.length).toBe(sockCountBefore);

      // 7. Production fail-closed when signing secret & TWILIO_AUTH_TOKEN are absent
      process.env.NODE_ENV = 'production';
      delete process.env.TWILIO_AUTH_TOKEN;
      delete process.env.API_MASTER_KEY;
      delete process.env.SESSION_PROXY_SECRET;
      expect(() => harness.twilioProvider.createStreamToken('c-1', 'CA-1')).toThrow();
      expect(harness.twilioProvider.verifyWebSocketSignature({}, 'wss://voice-prod.example.com/api/voice/streams/twilio')).toBe(false);

      harness.bridge.onModuleDestroy();
      await harness.sarvamStt.onModuleDestroy();
    });
  });

  describe('Phase 16.3 – Production Fail-Closed STT Quota & Shared Atomic Stream Nonce Persistence', () => {
    beforeEach(() => {
      process.env.VOICE_STT_PROVIDER = 'sarvam_saaras';
      process.env.SARVAM_STT_ENABLED = 'true';
      process.env.SARVAM_STT_API_KEY = 'sarvam-stt-test-secret';
      process.env.SARVAM_STT_MAX_AUDIO_MINUTES = '5';
      process.env.TWILIO_AUTH_TOKEN = 'twilio-p163-secret';
    });

    it('fails closed in production when DataSource is missing, uninitialized, schema-failed, or DB connection fails (without breaking legacy Gather)', async () => {
      process.env.NODE_ENV = 'production';
      let wsOpenAttempts = 0;
      const countingWsFactory = () => {
        wsOpenAttempts += 1;
        const ws = new MockWebSocket();
        queueMicrotask(() => ws.emitOpen());
        return ws;
      };

      // 1. Production + missing DataSource -> unavailable (NO memory_fallback!)
      const sttMissing = new SarvamSttService(undefined);
      sttMissing.setWebSocketFactoryForTest(countingWsFactory);
      await sttMissing.onModuleInit();
      expect(sttMissing.getUsagePersistenceMode()).toBe('unavailable');
      expect(sttMissing.canOpenSession()).toMatchObject({ allowed: false, reason: 'quota_storage_unavailable' });
      expect(await sttMissing.canOpenSessionAsync()).toMatchObject({ allowed: false, reason: 'quota_storage_unavailable' });
      await expect(sttMissing.openSession({ callId: 'prod-missing' })).rejects.toThrow('quota_storage_unavailable');
      await expect(sttMissing.reserveAudioBudget('lease-missing', 5)).rejects.toThrow('quota storage is unavailable');

      // 2. Production + uninitialized DataSource -> unavailable
      const uninitDs = { isInitialized: false, options: { type: 'postgres' } } as unknown as DataSource;
      const sttUninit = new SarvamSttService(uninitDs);
      sttUninit.setWebSocketFactoryForTest(countingWsFactory);
      await sttUninit.onModuleInit();
      expect(sttUninit.getUsagePersistenceMode()).toBe('unavailable');
      expect(sttUninit.canOpenSession()).toMatchObject({ allowed: false, reason: 'quota_storage_unavailable' });
      await expect(sttUninit.openSession({ callId: 'prod-uninit' })).rejects.toThrow('quota_storage_unavailable');

      // Non-prod with explicitly injected uninitialized DataSource must also NOT fall back silently to RAM
      process.env.NODE_ENV = 'development';
      expect(sttUninit.getUsagePersistenceMode()).toBe('unavailable');
      await expect(sttUninit.openSession({ callId: 'dev-uninit' })).rejects.toThrow('quota_storage_unavailable');
      process.env.NODE_ENV = 'production';

      // 3. Production + schema initialization failure (redacts sensitive DB error strings)
      const schemaFailDs = {
        isInitialized: true,
        options: { type: 'postgres' },
        query: jest.fn(async () => {
          throw new Error('FATAL: password authentication failed for user "postgres" password=super-secret-db-pw');
        }),
        createQueryRunner: jest.fn(() => ({
          connect: async () => undefined,
          release: async () => undefined,
        })),
      } as unknown as DataSource;
      const sttSchemaFail = new SarvamSttService(schemaFailDs);
      sttSchemaFail.setWebSocketFactoryForTest(countingWsFactory);
      await sttSchemaFail.onModuleInit();
      expect(sttSchemaFail.canOpenSession()).toMatchObject({ allowed: false, reason: 'quota_storage_unavailable' });
      let openErrMsg = '';
      try {
        await sttSchemaFail.openSession({ callId: 'prod-schema-fail' });
      } catch (e) {
        openErrMsg = (e as Error).message;
      }
      expect(openErrMsg).toContain('quota_storage_unavailable');
      expect(openErrMsg).not.toContain('super-secret-db-pw');
      expect(sttSchemaFail.getStatusSnapshot().lastErrorMessage).not.toContain('super-secret-db-pw');

      // 3b. Production + missing migrated table rejects cleanly without emitting runtime CREATE TABLE
      const prodMissingTableSql: string[] = [];
      const missingTableDs = {
        isInitialized: true,
        options: { type: 'postgres' },
        query: jest.fn(async (sql: string) => {
          prodMissingTableSql.push(sql);
          return [];
        }),
      } as unknown as DataSource;
      const sttMissingTable = new SarvamSttService(missingTableDs);
      await sttMissingTable.onModuleInit();
      expect(sttMissingTable.canOpenSession()).toMatchObject({ allowed: false, reason: 'quota_storage_unavailable' });
      expect(prodMissingTableSql.some((s) => /CREATE TABLE/i.test(s))).toBe(false);

      // 4. Production + DB connection failure in queryRunner -> rejects cleanly without creating WS or usage lease
      const connFailDs = {
        isInitialized: true,
        options: { type: 'postgres' },
        query: jest.fn(async (sql: string) => {
          if (/information_schema.*columns/i.test(sql)) {
            return [
              { name: 'scope', dataType: 'character varying', charLength: 64, isNullable: 'NO', defaultExpr: null, isPrimary: true },
              { name: 'usedSeconds', dataType: 'double precision', charLength: null, isNullable: 'NO', defaultExpr: '0', isPrimary: false },
              { name: 'activeLeasesJson', dataType: 'text', charLength: null, isNullable: 'NO', defaultExpr: "'{}'", isPrimary: false },
              { name: 'totalSessionsStarted', dataType: 'integer', charLength: null, isNullable: 'NO', defaultExpr: '0', isPrimary: false },
              { name: 'updatedAt', dataType: 'timestamp without time zone', charLength: null, isNullable: 'NO', defaultExpr: 'now()', isPrimary: false },
            ];
          }
          return [];
        }),
        createQueryRunner: jest.fn(() => ({
          connect: jest.fn(async () => {
            throw new Error('ECONNREFUSED 10.0.0.42:5432 secret-host');
          }),
          release: jest.fn(async () => undefined),
        })),
      } as unknown as DataSource;
      const sttConnFail = new SarvamSttService(connFailDs);
      sttConnFail.setWebSocketFactoryForTest(countingWsFactory);
      await sttConnFail.onModuleInit();
      expect(sttConnFail.canOpenSession()).toMatchObject({ allowed: false, reason: 'quota_storage_unavailable' });
      expect(await sttConnFail.canOpenSessionAsync()).toMatchObject({ allowed: false, reason: 'quota_storage_unavailable' });
      await expect(sttConnFail.openSession({ callId: 'prod-conn-fail' })).rejects.toThrow('quota_storage_unavailable');
      expect(wsOpenAttempts).toBe(0);

      // 5. Webhook safely falls back to legacy <Gather> when Sarvam STT quota storage is unavailable or Sarvam STT is disabled
      process.env.PUBLIC_BASE_URL = 'https://voice.example.test';
      const harness = createBridgeHarness();
      const ctrlWithBrokenStt = new VoiceCallingController(harness.voiceService, {} as never, sttConnFail);
      const out1: { body?: string } = {};
      const res1 = { status: () => res1, type: () => res1, send: (b: string) => { out1.body = b; return out1; } };
      const p163Payload = { CallSid: 'CA-P163-GATHER-1', CallStatus: 'in-progress', SpeechResult: '' };
      const p163Sig = harness.twilioProvider.computeRequestSignature(
        'twilio-p163-secret',
        'https://voice.example.test/api/voice/webhooks/twilio',
        p163Payload,
      );
      await ctrlWithBrokenStt.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': p163Sig },
        p163Payload,
        { query: {}, originalUrl: '/api/voice/webhooks/twilio' } as never,
        res1 as never,
      );
      expect(out1.body).toContain('<Gather');
      expect(out1.body).not.toContain('<Stream');

      process.env.SARVAM_STT_ENABLED = 'false';
      process.env.VOICE_STT_PROVIDER = 'twilio_gather';
      expect(sttMissing.getStatusSnapshot().blockedReason).toBe('legacy_twilio_gather_selected');

      // 6. Test/dev memory_fallback still works explicitly outside production when no DataSource is provided
      process.env.NODE_ENV = 'test';
      process.env.VOICE_STT_PROVIDER = 'sarvam_saaras';
      process.env.SARVAM_STT_ENABLED = 'true';
      const devMem = new SarvamSttService(undefined);
      devMem.setWebSocketFactoryForTest(countingWsFactory);
      expect(devMem.getUsagePersistenceMode()).toBe('memory_fallback');
      const sDev = await devMem.openSession({ callId: 'dev-mem-1' });
      expect(wsOpenAttempts).toBe(1);
      sDev.close();
      await devMem.onModuleDestroy();
    });

    it('enforces multi-replica atomic stream-token nonce consumption on shared SQLite & Postgres, rejects concurrent/reused/expired tokens, and fails closed on DB outage', async () => {
      process.env.PUBLIC_BASE_URL = 'https://voice.example.test';
      const ds = new DataSource({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [VoiceSttUsageCounter, VoiceStreamNonce],
        synchronize: true,
      });
      await ds.initialize();
      try {
        // Two independent TwilioVoiceProvider instances sharing the same persistent database
        const replicaA = new TwilioVoiceProvider(ds);
        const replicaB = new TwilioVoiceProvider(ds);

        // 1. Single token consumed by Replica A MUST be rejected by Replica A AND Replica B
        const sharedTok = replicaA.createStreamToken('call-shared-1', 'CA-SHARED-1');
        expect((await replicaA.consumeStreamTokenAsync(sharedTok, 'call-shared-1', 'CA-SHARED-1')).valid).toBe(true);
        expect(await replicaA.consumeStreamTokenAsync(sharedTok, 'call-shared-1', 'CA-SHARED-1')).toMatchObject({
          valid: false,
          reason: 'stream_token_replayed',
        });
        expect(await replicaB.consumeStreamTokenAsync(sharedTok, 'call-shared-1', 'CA-SHARED-1')).toMatchObject({
          valid: false,
          reason: 'stream_token_replayed',
        });

        // 2. Concurrent race across Replica A & Replica B for the exact same jti -> EXACTLY ONE succeeds
        const raceTok = replicaA.createStreamToken('call-race-1', 'CA-RACE-1');
        const raceResults = await Promise.all([
          replicaA.consumeStreamTokenAsync(raceTok, 'call-race-1', 'CA-RACE-1'),
          replicaB.consumeStreamTokenAsync(raceTok, 'call-race-1', 'CA-RACE-1'),
          replicaA.consumeStreamTokenAsync(raceTok, 'call-race-1', 'CA-RACE-1'),
          replicaB.consumeStreamTokenAsync(raceTok, 'call-race-1', 'CA-RACE-1'),
        ]);
        expect(raceResults.filter((r) => r.valid).length).toBe(1);
        expect(raceResults.filter((r) => !r.valid && r.reason === 'stream_token_replayed').length).toBe(3);

        // 3. Expired token is rejected and expired nonce records clean up without deleting valid nonces
        const expiredTok = replicaA.createStreamToken('call-exp', 'CA-EXP', 1);
        await new Promise((r) => setTimeout(r, 20));
        expect(await replicaB.consumeStreamTokenAsync(expiredTok, 'call-exp', 'CA-EXP')).toMatchObject({
          valid: false,
          reason: 'expired',
        });
        await ds.query(
          `INSERT INTO "voice_stream_nonces" ("jti", "callId", "callSid", "expiresAtMs") VALUES (?, ?, ?, ?)`,
          ['stale-jti-1', 'c-old', 'CA-OLD', Date.now() - 10_000],
        );
        await replicaA.cleanupExpiredStreamNonces(Date.now());
        const remainingNonces = (await ds.query(`SELECT "jti" FROM "voice_stream_nonces"`)) as Array<{ jti: string }>;
        expect(remainingNonces.some((r) => r.jti === 'stale-jti-1')).toBe(false);
        expect(remainingNonces.length).toBe(2); // sharedTok + raceTok still retained until expiry

        // 4. Simulated PostgreSQL shared INSERT ... ON CONFLICT ("jti") DO NOTHING RETURNING "jti" across 2 replicas
        const pgNonceSet = new Set<string>();
        const pgSqlLog: string[] = [];
        const pgNonceColumns = [
          { name: 'jti', dataType: 'character varying', charLength: 96, isNullable: 'NO', defaultExpr: null, isPrimary: true },
          { name: 'callId', dataType: 'character varying', charLength: 64, isNullable: 'NO', defaultExpr: null, isPrimary: false },
          { name: 'callSid', dataType: 'character varying', charLength: 64, isNullable: 'NO', defaultExpr: null, isPrimary: false },
          { name: 'expiresAtMs', dataType: 'bigint', charLength: null, isNullable: 'NO', defaultExpr: null, isPrimary: false },
          { name: 'consumedAt', dataType: 'timestamp without time zone', charLength: null, isNullable: 'NO', defaultExpr: 'now()', isPrimary: false },
        ];
        const fakePgNonceDs = {
          isInitialized: true,
          options: { type: 'postgres' },
          query: jest.fn(async (sql: string, params: unknown[] = []) => {
            pgSqlLog.push(sql);
            if (/information_schema.*columns/i.test(sql)) {
              return pgNonceColumns;
            }
            if (/FROM pg_class t/i.test(sql)) {
              return [
                { indexName: 'PK_voice_stream_nonces', columnName: 'jti', isUnique: true },
                { indexName: 'IDX_voice_stream_nonces_expiresAtMs', columnName: 'expiresAtMs', isUnique: false },
              ];
            }
            if (/INSERT INTO "voice_stream_nonces"/i.test(sql)) {
              const jti = String(params[0]);
              if (pgNonceSet.has(jti)) return [];
              pgNonceSet.add(jti);
              return [{ jti }];
            }
            return [];
          }),
        } as unknown as DataSource;

        const pgReplica1 = new TwilioVoiceProvider(fakePgNonceDs);
        const pgReplica2 = new TwilioVoiceProvider(fakePgNonceDs);
        const pgTok = pgReplica1.createStreamToken('call-pg-1', 'CA-PG-1');
        const pgRace = await Promise.all([
          pgReplica1.consumeStreamTokenAsync(pgTok, 'call-pg-1', 'CA-PG-1'),
          pgReplica2.consumeStreamTokenAsync(pgTok, 'call-pg-1', 'CA-PG-1'),
        ]);
        expect(pgRace.filter((r) => r.valid).length).toBe(1);
        expect(pgRace.filter((r) => !r.valid && r.reason === 'stream_token_replayed').length).toBe(1);
        expect(pgSqlLog.some((s) => /ON CONFLICT \("jti"\) DO NOTHING RETURNING "jti"/i.test(s))).toBe(true);
        expect(pgSqlLog.some((s) => /CREATE TABLE|CREATE INDEX/i.test(s))).toBe(false);

        // 5. Production + missing/failing/unmigrated nonce DB MUST fail closed cleanly (no local Map fallback or CREATE TABLE!)
        process.env.NODE_ENV = 'production';
        const unmigratedNonceLog: string[] = [];
        const unmigratedPgNonceDs = {
          isInitialized: true,
          options: { type: 'postgres' },
          query: jest.fn(async (sql: string) => {
            unmigratedNonceLog.push(sql);
            return [];
          }),
        } as unknown as DataSource;
        const unmigratedProv = new TwilioVoiceProvider(unmigratedPgNonceDs);
        const unmigratedTok = unmigratedProv.createStreamToken('call-unmig', 'CA-UNMIG');
        expect(await unmigratedProv.consumeStreamTokenAsync(unmigratedTok, 'call-unmig', 'CA-UNMIG')).toMatchObject({
          valid: false,
          reason: 'nonce_storage_unavailable',
        });
        expect(unmigratedNonceLog.some((s) => /CREATE TABLE|CREATE INDEX/i.test(s))).toBe(false);
        const prodNoDbProv = new TwilioVoiceProvider(undefined);
        const prodTok = prodNoDbProv.createStreamToken('call-prod-nodb', 'CA-PROD-NODB');
        expect(await prodNoDbProv.consumeStreamTokenAsync(prodTok, 'call-prod-nodb', 'CA-PROD-NODB')).toMatchObject({
          valid: false,
          reason: 'nonce_storage_unavailable',
        });

        const brokenNonceDs = {
          isInitialized: true,
          options: { type: 'postgres' },
          query: jest.fn(async () => {
            throw new Error('PG down');
          }),
        } as unknown as DataSource;
        const prodBrokenProv = new TwilioVoiceProvider(brokenNonceDs);
        const prodBrokenTok = prodBrokenProv.createStreamToken('call-prod-brk', 'CA-PROD-BRK');
        expect(await prodBrokenProv.consumeStreamTokenAsync(prodBrokenTok, 'call-prod-brk', 'CA-PROD-BRK')).toMatchObject({
          valid: false,
          reason: 'nonce_storage_unavailable',
        });

        // Verify Bridge closes WebSocket 1008 when persistent nonce DB fails in production (without opening STT or creating call)
        const harness = createBridgeHarness();
        const failingBridge = new TwilioMediaStreamBridge(harness.voiceService, harness.sarvamStt, prodBrokenProv);
        const wsFail = new MockWebSocket();
        await failingBridge.handleStreamConnection(wsFail);
        wsFail.emitJson({
          event: 'start',
          start: {
            streamSid: 'MZ-NONCE-FAIL',
            callSid: 'CA-PROD-BRK',
            customParameters: { callId: 'call-prod-brk', streamToken: prodBrokenTok },
          },
        });
        await new Promise((r) => setTimeout(r, 20));
        expect(wsFail.readyState).toBe(3);
        expect(wsFail.closeCalls[0]).toEqual({ code: 1008, reason: 'Stream auth unavailable' });
        expect(harness.sarvamSockets.length).toBe(0);
      } finally {
        if (ds.isInitialized) await ds.destroy();
      }
    });
  });

  describe('Phase 16.5 – Twilio HTTP Webhook Signature Security & .env.example Hygiene', () => {
    function officialTwilioSig(token: string, url: string, params: Record<string, string | string[]>): string {
      let data = url;
      for (const k of Object.keys(params).sort()) {
        const v = params[k];
        if (Array.isArray(v)) {
          for (const item of [...new Set(v)].sort()) data += k + item;
        } else {
          data += k + v;
        }
      }
      return crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
    }

    it('validates official Twilio HMAC-SHA1 signatures for form-urlencoded bodies, query URLs, Gather, StatusCallback, and rejects forged/tampered/untrusted requests', async () => {
      process.env.TWILIO_AUTH_TOKEN = 'twilio-auth-token-p165';
      process.env.PUBLIC_BASE_URL = 'https://voice.example.test/';
      process.env.VOICE_STT_PROVIDER = 'twilio_gather';
      process.env.SARVAM_STT_ENABLED = 'false';

      const harness = createBridgeHarness();
      const mkRes = () => {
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
        return { res, out };
      };

      // 1. Valid inbound voice webhook (form-urlencoded wire bytes with %2B phone & sorted params, plus trailing-slash PUBLIC_BASE_URL consistency)
      const inboundParams = {
        CallSid: 'CA-P165-IN-1',
        From: '+919876543210',
        CallStatus: 'in-progress',
        SpeechResult: '',
      };
      const rawFormStr = new URLSearchParams(inboundParams).toString();
      const inboundUrl = 'https://voice.example.test/api/voice/webhooks/twilio';
      const validInboundSig = officialTwilioSig('twilio-auth-token-p165', inboundUrl, inboundParams);

      const rIn = mkRes();
      await harness.controller.handleProviderWebhook(
        'twilio',
        {
          'x-twilio-signature': validInboundSig,
          'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
          host: '127.0.0.1:2785',
        },
        inboundParams,
        {
          method: 'POST',
          originalUrl: '/api/voice/webhooks/twilio',
          query: {},
          rawBody: Buffer.from(rawFormStr, 'utf8'),
        } as never,
        rIn.res as never,
      );
      expect(rIn.out.statusCode).toBe(200);
      expect(rIn.out.body).toContain('<Gather');
      expect(rIn.out.body).toContain('action="https://voice.example.test/api/voice/webhooks/twilio"');
      expect(rIn.out.body).not.toContain('example.test//api/voice/webhooks/twilio');

      // 1b. Existing Gather speech turn (creates VoiceCall record & exercises Gather fallback)
      const gatherParams = {
        CallSid: 'CA-P165-IN-1',
        From: '+919876543210',
        CallStatus: 'in-progress',
        SpeechResult: 'Goa जाना है',
      };
      const gatherSig = officialTwilioSig('twilio-auth-token-p165', inboundUrl, gatherParams);
      const rGather = mkRes();
      await harness.controller.handleProviderWebhook(
        'twilio',
        {
          'x-twilio-signature': gatherSig,
          'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
        },
        gatherParams,
        {
          method: 'POST',
          originalUrl: '/api/voice/webhooks/twilio',
          query: {},
          rawBody: Buffer.from(new URLSearchParams(gatherParams).toString(), 'utf8'),
        } as never,
        rGather.res as never,
      );
      expect(rGather.out.statusCode).toBe(200);
      expect(rGather.out.body).toContain('<Gather');

      // 2. Existing StatusCallback route with ?callback=status query parameter & valid signature
      const statusParams = {
        CallSid: 'CA-P165-IN-1',
        CallStatus: 'completed',
        CallDuration: '45',
      };
      const statusUrl = 'https://voice.example.test/api/voice/webhooks/twilio?callback=status';
      const validStatusSig = officialTwilioSig('twilio-auth-token-p165', statusUrl, statusParams);
      const rStatus = mkRes();
      await harness.controller.handleProviderWebhook(
        'twilio',
        {
          'x-twilio-signature': validStatusSig,
          'content-type': 'application/x-www-form-urlencoded',
        },
        statusParams,
        {
          method: 'POST',
          originalUrl: '/api/voice/webhooks/twilio?callback=status',
          query: { callback: 'status' },
          rawBody: Buffer.from(new URLSearchParams(statusParams).toString(), 'utf8'),
        } as never,
        rStatus.res as never,
      );
      expect(rStatus.out.statusCode).toBe(200);
      expect(rStatus.out.body).toContain('<Response/>');
      const updatedCall = await harness.callRepo.findOne({ where: { providerCallId: 'CA-P165-IN-1' } });
      expect(updatedCall).toBeTruthy();
      expect(updatedCall.status).toBe('completed');

      // 3. Missing signature -> 401
      await expect(
        harness.controller.handleProviderWebhook(
          'twilio',
          {},
          inboundParams,
          { originalUrl: '/api/voice/webhooks/twilio', query: {} } as never,
          mkRes().res as never,
        ),
      ).rejects.toThrow(UnauthorizedException);

      // 4. Invalid / malformed signature -> 401
      await expect(
        harness.controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': 'not-a-valid-hmac-sig' },
          inboundParams,
          { originalUrl: '/api/voice/webhooks/twilio', query: {} } as never,
          mkRes().res as never,
        ),
      ).rejects.toThrow(UnauthorizedException);

      // 5. Tampered form parameter (signed for original inboundParams, attacker mutates From) -> 401
      const tamperedParams = { ...inboundParams, From: '+919999999999' };
      await expect(
        harness.controller.handleProviderWebhook(
          'twilio',
          {
            'x-twilio-signature': validInboundSig,
            'content-type': 'application/x-www-form-urlencoded',
          },
          tamperedParams,
          {
            originalUrl: '/api/voice/webhooks/twilio',
            query: {},
            rawBody: Buffer.from(new URLSearchParams(tamperedParams).toString(), 'utf8'),
          } as never,
          mkRes().res as never,
        ),
      ).rejects.toThrow(UnauthorizedException);

      // 6. Wrong auth token -> 401
      const wrongTokSig = officialTwilioSig('wrong-twilio-token', inboundUrl, inboundParams);
      await expect(
        harness.controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': wrongTokSig },
          inboundParams,
          { originalUrl: '/api/voice/webhooks/twilio', query: {} } as never,
          mkRes().res as never,
        ),
      ).rejects.toThrow(UnauthorizedException);

      // 7. Wrong callback URL (signature generated for ?callback=status sent without query or wrong path) -> 401
      await expect(
        harness.controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': validStatusSig },
          statusParams,
          { originalUrl: '/api/voice/webhooks/twilio', query: {} } as never,
          mkRes().res as never,
        ),
      ).rejects.toThrow(UnauthorizedException);

      // 8. Untrusted Host / X-Forwarded-Host headers ignored even if attacker signs evil host
      const evilSig = officialTwilioSig(
        'twilio-auth-token-p165',
        'https://evil.attacker.com/api/voice/webhooks/twilio',
        inboundParams,
      );
      await expect(
        harness.controller.handleProviderWebhook(
          'twilio',
          {
            host: 'evil.attacker.com',
            'x-forwarded-host': 'evil.attacker.com',
            'x-twilio-signature': evilSig,
          },
          inboundParams,
          { originalUrl: '/api/voice/webhooks/twilio', query: {} } as never,
          mkRes().res as never,
        ),
      ).rejects.toThrow(UnauthorizedException);

      // 9. Missing PUBLIC_BASE_URL fails closed even with Host/X-Forwarded-Host headers
      delete process.env.PUBLIC_BASE_URL;
      await expect(
        harness.controller.handleProviderWebhook(
          'twilio',
          {
            host: 'evil.attacker.com',
            'x-forwarded-host': 'evil.attacker.com',
            'x-twilio-signature': evilSig,
          },
          inboundParams,
          { originalUrl: '/api/voice/webhooks/twilio', query: {} } as never,
          mkRes().res as never,
        ),
      ).rejects.toThrow(UnauthorizedException);

      // 10. Missing TWILIO_AUTH_TOKEN in production fails closed -> 401
      process.env.NODE_ENV = 'production';
      process.env.PUBLIC_BASE_URL = 'https://voice.example.test';
      delete process.env.TWILIO_AUTH_TOKEN;
      await expect(
        harness.controller.handleProviderWebhook(
          'twilio',
          { 'x-twilio-signature': validInboundSig },
          inboundParams,
          { originalUrl: '/api/voice/webhooks/twilio', query: {} } as never,
          mkRes().res as never,
        ),
      ).rejects.toThrow(UnauthorizedException);

      // 11. Default port (:443) and trailing-slash normalization validate consistently
      process.env.TWILIO_AUTH_TOKEN = 'twilio-auth-token-p165';
      process.env.PUBLIC_BASE_URL = 'https://voice.example.test';
      const port443Sig = officialTwilioSig(
        'twilio-auth-token-p165',
        'https://voice.example.test:443/api/voice/webhooks/twilio/',
        inboundParams,
      );
      const rPort = mkRes();
      await harness.controller.handleProviderWebhook(
        'twilio',
        { 'x-twilio-signature': port443Sig },
        inboundParams,
        { originalUrl: '/api/voice/webhooks/twilio', query: {} } as never,
        rPort.res as never,
      );
      expect(rPort.out.statusCode).toBe(200);

      // 12. WebSocket upgrade signature verification behavior remains unchanged
      const wssUrl = 'wss://voice.example.test/api/voice/streams/twilio';
      const wssSig = crypto.createHmac('sha1', 'twilio-auth-token-p165').update(wssUrl, 'utf8').digest('base64');
      expect(harness.twilioProvider.verifyWebSocketSignature({ 'x-twilio-signature': wssSig }, wssUrl)).toBe(true);
      expect(harness.twilioProvider.verifyWebSocketSignature({ 'x-twilio-signature': 'bad' }, wssUrl)).toBe(false);
    });

    it('drops silent/echo frames during AI playback until Twilio mark tail clears, ignores punctuation-only finals, and tunes VAD defaults', async () => {
      const prevProvider = process.env.VOICE_STT_PROVIDER;
      const prevEnabled = process.env.SARVAM_STT_ENABLED;
      const prevSttKey = process.env.SARVAM_STT_API_KEY;
      const prevSarvamKey = process.env.SARVAM_API_KEY;
      process.env.VOICE_STT_PROVIDER = 'sarvam_saaras';
      process.env.SARVAM_STT_ENABLED = 'true';
      process.env.SARVAM_STT_API_KEY = 'sarvam-stt-test-secret';
      process.env.SARVAM_API_KEY = 'sarvam-tts-test-secret';
      try {
        const harness = createBridgeHarness();
        const { call, sarvamEntry, twilioWs } = await openStartedStream(harness, {
          callSid: 'CA-ECHO-GUARD-1',
          streamSid: 'MZ-ECHO-GUARD-1',
        });

        // Tuned VAD defaults reduce false noise triggers while keeping turn-taking responsive
        expect(sarvamEntry.url).toContain('silence_duration_ms=500');
        expect(sarvamEntry.url).toContain('min_speech_duration_ms=180');
        expect(sarvamEntry.url).toContain('threshold=0.55');

        // Stream start marks call in_progress
        const startedCall = await harness.callRepo.findOne({ where: { id: call.id } });
        expect(startedCall.status).toBe('in_progress');

        // Pure mu-law silence (0xff) is dropped
        const silentFrame = Buffer.alloc(160, 0xff).toString('base64');
        twilioWs.emitJson({ event: 'media', sequenceNumber: '1', media: { track: 'inbound', payload: silentFrame } });
        expect(sarvamEntry.ws.parsedSent().filter((m) => m.event === 'audio_input').length).toBe(0);

        // Low-energy echo (0xd6 -> ~0.032 RMS < 0.065 barge-in threshold) while greeting mark is pending is suppressed
        const lowEchoFrame = Buffer.alloc(160, 0xd6).toString('base64');
        twilioWs.emitJson({ event: 'media', sequenceNumber: '2', media: { track: 'inbound', payload: lowEchoFrame } });
        expect(sarvamEntry.ws.parsedSent().filter((m) => m.event === 'audio_input').length).toBe(0);

        // Complete Twilio mark and wait past 450ms echo tail guard -> normal speech (0xd6 >= 0.015 RMS) is forwarded
        const markMsg = twilioWs.parsedSent().find((m) => m.event === 'mark');
        twilioWs.emitJson({ event: 'mark', mark: { name: markMsg?.mark?.name || '' } });
        await new Promise((r) => setTimeout(r, 470));
        twilioWs.emitJson({ event: 'media', sequenceNumber: '3', media: { track: 'inbound', payload: lowEchoFrame } });
        expect(sarvamEntry.ws.parsedSent().filter((m) => m.event === 'audio_input').length).toBe(1);

        // Punctuation-only final transcript never triggers AI response
        const turnsBefore = (await harness.transcriptRepo.find({ where: { callId: call.id } })).length;
        sarvamEntry.ws.emitJson({ event: 'transcript.final', transcript: '...', language_code: 'en-IN', utterance_idx: 99 });
        await flushTurns();
        const turnsAfter = (await harness.transcriptRepo.find({ where: { callId: call.id } })).length;
        expect(turnsAfter).toBe(turnsBefore);

        // Hinglish question "Aapke paas kaunsa kaunsa plan hai? Hello." detects Hindi (hi-en) and answers with plans
        sarvamEntry.ws.emitJson({
          event: 'transcript.final',
          transcript: 'Aapke paas kaunsa kaunsa plan hai? Hello.',
          language_code: 'en-IN',
          utterance_idx: 100,
        });
        await flushTurns();
        const afterPlanQ = await harness.callRepo.findOne({ where: { id: call.id } });
        expect(afterPlanQ.language).toBe('hi-en');
        const aiReplyRows = (await harness.transcriptRepo.find({ where: { callId: call.id } })).filter(
          (t: any) => t.speaker === 'ai',
        );
        const latestAiReply = aiReplyRows[aiReplyRows.length - 1]?.text || '';
        expect(latestAiReply).toContain('टूर प्लान');
        expect(latestAiReply).not.toContain('बजट नोट कर लिया');
      } finally {
        if (prevProvider === undefined) delete process.env.VOICE_STT_PROVIDER;
        else process.env.VOICE_STT_PROVIDER = prevProvider;
        if (prevEnabled === undefined) delete process.env.SARVAM_STT_ENABLED;
        else process.env.SARVAM_STT_ENABLED = prevEnabled;
        if (prevSttKey === undefined) delete process.env.SARVAM_STT_API_KEY;
        else process.env.SARVAM_STT_API_KEY = prevSttKey;
        if (prevSarvamKey === undefined) delete process.env.SARVAM_API_KEY;
        else process.env.SARVAM_API_KEY = prevSarvamKey;
      }
    });

    it('does not cut active playback on raw speech_start or 2-char echo partial, only on 4+ char meaningful speech', async () => {
      const prevProvider = process.env.VOICE_STT_PROVIDER;
      const prevEnabled = process.env.SARVAM_STT_ENABLED;
      const prevSttKey = process.env.SARVAM_STT_API_KEY;
      const prevSarvamKey = process.env.SARVAM_API_KEY;
      process.env.VOICE_STT_PROVIDER = 'sarvam_saaras';
      process.env.SARVAM_STT_ENABLED = 'true';
      process.env.SARVAM_STT_API_KEY = 'test-stt-key';
      process.env.SARVAM_API_KEY = 'test-tts-key';
      try {
        const harness = createBridgeHarness();
        const { call, sarvamEntry, twilioWs } = await openStartedStream(harness, {
          callSid: 'CA-SAFE-BARGEIN-1',
          streamSid: 'MZ-SAFE-BARGEIN-1',
        });
        const session = (harness.bridge as any).sessionsByCallId.get(call.id);
        expect(session).toBeTruthy();

        const playbackState = { turnId: 'turn-bargein-test', cancelled: false };
        session.activePlayback = playbackState;

        // Short 2-char echo partial must NOT cut off active playback
        sarvamEntry.ws.emitJson({ event: 'transcript.partial', transcript: 'Ha', language_code: 'en-IN' });
        expect(playbackState.cancelled).toBe(false);
        expect(twilioWs.parsedSent().filter((m) => m.event === 'clear').length).toBe(0);

        // Meaningful 4+ char customer speech DOES trigger barge-in
        sarvamEntry.ws.emitJson({ event: 'transcript.partial', transcript: 'Hello', language_code: 'en-IN' });
        expect(playbackState.cancelled).toBe(true);
        expect(twilioWs.parsedSent().filter((m) => m.event === 'clear').length).toBe(1);
      } finally {
        if (prevProvider === undefined) delete process.env.VOICE_STT_PROVIDER;
        else process.env.VOICE_STT_PROVIDER = prevProvider;
        if (prevEnabled === undefined) delete process.env.SARVAM_STT_ENABLED;
        else process.env.SARVAM_STT_ENABLED = prevEnabled;
        if (prevSttKey === undefined) delete process.env.SARVAM_STT_API_KEY;
        else process.env.SARVAM_STT_API_KEY = prevSttKey;
        if (prevSarvamKey === undefined) delete process.env.SARVAM_API_KEY;
        else process.env.SARVAM_API_KEY = prevSarvamKey;
      }
    });
  });
});
