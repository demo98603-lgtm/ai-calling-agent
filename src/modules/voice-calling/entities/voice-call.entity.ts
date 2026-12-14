import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

export type VoiceProvider = 'bolna' | 'twilio' | 'plivo' | 'custom';
export type CallDirection = 'inbound' | 'outbound';
export type VoiceCallStatus =
  'initiated' | 'ringing' | 'in_progress' | 'completed' | 'missed' | 'failed' | 'transferred' | 'no_answer' | 'busy';

export type SupportedVoiceLanguage = 'en' | 'hi' | 'gu' | 'ar' | 'gu-en' | 'hi-en';

export type ConversationStage =
  | 'greeting'
  | 'purpose'
  | 'requirements'
  | 'details'
  | 'budget'
  | 'package_search'
  | 'package_compare'
  | 'package_explain'
  | 'objections'
  | 'quotation'
  | 'booking_info'
  | 'crm_sync'
  | 'whatsapp_share'
  | 'follow_up'
  | 'handover'
  | 'completed';

@Entity('voice_calls')
@Index('IDX_voice_calls_providerCallId', ['providerCallId'])
@Index('IDX_voice_calls_phoneE164', ['phoneE164'])
@Index('IDX_voice_calls_crmContactId', ['crmContactId'])
@Index('IDX_voice_calls_status', ['status'])
@Index('IDX_voice_calls_campaignId', ['campaignId'])
@Index('IDX_voice_calls_archivedAt', ['archivedAt'])
export class VoiceCall {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  providerCallId?: string | null;

  @Column({ type: 'varchar', length: 30, default: 'bolna' })
  provider!: VoiceProvider;

  @Column({ type: 'varchar', length: 20, default: 'inbound' })
  direction!: CallDirection;

  @Column({ type: 'varchar', length: 30, default: 'initiated' })
  status!: VoiceCallStatus;

  @Column({ type: 'varchar', length: 40 })
  phoneNumber!: string;

  @Column({ type: 'varchar', length: 40, nullable: true })
  phoneE164?: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  customerName?: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  crmContactId?: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  assignedEmployeeId?: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  campaignId?: string | null;

  @Column({ type: 'varchar', length: 20, default: 'en' })
  language!: SupportedVoiceLanguage;

  @Column({ type: 'varchar', length: 40, default: 'greeting' })
  conversationStage!: ConversationStage;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  startedAt?: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  answeredAt?: Date | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  endedAt?: Date | null;

  @Column({ type: 'int', default: 0 })
  durationSeconds!: number;

  @Column({ type: 'text', nullable: true })
  recordingUrl?: string | null;

  @Column({ type: 'boolean', default: false })
  recordingConsent!: boolean;

  @Column({ type: 'text', nullable: true })
  summary?: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  outcome?: string | null;

  @Column({ type: 'text', nullable: true })
  employeeNotes?: string | null;

  @Column({ type: jsonColumnType(), default: '{}' })
  extractedRequirements!: Record<string, unknown>;

  @Column({ type: jsonColumnType(), default: '[]' })
  recommendedPackageIds!: string[];

  @Column({ type: 'varchar', length: 36, nullable: true })
  selectedPackageId?: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  quotationId?: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  bookingId?: string | null;

  @Column({ type: 'varchar', length: 36, nullable: true })
  followUpId?: string | null;

  @Column({ type: 'boolean', default: false })
  whatsappShared!: boolean;

  @Column({ type: 'varchar', length: 36, nullable: true })
  transferredToEmployeeId?: string | null;

  @Column({ type: 'text', nullable: true })
  transferReason?: string | null;

  @Column({ type: jsonColumnType(), nullable: true })
  intelligenceData?: Record<string, unknown> | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  archivedAt?: Date | null;

  @CreateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  createdAt?: Date | null;

  @UpdateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  updatedAt?: Date | null;
}
