import test from "node:test";
import assert from "node:assert/strict";
import { autoFillColumns, findSpecLimitMismatches, mismatchRowNames, fillBlankSpecLimits, fillBlankSpecLimitsInBlocks, getSpecLimitKind, isRowToleranceColumn, setSpecLimitAutoFill, syncSpecLimits } from "./specLimitAutoFill";
import { applyPastedValuesToRows, mirrorSiblingTableSpecs } from "./tableClipboardHelper";
import { evaluateCanvasRowFormulas } from "./formulaEngine";

const table = (limitType = "text"): any[] => [
  { id: "sl_no", label: "SL.NO.", type: "sl_no" },
  { id: "required_dimension", label: "REQUIRED DIMENSION", type: "text" },
  { id: "specification", label: "SPECIFICATION", type: "text" },
  { id: "mintol", label: "MinTol", type: limitType, role: "METADATA", decimal_places: 2 },
  { id: "maxtol", label: "Maxtol", type: limitType, role: "METADATA", decimal_places: 2 },
  { id: "actual_dimension", label: "ACTUAL DIMENSION", type: "reading", role: "READING" },
  { id: "judgement", label: "JUDGEMENT", type: "status", role: "JUDGEMENT" },
];

const type = (row: any, texts: string[], cols = table()) => {
  for (const text of texts) {
    const previous = row.specification;
    row.specification = text;
    syncSpecLimits(row, cols, "specification", previous, 3);
  }
  return [row.mintol ?? "", row.maxtol ?? ""];
};
const keystrokes = (text: string) => [...text].map((_, i) => text.slice(0, i + 1));

test("fills min and max from each specification in the template", () => {
  assert.deepEqual(type({}, ["50-0.05/+0.2"]), ["49.95", "50.20"]);
  assert.deepEqual(type({}, ["50±0.05"]), ["49.95", "50.05"]);
  assert.deepEqual(type({}, ["50+0.05/-0"]), ["50.00", "50.05"]);
  assert.deepEqual(type({}, ["50.6+0.5/-0.5"]), ["50.10", "51.10"]);
  assert.deepEqual(type({}, ["35.035-0.02/-0.01"]), ["35.015", "35.025"]);
});

test("accepts +/- and an unsigned zero limit", () => {
  for (const s of ["50+/-0.05", "50 +/- 0.05 mm", "50+／-0.05", "Shaft Ø50+/-0.05"]) {
    assert.deepEqual(type({}, [s]), ["49.95", "50.05"], s);
  }
  for (const s of ["50+0.05/0", "50 +0.05 / 0", "50+0.05/0.00"]) assert.deepEqual(type({}, [s]), ["50.00", "50.05"], s);
  assert.deepEqual(type({}, ["50-0.05/0"]), ["49.95", "50.00"]);
  // Not specifications: a fraction, and a second limit that is missing its sign
  for (const s of ["10/0", "50+0.05/0.02"]) assert.deepEqual(type({}, [s]), ["", ""], s);

  const judge = (specification: string, actual: string) =>
    evaluateCanvasRowFormulas({ specification, actual_dimension: actual }, table(), 0.02, 3).judgement;
  assert.deepEqual([judge("50+/-0.05", "49.96"), judge("50+/-0.05", "49.94")], ["PASS", "FAIL"]);
  assert.deepEqual([judge("50+0.05/0", "50.04"), judge("50+0.05/0", "49.99")], ["PASS", "FAIL"]);
});

test("typing character by character ends at the same limits", () => {
  for (const s of ["50-0.05/+0.2", "50±0.05", "50+0.05/-0", "50+/-0.05", "50+0.05/0"]) {
    assert.deepEqual(type({}, keystrokes(s)), type({}, [s]));
  }
});

test("one-sided limits fill one side and replace old auto values", () => {
  assert.deepEqual(type({}, ["50±0.05", "0.003 Max"]), ["", "0.003"]);
});

test("a bare dimension or description never creates or erases typed limits", () => {
  assert.deepEqual(type({}, ["50"]), ["", ""]);
  assert.deepEqual(type({ mintol: "22.00", maxtol: "22.10" }, ["50", "Visual check"]), ["22.00", "22.10"]);
  assert.deepEqual(type({}, ["50±0.05", ""]), ["", ""]);
});

