// The yearly tax-law check: status, signing, the watcher's findings, and what it stops in payroll-calculate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LAW_REGISTER } from "../../supabase/functions/_shared/payroll/lawwatch/register.ts";
import { depositRulesFor } from "../../supabase/functions/_shared/payroll/schedule/index.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { createLawHandler } from "../../supabase/functions/_shared/payroll/server/law.ts";
import { SEE_SOURCE, valueInUse, VALUES } from "../../supabase/functions/_shared/payroll/server/law-display.ts";
import { LAW_REVIEW_GRACE_DAYS } from "../../supabase/functions/_shared/payroll/server/law-config.ts";
import { calcInputs, calcStaff, codesOf, dbError, lawFacts, lawFinding, MANAGER, post, profile, regularContent, REQUEST, review, RUN, send, signatures, STAFF_A, TABLES, WORKER_KEY, world } from "./helpers.ts";
import type { Rpc } from "./helpers.ts";
import { FIX, twoRuns } from "./correction-clinic.ts";
import { reviewedYearly } from "../../supabase/functions/_shared/payroll/lawwatch/readiness.ts";

const signoff: Rpc = (a) => ({ id: a.p_id, action: "law_signoff", year: a.p_year, signed_off: false, tables_version: null });
function start(facts: Record<string, unknown> = {}, handlers: Record<string, Rpc> = {}) {
  const w = world({ handlers: { payroll_law_read: (a) => lawFacts({ year: a.p_year, ...facts }), payroll_law_signoff: signoff, ...handlers } });
  const handler = createLawHandler(w.deps);
  return { ...w, handler, status: (year: unknown = 2027) => send(handler, post({ kind: "STATUS", year })), sign: (year: unknown = 2027) => send(handler, post({ kind: "SIGN", year, requestId: REQUEST })) };
}
const yearly = LAW_REGISTER.find((e) => e.changes === "YEARLY" && !e.canChangeMidYear)!;
const midYear = LAW_REGISTER.find((e) => e.canChangeMidYear)!;
const allBut = (key: string) => LAW_REGISTER.filter((e) => e.key !== key).map((e) => review(e.key));

test("status returns the year's readiness and checklist, worked out from the database's facts", async () => {
  const s = start();
  const { status, json, text } = await s.status();
  assert.equal(status, 200, text);
  assert.deepEqual(json.status, { year: 2027, status: "READY", items: [] });
  assert.deepEqual([json.tablesVersion, json.canSign, json.graceDays, json.checklist.opensOn, json.checklist.isOpen], [TABLES, true, LAW_REVIEW_GRACE_DAYS, "2026-10-01", true]);
  assert.ok(json.checklist.items.length > 0 && json.checklist.items.every((i: { done: boolean }) => i.done));
  assert.deepEqual(s.db.calls, [{ name: "payroll_law_read", args: { p_year: 2027, p_deposit_rules: depositRulesFor(2027).federal } }]);
});

test("status of a year with no tables says so, and asks for no lookback", async () => {
  const s = start({ signoffs: [], reviews: [], can_sign: false });
  const { json } = await s.status(2028);
  assert.deepEqual([json.status.status, json.tablesVersion, json.canSign, json.checklist.isOpen], ["MISSING_TABLES", null, false, false]);
  assert.equal(s.db.calls[0].args.p_deposit_rules, null);
});

test("status carries the clinic's own facts through", async () => {
  const { clinic } = lawFacts();
  const { json } = await start({ clinic: { ...clinic, co_sui_rates: null, exempt_w4s: [{ staff_id: RUN, signed_on: "2026-03-01" }], next_day_rule_tripped: true, famli_headcount: { year: 2027, employees: 500, recorded_on: "2027-01-10" } } }).status();
  assert.deepEqual(json.status.items.map((i: { code: string }) => i.code), ["SUI_RATE", "EXEMPT_W4", "DEPOSIT_SCHEDULE", "FAMLI_SHARE"]);
  assert.deepEqual(json.status.items.filter((i: { blocking: boolean }) => !i.blocking).map((i: { code: string }) => i.code), ["EXEMPT_W4"]);
  assert.equal(json.canSign, false);
});

