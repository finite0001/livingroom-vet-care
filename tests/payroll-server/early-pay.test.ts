// Pay dated before a paycheck that was already made: final pay the law wants
// at once, and a hand-written check recorded late. The year and every quarter
// must come out as if it had all been worked out in order. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Paystub, TaxCode } from "../../supabase/functions/_shared/payroll/contract.ts";
import { coUnemploymentReport, famliReport, form940, form941, reconcileYear, w2Figures } from "../../supabase/functions/_shared/payroll/filings/index.ts";
import { addYtd, negateStub, zeroYtd, ytdFrom } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import { correctionClinic, hours, RUN_2 } from "./correction-clinic.ts";
import { codesOf, CONTRACTOR, EMPLOYER, post, profile, RUN, send, STAFF_A, world } from "./helpers.ts";
import type { Rpc } from "./helpers.ts";
import { employerRead } from "./payments-fixture.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { laterPay, laterRows, limitsCrossed } from "../../supabase/functions/_shared/payroll/server/later-pay.ts";

const EARLY = "00000000-0000-4000-8000-0000000000f7";
const RUN_3 = "00000000-0000-4000-8000-0000000000f3";
const JUNE_23 = new Date("2027-06-23T16:00:00Z");
const JULY_12 = new Date("2027-07-12T16:00:00Z");
const regular = (h: number) => [{ kind: "REGULAR" as const, hours: h, cents: h * 3000, rateCents: 3000 }];

function clinic(now: Date, extra: Record<string, Rpc> = {}) {
  const c = correctionClinic(now, {
    payroll_tax_profile_read: () => ({ profile: profile(STAFF_A), forms: [{ kind: "W4", effective_on: "2027-01-04", ended_on: null, content: profile(STAFF_A).w4 }] }),
    payroll_employer_read: () => employerRead(),
    payroll_ytd: (a) => c.state.runs.size === 0 ? zeroYtd() : stubsOf(c).filter((s) => s.payday < (a.p_before as string)).reduce((t, s) => addYtd(t, ytdFrom(s)), zeroYtd()),
    payroll_plan_freeze: (a) => {
      c.freezeEarly(a.p_id as string, a.p_kind as "EXTERNAL_PAY", a.p_data as Parameters<typeof c.freezeEarly>[2]);
      return { id: a.p_id };
    },
    ...extra,
  });
  return c;
}
type Clinic = ReturnType<typeof clinic>;
const stubsOf = (c: Pick<Clinic, "state">): Paystub[] => [...c.state.runs.values()].flatMap((r) => r.stubs).filter((s) => s.staffId === STAFF_A).sort((a, b) => a.payday.localeCompare(b.payday));
const june = (c: Clinic, weekOne = 40) => c.add(RUN, hours("2027-06-11", "2027-05-24", "2027-06-06", weekOne, ["2027-05-24", "2027-05-31"]));
const june25 = (c: Clinic) => c.add(RUN_2, hours("2027-06-25", "2027-06-07", "2027-06-20", 40, ["2027-06-07", "2027-06-14"]));
const july9 = (c: Clinic) => c.add(RUN_3, hours("2027-07-09", "2027-06-21", "2027-07-04", 40, ["2027-06-21", "2027-06-28"]));

