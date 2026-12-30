// Undoing pay that never went out, for named people in a run others were paid from. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestedMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import type { Paystub } from "../../supabase/functions/_shared/payroll/contract.ts";
import { createAccountingHandler } from "../../supabase/functions/_shared/payroll/server/accounting.ts";
import type { PlanCorrectionResponse } from "../../supabase/functions/_shared/payroll/server/api-types.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { createDueHandler } from "../../supabase/functions/_shared/payroll/server/due-handler.ts";
import { correctionClinic, FIX, hours, RUN_2, twoRuns } from "./correction-clinic.ts";
import { employerRead, filingInputs } from "./payments-fixture.ts";
import { calcInputs, CONTRACTOR, post, regularContent, RUN, send, STAFF_A, STAFF_B, world } from "./helpers.ts";
import type { Rpc } from "./helpers.ts";

const NEW_YEAR = new Date("2028-01-05T16:00:00Z");
const DECEMBER = "2027-12-30";
const waiting = (payeeId: string, over: Record<string, unknown> = {}) =>
  ({ payee_id: payeeId, payee_kind: "STAFF", name: "Synthetic Person", payment_id: null, amount_cents: 1000, problem: "NOT_IN_A_FILE", reason: "Not in a payment file or check list yet", ...over });
const item = (payeeId: string, over: Record<string, unknown> = {}) => ({ idempotency_key: `synthetic-${payeeId}`, payee_id: payeeId, amount_cents: 1000, paid_on: null, returned: null, void: false, ...over });
/** The bank file went out. `outstanding` is who is still waiting, `open` is another file that is not marked as sent. */
const payments = (outstanding: unknown[], open: Record<string, unknown>[] = []): Record<string, Rpc> => ({
  payroll_payments_read: (a) => ({ run_id: a.p_run, payment_complete: false, payment_started: true, outstanding, files: [{ id: a.p_run, kind: "BANK_FILE", file_name: "synthetic.ach", resend: false, status: "SENT", payday: DECEMBER, sent_on: DECEMBER, items: [item(STAFF_B, { paid_on: DECEMBER })] }, ...open] }),
  payroll_plan_freeze: (a) => ({ id: a.p_id }),
});
const base = { mode: "PLAN_CORRECTION", runId: RUN, correctionRunId: FIX, mistake: "REVERSE_UNPAID", reason: "Check never handed over" };
const codes = (list: { code: string }[]) => list.map((b) => b.code);
const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
const standing = { reversed: false, reverses_id: null };

async function december(outstanding: unknown[], now = NEW_YEAR, open: Record<string, unknown>[] = []) {
  const c = correctionClinic(now, payments(outstanding, open));
  await c.add(RUN, hours(DECEMBER, "2027-12-13", "2027-12-26", 30, ["2027-12-13", "2027-12-20"]));
  return c;
}
const mapping = { ...suggestedMapping(), version: "3" };
const journal = async (stubs: Paystub[], calc: Rpc) => {
  const w = world({ handlers: { payroll_accounting_inputs: () => ({ stubs, deposit: null, mapping, staffInfo: [STAFF_A, STAFF_B].map((staffId) => ({ staffId, staffGroup: "TECHNICIANS", workersCompClass: null, retirementPlanType: null })), version: 1 }), payroll_calc_inputs: calc } });
  return send(createAccountingHandler({ ...w.deps, qboPoster: null, qboPostingEnabled: false }), post({ runId: FIX }));
};

