import assert from "node:assert/strict";
import test from "node:test";
import { distinctLabels, fillName, fillSummary, prescriptionStatus, quantityText, signedAllowance, storageHistory, usageWords } from "../../src/hub/features/prescriptions/labels.ts";

type Usage = Parameters<typeof usageWords>[0];
const head = { event_id: null, version: 0 };
const stock = (over: Record<string, unknown> = {}) => ({
  version: 2, native_fill_accounting: "implemented", dispensed_quantity: "0.000", used_fill_slots: 0, remaining_quantity: "60.000",
  forfeited_quantity: "0.000", unopened_fill_slots: 3, allowance_basis: "native_practice_stock", open_slot: null, fulfillment_head: head,
  external_fulfillment: "unknown", ...over,
}) as Usage;
const all = (usage: Usage, unit = "tablet", state?: string) => { const words = usageWords(usage, unit, state); return [words.left, ...words.detail].join(" "); };

test("before the first dispense, the first fill is never counted as a refill", () => {
  assert.equal(usageWords(stock(), "tablet", "active").left, "60 tablets left on this prescription");
  assert.match(all(stock()), /Nothing dispensed from practice stock yet\. The first fill has not started\. 2 refills after it\./);
  assert.match(all(stock({ unopened_fill_slots: 1, remaining_quantity: "20.000" })), /No refills after it/);
});
test("after the first fill, unopened fills are the refills left", () => {
  const used = stock({ dispensed_quantity: "20.000", used_fill_slots: 1, unopened_fill_slots: 2, remaining_quantity: "40.000" });
  assert.match(all(used), /40 tablets left on this prescription 20 tablets dispensed from practice stock so far\. 2 refills left\./);
  assert.match(all(stock({ dispensed_quantity: "40.000", used_fill_slots: 2, unopened_fill_slots: 1, remaining_quantity: "20.000" })), /1 refill left/);
});
test("a partly dispensed fill and one closed early are both explained", () => {
  const words = all(stock({ dispensed_quantity: "7.500", used_fill_slots: 2, unopened_fill_slots: 1, forfeited_quantity: "15.000", remaining_quantity: "37.500",
    open_slot: { id: "x", index: 1, version: 1, remaining_quantity: "17.500" } }));
  assert.match(words, /Refill 1 is partly dispensed, with 17\.5 tablets left in it\./);
  assert.match(words, /15 tablets given up when a fill was closed early\. This cannot be dispensed\./);
});
test("an amount left on a stopped prescription always says it cannot be used", () => {
  for (const state of ["expired", "cancelled", "replaced"]) assert.match(all(stock(), "tablet", state), /what is left cannot be dispensed/);
  assert.doesNotMatch(all(stock(), "tablet", "active"), /cannot be dispensed/);
  assert.match(all(stock()), /depends on the prescription's current status/);
  assert.match(all(stock(), "tablet", "something_new"), /Check the prescription's current status/);
  assert.equal(usageWords(stock({ remaining_quantity: "0.000", unopened_fill_slots: 0, used_fill_slots: 3, dispensed_quantity: "60.000" }), "tablet", "active").left, "Nothing left on this prescription");
});
test("unknown outside use and older records never claim an amount left", () => {
  const outside = stock({ allowance_basis: "external_unknown", remaining_quantity: null, unopened_fill_slots: null });
  for (const usage of [outside, { version: 1 } as unknown as Usage]) {
    assert.equal(usageWords(usage, "tablet", "active").left, "Amount left: not known");
    assert.doesNotMatch(all(usage), /left on this prescription|refills? left/);
  }
  assert.match(all(outside), /Ask the pharmacy/);
});
test("quantities keep every recorded decimal and uncounted units stay as recorded", () => {
  assert.equal(quantityText("20.000", "tablet"), "20 tablets");
  assert.equal(quantityText("0.125", "mL"), "0.125 mL");
  assert.equal(quantityText("2.501"), "2.501");
  assert.equal(quantityText("100", "tablet"), "100 tablets");
  assert.equal(signedAllowance("20.000", "tablet", 1), "Up to 20 tablets per fill · 1 refill after the first fill");
  assert.equal(signedAllowance("20.000", "tablet", 0), "Up to 20 tablets per fill · no refills");
});
test("fills are named by position and an unknown code is shown as recorded", () => {
  assert.equal(fillName(0), "First fill"); assert.equal(fillName(2), "Refill 2");
  const slot = { index: 0, state: "closed", closure_kind: "filled", dispensed_quantity: "2.500", remaining_quantity: "0.000" };
  assert.equal(fillSummary(slot, "tablet"), "First fill: complete, 2.5 tablets dispensed");
  assert.equal(fillSummary({ ...slot, closure_kind: "forfeited" }, "tablet"), "First fill: closed early, 2.5 tablets dispensed");
  assert.equal(fillSummary({ ...slot, state: "open", closure_kind: null, remaining_quantity: "1.500" }, "tablet"), "First fill: 2.5 tablets dispensed, 1.5 tablets left in this fill");
  assert.equal(prescriptionStatus("mystery"), "mystery");
});

test("choices that read the same show the end of their exact reference; others stay clean", () => {
  const rows = [
    { id: "10000000-0000-4000-8000-000000aaaaaa", text: "$10.00 · Overcharge" },
    { id: "10000000-0000-4000-8000-000000bbbbbb", text: "$10.00 · Overcharge" },
    { id: "10000000-0000-4000-8000-000000cccccc", text: "$4.00 · Broken tablet" },
  ];
  const names = distinctLabels(rows, row => row.text);
  assert.equal(names.get(rows[0].id), "$10.00 · Overcharge · reference ending aaaaaa");
  assert.equal(names.get(rows[1].id), "$10.00 · Overcharge · reference ending bbbbbb");
  assert.equal(names.get(rows[2].id), "$4.00 · Broken tablet");
});

test("storage keeps the recorded word, because the software cannot define controlled storage", () => {
  assert.equal(storageHistory("controlled"), "Controlled storage");
  assert.equal(storageHistory(null), "Not known");
});
