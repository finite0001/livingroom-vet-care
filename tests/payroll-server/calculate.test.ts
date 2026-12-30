import assert from "node:assert/strict";
import { test } from "node:test";
import type { Liability, Paystub } from "../../supabase/functions/_shared/payroll/contract.ts";
import { brokenRules, createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import type { RunContent } from "../../supabase/functions/_shared/payroll/server/db.ts";
import { earningsFromRun } from "../../supabase/functions/_shared/payroll/server/earnings.ts";
import { negateStub } from "../../supabase/functions/_shared/payroll/runs/util.ts";
import { calcInputs, calcStaff, codesOf, CONTRACTOR, dbError, EMPLOYER, line, PAYDAY, post, profile, regularContent, REQUEST, rowOf, RUN, send, STAFF_A, STAFF_B, world } from "./helpers.ts";
import type { Rpc, Setup } from "./helpers.ts";

const receipt: Rpc = (a) => ({ run_id: a.p_run, stubs: (a.p_stubs as unknown[]).length, sha256: "b".repeat(64) });
const start = (inputs: unknown = calcInputs(), over: Record<string, Rpc> = {}, setup: Setup = {}) => {
  const w = world({ ...setup, handlers: { payroll_calc_inputs: () => inputs, payroll_stubs_write: receipt, ...over } });
  const handler = createCalculateHandler(w.deps);
  return {
    ...w, ask: (mode = "CALCULATE") => send(handler, post({ runId: RUN, mode })),
    written: () => w.db.calls.filter((c) => c.name === "payroll_stubs_write").map((c) => c.args as { p_stubs: Paystub[]; p_liabilities: Liability[] }),
  };
};
const content = (over: Record<string, unknown>) => regularContent(over) as unknown as RunContent;

test("an approved run is worked out and stored in one call", async () => {
  const s = start();
  const answer = await s.ask();
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.status, "CALCULATED");
  assert.equal(answer.json.totals.grossCents, 590_000);
  assert.equal(answer.json.totals.reimbursementCents, 2500);
  assert.equal(s.written().length, 1);
  const { p_stubs: stubs, p_liabilities: owed } = s.written()[0];
  assert.deepEqual(stubs.map((x) => [x.staffId, x.grossCents]), [[STAFF_A, 240_000], [STAFF_B, 350_000]]);
  for (const x of stubs) assert.match(x.stubId, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const taxes = stubs.flatMap((x) => [...x.employeeTaxes, ...x.employerTaxes]).reduce((t, l) => t + l.cents, 0);
  assert.equal(owed.reduce((t, l) => t + l.cents, 0), taxes);
  assert.equal(answer.json.totals.netCents, stubs.reduce((t, x) => t + x.netCents, 0));
});

test("asking twice sends exactly the same records", async () => {
  const s = start();
  await s.ask();
  await s.ask();
  assert.deepEqual(s.written()[0], s.written()[1]);
});

test("a run already stored is read back, not worked out again, even if a tax form changed since", async () => {
  const first = start();
  const before = await first.ask();
  const stubs = first.written()[0].p_stubs;
  const again = start(calcInputs({ written: true, employer: null, staff: [] }), { payroll_stubs_read: () => [...stubs.map((x) => ({ run_id: RUN, content: x })), { run_id: STAFF_A, content: "another run" }] });
  const answer = await again.ask();
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.alreadyStored, true);
  assert.deepEqual(answer.json.totals, before.json.totals);
  assert.deepEqual([...answer.json.owed].sort((a, b) => a.agency.localeCompare(b.agency)), [...before.json.owed].sort((a, b) => a.agency.localeCompare(b.agency)));
  assert.equal(again.written().length, 0);
});

test("a preview is marked, works before approval, and stores nothing", async () => {
  const s = start(calcInputs({ approved: false }));
  const answer = await s.ask("PREVIEW");
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.status, "PREVIEW");
  assert.equal(answer.json.stored, false);
  assert.match(answer.json.notice, /Preview only/);
  assert.equal(s.written().length, 0);
});

test("an unapproved run is not calculated", async () => {
  const s = start(calcInputs({ approved: false }));
  const answer = await s.ask();
  assert.equal(answer.status, 409);
  assert.equal(answer.json.code, "NOT_APPROVED");
  assert.equal(s.written().length, 0);
});

