// The due list and the prepared return figures. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DuePayment, DueResponse, FilingFiguresResponse } from "../../supabase/functions/_shared/payroll/server/api-types.ts";
import { createDueHandler } from "../../supabase/functions/_shared/payroll/server/due-handler.ts";
import { CONTRACTOR, post, REQUEST, RUN, send, STAFF_A, STAFF_B, world } from "./helpers.ts";
import type { Rpc } from "./helpers.ts";
import { employerRead, filingInputs } from "./payments-fixture.ts";

const RUN_2 = "00000000-0000-4000-8000-0000000000f2";
const owed = (payday: string, cents: number, over: Record<string, unknown> = {}) => {
  const run = (over.run_id as string) ?? RUN;
  return {
    id: `${run}:${payday}`, run_id: run, agency: "IRS_941", payday, return_period_end: "2027-06-30", cents, superseded: false, paid_outside: false,
    content: { runId: run, payday, agency: "IRS_941", returnPeriodEnd: "2027-06-30", lines: [{ code: "FIT", cents }], cents }, ...over,
  };
};
const deposit = (over: Record<string, unknown> = {}) => ({
  id: REQUEST, agency: "IRS_941", period_start: "2027-05-01", period_end: "2027-05-31", amount_cents: 100_000, due_on: "2027-06-15", paid_on: "2027-06-10", confirmation: "synthetic-1", reversed: false, reverses_id: null, ...over,
});
const credit = (over: Record<string, unknown> = {}) => ({ run_id: RUN_2, agency: "IRS_941", tax_period_end: "2027-06-30", credit_cents: 10_000, used_cents: 0, left_cents: 10_000, plan_id: null, needs_amended_return: false, ...over });

const start = (facts: { liabilities?: unknown[]; deposits?: unknown[]; filings?: unknown[]; credits?: unknown[]; employer?: unknown; contractors?: unknown[] } = {}, handlers: Record<string, Rpc> = {}, now = new Date("2027-06-20T16:00:00Z")) => {
  const of = (year: unknown, rows: unknown[] | undefined) => (year === 2027 ? rows ?? [] : []);
  const w = world({
    now,
    handlers: {
      payroll_liabilities_read: (a) => of(a.p_year, facts.liabilities), payroll_ledger_read: (a) => ({ year: a.p_year, deposits: of(a.p_year, facts.deposits), filings: of(a.p_year, facts.filings), tax_credits: of(a.p_year, facts.credits) }),
      payroll_employer_read: () => facts.employer ?? employerRead(), payroll_contractors_read: () => facts.contractors ?? [], ...handlers,
    },
  });
  return { ...w, ask: (body: Record<string, unknown>) => send(createDueHandler(w.deps), post(body)) };
};
async function due(facts: Parameters<typeof start>[0], now?: Date): Promise<DueResponse> {
  const answer = await start(facts, {}, now).ask({ kind: "DUE" });
  assert.equal(answer.status, 200, answer.text);
  const list: DueResponse = answer.json;
  for (const p of list.payments) {
    assert.equal(p.amountCents, p.beforeCreditsCents - p.creditCents);
    assert.equal(p.outstandingCents, Math.max(0, p.amountCents - p.paidCents));
  }
  return list;
}
const money = (p: DuePayment) => [p.periodStart, p.beforeCreditsCents, p.creditCents, p.amountCents, p.paidCents, p.outstandingCents, p.done];
const MAY = owed("2027-05-14", 100_000);
const JUNE = owed("2027-06-11", 80_000, { run_id: RUN_2 });

test("a credit already used by a payment is not taken off again", async () => {
  // $1,000 owed for May; a $100 credit made the payment $900.
  const list = await due({ liabilities: [MAY, JUNE], deposits: [deposit({ amount_cents: 90_000 })], credits: [credit({ used_cents: 10_000, left_cents: 0 })] });
  assert.deepEqual(list.payments.map(money), [["2027-05-01", 100_000, 10_000, 90_000, 90_000, 0, true], ["2027-06-01", 80_000, 0, 80_000, 0, 80_000, false]]);
  assert.deepEqual(list.credits, []);
});

