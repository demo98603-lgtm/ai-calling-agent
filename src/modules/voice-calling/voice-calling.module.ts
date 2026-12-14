import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VoiceCall } from './entities/voice-call.entity';
import { VoiceCallTranscript } from './entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from './entities/voice-agent-settings.entity';
import { VoiceCampaign } from './entities/voice-campaign.entity';
import { VoiceWebhookLog } from './entities/voice-webhook-log.entity';
import { VoiceSttUsageCounter } from './entities/voice-stt-usage-counter.entity';
import { VoiceStreamNonce } from './entities/voice-stream-nonce.entity';
import { BolnaVoiceProvider } from './providers/bolna.provider';
import { TwilioVoiceProvider } from './providers/twilio.provider';
import { PlivoVoiceProvider } from './providers/plivo.provider';
import { VoiceAiEngineService } from './services/voice-ai-engine.service';
import { VoiceCallingService } from './services/voice-calling.service';
import { SarvamSttService } from './services/sarvam-stt.service';
import { TwilioMediaStreamBridge } from './services/twilio-media-stream.bridge';
import { VoiceCallingController } from './voice-calling.controller';
import { CrmModule } from '../crm/crm.module';
import { AiModule } from '../ai/ai.module';

@Module({
  imports: [
    TypeOrmModule.forFeature(
      [
        VoiceCall,
        VoiceCallTranscript,
        VoiceAgentSettings,
        VoiceCampaign,
        VoiceWebhookLog,
        VoiceSttUsageCounter,
        VoiceStreamNonce,
      ],
      'data',
    ),
    CrmModule,
    AiModule,
  ],
  controllers: [VoiceCallingController],
  providers: [
    BolnaVoiceProvider,
    TwilioVoiceProvider,
    PlivoVoiceProvider,
    VoiceAiEngineService,
    VoiceCallingService,
    SarvamSttService,
    TwilioMediaStreamBridge,
  ],
  exports: [VoiceCallingService, VoiceAiEngineService, SarvamSttService, TwilioMediaStreamBridge],
})
export class VoiceCallingModule {}