/** The same paychecks worked out in payday order from nothing, which is what the returns must show. */
function inOrder(stubs: Paystub[]): Paystub[] {
  let ytd = zeroYtd();
  return stubs.map((s) => {
    const pay = calculatePay({
      staffId: s.staffId, payday: s.payday, periodStart: s.periodStart, periodEnd: s.periodEnd, earnings: s.earnings, deductions: s.deductions, reimbursementCents: s.reimbursementCents,
      yearToDate: ytd, profile: profile(s.staffId) as never, employer: EMPLOYER, supplemental: null, denverOpt: null,
    });
    ytd = addYtd(ytd, ytdFrom(pay));
    return { ...pay, stubId: s.stubId, runId: s.runId };
  });
}
/** Taxable wages match in every quarter to the cent, tax for the year to the cent, and the returns agree with each other. */
function ties(stubs: Paystub[]) {
  const right = inOrder(stubs);
  const lines = (list: Paystub[]) => list.flatMap((s) => [...s.employeeTaxes, ...s.employerTaxes].map((l) => ({ ...l, q: Math.ceil(Number(s.payday.slice(5, 7)) / 3) })));
  const total = (list: Paystub[], code: TaxCode, key: "cents" | "taxableWagesCents", q?: number) => lines(list).filter((l) => l.code === code && (q === undefined || l.q === q)).reduce((t, l) => t + l[key], 0);
  for (const code of new Set(lines(stubs).map((l) => l.code))) {
    for (const q of [2, 3]) assert.equal(total(stubs, code, "taxableWagesCents", q), total(right, code, "taxableWagesCents", q), `${code} wages in quarter ${q}`);
    // Additional Medicare is rounded on each paycheck by design, so its order can move it by a cent apiece.
    const apart = Math.abs(total(stubs, code, "cents") - total(right, code, "cents"));
    assert.ok(apart <= (code === "ADDL_MED" ? stubs.length : 0), `${code} for the year is ${apart} cents off`);
  }
  const quarters = ([2, 3] as const).filter((q) => stubs.some((s) => Math.ceil(Number(s.payday.slice(5, 7)) / 3) === q));
  const taxes = (codes: TaxCode[], q?: number) => codes.reduce((t, c) => t + total(stubs, c, "cents", q), 0);
  const IRS: TaxCode[] = ["FIT", "SS_EE", "SS_ER", "MED_EE", "MED_ER", "ADDL_MED"];
  const form941s = quarters.map((quarter) => form941({ stubs, year: 2027, quarter, depositsCents: taxes(IRS, quarter), schedule: "MONTHLY" }));
  for (const [i, f] of form941s.entries()) assert.equal(f.line12TotalTaxCents, taxes(IRS, quarters[i]), "Form 941 line 12 is the tax on the paystubs");
  const f940 = form940({ stubs, year: 2027, depositsCents: taxes(["FUTA"]), stateUnemploymentCoverage: "ALL", stateUnemploymentPaidOnTime: true });
  const { w3 } = w2Figures({ stubs, year: 2027 });
  const year = reconcileYear({
    year: 2027, form941s, w3, form940: f940, coUnemploymentReports: quarters.map((quarter) => coUnemploymentReport({ stubs, year: 2027, quarter, rates: EMPLOYER.coSuiRates })),
    famliReports: quarters.map((quarter) => famliReport({ stubs, year: 2027, quarter, employerSharePaid: false })),
  });
  assert.deepEqual(year.checks.filter((x) => !x.ok), []);
}

const finalData = (payday: string, over: Record<string, unknown> = {}) => ({
  payday, period: { starts_on: "2027-06-21", ends_on: "2027-06-23" },
  request: { staffId: STAFF_A, separation: "EMPLOYER_ENDED", lastDayWorked: "2027-06-23", nextRegularPayday: "2027-07-09", unpaidEarnings: regular(24), vacation: null, reimbursementCents: 0, paymentSpeed: { method: "CHECK" }, garnishmentCents: null, ...over },
});
const codes = (list: { code: string }[]) => list.map((x) => x.code);
const idOf = (c: Clinic, run: string) => c.state.runs.get(run)!.stubs.find((s) => s.staffId === STAFF_A)!.stubId;
const sentIds = (c: Clinic) => c.db.calls.filter((x) => x.name === "payroll_stubs_write").at(-1)!.args.p_recalculated_stub_ids;

