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
export class TwilioVoiceProvider implements IVoiceProvider {
  readonly name = 'twilio' as const;

  isConfigured(): boolean {
    return Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER);
  }

  verifyWebhookSignature(headers: Record<string, string | string[] | undefined>, rawBody: string): boolean {
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    if (!authToken) return process.env.NODE_ENV !== 'production';
    const sig = String(headers['x-twilio-signature'] || '');
    if (!sig) return false;
    const expected = crypto.createHmac('sha1', authToken).update(rawBody).digest('base64');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async initiateOutboundCall(req: InitiateCallRequest): Promise<InitiateCallResult> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = req.fromPhoneE164 || process.env.TWILIO_FROM_NUMBER;
    if (!sid || !token || !from) {
      throw new Error('Twilio credentials are not configured');
    }

    const body = new URLSearchParams({
      To: req.toPhoneE164,
      From: from,
      Url: req.webhookUrl,
      StatusCallback: req.webhookUrl,
    });

    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[TwilioVoiceProvider] initiateOutboundCall failed: ${res.status} ${errText}`);
      return { providerCallId: '', status: 'failed', raw: errText };
    }
    const data = (await res.json()) as { sid?: string };
    return { providerCallId: data.sid || `twilio-${req.callId}`, status: 'initiated', raw: data };
  }

  async transferLiveCall(req: TransferCallRequest): Promise<TransferCallResult> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    if (!sid || !token) return { success: false, message: 'Twilio not configured' };

    const twiml = `<Response><Dial>${req.targetPhoneE164}</Dial></Response>`;
    const body = new URLSearchParams({ Twiml: twiml });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls/${encodeURIComponent(req.providerCallId)}.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      },
    );
    return { success: res.ok, message: res.ok ? 'Transferred' : `HTTP ${res.status}` };
  }

  async hangupCall(providerCallId: string): Promise<boolean> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    if (!sid || !token) return false;
    const body = new URLSearchParams({ Status: 'completed' });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls/${encodeURIComponent(providerCallId)}.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      },
    );
    return res.ok;
  }

  async healthCheck(): Promise<{ ok: boolean; provider: string; details?: string }> {
    return {
      ok: this.isConfigured(),
      provider: this.name,
      details: this.isConfigured() ? 'Configured' : 'TWILIO_* env vars missing',
    };
  }
}
