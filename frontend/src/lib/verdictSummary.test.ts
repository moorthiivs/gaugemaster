import { describe, it } from "node:test";
import assert from "node:assert";
import { isBlankReading, pointStatusLabel, summarizeVerdict, canvasRowStatus } from "./verdictSummary";

describe("Verdict shown in the wizard", () => {
  it("has no verdict when nothing was measured", () => {
    assert.deepStrictEqual(summarizeVerdict([undefined, "", "-", null]), {
      verdict: null, total: 4, pass: 0, fail: 0, conditional: 0, blank: 4,
    });
    assert.strictEqual(summarizeVerdict([]).verdict, null);
  });

  it("counts blank points as blank, not as passed", () => {
    assert.deepStrictEqual(summarizeVerdict(["PASS", undefined, "OK"]), {
      verdict: "PASS", total: 3, pass: 2, fail: 0, conditional: 0, blank: 1,
    });
  });

  it("fails when one point fails, and is conditional when one is on hold", () => {
    assert.strictEqual(summarizeVerdict(["PASS", "HOLD", "NOT OK"]).verdict, "FAIL");
    assert.strictEqual(summarizeVerdict(["PASS", "HOLD"]).verdict, "CONDITIONAL");
  });

  it("a zero is a reading; empty text and a dash are not", () => {
    assert.deepStrictEqual([0, "0", undefined, null, "", " - ", NaN].map(isBlankReading), [false, false, true, true, true, true, true]);
  });

  it("says Not measured only when there is no reading", () => {
    assert.strictEqual(pointStatusLabel("-", false), "Not measured");
    assert.strictEqual(pointStatusLabel(undefined, false), "Not measured");
    assert.strictEqual(pointStatusLabel("-", true), "-");
    assert.strictEqual(pointStatusLabel("PASS", true), "PASS");
  });

  it("judges a table row by its status, or by tolerance when there is no judgement column", () => {
    assert.strictEqual(canvasRowStatus({ status: "-" }, true), undefined);
    assert.strictEqual(canvasRowStatus({ judgement: "FAIL" }, true), "FAIL");
    assert.strictEqual(canvasRowStatus({ nominal: 10, reading: 12, tolerance: 0.02 }, true), undefined);
    assert.strictEqual(canvasRowStatus({ nominal: 10, reading: 12, tolerance: 0.02 }, false), "FAIL");
    assert.strictEqual(canvasRowStatus({ nominal: 10 }, false), undefined);
  });
});
