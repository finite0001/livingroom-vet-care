// Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addBusinessDays, addDays, buildDepositCalendar, buildFilingCalendar, coloradoFrequencyFromAnnual,
  depositRulesFor, dueWithin, federalScheduleFromLookback, formatDate, holidayName, isBusinessDay,
  isWeekend, liabilitiesFor, nextBusinessDay, returnPeriodEndFor, semiweeklyPeriod, setupChecklist, weekday,
} from "../../supabase/functions/_shared/payroll/schedule/index.ts";
import type { DepositTask, Paystub } from "../../supabase/functions/_shared/payroll/contract.ts";
import { liability, makeStub, MONTHLY_NEW_EMPLOYER, syntheticYear } from "./fixtures.ts";

const FREQ = { coloradoWithholdingFrequency: "MONTHLY" } as const;
const TODAY = "2027-05-01";
const calendar = (liabilities: ReturnType<typeof liability>[], employer: object = MONTHLY_NEW_EMPLOYER, today = TODAY, payments = []) =>
  buildDepositCalendar({ liabilities, employer: employer as never, payments, today });
const only = (tasks: DepositTask[], agency: string) => tasks.filter((t) => t.agency === agency);

test("dates: weekdays and formatting", () => {
  assert.equal(weekday("2027-01-01"), 5); // Friday
  assert.equal(weekday("2027-06-15"), 2); // Tuesday
  assert.equal(formatDate("2027-06-15"), "Tue, Jun 15, 2027");
  assert.throws(() => weekday("2027-02-30"), /Not a real calendar date/);
  assert.throws(() => weekday("6/15/2027"), /YYYY-MM-DD/);
});

test("holidays: IRS, bank and Colorado calendars differ where the sources say", () => {
  assert.equal(holidayName("2027-04-16", "IRS"), "District of Columbia Emancipation Day");
  assert.equal(holidayName("2027-04-16", "BANK"), null);
  assert.equal(holidayName("2027-06-18", "IRS"), "Juneteenth (observed)");
  assert.equal(holidayName("2026-07-03", "BANK"), null); // Independence Day 2026 is a Saturday
  assert.equal(holidayName("2026-12-25", "BANK"), "Christmas Day");
  assert.equal(holidayName("2027-06-18", "BANK"), null); // banks open the Friday before a Saturday holiday
  assert.equal(holidayName("2027-10-11", "IRS"), "Columbus Day");
  assert.equal(holidayName("2027-10-11", "COLORADO"), null);
  assert.equal(holidayName("2027-10-04", "COLORADO"), "Frances Xavier Cabrini Day");
  assert.equal(nextBusinessDay("2027-12-31", ["IRS"]), "2028-01-03");
  assert.equal(nextBusinessDay("2028-01-15", ["IRS"]), "2028-01-18"); // Saturday, Sunday, then MLK Day
});

test("holidays: a year with no table throws a clear error", () => {
  assert.throws(() => isBusinessDay("2029-03-01", ["IRS"]), /The IRS holidays for 2029 are not in the app yet/);
  assert.throws(() => isBusinessDay("2025-12-31", ["BANK"]), /The bank holidays for 2025 are not in the app yet/);
  assert.throws(() => isBusinessDay("2028-03-01", ["IRS"]), /IRS holidays for 2028 are only in the app through .*Feb 29, 2028/);
  assert.throws(() => depositRulesFor(2028), /tax payment rules for 2028 are not in the app yet/);
});

test("monthly federal deposits: every month of 2027, across weekends and holidays", () => {
  const expected: Record<string, string> = {
    "2027-01-15": "2027-02-16", // Feb 15 is Washington's Birthday
    "2027-02-12": "2027-03-15",
    "2027-03-12": "2027-04-15",
    "2027-04-09": "2027-05-17", // May 15 is a Saturday
    "2027-05-14": "2027-06-15",
    "2027-06-11": "2027-07-15",
    "2027-07-09": "2027-08-16", // Aug 15 is a Sunday
    "2027-08-06": "2027-09-15",
    "2027-09-03": "2027-10-15",
    "2027-10-01": "2027-11-15",
    "2027-11-12": "2027-12-15",
    "2027-12-10": "2028-01-18", // Jan 15 is a Saturday, Jan 17 is a holiday
  };
  for (const [payday, due] of Object.entries(expected)) {
    const tasks = calendar([liability("IRS_941", payday, 300_000)], MONTHLY_NEW_EMPLOYER, "2027-02-01").tasks;
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].dueDate, due, `payday ${payday}`);
    assert.ok(isBusinessDay(tasks[0].dueDate, ["IRS"]));
    assert.ok(isBusinessDay(tasks[0].startBy, ["BANK"]));
    assert.ok(tasks[0].startBy < tasks[0].dueDate);
  }
});

test("first deposit for a May 2027 start is due June 15, 2027, started by June 14", () => {
  const { tasks } = calendar([liability("IRS_941", "2027-05-14", 412_345), liability("IRS_941", "2027-05-28", 398_000)]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].rule, "MONTHLY");
  assert.equal(tasks[0].amountCents, 810_345);
  assert.equal(tasks[0].periodStart, "2027-05-01");
  assert.equal(tasks[0].periodEnd, "2027-05-31");
  assert.equal(tasks[0].dueDate, "2027-06-15");
  assert.equal(tasks[0].startBy, "2027-06-14");
  assert.match(tasks[0].instruction, /^Pay \$8,103\.45 to the IRS .* for May 2027\. Start the payment by Mon, Jun 14, 2027\. It is due Tue, Jun 15, 2027\./);
});