test("status has everything the page shows", async () => {
  const s = start({
    signoffs: [signatures[0]], signed_off: false, tables_version: null, voided_signoffs: [{ ...signatures[1], role: "OUTSIDE_ACCOUNTANT", void_reason: "UPDATED_LATER" }],
    findings: [lawFinding(yearly.key)], watcher_last_delivered_on: "2027-05-10", reviews: [...allBut(yearly.key), review(yearly.key, { result: "UPDATED", note: "New notice" })],
  });
  const { json } = await s.status();
  const entry = json.entries.find((e: { key: string }) => e.key === yearly.key);
  assert.deepEqual({ ...entry, value: "", todo: "" }, {
    key: yearly.key, name: yearly.name, agency: yearly.agency, sourceUrl: yearly.sourceUrl, value: "", checkKind: yearly.check.kind, yearly: true, done: false, todo: "",
    review: { by: "Synthetic Reviewer", on: "2026-12-15", result: "UPDATED", note: "New notice", tablesVersion: TABLES },
  });
  assert.match(entry.value, /^\$[\d,]+ a year$/);
  assert.match(entry.todo, /This value changed\. The tables must be updated before signing\./);
  const signed = { name: "Synthetic Same Name", signedOn: "2026-12-20", tablesVersion: TABLES };
  assert.deepEqual([json.signedOff, json.signoffs, json.voidedSignoffs], [false, [{ ...signed, role: "CLINIC" }], [{ ...signed, role: "OUTSIDE_ACCOUNTANT", reason: "UPDATED_LATER" }]]);
  assert.deepEqual(json.findings, [{ id: RUN, key: yearly.key, name: yearly.name, year: 2027, kind: "TEXT_CHANGED", seenOn: "2027-05-01", excerpt: "Synthetic excerpt" }]);
  assert.equal(json.watcherLastDeliveredOn, "2027-05-10");
  assert.equal((await start().status()).json.watcherLastDeliveredOn, null, "not guessed when the database does not say");
  assert.deepEqual([json.clinic.federalDepositSchedule, json.clinic.depositScheduleConfirmedBy, json.clinic.famliHeadcount.employees], ["MONTHLY", "Synthetic Manager", 4]);
});

test("every display value belongs to a register entry and reads as text; the rest say to see the source", () => {
  const keys = LAW_REGISTER.map((e) => e.key);
  assert.deepEqual(Object.keys(VALUES).filter((k) => !keys.includes(k)), []);
  for (const key of keys) {
    const value = valueInUse(key, 2027);
    assert.equal(value === SEE_SOURCE, !(key in VALUES), key);
    assert.doesNotMatch(value, /undefined|NaN|null/, key);
    assert.equal(valueInUse(key, 2028), "Nothing for 2028 yet");
  }
  // The watcher compares some of the same values with the official pages.
  assert.match(valueInUse("fed.futa", 2027), /^6% less a 5\.4% credit, on the first \$7,000$/);
  assert.equal(valueInUse("den.head-tax", 2027), "Employee $5.75 and employer $4 a month");
});

test("an outside accountant reads and signs through the logged reading", async () => {
  const refuse: Rpc = () => { throw dbError("42501", "Assigned manager access required"); };
  const s = start({}, { payroll_law_read: refuse, payroll_law_audit_read: () => lawFacts() });
  assert.equal((await s.status()).status, 200);
  assert.equal((await s.sign()).status, 200);
  assert.deepEqual(s.db.calls[1], { name: "payroll_law_audit_read", args: { p_actor: MANAGER, p_year: 2027, p_deposit_rules: depositRulesFor(2027).federal, p_aal: "aal2" } });
});

test("signing sends the code's tables version, once everything is reviewed", async () => {
  const s = start({ signoffs: [] });
  const { status, json, text } = await s.sign();
  assert.equal(status, 200, text);
  assert.deepEqual(json, { kind: "SIGN", year: 2027, tablesVersion: TABLES, signedOff: false });
  assert.deepEqual(s.db.calls.at(-1), { name: "payroll_law_signoff", args: { p_id: REQUEST, p_actor: MANAGER, p_year: 2027, p_tables_version: TABLES, p_aal: "aal2", p_keys: LAW_REGISTER.filter(reviewedYearly).map((e) => e.key) } });
});

