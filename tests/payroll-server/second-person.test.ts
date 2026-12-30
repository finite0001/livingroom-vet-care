// The second person for one run sees its figures and, once they approved, has
// the paystubs stored. Also: pay out of order, and records from the server's
// own plan only. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { createFilesHandler } from "../../supabase/functions/_shared/payroll/server/files.ts";
import { AFTER, FIX, RUN_2, twoRuns } from "./correction-clinic.ts";
import { calcInputs, codesOf, dbError, lawFacts, MANAGER, post, profile, REQUEST, RUN, send, STAFF_A, STAFF_B, world, YTD } from "./helpers.ts";
import type { Rpc, Setup } from "./helpers.ts";
import { bankRows, employerRead, paymentInputs, paymentsRead, recordFile } from "./payments-fixture.ts";

const HASH = "c".repeat(64);
const approval = (over: { by?: string | null; can?: boolean; run?: string } = {}) => ({
  run: { id: over.run ?? RUN, frozen_by_name: "Synthetic Manager", content_hash: HASH }, approval: over.by ? { approved_by: over.by, current: true } : null, can_approve: over.can ?? false, problem: null, changed: false,
});
const receipt: Rpc = (a) => ({ run_id: a.p_run, stubs: (a.p_stubs as unknown[]).length, sha256: "b".repeat(64) });
const start = (inputs: unknown, handlers: Record<string, Rpc> = {}, setup: Setup = {}) => {
  const w = world({ role: "ADMIN", ...setup, handlers: { payroll_calc_inputs: () => inputs, payroll_stubs_write: receipt, ...handlers } });
  return { ...w, ask: (mode: string) => send(createCalculateHandler(w.deps), post({ runId: RUN, mode })) };
};

test("an administrator who may approve this run sees its figures, but cannot store them before approving", async () => {
  const s = start(calcInputs({ approved: true }), { payroll_approval_read: () => approval({ can: true }) });
  const seen = await s.ask("PREVIEW");
  assert.equal(seen.status, 200, seen.text);
  assert.equal(seen.json.totals.grossCents, 590_000);
  assert.equal((await s.ask("CALCULATE")).json.code, "NOT_ALLOWED");
  assert.equal(s.db.count("payroll_stubs_write"), 0);
});

test("after their approval is recorded, they can have the paystubs stored, and read them back", async () => {
  const s = start(calcInputs(), { payroll_approval_read: () => approval({ by: MANAGER }) });
  const stored = await s.ask("CALCULATE");
  assert.equal(stored.status, 200, stored.text);
  const write = s.db.calls.find((c) => c.name === "payroll_stubs_write")!.args;
  const { inputs } = await paymentInputs();
  const again = start(calcInputs({ written: true }), { payroll_approval_read: () => approval({ by: MANAGER }), payroll_payment_inputs: () => ({ ...inputs, stubs: write.p_stubs }) });
  const read = await again.ask("PREVIEW");
  assert.equal(read.status, 200, read.text);
  assert.deepEqual([read.json.stored, read.json.totals], [true, stored.json.totals]);
});

test("anyone else, someone else's approval, and an answer about another run are refused before any figure is read", async () => {
  for (const answer of [approval(), approval({ by: STAFF_B }), approval({ can: true, run: RUN_2 })]) {
    const s = start(calcInputs(), { payroll_approval_read: () => answer });
    for (const mode of ["PREVIEW", "CALCULATE"]) assert.equal((await s.ask(mode)).status, 403);
    assert.equal(s.db.count("payroll_calc_inputs"), 0);
  }
});

