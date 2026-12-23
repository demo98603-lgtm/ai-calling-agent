import { Injectable, OnModuleDestroy } from '@nestjs/common';
import type * as http from 'http';
import type * as net from 'net';
import { performance } from 'perf_hooks';
import WebSocket, { WebSocketServer } from 'ws';
import { createLogger } from '../../../common/services/logger.service';
import { convertAudioToTwilioMulaw8k, chunkMulawFrames, mulaw8kToPcm16k, type UpsampleState } from '../audio/audio-transcoder';
import {
  buildSarvamTtsRequestBody,
  DEFAULT_SARVAM_MODEL,
  DEFAULT_SARVAM_V3_SPEAKER,
  redactSarvamSecrets,
  resolveSarvamModel,
  resolveSarvamSpeakerForModel,
  type SarvamTtsModel,
  type SupportedSarvamLanguageCode,
} from '../sarvam-tts.config';
import { TwilioVoiceProvider } from '../providers/twilio.provider';
import {
  SarvamSttService,
  type SarvamFinalTranscriptEvent,
  type SarvamSttSession,
} from './sarvam-stt.service';
import { VoiceCallingService } from './voice-calling.service';

export const TWILIO_MEDIA_STREAM_PATH = '/api/voice/streams/twilio';
export const SPEECH_RMS_THRESHOLD = 0.016;
export const BARGE_IN_RMS_THRESHOLD = 0.05;
export const SILENCE_HANGOVER_MS = 500;
export const ECHO_TAIL_GUARD_MS = 300;

export function computePcm16Rms(pcm16: Buffer): number {
  const sampleCount = Math.floor(pcm16.length / 2);
  if (sampleCount <= 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = pcm16.readInt16LE(i * 2) / 32768;
    sumSq += sample * sample;
  }
  return Math.sqrt(sumSq / sampleCount);
}

export interface TwilioStreamWebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', listener: (data: WebSocket.RawData) => void): unknown;
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

interface ActivePlaybackState {
  turnId: string;
  cancelled: boolean;
}

interface MediaStreamSession {
  callId: string;
  callSid: string;
  streamSid: string;
  ws: TwilioStreamWebSocketLike;
  sttSession: SarvamSttSession | null;
  settings: any | null;
  upsampleState: UpsampleState;
  closed: boolean;
  turnCount: number;
  bargeInCount: number;
  activePlayback: ActivePlaybackState | null;
  pendingMarkName: string | null;
  playbackTailUntilMono: number;
  speechGateOpenUntilMono: number;
  turnChain: Promise<void>;
  lastFinalizedKey: string;
  lastFinalizedAtMs: number;
  seenSeqNumbers: Set<string>;
  lastAudioRxDurationMs: number;
  lastAudioConvertDurationMs: number;
  lastAudioActivityMono: number | null;
}

@Injectable()
export class TwilioMediaStreamBridge implements OnModuleDestroy {
  private readonly logger = createLogger('TwilioMediaStreamBridge');
  private wss: WebSocketServer | null = null;
  private readonly sessionsByStreamSid = new Map<string, MediaStreamSession>();
  private readonly sessionsByCallId = new Map<string, MediaStreamSession>();
  private readonly inFlightStreamSids = new Set<string>();
  private readonly ttsAudioCache = new Map<string, Buffer>();
  private frameIntervalMs = process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID ? 0 : 18;

  constructor(
    private readonly voiceService: VoiceCallingService,
    private readonly sarvamStt: SarvamSttService,
    private readonly twilioProvider: TwilioVoiceProvider,
  ) {
    this.voiceService.registerStreamTerminationHook?.((callId) => {
      this.terminateSessionByCallId(callId, 'call_terminated');
    });
  }

  /** Test hook only: adjust inter-frame pacing during mocked tests. */
  setFrameIntervalForTest(ms: number): void {
    this.frameIntervalMs = Math.max(0, ms);
  }

  getActiveSessionCount(): number {
    return this.sessionsByStreamSid.size;
  }

  hasActiveSessionForCall(callId: string): boolean {
    return this.sessionsByCallId.has(callId);
  }