test("missing setup is refused by name, all at once", async () => {
  const { coSuiRates: _rates, denverOptEnabled: _denver, ...partial } = EMPLOYER;
  const unsigned = profile(STAFF_B);
  const s = start(calcInputs({
    employer: partial,
    setup_checks: [{ code: "TAX_PROFILE_MISSING", blocks: true, staff_id: STAFF_A, message: "Synthetic Person A needs a Form W-4 on file." }],
    staff: [calcStaff(STAFF_A, { profile: null }), calcStaff(STAFF_B, { profile: { ...unsigned, w4: { ...unsigned.w4, signedOn: undefined } } })],
  }));
  const answer = await s.ask();
  assert.equal(answer.status, 409);
  assert.equal(answer.json.code, "SETUP_MISSING");
  const said = answer.json.problems.map((p: { message: string }) => p.message).join("\n");
  assert.match(said, /three Colorado unemployment rates/);
  assert.match(said, /Denver occupational tax/);
  assert.match(said, /Synthetic Person A needs .*W-4/);
  assert.match(said, /Synthetic Person B needs a complete, signed Form W-4/);
  assert.equal(answer.json.problems.length, 4);
  const none = await start(calcInputs({ employer: null })).ask();
  assert.equal(codesOf(none).filter((c) => c === "EMPLOYER_SETUP_MISSING").length, 6);
  // The database says exactly which one is missing, so ours are not added.
  const named = await start(calcInputs({ employer: null, setup_checks: [{ code: "EMPLOYER_EIN", staff_id: null, message: "Employer tax setup needs ein." }] })).ask();
  assert.deepEqual(codesOf(named), ["EMPLOYER_EIN"]);
});

test("a database setup check we do not know about still blocks", async () => {
  const answer = await start(calcInputs({ setup_checks: [{ code: "NEW_CHECK", staff_id: STAFF_A, message: "Something new is needed." }] })).ask();
  assert.deepEqual(codesOf(answer), ["NEW_CHECK"]);
});

test("deductions nobody entered are refused by name, in a preview too", async () => {
  const staff = [calcStaff(STAFF_A, { reimbursementCents: 2500, regularDeductions: null }), calcStaff(STAFF_B, { regularDeductions: null })];
  for (const mode of ["PREVIEW", "CALCULATE"]) {
    const s = start(calcInputs({ staff }));
    const answer = await s.ask(mode);
    assert.deepEqual(codesOf(answer), ["DEDUCTIONS_MISSING", "DEDUCTIONS_MISSING"]);
    assert.match(answer.json.problems[0].message, /Synthetic Person A needs regular deductions entered/);
    assert.equal(s.written().length, 0);
  }
  // The database names it too; it is said once.
  const check = { code: "DEDUCTIONS_PENDING", blocks: true, staff_id: STAFF_A, message: "Synthetic Person A has a deduction change waiting for approval." };
  assert.deepEqual(codesOf(await start(calcInputs({ staff: [staff[0], calcStaff(STAFF_B)], setup_checks: [check] })).ask()), ["DEDUCTIONS_PENDING"]);
});

test("a stored deduction comes out of pay", async () => {
  const staff = [calcStaff(STAFF_A, { reimbursementCents: 2500, regularDeductions: [{ kind: "OTHER_POSTTAX", label: "Uniform", cents: 1000, lowers: [] }] }), calcStaff(STAFF_B)];
  assert.equal((await start(calcInputs({ staff })).ask()).json.totals.deductionCents, 1000);
});

test("a payday with no tax tables is refused, in a preview too because there are no figures to show", async () => {
  for (const mode of ["PREVIEW", "CALCULATE"]) {
    const answer = await start(calcInputs({}, regularContent({ payday: "2031-05-14" }))).ask(mode);
    assert.equal(answer.json.code, "TAX_YEAR_NOT_READY");
    assert.equal(answer.json.error, "Payday 2031-05-14 cannot be run because there are no 2031 tax tables yet.");
  }
});

test("results far from the gross the approver saw are not stored", async () => {
  const s = start(calcInputs({}, regularContent({ estimated_gross_cents: 580_000 })));
  assert.deepEqual(codesOf(await s.ask()), ["APPROVED_GROSS"]);
  assert.equal(s.written().length, 0);
});