test("editing other cells keeps a manual override", () => {
  const row: any = { specification: "50±0.05", mintol: "49.90", maxtol: "50.05", actual_dimension: "50.01" };
  syncSpecLimits(row, table(), "actual_dimension", "", 3);
  assert.equal(row.mintol, "49.90");
});

test("loading fills blanks only, and skips merged rows and formula cells", () => {
  const rows: any[] = [
    { specification: "50±0.05", mintol: "49.90" },
    { specification: "50±0.05", is_merged: true },
    { specification: "50±0.05", cellFormulas: { mintol: "=1" } },
  ];
  fillBlankSpecLimitsInBlocks([{ type: "split_row", children: [{ type: "table_grid", auto_fill_spec_limits: true, columns: table(), rows }] }]);
  assert.deepEqual([rows[0].mintol, rows[0].maxtol], ["49.90", "50.05"]);
  assert.equal(rows[1].mintol, undefined);
  assert.equal(rows[2].mintol, undefined);
});

test("tolerance bands, readings and engine limit ids are not treated as spec limits", () => {
  for (const c of [
    { id: "a", label: "Min Tolerance", type: "number" },
    { id: "mintol", label: "MinTol", type: "tolerance" },
    { id: "b", label: "Min", type: "reading" },
    { id: "max_reading", label: "Max Reading", type: "reading" },
    { id: "lower_limit", label: "Lower Limit", type: "number" },
    { id: "mintol", label: "MinTol", type: "formula", formula: "=C1" },
  ]) assert.equal(getSpecLimitKind(c), null, c.label);
  assert.equal(getSpecLimitKind({ id: "col_1", label: "Min Tol (mm)", type: "text" }), "min");
});

test("pasting a column of specifications fills every row", () => {
  const { updatedRows } = applyPastedValuesToRows({
    rows: [{ point_number: 1 }], columns: table(), colId: "specification", startRowIndex: 0,
    clipboardText: "50±0.05\n50-0.05/+0.2", autoFillSpecLimits: true,
  } as any);
  assert.deepEqual(updatedRows.map((r: any) => [r.mintol, r.maxtol]), [["49.95", "50.05"], ["49.95", "50.20"]]);
});

test("filled limits never count as a reading, whatever the column type", () => {
  for (const kind of ["text", "number", "reading"]) {
    for (const formula of [undefined, "IF(AND(actual_dimension>=mintol,actual_dimension<=maxtol),\"PASS\",\"FAIL\")"]) {
      const cols = table(kind);
      cols[6] = { ...cols[6], formula };
      const run = (actual: string) =>
        evaluateCanvasRowFormulas(fillBlankSpecLimits({ specification: "50-0.05/+0.2", actual_dimension: actual }, cols), cols, 0.02, 3).judgement;
      assert.deepEqual([run(""), run("50.15"), run("50.25"), run("49.90")], ["-", "PASS", "FAIL", "FAIL"], `${kind} ${formula}`);
    }
  }
});

test("a limit typed by hand in MinTol or MaxTol never becomes the row tolerance", () => {
  const cols = [...table(), { id: "tolerance_mm", label: "Tolerance (mm)", type: "number" }, { id: "t", label: "T", type: "tolerance" }];
  assert.equal(isRowToleranceColumn("mintol", cols), false);
  assert.equal(isRowToleranceColumn("maxtol", cols), false);
  // Real tolerance columns still set it
  for (const id of ["tolerance", "tol", "tolerance_mm", "t"]) assert.equal(isRowToleranceColumn(id, cols), true, id);
  assert.equal(isRowToleranceColumn("actual_dimension", cols), false);
});

