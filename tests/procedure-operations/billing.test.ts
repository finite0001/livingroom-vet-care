import assert from "node:assert/strict";
import test from "node:test";
import {
  billingAmount, invoiceLabel, invoiceSchema, parseProcedureBilling, procedureBillingHref,
  procedureSource, serviceTotalCents, invoiceOriginSchema, procedureDraftReview,
} from "../../src/hub/features/billing/procedure-billing.ts";
import { createEstimateDraftApi, type EstimateOperation } from "../../src/hub/features/estimates/estimate-api.ts";

const id = (n: number) => "01230000-0000-4000-8000-" + String(n).padStart(12, "0");
const actor = id(1), client = id(2), pet = id(3), encounter = id(4), procedure = id(5), appointment = id(6);
const when = "2030-01-01T12:00:00Z";
const service = { id: id(7), version: 3, name: "Synthetic service", unit: "visit", unit_price_cents: 125 };
const source = {
  appointment_id: appointment, appointment_version: 7, encounter_id: encounter,
  procedure_id: procedure, procedure_version: 2, review_id: id(8),
};
const publication = {
  estimate_id: id(9), draft_version: 4, publication_id: id(10), decision: "accept",
  title: "Synthetic test", total_cents: "188",
};
const procedureItem = {
  procedure_id: procedure, procedure_version: 2,
  pricing: {
    id: source.review_id, procedure_id: procedure, procedure_version: 2,
    version: 5, decision: "service", review_note: "Test", reviewed_at: when,
    actor_id: actor, service, current: true,
  },
  estimate: {
    ...publication, decided_at: when, status: "accepted", quantity: "1.5",
    source: { ...source, line_id: id(11) }, service,
  },
  current_estimate: publication, invoice: null,
};
const visit = {
  actor_id: actor, client_id: client, pet_id: pet, encounter_id: encounter,
  appointment_id: appointment, appointment_version: 7, actionable: true,
  procedures: [procedureItem], treatments: [],
};
const read = (value: unknown) => parseProcedureBilling(value, actor, pet, encounter);

test("mixed invoices retain posted charges and review the exact staged amounts once", () => {
  const draft = { id: id(12), version: 5, status: "draft" };
  const original = invoiceOriginSchema.parse({
    id: draft.id, appointment_id: appointment, encounter_id: encounter, procedure_id: procedure,
    pet_id: pet, name: "Synthetic visit", retired: false, treatment: false,
    description: service.name, item_id: id(13), linked_version: 3, invoice_version: 5,
    quantity: "1.500", unit_price_cents: "125", amount_cents: "188",
  });
  const treatment = { ...original, item_id: id(14), treatment: true, linked_version: 4 };
  const posted = [{ id: treatment.item_id, pet_id: pet, amount_cents: 188 }];
  const result = procedureDraftReview(draft, posted, [original, treatment]);
  assert.deepEqual(result.suggestions, [original]);
  assert.deepEqual(result.reviewedItems, [original.item_id, treatment.item_id]);
  assert.equal(result.stale, false);
  const removed = procedureDraftReview(draft, posted, [
    { ...original, retired: true }, { ...treatment, retired: true }, { ...treatment, linked_version: 5 },
  ]);
  assert.deepEqual(removed.suggestions, []);
  assert.deepEqual(removed.reviewedItems, [treatment.item_id]);
  assert.equal(removed.stale, false);
  assert.equal(procedureDraftReview(draft, posted, [{ ...original, invoice_version: 4 }]).stale, true);
  assert.equal(procedureDraftReview(draft, posted, [{ ...treatment, pet_id: id(15) }]).stale, true);
  assert.equal(procedureDraftReview(draft, posted, [{ ...original, item_id: treatment.item_id }]).stale, true);
});

test("a suggestion requires one matching patient, visit, procedure and current fee decision", () => {
  const result = read(visit);
  assert.deepEqual(procedureSource(result, result.procedures[0]), source);
  assert.equal(procedureSource({ ...result, actionable: false }, result.procedures[0]), null);
  result.procedures[0].pricing.current = false;
  assert.equal(procedureSource(result, result.procedures[0]), null);
  for (const invalid of [
    { actor_id: id(90) }, { pet_id: id(90) }, { encounter_id: id(90) },
    { appointment_id: id(90) }, { appointment_version: 8 },
    { procedures: [procedureItem, procedureItem] },
    { procedures: [{ ...procedureItem, procedure_id: id(90) }] },
    { procedures: [{ ...procedureItem, procedure_version: 3 }] },
    { procedures: [{ ...procedureItem, pricing: { ...procedureItem.pricing, service: null } }] },
  ]) assert.throws(() => read({ ...visit, ...invalid }));
});