test("the database's own refusals and an odd receipt are passed on", async () => {
  assert.equal((await start(calcInputs(), { payroll_stubs_write: () => { throw dbError("PT409", "Paystubs for this payroll were already written and cannot change"); } }).ask()).status, 409);
  assert.equal((await start(calcInputs(), { payroll_stubs_write: () => ({ run_id: RUN, stubs: 1, sha256: "b".repeat(64) }) }).ask()).json.code, "RECEIPT_DIFFERS");
  assert.equal((await start({ run: {} }).ask()).json.code, "DATA_NOT_UNDERSTOOD");
});

/** A run as payroll_special_freeze stores it. */
const special = (kind: string, request: Record<string, unknown> = {}, reimbursement = 0) => ({
  kind, payday: PAYDAY, period: { starts_on: "2027-04-26", ends_on: "2027-05-09" }, lines: [], rows: [rowOf(line(STAFF_A, 1, { regular_hours: 0 }), { reimbursement_cents: reimbursement })],
  adjustments: [], bonuses: [], reimbursements: reimbursement ? [{ staff_id: STAFF_A, amount_cents: reimbursement }] : [], estimated_gross_cents: null, request, checks: [],
});
const workPeriod = { periodStart: "2027-04-26", periodEnd: "2027-05-09", regular: true };
const paymentSpeed = { method: "CHECK" };
const prior = { fitTaxableWagesCents: 240_000, fitWithheldCents: 20_000 };
const extra = (taxMethod?: string) => special("EXTRA_PAY", {
  payType: "BONUS", discretionary: true, workPeriod, paymentSpeed, ...(taxMethod ? { taxMethod } : {}),
  // The request may claim this; only stored paystubs count.
  people: [{ staffId: STAFF_A, amount: { kind: "GROSS", cents: 50_000 }, incomeTaxWithheldFromRegularWagesThisOrLastYear: true, earnsOvertime: true }],
});

test("other paycheck runs use their own planner on what was approved", async () => {
  const cases: [Record<string, unknown>, Record<string, unknown>, number][] = [
    [special("OFF_CYCLE", { reason: "OTHER", otherType: "MISSED_WAGES", workPeriod, paymentSpeed, people: [{ staffId: STAFF_A, earnings: [{ kind: "REGULAR", hours: 4, cents: 12_000 }] }] }), {}, 12_000],
    [extra("FLAT"), { incomeTaxWithheldFromRegularWages: true, lastRegularPay: prior }, 50_000],
    [extra("AGGREGATE"), { lastRegularPay: prior }, 50_000],
    [special("FINAL_PAY", {
      staffId: STAFF_A, separation: "EMPLOYEE_ENDED", lastDayWorked: "2027-05-07", nextRegularPayday: PAYDAY, unpaidEarnings: [{ kind: "REGULAR", hours: 10, cents: 30_000 }],
      vacation: { hours: 2, hourlyRateCents: 3000 }, reimbursementCents: 700, paymentSpeed,
    }, 700), { reimbursementCents: 700 }, 36_000],
    [special("FIRST_PAY", { staffId: STAFF_A, startDate: "2027-05-03", newHireReported: true, pay: { kind: "HOURLY", earnings: [{ kind: "REGULAR", hours: 40, cents: 120_000 }] } }), {}, 120_000],
  ];
  for (const [run, over, gross] of cases) {
    const s = start(calcInputs({ staff: [calcStaff(STAFF_A, over)] }, run));
    const answer = await s.ask();
    assert.equal(answer.status, 200, `${run.kind}: ${answer.text}`);
    assert.equal(answer.json.totals.grossCents, gross);
    assert.equal(s.written()[0].p_stubs.length, 1);
  }
});

test("a rate entered on an extra run reaches the stored paystub, which the database compares with the request", async () => {
  const earnings = [{ kind: "REGULAR", hours: 4, cents: 12_000, rateCents: 3000 }, { kind: "REGULAR", hours: 2, cents: 7000, rateCents: 3500 }];
  const s = start(calcInputs({ staff: [calcStaff(STAFF_A)] }, special("OFF_CYCLE", { reason: "OTHER", otherType: "MISSED_WAGES", workPeriod, paymentSpeed, people: [{ staffId: STAFF_A, earnings }] })));
  assert.equal((await s.ask()).status, 200);
  assert.deepEqual(s.written()[0].p_stubs[0].earnings, earnings);
});