  resolveExternalWssUrls(req: http.IncomingMessage, reqUrl: URL): string[] {
    const publicBase = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    if (publicBase) {
      try {
        const pub = new URL(publicBase);
        const wsProto = pub.protocol === 'http:' ? 'ws:' : 'wss:';
        const candidates = [`${wsProto}//${pub.host}${reqUrl.pathname}${reqUrl.search}`];
        if (pub.pathname && pub.pathname !== '/') {
          candidates.push(`${wsProto}//${pub.host}${pub.pathname.replace(/\/+$/, '')}${reqUrl.pathname}${reqUrl.search}`);
        }
        return Array.from(new Set(candidates));
      } catch {
        // fallback below if PUBLIC_BASE_URL is malformed
      }
    }

    const rawProto = req.headers['x-forwarded-proto'];
    const protoFirst = (Array.isArray(rawProto) ? rawProto[0] : rawProto || '').split(',')[0]?.trim().toLowerCase();
    const wsProto = protoFirst === 'http' || protoFirst === 'ws' ? 'ws:' : 'wss:';
    const rawFwdHost = req.headers['x-forwarded-host'];
    const fwdHost = (Array.isArray(rawFwdHost) ? rawFwdHost[0] : rawFwdHost || '').split(',')[0]?.trim();
    const host = fwdHost || req.headers.host || 'localhost';
    return [`${wsProto}//${host}${reqUrl.pathname}${reqUrl.search}`];
  }

  attachToHttpServer(httpServer: http.Server): void {
    if (this.wss) return;
    const wss = new WebSocketServer({ noServer: true });
    this.wss = wss;

    httpServer.on('upgrade', (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
      try {
        const host = req.headers.host || 'localhost';
        const reqUrl = new URL(req.url || '/', `http://${host}`);
        if (reqUrl.pathname !== TWILIO_MEDIA_STREAM_PATH) {
          return;
        }

        const externalWssUrls = this.resolveExternalWssUrls(req, reqUrl);
        const sigOk = this.twilioProvider.verifyWebSocketSignature(req.headers, externalWssUrls);

        if (!sigOk) {
          this.logger.warn(`Rejected unauthenticated Twilio Media Stream upgrade on ${reqUrl.pathname}`);
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
          void this.handleStreamConnection(ws, req);
        });
      } catch (err) {
        this.logger.warn(`Twilio Media Stream upgrade error: ${(err as Error).message}`);
        socket.destroy();
      }
    });

