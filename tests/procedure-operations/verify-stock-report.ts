import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsePrescriptionReport } from "../../src/hub/features/whogot/prescription-report.ts";

interface StockSample {
  actor: string;
  authorization: string;
  profile: string;
  reports: { current: unknown; dispensed: unknown };
}

const { actor, authorization, profile, reports } = JSON.parse(readFileSync(0, "utf8")) as StockSample;
const pickup = profile === "native_pickup_annotation";
assert.ok(pickup || profile === "native_return_v1" || profile === "native_return_v2_discrepancy");
const employee = ["LRV synthetic original"];
const now = parsePrescriptionReport(reports.current, actor);
assert.equal(now.items.length, 1);
const row = now.items[0];
assert.equal(row.authorization_id, authorization);
assert.equal(row.fulfillment_mode, "practice_stock");
assert.equal(row.pharmacy_stage, null);
assert.deepEqual(row.dispensed_by, employee);
assert.deepEqual(row.pickup_by, pickup ? employee : []);
assert.deepEqual(row.corrected_by, pickup ? employee : []);
assert.deepEqual(row.return_by, pickup ? [] : employee);
assert.deepEqual([row.dispense_count, row.pickup_count, row.correction_count, row.return_count],
  pickup ? [1, 1, 1, 0] : [1, 0, 0, 1]);

// A later pickup, correction or return must not leak into an earlier report.
assert.ok(row.last_dispensed_at);
const prior = parsePrescriptionReport(reports.dispensed, actor, row.last_dispensed_at);
assert.deepEqual(prior.items, [{ ...row, pickup_count: 0, last_pickup_at: null, correction_count: 0,
  return_count: 0, pickup_by: [], corrected_by: [], return_by: [] }]);
process.stdout.write("verified");
