// What the first connected run found: a correction that carries deductions, December work for January
// paydays, and the unusual-amount limit. Rows are shaped as the migrations return them. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Deduction, Paystub } from "../../supabase/functions/_shared/payroll/contract.ts";
import { suggestedMapping } from "../../supabase/functions/_shared/payroll/accounting/index.ts";
import { createAccountingHandler } from "../../supabase/functions/_shared/payroll/server/accounting.ts";
import { createDueHandler } from "../../supabase/functions/_shared/payroll/server/due-handler.ts";
import { createFilesHandler } from "../../supabase/functions/_shared/payroll/server/files.ts";
import { createGateway } from "../../supabase/functions/_shared/payroll/server/db.ts";
import { ShapeError } from "../../supabase/functions/_shared/payroll/server/shape.ts";
import { AFTER, correctionClinic, FIX, hours, twoRuns } from "./correction-clinic.ts";
import { calcInputs, post, RUN, send, STAFF_A, STAFF_B, world } from "./helpers.ts";
import type { Rpc } from "./helpers.ts";
import { employerRead, filingInputs, paymentInputs, paymentsRead } from "./payments-fixture.ts";

const DEDUCTIONS: Deduction[] = [
  { kind: "RETIREMENT_PRETAX", label: "Synthetic plan", cents: 10_000, lowers: ["FIT", "CO_SIT"] },
  { kind: "GARNISHMENT", label: "Synthetic order", cents: 5_000, lowers: [], payeeRef: "synthetic-payee", noPercentageLimit: true },
  { kind: "OTHER_POSTTAX", label: "Uniform", cents: 1_500, lowers: [] },
];
/** What a jsonb column gives back: plain JSON, keys in the database's own order (by length, then letter). */
const jsonb = <T>(value: T): T => {
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === "object"
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;
  return sorted(JSON.parse(JSON.stringify(value))) as T;
};

/** Person A was paid for 40 hours in the first week and should have been paid for 30. The fix is planned, frozen and approved. */
async function overpaid() {
  const c = await twoRuns(AFTER, {}, { [STAFF_A]: DEDUCTIONS });
  const people = [{ staffId: STAFF_A, earnings: [{ kind: "REGULAR", hours: 60, cents: 180_000, rateCents: 3000 }] }];
  const plan = await c.ask({ mode: "PLAN_CORRECTION", runId: RUN, correctionRunId: FIX, mistake: "OVERPAID", people, method: "REPAYMENT" });
  assert.equal(plan.status, 200, plan.text);
  assert.deepEqual([plan.json.ok, plan.json.blocks], [true, []]);
  const { freeze } = plan.json;
  c.freeze(FIX, freeze.kind, jsonb(freeze.data));
  return { c, records: jsonb(freeze.data.request.records) as { role: string; stub: Paystub }[] };
}

test("an overpaid fix for someone with deductions can be previewed, made and read back", async () => {
  const { c, records } = await overpaid();
  const back = records.find((r) => r.role === "REVERSAL")!.stub;
  assert.deepEqual(back.deductions.map((d) => d.cents), [-10_000, -5_000, -1_500]);
  const preview = await c.ask({ runId: FIX, mode: "PREVIEW" });
  assert.equal(preview.status, 200, preview.text);
  assert.ok(preview.json.totals.netCents < 0);
  c.state.runs.get(FIX)!.approved = true;
  const made = await c.ask({ runId: FIX, mode: "CALCULATE" });
  assert.equal(made.status, 200, made.text);
  assert.deepEqual(made.json.totals, preview.json.totals);
  assert.equal((await c.ask({ runId: FIX, mode: "CALCULATE" })).status, 200, "read back from the stored paystubs");
});