test("start-by date steps back over a bank holiday", () => {
  const { tasks } = calendar([liability("IRS_941", "2027-12-10", 100_000)]);
  assert.equal(tasks[0].dueDate, "2028-01-18");
  assert.equal(tasks[0].startBy, "2028-01-14"); // Jan 17, 2028 is a bank holiday
});

test("semiweekly: Wednesday to Friday paydays are due the next Wednesday, the rest the next Friday", () => {
  const semi = { federalDepositSchedule: "SEMIWEEKLY", coloradoWithholdingFrequency: "MONTHLY" };
  const cases: Record<string, string> = {
    "2027-05-12": "2027-05-19", // Wed
    "2027-05-13": "2027-05-19", // Thu
    "2027-05-14": "2027-05-19", // Fri
    "2027-05-15": "2027-05-21", // Sat
    "2027-05-17": "2027-05-21", // Mon
    "2027-05-18": "2027-05-21", // Tue
    "2027-05-28": "2027-06-03", // Fri; Memorial Day adds a day
    "2027-11-23": "2027-11-29", // Tue; Thanksgiving adds a day
    "2027-12-22": "2027-12-29", // Wed; Dec 24 holiday is inside the period, not after it
    "2027-12-29": "2028-01-05", // Wed; period ends on the Dec 31 holiday
  };
  for (const [payday, due] of Object.entries(cases)) {
    const tasks = calendar([liability("IRS_941", payday, 500_000)], semi).tasks;
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].rule, "SEMIWEEKLY");
    assert.equal(tasks[0].dueDate, due, `payday ${payday}`);
  }
});

test("semiweekly: every day of 2027 gives a business-day due date at least 3 business days after the period", () => {
  const semi = { federalDepositSchedule: "SEMIWEEKLY", coloradoWithholdingFrequency: "MONTHLY" };
  for (let d = "2027-01-04"; d <= "2027-12-31"; d = addDays(d, 1)) {
    const [task] = calendar([liability("IRS_941", d, 500_000)], semi, "2027-02-01").tasks;
    const period = semiweeklyPeriod(d);
    assert.ok(isBusinessDay(task.dueDate, ["IRS"]), d);
    assert.ok(task.dueDate >= addBusinessDays(period.end, 3, ["IRS"]), d);
    assert.ok(!isWeekend(task.startBy) && task.startBy < task.dueDate, d);
    assert.ok(task.periodStart <= d && d <= task.periodEnd, d);
  }
});

test("semiweekly: a period that crosses a quarter end becomes two deposits", () => {
  const semi = { federalDepositSchedule: "SEMIWEEKLY", coloradoWithholdingFrequency: "MONTHLY" };
  const { tasks } = calendar([liability("IRS_941", "2027-09-29", 200_000), liability("IRS_941", "2027-10-01", 300_000)], semi);
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks.map((t) => [t.periodStart, t.periodEnd, t.amountCents, t.dueDate]), [
    ["2027-09-29", "2027-09-30", 200_000, "2027-10-06"],
    ["2027-10-01", "2027-10-01", 300_000, "2027-10-06"],
  ]);
});

test("$100,000 rule: next-day deposit, and a monthly depositor becomes semiweekly", () => {
  const result = calendar([
    liability("IRS_941", "2027-05-14", 6_000_000),
    liability("IRS_941", "2027-05-28", 4_000_000), // total reaches exactly $100,000
    liability("IRS_941", "2027-06-11", 300_000),
  ]);
  const fed = only(result.tasks, "IRS_941");
  assert.equal(fed.length, 2);
  assert.equal(fed[0].rule, "NEXT_DAY");
  assert.equal(fed[0].amountCents, 10_000_000);
  assert.equal(fed[0].dueDate, "2027-06-01"); // Saturday, Sunday, Memorial Day
  assert.equal(fed[1].rule, "SEMIWEEKLY");
  assert.equal(fed[1].dueDate, "2027-06-16");
  assert.equal(result.federalScheduleChange?.becameSemiweeklyOn, "2027-05-29");
});

test("$100,000 rule edge: one cent under stays on the monthly schedule", () => {
  const result = calendar([liability("IRS_941", "2027-05-14", 6_000_000), liability("IRS_941", "2027-05-28", 3_999_999)]);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].rule, "MONTHLY");
  assert.equal(result.federalScheduleChange, null);
});

test("$100,000 rule: the total runs across a quarter end inside one semiweekly period", () => {
  const semi = { federalDepositSchedule: "SEMIWEEKLY", coloradoWithholdingFrequency: "MONTHLY" };
  // Thursday, September 30 and Friday, October 1, 2027 are one deposit period.
  const fed = only(calendar([liability("IRS_941", "2027-09-30", 6_000_000), liability("IRS_941", "2027-10-01", 6_000_000)], semi, "2027-09-01").tasks, "IRS_941");
  assert.deepEqual(fed.map((t) => [t.rule, t.periodStart, t.periodEnd, t.amountCents, t.dueDate]), [
    ["NEXT_DAY", "2027-09-30", "2027-09-30", 6_000_000, "2027-10-04"],
    ["NEXT_DAY", "2027-10-01", "2027-10-01", 6_000_000, "2027-10-04"],
  ]);
  // One cent less and both keep the ordinary due date.
  const under = only(calendar([liability("IRS_941", "2027-09-30", 6_000_000), liability("IRS_941", "2027-10-01", 3_999_999)], semi, "2027-09-01").tasks, "IRS_941");
  assert.ok(under.every((t) => t.rule === "SEMIWEEKLY" && t.dueDate === "2027-10-06"));
});

