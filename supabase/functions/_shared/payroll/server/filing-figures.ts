// The prepared figures for each return, worked out from the paystubs that stand.
// Nothing here is typed in by hand, and no screen works any of it out.

import type { FilingTask } from "../contract.ts";
import type { Check } from "../filings/index.ts";
import { coUnemploymentReport, coWithholdingAnnual, famliReport, form940, form941, form945, nec1099List, reconcileYear, w2Figures } from "../filings/index.ts";
import { unsentCheck } from "../filings/index.ts";
import { formatCents } from "../payments/index.ts";
import { monthName } from "../schedule/dates.ts";
import type { Quarter } from "../schedule/index.ts";
import { form945ScheduleFromLookback, quarterOf } from "../schedule/index.ts";
import type { FilingFiguresResponse, YearChecksResponse } from "./api-types.ts";
import type { ContractorRow, EmployerRecord, FilingInputs, RecordedDeposit } from "./db.ts";
import { ratesOn } from "./db.ts";
import { filingKind, filingTasks } from "./due.ts";
import type { PayrollCaller } from "./http.ts";
import { explain, Refusal } from "./http.ts";

interface FilingFacts extends Pick<FilingInputs, "stubs" | "staffInfo" | "contractorPayments" | "unsentPay"> {
  year: number;
  deposits: RecordedDeposit[];
  employer: EmployerRecord;
  contractors: ContractorRow[];
  /** By record id. */
  names: Map<string, string>;
}
type Figures = Pick<FilingFiguresResponse, "title" | "lines" | "tables" | "notes"> & { checks: Check[] };

const needsSetup = (what: string) => new Refusal(409, "SETUP_MISSING", `Needs setup: ${what}.`);
/** The calculation modules name people by record id. People read names. */
const withNames = (text: string, known: Map<string, string>) => [...known].reduce((out, [id, name]) => out.split(id).join(name), text);

const depositsFor = (facts: FilingFacts, agency: string, from: string, until: string) =>
  facts.deposits.filter((d) => d.agency === agency && d.periodEnd >= from && d.periodEnd <= until);
const sum = (rows: RecordedDeposit[]) => rows.reduce((t, r) => t + r.amountCents, 0);

function ratesFor(facts: FilingFacts, on: string) {
  const { base, support, solvency } = ratesOn(facts.employer, on);
  if (!base || !support || !solvency) throw needsSetup("the Colorado unemployment rates from the state's notice");
  return { base, support, solvency };
}
const QUARTER_END = ["03-31", "06-30", "09-30", "12-31"];
const quarterRange = (year: number, q: Quarter) => [`${year}-${String(q * 3 - 2).padStart(2, "0")}-01`, `${year}-${QUARTER_END[q - 1]}`] as const;

function f941(facts: FilingFacts, quarter: Quarter, prior = true): ReturnType<typeof form941> {
  const schedule = facts.employer.federalDepositSchedule;
  if (!schedule) throw needsSetup("the federal tax payment schedule");
  const stubs = facts.stubs;
  const before = prior && quarter > 1 && stubs.some((s) => s.payday.startsWith(`${facts.year}-`) && quarterOf(s.payday) === quarter - 1);
  return form941({
    stubs,
    year: facts.year,
    quarter,
    schedule,
    depositsCents: sum(depositsFor(facts, "IRS_941", ...quarterRange(facts.year, quarter))),
    priorQuarterLine12Cents: before ? f941(facts, (quarter - 1) as Quarter, false).line12TotalTaxCents : null,
  });
}
function f940(facts: FilingFacts) {
  const state = depositsFor(facts, "CO_UI", `${facts.year}-01-01`, `${facts.year}-12-31`);
  return form940({
    stubs: facts.stubs,
    year: facts.year,
    depositsCents: sum(depositsFor(facts, "IRS_940", `${facts.year}-01-01`, `${facts.year}-12-31`)),
    stateUnemploymentCoverage: "ALL",
    stateUnemploymentPaidOnTime: state.every((d) => d.paidOn <= d.dueOn),
  });
}
const necList = (facts: FilingFacts) =>
  nec1099List({
    year: facts.year,
    payments: facts.contractorPayments,
    contractors: facts.contractors.map((c) => ({ contractorId: c.contractorId, reportable: REPORTABLE.includes(c.entityType), reasonNotReportable: "A corporation or company outside the United States." })),
  });