test("an unused credit lowers one payment, once, in its own return period and agency only", async () => {
  const list = await due({ liabilities: [MAY, JUNE], credits: [credit()] });
  assert.deepEqual(list.payments.map((p) => p.outstandingCents), [90_000, 80_000]);
  assert.match(list.payments[0].sentence, /^Pay \$900\.00 to .* Start by /);
  for (const over of [{ tax_period_end: "2027-03-31" }, { agency: "CO_DOR" }]) {
    const other = await due({ liabilities: [MAY], credits: [credit(over)] });
    assert.deepEqual([other.payments[0].outstandingCents, other.credits[0].leftCents], [100_000, 10_000]);
  }
});

test("a credit left after the return was filed lowers nothing, and says so", async () => {
  const list = await due({ liabilities: [MAY, JUNE], credits: [credit({ needs_amended_return: true })] });
  assert.deepEqual(list.payments.map((p) => p.creditCents), [0, 0]);
  assert.deepEqual(list.credits.map((c) => [c.leftCents, c.needsAmendedReturn]), [[10_000, true]]);
});

test("part payments, reversed payments, reversed runs and tax sent in elsewhere", async () => {
  assert.deepEqual((await due({ liabilities: [MAY], deposits: [deposit({ amount_cents: 40_000 })] })).payments.map((p) => [p.paidCents, p.outstandingCents]), [[40_000, 60_000]]);
  assert.equal((await due({ liabilities: [MAY], deposits: [deposit({ reversed: true }), deposit({ id: RUN_2, amount_cents: -100_000, reverses_id: REQUEST })] })).payments[0].paidCents, 0);
  assert.deepEqual((await due({ liabilities: [{ ...MAY, superseded: true }, { ...JUNE, paid_outside: true }] })).payments, []);
  // One payment for the quarter covers the months inside it, and no cent twice.
  const wide = await due({ liabilities: [MAY, JUNE], deposits: [deposit({ period_start: "2027-04-01", period_end: "2027-06-30", amount_cents: 120_000 })] });
  assert.deepEqual(wide.payments.map((p) => p.paidCents), [100_000, 20_000]);
});

test("without payment schedules it says what to enter and guesses nothing", async () => {
  const list = await due({ liabilities: [MAY], employer: employerRead({ federal_deposit_schedule: null }) });
  assert.deepEqual([list.payments, list.problems[0].setup], [[], true]);
});

test("returns to file, with what a filed one is recorded as; last year's contractor return stays on the list", async () => {
  const filed = { id: REQUEST, agency: "IRS_941", form: "941", period_start: "2027-04-01", period_end: "2027-06-30", filed_on: "2027-07-20", confirmation: "synthetic-2", reversed: false, reverses_id: null };
  const gone = { contractor_id: CONTRACTOR, name: "Synthetic Contractor", active: false, entity_type: "INDIVIDUAL", paid_this_year_cents: 0 };
  const list = await due({ liabilities: [MAY], filings: [filed], contractors: [gone] }, new Date("2028-01-05T16:00:00Z"));
  const quarter = list.filings.find((f) => f.recordAs.form === "941" && f.periodEnd === "2027-06-30")!;
  assert.deepEqual([quarter.done, quarter.recordAs.agency], [true, "IRS_941"]);
  assert.equal(list.filings.find((f) => f.recordAs.form === "941" && f.periodEnd === "2027-12-31")!.done, false);
  assert.ok(list.filings.some((f) => f.recordAs.form === "1099-NEC" && f.periodEnd === "2027-12-31"));
});

