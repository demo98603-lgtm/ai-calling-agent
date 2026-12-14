import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index, ManyToOne, JoinColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import { CrmTag } from '../../crm/entities/crm-tag.entity';
import { VoiceCall } from './voice-call.entity';

@Entity('voice_call_tags')
@Index('UQ_voice_call_tags_tag_call', ['tagId', 'callId'], { unique: true })
@Index('IDX_voice_call_tags_callId', ['callId'])
@Index('IDX_voice_call_tags_tagId', ['tagId'])
export class VoiceCallTag {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 36 })
  tagId!: string;

  @Column({ type: 'varchar', length: 36 })
  callId!: string;

  @ManyToOne(() => CrmTag, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tagId' })
  tag?: CrmTag;

  @ManyToOne(() => VoiceCall, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'callId' })
  call?: VoiceCall;

  @CreateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  createdAt?: Date | null;
}
