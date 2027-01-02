import { BadRequestException } from '@nestjs/common';
import { judgeMeasurements } from './verdict.util';

const canvas = (...rows: any[]) => [
  {
    id: 'b1',
    type: 'table_grid',
    tolerance: 0.02,
    columns: [
      { id: 'nominal', label: 'Nominal', type: 'nominal' },
      { id: 'reading', label: 'Reading', type: 'reading' },
      { id: 'status', label: 'Judgement', type: 'status' },
    ],
    rows,
  },
];
const point = (nominal: number, ascending_reading?: any, extra: any = {}) => ({
  nominal, ascending_reading, tolerance: 0.02, error: 0, status: 'PASS', ...extra,
});
const grid = (points: any[], extra: any = {}) => judgeMeasurements({ calibration_points: points, ...extra });

describe('Bug 6: blank readings are never a PASS', () => {
  it.each([
    ['nothing at all', {}],
    ['empty lists', { layout_blocks: [], calibration_points: [] }],
    ['a template table without readings', { layout_blocks: canvas({ nominal: 10 }, { nominal: 20, reading: '-' }) }],
    ['grid points without readings', { calibration_points: [point(10), point(20, null), point(30, '')] }],
    ['untouched grid points, all zero', { calibration_points: [point(0, 0), point(0, 0)] }],
    ['a judgement that is neither pass nor fail', {
      layout_blocks: [{
        type: 'table_grid',
        columns: [{ id: 'check', label: 'Check', type: 'text' }, { id: 'status', label: 'Judgement', type: 'status', isManualJudgement: true }],
        rows: [{ check: 'Visual', status: 'N/A' }],
      }],
    }],
  ])('refuses %s', (_, data) => {
    expect(() => judgeMeasurements(data as any)).toThrow(BadRequestException);
  });

  it('judges the measured rows and ignores rows left blank on purpose', () => {
    expect(judgeMeasurements({ layout_blocks: canvas({ nominal: 10, reading: 10.01 }, { nominal: 250 }) }).verdict).toBe('PASS');
    const r = grid([point(10, 10.01), point(250)]);
    expect(r.verdict).toBe('PASS');
    expect(r.calibration_points![1].status).toBeUndefined();
  });

  it('accepts a real zero reading', () => {
    expect(grid([point(0, 0), point(10, 10)]).verdict).toBe('PASS');
  });
});

describe('Bug 7: the server calculates the verdict of grid calibrations', () => {
  it('fails an out-of-tolerance point although the browser says PASS and error 0', () => {
    const r = grid([point(10, 12)]);
    expect(r.verdict).toBe('FAIL');
    expect(r.calibration_points![0]).toMatchObject({ error: 2, status: 'FAIL' });
  });

  it('uses the average when there is a descending reading', () => {
    expect(grid([point(10, 10.03, { descending_reading: 9.99 })]).verdict).toBe('PASS');
    expect(grid([point(10, 10.03, { descending_reading: 10.03 })]).verdict).toBe('FAIL');
  });

  it('passes a point exactly on the limit', () => {
    expect(grid([point(10, 10.02)]).verdict).toBe('PASS');
  });

  it('refuses a measured point without a tolerance', () => {
    expect(() => grid([point(10, 12, { tolerance: 0 })])).toThrow(/tolerance/i);
  });

  it('applies a custom status formula, and refuses one it cannot calculate', () => {
    const rule = (status_formula: string) => ({ status_rule_type: 'custom_formula', status_formula });
    expect(grid([point(10, 10.5)], rule('=IF(ABS(Actual - Nominal) <= 1, "PASS", "FAIL")')).verdict).toBe('PASS');
    expect(grid([point(10, 12)], rule('=IF(ABS(Actual - Nominal) <= 1, "PASS", "FAIL")')).verdict).toBe('FAIL');
    expect(() => grid([point(10, 12)], rule('=Nonsense_Column'))).toThrow(BadRequestException);
  });

  it('measures the tables, not leftover grid points, when a template is used', () => {
    const r = judgeMeasurements({ layout_blocks: canvas({ nominal: 10, reading: 10 }), calibration_points: [point(10, 99)] });
    expect(r.verdict).toBe('PASS');
  });
});
