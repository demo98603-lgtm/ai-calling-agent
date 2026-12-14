export interface InitiateCallRequest {
  callId: string;
  toPhoneE164: string;
  fromPhoneE164?: string;
  agentId?: string;
  language?: string;
  systemPrompt?: string;
  greetingMessage?: string;
  webhookUrl: string;
  metadata?: Record<string, unknown>;
}

export interface InitiateCallResult {
  providerCallId: string;
  status: 'initiated' | 'ringing' | 'failed';
  raw?: unknown;
}

export interface TransferCallRequest {
  providerCallId: string;
  targetPhoneE164: string;
  reason?: string;
}

export interface TransferCallResult {
  success: boolean;
  message?: string;
}

export interface WebhookVerificationContext {
  url?: string | string[];
  method?: string;
  params?: Record<string, unknown>;
  rawBodyBuffer?: Buffer;
  contentType?: string;
}

export interface IVoiceProvider {
  readonly name: 'bolna' | 'twilio' | 'plivo';
  isConfigured(): boolean;
  verifyWebhookSignature(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
    context?: WebhookVerificationContext,
  ): boolean;
  initiateOutboundCall(req: InitiateCallRequest): Promise<InitiateCallResult>;
  transferLiveCall(req: TransferCallRequest): Promise<TransferCallResult>;
  hangupCall(providerCallId: string): Promise<boolean>;
  healthCheck(): Promise<{ ok: boolean; provider: string; details?: string }>;
}