test("the books, the returns and the payments read the same reversal", async () => {
  const { c, records } = await overpaid();
  const stubs = records.map((r) => r.stub);
  const info = [STAFF_A, STAFF_B].map((staffId) => ({ staffId, staffGroup: "TECHNICIANS", workersCompClass: null, retirementPlanType: "401K" }));
  const { inputs: pays } = await paymentInputs();
  const filing = await filingInputs({ stubs: jsonb([...c.state.runs.get(RUN)!.stubs, ...stubs]) });
  const w = world({ handlers: {
    payroll_accounting_inputs: () => ({ stubs, deposit: null, mapping: { ...suggestedMapping(), version: "3" }, staffInfo: info, version: 1 }),
    payroll_calc_inputs: () => calcInputs({}, c.state.runs.get(FIX)!.content), payroll_payment_inputs: () => ({ ...pays, stubs }), payroll_filing_inputs: () => filing,
  } });
  const journal = await send(createAccountingHandler(w.deps), post({ runId: FIX }));
  assert.equal(journal.status, 200, journal.text);
  assert.equal(journal.json.debitCents, journal.json.creditCents);
  const gateway = createGateway(w.db, w.db, "aal2");
  assert.equal((await gateway.paymentInputs(STAFF_B, FIX)).stubs.length, stubs.length);
  assert.ok((await gateway.filingInputs(STAFF_B, 2027)).stubs.some((s) => s.deductions.some((d) => d.cents < 0)));
});

test("only a reversal may be below zero, and then every amount is", async () => {
  const { c, records } = await overpaid();
  const [reversal, ordinary] = ["REVERSAL", "REPLACEMENT"].map((role) => records.find((r) => r.role === role)!.stub);
  const run = c.state.runs.get(FIX)!;
  const read = async (role: string | null, stub: Paystub) => {
    const rows = [{ id: stub.stubId, run_id: FIX, staff_id: stub.staffId, payday: stub.payday, superseded: false, run_kind: "FIX_MISTAKE", correction_role: role, corrected: false, content: stub }];
    const inputs = calcInputs({ run: { id: FIX, kind: "FIX_MISTAKE", corrects_run_id: RUN, content: { ...run.content, request: { records: [{ role, stub }] } } }, staff: [] });
    const { db } = world({ handlers: { payroll_stubs_read: () => rows, payroll_calc_inputs: () => inputs } });
    const g = createGateway(db, db, "aal2");
    const outcomes = await Promise.allSettled([g.stubsForYear(2027), g.stubsForRun(FIX, 2027), g.calcInputs(STAFF_B, FIX)]);
    return outcomes.map((o) => (o.status === "fulfilled" ? "ok" : o.reason instanceof ShapeError ? "refused" : String(o.reason)));
  };
  const all = (x: string) => [x, x, x];
  assert.deepEqual(await read("REVERSAL", reversal), all("ok"));
  assert.deepEqual(await read("REPLACEMENT", ordinary), all("ok"));
  assert.deepEqual(await read(null, ordinary), all("ok"));
  assert.deepEqual(await read(null, reversal), all("refused"));
  assert.deepEqual(await read("REPLACEMENT", reversal), all("refused"));
  assert.deepEqual(await read("REVERSAL", ordinary), all("refused"));
  const first = <T extends { cents: number }>(lines: T[], change: (l: T) => T) => lines.map((l, i) => (i === 0 ? change(l) : l));
  const minus = (l: { cents: number }) => ({ ...l, cents: -1 });
  const wrong: Partial<Paystub>[] = [
    { grossCents: -1 }, { netCents: -1 }, { reimbursementCents: -1 }, { deductions: first(ordinary.deductions, minus as never) }, { employeeTaxes: first(ordinary.employeeTaxes, minus as never) },
    { employerTaxes: first(ordinary.employerTaxes, minus as never) }, { employeeTaxes: first(ordinary.employeeTaxes, (l) => ({ ...l, taxableWagesCents: -1 })) },
  ];
  for (const change of wrong) assert.deepEqual(await read(null, { ...ordinary, ...change }), all("refused"), JSON.stringify(Object.keys(change)));
  // An ordinary paycheck may hold a line that takes back pay, as the database allows.
  assert.deepEqual(await read(null, { ...ordinary, earnings: [...ordinary.earnings, { kind: "ADJUSTMENT", hours: null, cents: -1 }] }), all("ok"));
});

// ---------- December, for a January payday ----------

