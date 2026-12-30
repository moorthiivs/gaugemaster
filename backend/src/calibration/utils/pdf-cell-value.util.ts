import { evaluateRowMetrology } from './formula-engine.util';

/** Resolves the text printed for one canvas table cell in the certificate PDF. */
export const resolvePdfCellValue = (
  row: any,
  col: any,
  tblTolerance: number = 0.02,
  tblDec: number = 3,
  rIdx?: number,
  columns: any[] = [],
): string => {
  if (!row || !col) return '-';

  const rawCell = row[col.id];
  const colIdLower = String(col.id || '').toLowerCase().trim();
  const colType = String(col.type || '').toLowerCase().trim();
  const colRole = String(col.role || '').toUpperCase().trim();
  const colLabelLower = String(col.label || '').toLowerCase().trim();

  const dec =
    col.decimal_places ??
    col.decimalPrecision ??
    tblDec;

  // 1. Point / Serial No (never match general METADATA or custom columns)
  const isPointNo =
    colIdLower === 'point_number' ||
    colIdLower === 'sl_no' ||
    colIdLower === 'sino' ||
    colIdLower === 'sr_no' ||
    colIdLower === 'srno' ||
    colIdLower === 'pt' ||
    colIdLower === 'item_no' ||
    colRole === 'POINT_NUMBER' ||
    colRole === 'SL_NO' ||
    /^(sl|sr|item)[\._\s]*no$/i.test(colLabelLower) ||
    /^(point|pt)[\._\s]*no$/i.test(colLabelLower);

  if (isPointNo) {
    const pt =
      rawCell !== undefined && rawCell !== null && String(rawCell).trim() !== ''
        ? rawCell
        : row.point_number ??
          row.sl_no ??
          (rIdx !== undefined ? rIdx + 1 : undefined);
    return pt !== undefined && pt !== null && String(pt).trim() !== '' ? String(pt) : '-';
  }

  // 2. Status / Judgement
  const isStatusCol =
    colType === 'status' ||
    colRole === 'JUDGEMENT' ||
    (colType !== 'text' &&
      (/judg|verdict|status|decision|acceptance/i.test(colIdLower) ||
        /judg|verdict|status/i.test(colLabelLower)));

  if (isStatusCol) {
    const isManualJudgement = Boolean(col.isManualJudgement) || col.judgementMode === 'manual';
    const effectiveStatusFormula =
      (row._cellFormulas && row._cellFormulas[col.id]) ||
      (row.cellFormulas && row.cellFormulas[col.id]) ||
      (typeof rawCell === 'string' && rawCell.trim().startsWith('=') ? rawCell : undefined) ||
      col.customFormula ||
      col.formula;
    const canEvalStatusFormula =
      !isManualJudgement &&
      typeof effectiveStatusFormula === 'string' &&
      effectiveStatusFormula.trim().length > 0;

    const trimmedRaw = rawCell !== undefined && rawCell !== null ? String(rawCell).trim() : '';
    if (trimmedRaw !== '' && !trimmedRaw.startsWith('=') && (trimmedRaw !== '-' || !canEvalStatusFormula)) {
      return trimmedRaw;
    }

    const fallbackStatus = row.judgement ?? row.status ?? row.verdict ?? row.result;
    const trimmedFallback =
      fallbackStatus !== undefined && fallbackStatus !== null ? String(fallbackStatus).trim() : '';
    if (trimmedFallback !== '' && (trimmedFallback !== '-' || !canEvalStatusFormula)) {
      return trimmedFallback;
    }

    if (canEvalStatusFormula) {
      const fRes = evaluateRowMetrology(effectiveStatusFormula, row, tblTolerance, dec, columns, col);
      if (fRes !== undefined && fRes !== null && String(fRes).trim() !== '') {
        return String(fRes).trim();
      }
      if (trimmedRaw === '-' || trimmedFallback === '-') {
        return '-';
      }
    }
    return 'OK';
  }

  // 3. Nominal Specification
  const isNominalCol =
    colType === 'nominal' ||
    colRole === 'SPECIFICATION' ||
    colIdLower === 'nominal' ||
    colIdLower === 'nom' ||
    colIdLower === 'nominal_value' ||
    colIdLower === 'std_spec' ||
    colIdLower === 'std_value';

  if (isNominalCol) {
    const rawNom =
      rawCell !== undefined && rawCell !== null && String(rawCell).trim() !== ''
        ? rawCell
        : row.nominal_value !== undefined && row.nominal_value !== null && String(row.nominal_value).trim() !== ''
        ? row.nominal_value
        : row.nominal !== undefined && row.nominal !== null && String(row.nominal).trim() !== '' && row.nominal !== 0 && row.nominal !== '0'
        ? row.nominal
        : row.nom ?? row.std_spec ?? row.std_value ?? row.nominal;

    if (rawNom !== undefined && rawNom !== null && String(rawNom).trim() !== '' && rawNom !== '-') {
      const strNom = String(rawNom).trim();
      const p = parseFloat(strNom);
      if (!isNaN(p) && /^[+-]?\d+(\.\d+)?$/.test(strNom)) {
        return dec === 0 ? String(Math.round(p)) : p.toFixed(dec);
      }
      return strNom;
    }
    return '-';
  }

  // 4. Specification / Required Dimension / Text
  const isSpecCol =
    colType === 'text' ||
    colIdLower === 'required_dimension' ||
    colIdLower === 'specification' ||
    colIdLower === 'description' ||
    /spec|dimension/i.test(colLabelLower);

  if (isSpecCol) {
    // Only the required dimension, specification and description may borrow each other's text.
    // Any other blank cell stays blank, so a missing reading never prints as a measured value.
    const isMeasured = /actual|observed|measur/i.test(`${colIdLower} ${colLabelLower}`);
    let fallbackText: any = undefined;
    if (colIdLower === 'description') {
      fallbackText = row.description;
    } else if (!isMeasured && (colIdLower === 'required_dimension' || /dimension/i.test(colLabelLower))) {
      fallbackText = row.required_dimension || row.specification;
    } else if (!isMeasured && (colIdLower === 'specification' || /spec/i.test(colLabelLower))) {
      fallbackText = row.specification || row.required_dimension;
    }
    const textVal =
      rawCell !== undefined && rawCell !== null && String(rawCell).trim() !== ''
        ? rawCell
        : fallbackText;
    if (textVal !== undefined && textVal !== null && String(textVal).trim() !== '') {
      return String(textVal);
    }
    if (colType === 'text') return '-';
  }

  // 5. Formula Column (explicit formula, customFormula, cellFormulas, or =prefix)
  const effectiveFormula =
    (row._cellFormulas && row._cellFormulas[col.id]) ||
    (row.cellFormulas && row.cellFormulas[col.id]) ||
    (typeof rawCell === 'string' && rawCell.trim().startsWith('=') ? rawCell : undefined) ||
    col.customFormula ||
    col.formula;

  const hasFormula =
    colType === 'formula' ||
    (typeof effectiveFormula === 'string' && effectiveFormula.trim().length > 0);

  if (hasFormula) {
    if (
      rawCell !== undefined &&
      rawCell !== null &&
      String(rawCell).trim() !== '' &&
      !(typeof rawCell === 'string' && rawCell.trim().startsWith('='))
    ) {
      const strCell = String(rawCell).trim();
      const p = parseFloat(strCell);
      if (!isNaN(p) && /^[+-]?\d+(\.\d+)?$/.test(strCell)) {
        return dec === 0 ? String(Math.round(p)) : p.toFixed(dec);
      }
      return strCell;
    }
    if (effectiveFormula && typeof effectiveFormula === 'string' && effectiveFormula.trim().length > 0) {
      const fRes = evaluateRowMetrology(effectiveFormula, row, tblTolerance, dec, columns, col);
      if (fRes !== undefined && fRes !== null && String(fRes).trim() !== '') {
        return String(fRes).trim();
      }
    }
    return '-';
  }

  // 6. General Cell Value (Readings, Trials, Numbers, Custom Text)
  if (rawCell !== undefined && rawCell !== null && String(rawCell).trim() !== '') {
    const strVal = String(rawCell).trim();
    if (strVal === '-') return '-';
    const p = parseFloat(strVal);
    if (!isNaN(p) && /^[+-]?\d+(\.\d+)?$/.test(strVal)) {
      return dec === 0 ? String(Math.round(p)) : p.toFixed(dec);
    }
    return strVal;
  }

  if (colIdLower.includes('actual') && row.actual_dimension) return String(row.actual_dimension);
  if (colIdLower.includes('required') && row.required_dimension) return String(row.required_dimension);
  if ((colIdLower === 'tolerance' || colIdLower === 'tol') && row.tolerance !== undefined && row.tolerance !== null) return String(row.tolerance);

  return '-';
};
