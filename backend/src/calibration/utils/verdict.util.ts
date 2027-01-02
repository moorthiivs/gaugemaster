import { BadRequestException } from '@nestjs/common';
import { evaluateRowMetrology, isBlankValue, recalculateCalibrationLayoutBlocks } from './formula-engine.util';

export type Verdict = 'PASS' | 'FAIL' | 'CONDITIONAL';

interface Measurements {
  layout_blocks?: any[] | null;
  calibration_points?: any[] | null;
  status_rule_type?: string | null;
  status_formula?: string | null;
  standard_columns_config?: Record<string, any> | null;
  custom_columns?: any[] | null;
}

const NO_READINGS = 'No readings have been entered. Enter at least one measured reading before saving the calibration.';
const NOTHING_JUDGED = 'No reading has been judged yet. Enter at least one measured reading with its limits before saving the calibration.';

/**
 * Calculates the verdict from the measured readings. This is the only source of a calculated
 * verdict: whatever the browser sends as verdict, status or error is ignored.
 * Rows left blank are allowed (not every step applies to every gauge) but never count as passed,
 * and a calibration without any measured row is refused.
 */
export function judgeMeasurements<T extends Measurements>(data: T): T & { verdict: Verdict } {
  const usesTables = Array.isArray(data.layout_blocks) && data.layout_blocks.length > 0;
  return usesTables ? judgeTables(data) : judgePoints(data);
}

function judgeTables<T extends Measurements>(data: T): T & { verdict: Verdict } {
  let result: ReturnType<typeof recalculateCalibrationLayoutBlocks>;
  try {
    result = recalculateCalibrationLayoutBlocks(data.layout_blocks!);
  } catch (e: any) {
    throw new BadRequestException(`The calibration tables could not be calculated: ${e?.message || e}`);
  }
  const judged = result.passCount + result.failCount > 0 || result.overallVerdict === 'CONDITIONAL';
  if (!judged) throw new BadRequestException(NOTHING_JUDGED);
  return { ...data, layout_blocks: result.layoutBlocks, verdict: result.overallVerdict };
}

const toNumber = (value: any): number | undefined => {
  if (isBlankValue(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

function judgePoints<T extends Measurements>(data: T): T & { verdict: Verdict } {
  const points = Array.isArray(data.calibration_points) ? data.calibration_points : [];
  // Rows that were added but never filled in used to be stored as 0 / 0
  const untouched = points.every((p) => !toNumber(p?.nominal) && !toNumber(p?.ascending_reading) && !toNumber(p?.descending_reading));
  if (untouched) throw new BadRequestException(NO_READINGS);

  const judged = points.map((p, i) => judgePoint(p, i, data));
  if (!judged.some((p) => p.status)) throw new BadRequestException(NO_READINGS);
  return {
    ...data,
    calibration_points: judged,
    verdict: judged.some((p) => p.status === 'FAIL') ? 'FAIL' : 'PASS',
  };
}

function judgePoint(point: any, index: number, data: Measurements): any {
  const ascending = toNumber(point?.ascending_reading);
  if (ascending === undefined) return { ...point, error: undefined, status: undefined };

  const name = `Point ${point.point_number ?? index + 1}`;
  const nominal = toNumber(point.nominal) ?? 0;
  const descending = toNumber(point.descending_reading);
  const average = descending === undefined ? ascending : (ascending + descending) / 2;
  const tolerance = toNumber(point.tolerance) ?? 0;

  const row: Record<string, any> = { nominal, actual: ascending, ascending, descending, average, tolerance };
  const columns: any[] = [
    { id: 'nominal', label: 'Nominal', type: 'nominal' },
    { id: 'actual', label: 'Actual', type: 'reading' },
    { id: 'ascending', label: 'Ascending', type: 'number' },
    { id: 'descending', label: 'Descending', type: 'number' },
    { id: 'average', label: 'Average', type: 'number' },
    { id: 'tolerance', label: 'Tolerance', type: 'tolerance' },
    { id: 'error', label: 'Error', type: 'number' },
  ];
  for (const col of data.custom_columns || []) {
    if (!col?.id || col.type === 'formula') continue;
    const field = point.customFields?.[col.id];
    row[col.id] = field && typeof field === 'object' ? field.value : field;
    columns.push({ id: col.id, label: col.name, type: 'text' });
  }
  const calculate = (formula: string) => evaluateRowMetrology(formula, row, tolerance, 6, columns);

  let error = parseFloat((average - nominal).toFixed(6));
  const errorFormula =
    data.standard_columns_config?.error?.customFormula ||
    data.custom_columns?.find((c) => c?.type === 'formula' && /^error$/i.test(c.name || ''))?.customFormula;
  if (errorFormula?.trim()) {
    const value = parseFloat(calculate(errorFormula));
    if (!Number.isFinite(value)) throw new BadRequestException(`${name}: the error formula could not be calculated`);
    error = value;
  }
  row.error = error;

  let status: 'PASS' | 'FAIL';
  if (data.status_rule_type === 'custom_formula' && data.status_formula?.trim()) {
    const value = calculate(data.status_formula).trim().toUpperCase();
    if (!/^(PASS|OK|TRUE|FAIL|NOT OK|FALSE)$/.test(value)) {
      throw new BadRequestException(`${name}: the judgement formula could not be calculated`);
    }
    status = /^(PASS|OK|TRUE)$/.test(value) ? 'PASS' : 'FAIL';
  } else {
    if (!(tolerance > 0)) {
      throw new BadRequestException(`${name} has a reading but no tolerance. Enter the tolerance so it can be judged.`);
    }
    status = Math.abs(error) <= tolerance + 1e-9 ? 'PASS' : 'FAIL';
  }
  return { ...point, error, status };
}
