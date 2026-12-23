import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { performance } from 'perf_hooks';
import { DataSource } from 'typeorm';
import WebSocket, { type ClientOptions } from 'ws';
import { createLogger } from '../../../common/services/logger.service';
import { redactSarvamSecrets } from '../sarvam-tts.config';
import { withSqliteDataSourceMutex } from '../utils/sqlite-mutex';
import { ensureOrValidateVoiceSttUsageCounters } from '../utils/voice-stt-schema';

export type VoiceSttProviderMode = 'twilio_gather' | 'sarvam_saaras';
export type SarvamSttLanguageCode = 'gu-IN' | 'hi-IN' | 'en-IN' | 'auto' | 'unknown';
export type SarvamSttUsagePersistenceMode =
  | 'typeorm_postgres'
  | 'typeorm_sqlite'
  | 'memory_fallback'
  | 'unavailable';

export const SARVAM_REALTIME_STT_WS_URL = 'wss://api.sarvam.ai/speech-to-text-realtime/ws';
export const SARVAM_STT_MODEL = 'saaras:v4';
export const DEFAULT_SARVAM_STT_MAX_AUDIO_MINUTES = 30;
export const SARVAM_STT_QUOTA_SCOPE = 'sarvam_stt_global';
const DEFAULT_LEASE_SLICE_SECONDS = 5;
const DEFAULT_LEASE_TTL_MS = 60_000;
const FLUSH_INTERVAL_SECONDS = 2;
export const SARVAM_STT_USAGE_DISCLAIMER =
  'Application-side estimate only; does not query or guarantee remaining balance in Sarvam trial/account credits.';

/** Up to 50 curated travel keyterms (each <= 64 chars) supported by Saaras V4 keyterm prompting. */
export const JAINAM_TRAVEL_KEYTERMS: string[] = [
  'Jainam Tours',
  'Jainam Tours and Travellers',
  'Rajkot',
  'Ahmedabad',
  'Surat',
  'Vadodara',
  'Mumbai',
  'Delhi',
  'Jamnagar',
  'Bhavnagar',
  'Goa',
  'Dubai',
  'Manali',
  'Shimla',
  'Kerala',
  'Kashmir',
  'Bali',
  'Thailand',
  'Maldives',
  'Singapore',
  'Rajasthan',
  'Udaipur',
  'Ladakh',
  'Andaman',
  '3 star',
  '4 star',
  '5 star',
  '7 star',
  'seven star',
  'saat star',
  'luxury hotel',
  'adults',
  'children',
  'family package',
  'honeymoon',
  'budget',
  'lakh',
  'crore',
  'per person',
  'flight',
  'hotel',
  'WhatsApp',
  'callback',
  'itinerary',
]
  .map((term) => term.slice(0, 64))
  .slice(0, 50);

export interface SarvamPartialTranscriptEvent {
  text: string;
  utteranceIdx?: number | string;
  languageCode?: string;
  receivedAt: string;
}

export interface SarvamFinalTranscriptEvent {
  text: string;
  languageCode?: string;
  languageConfidence?: number | null;
  confidence: number | null; // Preserved ONLY when Sarvam explicitly returns ASR confidence; never invented
  providerRequestId?: string;
  utteranceIdx?: number | string;
  processingLatencyMs: number;
  partials: SarvamPartialTranscriptEvent[];
  receivedAt: string;
}

export interface SarvamSttErrorInfo {
  code?: string;
  message: string;
  statusCode?: number;
  isFatal: boolean;
  isAuthOrQuota: boolean;
}

export interface SarvamSttStatusSnapshot {
  sttProvider: VoiceSttProviderMode;
  sarvamSttEnabled: boolean;
  sarvamSttConfigured: boolean;
  activeForCalls: boolean;
  model: string;
  estimatedAudioMinutesUsed: number;
  reservedAudioMinutes?: number;
  usagePersistenceMode?: SarvamSttUsagePersistenceMode;
  maxAudioMinutes: number;
  limitReached: boolean;
  blockedReason: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  activeSessionsCount: number;
  totalSessionsStarted: number;
  usageDisclaimer: string;
}

export interface ReserveAudioBudgetResult {
  allowed: boolean;
  grantedSeconds: number;
  usedSeconds: number;
  reservedSeconds: number;
  remainingSeconds: number;
  reason?: string;
  status: SarvamSttStatusSnapshot;
}

interface ActiveLeaseEntry {
  reservedSeconds: number;
  expiresAtMs: number;
}

interface MutableQuotaRow {
  usedSeconds: number;
  activeLeases: Record<string, ActiveLeaseEntry>;
  totalSessionsStarted: number;
}

export interface SarvamSttSessionCallbacks {
  onReady?: (info: { providerRequestId?: string }) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: () => void;
  onPartialTranscript?: (ev: SarvamPartialTranscriptEvent) => void;
  onFinalTranscript?: (ev: SarvamFinalTranscriptEvent) => void;
  onSessionEnd?: (info: { audioDurationSeconds?: number }) => void;
  onError?: (err: SarvamSttErrorInfo) => void;
  onClose?: (info: { code?: number; reason?: string }) => void;
}

export interface SarvamSttSessionOptions {
  callId: string;
  callSid?: string;
  language?: string | null;
  mode?: 'codemix' | 'transcribe' | 'translate' | 'verbatim' | 'translit';
  encoding?: 'linear16' | 'mulaw';
  sampleRate?: 8000 | 16000;
  silenceDurationMs?: number;
  minSpeechDurationMs?: number;
  threshold?: number;
  keyterms?: string[];
  callbacks?: SarvamSttSessionCallbacks;
}

export interface SarvamSttWebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'open', listener: () => void): unknown;
  on(event: 'message', listener: (data: WebSocket.RawData) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown;
}

export type SarvamSttWebSocketFactory = (url: string, options: ClientOptions) => SarvamSttWebSocketLike;

export function mapCallLanguageToSarvamBcp47(
  rawLang?: string | null,
  unknownCode: 'auto' | 'unknown' = 'auto',
): SarvamSttLanguageCode {
  const clean = String(rawLang || '')
    .trim()
    .toLowerCase();
  if (clean === 'gu' || clean === 'gu-en' || clean === 'gu-in') return 'gu-IN';
  if (clean === 'hi' || clean === 'hi-en' || clean === 'hi-in') return 'hi-IN';
  if (clean === 'en' || clean === 'en-in') return 'en-IN';
  if (!clean || clean === 'auto') return unknownCode;
  if (clean === 'unknown') return 'unknown';
  return unknownCode;
}