function f945(facts: FilingFacts) {
  const lookback = facts.employer.form945LookbackCents[facts.year];
  return form945({
    payments: facts.contractorPayments,
    year: facts.year,
    depositsCents: sum(depositsFor(facts, "IRS_945", `${facts.year}-01-01`, `${facts.year}-12-31`)),
    schedule: lookback === undefined ? null : form945ScheduleFromLookback(facts.year, lookback),
  });
}
const ui = (facts: FilingFacts, quarter: Quarter) =>
  coUnemploymentReport({ stubs: facts.stubs, year: facts.year, quarter, rates: ratesFor(facts, quarterRange(facts.year, quarter)[1]) });
function famli(facts: FilingFacts, quarter: Quarter) {
  const share = facts.employer.famliEmployerSharePaid;
  if (share === null) throw needsSetup("whether the clinic pays the family-leave employer share");
  return famliReport({ stubs: facts.stubs, year: facts.year, quarter, employerSharePaid: share });
}
const w2 = (facts: FilingFacts) =>
  w2Figures({
    stubs: facts.stubs,
    year: facts.year,
    staff: facts.staffInfo,
  });
const withholding = (facts: FilingFacts) =>
  coWithholdingAnnual({ stubs: facts.stubs, year: facts.year, paidCents: sum(depositsFor(facts, "CO_DOR", `${facts.year}-01-01`, `${facts.year}-12-31`)) });

/** Who gets a 1099-NEC: people and partnerships, not corporations. */
const REPORTABLE = ["INDIVIDUAL", "PARTNERSHIP", "TRUST_OR_ESTATE", "LLC_PARTNERSHIP", "OTHER"];

type MoneyLine = [string, number];
const show = (rows: MoneyLine[]): [string, string][] => rows.map(([name, cents]) => [name, formatCents(cents)]);