test("dismissed after the next payroll was made: final pay is dated today, and the year ties", async () => {
  const c = clinic(JUNE_23);
  await june(c);
  assert.ok(!("p_recalculated_stub_ids" in c.db.calls.find((x) => x.name === "payroll_stubs_write")!.args), "only final pay sends the list");
  await june25(c);
  c.freezeEarly(EARLY, "FINAL_PAY", finalData("2027-06-23"));
  const seen = await c.ask({ runId: EARLY, mode: "PREVIEW" });
  assert.equal(seen.status, 200, seen.text);
  assert.ok(codes(seen.json.warnings).includes("LATER_PAYCHECK_UNPAID"), "other days, but owed now too");
  assert.ok(!codes(seen.json.warnings).some((w) => w === "ALREADY_LATE" || w === "MAY_PAY_TWICE"));
  const done = await c.ask({ runId: EARLY, mode: "CALCULATE" });
  assert.equal(done.status, 200, done.text);
  assert.deepEqual(sentIds(c), [idOf(c, RUN_2)]);
  assert.equal(stubsOf(c).length, 3);
  ties(stubsOf(c)); // crosses the unemployment limit of $7,000 inside one quarter
});

test("final pay with nothing later says so, and pay on the same day is named but not counted twice", async () => {
  const c = clinic(JUNE_23);
  await june(c);
  c.freezeEarly(EARLY, "FINAL_PAY", finalData("2027-06-23"));
  assert.equal((await c.ask({ runId: EARLY, mode: "CALCULATE" })).status, 200);
  assert.deepEqual(sentIds(c), []);

  const same = clinic(new Date("2027-06-25T16:00:00Z"));
  await june(same);
  await june25(same);
  same.freezeEarly(EARLY, "FINAL_PAY", finalData("2027-06-25"));
  assert.equal((await same.ask({ runId: EARLY, mode: "CALCULATE" })).status, 200);
  assert.deepEqual(sentIds(same), [idOf(same, RUN_2)]);
  ties(stubsOf(same));
});

test("a later paycheck covering the same days is warned about: unpaid, or already paid", async () => {
  for (const sent of [false, true]) {
    const c = clinic(JUNE_23);
    await june25(c);
    if (sent) c.state.sent.add(RUN_2);
    c.freezeEarly(EARLY, "FINAL_PAY", { ...finalData("2027-06-23"), period: { starts_on: "2027-06-14", ends_on: "2027-06-23" } });
    const { json } = await c.ask({ runId: EARLY, mode: "PREVIEW" });
    const about = json.warnings.filter((w: { code: string }) => /TWICE|LATER/.test(w.code));
    assert.deepEqual(codes(about), sent ? ["MAY_PAY_TWICE"] : ["MAY_PAY_TWICE", "LATER_PAYCHECK_UNPAID"]);
    assert.match(about[0].message, sent ? /was already paid/ : /has not been paid yet/);
  }
});

const check = (over: Record<string, unknown> = {}) => ({
  runId: EARLY, staffId: STAFF_A, why: "HAND_WRITTEN_CHECK", reference: "1044", payday: "2027-06-29", periodStart: "2027-06-07", periodEnd: "2027-06-20", earnings: regular(20), deductions: [],
  employeeTaxesWithheld: [], netPaidCents: 60_000, taxesAlreadyDeposited: false, ...over,
});
/** Enters the check as a careful person would: with the taxes the system figures. */
async function record(c: Clinic, over: Record<string, unknown> = {}) {
  const first = (await c.ask({ ...check(over), mode: "PLAN_EXTERNAL_PAY" })).json;
  const employeeTaxesWithheld = (first.differences ?? []).filter((d: { figuredCents: number }) => d.figuredCents > 0).map((d: { code: string; figuredCents: number }) => ({ code: d.code, cents: d.figuredCents }));
  const gross = check(over).earnings.reduce((t, e) => t + e.cents, 0);
  const body = { ...check(over), employeeTaxesWithheld, netPaidCents: gross - employeeTaxesWithheld.reduce((t: number, l: { cents: number }) => t + l.cents, 0) };
  return { body, plan: await c.ask({ ...body, mode: "PLAN_EXTERNAL_PAY" }) };
}

