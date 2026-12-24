import { test } from "node:test";
import assert from "node:assert/strict";
import { inPersonIntentSaved, inPersonSavedMessage, restoreInPersonIntent, type InPersonIntent } from "../../src/hub/features/payments/in-person.ts";
import { parsePaymentState } from "../../src/hub/features/payments/state.ts";
import { onlyActiveConversation } from "../../src/hub/features/payments/only-choice.ts";
import { invoiceStatusLabel } from "../../src/hub/features/billing/invoice-status.ts";

const invoice = "22222222-2222-4222-8222-222222222222",
  client = "33333333-3333-4333-8333-333333333333",
  request = "44444444-4444-4444-8444-444444444444",
  actor = "55555555-5555-4555-8555-555555555555";
const intent: InPersonIntent = {
  action: "record_invoice_payment",
  args: {
    p_request_id: request, p_invoice_id: invoice, p_client_id: client, p_source_hash: "a".repeat(64),
    p_method: "cash", p_amount_cents: 12500, p_received_on: "2026-09-12", p_reference: null, p_note: null,
  },
};
const server = {
  invoice_id: invoice, client_id: client, source_hash: "b".repeat(64),
  balance: {
    obligation_cents: "12500", paid_cents: "0", refunded_cents: "0", net_cash_cents: "0",
    outstanding_cents: "12500", pending_refund_cents: "0", refundable_cents: "0",
  },
  attempts: [], payments: [], refund_requests: [], reconciliation_observations: [],
};
const entry = {
  id: request, kind: "payment", invoice_id: invoice, payment_id: null, actor_id: actor, recorded_by: "Synthetic Staff",
  method: "cash", method_label: "Cash", amount_cents: "12500", occurred_on: "2026-09-12", reference: null, note: null,
  created_at: "2026-09-12T18:00:00Z", refundable_cents: "0", undone: null,
};

test("a server without in-person payments offers none instead of failing", () => {
  const state = parsePaymentState(server, invoice, client);
  assert.deepEqual([state.in_person, state.payment_methods], [[], []]);
});
test("a recorded payment must belong to this invoice and carry its label", () => {
  assert.throws(() => parsePaymentState({ ...server, in_person: [{ ...entry, invoice_id: client }] }, invoice, client));
  assert.throws(() => parsePaymentState({ ...server, in_person: [{ ...entry, method_label: "" }] }, invoice, client));
  assert.throws(() => parsePaymentState({ ...server, in_person: [{ ...entry, amount_cents: "12.5" }] }, invoice, client));
});
test("only the server history confirms a request, and different details are refused", () => {
  assert.equal(inPersonIntentSaved(parsePaymentState(server, invoice, client), intent, actor), false);
  const state = parsePaymentState({ ...server, in_person: [entry], balance: { ...server.balance, outstanding_cents: "0" } }, invoice, client);
  assert.equal(inPersonIntentSaved(state, intent, actor), true);
  assert.equal(inPersonSavedMessage(state, intent), "Recorded $125.00 cash payment. Amount due is now $0.00.");
  assert.throws(() => inPersonIntentSaved(state, intent, client));
});
test("a request kept across a reload is restored exactly and only for its invoice", () => {
  assert.deepEqual(restoreInPersonIntent(JSON.stringify(intent), invoice, client), intent);
  assert.throws(() => restoreInPersonIntent(JSON.stringify(intent), client, client));
  assert.throws(() => restoreInPersonIntent(JSON.stringify({ ...intent, extra: 1 }), invoice, client));
});
test("a conversation is chosen for staff only when exactly one is active", () => {
  const row = (id: string, status: string) => ({ id, status });
  assert.equal(onlyActiveConversation([row("a", "ACTIVE"), row("b", "CLOSED")]), "a");
  assert.equal(onlyActiveConversation([row("a", "ACTIVE"), row("b", "ACTIVE")]), "");
  assert.equal(onlyActiveConversation(undefined), "");
});
test("a discarded draft is told apart from a voided invoice", () => {
  const at = "2026-09-12T18:00:00Z";
  assert.equal(invoiceStatusLabel({ status: "void", issued_at: at, voided_at: at }), "discarded draft");
  assert.equal(invoiceStatusLabel({ status: "void", issued_at: at, voided_at: "2026-09-13T18:00:00Z" }), "void");
});