test("the flat bonus rate needs a stored paystub, whatever the request says", async () => {
  const s = start(calcInputs({ staff: [calcStaff(STAFF_A, { lastRegularPay: prior })] }, extra("FLAT")));
  const answer = await s.ask();
  assert.equal(answer.status, 409, answer.text);
  assert.equal(s.written().length, 0);
});

test("a planner's refusal and an unreadable request store nothing", async () => {
  const nothing = special("OFF_CYCLE", { reason: "OTHER", otherType: "MISSED_WAGES", workPeriod, paymentSpeed, people: [] });
  assert.equal((await start(calcInputs({ staff: [] }, nothing)).ask()).json.code, "NOBODY_TO_PAY");
  assert.equal((await start(calcInputs({}, special("OFF_CYCLE", {}))).ask()).json.code, "DATA_NOT_UNDERSTOOD");
  const past = { ...special("OFF_CYCLE", { reason: "OTHER", otherType: "MISSED_WAGES", workPeriod, paymentSpeed, people: [{ staffId: STAFF_A, earnings: [{ kind: "REGULAR", hours: 4, cents: 12_000 }] }] }), payday: "2027-05-10" };
  assert.equal((await start(calcInputs({ staff: [calcStaff(STAFF_A)] }, past)).ask()).json.code, "CANNOT_CALCULATE");
});

test("a correction stores exactly the approved records and owes the difference", async () => {
  const first = start();
  await first.ask();
  const old = first.written()[0].p_stubs[0];
  const reversal = negateStub(old, { runId: RUN, stubId: REQUEST });
  const replacement = { ...old, stubId: STAFF_B };
  const records = [{ role: "REVERSAL", stub: reversal, originalStubId: old.stubId }, { role: "REPLACEMENT", stub: replacement, originalStubId: old.stubId }];
  const s = start(calcInputs({}, special("FIX_MISTAKE", { records: records.slice(0, 1) })));
  const answer = await s.ask();
  assert.equal(answer.status, 200, answer.text);
  assert.deepEqual(s.written()[0].p_stubs, [reversal]);
  assert.ok(s.written()[0].p_liabilities.every((l) => l.cents < 0));
  assert.equal(answer.json.totals.netCents, -old.netCents);
  const both = await start(calcInputs({}, special("FIX_MISTAKE", { records }))).ask();
  assert.equal(both.json.totals.netCents, 0);
  assert.deepEqual(both.json.owed, []);
  const wrong = [{ ...records[0], stub: { ...reversal, netCents: reversal.netCents + 1 } }];
  assert.deepEqual(codesOf(await start(calcInputs({}, special("FIX_MISTAKE", { records: wrong }))).ask()), ["NET"]);
});

test("pay recorded from outside stores exactly the approved record", async () => {
  const first = start();
  await first.ask();
  const stub = first.written()[0].p_stubs[1];
  const s = start(calcInputs({}, special("EXTERNAL_PAY", { records: [{ stub }] })));
  assert.equal((await s.ask()).status, 200);
  assert.deepEqual(s.written()[0].p_stubs, [stub]);
});

/** One contractor payment as the frozen request holds it. */
const bill = (backupWithholdingCents: number) => ({
  paymentId: `bill-${backupWithholdingCents}`, contractorId: CONTRACTOR, displayName: "Synthetic Contractor", paidOn: PAYDAY, grossCents: 10_000, reportableCents: 10_000, backupWithholdingCents,
  netCents: 10_000 - backupWithholdingCents, method: "CHECK", account: null, reportedOrWithheldLastYear: backupWithholdingCents > 0,
});
const bills = (...contractors: unknown[]) => ({ contractors, form1099NecThresholdCents: 210_000 });
const contractor_totals = [{ contractorId: CONTRACTOR, year: 2027, backupWithholding: true, paidCents: 0, pendingCents: 0 }];
test("contractor runs have no paystubs; backup withholding is owed to the IRS", async () => {
  for (const kind of ["US_CONTRACTOR", "NON_US_CONTRACTOR"]) {
    const s = start(calcInputs({ staff: [], employer: null, contractor_totals }, special(kind, bills(bill(2400), bill(0)))));
    assert.equal((await s.ask()).status, 200);
    assert.deepEqual(s.written()[0], {
      ...s.written()[0], p_stubs: [], p_liabilities: [{ runId: RUN, payday: PAYDAY, agency: "IRS_945", returnPeriodEnd: "2027-12-31", lines: [{ code: "BACKUP_WH", cents: 2400 }], cents: 2400 }],
    });
  }
  const none = start(calcInputs({ staff: [], employer: null, contractor_totals }, special("US_CONTRACTOR", bills(bill(0)))));
  await none.ask();
  assert.deepEqual(none.written()[0].p_liabilities, []);
  const again = await start(calcInputs({ staff: [], written: true }, special("US_CONTRACTOR", { contractors: [bill(2400)] }))).ask();
  assert.deepEqual(again.json.owed, [{ agency: "IRS_945", cents: 2400 }]);
});

