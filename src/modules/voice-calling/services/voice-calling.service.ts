import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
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
import { CrmContactsService } from '../../crm/services/crm-contacts.service';
import { CrmFollowUpsService } from '../../crm/services/crm-follow-ups.service';
import { TravelPackagesService } from '../../crm/services/travel-packages.service';
import { WhatsAppCloudService } from '../../crm/services/whatsapp-cloud.service';
import { CrmContact } from '../../crm/entities/crm-contact.entity';
import { createLogger } from '../../../common/services/logger.service';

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
    bypassHoursCheck?: boolean;
  }) {
    const settings = await this.getOrCreateSettings();
    if (!params.bypassHoursCheck && !this.isWithinWorkingHours(settings)) {
      throw new BadRequestException(
        `Outbound calls are restricted outside business hours (${settings.workingHoursStart} - ${settings.workingHoursEnd} ${settings.timezone})`,
      );
    }

    const phoneE164 = this.normalizePhone(params.phoneNumber);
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
    }

    return saved;
  }

  async processCustomerUtterance(callId: string, utterance: string, confidence = 0.95) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');

    const history = await this.transcriptRepo.find({
      where: { callId },
      order: { createdAt: 'ASC' },
    });

    await this.appendTranscript(callId, 'customer', utterance, call.language, call.conversationStage, confidence);

    const contact = call.crmContactId
      ? await this.contactsService.findById(call.crmContactId).catch(() => null)
      : null;

    const turn = await this.aiEngine.processTurn({ call, utterance, history, contact });

    call.language = turn.detectedLanguage;
    call.conversationStage = turn.nextStage;
    call.extractedRequirements = turn.extractedRequirements;
    call.recommendedPackageIds = turn.recommendedPackages.map((p) => p.id);
    if (turn.selectedPackageId) call.selectedPackageId = turn.selectedPackageId;

    if (turn.shouldTransferToHuman) {
      call.status = 'transferred';
      call.transferReason = turn.transferReason || 'Handover requested';
    }

    await this.callRepo.save(call);
    await this.appendTranscript(callId, 'ai', turn.replyText, turn.detectedLanguage, turn.nextStage);

    // Live-sync extracted requirements to CRM contact so data is never lost
    const reqs = turn.extractedRequirements || {};
    if (call.crmContactId && (reqs.destination || reqs.budget || reqs.adults)) {
      const existing = await this.contactsService.findById(call.crmContactId).catch(() => null);
      if (existing) {
        await this.contactsService.update(existing.id, {
          destination: (reqs.destination as string) || existing.destination || undefined,
          budget: (reqs.budget as number) || existing.budget || undefined,
          adults: (reqs.adults as number) || existing.adults || undefined,
          leadStatus: existing.leadStatus === 'new' && reqs.destination ? 'qualified' : existing.leadStatus,
        }).catch(() => undefined);
      }
    }

    return { call, turn };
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
          leadStatus: existing.leadStatus === 'new' && reqs.destination ? 'qualified' : existing.leadStatus,
        });
      }
    } else if (call.phoneE164) {
      const created = await this.contactsService.create({
        name: call.customerName || `Voice Lead ${call.phoneNumber}`,
        whatsappNumber: call.phoneE164.replace(/\D/g, ''),
        destination: (reqs.destination as string) || undefined,
        budget: (reqs.budget as number) || undefined,
        adults: (reqs.adults as number) || undefined,
        leadStatus: reqs.destination ? 'qualified' : 'new',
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

  async getOverviewStats() {
    const all = await this.callRepo.find();
    const total = all.length;
    const inbound = all.filter((c) => c.direction === 'inbound').length;
    const outbound = all.filter((c) => c.direction === 'outbound').length;
    const completed = all.filter((c) => c.status === 'completed').length;
    const missed = all.filter((c) => c.status === 'missed' || c.status === 'no_answer').length;
    const answered = all.filter((c) => Boolean(c.answeredAt)).length;
    const avgDuration = total > 0 ? Math.round(all.reduce((s, c) => s + (c.durationSeconds || 0), 0) / total) : 0;
    const qualifiedLeads = all.filter((c) => Boolean(c.crmContactId) && Object.keys(c.extractedRequirements || {}).length > 0).length;
    const bookingsGenerated = all.filter((c) => Boolean(c.bookingId)).length;
    const followUpRequired = all.filter((c) => c.status === 'transferred' || c.status === 'missed').length;

    return {
      totalCalls: total,
      inboundCalls: inbound,
      outboundCalls: outbound,
      answeredCalls: answered,
      missedCalls: missed,
      completedCalls: completed,
      avgDurationSeconds: avgDuration,
      qualifiedLeads,
      bookingsGenerated,
      followUpRequired,
    };
  }

  async listCalls(filters: {
    status?: string;
    direction?: string;
    search?: string;
    take?: number;
    skip?: number;
  }) {
    const qb = this.callRepo.createQueryBuilder('c');
    if (filters.status && filters.status !== 'all') {
      qb.andWhere('c.status = :status', { status: filters.status });
    }
    if (filters.direction && filters.direction !== 'all') {
      qb.andWhere('c.direction = :direction', { direction: filters.direction });
    }
    if (filters.search?.trim()) {
      const s = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere('(LOWER(c.phoneNumber) LIKE :s OR LOWER(c.customerName) LIKE :s)', { s });
    }
    qb.orderBy('c.createdAt', 'DESC').take(filters.take || 50).skip(filters.skip || 0);
    const [items, total] = await qb.getManyAndCount();
    return { items, total };
  }

  async getCallDetails(callId: string) {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call not found');
    const transcripts = await this.transcriptRepo.find({ where: { callId }, order: { createdAt: 'ASC' } });
    return { call, transcripts };
  }

  async listCampaigns() {
    return this.campaignRepo.find({ order: { createdAt: 'DESC' } });
  }

  async createCampaign(data: Partial<VoiceCampaign>) {
    const campaign = this.campaignRepo.create(data);
    return this.campaignRepo.save(campaign);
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

  private isWithinWorkingHours(settings: VoiceAgentSettings): boolean {
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    return hhmm >= settings.workingHoursStart && hhmm <= settings.workingHoursEnd;
  }
}
