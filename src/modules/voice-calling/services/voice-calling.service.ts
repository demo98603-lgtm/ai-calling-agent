import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { VoiceCall, VoiceProvider } from '../entities/voice-call.entity';
import { VoiceCallTranscript } from '../entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from '../entities/voice-agent-settings.entity';
import { VoiceCampaign } from '../entities/voice-campaign.entity';
import { VoiceWebhookLog } from '../entities/voice-webhook-log.entity';
import { CrmFollowUp } from '../../crm/entities/crm-follow-up.entity';
import { BolnaVoiceProvider } from '../providers/bolna.provider';
import { TwilioVoiceProvider } from '../providers/twilio.provider';
import { PlivoVoiceProvider } from '../providers/plivo.provider';
import { IVoiceProvider } from '../providers/voice-provider.interface';
import { VoiceAiEngineService } from './voice-ai-engine.service';
import { GeminiService } from '../../ai/services/gemini.service';
import { CrmContactsService } from '../../crm/services/crm-contacts.service';
import { CrmFollowUpsService } from '../../crm/services/crm-follow-ups.service';
import { TravelPackagesService } from '../../crm/services/travel-packages.service';
import { WhatsAppCloudService } from '../../crm/services/whatsapp-cloud.service';
import { CrmContact } from '../../crm/entities/crm-contact.entity';
import { createLogger } from '../../../common/services/logger.service';
import { resolveSarvamModel, resolveSarvamSpeakerForModel } from '../sarvam-tts.config';
import { VoiceTagsService, type TagSummaryDto } from './voice-tags.service';
import { UpdateVoiceCallMetadataDto, UpdateVoiceCampaignDto } from '../dto/voice-calling-crud.dto';

const VALID_HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isVoiceCallWithinWorkingHours(
  settings: Pick<VoiceAgentSettings, 'workingHoursStart' | 'workingHoursEnd' | 'timezone'>,
  now = new Date(),
): boolean {
  const start = settings.workingHoursStart?.trim();
  const end = settings.workingHoursEnd?.trim();
  const timezone = settings.timezone?.trim();
  if (!VALID_HHMM.test(start || '') || !VALID_HHMM.test(end || '') || !timezone) return false;

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const hour = parts.find((p) => p.type === 'hour')?.value;
    const minute = parts.find((p) => p.type === 'minute')?.value;
    if (!hour || !minute) return false;
    const current = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
    if (start === end) return false;
    if (start < end) return current >= start && current <= end;
    return current >= start || current <= end;
  } catch {
    return false;
  }
}

export interface VoiceLatencySample {
  callSid: string;
  turnNumber: number;
  sttDurationMs: number;
  sttSource?: string;
  sttProvider?: string;
  sttModel?: string;
  audioReceptionMs?: number;
  audioConversionMs?: number;
  transcriptDeliveryMs?: number;
  twilioPlaybackMs?: number;
  bargeInCleared?: boolean;
  geminiFirstTokenMs: number | null;
  geminiDurationMs: number;
  ttsFirstAudioMs: number | null;
  ttsDurationMs: number;
  audioDeliveryMs: number;
  totalResponseOnsetMs: number;
  provider: string;
  model?: string;
  speaker?: string;
  language: string;
  retryCount: number;
  deduplicated: boolean;
  fallbackReason?: string;
  shouldHangup?: boolean;
  source: 'live_call' | 'test';
  recordedAt: string;
}

export interface VoiceSttTurnMeta {
  sttProvider?: string;
  sttModel?: string;
  providerRequestId?: string;
  detectedLanguageCode?: string;
  languageConfidence?: number | null;
  processingLatencyMs?: number | null;
  partialTranscripts?: string[];
  audioReceptionMs?: number | null;
  audioConversionMs?: number | null;
}

@Injectable()
export class VoiceCallingService {
  private readonly logger = createLogger('VoiceCallingService');
  private readonly callLocks = new Map<string, Promise<unknown>>();
  private readonly pendingCrmSyncs = new Map<string, Promise<void>>();
  private readonly latencySamples: VoiceLatencySample[] = [];
  private readonly streamTerminationHooks: Array<(callId: string) => void> = [];

  registerStreamTerminationHook(fn: (callId: string) => void): void {
    this.streamTerminationHooks.push(fn);
  }

  private notifyStreamTermination(callId: string): void {
    for (const fn of this.streamTerminationHooks) {
      try {
        fn(callId);
      } catch {
        // non-blocking cleanup hook
      }
    }
  }

  recordLatencyMetric(sample: VoiceLatencySample): void {
    this.latencySamples.push(sample);
    if (this.latencySamples.length > 500) {
      this.latencySamples.shift();
    }
  }

