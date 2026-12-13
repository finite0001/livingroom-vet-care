import assert from "node:assert/strict";
import test from "node:test";
import {
  blankReportFilters, collectReportRows, parsePrescriptionReport, prescriptionHref, prescriptionReportCsv,
  reportFilters, type ReportRow,
} from "../../src/hub/features/whogot/prescription-report.ts";

const id = (n: number) => "12345678-0000-4000-8000-" + String(n).padStart(12, "0");
const actor = id(200);
const asOf = "2026-12-11T20:00:00.000002+00:00";
const stock: ReportRow = {
  authorization_id: id(103), pet_id: id(300), client_id: id(301),
  signed_at: "2026-12-11T07:00:00.000001+00:00",
  pet_name: "Milo", client_name: "Sample, Sam", medication: "Synthetic tablet", strength: "Sample strength",
  form: "Tablet", quantity_per_fill: "2.500", unit: "tablet", refills_authorized: 1,
  fulfillment_mode: "practice_stock", state: "active", signer: "Dr. Test", prepared_by: "Test tech",
  dispense_count: 2, pickup_count: 1, correction_count: 1, return_count: 1,
  dispensed_by: ["Sam", "Zoe"], pickup_by: ["Jo"],
  corrected_by: ["Kerry"], return_by: ["Lee"], handoff_by: [], status_by: [],
  last_dispensed_at: "2026-12-11T12:00:00Z", last_pickup_at: "2026-12-11T14:00:00Z",
  pharmacy_stage: null, pharmacy_provider: null, pharmacy_by: null,
};
const outside: ReportRow = {
  ...stock, authorization_id: id(102), fulfillment_mode: "external_pharmacy", state: "replaced",
  corrected_by: [], return_by: [], handoff_by: ["Eva", "Kim"], status_by: ["Dr. Replacement"],
  dispense_count: 0, pickup_count: 0, correction_count: 0, return_count: 0, dispensed_by: [], pickup_by: [],
  last_dispensed_at: null, last_pickup_at: null, pharmacy_stage: "submitted", pharmacy_provider: "owner", pharmacy_by: "Kim",
};
const response = { version: 1, actor_id: actor, as_of: asOf, next_after: null, items: [stock, outside] };
const hundred = Array.from({ length: 100 }, (_, i) => ({ ...stock, authorization_id: id(101 - i) }));
const first = parsePrescriptionReport({ ...response, items: hundred, next_after: id(2) }, actor);
const last = parsePrescriptionReport({ ...response, items: [{ ...outside, authorization_id: id(1) }] }, actor, asOf, id(2));

test("prescription filters accept noncatalog names, partial names, optional dates and a single Denver day", () => {
  const params = { ...blankReportFilters, medication: "  Compound 50%  ", household: "Sam", staff: "Jo",
    from: "2026-12-12", through: "2026-12-12" };
  assert.equal(reportFilters.parse(params).medication, "Compound 50%");
  assert.deepEqual(reportFilters.parse(blankReportFilters), blankReportFilters);
  for (const invalid of [{ from: "2026-12-13" }, { from: "2026-02-29" }, { mode: "dispensed" }, { staff: "a".repeat(201) }]) {
    assert.equal(reportFilters.safeParse({ ...params, ...invalid }).success, false);
  }
});

test("report binds actor, exact microsecond cutoff, size, cursor and descending signature ties", () => {
  assert.deepEqual(parsePrescriptionReport(response, actor), response);
  assert.throws(() => parsePrescriptionReport(response, id(201)));
  assert.throws(() => parsePrescriptionReport(response, actor, asOf.replace("002", "001")));
  assert.throws(() => parsePrescriptionReport(response, actor, asOf, stock.authorization_id));
  for (const changed of [
    { next_after: outside.authorization_id }, { items: [outside, stock] }, { items: [stock, stock] },
    { items: [...hundred, outside] }, { items: hundred, next_after: id(3) },
    { items: [stock, { ...outside, signed_at: stock.signed_at.replace("001+", "002+") }] },
    { items: [{ ...stock, signed_at: asOf.replace("002", "003") }] },
    { items: [{ ...stock, last_pickup_at: asOf.replace("002", "003") }] },
  ]) assert.throws(() => parsePrescriptionReport({ ...response, ...changed }, actor));
});

test("a handoff never counts as a local fill and practice orders cannot carry pharmacy evidence", () => {
  for (const row of [
    { ...outside, dispense_count: 1, last_dispensed_at: asOf }, { ...outside, pharmacy_provider: null },
    { ...outside, pharmacy_stage: "filled" }, { ...stock, pharmacy_provider: "cvs" },
    { ...stock, last_pickup_at: null }, { ...stock, correction_count: -1 },
    { ...stock, handoff_by: ["Unrelated"] }, { ...stock, status_by: ["Never cancelled"] },
    { ...outside, handoff_by: ["Eva"] }, { ...outside, corrected_by: ["Unrelated"] },
    { ...outside, return_by: ["Unrelated"] },
  ]) assert.throws(() => parsePrescriptionReport({ ...response, items: [row] }, actor));
  const received = { ...outside, pharmacy_provider: "walgreens", pharmacy_stage: "received" };
  assert.equal(parsePrescriptionReport({ ...response, items: [received] }, actor).items[0].dispense_count, 0);
});

test("audit CSV includes exact chart targets and distinguishes pickup from outside receipt, with safe spreadsheet cells", () => {
  const changed = { ...outside, medication: ' =HYPERLINK("path")', pharmacy_by: "@Staff",
    handoff_by: ["@Staff", "Eva"], pet_name: "Pet\nTest" };
  const csv = prescriptionReportCsv([stock, changed], asOf, actor);
  assert.ok(csv.startsWith('\ufeff"Patient"'));
  for (const expected of [
    '"Sample, Sam"', '"Sam, Zoe"', '"Paper for owner"', '"Original given to owner"', '"Unknown"',
    '"Kerry"', '"Lee"', '"Dr. Replacement"', '"\'@Staff, Eva"',
    '"Pet\nTest"', '"\' =HYPERLINK(""path"")"', '"\'@Staff"', asOf, actor, stock.last_pickup_at!, outside.authorization_id,
  ]) assert.ok(csv.includes(expected), expected);
  assert.equal(prescriptionHref(outside), `/hub/patient/${outside.pet_id}?tab=medical&section=prescriptions&authorization=${outside.authorization_id}`);
  assert.ok(csv.includes(prescriptionHref(outside)));
});

test("all pages export at the reviewed instant without a partial download on drift or access loss", async () => {
  const calls: (string | null)[] = [];
  const rows = await collectReportRows([first], async (snapshot, after) => {
    assert.equal(snapshot, asOf);
    calls.push(after);
    return after ? last : first;
  }, () => true);
  assert.deepEqual(calls, [null, id(2)]);
  assert.equal(rows.length, 101);
  assert.deepEqual(rows[100], last.items[0]);
  for (const stale of [
    { ...first, actor_id: id(201) }, { ...first, as_of: asOf.replace("002", "001") },
    { ...first, items: first.items.map(row => ({ ...row, signer: "Changed" })) },
  ]) await assert.rejects(collectReportRows([first], async () => stale, () => true));
  await assert.rejects(collectReportRows([first], async () => first, () => true));
  await assert.rejects(collectReportRows([first], async (_, after) => after ? { ...last, items: [outside] } : first, () => true));
  let current = true;
  await assert.rejects(collectReportRows([first], async () => { current = false; return first; }, () => current));
});
