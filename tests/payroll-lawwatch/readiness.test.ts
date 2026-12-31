import assert from "node:assert/strict";
import test from "node:test";
import { canRunPayday, checklistFor, openFindings, yearStatus } from "../../supabase/functions/_shared/payroll/lawwatch/readiness.ts";
import type { ReadinessInput, YearSignoff } from "../../supabase/functions/_shared/payroll/lawwatch/readiness.ts";
import { LAW_REGISTER, type LawEntry } from "../../supabase/functions/_shared/payroll/lawwatch/register.ts";
import { yearsWithAllTables } from "../../supabase/functions/_shared/payroll/lawwatch/tables.ts";

// Everything here is synthetic.
function fake(key: string, over: Partial<LawEntry> = {}): LawEntry {
  return {
    key, name: `Value ${key}`, agency: "Example agency", covers: [], sourceUrl: "https://example.test/x",
    whereInCode: ["tax/x.ts"], changes: "YEARLY", publishes: null, canChangeMidYear: false,
    check: { kind: "MANUAL", why: "Synthetic." }, noise: "LOW", lastVerified: { date: "2026-12-01", year: 2027 },
    ...over,
  };
}

const REGISTER = [
  fake("late", { publishes: 12 }),
  fake("unknown"),
  fake("early", { publishes: 10 }),
  fake("in-year", { publishes: 1, publishesInTaxYear: true }),
  fake("mid", { publishes: 11, canChangeMidYear: true }),
  fake("w4", { changes: "RARELY", deadlineMonthDay: "02-15" }),
];

const sign = (year: number, by: string, over: Partial<YearSignoff> = {}): YearSignoff => ({
  year, signedBy: by, signedOn: "2026-12-20", role: "CLINIC", tablesVersion: `v${year}`, ...over,
});

const rate = { ratePerMillion: 1000, effectiveFrom: "2027-01-01" };

function input(over: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    register: REGISTER,
    yearsWithTables: [2027],
    tablesVersions: { 2027: "v2027", 2028: "v2028" },
    reviews: REGISTER.map((e) => ({ key: e.key, year: 2027, reviewedOn: "2026-12-15", reviewedBy: "Person A", result: "UNCHANGED" as const, tablesVersion: "v2027" })),
    signoffs: [sign(2027, "Person A"), sign(2027, "Person B", { role: "OUTSIDE_ACCOUNTANT" })],
    findings: [],
    clinic: {
      coSuiRates: { base: rate, support: rate, solvency: rate },
      exemptW4s: [],
      federalDepositSchedule: "MONTHLY",
      depositScheduleConfirmed: true,
      lookbackTaxCents: null,
      nextDayRuleTripped: false,
      famliHeadcount: { year: 2027, employees: 4, recordedOn: "2027-01-10" },
      famliEmployerSharePaid: false,
    },
    today: "2027-03-01",
    ...over,
  };
}

const codes = (i: ReadinessInput, year = 2027) => yearStatus(year, i).items.map((x) => x.code);
const grace = { graceDays: 14 };

test("a signed, reviewed year is ready", () => {
  assert.deepEqual(yearStatus(2027, input()), { year: 2027, status: "READY", items: [] });
  assert.deepEqual(canRunPayday("2027-03-05", input(), grace), { ok: true, refusal: null, warnings: [] });
});

test("a December run with a January payday needs the new year's tables", () => {
  const i = input({ today: "2027-12-29" });
  assert.equal(canRunPayday("2027-12-31", i, grace).ok, true);
  const next = canRunPayday("2028-01-07", i, grace);
  assert.equal(next.ok, false);
  assert.match(next.refusal!, /no 2028 tax tables/);
  assert.equal(yearStatus(2028, i).status, "MISSING_TABLES");
});

test("tables that exist but are unsigned refuse payroll", () => {
  const base = { yearsWithTables: [2027, 2028], today: "2027-12-29" };
  const none = canRunPayday("2028-01-07", input(base), grace);
  assert.match(none.refusal!, /not been signed off by anyone/);
  assert.equal(yearStatus(2028, input(base)).status, "NEEDS_REVIEW");
  const twice = input({ ...base, signoffs: [sign(2028, "Person A"), sign(2028, " person a ")] });
  assert.match(canRunPayday("2028-01-07", twice, grace).refusal!, /second person/);
  const stale = input({ ...base, signoffs: [sign(2028, "Person A"), sign(2028, "Person B", { tablesVersion: "old" })] });
  assert.equal(canRunPayday("2028-01-07", stale, grace).ok, false);
});