// Columns as saved in the IN-HOUSE GAUGE VARIABLE template: Maxtol carries the TOLERANCE role
const savedTable = (judgementFormula?: string): any[] => [
  { id: "point_number", label: "Sl.No.", type: "sl_no" },
  { id: "required_dimension", label: "REQUIRED DIMENSION", type: "text", role: "READING" },
  { id: "specification", label: "Specification", type: "text", role: "NOMINAL", semanticRole: "SPECIFICATION" },
  { id: "mintol", label: "MinTol", type: "text", role: "INPUT", semanticRole: "INPUT" },
  { id: "maxtol", label: "Maxtol", type: "text", role: "TOLERANCE", semanticRole: "SPECIFICATION" },
  { id: "actual_dimension", label: "Actual Dimension", type: "reading", role: "READING" },
  { id: "judgement", label: "JUDGEMENT", type: "status", role: "JUDGEMENT", formula: judgementFormula },
];

test("a Maxtol text column with the TOLERANCE role is filled", () => {
  const cols = savedTable();
  assert.deepEqual(type({}, ["50-0.05/+0.2"], cols), ["49.950", "50.200"]);
  assert.equal(isRowToleranceColumn("maxtol", cols), false);
});

test("a filled Maxtol with the TOLERANCE role is not read as a +/- band", () => {
  for (const formula of [undefined, "=IF(AND(actual_dimension >= mintol, actual_dimension <= maxtol), 'PASS', 'FAIL')"]) {
    const cols = savedTable(formula);
    const run = (actual: string) =>
      evaluateCanvasRowFormulas(fillBlankSpecLimits({ specification: "50-0.05/+0.2", actual_dimension: actual }, cols), cols, 0.02, 3);
    assert.deepEqual(["", "50.15", "50.25", "49.90", "60"].map((a) => run(a).judgement), ["-", "PASS", "FAIL", "FAIL", "FAIL"], String(formula));
    assert.deepEqual([run("50.15").lower_limit, run("50.15").upper_limit], [49.95, 50.2], String(formula));
  }
});

const switchTable = (auto_fill_spec_limits?: boolean, rows: any[] = [{ specification: "50±0.05" }]): any => ({
  type: "table_grid", columns: savedTable(), rows, ...(auto_fill_spec_limits === undefined ? {} : { auto_fill_spec_limits }),
});
const limits = (row: any) => [row.mintol, row.maxtol];

test("the table switch is off unless it is turned on", () => {
  for (const [value, expected] of [[true, ["49.950", "50.050"]], [undefined, [undefined, undefined]], [false, [undefined, undefined]]] as const) {
    const edited = switchTable(value);
    syncSpecLimits(edited.rows[0], autoFillColumns(edited), "specification", "", 3);
    assert.deepEqual(limits(edited.rows[0]), expected, `edited, ${value}`);
    const opened = switchTable(value);
    fillBlankSpecLimitsInBlocks([opened]);
    assert.deepEqual(limits(opened.rows[0]), expected, `opened, ${value}`);
  }
});

test("with the switch off nothing is filled, changed or cleared", () => {
  const typed = switchTable(false);
  syncSpecLimits(typed.rows[0], autoFillColumns(typed), "specification", "", 3);
  assert.deepEqual(limits(typed.rows[0]), [undefined, undefined]);

  const opened = switchTable(false);
  fillBlankSpecLimitsInBlocks([opened, { type: "split_row", children: [opened] }]);
  assert.deepEqual(limits(opened.rows[0]), [undefined, undefined]);

  const kept = switchTable(false, [{ specification: "", mintol: "49.950", maxtol: "50.050" }]);
  syncSpecLimits(kept.rows[0], autoFillColumns(kept), "specification", "50±0.05", 3);
  assert.deepEqual(limits(kept.rows[0]), ["49.950", "50.050"]);
});

test("the switch also covers pasting and copying from a sibling table", () => {
  const cols = savedTable();
  const paste = (autoFillSpecLimits?: boolean) =>
    applyPastedValuesToRows({ rows: [{ point_number: 1 }], columns: cols, colId: "specification", startRowIndex: 0, clipboardText: "50±0.05", autoFillSpecLimits } as any).updatedRows.map(limits);
  assert.deepEqual([paste(true), paste(), paste(false)], [[["49.950", "50.050"]], [[undefined, undefined]], [[undefined, undefined]]]);

  const mirror = (autoFill?: boolean) =>
    mirrorSiblingTableSpecs([{ point_number: 1, specification: "50±0.05" } as any], [{ point_number: 1 } as any], cols, 0.02, 3, "mm", autoFill).updatedRows.map(limits);
  assert.deepEqual([mirror(true), mirror(), mirror(false)], [[["49.950", "50.050"]], [[undefined, undefined]], [[undefined, undefined]]]);
});