test("signing is refused, and nothing is signed, while a value is unreviewed, changed, wrong or has an open finding, or a clinic item is open", async () => {
  const { clinic } = lawFacts();
  const cases: [Record<string, unknown>, string][] = [
    [{ reviews: allBut(yearly.key) }, "REVIEW"],
    [{ reviews: [review(yearly.key)] }, "REVIEW"],
    [{ reviews: [...lawFacts().reviews, review(yearly.key, { result: "PROBLEM" })] }, "PROBLEM"],
    [{ reviews: [...lawFacts().reviews, review(yearly.key, { result: "UPDATED" })] }, "UPDATED"],
    [{ reviews: [...allBut(yearly.key), review(yearly.key, { tables_version: "US-OLD/CO-OLD" })] }, "REVIEW"],
    [{ clinic: { ...clinic, co_sui_rates: null } }, "SUI_RATE"],
    [{ clinic: { ...clinic, famli_headcount: null } }, "FAMLI_HEADCOUNT"],
    [{ deposit_schedule_confirmed: null }, "DEPOSIT_SCHEDULE"],
    [{ deposit_schedule_confirmed: { confirmed: false, schedule: "SEMIWEEKLY", confirmed_by: null } }, "DEPOSIT_SCHEDULE"],
    [{ findings: [lawFinding(yearly.key)] }, "FINDING"],
    [{ findings: [lawFinding(yearly.key, { kind: "CANNOT_CHECK" })] }, "FINDING"],
  ];
  for (const [facts, code] of cases) {
    const s = start(facts);
    const answer = await s.sign();
    assert.deepEqual([answer.status, answer.json.code, [...new Set(codesOf(answer))]], [409, "NOT_READY_TO_SIGN", [code]]);
    assert.equal(s.db.count("payroll_law_signoff"), 0);
    assert.equal((await start(facts).status()).json.canSign, false);
  }
  assert.deepEqual(codesOf(await start().sign(2028)).slice(0, 1), ["TABLES_MISSING"]);
  // An exemption that ended is that person's affair, not the year's.
  assert.equal((await start({ clinic: { ...clinic, exempt_w4s: [{ staff_id: RUN, signed_on: "2026-03-01" }] } }).sign()).status, 200);
  // A finding about another year, or one reviewed since, does not stop it.
  assert.equal((await start({ findings: [lawFinding(yearly.key, { year: 2026 }), lawFinding(yearly.key, { seen_on: "2026-12-01" })] }).sign()).status, 200);
});

test("the database's refusal to sign is passed on, and bad requests are refused before it is asked", async () => {
  const twice = await start({}, { payroll_law_signoff: () => { throw dbError("PT409", "You already signed for 2027. Someone else must sign too"); } }).sign();
  assert.deepEqual([twice.status, twice.json.error], [409, "You already signed for 2027. Someone else must sign too"]);
  const s = start();
  for (const body of [{ kind: "SIGN", year: 2027 }, { kind: "STATUS", year: "2027" }, { kind: "STATUS", year: 1999 }, { kind: "STATUS", year: 2027, extra: 1 }, { kind: "OTHER", year: 2027 }, {}]) {
    assert.equal((await send(s.handler, post(body))).status, 400, JSON.stringify(body));
  }
  assert.equal(s.db.calls.length, 0);
});

const found = (over: Record<string, unknown> = {}) => ({ key: yearly.key, year: 2028, kind: "NEW_YEAR_PUBLISHED", seenOn: "2027-05-12", excerpt: "Synthetic", ...over });
const byWorker = (body: unknown, headers: Record<string, string> = {}) => new Request("https://functions.example.test/x", { method: "POST", headers: { apikey: WORKER_KEY, ...headers }, body: JSON.stringify(body) });