test("an employee whose December check was never handed over is taken out of December, alone", async () => {
  const c = await december([waiting(STAFF_A)]);
  c.state.deposits.push({ ...standing, run_ids: [RUN] });
  const before = structuredClone(c.state.runs.get(RUN)!.stubs);
  const answer = await c.ask({ ...base, staffIds: [STAFF_A] });
  assert.equal(answer.status, 200, answer.text);
  const plan: PlanCorrectionResponse = answer.json;
  assert.deepEqual([plan.ok, plan.markForCpa, plan.payday, plan.blocks], [true, false, DECEMBER, []]);
  assert.deepEqual(plan.records.map((r) => [r.role, r.stub.staffId, r.stub.payday]), [["REVERSAL", STAFF_A, DECEMBER]]);
  assert.deepEqual([plan.payToStaff, plan.recoverFromStaff], [[], []], "nobody was paid, so nobody owes anything");
  assert.match(plan.afterwards.find((a) => a.kind === "TAX_DEPOSIT")!.what, /^\$[\d,.]+ of tax .*already deposited/);
  assert.ok(plan.warnings.some((w) => w.code === "READY_LAST_YEAR"), "pay they could have had in December stays in December");
  assert.deepEqual(plan.freeze!.data.request.reversesUnpaid, { staffIds: [STAFF_A] });

  const saved = await c.ask({ ...base, mode: "SAVE_CORRECTION", staffIds: [STAFF_A], expected: plan.expected });
  assert.equal(saved.status, 200, saved.text);
  const { p_kind, p_data } = c.db.calls.find((x) => x.name === "payroll_plan_freeze")!.args as { p_kind: string; p_data: Parameters<typeof c.freeze>[2] };
  c.freeze(FIX, p_kind, p_data);
  c.state.runs.get(FIX)!.approved = true;
  assert.equal((await c.ask({ runId: FIX, mode: "CALCULATE" })).status, 200);
  const fix = c.state.runs.get(FIX)!;
  assert.deepEqual(c.state.runs.get(RUN)!.stubs, before, "nothing stored changes");
  const mine = before.find((s) => s.staffId === STAFF_A)!;
  assert.equal(sum(fix.liabilities.map((l) => l.cents)), -sum([...mine.employeeTaxes, ...mine.employerTaxes].map((t) => t.cents)));
  assert.ok(fix.liabilities.every((l) => l.payday === DECEMBER));

  const books = await journal(fix.stubs, () => calcInputs());
  assert.equal(books.status, 200, books.text);
  assert.equal(books.json.date, DECEMBER);
  assert.ok(books.json.lines.some((l: { debitCents: number }) => l.debitCents === mine.netCents), "take-home pay goes back to the bank account");

  // Every 2027 return counts only the person who was paid.
  const inputs = await filingInputs();
  const paid = before.filter((s) => s.staffId === STAFF_B);
  const rows = [RUN, FIX].flatMap((id) => c.state.runs.get(id)!.liabilities.map((l) => ({ id: `${id}:${l.agency}`, run_id: id, agency: l.agency, payday: l.payday, return_period_end: l.returnPeriodEnd, cents: l.cents, superseded: false, paid_outside: false, content: l })));
  // As payroll_ledger_read gives them: what the correction took off, by return.
  const credits = fix.liabilities.map((l) => ({ run_id: FIX, agency: l.agency, tax_period_end: l.returnPeriodEnd, credit_cents: -l.cents, used_cents: 0, left_cents: -l.cents, plan_id: null, needs_amended_return: false }));
  const figures = async (stubs: Paystub[], form: string, end: string) => {
    const w = world({ now: NEW_YEAR, handlers: {
      payroll_liabilities_read: (a) => (a.p_year === 2027 ? rows : []), payroll_ledger_read: (a) => ({ year: a.p_year, deposits: [], filings: [], tax_credits: a.p_year === 2027 ? credits : [] }), payroll_employer_read: () => employerRead(), payroll_contractors_read: () => [],
      payroll_filing_inputs: () => ({ ...inputs, stubs }), payroll_staff_info_read: () => [],
    } });
    const ask = (body: unknown) => send(createDueHandler(w.deps), post(body));
    const due = (await ask({ kind: "DUE" })).json;
    const owes = (agency: string) => sum(due.payments.filter((p: { agency: string }) => p.agency === agency).map((p: { amountCents: number }) => p.amountCents));
    const left = paid[0].employeeTaxes.concat(paid[0].employerTaxes).filter((t) => ["FIT", "SS_EE", "SS_ER", "MED_EE", "MED_ER", "ADDL_MED"].includes(t.code));
    assert.equal(owes("IRS_941"), sum(left.map((t) => t.cents)), "the payment due falls to the other person's tax");
    const key = due.filings.find((f: { recordAs: { form: string }; periodEnd: string }) => f.recordAs.form === form && f.periodEnd === end)?.key;
    assert.ok(key, `${form} is due`);
    return (await ask({ kind: "FILING_FIGURES", year: 2027, taskId: key })).json.lines;
  };
  for (const [form, end] of [["941", "2027-12-31"], ["940", "2027-12-31"], ["W2 SSA", "2027-12-31"], ["CO UI", "2027-12-31"], ["CO FAMLI", "2027-12-31"]]) {
    const [now, only, was] = [await figures([...before, ...fix.stubs], form, end), await figures(paid, form, end), await figures(before, form, end)];
    const amounts = (lines: [string, string][]) => lines.filter(([, v]) => /^\$/.test(v));
    assert.deepEqual(amounts(now), amounts(only), form);
    assert.notDeepEqual(amounts(now), amounts(was), form);
  }
});