test("a hand check of June 29 recorded after the July 9 payroll keeps its own date and quarter", async () => {
  const c = clinic(JULY_12);
  await june(c);
  await june25(c);
  // Over the $7,000 unemployment limit before the check, and nowhere near the others.
  await c.add(CONTRACTOR, hours("2027-06-28", "2027-06-07", "2027-06-20", 40, ["2027-06-07", "2027-06-14"]));
  await july9(c);
  c.state.sent.add(RUN_3);
  c.state.filings.push({ reversed: false, reverses_id: null, agency: "IRS_941", period_end: "2027-06-30" });
  const { body, plan } = await record(c);
  assert.equal(plan.status, 200, plan.text);
  assert.deepEqual([plan.json.ok, plan.json.blocks, plan.json.record.payday], [true, [], "2027-06-29"]);
  assert.ok(plan.json.afterwards.some((a: { kind: string; what: string }) => a.kind === "AMENDED_FILING" && /2027-Q2/.test(a.what)), "the quarter was already filed");
  const saved = await c.ask({ ...body, mode: "SAVE_EXTERNAL_PAY", expected: plan.json.expected });
  assert.equal(saved.status, 200, saved.text);
  const { p_data } = c.db.calls.find((x) => x.name === "payroll_plan_freeze")!.args as { p_data: { request: { recalculatedStubIds: string[] } } };
  assert.deepEqual(p_data.request.recalculatedStubIds, [c.state.runs.get(RUN_3)!.stubs.find((s) => s.staffId === STAFF_A)!.stubId]);
  assert.equal((await c.ask({ runId: EARLY, mode: "CALCULATE" })).status, 200);
  ties(stubsOf(c));
});

test("when a yearly limit falls between the quarters it is refused, and says which way to go", async () => {
  // $4,800 before, $2,400 on July 9: the $7,000 unemployment limit was reached in July, but would now be reached in June.
  for (const sent of [false, true]) {
    const c = clinic(JULY_12);
    await june(c);
    await june25(c);
    await july9(c);
    if (sent) c.state.sent.add(RUN_3);
    const { plan } = await record(c);
    assert.deepEqual([plan.json.ok, codes(plan.json.blocks), plan.json.expected], [false, ["CROSSES_YEARLY_LIMIT"], null]);
    assert.match(plan.json.blocks[0].message, /unemployment/i);
    assert.match(plan.json.blocks[0].fix, sent ? /CPA/ : /Cancel the later payroll/);
  }
  // The same for final pay, before anything is stored.
  const c = clinic(new Date("2027-06-29T16:00:00Z"));
  await june(c);
  await june25(c);
  await july9(c);
  c.freezeEarly(EARLY, "FINAL_PAY", finalData("2027-06-29", { lastDayWorked: "2027-06-29" }));
  for (const mode of ["PREVIEW", "CALCULATE"]) {
    const answer = await c.ask({ runId: EARLY, mode });
    assert.deepEqual([answer.status, answer.json.code, codesOf(answer)], [409, "CROSSES_YEARLY_LIMIT", ["CROSSES_YEARLY_LIMIT"]]);
  }
});

test("the administrator who steps in sees that there are later paychecks, without their figures", async () => {
  const c = clinic(JUNE_23);
  await june(c);
  await june25(c);
  c.freezeEarly(EARLY, "FINAL_PAY", finalData("2027-06-23"));
  const inputs = c.db.handlers.payroll_calc_inputs({ p_run: EARLY });
  const w = world({ role: "ADMIN", now: JUNE_23, handlers: { payroll_calc_inputs: () => ({ ...(inputs as object), approved: false }), payroll_approval_read: () => ({ run: { id: EARLY, frozen_by_name: "Synthetic Manager", content_hash: "a".repeat(64) }, approval: null, can_approve: true, problem: null, changed: false }) } });
  const seen = await send(createCalculateHandler(w.deps), post({ runId: EARLY, mode: "PREVIEW" }));
  assert.equal(seen.status, 200, seen.text);
  assert.match(seen.json.warnings.find((x: { code: string }) => x.code === "LATER_PAYCHECK").message, /Fri, Jun 25, 2027 is already made/);
  assert.equal(w.db.count("payroll_stubs_read") + w.db.count("payroll_payments_read"), 0);
});