test("the figures for a return come from the server, with names and no account or tax numbers", async () => {
  const inputs = await filingInputs();
  const s = start({ liabilities: [MAY], deposits: [deposit()], contractors: [{ contractor_id: CONTRACTOR, name: "Synthetic Contractor", active: true, entity_type: "INDIVIDUAL", paid_this_year_cents: 0 }] }, {
    payroll_filing_inputs: () => ({
      ...inputs, contractorPayments: [["bill-1", "2027-05-14"], ["bill-2", null]].map(([paymentId, sentOn]) => ({
        paymentId, runId: RUN, contractorId: CONTRACTOR, payday: "2027-05-14", method: "CHECK", grossCents: 300_000, reportableCents: 300_000, backupWithholdingCents: 0, netCents: 300_000, sentOn, sentHow: null,
      })),
    }),
    payroll_staff_info_read: () => [{ staff_id: STAFF_A, name: "Synthetic Person A" }, { staff_id: STAFF_B, name: "Synthetic Person B" }],
  }, new Date("2027-07-06T16:00:00Z"));
  const list: DueResponse = (await s.ask({ kind: "DUE" })).json;
  const figures = async (form: string, end: string): Promise<FilingFiguresResponse> => {
    const answer = await s.ask({ kind: "FILING_FIGURES", year: 2027, taskId: list.filings.find((f) => f.recordAs.form === form && f.periodEnd === end)!.key });
    assert.equal(answer.status, 200, answer.text);
    return answer.json;
  };
  const f941 = await figures("941", "2027-06-30");
  assert.deepEqual(f941.lines.find(([name]) => name === "Line 13: Payments made"), ["Line 13: Payments made", "$1,000.00"]);
  assert.ok(f941.checks.length > 0);
  const state = await figures("CO UI", "2027-06-30");
  assert.ok(state.tables[0].rows.some((r) => r[0] === "Synthetic Person A"));
  // Only the payment that was sent counts, and the other is a problem to clear first.
  const nec = await figures("1099-NEC", "2027-12-31");
  assert.deepEqual(nec.lines.find(([name]) => name === "Box 1 total"), ["Box 1 total", "$3,000.00"]);
  assert.match(nec.checks.filter((c) => !c.ok).map((c) => c.message).join(" "), /Synthetic Contractor.*2027-05-14.*not marked as sent/);
  const checks = await s.ask({ kind: "YEAR_CHECKS", year: 2027 });
  assert.equal(checks.status, 200, checks.text);
  assert.ok(checks.json.checks.length > 0);
  assert.equal((await s.ask({ kind: "FILING_FIGURES", year: 2027, taskId: "FORM_941:nope" })).json.code, "NO_SUCH_RETURN");
});

test("a staff account with a blank name does not stop anyone's return", async () => {
  const inputs = await filingInputs();
  const s = start({ liabilities: [MAY], deposits: [deposit()] }, {
    payroll_filing_inputs: () => inputs,
    payroll_staff_info_read: () => [{ staff_id: STAFF_A, name: "Synthetic Person A" }, { staff_id: STAFF_B, name: "" }],
  }, new Date("2027-07-06T16:00:00Z"));
  const list: DueResponse = (await s.ask({ kind: "DUE" })).json;
  for (const filing of list.filings.filter((f) => f.periodEnd <= "2027-06-30")) {
    const answer = await s.ask({ kind: "FILING_FIGURES", year: 2027, taskId: filing.key });
    assert.equal(answer.status, 200, `${filing.key}: ${answer.text}`);
  }
  const state = await s.ask({ kind: "FILING_FIGURES", year: 2027, taskId: list.filings.find((f) => f.recordAs.form === "CO UI" && f.periodEnd === "2027-06-30")!.key });
  assert.deepEqual(state.json.tables[0].rows.map((r: string[]) => r[0]).sort(), ["Synthetic Person A", "Unnamed"]);
  const checks = await s.ask({ kind: "YEAR_CHECKS", year: 2027 });
  assert.equal(checks.status, 200, checks.text);
});

test("tax held back from a contractor: a payment and Form 945, or what to enter first", async () => {
  const cents = 300_000;
  const held = owed("2027-05-14", cents, { agency: "IRS_945", return_period_end: "2027-12-31", content: { runId: RUN, payday: "2027-05-14", agency: "IRS_945", returnPeriodEnd: "2027-12-31", lines: [{ code: "BACKUP_WH", cents }], cents } });
  const waiting = await due({ liabilities: [held, MAY] });
  assert.deepEqual(waiting.payments.map((p) => p.agency), ["IRS_941"]);
  assert.deepEqual(waiting.problems.map((p) => p.setup), [true]);
  assert.match(waiting.problems[0].message, /^Needs setup: Form 945\. .*2025 Form 945/);
  assert.ok(!(await due({ liabilities: [MAY] })).filings.some((f) => f.recordAs.form === "945"), "no Form 945 without tax held back");

  const inputs = await filingInputs();
  const s = start({
    liabilities: [held], employer: employerRead({ form_945_lookback: { 2027: 0 } }), deposits: [deposit({ agency: "IRS_945", amount_cents: cents })],
    contractors: [{ contractor_id: CONTRACTOR, name: "Synthetic Contractor", active: true, entity_type: "INDIVIDUAL", paid_this_year_cents: 0 }],
  }, {
    payroll_filing_inputs: () => ({ ...inputs, contractorPayments: [{ paymentId: "bill-1", runId: RUN, contractorId: CONTRACTOR, payday: "2027-05-14", method: "CHECK", grossCents: 1_250_000, reportableCents: 1_250_000, backupWithholdingCents: cents, netCents: 950_000, sentOn: "2027-05-14", sentHow: null }] }),
    payroll_staff_info_read: () => [],
  });
  const list: DueResponse = (await s.ask({ kind: "DUE" })).json;
  assert.deepEqual(list.payments.map((p) => [p.agency, p.dueDate, p.amountCents, p.done]), [["IRS_945", "2027-06-15", cents, true]]);
  const task = list.filings.find((f) => f.recordAs.form === "945")!;
  assert.deepEqual([task.key, task.recordAs.agency, task.dueDate], ["FORM_945:2027", "IRS_945", "2028-01-31"]);
  const { status, json, text } = await s.ask({ kind: "FILING_FIGURES", year: 2027, taskId: task.key });
  assert.equal(status, 200, text);
  const line = (start: string) => json.lines.find(([name]: string[]) => name.startsWith(start))?.[1];
  assert.deepEqual([line("Line 3"), line("Line 4"), line("Line 5"), line("Line 7e: May"), line("Line 7m")], ["$3,000.00", "$3,000.00", "$0.00", "$3,000.00", "$3,000.00"]);
  assert.deepEqual(json.checks.filter((c: { ok: boolean }) => !c.ok), []);
});