export interface SarvamSttSession {
  readonly sessionId: string;
  readonly callId: string;
  readonly languageCode: SarvamSttLanguageCode;
  readonly sampleRate: 8000 | 16000;
  readonly encoding: 'linear16' | 'mulaw';
  getProviderRequestId(): string | undefined;
  isOpen(): boolean;
  sendAudioChunk(audioBuf: Buffer): boolean;
  updateLanguage(languageCode: SarvamSttLanguageCode): void;
  flush(): void;
  close(): void;
}

@Injectable()
export class SarvamSttService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('SarvamSttService');
  private readonly activeSessions = new Set<SarvamSttSession>();
  private readonly sessionUnflushedSeconds = new Map<string, number>();

  private cachedPersistedUsedSeconds = 0;
  private cachedReservedSeconds = 0;
  private memUsedSeconds = 0;
  private memActiveLeases: Record<string, ActiveLeaseEntry> = {};
  private totalSessionsStarted = 0;
  private blockedByAuthError = false;
  private blockedByQuotaError = false;
  private blockedByStorageUnavailable = false;
  private quotaHydratedFromDb = false;
  private lastErrorCode: string | null = null;
  private lastErrorMessage: string | null = null;

  private sqliteMutex: Promise<void> = Promise.resolve();
  private schemaReadyFor: DataSource | null = null;
  private schemaInitPromise: Promise<void> | null = null;
  private readonly pendingPersistOps = new Set<Promise<unknown>>();
  private stateEpoch = 0;

  constructor(
    @Optional()
    @InjectDataSource('data')
    private readonly dataSource?: DataSource,
  ) {}

  private wsFactory: SarvamSttWebSocketFactory = (url, options) => new WebSocket(url, options);

  isPersistentQuotaRequired(): boolean {
    return Boolean(this.dataSource) || process.env.NODE_ENV === 'production';
  }

  async onModuleInit(): Promise<void> {
    if (!this.isPersistentQuotaRequired()) {
      return;
    }
    try {
      await this.hydrateUsageStateFromDb();
    } catch (err) {
      this.blockedByStorageUnavailable = true;
      this.quotaHydratedFromDb = false;
      this.lastErrorCode = 'quota_storage_unavailable';
      this.lastErrorMessage = 'Persistent Sarvam STT quota storage is unavailable.';
      this.logger.warn(
        `Sarvam STT quota storage unavailable at boot (fail-closed): ${redactSarvamSecrets((err as Error).message, [this.getApiKey()])}`,
      );
    }
  }

  /** Test hook only: swaps underlying WebSocket transport for deterministic mocked testing. */
  setWebSocketFactoryForTest(factory?: SarvamSttWebSocketFactory): void {
    this.wsFactory =
      factory || ((url: string, options: ClientOptions) => new WebSocket(url, options));
  }

  getUsagePersistenceMode(): SarvamSttUsagePersistenceMode {
    if (this.dataSource) {
      if (!this.dataSource.isInitialized || this.blockedByStorageUnavailable) {
        return 'unavailable';
      }
      return this.dataSource.options.type === 'postgres' ? 'typeorm_postgres' : 'typeorm_sqlite';
    }
    if (process.env.NODE_ENV === 'production' || this.blockedByStorageUnavailable) {
      return 'unavailable';
    }
    return 'memory_fallback';
  }

  private trackPersistOp<T>(promise: Promise<T>): Promise<T> {
    this.pendingPersistOps.add(promise);
    return promise.finally(() => {
      this.pendingPersistOps.delete(promise);
    });
  }

  async flushPendingUsage(): Promise<void> {
    while (this.pendingPersistOps.size > 0) {
      const batch = Array.from(this.pendingPersistOps);
      await Promise.allSettled(batch);
    }
  }

  private withProcessMutex<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.sqliteMutex;
    let release!: () => void;
    this.sqliteMutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(fn).finally(() => release());
  }

  private async ensureSchema(): Promise<boolean> {
    if (!this.dataSource || !this.dataSource.isInitialized) return false;
    if (this.schemaReadyFor === this.dataSource) return true;
    if (this.schemaInitPromise) {
      await this.schemaInitPromise;
      return this.schemaReadyFor === this.dataSource;
    }

    const ds = this.dataSource;
    this.schemaInitPromise = (async () => {
      const isPostgres = ds.options.type === 'postgres';
      const allowSqliteCompatDdl = !isPostgres && process.env.NODE_ENV !== 'production';
      await ensureOrValidateVoiceSttUsageCounters(ds, isPostgres, {
        allowCreate: allowSqliteCompatDdl,
        seedScope: SARVAM_STT_QUOTA_SCOPE,
      });
      this.schemaReadyFor = ds;
    })()
      .catch((err) => {
        this.schemaReadyFor = null;
        throw err;
      })
      .finally(() => {
        this.schemaInitPromise = null;
      });

    await this.schemaInitPromise;
    return true;
  }

  private parseLeasesJson(raw: unknown, nowMs: number): { leases: Record<string, ActiveLeaseEntry>; reaped: boolean } {
    let parsed: Record<string, unknown> = {};
    if (typeof raw === 'string' && raw.trim()) {
      try {
        const candidate = JSON.parse(raw);
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsed = candidate as Record<string, unknown>;
        }
      } catch {
        parsed = {};
      }
    }
    const clean: Record<string, ActiveLeaseEntry> = {};
    let reaped = false;
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') {
        reaped = true;
        continue;
      }
      const entry = v as { reservedSeconds?: unknown; expiresAtMs?: unknown };
      const reservedSeconds = Number(entry.reservedSeconds);
      const expiresAtMs = Number(entry.expiresAtMs);
      if (!Number.isFinite(reservedSeconds) || reservedSeconds <= 0 || !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
        reaped = true;
        continue;
      }
      clean[k] = { reservedSeconds, expiresAtMs };
    }
    return { leases: clean, reaped };
  }

  private sumReservedLeases(leases: Record<string, ActiveLeaseEntry>, excludeId?: string): number {
    let total = 0;
    for (const [k, entry] of Object.entries(leases)) {
      if (excludeId && k === excludeId) continue;
      if (Number.isFinite(entry.reservedSeconds) && entry.reservedSeconds > 0) {
        total += entry.reservedSeconds;
      }
    }
    return Math.round(total * 10000) / 10000;
  }

  private syncCachedState(state: MutableQuotaRow): void {
    this.cachedPersistedUsedSeconds = Math.max(0, Number(state.usedSeconds) || 0);
    this.cachedReservedSeconds = this.sumReservedLeases(state.activeLeases);
    this.totalSessionsStarted = Math.max(0, Number(state.totalSessionsStarted) || 0);
  }

  private markStorageUnavailable(err: unknown): never {
    this.blockedByStorageUnavailable = true;
    this.quotaHydratedFromDb = false;
    this.lastErrorCode = 'quota_storage_unavailable';
    this.lastErrorMessage = 'Persistent Sarvam STT quota storage is unavailable.';
    const rawMsg = err instanceof Error ? err.message : String(err || 'unknown error');
    this.logger.warn(
      `Sarvam STT quota storage error (failing closed): ${redactSarvamSecrets(rawMsg, [this.getApiKey()]).slice(0, 160)}`,
    );
    throw new Error('Sarvam STT quota storage is unavailable');
  }

  private async runLockedQuotaUpdate<T>(
    fn: (state: MutableQuotaRow) => { result: T; persist: boolean },
  ): Promise<T> {
    const requireDb = this.isPersistentQuotaRequired();
    const nowMs = Date.now();

    if (!this.dataSource) {
      if (requireDb) {
        this.markStorageUnavailable(new Error('Persistent DataSource not configured in production'));
      }
      return this.withProcessMutex(async () => {
        const reapedLeases: Record<string, ActiveLeaseEntry> = {};
        for (const [k, v] of Object.entries(this.memActiveLeases)) {
          if (v.expiresAtMs > nowMs && v.reservedSeconds > 0) {
            reapedLeases[k] = { ...v };
          }
        }
        const state: MutableQuotaRow = {
          usedSeconds: this.memUsedSeconds,
          activeLeases: reapedLeases,
          totalSessionsStarted: this.totalSessionsStarted,
        };
        const out = fn(state);
        if (out.persist) {
          this.memUsedSeconds = Math.max(0, state.usedSeconds);
          this.memActiveLeases = state.activeLeases;
        }
        this.syncCachedState(state);
        return out.result;
      });
    }

    if (!this.dataSource.isInitialized) {
      this.markStorageUnavailable(new Error('TypeORM DataSource is not initialized'));
    }

    let hasDb = false;
    try {
      hasDb = await this.ensureSchema();
    } catch (schemaErr) {
      this.schemaReadyFor = null;
      this.markStorageUnavailable(schemaErr);
    }
    if (!hasDb) {
      this.markStorageUnavailable(new Error('Quota schema unavailable'));
    }

    const ds = this.dataSource;
    const isPostgres = ds.options.type === 'postgres';

    const executeTx = async (): Promise<T> => {
      const runner = ds.createQueryRunner();
      await runner.connect();
      try {
        if (isPostgres) {
          await runner.startTransaction();
          try {
            await runner.query(
              `INSERT INTO "voice_stt_usage_counters" ("scope", "usedSeconds", "activeLeasesJson", "totalSessionsStarted") VALUES ($1, 0, $2, 0) ON CONFLICT ("scope") DO NOTHING`,
              [SARVAM_STT_QUOTA_SCOPE, '{}'],
            );
            const rows = (await runner.query(
              `SELECT "scope", "usedSeconds", "activeLeasesJson", "totalSessionsStarted" FROM "voice_stt_usage_counters" WHERE "scope" = $1 FOR UPDATE`,
              [SARVAM_STT_QUOTA_SCOPE],
            )) as Array<Record<string, unknown>>;
            const row = rows?.[0] || {};
            const { leases, reaped } = this.parseLeasesJson(row.activeLeasesJson, nowMs);
            const state: MutableQuotaRow = {
              usedSeconds: Math.max(0, Number(row.usedSeconds) || 0),
              activeLeases: leases,
              totalSessionsStarted: Math.max(0, Number(row.totalSessionsStarted) || 0),
            };
            const out = fn(state);
            if (out.persist || reaped) {
              await runner.query(
                `UPDATE "voice_stt_usage_counters" SET "usedSeconds" = $1, "activeLeasesJson" = $2, "totalSessionsStarted" = $3, "updatedAt" = CURRENT_TIMESTAMP WHERE "scope" = $4`,
                [
                  Math.round(Math.max(0, state.usedSeconds) * 10000) / 10000,
                  JSON.stringify(state.activeLeases),
                  state.totalSessionsStarted,
                  SARVAM_STT_QUOTA_SCOPE,
                ],
              );
            }
            await runner.commitTransaction();
            this.blockedByStorageUnavailable = false;
            this.quotaHydratedFromDb = true;
            if (this.lastErrorCode === 'quota_storage_unavailable') {
              this.lastErrorCode = null;
              this.lastErrorMessage = null;
            }
            this.syncCachedState(state);
            return out.result;
          } catch (err) {
            await runner.rollbackTransaction().catch(() => undefined);
            throw err;
          }
        } else {
          // SQLite: acquire write lock immediately on tx begin, serialized inside process via sqliteMutex
          await runner.query('BEGIN IMMEDIATE');
          try {
            await runner.query(
              `INSERT OR IGNORE INTO "voice_stt_usage_counters" ("scope", "usedSeconds", "activeLeasesJson", "totalSessionsStarted") VALUES (?, 0, ?, 0)`,
              [SARVAM_STT_QUOTA_SCOPE, '{}'],
            );
            const rows = (await runner.query(
              `SELECT "scope", "usedSeconds", "activeLeasesJson", "totalSessionsStarted" FROM "voice_stt_usage_counters" WHERE "scope" = ?`,
              [SARVAM_STT_QUOTA_SCOPE],
            )) as Array<Record<string, unknown>>;
            const row = rows?.[0] || {};
            const { leases, reaped } = this.parseLeasesJson(row.activeLeasesJson, nowMs);
            const state: MutableQuotaRow = {
              usedSeconds: Math.max(0, Number(row.usedSeconds) || 0),
              activeLeases: leases,
              totalSessionsStarted: Math.max(0, Number(row.totalSessionsStarted) || 0),
            };
            const out = fn(state);
            if (out.persist || reaped) {
              await runner.query(
                `UPDATE "voice_stt_usage_counters" SET "usedSeconds" = ?, "activeLeasesJson" = ?, "totalSessionsStarted" = ?, "updatedAt" = CURRENT_TIMESTAMP WHERE "scope" = ?`,
                [
                  Math.round(Math.max(0, state.usedSeconds) * 10000) / 10000,
                  JSON.stringify(state.activeLeases),
                  state.totalSessionsStarted,
                  SARVAM_STT_QUOTA_SCOPE,
                ],
              );
            }
            await runner.query('COMMIT');
            this.blockedByStorageUnavailable = false;
            this.quotaHydratedFromDb = true;
            if (this.lastErrorCode === 'quota_storage_unavailable') {
              this.lastErrorCode = null;
              this.lastErrorMessage = null;
            }
            this.syncCachedState(state);
            return out.result;
          } catch (err) {
            await runner.query('ROLLBACK').catch(() => undefined);
            throw err;
          }
        }
      } finally {
        await runner.release().catch(() => undefined);
      }
    };

    try {
      return await (isPostgres ? executeTx() : withSqliteDataSourceMutex(ds, executeTx));
    } catch (dbErr) {
      this.markStorageUnavailable(dbErr);
    }
  }

  async hydrateUsageStateFromDb(): Promise<SarvamSttStatusSnapshot> {
    await this.runLockedQuotaUpdate((state) => ({
      result: state.usedSeconds,
      persist: false,
    }));
    return this.getStatusSnapshot();
  }

  /** Test hook only: resets circuit breakers and persisted/in-memory audio usage counters. */
  async resetUsageStateForTest(): Promise<void> {
    this.stateEpoch += 1;
    this.sessionUnflushedSeconds.clear();
    this.cachedPersistedUsedSeconds = 0;
    this.cachedReservedSeconds = 0;
    this.memUsedSeconds = 0;
    this.memActiveLeases = {};
    this.totalSessionsStarted = 0;
    this.blockedByAuthError = false;
    this.blockedByQuotaError = false;
    this.blockedByStorageUnavailable = false;
    this.quotaHydratedFromDb = !this.isPersistentQuotaRequired();
    this.lastErrorCode = null;
    this.lastErrorMessage = null;
    await this.flushPendingUsage();
    await this.runLockedQuotaUpdate((state) => {
      state.usedSeconds = 0;
      state.activeLeases = {};
      state.totalSessionsStarted = 0;
      return { result: true, persist: true };
    });
  }

  getConfiguredSttProvider(): VoiceSttProviderMode {
    const raw = String(process.env.VOICE_STT_PROVIDER || 'twilio_gather')
      .trim()
      .toLowerCase();
    return raw === 'sarvam_saaras' ? 'sarvam_saaras' : 'twilio_gather';
  }

  isSarvamSttEnabled(): boolean {
    return String(process.env.SARVAM_STT_ENABLED || 'false')
      .trim()
      .toLowerCase() === 'true';
  }

  getMaxAudioMinutes(): number {
    const raw = process.env.SARVAM_STT_MAX_AUDIO_MINUTES;
    if (raw === undefined || String(raw).trim() === '') {
      return DEFAULT_SARVAM_STT_MAX_AUDIO_MINUTES;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return 0;
    }
    return Math.round(parsed * 1000) / 1000;
  }

  private getApiKey(): string {
    return String(process.env.SARVAM_STT_API_KEY || '')
      .trim()
      .replace(/^["'`]|["'`]$/g, '')
      .trim();
  }

  private sumUnflushedSeconds(): number {
    let total = 0;
    for (const v of this.sessionUnflushedSeconds.values()) {
      if (Number.isFinite(v) && v > 0) total += v;
    }
    return total;
  }

  getEstimatedAudioSecondsUsed(): number {
    return Math.round((this.cachedPersistedUsedSeconds + this.sumUnflushedSeconds()) * 10000) / 10000;
  }

  getEstimatedAudioMinutesUsed(): number {
    return Math.round((this.getEstimatedAudioSecondsUsed() / 60) * 10000) / 10000;
  }

  getStatusSnapshot(): SarvamSttStatusSnapshot {
    const sttProvider = this.getConfiguredSttProvider();
    const sarvamSttEnabled = this.isSarvamSttEnabled();
    const sarvamSttConfigured = Boolean(this.getApiKey());
    const maxAudioMinutes = this.getMaxAudioMinutes();
    const maxSeconds = maxAudioMinutes * 60;
    const estimatedSecondsUsed = this.getEstimatedAudioSecondsUsed();
    const estimatedAudioMinutesUsed = this.getEstimatedAudioMinutesUsed();
    const reservedAudioMinutes = Math.round((this.cachedReservedSeconds / 60) * 10000) / 10000;
    const persistenceMode = this.getUsagePersistenceMode();
    const storageUnavailable =
      persistenceMode === 'unavailable' ||
      this.blockedByStorageUnavailable ||
      (this.isPersistentQuotaRequired() && !this.quotaHydratedFromDb);
    const limitReached =
      this.blockedByQuotaError ||
      maxAudioMinutes <= 0 ||
      estimatedSecondsUsed >= maxSeconds;

    let blockedReason: string | null = null;
    if (sttProvider !== 'sarvam_saaras') {
      blockedReason = 'legacy_twilio_gather_selected';
    } else if (!sarvamSttEnabled) {
      blockedReason = 'sarvam_stt_disabled';
    } else if (!sarvamSttConfigured) {
      blockedReason = 'missing_sarvam_stt_api_key';
    } else if (storageUnavailable) {
      blockedReason = 'quota_storage_unavailable';
    } else if (this.blockedByAuthError) {
      blockedReason = 'sarvam_auth_failed';
    } else if (limitReached) {
      blockedReason = 'quota_or_minute_limit_reached';
    }

    return {
      sttProvider,
      sarvamSttEnabled,
      sarvamSttConfigured,
      activeForCalls: blockedReason === null,
      model: SARVAM_STT_MODEL,
      estimatedAudioMinutesUsed,
      reservedAudioMinutes,
      usagePersistenceMode: persistenceMode,
      maxAudioMinutes,
      limitReached: sarvamSttEnabled && sttProvider === 'sarvam_saaras' ? limitReached : false,
      blockedReason,
      lastErrorCode: this.lastErrorCode,
      lastErrorMessage: this.lastErrorMessage,
      activeSessionsCount: this.activeSessions.size,
      totalSessionsStarted: this.totalSessionsStarted,
      usageDisclaimer: SARVAM_STT_USAGE_DISCLAIMER,
    };
  }

  canOpenSession(): { allowed: boolean; reason?: string; status: SarvamSttStatusSnapshot } {
    const status = this.getStatusSnapshot();
    const maxSeconds = this.getMaxAudioMinutes() * 60;
    const totalCommitted = this.cachedPersistedUsedSeconds + this.cachedReservedSeconds + this.sumUnflushedSeconds();
    if (status.activeForCalls && totalCommitted >= maxSeconds) {
      return {
        allowed: false,
        reason: 'quota_or_minute_limit_reached',
        status: { ...status, activeForCalls: false, limitReached: true, blockedReason: 'quota_or_minute_limit_reached' },
      };
    }
    if (!status.activeForCalls) {
      return { allowed: false, reason: status.blockedReason || 'stt_unavailable', status };
    }
    return { allowed: true, status };
  }

  async canOpenSessionAsync(): Promise<{ allowed: boolean; reason?: string; status: SarvamSttStatusSnapshot }> {
    const sttProvider = this.getConfiguredSttProvider();
    const enabled = this.isSarvamSttEnabled();
    const hasKey = Boolean(this.getApiKey());
    if (sttProvider !== 'sarvam_saaras' || !enabled || !hasKey) {
      return this.canOpenSession();
    }
    if (this.isPersistentQuotaRequired()) {
      try {
        await this.hydrateUsageStateFromDb();
      } catch {
        const status = this.getStatusSnapshot();
        return {
          allowed: false,
          reason: status.blockedReason || 'quota_storage_unavailable',
          status,
        };
      }
    }
    return this.canOpenSession();
  }

  /**
   * Atomically reserves audio budget for a session/call inside the TypeORM DB lock
   * (`SELECT ... FOR UPDATE` on Postgres, mutex + `BEGIN IMMEDIATE` on SQLite).
   * Prevents concurrent calls from exceeding `SARVAM_STT_MAX_AUDIO_MINUTES`.
   */
  async reserveAudioBudget(
    leaseId: string,
    requestedSeconds: number = DEFAULT_LEASE_SLICE_SECONDS,
    options: { strictExact?: boolean; minRequiredSeconds?: number; incrementSessionCount?: boolean } = {},
  ): Promise<ReserveAudioBudgetResult> {
    const sttProvider = this.getConfiguredSttProvider();
    const enabled = this.isSarvamSttEnabled();
    const configured = Boolean(this.getApiKey());
    if (
      sttProvider !== 'sarvam_saaras' ||
      !enabled ||
      !configured ||
      this.blockedByAuthError ||
      this.blockedByQuotaError
    ) {
      const staticCheck = this.canOpenSession();
      return {
        allowed: false,
        grantedSeconds: 0,
        usedSeconds: this.cachedPersistedUsedSeconds,
        reservedSeconds: this.cachedReservedSeconds,
        remainingSeconds: 0,
        reason: staticCheck.reason || 'stt_unavailable',
        status: staticCheck.status,
      };
    }

    const maxSeconds = Math.max(0, this.getMaxAudioMinutes() * 60);
    const reqSec = Math.max(0, Number(requestedSeconds) || 0);
    const minReq = options.strictExact ? reqSec : Math.max(0.05, Number(options.minRequiredSeconds) || 0.05);

    const outcome = await this.runLockedQuotaUpdate<Omit<ReserveAudioBudgetResult, 'status'>>((state) => {
      const otherReserved = this.sumReservedLeases(state.activeLeases, leaseId);
      const remaining = Math.max(0, maxSeconds - state.usedSeconds - otherReserved);

      if (remaining <= 0 || remaining < minReq || reqSec <= 0) {
        return {
          persist: false,
          result: {
            allowed: false,
            grantedSeconds: 0,
            usedSeconds: state.usedSeconds,
            reservedSeconds: this.sumReservedLeases(state.activeLeases),
            remainingSeconds: remaining,
            reason: 'quota_or_minute_limit_reached',
          },
        };
      }

      const grant = options.strictExact ? reqSec : Math.min(reqSec, remaining);
      state.activeLeases[leaseId] = {
        reservedSeconds: Math.round(grant * 10000) / 10000,
        expiresAtMs: Date.now() + DEFAULT_LEASE_TTL_MS,
      };
      if (options.incrementSessionCount) {
        state.totalSessionsStarted += 1;
      }

      const newReserved = this.sumReservedLeases(state.activeLeases);
      const newRemaining = Math.max(0, maxSeconds - state.usedSeconds - newReserved);
      return {
        persist: true,
        result: {
          allowed: true,
          grantedSeconds: grant,
          usedSeconds: state.usedSeconds,
          reservedSeconds: newReserved,
          remainingSeconds: newRemaining,
        },
      };
    });

    return {
      ...outcome,
      status: this.getStatusSnapshot(),
    };
  }

  /**
   * Atomically persists consumed audio seconds and either refreshes or releases the caller's lease.
   */
  async commitAudioUsage(
    leaseId: string,
    consumedDeltaSeconds: number,
    options: { renewSliceSeconds?: number; releaseLease?: boolean } = {},
  ): Promise<{ grantedSeconds: number; usedSeconds: number; remainingSeconds: number }> {
    const maxSeconds = Math.max(0, this.getMaxAudioMinutes() * 60);
    const delta = Math.max(0, Number(consumedDeltaSeconds) || 0);
    return this.runLockedQuotaUpdate((state) => {
      const otherReserved = this.sumReservedLeases(state.activeLeases, leaseId);
      const maxAllowedUsed = Math.max(state.usedSeconds, maxSeconds - otherReserved);
      state.usedSeconds = Math.min(maxAllowedUsed, Math.round((state.usedSeconds + delta) * 10000) / 10000);

      const remainingAfter = Math.max(0, maxSeconds - state.usedSeconds - otherReserved);
      let nextLease = 0;
      if (options.releaseLease || remainingAfter <= 0) {
        delete state.activeLeases[leaseId];
      } else {
        const target = Math.max(0, Number(options.renewSliceSeconds) || DEFAULT_LEASE_SLICE_SECONDS);
        nextLease = Math.min(target, remainingAfter);
        if (nextLease > 0) {
          state.activeLeases[leaseId] = {
            reservedSeconds: Math.round(nextLease * 10000) / 10000,
            expiresAtMs: Date.now() + DEFAULT_LEASE_TTL_MS,
          };
        } else {
          delete state.activeLeases[leaseId];
        }
      }

      return {
        persist: delta > 0 || options.releaseLease === true || nextLease >= 0,
        result: {
          grantedSeconds: nextLease,
          usedSeconds: state.usedSeconds,
          remainingSeconds: Math.max(0, maxSeconds - state.usedSeconds - this.sumReservedLeases(state.activeLeases)),
        },
      };
    });
  }

  async releaseAudioLease(leaseId: string): Promise<void> {
    await this.runLockedQuotaUpdate((state) => {
      if (!(leaseId in state.activeLeases)) {
        return { persist: false, result: undefined };
      }
      delete state.activeLeases[leaseId];
      return { persist: true, result: undefined };
    });
  }

  buildRealtimeWsUrl(options: SarvamSttSessionOptions): string {
    const url = new URL(SARVAM_REALTIME_STT_WS_URL);
    const languageCode = mapCallLanguageToSarvamBcp47(options.language, 'auto');
    const encoding = options.encoding || 'linear16';
    const sampleRate = options.sampleRate || 16000;
    const mode = options.mode || 'codemix';

    url.searchParams.set('model', SARVAM_STT_MODEL);
    url.searchParams.set('language_code', languageCode);
    url.searchParams.set('mode', mode);
    url.searchParams.set('endpointing', 'vad');
    url.searchParams.set('stream_type', 'fast');
    url.searchParams.set('encoding', encoding);
    url.searchParams.set('sample_rate', String(sampleRate));
    url.searchParams.set('silence_duration_ms', String(options.silenceDurationMs ?? 500));
    url.searchParams.set('min_speech_duration_ms', String(options.minSpeechDurationMs ?? 180));
    url.searchParams.set('threshold', String(options.threshold ?? 0.55));

    const cleanKeyterms = (options.keyterms || JAINAM_TRAVEL_KEYTERMS)
      .map((t) => String(t || '').trim().slice(0, 64))
      .filter(Boolean)
      .slice(0, 50);
    if (cleanKeyterms.length > 0) {
      url.searchParams.set('keyterms', JSON.stringify(cleanKeyterms));
    }
    return url.toString();
  }

  async openSession(options: SarvamSttSessionOptions): Promise<SarvamSttSession> {
    const gate = await this.canOpenSessionAsync();
    if (!gate.allowed) {
      throw new Error(`Sarvam STT unavailable (${gate.reason || 'quota_storage_unavailable'})`);
    }

    const apiKey = this.getApiKey();
    const wsUrl = this.buildRealtimeWsUrl(options);
    const languageCode = mapCallLanguageToSarvamBcp47(options.language, 'auto');
    const sampleRate = options.sampleRate || 16000;
    const encoding = options.encoding || 'linear16';
    const callbacks = options.callbacks || {};
    const sessionEpoch = this.stateEpoch;
    const sessionId = `sarvam-stt-${options.callId}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;

    let reservation: ReserveAudioBudgetResult;
    try {
      reservation = await this.reserveAudioBudget(sessionId, DEFAULT_LEASE_SLICE_SECONDS, {
        minRequiredSeconds: 0.05,
        incrementSessionCount: true,
      });
    } catch {
      throw new Error('Sarvam STT unavailable (quota_storage_unavailable)');
    }
    if (!reservation.allowed) {
      const reason = reservation.reason || 'quota_or_minute_limit_reached';
      if (reason === 'quota_or_minute_limit_reached') {
        this.lastErrorCode = 'quota_or_minute_limit_reached';
        this.lastErrorMessage = `Configured Sarvam STT limit of ${this.getMaxAudioMinutes()} audio minutes reached.`;
      }
      throw new Error(`Sarvam STT unavailable (${reason})`);
    }

    let ws: SarvamSttWebSocketLike;
    try {
      ws = this.wsFactory(wsUrl, {
        headers: {
          'Api-Subscription-Key': apiKey,
        },
        handshakeTimeout: 5000,
      });
    } catch (factoryErr) {
      void this.trackPersistOp(this.releaseAudioLease(sessionId));
      throw factoryErr;
    }

    let providerRequestId: string | undefined;
    let closed = false;
    let openSettled = false;
    let speechEndMono: number | null = null;
    let firstAudioSentMono: number | null = null;
    let lastAudioSentMono: number | null = null;
    let currentPartials: SarvamPartialTranscriptEvent[] = [];
    let sessionEstimatedSeconds = 0;
    let sessionDbLeaseReserved = reservation.grantedSeconds;
    let sessionUnflushed = 0;
    let sessionSyncChain: Promise<void> = Promise.resolve();
    let flushInFlight = false;

    const enqueueSessionPersist = (releaseLease: boolean) => {
      const op = sessionSyncChain
        .then(async () => {
          if (this.stateEpoch !== sessionEpoch) {
            sessionUnflushed = 0;
            this.sessionUnflushedSeconds.delete(sessionId);
            return;
          }
          const delta = sessionUnflushed;
          sessionUnflushed = 0;
          this.sessionUnflushedSeconds.set(sessionId, 0);
          try {
            const committed = await this.commitAudioUsage(sessionId, delta, {
              renewSliceSeconds: DEFAULT_LEASE_SLICE_SECONDS,
              releaseLease,
            });
            sessionDbLeaseReserved = releaseLease ? 0 : committed.grantedSeconds;
          } catch (err) {
            if (this.stateEpoch === sessionEpoch) {
              sessionUnflushed += delta;
              this.sessionUnflushedSeconds.set(sessionId, sessionUnflushed);
            }
            this.logger.warn(`Failed persisting Sarvam STT audio usage: ${(err as Error).message}`);
          } finally {
            flushInFlight = false;
            if (releaseLease) {
              this.sessionUnflushedSeconds.delete(sessionId);
            }
          }
        });
      sessionSyncChain = op;
      void this.trackPersistOp(op);
    };

    const recordAuthOrQuotaFailure = (errInfo: SarvamSttErrorInfo) => {
      const lowerCode = String(errInfo.code || '').toLowerCase();
      const lowerMsg = errInfo.message.toLowerCase();
      const isAuth =
        errInfo.statusCode === 401 ||
        errInfo.statusCode === 403 ||
        lowerCode.includes('invalid_subscription_key') ||
        lowerCode.includes('unauthorized') ||
        lowerMsg.includes('unauthorized') ||
        lowerMsg.includes('invalid subscription key') ||
        lowerMsg.includes('authentication');
      const isQuota =
        errInfo.statusCode === 402 ||
        lowerCode.includes('insufficient_quota') ||
        lowerCode.includes('quota') ||
        lowerCode.includes('billing') ||
        lowerMsg.includes('quota') ||
        lowerMsg.includes('credit') ||
        lowerMsg.includes('insufficient balance');

      if (isAuth) this.blockedByAuthError = true;
      if (isQuota) this.blockedByQuotaError = true;
      this.lastErrorCode = errInfo.code || (errInfo.statusCode ? `http_${errInfo.statusCode}` : 'sarvam_stt_error');
      this.lastErrorMessage = redactSarvamSecrets(errInfo.message, [apiKey]).slice(0, 240);
    };

    const session: SarvamSttSession = {
      sessionId,
      callId: options.callId,
      languageCode,
      sampleRate,
      encoding,
      getProviderRequestId: () => providerRequestId,
      isOpen: () => !closed && ws.readyState === 1,
      sendAudioChunk: (audioBuf: Buffer) => {
        if (closed || ws.readyState !== 1 || !audioBuf || audioBuf.length === 0) {
          return false;
        }
        const bytesPerSecond = encoding === 'mulaw' ? sampleRate : sampleRate * 2;
        const chunkSec = audioBuf.length / bytesPerSecond;
        const maxSeconds = this.getMaxAudioMinutes() * 60;
        const otherDbReserved = Math.max(0, this.cachedReservedSeconds - sessionDbLeaseReserved);
        const projectedTotal =
          this.cachedPersistedUsedSeconds + otherDbReserved + sessionUnflushed + chunkSec;

        if (this.blockedByQuotaError || maxSeconds <= 0 || projectedTotal > maxSeconds) {
          this.blockedByQuotaError = true;
          this.lastErrorCode = 'quota_or_minute_limit_reached';
          this.lastErrorMessage = `Configured Sarvam STT limit of ${this.getMaxAudioMinutes()} audio minutes reached.`;
          callbacks.onError?.({
            code: 'quota_or_minute_limit_reached',
            message: this.lastErrorMessage,
            isFatal: true,
            isAuthOrQuota: true,
          });
          session.close();
          return false;
        }

        const nowAudioMono = performance.now();
        if (firstAudioSentMono === null) firstAudioSentMono = nowAudioMono;
        lastAudioSentMono = nowAudioMono;
        sessionUnflushed += chunkSec;
        sessionEstimatedSeconds += chunkSec;
        this.sessionUnflushedSeconds.set(sessionId, sessionUnflushed);

        if (!flushInFlight && sessionUnflushed >= FLUSH_INTERVAL_SECONDS) {
          flushInFlight = true;
          enqueueSessionPersist(false);
        }

        ws.send(
          JSON.stringify({
            event: 'audio_input',
            audio: audioBuf.toString('base64'),
          }),
        );
        return true;
      },
      updateLanguage: (nextLang: SarvamSttLanguageCode) => {
        if (closed || ws.readyState !== 1) return;
        ws.send(
          JSON.stringify({
            event: 'config.update',
            language_code: nextLang,
          }),
        );
      },
      flush: () => {
        if (closed || ws.readyState !== 1) return;
        ws.send(JSON.stringify({ event: 'flush' }));
      },
      close: () => {
        if (closed) return;
        closed = true;
        this.activeSessions.delete(session);
        enqueueSessionPersist(true);
        try {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ event: 'end' }));
          }
          if (ws.readyState === 0 || ws.readyState === 1) {
            ws.close(1000, 'Call ended');
          }
        } catch {
          // ignore close teardown race
        }
      },
    };

    this.activeSessions.add(session);

    await new Promise<void>((resolve, reject) => {
      const connectTimer = setTimeout(() => {
        if (openSettled) return;
        openSettled = true;
        this.lastErrorCode = 'sarvam_connect_timeout';
        this.lastErrorMessage = 'Timed out connecting to Sarvam Saaras V4 Realtime WebSocket.';
        session.close();
        reject(new Error(this.lastErrorMessage));
      }, 5000);
      connectTimer.unref?.();

      ws.on('open', () => {
        if (openSettled) return;
        openSettled = true;
        clearTimeout(connectTimer);
        resolve();
      });

      ws.on('message', (raw: WebSocket.RawData) => {
        try {
          const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
          const msg = JSON.parse(text) as Record<string, any>;
          const eventType = String(msg.event || msg.type || '').toLowerCase();

          if (eventType === 'session.begin') {
            if (typeof msg.request_id === 'string') providerRequestId = msg.request_id;
            callbacks.onReady?.({ providerRequestId });
            return;
          }

          if (
            eventType === 'speech_start' ||
            (eventType === 'vad' && String(msg.signal_type || msg.state || '').toLowerCase() === 'speech_start') ||
            (eventType === 'events' && String(msg.data?.signal_type || '').toUpperCase() === 'START_SPEECH')
          ) {
            callbacks.onSpeechStart?.();
            return;
          }

          if (
            eventType === 'speech_end' ||
            (eventType === 'vad' && String(msg.signal_type || msg.state || '').toLowerCase() === 'speech_end') ||
            (eventType === 'events' && String(msg.data?.signal_type || '').toUpperCase() === 'END_SPEECH')
          ) {
            speechEndMono = performance.now();
            callbacks.onSpeechEnd?.();
            return;
          }

          if (eventType === 'transcript.partial') {
            const partialText = String(msg.transcript ?? msg.text ?? '').trim();
            if (!partialText) return;
            const partial: SarvamPartialTranscriptEvent = {
              text: partialText,
              utteranceIdx: msg.utterance_idx,
              languageCode: typeof msg.language_code === 'string' ? msg.language_code : undefined,
              receivedAt: new Date().toISOString(),
            };
            currentPartials = [...currentPartials.slice(-19), partial];
            callbacks.onPartialTranscript?.(partial);
            return;
          }

          if (eventType === 'transcript.final' || (eventType === 'data' && typeof msg.data?.transcript === 'string')) {
            const payload = eventType === 'data' ? (msg.data as Record<string, any>) : msg;
            const finalText = String(payload.transcript ?? payload.text ?? '').trim();
            if (!finalText) {
              if (payload.utterance_idx !== undefined && payload.utterance_idx !== null) {
                currentPartials = currentPartials.filter((p) => p.utteranceIdx !== payload.utterance_idx);
              }
              speechEndMono = null;
              return;
            }
            const refMono = speechEndMono ?? lastAudioSentMono ?? firstAudioSentMono ?? performance.now();
            const processingLatencyMs = Math.max(0, Math.round((performance.now() - refMono) * 100) / 100);
            const rawConf = payload.confidence;
            const confidence =
              typeof rawConf === 'number' && Number.isFinite(rawConf)
                ? Math.min(1, Math.max(0, rawConf))
                : null;
            const rawLangConf = payload.language_confidence ?? payload.language_probability;
            const languageConfidence =
              typeof rawLangConf === 'number' && Number.isFinite(rawLangConf)
                ? Math.min(1, Math.max(0, rawLangConf))
                : null;

            const hasIdx = payload.utterance_idx !== undefined && payload.utterance_idx !== null;
            const partialsSnapshot = hasIdx
              ? currentPartials.filter((p) => p.utteranceIdx === undefined || p.utteranceIdx === payload.utterance_idx)
              : [...currentPartials];
            currentPartials = hasIdx
              ? currentPartials.filter((p) => p.utteranceIdx !== undefined && p.utteranceIdx !== payload.utterance_idx)
              : [];
            speechEndMono = null;
            firstAudioSentMono = null;
            lastAudioSentMono = null;

            callbacks.onFinalTranscript?.({
              text: finalText,
              languageCode: typeof payload.language_code === 'string' ? payload.language_code : undefined,
              languageConfidence,
              confidence,
              providerRequestId: typeof payload.request_id === 'string' ? payload.request_id : providerRequestId,
              utteranceIdx: payload.utterance_idx,
              processingLatencyMs,
              partials: partialsSnapshot,
              receivedAt: new Date().toISOString(),
            });
            return;
          }

          if (eventType === 'session.end') {
            const billedSeconds = Number(msg.audio_duration_s);
            if (Number.isFinite(billedSeconds) && billedSeconds > sessionEstimatedSeconds) {
              const delta = billedSeconds - sessionEstimatedSeconds;
              sessionEstimatedSeconds = billedSeconds;
              sessionUnflushed += delta;
              this.sessionUnflushedSeconds.set(sessionId, sessionUnflushed);
              enqueueSessionPersist(false);
            }
            callbacks.onSessionEnd?.({
              audioDurationSeconds: Number.isFinite(billedSeconds) ? billedSeconds : undefined,
            });
            return;
          }

          if (eventType === 'error') {
            const statusCode = Number(msg.status_code);
            const safeMsg = redactSarvamSecrets(String(msg.message || msg.error || 'Sarvam STT error'), [apiKey]);
            const code = typeof msg.code === 'string' ? msg.code : undefined;
            const isFatal = msg.is_fatal !== false;
            const lowerCode = String(code || '').toLowerCase();
            const lowerMsg = safeMsg.toLowerCase();
            const isAuthOrQuota =
              statusCode === 401 ||
              statusCode === 402 ||
              statusCode === 403 ||
              lowerCode.includes('invalid_subscription_key') ||
              lowerCode.includes('insufficient_quota') ||
              lowerMsg.includes('quota') ||
              lowerMsg.includes('unauthorized');

            const errInfo: SarvamSttErrorInfo = {
              code,
              message: safeMsg,
              statusCode: Number.isFinite(statusCode) ? statusCode : undefined,
              isFatal,
              isAuthOrQuota,
            };
            recordAuthOrQuotaFailure(errInfo);
            this.logger.warn(
              `Sarvam STT error callId=${options.callId} code=${this.lastErrorCode} fatal=${isFatal}: ${safeMsg}`,
            );
            callbacks.onError?.(errInfo);
            if (!openSettled) {
              openSettled = true;
              clearTimeout(connectTimer);
              session.close();
              reject(new Error(safeMsg));
            } else if (isFatal || isAuthOrQuota) {
              session.close();
            }
          }
        } catch (parseErr) {
          this.logger.warn(`Failed parsing Sarvam STT message: ${(parseErr as Error).message}`);
        }
      });

      ws.on('error', (err: Error) => {
        const safeMessage = redactSarvamSecrets(err.message || 'Sarvam WebSocket error', [apiKey]);
        const statusMatch = safeMessage.match(/\b(401|402|403)\b/);
        const statusCode = statusMatch ? Number(statusMatch[1]) : undefined;
        const errInfo: SarvamSttErrorInfo = {
          code: statusCode ? `http_${statusCode}` : 'ws_error',
          message: safeMessage,
          statusCode,
          isFatal: true,
          isAuthOrQuota: statusCode === 401 || statusCode === 402 || statusCode === 403,
        };
        recordAuthOrQuotaFailure(errInfo);
        this.logger.warn(`Sarvam STT WebSocket error callId=${options.callId}: ${safeMessage}`);
        if (!openSettled) {
          openSettled = true;
          clearTimeout(connectTimer);
          session.close();
          reject(new Error(safeMessage));
        } else {
          callbacks.onError?.(errInfo);
          session.close();
        }
      });

      ws.on('close', (code: number, reason: Buffer) => {
        const reasonStr = redactSarvamSecrets(reason ? reason.toString('utf8') : '', [apiKey]);
        if (!closed) {
          closed = true;
          this.activeSessions.delete(session);
          enqueueSessionPersist(true);
        }
        if (!openSettled) {
          openSettled = true;
          clearTimeout(connectTimer);
          reject(new Error(`Sarvam STT closed before opening (${code}${reasonStr ? `: ${reasonStr}` : ''})`));
          return;
        }
        callbacks.onClose?.({ code, reason: reasonStr || undefined });
      });
    });

    return session;
  }

  async onModuleDestroy(): Promise<void> {
    for (const s of Array.from(this.activeSessions)) {
      s.close();
    }
    await this.flushPendingUsage();
  }
}
