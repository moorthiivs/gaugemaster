import {
  parseSpecification,
  tokenizeFormula,
  parseFormulaAST,
  evaluateAST,
  buildRowEvaluationContext,
  evaluateRowMetrology,
  isBlankValue,
  validateFormulaSyntax,
  validateTemplateBlockFormulas,
  recalculateCalibrationLayoutBlocks,
} from './formula-engine.util';

describe('Authoritative Metrology & Formula Engine (Backend)', () => {
  describe('Specification Parser', () => {
    it.each([
      ['50+/-0.05', 49.95, 50.05],
      ['50 +/- 0.05 mm', 49.95, 50.05],
      ['50+0.05/0', 50, 50.05],
      ['50-0.05/0', 49.95, 50],
    ])('parses %s', (text, lower, upper) => {
      const parsed = parseSpecification(text);
      expect(parsed.isValid).toBe(true);
      expect(parsed.nominal).toBe(50);
      expect(parsed.lowerLimit).toBe(lower);
      expect(parsed.upperLimit).toBe(upper);
    });

    it('should parse symmetric tolerance (13±0.01)', () => {
      const parsed = parseSpecification('Shaft Dist 13±0.01');
      expect(parsed.isValid).toBe(true);
      expect(parsed.nominal).toBe(13);
      expect(parsed.lowerTolerance).toBe(-0.01);
      expect(parsed.upperTolerance).toBe(0.01);
      expect(parsed.lowerLimit).toBe(12.99);
      expect(parsed.upperLimit).toBe(13.01);
    });

    it('should parse dual asymmetric tolerance (Ø35.035-0.02/-0.01)', () => {
      const parsed = parseSpecification('Shaft Ø35.035-0.02/-0.01');
      expect(parsed.isValid).toBe(true);
      expect(parsed.nominal).toBe(35.035);
      expect(parsed.lowerTolerance).toBe(-0.02);
      expect(parsed.upperTolerance).toBe(-0.01);
      expect(parsed.lowerLimit).toBe(35.015);
      expect(parsed.upperLimit).toBe(35.025);
    });

    it('should parse dual asymmetric tolerance with positive and negative limits (10+0.02/-0.01)', () => {
      const parsed = parseSpecification('10+0.02/-0.01');
      expect(parsed.isValid).toBe(true);
      expect(parsed.nominal).toBe(10);
      expect(parsed.lowerTolerance).toBe(-0.01);
      expect(parsed.upperTolerance).toBe(0.02);
      expect(parsed.lowerLimit).toBe(9.99);
      expect(parsed.upperLimit).toBe(10.02);
    });

    it('should parse single negative-only tolerance (50.0-0.005)', () => {
      const parsed = parseSpecification('50.0-0.005');
      expect(parsed.isValid).toBe(true);
      expect(parsed.nominal).toBe(50.0);
      expect(parsed.lowerTolerance).toBe(-0.005);
      expect(parsed.upperTolerance).toBe(0);
      expect(parsed.lowerLimit).toBe(49.995);
      expect(parsed.upperLimit).toBe(50.0);
    });

    it('should parse Max limit specification (0.003Max)', () => {
      const parsed = parseSpecification('Flatness 0.003Max');
      expect(parsed.isValid).toBe(true);
      expect(parsed.isMaxLimit).toBe(true);
      expect(parsed.lowerLimit).toBe(0);
      expect(parsed.upperLimit).toBe(0.003);
    });
  });

  describe('AST Tokenizer and Parser', () => {
    it('should tokenize arithmetic and functions correctly', () => {
      const { tokens, error } = tokenizeFormula('AVERAGE(t1, t2) - nominal');
      expect(error).toBeUndefined();
      expect(tokens.map((t) => t.type)).toEqual([
        'IDENTIFIER',
        'LPAREN',
        'IDENTIFIER',
        'COMMA',
        'IDENTIFIER',
        'RPAREN',
        'OPERATOR',
        'IDENTIFIER',
        'EOF',
      ]);
    });

    it('should reject dangerous code injection (eval, Function, process)', () => {
      const r1 = parseFormulaAST('eval("1+1")');
      expect(r1.ast).toBeNull();
      expect(r1.error).toContain('Security error');

      const r2 = parseFormulaAST('process.exit()');
      expect(r2.ast).toBeNull();
      expect(r2.error).toContain('Security error');
    });

    it('should parse nested expressions and IF statement', () => {
      const res = parseFormulaAST('IF(ABS(actual - nominal) <= tolerance, "PASS", "FAIL")');
      expect(res.ast).not.toBeNull();
      expect(res.ast?.type).toBe('FunctionCall');
      if (res.ast?.type === 'FunctionCall') {
        expect(res.ast.name).toBe('IF');
        expect(res.ast.args.length).toBe(3);
      }
    });
  });

  describe('AST Evaluator', () => {
    it('should evaluate arithmetic and mathematical functions', () => {
      const ast = parseFormulaAST('ROUND(SQRT(16) * 2.5 + ABS(-5), 2)').ast!;
      const result = evaluateAST(ast, {});
      expect(result).toBe(15);
    });

    it('should evaluate multi-argument statistical functions (AVERAGE, MIN, MAX, SUM)', () => {
      const ctx = { t1: 10.1, t2: 10.2, t3: 10.3 };
      const astAvg = parseFormulaAST('AVERAGE(t1, t2, t3)').ast!;
      expect(evaluateAST(astAvg, ctx)).toBeCloseTo(10.2, 5);

      const astSum = parseFormulaAST('SUM(t1, t2, t3)').ast!;
      expect(evaluateAST(astSum, ctx)).toBeCloseTo(30.6, 5);

      const astMin = parseFormulaAST('MIN(t1, t2, t3)').ast!;
      expect(evaluateAST(astMin, ctx)).toBe(10.1);

      const astMax = parseFormulaAST('MAX(t1, t2, t3)').ast!;
      expect(evaluateAST(astMax, ctx)).toBe(10.3);
    });

    it('should handle division by zero as Infinity without crashing', () => {
      const ast = parseFormulaAST('10 / 0').ast!;
      const result = evaluateAST(ast, {});
      expect(result).toBe(Infinity);
    });
  });

  describe('Strict Blank Handling & Propagation', () => {
    it('should correctly identify blanks vs numeric 0', () => {
      expect(isBlankValue(undefined)).toBe(true);
      expect(isBlankValue(null)).toBe(true);
      expect(isBlankValue('')).toBe(true);
      expect(isBlankValue('-')).toBe(true);
      expect(isBlankValue('   ')).toBe(true);

      expect(isBlankValue(0)).toBe(false);
      expect(isBlankValue('0')).toBe(false);
      expect(isBlankValue('0.000')).toBe(false);
    });

    it('should return "-" when reading is blank in evaluateRowMetrology', () => {
      const row = {
        point_number: 1,
        nominal: 25.0,
        tolerance: 0.02,
        reading: '', // Blank reading!
      };

      const resErr = evaluateRowMetrology('actual - nominal', row, 0.02, 3);
      expect(resErr).toBe('-');

      const resStatus = evaluateRowMetrology(
        'IF(ABS(actual - nominal) <= tolerance, "PASS", "FAIL")',
        row,
        0.02,
        3,
      );
      expect(resStatus).toBe('-');
    });

    it('should NOT treat numeric 0 as blank', () => {
      const row = {
        point_number: 1,
        nominal: 0.0,
        tolerance: 0.01,
        reading: 0.0,
      };

      const resErr = evaluateRowMetrology('actual - nominal', row, 0.01, 3);
      expect(resErr).toBe('+0.000');

      const resStatus = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        row,
        0.01,
        3,
      );
      expect(resStatus).toBe('PASS');
    });
  });

  describe('Asymmetric Tolerances in Metrology Evaluation', () => {
    it('should accurately judge asymmetric tolerance bounds (+0.02 / -0.01)', () => {
      const rowPass = {
        specificationText: 'Shaft 10.000+0.02/-0.01',
        reading: 10.015, // +0.015 is within [-0.01, +0.02]
      };
      const passResult = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        rowPass,
      );
      expect(passResult).toBe('PASS');

      const rowFailUpper = {
        specificationText: 'Shaft 10.000+0.02/-0.01',
        reading: 10.025, // +0.025 exceeds +0.02
      };
      const failUpperResult = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        rowFailUpper,
      );
      expect(failUpperResult).toBe('FAIL');

      const rowFailLower = {
        specificationText: 'Shaft 10.000+0.02/-0.01',
        reading: 9.985, // -0.015 is below -0.01
      };
      const failLowerResult = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        rowFailLower,
      );
      expect(failLowerResult).toBe('FAIL');
    });

    it('should correctly evaluate legacy regex formulas with asymmetric limits', () => {
      const row = {
        specificationText: 'Shaft 10.000+0.02/-0.01',
        reading: 10.018,
      };
      // Legacy formula format: "IF(error <= tolerance, PASS, FAIL)"
      const res = evaluateRowMetrology('IF(error <= tolerance, PASS, FAIL)', row);
      expect(res).toBe('PASS');
    });

    it('should respect explicit lower_limit and upper_limit defined on row', () => {
      const rowInSpec = {
        lower_limit: 35.015,
        upper_limit: 35.025,
        actual_dimension: 35.020,
      };
      const passResult = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        rowInSpec,
      );
      expect(passResult).toBe('PASS');

      const rowOutOfSpec = {
        lower_limit: 35.015,
        upper_limit: 35.025,
        actual_dimension: 35.028,
      };
      const failResult = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        rowOutOfSpec,
      );
      expect(failResult).toBe('FAIL');
    });

    it('should correctly evaluate Max Limit specifications (e.g. 0.003Max)', () => {
      const rowPass = {
        specificationText: '0.003Max',
        reading: 0.0025,
      };
      expect(evaluateRowMetrology('IF(actual <= upper_limit, "PASS", "FAIL")', rowPass)).toBe('PASS');

      const rowFail = {
        specificationText: '0.003Max',
        reading: 0.0035,
      };
      expect(evaluateRowMetrology('IF(actual <= upper_limit, "PASS", "FAIL")', rowFail)).toBe('FAIL');
    });

    it('should correctly evaluate range specifications (e.g. 12.000 - 12.018)', () => {
      const rowPass = {
        specificationText: '12.000 - 12.018',
        reading: 12.010,
      };
      expect(evaluateRowMetrology('IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")', rowPass)).toBe('PASS');

      const rowFail = {
        specificationText: '12.000 - 12.018',
        reading: 12.022,
      };
      expect(evaluateRowMetrology('IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")', rowFail)).toBe('FAIL');
    });
  });

  describe('Multi-trial Averaging and Error Calculation', () => {
    it('should calculate AVERAGE across trials and format deviation with sign', () => {
      const row = {
        nominal: 20.0,
        t1: 20.002,
        t2: 20.004,
        t3: 20.006,
      };

      const avgRes = evaluateRowMetrology('AVERAGE(t1, t2, t3)', row, 0.02, 3);
      expect(avgRes).toBe('20.004');

      const errRes = evaluateRowMetrology('actual - nominal', row, 0.02, 3);
      expect(errRes).toBe('+0.004');
    });
  });

  describe('Template & Formula Validation Gate', () => {
    it('should validate valid formulas successfully', () => {
      expect(validateFormulaSyntax('reading - nominal').valid).toBe(true);
      expect(validateFormulaSyntax('=AVERAGE(t1, t2, t3)').valid).toBe(true);
      expect(validateFormulaSyntax('IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")').valid).toBe(true);
    });

    it('should reject formulas with syntax errors or dangerous injections', () => {
      expect(validateFormulaSyntax('reading +').valid).toBe(false);
      expect(validateFormulaSyntax('eval("1+1")').valid).toBe(false);
      expect(validateFormulaSyntax('process.exit(1)').valid).toBe(false);
      expect(validateFormulaSyntax('Function("return 1")()').valid).toBe(false);
    });

    it('should validate template blocks and identify broken formulas', () => {
      const validBlocks = [
        {
          type: 'table_grid',
          title: 'Dimensions',
          columns: [
            { id: 'nominal', label: 'Nominal' },
            { id: 'reading', label: 'Reading' },
            { id: 'error', label: 'Error', formula: 'reading - nominal' },
          ],
          rows: [{ nominal: 10, reading: 10.002 }],
        },
      ];
      expect(validateTemplateBlockFormulas(validBlocks).valid).toBe(true);

      const invalidBlocks = [
        {
          type: 'table_grid',
          title: 'Dimensions',
          columns: [
            { id: 'error', label: 'Error', formula: 'reading + * 5' },
          ],
        },
      ];
      const check = validateTemplateBlockFormulas(invalidBlocks);
      expect(check.valid).toBe(false);
      expect(check.errors.length).toBeGreaterThan(0);
      expect(check.errors[0]).toContain('Dimensions Column "Error" formula');
    });
  });

  describe('Plunger Dial & Sl.No. Limit Corruption Regressions', () => {
    it('ignores sl_no column mistyped as nominal and discards stale sl_no±tol limits when explicit nominal exists', () => {
      const row = {
        sl_no: 2,
        nominal: '0.010',
        reading: '0.010',
        tolerance: 0.005,
        lower_limit: 1.995,
        upper_limit: 2.005,
      };
      const cols = [
        { id: 'sl_no', label: 'Parameter / Sl no', type: 'nominal' },
        { id: 'nominal', label: 'Nominal Value', type: 'nominal' },
        { id: 'reading', label: 'DRO / Height Master Reading', type: 'reading' },
        { id: 'error', label: 'Error', type: 'formula', formula: 'reading - nominal' },
      ];
      const ctx = buildRowEvaluationContext(row, cols, 0.005, 3);
      expect(ctx.nom).toBeCloseTo(0.01, 6);
      expect(ctx.lowerLimit).toBeCloseTo(0.005, 6);
      expect(ctx.upperLimit).toBeCloseTo(0.015, 6);

      const errVal = evaluateRowMetrology('reading - nominal', row, 0.005, 3, cols);
      expect(Number(errVal)).toBeCloseTo(0, 6);

      const statusVal = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        row,
        0.005,
        3,
        cols,
      );
      expect(statusVal).toBe('PASS');
    });

    it('preserves explicit row lower_limit/upper_limit when no explicit nominal or spec exists (rowInSpec)', () => {
      const cols = [
        { id: 'actual_dimension', label: 'Actual Dimension', type: 'reading' },
      ];
      const inSpec = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        { lower_limit: 35.015, upper_limit: 35.025, actual_dimension: 35.020 },
        0,
        3,
        cols,
      );
      const outSpec = evaluateRowMetrology(
        'IF(actual >= lower_limit && actual <= upper_limit, "PASS", "FAIL")',
        { lower_limit: 35.015, upper_limit: 35.025, actual_dimension: 35.030 },
        0,
        3,
        cols,
      );
      expect(inSpec).toBe('PASS');
      expect(outSpec).toBe('FAIL');
    });

    it('recalculateCalibrationLayoutBlocks passes Plunger Dial when Summary Judgement is PASS even with stale direction limits and reference tables', () => {
      const blocks = [
        {
          id: 'cw_dir',
          type: 'table_grid',
          tableKey: 't1',
          title: 'Clock wise Direction',
          tolerance: 0.005,
          decimal_places: 3,
          columns: [
            { id: 'sl_no', label: 'Parameter / Sl no', type: 'nominal' },
            { id: 'nominal', label: 'Nominal Value', type: 'nominal' },
            { id: 'reading', label: 'DRO / Height Master Reading', type: 'reading' },
            { id: 'error', label: 'Error', type: 'formula', formula: 'reading - nominal' },
          ],
          rows: [
            { sl_no: 1, nominal: '0.000', reading: '0.000', lower_limit: 0.995, upper_limit: 1.005, status: 'FAIL' },
            { sl_no: 2, nominal: '0.010', reading: '0.010', lower_limit: 1.995, upper_limit: 2.005, status: 'FAIL' },
            { sl_no: 10, nominal: '0.090', reading: '-', lower_limit: 9.995, upper_limit: 10.005, status: 'FAIL' },
          ],
        },
        {
          id: 'ccw_dir',
          type: 'table_grid',
          tableKey: 't2',
          title: 'Counter Clockwise Direction',
          tolerance: 0.005,
          decimal_places: 3,
          columns: [
            { id: 'sl_no', label: 'Parameter / Sl no', type: 'nominal' },
            { id: 'nominal', label: 'Nominal Value', type: 'nominal' },
            { id: 'reading', label: 'DRO / Height Master Reading', type: 'reading' },
            { id: 'error', label: 'Error', type: 'formula', formula: 'reading - nominal' },
          ],
          rows: [
            { sl_no: 1, nominal: '0.000', reading: '0.000', lower_limit: 0.995, upper_limit: 1.005, status: 'FAIL' },
            { sl_no: 2, nominal: '0.010', reading: '0.010', lower_limit: 1.995, upper_limit: 2.005, status: 'FAIL' },
          ],
        },
        {
          id: 'eval_summary',
          type: 'table_grid',
          tableKey: 't3',
          title: 'Evaluation Summary & Limits of Error (IS 2092:1983)',
          tolerance: 0.01,
          decimal_places: 3,
          columns: [
            { id: 'parameter', label: 'Parameter', type: 'text' },
            { id: 'limit_of_error', label: 'Limit Of Error', type: 'nominal' },
            { id: 'observed_error', label: 'Observed Error', type: 'reading' },
            {
              id: 'judgement',
              label: 'Judgement',
              type: 'status',
              role: 'JUDGEMENT',
              formula: 'IF(observed_error <= limit_of_error, "PASS", "FAIL")',
            },
          ],
          rows: [
            { parameter: 'Sensitivity 0.002Dial', limit_of_error: '0.001', observed_error: '0.000', judgement: 'PASS' },
            { parameter: 'Repeatability', limit_of_error: '0.002', observed_error: '0.000', judgement: 'PASS' },
            {
              parameter: 'Total Error',
              limit_of_error: '0.010',
              observed_error: '0.000',
              judgement: 'PASS',
              cellFormulas: { observed_error: '=MAX(t1.error) + MAX(t2.error)' },
            },
          ],
        },
        {
          id: 'ref_limits',
          type: 'table_grid',
          title: 'Limits of Error (IS 2092:1983 Reference)',
          isReference: true,
          columns: [
            { id: 'requirement', label: 'Requirement', type: 'text' },
            { id: 'dial_002', label: '0.002 Dial Gauge', type: 'text' },
          ],
          rows: [{ requirement: 'Sensitivity', dial_002: '0.001' }],
        },
      ];

      const res = recalculateCalibrationLayoutBlocks(blocks);
      expect(res.overallVerdict).toBe('PASS');
      expect(res.failCount).toBe(0);
      expect(res.passCount).toBe(3);
      expect(res.layoutBlocks[0].columns[0].type).toBe('sl_no');
      expect(res.layoutBlocks[0].rows[1].status).toBeUndefined();
      expect(res.layoutBlocks[0].rows[1].lower_limit).toBeCloseTo(0.005, 6);
      expect(res.layoutBlocks[0].rows[1].upper_limit).toBeCloseTo(0.015, 6);
      expect(Number(res.layoutBlocks[2].rows[2].observed_error)).toBeCloseTo(0, 6);
    });

    it('still evaluates legacy tables without Judgement columns via numeric limits', () => {
      const legacyBlocks = [
        {
          id: 'legacy_tbl',
          type: 'table_grid',
          title: 'Legacy Calibration Points',
          tolerance: 0.005,
          decimal_places: 3,
          columns: [
            { id: 'sl_no', label: 'Sl.No.', type: 'sl_no' },
            { id: 'nominal', label: 'Nominal', type: 'nominal' },
            { id: 'reading', label: 'Reading', type: 'reading' },
          ],
          rows: [
            { sl_no: 1, nominal: 0.010, reading: 0.010 },
            { sl_no: 2, nominal: 0.020, reading: 0.028 },
          ],
        },
      ];
      const res = recalculateCalibrationLayoutBlocks(legacyBlocks);
      expect(res.overallVerdict).toBe('FAIL');
      expect(res.failCount).toBe(1);
      expect(res.passCount).toBe(1);
    });
  });

  describe('Single-Reading Tables Referencing ISBLANK(avg) Without avg Column', () => {
    const buildFlatnessBlocks = (actualVal: string) => [
      {
        id: 'split_1',
        type: 'split_row',
        children: [
          {
            id: 'table_2',
            type: 'table_grid',
            title: 'Flatness of the anvils',
            tolerance: 0.001,
            decimal_places: 4,
            columns: [
              { id: 'std_spec', role: 'SPECIFICATION', type: 'nominal', label: 'Std spec.' },
              { id: 'actual', role: 'READING', type: 'reading', label: 'Actual' },
              { id: 'error', role: 'CALCULATED', type: 'formula', label: 'Error', formula: 'actual - std_spec' },
              {
                id: 'judge',
                role: 'JUDGEMENT',
                type: 'status',
                label: 'Judge.',
                formula: 'IF(ISBLANK(avg), "-", IF(ABS(error) <= tolerance, "PASS", "FAIL"))',
              },
            ],
            rows: [{ std_spec: '0.0000', actual: actualVal }],
          },
        ],
      },
    ];

    it('evaluates PASS when a single-reading table without avg column has reading within tolerance', () => {
      const res = recalculateCalibrationLayoutBlocks(buildFlatnessBlocks('0.0010'));
      const flatnessRow = res.layoutBlocks[0].children[0].rows[0];

      expect(res.overallVerdict).toBe('PASS');
      expect(res.passCount).toBe(1);
      expect(res.failCount).toBe(0);
      expect(flatnessRow.error).toBe('+0.0010');
      expect(flatnessRow.judge).toBe('PASS');
      expect(flatnessRow.status).toBe('PASS');
      expect(flatnessRow.judgement).toBe('PASS');
    });

    it('evaluates FAIL when a single-reading table without avg column exceeds tolerance', () => {
      const res = recalculateCalibrationLayoutBlocks(buildFlatnessBlocks('0.0020'));
      const flatnessRow = res.layoutBlocks[0].children[0].rows[0];

      expect(res.overallVerdict).toBe('FAIL');
      expect(res.failCount).toBe(1);
      expect(flatnessRow.judge).toBe('FAIL');
      expect(flatnessRow.status).toBe('FAIL');
    });

    it('preserves "-" when the single reading is genuinely blank or "-"', () => {
      const resBlank = recalculateCalibrationLayoutBlocks(buildFlatnessBlocks(''));
      expect(resBlank.layoutBlocks[0].children[0].rows[0].judge).toBe('-');

      const resDash = recalculateCalibrationLayoutBlocks(buildFlatnessBlocks('-'));
      expect(resDash.layoutBlocks[0].children[0].rows[0].judge).toBe('-');
    });

    it('still keeps "-" for tables WITH an explicit avg column when trial inputs are blank', () => {
      const anvilBlocks = [
        {
          id: 'table_1',
          type: 'table_grid',
          title: 'Calibration measuring anvils',
          tolerance: 0.005,
          decimal_places: 3,
          columns: [
            { id: 'sl_no', role: 'METADATA', type: 'number', label: 'SL.NO.' },
            { id: 'std_value', role: 'NOMINAL', type: 'number', label: 'Std.value in mm' },
            { id: 'read_1', role: 'READING', type: 'reading', label: '1' },
            { id: 'read_2', role: 'READING', type: 'reading', label: '2' },
            { id: 'read_3', role: 'READING', type: 'reading', label: '3' },
            { id: 'read_4', role: 'READING', type: 'reading', label: '4' },
            { id: 'read_5', role: 'READING', type: 'reading', label: '5' },
            { id: 'avg', role: 'CALCULATED', type: 'formula', label: 'Avg', formula: '(read_1 + read_2 + read_3 + read_4 + read_5) / 5' },
            { id: 'deviation', role: 'CALCULATED', type: 'formula', label: 'Deviation Error in mm', formula: 'avg - std_value' },
            { id: 'judgement', role: 'JUDGEMENT', type: 'status', label: 'Judgement', formula: 'IF(ISBLANK(avg), "-", IF(ABS(error) <= tolerance, "PASS", "FAIL"))' },
          ],
          rows: [
            { sl_no: '1', std_value: '25.000', read_1: '', read_2: '', read_3: '', read_4: '', read_5: '', avg: '-', deviation: '-', judgement: '-' },
            { sl_no: '2', std_value: '27.500', read_1: '27.500', read_2: '27.500', read_3: '27.500', read_4: '27.500', read_5: '27.500', avg: '-', deviation: '-', judgement: '-' },
          ],
        },
      ];

      const res = recalculateCalibrationLayoutBlocks(anvilBlocks);
      expect(res.layoutBlocks[0].rows[0].judgement).toBe('-');
      expect(res.layoutBlocks[0].rows[1].avg).toBe('27.500');
      expect(res.layoutBlocks[0].rows[1].judgement).toBe('PASS');
    });
  });

  describe('Manually entered columns without a formula', () => {
    const build = (dev: any, row: any = {}, extraCols: any[] = []) => [
      {
        id: 'table_1',
        type: 'table_grid',
        tolerance: 0.002,
        decimal_places: 3,
        columns: [
          { id: 'required_dimension', type: 'text', label: 'REQUIRED DIMENSION' },
          { id: 'actual_dimension', type: 'text', label: 'ACTUAL DIMENSION' },
          { id: 'deviation', label: 'DEVIATION', ...dev },
          ...extraCols,
          { id: 'judgemet', type: 'status', role: 'JUDGEMENT', label: 'Judgemet', judgementMode: 'manual', isManualJudgement: true },
        ],
        rows: [
          {
            required_dimension: 'V Block Difference 0.005',
            actual_dimension: '0.004',
            specification: '16.999',
            nominal: 16.999,
            deviation: '0.001',
            judgemet: 'OK',
            ...row,
          },
        ],
      },
    ];
    const save = (blocks: any[]) => recalculateCalibrationLayoutBlocks(blocks).layoutBlocks[0].rows[0];

    it.each(['text', 'reading', 'nominal', 'number'])('keeps the typed deviation for a %s column', (type) => {
      expect(save(build({ type })).deviation).toBe('0.001');
    });

    it.each(['error', 'avg', 'average'])('keeps a typed %s column', (id) => {
      const row = save(build({ type: 'text' }, { [id]: '0.007' }, [{ id, type: 'number', label: id }]));
      expect(row[id]).toBe('0.007');
    });

    it('still calculates formula columns, with and without formula text', () => {
      expect(save(build({ type: 'formula', formula: 'actual - nominal' })).deviation).toBe('-0.001');
      expect(save(build({ type: 'formula' })).deviation).toBe('-0.001');
      expect(save(build({ role: 'CALCULATED' })).deviation).toBe('-0.001');
    });

    it('still calculates a single cell that has its own formula', () => {
      expect(save(build({ type: 'text' }, { cellFormulas: { deviation: 'actual - nominal' } })).deviation).toBe('-0.001');
    });

    it('does not let a calculated error column overwrite a typed deviation', () => {
      const row = save(build({ type: 'text' }, {}, [{ id: 'error', type: 'formula', label: 'ERROR', formula: 'actual - nominal' }]));
      expect(row.error).toBe('-0.001');
      expect(row.deviation).toBe('0.001');
    });
  });

  describe('Hidden values that do not match what the user sees', () => {
    const run = (columns: any[], rows: any[], extra: any = {}) =>
      recalculateCalibrationLayoutBlocks([{ id: 't', type: 'table_grid', tolerance: 0.005, decimal_places: 3, columns, rows, ...extra }]);
    const manualCols = [
      { id: 'required_dimension', type: 'text', label: 'REQUIRED DIMENSION' },
      { id: 'actual_dimension', type: 'text', label: 'ACTUAL DIMENSION' },
      { id: 'deviation', type: 'text', label: 'DEVIATION' },
      { id: 'judgemet', type: 'status', role: 'JUDGEMENT', label: 'Judgemet', isManualJudgement: true },
    ];
    const stale = { specification: '16.999', nominal: 16.999, nom: 16.999, lower_limit: 16.997, upper_limit: 17.001, judgemet: 'OK' };

    it.each(['V Block Difference 0.005', 'BY VISUAL', ''])('drops a stale hidden specification when "%s" is shown', (shown) => {
      const row = run(manualCols, [{ ...stale, required_dimension: shown, actual_dimension: '0.004', deviation: '0.001' }]).layoutBlocks[0].rows[0];
      expect(row.specification).toBeUndefined();
      expect(row.nominal).not.toBe(16.999);
      expect(row.upper_limit).toBeLessThan(1);
      expect(row.deviation).toBe('0.001');
    });

    it('keeps a hidden specification that a calculated column still needs', () => {
      const cols = [manualCols[0], { id: 'actual', type: 'reading', label: 'ACTUAL' }, { id: 'deviation', type: 'formula', label: 'DEVIATION', formula: 'actual - nominal' }];
      const row = run(cols, [{ specification: '10.000', nominal: 10, required_dimension: 'Shaft Dia', actual: '10.002' }]).layoutBlocks[0].rows[0];
      expect(row.deviation).toBe('+0.002');
    });

    it('keeps typed limits in a text column whose id is "status"', () => {
      const cols = [
        { id: 'nominal', type: 'nominal', label: 'Measured length' },
        { id: 'reading', type: 'text', label: '0.01mm New' },
        { id: 'status', type: 'text', label: '0.02mm New' },
      ];
      const row = run(cols, [{ nominal: '0.000', reading: '±0.010', status: '±0.020' }], { title: 'Acceptance criteria' }).layoutBlocks[0].rows[0];
      expect(row.status).toBe('±0.020');
    });

    it('checks a summary row against its own limit when there is no judgement column', () => {
      const cols = [
        { id: 'parameter', type: 'text', label: 'Parameter' },
        { id: 'limit_of_error', type: 'text', label: 'Limit of Error' },
        { id: 'observed_error', type: 'reading', label: 'Observed Error' },
      ];
      const verdict = (observed_error: string) => run(cols, [{ parameter: 'Total Error', limit_of_error: '0.010', observed_error }]).overallVerdict;
      expect(verdict('-0.006')).toBe('PASS');
      expect(verdict('0.010')).toBe('PASS');
      expect(verdict('-0.011')).toBe('FAIL');
    });
  });

  it('does not read a Maxtol limit with the TOLERANCE role as a +/- band', () => {
    const columns = [
      { id: 'specification', label: 'Specification', type: 'text', role: 'NOMINAL' },
      { id: 'mintol', label: 'MinTol', type: 'text', role: 'INPUT' },
      { id: 'maxtol', label: 'Maxtol', type: 'text', role: 'TOLERANCE' },
      { id: 'actual_dimension', label: 'Actual Dimension', type: 'reading', role: 'READING' },
      { id: 'judgement', label: 'JUDGEMENT', type: 'status', role: 'JUDGEMENT' },
    ];
    const verdict = (actual: string) =>
      recalculateCalibrationLayoutBlocks([
        { type: 'table_grid', tolerance: 0.02, decimal_places: 3, columns, rows: [{ specification: '50±0.05', mintol: '49.950', maxtol: '50.050', actual_dimension: actual }] },
      ]).layoutBlocks[0].rows[0].judgement;
    expect(['50.04', '50.06', '60', '49.94'].map(verdict)).toEqual(['PASS', 'FAIL', 'FAIL', 'FAIL']);
  });
});