test("a mid-year change warns inside the grace period and refuses after it", () => {
  const findings = [{ key: "mid", year: 2027, kind: "TEXT_CHANGED" as const, seenOn: "2027-06-01", excerpt: "a -> b" }];
  const early = canRunPayday("2027-06-18", input({ findings, today: "2027-06-15" }), grace);
  assert.equal(early.ok, true);
  assert.equal(early.warnings.length, 1);
  const late = canRunPayday("2027-06-18", input({ findings, today: "2027-06-16" }), grace);
  assert.equal(late.ok, false);
  assert.match(late.refusal!, /Value mid/);
  const reviewed = input({ findings, today: "2027-06-16" });
  const handled = { ...reviewed, reviews: [...reviewed.reviews, { key: "mid", year: 2027, reviewedOn: "2027-06-02", reviewedBy: "Person A", result: "UNCHANGED" as const, tablesVersion: "v2027" }] };
  assert.deepEqual(openFindings(handled), []);
  assert.equal(canRunPayday("2027-06-18", handled, grace).ok, true);
});

test("a review from before the change, or one recording a problem, leaves it open", () => {
  const findings = [{ key: "mid", year: 2027, kind: "TEXT_CHANGED" as const, seenOn: "2027-06-01", excerpt: "" }];
  const i = input({ findings, today: "2027-07-01" });
  assert.equal(openFindings(i).length, 1);
  const problem = { ...i, reviews: [...i.reviews, { key: "mid", year: 2027, reviewedOn: "2027-06-20", reviewedBy: "Person A", result: "PROBLEM" as const }] };
  assert.equal(openFindings(problem).length, 1);
  assert.ok(codes(problem).includes("PROBLEM"));
});

test("findings that cannot block only warn", () => {
  const findings = [
    { key: "mid", year: 2027, kind: "CANNOT_CHECK" as const, seenOn: "2027-01-01", excerpt: "403" },
    { key: "late", year: 2027, kind: "TEXT_CHANGED" as const, seenOn: "2027-01-01", excerpt: "" },
    { key: "mid", year: 2028, kind: "NEW_YEAR_PUBLISHED" as const, seenOn: "2027-01-01", excerpt: "" },
  ];
  const result = canRunPayday("2027-03-05", input({ findings }), grace);
  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 2);
  assert.throws(() => canRunPayday("2027-03-05", input(), { graceDays: -1 }), /graceDays/);
});

test("exempt W-4 renewal uses the register's date", () => {
  const clinic = { ...input().clinic, exemptW4s: [{ staffId: "s1", signedOn: "2026-03-01" }] };
  const before = yearStatus(2027, input({ clinic, today: "2027-02-16" })); // February 15, 2027 is a federal holiday
  assert.equal(before.status, "READY");
  assert.equal(before.items[0].code, "EXEMPT_W4");
  // Late, it ends that person's exemption; the year itself is still ready.
  const late = yearStatus(2027, input({ clinic, today: "2027-02-17" }));
  assert.match(before.items[0].sentence, /renewed by 2027-02-16/);
  assert.deepEqual([late.status, late.items[0].blocking], ["READY", false]);
  assert.match(late.items[0].sentence, /no longer counts and tax must be withheld/);
  const moved = REGISTER.map((e) => (e.key === "w4" ? { ...e, deadlineMonthDay: "03-01" } : e));
  assert.match(yearStatus(2027, input({ clinic, register: moved, today: "2027-02-16" })).items[0].sentence, /must be renewed by 2027-03-01/);
});

test("the clinic's own yearly items are open until entered", () => {
  const clinic = {
    ...input().clinic,
    coSuiRates: null,
    federalDepositSchedule: "SEMIWEEKLY" as const,
    famliHeadcount: null,
  };
  assert.deepEqual(codes(input({ clinic })), ["SUI_RATE", "DEPOSIT_SCHEDULE", "FAMLI_HEADCOUNT"]);
  assert.deepEqual(codes(input({ clinic: { ...input().clinic, depositScheduleConfirmed: undefined } })), ["DEPOSIT_SCHEDULE"]);
  const large = { ...input().clinic, lookbackTaxCents: 6_000_000, famliHeadcount: { year: 2027, employees: 12, recordedOn: "2027-01-05" } };
  assert.deepEqual(codes(input({ clinic: large })), ["DEPOSIT_SCHEDULE", "FAMLI_SHARE"]);
});

