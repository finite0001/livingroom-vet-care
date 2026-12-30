// Correction plans through payroll-calculate. A plan stores nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Paystub } from "../../supabase/functions/_shared/payroll/contract.ts";
import type { PlanCorrectionResponse } from "../../supabase/functions/_shared/payroll/server/api-types.ts";
import { correctionClinic, FIX, hours, RUN_2, twoRuns } from "./correction-clinic.ts";
import { paymentInputs } from "./payments-fixture.ts";
import { calcInputs, CONTRACTOR, EMPLOYER, NOT_PAY_MANAGERS, post, regularContent, RUN, send, STAFF_A, STAFF_B, world, YTD, profile } from "./helpers.ts";
import { calculatePay } from "../../supabase/functions/_shared/payroll/tax/index.ts";
import type { Rpc } from "./helpers.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";

const { inputs: setup } = await paymentInputs();
const bankSays = (bankLeadDays: number | null): Record<string, Rpc> => ({ payroll_payment_inputs: () => ({ ...setup, bankLeadDays }) });
const regular = (h: number) => [{ kind: "REGULAR", hours: h, cents: h * 3000, rateCents: 3000 }];
const base = { mode: "PLAN_CORRECTION", runId: RUN, correctionRunId: FIX };
const codes = (list: { code: string }[]) => list.map((b) => b.code);
const next = { payday: "2027-06-25", periodStart: "2027-06-07", periodEnd: "2027-06-20", grossCents: 240_000, netBeforeRecoveryCents: 190_000, hoursWorked: 80 };
const agreed = { writtenAgreementOnFile: true, writtenAgreementSignedOn: "2027-06-01", writtenNoticeGivenOn: "2027-06-01", nextPaycheck: next, minimumWage: { centsPerHour: 1500, source: "Synthetic source" } };

async function plan(c: Awaited<ReturnType<typeof twoRuns>>, body: Record<string, unknown>): Promise<PlanCorrectionResponse> {
  const writes = c.db.count("payroll_stubs_write");
  const answer = await c.ask({ ...base, ...body });
  assert.equal(answer.status, 200, answer.text);
  assert.deepEqual([answer.json.status, answer.json.stored], ["PLAN", false]);
  assert.equal(c.db.count("payroll_stubs_write"), writes, "a plan stores nothing");
  return answer.json;
}
const stubOf = (stubs: Paystub[], staffId: string) => stubs.find((s) => s.staffId === staffId)!;

test("underpaid: the plan pays the difference on the first day the bank can", async () => {
  const c = await twoRuns(undefined, bankSays(2));
  const p = await plan(c, { mistake: "UNDERPAID", people: [{ staffId: STAFF_A, earnings: regular(80) }] });
  assert.deepEqual([p.ok, p.markForCpa, p.blocks], [true, false, []]);
  assert.equal(p.payday, "2027-06-04", "two banking days after June 2");
  assert.ok(p.steps.length > 0 && p.questions.length > 0);
  assert.deepEqual(p.records.map((r) => r.role), ["REVERSAL", "REPLACEMENT"], "the later paycheck did not change");
  const [back, right] = p.records.map((r) => r.stub);
  const was = stubOf(c.state.runs.get(RUN)!.stubs, STAFF_A);
  assert.deepEqual([back.grossCents, right.grossCents], [-was.grossCents, 240_000]);
  assert.deepEqual(right.earnings, regular(80));
  assert.deepEqual(p.payToStaff.map((m) => [m.staffId, m.cents]), [[STAFF_A, right.netCents - was.netCents]]);
  assert.deepEqual(p.payToStaff[0].sourceIds, [back.stubId, right.stubId]);
  assert.equal(p.freeze!.data.corrects_run_id, RUN);
  c.freeze(FIX, p.freeze!.kind, p.freeze!.data);
  // The same question gives the same records, so a retry freezes the same thing.
  assert.deepEqual((await plan(await twoRuns(undefined, bankSays(2)), { mistake: "UNDERPAID", people: [{ staffId: STAFF_A, earnings: regular(80) }] })).freeze, p.freeze);
});

