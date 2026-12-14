import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index, ManyToOne, JoinColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';
import { CrmTag } from './crm-tag.entity';
import { CrmContact } from './crm-contact.entity';

@Entity('crm_contact_tags')
@Index('UQ_crm_contact_tags_tag_contact', ['tagId', 'contactId'], { unique: true })
@Index('IDX_crm_contact_tags_contactId', ['contactId'])
@Index('IDX_crm_contact_tags_tagId', ['tagId'])
export class CrmContactTag {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 36 })
  tagId!: string;

  @Column({ type: 'varchar', length: 36 })
  contactId!: string;

  @ManyToOne(() => CrmTag, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tagId' })
  tag?: CrmTag;

  @ManyToOne(() => CrmContact, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'contactId' })
  contact?: CrmContact;

  @CreateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  createdAt?: Date | null;
}