test("$100,000 rule: the running total starts again each deposit period", () => {
  const result = calendar([liability("IRS_941", "2027-05-28", 6_000_000), liability("IRS_941", "2027-06-11", 6_000_000)]);
  assert.deepEqual(result.tasks.map((t) => t.rule), ["MONTHLY", "MONTHLY"]);
});

test("under-$2,500 rule: only when switched on, and only under the limit", () => {
  const small = [liability("IRS_941", "2027-05-14", 100_000), liability("IRS_941", "2027-06-11", 149_999)];
  assert.deepEqual(calendar(small).tasks.map((t) => t.rule), ["MONTHLY", "MONTHLY"]);
  const on = { ...MONTHLY_NEW_EMPLOYER, payFederalWithReturnWhenUnderLimit: true };
  const withReturn = calendar(small, on).tasks;
  assert.equal(withReturn.length, 1);
  assert.equal(withReturn[0].rule, "PAY_WITH_RETURN");
  assert.equal(withReturn[0].amountCents, 249_999);
  assert.equal(withReturn[0].dueDate, "2027-08-02");
  const atLimit = [liability("IRS_941", "2027-05-14", 100_000), liability("IRS_941", "2027-06-11", 150_000)];
  assert.deepEqual(calendar(atLimit, on).tasks.map((t) => t.rule), ["MONTHLY", "MONTHLY"]);
  // A prior quarter under the limit also qualifies.
  const prior = calendar(atLimit, { ...on, priorQuarter941TaxCents: 249_999 }).tasks;
  assert.equal(prior[0].rule, "PAY_WITH_RETURN");
});

test("FUTA: $500 or less carries forward and is paid with Form 940; more than $500 is deposited", () => {
  const carried = calendar([liability("IRS_940", "2027-05-14", 30_000), liability("IRS_940", "2027-08-06", 20_000)]).tasks;
  assert.equal(carried.length, 1);
  assert.equal(carried[0].rule, "PAY_WITH_RETURN");
  assert.equal(carried[0].amountCents, 50_000); // exactly $500: no deposit required
  assert.equal(carried[0].dueDate, "2028-01-31");
  assert.equal(carried[0].periodStart, "2027-04-01");

  const deposit = calendar([liability("IRS_940", "2027-05-14", 30_000), liability("IRS_940", "2027-06-11", 20_001)]).tasks;
  assert.equal(deposit.length, 1);
  assert.equal(deposit[0].rule, "QUARTERLY");
  assert.equal(deposit[0].amountCents, 50_001);
  assert.equal(deposit[0].dueDate, "2027-08-02"); // July 31 is a Saturday

  const thirdQuarter = calendar([liability("IRS_940", "2027-05-14", 30_000), liability("IRS_940", "2027-08-06", 30_000), liability("IRS_940", "2027-11-12", 10_000)]).tasks;
  assert.deepEqual(thirdQuarter.map((t) => [t.rule, t.amountCents, t.dueDate]), [
    ["QUARTERLY", 60_000, "2027-11-01"], // October 31 is a Sunday
    ["PAY_WITH_RETURN", 10_000, "2028-01-31"],
  ]);
});

test("Colorado withholding: monthly, quarterly and weekly due dates", () => {
  const co = (frequency: string, payday: string) =>
    only(calendar([liability("CO_DOR", payday, 40_000)], { federalDepositSchedule: "MONTHLY", coloradoWithholdingFrequency: frequency }).tasks, "CO_DOR")[0];
  assert.equal(co("MONTHLY", "2027-05-14").dueDate, "2027-06-15");
  assert.equal(co("MONTHLY", "2027-07-09").dueDate, "2027-08-16");
  assert.equal(co("MONTHLY", "2027-01-15").dueDate, "2027-02-16");
  assert.equal(co("MONTHLY", "2027-12-10").dueDate, "2028-01-18");
  assert.equal(co("QUARTERLY", "2027-05-14").dueDate, "2027-08-02");
  assert.equal(co("QUARTERLY", "2027-08-06").dueDate, "2027-11-01");
  assert.equal(co("QUARTERLY", "2027-12-10").dueDate, "2028-01-31");
  const weekly = co("WEEKLY", "2027-05-12");
  assert.deepEqual([weekly.periodStart, weekly.periodEnd, weekly.dueDate], ["2027-05-08", "2027-05-14", "2027-05-19"]);
  assert.equal(co("WEEKLY", "2027-05-28").dueDate, "2027-06-03"); // Memorial Day adds a day
  assert.equal(co("WEEKLY", "2027-10-08").dueDate, "2027-10-13"); // Columbus Day is not a Colorado holiday
  assert.equal(co("WEEKLY", "2027-01-01").periodStart, "2027-01-01"); // first week is cut at the year start
});