test("limits are still not read as a +/- band when the switch is off", () => {
  const table = switchTable(false);
  const row = { specification: "50", mintol: "49.95", maxtol: "50.05", actual_dimension: "60" };
  assert.equal(evaluateCanvasRowFormulas(row, table.columns, 0.02, 3).judgement, "FAIL");
});

test("turning the switch on fills blank cells only, turning it off keeps values", () => {
  const table = switchTable(false, [{ specification: "50±0.05", mintol: "49.90" }]);
  const on = setSpecLimitAutoFill(table, true, 3);
  assert.equal(on.auto_fill_spec_limits, true);
  assert.deepEqual(limits(on.rows[0]), ["49.90", "50.050"]);
  assert.deepEqual(limits(table.rows[0]), ["49.90", undefined], "the original table is not mutated");
  const off = setSpecLimitAutoFill(on, false, 3);
  assert.equal(off.auto_fill_spec_limits, false);
  assert.deepEqual(limits(off.rows[0]), ["49.90", "50.050"]);
});

const mismatchRows = () => [
  { point_number: 1, specification: "50±0.05", mintol: "49.95", maxtol: "50.050" }, // same value, other decimals
  { point_number: 2, specification: "60±0.05", mintol: "49.950", maxtol: "50.050" }, // both differ
  { point_number: 3, specification: "50±0.05", mintol: "49.90" }, // one typed over, one blank
  { point_number: 4, specification: "50±0.05" }, // blank
  { point_number: 5, specification: "50", mintol: "49.90", maxtol: "50.10" }, // no stated tolerance
  { is_merged: true, specification: "60±0.05", mintol: "1", maxtol: "2" }, // statement row
];

test("finds each limit that does not match the specification, with the value expected", () => {
  assert.deepEqual(findSpecLimitMismatches(switchTable(true, mismatchRows()), 3), {
    1: { mintol: "59.950", maxtol: "60.050" },
    2: { mintol: "49.950" },
  });
});

test("reports no mismatch while the table switch is off", () => {
  assert.deepEqual(findSpecLimitMismatches(switchTable(false, mismatchRows()), 3), {});
  assert.deepEqual(findSpecLimitMismatches(switchTable(undefined, mismatchRows()), 3), {});
});

test("a mismatch is gone once the specification is retyped", () => {
  const table = switchTable(true, [{ specification: "60±0.05", mintol: "49.950", maxtol: "50.050" }]);
  syncSpecLimits(table.rows[0], autoFillColumns(table), "specification", "50±0.05", 3);
  assert.deepEqual(findSpecLimitMismatches(table, 3), {});
});

test("names the mismatched rows by the number shown in the table", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ point_number: i + 11 }));
  const named = (...indexes: number[]) => mismatchRowNames({ rows }, Object.fromEntries(indexes.map((i) => [i, {}])));
  assert.equal(named(1), "row 12");
  assert.equal(named(1, 3), "rows 12 and 14");
  assert.equal(named(0, 1, 3), "rows 11, 12 and 14");
  assert.equal(named(0, 1, 2, 3, 4, 5, 6), "rows 11, 12, 13, 14 and 3 more");
  assert.equal(mismatchRowNames({ rows: [{}, {}] }, { 1: {} }), "row 2");
});

test("a different decimals setting does not turn filled limits into mismatches", () => {
  for (const [filledWith, checkedWith] of [[3, 4], [4, 3], [2, 4], [4, 2]]) {
    for (const specification of ["50±0.0005", "50-0.05/+0.2", "35.0355±0.00025"]) {
      const table = switchTable(true, [{ specification }]);
      fillBlankSpecLimitsInBlocks([table], filledWith);
      assert.deepEqual(findSpecLimitMismatches(table, checkedWith), {}, `${specification}, ${filledWith} then ${checkedWith}`);
    }
  }
});