test("only the scheduled job sends findings, and it can do nothing else", async () => {
  const s = start({}, { payroll_law_findings_write: (a) => ({ received: (a.p_findings as unknown[]).length, written: 1 }) });
  const many = Array.from({ length: 60 }, () => found({ excerpt: "x".repeat(300) })); // larger than a person's request may be
  const answer = await send(s.handler, byWorker({ kind: "FINDINGS", findings: many }));
  assert.deepEqual([answer.status, answer.json], [200, { kind: "FINDINGS", received: 60, written: 1 }]);
  assert.deepEqual(s.db.calls, [{ name: "payroll_law_findings_write", args: { p_findings: many } }]);
  const before = s.db.calls.length;
  assert.equal((await send(s.handler, post({ kind: "FINDINGS", findings: [] }))).status, 403);
  assert.equal((await send(s.handler, byWorker({ kind: "FINDINGS", findings: [] }, { apikey: "wrong" }))).status, 403);
  for (const kind of ["STATUS", "SIGN"]) assert.equal((await send(s.handler, byWorker({ kind, year: 2027 }))).status, 400);
  for (const findings of [null, [found({ kind: "OTHER" })], [found({ seenOn: "soon" })], [{ ...found(), extra: 1 }], Array(501).fill(found())]) {
    assert.equal((await send(s.handler, byWorker({ kind: "FINDINGS", findings }))).json.code, "BAD_FINDINGS");
  }
  assert.equal(s.db.calls.length, before);
});

// ---------- payroll-calculate ----------

function calculate(facts: Record<string, unknown> = {}, inputs: Record<string, unknown> = {}, content = regularContent()) {
  const w = world({ handlers: {
    payroll_law_read: (a) => lawFacts({ year: a.p_year, ...facts }), payroll_calc_inputs: () => calcInputs(inputs, content),
    payroll_stubs_write: (a) => ({ run_id: a.p_run, stubs: (a.p_stubs as unknown[]).length, sha256: "b".repeat(64) }),
  } });
  return { ...w, ask: (mode: string) => send(createCalculateHandler(w.deps), post({ runId: RUN, mode })) };
}
const unsigned = { signed_off: false, tables_version: null };

test("an unsigned year, or one signed for other tables, stops the run; a preview shows it as blocking", async () => {
  const old = signatures.map((x) => ({ ...x, tables_version: "US-OLD/CO-OLD" }));
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ ...unsigned, signoffs: [] }, /have not been signed off by anyone; two people are needed/],
    [{ ...unsigned, signoffs: signatures.slice(0, 1) }, /have one sign-off; a second person is needed/],
    [{ ...unsigned, signoffs: signatures.map((x) => ({ ...x, role: "OUTSIDE_ACCOUNTANT" })) }, /only by outside accountants; someone at the clinic must sign too/],
    [{ signoffs: old, tables_version: "US-OLD/CO-OLD" }, /cannot be run yet/],
    [{ findings: [lawFinding(midYear.key, { seen_on: "2027-04-01" })] }, /until someone reviews the change/],
    // The database's own answer counts too.
    [unsigned, /at least one of them at the clinic/],
    [{ tables_version: "US-OLD/CO-OLD" }, /cannot be run yet/],
  ];
  for (const [facts, sentence] of cases) {
    const real = calculate(facts);
    const refused = await real.ask("CALCULATE");
    assert.deepEqual([refused.status, refused.json.code], [409, "TAX_YEAR_NOT_READY"], refused.text);
    assert.match(refused.json.error, sentence);
    assert.equal(real.db.count("payroll_stubs_write"), 0);
    const preview = await calculate(facts).ask("PREVIEW");
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.json.totals.grossCents, 590_000);
    assert.deepEqual(preview.json.warnings[0], { code: "TAX_YEAR_NOT_READY", message: refused.json.error, about: null, blocking: true });
  }
});

test("a signed year runs, with fresh findings as plain warnings; two signers may share a name", async () => {
  const clean = await calculate().ask("CALCULATE");
  assert.deepEqual([clean.status, clean.json.warnings], [200, []]);
  const { status, json } = await calculate({ findings: [lawFinding(midYear.key)] }).ask("CALCULATE");
  assert.deepEqual([status, json.warnings.map((w: { code: string; blocking?: boolean }) => [w.code, w.blocking])], [200, [["TAX_LAW", undefined]]]);
});