test("a skipped run has nothing to calculate", async () => {
  assert.equal((await start(calcInputs({}, special("SKIP"))).ask()).json.code, "NOTHING_TO_CALCULATE");
});

test("overtime: federal and Colorado-only premiums are kept apart by week", () => {
  // Week 1: 46 hours, 6 over 40. Week 2: 38 hours with a 14-hour day, so 2 hours only Colorado counts.
  const lines = [line(STAFF_A, 1, { regular_hours: 40, overtime_hours: 6 }), line(STAFF_A, 2, { regular_hours: 36, overtime_hours: 2 })];
  const { staff, problems } = earningsFromRun(content({ lines, rows: lines.map((l) => rowOf(l)) }));
  assert.deepEqual(problems, []);
  const by = Object.fromEntries(staff[0].earnings.map((e) => [e.kind, [e.hours, e.cents]]));
  assert.deepEqual(by, { REGULAR: [76, 228_000], OVERTIME_BASE: [8, 24_000], OVERTIME_PREMIUM_FLSA: [6, 9_000], OVERTIME_PREMIUM_CO: [2, 3_000] });
});

const bonus = (cents: number, discretionary: boolean | null) => ({ id: REQUEST, staff_id: STAFF_A, name: "Synthetic Person A", amount_cents: cents, discretionary, reason: "Synthetic", recorded_by: "Synthetic Manager" });

test("a surprise bonus leaves overtime alone; a promised one raises it", () => {
  // Week 1: 50 hours at $30, 10 over 40. Week 2: 40 hours. A $200 bonus is $100 a week: $2 an hour in week 1, so half of that for 10 hours.
  const lines = [line(STAFF_A, 1, { overtime_hours: 10 }), line(STAFF_A, 2)];
  const run = (b: ReturnType<typeof bonus>[]) => earningsFromRun(content({ lines, rows: lines.map((l, i) => rowOf(l, { bonus_cents: i === 0 ? b.reduce((s, x) => s + x.amount_cents, 0) : 0 })), bonuses: b }));
  const premium = (r: ReturnType<typeof run>) => r.staff[0].earnings.filter((e) => e.kind === "OVERTIME_PREMIUM_FLSA");
  const surprise = run([bonus(20_000, true)]);
  assert.deepEqual([surprise.problems, surprise.warnings, surprise.topUpCents], [[], [], 0]);
  assert.deepEqual(premium(surprise), [{ kind: "OVERTIME_PREMIUM_FLSA", hours: 10, cents: 15_000, rateCents: 1500 }]);
  const promised = run([bonus(20_000, false)]);
  assert.deepEqual(promised.problems, []);
  assert.deepEqual(premium(promised), [{ kind: "OVERTIME_PREMIUM_FLSA", hours: 10, cents: 15_000, rateCents: 1500 }, { kind: "OVERTIME_PREMIUM_FLSA", hours: null, cents: 1000 }]);
  assert.equal(promised.topUpCents, 1000);
  assert.match(promised.warnings[0].message, /adds \$10\.00 of overtime/);
  assert.equal(run([bonus(20_000, false), bonus(7_000, true)]).topUpCents, 1000, "only the promised part counts");
});