test("600 made-up years: pay that is allowed ties in every quarter, and nothing is refused without cause", () => {
  let seed = 20270629;
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const seen = { allowed: 0, refused: 0 };
  for (let i = 0; i < 600; i++) {
    // Pay from $300 to $60,000 a paycheck, so every limit is met somewhere, at any point of the year.
    const size = [30_000, 240_000, 900_000, 6_000_000][random(4)];
    const make = (payday: string, id: string): Paystub => ({ staffId: STAFF_A, payday, periodStart: payday, periodEnd: payday, earnings: [{ kind: "SALARY", hours: null, cents: size + random(size) }], deductions: [], reimbursementCents: 0, stubId: id, runId: id }) as unknown as Paystub;
    const days = ["2027-04-02", "2027-04-16", "2027-04-30", "2027-05-14", "2027-05-28", "2027-06-11", "2027-06-25", "2027-07-09", "2027-07-23"].filter(() => random(4) > 0);
    const made = inOrder(days.map((d, n) => make(d, `run-${n}`)));
    const early = make(["2027-04-20", "2027-05-20", "2027-06-23", "2027-06-29"][random(4)], "early");
    const before = made.filter((s) => s.payday < early.payday).reduce((t, s) => addYtd(t, ytdFrom(s)), zeroYtd());
    const later = laterPay(laterRows(made.map((stub) => ({ stub, superseded: false, corrected: false, role: null, runKind: "REGULAR" as const })), early), early.payday);
    const [quarter, all] = [later.withQuarter, later.withAll].map((add) => calculatePay({ ...early, yearToDate: add(before), profile: profile(STAFF_A) as never, employer: EMPLOYER, supplemental: null, denverOpt: null }));
    const crossed = limitsCrossed(quarter, all, before, later);
    const stubs = [...made, { ...all, stubId: "early", runId: "early" }].sort((a, b) => a.payday.localeCompare(b.payday));
    if (crossed.length === 0) { ties(stubs); seen.allowed++; } else { assert.throws(() => ties(stubs), /wages in quarter/); seen.refused++; }
  }
  assert.ok(seen.allowed > 200 && seen.refused > 30, JSON.stringify(seen));
});

test("pay made outside is checked against the W-4 in force that day, not today's", async () => {
  const at = async (forms: unknown[]) => {
    const married = { ...profile(STAFF_A), w4: { ...profile(STAFF_A).w4, filingStatus: "MARRIED_JOINT" } };
    const c = clinic(JULY_12, { payroll_tax_profile_read: () => ({ profile: married, forms }) });
    const { json } = await c.ask({ ...check({ earnings: regular(80), netPaidCents: 240_000 }), mode: "PLAN_EXTERNAL_PAY" });
    return (json.differences as { code: string; figuredCents: number }[]).find((d) => d.code === "FIT")!.figuredCents;
  };
  const w4 = (effective_on: string, filingStatus: string) => ({ kind: "W4", effective_on, ended_on: null, content: { ...profile(STAFF_A).w4, filingStatus } });
  const single = await at([w4("2027-07-01", "MARRIED_JOINT"), w4("2027-01-04", "SINGLE_OR_MFS")]);
  const married = await at([w4("2027-01-04", "MARRIED_JOINT")]);
  assert.ok(single > married);
  // Paid before their first form here: the oldest thing to go by is the form on file.
  assert.equal(await at([w4("2027-07-01", "MARRIED_JOINT")]), married);
});

