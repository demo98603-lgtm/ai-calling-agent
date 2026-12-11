import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('voice_call_transcripts')
@Index('IDX_voice_call_transcripts_callId', ['callId'])
export class VoiceCallTranscript {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 36 })
  callId!: string;

  @Column({ type: 'varchar', length: 20 })
  speaker!: 'ai' | 'customer' | 'employee' | 'system';

  @Column({ type: 'text' })
  text!: string;

  @Column({ type: 'varchar', length: 20, default: 'en' })
  language!: string;

  @Column({ type: 'varchar', length: 40, nullable: true })
  stage?: string | null;

  @Column({ type: 'float', nullable: true })
  confidence?: number | null;

  @Column({ type: 'int', default: 0 })
  timestampMs!: number;

  @CreateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  createdAt?: Date | null;
}