test("Colorado unemployment and FAMLI: quarterly; weekend due dates use the business day before", () => {
  const { tasks } = calendar([
    liability("CO_UI", "2027-05-14", 9_000), liability("CO_FAMLI", "2027-05-14", 4_000),
    liability("CO_UI", "2027-08-06", 9_000), liability("CO_UI", "2027-12-10", 9_000),
  ]);
  const ui = only(tasks, "CO_UI");
  assert.deepEqual(ui.map((t) => t.dueDate), ["2027-07-30", "2027-10-29", "2028-01-31"]);
  assert.match(ui[0].notes.join(" "), /not confirmed/);
  assert.equal(only(tasks, "CO_FAMLI")[0].dueDate, "2027-07-30");
  assert.equal(ui[0].startBy, "2027-07-28");
});

test("schedule thresholds at their edges", () => {
  assert.equal(federalScheduleFromLookback(2027, null), "MONTHLY"); // new employer
  assert.equal(federalScheduleFromLookback(2027, 5_000_000), "MONTHLY");
  assert.equal(federalScheduleFromLookback(2027, 5_000_001), "SEMIWEEKLY");
  assert.equal(coloradoFrequencyFromAnnual(2027, 699_999), "QUARTERLY");
  assert.equal(coloradoFrequencyFromAnnual(2027, 700_000), "MONTHLY");
  assert.equal(coloradoFrequencyFromAnnual(2027, 4_999_999), "MONTHLY");
  assert.equal(coloradoFrequencyFromAnnual(2027, 5_000_000), "WEEKLY");
  assert.throws(() => federalScheduleFromLookback(2030, 0), /tax payment rules for 2030 are not in the app yet/);
});

test("an existing semiweekly employer with quarterly Colorado filing is just another setting", () => {
  const existing = { federalDepositSchedule: "SEMIWEEKLY", coloradoWithholdingFrequency: "QUARTERLY" };
  const { tasks } = calendar([liability("IRS_941", "2027-05-14", 500_000), liability("CO_DOR", "2027-05-14", 40_000)], existing);
  assert.deepEqual(tasks.map((t) => [t.agency, t.rule, t.dueDate]), [
    ["IRS_941", "SEMIWEEKLY", "2027-05-19"],
    ["CO_DOR", "QUARTERLY", "2027-08-02"],
  ]);
});

test("Denver occupational privilege tax: off unless enabled", () => {
  const months = [
    { month: "2027-05", taxableEmployees: 2, activeInDenver: true },
    { month: "2027-06", taxableEmployees: 0, activeInDenver: true },
    { month: "2027-07", taxableEmployees: 0, activeInDenver: false },
  ];
  const off = calendar([], { ...MONTHLY_NEW_EMPLOYER, denverOptEnabled: false, denverOpt: { frequency: "QUARTERLY", months } });
  assert.equal(off.tasks.length, 0);
  const on = calendar([], { ...MONTHLY_NEW_EMPLOYER, denverOptEnabled: true, denverOpt: { frequency: "QUARTERLY", months } });
  assert.equal(on.tasks.length, 1);
  const t = on.tasks[0];
  assert.equal(t.agency, "DENVER_OPT");
  assert.deepEqual(t.lines, [{ code: "DEN_OPT_EE", cents: 1150 }, { code: "DEN_OPT_ER", cents: 1200 }]); // 2 x $5.75; 2 x $4 + $4 minimum
  assert.equal(t.dueDate, "2027-08-02");
  const monthly = calendar([], { ...MONTHLY_NEW_EMPLOYER, denverOptEnabled: true, denverOpt: { frequency: "MONTHLY", months } });
  assert.deepEqual(monthly.tasks.map((x) => [x.amountCents, x.dueDate]), [[1950, "2027-06-30"], [400, "2027-08-02"]]);
});

test("status: paid, start now, at risk, overdue, and the due-soon list", () => {
  const liabilities = [liability("IRS_941", "2027-05-14", 300_000), liability("IRS_941", "2027-06-11", 200_000), liability("CO_UI", "2027-05-14", 9_000)];
  const run = (today: string, payments: object[] = []) =>
    buildDepositCalendar({ liabilities, employer: MONTHLY_NEW_EMPLOYER, payments: payments as never, today });
  const mayId = "IRS_941:MONTHLY:2027-05-01:2027-05-31";
  assert.equal(run("2027-06-01").tasks.find((t) => t.taskId === mayId)?.status, "UPCOMING");
  assert.equal(run("2027-06-14").tasks.find((t) => t.taskId === mayId)?.status, "START_NOW");
  assert.equal(run("2027-06-15").tasks.find((t) => t.taskId === mayId)?.status, "AT_RISK");
  const late = run("2027-06-16").tasks.find((t) => t.taskId === mayId)!;
  assert.equal(late.status, "OVERDUE");
  assert.match(late.instruction, /^Overdue\. Pay \$3,000\.00 to the IRS/);

  const part = run("2027-06-16", [{ taskId: mayId, paidOn: "2027-06-14", cents: 250_000, confirmationNumber: "SYNTHETIC-1" }]).tasks.find((t) => t.taskId === mayId)!;
  assert.equal(part.status, "OVERDUE");
  assert.equal(part.remainingCents, 50_000);
  const paid = run("2027-06-16", [
    { taskId: mayId, paidOn: "2027-06-14", cents: 250_000, confirmationNumber: "SYNTHETIC-1" },
    { taskId: mayId, paidOn: "2027-06-15", cents: 50_000, confirmationNumber: "SYNTHETIC-2" },
  ]);
  assert.equal(paid.tasks.find((t) => t.taskId === mayId)?.status, "PAID");

  const list = dueWithin(run("2027-06-16").tasks, "2027-06-16", 30);
  assert.deepEqual(list.overdue.map((t) => t.taskId), [mayId]);
  assert.deepEqual(list.dueSoon.map((t) => t.agency), ["IRS_941"]); // June deposit, due July 15
  assert.equal(dueWithin(paid.tasks, "2027-06-16", 60).overdue.length, 0);
  assert.deepEqual(dueWithin(paid.tasks, "2027-06-16", 60).dueSoon.map((t) => t.agency), ["IRS_941", "CO_UI"]);

  const stray = run("2027-06-16", [{ taskId: "nope", paidOn: "2027-06-14", cents: 1, confirmationNumber: "SYNTHETIC-3" }]);
  assert.match(stray.notes.join(" "), /does not match any task/);
  assert.equal(run("2027-06-01").tasks.find((t) => t.taskId.includes("2027-06-01"))?.amountFinal, false);
});