  getLatencyStats(sourceFilter: 'live_call' | 'test' = 'live_call') {
    const filtered = this.latencySamples.filter((s) => s.source === sourceFilter && !s.deduplicated);
    if (filtered.length === 0) {
      return {
        source: sourceFilter,
        measuredTurns: 0,
        successfulCalls: 0,
        avgMs: 0,
        medianMs: 0,
        p90Ms: 0,
        p95Ms: 0,
        maxMs: 0,
      };
    }
    const sorted = filtered.map((s) => s.totalResponseOnsetMs).sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * (sorted.length - 1)))];
    const successfulCalls = new Set(
      filtered.filter((s) => !s.fallbackReason).map((s) => s.callSid),
    ).size;
    return {
      source: sourceFilter,
      measuredTurns: filtered.length,
      successfulCalls,
      avgMs: Math.round((sum / sorted.length) * 100) / 100,
      medianMs: Math.round(pct(50) * 100) / 100,
      p90Ms: Math.round(pct(90) * 100) / 100,
      p95Ms: Math.round(pct(95) * 100) / 100,
      maxMs: Math.round(sorted[sorted.length - 1] * 100) / 100,
    };
  }

  private async withCallLock<T>(callId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.callLocks.get(callId) || Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const guard = next.catch(() => undefined);
    this.callLocks.set(callId, guard);
    try {
      return await next;
    } finally {
      if (this.callLocks.get(callId) === guard) {
        this.callLocks.delete(callId);
      }
    }
  }

  async flushPendingCrmSync(callId: string): Promise<void> {
    const pending = this.pendingCrmSyncs.get(callId);
    if (pending) {
      await pending.catch(() => undefined);
    }
  }

  constructor(
    @InjectRepository(VoiceCall, 'data')
    private readonly callRepo: Repository<VoiceCall>,
    @InjectRepository(VoiceCallTranscript, 'data')
    private readonly transcriptRepo: Repository<VoiceCallTranscript>,
    @InjectRepository(VoiceAgentSettings, 'data')
    private readonly settingsRepo: Repository<VoiceAgentSettings>,
    @InjectRepository(VoiceCampaign, 'data')
    private readonly campaignRepo: Repository<VoiceCampaign>,
    @InjectRepository(VoiceWebhookLog, 'data')
    private readonly webhookLogRepo: Repository<VoiceWebhookLog>,
    private readonly bolnaProvider: BolnaVoiceProvider,
    private readonly twilioProvider: TwilioVoiceProvider,
    private readonly plivoProvider: PlivoVoiceProvider,
    private readonly aiEngine: VoiceAiEngineService,
    private readonly contactsService: CrmContactsService,
    private readonly followUpsService: CrmFollowUpsService,
    private readonly packagesService: TravelPackagesService,
    @Optional() private readonly whatsappCloudService?: WhatsAppCloudService,
    @Optional() private readonly geminiService?: GeminiService,
    @Optional() private readonly voiceTagsService?: VoiceTagsService,
  ) {}

  getProvider(name?: VoiceProvider): IVoiceProvider {
    if (name === 'twilio') return this.twilioProvider;
    if (name === 'plivo') return this.plivoProvider;
    return this.bolnaProvider;
  }

  async getOrCreateSettings(): Promise<VoiceAgentSettings> {
    let settings = await this.settingsRepo.findOne({ where: {} });
    if (!settings) {
      settings = this.settingsRepo.create({ updatedAt: new Date() });
      settings = await this.settingsRepo.save(settings);
    }
    return settings;
  }

  async updateSettings(patch: Partial<VoiceAgentSettings>): Promise<VoiceAgentSettings> {
    const settings = await this.getOrCreateSettings();
    const { extraConfig: patchExtra, ...restPatch } = patch;
    if (patchExtra !== undefined) {
      const mergedExtra: Record<string, unknown> = {
        ...(settings.extraConfig || {}),
        ...(patchExtra || {}),
      };
      const model = resolveSarvamModel(mergedExtra.sarvamModel, { strict: true });
      const resolvedSpeaker = resolveSarvamSpeakerForModel({
        model,
        rawSpeaker: mergedExtra.sarvamSpeaker as string | undefined,
        envSpeaker: process.env.SARVAM_SPEAKER,
        strict: true,
      });
      mergedExtra.sarvamModel = model;
      mergedExtra.sarvamSpeaker = resolvedSpeaker.speaker;
      Object.assign(settings, restPatch);
      settings.extraConfig = mergedExtra;
    } else {
      Object.assign(settings, restPatch);
    }
    return this.settingsRepo.save(settings);
  }

  private normalizePhone(phone: string): string {
    const digits = phone.replace(/[^\d+]/g, '');
    if (digits.startsWith('+')) return digits;
    if (digits.length === 10) return `+91${digits}`;
    return `+${digits}`;
  }

  private async findAllCrmContactsByPhone(phone: string): Promise<CrmContact[]> {
    const normalized = this.normalizePhone(phone);
    const digits = normalized.replace(/\D/g, '');
    const last10 = digits.slice(-10);
    const { items } = await this.contactsService.list({ search: last10, take: 25 });
    return items.filter((c) => (c.whatsappNumber && c.whatsappNumber.includes(last10)) || (c.phoneE164 && c.phoneE164.includes(last10)));
  }

  private async findCrmContactByPhone(phone: string): Promise<CrmContact | null> {
    const matches = await this.findAllCrmContactsByPhone(phone);
    return matches[0] || null;
  }

  async findCallById(callId: string): Promise<VoiceCall | null> {
    if (!callId) return null;
    return this.callRepo.findOne({ where: { id: callId } });
  }

  async findCallByProviderCallId(providerCallId: string): Promise<VoiceCall | null> {
    if (!providerCallId) return null;
    return this.callRepo.findOne({ where: { providerCallId } });
  }

  async markCallInProgress(callId: string): Promise<void> {
    if (!callId) return;
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) return;
    if (['queued', 'initiated', 'ringing', 'answered'].includes(call.status)) {
      call.status = 'in_progress';
      if (!call.answeredAt) {
        call.answeredAt = new Date();
      }
      await this.callRepo.save(call);
    }
  }

  async handleInboundCall(payload: {
    provider: VoiceProvider;
    providerCallId: string;
    fromPhone: string;
    recordingConsent?: boolean;
  }) {
    const existing = await this.callRepo.findOne({ where: { providerCallId: payload.providerCallId } });
    if (existing) return existing;

    const phoneE164 = this.normalizePhone(payload.fromPhone);
    const contact = await this.findCrmContactByPhone(phoneE164);
    const settings = await this.getOrCreateSettings();

    const now = new Date();
    const call = this.callRepo.create({
      provider: payload.provider,
      providerCallId: payload.providerCallId,
      direction: 'inbound',
      status: 'in_progress',
      phoneNumber: payload.fromPhone,
      phoneE164,
      customerName: contact?.name || null,
      crmContactId: contact?.id || null,
      assignedEmployeeId: contact?.assignedAgentId || null,
      language: 'en',
      conversationStage: 'greeting',
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      answeredAt: now,
      recordingConsent: Boolean(payload.recordingConsent),
    });

    const saved = await this.callRepo.save(call);
    await this.appendTranscript(saved.id, 'ai', settings.greetingMessage, saved.language, 'greeting');
    return saved;
  }

  async initiateOutboundCall(params: {
    phoneNumber: string;
    crmContactId?: string;
    employeeId?: string;
    campaignId?: string;
    language?: VoiceCall['language'];
  }) {
    const settings = await this.getOrCreateSettings();
    if (!isVoiceCallWithinWorkingHours(settings)) {
      throw new BadRequestException(
        `Outbound calls are restricted outside business hours (${settings.workingHoursStart} - ${settings.workingHoursEnd} ${settings.timezone})`,
      );
    }

    const phoneE164 = this.normalizePhone(params.phoneNumber);
    const dialDigits = phoneE164.replace(/\D/g, '');
    if (dialDigits.length < 10 || dialDigits.length > 15) {
      throw new BadRequestException('Enter a valid phone number with country code.');
    }
    for (const activeStatus of ['initiated', 'ringing'] as const) {
      const duplicate = await this.callRepo.findOne({
        where: { phoneE164, direction: 'outbound', status: activeStatus },
      });
      if (duplicate) {
        throw new ConflictException('An active outbound call already exists for this number');
      }
    }

    const contact = params.crmContactId
      ? await this.contactsService.findById(params.crmContactId).catch(() => null)
      : await this.findCrmContactByPhone(phoneE164);

    if (settings.dndCheckEnabled !== false) {
      const matchedContacts = await this.findAllCrmContactsByPhone(phoneE164).catch(() => []);
      const candidatesToCheck = [contact, ...matchedContacts].filter(Boolean) as CrmContact[];
      const hasAnyOptOut = candidatesToCheck.some((c) => {
        const cTags = (c as unknown as { tags?: string[] } | null)?.tags;
        return Boolean(c.optOut) || Boolean(cTags && (cTags.includes('dnd') || cTags.includes('opt_out')));
      });
      if (hasAnyOptOut) {
        throw new BadRequestException('Customer has opted out / DND enabled');
      }
    }

    const now = new Date();
    const call = this.callRepo.create({
      provider: settings.provider,
      direction: 'outbound',
      status: 'initiated',
      phoneNumber: params.phoneNumber,
      phoneE164,
      customerName: contact?.name || null,
      crmContactId: contact?.id || null,
      assignedEmployeeId: params.employeeId || contact?.assignedAgentId || null,
      campaignId: params.campaignId || null,
      language: params.language || 'en',
      conversationStage: 'greeting',
      createdAt: now,
      updatedAt: now,
      startedAt: now,
    });
    const saved = await this.callRepo.save(call);

    const provider = this.getProvider(settings.provider);
    if (provider.isConfigured()) {
      try {
        const publicBase = (process.env.PUBLIC_BASE_URL || 'http://localhost:3000').trim().replace(/\/+$/, '');
        const webhookUrl = `${publicBase}/api/voice/webhooks/${settings.provider}`;
        const res = await provider.initiateOutboundCall({
          callId: saved.id,
          toPhoneE164: phoneE164,
          language: saved.language,
          greetingMessage: settings.greetingMessage,
          webhookUrl,
          metadata: { crmContactId: contact?.id, employeeId: saved.assignedEmployeeId },
        });
        saved.providerCallId = res.providerCallId || saved.providerCallId;
        saved.status = res.status === 'failed' ? 'failed' : 'ringing';
        if (res.status === 'failed' && res.raw) {
          saved.summary = typeof res.raw === 'string' ? res.raw : JSON.stringify(res.raw);
        }
        await this.callRepo.save(saved);
        return {
          ...saved,
          ok: res.status !== 'failed',
          initiated: res.status !== 'failed',
          error: res.status === 'failed' ? 'Provider rejected the outbound call.' : null,
        };
      } catch (err) {
        saved.status = 'failed';
        saved.summary = (err as Error).message || 'Provider call initiation failed.';
        await this.callRepo.save(saved);
        return {
          ...saved,
          ok: false,
          initiated: false,
          error: saved.summary,
        };
      }
    }

    saved.status = 'failed';
    saved.summary = 'Voice provider is not configured.';
    await this.callRepo.save(saved);
    return { ...saved, ok: false, initiated: false, error: saved.summary };
  }

  async processCustomerUtterance(
    callId: string,
    utterance: string,
    confidence: number | null = null,
    options?: { deferCrmSync?: boolean; sttMeta?: VoiceSttTurnMeta },
  ) {
    return this.withCallLock(callId, async () => {
      await this.flushPendingCrmSync(callId);
      const call = await this.callRepo.findOne({ where: { id: callId } });
      if (!call) throw new NotFoundException('Call not found');

      const [history, contact, settings] = await Promise.all([
        this.transcriptRepo.find({ where: { callId }, order: { createdAt: 'ASC' } }),
        call.crmContactId ? this.contactsService.findById(call.crmContactId).catch(() => null) : Promise.resolve(null),
        this.getOrCreateSettings().catch(() => null),
      ]);

      const turn = await this.aiEngine.processTurn({
        call,
        utterance,
        history,
        contact,
        settings,
        confidence,
        sttLanguageCode: options?.sttMeta?.detectedLanguageCode ?? null,
      });

      call.language = turn.detectedLanguage;
      call.conversationStage = turn.nextStage;
      call.extractedRequirements = turn.extractedRequirements;
      call.recommendedPackageIds = turn.recommendedPackages.map((p) => p.id);
      if (turn.selectedPackageId) call.selectedPackageId = turn.selectedPackageId;
      if (turn.outcome) call.outcome = turn.outcome;
      if (
        typeof turn.extractedRequirements?.customerName === 'string' &&
        (!call.customerName || call.customerName.startsWith('Voice Lead') || call.customerName.startsWith('+'))
      ) {
        call.customerName = turn.extractedRequirements.customerName;
      }

      if (turn.shouldTransferToHuman) {
        call.status = 'transferred';
        call.transferReason = turn.transferReason || 'Handover requested';
        call.endedAt = new Date();
        if (call.startedAt) {
          call.durationSeconds = Math.max(1, Math.round((call.endedAt.getTime() - call.startedAt.getTime()) / 1000));
        }
      } else if (turn.shouldHangup) {
        call.status = 'completed';
        call.endedAt = new Date();
        if (call.startedAt) {
          call.durationSeconds = Math.max(1, Math.round((call.endedAt.getTime() - call.startedAt.getTime()) / 1000));
        }
      }

      const reqs = turn.extractedRequirements || {};
      const hasCrmSignal = Boolean(
        reqs.customerName ||
          reqs.destination ||
          reqs.travelStartDate ||
          reqs.returnDate ||
          reqs.days ||
          reqs.budget ||
          reqs.adults ||
          reqs.children ||
          reqs.totalTravellers ||
          reqs.rooms ||
          reqs.hotelCategory ||
          reqs.hotelName ||
          reqs.hotelPreference ||
          reqs.transportPreference ||
          reqs.flightRequirements ||
          reqs.departureCity ||
          reqs.specialRequests ||
          reqs.technologyRequirement ||
          reqs.callbackPreference ||
          reqs.callbackTime ||
          reqs.callbackDate ||
          reqs.requestedFounderDiscussion ||
          turn.optOutRequested,
      );

      const validConfidence = typeof confidence === 'number' && Number.isFinite(confidence) ? confidence : null;
      const sttMeta = options?.sttMeta;
      const prevIntel = (call.intelligenceData || {}) as Record<string, any>;
      const prevSttAudit = Array.isArray(prevIntel.sttAudit) ? prevIntel.sttAudit : [];
      const sttAuditEntry = {
        rawSttText: turn.rawTranscript ?? utterance,
        normalizedText: turn.normalizedTranscript ?? utterance,
        sttProvider: sttMeta?.sttProvider || 'twilio_gather',
        sttModel: sttMeta?.sttModel || 'twilio_gather',
        providerRequestId: sttMeta?.providerRequestId || null,
        detectedLanguage: sttMeta?.detectedLanguageCode || turn.detectedLanguage,
        languageConfidence:
          typeof sttMeta?.languageConfidence === 'number' && Number.isFinite(sttMeta.languageConfidence)
            ? sttMeta.languageConfidence
            : null,
        processingLatencyMs:
          typeof sttMeta?.processingLatencyMs === 'number' && Number.isFinite(sttMeta.processingLatencyMs)
            ? sttMeta.processingLatencyMs
            : null,
        audioReceptionMs:
          typeof sttMeta?.audioReceptionMs === 'number' && Number.isFinite(sttMeta.audioReceptionMs)
            ? sttMeta.audioReceptionMs
            : null,
        audioConversionMs:
          typeof sttMeta?.audioConversionMs === 'number' && Number.isFinite(sttMeta.audioConversionMs)
            ? sttMeta.audioConversionMs
            : null,
        partialTranscripts: Array.isArray(sttMeta?.partialTranscripts) ? sttMeta.partialTranscripts.slice(-10) : [],
        confidence: validConfidence,
        confidenceAvailable: validConfidence !== null,
        uncertainEntities: Array.isArray(turn.uncertainEntities) ? turn.uncertainEntities : [],
        needsClarification: Boolean(turn.needsClarification),
        recordedAt: new Date().toISOString(),
      };
      call.intelligenceData = {
        ...prevIntel,
        sttAudit: [...prevSttAudit.slice(-19), sttAuditEntry],
        ...(hasCrmSignal && options?.deferCrmSync
          ? { crmSync: { status: 'pending', updatedAt: new Date().toISOString() } }
          : {}),
      };

      await Promise.all([
        this.appendTranscript(callId, 'customer', utterance, call.language, call.conversationStage, validConfidence),
        this.callRepo.save(call),
      ]);
      await this.appendTranscript(callId, 'ai', turn.replyText, turn.detectedLanguage, turn.nextStage);

      const syncContext = {
        optOutRequested: Boolean(turn.optOutRequested),
        replyText: turn.replyText,
        lastUtterance: utterance,
      };

      if (hasCrmSignal) {
        if (options?.deferCrmSync) {
          const prev = this.pendingCrmSyncs.get(callId) || Promise.resolve();
          const job = prev
            .catch(() => undefined)
            .then(() => this.ensureAndSyncCrmContact(call, reqs, syncContext))
            .catch((err) => {
              this.logger.warn(`Deferred CRM sync failed for call ${callId}: ${(err as Error).message}`);
            });
          this.pendingCrmSyncs.set(callId, job);
          job.finally(() => {
            if (this.pendingCrmSyncs.get(callId) === job) {
              this.pendingCrmSyncs.delete(callId);
            }
          });
        } else {
          await this.ensureAndSyncCrmContact(call, reqs, syncContext);
        }
      }

      return { call, turn, turnNumber: Math.floor(history.length / 2) + 1 };
    });
  }

  private buildMergedSpecialNotes(
    existingNotes: string | null | undefined,
    reqs: Record<string, unknown>,
  ): string | undefined {
    const tagEntries: Array<[string, string | undefined]> = [
      ['Departure', typeof reqs.departureCity === 'string' ? reqs.departureCity : undefined],
      ['Hotel Category', typeof reqs.hotelCategory === 'string' ? reqs.hotelCategory : undefined],
      ['Hotel Name', typeof reqs.hotelName === 'string' ? reqs.hotelName : undefined],
      ['Flights', typeof reqs.flightRequirements === 'string' ? reqs.flightRequirements : undefined],
      ['Trip Type', typeof reqs.tripType === 'string' ? reqs.tripType : undefined],
      ['Total Travellers', typeof reqs.totalTravellers === 'number' ? String(reqs.totalTravellers) : undefined],
      ['Budget Type', typeof reqs.budgetType === 'string' ? reqs.budgetType : undefined],
      ['Special Requests', typeof reqs.specialRequests === 'string' ? reqs.specialRequests : undefined],
      ['Tech Req', typeof reqs.technologyRequirement === 'string' ? reqs.technologyRequirement : undefined],
      ['Project Context', typeof reqs.projectContext === 'string' ? reqs.projectContext : undefined],
      ['Founder Topic', typeof reqs.founderTopic === 'string' ? reqs.founderTopic : undefined],
      [
        'Callback',
        typeof (reqs.callbackTime || reqs.callbackDate || reqs.callbackPreference) === 'string'
          ? [reqs.callbackDate, reqs.callbackTime, !reqs.callbackDate && !reqs.callbackTime ? reqs.callbackPreference : '']
              .filter(Boolean)
              .join(' ')
          : undefined,
      ],
      ['Channel', typeof reqs.preferredChannel === 'string' ? reqs.preferredChannel : undefined],
    ];

    const rawParts = (existingNotes || '')
      .split(' | ')
      .map((s) => s.trim())
      .filter(Boolean);

    const activePrefixes = new Set(
      tagEntries.filter(([, val]) => Boolean(val)).map(([label]) => `${label}:`),
    );
    const preserved = rawParts.filter(
      (part) => ![...activePrefixes].some((prefix) => part.startsWith(prefix)),
    );
    for (const [label, val] of tagEntries) {
      if (val) preserved.push(`${label}: ${val}`);
    }

    const merged = Array.from(new Set(preserved)).join(' | ');
    return merged || undefined;
  }

  private resolveCallbackDate(callbackInput: unknown, now = new Date()): string {
    const text = String(callbackInput || '').toLowerCase();
    // Always derive base calendar date in Asia/Kolkata regardless of server OS timezone (e.g. UTC in Docker)
    const istTodayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    const [y, m, d] = istTodayStr.split('-').map(Number);
    const addDays = /\b(tomorrow|kal|kale)\b/i.test(text) ? 1 : 0;
    const targetDateStr = new Date(Date.UTC(y, m - 1, d + addDays)).toISOString().slice(0, 10);

    let hour = 10;
    let minute = 0;
    const timeMatch = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|vage|baje)?/i);
    if (timeMatch) {
      let parsedHour = parseInt(timeMatch[1], 10);
      const parsedMin = timeMatch[2] ? parseInt(timeMatch[2], 10) : 0;
      const meridiem = (timeMatch[3] || '').toLowerCase();
      if (meridiem === 'pm' && parsedHour < 12) parsedHour += 12;
      if (meridiem === 'am' && parsedHour === 12) parsedHour = 0;
      if (Number.isFinite(parsedHour) && parsedHour >= 0 && parsedHour <= 23 && parsedMin >= 0 && parsedMin <= 59) {
        hour = parsedHour;
        minute = parsedMin;
      }
    } else if (/\b(afternoon|dopahar)\b/i.test(text)) {
      hour = 15;
    } else if (/\b(evening|shaam|sanj)\b/i.test(text)) {
      hour = 18;
    } else if (/\b(morning|subah)\b/i.test(text)) {
      hour = 10;
    }

    const hh = String(hour).padStart(2, '0');
    const mi = String(minute).padStart(2, '0');
    const parsed = new Date(`${targetDateStr}T${hh}:${mi}:00+05:30`);
    return Number.isNaN(parsed.getTime()) ? new Date(now.getTime() + 86400000).toISOString() : parsed.toISOString();
  }

  private async ensureAndSyncCrmContact(
    call: VoiceCall,
    reqs: Record<string, unknown>,
    context: { optOutRequested?: boolean; replyText?: string; lastUtterance?: string } = {},
  ): Promise<void> {
    let dirtyCall = false;
    let createError: string | undefined;

    if (!call.crmContactId && call.phoneE164) {
      const existingByPhone = await this.findCrmContactByPhone(call.phoneE164).catch(() => null);
      if (existingByPhone) {
        call.crmContactId = existingByPhone.id;
        dirtyCall = true;
      } else {
        try {
          const specialRequirements = this.buildMergedSpecialNotes(undefined, reqs);
          const created = await this.contactsService.create({
            name:
              (typeof reqs.customerName === 'string' && reqs.customerName) ||
              call.customerName ||
              `Voice Lead ${call.phoneNumber}`,
            whatsappNumber: call.phoneE164.replace(/\D/g, ''),
            destination: (reqs.destination as string) || undefined,
            travelStartDate: (reqs.travelStartDate as string) || undefined,
            returnDate: (reqs.returnDate as string) || undefined,
            tripDuration: reqs.days ? `${reqs.days} Days` : undefined,
            adults: typeof reqs.adults === 'number' ? reqs.adults : undefined,
            children: typeof reqs.children === 'number' ? reqs.children : undefined,
            rooms: typeof reqs.rooms === 'number' ? reqs.rooms : undefined,
            budget: typeof reqs.budget === 'number' ? reqs.budget : undefined,
            currency: (reqs.budgetCurrency as string) || undefined,
            hotelPreference:
              (reqs.hotelCategory && reqs.hotelName
                ? `${reqs.hotelCategory} (${reqs.hotelName})`
                : (reqs.hotelCategory as string) ||
                  (reqs.hotelName as string) ||
                  (reqs.hotelPreference as string)) || undefined,
            transportPreference: (reqs.transportPreference as string) || undefined,
            specialRequirements,
            leadStatus:
              reqs.destination || reqs.technologyRequirement || reqs.requestedFounderDiscussion
                ? 'qualified'
                : 'new',
            source: 'voice_calling',
            assignedAgentId: call.assignedEmployeeId || undefined,
          });
          call.crmContactId = created.id;
          dirtyCall = true;
        } catch (err) {
          createError = (err as Error).message;
          this.logger.warn(`Failed creating CRM contact for call ${call.id}: ${createError}`);
        }
      }
    }

    let syncResult: { ok: boolean; attempts: number; error?: string } = {
      ok: Boolean(call.crmContactId && !createError),
      attempts: 0,
      error: createError,
    };

    if (call.crmContactId) {
      syncResult = await this.syncCrmContactWithRetry(call.crmContactId, reqs, context);

      const callbackVal = [reqs.callbackDate, reqs.callbackTime, !reqs.callbackDate && !reqs.callbackTime ? reqs.callbackPreference : '']
        .filter(Boolean)
        .join(' ')
        .trim();
      const isCallbackConfirmed = Boolean(reqs.callbackConfirmed || reqs.callbackPreference);
      if (!call.followUpId && isCallbackConfirmed && callbackVal && typeof this.followUpsService?.create === 'function') {
        try {
          const fu = await this.followUpsService.create({
            contactId: call.crmContactId,
            type: 'call',
            scheduledAt: this.resolveCallbackDate(callbackVal),
            assignedAgentId: call.assignedEmployeeId || undefined,
            notes: `Voice AI confirmed callback (${callbackVal})${reqs.destination ? ` — ${reqs.destination}` : ''}`,
          });
          call.followUpId = fu.id;
          dirtyCall = true;
        } catch (err) {
          this.logger.warn(`Follow-up creation failed for call ${call.id}: ${(err as Error).message}`);
        }
      }
    }

    const syncState = {
      status: syncResult.ok ? 'synced' : 'failed',
      attempts: syncResult.attempts,
      lastError: syncResult.error || null,
      updatedAt: new Date().toISOString(),
    };

    // Reload latest VoiceCall row before persisting linkage/telemetry so a background CRM sync never overwrites newer turn fields
    const latestCall = (await this.callRepo.findOne({ where: { id: call.id } }).catch(() => null)) || call;
    if (call.crmContactId && !latestCall.crmContactId) latestCall.crmContactId = call.crmContactId;
    if (call.followUpId && !latestCall.followUpId) latestCall.followUpId = call.followUpId;
    if (
      typeof reqs.customerName === 'string' &&
      reqs.customerName.trim() &&
      (!latestCall.customerName || latestCall.customerName.startsWith('Voice Lead') || latestCall.customerName.startsWith('+'))
    ) {
      latestCall.customerName = reqs.customerName.trim();
    }
    latestCall.intelligenceData = {
      ...(latestCall.intelligenceData || {}),
      crmSync: syncState,
    };
    call.intelligenceData = latestCall.intelligenceData;
    call.crmContactId = latestCall.crmContactId;
    call.followUpId = latestCall.followUpId;

    await this.callRepo.save(latestCall);
  }

  private async syncCrmContactWithRetry(
    contactId: string,
    reqs: Record<string, unknown>,
    context: { optOutRequested?: boolean; replyText?: string; lastUtterance?: string } = {},
    attempts = 2,
  ): Promise<{ ok: boolean; attempts: number; error?: string }> {
    let lastErrMsg = '';
    for (let i = 0; i < attempts; i++) {
      try {
        const existing = await this.contactsService.findById(contactId).catch(() => null);
        if (!existing) {
          return { ok: false, attempts: i + 1, error: 'CRM contact not found' };
        }
        const specialRequirements = this.buildMergedSpecialNotes(existing.specialRequirements, reqs);
        const extractedName = typeof reqs.customerName === 'string' && reqs.customerName.trim() ? reqs.customerName.trim() : undefined;
        const canReplaceName =
          Boolean(extractedName) &&
          (!existing.name ||
            existing.name.startsWith('Voice Lead') ||
            existing.name.startsWith('+') ||
            /^\d{6,}$/.test(existing.name.trim()));
        const previewSource = context.lastUtterance || context.replyText;
        await this.contactsService.update(existing.id, {
          name: canReplaceName ? extractedName : existing.name,
          destination: (reqs.destination as string) || existing.destination || undefined,
          travelStartDate: (reqs.travelStartDate as string) || existing.travelStartDate || undefined,
          returnDate: (reqs.returnDate as string) || existing.returnDate || undefined,
          tripDuration: reqs.days ? `${reqs.days} Days` : existing.tripDuration || undefined,
          adults: typeof reqs.adults === 'number' ? reqs.adults : existing.adults ?? undefined,
          children: typeof reqs.children === 'number' ? reqs.children : existing.children ?? undefined,
          rooms: typeof reqs.rooms === 'number' ? reqs.rooms : existing.rooms ?? undefined,
          budget: typeof reqs.budget === 'number' ? reqs.budget : existing.budget ?? undefined,
          currency: (reqs.budgetCurrency as string) || existing.currency || undefined,
          hotelPreference:
            (reqs.hotelCategory && reqs.hotelName
              ? `${reqs.hotelCategory} (${reqs.hotelName})`
              : (reqs.hotelCategory as string) ||
                (reqs.hotelName as string) ||
                (reqs.hotelPreference as string)) ||
            existing.hotelPreference ||
            undefined,
          transportPreference: (reqs.transportPreference as string) || existing.transportPreference || undefined,
          specialRequirements: specialRequirements ?? existing.specialRequirements ?? undefined,
          lastContactAt: new Date().toISOString(),
          lastMessagePreview: previewSource ? previewSource.slice(0, 200) : existing.lastMessagePreview ?? undefined,
          optOut: context.optOutRequested ? true : existing.optOut,
          leadStatus:
            existing.leadStatus === 'new' &&
            (reqs.destination || reqs.technologyRequirement || reqs.requestedFounderDiscussion)
              ? 'qualified'
              : existing.leadStatus,
        });
        return { ok: true, attempts: i + 1 };
      } catch (err) {
        lastErrMsg = (err as Error).message;
        if (i === attempts - 1) {
          this.logger.warn(`CRM sync failed for ${contactId} after ${attempts} attempts: ${lastErrMsg}`);
        }
      }
    }
    return { ok: false, attempts, error: lastErrMsg || 'CRM sync failed' };
  }

  async handleTwilioTerminalCallback(callSid: string, twilioStatus: string, durationSeconds?: number) {
    const found = await this.callRepo.findOne({ where: { providerCallId: callSid } });
    if (!found) return null;
    return this.withCallLock(found.id, async () => {
      await this.flushPendingCrmSync(found.id);
      const call = await this.callRepo.findOne({ where: { id: found.id } });
      if (!call) return null;
      if (['completed', 'missed', 'failed', 'transferred', 'no_answer', 'busy'].includes(call.status)) {
        return call;
      }
      const statusMap: Record<string, VoiceCall['status']> = {
        completed: 'completed',
        busy: 'busy',
        'no-answer': 'no_answer',
        failed: 'failed',
        canceled: 'missed',
      };
      return this.completeCallUnlocked(call.id, {
        status: statusMap[twilioStatus] || 'completed',
        durationSeconds,
      });
    });
  }

  async completeCall(callId: string, overrides?: { status?: VoiceCall['status']; durationSeconds?: number; recordingUrl?: string }) {
    return this.withCallLock(callId, async () => {
      await this.flushPendingCrmSync(callId);
      return this.completeCallUnlocked(callId, overrides);
    });
  }

  private async completeCallUnlocked(
    callId: string,
    overrides?: { status?: VoiceCall['status']; durationSeconds?: number; recordingUrl?: string },
  ) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');

    call.status = overrides?.status || (call.status === 'transferred' ? 'transferred' : 'completed');
    call.endedAt = new Date();
    if (typeof overrides?.durationSeconds === 'number') {
      call.durationSeconds = overrides.durationSeconds;
    } else if (call.startedAt) {
      call.durationSeconds = Math.max(1, Math.round((call.endedAt.getTime() - call.startedAt.getTime()) / 1000));
    }
    if (overrides?.recordingUrl) call.recordingUrl = overrides.recordingUrl;

    const transcripts = await this.transcriptRepo.find({ where: { callId }, order: { createdAt: 'ASC' } });
    call.summary = await this.aiEngine.generateCallSummary(call, transcripts);
    await this.callRepo.save(call);
    this.notifyStreamTermination(callId);

    // Sync to CRM safely (never overwrite existing non-empty fields with empty values, deduplicate phone/follow-up)
    const reqs = call.extractedRequirements || {};
    await this.ensureAndSyncCrmContact(call, reqs, {
      optOutRequested: call.outcome === 'DND / Opt-out requested',
    });

    return (await this.callRepo.findOne({ where: { id: callId } })) || call;
  }

  async sharePackageOnWhatsApp(callId: string, packageId: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    if (call.whatsappShared) {
      return { sent: false, reason: 'Already shared for this call' };
    }

    const pkg = await this.packagesService.findById(packageId);
    const message = [
      `*${pkg.name}* (${pkg.packageCode})`,
      `Destination: ${pkg.destination}`,
      `Duration: ${pkg.duration}`,
      `Price: ${pkg.currency} ${pkg.pricePerPerson} per person`,
      pkg.hotelCategory ? `Hotel: ${pkg.hotelCategory}` : '',
      pkg.description ? `\n${pkg.description}` : '',
      `\n— Jainam Tours & Travellers`,
    ]
      .filter(Boolean)
      .join('\n');

    if (this.whatsappCloudService && call.phoneE164) {
      await this.whatsappCloudService.sendCloudTextMessage(call.phoneE164.replace(/\D/g, ''), message);
    }

    call.whatsappShared = true;
    call.selectedPackageId = pkg.id;
    await this.callRepo.save(call);
    return { sent: true, packageId: pkg.id, message };
  }

  async transferCall(callId: string, targetEmployeeId: string, targetPhoneE164: string, reason?: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');

    const provider = this.getProvider(call.provider);
    let liveTransferred = false;
    if (call.providerCallId && provider.isConfigured()) {
      const res = await provider.transferLiveCall({
        providerCallId: call.providerCallId,
        targetPhoneE164: this.normalizePhone(targetPhoneE164),
        reason,
      });
      liveTransferred = res.success;
    }

    call.status = 'transferred';
    call.transferredToEmployeeId = targetEmployeeId;
    call.transferReason = reason || 'Transferred to human executive';
    await this.callRepo.save(call);
    this.notifyStreamTermination(callId);

    if (!liveTransferred && call.crmContactId) {
      await this.followUpsService.create({
        contactId: call.crmContactId,
        type: 'call',
        notes: `Callback requested (${call.customerName || call.phoneNumber}): ${call.transferReason}`,
        scheduledAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      });
    }

    return { call, liveTransferred };
  }

  async recordWebhookIdempotency(provider: string, eventId: string, eventType: string, rawBody: string): Promise<boolean> {
    const existing = await this.webhookLogRepo.findOne({ where: { eventId } });
    if (existing) return false;
    const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    await this.webhookLogRepo.save(this.webhookLogRepo.create({ provider, eventId, eventType, payloadHash }));
    return true;
  }

  private resolveDateRange(range?: string, startDate?: string, endDate?: string): { start: Date; end: Date; prevStart: Date; prevEnd: Date } {
    const now = new Date();
    const end = endDate ? new Date(endDate) : new Date(now);
    end.setHours(23, 59, 59, 999);
    let start = new Date(now);
    start.setHours(0, 0, 0, 0);

    switch (range) {
      case 'today':
        break;
      case 'yesterday':
        start.setDate(start.getDate() - 1);
        end.setTime(start.getTime());
        end.setHours(23, 59, 59, 999);
        break;
      case '30d':
        start.setDate(start.getDate() - 29);
        break;
      case 'this_month':
        start = new Date(now.getFullYear(), now.getMonth(), 1);
        break;
      case 'last_month':
        start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        end.setTime(new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999).getTime());
        break;
      case 'this_year':
        start = new Date(now.getFullYear(), 0, 1);
        break;
      case 'custom':
        if (startDate) start = new Date(startDate);
        start.setHours(0, 0, 0, 0);
        break;
      case '7d':
      default:
        start.setDate(start.getDate() - 6);
        break;
    }

    const spanMs = Math.max(86400000, end.getTime() - start.getTime());
    const prevEnd = new Date(start.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - spanMs);
    return { start, end, prevStart, prevEnd };
  }

  private parseTagIdsFilter(raw?: string | string[]): string[] {
    if (!raw) return [];
    const list = Array.isArray(raw) ? raw : String(raw).split(',');
    return Array.from(
      new Set(
        list
          .map((t) => String(t || '').trim())
          .filter((t) => t.length > 0 && /^[A-Za-z0-9_-]{1,64}$/.test(t)),
      ),
    ).slice(0, 20);
  }

  private async attachTagsToCalls<T extends { id: string; crmContactId?: string | null }>(
    calls: T[],
  ): Promise<Array<T & { tags: TagSummaryDto[]; contactTags: TagSummaryDto[] }>> {
    if (calls.length === 0) return [];
    if (!this.voiceTagsService) {
      return calls.map((c) => ({ ...c, tags: [], contactTags: [] }));
    }
    const callIds = calls.map((c) => c.id);
    const contactIds = calls.map((c) => c.crmContactId).filter((id): id is string => Boolean(id));
    const [callTagMap, contactTagMap] = await Promise.all([
      this.voiceTagsService.getTagsForCalls(callIds).catch(() => new Map<string, TagSummaryDto[]>()),
      this.voiceTagsService.getTagsForContacts(contactIds).catch(() => new Map<string, TagSummaryDto[]>()),
    ]);
    return calls.map((c) => ({
      ...c,
      tags: callTagMap.get(c.id) || [],
      contactTags: c.crmContactId ? contactTagMap.get(c.crmContactId) || [] : [],
    }));
  }

  private applyCreatedAtRange(
    qb: ReturnType<Repository<VoiceCall>['createQueryBuilder']>,
    alias: string,
    start: Date,
    end: Date,
    isPostgres: boolean,
  ) {
    if (isPostgres) {
      qb.andWhere(
        `COALESCE(${alias}."createdAt", ${alias}."startedAt") >= :rangeStart AND COALESCE(${alias}."createdAt", ${alias}."startedAt") <= :rangeEnd`,
        {
          rangeStart: start,
          rangeEnd: end,
        },
      );
    } else {
      qb.andWhere(
        `julianday(COALESCE(${alias}.createdAt, ${alias}.startedAt)) >= julianday(:rangeStartIso) AND julianday(COALESCE(${alias}.createdAt, ${alias}.startedAt)) <= julianday(:rangeEndIso)`,
        {
          rangeStartIso: start.toISOString(),
          rangeEndIso: end.toISOString(),
        },
      );
    }
  }

  private applyCallTagFilter(
    qb: ReturnType<Repository<VoiceCall>['createQueryBuilder']>,
    alias: string,
    tagIds: string[],
    tagMatch: 'any' | 'all',
  ) {
    if (tagIds.length === 0) return;
    if (tagMatch === 'all') {
      tagIds.forEach((tid, idx) => {
        const pName = `callTagId_${idx}`;
        qb.andWhere(
          `(EXISTS (SELECT 1 FROM voice_call_tags vct WHERE vct."callId" = ${alias}.id AND vct."tagId" = :${pName}) OR (${alias}."crmContactId" IS NOT NULL AND EXISTS (SELECT 1 FROM crm_contact_tags cct WHERE cct."contactId" = ${alias}."crmContactId" AND cct."tagId" = :${pName})))`,
          { [pName]: tid },
        );
      });
    } else {
      qb.andWhere(
        `(EXISTS (SELECT 1 FROM voice_call_tags vct WHERE vct."callId" = ${alias}.id AND vct."tagId" IN (:...anyCallTagIds)) OR (${alias}."crmContactId" IS NOT NULL AND EXISTS (SELECT 1 FROM crm_contact_tags cct WHERE cct."contactId" = ${alias}."crmContactId" AND cct."tagId" IN (:...anyCallTagIds))))`,
        { anyCallTagIds: tagIds },
      );
    }
  }

  async getOverviewStats(filters?: {
    range?: string;
    startDate?: string;
    endDate?: string;
    tagIds?: string | string[];
    tagMatch?: 'any' | 'all';
  }) {
    const { start, end, prevStart, prevEnd } = this.resolveDateRange(filters?.range, filters?.startDate, filters?.endDate);
    const isPostgres = this.callRepo.manager?.connection?.options?.type === 'postgres';

    // Database-side aggregate KPIs over the complete matching dataset (no 2,000-row cap)
    const aggQb = this.callRepo
      .createQueryBuilder('c')
      .select('COUNT(*)', 'total')
      .addSelect(`SUM(CASE WHEN c."direction" = 'inbound' THEN 1 ELSE 0 END)`, 'inbound')
      .addSelect(`SUM(CASE WHEN c."direction" = 'outbound' THEN 1 ELSE 0 END)`, 'outbound')
      .addSelect(
        `SUM(CASE WHEN (c."answeredAt" IS NOT NULL OR c."status" IN ('completed', 'in_progress')) THEN 1 ELSE 0 END)`,
        'answered',
      )
      .addSelect(`SUM(CASE WHEN c."status" IN ('missed', 'no_answer') THEN 1 ELSE 0 END)`, 'missed')
      .addSelect(`SUM(CASE WHEN c."status" IN ('failed', 'busy') THEN 1 ELSE 0 END)`, 'failed')
      .addSelect(`SUM(CASE WHEN c."status" = 'completed' THEN 1 ELSE 0 END)`, 'completed')
      .addSelect(`SUM(CASE WHEN c."status" = 'transferred' THEN 1 ELSE 0 END)`, 'transferred')
      .addSelect(`AVG(CASE WHEN c."durationSeconds" > 0 THEN c."durationSeconds" ELSE NULL END)`, 'avgDur')
      .addSelect(
        `SUM(CASE WHEN c."crmContactId" IS NOT NULL AND c."extractedRequirements" IS NOT NULL AND c."extractedRequirements" != '{}' AND c."extractedRequirements" != '' THEN 1 ELSE 0 END)`,
        'qualifiedLeads',
      )
      .addSelect(`SUM(CASE WHEN c."bookingId" IS NOT NULL THEN 1 ELSE 0 END)`, 'bookingsGenerated')
      .addSelect(
        `SUM(CASE WHEN (c."status" IN ('transferred', 'missed') OR c."followUpId" IS NOT NULL) THEN 1 ELSE 0 END)`,
        'followUpRequired',
      )
      .addSelect(`SUM(CASE WHEN c."durationSeconds" > 0 AND c."durationSeconds" < 60 THEN 1 ELSE 0 END)`, 'under1m')
      .addSelect(`SUM(CASE WHEN c."durationSeconds" >= 60 AND c."durationSeconds" < 180 THEN 1 ELSE 0 END)`, 'm1to3')
      .addSelect(`SUM(CASE WHEN c."durationSeconds" >= 180 AND c."durationSeconds" < 300 THEN 1 ELSE 0 END)`, 'm3to5')
      .addSelect(`SUM(CASE WHEN c."durationSeconds" >= 300 AND c."durationSeconds" < 600 THEN 1 ELSE 0 END)`, 'm5to10')
      .addSelect(`SUM(CASE WHEN c."durationSeconds" >= 600 THEN 1 ELSE 0 END)`, 'above10m')
      .where('c."archivedAt" IS NULL');
    this.applyCreatedAtRange(aggQb, 'c', start, end, isPostgres);

    const prevQb = this.callRepo
      .createQueryBuilder('c')
      .select('COUNT(*)', 'prevTotal')
      .where('c."archivedAt" IS NULL');
    this.applyCreatedAtRange(prevQb, 'c', prevStart, prevEnd, isPostgres);

    const langQb = this.callRepo
      .createQueryBuilder('c')
      .select('c."language"', 'language')
      .addSelect('COUNT(*)', 'cnt')
      .where('c."archivedAt" IS NULL');
    this.applyCreatedAtRange(langQb, 'c', start, end, isPostgres);
    langQb.groupBy('c."language"');

    const dailyColsQb = this.callRepo
      .createQueryBuilder('c')
      .select(['c.createdAt', 'c.startedAt', 'c.answeredAt', 'c.status'])
      .where('c."archivedAt" IS NULL');
    this.applyCreatedAtRange(dailyColsQb, 'c', start, end, isPostgres);
    dailyColsQb.orderBy('c.createdAt', 'ASC');

    // Apply SQL EXISTS tag filters BEFORE limiting recentCalls to 10
    const overviewTagIds = this.parseTagIdsFilter(filters?.tagIds);
    const overviewTagMatch = filters?.tagMatch === 'all' ? 'all' : 'any';
    const recentQb = this.callRepo
      .createQueryBuilder('c')
      .where('c."archivedAt" IS NULL');
    this.applyCreatedAtRange(recentQb, 'c', start, end, isPostgres);
    this.applyCallTagFilter(recentQb, 'c', overviewTagIds, overviewTagMatch);
    recentQb.orderBy('c.createdAt', 'DESC').addOrderBy('c.id', 'DESC').take(10);

    const [aggRaw, prevRaw, langRows, dailyCalls, recentRows, recentContacts, upcomingFollowUps] = await Promise.all([
      aggQb.getRawOne<Record<string, string | number | null>>(),
      prevQb.getRawOne<Record<string, string | number | null>>(),
      langQb.getRawMany<{ language: string | null; cnt: string | number }>(),
      dailyColsQb.getMany(),
      recentQb.getMany(),
      this.contactsService.list({ take: 6 }).catch(() => ({ items: [] })),
      this.followUpsService.list({ take: 6 }).catch(() => ({ items: [] })),
    ]);

    const num = (v: unknown) => Math.max(0, Number(v || 0) || 0);
    const total = num(aggRaw?.total);
    const prevTotal = num(prevRaw?.prevTotal);
    const totalChangePct = prevTotal > 0 ? Math.round(((total - prevTotal) / prevTotal) * 100) : null;

    const inbound = num(aggRaw?.inbound);
    const outbound = num(aggRaw?.outbound);
    const answered = num(aggRaw?.answered);
    const missed = num(aggRaw?.missed);
    const failed = num(aggRaw?.failed);
    const completed = num(aggRaw?.completed);
    const transferred = num(aggRaw?.transferred);
    const avgDurationSeconds = aggRaw?.avgDur !== null && aggRaw?.avgDur !== undefined ? Math.round(Number(aggRaw.avgDur) || 0) : 0;
    const qualifiedLeads = num(aggRaw?.qualifiedLeads);
    const bookingsGenerated = num(aggRaw?.bookingsGenerated);
    const followUpRequired = num(aggRaw?.followUpRequired);
    const conversionRate = qualifiedLeads > 0 ? Math.round((bookingsGenerated / qualifiedLeads) * 100) : 0;

    const dayMap = new Map<string, { date: string; total: number; answered: number; failed: number }>();
    for (const c of dailyCalls) {
      const dt = new Date(c.startedAt || c.createdAt || Date.now());
      const key = dt.toISOString().slice(0, 10);
      const row = dayMap.get(key) || { date: key, total: 0, answered: 0, failed: 0 };
      row.total += 1;
      if (Boolean(c.answeredAt) || c.status === 'completed' || c.status === 'in_progress') row.answered += 1;
      if (c.status === 'failed' || c.status === 'busy') row.failed += 1;
      dayMap.set(key, row);
    }
    const dailyActivity = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    const langCounts = { gu: 0, hi: 0, en: 0, other: 0 };
    for (const r of langRows) {
      const cnt = num(r.cnt);
      if (r.language === 'gu' || r.language === 'gu-en') langCounts.gu += cnt;
      else if (r.language === 'hi' || r.language === 'hi-en') langCounts.hi += cnt;
      else if (r.language === 'en') langCounts.en += cnt;
      else langCounts.other += cnt;
    }

    const durationBuckets = {
      under1m: num(aggRaw?.under1m),
      m1to3: num(aggRaw?.m1to3),
      m3to5: num(aggRaw?.m3to5),
      m5to10: num(aggRaw?.m5to10),
      above10m: num(aggRaw?.above10m),
    };

    const insights: string[] = [];
    if (total > 0) {
      if (totalChangePct !== null) {
        insights.push(`Call volume ${totalChangePct >= 0 ? 'increased' : 'decreased'} by ${Math.abs(totalChangePct)}% compared with the previous period.`);
      }
      const topLang = Object.entries(langCounts).sort((a, b) => b[1] - a[1])[0];
      if (topLang && topLang[1] > 0) {
        const label = topLang[0] === 'gu' ? 'Gujarati' : topLang[0] === 'hi' ? 'Hindi' : topLang[0] === 'en' ? 'English' : 'Other';
        insights.push(`${label} is the most frequently used language (${topLang[1]} calls).`);
      }
      if (followUpRequired > 0) {
        insights.push(`${followUpRequired} call(s) require follow-up or human callback.`);
      }
    }

    const recentCalls = await this.attachTagsToCalls(recentRows);

    return {
      totalCalls: total,
      totalChangePct,
      inboundCalls: inbound,
      outboundCalls: outbound,
      answeredCalls: answered,
      missedCalls: missed,
      failedCalls: failed,
      completedCalls: completed,
      transferredCalls: transferred,
      avgDurationSeconds,
      qualifiedLeads,
      bookingsGenerated,
      followUpRequired,
      conversionRate,
      dailyActivity,
      languageDistribution: langCounts,
      durationBuckets,
      insights,
      recentCalls,
      recentQualifiedLeads: recentContacts.items || [],
      upcomingFollowUps: upcomingFollowUps.items || [],
      latencyTelemetry: this.getLatencyStats('live_call'),
    };
  }

  async listCalls(filters: {
    status?: string;
    direction?: string;
    language?: string;
    liveOnly?: boolean;
    startDate?: string;
    endDate?: string;
    durationFilter?: string;
    includeStats?: boolean;
    sortBy?: string;
    sortOrder?: 'ASC' | 'DESC';
    search?: string;
    tagIds?: string | string[];
    tagMatch?: 'any' | 'all';
    includeArchived?: boolean;
    take?: number;
    skip?: number;
  }) {
    const liveStatuses = ['queued', 'initiated', 'ringing', 'answered', 'in_progress', 'transferring'];
    const qb = this.callRepo.createQueryBuilder('c');
    if (!filters.includeArchived) {
      qb.andWhere('c.archivedAt IS NULL');
    }
    if (filters.liveOnly) {
      qb.andWhere('c.status IN (:...liveStatuses)', { liveStatuses });
    }
    if (filters.status && filters.status !== 'all') {
      qb.andWhere('c.status = :status', { status: filters.status });
    }
    if (filters.direction && filters.direction !== 'all') {
      qb.andWhere('c.direction = :direction', { direction: filters.direction });
    }
    if (filters.language && filters.language !== 'all') {
      qb.andWhere('c.language = :language', { language: filters.language });
    }
    if (filters.startDate) {
      qb.andWhere('c.createdAt >= :startDate', { startDate: new Date(filters.startDate) });
    }
    if (filters.endDate) {
      const end = new Date(filters.endDate);
      end.setHours(23, 59, 59, 999);
      qb.andWhere('c.createdAt <= :endDate', { endDate: end });
    }
    if (filters.durationFilter === 'short') {
      qb.andWhere('c.durationSeconds > 0 AND c.durationSeconds < 60');
    } else if (filters.durationFilter === 'medium') {
      qb.andWhere('c.durationSeconds >= 60 AND c.durationSeconds <= 180');
    } else if (filters.durationFilter === 'long') {
      qb.andWhere('c.durationSeconds > 180');
    }
    if (filters.search?.trim()) {
      const s = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere('(LOWER(c.phoneNumber) LIKE :s OR LOWER(c.customerName) LIKE :s)', { s });
    }

    const parsedTagIds = this.parseTagIdsFilter(filters.tagIds);
    if (parsedTagIds.length > 0) {
      const matchMode = filters.tagMatch === 'all' ? 'all' : 'any';
      if (matchMode === 'all') {
        parsedTagIds.forEach((tid, idx) => {
          const pName = `callTagId_${idx}`;
          qb.andWhere(
            `(EXISTS (SELECT 1 FROM voice_call_tags vct WHERE vct."callId" = c.id AND vct."tagId" = :${pName}) OR (c."crmContactId" IS NOT NULL AND EXISTS (SELECT 1 FROM crm_contact_tags cct WHERE cct."contactId" = c."crmContactId" AND cct."tagId" = :${pName})))`,
            { [pName]: tid },
          );
        });
      } else {
        qb.andWhere(
          `(EXISTS (SELECT 1 FROM voice_call_tags vct WHERE vct."callId" = c.id AND vct."tagId" IN (:...anyCallTagIds)) OR (c."crmContactId" IS NOT NULL AND EXISTS (SELECT 1 FROM crm_contact_tags cct WHERE cct."contactId" = c."crmContactId" AND cct."tagId" IN (:...anyCallTagIds))))`,
          { anyCallTagIds: parsedTagIds },
        );
      }
    }

    let stats: {
      totalCalls: number;
      answeredCalls: number;
      missedCalls: number;
      failedCalls: number;
      avgDurationSeconds: number;
    } | undefined;

    if (filters.includeStats) {
      const allMatching = await qb.clone().getMany();
      const answeredSet = new Set(['answered', 'in_progress', 'completed', 'transferred']);
      const missedSet = new Set(['missed', 'no_answer', 'busy']);
      let answeredCalls = 0;
      let missedCalls = 0;
      let failedCalls = 0;
      let durSum = 0;
      let durCount = 0;
      for (const c of allMatching) {
        if (answeredSet.has(c.status)) answeredCalls++;
        else if (missedSet.has(c.status)) missedCalls++;
        else if (c.status === 'failed') failedCalls++;
        if (answeredSet.has(c.status) && c.durationSeconds > 0) {
          durSum += c.durationSeconds;
          durCount++;
        }
      }
      stats = {
        totalCalls: allMatching.length,
        answeredCalls,
        missedCalls,
        failedCalls,
        avgDurationSeconds: durCount > 0 ? Math.round(durSum / durCount) : 0,
      };
    }

    const SORT_ALLOWLIST: Record<string, string> = {
      createdAt: 'c.createdAt',
      durationSeconds: 'c.durationSeconds',
      startedAt: 'c.startedAt',
      updatedAt: 'c.updatedAt',
    };
    const sortCol = SORT_ALLOWLIST[filters.sortBy || ''] || 'c.createdAt';
    const sortDir = filters.sortOrder === 'ASC' ? 'ASC' : 'DESC';
    const take = Math.min(200, Math.max(1, Number(filters.take) || 50));
    const skip = Math.max(0, Number(filters.skip) || 0);
    qb.orderBy(sortCol, sortDir).addOrderBy('c.id', sortDir).take(take).skip(skip);
    const [rawItems, total] = await qb.getManyAndCount();
    const items = await this.attachTagsToCalls(rawItems);
    return { items, total, ...(stats ? { stats } : {}) };
  }

  async exportCallsCsv(filters: {
    status?: string;
    direction?: string;
    language?: string;
    startDate?: string;
    endDate?: string;
    durationFilter?: string;
    search?: string;
    includeArchived?: boolean;
  }): Promise<string> {
    const { items } = await this.listCalls({ ...filters, take: 2000, skip: 0 });
    const esc = (v: unknown) => {
      const s = String(v ?? '');
      const neutralized = /^[=+\-@]/.test(s) ? `'${s}` : s;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };
    const header = ['Call ID', 'Customer Name', 'Phone Number', 'Direction', 'Status', 'Language', 'Duration (s)', 'Stage', 'Outcome', 'Date'];
    const rows = items.map((c) => [
      esc(c.id),
      esc(c.customerName || 'Unknown Caller'),
      esc(c.phoneNumber),
      esc(c.direction),
      esc(c.status),
      esc(c.language),
      esc(c.durationSeconds || 0),
      esc(c.conversationStage),
      esc(c.outcome || ''),
      esc(c.createdAt ? new Date(c.createdAt).toISOString() : ''),
    ].join(','));
    return [header.join(','), ...rows].join('\n');
  }

  async getCallDetails(callId: string) {
    await this.flushPendingCrmSync(callId);
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    const transcripts = await this.transcriptRepo.find({ where: { callId }, order: { createdAt: 'ASC' } });
    const settings = await this.getOrCreateSettings();
    let crmContact: CrmContact | null = null;
    if (call.crmContactId) {
      try {
        crmContact = await this.contactsService.findById(call.crmContactId);
      } catch {
        crmContact = null;
      }
    }
    const [tags, contactTags] = await Promise.all([
      this.voiceTagsService ? this.voiceTagsService.getCallTags(call.id).catch(() => []) : Promise.resolve([]),
      call.crmContactId && this.voiceTagsService
        ? this.voiceTagsService.getContactTags(call.crmContactId).catch(() => [])
        : Promise.resolve([]),
    ]);
    return {
      call,
      transcripts,
      crmContact,
      tags,
      contactTags,
      agentName: settings.agentName,
      providerStatus: {
        livekit: Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET),
        gemini: Boolean(process.env.GEMINI_API_KEY),
        sarvam: Boolean(process.env.SARVAM_API_KEY),
        twilio: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN),
      },
    };
  }

  async hangupCall(callId: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    let providerHungUp = false;
    if (call.providerCallId) {
      try {
        providerHungUp = await this.getProvider(call.provider).hangupCall(call.providerCallId);
      } catch (err) {
        this.logger.warn(`hangupCall provider error for ${callId}: ${(err as Error).message}`);
      }
    }
    const finalStatus: VoiceCall['status'] = call.answeredAt ? 'completed' : 'failed';
    const updated = await this.completeCall(callId, { status: finalStatus });
    return { ok: true, providerHungUp, call: updated };
  }

  async updateCallMetadata(callId: string, dto: UpdateVoiceCallMetadataDto) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');

    let changed = false;
    if (dto.outcome !== undefined) {
      call.outcome = dto.outcome.trim();
      changed = true;
    }
    if (dto.employeeNotes !== undefined) {
      call.employeeNotes = dto.employeeNotes === null ? null : dto.employeeNotes.trim();
      changed = true;
    }
    if (dto.summary !== undefined) {
      call.summary = dto.summary === null ? null : dto.summary.trim();
      changed = true;
    }
    if (dto.assignedEmployeeId !== undefined) {
      call.assignedEmployeeId =
        dto.assignedEmployeeId === null || !dto.assignedEmployeeId.trim() ? null : dto.assignedEmployeeId.trim();
      changed = true;
    }

    if (changed) {
      await this.callRepo.save(call);
    }
    return this.getCallDetails(call.id);
  }

  async archiveCall(callId: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    if (!call.archivedAt) {
      call.archivedAt = new Date();
      await this.callRepo.save(call);
    }
    return this.getCallDetails(call.id);
  }

  async restoreCall(callId: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    if (call.archivedAt) {
      call.archivedAt = null;
      await this.callRepo.save(call);
    }
    return this.getCallDetails(call.id);
  }

  async listCampaigns(filters?: {
    status?: string;
    search?: string;
    tagIds?: string | string[];
    tagMatch?: 'any' | 'all';
  }) {
    const qb = this.campaignRepo.createQueryBuilder('camp');
    if (filters?.status && filters.status !== 'all') {
      qb.andWhere('camp.status = :status', { status: filters.status });
    }
    if (filters?.search?.trim()) {
      const s = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere('(LOWER(camp.name) LIKE :s OR LOWER(camp.segment) LIKE :s)', { s });
    }
    const parsedTagIds = this.parseTagIdsFilter(filters?.tagIds);
    if (parsedTagIds.length > 0) {
      const matchMode = filters?.tagMatch === 'all' ? 'all' : 'any';
      if (matchMode === 'all') {
        parsedTagIds.forEach((tid, idx) => {
          const pName = `campTagId_${idx}`;
          qb.andWhere(
            `EXISTS (SELECT 1 FROM voice_campaign_tags vct WHERE vct."campaignId" = camp.id AND vct."tagId" = :${pName})`,
            { [pName]: tid },
          );
        });
      } else {
        qb.andWhere(
          `EXISTS (SELECT 1 FROM voice_campaign_tags vct WHERE vct."campaignId" = camp.id AND vct."tagId" IN (:...anyCampTagIds))`,
          { anyCampTagIds: parsedTagIds },
        );
      }
    }
    const campaigns = await qb.orderBy('camp.createdAt', 'DESC').addOrderBy('camp.id', 'DESC').getMany();
    if (!this.voiceTagsService || campaigns.length === 0) {
      return campaigns.map((c) => ({ ...c, tags: [] }));
    }
    const tagMap = await this.voiceTagsService
      .getTagsForCampaigns(campaigns.map((c) => c.id))
      .catch(() => new Map<string, TagSummaryDto[]>());
    return campaigns.map((c) => ({ ...c, tags: tagMap.get(c.id) || [] }));
  }

  async createCampaign(data: Partial<VoiceCampaign>) {
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) {
      throw new BadRequestException('Campaign name is required.');
    }
    if (typeof data.maxRetries === 'number' && (data.maxRetries < 0 || data.maxRetries > 5)) {
      throw new BadRequestException('Max retries must be between 0 and 5.');
    }
    if (typeof data.retryDelayMinutes === 'number' && (data.retryDelayMinutes < 5 || data.retryDelayMinutes > 1440)) {
      throw new BadRequestException('Retry delay must be between 5 and 1440 minutes.');
    }
    const campaign = this.campaignRepo.create({
      ...data,
      name,
      activityLog: [{ action: 'Campaign Created', at: new Date().toISOString() }],
    });
    return this.campaignRepo.save(campaign);
  }

  async updateCampaign(id: string, dto: UpdateVoiceCampaignDto) {
    const campaign = await this.campaignRepo.findOne({ where: { id } });
    if (!campaign) throw new NotFoundException('Campaign not found');

    if (campaign.status === 'completed' || campaign.status === 'cancelled') {
      throw new BadRequestException(`Cannot edit a ${campaign.status} campaign.`);
    }
    if (campaign.status === 'running') {
      const execFieldsTouched =
        dto.segment !== undefined ||
        dto.scheduleAt !== undefined ||
        dto.maxRetries !== undefined ||
        dto.retryDelayMinutes !== undefined ||
        dto.campaignType !== undefined;
      if (execFieldsTouched) {
        throw new BadRequestException(
          'Cannot edit execution-critical fields (segment, schedule, retries, type) while campaign is running. Pause it first.',
        );
      }
    }

    if (dto.name !== undefined) {
      const cleanName = dto.name.trim();
      if (cleanName.length < 2) throw new BadRequestException('Campaign name must be at least 2 characters.');
      campaign.name = cleanName;
    }
    if (dto.description !== undefined) {
      campaign.description = dto.description === null ? null : dto.description.trim();
    }
    if (dto.objective !== undefined) {
      campaign.objective = dto.objective.trim();
    }
    if (dto.campaignType !== undefined) {
      campaign.campaignType = dto.campaignType.trim();
    }
    if (dto.segment !== undefined) {
      campaign.segment = dto.segment.trim();
    }
    if (dto.scheduleAt !== undefined) {
      campaign.scheduleAt = dto.scheduleAt ? new Date(dto.scheduleAt) : null;
    }
    if (dto.maxRetries !== undefined) {
      campaign.maxRetries = dto.maxRetries;
    }
    if (dto.retryDelayMinutes !== undefined) {
      campaign.retryDelayMinutes = dto.retryDelayMinutes;
    }

    const log = Array.isArray(campaign.activityLog) ? [...campaign.activityLog] : [];
    log.push({ action: 'Campaign Updated', at: new Date().toISOString() });
    campaign.activityLog = log;
    return this.campaignRepo.save(campaign);
  }

  async getCampaignDetails(id: string, options?: { includeArchived?: boolean }) {
    const campaign = await this.campaignRepo.findOne({ where: { id } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    const qb = this.callRepo.createQueryBuilder('c').where('c."campaignId" = :id', { id });
    if (!options?.includeArchived) {
      qb.andWhere('c."archivedAt" IS NULL');
    }
    const calls = await qb.orderBy('c.createdAt', 'DESC').addOrderBy('c.id', 'DESC').take(200).getMany();
    return { campaign, calls };
  }

  async deleteCampaign(id: string) {
    const campaign = await this.campaignRepo.findOne({ where: { id } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (campaign.status === 'running') {
      throw new BadRequestException('Cannot delete a running campaign. Pause or cancel it first.');
    }
    await this.campaignRepo.delete({ id });
    return { ok: true };
  }

  async launchCampaign(id: string) {
    const campaign = await this.campaignRepo.findOne({ where: { id } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (campaign.status === 'cancelled' || campaign.status === 'completed') {
      throw new BadRequestException(`Cannot launch a ${campaign.status} campaign.`);
    }
    const log = Array.isArray(campaign.activityLog) ? [...campaign.activityLog] : [];
    log.push({ action: 'Campaign Launched', at: new Date().toISOString() });
    campaign.status = 'running';
    campaign.activityLog = log;
    await this.campaignRepo.save(campaign);

    // Initiate outbound calls for target contacts (respecting opt-out & working hours)
    const settings = await this.getOrCreateSettings();
    const optOut = new Set(campaign.optOutContactIds || []);
    const targets = (campaign.targetContactIds || []).filter((cid) => !optOut.has(cid));
    let initiated = 0;
    for (const contactId of targets.slice(0, 25)) {
      try {
        const contact = await this.contactsService.findById(contactId);
        const contactTags = (contact as unknown as { tags?: string[] } | null)?.tags;
        const isOptedOut =
          Boolean(contact?.optOut) ||
          Boolean(contactTags && (contactTags.includes('dnd') || contactTags.includes('opt_out')));
        if (settings.dndCheckEnabled !== false && isOptedOut) {
          continue;
        }
        const dialPhone = contact?.phoneE164 || contact?.whatsappNumber;
        if (dialPhone) {
          await this.initiateOutboundCall({
            phoneNumber: dialPhone,
            crmContactId: contact.id,
            campaignId: campaign.id,
          });
          initiated++;
        }
      } catch (err) {
        this.logger.warn(`Campaign ${id} call skipped for ${contactId}: ${(err as Error).message}`);
      }
    }
    return { ok: true, campaign, initiated };
  }

  async updateCampaignStatus(id: string, status: VoiceCampaign['status'], actionLabel: string) {
    const campaign = await this.campaignRepo.findOne({ where: { id } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    const log = Array.isArray(campaign.activityLog) ? [...campaign.activityLog] : [];
    log.push({ action: actionLabel, at: new Date().toISOString() });
    campaign.status = status;
    campaign.activityLog = log;
    return this.campaignRepo.save(campaign);
  }

  private static readonly IST_OFFSET_MS = 330 * 60 * 1000;

  private toIstDateKey(date: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }

  private parseStrictIsoDateKey(raw: string, label: string): { year: number; month: number; day: number; key: string } {
    const clean = String(raw || '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
    if (!m) {
      throw new BadRequestException(`Invalid ${label}: "${clean}". Expected YYYY-MM-DD.`);
    }
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      Number.isNaN(check.getTime()) ||
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      throw new BadRequestException(`Invalid calendar ${label}: "${clean}".`);
    }
    return { year, month, day, key: clean };
  }

  private addDaysToDateKey(dateKey: string, deltaDays: number): string {
    const { year, month, day } = this.parseStrictIsoDateKey(dateKey, 'date');
    const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
    const y = String(shifted.getUTCFullYear()).padStart(4, '0');
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  private istDayStartUtc(dateKey: string): Date {
    const { year, month, day } = this.parseStrictIsoDateKey(dateKey, 'startDate');
    return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0) - VoiceCallingService.IST_OFFSET_MS);
  }

  private istDayEndUtc(dateKey: string): Date {
    const { year, month, day } = this.parseStrictIsoDateKey(dateKey, 'endDate');
    return new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999) - VoiceCallingService.IST_OFFSET_MS);
  }

  private resolveIstReportRange(filters: {
    range?: string;
    startDate?: string;
    endDate?: string;
  }): { startKey: string; endKey: string; start: Date; end: Date } {
    const hasStart = typeof filters.startDate === 'string' && filters.startDate.trim().length > 0;
    const hasEnd = typeof filters.endDate === 'string' && filters.endDate.trim().length > 0;

    let startKey: string;
    let endKey: string;

    if (filters.range === 'custom' || hasStart || hasEnd) {
      if (!hasStart || !hasEnd) {
        throw new BadRequestException('Both startDate and endDate are required for a custom date range.');
      }
      startKey = this.parseStrictIsoDateKey(filters.startDate!, 'startDate').key;
      endKey = this.parseStrictIsoDateKey(filters.endDate!, 'endDate').key;
      if (startKey > endKey) {
        throw new BadRequestException('startDate cannot be after endDate.');
      }
    } else {
      const todayKey = this.toIstDateKey(new Date());
      const r = filters.range || '7d';
      if (r === 'today') {
        startKey = todayKey;
        endKey = todayKey;
      } else if (r === 'yesterday') {
        const yest = this.addDaysToDateKey(todayKey, -1);
        startKey = yest;
        endKey = yest;
      } else if (r === '30d') {
        startKey = this.addDaysToDateKey(todayKey, -29);
        endKey = todayKey;
      } else if (r === 'month') {
        startKey = `${todayKey.slice(0, 7)}-01`;
        endKey = todayKey;
      } else if (r === 'year') {
        startKey = `${todayKey.slice(0, 4)}-01-01`;
        endKey = todayKey;
      } else {
        startKey = this.addDaysToDateKey(todayKey, -6);
        endKey = todayKey;
      }
    }

    const start = this.istDayStartUtc(startKey);
    const end = this.istDayEndUtc(endKey);
    const daySpan = Math.round((end.getTime() - start.getTime() + 1) / 86_400_000);
    if (daySpan > 366) {
      throw new BadRequestException('Date range cannot exceed 366 days.');
    }
    return { startKey, endKey, start, end };
  }

  private static readonly QUALIFIED_OUTCOMES = new Set([
    'qualified',
    'interested',
    'interested – requirement identified',
    'interested - requirement identified',
    'founder / director discussion requested',
  ]);

  private isQualifiedCall(call: Pick<VoiceCall, 'outcome' | 'bookingId'>): boolean {
    if (call.bookingId) return true;
    const norm = String(call.outcome || '').trim().toLowerCase();
    if (!norm) return false;
    return VoiceCallingService.QUALIFIED_OUTCOMES.has(norm);
  }

  async getReportsSummary(filters: {
    range?: string;
    startDate?: string;
    endDate?: string;
    direction?: string;
    campaignId?: string;
    language?: string;
    status?: string;
  }) {
    const { startKey, endKey, start, end } = this.resolveIstReportRange(filters);
    const isPostgres = this.callRepo.manager?.connection?.options?.type === 'postgres';

    const qb = this.callRepo.createQueryBuilder('c');
    if (isPostgres) {
      qb.where('COALESCE(c."createdAt", c."startedAt") >= :start AND COALESCE(c."createdAt", c."startedAt") <= :end', {
        start,
        end,
      });
    } else {
      qb.where(
        'julianday(COALESCE(c.createdAt, c.startedAt)) >= julianday(:startIso) AND julianday(COALESCE(c.createdAt, c.startedAt)) <= julianday(:endIso)',
        {
          startIso: start.toISOString(),
          endIso: end.toISOString(),
        },
      );
    }
    // Reports exclude soft-archived calls so archived records do not distort active analytics.
    qb.andWhere('c.archivedAt IS NULL');

    if (filters.direction && filters.direction !== 'all') {
      qb.andWhere('c.direction = :direction', { direction: filters.direction });
    }
    if (filters.campaignId && filters.campaignId !== 'all') {
      qb.andWhere('c.campaignId = :campaignId', { campaignId: filters.campaignId });
    }
    if (filters.language && filters.language !== 'all') {
      qb.andWhere('c.language = :language', { language: filters.language });
    }
    if (filters.status && filters.status !== 'all') {
      qb.andWhere('c.status = :status', { status: filters.status });
    }

    const calls = await qb.orderBy('c.createdAt', 'ASC').getMany();
    const campaigns = await this.campaignRepo.find({ order: { createdAt: 'DESC' } });
    const settings = await this.getOrCreateSettings();

    const answeredStatuses = new Set(['answered', 'in_progress', 'completed', 'transferred']);
    const missedStatuses = new Set(['missed', 'no_answer', 'busy']);

    let answeredCalls = 0;
    let missedCalls = 0;
    let failedCalls = 0;
    let completedCalls = 0;
    let transferredCalls = 0;
    let totalTalkSeconds = 0;
    let validDurationCount = 0;

    const inboundStats = { total: 0, answered: 0, missed: 0, failed: 0, durSum: 0, durCount: 0 };
    const outboundStats = { total: 0, answered: 0, missed: 0, failed: 0, durSum: 0, durCount: 0 };
    const langMap = new Map<string, { language: string; total: number; answered: number; failed: number; durSum: number; durCount: number; qualified: number }>();
    const outcomeMap = new Map<string, number>();
    const agentMap = new Map<
      string,
      {
        agentId: string | null;
        agentName: string;
        totalCalls: number;
        answeredCalls: number;
        completedCalls: number;
        failedCalls: number;
        durSum: number;
        durCount: number;
        qualifiedSet: Set<string>;
      }
    >();
    const dailyMap = new Map<string, { date: string; total: number; inbound: number; outbound: number; answered: number; missed: number; failed: number }>();

    // Pre-fill calendar days in Asia/Kolkata chronologically so missing days show 0
    let cursorKey = startKey;
    while (cursorKey <= endKey) {
      dailyMap.set(cursorKey, { date: cursorKey, total: 0, inbound: 0, outbound: 0, answered: 0, missed: 0, failed: 0 });
      cursorKey = this.addDaysToDateKey(cursorKey, 1);
    }

    const durationBuckets = { under30s: 0, s30to60: 0, m1to3: 0, m3to5: 0, m5to10: 0, above10m: 0 };

    const qualifiedKeys = new Set<string>();
    const bookingIds = new Set<string>();
    const linkedFollowUpIds = new Set<string>();
    const campaignPeriodMap = new Map<
      string,
      { periodCalls: number; periodAnswered: number; periodCompleted: number; periodFailed: number; periodQualified: number }
    >();

    for (const c of calls) {
      const isAns = Boolean(c.answeredAt) || answeredStatuses.has(c.status);
      const isMiss = !isAns && missedStatuses.has(c.status);
      const isFail = c.status === 'failed';
      const isQualified = this.isQualifiedCall(c);
      const duration = typeof c.durationSeconds === 'number' && Number.isFinite(c.durationSeconds) && c.durationSeconds > 0 ? c.durationSeconds : 0;

      if (isAns) answeredCalls++;
      if (isMiss) missedCalls++;
      if (isFail) failedCalls++;
      if (c.status === 'completed') completedCalls++;
      if (c.status === 'transferred') transferredCalls++;

      if (isAns && duration > 0) {
        totalTalkSeconds += duration;
        validDurationCount++;
        if (duration < 30) durationBuckets.under30s++;
        else if (duration < 60) durationBuckets.s30to60++;
        else if (duration <= 180) durationBuckets.m1to3++;
        else if (duration <= 300) durationBuckets.m3to5++;
        else if (duration <= 600) durationBuckets.m5to10++;
        else durationBuckets.above10m++;
      }

      const dirTarget = c.direction === 'inbound' ? inboundStats : outboundStats;
      dirTarget.total++;
      if (isAns) dirTarget.answered++;
      if (isMiss) dirTarget.missed++;
      if (isFail) dirTarget.failed++;
      if (isAns && duration > 0) {
        dirTarget.durSum += duration;
        dirTarget.durCount++;
      }

      const langKey = c.language || 'Unknown';
      const lEntry = langMap.get(langKey) || { language: langKey, total: 0, answered: 0, failed: 0, durSum: 0, durCount: 0, qualified: 0 };
      lEntry.total++;
      if (isAns) lEntry.answered++;
      if (isFail) lEntry.failed++;
      if (isAns && duration > 0) {
        lEntry.durSum += duration;
        lEntry.durCount++;
      }
      if (isQualified) lEntry.qualified++;
      langMap.set(langKey, lEntry);

      // Outcome breakdown (preserve distinct outcomes; label null/empty explicitly)
      const outcomeLabel = typeof c.outcome === 'string' && c.outcome.trim() ? c.outcome.trim() : 'Unknown / Not Recorded';
      outcomeMap.set(outcomeLabel, (outcomeMap.get(outcomeLabel) || 0) + 1);

      // Multi-agent breakdown using actual stored assignedEmployeeId (separate Unassigned group)
      const rawAgentId = typeof c.assignedEmployeeId === 'string' && c.assignedEmployeeId.trim() ? c.assignedEmployeeId.trim() : null;
      const agentKey = rawAgentId || '__unassigned__';
      const aEntry = agentMap.get(agentKey) || {
        agentId: rawAgentId,
        agentName: rawAgentId || 'Unassigned',
        totalCalls: 0,
        answeredCalls: 0,
        completedCalls: 0,
        failedCalls: 0,
        durSum: 0,
        durCount: 0,
        qualifiedSet: new Set<string>(),
      };
      aEntry.totalCalls++;
      if (isAns) aEntry.answeredCalls++;
      if (c.status === 'completed') aEntry.completedCalls++;
      if (isFail) aEntry.failedCalls++;
      if (isAns && duration > 0) {
        aEntry.durSum += duration;
        aEntry.durCount++;
      }
      if (isQualified) aEntry.qualifiedSet.add(c.crmContactId || c.id);
      agentMap.set(agentKey, aEntry);

      // Daily trend bucketed by Asia/Kolkata calendar date
      const effectiveCreated = c.createdAt || c.startedAt;
      const createdDate = effectiveCreated ? new Date(effectiveCreated) : start;
      const dateKey = this.toIstDateKey(createdDate);
      const dEntry = dailyMap.get(dateKey) || { date: dateKey, total: 0, inbound: 0, outbound: 0, answered: 0, missed: 0, failed: 0 };
      dEntry.total++;
      if (c.direction === 'inbound') dEntry.inbound++;
      else dEntry.outbound++;
      if (isAns) dEntry.answered++;
      if (isMiss) dEntry.missed++;
      if (isFail) dEntry.failed++;
      dailyMap.set(dateKey, dEntry);

      if (c.campaignId) {
        const cp = campaignPeriodMap.get(c.campaignId) || {
          periodCalls: 0,
          periodAnswered: 0,
          periodCompleted: 0,
          periodFailed: 0,
          periodQualified: 0,
        };
        cp.periodCalls++;
        if (isAns) cp.periodAnswered++;
        if (c.status === 'completed') cp.periodCompleted++;
        if (isFail) cp.periodFailed++;
        if (isQualified) cp.periodQualified++;
        campaignPeriodMap.set(c.campaignId, cp);
      }

      if (isQualified) {
        qualifiedKeys.add(c.crmContactId || c.id);
      }
      if (c.bookingId) bookingIds.add(c.bookingId);
      if (c.followUpId) linkedFollowUpIds.add(c.followUpId);
    }

    // Verify real follow-up records exist when CrmFollowUp repository is accessible
    let followUpsCreated = linkedFollowUpIds.size;
    if (linkedFollowUpIds.size > 0 && this.callRepo.manager?.getRepository) {
      try {
        const followUpRepo = this.callRepo.manager.getRepository(CrmFollowUp);
        const ids = Array.from(linkedFollowUpIds);
        const existingCount = await followUpRepo.count({ where: { id: In(ids) } });
        followUpsCreated = existingCount;
      } catch {
        // Fallback to distinct non-empty followUpId references when table/manager is mocked
        followUpsCreated = linkedFollowUpIds.size;
      }
    }

    const totalCalls = calls.length;
    const answerRate = totalCalls > 0 ? Math.round((answeredCalls / totalCalls) * 1000) / 10 : 0;
    const avgDurationSeconds = validDurationCount > 0 ? Math.round(totalTalkSeconds / validDurationCount) : 0;
    const qualifiedLeads = qualifiedKeys.size;
    const confirmedBookings = bookingIds.size;
    const bookingConversionRate = qualifiedLeads > 0 ? Math.round((confirmedBookings / qualifiedLeads) * 1000) / 10 : 0;

    const outcomeBreakdown = Array.from(outcomeMap.entries())
      .map(([outcome, count]) => ({
        outcome,
        count,
        percentage: totalCalls > 0 ? Math.round((count / totalCalls) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.count - a.count || a.outcome.localeCompare(b.outcome));

    const agentBreakdown = Array.from(agentMap.values())
      .map((a) => ({
        agentId: a.agentId,
        agentName: a.agentName,
        totalCalls: a.totalCalls,
        answeredCalls: a.answeredCalls,
        completedCalls: a.completedCalls,
        failedCalls: a.failedCalls,
        avgDurationSeconds: a.durCount > 0 ? Math.round(a.durSum / a.durCount) : 0,
        qualifiedLeads: a.qualifiedSet.size,
        percentage: totalCalls > 0 ? Math.round((a.totalCalls / totalCalls) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.totalCalls - a.totalCalls || a.agentName.localeCompare(b.agentName));

    const dailyTrends = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    return {
      generatedAt: new Date().toISOString(),
      timezone: 'Asia/Kolkata',
      archivePolicy: 'excluded',
      period: {
        startDate: startKey,
        endDate: endKey,
        startUtc: start.toISOString(),
        endUtc: end.toISOString(),
      },
      kpis: {
        totalCalls,
        answeredCalls,
        missedCalls,
        failedCalls,
        completedCalls,
        transferredCalls,
        avgDurationSeconds,
        totalTalkSeconds,
        answerRate,
        qualifiedLeads,
        confirmedBookings,
        followUpsCreated,
        bookingConversionRate,
      },
      directionBreakdown: {
        inbound: {
          ...inboundStats,
          answerRate: inboundStats.total > 0 ? Math.round((inboundStats.answered / inboundStats.total) * 1000) / 10 : 0,
          avgDurationSeconds: inboundStats.durCount > 0 ? Math.round(inboundStats.durSum / inboundStats.durCount) : 0,
        },
        outbound: {
          ...outboundStats,
          answerRate: outboundStats.total > 0 ? Math.round((outboundStats.answered / outboundStats.total) * 1000) / 10 : 0,
          avgDurationSeconds: outboundStats.durCount > 0 ? Math.round(outboundStats.durSum / outboundStats.durCount) : 0,
        },
      },
      languageBreakdown: Array.from(langMap.values()).map((l) => ({
        language: l.language,
        total: l.total,
        answered: l.answered,
        failed: l.failed,
        avgDurationSeconds: l.durCount > 0 ? Math.round(l.durSum / l.durCount) : 0,
        qualifiedLeads: l.qualified,
      })),
      outcomeBreakdown,
      agentBreakdown,
      durationBuckets,
      dailyTrends,
      agentPerformance: {
        agentName: settings.agentName,
        totalCalls,
        answeredCalls,
        completedCalls,
        transferredCalls,
        failedCalls,
        avgDurationSeconds,
        qualifiedLeads,
        completionRate: totalCalls > 0 ? Math.round((completedCalls / totalCalls) * 1000) / 10 : 0,
      },
      campaigns: campaigns.map((camp) => {
        const period = campaignPeriodMap.get(camp.id) || {
          periodCalls: 0,
          periodAnswered: 0,
          periodCompleted: 0,
          periodFailed: 0,
          periodQualified: 0,
        };
        return {
          id: camp.id,
          name: camp.name,
          objective: camp.objective,
          status: camp.status,
          periodCalls: period.periodCalls,
          periodAnswered: period.periodAnswered,
          periodCompleted: period.periodCompleted,
          periodFailed: period.periodFailed,
          periodQualified: period.periodQualified,
          lifetimeTotalContacts: Array.isArray(camp.targetContactIds) ? camp.targetContactIds.length : 0,
          answeredCount: camp.answeredCount || 0,
          qualifiedCount: camp.qualifiedCount || 0,
          failedCount: camp.failedCount || 0,
          completedCount: camp.completedCount || 0,
        };
      }),
    };
  }

  async exportReportsCsv(filters: {
    range?: string;
    startDate?: string;
    endDate?: string;
    direction?: string;
    campaignId?: string;
    language?: string;
    status?: string;
  }): Promise<string> {
    const summary = await this.getReportsSummary(filters);
    const safeCell = (v: unknown) => {
      const s = String(v ?? '');
      const neutralized = /^[=+\-@]/.test(s) ? `'${s}` : s;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };
    const lines: string[] = [
      ['Report Generated', summary.generatedAt, 'Timezone', summary.timezone].map(safeCell).join(','),
      ['Period Start (IST)', summary.period.startDate, 'Period End (IST)', summary.period.endDate].map(safeCell).join(','),
      '',
      ['Metric', 'Value'].map(safeCell).join(','),
      ['Total Calls', summary.kpis.totalCalls].map(safeCell).join(','),
      ['Answered Calls', summary.kpis.answeredCalls].map(safeCell).join(','),
      ['Missed Calls', summary.kpis.missedCalls].map(safeCell).join(','),
      ['Failed Calls', summary.kpis.failedCalls].map(safeCell).join(','),
      ['Completed Calls', summary.kpis.completedCalls].map(safeCell).join(','),
      ['Answer Rate (%)', summary.kpis.answerRate].map(safeCell).join(','),
      ['Avg Answered Duration (s)', summary.kpis.avgDurationSeconds].map(safeCell).join(','),
      ['Total Talk Time (s)', summary.kpis.totalTalkSeconds].map(safeCell).join(','),
      ['Qualified Leads', summary.kpis.qualifiedLeads].map(safeCell).join(','),
      ['Confirmed Bookings', summary.kpis.confirmedBookings].map(safeCell).join(','),
      ['Follow-ups Created', summary.kpis.followUpsCreated].map(safeCell).join(','),
      ['Booking Conversion Rate (%)', summary.kpis.bookingConversionRate].map(safeCell).join(','),
      '',
      ['Calls by Outcome', 'Count', 'Percentage (%)'].map(safeCell).join(','),
      ...summary.outcomeBreakdown.map((o) => [o.outcome, o.count, o.percentage].map(safeCell).join(',')),
      '',
      ['Calls by Agent', 'Total Calls', 'Answered', 'Completed', 'Failed', 'Qualified Leads', 'Avg Duration (s)'].map(safeCell).join(','),
      ...summary.agentBreakdown.map((a) =>
        [a.agentName, a.totalCalls, a.answeredCalls, a.completedCalls, a.failedCalls, a.qualifiedLeads, a.avgDurationSeconds].map(safeCell).join(','),
      ),
      '',
      ['Daily Trend (IST)', 'Total', 'Inbound', 'Outbound', 'Answered', 'Missed', 'Failed'].map(safeCell).join(','),
      ...summary.dailyTrends.map((d) =>
        [d.date, d.total, d.inbound, d.outbound, d.answered, d.missed, d.failed].map(safeCell).join(','),
      ),
      '',
      ['Campaign', 'Status', 'Period Calls', 'Period Answered', 'Period Qualified', 'Period Failed', 'Lifetime Completed', 'Lifetime Failed'].map(safeCell).join(','),
      ...summary.campaigns.map((c) =>
        [c.name, c.status, c.periodCalls, c.periodAnswered, c.periodQualified, c.periodFailed, c.completedCount, c.failedCount].map(safeCell).join(','),
      ),
    ];
    return lines.join('\n');
  }

  async analyzeCallIntelligence(callId: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    const transcripts = await this.transcriptRepo.find({ where: { callId }, order: { createdAt: 'ASC' } });

    if (transcripts.length === 0) {
      const unavailable = {
        status: 'unavailable',
        analyzedAt: new Date().toISOString(),
        version: 'v1',
        reason: 'No transcript available for analysis.',
      };
      call.intelligenceData = unavailable;
      await this.callRepo.save(call);
      return unavailable;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      const failed = {
        status: 'failed',
        analyzedAt: new Date().toISOString(),
        version: 'v1',
        reason: 'GEMINI_API_KEY is not configured.',
      };
      call.intelligenceData = failed;
      await this.callRepo.save(call);
      return failed;
    }

    const transcriptText = transcripts.map((t) => `${t.speaker}: ${t.text}`).join('\n');
    const prompt = `Analyze this travel agency phone call transcript and return ONLY valid JSON with keys:
- summary: concise 2-3 sentence summary
- intent: { category: "High Booking Intent"|"Interested"|"Information Seeking"|"Price Sensitive"|"Follow-up Required"|"Not Interested"|"Unclear", evidence: string }
- objections: array of { category: string, excerpt: string, suggestedResponse: string, resolved: boolean }
- qualityDimensions: array of { name: string, score: number (1-10), evidence: string, explanation: string }
- suggestedActions: array of { id: string, type: "create_followup"|"send_whatsapp"|"no_action", reason: string }
- improvementInsights: array of short strings

Transcript:
${transcriptText}`;

    try {
      let rawText = '{}';
      if (this.geminiService) {
        const gRes = await this.geminiService.generateResponse({
          apiKey,
          message: prompt,
          temperature: 0.2,
          maxTokens: 2048,
        });
        rawText = (gRes.text || '{}')
          .replace(/^```json\s*/i, '')
          .replace(/```$/i, '')
          .trim();
      } else {
        throw new Error('GeminiService is not available.');
      }
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawText) as Record<string, unknown>;
      } catch {
        parsed = {
          summary: rawText.slice(0, 600),
          intent: { category: 'Unclear', evidence: 'AI returned non-JSON summary' },
          objections: [],
          qualityDimensions: [],
          suggestedActions: [],
          improvementInsights: [],
        };
      }
      const result = {
        status: 'completed',
        analyzedAt: new Date().toISOString(),
        version: 'v1',
        ...parsed,
        suggestedActions: Array.isArray(parsed.suggestedActions)
          ? parsed.suggestedActions.map((a: Record<string, unknown>, idx: number) => ({
              id: String(a.id || `act-${idx + 1}`),
              type: String(a.type || 'create_followup'),
              reason: String(a.reason || ''),
              status: 'pending',
            }))
          : [],
      };
      call.intelligenceData = result;
      if (!call.summary && typeof parsed.summary === 'string') {
        call.summary = parsed.summary;
      }
      await this.callRepo.save(call);
      return result;
    } catch (err) {
      const failed = {
        status: 'failed',
        analyzedAt: new Date().toISOString(),
        version: 'v1',
        reason: (err as Error).message,
      };
      call.intelligenceData = failed;
      await this.callRepo.save(call);
      return failed;
    }
  }

  async decideSuggestedAction(callId: string, actionId: string, decision: 'approved' | 'rejected') {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    const intel = (call.intelligenceData || {}) as Record<string, any>;
    const actions = Array.isArray(intel.suggestedActions) ? [...intel.suggestedActions] : [];
    const idx = actions.findIndex((a) => a.id === actionId);
    if (idx === -1) throw new NotFoundException('Suggested action not found');
    actions[idx] = { ...actions[idx], status: decision, decidedAt: new Date().toISOString() };
    call.intelligenceData = { ...intel, suggestedActions: actions };
    await this.callRepo.save(call);
    return { ok: true, action: actions[idx] };
  }

  private async appendTranscript(
    callId: string,
    speaker: VoiceCallTranscript['speaker'],
    text: string,
    language: string,
    stage: string,
    confidence?: number | null,
  ) {
    const row = this.transcriptRepo.create({
      callId,
      speaker,
      text,
      language,
      stage,
      confidence: confidence ?? null,
      timestampMs: Date.now() % 1000000000,
      createdAt: new Date(),
    });
    return this.transcriptRepo.save(row);
  }

}
