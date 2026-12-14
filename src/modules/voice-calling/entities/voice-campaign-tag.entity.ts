import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index, ManyToOne, JoinColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import { CrmTag } from '../../crm/entities/crm-tag.entity';
import { VoiceCampaign } from './voice-campaign.entity';

@Entity('voice_campaign_tags')
@Index('UQ_voice_campaign_tags_tag_campaign', ['tagId', 'campaignId'], { unique: true })
@Index('IDX_voice_campaign_tags_campaignId', ['campaignId'])
@Index('IDX_voice_campaign_tags_tagId', ['tagId'])
export class VoiceCampaignTag {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 36 })
  tagId!: string;

  @Column({ type: 'varchar', length: 36 })
  campaignId!: string;

  @ManyToOne(() => CrmTag, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tagId' })
  tag?: CrmTag;

  @ManyToOne(() => VoiceCampaign, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'campaignId' })
  campaign?: VoiceCampaign;

  @CreateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  createdAt?: Date | null;
}
