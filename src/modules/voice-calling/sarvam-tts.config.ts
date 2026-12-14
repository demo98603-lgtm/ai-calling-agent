import { BadRequestException } from '@nestjs/common';

export type SarvamTtsModel = 'bulbul:v3' | 'bulbul:v4-flash';

export const DEFAULT_SARVAM_MODEL: SarvamTtsModel = 'bulbul:v3';
export const DEFAULT_SARVAM_V3_SPEAKER = 'priya';
export const DEFAULT_SARVAM_V4_SPEAKER = 'simran_en_customer';

export const VALID_SARVAM_MODELS = new Set<SarvamTtsModel>(['bulbul:v3', 'bulbul:v4-flash']);

export const VALID_SARVAM_SPEAKERS = new Set([
  'priya',
  'anushka',
  'manisha',
  'vidya',
  'arya',
  'karun',
  'hitesh',
  'aditya',
  'ritu',
  'neha',
  'pooja',
  'rahul',
  'rohan',
  'abhilash',
]);

export type SupportedSarvamLanguageCode = 'gu-IN' | 'hi-IN' | 'en-IN';
export type SupportedV4LanguageTag = 'gu' | 'hi' | 'en' | 'enhi';

export interface SarvamV4PersonaOption {
  id: string;
  label: string;
  languageTag: SupportedV4LanguageTag;
  recommendedLanguages: SupportedSarvamLanguageCode[];
  style: string;
  verification: 'live_verified';
}

export const GUJARATI_V4_UNVERIFIED_MESSAGE = 'Gujarati V4 voice not yet verified. Please use Bulbul V3 + Priya.';

/**
 * Only live-verified Bulbul V4 Flash presets tested against Sarvam AI API.
 */
export const VERIFIED_SARVAM_V4_PERSONAS: SarvamV4PersonaOption[] = [
  {
    id: 'pooja_gu_conversational',
    label: 'Pooja (Gujarati, Conversational — Live Verified)',
    languageTag: 'gu',
    recommendedLanguages: ['gu-IN'],
    style: 'conversational',
    verification: 'live_verified',
  },
  {
    id: 'pooja_gu_customer',
    label: 'Pooja (Gujarati, Customer Care — Live Verified)',
    languageTag: 'gu',
    recommendedLanguages: ['gu-IN'],
    style: 'customer',
    verification: 'live_verified',
  },
  {
    id: 'simran_en_customer',
    label: 'Simran (Indian English, Customer Care — Live Verified)',
    languageTag: 'en',
    recommendedLanguages: ['en-IN'],
    style: 'customer',
    verification: 'live_verified',
  },
  {
    id: 'kavya_hi_conversational',
    label: 'Kavya (Hindi, Conversational — Live Verified)',
    languageTag: 'hi',
    recommendedLanguages: ['hi-IN'],
    style: 'conversational',
    verification: 'live_verified',
  },
];

export const VERIFIED_SARVAM_V4_SPEAKER_IDS = new Set(VERIFIED_SARVAM_V4_PERSONAS.map(p => p.id));

const V4_PERSONA_FORMAT_REGEX = /^([a-z][a-z0-9]{1,29})_([a-z]{2,8})_([a-z][a-z0-9]{1,29})$/;
const VALID_V4_LANGUAGE_TAGS = new Set<SupportedV4LanguageTag>(['gu', 'hi', 'en', 'enhi']);

const V4_LANG_COMPATIBILITY: Record<SupportedV4LanguageTag, SupportedSarvamLanguageCode[]> = {
  gu: ['gu-IN'],
  hi: ['hi-IN'],
  en: ['en-IN'],
  enhi: ['en-IN', 'hi-IN'],
};

function sarvamBadRequest(message: string): BadRequestException {
  return new BadRequestException({ ok: false, error: message, message });
}

/**
 * Backward-compatible Bulbul V3 speaker resolver kept for legacy callers and existing unit tests.
 */
export function resolveSarvamSpeaker(raw?: string | null, envSpeaker?: string | null): string {
  for (const cand of [raw, envSpeaker]) {
    const clean = String(cand || '')
      .trim()
      .toLowerCase();
    if (clean && VALID_SARVAM_SPEAKERS.has(clean)) {
      return clean;
    }
  }
  return DEFAULT_SARVAM_V3_SPEAKER;
}

