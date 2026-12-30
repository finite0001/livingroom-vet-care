// One waiting item with the figures needed to decide it. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createApprovalsHandler } from "../../supabase/functions/_shared/payroll/server/approvals.ts";
import { ACCOUNT_A, ACCOUNT_ID_A, calcInputs, lawFacts, post, REQUEST, ROUTING, RUN, send, STAFF_A, world } from "./helpers.ts";
import type { Rpc } from "./helpers.ts";
import { paymentInputs, paymentsRead } from "./payments-fixture.ts";

const item = (kind: string, id: string, over: Record<string, unknown> = {}) => ({
  kind, id, version: null, run_kind: null, payday: null, staff_id: null, name: null, asked_by: "Synthetic Manager", asked_at: "2027-05-11T16:00:00Z", total_cents: null, ...over,
});
const start = (waiting: unknown[], handlers: Record<string, Rpc> = {}) => {
  const w = world({ role: "ADMIN", handlers: { payroll_waiting_for_me: () => waiting, ...handlers } });
  return { ...w, ask: (kind: string, id: string) => send(createApprovalsHandler(w.deps), post({ kind, id })) };
};

test("a run: the same preview, and the hash to approve; opened by an administrator", async () => {
  const s = start([item("RUN", RUN, { version: 1, payday: "2027-05-14" })], {
    payroll_calc_inputs: () => calcInputs({ approved: false }),
    payroll_approval_read: () => ({ run: { id: RUN, frozen_by_name: "Synthetic Manager", content_hash: "c".repeat(64) }, approval: null, can_approve: true, problem: null, changed: false }),
  });
  const { status, json, text } = await s.ask("RUN", RUN);
  assert.equal(status, 200, text);
  assert.deepEqual([json.kind, json.version, json.askedBy, json.contentHash, json.preview.status, json.preview.totals.grossCents], ["RUN", 1, "Synthetic Manager", "c".repeat(64), "PREVIEW", 590_000]);
  assert.equal(s.db.count("payroll_stubs_write"), 0);
});

test("payments: the exact hash and total, last four digits only", async () => {
  const { inputs, hash } = await paymentInputs({ approval: null });
  const s = start([item("PAYMENTS", RUN)], { payroll_payment_inputs: () => inputs, payroll_payments_read: () => paymentsRead() });
  const { status, json, text } = await s.ask("PAYMENTS", RUN);
  assert.equal(status, 200, text);
  assert.equal(json.preview.batchHash, hash);
  assert.ok(!text.includes(ACCOUNT_A) && !text.includes(ROUTING));
});

test("an item that is not waiting for this person shows nothing, and nothing else is read", async () => {
  for (const waiting of [[], [item("RUN", REQUEST)], [item("PAYMENTS", RUN)]]) {
    const s = start(waiting);
    assert.equal((await s.ask("RUN", RUN)).json.code, "NOT_WAITING");
    assert.deepEqual(s.db.calls.map((c) => c.name), ["payroll_waiting_for_me"]);
  }
});

const originator = { immediateDestination: ROUTING, immediateDestinationName: "Synthetic Bank", companyName: "Synthetic Clinic", companyId: "1234567899", odfiRouting: "90000000" };
const setup = {
  version: 3, can_decide: true, limits: { runTotalLimitCents: 1 }, originator, bank_lead_days: 2, transfer_service: null, handout_hold_minutes: 30,
  in_use: { version: 2, limits: null, originator, bank_lead_days: 1, transfer_service: null, handout_hold_minutes: 30 },
  agencies: [{ agency: "CO_DOR", version: 4, method: "ACH_CREDIT", can_decide: true, site: null, ach: { routingNumber: { value: ROUTING, source: "Synthetic" }, accountNumber: { value: ACCOUNT_A, source: "Synthetic" } }, in_use: null }],
};
test("payment and agency setup: what is proposed beside what is in use, numbers cut to four digits", async () => {
  const s = start([item("PAYMENT_SETUP", "PAYMENT_SETUP", { version: 3 }), item("AGENCY_SETUP", "CO_DOR", { version: 4 })], { payroll_payment_setup_read: () => setup });
  const payment = await s.ask("PAYMENT_SETUP", "PAYMENT_SETUP");
  assert.equal(payment.status, 200, payment.text);
  assert.deepEqual([payment.json.proposed.bankLeadDays, payment.json.inUse.bankLeadDays, payment.json.proposed.originator.companyId, payment.json.proposed.originator.companyName], [2, 1, "••••7899", "Synthetic Clinic"]);
  const agency = await s.ask("AGENCY_SETUP", "CO_DOR");
  assert.deepEqual([agency.json.proposed.method, agency.json.proposed.ach.accountNumber.value, agency.json.inUse], ["ACH_CREDIT", `••••${ACCOUNT_A.slice(-4)}`, null]);
  for (const { text } of [payment, agency]) for (const secret of [ROUTING, ACCOUNT_A, "1234567899"]) assert.ok(!text.includes(secret));
  const moved = start([item("PAYMENT_SETUP", "PAYMENT_SETUP", { version: 2 })], { payroll_payment_setup_read: () => setup });
  assert.equal((await moved.ask("PAYMENT_SETUP", "PAYMENT_SETUP")).json.code, "NOT_WAITING", "a newer version was saved meanwhile");
});