test("later paychecks that year are worked out again, and only their difference is money", async () => {
  const c = await twoRuns(undefined, payments([waiting(STAFF_A)]));
  const plan: PlanCorrectionResponse = (await c.ask({ ...base, staffIds: [STAFF_A] })).json;
  assert.equal(plan.ok, true, JSON.stringify(plan.blocks));
  const next = c.state.runs.get(RUN_2)!.stubs.find((s) => s.staffId === STAFF_A)!;
  assert.deepEqual(plan.freeze!.data.request.recalculatedStubIds, [next.stubId]);
  assert.ok(plan.records.every((r) => r.stub.staffId === STAFF_A));
  const later = sum(plan.records.filter((r) => r.originalRunId === RUN_2).map((r) => r.stub.netCents));
  assert.equal(sum(plan.payToStaff.map((m) => m.cents)) - sum(plan.recoverFromStaff.map((m) => m.cents)), later);
  assert.ok(!plan.warnings.some((w) => w.code === "READY_LAST_YEAR"));
  c.freeze(FIX, plan.freeze!.kind, plan.freeze!.data);
});

const openFile = (kind: string, over: Record<string, unknown> = {}) => ({ id: FIX, kind, file_name: "synthetic", resend: false, status: "MADE", payday: DECEMBER, items: [item(STAFF_B, over)] });
test("someone on a check list that is not marked as sent can be reversed without canceling the list", async () => {
  const c = await december([waiting(STAFF_B, { problem: "NOT_SENT" })], NEW_YEAR, [openFile("CHECKS")]);
  const plan: PlanCorrectionResponse = (await c.ask({ ...base, staffIds: [STAFF_B] })).json;
  assert.deepEqual([plan.ok, plan.blocks, plan.records.length], [true, [], 1]);
  assert.match(plan.afterwards.find((a) => a.kind === "CANCEL_PAYMENT")!.what, /Destroy any check.*rest of the check list stands/);
  // A canceled bank file no longer holds them.
  const canceled = await december([waiting(STAFF_B)], NEW_YEAR, [{ ...openFile("BANK_FILE"), status: "VOIDED" }]);
  assert.equal((await canceled.ask({ ...base, staffIds: [STAFF_B] })).json.ok, true);
});

