import { resolvePdfCellValue } from './pdf-cell-value.util';

describe('resolvePdfCellValue', () => {
  const row = { required_dimension: '20.5407', specification: '16.999', description: 'GO' };

  it.each([
    ['master_sl_no', 'Master Sl.no'],
    ['deviation', 'DEVIATION'],
    ['mintol', 'MinTol'],
    ['actual_dimension', 'ACTUAL DIMENSION'],
  ])('prints "-" for a blank %s cell instead of another column value', (id, label) => {
    expect(resolvePdfCellValue({ ...row, [id]: '' }, { id, label, type: 'text' })).toBe('-');
  });

  it('still falls back for the required dimension, specification and description columns', () => {
    expect(resolvePdfCellValue(row, { id: 'req', label: 'REQUIRED DIMENSION', type: 'text' })).toBe('20.5407');
    expect(resolvePdfCellValue({ required_dimension: '5' }, { id: 'specification', label: 'Spec', type: 'text' })).toBe('5');
    expect(resolvePdfCellValue(row, { id: 'description', label: 'Description', type: 'text' })).toBe('GO');
  });

  it('prints typed values unchanged and does not treat a "status" text column as a judgement', () => {
    expect(resolvePdfCellValue({ deviation: '0.001' }, { id: 'deviation', label: 'DEVIATION', type: 'text' })).toBe('0.001');
    expect(resolvePdfCellValue({ status: '' }, { id: 'status', label: '0.02mm New', type: 'text' })).toBe('-');
    expect(resolvePdfCellValue({}, { id: 'status', label: 'Status', type: 'status' })).toBe('OK');
  });
});
