import { test } from "node:test";
import assert from "node:assert/strict";
import { findSpecialPrices } from "../../src/hub/features/estimates/special-prices.ts";
import type { EstimateDraft } from "../../src/hub/features/estimates/estimate-api.ts";

const revision = (version: number, by: string, lines: [string, string, string | null][]) => ({
  version, updated_by: by, updated_at: `2026-09-1${version}T18:00:00Z`,
  fields: { lines: lines.map(([id, cents, reason]) => ({ id, description: id, pricing: { kind: "unit", unit_price_cents: cents }, pricing_reason: reason })) },
}) as unknown as EstimateDraft;

test("a special price belongs to whoever set it, not whoever saved last", () => {
  const revisions = [
    revision(4, "last", [["exam", "500", "Hardship"], ["visit", "900", "Repeat visit"], ["plain", "100", null]]),
    revision(3, "third", [["exam", "500", "Hardship"], ["visit", "800", "Repeat visit"]]),
    revision(2, "second", [["exam", "500", "Hardship"]]),
    revision(1, "first", [["exam", "1000", null]]),
  ];
  assert.deepEqual(findSpecialPrices(revisions).map((row) => [row.line_id, row.set_by, row.reason]),
    [["exam", "second", "Hardship"], ["visit", "last", "Repeat visit"]]);
  assert.deepEqual(findSpecialPrices([]), []);
});
test("a price that was removed and set again belongs to the later person", () => {
  const rows = [revision(3, "third", [["exam", "500", "Hardship"]]), revision(2, "second", [["exam", "1000", null]]), revision(1, "first", [["exam", "500", "Hardship"]])];
  assert.equal(findSpecialPrices(rows)[0].set_by, "third");
});