test("underpaid: by check it can be today; without the bank's lead time a deposit is refused", async () => {
  const c = await twoRuns(undefined, bankSays(null));
  const people = [{ staffId: STAFF_A, earnings: regular(80) }];
  assert.equal((await plan(c, { mistake: "UNDERPAID", people, paymentMethod: "CHECK" })).payday, "2027-06-02");
  assert.equal((await c.ask({ ...base, mistake: "UNDERPAID", people })).json.code, "BANK_LEAD_DAYS_MISSING");
  const less = await plan(c, { mistake: "UNDERPAID", people: [{ staffId: STAFF_A, earnings: regular(60) }], paymentMethod: "CHECK" });
  assert.deepEqual([less.ok, codes(less.blocks), less.records, less.freeze], [false, ["NOT_UNDERPAID"], [], null]);
  assert.deepEqual(codes((await plan(c, { mistake: "UNDERPAID", people: [{ staffId: STAFF_A }], paymentMethod: "CHECK" })).blocks), ["NOTHING_CHANGED"]);
});

test("overpaid: later wages are touched only with the signed agreement and the written notice", async () => {
  const c = await twoRuns();
  const people = [{ staffId: STAFF_A, earnings: regular(60) }];
  const bare = await plan(c, { mistake: "OVERPAID", people, nextPaycheck: next });
  assert.deepEqual([bare.ok, codes(bare.blocks), bare.freeze, bare.recovery], [false, ["NO_WRITTEN_AGREEMENT", "NO_WRITTEN_NOTICE"], null, null]);
  assert.deepEqual(codes((await plan(c, { mistake: "OVERPAID", people, ...agreed, writtenAgreementOnFile: false })).blocks), ["NO_WRITTEN_AGREEMENT"]);
  assert.deepEqual(codes((await plan(c, { mistake: "OVERPAID", people, ...agreed, nextPaycheck: { ...next, periodStart: "2027-05-24" } })).blocks), ["SAME_PERIOD_AS_NOTICE"]);
  const p = await plan(c, { mistake: "OVERPAID", people, ...agreed });
  assert.deepEqual([p.ok, p.blocks, p.payday], [true, [], "2027-05-14"]);
  const was = stubOf(c.state.runs.get(RUN)!.stubs, STAFF_A);
  const owed = was.netCents - p.records.find((r) => r.role === "REPLACEMENT")!.stub.netCents;
  assert.deepEqual([p.recoverFromStaff[0].cents, p.recovery!.takeCents, p.recovery!.leftCents, p.payToStaff], [owed, owed, 0, []]);
  assert.ok(p.taxChange.every((t) => t.cents < 0));
  c.freeze(FIX, p.freeze!.kind, p.freeze!.data);
  const repaid = await plan(await twoRuns(), { mistake: "OVERPAID", people, method: "REPAYMENT" });
  assert.deepEqual([repaid.ok, repaid.recovery], [true, null]);
  assert.equal((await c.ask({ ...base, mistake: "OVERPAID", people, ...agreed, writtenNoticeGivenOn: "2027-06-03" })).status, 400, "a notice cannot be given tomorrow");
});

test("money coming back in a later year stays with the CPA", async () => {
  const c = await twoRuns(new Date("2028-01-05T16:00:00Z"));
  c.state.sent.add(RUN);
  const over = await plan(c, { mistake: "OVERPAID", people: [{ staffId: STAFF_A, earnings: regular(60) }], method: "REPAYMENT" });
  assert.deepEqual([over.ok, over.markForCpa, codes(over.blocks), over.records, over.freeze], [false, true, ["LATER_YEAR_REPAYMENT"], [], null]);
  const undo = await plan(c, { mistake: "REVERSE_SENT", reason: "Paid twice" });
  assert.deepEqual([undo.ok, undo.markForCpa, codes(undo.blocks), undo.freeze], [false, true, ["DIFFERENT_YEAR"], null]);
});