export function parseSarvamModel(raw?: unknown): {
  model: SarvamTtsModel;
  valid: boolean;
  error?: string;
} {
  if (raw === undefined || raw === null) {
    return { model: DEFAULT_SARVAM_MODEL, valid: true };
  }
  if (typeof raw !== 'string') {
    return {
      model: DEFAULT_SARVAM_MODEL,
      valid: false,
      error: 'Unsupported Sarvam TTS model. Expected a string model id: bulbul:v3 or bulbul:v4-flash.',
    };
  }
  const clean = raw.trim().toLowerCase();
  if (!clean) {
    return { model: DEFAULT_SARVAM_MODEL, valid: true };
  }
  if (VALID_SARVAM_MODELS.has(clean as SarvamTtsModel)) {
    return { model: clean as SarvamTtsModel, valid: true };
  }
  return {
    model: DEFAULT_SARVAM_MODEL,
    valid: false,
    error: `Unsupported Sarvam TTS model "${clean}". Supported models: bulbul:v3, bulbul:v4-flash.`,
  };
}

export function resolveSarvamModel(raw?: unknown, options: { strict?: boolean } = { strict: true }): SarvamTtsModel {
  const parsed = parseSarvamModel(raw);
  if (!parsed.valid && options.strict !== false) {
    throw sarvamBadRequest(parsed.error || 'Unsupported Sarvam TTS model.');
  }
  return parsed.model;
}

export interface V4PersonaValidationResult {
  valid: boolean;
  personaId: string;
  languageTag?: SupportedV4LanguageTag;
  style?: string;
  documented?: boolean;
  verified?: boolean;
  compatibleLanguages?: SupportedSarvamLanguageCode[];
  error?: string;
}

export function validateV4PersonaId(raw?: string | null): V4PersonaValidationResult {
  const clean = String(raw || '')
    .trim()
    .toLowerCase();
  if (!clean) {
    return {
      valid: true,
      personaId: DEFAULT_SARVAM_V4_SPEAKER,
      languageTag: 'en',
      style: 'customer',
      documented: true,
      verified: true,
      compatibleLanguages: V4_LANG_COMPATIBILITY.en,
    };
  }
  if (VALID_SARVAM_SPEAKERS.has(clean)) {
    return {
      valid: false,
      personaId: clean,
      error: `Speaker "${clean}" is a legacy Bulbul V3 voice ID and cannot be used with bulbul:v4-flash. Select a verified V4 persona ID (pooja_gu_conversational, kavya_hi_conversational, or simran_en_customer) or enter a valid <name>_<language>_<style> persona ID.`,
    };
  }
  const match = clean.match(V4_PERSONA_FORMAT_REGEX);
  if (!match) {
    return {
      valid: false,
      personaId: clean,
      error: `Invalid Bulbul V4 Flash persona ID "${clean}". Expected <name>_<language>_<style> format (e.g. kavya_hi_conversational, simran_en_customer).`,
    };
  }
  const [, , rawLangTag, style] = match;
  if (!VALID_V4_LANGUAGE_TAGS.has(rawLangTag as SupportedV4LanguageTag)) {
    return {
      valid: false,
      personaId: clean,
      error: `Unsupported Bulbul V4 Flash language tag "_${rawLangTag}_" in "${clean}". Supported tags for this agent are: gu, hi, en, enhi.`,
    };
  }
  const languageTag = rawLangTag as SupportedV4LanguageTag;
  const verified = VERIFIED_SARVAM_V4_SPEAKER_IDS.has(clean);
  if (languageTag === 'gu' && !verified) {
    return {
      valid: false,
      personaId: clean,
      languageTag,
      style,
      documented: false,
      verified: false,
      compatibleLanguages: V4_LANG_COMPATIBILITY[languageTag],
      error: GUJARATI_V4_UNVERIFIED_MESSAGE,
    };
  }
  return {
    valid: true,
    personaId: clean,
    languageTag,
    style,
    documented: verified,
    verified,
    compatibleLanguages: V4_LANG_COMPATIBILITY[languageTag],
  };
}