    this.logger.log(`Twilio Media Streams WebSocket endpoint mounted at ${TWILIO_MEDIA_STREAM_PATH}`);
  }

  async handleStreamConnection(ws: TwilioStreamWebSocketLike, _req?: http.IncomingMessage): Promise<void> {
    let session: MediaStreamSession | null = null;
    let greetingSent = false;
    let startReceived = false;
    let wsClosedBeforeStart = false;

    const cleanupSession = (reason: string) => {
      if (!session || session.closed) return;
      session.closed = true;
      if (session.activePlayback) {
        session.activePlayback.cancelled = true;
        session.activePlayback = null;
      }
      try {
        session.sttSession?.close();
      } catch {
        // ignore close failure
      }
      this.sessionsByStreamSid.delete(session.streamSid);
      if (this.sessionsByCallId.get(session.callId) === session) {
        this.sessionsByCallId.delete(session.callId);
      }
      this.logger.log(`Closed Twilio Media Stream callId=${session.callId} streamSid=${session.streamSid} (${reason})`);
    };

    ws.on('message', (raw: WebSocket.RawData) => {
      let msg: Record<string, any>;
      try {
        const str = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
        msg = JSON.parse(str) as Record<string, any>;
      } catch {
        return;
      }

      const event = String(msg.event || '').toLowerCase();

      if (event === 'connected') {
        return;
      }

      if (event === 'start') {
        if (session || startReceived) {
          ws.close(1008, 'Duplicate start event');
          return;
        }
        startReceived = true;

        const start = (msg.start || {}) as Record<string, any>;
        const streamSid = String(start.streamSid || msg.streamSid || '').trim();
        const callSid = String(start.callSid || '').trim();
        const customParams = (start.customParameters || {}) as Record<string, string | undefined>;
        const paramCallId = customParams.callId ? String(customParams.callId).trim() : undefined;
        const streamToken = customParams.streamToken ? String(customParams.streamToken).trim() : undefined;

        if (!streamSid || !callSid) {
          ws.close(1008, 'Missing streamSid or callSid');
          return;
        }
        if (this.sessionsByStreamSid.has(streamSid) || this.inFlightStreamSids.has(streamSid)) {
          ws.close(1008, 'Duplicate streamSid');
          return;
        }

        const requireToken = Boolean(streamToken || process.env.TWILIO_AUTH_TOKEN || process.env.NODE_ENV === 'production');
        const usePersistentNonce =
          typeof this.twilioProvider.usesPersistentNonceStore === 'function'
            ? this.twilioProvider.usesPersistentNonceStore()
            : process.env.NODE_ENV === 'production';

        if (requireToken) {
          if (!streamToken || !paramCallId) {
            ws.close(1008, 'Missing streamToken or callId');
            return;
          }
          if (!usePersistentNonce) {
            const check = this.twilioProvider.consumeStreamToken(streamToken, paramCallId, callSid);
            if (!check.valid) {
              this.logger.warn(`Rejected Twilio stream start (${check.reason || 'invalid_token'}) callSid=${callSid}`);
              ws.close(1008, check.reason === 'stream_token_replayed' ? 'Replayed streamToken' : 'Invalid streamToken');
              return;
            }
          } else {
            const preVerify = this.twilioProvider.verifyStreamToken(streamToken, paramCallId, callSid);
            if (!preVerify.valid) {
              this.logger.warn(`Rejected Twilio stream start (${preVerify.reason || 'invalid_token'}) callSid=${callSid}`);
              ws.close(1008, 'Invalid streamToken');
              return;
            }
          }
        }

        this.inFlightStreamSids.add(streamSid);
        void (async () => {
          try {
            if (wsClosedBeforeStart || ws.readyState !== 1) return;

            if (requireToken && usePersistentNonce) {
              const check = await this.twilioProvider.consumeStreamTokenAsync(streamToken, paramCallId, callSid);
              if (!check.valid) {
                this.logger.warn(`Rejected Twilio stream start (${check.reason || 'invalid_token'}) callSid=${callSid}`);
                ws.close(
                  1008,
                  check.reason === 'stream_token_replayed'
                    ? 'Replayed streamToken'
                    : check.reason === 'nonce_storage_unavailable'
                      ? 'Stream auth unavailable'
                      : 'Invalid streamToken',
                );
                return;
              }
              if (wsClosedBeforeStart || ws.readyState !== 1) return;
            }

            let call =
              (paramCallId ? await this.voiceService.findCallById?.(paramCallId).catch(() => null) : null) ||
              (await this.voiceService.findCallByProviderCallId?.(callSid).catch(() => null));

            if (wsClosedBeforeStart || ws.readyState !== 1) return;

            if (!call) {
              call = await this.voiceService.handleInboundCall({
                provider: 'twilio',
                providerCallId: callSid,
                fromPhone: String(customParams.from || 'unknown'),
              });
            }

            if (paramCallId && call.id !== paramCallId) {
              ws.close(1008, 'Call binding mismatch');
              return;
            }
            if (call.providerCallId && call.providerCallId !== callSid) {
              ws.close(1008, 'CallSid binding mismatch');
              return;
            }
            if (['completed', 'missed', 'failed', 'transferred', 'no_answer', 'busy'].includes(call.status)) {
              ws.close(1008, 'Call already ended');
              return;
            }
            if (wsClosedBeforeStart || ws.readyState !== 1) return;

            const existingForCall = this.sessionsByCallId.get(call.id);
            if (existingForCall) {
              this.terminateSessionByCallId(call.id, 'replaced_by_new_stream');
            }

            const newSession: MediaStreamSession = {
              callId: call.id,
              callSid,
              streamSid,
              ws,
              sttSession: null,
              settings: null,
              upsampleState: { lastSample: 0, hasLast: false },
              closed: false,
              turnCount: 0,
              bargeInCount: 0,
              activePlayback: null,
              pendingMarkName: null,
              playbackTailUntilMono: 0,
              speechGateOpenUntilMono: 0,
              turnChain: Promise.resolve(),
              lastFinalizedKey: '',
              lastFinalizedAtMs: 0,
              seenSeqNumbers: new Set(),
              lastAudioRxDurationMs: 0,
              lastAudioConvertDurationMs: 0,
              lastAudioActivityMono: null,
            };
            session = newSession;
            this.sessionsByStreamSid.set(streamSid, newSession);
            this.sessionsByCallId.set(call.id, newSession);

            const sttGate = this.sarvamStt.canOpenSessionAsync
              ? await this.sarvamStt.canOpenSessionAsync()
              : this.sarvamStt.canOpenSession();
            if (!sttGate.allowed) {
              this.logger.warn(`Sarvam STT gate blocked callId=${call.id} reason=${sttGate.reason}; closing stream for legacy fallback.`);
              cleanupSession(`stt_blocked_${sttGate.reason || 'disabled'}`);
              ws.close(1011, sttGate.reason || 'sarvam_stt_unavailable');
              return;
            }

            if (wsClosedBeforeStart || newSession.closed || ws.readyState !== 1) {
              cleanupSession('ws_closed_before_stt_open');
              return;
            }

            const settings = await this.voiceService.getOrCreateSettings().catch(() => null);
            newSession.settings = settings;

            // Start initial greeting immediately in parallel with STT WebSocket handshake
            // so the caller hears the AI agent right away without waiting for Sarvam WS connect.
            let greetingPromise: Promise<unknown> = Promise.resolve();
            if (!greetingSent) {
              greetingSent = true;
              const extra = (settings?.extraConfig || {}) as Record<string, any>;
              const isJarvis =
                extra.personaMode === 'jarvis_bde' || /priya|jarvis/i.test(settings?.agentName || '');
              const greetingsMap = (extra.greetings || {}) as Record<string, string>;
              const langKey =
                call.language === 'gu' || call.language === 'gu-en'
                  ? 'gu'
                  : call.language === 'hi' || call.language === 'hi-en'
                    ? 'hi'
                    : 'en';
              let greeting =
                greetingsMap[langKey] ||
                settings?.greetingMessage ||
                'Namaste! Thank you for calling Jainam Tours & Travellers. How can I help you plan your trip?';
              if (isJarvis && !/jarvis/i.test(greeting)) {
                greeting =
                  greetingsMap.en ||
                  'Hi, I am Priya, an AI Business Development Executive calling on behalf of Jarvis Technolabs. Is this the right time to talk?';
              }
              greetingPromise = this.streamTtsToTwilio(newSession, greeting, call.language || 'en', performance.now()).catch(
                (greetErr) => {
                  this.logger.warn(`Initial greeting stream error callId=${call.id}: ${(greetErr as Error).message}`);
                },
              );
            }

            const sttSession = await this.sarvamStt.openSession({
              callId: call.id,
              callSid,
              language: call.language || 'auto',
              encoding: 'linear16',
              sampleRate: 16000,
              callbacks: {
                onSpeechStart: () => {
                  this.triggerBargeIn(newSession);
                },
                onPartialTranscript: (partial) => {
                  const cleanPartial = partial.text.trim();
                  if (cleanPartial.length >= 4 && /[\p{L}\p{N}]/u.test(cleanPartial) && newSession.activePlayback) {
                    this.triggerBargeIn(newSession);
                  }
                },
                onFinalTranscript: (finalEv) => {
                  if (newSession.closed) return;
                  const dedupId =
                    finalEv.utteranceIdx !== undefined && finalEv.utteranceIdx !== null
                      ? `idx:${finalEv.utteranceIdx}`
                      : `txt:${finalEv.text.trim().toLowerCase()}`;
                  const nowMs = Date.now();
                  if (
                    dedupId === newSession.lastFinalizedKey &&
                    (dedupId.startsWith('idx:') || nowMs - newSession.lastFinalizedAtMs < 1500)
                  ) {
                    return;
                  }
                  newSession.lastFinalizedKey = dedupId;
                  newSession.lastFinalizedAtMs = nowMs;

                  newSession.turnChain = newSession.turnChain
                    .then(() => this.handleFinalUtterance(newSession, finalEv))
                    .catch((turnErr) => {
                      this.logger.warn(`Stream turn error callId=${newSession.callId}: ${(turnErr as Error).message}`);
                    });
                },
                onError: (errInfo) => {
                  this.logger.warn(
                    `Sarvam STT stream error callId=${newSession.callId} code=${errInfo.code || 'unknown'} authOrQuota=${errInfo.isAuthOrQuota}: ${errInfo.message}`,
                  );
                  if (errInfo.isFatal || errInfo.isAuthOrQuota) {
                    cleanupSession(errInfo.code || 'sarvam_stt_fatal');
                    if (ws.readyState === 1) {
                      ws.close(1011, errInfo.code || 'sarvam_stt_error');
                    }
                  }
                },
                onClose: () => {
                  if (!newSession.closed && ws.readyState === 1) {
                    cleanupSession('sarvam_ws_closed');
                    ws.close(1011, 'sarvam_ws_closed');
                  }
                },
              },
            });

            if (newSession.closed) {
              sttSession.close();
              return;
            }
            newSession.sttSession = sttSession;
            await Promise.all([
              this.voiceService.markCallInProgress?.(call.id).catch(() => undefined),
              greetingPromise,
            ]);
          } catch (startErr) {
            const safeMsg = redactSarvamSecrets((startErr as Error).message || 'Stream setup failed');
            this.logger.warn(`Failed initializing Twilio stream callSid=${callSid}: ${safeMsg}`);
            cleanupSession('stream_init_failed');
            if (ws.readyState === 1) {
              ws.close(1011, 'stream_init_failed');
            }
          } finally {
            this.inFlightStreamSids.delete(streamSid);
          }
        })();
        return;
      }

      if (event === 'media' && session && !session.closed) {
        const media = (msg.media || {}) as Record<string, any>;
        const track = typeof media.track === 'string' ? media.track.toLowerCase() : 'inbound';
        if (track === 'outbound') return;

        const seq = msg.sequenceNumber !== undefined ? String(msg.sequenceNumber) : '';
        if (seq) {
          if (session.seenSeqNumbers.has(seq)) return;
          session.seenSeqNumbers.add(seq);
          if (session.seenSeqNumbers.size > 500) {
            const first = session.seenSeqNumbers.values().next().value;
            if (first !== undefined) session.seenSeqNumbers.delete(first);
          }
        }

        const payloadB64 = typeof media.payload === 'string' ? media.payload : '';
        if (!payloadB64) return;

        const rxStart = performance.now();
        const mulawBuf = Buffer.from(payloadB64, 'base64');
        if (mulawBuf.length === 0) return;
        const rxDone = performance.now();

        const convertStart = performance.now();
        const pcm16k = mulaw8kToPcm16k(mulawBuf, session.upsampleState);
        const convertDone = performance.now();

        session.lastAudioRxDurationMs = Math.round((rxDone - rxStart) * 1000) / 1000;
        session.lastAudioConvertDurationMs = Math.round((convertDone - convertStart) * 1000) / 1000;
        session.lastAudioActivityMono = convertDone;

        const rms = computePcm16Rms(pcm16k);
        if (
          session.pendingMarkName &&
          !session.activePlayback &&
          session.playbackTailUntilMono > 0 &&
          convertDone >= session.playbackTailUntilMono + 1200
        ) {
          // Safety release if Twilio 'mark' ack is delayed or dropped so subsequent turns never lock up
          session.pendingMarkName = null;
        }
        const inPlaybackOrEchoTail = Boolean(
          session.activePlayback ||
            session.pendingMarkName ||
            (session.playbackTailUntilMono > 0 && convertDone < session.playbackTailUntilMono),
        );
        const activeThreshold = inPlaybackOrEchoTail ? BARGE_IN_RMS_THRESHOLD : SPEECH_RMS_THRESHOLD;

        if (rms >= activeThreshold) {
          session.speechGateOpenUntilMono = convertDone + SILENCE_HANGOVER_MS;
          session.sttSession?.sendAudioChunk(pcm16k);
        } else if (!inPlaybackOrEchoTail && convertDone < session.speechGateOpenUntilMono) {
          session.sttSession?.sendAudioChunk(pcm16k);
        }
        return;
      }

      if (event === 'mark' && session && !session.closed) {
        const markObj = (msg.mark || {}) as Record<string, any>;
        const markName = String(markObj.name || '').trim();
        if (!markName || !session.pendingMarkName || markName === session.pendingMarkName) {
          session.pendingMarkName = null;
          session.speechGateOpenUntilMono = 0;
          session.playbackTailUntilMono = performance.now() + ECHO_TAIL_GUARD_MS;
        }
        return;
      }

      if (event === 'stop') {
        wsClosedBeforeStart = true;
        cleanupSession('twilio_stop_event');
        if (ws.readyState === 1) {
          ws.close(1000, 'Stream stopped');
        }
      }
    });

    ws.on('close', () => {
      wsClosedBeforeStart = true;
      cleanupSession('twilio_ws_closed');
    });

    ws.on('error', (err: Error) => {
      wsClosedBeforeStart = true;
      this.logger.warn(`Twilio stream socket error: ${err.message}`);
      cleanupSession('twilio_ws_error');
    });
  }

  triggerBargeIn(session: MediaStreamSession): void {
    if (session.closed || !session.activePlayback) return;
    session.activePlayback.cancelled = true;
    session.activePlayback = null;
    session.pendingMarkName = null;
    session.playbackTailUntilMono = 0;
    session.bargeInCount += 1;
    if (session.ws.readyState === 1) {
      session.ws.send(
        JSON.stringify({
          event: 'clear',
          streamSid: session.streamSid,
        }),
      );
    }
  }

  terminateSessionByCallId(callId: string, reason = 'call_ended'): void {
    const session = this.sessionsByCallId.get(callId);
    if (!session) return;
    session.closed = true;
    if (session.activePlayback) {
      session.activePlayback.cancelled = true;
      session.activePlayback = null;
    }
    try {
      session.sttSession?.close();
    } catch {
      // ignore
    }
    this.sessionsByStreamSid.delete(session.streamSid);
    this.sessionsByCallId.delete(callId);
    try {
      if (session.ws.readyState === 0 || session.ws.readyState === 1) {
        session.ws.close(1000, reason);
      }
    } catch {
      // ignore
    }
  }

  private async handleFinalUtterance(
    session: MediaStreamSession,
    ev: SarvamFinalTranscriptEvent,
  ): Promise<void> {
    if (session.closed) return;
    const cleaned = ev.text.trim();
    if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) {
      return;
    }
    const deliveryMono = performance.now();
    const transcriptDeliveryMs = session.lastAudioActivityMono
      ? Math.max(0, Math.round((deliveryMono - session.lastAudioActivityMono) * 100) / 100)
      : ev.processingLatencyMs;

    session.turnCount += 1;
    const result = await this.voiceService.processCustomerUtterance(session.callId, ev.text, ev.confidence, {
      deferCrmSync: true,
      sttMeta: {
        sttProvider: 'sarvam_saaras',
        sttModel: 'saaras:v4',
        providerRequestId: ev.providerRequestId,
        detectedLanguageCode: ev.languageCode,
        languageConfidence: ev.languageConfidence,
        processingLatencyMs: ev.processingLatencyMs,
        partialTranscripts: ev.partials.map((p) => p.text),
        audioReceptionMs: session.lastAudioRxDurationMs,
        audioConversionMs: session.lastAudioConvertDurationMs,
      },
    });

    if (session.closed) return;

    const playbackStats = await this.streamTtsToTwilio(
      session,
      result.turn.replyText,
      result.turn.detectedLanguage,
      deliveryMono,
    );

    const geminiMs = result.turn.geminiMs || 0;
    const totalResponseOnsetMs = Math.round((ev.processingLatencyMs + (playbackStats.firstAudioOnsetMs ?? geminiMs)) * 100) / 100;
    const metricSource: 'live_call' | 'test' =
      process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID ? 'test' : 'live_call';

    const sample = {
      callSid: session.callSid,
      turnNumber: result.turnNumber || session.turnCount,
      sttDurationMs: ev.processingLatencyMs,
      sttSource: 'sarvam_saaras_v4_ws',
      sttProvider: 'sarvam_saaras',
      sttModel: 'saaras:v4',
      audioReceptionMs: session.lastAudioRxDurationMs,
      audioConversionMs: session.lastAudioConvertDurationMs,
      transcriptDeliveryMs,
      twilioPlaybackMs: playbackStats.playbackDurationMs,
      geminiFirstTokenMs: result.turn.geminiFirstTokenMs ?? null,
      geminiDurationMs: geminiMs,
      ttsFirstAudioMs: playbackStats.ttsMs || null,
      ttsDurationMs: playbackStats.ttsMs,
      audioDeliveryMs: playbackStats.playbackDurationMs,
      totalResponseOnsetMs,
      provider: playbackStats.ttsProvider,
      model: playbackStats.model,
      speaker: playbackStats.speaker,
      language: playbackStats.language,
      retryCount: playbackStats.retryCount,
      deduplicated: false,
      fallbackReason: playbackStats.fallbackReason,
      shouldHangup: Boolean(result.turn.shouldHangup || result.turn.optOutRequested),
      bargeInCleared: session.bargeInCount > 0,
      source: metricSource,
      recordedAt: new Date().toISOString(),
    };

    this.voiceService.recordLatencyMetric?.(sample);
    console.log(
      `[VoiceLatency] ${JSON.stringify({
        event: 'VoiceLatency',
        mode: 'twilio_media_stream_ws',
        ...sample,
      })}`,
    );

    if (result.turn.shouldHangup || result.turn.optOutRequested) {
      await this.voiceService.completeCall(session.callId, { status: 'completed' }).catch(() => undefined);
      this.terminateSessionByCallId(session.callId, 'ai_completed_call');
      await this.twilioProvider.hangupCall(session.callSid).catch(() => undefined);
    } else if (result.turn.shouldTransferToHuman) {
      this.terminateSessionByCallId(session.callId, 'handover_requested');
    }
  }

  private async streamTtsToTwilio(
    session: MediaStreamSession,
    text: string,
    detectedLanguage: string,
    turnStartMono: number,
  ): Promise<{
    ttsMs: number;
    playbackDurationMs: number;
    firstAudioOnsetMs: number | null;
    ttsProvider: string;
    model: SarvamTtsModel;
    speaker: string;
    language: SupportedSarvamLanguageCode;
    retryCount: number;
    fallbackReason?: string;
  }> {
    const settings = session.settings || (await this.voiceService.getOrCreateSettings().catch(() => null));
    if (settings && !session.settings) {
      session.settings = settings;
    }
    const extra = (settings?.extraConfig || {}) as Record<string, any>;
    const modelCheck = resolveSarvamModel(extra.sarvamModel, { strict: false });
    let sarvamModel: SarvamTtsModel = modelCheck;
    const pace = Math.min(2.0, Math.max(0.5, Number(settings?.speakingSpeed ?? 1.0) || 1.0));
    const language: SupportedSarvamLanguageCode = /[\u0A80-\u0AFF]/.test(text)
      ? 'gu-IN'
      : /[\u0900-\u097F]/.test(text)
        ? 'hi-IN'
        : detectedLanguage === 'gu' || detectedLanguage === 'gu-en'
          ? 'gu-IN'
          : detectedLanguage === 'hi' || detectedLanguage === 'hi-en'
            ? 'hi-IN'
            : 'en-IN';

    const speakerCheck = resolveSarvamSpeakerForModel({
      model: sarvamModel,
      rawSpeaker: extra.sarvamSpeaker as string | undefined,
      envSpeaker: sarvamModel === 'bulbul:v3' ? process.env.SARVAM_SPEAKER : undefined,
      targetLanguageCode: language,
      strict: false,
      enforceLanguageCompatibility: sarvamModel === 'bulbul:v4-flash',
    });
    let speaker = speakerCheck.speaker;
    if (sarvamModel === 'bulbul:v4-flash' && speakerCheck.error) {
      this.logger.warn(
        `Sarvam V4 speaker "${speaker}" incompatible with ${language} on callId=${session.callId}; using Sarvam ${DEFAULT_SARVAM_MODEL} (${DEFAULT_SARVAM_V3_SPEAKER})`,
      );
      sarvamModel = DEFAULT_SARVAM_MODEL;
      speaker = DEFAULT_SARVAM_V3_SPEAKER;
    }

    const sarvamKey = (process.env.SARVAM_API_KEY || process.env.SARVAM_STT_API_KEY || '').trim();
    if (!sarvamKey) {
      this.logger.warn(`Sarvam TTS skipped on callId=${session.callId}: SARVAM_API_KEY missing`);
      return {
        ttsMs: 0,
        playbackDurationMs: 0,
        firstAudioOnsetMs: null,
        ttsProvider: 'sarvam_unavailable',
        model: sarvamModel,
        speaker,
        language,
        retryCount: 0,
        fallbackReason: 'sarvam_tts_not_configured',
      };
    }

    const requestSarvamTts = async (
      reqModel: SarvamTtsModel,
      reqSpeaker: string,
    ): Promise<{ buffer: Buffer | null; reason?: string; status?: number }> => {
      const body = buildSarvamTtsRequestBody({
        model: reqModel,
        speaker: reqSpeaker,
        languageCode: language,
        text,
        pace,
        sampleRate: 8000,
        outputAudioCodec: 'mulaw',
        maxChars: 500,
      });
      try {
        const res = await fetch('https://api.sarvam.ai/text-to-speech', {
          method: 'POST',
          headers: {
            'api-subscription-key': sarvamKey,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(6500),
          body: JSON.stringify(body),
        });
        if (res.ok) {
          const data = (await res.json()) as { audios?: string[] };
          if (data.audios?.[0]) {
            return { buffer: Buffer.from(data.audios[0], 'base64') };
          }
          return { buffer: null, reason: 'sarvam_empty_audio', status: res.status };
        }
        return { buffer: null, reason: `sarvam_http_${res.status}`, status: res.status };
      } catch (err) {
        return {
          buffer: null,
          reason: (err as Error).name === 'TimeoutError' ? 'sarvam_timeout' : 'sarvam_network_error',
        };
      }
    };

    const cacheKey = `${sarvamModel}:${speaker}:${language}:${pace}:${text.trim()}`;
    const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
    const cachedBuffer = !isTestEnv ? this.ttsAudioCache.get(cacheKey) : undefined;

    const ttsStart = performance.now();
    let retryCount = 0;
    let fallbackReason: string | undefined;
    let audioBuffer: Buffer | null = cachedBuffer ? Buffer.from(cachedBuffer) : null;

    if (!audioBuffer) {
      for (let attempt = 0; attempt < 2; attempt++) {
        retryCount = attempt;
        const attemptRes = await requestSarvamTts(sarvamModel, speaker);
        if (attemptRes.buffer) {
          audioBuffer = attemptRes.buffer;
          break;
        }
        fallbackReason = attemptRes.reason;
        if (attemptRes.status && attemptRes.status >= 400 && attemptRes.status < 500 && attemptRes.status !== 429) {
          break;
        }
      }
    }

    if (!audioBuffer && sarvamModel === 'bulbul:v4-flash' && !session.closed) {
      this.logger.warn(
        `Sarvam V4 TTS failed on callId=${session.callId} (${fallbackReason || 'unknown'}); falling back to ${DEFAULT_SARVAM_MODEL} (${DEFAULT_SARVAM_V3_SPEAKER})`,
      );
      sarvamModel = DEFAULT_SARVAM_MODEL;
      speaker = DEFAULT_SARVAM_V3_SPEAKER;
      retryCount += 1;
      const v3Fallback = await requestSarvamTts(sarvamModel, speaker);
      if (v3Fallback.buffer) {
        audioBuffer = v3Fallback.buffer;
        fallbackReason = undefined;
      } else {
        fallbackReason = v3Fallback.reason || fallbackReason;
      }
    }

    const ttsMs = Math.round((performance.now() - ttsStart) * 100) / 100;
    if (audioBuffer && !isTestEnv && !cachedBuffer && text.trim().length <= 240) {
      if (this.ttsAudioCache.size >= 120) {
        const oldestKey = this.ttsAudioCache.keys().next().value;
        if (oldestKey !== undefined) this.ttsAudioCache.delete(oldestKey);
      }
      this.ttsAudioCache.set(cacheKey, Buffer.from(audioBuffer));
    }
    if (!audioBuffer || session.closed) {
      if (!session.closed) {
        this.logger.warn(
          `Sarvam TTS produced no audio on callId=${session.callId} model=${sarvamModel} speaker=${speaker} lang=${language} reason=${fallbackReason || 'sarvam_failed'}`,
        );
      }
      return {
        ttsMs,
        playbackDurationMs: 0,
        firstAudioOnsetMs: null,
        ttsProvider: 'sarvam_unavailable',
        model: sarvamModel,
        speaker,
        language,
        retryCount,
        fallbackReason: fallbackReason || 'sarvam_failed',
      };
    }

    const rawMulaw = convertAudioToTwilioMulaw8k(audioBuffer, { declaredCodec: 'mulaw', sampleRate: 8000 });
    const frames = chunkMulawFrames(rawMulaw, 160);
    const turnId = `${session.callId}-turn-${Date.now()}`;
    const playbackState: ActivePlaybackState = { turnId, cancelled: false };
    session.activePlayback = playbackState;

    const playbackStart = performance.now();
    let firstAudioOnsetMs: number | null = null;

    for (let idx = 0; idx < frames.length; idx++) {
      const frame = frames[idx];
      if (playbackState.cancelled || session.closed || session.ws.readyState !== 1) {
        break;
      }
      session.ws.send(
        JSON.stringify({
          event: 'media',
          streamSid: session.streamSid,
          media: {
            payload: frame.toString('base64'),
          },
        }),
      );
      if (firstAudioOnsetMs === null) {
        firstAudioOnsetMs = Math.round((performance.now() - turnStartMono) * 100) / 100;
      }
      if (this.frameIntervalMs > 0) {
        if (frames.length <= 5) {
          await new Promise((r) => setTimeout(r, this.frameIntervalMs));
        } else if ((idx + 1) % 5 === 0) {
          await new Promise((r) => setTimeout(r, this.frameIntervalMs * 5));
        }
      }
    }

    if (!playbackState.cancelled && !session.closed && session.ws.readyState === 1) {
      session.pendingMarkName = turnId;
      // When frames were already paced in real-time (frameIntervalMs > 0), only guard the echo tail;
      // otherwise (frameIntervalMs === 0) account for buffered playback duration.
      const remainingBufferMs = this.frameIntervalMs > 0 ? 0 : Math.min(15_000, frames.length * 20);
      session.playbackTailUntilMono = performance.now() + remainingBufferMs + ECHO_TAIL_GUARD_MS;
      session.ws.send(
        JSON.stringify({
          event: 'mark',
          streamSid: session.streamSid,
          mark: { name: turnId },
        }),
      );
    }

    if (session.activePlayback === playbackState) {
      session.activePlayback = null;
    }

    return {
      ttsMs,
      playbackDurationMs: Math.round((performance.now() - playbackStart) * 100) / 100,
      firstAudioOnsetMs,
      ttsProvider: 'sarvam',
      model: sarvamModel,
      speaker,
      language,
      retryCount,
    };
  }

  onModuleDestroy(): void {
    for (const callId of Array.from(this.sessionsByCallId.keys())) {
      this.terminateSessionByCallId(callId, 'module_destroy');
    }
    this.wss?.close();
    this.wss = null;
  }
}