test("two pay rates give two lines, each with its own hours and rate", async () => {
  // A raise in week 2: 40 hours at $30.00, then 46 at $32.01, whose extra half is not a whole number of cents.
  const lines = [line(STAFF_A, 1), line(STAFF_A, 2, { amount_cents: 3201, overtime_hours: 6 })];
  const frozen = content({ lines, rows: lines.map((l) => rowOf(l)), estimated_gross_cents: 276_849 });
  const { staff, problems } = earningsFromRun(frozen);
  assert.deepEqual(problems, []);
  assert.deepEqual(staff[0].earnings, [
    { kind: "REGULAR", hours: 40, cents: 120_000, rateCents: 3000 }, { kind: "REGULAR", hours: 40, cents: 128_040, rateCents: 3201 },
    { kind: "OVERTIME_BASE", hours: 6, cents: 19_206, rateCents: 3201 }, { kind: "OVERTIME_PREMIUM_FLSA", hours: 6, cents: 9603 },
  ]);
  const s = start(calcInputs({ staff: [calcStaff(STAFF_A)] }, { ...frozen }));
  assert.equal((await s.ask()).status, 200);
  assert.deepEqual(s.written()[0].p_stubs[0].earnings, staff[0].earnings, "the stored paystub keeps rate and hours");
  assert.deepEqual(negateStub(s.written()[0].p_stubs[0], { runId: RUN, stubId: REQUEST }).earnings[1], { kind: "REGULAR", hours: -40, cents: -128_040, rateCents: 3201 });
  assert.ok(earningsFromRun(regularContent()).staff[1].earnings.every((e) => !("rateCents" in e)), "a salary has no hourly rate");
});

test("each person's tax and deduction lines are in the preview and the result, without the payee behind a deduction", async () => {
  const deduction = { kind: "GARNISHMENT", label: "Court order", cents: 1000, lowers: [], payeeRef: "synthetic-payee", noPercentageLimit: true };
  const s = start(calcInputs({ staff: [calcStaff(STAFF_A, { reimbursementCents: 2500, regularDeductions: [deduction] }), calcStaff(STAFF_B)] }));
  for (const mode of ["PREVIEW", "CALCULATE"]) {
    const answer = await s.ask(mode);
    assert.equal(answer.status, 200, answer.text);
    for (const p of answer.json.people) {
      const cents = (lines: { cents: number }[]) => lines.reduce((t, l) => t + l.cents, 0);
      assert.deepEqual([p.employeeTaxes.length, p.employerTaxes.length, cents(p.employeeTaxes), cents(p.deductions), cents(p.earnings)], [7, 8, p.employeeTaxCents, p.deductionCents, p.grossCents]);
    }
    assert.deepEqual(answer.json.people[0].deductions, [{ kind: "GARNISHMENT", label: "Court order", cents: 1000 }]);
    assert.ok(!answer.text.includes("synthetic-payee"));
  }
});

test("a promised bonus: the stored gross is the approved gross plus the added overtime", async () => {
  const lines = [line(STAFF_A, 1, { overtime_hours: 10 }), line(STAFF_A, 2)];
  const run = regularContent({ lines, rows: [rowOf(lines[0], { bonus_cents: 20_000 }), rowOf(lines[1])], bonuses: [bonus(20_000, false)], estimated_gross_cents: 305_000 });
  const answer = await start(calcInputs({ staff: [calcStaff(STAFF_A)] }, run)).ask();
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.totals.grossCents, 306_000);
  assert.equal(answer.json.warnings[0].code, "PROMISED_BONUS");
});

test("missed-rest pay does not count as time worked for federal overtime", () => {
  const lines = [line(STAFF_A, 1, { regular_hours: 40, overtime_hours: 1, rest_premium_hours: 1 })];
  const { staff } = earningsFromRun(content({ lines, rows: lines.map((l) => rowOf(l)) }));
  assert.deepEqual(staff[0].earnings.map((e) => e.kind), ["REGULAR", "OVERTIME_BASE", "OVERTIME_PREMIUM_CO"]);
});

