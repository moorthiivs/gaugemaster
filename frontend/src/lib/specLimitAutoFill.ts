/**
 * Fills "MinTol" / "MaxTol" style columns with the min and max limits worked out from the
 * specification typed in the same row, e.g. "50-0.05/+0.2" -> 49.95 and 50.2.
 */
import { parseSpecification } from "./specificationParser";

type LimitKind = "min" | "max";

const normalizeName = (value: unknown): string =>
  String(value ?? "")
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

const isBlank = (value: unknown): boolean => {
  const text = String(value ?? "").trim();
  return text === "" || text === "-";
};

// The formula engine already maintains these ids on every row.
const ENGINE_LIMIT_IDS = /^(lower|upper|min|max)_?limit$/i;

const matchKind = (name: string): LimitKind | null => {
  if (/^((min|minimum)(tol|limit|spec|specification)|(tol|limit|spec)(min|minimum)|lower(limit|spec))$/.test(name)) return "min";
  if (/^((max|maximum)(tol|limit|spec|specification)|(tol|limit|spec)(max|maximum)|upper(limit|spec))$/.test(name)) return "max";
  return null;
};

/**
 * Tells whether a column displays the min or max limit of the specification.
 * Columns the engine reads as a +/- tolerance band ("Tolerance" in the label, or a tolerance
 * type) are left out: writing an absolute limit there would widen the acceptance band.
 * The TOLERANCE role alone does not make a band: templates save it on "Maxtol" text columns.
 */
export function getSpecLimitKind(col: any): LimitKind | null {
  if (!col?.id || ENGINE_LIMIT_IDS.test(String(col.id))) return null;
  if (col.type === "tolerance" || /tolerance|tolarance/i.test(col.label || "")) return null;
  if (["formula", "status", "trial", "nominal"].includes(col.type)) return null;
  if (col.formula || col.customFormula) return null;
  return matchKind(normalizeName(col.label)) ?? matchKind(normalizeName(col.id));
}

/** Tells whether a value typed in the calibration screen is also the row's +/- tolerance. */
export function isRowToleranceColumn(colId: string, columns: any[] | undefined): boolean {
  if (colId === "tolerance" || colId === "tol") return true;
  const col = columns?.find((c) => c?.id === colId);
  // "MinTol" contains "tol" but holds a limit: 49.90 as a +/- tolerance would pass any reading
  if (getSpecLimitKind(col)) return false;
  return Boolean(col && (col.type === "tolerance" || /tolerance|tol/i.test(col.label || col.id || "")));
}

/** Tells whether a column is where the specification text is entered. */
function isSpecSourceColumn(col: any): boolean {
  if (!col?.id || getSpecLimitKind(col) || ENGINE_LIMIT_IDS.test(String(col.id))) return false;
  if (["formula", "status", "trial", "reading", "tolerance"].includes(col.type)) return false;
  if (col.role === "SPECIFICATION") return true;
  return [normalizeName(col.id), normalizeName(col.label)].some((name) =>
    /^(spec|specs|specification|specifications|stdspec|requireddimensions?|nominal)$/.test(name)
  );
}

function limitText(specText: unknown, kind: LimitKind, decimals: number): string | undefined {
  const parsed = parseSpecification(String(specText ?? ""), "mm", 0, decimals);
  // A bare dimension such as "50" states no tolerance, so there is no limit to show.
  if (!parsed.isValid || parsed.isPlainNominal) return undefined;
  if (kind === "min" ? parsed.isMaxLimit : parsed.isMinLimit) return undefined;
  return (kind === "min" ? parsed.lowerLimit : parsed.upperLimit).toFixed(parsed.decimalPrecision);
}

const columnDecimals = (col: any, tableDecimals: number): number =>
  col.decimal_places ?? col.decimalPrecision ?? tableDecimals;

/**
 * The columns to pass to the functions below: none unless the table's auto-fill switch is on,
 * which makes them leave its rows alone.
 */
export function autoFillColumns(table: any): any[] | undefined {
  return table?.auto_fill_spec_limits === true ? table.columns : undefined;
}

/**
 * Call after a specification cell changes. Mutates and returns `row`.
 * A specification with a tolerance always refreshes the limits. When the new text has none,
 * only limits that came from the previous text are cleared, so typed values survive.
 */