test("someone already paid, sent back, or in a live file is refused by name", async () => {
  const cases: [unknown[], string, RegExp][] = [
    [[waiting(STAFF_A)], "ALREADY_PAID", /was already paid/],
    [[waiting(STAFF_B, { problem: "RETURNED" })], "SEND_AGAIN", /came back/],
    [[waiting(STAFF_B, { problem: "NOT_SENT" })], "CANCEL_FILE_FIRST", /not marked as sent/],
  ];
  for (const [outstanding, code, says] of cases) {
    const c = await december(outstanding, NEW_YEAR, [openFile("BANK_FILE")]);
    const plan: PlanCorrectionResponse = (await c.ask({ ...base, staffIds: [STAFF_B] })).json;
    assert.deepEqual([plan.ok, plan.markForCpa, codes(plan.blocks), plan.records, plan.freeze], [false, false, [code], [], null]);
    assert.match(plan.blocks[0].message, says);
    assert.equal(plan.blocks[0].about, STAFF_B);
    const save = await c.ask({ ...base, mode: "SAVE_CORRECTION", staffIds: [STAFF_B], expected: { planHash: "a".repeat(64), payday: DECEMBER, people: [] } });
    assert.deepEqual([save.status, save.json.code, c.db.count("payroll_plan_freeze")], [409, "CANNOT_SAVE", 0]);
  }
});

test("unclear requests are refused", async () => {
  const c = await december([waiting(STAFF_A)]);
  for (const over of [{}, { staffIds: [] }, { staffIds: [STAFF_A, STAFF_A] }, { staffIds: [STAFF_A], paymentIds: ["bill-1"] }, { staffIds: ["x"] }, { people: [{ staffId: STAFF_A }] }, { staffIds: [STAFF_A], reason: "" }]) {
    assert.equal((await c.ask({ ...base, ...over })).status, 400, JSON.stringify(over));
  }
  assert.equal((await c.ask({ ...base, paymentIds: ["bill-1"] })).json.code, "PICK_PEOPLE");
});

const bill = (paymentId: string, held: number, over: Record<string, unknown> = {}) => ({
  paymentId, contractorId: CONTRACTOR, displayName: "Synthetic Contractor", paidOn: DECEMBER, grossCents: 100_000, reportableCents: 100_000, backupWithholdingCents: held, netCents: 100_000 - held,
  method: "CHECK", account: null, reportedOrWithheldLastYear: true, ...over,
});
function contractorClinic(outstanding: unknown[]) {
  const content = regularContent({ kind: "US_CONTRACTOR", payday: DECEMBER, lines: [], rows: [], estimated_gross_cents: null, request: { contractors: [bill("bill-1", 24_000), bill("bill-2", 24_000)], form1099NecThresholdCents: 210_000 } });
  const original = calcInputs({ staff: [], employer: null, approved: true, written: true }, content);
  let fix: ReturnType<typeof calcInputs> | null = null;
  const calc: Rpc = (a) => (a.p_run === RUN ? original : fix);
  const w = world({ now: NEW_YEAR, handlers: {
    ...payments(outstanding), payroll_calc_inputs: calc, payroll_stubs_read: () => [], payroll_accounting_postings_read: () => [],
    payroll_ledger_read: () => ({ year: 2027, tax_credits: [], deposits: [{ ...standing, run_ids: [RUN] }], filings: [{ ...standing, agency: "IRS_945", period_end: "2027-12-31" }] }),
    payroll_stubs_write: (a) => ({ run_id: a.p_run, stubs: (a.p_stubs as unknown[]).length, sha256: "b".repeat(64) }),
  } });
  const ask = (body: unknown) => send(createCalculateHandler(w.deps), post(body));
  /** What payroll_calc_inputs gives for the saved run. */
  const store = (data: Record<string, unknown>, canceled: unknown[]) => {
    const frozen = regularContent({ kind: "FIX_MISTAKE", payday: data.payday, lines: [], rows: [], estimated_gross_cents: null, request: data.request });
    const made = calcInputs({ staff: [], employer: null, approved: true, written: false, canceled_payments: canceled }, frozen);
    fix = { ...made, run: { ...made.run, id: FIX, corrects_run_id: RUN } };
  };
  return { ...w, ask, store, calc };
}
const waitingBill = (id: string, over: Record<string, unknown> = {}) => waiting(CONTRACTOR, { payee_kind: "CONTRACTOR", payment_id: id, ...over });