test("liabilitiesFor: one liability per agency per pay run, lines by tax code", () => {
  const stubs = [
    makeStub({ staffId: "synthetic-a", payday: "2027-05-14", regularCents: 300_000 }),
    makeStub({ staffId: "synthetic-b", payday: "2027-05-14", regularCents: 200_000 }),
    makeStub({ staffId: "synthetic-a", payday: "2027-05-28", regularCents: 300_000 }),
  ];
  const out = liabilitiesFor(stubs, FREQ);
  assert.equal(out.length, 10); // 5 agencies x 2 runs; Denver is all zero, so it has no liability
  const irs = out.find((l) => l.agency === "IRS_941" && l.payday === "2027-05-14")!;
  // Every paystub carries every code, so the zero Additional Medicare line is listed too.
  assert.deepEqual(irs.lines.map((l) => l.code), ["FIT", "SS_EE", "SS_ER", "MED_EE", "MED_ER", "ADDL_MED"]);
  assert.equal(irs.lines[5].cents, 0);
  // Colorado unemployment is itemised: three lines, no total line.
  const ui = out.find((l) => l.agency === "CO_UI" && l.payday === "2027-05-14")!;
  assert.deepEqual(ui.lines, [
    { code: "CO_SUI_BASE", cents: 4_590 + 3_060 }, // 3,000 and 2,000 x 1.53%
    { code: "CO_SUI_SUPPORT", cents: 510 + 340 }, // x 0.17%
    { code: "CO_SUI_SOLVENCY", cents: 0 },
  ]);
  assert.equal(ui.cents, 8_500);
  assert.equal(out.some((l) => l.agency === "DENVER_OPT" || l.agency === "IRS_945"), false);
  assert.equal(irs.lines[0].cents, 50_000);
  assert.equal(irs.cents, 50_000 + 2 * 31_000 + 2 * 7_250);
  for (const l of out) assert.equal(l.cents, l.lines.reduce((s, x) => s + x.cents, 0));
  const all = stubs.flatMap((s) => [...s.employeeTaxes, ...s.employerTaxes]).reduce((s, t) => s + t.cents, 0);
  assert.equal(out.reduce((s, l) => s + l.cents, 0), all);
});

test("year boundaries go by payday, not by the work period", () => {
  // Work done in late December 2027 but paid January 7, 2028 belongs to 2028.
  const lateDecember = liabilitiesFor([makeStub({ staffId: "synthetic-a", payday: "2027-12-31", periodStart: "2027-12-13", periodEnd: "2027-12-26", regularCents: 300_000 })], FREQ);
  const fed = only(buildDepositCalendar({ liabilities: lateDecember, employer: MONTHLY_NEW_EMPLOYER, payments: [], today: "2027-12-01" }).tasks, "IRS_941");
  assert.equal(fed[0].periodEnd, "2027-12-31");
  assert.equal(fed[0].dueDate, "2028-01-18");
  const january = liabilitiesFor([makeStub({ staffId: "synthetic-a", payday: "2028-01-07", periodStart: "2027-12-20", periodEnd: "2027-12-31", regularCents: 300_000 })], FREQ);
  // The return period goes by payday too: the fourth quarter of 2027 and the first quarter of 2028.
  assert.equal(lateDecember.find((l) => l.agency === "IRS_941")!.returnPeriodEnd, "2027-12-31");
  assert.equal(january.find((l) => l.agency === "IRS_941")!.returnPeriodEnd, "2028-03-31");
  assert.equal(january.find((l) => l.agency === "IRS_940")!.returnPeriodEnd, "2028-12-31");
  assert.throws(
    () => buildDepositCalendar({ liabilities: january, employer: MONTHLY_NEW_EMPLOYER, payments: [], today: "2027-12-01" }),
    /tax payment rules for 2028 are not in the app yet/,
  );
});

test("a full synthetic year: every task has a business-day due date and a start-by date", () => {
  const { tasks } = buildDepositCalendar({ liabilities: liabilitiesFor(syntheticYear(), FREQ), employer: MONTHLY_NEW_EMPLOYER, payments: [], today: "2027-05-01" });
  assert.equal(only(tasks, "IRS_941").length, 8); // May to December
  assert.equal(only(tasks, "CO_DOR").length, 8);
  assert.equal(only(tasks, "CO_UI").length, 3);
  assert.equal(only(tasks, "CO_FAMLI").length, 3);
  assert.equal(only(tasks, "IRS_940").length, 1); // 4 staff x $42 = $168, paid with Form 940
  assert.equal(only(tasks, "IRS_940")[0].amountCents, 16_800);
  for (const t of tasks) {
    assert.ok(!isWeekend(t.dueDate) && isBusinessDay(t.startBy, ["BANK"]) && t.startBy <= t.dueDate, t.taskId);
    assert.match(t.instruction, /^Pay \$[\d,]+\.\d\d to .+ for .+\. Start the payment by .+\. It is due .+\. How: /);
  }
});