function build(task: FilingTask, facts: FilingFacts, known: Map<string, string>): Omit<Figures, "title"> {
  const quarter = quarterOf(task.periodEnd);
  const who = (id: string) => known.get(id) ?? "Unnamed";
  switch (filingKind(task.taskId)) {
    case "FORM_941": {
      const f = f941(facts, quarter);
      return {
        lines: [
          ["Line 1: Employees paid", String(f.line1EmployeeCount)],
          ...show([
            ["Line 2: Wages and other pay", f.line2WagesCents],
            ["Line 3: Federal income tax withheld", f.line3FederalIncomeTaxCents],
            ["Line 5a: Social Security wages", f.line5aSocialSecurityWagesCents],
            ["Line 5a: Social Security tax", f.line5aTaxCents],
            ["Line 5c: Medicare wages", f.line5cMedicareWagesCents],
            ["Line 5c: Medicare tax", f.line5cTaxCents],
            ["Line 5d: Additional Medicare wages", f.line5dAdditionalMedicareWagesCents],
            ["Line 5d: Additional Medicare tax", f.line5dTaxCents],
            ["Line 5e: Social Security and Medicare total", f.line5eTotalSocialSecurityAndMedicareCents],
            ["Line 6: Total before adjustments", f.line6TotalBeforeAdjustmentsCents],
            ["Line 7: Fractions of cents", f.line7FractionsOfCentsCents],
            ["Line 10: Total after adjustments", f.line10TotalAfterAdjustmentsCents],
            ["Line 12: Total tax", f.line12TotalTaxCents],
            ["Line 13: Payments made", f.line13DepositsCents],
            ["Line 14: Balance due", f.line14BalanceDueCents],
            ["Line 15: Overpayment", f.line15OverpaymentCents],
          ]),
          ["Line 16: Box to tick", f.line16Box === "UNDER_2500" ? "Under $2,500" : f.line16Box === "MONTHLY" ? "Monthly" : "Within days of each payday"],
          ...show([
            ["Line 16: Month 1", f.line16Month1Cents],
            ["Line 16: Month 2", f.line16Month2Cents],
            ["Line 16: Month 3", f.line16Month3Cents],
          ]),
        ],
        tables: f.scheduleB ? [{ title: "Schedule B: tax by payday", headers: ["Payday", "Tax"], rows: f.scheduleB.map((r) => [r.payday, formatCents(r.cents)]) }] : [],
        checks: f.checks,
        notes: f.notes,
      };
    }
    case "FORM_940": {
      const f = f940(facts);
      const optional = (name: string, cents: number | null): MoneyLine[] => (cents === null ? [] : [[name, cents]]);
      return {
        lines: show([
          ["Line 3: Total payments", f.line3TotalPaymentsCents],
          ["Line 4: Exempt payments", f.line4ExemptPaymentsCents],
          ["Line 5: Payments over the wage limit", f.line5OverWageBaseCents],
          ["Line 6: Lines 4 and 5 together", f.line6SubtotalCents],
          ["Line 7: Taxable wages", f.line7TaxableFutaWagesCents],
          ["Line 8: Tax before adjustments", f.line8FutaTaxBeforeAdjustmentsCents],
          ["Line 9: Adjustment, no state coverage", f.line9AllWagesExcludedFromStateCents],
          ...optional("Line 10: Adjustment from the worksheet", f.line10SomeWagesExcludedOrLateCents),
          ...optional("Line 11: Credit reduction", f.line11CreditReductionCents),
          ["Line 12: Total tax", f.line12TotalFutaTaxCents],
          ["Line 13: Payments made", f.line13DepositsCents],
          ["Line 14: Balance due", f.line14BalanceDueCents],
          ["Line 15: Overpayment", f.line15OverpaymentCents],
          ...optional("Line 16a: January to March", f.line16aQuarter1Cents),
          ...optional("Line 16b: April to June", f.line16bQuarter2Cents),
          ...optional("Line 16c: July to September", f.line16cQuarter3Cents),
          ...optional("Line 16d: October to December", f.line16dQuarter4Cents),
          ...optional("Line 17: Total for the year", f.line17TotalCents),
        ]),
        tables: [],
        checks: f.checks,
        notes: [...f.notes, "This assumes all wages were also covered by Colorado unemployment insurance."],
      };
    }
    case "FORM_945": {
      const f = f945(facts);
      const box4 = necList(facts).totalBox4Cents;
      return {
        lines: show([
          ["Line 1: Tax held back from pensions and winnings", f.line1OtherWithheldCents],
          ["Line 2: Tax held back from contractors", f.line2BackupWithholdingCents],
          ["Line 3: Total tax", f.line3TotalTaxCents],
          ["Line 4: Payments made", f.line4DepositsCents],
          ["Line 5: Balance due", f.line5BalanceDueCents],
          ["Line 6: Overpayment", f.line6OverpaymentCents],
          ...(f.line7MonthlyCents ?? []).map((cents, i): MoneyLine => [`Line 7${"abcdefghijkl"[i]}: ${monthName(i + 1)}`, cents]),
          ...(f.line7MonthlyCents ? [["Line 7m: Total for the year", f.line3TotalTaxCents] as MoneyLine] : []),
        ]),
        tables: f.form945A ? [{ title: "Form 945-A: tax by day", headers: ["Day paid", "Tax"], rows: f.form945A.map((r) => [r.paidOn, formatCents(r.cents)]) }] : [],
        checks: [
          ...f.checks,
          box4 === f.line3TotalTaxCents
            ? { ok: true, message: "Line 3 agrees with box 4 of the Forms 1099-NEC." }
            : { ok: false, message: `Line 3 is ${formatCents(f.line3TotalTaxCents)}, but box 4 of the Forms 1099-NEC adds up to ${formatCents(box4)}. Find the difference before filing.` },
        ],
        notes: f.notes,
      };
    }
    case "CO_UI_REPORT": {
      const r = ui(facts, quarter);
      return {
        lines: [
          ["Total wages", formatCents(r.totalWagesCents)],
          ["Wages over the yearly limit", formatCents(r.excessWagesCents)],
          ["Chargeable wages", formatCents(r.chargeableWagesCents)],
          ["Employees, month 1", String(r.employeesMonth1)],
          ["Employees, month 2", String(r.employeesMonth2)],
          ["Employees, month 3", String(r.employeesMonth3)],
          ["Base premium", formatCents(r.premiumBaseCents)],
          ["Support surcharge", formatCents(r.premiumSupportSurchargeCents)],
          ["Extra unemployment rate", formatCents(r.premiumSolvencySurchargeCents)],
          ["Total premium", formatCents(r.premiumTotalCents)],
        ],
        tables: [{
          title: "Each employee",
          headers: ["Name", "Total wages", "Chargeable", "Over the limit"],
          rows: r.employees.map((e) => [who(e.staffId), formatCents(e.totalWagesCents), formatCents(e.chargeableWagesCents), formatCents(e.excessWagesCents)]),
        }],
        checks: r.checks,
        notes: r.notes,
      };
    }
    case "CO_FAMLI_REPORT": {
      const r = famli(facts, quarter);
      return {
        lines: show([
          ["Gross wages", r.totalGrossWagesCents],
          ["Wages subject to premium", r.totalSubjectWagesCents],
          ["Employee premiums", r.employeePremiumCents],
          ["Employer premiums", r.employerPremiumCents],
          ["Total premium due", r.totalPremiumDueCents],
        ]),
        tables: [{
          title: "Each employee",
          headers: ["Name", "Gross this quarter", "Subject this quarter", "Subject this year", "Premium withheld"],
          rows: r.employees.map((e) => [who(e.staffId), formatCents(e.grossWagesThisQuarterCents), formatCents(e.subjectWagesThisQuarterCents), formatCents(e.yearToDateWagesCents), formatCents(e.employeeContributionCents)]),
        }],
        checks: r.checks,
        notes: r.notes,
      };
    }
    case "W2_EMPLOYEES":
    case "W2_SSA":
    case "W2_COLORADO": {
      const r = w2(facts);
      const annual = filingKind(task.taskId) === "W2_COLORADO" ? withholding(facts) : null;
      return {
        lines: [
          ["Number of W-2s", String(r.w3.w2Count)],
          ...show([
            ["W-3 box 1: Wages", r.w3.box1WagesCents],
            ["W-3 box 2: Federal income tax", r.w3.box2FederalIncomeTaxCents],
            ["W-3 box 3: Social Security wages", r.w3.box3SocialSecurityWagesCents],
            ["W-3 box 4: Social Security tax", r.w3.box4SocialSecurityTaxCents],
            ["W-3 box 5: Medicare wages", r.w3.box5MedicareWagesCents],
            ["W-3 box 6: Medicare tax", r.w3.box6MedicareTaxCents],
            ["W-3 box 16: State wages", r.w3.box16StateWagesCents],
            ["W-3 box 17: State income tax", r.w3.box17StateIncomeTaxCents],
            ...(r.denverOccupationalTaxCents > 0 ? [["Denver occupational tax taken from pay (in no box)", r.denverOccupationalTaxCents] as MoneyLine] : []),
            ...r.w3.box12Totals.map((b) => [`W-3 box 12 code ${b.code}`, b.cents] as MoneyLine),
            ...(annual
              ? ([
                  ["Colorado wages for the year", annual.coloradoWagesCents],
                  ["Colorado tax withheld", annual.coloradoTaxWithheldCents],
                  ["Colorado tax paid", annual.taxPaidCents],
                  ["Balance due", annual.balanceDueCents],
                  ["Overpayment", annual.overpaymentCents],
                ] as MoneyLine[])
              : []),
          ]),
        ],
        tables: [{
          title: "Each W-2",
          headers: ["Name", "Box 1", "Box 2", "Box 3", "Box 4", "Box 5", "Box 6", "Box 12", "Box 13", "Box 14a", "Box 16", "Box 17", ...(r.denverOccupationalTaxCents > 0 ? ["Denver tax, in no box"] : [])],
          rows: r.employees.map((e) => [
            who(e.staffId), formatCents(e.box1WagesCents), formatCents(e.box2FederalIncomeTaxCents), formatCents(e.box3SocialSecurityWagesCents), formatCents(e.box4SocialSecurityTaxCents),
            formatCents(e.box5MedicareWagesCents), formatCents(e.box6MedicareTaxCents), e.box12.map((b) => `${b.code} ${formatCents(b.cents)}`).join(", "),
            e.box13RetirementPlan ? "Retirement plan" : "", e.box14.map((b) => `${b.label} ${formatCents(b.cents)}`).join(", "), formatCents(e.box16StateWagesCents), formatCents(e.box17StateIncomeTaxCents), ...(r.denverOccupationalTaxCents > 0 ? [formatCents(e.denverOccupationalTaxCents)] : []),
          ]),
        }],
        checks: [...r.checks, ...(annual?.checks ?? [])],
        notes: [...r.notes, ...(annual?.notes ?? []), "Social Security numbers are not shown here. The upload file includes them."],
      };
    }
    case "FORM_1099_NEC": {
      const list = necList(facts);
      return {
        lines: [
          ["Forms needed", String(list.formsRequired)],
          ["Box 1 total", formatCents(list.totalBox1Cents)],
          ["Box 4 total", formatCents(list.totalBox4Cents)],
        ],
        tables: [{
          title: "Contractors paid",
          headers: ["Name", "Box 1", "Box 4", "Form needed", "Why"],
          rows: list.rows.map((r) => [who(r.contractorId), formatCents(r.box1NonemployeeCompensationCents), formatCents(r.box4FederalIncomeTaxWithheldCents), r.formRequired ? "Yes" : "No", r.reason]),
        }],
        checks: list.checks,
        notes: list.notes,
      };
    }
    default: {
      const lines = facts.stubs
        .filter((s) => s.payday >= task.periodStart && s.payday <= task.periodEnd)
        .flatMap((s) => [...s.employeeTaxes, ...s.employerTaxes]);
      const of = (code: string) => lines.filter((l) => l.code === code).reduce((t, l) => t + l.cents, 0);
      return { lines: show([["Employee tax", of("DEN_OPT_EE")], ["Business tax", of("DEN_OPT_ER")]]), tables: [], checks: [], notes: [] };
    }
  }
}