test("pay that cannot be worked out safely is refused with what to do", () => {
  const over = line(STAFF_A, 1, { overtime_hours: 2 });
  const cases: [Record<string, unknown>, string][] = [
    [{ lines: [over, line(STAFF_A, 1, { regular_hours: 5, amount_cents: 3500 })], rows: [rowOf(over)] }, "OVERTIME_TWO_RATES"],
    [{ lines: [{ ...over, week_from: "2027-04-28" }], rows: [rowOf(over)] }, "OVERTIME_SPLIT_WEEK"],
    [{ lines: [over], rows: [rowOf(over, { bonus_cents: 5000 })], bonuses: [bonus(5000, null)] }, "BONUS_KIND_MISSING"],
    [{ lines: [over], rows: [rowOf(over, { bonus_cents: 5000 })], bonuses: [bonus(4000, true)] }, "BONUS_MISMATCH"],
    [{ lines: [over], rows: [rowOf(over)], adjustments: [{ staff_id: STAFF_A, kind: "OVERTIME_HOURS" }] }, "OVERTIME_ADJUSTMENT"],
    [{ lines: [], rows: [rowOf(line(STAFF_A, 1), { regular_hours: -1 })] }, "HOURS_BELOW_ZERO"],
    [{ lines: [], rows: [rowOf(line(STAFF_A, 1), { rate_cents: null })] }, "RATE_MISSING"],
  ];
  for (const [over, code] of cases) assert.deepEqual(earningsFromRun(content(over)).problems.map((p) => p.code), [code]);
});

test("owners are not paid from a run", () => {
  const lines = [line(STAFF_A, 1, { employment_type: "OWNER" })];
  assert.deepEqual(earningsFromRun(content({ lines, rows: [] })).staff, []);
});

test("the final check catches every kind of mismatch", async () => {
  const s = start();
  await s.ask();
  const { p_stubs: stubs, p_liabilities: owed } = s.written()[0];
  const inputs = { runId: RUN, kind: "REGULAR" as const, content: content({}), backupWithholdingCents: 0, staff: [{ staffId: STAFF_A, reimbursementCents: 2500 }, { staffId: STAFF_B, reimbursementCents: 0 }] };
  const ids = [STAFF_A, STAFF_B];
  assert.deepEqual(brokenRules(inputs, ids, stubs, owed), []);
  const change = (over: Partial<Paystub>) => [{ ...stubs[0], ...over }, stubs[1]];
  assert.ok(brokenRules(inputs, ids, change({ grossCents: stubs[0].grossCents + 1 }), owed).includes("GROSS"));
  assert.ok(brokenRules(inputs, ids, change({ netCents: stubs[0].netCents + 1 }), owed).includes("NET"));
  assert.ok(brokenRules(inputs, ids, change({ netCents: -1 }), owed).includes("BELOW_ZERO"));
  assert.ok(brokenRules(inputs, ids, change({ payday: "2027-05-15" }), owed).includes("RUN_DATES"));
  assert.ok(brokenRules(inputs, ids, change({ employeeTaxes: stubs[0].employeeTaxes.slice(1) }), owed).includes("TAX_LINES"));
  assert.ok(brokenRules(inputs, ids, change({ reimbursementCents: 0 }), owed).includes("REIMBURSEMENTS"));
  assert.ok(brokenRules(inputs, ids, [stubs[0]], owed).includes("ONE_STUB_EACH"));
  assert.ok(brokenRules(inputs, ids, stubs, owed.slice(1)).includes("LIABILITIES"));
  assert.equal(stubs[0].payday, PAYDAY);
});

test("a garnishment takes no more than the share of disposable pay on its order", async () => {
  const order = (limit: number) => ({ kind: "GARNISHMENT", label: "Synthetic order", cents: 200_000, lowers: [], maxDisposableBasisPoints: limit });
  const s = start(calcInputs({ staff: [calcStaff(STAFF_A, { reimbursementCents: 2500, regularDeductions: [order(1000)] }), calcStaff(STAFF_B)] }));
  const answer = await s.ask();
  assert.equal(answer.status, 200, answer.text);
  const taken = s.written()[0].p_stubs[0].deductions[0].cents;
  assert.ok(taken > 0 && taken <= 24_000, `at most a tenth of pay after taxes, took ${taken}`);
});

test("a garnishment with no answer about its limit stops the paycheck and names the person", async () => {
  const order = { kind: "GARNISHMENT", label: "Synthetic order", cents: 1000, lowers: [] };
  const s = start(calcInputs({ staff: [calcStaff(STAFF_A, { reimbursementCents: 2500, regularDeductions: [order] }), calcStaff(STAFF_B)] }));
  const { status, json } = await s.ask();
  assert.deepEqual([status, json.code], [409, "CANNOT_CALCULATE"]);
  assert.match(json.problems[0].message, /"Synthetic order" has no percentage limit on file/);
  assert.equal(s.written().length, 0);
});
