import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VoiceCall } from './entities/voice-call.entity';
import { VoiceCallTranscript } from './entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from './entities/voice-agent-settings.entity';
import { VoiceCampaign } from './entities/voice-campaign.entity';
import { VoiceWebhookLog } from './entities/voice-webhook-log.entity';
import { VoiceSttUsageCounter } from './entities/voice-stt-usage-counter.entity';
import { VoiceStreamNonce } from './entities/voice-stream-nonce.entity';
import { VoiceCallTag } from './entities/voice-call-tag.entity';
import { VoiceCampaignTag } from './entities/voice-campaign-tag.entity';
import { CrmTag } from '../crm/entities/crm-tag.entity';
import { CrmContactTag } from '../crm/entities/crm-contact-tag.entity';
import { CrmContact } from '../crm/entities/crm-contact.entity';
import { BolnaVoiceProvider } from './providers/bolna.provider';
import { TwilioVoiceProvider } from './providers/twilio.provider';
import { PlivoVoiceProvider } from './providers/plivo.provider';
import { VoiceAiEngineService } from './services/voice-ai-engine.service';
import { VoiceCallingService } from './services/voice-calling.service';
import { VoiceTagsService } from './services/voice-tags.service';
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
        VoiceCallTag,
        VoiceCampaignTag,
        CrmTag,
        CrmContactTag,
        CrmContact,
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
    VoiceTagsService,
    SarvamSttService,
    TwilioMediaStreamBridge,
  ],
  exports: [VoiceCallingService, VoiceTagsService, VoiceAiEngineService, SarvamSttService, TwilioMediaStreamBridge],
})
export class VoiceCallingModule {}
