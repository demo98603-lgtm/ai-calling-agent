import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { DataSource } from 'typeorm';
import { createLogger } from '../../../common/services/logger.service';
import { withSqliteDataSourceMutex } from '../utils/sqlite-mutex';
import { ensureOrValidateVoiceStreamNonces } from '../utils/voice-stt-schema';
import {
  IVoiceProvider,
  InitiateCallRequest,
  InitiateCallResult,
  TransferCallRequest,
  TransferCallResult,
  WebhookVerificationContext,
} from './voice-provider.interface';

export interface StreamTokenVerificationResult {
  valid: boolean;
  callId?: string;
  callSid?: string;
  jti?: string;
  exp?: number;
  reason?: string;
}

@Injectable()
export class TwilioVoiceProvider implements IVoiceProvider {
  readonly name = 'twilio' as const;
  private readonly logger = createLogger('TwilioVoiceProvider');
  private readonly consumedStreamNonces = new Map<string, number>();
  private nonceSchemaReadyFor: DataSource | null = null;
  private nonceSchemaInitPromise: Promise<void> | null = null;
  private nonceSqliteMutex: Promise<void> = Promise.resolve();
  private lastNoncePruneAtMs = 0;

  constructor(
    @Optional()
    @InjectDataSource('data')
    private readonly dataSource?: DataSource,
  ) {}

  usesPersistentNonceStore(): boolean {
    return Boolean(this.dataSource) || process.env.NODE_ENV === 'production';
  }

  private withNonceSqliteMutex<T>(fn: () => Promise<T>): Promise<T> {
    return withSqliteDataSourceMutex(this.dataSource, fn);
  }

  private async ensureNonceSchema(): Promise<void> {
    if (!this.dataSource || !this.dataSource.isInitialized) {
      throw new Error('Nonce DataSource unavailable');
    }
    if (this.nonceSchemaReadyFor === this.dataSource) return;
    if (this.nonceSchemaInitPromise) {
      await this.nonceSchemaInitPromise;
      return;
    }

    const ds = this.dataSource;
    this.nonceSchemaInitPromise = (async () => {
      const isPostgres = ds.options.type === 'postgres';
      const allowSqliteCompatDdl = !isPostgres && process.env.NODE_ENV !== 'production';
      await ensureOrValidateVoiceStreamNonces(ds, isPostgres, {
        allowCreate: allowSqliteCompatDdl,
      });
      this.nonceSchemaReadyFor = ds;
    })()
      .catch((err) => {
        this.nonceSchemaReadyFor = null;
        throw err;
      })
      .finally(() => {
        this.nonceSchemaInitPromise = null;
      });

    await this.nonceSchemaInitPromise;
  }

  async cleanupExpiredStreamNonces(nowMs = Date.now()): Promise<void> {
    if (this.dataSource?.isInitialized) {
      try {
        await this.ensureNonceSchema();
        const isPostgres = this.dataSource.options.type === 'postgres';
        if (isPostgres) {
          await this.dataSource.query(`DELETE FROM "voice_stream_nonces" WHERE "expiresAtMs" <= $1`, [nowMs]);
        } else {
          await this.withNonceSqliteMutex(() =>
            this.dataSource!.query(`DELETE FROM "voice_stream_nonces" WHERE "expiresAtMs" <= ?`, [nowMs]),
          );
        }
      } catch {
        // non-fatal cleanup failure
      }
      return;
    }
    for (const [nonce, exp] of this.consumedStreamNonces.entries()) {
      if (exp <= nowMs) this.consumedStreamNonces.delete(nonce);
    }
  }