test("the payday decides the year of a contractor payment, whenever it went out", async () => {
  const inputs = await filingInputs();
  const bill = (paymentId: string, payday: string, sentOn: string | null, reportableCents: number, backupWithholdingCents: number, method = "CHECK") =>
    ({ paymentId, runId: RUN, contractorId: CONTRACTOR, payday, method, grossCents: reportableCents, reportableCents, backupWithholdingCents, netCents: reportableCents - backupWithholdingCents, sentOn, sentHow: null });
  const figures = async (payments: unknown[], form: string) => {
    const s = start({ employer: employerRead({ form_945_lookback: { 2027: 0 } }), contractors: [{ contractor_id: CONTRACTOR, name: "Synthetic Contractor", active: true, entity_type: "INDIVIDUAL", paid_this_year_cents: 0 }] },
      { payroll_filing_inputs: () => ({ ...inputs, contractorPayments: payments }), payroll_staff_info_read: () => [] }, new Date("2028-01-10T16:00:00Z"));
    const answer = await s.ask({ kind: "FILING_FIGURES", year: 2027, taskId: `${form}:2027` });
    assert.equal(answer.status, 200, answer.text);
    const lines = Object.fromEntries(answer.json.lines);
    return { lines, failed: answer.json.checks.filter((c: { ok: boolean }) => !c.ok).map((c: { message: string }) => c.message).join(" ") };
  };
  // A December check, marked in January: handed over on December 30, or recorded by the day it was marked.
  for (const sentOn of ["2027-12-30", "2028-01-05"]) {
    const december = [bill("bill-1", "2027-12-30", sentOn, 70_000, 16_800)];
    const nec = await figures(december, "FORM_1099_NEC");
    assert.deepEqual([nec.lines["Box 1 total"], nec.lines["Box 4 total"]], ["$700.00", "$168.00"], sentOn);
    const f945 = await figures(december, "FORM_945");
    assert.equal(f945.lines["Line 3: Total tax"], "$168.00", sentOn);
    assert.doesNotMatch(f945.failed, /box 4/);
  }
  // A deposit uploaded on December 30 for a January payday belongs to the new year.
  const january = [bill("bill-1", "2027-12-10", "2027-12-10", 70_000, 16_800), bill("bill-2", "2028-01-04", "2027-12-30", 90_000, 21_600, "ACH")];
  assert.equal((await figures(january, "FORM_1099_NEC")).lines["Box 1 total"], "$700.00");
  assert.equal((await figures(january, "FORM_945")).lines["Line 3: Total tax"], "$168.00");
  // One that is not sent is named as a problem on both returns.
  const waiting = [bill("bill-1", "2027-12-10", "2027-12-10", 70_000, 16_800), bill("bill-2", "2027-12-30", null, 90_000, 21_600)];
  for (const form of ["FORM_1099_NEC", "FORM_945"]) assert.match((await figures(waiting, form)).failed, /Synthetic Contractor.*2027-12-30.*not marked as sent/, form);
});

