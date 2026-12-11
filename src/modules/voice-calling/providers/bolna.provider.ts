import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  IVoiceProvider,
  InitiateCallRequest,
  InitiateCallResult,
  TransferCallRequest,
  TransferCallResult,
} from './voice-provider.interface';
import { createLogger } from '../../../common/services/logger.service';

@Injectable()
export class BolnaVoiceProvider implements IVoiceProvider {
  readonly name = 'bolna' as const;
  private readonly logger = createLogger('BolnaVoiceProvider');
  private readonly baseUrl = process.env.BOLNA_API_BASE_URL || 'https://api.bolna.ai';

  isConfigured(): boolean {
    return Boolean(process.env.BOLNA_API_KEY);
  }

  verifyWebhookSignature(headers: Record<string, string | string[] | undefined>, rawBody: string): boolean {
    const secret = process.env.BOLNA_WEBHOOK_SECRET;
    if (!secret) return process.env.NODE_ENV !== 'production';
    const sig = String(headers['x-bolna-signature'] || headers['x-webhook-signature'] || '');
    if (!sig) return false;
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async initiateOutboundCall(req: InitiateCallRequest): Promise<InitiateCallResult> {
    const apiKey = process.env.BOLNA_API_KEY;
    if (!apiKey) {
      throw new Error('BOLNA_API_KEY is not configured');
    }

    const agentId = req.agentId || process.env.BOLNA_AGENT_ID;
    const res = await fetch(`${this.baseUrl}/call`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        agent_id: agentId,
        recipient_phone_number: req.toPhoneE164,
        from_phone_number: req.fromPhoneE164 || process.env.BOLNA_FROM_NUMBER,
        user_data: {
          callId: req.callId,
          language: req.language,
          webhookUrl: req.webhookUrl,
          ...req.metadata,
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      this.logger.error(`Bolna initiateOutboundCall failed: ${res.status} ${errText}`);
      return { providerCallId: '', status: 'failed', raw: errText };
    }

    const data = (await res.json()) as { execution_id?: string; call_id?: string };
    return {
      providerCallId: data.execution_id || data.call_id || `bolna-${req.callId}`,
      status: 'initiated',
      raw: data,
    };
  }

  async transferLiveCall(req: TransferCallRequest): Promise<TransferCallResult> {
    const apiKey = process.env.BOLNA_API_KEY;
    if (!apiKey) {
      return { success: false, message: 'BOLNA_API_KEY is not configured' };
    }
    try {
      const res = await fetch(`${this.baseUrl}/call/${encodeURIComponent(req.providerCallId)}/transfer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          transfer_to: req.targetPhoneE164,
          reason: req.reason || 'Customer requested human travel executive',
        }),
      });
      return { success: res.ok, message: res.ok ? 'Transferred' : `HTTP ${res.status}` };
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : 'Transfer failed' };
    }
  }

  async hangupCall(providerCallId: string): Promise<boolean> {
    const apiKey = process.env.BOLNA_API_KEY;
    if (!apiKey) return false;
    try {
      const res = await fetch(`${this.baseUrl}/call/${encodeURIComponent(providerCallId)}/stop`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async healthCheck(): Promise<{ ok: boolean; provider: string; details?: string }> {
    if (!this.isConfigured()) {
      return { ok: false, provider: this.name, details: 'BOLNA_API_KEY not set' };
    }
    return { ok: true, provider: this.name, details: 'Configured' };
  }
}
