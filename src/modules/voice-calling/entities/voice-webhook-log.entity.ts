import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('voice_webhook_logs')
@Index('IDX_voice_webhook_logs_eventId', ['eventId'], { unique: true })
export class VoiceWebhookLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 30 })
  provider!: string;

  @Column({ type: 'varchar', length: 160, unique: true })
  eventId!: string;

  @Column({ type: 'varchar', length: 80 })
  eventType!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  payloadHash?: string | null;

  @CreateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  processedAt?: Date | null;
}