test("a sent run can be reversed whole; one not sent is only cancelled", async () => {
  const c = await twoRuns();
  assert.deepEqual(codes((await plan(c, { mistake: "REVERSE_SENT", reason: "Paid twice" })).blocks), ["NOT_SENT"]);
  c.state.sent.add(RUN);
  c.state.posted.add(RUN);
  const standing = { reversed: false, reverses_id: null };
  c.state.deposits.push({ ...standing, run_ids: [RUN] });
  c.state.filings.push({ ...standing, agency: "IRS_941", period_end: "2027-06-30" }, { ...standing, reversed: true, agency: "SSA", period_end: "2027-12-31" });
  const p = await plan(c, { mistake: "REVERSE_SENT", reason: "Paid twice" });
  assert.deepEqual([p.ok, p.records.map((r) => r.role)], [true, ["REVERSAL", "REVERSAL"]]);
  const nets = c.state.runs.get(RUN)!.stubs.map((s) => [s.staffId, s.netCents]).sort();
  assert.deepEqual(p.recoverFromStaff.map((m) => [m.staffId, m.cents]).sort(), nets);
  const kinds = p.afterwards.map((a) => a.kind);
  assert.ok(kinds.includes("JOURNAL_REVERSAL") && kinds.filter((k) => k === "AMENDED_FILING").length === 1, kinds.join());
  assert.match(p.afterwards.find((a) => a.kind === "TAX_DEPOSIT")!.what, /already deposited/);
  assert.equal(p.freeze!.data.reason, "Paid twice");
  c.freeze(FIX, p.freeze!.kind, p.freeze!.data);
});

test("a paycheck that cannot be worked out again, or was already fixed, goes to the CPA", async () => {
  const people = [{ staffId: STAFF_A, earnings: regular(80) }];
  const ask = { mistake: "UNDERPAID", people, paymentMethod: "CHECK" };
  const drift = await twoRuns();
  stubOf(drift.state.runs.get(RUN)!.stubs, STAFF_A).netCents -= 1;
  assert.deepEqual([(await plan(drift, ask)).markForCpa, codes((await plan(drift, ask)).blocks)], [true, ["CANNOT_REPRODUCE"]]);

  const c = await twoRuns();
  const p = await plan(c, ask);
  c.freeze(FIX, p.freeze!.kind, p.freeze!.data);
  c.state.runs.get(FIX)!.approved = true;
  assert.equal((await c.ask({ runId: FIX, mode: "CALCULATE" })).status, 200);
  const again = { ...ask, correctionRunId: CONTRACTOR };
  assert.deepEqual(codes((await plan(c, again)).blocks), ["ALREADY_CORRECTED"]);
  const replacement = await plan(c, { ...again, runId: FIX });
  assert.deepEqual([replacement.ok, replacement.markForCpa, codes(replacement.blocks)], [false, true, ["PAYCHECK_NOT_FOUND"]]);
  assert.deepEqual(codes((await plan(c, { ...again, runId: RUN_2, people: [{ staffId: STAFF_A, earnings: regular(90) }] })).blocks), ["CANNOT_REPEAT"], "a correction paid since then is in the way");
  assert.equal((await plan(c, { ...again, people: [{ staffId: STAFF_B, earnings: [{ kind: "SALARY", hours: null, cents: 360_000 }] }] })).ok, true, "another person is not affected");
});

test("two paychecks on one payday are not guessed at", async () => {
  const c = correctionClinic(new Date("2027-06-02T16:00:00Z"));
  await c.add(RUN, hours("2027-05-14", "2027-04-26", "2027-05-09", 30, ["2027-04-26", "2027-05-03"]));
  await c.add(RUN_2, hours("2027-05-14", "2027-05-10", "2027-05-23", 40, ["2027-05-10", "2027-05-17"]));
  assert.deepEqual(codes((await plan(c, { mistake: "UNDERPAID", people: [{ staffId: STAFF_A, earnings: regular(80) }], paymentMethod: "CHECK" })).blocks), ["TWO_ON_ONE_PAYDAY"]);
});