test("a contractor payment that never went out is taken out of December, alone", async () => {
  const c = contractorClinic([waitingBill("bill-2")]);
  const ask = { ...base, paymentIds: ["bill-2"] };
  const answer = await c.ask(ask);
  assert.equal(answer.status, 200, answer.text);
  const plan: PlanCorrectionResponse = answer.json;
  assert.deepEqual([plan.ok, plan.payday, plan.records], [true, DECEMBER, []]);
  assert.deepEqual(plan.canceledPayments, [{ paymentId: "bill-2", contractorId: CONTRACTOR, name: "Synthetic Contractor", grossCents: 100_000, backupWithholdingCents: 24_000, netCents: 76_000 }]);
  assert.deepEqual(plan.taxChange, [{ agency: "IRS_945", cents: -24_000, lines: [{ code: "BACKUP_WH", cents: -24_000 }] }]);
  assert.match(plan.afterwards.find((a) => a.kind === "TAX_DEPOSIT")!.what, /^\$240\.00 .*already deposited/);
  assert.deepEqual(plan.afterwards.find((a) => a.kind === "AMENDED_FILING")!.forms, ["Form 945-X", "Form 1099-NEC (corrected)"]);

  const stale = await c.ask({ ...ask, mode: "SAVE_CORRECTION", expected: { ...plan.expected, planHash: "a".repeat(64) } });
  assert.equal(stale.json.code, "PLAN_CHANGED");
  assert.equal((await c.ask({ ...ask, mode: "SAVE_CORRECTION", expected: plan.expected })).status, 200);
  const { p_data } = c.db.calls.find((x) => x.name === "payroll_plan_freeze")!.args as { p_data: { payday: string; request: Record<string, unknown>; corrects_run_id: string } };
  assert.deepEqual([p_data.payday, p_data.corrects_run_id, p_data.request.records, p_data.request.recalculatedStubIds, p_data.request.reversesUnpaid], [DECEMBER, RUN, [], [], { paymentIds: ["bill-2"] }]);

  c.store(p_data, [{ paymentId: "bill-2", contractorId: CONTRACTOR, payday: DECEMBER, backupWithholdingCents: 24_000 }]);
  const done = await c.ask({ runId: FIX, mode: "CALCULATE" });
  assert.equal(done.status, 200, done.text);
  const { p_stubs, p_liabilities } = c.db.calls.find((x) => x.name === "payroll_stubs_write")!.args;
  assert.deepEqual(p_stubs, []);
  assert.deepEqual(p_liabilities, [{ runId: FIX, payday: DECEMBER, agency: "IRS_945", returnPeriodEnd: "2027-12-31", lines: [{ code: "BACKUP_WH", cents: -24_000 }], cents: -24_000 }]);

  const books = await journal([], c.calc);
  assert.equal(books.status, 200, books.text);
  assert.deepEqual([books.json.date, books.json.debitCents, books.json.creditCents], [DECEMBER, 100_000, 100_000]);
  assert.deepEqual(books.json.lines.map((l: { debitCents: number; creditCents: number }) => l.debitCents - l.creditCents).sort((a: number, b: number) => a - b), [-100_000, 24_000, 76_000]);
});

test("a contractor already paid is refused, and the wrong list of payments never calculates", async () => {
  const c = contractorClinic([waitingBill("bill-2")]);
  const plan: PlanCorrectionResponse = (await c.ask({ ...base, paymentIds: ["bill-1"] })).json;
  assert.deepEqual([plan.ok, codes(plan.blocks), plan.freeze], [false, ["ALREADY_PAID"], null]);
  assert.equal((await c.ask({ ...base, paymentIds: ["bill-9"] })).json.code, "PAYMENT_NOT_FOUND");
  assert.equal((await c.ask({ ...base, staffIds: [STAFF_A] })).json.code, "PICK_PAYMENTS");
  c.store({ payday: DECEMBER, request: { records: [], recalculatedStubIds: [], reversesUnpaid: { paymentIds: ["bill-2"] } } }, []);
  const missing = await c.ask({ runId: FIX, mode: "CALCULATE" });
  assert.deepEqual([missing.status, missing.json.code], [409, "PAYMENTS_DIFFER"]);
});