test("a bank account, a pay split and deductions: only the one that waits", async () => {
  const about = { staff_id: STAFF_A, name: "Synthetic Person A" };
  const s = start([item("BANK_ACCOUNT", ACCOUNT_ID_A, about), item("PAY_SPLIT", REQUEST, about), item("DEDUCTIONS", RUN, about)], {
    payroll_bank_accounts_read: () => [{ account_id: ACCOUNT_ID_A, last_four: "0001", account_type: "CHECKING", holder: "CONSUMER", hold_until: "2027-05-14", can_confirm: true }],
    payroll_pay_split_read: () => [{ id: REQUEST, hold_until: null, status: "UNCONFIRMED", can_confirm: true, parts: [{ account_id: ACCOUNT_ID_A, last_four: "0001", account_type: "CHECKING", rule: { kind: "REMAINDER" } }] }],
    payroll_deductions_read: () => [{ id: RUN, effective_from: "2027-05-14", reason: "Synthetic", status: "WAITING", can_decide: true, lines: [{ kind: "GARNISHMENT", label: "Synthetic order", cents: 5000, lowers: [], maxDisposableBasisPoints: 2500 }] }],
  });
  const account = await s.ask("BANK_ACCOUNT", ACCOUNT_ID_A);
  assert.deepEqual([account.json.name, account.json.account], ["Synthetic Person A", { last4: "0001", accountType: "CHECKING", holder: "CONSUMER", holdUntil: "2027-05-14" }], account.text);
  assert.deepEqual((await s.ask("PAY_SPLIT", REQUEST)).json.parts, [{ last4: "0001", accountType: "CHECKING", rule: { kind: "REMAINDER" } }]);
  assert.deepEqual((await s.ask("DEDUCTIONS", RUN)).json.lines, [{ kind: "GARNISHMENT", label: "Synthetic order", cents: 5000, maxDisposableBasisPoints: 2500, noPercentageLimit: false }]);
  assert.ok(s.db.calls.filter((c) => c.name !== "payroll_waiting_for_me").every((c) => c.args.p_staff === STAFF_A));
});

test("the two safety settings: proposed beside in use, only while that version waits", async () => {
  const read = { version: 4, bank_hold_days: 3, sensitive_retention_days: null, two_step_required: true, needs_setup: [], pending: { version: 4, bank_hold_days: 0, sensitive_retention_days: 1460, saved_by: "Synthetic Manager", can_decide: true } };
  const ask = (version: number, pending: object | null = read.pending) => start([item("SAFETY", "SAFETY", { version })], { payroll_safety_read: () => ({ ...read, pending }) }).ask("SAFETY", "SAFETY");
  const { status, json, text } = await ask(4);
  assert.equal(status, 200, text);
  assert.deepEqual([json.version, json.proposed, json.inUse], [4, { bankHoldDays: 0, sensitiveRetentionDays: 1460 }, { bankHoldDays: 3, sensitiveRetentionDays: null }]);
  for (const other of [await ask(3), await ask(4, null), await ask(4, { ...read.pending, can_decide: false })]) assert.equal(other.json.code, "NOT_WAITING");
});

test("a reported tax value: the year, the value in use and what was reported", async () => {
  const challenge = { id: REQUEST, key: "fed.ss-wage-base", result: "UPDATED", note: "Synthetic note", reviewed_by: "Synthetic Manager", reviewed_on: "2027-05-10", can_decide: true };
  const ask = (over: object) => start([item("LAW_CHALLENGE", REQUEST)], { payroll_law_read: (a) => lawFacts({ year: a.p_year, challenges: [{ ...challenge, ...over }] }) }).ask("LAW_CHALLENGE", REQUEST);
  const { status, json, text } = await ask({});
  assert.equal(status, 200, text);
  assert.deepEqual([json.year, json.valueName, json.valueInUse, json.result, json.note], [2027, "Social Security wage base", "$192,300 a year", "UPDATED", "Synthetic note"]);
  for (const over of [{ can_decide: false }, { id: RUN }]) assert.equal((await ask(over)).json.code, "NOT_WAITING");
});

test("a request to make a file with Social Security numbers: which file, which period, and why", async () => {
  const asked = { id: REQUEST, kind: "W2_EFW2", period: "2027", draft: true, reason: "Synthetic reason", requested_by: "Synthetic Manager", requested_at: "2027-05-11T16:00:00Z", status: "WAITING", expires_at: "2027-05-18T16:00:00Z", mine: false, can_decide: true };
  const ask = (over: object) => start([item("EXPORT", REQUEST)], { payroll_export_requests_read: () => [{ ...asked, ...over }] }).ask("EXPORT", REQUEST);
  const { status, json, text } = await ask({});
  assert.equal(status, 200, text);
  assert.deepEqual([json.fileKind, json.period, json.draft, json.reason, json.askedBy], ["W2_EFW2", "2027", true, "Synthetic reason", "Synthetic Manager"]);
  assert.equal((await ask({ can_decide: false })).json.code, "NOT_WAITING");
});