test("plan refusals: who may ask, what can be fixed, unclear requests", async () => {
  const people = [{ staffId: STAFF_A, earnings: regular(80) }];
  for (const role of NOT_PAY_MANAGERS) {
    const w = world({ role });
    assert.equal((await send(createCalculateHandler(w.deps), post({ ...base, mistake: "UNDERPAID", people }))).status, 403, role);
    assert.equal(w.db.count("payroll_calc_inputs"), 0);
  }
  const c = await twoRuns();
  const bad: Record<string, unknown>[] = [
    { mistake: "OTHER" }, { mistake: "UNDERPAID" }, { mistake: "UNDERPAID", people: [] }, { mistake: "UNDERPAID", people: [...people, ...people] }, { mistake: "UNDERPAID", people, method: "REPAYMENT" },
    { mistake: "OVERPAID", people: [...people, { staffId: STAFF_B }] }, { mistake: "REVERSE_SENT", people }, { mistake: "UNDERPAID", people, correctionRunId: RUN }, { mistake: "UNDERPAID", people, correctionRunId: "x" },
    { mistake: "UNDERPAID", people: [{ staffId: STAFF_A, earnings: [{ kind: "REGULAR", hours: 1, cents: 1.5 }] }] }, { mistake: "REVERSE_SENT", reason: "account 123456" }, { mistake: "UNDERPAID", people, payday: "June" },
  ];
  for (const body of bad) assert.equal((await c.ask({ ...base, ...body })).status, 400, JSON.stringify(body));
  const contractor = calcInputs({ written: true, staff: [] }, regularContent({ kind: "US_CONTRACTOR", request: { contractors: [] } }));
  const refused = async (inputs: unknown) => (await send(createCalculateHandler(world({ handlers: { payroll_calc_inputs: () => inputs } }).deps), post({ ...base, mistake: "UNDERPAID", people }))).json.code;
  assert.equal(await refused(contractor), "NO_PAYCHECKS");
  assert.equal(await refused(calcInputs()), "NOT_CALCULATED");
});

test("every later paycheck that was worked out again is named, changed or not, so the database can save the fix", async () => {
  const saved: Record<string, Rpc> = { payroll_plan_freeze: (a) => ({ id: a.p_id }) };
  const laterOf = (c: Awaited<ReturnType<typeof twoRuns>>, ...staff: string[]) => c.state.runs.get(RUN_2)!.stubs.filter((s) => staff.includes(s.staffId)).map((s) => s.stubId).sort();
  const over = await twoRuns(undefined, saved);
  const reversed = await twoRuns(undefined, saved);
  reversed.state.sent.add(RUN);
  for (const [c, body, staff] of [
    [over, { mistake: "OVERPAID", people: [{ staffId: STAFF_A, earnings: regular(60) }], method: "REPAYMENT" }, [STAFF_A]],
    [reversed, { mistake: "REVERSE_SENT", reason: "Paid twice" }, [STAFF_A, STAFF_B]],
  ] as const) {
    const p = await plan(c, body);
    assert.ok(p.records.every((r) => r.stub.payday === "2027-05-14"), "the later paycheck did not change");
    assert.deepEqual([...p.freeze!.data.request.recalculatedStubIds].sort(), laterOf(c, ...staff));
    assert.equal((await c.ask({ ...base, ...body, mode: "SAVE_CORRECTION", expected: p.expected })).status, 200);
    const { p_kind, p_data } = c.db.calls.find((x) => x.name === "payroll_plan_freeze")!.args as { p_kind: string; p_data: Parameters<typeof c.freeze>[2] };
    assert.deepEqual([...p_data.request.recalculatedStubIds].sort(), laterOf(c, ...staff));
    c.freeze(FIX, p_kind, p_data);
  }
  // Nothing later: an empty list, not a missing one.
  const last = await plan(await twoRuns(), { runId: RUN_2, mistake: "OVERPAID", people: [{ staffId: STAFF_A, earnings: regular(60) }], method: "REPAYMENT" });
  assert.deepEqual(last.freeze!.data.request.recalculatedStubIds, []);
});

