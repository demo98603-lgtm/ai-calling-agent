import {
  IsString,
  IsOptional,
  IsBoolean,
  IsNumber,
  IsInt,
  IsArray,
  IsIn,
  IsDateString,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export const LEAD_STATUSES = [
  'new',
  'qualified',
  'engaged',
  'hot',
  'quote_sent',
  'call_scheduled',
  'booked',
  'past_customer',
  'cold',
  'lost',
] as const;

export const PACKAGE_CATEGORIES = [
  'Domestic Packages',
  'International Packages',
  'Honeymoon Packages',
  'Family Packages',
  'Group Tours',
  'Adventure Packages',
  'Weekend Packages',
  'Custom Packages',
  'Corporate Travel',
] as const;

export const CRM_ROLES = ['super_admin', 'admin', 'sales_manager', 'sales_agent', 'operations'] as const;

export class CreateCrmContactDto {
  @IsString()
  name!: string;

  @IsString()
  whatsappNumber!: string;

  @IsOptional()
  @IsString()
  chatId?: string;

  @IsOptional()
  @IsString()
  sessionId?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  destination?: string;

  @IsOptional()
  @IsString()
  travelStartDate?: string;

  @IsOptional()
  @IsString()
  returnDate?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  adults?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  children?: number;

  @IsOptional()
  @IsString()
  childrenAges?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  rooms?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  budget?: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsString()
  tripDuration?: string;

  @IsOptional()
  @IsString()
  hotelPreference?: string;

  @IsOptional()
  @IsString()
  transportPreference?: string;

  @IsOptional()
  @IsString()
  specialRequirements?: string;

  @IsOptional()
  @IsIn(LEAD_STATUSES)
  leadStatus?: (typeof LEAD_STATUSES)[number];

  @IsOptional()
  @IsString()
  source?: string;

  @IsOptional()
  @IsString()
  campaign?: string;

  @IsOptional()
  @IsString()
  assignedAgentId?: string;

  @IsOptional()
  @IsString()
  nextFollowUpAt?: string;

  @IsOptional()
  @IsString()
  internalNotes?: string;

  @IsOptional()
  @IsBoolean()
  aiEnabled?: boolean;

  @IsOptional()
  @IsString()
  country?: string;

  @IsOptional()
  @IsString()
  phoneCountryCode?: string;

  @IsOptional()
  @IsString()
  preferredCurrency?: string;

  @IsOptional()
  @IsBoolean()
  currencyConfirmedByCustomer?: boolean;
}

export class UpdateCrmContactDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  whatsappNumber?: string;

  @IsOptional()
  @IsString()
  email?: string | null;

  @IsOptional()
  @IsString()
  destination?: string | null;

  @IsOptional()
  @IsString()
  travelStartDate?: string | null;

  @IsOptional()
  @IsString()
  returnDate?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  adults?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  children?: number | null;

  @IsOptional()
  @IsString()
  childrenAges?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  rooms?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  budget?: number | null;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsString()
  country?: string | null;

  @IsOptional()
  @IsString()
  phoneCountryCode?: string | null;

  @IsOptional()
  @IsString()
  preferredCurrency?: string | null;

  @IsOptional()
  @IsBoolean()
  currencyConfirmedByCustomer?: boolean;

  @IsOptional()
  @IsString()
  tripDuration?: string | null;

  @IsOptional()
  @IsString()
  hotelPreference?: string | null;

  @IsOptional()
  @IsString()
  transportPreference?: string | null;

  @IsOptional()
  @IsString()
  specialRequirements?: string | null;

  @IsOptional()
  @IsIn(LEAD_STATUSES)
  leadStatus?: (typeof LEAD_STATUSES)[number];

  @IsOptional()
  @IsString()
  source?: string;

  @IsOptional()
  @IsString()
  campaign?: string | null;

  @IsOptional()
  @IsString()
  assignedAgentId?: string | null;

  @IsOptional()
  @IsString()
  nextFollowUpAt?: string | null;

  @IsOptional()
  @IsString()
  internalNotes?: string | null;

  @IsOptional()
  @IsBoolean()
  aiEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  optOut?: boolean;

  @IsOptional()
  @IsDateString()
  lastContactAt?: string | null;

  @IsOptional()
  @IsString()
  lastMessagePreview?: string | null;
}

export class AddContactActivityDto {
  @IsString()
  type!: string;

  @IsString()
  description!: string;

  @IsOptional()
  @IsString()
  performedById?: string;
}

export class DurationOptionDto {
  @IsString()
  label!: string;