export function resolveSarvamSpeakerForModel(opts: {
  model: SarvamTtsModel;
  rawSpeaker?: string | null;
  envSpeaker?: string | null;
  targetLanguageCode?: SupportedSarvamLanguageCode;
  strict?: boolean;
  enforceLanguageCompatibility?: boolean;
  allowUnverifiedCustom?: boolean;
}): {
  speaker: string;
  verified: boolean;
  compatibleLanguages?: SupportedSarvamLanguageCode[];
  error?: string;
} {
  const strict = opts.strict !== false;
  const cleanRaw = String(opts.rawSpeaker || '')
    .trim()
    .toLowerCase();

  if (opts.model === 'bulbul:v3') {
    if (cleanRaw) {
      if (VALID_SARVAM_SPEAKERS.has(cleanRaw)) {
        return {
          speaker: cleanRaw,
          verified: true,
          compatibleLanguages: ['gu-IN', 'hi-IN', 'en-IN'],
        };
      }
      const errMsg = V4_PERSONA_FORMAT_REGEX.test(cleanRaw)
        ? `Persona "${cleanRaw}" uses the Bulbul V4 Flash format and is incompatible with bulbul:v3. Choose a verified Bulbul V3 voice (default: priya).`
        : `Speaker "${cleanRaw}" is not in the verified bulbul:v3 speaker allowlist.`;
      if (strict) {
        throw sarvamBadRequest(errMsg);
      }
      return {
        speaker: DEFAULT_SARVAM_V3_SPEAKER,
        verified: false,
        compatibleLanguages: ['gu-IN', 'hi-IN', 'en-IN'],
        error: errMsg,
      };
    }

    const fallback = resolveSarvamSpeaker(undefined, opts.envSpeaker);
    return {
      speaker: fallback,
      verified: true,
      compatibleLanguages: ['gu-IN', 'hi-IN', 'en-IN'],
    };
  }

  // bulbul:v4-flash
  const v4Check = validateV4PersonaId(cleanRaw);
  const bypassUnverifiedGuCheck =
    Boolean(opts.allowUnverifiedCustom) && v4Check.languageTag === 'gu' && Boolean(cleanRaw);

  if (!v4Check.valid && !bypassUnverifiedGuCheck) {
    if (strict) {
      throw sarvamBadRequest(v4Check.error || 'Invalid Bulbul V4 Flash persona ID.');
    }
    return {
      speaker: cleanRaw || DEFAULT_SARVAM_V4_SPEAKER,
      verified: false,
      error: v4Check.error,
    };
  }

  if (
    opts.enforceLanguageCompatibility &&
    opts.targetLanguageCode === 'gu-IN' &&
    !VERIFIED_SARVAM_V4_PERSONAS.some(p => p.recommendedLanguages.includes('gu-IN')) &&
    !bypassUnverifiedGuCheck
  ) {
    if (strict) {
      throw sarvamBadRequest(GUJARATI_V4_UNVERIFIED_MESSAGE);
    }
    return {
      speaker: v4Check.personaId,
      verified: false,
      compatibleLanguages: v4Check.compatibleLanguages,
      error: GUJARATI_V4_UNVERIFIED_MESSAGE,
    };
  }

  if (
    opts.enforceLanguageCompatibility &&
    opts.targetLanguageCode &&
    v4Check.compatibleLanguages &&
    !v4Check.compatibleLanguages.includes(opts.targetLanguageCode)
  ) {
    const compatMsg = `Persona "${v4Check.personaId}" is tagged for ${v4Check.compatibleLanguages.join(' / ')} and is not compatible with ${opts.targetLanguageCode}. Switch the preview language or select a matching V4 persona.`;
    if (strict) {
      throw sarvamBadRequest(compatMsg);
    }
    return {
      speaker: v4Check.personaId,
      verified: Boolean(v4Check.verified),
      compatibleLanguages: v4Check.compatibleLanguages,
      error: compatMsg,
    };
  }

  return {
    speaker: v4Check.personaId,
    verified: Boolean(v4Check.verified),
    compatibleLanguages: v4Check.compatibleLanguages,
  };
}

export function buildSarvamStaticCacheKey(opts: {
  model: SarvamTtsModel;
  speaker: string;
  language: string;
  promptId: string;
}): string {
  return `${opts.model}:${opts.speaker}:${opts.language}:${opts.promptId}`;
}

export function buildSarvamTtsRequestBody(opts: {
  model: SarvamTtsModel;
  speaker: string;
  languageCode: SupportedSarvamLanguageCode;
  text: string;
  pace: number;
  sampleRate?: 8000 | 16000 | 22050 | 24000;
  outputAudioCodec?: 'wav' | 'mp3' | 'mulaw' | 'linear16';
  maxChars?: number;
}) {
  const maxChars = Math.min(2500, Math.max(1, opts.maxChars ?? 500));
  const cleanPace = Math.min(2.0, Math.max(0.5, Number(opts.pace) || 1.0));
  return {
    inputs: [String(opts.text || '').slice(0, maxChars)],
    target_language_code: opts.languageCode,
    model: opts.model,
    speaker: opts.speaker,
    pace: cleanPace,
    speech_sample_rate: opts.sampleRate ?? 8000,
    output_audio_codec: opts.outputAudioCodec ?? 'wav',
  };
}

