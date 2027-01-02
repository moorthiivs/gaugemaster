import { Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

/** Last used running number of a company, per kind of number and period. */
@Entity('number_sequences')
@Unique('UQ_number_sequences', ['companyId', 'kind', 'periodKey'])
export class NumberSequence {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  companyId: string;

  @Column({ type: 'varchar' })
  kind: string;

  @Column({ type: 'varchar' })
  periodKey: string;

  @Column({ type: 'integer' })
  lastNumber: number;
}