test("a skipped run is not checked, and a run already stored is still read back", async () => {
  const skipped = calculate({ ...unsigned, signoffs: [] }, {}, regularContent({ kind: "SKIP" }) as ReturnType<typeof regularContent>);
  assert.equal((await skipped.ask("CALCULATE")).json.code, "NOTHING_TO_CALCULATE");
  assert.equal(skipped.db.count("payroll_law_read"), 0);
  const stored = calculate({ ...unsigned, signoffs: [] }, { written: true });
  assert.notEqual((await stored.ask("CALCULATE")).json.code, "TAX_YEAR_NOT_READY");
  assert.equal(stored.db.count("payroll_law_read"), 0);
});

test("an exempt W-4 not renewed by the deadline stops counting: tax is withheld as single, with a warning", async () => {
  const exempt = (signedOn: string, over: Record<string, unknown> = {}) => {
    const p = profile(STAFF_A);
    return calculate({}, { staff: [calcStaff(STAFF_A, { reimbursementCents: 2500, profile: { ...p, w4: { ...p.w4, exempt: true, signedOn, ...over } } }), calcInputs().staff[1]] });
  };
  const taxOf = (json: { people: { staffId: string; employeeTaxes: { code: string; cents: number }[] }[] }) =>
    ["FIT", "CO_SIT"].map((code) => json.people.find((x) => x.staffId === STAFF_A)!.employeeTaxes.find((t) => t.code === code)!.cents);
  const single = taxOf((await calculate().ask("PREVIEW")).json);
  assert.ok(single.every((c) => c > 0));
  // What the old form said besides "exempt" does not count either.
  const ended = (await exempt("2026-12-20", { filingStatus: "MARRIED_JOINT", step3CreditsCents: 400_000 }).ask("CALCULATE")).json;
  assert.deepEqual(taxOf(ended), single);
  assert.deepEqual(ended.warnings.map((w: { code: string; about: string }) => [w.code, w.about]), [["W4_EXEMPTION_ENDED", STAFF_A]]);
  assert.match(ended.warnings[0].message, /Synthetic Person A's exempt W-4 was not renewed for 2027/);
  const renewed = (await exempt("2027-02-20").ask("CALCULATE")).json;
  assert.deepEqual([taxOf(renewed), renewed.warnings], [[0, 0], []]);
});

test("a correction plan is stopped by its new payday's year, not by the year being fixed", async () => {
  const ask = { mode: "PLAN_CORRECTION", runId: RUN, correctionRunId: FIX, mistake: "UNDERPAID", paymentMethod: "CHECK", people: [{ staffId: STAFF_A, earnings: [{ kind: "REGULAR", hours: 80, cents: 240_000, rateCents: 3000 }] }] };
  const c = await twoRuns();
  const fine = (await c.ask(ask)).json;
  assert.deepEqual([fine.ok, fine.warnings.filter((w: { code: string }) => w.code === "TAX_LAW")], [true, []]);
  c.db.handlers.payroll_law_read = (a) => lawFacts({ year: a.p_year, ...unsigned, signoffs: [] });
  const stopped = (await c.ask(ask)).json;
  assert.deepEqual([stopped.ok, stopped.markForCpa, stopped.freeze, stopped.blocks.map((b: { code: string }) => b.code)], [false, false, null, ["TAX_YEAR_NOT_READY"]]);
  assert.match(stopped.blocks[0].message, /Payday 2027-06-02 cannot be run yet/);
  const later = await c.ask({ ...ask, payday: "2028-01-07" });
  assert.deepEqual([later.status, later.json.code, later.json.error], [409, "TAX_YEAR_NOT_READY", "Payday 2028-01-07 cannot be run because there are no 2028 tax tables yet."]);
  assert.equal(c.db.calls.findLast((x) => x.name === "payroll_law_read")!.args.p_year, 2028);
});