  @IsInt()
  @Min(1)
  days!: number;

  @IsInt()
  @Min(0)
  nights!: number;

  @IsNumber()
  @Min(0)
  startingPrice!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  pricePerPerson?: number;

  @IsOptional()
  @IsString()
  summary?: string;
}

export class PackageHighlightsDto {
  @IsOptional()
  @IsBoolean()
  transferIncluded?: boolean;

  @IsOptional()
  @IsBoolean()
  stayIncluded?: boolean;

  @IsOptional()
  @IsBoolean()
  mealIncluded?: boolean;

  @IsOptional()
  @IsBoolean()
  sightseeingIncluded?: boolean;

  @IsOptional()
  @IsBoolean()
  guideIncluded?: boolean;

  @IsOptional()
  @IsBoolean()
  gstIncluded?: boolean;

  @IsOptional()
  @IsBoolean()
  tcsIncluded?: boolean;
}

export class ItineraryDayDto {
  @IsInt()
  day!: number;

  @IsString()
  title!: string;

  @IsString()
  description!: string;

  @IsOptional()
  @IsString()
  meals?: string;

  @IsOptional()
  @IsString()
  transferVehicle?: string;

  @IsOptional()
  @IsString()
  transferFrom?: string;

  @IsOptional()
  @IsString()
  transferTo?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  transferStops?: string[];

  @IsOptional()
  @IsString()
  activities?: string;

  @IsOptional()
  @IsString()
  stayAt?: string;

  @IsOptional()
  @IsString()
  checkInTime?: string;

  @IsOptional()
  @IsString()
  checkOutTime?: string;

  @IsOptional()
  @IsString()
  hotelCategory?: string;

  @IsOptional()
  @IsBoolean()
  breakfastIncluded?: boolean;

  @IsOptional()
  @IsBoolean()
  lunchIncluded?: boolean;

  @IsOptional()
  @IsBoolean()
  dinnerIncluded?: boolean;
}

export class CreateTravelPackageDto {
  @IsOptional()
  @IsString()
  packageCode?: string;

  @IsString()
  name!: string;

  @IsString()
  destination!: string;

  @IsOptional()
  @IsString()
  country?: string;

  @IsOptional()
  @IsString()
  state?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsString()
  duration!: string;

  @IsInt()
  @Min(1)
  days!: number;

  @IsInt()
  @Min(0)
  nights!: number;

  @IsNumber()
  @Min(0)
  startingPrice!: number;

  @IsNumber()
  @Min(0)
  pricePerPerson!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  childPrice?: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  availableDates?: string[];

  @IsOptional()
  @IsString()
  hotelCategory?: string;

  @IsOptional()
  @IsString()
  accommodationDetails?: string;

  @IsOptional()
  @IsString()
  transportationDetails?: string;

  @IsOptional()
  @IsString()
  meals?: string;

  @IsOptional()
  @IsString()
  sightseeing?: string;

  @IsOptional()
  @IsString()
  activities?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  inclusions?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  exclusions?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DurationOptionDto)
  durationOptions?: DurationOptionDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PackageHighlightsDto)
  packageHighlights?: PackageHighlightsDto;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ItineraryDayDto)
  itinerary?: ItineraryDayDto[];

  @IsOptional()
  @IsString()
  termsAndConditions?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  images?: string[];

  @IsOptional()
  @IsBoolean()
  featured?: boolean;

  @IsOptional()
  @IsString()
  availability?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateTravelPackageDto extends CreateTravelPackageDto {}

export class AdditionalServiceDto {
  @IsString()
  name!: string;

  @IsNumber()
  amount!: number;
}

export class CreateQuotationDto {
  @IsString()
  contactId!: string;

  @IsOptional()
  @IsString()
  whatsappAccountId?: string;

  @IsOptional()
  @IsString()
  packageId?: string;

  @IsString()
  customerName!: string;

  @IsString()
  contactNumber!: string;

  @IsString()
  destination!: string;

  @IsString()
  packageName!: string;

  @IsOptional()
  @IsString()
  travelDate?: string;

  @IsInt()
  @Min(1)
  travellers!: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  rooms?: number;

  @IsNumber()
  @Min(0)
  packagePrice!: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AdditionalServiceDto)
  additionalServices?: AdditionalServiceDto[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  discount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  taxes?: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsString()
  baseCurrency?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  baseTotalAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  exchangeRate?: number;

  @IsOptional()
  @IsString()
  exchangeRateAt?: string;

  @IsOptional()
  @IsString()
  validUntil?: string;

  @IsOptional()
  @IsString()
  termsAndConditions?: string;
}

