import { Column, Entity, PrimaryColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('voice_stt_usage_counters')
export class VoiceSttUsageCounter {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  scope!: string;

  @Column({ type: 'float', default: 0 })
  usedSeconds!: number;

  @Column({ type: 'text', default: '{}' })
  activeLeasesJson!: string;

  @Column({ type: 'integer', default: 0 })
  totalSessionsStarted!: number;

  @Column({
    type: dateColumnType(),
    nullable: false,
    default: () => 'CURRENT_TIMESTAMP',
    transformer: DateTransformer,
  })
  updatedAt?: Date | null;
}