test("filing calendar: first Form 941 for a May 2027 start is the second quarter, due August 2, 2027", () => {
  const tasks = buildFilingCalendar({ year: 2027, firstPayday: "2027-05-14", hasContractors: true, filed: [], today: "2027-05-01" });
  const due = Object.fromEntries(tasks.map((t) => [t.taskId, t.dueDate]));
  assert.equal(tasks.some((t) => t.taskId.includes("Q1")), false);
  assert.equal(due["FORM_941:2027-Q2"], "2027-08-02");
  assert.equal(due["FORM_941:2027-Q3"], "2027-11-01");
  assert.equal(due["FORM_941:2027-Q4"], "2028-01-31");
  assert.equal(due["FORM_940:2027"], "2028-01-31");
  assert.equal(due["W2_SSA:2027"], "2028-01-31");
  assert.equal(due["W2_EMPLOYEES:2027"], "2028-01-31");
  assert.equal(due["W2_COLORADO:2027"], "2028-01-31");
  assert.equal(due["FORM_1099_NEC:2027"], "2028-01-31");
  assert.equal(due["CO_UI_REPORT:2027-Q2"], "2027-07-30");
  assert.equal(due["CO_FAMLI_REPORT:2027-Q3"], "2027-10-29");
  const q2 = tasks.find((t) => t.taskId === "FORM_941:2027-Q2")!;
  assert.equal(q2.extendedDueDate, "2027-08-10");
  assert.equal(tasks.find((t) => t.taskId === "FORM_940:2027")!.extendedDueDate, "2028-02-10");
  assert.match(q2.instruction, /File Form 941 .* for April to June 2027\. Send to: IRS\. .* Due Mon, Aug 2, 2027\./);
});

test("filing calendar: status, contractors switch, Denver returns, and unknown years", () => {
  const base = { year: 2027, firstPayday: "2027-01-08", hasContractors: false, filed: [], today: "2027-08-03" };
  const tasks = buildFilingCalendar(base);
  assert.equal(tasks.filter((t) => t.form === "Form 941").length, 4);
  assert.equal(tasks.find((t) => t.taskId === "FORM_941:2027-Q1")!.dueDate, "2027-04-30");
  assert.equal(tasks.some((t) => t.form === "Form 1099-NEC"), false);
  assert.equal(tasks.find((t) => t.taskId === "FORM_941:2027-Q2")!.status, "OVERDUE");
  assert.equal(tasks.find((t) => t.taskId === "FORM_941:2027-Q3")!.status, "UPCOMING");
  const filed = buildFilingCalendar({ ...base, filed: [{ taskId: "FORM_941:2027-Q2", filedOn: "2027-07-30", confirmationNumber: "SYNTHETIC-9" }] });
  assert.equal(filed.find((t) => t.taskId === "FORM_941:2027-Q2")!.status, "FILED");
  const list = dueWithin(tasks, "2027-08-03", 14);
  assert.ok(list.overdue.some((t) => t.taskId === "FORM_941:2027-Q2"));
  const denver = buildFilingCalendar({ ...base, denverOptEnabled: true, denverOpt: { frequency: "QUARTERLY" } });
  // The frequency alone does nothing while the employer switch is off, and the switch needs the frequency.
  assert.equal(buildFilingCalendar({ ...base, denverOpt: { frequency: "QUARTERLY" } }).some((t) => t.taskId.startsWith("DENVER")), false);
  assert.throws(() => buildFilingCalendar({ ...base, denverOptEnabled: true }), /Denver filing frequency was not given/);
  assert.deepEqual(denver.filter((t) => t.taskId.startsWith("DENVER")).map((t) => t.dueDate), ["2027-04-30", "2027-08-02", "2027-11-01", "2028-01-31"]);
  assert.throws(() => buildFilingCalendar({ ...base, year: 2028, firstPayday: "2028-01-07" }), /filing dates for 2028 are not in the app yet/);
  assert.throws(() => buildFilingCalendar({ ...base, firstPayday: "2026-12-31" }), /is not in 2027/);
});

test("setup checklist: two variants, the EIN decision first, then longest waits", () => {
  const fresh = setupChecklist("NEW_EMPLOYER");
  const existing = setupChecklist("EXISTING_EMPLOYER_NEW_LOCATION");
  assert.equal(fresh.items[0].id, "ein");
  assert.equal(existing.items[0].id, "ein");
  assert.match(existing.items[0].title, /Confirm which company and EIN/);
  assert.deepEqual(fresh.items.slice(1, 4).map((i) => i.id), ["iris-tcc", "ssa-bso", "94x-pin"]);
  assert.match(existing.items.find((i) => i.id === "eftps")!.why, /semiweekly/);
  for (const item of [...fresh.items, ...existing.items]) {
    assert.ok(item.title && item.why && item.where && item.allow && item.source, item.id);
  }
  const waits = fresh.items.slice(1).map((i) => i.waitDays);
  assert.deepEqual(waits, [...waits].sort((a, b) => b - a));
});

