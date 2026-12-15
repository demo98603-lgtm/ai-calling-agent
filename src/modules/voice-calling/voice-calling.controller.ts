import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import * as crypto from 'crypto';
import { performance } from 'perf_hooks';
import { ApiTags } from '@nestjs/swagger';
import { Public, RequireRole } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { VoiceCallingService } from './services/voice-calling.service';
import { VoiceTagsService } from './services/voice-tags.service';
import { UpdateVoiceCallMetadataDto, UpdateVoiceCampaignDto } from './dto/voice-calling-crud.dto';
import { SarvamSttService } from './services/sarvam-stt.service';
import { TWILIO_MEDIA_STREAM_PATH } from './services/twilio-media-stream.bridge';
import { TwilioVoiceProvider } from './providers/twilio.provider';
import type { VoiceProvider } from './entities/voice-call.entity';
import { VoiceAgentSettings } from './entities/voice-agent-settings.entity';
import { VoiceCampaign } from './entities/voice-campaign.entity';
import { GeminiService } from '../ai/services/gemini.service';
import {
  DEFAULT_SARVAM_MODEL,
  DEFAULT_SARVAM_V3_SPEAKER,
  DEFAULT_SARVAM_V4_SPEAKER,
  GUJARATI_V4_UNVERIFIED_MESSAGE,
  VALID_SARVAM_MODELS,
  VALID_SARVAM_SPEAKERS,
  VERIFIED_SARVAM_V4_PERSONAS,
  VERIFIED_SARVAM_V4_SPEAKER_IDS,
  buildSarvamStaticCacheKey,
  buildSarvamTtsRequestBody,
  extractSarvamAvailableSpeakers,
  parseSarvamErrorResponse,
  parseSarvamModel,
  redactSarvamSecrets,
  resolveSarvamModel,
  resolveSarvamSpeaker,
  resolveSarvamSpeakerForModel,
  validateV4PersonaId,
  type SarvamTtsModel,
  type SupportedSarvamLanguageCode,
} from './sarvam-tts.config';

export {
  DEFAULT_SARVAM_MODEL,
  DEFAULT_SARVAM_V3_SPEAKER,
  DEFAULT_SARVAM_V4_SPEAKER,
  GUJARATI_V4_UNVERIFIED_MESSAGE,
  VALID_SARVAM_MODELS,
  VALID_SARVAM_SPEAKERS,
  VERIFIED_SARVAM_V4_PERSONAS,
  VERIFIED_SARVAM_V4_SPEAKER_IDS,
  buildSarvamStaticCacheKey,
  buildSarvamTtsRequestBody,
  extractSarvamAvailableSpeakers,
  parseSarvamErrorResponse,
  parseSarvamModel,
  redactSarvamSecrets,
  resolveSarvamModel,
  resolveSarvamSpeaker,
  resolveSarvamSpeakerForModel,
  validateV4PersonaId,
};

@ApiTags('Voice Calling')
@Controller('voice')
export class VoiceCallingController {
  private readonly ttsCache = new Map<string, Buffer>();
  private readonly staticPromptIds = new Map<string, string>();
  private readonly recentTwimlCache = new Map<
    string,
    { twiml: string; expiresAt: number; model: string; speaker: string; language: string; shouldHangup: boolean }
  >();

  constructor(
    private readonly voiceService: VoiceCallingService,
    private readonly geminiService: GeminiService,
    @Optional() private readonly sarvamSttService?: SarvamSttService,
    @Optional() private readonly voiceTagsService?: VoiceTagsService,
  ) {}

  private async synthesizeSarvamTts(opts: {
    text: string;
    sarvamKey: string;
    model: SarvamTtsModel;
    languageCode: SupportedSarvamLanguageCode;
    speaker: string;
    pace: number;
    baseUrl: string;
    staticKey?: string;
    sampleRate?: 8000 | 16000 | 22050 | 24000;
  }): Promise<{ playUrl: string | null; ttsMs: number; retryCount: number; fallbackReason?: string }> {
    if (opts.staticKey) {
      const cachedId = this.staticPromptIds.get(opts.staticKey);
      if (cachedId && this.ttsCache.has(cachedId)) {
        return { playUrl: `${opts.baseUrl}/api/voice/tts/${cachedId}`, ttsMs: 0, retryCount: 0 };
      }
    }

    const requestBody = buildSarvamTtsRequestBody({
      model: opts.model,
      speaker: opts.speaker,
      languageCode: opts.languageCode,
      text: opts.text,
      pace: opts.pace,
      sampleRate: opts.sampleRate ?? 8000,
      outputAudioCodec: 'wav',
      maxChars: 500,
    });

    const start = performance.now();
    let lastErr = '';
    let attemptsMade = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      attemptsMade = attempt;
      try {
        const ttsRes = await fetch('https://api.sarvam.ai/text-to-speech', {
          method: 'POST',
          headers: { 'api-subscription-key': opts.sarvamKey, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(4500),
          body: JSON.stringify(requestBody),
        });
        if (ttsRes.ok) {
          const data = (await ttsRes.json()) as { audios?: string[] };
          if (data.audios?.[0]) {
            const audioBuf = Buffer.from(data.audios[0], 'base64');
            const audioId = crypto.randomUUID();
            this.ttsCache.set(audioId, audioBuf);
            if (opts.staticKey) {
              this.staticPromptIds.set(opts.staticKey, audioId);
            } else {
              setTimeout(() => this.ttsCache.delete(audioId), 5 * 60 * 1000).unref();
            }
            return {
              playUrl: `${opts.baseUrl}/api/voice/tts/${audioId}`,
              ttsMs: Math.round((performance.now() - start) * 100) / 100,
              retryCount: attempt,
            };
          }
          lastErr = 'sarvam_empty_audio';
        } else {
          lastErr = `sarvam_http_${ttsRes.status}`;
          if (ttsRes.status >= 400 && ttsRes.status < 500 && ttsRes.status !== 429) {
            break;
          }
        }
      } catch (err) {
        lastErr = (err as Error).name === 'TimeoutError' ? 'sarvam_timeout' : 'sarvam_network_error';
      }
    }
    return {
      playUrl: null,
      ttsMs: Math.round((performance.now() - start) * 100) / 100,
      retryCount: attemptsMade,
      fallbackReason: lastErr || 'sarvam_failed',
    };
  }