export class UpdateQuotationDto {
  @IsOptional()
  @IsString()
  travelDate?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  travellers?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  rooms?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  packagePrice?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AdditionalServiceDto)
  additionalServices?: AdditionalServiceDto[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  discount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  taxes?: number;

  @IsOptional()
  @IsString()
  validUntil?: string;

  @IsOptional()
  @IsString()
  termsAndConditions?: string;

  @IsOptional()
  @IsIn(['draft', 'sent', 'viewed', 'accepted', 'rejected', 'expired'])
  status?: 'draft' | 'sent' | 'viewed' | 'accepted' | 'rejected' | 'expired';
}

export class SendQuotationDto {
  @IsOptional()
  @IsString()
  sessionId?: string;

  @IsOptional()
  @IsString()
  message?: string;
}

export class CreateFollowUpDto {
  @IsString()
  contactId!: string;

  @IsOptional()
  @IsString()
  whatsappAccountId?: string;

  @IsOptional()
  @IsString()
  conversationId?: string;

  @IsOptional()
  @IsIn(['follow_up', 'call'])
  type?: 'follow_up' | 'call';

  @IsString()
  scheduledAt!: string;

  @IsOptional()
  @IsString()
  assignedAgentId?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateFollowUpDto {
  @IsOptional()
  @IsIn(['follow_up', 'call'])
  type?: 'follow_up' | 'call';

  @IsOptional()
  @IsString()
  scheduledAt?: string;

  @IsOptional()
  @IsIn(['pending', 'completed', 'overdue', 'cancelled'])
  status?: 'pending' | 'completed' | 'overdue' | 'cancelled';

  @IsOptional()
  @IsString()
  assignedAgentId?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class CreateBookingDto {
  @IsString()
  contactId!: string;

  @IsOptional()
  @IsString()
  whatsappAccountId?: string;

  @IsOptional()
  @IsString()
  packageId?: string;

  @IsOptional()
  @IsString()
  quotationId?: string;

  @IsString()
  customerName!: string;

  @IsString()
  contactNumber!: string;

  @IsString()
  packageName!: string;

  @IsString()
  destination!: string;

  @IsString()
  travelDate!: string;

  @IsOptional()
  @IsString()
  returnDate?: string;

  @IsInt()
  @Min(1)
  adults!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  children?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  rooms?: number;

  @IsNumber()
  @Min(0)
  totalAmount!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  advancePayment?: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsString()
  baseCurrency?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  baseTotalAmount?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  exchangeRate?: number;

  @IsOptional()
  @IsString()
  exchangeRateAt?: string;

  @IsOptional()
  @IsString()
  assignedAgentId?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateBookingDto {
  @IsOptional()
  @IsIn(['pending', 'confirmed', 'in_progress', 'completed', 'cancelled'])
  bookingStatus?: 'pending' | 'confirmed' | 'in_progress' | 'completed' | 'cancelled';

  @IsOptional()
  @IsString()
  travelDate?: string;

  @IsOptional()
  @IsString()
  returnDate?: string;

  @IsOptional()
  @IsString()
  assignedAgentId?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class RecordPaymentDto {
  @IsNumber()
  @Min(0.01)
  amount!: number;

  @IsOptional()
  @IsString()
  method?: string;

  @IsOptional()
  @IsString()
  reference?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class CreateTeamMemberDto {
  @IsString()
  name!: string;

  @IsString()
  email!: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsIn(CRM_ROLES)
  role!: (typeof CRM_ROLES)[number];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  permissions?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedPages?: string[];

  @IsOptional()
  @IsString()
  password?: string;

  @IsOptional()
  @IsString()
  avatarUrl?: string;

  @IsOptional()
  @IsString()
  department?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateTeamMemberDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsIn(CRM_ROLES)
  role?: (typeof CRM_ROLES)[number];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  permissions?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedPages?: string[];

  @IsOptional()
  @IsString()
  password?: string;

  @IsOptional()
  @IsString()
  avatarUrl?: string;

  @IsOptional()
  @IsString()
  department?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class TeamLoginDto {
  @IsString()
  email!: string;

  @IsString()
  password!: string;

  @IsOptional()
  @IsString()
  mfaCode?: string;
}

export class VerifyMfaDto {
  @IsString()
  code!: string;
}

export class DisableMfaDto {
  @IsString()
  currentPassword!: string;

  @IsString()
  code!: string;
}

export class UpdateMyProfileDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  avatarUrl?: string | null;

  @IsOptional()
  @IsString()
  currentPassword?: string;

  @IsOptional()
  @IsString()
  newPassword?: string;
}

export class UpdateWhatsAppCloudConfigDto {
  @IsOptional()
  @IsString()
  accountName?: string;

  @IsOptional()
  @IsString()
  businessName?: string;

  @IsOptional()
  @IsString()
  displayPhoneNumber?: string;

  @IsOptional()
  @IsString()
  phoneNumberId?: string;

  @IsOptional()
  @IsString()
  wabaId?: string;

  @IsOptional()
  @IsString()
  accessToken?: string;

  @IsOptional()
  @IsString()
  webhookVerifyToken?: string;

  @IsOptional()
  @IsString()
  businessProfile?: string;

  @IsOptional()
  @IsString()
  businessEmail?: string;

  @IsOptional()
  @IsString()
  businessWebsite?: string;

  @IsOptional()
  @IsString()
  businessAddress?: string;

  @IsOptional()
  @IsString()
  termsAndConditions?: string;

  @IsOptional()
  @IsString()
  logoUrl?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  autoReply?: boolean;

  @IsOptional()
  @IsBoolean()
  autoLeadCreation?: boolean;

  @IsOptional()
  @IsBoolean()
  autoLeadClassification?: boolean;

  @IsOptional()
  @IsBoolean()
  packageMatching?: boolean;

  @IsOptional()
  @IsBoolean()
  followUpReminders?: boolean;

  @IsOptional()
  @IsBoolean()
  aiEnabled?: boolean;

  @IsOptional()
  @IsString()
  aiSystemInstructions?: string;

  @IsOptional()
  @IsString()
  aiWelcomeMessage?: string;

  @IsOptional()
  @IsString()
  aiCommunicationStyle?: string;

  @IsOptional()
  @IsString()
  aiHandoverRules?: string;

  @IsOptional()
  @IsString()
  availablePackagesNote?: string;
}

export class CreateWhatsAppAccountDto extends UpdateWhatsAppCloudConfigDto {
  @IsString()
  declare accountName: string;

  @IsString()
  declare businessName: string;
}

export class UpdateWhatsAppAccountDto extends UpdateWhatsAppCloudConfigDto {}

export class CreateBookingFormDto {
  @IsOptional()
  @IsString()
  contactId?: string;

  @IsOptional()
  @IsString()
  sessionId?: string;

  @IsOptional()
  @IsString()
  chatId?: string;

  @IsString()
  packageId!: string;

  @IsOptional()
  @IsBoolean()
  sendWhatsApp?: boolean;

  @IsOptional()
  @IsString()
  baseUrl?: string;

  @IsOptional()
  @IsBoolean()
  isReusable?: boolean;

  @IsOptional()
  @IsString()
  source?: string;
}

export class SubmitBookingFormDto {
  @IsString()
  fullName!: string;

  @IsString()
  whatsappNumber!: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsString()
  travelStartDate!: string;

  @IsOptional()
  @IsString()
  returnDate?: string;

  @IsInt()
  @Min(1)
  adults!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  children?: number;

  @IsOptional()
  @IsString()
  childrenAges?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  rooms?: number;

  @IsOptional()
  @IsString()
  hotelCategory?: string;

  @IsOptional()
  @IsIn(['Veg', 'Jain', 'Regular'])
  mealPlan?: 'Veg' | 'Jain' | 'Regular';

  @IsOptional()
  @IsBoolean()
  flightRequired?: boolean;

  @IsOptional()
  @IsBoolean()
  visaRequired?: boolean;

  @IsOptional()
  @IsString()
  specialRequests?: string;
}

export class WebsiteEnquiryDto {
  @IsString()
  fullName!: string;

  @IsString()
  whatsappNumber!: string;

  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  destination?: string;

  @IsOptional()
  @IsString()
  packageId?: string;

  @IsOptional()
  @IsString()
  packageName?: string;

  @IsOptional()
  @IsString()
  travelStartDate?: string;

  @IsOptional()
  @IsString()
  returnDate?: string;

  @IsOptional()
  adults?: number;

  @IsOptional()
  children?: number;

  @IsOptional()
  budget?: number;

  @IsOptional()
  @IsString()
  departureCity?: string;

  @IsOptional()
  @IsString()
  specialRequirements?: string;

  @IsOptional()
  @IsString()
  source?: string;

  @IsOptional()
  @IsString()
  utmSource?: string;

  @IsOptional()
  @IsString()
  utmCampaign?: string;

  @IsOptional()
  @IsString()
  utmMedium?: string;
}