export function redactSarvamSecrets(input: string, extraSecrets: Array<string | undefined | null> = []): string {
  let out = String(input || '');
  const secrets = [process.env.SARVAM_API_KEY, ...extraSecrets].filter((s): s is string =>
    Boolean(s && s.trim().length >= 4),
  );
  for (const secret of secrets) {
    out = out.split(secret).join('[REDACTED]');
  }
  out = out.replace(/(api-subscription-key["':\s=]+)[^\s"',}]+/gi, '$1[REDACTED]');
  out = out.replace(/(authorization["':\s=]+bearer\s+)[^\s"',}]+/gi, '$1[REDACTED]');
  return out;
}

export interface ParsedSarvamError {
  status: number;
  code?: string;
  requestId?: string;
  message: string;
  userMessage: string;
  availableSpeakers: string[];
}

export function extractSarvamAvailableSpeakers(rawMessage: string): string[] {
  const seen = new Set<string>();
  const addToken = (tok: string) => {
    const clean = tok
      .trim()
      .replace(/^['"`]+|['"`.\s]+$/g, '')
      .toLowerCase();
    if (clean && /^[a-z][a-z0-9_]{1,63}$/.test(clean)) {
      seen.add(clean);
    }
  };

  // V4 format: "Available speakers for bulbul:v4-flash are: a, b, c"
  const v4Match = rawMessage.match(/available speakers(?:\s+for\s+[\w:-]+)?\s+are:\s*([^\n"'}]+)/i);
  if (v4Match?.[1]) {
    const body = v4Match[1].split('\n')[0] || v4Match[1];
    for (const part of body.split(',')) {
      addToken(part);
    }
  }

  // V3 Pydantic format: "speaker: Input should be 'anushka', 'abhilash', ..."
  const v3Match = rawMessage.match(/(?:speaker:\s*input should be|input should be)\s*([\s\S]+)/i);
  if (v3Match?.[1]) {
    const segment = v3Match[1].split('\n')[0] || v3Match[1];
    const quotedMatches = segment.match(/'([^']+)'/g) || [];
    for (const q of quotedMatches) {
      addToken(q);
    }
  }

  return Array.from(seen).slice(0, 250);
}

export function parseSarvamErrorResponse(
  status: number,
  rawBody: string,
  extraSecrets: Array<string | undefined | null> = [],
): ParsedSarvamError {
  const safeBody = redactSarvamSecrets(rawBody, extraSecrets);
  let rawMessage = safeBody;
  let code: string | undefined;
  let requestId: string | undefined;

  try {
    const parsed = JSON.parse(safeBody) as {
      error?: { message?: unknown; code?: unknown; request_id?: unknown };
      detail?: unknown;
      message?: unknown;
      code?: unknown;
      request_id?: unknown;
    };
    const detailObj =
      typeof parsed.detail === 'object' && parsed.detail !== null
        ? (parsed.detail as { message?: unknown; code?: unknown; request_id?: unknown })
        : undefined;
    const errObj = parsed.error || detailObj;
    if (errObj && 'message' in errObj && typeof errObj.message === 'string') {
      rawMessage = errObj.message;
    } else if (typeof parsed.message === 'string') {
      rawMessage = parsed.message;
    } else if (typeof parsed.detail === 'string') {
      rawMessage = parsed.detail;
    }
    if (errObj && 'code' in errObj && typeof errObj.code === 'string') {
      code = errObj.code;
    } else if (typeof parsed.code === 'string') {
      code = parsed.code;
    }
    if (errObj && 'request_id' in errObj && typeof errObj.request_id === 'string') {
      requestId = errObj.request_id;
    } else if (typeof parsed.request_id === 'string') {
      requestId = parsed.request_id;
    }
  } catch {
    // Non-JSON error body; keep sanitized plain text
  }

  const sanitizedMessage = redactSarvamSecrets(rawMessage, extraSecrets).trim();
  const availableSpeakers = extractSarvamAvailableSpeakers(sanitizedMessage);

  // Build concise, useful, non-truncated summary for UI without raw JSON wrapper noise
  const headline = sanitizedMessage
    .replace(/available speakers(?:\s+for\s+[\w:-]+)?\s+are:[\s\S]*/i, '')
    .trim()
    .slice(0, 260);
  const baseHeadline = headline || sanitizedMessage.slice(0, 260) || `HTTP ${status} error from Sarvam AI`;

  let userMessage = `Sarvam API error (${status}): ${baseHeadline}`;
  if (availableSpeakers.length > 0) {
    const previewLimit = 12;
    const previewList = availableSpeakers.slice(0, previewLimit).join(', ');
    const remaining = availableSpeakers.length - Math.min(availableSpeakers.length, previewLimit);
    userMessage += ` Provider returned ${availableSpeakers.length} available speaker(s): ${previewList}${remaining > 0 ? ` (+${remaining} more)` : ''}.`;
  }

  return {
    status,
    code,
    requestId,
    message: baseHeadline,
    userMessage,
    availableSpeakers,
  };
}