test("returnPeriodEnd: the period each agency's return covers, by payday", () => {
  // Friday May 14, 2027 is in the second quarter.
  const d = "2027-05-14";
  assert.equal(returnPeriodEndFor("IRS_941", d), "2027-06-30"); // Form 941 is quarterly
  assert.equal(returnPeriodEndFor("CO_UI", d), "2027-06-30");
  assert.equal(returnPeriodEndFor("CO_FAMLI", d), "2027-06-30");
  assert.equal(returnPeriodEndFor("IRS_940", d), "2027-12-31"); // Form 940 is yearly
  assert.equal(returnPeriodEndFor("IRS_945", d), "2027-12-31"); // Form 945 is yearly
  // Colorado withholding follows the assigned filing frequency, and is never assumed.
  assert.equal(returnPeriodEndFor("CO_DOR", d, { coloradoWithholdingFrequency: "QUARTERLY" }), "2027-06-30");
  assert.equal(returnPeriodEndFor("CO_DOR", d, { coloradoWithholdingFrequency: "MONTHLY" }), "2027-05-31");
  assert.equal(returnPeriodEndFor("CO_DOR", d, { coloradoWithholdingFrequency: "WEEKLY" }), "2027-05-14"); // the Saturday-to-Friday week ends that Friday
  assert.equal(returnPeriodEndFor("CO_DOR", "2027-05-17", { coloradoWithholdingFrequency: "WEEKLY" }), "2027-05-21"); // a Monday
  assert.equal(returnPeriodEndFor("CO_DOR", "2027-12-27", { coloradoWithholdingFrequency: "WEEKLY" }), "2027-12-31"); // the year's last week stops at December 31
  assert.throws(() => returnPeriodEndFor("CO_DOR", d), /Colorado withholding filing frequency is needed/);
  assert.equal(returnPeriodEndFor("DENVER_OPT", d, { denverOptFrequency: "MONTHLY" }), "2027-05-31");
  assert.equal(returnPeriodEndFor("DENVER_OPT", d, { denverOptFrequency: "QUARTERLY" }), "2027-06-30");
  assert.throws(() => returnPeriodEndFor("DENVER_OPT", d), /Denver filing frequency is needed/);
  assert.throws(() => returnPeriodEndFor("IRS_941", "2027-02-30"), /./);

  // liabilitiesFor fills it on every liability, and matches the deposit task period for the same frequency.
  const stubs = [makeStub({ staffId: "synthetic-a", payday: d, regularCents: 300_000 })];
  const out = liabilitiesFor(stubs, { coloradoWithholdingFrequency: "MONTHLY" });
  assert.deepEqual(out.map((l) => [l.agency, l.returnPeriodEnd]), [
    ["IRS_941", "2027-06-30"], ["IRS_940", "2027-12-31"], ["CO_DOR", "2027-05-31"], ["CO_UI", "2027-06-30"], ["CO_FAMLI", "2027-06-30"],
  ]);
  const tasks = buildDepositCalendar({ liabilities: out, employer: MONTHLY_NEW_EMPLOYER, payments: [], today: "2027-05-01" }).tasks;
  assert.equal(only(tasks, "CO_DOR")[0].periodEnd, "2027-05-31");
  assert.throws(() => liabilitiesFor(stubs), /Colorado withholding filing frequency is needed/);
});

test("Denver tax on paystubs is never added to the month-count task; a difference is said", () => {
  // One taxable employee in May: the month counts give 5.75 + 4.00 = 9.75.
  const withDenver = (employeeCents: number, employerCents: number): Paystub => {
    const stub = makeStub({ staffId: "synthetic-a", payday: "2027-05-14", regularCents: 300_000 });
    stub.employeeTaxes = stub.employeeTaxes.map((l) => (l.code === "DEN_OPT_EE" ? { ...l, taxableWagesCents: 300_000, cents: employeeCents } : l));
    stub.employerTaxes = stub.employerTaxes.map((l) => (l.code === "DEN_OPT_ER" ? { ...l, taxableWagesCents: 300_000, cents: employerCents } : l));
    stub.netCents -= employeeCents;
    return stub;
  };
  const freq = { coloradoWithholdingFrequency: "MONTHLY", denverOptFrequency: "MONTHLY" } as const;
  const months = [{ month: "2027-05", taxableEmployees: 1, activeInDenver: true }];
  const employer = { ...MONTHLY_NEW_EMPLOYER, denverOptEnabled: true, denverOpt: { frequency: "MONTHLY", months } } as const;

  const agree = liabilitiesFor([withDenver(575, 400)], freq);
  const den = agree.find((l) => l.agency === "DENVER_OPT")!;
  assert.deepEqual(den.lines, [{ code: "DEN_OPT_EE", cents: 575 }, { code: "DEN_OPT_ER", cents: 400 }]);
  assert.equal(den.returnPeriodEnd, "2027-05-31");
  const ok = buildDepositCalendar({ liabilities: agree, employer, payments: [], today: "2027-06-01" });
  assert.deepEqual(only(ok.tasks, "DENVER_OPT").map((t) => t.amountCents), [975]); // once, not 1,950
  assert.equal(ok.notes.some((n) => /Denver/.test(n)), false);

  // The paystub took nothing from the employee: the task still follows the month counts, and says so.
  const differ = buildDepositCalendar({ liabilities: liabilitiesFor([withDenver(0, 400)], freq), employer, payments: [], today: "2027-06-01" });
  assert.deepEqual(only(differ.tasks, "DENVER_OPT").map((t) => t.amountCents), [975]);
  assert.ok(differ.notes.some((n) => /month counts give \$9\.75 but the paychecks carry \$4\.00/.test(n)));

  // Denver amounts on paystubs while the switch is off: no task, and a note.
  const off = buildDepositCalendar({ liabilities: agree, employer: MONTHLY_NEW_EMPLOYER, payments: [], today: "2027-06-01" });
  assert.equal(only(off.tasks, "DENVER_OPT").length, 0);
  assert.ok(off.notes.some((n) => /switched off/.test(n)));
  // Switched on without the Denver detail: refused, never assumed.
  assert.throws(() => buildDepositCalendar({ liabilities: [], employer: { ...MONTHLY_NEW_EMPLOYER, denverOptEnabled: true }, payments: [], today: "2027-06-01" }), /month counts were not given/);
});

