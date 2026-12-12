import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as crypto from 'crypto';
import { VoiceCall, VoiceProvider } from '../entities/voice-call.entity';
import { VoiceCallTranscript } from '../entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from '../entities/voice-agent-settings.entity';
import { VoiceCampaign } from '../entities/voice-campaign.entity';
import { VoiceWebhookLog } from '../entities/voice-webhook-log.entity';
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

@Injectable()
export class VoiceCallingService {
  private readonly logger = createLogger('VoiceCallingService');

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
    Object.assign(settings, patch);
    return this.settingsRepo.save(settings);
  }

  private normalizePhone(phone: string): string {
    const digits = phone.replace(/[^\d+]/g, '');
    if (digits.startsWith('+')) return digits;
    if (digits.length === 10) return `+91${digits}`;
    return `+${digits}`;
  }

  private async findCrmContactByPhone(phone: string): Promise<CrmContact | null> {
    const normalized = this.normalizePhone(phone);
    const digits = normalized.replace(/\D/g, '');
    const last10 = digits.slice(-10);
    const { items } = await this.contactsService.list({ search: last10, take: 5 });
    return items.find((c) => c.whatsappNumber.includes(last10) || (c.phoneE164 && c.phoneE164.includes(last10))) || null;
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
      startedAt: new Date(),
      answeredAt: new Date(),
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

    const contactTags = (contact as unknown as { tags?: string[] } | null)?.tags;
    if (contactTags && (contactTags.includes('dnd') || contactTags.includes('opt_out'))) {
      throw new BadRequestException('Customer has opted out / DND enabled');
    }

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
      startedAt: new Date(),
    });
    const saved = await this.callRepo.save(call);

    const provider = this.getProvider(settings.provider);
    if (provider.isConfigured()) {
      try {
        const webhookUrl = `${process.env.PUBLIC_BASE_URL || 'http://localhost:3000'}/api/voice/webhooks/${settings.provider}`;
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

  async processCustomerUtterance(callId: string, utterance: string, confidence = 0.95) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');

    const [history, contact, settings] = await Promise.all([
      this.transcriptRepo.find({ where: { callId }, order: { createdAt: 'ASC' } }),
      call.crmContactId ? this.contactsService.findById(call.crmContactId).catch(() => null) : Promise.resolve(null),
      this.getOrCreateSettings().catch(() => null),
    ]);

    const turn = await this.aiEngine.processTurn({ call, utterance, history, contact, settings });

    call.language = turn.detectedLanguage;
    call.conversationStage = turn.nextStage;
    call.extractedRequirements = turn.extractedRequirements;
    call.recommendedPackageIds = turn.recommendedPackages.map((p) => p.id);
    if (turn.selectedPackageId) call.selectedPackageId = turn.selectedPackageId;
    if (turn.outcome) call.outcome = turn.outcome;

    if (turn.shouldTransferToHuman) {
      call.status = 'transferred';
      call.transferReason = turn.transferReason || 'Handover requested';
    }

    await Promise.all([
      this.appendTranscript(callId, 'customer', utterance, call.language, call.conversationStage, confidence),
      this.callRepo.save(call),
    ]);
    await this.appendTranscript(callId, 'ai', turn.replyText, turn.detectedLanguage, turn.nextStage);

    const reqs = turn.extractedRequirements || {};
    if (
      call.crmContactId &&
      (reqs.destination || reqs.budget || reqs.adults || reqs.technologyRequirement || reqs.callbackPreference || reqs.requestedFounderDiscussion)
    ) {
      await this.syncCrmContactWithRetry(call.crmContactId, reqs);
    }

    return { call, turn, turnNumber: Math.floor(history.length / 2) + 1 };
  }

  private async syncCrmContactWithRetry(contactId: string, reqs: Record<string, unknown>, attempts = 2) {
    for (let i = 0; i < attempts; i++) {
      try {
        const existing = await this.contactsService.findById(contactId).catch(() => null);
        if (!existing) return;
        await this.contactsService.update(existing.id, {
          destination: (reqs.destination as string) || existing.destination || undefined,
          budget: (reqs.budget as number) || existing.budget || undefined,
          adults: (reqs.adults as number) || existing.adults || undefined,
          leadStatus:
            existing.leadStatus === 'new' && (reqs.destination || reqs.technologyRequirement || reqs.requestedFounderDiscussion)
              ? 'qualified'
              : existing.leadStatus,
        });
        return;
      } catch (err) {
        if (i === attempts - 1) {
          this.logger.warn(`CRM sync failed for ${contactId} after ${attempts} attempts: ${(err as Error).message}`);
        }
      }
    }
  }

  async handleTwilioTerminalCallback(callSid: string, twilioStatus: string, durationSeconds?: number) {
    const call = await this.callRepo.findOne({ where: { providerCallId: callSid } });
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
    return this.completeCall(call.id, {
      status: statusMap[twilioStatus] || 'completed',
      durationSeconds,
    });
  }

  async completeCall(callId: string, overrides?: { status?: VoiceCall['status']; durationSeconds?: number; recordingUrl?: string }) {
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

    // Sync to CRM safely (never overwrite existing non-empty fields with empty values)
    const reqs = call.extractedRequirements || {};
    if (call.crmContactId) {
      const existing = await this.contactsService.findById(call.crmContactId).catch(() => null);
      if (existing) {
        await this.contactsService.update(existing.id, {
          destination: (reqs.destination as string) || existing.destination || undefined,
          budget: (reqs.budget as number) || existing.budget || undefined,
          adults: (reqs.adults as number) || existing.adults || undefined,
          leadStatus:
            existing.leadStatus === 'new' && (reqs.destination || reqs.technologyRequirement || reqs.requestedFounderDiscussion)
              ? 'qualified'
              : existing.leadStatus,
        });
      }
    } else if (call.phoneE164) {
      const created = await this.contactsService.create({
        name: call.customerName || `Voice Lead ${call.phoneNumber}`,
        whatsappNumber: call.phoneE164.replace(/\D/g, ''),
        destination: (reqs.destination as string) || undefined,
        budget: (reqs.budget as number) || undefined,
        adults: (reqs.adults as number) || undefined,
        leadStatus: reqs.destination || reqs.technologyRequirement || reqs.requestedFounderDiscussion ? 'qualified' : 'new',
        assignedAgentId: call.assignedEmployeeId || undefined,
      });
      call.crmContactId = created.id;
    }

    return this.callRepo.save(call);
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

  async getOverviewStats(filters?: { range?: string; startDate?: string; endDate?: string }) {
    const { start, end, prevStart, prevEnd } = this.resolveDateRange(filters?.range, filters?.startDate, filters?.endDate);
    const allCalls = await this.callRepo.find({ order: { startedAt: 'DESC' } });

    const inRange = (c: VoiceCall, s: Date, e: Date) => {
      const dt = c.startedAt || c.createdAt;
      if (!dt) return false;
      const t = new Date(dt).getTime();
      return t >= s.getTime() && t <= e.getTime();
    };

    const calls = allCalls.filter((c) => inRange(c, start, end));
    const prevCalls = allCalls.filter((c) => inRange(c, prevStart, prevEnd));

    const total = calls.length;
    const prevTotal = prevCalls.length;
    const totalChangePct = prevTotal > 0 ? Math.round(((total - prevTotal) / prevTotal) * 100) : null;

    const inbound = calls.filter((c) => c.direction === 'inbound').length;
    const outbound = calls.filter((c) => c.direction === 'outbound').length;
    const answered = calls.filter((c) => Boolean(c.answeredAt) || c.status === 'completed' || c.status === 'in_progress').length;
    const missed = calls.filter((c) => c.status === 'missed' || c.status === 'no_answer').length;
    const failed = calls.filter((c) => c.status === 'failed' || c.status === 'busy').length;
    const completed = calls.filter((c) => c.status === 'completed').length;
    const transferred = calls.filter((c) => c.status === 'transferred').length;

    const eligibleDurations = calls.filter((c) => (c.durationSeconds || 0) > 0).map((c) => c.durationSeconds);
    const avgDurationSeconds =
      eligibleDurations.length > 0
        ? Math.round(eligibleDurations.reduce((a, b) => a + b, 0) / eligibleDurations.length)
        : 0;

    const qualifiedLeads = calls.filter((c) => Boolean(c.crmContactId) && Object.keys(c.extractedRequirements || {}).length > 0).length;
    const bookingsGenerated = calls.filter((c) => Boolean(c.bookingId)).length;
    const followUpRequired = calls.filter((c) => c.status === 'transferred' || c.status === 'missed' || Boolean(c.followUpId)).length;
    const conversionRate = qualifiedLeads > 0 ? Math.round((bookingsGenerated / qualifiedLeads) * 100) : 0;

    // Daily activity series
    const dayMap = new Map<string, { date: string; total: number; answered: number; failed: number }>();
    for (const c of calls) {
      const dt = new Date(c.startedAt || c.createdAt || Date.now());
      const key = dt.toISOString().slice(0, 10);
      const row = dayMap.get(key) || { date: key, total: 0, answered: 0, failed: 0 };
      row.total += 1;
      if (Boolean(c.answeredAt) || c.status === 'completed' || c.status === 'in_progress') row.answered += 1;
      if (c.status === 'failed' || c.status === 'busy') row.failed += 1;
      dayMap.set(key, row);
    }
    const dailyActivity = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    // Language distribution
    const langCounts = { gu: 0, hi: 0, en: 0, other: 0 };
    for (const c of calls) {
      if (c.language === 'gu' || c.language === 'gu-en') langCounts.gu += 1;
      else if (c.language === 'hi' || c.language === 'hi-en') langCounts.hi += 1;
      else if (c.language === 'en') langCounts.en += 1;
      else langCounts.other += 1;
    }

    // Duration buckets
    const durationBuckets = { under1m: 0, m1to3: 0, m3to5: 0, m5to10: 0, above10m: 0 };
    for (const d of eligibleDurations) {
      if (d < 60) durationBuckets.under1m += 1;
      else if (d < 180) durationBuckets.m1to3 += 1;
      else if (d < 300) durationBuckets.m3to5 += 1;
      else if (d < 600) durationBuckets.m5to10 += 1;
      else durationBuckets.above10m += 1;
    }

    // Data-backed insights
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

    const recentContacts = await this.contactsService.list({ take: 6 }).catch(() => ({ items: [] }));
    const upcomingFollowUps = await this.followUpsService.list({ take: 6 }).catch(() => ({ items: [] }));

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
      recentCalls: calls.slice(0, 10),
      recentQualifiedLeads: recentContacts.items || [],
      upcomingFollowUps: upcomingFollowUps.items || [],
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
    take?: number;
    skip?: number;
  }) {
    const liveStatuses = ['queued', 'initiated', 'ringing', 'answered', 'in_progress', 'transferring'];
    const qb = this.callRepo.createQueryBuilder('c');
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

    const sortCol = filters.sortBy === 'durationSeconds' ? 'c.durationSeconds' : 'c.createdAt';
    const sortDir = filters.sortOrder === 'ASC' ? 'ASC' : 'DESC';
    qb.orderBy(sortCol, sortDir).take(filters.take || 50).skip(filters.skip || 0);
    const [items, total] = await qb.getManyAndCount();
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
    return {
      call,
      transcripts,
      crmContact,
      agentName: settings.agentName,
      providerStatus: {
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

  async listCampaigns() {
    return this.campaignRepo.find({ order: { createdAt: 'DESC' } });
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

  async getCampaignDetails(id: string) {
    const campaign = await this.campaignRepo.findOne({ where: { id } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    const calls = await this.callRepo.find({
      where: { campaignId: id },
      order: { createdAt: 'DESC' },
      take: 200,
    });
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
    const optOut = new Set(campaign.optOutContactIds || []);
    const targets = (campaign.targetContactIds || []).filter((cid) => !optOut.has(cid));
    let initiated = 0;
    for (const contactId of targets.slice(0, 25)) {
      try {
        const contact = await this.contactsService.findById(contactId);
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

  async getReportsSummary(filters: {
    range?: string;
    startDate?: string;
    endDate?: string;
    direction?: string;
    campaignId?: string;
    language?: string;
    status?: string;
  }) {
    const now = new Date();
    let start: Date;
    let end: Date = new Date(now);
    end.setHours(23, 59, 59, 999);

    if (filters.startDate && filters.endDate) {
      start = new Date(filters.startDate);
      end = new Date(filters.endDate);
      end.setHours(23, 59, 59, 999);
    } else {
      start = new Date(now);
      const r = filters.range || '7d';
      if (r === 'today') {
        start.setHours(0, 0, 0, 0);
      } else if (r === 'yesterday') {
        start.setDate(start.getDate() - 1);
        start.setHours(0, 0, 0, 0);
        end = new Date(start);
        end.setHours(23, 59, 59, 999);
      } else if (r === '30d') {
        start.setDate(start.getDate() - 29);
        start.setHours(0, 0, 0, 0);
      } else if (r === 'month') {
        start = new Date(now.getFullYear(), now.getMonth(), 1);
      } else if (r === 'year') {
        start = new Date(now.getFullYear(), 0, 1);
      } else {
        start.setDate(start.getDate() - 6);
        start.setHours(0, 0, 0, 0);
      }
    }

    const qb = this.callRepo
      .createQueryBuilder('c')
      .where('c.createdAt >= :start AND c.createdAt <= :end', { start, end });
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

    const answeredSet = new Set(['answered', 'in_progress', 'completed', 'transferred']);
    const missedSet = new Set(['missed', 'no_answer', 'busy']);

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
    const dailyMap = new Map<string, { date: string; total: number; inbound: number; outbound: number; answered: number; missed: number; failed: number }>();
    const durationBuckets = { under30s: 0, s30to60: 0, m1to3: 0, m3to5: 0, m5to10: 0, above10m: 0 };

    const qualifiedContactIds = new Set<string>();
    const bookingIds = new Set<string>();
    const followUpIds = new Set<string>();

    for (const c of calls) {
      const isAns = answeredSet.has(c.status);
      const isMiss = missedSet.has(c.status);
      const isFail = c.status === 'failed';
      if (isAns) answeredCalls++;
      if (isMiss) missedCalls++;
      if (isFail) failedCalls++;
      if (c.status === 'completed') completedCalls++;
      if (c.status === 'transferred') transferredCalls++;

      if (isAns && c.durationSeconds > 0) {
        totalTalkSeconds += c.durationSeconds;
        validDurationCount++;
        if (c.durationSeconds < 30) durationBuckets.under30s++;
        else if (c.durationSeconds < 60) durationBuckets.s30to60++;
        else if (c.durationSeconds <= 180) durationBuckets.m1to3++;
        else if (c.durationSeconds <= 300) durationBuckets.m3to5++;
        else if (c.durationSeconds <= 600) durationBuckets.m5to10++;
        else durationBuckets.above10m++;
      }

      const dirTarget = c.direction === 'inbound' ? inboundStats : outboundStats;
      dirTarget.total++;
      if (isAns) dirTarget.answered++;
      if (isMiss) dirTarget.missed++;
      if (isFail) dirTarget.failed++;
      if (isAns && c.durationSeconds > 0) {
        dirTarget.durSum += c.durationSeconds;
        dirTarget.durCount++;
      }

      const langKey = c.language || 'Unknown';
      const lEntry = langMap.get(langKey) || { language: langKey, total: 0, answered: 0, failed: 0, durSum: 0, durCount: 0, qualified: 0 };
      lEntry.total++;
      if (isAns) lEntry.answered++;
      if (isFail) lEntry.failed++;
      if (isAns && c.durationSeconds > 0) {
        lEntry.durSum += c.durationSeconds;
        lEntry.durCount++;
      }
      if (c.outcome === 'qualified' || c.bookingId) lEntry.qualified++;
      langMap.set(langKey, lEntry);

      const dateKey = (c.createdAt ? new Date(c.createdAt) : new Date()).toISOString().slice(0, 10);
      const dEntry = dailyMap.get(dateKey) || { date: dateKey, total: 0, inbound: 0, outbound: 0, answered: 0, missed: 0, failed: 0 };
      dEntry.total++;
      if (c.direction === 'inbound') dEntry.inbound++;
      else dEntry.outbound++;
      if (isAns) dEntry.answered++;
      if (isMiss) dEntry.missed++;
      if (isFail) dEntry.failed++;
      dailyMap.set(dateKey, dEntry);

      if (c.crmContactId && (c.outcome === 'qualified' || c.bookingId)) {
        qualifiedContactIds.add(c.crmContactId);
      }
      if (c.bookingId) bookingIds.add(c.bookingId);
      if (c.followUpId) followUpIds.add(c.followUpId);
    }

    const totalCalls = calls.length;
    const answerRate = totalCalls > 0 ? Math.round((answeredCalls / totalCalls) * 1000) / 10 : 0;
    const avgDurationSeconds = validDurationCount > 0 ? Math.round(totalTalkSeconds / validDurationCount) : 0;
    const qualifiedLeads = qualifiedContactIds.size;
    const confirmedBookings = bookingIds.size;
    const bookingConversionRate = qualifiedLeads > 0 ? Math.round((confirmedBookings / qualifiedLeads) * 1000) / 10 : 0;

    return {
      generatedAt: new Date().toISOString(),
      period: { startDate: start.toISOString(), endDate: end.toISOString() },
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
        followUpsCreated: followUpIds.size,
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
      durationBuckets,
      dailyTrends: Array.from(dailyMap.values()),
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
      campaigns: campaigns.map((camp) => ({
        id: camp.id,
        name: camp.name,
        objective: camp.objective,
        status: camp.status,
        answeredCount: camp.answeredCount || 0,
        qualifiedCount: camp.qualifiedCount || 0,
        failedCount: camp.failedCount || 0,
        completedCount: camp.completedCount || 0,
      })),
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
    const lines = [
      ['Report Generated', summary.generatedAt].map(safeCell).join(','),
      ['Period Start', summary.period.startDate, 'Period End', summary.period.endDate].map(safeCell).join(','),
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
    confidence?: number,
  ) {
    const row = this.transcriptRepo.create({
      callId,
      speaker,
      text,
      language,
      stage,
      confidence: confidence ?? null,
      timestampMs: Date.now() % 1000000000,
    });
    return this.transcriptRepo.save(row);
  }

}
