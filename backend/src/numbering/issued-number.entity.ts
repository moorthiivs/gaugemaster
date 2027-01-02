import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

/**
 * Register of every certificate and ULR number that was ever given out. Rows are never removed,
 * also not when the calibration is deleted, so the unique rule keeps a number from being used twice.
 */
@Entity('issued_numbers')
@Unique('UQ_issued_numbers', ['companyId', 'kind', 'number'])
export class IssuedNumber {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  companyId: string;

  @Column({ type: 'varchar' })
  kind: string;

  @Column({ type: 'varchar' })
  number: string;

  @CreateDateColumn({ type: 'timestamp' })
  issuedAt: Date;
}
