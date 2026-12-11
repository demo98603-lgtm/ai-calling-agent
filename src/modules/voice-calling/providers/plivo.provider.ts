import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  IVoiceProvider,
  InitiateCallRequest,
  InitiateCallResult,
  TransferCallRequest,
  TransferCallResult,
} from './voice-provider.interface';

@Injectable()
export class PlivoVoiceProvider implements IVoiceProvider {
  readonly name = 'plivo' as const;

  isConfigured(): boolean {
    return Boolean(process.env.PLIVO_AUTH_ID && process.env.PLIVO_AUTH_TOKEN && process.env.PLIVO_FROM_NUMBER);
  }

  verifyWebhookSignature(headers: Record<string, string | string[] | undefined>, rawBody: string): boolean {
    const token = process.env.PLIVO_AUTH_TOKEN;
    if (!token) return process.env.NODE_ENV !== 'production';
    const sig = String(headers['x-plivo-signature-v2'] || headers['x-plivo-signature'] || '');
    if (!sig) return false;
    const expected = crypto.createHmac('sha256', token).update(rawBody).digest('base64');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async initiateOutboundCall(req: InitiateCallRequest): Promise<InitiateCallResult> {
    const authId = process.env.PLIVO_AUTH_ID;
    const authToken = process.env.PLIVO_AUTH_TOKEN;
    const from = req.fromPhoneE164 || process.env.PLIVO_FROM_NUMBER;
    if (!authId || !authToken || !from) {
      throw new Error('Plivo credentials are not configured');
    }

    const res = await fetch(`https://api.plivo.com/v1/Account/${encodeURIComponent(authId)}/Call/`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${authId}:${authToken}`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: req.toPhoneE164,
        answer_url: req.webhookUrl,
        hangup_url: req.webhookUrl,
      }),
    });

    if (!res.ok) {
      return { providerCallId: '', status: 'failed', raw: await res.text() };
    }
    const data = (await res.json()) as { request_uuid?: string };
    return { providerCallId: data.request_uuid || `plivo-${req.callId}`, status: 'initiated', raw: data };
  }

  async transferLiveCall(req: TransferCallRequest): Promise<TransferCallResult> {
    const authId = process.env.PLIVO_AUTH_ID;
    const authToken = process.env.PLIVO_AUTH_TOKEN;
    if (!authId || !authToken) return { success: false, message: 'Plivo not configured' };

    const res = await fetch(
      `https://api.plivo.com/v1/Account/${encodeURIComponent(authId)}/Call/${encodeURIComponent(req.providerCallId)}/`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${authId}:${authToken}`).toString('base64')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ legs: 'aleg', aleg_url: req.targetPhoneE164 }),
      },
    );
    return { success: res.ok, message: res.ok ? 'Transferred' : `HTTP ${res.status}` };
  }

  async hangupCall(providerCallId: string): Promise<boolean> {
    const authId = process.env.PLIVO_AUTH_ID;
    const authToken = process.env.PLIVO_AUTH_TOKEN;
    if (!authId || !authToken) return false;
    const res = await fetch(
      `https://api.plivo.com/v1/Account/${encodeURIComponent(authId)}/Call/${encodeURIComponent(providerCallId)}/`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Basic ${Buffer.from(`${authId}:${authToken}`).toString('base64')}`,
        },
      },
    );
    return res.ok;
  }

  async healthCheck(): Promise<{ ok: boolean; provider: string; details?: string }> {
    return {
      ok: this.isConfigured(),
      provider: this.name,
      details: this.isConfigured() ? 'Configured' : 'PLIVO_* env vars missing',
    };
  }
}
