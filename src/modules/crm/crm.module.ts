import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CrmTeamMember } from './entities/crm-team-member.entity';
import { CrmContact } from './entities/crm-contact.entity';
import { CrmTag } from './entities/crm-tag.entity';
import { CrmContactTag } from './entities/crm-contact-tag.entity';
import { CrmLeadActivity } from './entities/crm-lead-activity.entity';
import { TravelPackage } from './entities/travel-package.entity';
import { CrmQuotation } from './entities/crm-quotation.entity';
import { CrmFollowUp } from './entities/crm-follow-up.entity';
import { CrmBooking } from './entities/crm-booking.entity';
import { CrmPayment } from './entities/crm-payment.entity';
import { CrmNotification } from './entities/crm-notification.entity';
import { WhatsAppCloudConfig } from './entities/whatsapp-cloud-config.entity';
import { CrmBookingForm } from './entities/crm-booking-form.entity';
import { LeadForm } from './entities/lead-form.entity';
import { LeadFormSubmission } from './entities/lead-form-submission.entity';
import {
  ExchangeRateCache,
  CrmCurrencySettings,
  CurrencyConversionLog,
} from './entities/exchange-rate-cache.entity';
import { AiConversation } from '../ai/entities/ai-conversation.entity';
import { EventsModule } from '../events/events.module';
import { AiModule } from '../ai/ai.module';
import { CrmContactsService } from './services/crm-contacts.service';
import { TravelPackagesService } from './services/travel-packages.service';
import { CrmQuotationsService } from './services/crm-quotations.service';
import { CrmBookingsService } from './services/crm-bookings.service';
import { CrmFollowUpsService } from './services/crm-follow-ups.service';
import { CrmTeamService } from './services/crm-team.service';
import { CrmDashboardService } from './services/crm-dashboard.service';
import { WhatsAppCloudService } from './services/whatsapp-cloud.service';
import { CrmBookingFormsService } from './services/crm-booking-forms.service';
import { CurrencyExchangeService } from './services/currency-exchange.service';
import { LeadFormsService } from './services/lead-forms.service';
import { CrmController } from './crm.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature(
      [
        CrmTeamMember,
        CrmContact,
        CrmTag,
        CrmContactTag,
        CrmLeadActivity,
        TravelPackage,
        CrmQuotation,
        CrmFollowUp,
        CrmBooking,
        CrmPayment,
        CrmNotification,
        WhatsAppCloudConfig,
        CrmBookingForm,
        LeadForm,
        LeadFormSubmission,
        ExchangeRateCache,
        CrmCurrencySettings,
        CurrencyConversionLog,
        AiConversation,
      ],
      'data',
    ),
    EventsModule,
    forwardRef(() => AiModule),
  ],
  controllers: [CrmController],
  providers: [
    CrmContactsService,
    TravelPackagesService,
    CrmQuotationsService,
    CrmBookingsService,
    CrmFollowUpsService,
    CrmTeamService,
    CrmDashboardService,
    WhatsAppCloudService,
    CrmBookingFormsService,
    CurrencyExchangeService,
    LeadFormsService,
  ],
  exports: [
    CrmContactsService,
    TravelPackagesService,
    CrmQuotationsService,
    CrmBookingsService,
    CrmFollowUpsService,
    CrmTeamService,
    CrmDashboardService,
    WhatsAppCloudService,
    CrmBookingFormsService,
    CurrencyExchangeService,
    LeadFormsService,
  ],
})
export class CrmModule {}