test("pay on the same day is counted once, Denver's monthly tax is taken once, and bonuses have their own yearly limit", () => {
  const stubOn = (payday: string, id: string, bonus = 0, opt = 0): Paystub => ({
    ...calculatePay({
      staffId: STAFF_A, payday, periodStart: payday, periodEnd: payday, earnings: bonus ? [{ kind: "BONUS", hours: null, cents: bonus }] : regular(10), deductions: [], reimbursementCents: 0, yearToDate: zeroYtd(), profile: profile(STAFF_A) as never,
      employer: { ...EMPLOYER, denverOptEnabled: true }, supplemental: bonus ? { method: "FLAT_RATE", incomeTaxWithheldFromRegularWages: true } : null,
      denverOpt: { denverEarningsThisPaycheckCents: opt, denverEarningsEarlierThisMonthCents: 0, alreadyTakenThisMonth: false },
    }), stubId: id, runId: id,
  });
  const rows = (...stubs: Paystub[]) => stubs.map((stub) => ({ stub, superseded: false, corrected: false, role: null, runKind: "REGULAR" as const }));
  const later = (list: ReturnType<typeof rows>, counted: boolean) => laterPay(laterRows(list, pay).map((r) => ({ ...r, inYearToDate: counted && r.payday === pay.payday })), pay.payday);
  const pay = { staffId: STAFF_A, payday: "2027-06-29", periodStart: "2027-06-21", periodEnd: "2027-06-29", runId: null };
  const both = rows(stubOn("2027-06-29", "same"), stubOn("2027-07-09", "after"));
  assert.deepEqual([true, false].map((counted) => later(both, counted).withAll(zeroYtd()).grossCents), [30_000, 60_000]);
  assert.deepEqual(later(both, true).stubIds, ["after", "same"], "both are named either way");

  const denver = { denverEarningsThisPaycheckCents: 60_000, denverEarningsEarlierThisMonthCents: 0, alreadyTakenThisMonth: false };
  const taken = (payday: string) => later(rows(stubOn(payday, "opt", 0, 60_000)), true).denverOpt(denver);
  assert.deepEqual([taken("2027-06-30")!.alreadyTakenThisMonth, taken("2027-06-30")!.employerAlreadyPaidThisMonth], [true, true]);
  assert.equal(taken("2027-07-09")!.alreadyTakenThisMonth, false, "another month");
  assert.equal(later([], true).denverOpt(null), null);

  // $400,000 in June and $700,000 already in July: the $1,000,000 bonus limit falls between them.
  const july = later(rows(stubOn("2027-07-09", "bonus", 70_000_000)), true);
  const now = stubOn("2027-06-29", "now", 40_000_000);
  assert.deepEqual(limitsCrossed(now, now, zeroYtd(), july), ["bonus pay"]);
  assert.deepEqual(limitsCrossed(now, now, zeroYtd(), later(rows(stubOn("2027-07-09", "bonus", 10_000_000)), true)), []);
});

test("a later paycheck that was corrected: only its replacement is named, and the amounts still add up", () => {
  const [paid] = inOrder([{ staffId: STAFF_A, payday: "2027-07-09", periodStart: "2027-06-21", periodEnd: "2027-07-04", earnings: regular(40), deductions: [], reimbursementCents: 0, stubId: "paid", runId: RUN_3 } as unknown as Paystub]);
  const [right] = inOrder([{ ...paid, earnings: regular(30), stubId: "right", runId: EARLY }]);
  const row = (stub: Paystub, corrected: boolean, role: "REVERSAL" | "REPLACEMENT" | null) => ({ stub, superseded: false, corrected, role, runKind: "FIX_MISTAKE" as const });
  const later = laterPay(laterRows([row(paid, true, null), row(negateStub(paid, { stubId: "undo", runId: EARLY }), false, "REVERSAL"), row(right, false, "REPLACEMENT")], { staffId: STAFF_A, payday: "2027-06-29", runId: RUN }), "2027-06-29");
  assert.deepEqual(later.stubIds, ["right"]);
  assert.deepEqual(later.withAll(zeroYtd()), addYtd(zeroYtd(), ytdFrom(right)));
});