const NEW_YEARS_EVE = new Date("2026-12-31T18:00:00Z");
const owes = (agency: string, code: string, cents: number, payday = "2027-01-08", end = "2027-03-31") => ({
  id: `${agency}:${payday}`, run_id: RUN, agency, payday, return_period_end: end, cents, superseded: false, paid_outside: false,
  content: { runId: RUN, payday, agency, returnPeriodEnd: end, lines: [{ code, cents }], cents },
});
const FIVE = [owes("IRS_941", "FIT", 50_000), owes("IRS_940", "FUTA", 1_200, "2027-01-08", "2027-12-31"), owes("CO_DOR", "CO_SIT", 9_000), owes("CO_UI", "CO_SUI_BASE", 4_000), owes("CO_FAMLI", "CO_FAMLI_EE", 1_100)];
async function dueOn(now: Date, rows: ReturnType<typeof owes>[], over: Record<string, Rpc> = {}) {
  const w = world({ now, handlers: {
    payroll_liabilities_read: (a) => rows.filter((r) => r.payday.startsWith(`${a.p_year}-`)), payroll_ledger_read: (a) => ({ year: a.p_year, deposits: [], filings: [], tax_credits: [] }),
    payroll_employer_read: () => employerRead(), payroll_contractors_read: () => [], ...over,
  } });
  const answer = await send(createDueHandler(w.deps), post({ kind: "DUE" }));
  assert.equal(answer.status, 200, answer.text);
  return answer.json;
}
const agencies = (list: { payments: { agency: string }[] }) => list.payments.map((p) => p.agency).sort();

test("the due list shows what is owed whatever year today is in", async () => {
  const december = await dueOn(NEW_YEARS_EVE, FIVE);
  assert.deepEqual(agencies(december), ["CO_DOR", "CO_FAMLI", "CO_UI", "IRS_940", "IRS_941"]);
  assert.deepEqual(december.problems, []);
  assert.ok(december.filings.some((f: { form: string; periodEnd: string }) => f.form === "Form 941" && f.periodEnd === "2027-03-31"));
  // Years later, what is still open is still there.
  const later = await dueOn(new Date("2031-05-05T18:00:00Z"), FIVE);
  assert.deepEqual(agencies(later), agencies(december));
  assert.ok(later.payments.every((p: { status: string }) => p.status === "OVERDUE"));
});

test("a payday whose rules are missing is named with its amount, and hides nothing else", async () => {
  const list = await dueOn(new Date("2027-12-30T18:00:00Z"), [...FIVE, owes("IRS_941", "FIT", 70_000, "2028-01-07", "2028-03-31")]);
  assert.deepEqual(agencies(list), agencies({ payments: FIVE }));
  const said = list.problems.map((p: { message: string }) => p.message).join("\n");
  assert.match(said, /\$700\.00 is owed to .*IRS.* 2028.*due date cannot be shown.*rules for 2028 are not in the app yet/i);
  assert.match(said, /filing dates for 2028 are not in the app yet/);
});

test("missing deposit schedules hide only the payments that need them", async () => {
  const list = await dueOn(NEW_YEARS_EVE, FIVE, { payroll_employer_read: () => employerRead({ federal_deposit_schedule: null }) });
  assert.deepEqual(agencies(list), ["CO_DOR", "CO_FAMLI", "CO_UI", "IRS_940"]);
  assert.equal(list.problems[0].setup, true);
  assert.match(list.problems.map((p: { message: string }) => p.message).join("\n"), /\$500\.00 is owed to .*IRS/);
});

/** A run paid on `payday`, with the payments approved, looked at on `now`. */
async function previewFor(payday: string, now: Date, over: Record<string, unknown> = {}) {
  const { inputs } = await paymentInputs({ payday, ...over });
  const stubs = (inputs.stubs as Paystub[]).map((s) => ({ ...s, payday, periodStart: "2026-12-14", periodEnd: "2026-12-27" }));
  const w = world({ now, handlers: { payroll_payment_inputs: () => ({ ...inputs, stubs, taxDeposits: [], bankLeadDays: 2 }), payroll_payments_read: () => paymentsRead() } });
  const answer = await send(createFilesHandler(w.deps), post({ kind: "PAYMENTS_PREVIEW", runId: RUN }));
  assert.equal(answer.status, 200, answer.text);
  return answer.json;
}
const codes = (list: { problems: { code: string }[] }) => list.problems.map((p) => p.code);

