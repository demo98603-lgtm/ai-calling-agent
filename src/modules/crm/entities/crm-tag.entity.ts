import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('crm_tags')
@Index('UQ_crm_tags_slug', ['slug'], { unique: true })
export class CrmTag {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 64 })
  name!: string;

  @Column({ type: 'varchar', length: 64, unique: true })
  slug!: string;

  @Column({ type: 'varchar', length: 16, default: '#2563eb' })
  color!: string;

  @CreateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  createdAt?: Date | null;

  @UpdateDateColumn({ type: dateColumnType(), nullable: true, transformer: DateTransformer })
  updatedAt?: Date | null;
}
