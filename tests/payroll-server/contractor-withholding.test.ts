// Synthetic data. Backup withholding on contractor runs is worked out again on the server; what the browser froze is only compared with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApprovalsHandler } from "../../supabase/functions/_shared/payroll/server/approvals.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { createFilesHandler } from "../../supabase/functions/_shared/payroll/server/files.ts";
import { calcInputs, CONTRACTOR, MANAGER, PAYDAY, post, regularContent, RUN, send, STAFF_A, world } from "./helpers.ts";
import { paymentInputs, paymentsRead, recordFile } from "./payments-fixture.ts";

const RULE = 210_000; // the 2027 yearly amount
const bill = (paymentId: string, reportable: number, held: number, over: Record<string, unknown> = {}) => ({
  paymentId, contractorId: CONTRACTOR, displayName: "Synthetic Contractor", paidOn: PAYDAY, grossCents: reportable, reportableCents: reportable, backupWithholdingCents: held, netCents: reportable - held,
  method: "CHECK", account: null, reportedOrWithheldLastYear: false, ...over,
});
const totals = (over: Record<string, unknown> = {}) => ({ contractorId: CONTRACTOR, year: 2027, backupWithholding: true, paidCents: 0, pendingCents: 0, ...over });
interface Case { bills: unknown[]; threshold?: number | null; totals?: unknown[]; approved?: boolean }

async function calculate({ bills, threshold = RULE, totals: rows = [totals()], approved = true }: Case, mode = "PREVIEW") {
  const request = { contractors: bills, ...(threshold === null ? {} : { form1099NecThresholdCents: threshold }) };
  const inputs = calcInputs({ staff: [], employer: null, approved, contractor_totals: rows }, regularContent({ kind: "US_CONTRACTOR", lines: [], rows: [], request, estimated_gross_cents: null }));
  const w = world({ handlers: { payroll_calc_inputs: () => inputs, payroll_stubs_write: (a) => ({ run_id: a.p_run, stubs: 0, sha256: "b".repeat(64) }) } });
  const answer = await send(createCalculateHandler(w.deps), post({ runId: RUN, mode }));
  return { ...answer, wrote: w.db.calls.some((c) => c.name === "payroll_stubs_write") };
}
async function files({ bills, threshold = RULE, totals: rows = [totals()] }: Case, over: Record<string, unknown> = {}) {
  const { inputs } = await paymentInputs();
  const live: Record<string, unknown> = {
    ...inputs, kind: "US_CONTRACTOR", stubs: [], staff: [], taxDeposits: [], history: [], approval: null, contractorPayments: bills, contractor_totals: [totals()], form1099NecThresholdCents: RULE,
    accounts: [], reviews: [{ payeeId: CONTRACTOR, code: "NEW_PAYEE", reviewedBy: MANAGER }], checks: [{ payeeId: CONTRACTOR, checkNumber: "1002", addressLines: ["1 Example St"] }],
  };
  const w = world({ handlers: { payroll_payment_inputs: () => live, payroll_payments_read: () => paymentsRead(), payroll_file_record: recordFile } });
  const ask = (body: unknown) => send(createFilesHandler(w.deps), post(body));
  // The hash comes from the same payments with the right facts, so the only thing wrong afterwards is what the case changes.
  Object.assign(live, { payment_started: true });
  const seen = (await ask({ kind: "PAYMENTS_PREVIEW", runId: RUN })).json;
  Object.assign(live, { payment_started: false, contractor_totals: rows, form1099NecThresholdCents: threshold, approval: { batchHash: seen.batchHash, totalCents: seen.totalCents }, ...over });
  const preview = await ask({ kind: "PAYMENTS_PREVIEW", runId: RUN });
  const file = await ask({ kind: "CHECKS", runId: RUN, batchHash: seen.batchHash });
  return { preview, file, recorded: w.db.calls.some((c) => c.name === "payroll_file_record") };
}
const words = (answer: { json: { items?: { message: string }[]; problems?: { message: string }[] } }) => JSON.stringify(answer.json);

test("a changed yearly amount is refused at the preview, the calculation and the payment file", async () => {
  const changed: Case = { bills: [bill("a", 300_000, 0)], threshold: 900_000_00 };
  for (const [mode, approved] of [["PREVIEW", false], ["PREVIEW", true], ["CALCULATE", true]] as const) {
    const answer = await calculate({ ...changed, approved }, mode);
    assert.deepEqual([answer.status, answer.json.code, answer.wrote], [409, "WITHHOLDING_DIFFERS", false]);
    assert.match(words(answer), /yearly Form 1099 amount/);
  }
  // Also when nothing would be held back either way.
  assert.equal((await calculate({ bills: [bill("a", 1_000, 0)], threshold: RULE - 1 })).status, 409);
  const paid = await files({ bills: [bill("a", 1_000, 0)], threshold: RULE + 1 });
  assert.deepEqual([paid.preview.json.code, paid.file.json.code, paid.recorded], ["WITHHOLDING_DIFFERS", "WITHHOLDING_DIFFERS", false]);
});