  isConfigured(): boolean {
    return Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER);
  }

  private extractHeader(headers: Record<string, string | string[] | undefined>, name: string): string {
    const lower = name.toLowerCase();
    const raw = headers[lower] ?? headers[name];
    if (Array.isArray(raw)) return String(raw[0] || '').trim();
    return String(raw || '').trim();
  }

  private expandTwilioUrlCandidates(rawUrls: string[], includeDefaultPortVariants = false): string[] {
    const candidates = new Set<string>();
    const addWithSlashVariants = (urlStr: string) => {
      candidates.add(urlStr);
      const qIdx = urlStr.indexOf('?');
      const pathPart = qIdx === -1 ? urlStr : urlStr.slice(0, qIdx);
      const queryPart = qIdx === -1 ? '' : urlStr.slice(qIdx);
      if (pathPart.endsWith('/')) {
        candidates.add(`${pathPart.slice(0, -1)}${queryPart}`);
      } else {
        candidates.add(`${pathPart}/${queryPart}`);
      }
    };

    for (const url of rawUrls) {
      addWithSlashVariants(url);
      if (includeDefaultPortVariants) {
        try {
          const parsed = new URL(url);
          if (parsed.protocol === 'https:' && !parsed.port) {
            addWithSlashVariants(`${parsed.protocol}//${parsed.hostname}:443${parsed.pathname}${parsed.search}`);
          } else if (parsed.protocol === 'http:' && !parsed.port) {
            addWithSlashVariants(`${parsed.protocol}//${parsed.hostname}:80${parsed.pathname}${parsed.search}`);
          }
        } catch {
          // ignore non-standard URL variants
        }
      }
    }
    return Array.from(candidates);
  }

  private extractTwilioRequestParams(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    context?: WebhookVerificationContext,
  ): { isJsonBodySha: boolean; params: Record<string, unknown> } {
    const contentType = String(context?.contentType || this.extractHeader(headers, 'content-type')).toLowerCase();
    if (contentType.includes('application/json')) {
      return { isJsonBodySha: true, params: {} };
    }

    if (context?.rawBodyBuffer && Buffer.isBuffer(context.rawBodyBuffer)) {
      const formStr = context.rawBodyBuffer.toString('utf8');
      const sp = new URLSearchParams(formStr);
      const parsed: Record<string, string | string[]> = {};
      for (const key of new Set(sp.keys())) {
        const vals = sp.getAll(key);
        parsed[key] = vals.length > 1 ? vals : vals[0];
      }
      return { isJsonBodySha: false, params: parsed };
    }

    if (context?.params && typeof context.params === 'object' && !Array.isArray(context.params)) {
      return { isJsonBodySha: false, params: context.params };
    }

    const trimmed = String(rawBody || '').trim();
    if (trimmed && !trimmed.startsWith('{') && trimmed.includes('=')) {
      const sp = new URLSearchParams(trimmed);
      const parsed: Record<string, string | string[]> = {};
      for (const key of new Set(sp.keys())) {
        const vals = sp.getAll(key);
        parsed[key] = vals.length > 1 ? vals : vals[0];
      }
      return { isJsonBodySha: false, params: parsed };
    }

    if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed) as unknown;
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          return { isJsonBodySha: false, params: obj as Record<string, unknown> };
        }
      } catch {
        // invalid JSON stays empty
      }
    }

    return { isJsonBodySha: false, params: {} };
  }

  /**
   * Computes Twilio's canonical HMAC-SHA1 Base64 signature over `url + sorted(key + value)` POST parameters.
   */
  computeRequestSignature(authToken: string, url: string, params: Record<string, unknown> = {}): string {
    let data = url;
    const sortedKeys = Object.keys(params).sort();
    for (const key of sortedKeys) {
      const val = params[key];
      if (val === undefined || val === null) continue;
      if (Array.isArray(val)) {
        const uniqueSorted = Array.from(new Set(val.map((item) => String(item)))).sort();
        for (const item of uniqueSorted) {
          data += key + item;
        }
      } else {
        data += key + String(val);
      }
    }
    return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
  }

  private timingSafeEqualsUtf8(aStr: string, bStr: string): boolean {
    const a = Buffer.from(aStr, 'utf8');
    const b = Buffer.from(bStr, 'utf8');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /**
   * Official Twilio HTTP request signature validation (HMAC-SHA1 over exact external URL + sorted POST params).
   * Fails closed when TWILIO_AUTH_TOKEN is missing in production, or when valid external URL(s) are missing.
   */
  verifyWebhookSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    context?: WebhookVerificationContext,
  ): boolean {
    const authToken = String(process.env.TWILIO_AUTH_TOKEN || '').trim();
    if (!authToken) return process.env.NODE_ENV !== 'production';

    const received = this.extractHeader(headers, 'x-twilio-signature');
    if (!received) return false;

    const rawUrls = (Array.isArray(context?.url) ? context.url : context?.url ? [context.url] : [])
      .map((u) => String(u || '').trim())
      .filter((u) => {
        if (!u) return false;
        try {
          const parsed = new URL(u);
          return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch {
          return false;
        }
      });
    if (rawUrls.length === 0) return false;

    const candidateUrls = this.expandTwilioUrlCandidates(rawUrls, true);
    const { isJsonBodySha, params } = this.extractTwilioRequestParams(rawBody, headers, context);

    if (isJsonBodySha) {
      const bodyBytes = context?.rawBodyBuffer ?? Buffer.from(rawBody || '', 'utf8');
      const actualSha = crypto.createHash('sha256').update(bodyBytes).digest('hex');
      for (const candidateUrl of candidateUrls) {
        let bodyShaParam = '';
        try {
          bodyShaParam = String(new URL(candidateUrl).searchParams.get('bodySHA256') || '').trim().toLowerCase();
        } catch {
          continue;
        }
        if (!bodyShaParam || !this.timingSafeEqualsUtf8(actualSha, bodyShaParam)) {
          continue;
        }
        const expected = this.computeRequestSignature(authToken, candidateUrl, {});
        if (this.timingSafeEqualsUtf8(received, expected)) {
          return true;
        }
      }
      return false;
    }

    for (const candidateUrl of candidateUrls) {
      const expected = this.computeRequestSignature(authToken, candidateUrl, params);
      if (this.timingSafeEqualsUtf8(received, expected)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Computes and checks Twilio's X-Twilio-Signature HMAC-SHA1 signature for a WebSocket handshake URL
   * (checking exact URL and trailing-slash variations per Twilio Media Streams docs).
   */
  verifyWebSocketSignature(
    headers: Record<string, string | string[] | undefined>,
    fullWssUrl: string | string[],
  ): boolean {
    const authToken = String(process.env.TWILIO_AUTH_TOKEN || '').trim();
    if (!authToken) return process.env.NODE_ENV !== 'production';
    const received = this.extractHeader(headers, 'x-twilio-signature');
    const rawUrls = (Array.isArray(fullWssUrl) ? fullWssUrl : [fullWssUrl])
      .map((u) => String(u || '').trim())
      .filter(Boolean);
    if (!received || rawUrls.length === 0) return false;

    const candidates = this.expandTwilioUrlCandidates(rawUrls, false);
    for (const candidateUrl of candidates) {
      const expected = crypto.createHmac('sha1', authToken).update(candidateUrl, 'utf8').digest('base64');
      if (this.timingSafeEqualsUtf8(received, expected)) {
        return true;
      }
    }
    return false;
  }

  private streamTokenSecret(): string {
    const secret =
      process.env.TWILIO_AUTH_TOKEN ||
      process.env.API_MASTER_KEY ||
      process.env.SESSION_PROXY_SECRET;
    if (secret) return secret;
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Missing Twilio stream signing secret in production');
    }
    return 'dev-twilio-stream-secret';
  }

  createStreamToken(callId: string, callSid: string, ttlMs = 300_000): string {
    const exp = Date.now() + ttlMs;
    const jti = crypto.randomBytes(16).toString('hex');
    const payload = Buffer.from(JSON.stringify({ callId, callSid, exp, jti }), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', this.streamTokenSecret()).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyStreamToken(
    token: string | undefined | null,
    expectedCallId?: string,
    expectedCallSid?: string,
  ): StreamTokenVerificationResult {
    if (!token || typeof token !== 'string' || !token.includes('.')) {
      return { valid: false, reason: 'malformed_token' };
    }
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return { valid: false, reason: 'malformed_token' };
    try {
      const expectedSig = crypto.createHmac('sha256', this.streamTokenSecret()).update(payload).digest('base64url');
      const a = Buffer.from(sig, 'utf8');
      const b = Buffer.from(expectedSig, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { valid: false, reason: 'invalid_signature' };
      }
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        callId?: string;
        callSid?: string;
        jti?: string;
        exp?: number;
      };
      if (
        typeof parsed.callId !== 'string' ||
        !parsed.callId.trim() ||
        typeof parsed.callSid !== 'string' ||
        !parsed.callSid.trim() ||
        typeof parsed.jti !== 'string' ||
        !parsed.jti.trim()
      ) {
        return { valid: false, reason: 'missing_claims' };
      }
      if (!parsed.exp || Date.now() > parsed.exp) {
        return { valid: false, reason: 'expired' };
      }
      if (expectedCallId !== undefined && parsed.callId !== expectedCallId) {
        return { valid: false, reason: 'call_id_mismatch' };
      }
      if (expectedCallSid !== undefined && parsed.callSid !== expectedCallSid) {
        return { valid: false, reason: 'call_sid_mismatch' };
      }
      return {
        valid: true,
        callId: parsed.callId,
        callSid: parsed.callSid,
        jti: parsed.jti,
        exp: parsed.exp,
      };
    } catch {
      return { valid: false, reason: 'verification_error' };
    }
  }

  /**
   * Synchronous single-use nonce check for non-production in-memory unit tests only.
   * Refuses silently falling back to process-local state when persistent storage or production is active.
   */
  consumeStreamToken(
    token: string | undefined | null,
    expectedCallId?: string,
    expectedCallSid?: string,
  ): StreamTokenVerificationResult {
    const verified = this.verifyStreamToken(token, expectedCallId, expectedCallSid);
    if (!verified.valid || !verified.jti) return verified;

    if (this.usesPersistentNonceStore()) {
      return { valid: false, reason: 'nonce_storage_unavailable' };
    }

    const now = Date.now();
    for (const [nonce, exp] of this.consumedStreamNonces.entries()) {
      if (exp <= now) this.consumedStreamNonces.delete(nonce);
    }
    if (this.consumedStreamNonces.has(verified.jti)) {
      return { valid: false, reason: 'stream_token_replayed' };
    }
    while (this.consumedStreamNonces.size >= 10_000) {
      const oldest = this.consumedStreamNonces.keys().next().value;
      if (oldest === undefined) break;
      this.consumedStreamNonces.delete(oldest);
    }
    this.consumedStreamNonces.set(verified.jti, verified.exp || now + 300_000);
    return verified;
  }

  /**
   * Persistent, atomic stream-token nonce consumption shared across replicas via TypeORM `'data'` DB
   * (`INSERT ... ON CONFLICT ("jti") DO NOTHING RETURNING "jti"` on PostgreSQL; mutex + `BEGIN IMMEDIATE` on SQLite).
   * Fails closed when DB storage is unavailable in production or when a DataSource is configured/uninitialized.
   */
  async consumeStreamTokenAsync(
    token: string | undefined | null,
    expectedCallId?: string,
    expectedCallSid?: string,
  ): Promise<StreamTokenVerificationResult> {
    const verified = this.verifyStreamToken(token, expectedCallId, expectedCallSid);
    if (!verified.valid || !verified.jti || !verified.callId || !verified.callSid) {
      return verified;
    }

    if (!this.dataSource) {
      if (process.env.NODE_ENV === 'production') {
        return { valid: false, reason: 'nonce_storage_unavailable' };
      }
      return this.consumeStreamToken(token, expectedCallId, expectedCallSid);
    }

    if (!this.dataSource.isInitialized) {
      return { valid: false, reason: 'nonce_storage_unavailable' };
    }

    try {
      await this.ensureNonceSchema();
    } catch (err) {
      this.nonceSchemaReadyFor = null;
      this.logger.warn(`Twilio stream nonce schema unavailable: ${(err as Error).message}`);
      return { valid: false, reason: 'nonce_storage_unavailable' };
    }

    const nowMs = Date.now();
    const expMs = verified.exp || nowMs + 300_000;
    const isPostgres = this.dataSource.options.type === 'postgres';

    try {
      if (isPostgres) {
        if (nowMs - this.lastNoncePruneAtMs > 60_000) {
          this.lastNoncePruneAtMs = nowMs;
          await this.dataSource
            .query(`DELETE FROM "voice_stream_nonces" WHERE "expiresAtMs" <= $1`, [nowMs])
            .catch(() => undefined);
        }
        const inserted = (await this.dataSource.query(
          `INSERT INTO "voice_stream_nonces" ("jti", "callId", "callSid", "expiresAtMs") VALUES ($1, $2, $3, $4) ON CONFLICT ("jti") DO NOTHING RETURNING "jti"`,
          [verified.jti, verified.callId, verified.callSid, expMs],
        )) as Array<Record<string, unknown>>;
        if (!Array.isArray(inserted) || inserted.length === 0) {
          return { valid: false, reason: 'stream_token_replayed' };
        }
        return verified;
      }

      // SQLite atomic insert with in-process mutex + BEGIN IMMEDIATE
      return await this.withNonceSqliteMutex(async () => {
        const runner = this.dataSource!.createQueryRunner();
        await runner.connect();
        try {
          await runner.query('BEGIN IMMEDIATE');
          try {
            if (nowMs - this.lastNoncePruneAtMs > 60_000) {
              this.lastNoncePruneAtMs = nowMs;
              await runner.query(`DELETE FROM "voice_stream_nonces" WHERE "expiresAtMs" <= ?`, [nowMs]);
            }
            const existing = (await runner.query(
              `SELECT "jti" FROM "voice_stream_nonces" WHERE "jti" = ?`,
              [verified.jti],
            )) as Array<Record<string, unknown>>;
            if (Array.isArray(existing) && existing.length > 0) {
              await runner.query('COMMIT');
              return { valid: false, reason: 'stream_token_replayed' };
            }
            await runner.query(
              `INSERT INTO "voice_stream_nonces" ("jti", "callId", "callSid", "expiresAtMs") VALUES (?, ?, ?, ?)`,
              [verified.jti, verified.callId, verified.callSid, expMs],
            );
            await runner.query('COMMIT');
            return verified;
          } catch (innerErr) {
            await runner.query('ROLLBACK').catch(() => undefined);
            const msg = String((innerErr as Error)?.message || '');
            if (/UNIQUE constraint|SQLITE_CONSTRAINT/i.test(msg)) {
              return { valid: false, reason: 'stream_token_replayed' };
            }
            throw innerErr;
          }
        } finally {
          await runner.release().catch(() => undefined);
        }
      });
    } catch (err) {
      this.logger.warn(`Twilio stream nonce consumption failed (fail-closed): ${(err as Error).message}`);
      return { valid: false, reason: 'nonce_storage_unavailable' };
    }
  }

  async initiateOutboundCall(req: InitiateCallRequest): Promise<InitiateCallResult> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = req.fromPhoneE164 || process.env.TWILIO_FROM_NUMBER;
    if (!sid || !token || !from) {
      throw new Error('Twilio credentials are not configured');
    }

    const sep = req.webhookUrl.includes('?') ? '&' : '?';
    const body = new URLSearchParams({
      To: req.toPhoneE164,
      From: from,
      Url: req.webhookUrl,
      StatusCallback: `${req.webhookUrl}${sep}callback=status`,
      StatusCallbackMethod: 'POST',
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