export function syncSpecLimits(
  row: any,
  columns: any[] | undefined,
  editedColId: string,
  previousSpec: unknown,
  tableDecimals: number = 3
): any {
  if (!row || row.is_merged || row.isMerged || !Array.isArray(columns)) return row;
  if (!isSpecSourceColumn(columns.find((c) => c?.id === editedColId))) return row;

  for (const col of columns) {
    const kind = getSpecLimitKind(col);
    if (!kind || row.cellFormulas?.[col.id] || row._cellFormulas?.[col.id]) continue;
    const decimals = columnDecimals(col, tableDecimals);
    const next = limitText(row[editedColId], kind, decimals);
    if (next !== undefined) {
      row[col.id] = next;
    } else {
      const previous = limitText(previousSpec, kind, decimals);
      if (previous !== undefined && !isBlank(row[col.id]) && Number(row[col.id]) === Number(previous)) {
        row[col.id] = "";
      }
    }
  }
  return row;
}

/** Fills only the blank limit cells of a row whose specification is already entered. */
export function fillBlankSpecLimits(row: any, columns: any[] | undefined, tableDecimals: number = 3): any {
  if (!row || row.is_merged || row.isMerged || !Array.isArray(columns)) return row;
  const sources = columns.filter(isSpecSourceColumn);
  for (const col of columns) {
    const kind = getSpecLimitKind(col);
    if (!kind || !isBlank(row[col.id]) || row.cellFormulas?.[col.id] || row._cellFormulas?.[col.id]) continue;
    for (const source of sources) {
      const value = limitText(row[source.id], kind, columnDecimals(col, tableDecimals));
      if (value !== undefined) {
        row[col.id] = value;
        break;
      }
    }
  }
  return row;
}

/** Applies fillBlankSpecLimits to every table of a canvas whose switch is on. Mutates and returns `blocks`. */
export function fillBlankSpecLimitsInBlocks(blocks: any[], defaultDecimals: number = 3): any[] {
  if (!Array.isArray(blocks)) return blocks;
  for (const block of blocks) {
    const tables = block?.type === "split_row" ? block.children : [block];
    for (const table of Array.isArray(tables) ? tables : []) {
      if (table?.type !== "table_grid" || !Array.isArray(table.rows)) continue;
      const decimals = table.decimal_places ?? defaultDecimals;
      table.rows.forEach((row: any) => fillBlankSpecLimits(row, autoFillColumns(table), decimals));
    }
  }
  return blocks;
}

/** Returns the table with its switch set. Turning it on fills blank limits; turning it off keeps the values. */
export function setSpecLimitAutoFill(table: any, enabled: boolean, defaultDecimals: number = 3): any {
  const next = { ...table, auto_fill_spec_limits: enabled };
  if (enabled && Array.isArray(table.rows)) {
    const decimals = table.decimal_places ?? defaultDecimals;
    next.rows = table.rows.map((row: any) => fillBlankSpecLimits({ ...row }, table.columns, decimals));
  }
  return next;
}

/**
 * Finds the limits that differ from the one their specification gives, while the table's switch is on.
 * Returns the expected limits by row index, then column id.
 */
export function findSpecLimitMismatches(table: any, defaultDecimals: number = 3): Record<number, Record<string, string>> {
  const columns = autoFillColumns(table) ?? [];
  const limitCols = columns.filter(getSpecLimitKind);
  const decimals = table?.decimal_places ?? defaultDecimals;
  const mismatches: Record<number, Record<string, string>> = {};
  (table?.rows ?? []).forEach((row: any, rowIndex: number) => {
    const blankLimits = Object.fromEntries(limitCols.map((c) => [c.id, ""]));
    const expected = fillBlankSpecLimits({ ...row, ...blankLimits }, columns, decimals);
    for (const { id } of limitCols) {
      if (isBlank(row[id]) || isBlank(expected[id]) || Number(row[id]) === Number(expected[id])) continue;
      (mismatches[rowIndex] ??= {})[id] = expected[id];
    }
  });
  return mismatches;
}

/** Names the mismatched rows by the number shown in the table, e.g. "rows 2, 3 and 5". */
export function mismatchRowNames(table: any, mismatches: Record<number, unknown>): string {
  const numbers = Object.keys(mismatches).map((i) => String(table.rows[Number(i)]?.point_number ?? Number(i) + 1));
  if (numbers.length === 1) return `row ${numbers[0]}`;
  const shown = numbers.length > 5 ? [...numbers.slice(0, 4), `${numbers.length - 4} more`] : numbers;
  return `rows ${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}
