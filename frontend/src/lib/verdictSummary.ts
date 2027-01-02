import { getStatusVerdict } from "./statusVerdict";

export type CalibrationVerdict = "PASS" | "FAIL" | "CONDITIONAL";

export interface VerdictSummary {
  /** null = nothing has been measured yet, so there is no verdict. */
  verdict: CalibrationVerdict | null;
  total: number;
  pass: number;
  fail: number;
  conditional: number;
  /** Points without a reading. They never count as passed. */
  blank: number;
}

/** True when no value has been entered. Zero is a real reading. */
export const isBlankReading = (value: any): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === "number" && Number.isNaN(value)) ||
  (typeof value === "string" && ["", "-"].includes(value.trim()));

/**
 * Text shown for a point's status. "Not measured" is only for points without a reading;
 * a point that has a reading but could not be judged (no limits) stays "-".
 */
export const pointStatusLabel = (status: any, hasReading: boolean): string =>
  !isBlankReading(status) ? String(status) : hasReading ? "-" : "Not measured";

export function summarizeVerdict(statuses: any[]): VerdictSummary {
  const s: VerdictSummary = { verdict: null, total: statuses.length, pass: 0, fail: 0, conditional: 0, blank: 0 };
  for (const status of statuses) {
    const text = String(status ?? "").trim().toUpperCase();
    const result = getStatusVerdict(text);
    if (result === "fail") s.fail++;
    else if (["CONDITIONAL", "HOLD", "DERATED"].includes(text)) s.conditional++;
    else if (result === "pass" || text === "ACCEPTED") s.pass++;
    else s.blank++;
  }
  s.verdict = s.fail ? "FAIL" : s.conditional ? "CONDITIONAL" : s.pass ? "PASS" : null;
  return s;
}

/** Status of a template table row. Without a judgement column the reading is compared with the tolerance. */
export function canvasRowStatus(row: any, hasJudgementColumn: boolean): string | undefined {
  const status = [row.status, row.judgement, row.result, row.verdict, row.decision, row.acceptance].find((v) => !isBlankReading(v));
  if (status !== undefined) return String(status);
  if (hasJudgementColumn || typeof row.reading !== "number" || typeof row.nominal !== "number") return undefined;
  const tolerance = Number(row.tolerance) || 0.02; // same default as the server
  return Math.abs(row.reading - row.nominal) <= tolerance + 1e-9 ? "PASS" : "FAIL";
}
