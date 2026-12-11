import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VoiceCall } from './entities/voice-call.entity';
import { VoiceCallTranscript } from './entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from './entities/voice-agent-settings.entity';
import { VoiceCampaign } from './entities/voice-campaign.entity';
import { VoiceWebhookLog } from './entities/voice-webhook-log.entity';
import { BolnaVoiceProvider } from './providers/bolna.provider';
import { TwilioVoiceProvider } from './providers/twilio.provider';
import { PlivoVoiceProvider } from './providers/plivo.provider';
import { VoiceAiEngineService } from './services/voice-ai-engine.service';
import { VoiceCallingService } from './services/voice-calling.service';
import { VoiceCallingController } from './voice-calling.controller';
import { CrmModule } from '../crm/crm.module';
import { AiModule } from '../ai/ai.module';

@Module({
  imports: [
    TypeOrmModule.forFeature(
      [VoiceCall, VoiceCallTranscript, VoiceAgentSettings, VoiceCampaign, VoiceWebhookLog],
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
  ],
  exports: [VoiceCallingService, VoiceAiEngineService],
})
export class VoiceCallingModule {}
