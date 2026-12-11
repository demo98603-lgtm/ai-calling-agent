import { Entity, PrimaryGeneratedColumn, Column, UpdateDateColumn } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('voice_agent_settings')
export class VoiceAgentSettings {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 100, default: 'Aarav - Jainam Travel Assistant' })
  agentName!: string;

  @Column({ type: 'varchar', length: 30, default: 'bolna' })
  provider!: 'bolna' | 'twilio' | 'plivo';

  @Column({ type: 'varchar', length: 120, default: 'elevenlabs-indian-english-male' })
  voiceId!: string;

  @Column({ type: 'varchar', length: 120, default: 'Aarav (Warm Indian English / Hindi / Gujarati)' })
  voiceName!: string;

  @Column({ type: jsonColumnType(), default: '["en","hi","gu","ar","gu-en","hi-en"]' })
  supportedLanguages!: string[];

  @Column({ type: 'float', default: 1.0 })
  speakingSpeed!: number;

  @Column({
    type: 'text',
    default:
      'Namaste! I am Aarav, the AI travel assistant for Jainam Tours & Travellers. How may I help you plan your trip today?',
  })
  greetingMessage!: string;

  @Column({
    type: 'text',
    default: 'Jainam Tours & Travellers — Domestic & International Holiday Packages, Honeymoon, Family & Group Tours.',
  })
  businessInfo!: string;

  @Column({ type: 'varchar', length: 10, default: '09:00' })
  workingHoursStart!: string;

  @Column({ type: 'varchar', length: 10, default: '21:00' })
  workingHoursEnd!: string;

  @Column({ type: 'varchar', length: 60, default: 'Asia/Kolkata' })
  timezone!: string;

  @Column({ type: 'int', default: 900 })
  maxCallDurationSeconds!: number;

  @Column({ type: 'boolean', default: true })
  recordingConsentRequired!: boolean;

  @Column({
    type: 'text',
    default: 'For quality and training purposes, this call may be recorded. Is that okay with you?',
  })
  recordingConsentPrompt!: string;

  @Column({ type: 'boolean', default: true })
  autoTransferOnLowConfidence!: boolean;

  @Column({ type: 'boolean', default: true })
  dndCheckEnabled!: boolean;

  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  @Column({ type: jsonColumnType(), nullable: true })
  extraConfig?: Record<string, unknown> | null;

  @UpdateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  updatedAt?: Date | null;
}