test("first week of January: the bank's lead time counts back over New Year", async () => {
  // Fri Jan 1 is a holiday, so two banking days after Wed Dec 30 is Mon Jan 4.
  for (const [now, payday, first, late] of [
    ["2026-12-29", "2027-01-04", "2026-12-31", false], ["2026-12-30", "2027-01-04", "2027-01-04", false], ["2026-12-31", "2027-01-04", "2027-01-05", true],
    ["2026-12-31", "2027-01-05", "2027-01-05", false], ["2026-12-24", "2027-01-08", "2026-12-29", false],
  ] as const) {
    const list = await previewFor(payday, new Date(`${now}T18:00:00Z`));
    assert.equal(list.firstBankFileDate, first, `${now} for ${payday}`);
    assert.equal(codes(list).includes("TOO_LATE_FOR_BANK_FILE"), late, `${now} for ${payday}`);
    assert.ok(!codes(list).some((c) => c === "CALENDAR_NOT_COVERED" || c === "DATE_NOT_BUSINESS_DAY"));
  }
  assert.ok(codes(await previewFor("2027-01-01", new Date("2026-12-24T18:00:00Z"))).includes("DATE_NOT_BUSINESS_DAY"));
});

test("in December, a run with a January payday can be fixed or reversed", async () => {
  const now = new Date("2026-12-31T18:00:00Z");
  const { inputs } = await paymentInputs();
  const start = async () => {
    const c = correctionClinic(now, { payroll_payment_inputs: () => ({ ...inputs, bankLeadDays: 1 }) });
    await c.add(RUN, hours("2027-01-08", "2026-12-21", "2027-01-03", 30, ["2026-12-21", "2026-12-28"]));
    return c;
  };
  const base = { mode: "PLAN_CORRECTION", runId: RUN, correctionRunId: FIX };
  const regular = (h: number) => [{ staffId: STAFF_A, earnings: [{ kind: "REGULAR", hours: h, cents: h * 3000, rateCents: 3000 }] }];
  // A check today would be 2026 pay, so it waits for the payday. The bank's first day is already in January.
  for (const [paymentMethod, payday] of [["CHECK", "2027-01-08"], ["ACH", "2027-01-04"]]) {
    const more = await (await start()).ask({ ...base, mistake: "UNDERPAID", people: regular(80), paymentMethod });
    assert.deepEqual([more.status, more.json.ok, more.json.payday], [200, true, payday], more.text);
  }
  const less = await (await start()).ask({ ...base, mistake: "OVERPAID", people: regular(60), method: "REPAYMENT" });
  assert.deepEqual([less.json.ok, less.json.markForCpa], [true, false], less.text);
  const c = await start();
  c.state.sent.add(RUN);
  const undone = await c.ask({ ...base, mistake: "REVERSE_SENT", reason: "Synthetic" });
  assert.deepEqual([undone.json.ok, undone.json.markForCpa], [true, false], undone.text);
});

// ---------- The unusual-amount limit ----------

test("50 percent above usual is stored as 5000 and means one and a half times the usual amount", async () => {
  const { inputs } = await paymentInputs();
  const net = (inputs.stubs as Paystub[]).find((s) => s.staffId === STAFF_A)!.netCents;
  const limits = (maxOverAverageBasisPoints: number) => ({ maxOverAverageBasisPoints, minHistoryCount: 3, agencyConfirmedOnOrAfter: "2027-01-01" });
  const look = async (stored: number, usual: number) => {
    const { inputs: over } = await paymentInputs({ limits: limits(stored) });
    const history = (over.history as { payeeId: string }[]).map((h) => (h.payeeId === STAFF_A ? { ...h, recentAmountsCents: [usual, usual, usual] } : h));
    const w = world({ handlers: { payroll_payment_inputs: () => ({ ...over, history }), payroll_payments_read: () => paymentsRead() } });
    return codes((await send(createFilesHandler(w.deps), post({ kind: "PAYMENTS_PREVIEW", runId: RUN }))).json);
  };
  const usual = Math.ceil(net / 1.5);
  assert.deepEqual(await look(5000, usual), []);
  assert.deepEqual(await look(5000, usual - 2), ["AMOUNT_ABOVE_AVERAGE"]);
  for (const nonsense of [0, 50, 99, 1_000_001]) assert.ok((await look(nonsense, usual)).includes("INVALID_INPUT"), String(nonsense));
});
