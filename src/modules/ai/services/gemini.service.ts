import { Injectable } from '@nestjs/common';
import { createLogger } from '../../../common/services/logger.service';

export interface GeminiMessage {
  role: 'user' | 'model';
  text: string;
}

export interface GeminiGenerateOptions {
  apiKey: string;
  model?: string;
  systemPrompt?: string;
  history?: GeminiMessage[];
  message: string;
  audioData?: { mimeType: string; base64: string };
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  responseMimeType?: 'application/json' | 'text/plain';
  responseJsonSchema?: Record<string, unknown>;
  thinkingBudget?: number;
}

export interface GeminiResponse {
  text: string;
  tokensUsed: number;
  model: string;
  latencyMs: number;
}

@Injectable()
export class GeminiService {
  private readonly logger = createLogger('GeminiService');
  private availableModelsCache = new Map<string, { models: string[]; expiresAt: number }>();
  private lastWorkingRoute = new Map<string, { apiVersion: string; model: string }>();

  /**
   * Discovers which models supporting generateContent are active for this API key.
   * Caches results for 10 minutes to prevent repeat network lookups.
   */
  private async getSupportedModels(apiKey: string): Promise<string[]> {
    const cached = this.availableModelsCache.get(apiKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.models;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        {
          headers: {
            'x-goog-api-key': apiKey,
          },
          signal: controller.signal,
        },
      );
      clearTimeout(timeout);

      if (res.ok) {
        const json = (await res.json()) as {
          models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
        };
        if (Array.isArray(json.models)) {
          const valid = json.models
            .filter(
              m =>
                Array.isArray(m.supportedGenerationMethods) &&
                m.supportedGenerationMethods.includes('generateContent'),
            )
            .map(m => (m.name || '').replace(/^models\//, '').trim())
            .filter(Boolean);

          if (valid.length > 0) {
            // Sort so high-speed flash models come first
            const sorted = valid.sort((a, b) => {
              const aFlash = a.includes('flash') ? 0 : 1;
              const bFlash = b.includes('flash') ? 0 : 1;
              return aFlash - bFlash;
            });
            this.availableModelsCache.set(apiKey, {
              models: sorted,
              expiresAt: Date.now() + 10 * 60 * 1000,
            });
            return sorted;
          }
        }
      }
    } catch {
      // Non-blocking fallback
    }

    // Default safe fallback models
    return ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-2.5-flash', 'gemini-1.5-pro'];
  }

  /**
   * Generates a context-aware response using Google Gemini API.
   */
  async generateResponse(options: GeminiGenerateOptions): Promise<GeminiResponse> {
    const startTime = Date.now();
    let apiKey = options.apiKey?.trim() || '';
    // Strip wrapping single/double quotes or backticks if accidentally pasted in Railway or config
    apiKey = apiKey.replace(/^["'`]|["'`]$/g, '').trim();
    if (!apiKey) {
      throw new Error('Gemini API key is not configured');
    }

    const rawRequested = (options.model || process.env.GEMINI_MODEL || '').replace(/^models\//, '').trim();
    const isDeprecatedRequested =
      rawRequested === 'gemini-flash-lite-latest' ||
      rawRequested === 'gemini-3.5-flash-lite' ||
      rawRequested === 'gemini-1.5-flash-8b';
    const hasExplicitModel = Boolean(rawRequested) && !isDeprecatedRequested;

    const cachedWorking = this.lastWorkingRoute.get(apiKey);
    const dynamicModels = cachedWorking ? [] : await this.getSupportedModels(apiKey);
    const preferredDiscovered = [...dynamicModels].sort((a, b) => {
      const score = (m: string) => (m.includes('2.5-flash') ? 0 : m.includes('2.0-flash') ? 1 : m.includes('flash') ? 2 : 3);
      return score(a) - score(b);
    });
    const candidateModels = Array.from(
      new Set([
        ...(cachedWorking ? [cachedWorking.model] : []),
        ...(hasExplicitModel ? [rawRequested] : []),
        ...preferredDiscovered,
        'gemini-2.5-flash',
        'gemini-2.0-flash',
        'gemini-1.5-flash',
      ]),
    ).filter(m => m !== 'gemini-1.5-flash-8b');

    const temperature =
      typeof options.temperature === 'number'
        ? Math.max(0, Math.min(2, options.temperature))
        : 0.7;
    const maxOutputTokens =
      typeof options.maxTokens === 'number'
        ? Math.max(50, Math.min(4096, options.maxTokens))
        : 500;
    const timeoutMs = options.timeoutMs || 10_000;

    // Build multi-turn contents
    const contents: Array<{
      role: 'user' | 'model';
      parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
    }> = [];

    if (options.history && options.history.length > 0) {
      for (const item of options.history) {
        if (!item.text?.trim()) continue;
        contents.push({
          role: item.role === 'model' ? 'model' : 'user',
          parts: [{ text: item.text }],
        });
      }
    }

    // Add current message (with optional inline audio data)
    const currentParts: Array<{
      text: string;
    } | { inlineData: { mimeType: string; data: string } }> = [{ text: options.message }];
    if (options.audioData?.base64) {
      currentParts.push({
        inlineData: {
          mimeType: options.audioData.mimeType || 'audio/ogg',
          data: options.audioData.base64,
        },
      });
    }
    contents.push({
      role: 'user',
      parts: currentParts,
    });

    const generationConfig: Record<string, unknown> = {
      temperature,
      maxOutputTokens,
      topP: 0.95,
    };
    if (options.responseMimeType) {
      generationConfig.responseMimeType = options.responseMimeType;
    }
    if (options.responseJsonSchema) {
      generationConfig.responseSchema = options.responseJsonSchema;
    }

    const requestBody: Record<string, unknown> = {
      contents,
      generationConfig,
    };

    if (options.systemPrompt?.trim()) {
      requestBody.systemInstruction = {
        parts: [{ text: options.systemPrompt.trim() }],
      };
    }

    let lastError: Error | null = null;
    const apiVersions = cachedWorking
      ? [cachedWorking.apiVersion, ...['v1beta', 'v1'].filter(v => v !== cachedWorking.apiVersion)]
      : ['v1beta', 'v1'];

    for (const model of candidateModels) {
      for (const apiVersion of apiVersions) {
        const endpoint = `https://generativelanguage.googleapis.com/${apiVersion}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        const bodyForCall =
          typeof options.thinkingBudget === 'number' && apiVersion === 'v1beta' && /2\.5/.test(model)
            ? {
                ...requestBody,
                generationConfig: {
                  ...generationConfig,
                  thinkingConfig: { thinkingBudget: options.thinkingBudget },
                },
              }
            : requestBody;

        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
            },
            body: JSON.stringify(bodyForCall),
            signal: controller.signal,
          });

          clearTimeout(timeoutId);

          if (!response.ok) {
            const errText = await response.text().catch(() => '');
            const status = response.status;

            if (status === 401) {
              this.logger.error(
                `Gemini API key authentication failed (401 UNAUTHENTICATED). Please verify that GEMINI_API_KEY is a valid Google AI Studio key (starts with 'AIzaSy...') and has no enclosing quotes.`,
                { model, errPreview: errText.slice(0, 200) },
              );
              throw new Error(
                `Gemini API key is invalid or unauthenticated (401). Verify your key from https://aistudio.google.com/apikey: ${errText.slice(0, 200)}`,
              );
            }

            const modelErr = new Error(
              `Gemini API error [${status}] on ${apiVersion}/${model}: ${errText.slice(0, 300)}`,
            );

            // If 404, move quickly to next version or next model without delay
            if (status === 404 || status === 429 || status >= 500) {
              lastError = modelErr;
              this.logger.warn(
                `Model ${model} returned ${status} on ${apiVersion}, trying next candidate...`,
              );
              continue;
            }

            throw modelErr;
          }

          const data = (await response.json()) as {
            candidates?: Array<{
              content?: {
                parts?: Array<{ text?: string }>;
              };
              finishReason?: string;
            }>;
            usageMetadata?: {
              totalTokenCount?: number;
              promptTokenCount?: number;
              candidatesTokenCount?: number;
            };
          };

          const candidate = data.candidates?.[0];
          const text = candidate?.content?.parts?.[0]?.text?.trim() || '';
          const tokensUsed = data.usageMetadata?.totalTokenCount || 0;
          const latencyMs = Date.now() - startTime;

          if (!text) {
            throw new Error('Gemini API returned empty response');
          }

          this.lastWorkingRoute.set(apiKey, { apiVersion, model });
          return {
            text,
            tokensUsed,
            model: `${apiVersion}/${model}`,
            latencyMs,
          };
        } catch (err: unknown) {
          clearTimeout(timeoutId);
          lastError = err instanceof Error ? err : new Error(String(err));
          // If it was an authentication error, don't loop endlessly over other models
          if (lastError.message.includes('401')) {
            throw lastError;
          }
        }
      }
    }

    throw lastError || new Error('Failed to generate response from Gemini AI across all models');
  }
}