test("staff pay that is not marked as sent is a problem on every return that counts it", async () => {
  const inputs = await filingInputs();
  const s = start({ liabilities: [MAY] }, {
    payroll_filing_inputs: () => ({ ...inputs, unsentPay: [{ runId: RUN, payday: "2027-05-14", staffIds: [STAFF_A] }] }),
    payroll_staff_info_read: () => [{ staff_id: STAFF_A, name: "Synthetic Person A" }, { staff_id: STAFF_B, name: "Synthetic Person B" }],
  }, new Date("2028-01-05T16:00:00Z"));
  const list: DueResponse = (await s.ask({ kind: "DUE" })).json;
  const failed = async (form: string, end: string) => {
    const answer = await s.ask({ kind: "FILING_FIGURES", year: 2027, taskId: list.filings.find((f) => f.recordAs.form === form && f.periodEnd === end)!.key });
    assert.equal(answer.status, 200, answer.text);
    return answer.json.checks.filter((c: { ok: boolean }) => !c.ok).map((c: { message: string }) => c.message).join(" ");
  };
  for (const [form, end] of [["941", "2027-06-30"], ["940", "2027-12-31"], ["CO UI", "2027-06-30"], ["CO FAMLI", "2027-06-30"], ["W2 SSA", "2027-12-31"]]) {
    assert.match(await failed(form, end), /Synthetic Person A.*2027-05-14.*not marked as sent/, form);
  }
  assert.doesNotMatch(await failed("941", "2027-09-30"), /not marked as sent/, "only the quarter the payday is in");
});

test("a fix that moves tax between two paydays is netted once, as the database's credit already is", async () => {
  const line = (agency: string, code: string, end: string) => (payday: string, cents: number, run_id = RUN) => owed(payday, cents, { run_id, agency, return_period_end: end, id: `${run_id}:${payday}:${agency}`, content: { runId: run_id, payday, agency, returnPeriodEnd: end, lines: [{ code, cents }], cents } });
  // Form 940 for the year is $42.00: 7,000 x 0.6%. The fix takes $6.00 off May 28 and adds it on June 11.
  const futa = line("IRS_940", "FUTA", "2027-12-31");
  const f940 = await due({ liabilities: [futa("2027-05-28", 4_200), futa("2027-05-28", -600, RUN_2), futa("2027-06-11", 600, RUN_2)] });
  assert.deepEqual([f940.payments.map((p) => [p.agency, p.outstandingCents]), f940.credits], [[["IRS_940", 4_200]], []]);
  // The database's credit is the net of the run: 34,906 - 10,000.
  const fit = line("IRS_941", "FIT", "2027-06-30");
  const f941 = await due({ liabilities: [fit("2027-05-28", 100_000), fit("2027-05-28", -34_906, RUN_2), fit("2027-06-11", 10_000, RUN_2)], credits: [credit({ credit_cents: 24_906, left_cents: 24_906 })] });
  assert.equal(f941.payments.reduce((s, p) => s + p.outstandingCents, 0), 100_000 - 24_906);
  assert.deepEqual(f941.credits, []);
  // More added than taken off: no credit row, so what is owed is the net.
  const more = await due({ liabilities: [fit("2027-05-28", 100_000), fit("2027-05-28", -4_000, RUN_2), fit("2027-06-11", 10_000, RUN_2)] });
  assert.deepEqual(more.payments.map((p) => [p.periodStart, p.beforeCreditsCents, p.lines.reduce((s, l) => s + l.cents, 0)]), [["2027-05-01", 100_000, 100_000], ["2027-06-01", 6_000, 6_000]]);
  // Two agencies or two return periods of one run are never netted against each other.
  const apart = await due({ liabilities: [fit("2027-06-11", 10_000, RUN_2), futa("2027-06-11", -600, RUN_2)], credits: [credit({ agency: "IRS_940", tax_period_end: "2027-12-31", credit_cents: 600, left_cents: 600 })] });
  assert.deepEqual([apart.payments.map((p) => p.outstandingCents), apart.credits.map((c) => c.leftCents)], [[10_000], [600]]);
  const ui = line("CO_UI", "CO_SUI_BASE", "2027-06-30");
  const samePeriod = await due({ liabilities: [fit("2027-06-11", 10_000, RUN_2), ui("2027-06-11", -600, RUN_2)], credits: [credit({ agency: "CO_UI", credit_cents: 600, left_cents: 600 })] });
  assert.deepEqual([samePeriod.payments.map((p) => p.outstandingCents), samePeriod.credits.map((c) => c.leftCents)], [[10_000], [600]]);
});