test("each paycheck is worked out again with the forms and rates in force on its own payday, not today's", async () => {
  // Single at 1.7% until May 20. From then on: married, a Colorado form with $40 extra, and 2.3%.
  const inForce = (payday: string) => {
    const newer = payday >= "2027-05-20";
    const old = profile(STAFF_A);
    return {
      profile: newer ? { ...old, w4: { ...old.w4, filingStatus: "MARRIED_JOINT", signedOn: "2027-05-20" }, dr0004: { formYear: 2027, annualAllowanceCents: null, line2Blank: true, extraCents: 4000, taxCreditAllowanceCents: 0 } } : old,
      employer: { ...EMPLOYER, coSuiRates: { ...EMPLOYER.coSuiRates, base: { ratePerMillion: newer ? 23_000 : 17_000, effectiveFrom: "2027-01-01" } } },
    };
  };
  const c = correctionClinic(new Date("2027-06-02T16:00:00Z"));
  const plain = c.db.handlers.payroll_calc_inputs;
  c.db.handlers.payroll_calc_inputs = (a) => {
    const inputs = plain(a) as ReturnType<typeof calcInputs>;
    const { profile: forms, employer } = inForce(inputs.run.content.payday as string);
    return { ...inputs, employer, staff: inputs.staff.map((s) => ({ ...s, profile: { ...s.profile, ...forms, staffId: s.staffId } })) };
  };
  await c.add(RUN, hours("2027-05-14", "2027-04-26", "2027-05-09", 30, ["2027-04-26", "2027-05-03"]));
  await c.add(RUN_2, hours("2027-05-28", "2027-05-10", "2027-05-23", 40, ["2027-05-10", "2027-05-17"]));
  // $6,000 instead of $2,100 also moves the later paycheck over the $7,000 unemployment limit, so both are worked out again.
  const p = await plan(c, { mistake: "UNDERPAID", people: [{ staffId: STAFF_A, earnings: regular(200) }], paymentMethod: "CHECK" });
  assert.deepEqual([p.ok, p.blocks], [true, []]);
  const right = p.records.filter((r) => r.role === "REPLACEMENT").map((r) => r.stub);
  assert.equal(right.length, 2);
  const tax = (s: Pick<Paystub, "employeeTaxes" | "employerTaxes">, code: string) => [...s.employeeTaxes, ...s.employerTaxes].find((t) => t.code === code)!.cents;
  for (const [i, payday] of ["2027-05-14", "2027-05-28"].entries()) {
    const { profile: forms, employer } = inForce(payday);
    const alone = calculatePay({ ...right[i], payday, yearToDate: YTD, profile: forms as never, employer, supplemental: null, denverOpt: null });
    for (const code of ["FIT", "CO_SIT", "CO_SUI_BASE"]) assert.equal(tax(right[i], code), tax(alone, code), `${code} on ${payday}`);
    const other = inForce(payday === "2027-05-14" ? "2027-05-28" : "2027-05-14");
    const wrong = calculatePay({ ...right[i], payday, yearToDate: YTD, profile: other.profile as never, employer: other.employer, supplemental: null, denverOpt: null });
    for (const code of ["FIT", "CO_SIT", "CO_SUI_BASE"]) assert.notEqual(tax(right[i], code), tax(wrong, code), `${code} would differ`);
  }
  // The database gives them by the run's payday.
  const sql = readFileSync(new URL("../../supabase/migrations/20261224180900_paystubs_liabilities.sql", import.meta.url), "utf8");
  const body = sql.slice(sql.indexOf("create function public.payroll_calc_inputs("));
  for (const read of ["due:=workforce.day(run.content->>'payday')", "workforce.employer_tax_on(due)", "workforce.tax_profile_on(x,due)", "workforce.deductions_on(x,due)"]) assert.ok(body.includes(read), read);
});