test("they still cannot plan a fix or make a file", async () => {
  const { inputs, hash } = await paymentInputs();
  const rows = await bankRows();
  const s = start(calcInputs(), { payroll_approval_read: () => approval({ by: MANAGER }), payroll_payment_inputs: () => inputs, payroll_payments_read: () => paymentsRead(), payroll_sensitive_fetch: () => rows, payroll_file_record: recordFile });
  assert.equal((await send(createCalculateHandler(s.deps), post({ mode: "PLAN_CORRECTION", runId: RUN }))).status, 403);
  assert.equal((await send(createFilesHandler(s.deps), post({ kind: "PAYMENTS_PREVIEW", runId: RUN }))).status, 200);
  assert.equal((await send(createFilesHandler(s.deps), post({ kind: "BANK_FILE", runId: RUN, batchHash: hash }))).status, 403);
  assert.equal(s.db.count("payroll_sensitive_fetch"), 0);
});

test("pay dated before pay that was already worked out is refused, on screen and when storing", async () => {
  const why = "Synthetic Person A was already paid through October 8, 2027. Date this pay on or after that, or use Fix a payroll mistake";
  const s = start(calcInputs({ order_problem: why }), {}, { role: "PAY_MANAGER" });
  for (const mode of ["PREVIEW", "CALCULATE"]) {
    const answer = await s.ask(mode);
    assert.deepEqual([answer.status, answer.json.code, answer.json.error], [409, "PAY_OUT_OF_ORDER", `${why}.`]);
  }
  assert.equal(s.db.count("payroll_stubs_write"), 0);
  // Someone was paid between looking and storing.
  const raced = start(calcInputs(), { payroll_stubs_write: () => { throw dbError("PT409", "Someone in this payroll was paid again after these paystubs were worked out. Calculate it again", "PAY_OUT_OF_ORDER"); } }, { role: "PAY_MANAGER" });
  const late = await raced.ask("CALCULATE");
  assert.deepEqual([late.status, late.json.code], [409, "PAY_OUT_OF_ORDER"]);
});

test("what is stored says which totals and tables it was worked out from, and the sign-in level is passed on", async () => {
  const s = start(calcInputs(), {}, { role: "PAY_MANAGER" });
  assert.equal((await s.ask("CALCULATE")).status, 200);
  const [read, write] = ["payroll_calc_inputs", "payroll_stubs_write"].map((name) => s.db.calls.find((c) => c.name === name)!.args);
  assert.deepEqual([read.p_aal, write.p_aal, write.p_basis], ["aal2", "aal2", calcInputs().basis]);
  assert.deepEqual(Object.keys(write.p_tables as object), ["2027"]);
});

test("two-step sign-in asked for by the database arrives as that, not as a general refusal", async () => {
  const s = start(null, { payroll_calc_inputs: () => { throw dbError("42501", "Two-step sign-in required", "TWO_STEP_REQUIRED"); } }, { role: "PAY_MANAGER" });
  const answer = await s.ask("PREVIEW");
  assert.deepEqual([answer.status, answer.json.code], [403, "TWO_STEP_NEEDED"]);
});

const people = [{ staffId: STAFF_A, earnings: [{ kind: "REGULAR", hours: 80, cents: 240_000, rateCents: 3000 }] }];
const fix = { mistake: "UNDERPAID", runId: RUN, correctionRunId: FIX, reason: "Ten hours were left out", people, paymentMethod: "CHECK" };
const saved: Rpc = (a) => ({ id: a.p_id });
test("a correction is frozen from the server's own plan, and only when it is the one that was seen", async () => {
  const c = await twoRuns(AFTER, { payroll_plan_freeze: saved });
  const plan = (await c.ask({ ...fix, mode: "PLAN_CORRECTION" })).json;
  assert.ok(plan.expected, JSON.stringify(plan.blocks));
  const answer = await c.ask({ ...fix, mode: "SAVE_CORRECTION", expected: plan.expected });
  assert.equal(answer.status, 200, answer.text);
  const args = c.db.calls.find((x) => x.name === "payroll_plan_freeze")!.args as { p_id: string; p_kind: string; p_aal: string; p_data: { request: { records: unknown } } };
  assert.deepEqual([args.p_id, args.p_kind, args.p_aal], [FIX, "FIX_MISTAKE", "aal2"]);
  assert.deepEqual(JSON.parse(JSON.stringify(args.p_data.request.records)), JSON.parse(JSON.stringify(plan.records)));

  const [person] = plan.expected.people;
  const changed = await c.ask({ ...fix, mode: "SAVE_CORRECTION", expected: { ...plan.expected, planHash: "0".repeat(64), people: [{ ...person, netCents: person.netCents + 1 }] } });
  assert.deepEqual([changed.status, changed.json.code, codesOf(changed)], [409, "PLAN_CHANGED", ["AMOUNT"]]);
  assert.match(changed.json.problems[0].message, /Take-home pay comes to/);
  assert.equal((await c.ask({ ...fix, mode: "SAVE_CORRECTION", expected: plan.expected, records: plan.records })).status, 400, "records from the browser are not accepted");
  assert.equal(c.db.count("payroll_plan_freeze"), 1);
});

