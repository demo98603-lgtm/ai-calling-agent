import { Body, Controller, Get, Headers, Param, Post, Put, Query, Res, UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import * as crypto from 'crypto';
import { ApiTags } from '@nestjs/swagger';
import { Public, RequireRole } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { VoiceCallingService } from './services/voice-calling.service';
import type { VoiceProvider } from './entities/voice-call.entity';
import { VoiceAgentSettings } from './entities/voice-agent-settings.entity';
import { VoiceCampaign } from './entities/voice-campaign.entity';
import { GeminiService } from '../ai/services/gemini.service';

@ApiTags('Voice Calling')
@Controller('voice')
export class VoiceCallingController {
  private readonly ttsCache = new Map<string, Buffer>();
  constructor(
    private readonly voiceService: VoiceCallingService,
    private readonly geminiService: GeminiService,
  ) {}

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
    return {
      status: 'ok',
      providers: [
        { ok: geminiOk, provider: 'gemini', details: geminiOk ? 'Connected' : 'Disconnected' },
        { ok: sarvamOk, provider: 'sarvam', details: sarvamOk ? 'Connected' : 'Disconnected' },
        { ...twilio, details: twilio.ok ? 'Connected' : 'Disconnected' },
      ],
    };
  }

  @Get('overview')
  async getOverview(
    @Query('range') range?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.voiceService.getOverviewStats({ range, startDate, endDate });
  }

  @Get('reports/summary')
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
      take: take ? Number(take) : 50,
      skip: skip ? Number(skip) : 0,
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
  ) {
    const csv = await this.voiceService.exportCallsCsv({
      status,
      direction,
      language,
      startDate,
      endDate,
      durationFilter,
      search,
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="call-history-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.status(200).send(csv);
  }

  @Get('calls/:id')
  async getCallDetails(@Param('id') id: string) {
    return this.voiceService.getCallDetails(id);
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
  async testSarvam(@Body() body: { text: string; language?: string; speaker?: string; pace?: number }) {
    const apiKey = process.env.SARVAM_API_KEY;
    if (!apiKey) {
      return { ok: false, error: 'SARVAM_API_KEY is not configured on the server.' };
    }
    try {
      const settings = await this.voiceService?.getOrCreateSettings?.().catch(() => null);
      const extra = (settings?.extraConfig || {}) as Record<string, unknown>;
      const speaker =
        (body.speaker && body.speaker.trim()) ||
        (extra.sarvamSpeaker as string) ||
        process.env.SARVAM_SPEAKER ||
        'priya';
      const pace = Math.min(2.0, Math.max(0.5, Number(body.pace ?? settings?.speakingSpeed ?? 1.0) || 1.0));
      const langMap: Record<string, string> = { gu: 'gu-IN', hi: 'hi-IN', en: 'en-IN' };
      const targetLang = langMap[body.language || 'en'] || 'en-IN';
      const res = await fetch('https://api.sarvam.ai/text-to-speech', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': apiKey,
        },
        body: JSON.stringify({
          inputs: [body.text || 'Hi, I am Priya calling on behalf of Jarvis Technolabs. Is this the right time to talk?'],
          target_language_code: targetLang,
          speaker,
          pace,
          model: 'bulbul:v3',
        }),
      });
      if (!res.ok) {
        const errText = await res.text();
        return { ok: false, error: `Sarvam API error (${res.status}): ${errText.slice(0, 200)}` };
      }
      const data = (await res.json()) as { audios?: string[] };
      return { ok: true, audioBase64: data.audios?.[0] || null, language: targetLang, speaker, pace };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @Get('campaigns')
  async listCampaigns() {
    return this.voiceService.listCampaigns();
  }

  @Get('campaigns/:id')
  async getCampaignDetails(@Param('id') id: string) {
    return this.voiceService.getCampaignDetails(id);
  }

  @Post('campaigns')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createCampaign(@Body() body: Partial<VoiceCampaign>) {
    return this.voiceService.createCampaign(body);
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

  @Public()
  @Post('webhooks/:provider')
  async handleProviderWebhook(
    @Param('provider') providerName: VoiceProvider,
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ) {
    const rawBody = JSON.stringify(body);
    const provider = this.voiceService.getProvider(providerName);
    if (!provider.verifyWebhookSignature(headers, rawBody)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    if (providerName === 'twilio') {
      const callSid = String(body.CallSid || '');
      const speech = String(body.SpeechResult || '').trim();
      const twilioStatus = String(body.CallStatus || '').toLowerCase();

      // Handle Twilio terminal StatusCallback webhooks cleanly without playing TwiML
      if (!speech && callSid && ['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(twilioStatus)) {
        const dur = Number(body.CallDuration || body.Duration || 0) || undefined;
        await this.voiceService.handleTwilioTerminalCallback?.(callSid, twilioStatus, dur);
        return res.status(200).type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response/>');
      }

      const settings = await this.voiceService.getOrCreateSettings();
      const extra = (settings.extraConfig || {}) as Record<string, any>;
      const sarvamSpeaker = (extra.sarvamSpeaker as string) || process.env.SARVAM_SPEAKER || 'priya';
      const isJarvis =
        extra.personaMode === 'jarvis_bde' || /priya|jarvis/i.test(settings.agentName || '');
      const greetingsMap = (extra.greetings || {}) as Record<string, string>;
      let replyText = settings.greetingMessage;

      let gatherLang = 'en-IN';
      if (speech && callSid) {
        const fromPhone = String(body.From || body.To || '');
        const call = await this.voiceService.handleInboundCall({
          provider: 'twilio',
          providerCallId: callSid,
          fromPhone,
        });
        const result = await this.voiceService.processCustomerUtterance(call.id, speech);
        replyText = result.turn.replyText;
        const lang = result.turn.detectedLanguage;
        if (lang === 'gu' || lang === 'gu-en') gatherLang = 'gu-IN';
        else if (lang === 'hi' || lang === 'hi-en') gatherLang = 'hi-IN';
        else if (lang === 'ar') gatherLang = 'ar-AE';
      } else if (isJarvis && !/jarvis/i.test(replyText || '')) {
        replyText =
          greetingsMap.en ||
          'Hi, I am Priya, an AI Business Development Executive calling on behalf of Jarvis Technolabs. Is this the right time to talk?';
      }

      const safeText = replyText.replace(/[<>&'"]/g, ' ');
      const sayLang = gatherLang === 'hi-IN' ? 'hi-IN' : 'en-IN';
      const actionUrl = `${process.env.PUBLIC_BASE_URL || ''}/api/voice/webhooks/twilio`;
      let speakTag = `<Say voice="Polly.Kajal-Neural" language="${sayLang}">${safeText}</Say>`;

      const baseUrl = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
      const sarvamKey = process.env.SARVAM_API_KEY;
      const elevenKey = process.env.ELEVENLABS_API_KEY;

      if (sarvamKey && baseUrl) {
        try {
          const sarvamLang = gatherLang === 'gu-IN' ? 'gu-IN' : gatherLang === 'hi-IN' ? 'hi-IN' : 'en-IN';
          const ttsRes = await fetch('https://api.sarvam.ai/text-to-speech', {
            method: 'POST',
            headers: { 'api-subscription-key': sarvamKey, 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(8000),
            body: JSON.stringify({
              inputs: [replyText.slice(0, 500)],
              target_language_code: sarvamLang,
              speaker: sarvamSpeaker,
              pace: Math.min(2.0, Math.max(0.5, Number(settings.speakingSpeed ?? 1.0) || 1.0)),
              model: 'bulbul:v3',
            }),
          });
          if (ttsRes.ok) {
            const data = (await ttsRes.json()) as { audios?: string[] };
            if (data.audios?.[0]) {
              const audioBuf = Buffer.from(data.audios[0], 'base64');
              const audioId = crypto.randomUUID();
              this.ttsCache.set(audioId, audioBuf);
              setTimeout(() => this.ttsCache.delete(audioId), 5 * 60 * 1000).unref();
              speakTag = `<Play>${baseUrl}/api/voice/tts/${audioId}</Play>`;
            }
          } else {
            console.error('[Sarvam TTS] failed:', ttsRes.status, await ttsRes.text());
          }
        } catch (err) {
          console.error('[Sarvam TTS] error:', err);
        }
      } else if (elevenKey && baseUrl) {
        try {
          const voiceId = process.env.ELEVENLABS_VOICE_ID || 'pNInz6obpgDQGcFmaJgB';
          const ttsRes = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
            method: 'POST',
            headers: { 'xi-api-key': elevenKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
            body: JSON.stringify({
              text: replyText,
              model_id: 'eleven_multilingual_v2',
              voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true },
            }),
          });
          if (ttsRes.ok) {
            const audioBuf = Buffer.from(await ttsRes.arrayBuffer());
            const audioId = crypto.randomUUID();
            this.ttsCache.set(audioId, audioBuf);
            setTimeout(() => this.ttsCache.delete(audioId), 5 * 60 * 1000).unref();
            speakTag = `<Play>${baseUrl}/api/voice/tts/${audioId}</Play>`;
          } else {
            console.error('[ElevenLabs TTS] failed:', ttsRes.status, await ttsRes.text());
          }
        } catch (err) {
          console.error('[ElevenLabs TTS] error:', err);
        }
      }

      const silencePrompt = isJarvis
        ? 'Hello, are you still there? Let me know if now is a good time to talk, or we can coordinate later on WhatsApp.'
        : 'Hello, are you still there? Please let me know how I can help you today.';

      const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" action="${actionUrl}" method="POST" timeout="10" speechTimeout="2" speechModel="phone_call" enhanced="true" language="${gatherLang}">
    ${speakTag}
  </Gather>
  <Say voice="Polly.Kajal-Neural" language="${sayLang}">${silencePrompt}</Say>
  <Redirect method="POST">${actionUrl}</Redirect>
</Response>`;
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