test("the checklist opens on the given date, in publication order", () => {
  const i = input({ yearsWithTables: [2027], reviews: [], signoffs: [] });
  const list = checklistFor(2028, "2027-09-30", "2027-10-01", i);
  assert.equal(list.title, "Ready for 2028");
  assert.equal(list.isOpen, false);
  assert.equal(checklistFor(2028, "2027-10-01", "2027-10-01", i).isOpen, true);
  assert.deepEqual(list.items.slice(0, 5).map((x) => x.key), ["early", "mid", "late", "in-year", "unknown"]);
  assert.ok(list.items.some((x) => x.key === "TABLES_MISSING"));
});

test("the real register works with the real tables", () => {
  assert.deepEqual(yearsWithAllTables(), [2027]);
  const i = input({ register: LAW_REGISTER, reviews: [] });
  assert.equal(yearStatus(2027, i).status, "NEEDS_REVIEW");
  assert.ok(checklistFor(2028, "2027-11-01", "2027-10-01", i).items.length > 25);
});

test("only a newest review of UNCHANGED against the tables in use finishes an entry", () => {
  const add = (over: object) => {
    const i = input();
    return { ...i, reviews: [...i.reviews, { key: "early", year: 2027, reviewedOn: "2027-01-20", reviewedBy: "Person A", result: "UNCHANGED" as const, tablesVersion: "v2027", ...over }] };
  };
  const done = (i: ReadinessInput, key = "early") => checklistFor(2027, i.today, "2026-10-01", i).items.find((x) => x.key === key)?.done;
  assert.deepEqual([codes(add({})), done(add({}))], [[], true]);
  const changed = add({ result: "UPDATED" });
  assert.deepEqual([codes(changed), done(changed)], [["UPDATED"], false]);
  assert.match(yearStatus(2027, changed).items[0].sentence, /This value changed\. The tables must be updated before signing\./);
  assert.equal(canRunPayday("2027-03-05", changed, grace).warnings.length, 1);
  for (const tablesVersion of ["v2027-old", undefined]) assert.deepEqual([codes(add({ tablesVersion })), done(add({ tablesVersion }))], [["REVIEW"], false]);
  // A value nobody is asked about yearly is still listed once someone says it changed.
  assert.equal(done(input(), "w4"), undefined);
  assert.equal(done(add({ key: "w4", result: "UPDATED" }), "w4"), false);
  // New tables make every earlier check of the year count for nothing.
  assert.equal(codes(input({ tablesVersions: { 2027: "v2027.2" } })).filter((c) => c === "REVIEW").length, 5);
});

test("a change someone confirmed keeps its finding open until the new tables are checked", () => {
  const i = input({ findings: [{ key: "mid", year: 2027, kind: "TEXT_CHANGED", seenOn: "2027-02-01", excerpt: "" }] });
  const later = (result: "UPDATED" | "UNCHANGED", reviewedOn: string) => ({ key: "mid", year: 2027, reviewedOn, reviewedBy: "Person A", result, tablesVersion: "v2027" });
  const changed = { ...i, reviews: [...i.reviews, later("UPDATED", "2027-02-02")] };
  assert.equal(openFindings(changed).length, 1);
  assert.equal(canRunPayday("2027-03-05", changed, grace).ok, false);
  assert.deepEqual(openFindings({ ...changed, reviews: [...changed.reviews, later("UNCHANGED", "2027-02-20")] }), []);
});

test("two outside accountants are not enough", () => {
  const outside = ["Person B", "Person C"].map((by) => sign(2027, by, { role: "OUTSIDE_ACCOUNTANT" }));
  assert.deepEqual(codes(input({ signoffs: outside })), ["SIGNOFF"]);
  assert.match(canRunPayday("2027-03-05", input({ signoffs: outside }), grace).refusal!, /someone at the clinic must sign too/);
  assert.equal(canRunPayday("2027-03-05", input({ signoffs: [...outside, sign(2027, "Person A")] }), grace).ok, true);
});

test("the family leave count is checked again after the year is signed", () => {
  const clinic = (over: Partial<ReadinessInput["clinic"]>, today = "2027-03-01") => input({ today, clinic: { ...input().clinic, ...over } });
  assert.equal(canRunPayday("2027-03-05", clinic({}), grace).ok, true);
  const grown = canRunPayday("2027-03-05", clinic({ famliHeadcount: { year: 2027, employees: 10, recordedOn: "2027-02-20" } }), grace);
  assert.equal(grown.ok, false);
  assert.match(grown.refusal ?? "", /employer share is owed/);
  // Nobody can count before the year starts, so a December signature leaves it open for the first days of January.
  assert.match(canRunPayday("2027-01-08", clinic({ famliHeadcount: null }, "2027-01-06"), grace).warnings.join(" "), /count has not been recorded/);
  assert.match(canRunPayday("2027-03-05", clinic({ famliHeadcount: null }), grace).refusal ?? "", /count has not been recorded/);
});