test("a correction is held to the year of each paycheck it changes, not only its own", async () => {
  const c = await twoRuns(AFTER, { payroll_plan_freeze: saved });
  const plan = (await c.ask({ ...fix, mode: "PLAN_CORRECTION" })).json;
  c.freeze(plan.correctionRunId, plan.freeze.kind, plan.freeze.data);
  Object.assign(c.state.runs.get(FIX)!, { approved: true }).content.payday = "2028-01-07";
  const asked: unknown[] = [];
  c.db.handlers.payroll_law_read = (a) => {
    asked.push(a.p_year);
    return lawFacts({ year: a.p_year, ...(a.p_year === 2027 ? { signed_off: false, tables_version: null, signoffs: [] } : {}) });
  };
  const answer = await c.ask({ runId: FIX, mode: "CALCULATE" });
  assert.equal(answer.json.code, "TAX_YEAR_NOT_READY", answer.text);
  assert.ok(asked.includes(2027) && asked.includes(2028));
});

const outside = {
  runId: REQUEST, staffId: STAFF_A, why: "BEFORE_GO_LIVE", payday: "2027-04-30", periodStart: "2027-04-12", periodEnd: "2027-04-25", earnings: [{ kind: "REGULAR", hours: 80, cents: 240_000, rateCents: 3000 }], deductions: [],
  employeeTaxesWithheld: [{ code: "SS_EE", cents: 14_880 }, { code: "MED_EE", cents: 3480 }], netPaidCents: 221_640, taxesAlreadyDeposited: true,
};
test("outside pay: the server makes the paystub and freezes only its own", async () => {
  const w = world({
    handlers: {
      payroll_read: () => ({ me: MANAGER, can_pay: true, periods: [{ payday: "2027-05-14" }] }), payroll_tax_profile_read: () => ({ profile: profile(STAFF_A) }), payroll_ytd: () => YTD,
      payroll_employer_read: () => employerRead(), payroll_stubs_read: () => [], payroll_ledger_read: () => ({ year: 2027, deposits: [], filings: [], tax_credits: [] }), payroll_plan_freeze: saved,
    },
  });
  const ask = (body: Record<string, unknown>) => send(createCalculateHandler(w.deps), post(body));
  const plan = await ask({ ...outside, mode: "PLAN_EXTERNAL_PAY" });
  assert.equal(plan.status, 200, plan.text);
  assert.equal(plan.json.ok, true, JSON.stringify(plan.json.blocks));
  const done = await ask({ ...outside, mode: "SAVE_EXTERNAL_PAY", expected: plan.json.expected });
  assert.equal(done.status, 200, done.text);
  const { p_kind, p_data } = w.db.calls.find((c) => c.name === "payroll_plan_freeze")!.args as { p_kind: string; p_data: { request: { records: { stub: unknown }[] } } };
  assert.equal(p_kind, "EXTERNAL_PAY");
  assert.deepEqual(p_data.request.records, [{ stub: plan.json.record }]);
  const other = await ask({ ...outside, mode: "SAVE_EXTERNAL_PAY", expected: { ...plan.json.expected, planHash: "0".repeat(64) } });
  assert.deepEqual([other.json.code, codesOf(other)], ["PLAN_CHANGED", ["LINES"]]);
});