test("the server's own withholding must match what was frozen", async () => {
  const cases: [string, Case, number][] = [
    ["reaches the amount, nothing held", { bills: [bill("a", RULE, 0)] }, 409],
    ["reaches the amount, 24% held", { bills: [bill("a", RULE, 50_400)] }, 200],
    ["one cent short", { bills: [bill("a", RULE - 1, 0)] }, 200],
    ["held, but the wrong amount", { bills: [bill("a", RULE, 1)] }, 409],
    ["last year yes, nothing held", { bills: [bill("a", 10_000, 0, { reportedOrWithheldLastYear: true })] }, 409],
    ["last year yes, held", { bills: [bill("a", 10_000, 2_400, { reportedOrWithheldLastYear: true })] }, 200],
    ["last year not answered", { bills: [bill("a", 10_000, 0, { reportedOrWithheldLastYear: undefined })] }, 409],
    ["last year not answered, not needed", { bills: [bill("a", RULE, 50_400, { reportedOrWithheldLastYear: undefined })] }, 200],
    ["good taxpayer number, nothing held", { bills: [bill("a", RULE, 0)], totals: [totals({ backupWithholding: false })] }, 200],
    ["good taxpayer number, held", { bills: [bill("a", RULE, 50_400)], totals: [totals({ backupWithholding: false })] }, 409],
    ["no yearly amount sent", { bills: [bill("a", 10_000, 0)], threshold: null }, 409],
    ["contractor's totals missing", { bills: [bill("a", 10_000, 0)], totals: [] }, 409],
    ["totals for another year", { bills: [bill("a", 10_000, 0)], totals: [totals({ year: 2026 })] }, 409],
    ["the parts do not add up", { bills: [bill("a", 10_000, 0, { netCents: 9_000 })] }, 409],
  ];
  for (const [name, given, status] of cases) {
    assert.equal((await calculate(given)).status, status, `calculate: ${name}`);
    if (name === "the parts do not add up") continue; // the payments module refuses that one itself
    const { preview, file, recorded } = await files(given);
    assert.deepEqual([preview.status, file.status, recorded], [status, status, status === 200], `files: ${name} ${file.text}`);
  }
});

test("other approved payments that are not sent yet count toward the year", async () => {
  const half = [bill("a", 150_000, 0)];
  assert.equal((await calculate({ bills: half })).status, 200);
  for (const rows of [[totals({ pendingCents: 150_000 })], [totals({ paidCents: 100_000, pendingCents: 50_000 })], [totals({ paidCents: 150_000 })]]) {
    assert.equal((await calculate({ bills: half, totals: rows })).json.code, "WITHHOLDING_DIFFERS");
    assert.equal((await files({ bills: half, totals: rows })).file.json.code, "WITHHOLDING_DIFFERS");
    assert.equal((await calculate({ bills: [bill("a", 150_000, 36_000)], totals: rows })).status, 200);
  }
});

test("two payments in one run count one after the other; card payments are left out", async () => {
  assert.equal((await calculate({ bills: [bill("a", 150_000, 0), bill("b", 150_000, 36_000)] })).status, 200);
  assert.equal((await calculate({ bills: [bill("a", 150_000, 0), bill("b", 150_000, 0)] })).status, 409);
  const card = { method: "CARD_OR_PAYMENT_APP" };
  assert.equal((await calculate({ bills: [bill("a", 500_000, 0, card), bill("b", 150_000, 0)] })).status, 200);
  assert.equal((await calculate({ bills: [bill("a", 500_000, 120_000, card)] })).status, 409);
  // A run paid only by card needs neither the yearly amount nor the totals.
  assert.equal((await calculate({ bills: [bill("a", 500_000, 0, card)], threshold: null, totals: [] })).status, 200);
});

test("a payment sent again was checked before it first went out", async () => {
  const { file } = await files({ bills: [bill("a", RULE, 0)] }, { sending_again: true });
  assert.notEqual(file.json.code, "WITHHOLDING_DIFFERS");
});

test("the second person's approval preview refuses it too, in plain words", async () => {
  const inputs = calcInputs({ staff: [], employer: null, approved: false, contractor_totals: [totals()] },
    regularContent({ kind: "US_CONTRACTOR", lines: [], rows: [], request: { contractors: [bill("a", RULE, 0)], form1099NecThresholdCents: RULE }, estimated_gross_cents: null }));
  const w = world({ handlers: {
    payroll_calc_inputs: () => inputs,
    payroll_waiting_for_me: () => [{ kind: "RUN", id: RUN, version: 1, staff_id: null, name: null, asked_by: "Synthetic Manager", asked_at: "2027-06-01T00:00:00Z" }],
    payroll_approval_read: () => ({ run: { id: RUN, frozen_by_name: "Synthetic Manager", content_hash: "c".repeat(64) }, can_approve: true, problem: null, approval: null, changed: false }),
  } });
  const answer = await send(createApprovalsHandler(w.deps), post({ kind: "RUN", id: RUN }));
  assert.equal(answer.json.code, "WITHHOLDING_DIFFERS", answer.text);
  assert.match(answer.text, /Synthetic Contractor: \$504\.00 must be held back/);
  assert.ok(!answer.text.includes(STAFF_A));
});