// Form 945: Instructions for Form 945 (2026) and Publication 15 (2027), section 11.
const with945 = (form945LookbackCents: Record<number, number>, over: object = {}) => ({ ...MONTHLY_NEW_EMPLOYER, form945LookbackCents, ...over });
const backup = (payday: string, cents: number) => liability("IRS_945", payday, cents);
const due945 = (tasks: DepositTask[]) => only(tasks, "IRS_945").map((t) => [t.rule, t.periodStart, t.periodEnd, t.amountCents, t.dueDate]);

test("Form 945: with no lookback amount for the year there is no date, only what to enter", () => {
  for (const employer of [MONTHLY_NEW_EMPLOYER, with945({ 2026: 0 })]) {
    const r = calendar([backup("2027-05-14", 12_000), liability("IRS_941", "2027-05-14", 50_000)], employer);
    assert.deepEqual(due945(r.tasks), []);
    assert.equal(only(r.tasks, "IRS_941").length, 1, "Form 941 deposits go on");
    assert.deepEqual(r.needsForm945Lookback.map((n) => n.year), [2027]);
    assert.match(r.needsForm945Lookback[0].message, /\$120\.00 from 2027 .*Enter the total tax from the 2025 Form 945, or zero/);
  }
});

test("Form 945: its own schedule, never mixed with Form 941 tax", () => {
  // $50,000 exactly is still monthly; a cent more is semiweekly. Form 941's own schedule plays no part.
  const day = [backup("2027-05-14", 300_000), liability("IRS_941", "2027-05-14", 700_000)];
  const monthly = calendar(day, with945({ 2027: 5_000_000 }, { federalDepositSchedule: "SEMIWEEKLY" }));
  assert.deepEqual(due945(monthly.tasks), [["MONTHLY", "2027-05-01", "2027-05-31", 300_000, "2027-06-15"]]);
  assert.equal(only(monthly.tasks, "IRS_941")[0].rule, "SEMIWEEKLY");
  const semi = calendar(day, with945({ 2027: 5_000_001 }));
  assert.deepEqual(due945(semi.tasks), [["SEMIWEEKLY", "2027-05-12", "2027-05-14", 300_000, "2027-05-19"]]);
  assert.equal(only(semi.tasks, "IRS_941")[0].rule, "MONTHLY");
  const [task] = only(semi.tasks, "IRS_945");
  assert.match(task.how, /Form 945 federal tax deposit/);
  assert.equal(task.startBy, "2027-05-18");
  assert.ok(!task.notes.some((n) => /may be paid with Form 945/.test(n)));
  assert.ok(only(calendar([backup("2027-05-14", 249_999)], with945({ 2027: 0 })).tasks, "IRS_945")[0].notes.some((n) => /under \$2,500\.00 for the whole year, it may be paid with Form 945/.test(n)));
});

test("Form 945: a semiweekly period is split at the year end, not at a quarter end", () => {
  const employer = with945({ 2027: 9_000_000, 2028: 9_000_000 });
  // Wednesday to Friday, September 29 to October 1.
  assert.deepEqual(due945(calendar([backup("2027-09-30", 100_000), backup("2027-10-01", 100_000)], employer).tasks), [["SEMIWEEKLY", "2027-09-29", "2027-10-01", 200_000, "2027-10-06"]]);
});

test("Form 945: the $100,000 rule, and semiweekly for the rest of that year", () => {
  const r = calendar([backup("2027-05-07", 6_000_000), backup("2027-05-14", 4_000_000), backup("2027-06-11", 100_000)], with945({ 2027: 0 }));
  assert.deepEqual(due945(r.tasks), [["NEXT_DAY", "2027-05-07", "2027-05-14", 10_000_000, "2027-05-17"], ["SEMIWEEKLY", "2027-06-09", "2027-06-11", 100_000, "2027-06-16"]]);
  assert.equal(r.federalScheduleChange, null, "it does not change the Form 941 schedule");
});

test("Form 945: due January 31 moved to a business day, only for a year with tax held back", () => {
  const base = { year: 2027, firstPayday: "2027-05-14", hasContractors: true, filed: [], today: "2027-06-01" };
  assert.equal(buildFilingCalendar(base).some((t) => t.form === "Form 945"), false);
  const task = buildFilingCalendar({ ...base, hasBackupWithholding: true }).find((t) => t.taskId === "FORM_945:2027")!;
  assert.deepEqual([task.dueDate, task.extendedDueDate, task.periodStart, task.periodEnd], ["2028-01-31", "2028-02-10", "2027-01-01", "2027-12-31"]);
  assert.match(task.extendedDueCondition!, /on time and in full/);
});
