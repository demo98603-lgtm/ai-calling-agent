import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn } from 'typeorm';
import { dateColumnType, jsonColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('voice_campaigns')
export class VoiceCampaign {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 150 })
  name!: string;

  @Column({ type: 'varchar', length: 80, default: 'all_leads' })
  segment!: string;

  @Column({ type: 'varchar', length: 30, default: 'draft' })
  status!: 'draft' | 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';

  @Column({ type: 'text', nullable: true })
  description?: string | null;

  @Column({ type: 'varchar', length: 80, default: 'Lead Qualification' })
  objective!: string;

  @Column({ type: 'varchar', length: 40, default: 'One-Time Campaign' })
  campaignType!: string;

  @Column({ type: 'int', default: 0 })
  failedCount!: number;

  @Column({ type: jsonColumnType(), nullable: true })
  scriptConfig?: Record<string, unknown> | null;

  @Column({ type: jsonColumnType(), nullable: true })
  activityLog?: Array<{ action: string; at: string; details?: string }> | null;

  @Column({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  scheduleAt?: Date | null;

  @Column({ type: 'int', default: 2 })
  maxRetries!: number;

  @Column({ type: 'int', default: 60 })
  retryDelayMinutes!: number;

  @Column({ type: jsonColumnType(), default: '[]' })
  targetContactIds!: string[];

  @Column({ type: jsonColumnType(), default: '[]' })
  optOutContactIds!: string[];

  @Column({ type: 'int', default: 0 })
  completedCount!: number;

  @Column({ type: 'int', default: 0 })
  answeredCount!: number;

  @Column({ type: 'int', default: 0 })
  qualifiedCount!: number;

  @Column({ type: 'varchar', length: 36, nullable: true })
  createdById?: string | null;

  @CreateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  createdAt?: Date | null;

  @UpdateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  updatedAt?: Date | null;
}