function sheetFor(task: FilingTask, facts: FilingFacts): Figures {
  const known = facts.names;
  const made = build(task, facts, known);
  // The contractor returns check their own payments. Every other return counts staff pay by its payday, sent or not.
  if (!["FORM_945", "FORM_1099_NEC"].includes(filingKind(task.taskId))) {
    const unsent = facts.unsentPay.filter((u) => u.payday >= task.periodStart && u.payday <= task.periodEnd);
    made.checks = [...made.checks, unsentCheck(unsent.flatMap((u) => u.staffIds.map((who) => ({ who, payday: u.payday }))), true)];
  }
  return {
    title: `${task.form}, ${task.periodLabel}`,
    ...made,
    checks: made.checks.map((c) => ({ ok: c.ok, message: withNames(c.message, known) })),
    // Some calculation notes are written for programmers; those are not for this page.
    notes: made.notes.filter((n) => !/`|Cents\b|\b[a-z]+[A-Z]\w*/.test(n)).map((n) => withNames(n, known)),
  };
}

/** Do the wages agree across the federal, state and year-end forms? Each failed line says which figure differs. */
function tieOut(facts: FilingFacts): Check[] {
  const known = facts.names;
  const quarters = ([1, 2, 3, 4] as Quarter[]).filter((q) => facts.stubs.some((s) => s.payday.startsWith(`${facts.year}-`) && quarterOf(s.payday) === q));
  if (quarters.length === 0) return [];
  return reconcileYear({
    year: facts.year,
    form941s: quarters.map((q) => f941(facts, q)),
    w3: w2(facts).w3,
    form940: f940(facts),
    coUnemploymentReports: quarters.map((q) => ui(facts, q)),
    famliReports: quarters.map((q) => famli(facts, q)),
    coWithholdingAnnual: withholding(facts),
  }).checks.map((c) => ({ ok: c.ok, message: withNames(c.message, known) }));
}

async function factsFor({ gateway, actorId }: PayrollCaller, year: number) {
  const [inputs, ledger, employer, contractors, staff] = await Promise.all([gateway.filingInputs(actorId, year), gateway.ledgerRows(year), gateway.employer(), gateway.contractors(), gateway.staffNames()]);
  const { stubs, staffInfo, contractorPayments, unsentPay } = inputs;
  const names = new Map([...staff.map((s): [string, string] => [s.staffId, s.name]), ...contractors.map((c): [string, string] => [c.contractorId, c.name])]);
  return { facts: { year, stubs, staffInfo, contractorPayments, unsentPay, deposits: ledger.deposits, employer, contractors, names }, filings: ledger.filings };
}

export async function filingFigures(caller: PayrollCaller, year: number, taskId: string, today: string): Promise<FilingFiguresResponse> {
  const { facts, filings } = await factsFor(caller, year);
  // Earlier years only decide that there were paydays before; the return itself is this year's.
  const paydays = [...facts.stubs.map((s) => s.payday), ...facts.contractorPayments.map((c) => c.paidOn)];
  const task = explain("CANNOT_BUILD", () => filingTasks(year, { ...facts, paydays, filings, backupWithholding: facts.contractorPayments.some((c) => c.backupWithholdingCents > 0) }, today)).find((t) => t.taskId === taskId);
  if (!task) throw new Refusal(409, "NO_SUCH_RETURN", "This return is not on the list for that year. Refresh and try again.");
  return { kind: "FILING_FIGURES", year, taskId, ...explain("CANNOT_BUILD", () => sheetFor(task, facts)) };
}

export async function yearChecks(caller: PayrollCaller, year: number): Promise<YearChecksResponse> {
  const { facts } = await factsFor(caller, year);
  return { kind: "YEAR_CHECKS", year, checks: explain("CANNOT_BUILD", () => tieOut(facts)) };
}
