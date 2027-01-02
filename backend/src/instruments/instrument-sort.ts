import { getMetadataArgsStorage } from 'typeorm';
import { Instrument } from './instrument.entity';

/**
 * Turns the client's sort choice into one that is safe to put in a query:
 * only real instrument columns are accepted, anything else sorts by serial number.
 */
export function resolveInstrumentSort(
  sortBy?: string,
  sortOrder?: string,
): { column: string; direction: 'ASC' | 'DESC' } {
  const isColumn = getMetadataArgsStorage()
    .filterColumns(Instrument)
    .some((column) => column.propertyName === sortBy);
  return {
    column: isColumn ? sortBy! : 'sino',
    direction: String(sortOrder).toUpperCase() === 'DESC' ? 'DESC' : 'ASC',
  };
}