test("publication binding rejects inconsistent decision or revision details", () => {
  for (const invalid of [
    { decision: null }, { estimate_id: id(90) }, { publication_id: id(90) },
    { draft_version: 5 }, { total_cents: "5" }, { title: "Another proposal" },
  ]) {
    assert.throws(() => read({ ...visit, procedures: [{ ...procedureItem,
      current_estimate: { ...publication, ...invalid } }] }));
  }
  assert.throws(() => read({ ...visit, procedures: [{ ...procedureItem,
    estimate: { ...procedureItem.estimate, status: "declined", decision: "decline" } }] }));
});

test("price suggestions use integer-cent rounding and reject invalid or overflowing quantities", () => {
  assert.equal(serviceTotalCents(service, "1.5"), "188");
  assert.equal(serviceTotalCents(service, "0.004"), "1");
  assert.equal(serviceTotalCents(service, "0.001"), null);
  assert.equal(serviceTotalCents({ ...service, unit_price_cents: 100000000 }, "99999999999.999"), null);
  for (const invalid of ["0", "001", "0.1234", "-5", "1e4", "1 ", "NaN", "Infinity", ""])
    assert.equal(serviceTotalCents(service, invalid), null);
  assert.equal(billingAmount("9007199254740993"), "$90,071,992,547,409.93");
});

test("a reconciliation flag takes priority over a zero balance and draft fees never imply payment", () => {
  const invoice = invoiceSchema.parse({
    item_id: id(12), invoice_id: id(13), invoice_version: 3, linked_version: 2, treatment_id: null,
    review_id: source.review_id, description: service.name, quantity: "1.5", amount_cents: "188",
    estimate_id: publication.estimate_id, publication_id: publication.publication_id, draft_version: 4,
    status: "issued", total_cents: "188", outstanding_cents: "0", reconciliation: true,
  });
  assert.equal(invoiceLabel(invoice), "Payment needs reconciliation");
  assert.equal(invoiceLabel({ ...invoice, reconciliation: false }), "No balance due");
  assert.equal(invoiceLabel({ ...invoice, status: "draft", outstanding_cents: null }), "Draft invoice");
  assert.throws(() => invoiceSchema.parse({ ...invoice, invoice_version: 1 }));
  assert.throws(() => invoiceSchema.parse({ ...invoice, estimate_id: null }));
  const href = procedureBillingHref(client, "invoices", { ...source, pet_id: pet });
  assert.ok(href.includes("planned_appointment=" + appointment));
  assert.ok(href.includes("planned_encounter=" + encounter));
  assert.ok(!href.includes(source.review_id) && !href.includes(publication.publication_id));
});

test("estimate recovery rejects a forged source, changed line or duplicate service", async () => {
  const op: EstimateOperation = {
    id: id(14), kind: "save_estimate_draft", procedure: procedureItem.estimate.source,
    payload: { estimate_id: id(9), client_id: client, pet_id: pet, expected_version: null, fields: {
      title: "Test", notes: "", terms: "Synthetic", accept_by: "2030-01-15",
      lines: [{ id: id(11), product_id: service.id, product_version: service.version, kind: "service",
        description: service.name, unit: service.unit, quantity: "1.5",
        pricing: { kind: "unit", unit_price_cents: "125" }, pricing_reason: null }],
    } },
  };
  const api = createEstimateDraftApi({ rpc: async () => ({
    data: { source: { ...op.procedure, appointment_id: id(90) }, result: null }, error: null,
  }) }, actor, client);
  await assert.rejects(api.recover(op), /evidence/);
  assert.throws(() => api.parseOperation({ ...op, procedure: { ...op.procedure, line_id: id(90) } }));
  op.payload.fields.lines.push({ ...op.payload.fields.lines[0], id: id(90) });
  assert.throws(() => api.parseOperation(op));
});
