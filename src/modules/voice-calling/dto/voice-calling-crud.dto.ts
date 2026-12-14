import { IsDateString, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export const ALLOWED_VOICE_CALL_OUTCOMES = [
  'Interested – requirement identified',
  'Founder / Director discussion requested',
  'Callback requested',
  'WhatsApp follow-up requested',
  'Busy – follow-up needed',
  'Call ended by customer',
  'Not interested',
  'No requirement currently',
  'DND / Opt-out requested',
  'qualified',
  'interested',
] as const;

export class UpdateVoiceCallMetadataDto {
  @IsOptional()
  @IsString()
  @IsIn(ALLOWED_VOICE_CALL_OUTCOMES, {
    message: 'Invalid call outcome value.',
  })
  outcome?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  employeeNotes?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  summary?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(36)
  assignedEmployeeId?: string | null;
}

export class UpdateVoiceCampaignDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  objective?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  campaignType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  segment?: string;

  @IsOptional()
  @IsDateString()
  scheduleAt?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5)
  maxRetries?: number;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(1440)
  retryDelayMinutes?: number;
}
