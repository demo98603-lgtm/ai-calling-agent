import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import { dateColumnType } from '../../../common/utils/column-types';
import { DateTransformer } from '../../../common/transformers/date.transformer';

@Entity('voice_stream_nonces')
@Index('IDX_voice_stream_nonces_expiresAtMs', ['expiresAtMs'])
export class VoiceStreamNonce {
  @PrimaryColumn({ type: 'varchar', length: 96 })
  jti!: string;

  @Column({ type: 'varchar', length: 64 })
  callId!: string;

  @Column({ type: 'varchar', length: 64 })
  callSid!: string;

  @Column({ type: 'bigint' })
  expiresAtMs!: string | number;

  @Column({
    type: dateColumnType(),
    nullable: false,
    default: () => 'CURRENT_TIMESTAMP',
    transformer: DateTransformer,
  })
  consumedAt?: Date | null;
}