  @Public()
  @Get('tts/:id')
  serveTtsAudio(@Param('id') id: string, @Res() res: Response) {
    const buf = this.ttsCache.get(id);
    if (!buf) return res.status(404).send('Not found');
    const isWav = buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'RIFF';
    res.setHeader('Content-Type', isWav ? 'audio/wav' : 'audio/mpeg');
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(buf);
  }

  @Get('health')
  async health() {
    const twilio = await this.voiceService.getProvider('twilio').healthCheck();
    const geminiOk = Boolean(process.env.GEMINI_API_KEY);
    const sarvamOk = Boolean(process.env.SARVAM_API_KEY);
    const livekitOk = Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET);
    if (this.sarvamSttService?.hydrateUsageStateFromDb) {
      await this.sarvamSttService.hydrateUsageStateFromDb().catch(() => undefined);
    }
    const sttStatus = this.sarvamSttService
      ? this.sarvamSttService.getStatusSnapshot()
      : {
          sttProvider: (process.env.VOICE_STT_PROVIDER === 'sarvam_saaras' ? 'sarvam_saaras' : 'twilio_gather') as
            | 'twilio_gather'
            | 'sarvam_saaras',
          sarvamSttEnabled: process.env.SARVAM_STT_ENABLED === 'true',
          sarvamSttConfigured: Boolean(process.env.SARVAM_STT_API_KEY),
          activeForCalls: false,
          model: 'saaras:v4',
          estimatedAudioMinutesUsed: 0,
          maxAudioMinutes: 30,
          limitReached: false,
          blockedReason: 'legacy_twilio_gather_selected',
          usageDisclaimer:
            'Application-side estimate only; does not query or guarantee remaining balance in Sarvam trial/account credits.',
        };
    return {
      status: 'ok',
      providers: [
        { ok: livekitOk, provider: 'livekit', details: livekitOk ? 'Connected' : 'Not Configured' },
        { ok: geminiOk, provider: 'gemini', details: geminiOk ? 'Connected' : 'Disconnected' },
        { ok: sarvamOk, provider: 'sarvam', details: sarvamOk ? 'Connected' : 'Disconnected' },
        { ...twilio, details: twilio.ok ? 'Connected' : 'Disconnected' },
      ],
      stt: sttStatus,
    };
  }

  @Get('overview')
  async getOverview(
    @Query('range') range?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('tagIds') tagIds?: string,
    @Query('tagMatch') tagMatch?: 'any' | 'all',
  ) {
    return this.voiceService.getOverviewStats({ range, startDate, endDate, tagIds, tagMatch });
  }

  @Get('telemetry')
  @RequireRole(ApiKeyRole.VIEWER)
  async getTelemetry(@Query('source') source?: 'live_call' | 'test') {
    return this.voiceService.getLatencyStats(source === 'test' ? 'test' : 'live_call');
  }

  @Get('reports/summary')
  @RequireRole(ApiKeyRole.VIEWER)
  async getReportsSummary(
    @Query('range') range?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('direction') direction?: string,
    @Query('campaignId') campaignId?: string,
    @Query('language') language?: string,
    @Query('status') status?: string,
  ) {
    return this.voiceService.getReportsSummary({
      range,
      startDate,
      endDate,
      direction,
      campaignId,
      language,
      status,
    });
  }

  @Get('reports/export')
  @RequireRole(ApiKeyRole.VIEWER)
  async exportReports(
    @Res() res: Response,
    @Query('range') range?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('direction') direction?: string,
    @Query('campaignId') campaignId?: string,
    @Query('language') language?: string,
    @Query('status') status?: string,
  ) {
    const csv = await this.voiceService.exportReportsCsv({
      range,
      startDate,
      endDate,
      direction,
      campaignId,
      language,
      status,
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="voice-reports-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.status(200).send(csv);
  }

  @Get('calls')
  async listCalls(
    @Query('status') status?: string,
    @Query('direction') direction?: string,
    @Query('language') language?: string,
    @Query('liveOnly') liveOnly?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('durationFilter') durationFilter?: string,
    @Query('includeStats') includeStats?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: 'ASC' | 'DESC',
    @Query('search') search?: string,
    @Query('tagIds') tagIds?: string,
    @Query('tagMatch') tagMatch?: 'any' | 'all',
    @Query('includeArchived') includeArchived?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.voiceService.listCalls({
      status,
      direction,
      language,
      liveOnly: liveOnly === 'true',
      startDate,
      endDate,
      durationFilter,
      includeStats: includeStats === 'true',
      sortBy,
      sortOrder,
      search,
      tagIds,
      tagMatch,
      includeArchived: includeArchived === 'true',
      take: take !== undefined && Number.isFinite(Number(take)) ? Math.min(200, Math.max(1, Math.trunc(Number(take)))) : 50,
      skip: skip !== undefined && Number.isFinite(Number(skip)) ? Math.max(0, Math.trunc(Number(skip))) : 0,
    });
  }

  @Get('calls/export')
  async exportCalls(
    @Res() res: Response,
    @Query('status') status?: string,
    @Query('direction') direction?: string,
    @Query('language') language?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('durationFilter') durationFilter?: string,
    @Query('search') search?: string,
    @Query('includeArchived') includeArchived?: string,
  ) {
    const csv = await this.voiceService.exportCallsCsv({
      status,
      direction,
      language,
      startDate,
      endDate,
      durationFilter,
      search,
      includeArchived: includeArchived === 'true',
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="call-history-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.status(200).send(csv);
  }

  @Get('calls/:id')
  async getCallDetails(@Param('id') id: string) {
    return this.voiceService.getCallDetails(id);
  }

  @Patch('calls/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updateCallMetadata(@Param('id') id: string, @Body() body: UpdateVoiceCallMetadataDto) {
    return this.voiceService.updateCallMetadata(id, body);
  }

  @Post('calls/:id/archive')
  @RequireRole(ApiKeyRole.OPERATOR)
  async archiveCall(@Param('id') id: string) {
    return this.voiceService.archiveCall(id);
  }

  @Post('calls/:id/restore')
  @RequireRole(ApiKeyRole.OPERATOR)
  async restoreCall(@Param('id') id: string) {
    return this.voiceService.restoreCall(id);
  }

  @Post('calls/outbound')
  @RequireRole(ApiKeyRole.OPERATOR)
  async initiateOutbound(
    @Body()
    body: {
      phoneNumber: string;
      crmContactId?: string;
      employeeId?: string;
      campaignId?: string;
      language?: 'en' | 'hi' | 'gu' | 'ar' | 'gu-en' | 'hi-en';
    },
  ) {
    return this.voiceService.initiateOutboundCall(body);
  }

  @Post('calls/:id/utterance')
  @RequireRole(ApiKeyRole.OPERATOR)
  async processUtterance(@Param('id') id: string, @Body() body: { utterance: string; confidence?: number }) {
    return this.voiceService.processCustomerUtterance(id, body.utterance, body.confidence);
  }

  @Post('calls/:id/complete')
  @RequireRole(ApiKeyRole.OPERATOR)
  async completeCall(
    @Param('id') id: string,
    @Body() body: { status?: 'completed' | 'missed' | 'failed' | 'transferred'; durationSeconds?: number; recordingUrl?: string },
  ) {
    return this.voiceService.completeCall(id, body);
  }

  @Post('calls/:id/whatsapp-share')
  @RequireRole(ApiKeyRole.OPERATOR)
  async shareOnWhatsApp(@Param('id') id: string, @Body() body: { packageId: string }) {
    return this.voiceService.sharePackageOnWhatsApp(id, body.packageId);
  }

  @Post('calls/:id/transfer')
  @RequireRole(ApiKeyRole.OPERATOR)
  async transferCall(
    @Param('id') id: string,
    @Body() body: { targetEmployeeId: string; targetPhoneE164: string; reason?: string },
  ) {
    return this.voiceService.transferCall(id, body.targetEmployeeId, body.targetPhoneE164, body.reason);
  }

  @Post('calls/:id/hangup')
  @RequireRole(ApiKeyRole.OPERATOR)
  async hangupCall(@Param('id') id: string) {
    return this.voiceService.hangupCall(id);
  }

  @Post('calls/:id/analyze')
  @RequireRole(ApiKeyRole.OPERATOR)
  async analyzeCall(@Param('id') id: string) {
    return this.voiceService.analyzeCallIntelligence(id);
  }

  @Post('calls/:id/actions/:actionId')
  @RequireRole(ApiKeyRole.OPERATOR)
  async decideAction(
    @Param('id') id: string,
    @Param('actionId') actionId: string,
    @Body() body: { decision: 'approved' | 'rejected' },
  ) {
    return this.voiceService.decideSuggestedAction(id, actionId, body.decision);
  }

  @Get('settings')
  async getSettings() {
    return this.voiceService.getOrCreateSettings();
  }

  @Put('settings')
  @RequireRole(ApiKeyRole.ADMIN)
  async updateSettings(@Body() body: Partial<VoiceAgentSettings>) {
    return this.voiceService.updateSettings(body);
  }

  @Post('settings/test-gemini')
  @RequireRole(ApiKeyRole.OPERATOR)
  async testGemini(
    @Body() body: { message: string; language?: string; systemPrompt?: string; personaMode?: string },
  ) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return { ok: false, error: 'GEMINI_API_KEY is not configured on the server.' };
    }
    try {
      const settings = await this.voiceService?.getOrCreateSettings?.().catch(() => null);
      const extra = (settings?.extraConfig || {}) as Record<string, unknown>;
      const isJarvis =
        body.personaMode === 'jarvis_bde' ||
        extra.personaMode === 'jarvis_bde' ||
        /priya|jarvis/i.test(settings?.agentName || '');
      const defaultPrompt = isJarvis
        ? `You are Priya, a polite, conversational female AI Business Development Executive calling on behalf of Jarvis Technolabs (9+ years experience in AI, automation, custom software, web/mobile apps, cloud). Speak naturally in ${body.language || 'en'} in 1-2 short sentences, ask only one clear question, handle founder/director requests politely by asking for the topic, and offer callback or WhatsApp if busy.`
        : `You are Aarav, a friendly travel consultant for Jainam Tours & Travellers. Reply in ${body.language || 'en'} in 1-2 short sentences.`;
      const result = await this.geminiService.generateResponse({
        apiKey,
        model: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
        systemPrompt: body.systemPrompt?.trim() || defaultPrompt,
        message: body.message,
        timeoutMs: 10_000,
      });
      return { ok: true, model: result.model, reply: result.text };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @Post('settings/test-sarvam')
  @RequireRole(ApiKeyRole.OPERATOR)
  async testSarvam(
    @Body() body: { text: string; language?: string; model?: string; speaker?: string; pace?: number },
  ) {
    const settings = await this.voiceService?.getOrCreateSettings?.().catch(() => null);
    const extra = (settings?.extraConfig || {}) as Record<string, unknown>;
    const rawModel = body.model !== undefined ? body.model : extra.sarvamModel;
    const model = resolveSarvamModel(rawModel, { strict: true });

    const langMap: Record<string, SupportedSarvamLanguageCode> = { gu: 'gu-IN', hi: 'hi-IN', en: 'en-IN' };
    const targetLang: SupportedSarvamLanguageCode = langMap[body.language || 'en'] || 'en-IN';
    const rawSpeaker = body.speaker !== undefined ? body.speaker : (extra.sarvamSpeaker as string | undefined);
    const speakerRes = resolveSarvamSpeakerForModel({
      model,
      rawSpeaker,
      envSpeaker: model === 'bulbul:v3' ? process.env.SARVAM_SPEAKER : undefined,
      targetLanguageCode: targetLang,
      strict: true,
      enforceLanguageCompatibility: model === 'bulbul:v4-flash',
    });

    const apiKey = process.env.SARVAM_API_KEY;
    if (!apiKey) {
      return {
        ok: false,
        model,
        speaker: speakerRes.speaker,
        verified: speakerRes.verified,
        error: 'SARVAM_API_KEY is not configured on the server.',
      };
    }

    const pace = Math.min(2.0, Math.max(0.5, Number(body.pace ?? settings?.speakingSpeed ?? 1.0) || 1.0));
    const defaultText =
      targetLang === 'hi-IN'
        ? 'नमस्ते! मैं जैनम टूर्स एंड ट्रैवल्स की ओर से बात कर रही हूँ।'
        : targetLang === 'gu-IN'
          ? 'નમસ્તે! હું જૈનમ ટુર્સ એન્ડ ટ્રાવેલ્સ તરફથી વાત કરી રહી છું.'
          : 'Hi, I am Priya calling on behalf of Jarvis Technolabs. Is this the right time to talk?';

    const requestBody = buildSarvamTtsRequestBody({
      model,
      speaker: speakerRes.speaker,
      languageCode: targetLang,
      text: body.text || defaultText,
      pace,
      sampleRate: 22050,
      outputAudioCodec: 'wav',
      maxChars: 2500,
    });

    try {
      const res = await fetch('https://api.sarvam.ai/text-to-speech', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': apiKey,
        },
        body: JSON.stringify(requestBody),
      });
      if (!res.ok) {
        const rawErrBody = await res.text();
        const parsedErr = parseSarvamErrorResponse(res.status, rawErrBody, [apiKey]);
        return {
          ok: false,
          model,
          speaker: speakerRes.speaker,
          verified: speakerRes.verified,
          error: parsedErr.userMessage,
          errorCode: parsedErr.code,
          availableSpeakers: parsedErr.availableSpeakers,
        };
      }
      const data = (await res.json()) as { audios?: string[] };
      return {
        ok: true,
        audioBase64: data.audios?.[0] || null,
        language: targetLang,
        model,
        speaker: speakerRes.speaker,
        verified: speakerRes.verified,
        compatibleLanguages: speakerRes.compatibleLanguages,
        pace,
      };
    } catch (err) {
      return {
        ok: false,
        model,
        speaker: speakerRes.speaker,
        error: redactSarvamSecrets((err as Error).message, [apiKey]),
      };
    }
  }

  @Get('campaigns')
  async listCampaigns(
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('tagIds') tagIds?: string,
    @Query('tagMatch') tagMatch?: 'any' | 'all',
  ) {
    return this.voiceService.listCampaigns({ status, search, tagIds, tagMatch });
  }

  @Get('campaigns/:id')
  async getCampaignDetails(@Param('id') id: string, @Query('includeArchived') includeArchived?: string) {
    return this.voiceService.getCampaignDetails(id, { includeArchived: includeArchived === 'true' });
  }

  @Post('campaigns')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createCampaign(@Body() body: Partial<VoiceCampaign>) {
    return this.voiceService.createCampaign(body);
  }

  @Patch('campaigns/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updateCampaign(@Param('id') id: string, @Body() body: UpdateVoiceCampaignDto) {
    return this.voiceService.updateCampaign(id, body);
  }

  @Post('campaigns/:id/launch')
  @RequireRole(ApiKeyRole.OPERATOR)
  async launchCampaign(@Param('id') id: string) {
    return this.voiceService.launchCampaign(id);
  }

  @Post('campaigns/:id/pause')
  @RequireRole(ApiKeyRole.OPERATOR)
  async pauseCampaign(@Param('id') id: string) {
    return this.voiceService.updateCampaignStatus(id, 'paused', 'Campaign Paused');
  }

  @Post('campaigns/:id/resume')
  @RequireRole(ApiKeyRole.OPERATOR)
  async resumeCampaign(@Param('id') id: string) {
    return this.voiceService.updateCampaignStatus(id, 'running', 'Campaign Resumed');
  }

  @Post('campaigns/:id/cancel')
  @RequireRole(ApiKeyRole.OPERATOR)
  async cancelCampaign(@Param('id') id: string) {
    return this.voiceService.updateCampaignStatus(id, 'cancelled', 'Campaign Cancelled');
  }

  @Post('campaigns/:id/delete')
  @RequireRole(ApiKeyRole.ADMIN)
  async deleteCampaign(@Param('id') id: string) {
    return this.voiceService.deleteCampaign(id);
  }

  // ==================== TAG MANAGEMENT & ASSOCIATIONS ====================

  private requireTagsService(): VoiceTagsService {
    if (!this.voiceTagsService) {
      throw new BadRequestException('Tag service is unavailable.');
    }
    return this.voiceTagsService;
  }

  @Get('tags')
  @RequireRole(ApiKeyRole.VIEWER)
  async listTags() {
    return this.requireTagsService().listTags();
  }

  @Post('tags')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createTag(@Body() body: { name: string; color?: string }) {
    return this.requireTagsService().createTag(body || ({} as { name: string }));
  }

  @Patch('tags/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updateTag(@Param('id') id: string, @Body() body: { name?: string; color?: string }) {
    return this.requireTagsService().updateTag(id, body || {});
  }

  @Delete('tags/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  async deleteTag(@Param('id') id: string) {
    return this.requireTagsService().deleteTag(id);
  }

  @Get('contacts/:contactId/tags')
  @RequireRole(ApiKeyRole.VIEWER)
  async getContactTags(@Param('contactId') contactId: string) {
    return this.requireTagsService().getContactTags(contactId);
  }

  @Post('contacts/:contactId/tags')
  @RequireRole(ApiKeyRole.OPERATOR)
  async addContactTag(
    @Param('contactId') contactId: string,
    @Body() body: { tagId?: string; name?: string; color?: string },
  ) {
    return this.requireTagsService().addContactTag(contactId, body || {});
  }

  @Delete('contacts/:contactId/tags/:tagId')
  @RequireRole(ApiKeyRole.OPERATOR)
  async removeContactTag(@Param('contactId') contactId: string, @Param('tagId') tagId: string) {
    return this.requireTagsService().removeContactTag(contactId, tagId);
  }

  @Get('calls/:id/tags')
  @RequireRole(ApiKeyRole.VIEWER)
  async getCallTags(@Param('id') id: string) {
    return this.requireTagsService().getCallTags(id);
  }

  @Post('calls/:id/tags')
  @RequireRole(ApiKeyRole.OPERATOR)
  async addCallTag(
    @Param('id') id: string,
    @Body() body: { tagId?: string; name?: string; color?: string },
  ) {
    return this.requireTagsService().addCallTag(id, body || {});
  }

  @Delete('calls/:id/tags/:tagId')
  @RequireRole(ApiKeyRole.OPERATOR)
  async removeCallTag(@Param('id') id: string, @Param('tagId') tagId: string) {
    return this.requireTagsService().removeCallTag(id, tagId);
  }

  @Get('campaigns/:id/tags')
  @RequireRole(ApiKeyRole.VIEWER)
  async getCampaignTags(@Param('id') id: string) {
    return this.requireTagsService().getCampaignTags(id);
  }

  @Post('campaigns/:id/tags')
  @RequireRole(ApiKeyRole.OPERATOR)
  async addCampaignTag(
    @Param('id') id: string,
    @Body() body: { tagId?: string; name?: string; color?: string },
  ) {
    return this.requireTagsService().addCampaignTag(id, body || {});
  }

  @Delete('campaigns/:id/tags/:tagId')
  @RequireRole(ApiKeyRole.OPERATOR)
  async removeCampaignTag(@Param('id') id: string, @Param('tagId') tagId: string) {
    return this.requireTagsService().removeCampaignTag(id, tagId);
  }

  private resolveTrustedTwilioWebhookUrls(req: Request | undefined, providerName: string): string[] {
    const publicBase = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    if (!publicBase) {
      return [];
    }

    let pub: URL;
    try {
      pub = new URL(publicBase);
    } catch {
      return [];
    }
    if (pub.protocol !== 'https:' && pub.protocol !== 'http:') {
      return [];
    }

    const rawTarget = req?.originalUrl || req?.url;
    let pathWithQuery = `/api/voice/webhooks/${encodeURIComponent(providerName)}`;
    if (typeof rawTarget === 'string' && rawTarget.trim()) {
      try {
        const parsed = new URL(rawTarget.trim(), 'http://local.invalid');
        pathWithQuery = `${parsed.pathname}${parsed.search}`;
      } catch {
        // retain canonical route path fallback
      }
    } else if (req?.query && typeof req.query === 'object' && Object.keys(req.query).length > 0) {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(req.query)) {
        if (Array.isArray(v)) {
          for (const item of v) sp.append(k, String(item));
        } else if (v !== undefined && v !== null) {
          sp.append(k, String(v));
        }
      }
      const qs = sp.toString();
      if (qs) pathWithQuery += `?${qs}`;
    }

    const urls = new Set<string>([`${pub.origin}${pathWithQuery}`]);
    const pubPath = pub.pathname.replace(/\/+$/, '');
    if (pubPath && pubPath !== '/' && !pathWithQuery.startsWith(`${pubPath}/`)) {
      urls.add(`${pub.origin}${pubPath}${pathWithQuery}`);
    }
    return Array.from(urls);
  }

  @Public()
  @Post('webhooks/:provider')
  async handleProviderWebhook(
    @Param('provider') providerName: VoiceProvider,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawBodyBuf = (req as (Request & { rawBody?: Buffer }) | undefined)?.rawBody;
    const rawBody = Buffer.isBuffer(rawBodyBuf) ? rawBodyBuf.toString('utf8') : JSON.stringify(body);
    const provider = this.voiceService.getProvider(providerName);
    const trustedUrls =
      providerName === 'twilio' ? this.resolveTrustedTwilioWebhookUrls(req, providerName) : undefined;
    if (
      !provider.verifyWebhookSignature(headers, rawBody, {
        url: trustedUrls,
        method: req?.method || 'POST',
        params: body,
        rawBodyBuffer: rawBodyBuf,
        contentType: String(headers['content-type'] || headers['Content-Type'] || ''),
      })
    ) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    if (providerName === 'twilio') {
      const turnMonoStart = performance.now();
      const speechEndTimestamp = Date.now();
      const callSid = String(body.CallSid || '');
      const speech = String(body.SpeechResult || '').trim();
      const rawConfidence = body.Confidence;
      const parsedConfidence =
        rawConfidence !== undefined && rawConfidence !== null && String(rawConfidence).trim() !== ''
          ? Number(rawConfidence)
          : NaN;
      const speechConfidence: number | null = Number.isFinite(parsedConfidence)
        ? Math.min(1, Math.max(0, parsedConfidence))
        : null;
      const twilioStatus = String(body.CallStatus || '').toLowerCase();
      const isStatusCallback = String(req?.query?.callback || '') === 'status';
      const metricSource: 'live_call' | 'test' =
        process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID ? 'test' : 'live_call';

      // Handle Twilio StatusCallback webhooks cleanly without generating or playing TwiML
      if (isStatusCallback || (!speech && callSid && ['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(twilioStatus))) {
        if (callSid && ['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(twilioStatus)) {
          const dur = Number(body.CallDuration || body.Duration || 0) || undefined;
          await this.voiceService.handleTwilioTerminalCallback?.(callSid, twilioStatus, dur);
        }
        return res.status(200).type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response/>');
      }

      // Deduplicate webhook retries for identical (callSid, speech) within 10s
      const dedupKey = callSid ? `${callSid}:${speech || '__greeting__'}` : '';
      if (dedupKey) {
        const cached = this.recentTwimlCache.get(dedupKey);
        if (cached && cached.expiresAt > Date.now()) {
          const onsetMs = Math.round((performance.now() - turnMonoStart) * 100) / 100;
          console.log(
            `${`[VoiceLatency] ${JSON.stringify({
              event: 'VoiceLatency',
              callSid,
              turnNumber: 0,
              speechEndTimestamp,
              sttDurationMs: 0,
              geminiFirstTokenMs: null,
              geminiDurationMs: 0,
              ttsFirstAudioMs: null,
              ttsDurationMs: 0,
              audioDeliveryMs: onsetMs,
              audioReadyTimestamp: Date.now(),
              totalResponseOnsetMs: onsetMs,
              provider: 'twilio',
              model: cached.model,
              speaker: cached.speaker,
              language: cached.language,
              retryCount: 0,
              shouldHangup: cached.shouldHangup,
              deduplicated: true,
              mode: 'twilio_gather_http',
              source: metricSource,
            })}`}`,
          );
          return res.status(200).type('text/xml').send(cached.twiml);
        }
      }

      const settings = await this.voiceService.getOrCreateSettings();
      const extra = (settings.extraConfig || {}) as Record<string, any>;
      const modelCheck = parseSarvamModel(extra.sarvamModel);
      const sarvamModel = modelCheck.model;
      const speakerCheck = resolveSarvamSpeakerForModel({
        model: sarvamModel,
        rawSpeaker: extra.sarvamSpeaker as string | undefined,
        envSpeaker: sarvamModel === 'bulbul:v3' ? process.env.SARVAM_SPEAKER : undefined,
        strict: false,
        enforceLanguageCompatibility: false,
      });
      const sarvamSpeaker = speakerCheck.speaker;
      const pace = Math.min(2.0, Math.max(0.5, Number(settings.speakingSpeed ?? 1.0) || 1.0));
      const isJarvis =
        extra.personaMode === 'jarvis_bde' || /priya|jarvis/i.test(settings.agentName || '');
      const greetingsMap = (extra.greetings || {}) as Record<string, string>;
      let replyText = settings.greetingMessage;
      let gatherLang = 'en-IN';
      let turnNumber = 0;
      let geminiMs = 0;
      let geminiFirstTokenMs: number | null = null;
      let shouldHangup = false;

      const existingCall =
        !speech && callSid ? await this.voiceService.findCallByProviderCallId?.(callSid).catch(() => null) : null;
      const isSttFallback = String(req?.query?.sttFallback || '') === '1';

      if (
        isSttFallback &&
        !speech &&
        existingCall &&
        ['completed', 'missed', 'failed', 'transferred', 'no_answer', 'busy'].includes(existingCall.status)
      ) {
        return res.status(200).type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
      }

      const publicBaseClean = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
      const sttGate =
        !speech && callSid && !isSttFallback && this.sarvamSttService
          ? this.sarvamSttService.canOpenSessionAsync
            ? await this.sarvamSttService.canOpenSessionAsync()
            : this.sarvamSttService.canOpenSession()
          : undefined;
      if (!speech && callSid && !isSttFallback && sttGate?.allowed && publicBaseClean) {
        const fromPhone = String(body.From || body.To || 'unknown');
        const streamCall =
          existingCall ||
          (await this.voiceService.handleInboundCall({
            provider: 'twilio',
            providerCallId: callSid,
            fromPhone,
          }));
        const wsBase = publicBaseClean.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
        const streamUrl = `${wsBase}${TWILIO_MEDIA_STREAM_PATH}`;
        const connectActionUrl = `${publicBaseClean}/api/voice/webhooks/twilio?sttFallback=1`;
        const twilioProv = provider as Partial<TwilioVoiceProvider>;
        const streamToken =
          typeof twilioProv.createStreamToken === 'function'
            ? twilioProv.createStreamToken(streamCall.id, callSid)
            : '';
        const xmlAttr = (val: string) =>
          String(val)
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');

        const streamTwiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${xmlAttr(connectActionUrl)}" method="POST">
    <Stream url="${xmlAttr(streamUrl)}">
      <Parameter name="callId" value="${xmlAttr(streamCall.id)}" />
      <Parameter name="streamToken" value="${xmlAttr(streamToken)}" />
      <Parameter name="from" value="${xmlAttr(fromPhone)}" />
    </Stream>
  </Connect>
</Response>`;
        return res.status(200).type('text/xml').send(streamTwiml);
      }

      const initialCallLang = existingCall?.language || (extra.defaultLanguage as string | undefined);
      if (!speech) {
        if (initialCallLang === 'gu' || initialCallLang === 'gu-en') {
          gatherLang = 'gu-IN';
          if (greetingsMap.gu && !isJarvis) replyText = greetingsMap.gu;
        } else if (initialCallLang === 'hi' || initialCallLang === 'hi-en') {
          gatherLang = 'hi-IN';
          if (greetingsMap.hi && !isJarvis) replyText = greetingsMap.hi;
        } else if (initialCallLang === 'ar') {
          gatherLang = 'ar-AE';
        }
      }

      if (speech && callSid) {
        const fromPhone = String(body.From || body.To || '');
        const call = await this.voiceService.handleInboundCall({
          provider: 'twilio',
          providerCallId: callSid,
          fromPhone,
        });
        const result = await this.voiceService.processCustomerUtterance(call.id, speech, speechConfidence, {
          deferCrmSync: true,
          sttMeta: {
            sttProvider: 'twilio_gather',
            sttModel: 'twilio_gather',
            processingLatencyMs: 0,
          },
        });
        replyText = result.turn.replyText;
        turnNumber = result.turnNumber || 1;
        geminiMs = result.turn.geminiMs || 0;
        geminiFirstTokenMs = result.turn.geminiFirstTokenMs ?? null;
        shouldHangup = Boolean(result.turn.shouldHangup || result.turn.optOutRequested);
        const lang = result.turn.detectedLanguage;
        if (lang === 'gu' || lang === 'gu-en') gatherLang = 'gu-IN';
        else if (lang === 'hi' || lang === 'hi-en') gatherLang = 'hi-IN';
        else if (lang === 'ar') gatherLang = 'ar-AE';
      } else if (isJarvis && !/jarvis/i.test(replyText || '')) {
        replyText =
          greetingsMap.en ||
          'Hi, I am Priya, an AI Business Development Executive calling on behalf of Jarvis Technolabs. Is this the right time to talk?';
      }

      const baseUrl = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
      const actionUrl = `${baseUrl}/api/voice/webhooks/twilio`;
      const sarvamKey = process.env.SARVAM_API_KEY;
      const silenceLang: SupportedSarvamLanguageCode =
        gatherLang === 'gu-IN' ? 'gu-IN' : gatherLang === 'hi-IN' ? 'hi-IN' : 'en-IN';
      const sarvamLang: SupportedSarvamLanguageCode = /[\u0A80-\u0AFF]/.test(replyText || '')
        ? 'gu-IN'
        : /[\u0900-\u097F]/.test(replyText || '')
          ? 'hi-IN'
          : silenceLang;

      let speakTag = '';
      let silenceTag = '';
      let ttsProvider = 'none';
      let ttsMs = 0;
      let ttsFirstAudioMs: number | null = null;
      let retryCount = 0;
      let fallbackReason: string | undefined;

      const silencePrompt = isJarvis
        ? gatherLang === 'gu-IN'
          ? 'હેલો, શું તમે સાંભળી શકો છો? અત્યારે વાત કરવા માટે યોગ્ય સમય છે?'
          : gatherLang === 'hi-IN'
            ? 'हेलो, क्या आप सुन पा रहे हैं? क्या अभी बात करने का सही समय है?'
            : 'Hello, are you still there? Is this a good time to talk, or should we coordinate on WhatsApp?'
        : gatherLang === 'gu-IN'
          ? 'હેલો, શું તમે લાઇન પર છો? કૃપા કરીને તમારી ટૂરની વિગત જણાવશો?'
          : gatherLang === 'hi-IN'
            ? 'हेलो, क्या आप लाइन पर हैं? कृपया अपनी ट्रिप की जानकारी बताइए।'
            : 'Hello, are you still there? Please let me know how I can help you plan your trip.';

      const recoveryKey = buildSarvamStaticCacheKey({
        model: sarvamModel,
        speaker: sarvamSpeaker,
        language: silenceLang,
        promptId: 'recovery',
      });
      const silenceKey = buildSarvamStaticCacheKey({
        model: sarvamModel,
        speaker: sarvamSpeaker,
        language: silenceLang,
        promptId: isJarvis ? 'silence_bde' : 'silence_trv',
      });
      const recoveryPrompt =
        gatherLang === 'gu-IN'
          ? 'કૃપા કરીને એક ક્ષણ રાહ જુઓ, ફરીથી જણાવશો?'
          : gatherLang === 'hi-IN'
            ? 'माफ़ कीजिए, एक क्षण प्रतीक्षा करें, कृपया फिर से बताइए?'
            : 'Please excuse me for a moment, could you repeat that briefly?';

      if (!modelCheck.valid || speakerCheck.error) {
        // Strict model/speaker rule: do NOT silently switch models or send incompatible speakers
        ttsProvider = 'sarvam_unavailable';
        fallbackReason = !modelCheck.valid ? 'invalid_sarvam_model' : 'incompatible_sarvam_speaker';
        speakTag = '<Pause length="1"/>';
        silenceTag = '<Pause length="1"/>';
      } else if (sarvamKey && baseUrl) {
        ttsProvider = 'sarvam';
        const mainPromise = this.synthesizeSarvamTts({
          text: replyText,
          sarvamKey,
          model: sarvamModel,
          languageCode: sarvamLang,
          speaker: sarvamSpeaker,
          pace,
          baseUrl,
        });
        const silencePromise = shouldHangup
          ? Promise.resolve({ playUrl: null, ttsMs: 0, retryCount: 0 } as {
              playUrl: string | null;
              ttsMs: number;
              retryCount: number;
              fallbackReason?: string;
            })
          : this.synthesizeSarvamTts({
              text: silencePrompt,
              sarvamKey,
              model: sarvamModel,
              languageCode: silenceLang,
              speaker: sarvamSpeaker,
              pace,
              baseUrl,
              staticKey: silenceKey,
            });
        // Pre-warm same-model & same-speaker recovery prompt for active language whenever non-hangup and not yet cached (runs in parallel with main TTS)
        const warmRecoveryPromise =
          !shouldHangup && !this.staticPromptIds.has(recoveryKey)
            ? this.synthesizeSarvamTts({
                text: recoveryPrompt,
                sarvamKey,
                model: sarvamModel,
                languageCode: silenceLang,
                speaker: sarvamSpeaker,
                pace,
                baseUrl,
                staticKey: recoveryKey,
              })
            : Promise.resolve(null);

        const [mainAudio, silenceAudio] = await Promise.all([mainPromise, silencePromise, warmRecoveryPromise]);
        ttsMs = mainAudio.ttsMs;
        ttsFirstAudioMs = mainAudio.playUrl ? mainAudio.ttsMs : null;
        retryCount = mainAudio.retryCount;
        fallbackReason = mainAudio.fallbackReason;
        if (mainAudio.playUrl) {
          speakTag = `<Play>${mainAudio.playUrl}</Play>`;
        } else {
          // Strict single-voice rule: NEVER switch to Polly or another voice; use cached same-speaker recovery or Pause
          ttsProvider = 'sarvam_unavailable';
          const cachedRecoveryId = this.staticPromptIds.get(recoveryKey);
          speakTag =
            cachedRecoveryId && this.ttsCache.has(cachedRecoveryId)
              ? `<Play>${baseUrl}/api/voice/tts/${cachedRecoveryId}</Play>`
              : '<Pause length="1"/>';
        }
        if (silenceAudio.playUrl) {
          silenceTag = `<Play>${silenceAudio.playUrl}</Play>`;
        } else {
          silenceTag = '<Pause length="1"/>';
        }
      } else {
        // Strict single-voice rule: do NOT introduce Polly fallback when Sarvam or PUBLIC_BASE_URL is missing
        ttsProvider = 'sarvam_unavailable';
        fallbackReason = sarvamKey ? 'missing_public_base_url' : 'sarvam_not_configured';
        speakTag = '<Pause length="1"/>';
        silenceTag = '<Pause length="1"/>';
      }

      const gatherSpeechModel = gatherLang === 'gu-IN' ? 'default' : 'experimental_conversations';
      const gatherHints =
        '3 star, 4 star, 5 star, 7 star, seven star, saat star, hotel, Goa, Dubai, Rajkot, Ahmedabad, Surat, Mumbai, Manali, Kerala, adults, family, honeymoon, budget, lakh, callback';
      const twiml = shouldHangup
        ? `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  ${speakTag}
  <Hangup/>
</Response>`
        : `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" action="${actionUrl}" method="POST" timeout="8" speechTimeout="auto" speechModel="${gatherSpeechModel}" hints="${gatherHints}" language="${gatherLang}">
    ${speakTag}
  </Gather>
  ${silenceTag}
  <Redirect method="POST">${actionUrl}</Redirect>
</Response>`;

      if (dedupKey) {
        this.recentTwimlCache.set(dedupKey, {
          twiml,
          expiresAt: Date.now() + 10_000,
          model: sarvamModel,
          speaker: sarvamSpeaker,
          language: sarvamLang,
          shouldHangup,
        });
        setTimeout(() => this.recentTwimlCache.delete(dedupKey), 12_000).unref();
      }

      const audioDeliveryMs = Math.round((performance.now() - turnMonoStart) * 100) / 100;
      const telemetryEntry = {
        callSid,
        turnNumber,
        sttDurationMs: 0,
        sttSource: 'twilio_gather_webhook',
        geminiFirstTokenMs,
        geminiDurationMs: geminiMs,
        ttsFirstAudioMs,
        ttsDurationMs: ttsMs,
        audioDeliveryMs,
        totalResponseOnsetMs: audioDeliveryMs,
        provider: ttsProvider,
        model: sarvamModel,
        speaker: sarvamSpeaker,
        language: sarvamLang,
        retryCount,
        deduplicated: false,
        fallbackReason,
        shouldHangup,
        source: metricSource,
        recordedAt: new Date().toISOString(),
      };
      this.voiceService.recordLatencyMetric?.(telemetryEntry);
      console.log(
        `[VoiceLatency] ${JSON.stringify({
          event: 'VoiceLatency',
          speechEndTimestamp,
          audioReadyTimestamp: Date.now(),
          mode: 'twilio_gather_http',
          ...telemetryEntry,
        })}`,
      );

      return res.status(200).type('text/xml').send(twiml);
    }

    const eventId = String(body.event_id || body.CallSid || body.RequestUUID || `${providerName}-${Date.now()}`);
    const eventType = String(body.event || body.CallStatus || body.Event || 'call.update');
    const isNew = await this.voiceService.recordWebhookIdempotency(providerName, eventId, eventType, rawBody);
    if (!isNew) {
      return { ok: true, deduplicated: true };
    }

    const providerCallId = String(body.execution_id || body.call_id || body.CallSid || body.CallUUID || '');
    const fromPhone = String(body.from || body.From || body.user_number || '');

    if (eventType === 'call.started' || eventType === 'ringing' || eventType === 'in-progress') {
      if (fromPhone && providerCallId) {
        const call = await this.voiceService.handleInboundCall({
          provider: providerName,
          providerCallId,
          fromPhone,
        });
        return { ok: true, callId: call.id };
      }
    }

    return { ok: true, eventId };
  }
}
