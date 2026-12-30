// Pay made outside the system: history from before go-live, or a
// hand-written check. It enters wages and taxes for year-to-date totals and
// filings, and never creates a payment.

import type { Cents, Deduction, EarningLine, EmployerTaxSettings, IsoDate, PayResult, Paystub, SupplementalWithholding, TaxCode, TaxLine } from "../contract.ts";
import { EMPLOYEE_TAX_CODES, EMPLOYER_TAX_CODES } from "../contract.ts";
import { calculatePay } from "../tax/index.ts";
import type { CalculateOptions } from "../tax/index.ts";
import type { RunPlan, StaffForRun } from "./types.ts";
import { emptyPlan, finish, isDate, isWholeCents, money, problem, sum } from "./util.ts";

// The contract's lists, so a new tax (itemised Colorado unemployment, Denver) is accepted on the right side.
const EMPLOYEE_CODES: readonly TaxCode[] = EMPLOYEE_TAX_CODES;
const EMPLOYER_CODES: readonly TaxCode[] = EMPLOYER_TAX_CODES;

export interface ExternalPayInput {
  reason: "BEFORE_GO_LIVE" | "HAND_WRITTEN_CHECK";
  person: StaffForRun;
  payday: IsoDate;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  earnings: EarningLine[];
  deductions: Deduction[];
  reimbursementCents: Cents;
  /** What was actually taken from the person, by tax. A tax left out counts as zero. */
  employeeTaxesWithheld: { code: TaxCode; cents: Cents }[];
  /** Employer taxes as recorded at the time. Leave out to use the amounts the engine figures. */
  employerTaxes?: { code: TaxCode; cents: Cents }[];
  /** What the person was actually handed. Must match the lines above. */
  netPaidCents: Cents;
  employer: EmployerTaxSettings;
  /** The bonus method the pay would have needed. Leave out when there was no bonus or commission on it. */
  supplemental?: SupplementalWithholding | null;
  /** The run-time reading of the Colorado brackets. Normally left out. */
  options?: CalculateOptions;
  recordId: string;
  runId: string;
  /** True when the taxes on this pay were already deposited outside the system. */
  taxesAlreadyDeposited: boolean;
  /** The first payday run in this system. Needed for BEFORE_GO_LIVE. */
  goLiveDate?: IsoDate | null;
  /** A check number or other reference, for HAND_WRITTEN_CHECK. */
  reference?: string | null;
}

export interface ExternalPayPlan extends RunPlan {
  /** The record to store. Null while blocked. */
  record: Paystub | null;
  /** Always false: this kind never sends money. */
  createsPayment: false;
  /** Tax amounts that differ from what the engine figures: entered minus figured. */
  differences: { code: TaxCode; enteredCents: Cents; figuredCents: Cents }[];
}

export function planExternalPay(input: ExternalPayInput): ExternalPayPlan {
  const p = input.person;
  const plan: ExternalPayPlan = {
    ...emptyPlan("EXTERNAL_PAY", `Pay recorded for ${p.label}, paid ${input.payday}`, {
      payrollTaxes: true,
      fitMethod: "REGULAR",
      benefits: true,
      otherDeductions: true,
      summary: "The amounts are recorded exactly as they were paid. Nothing is sent to the bank.",
    }),
    record: null,
    createsPayment: false,
    differences: [],
  };
  plan.payday = input.payday;
  plan.periodStart = input.periodStart;
  plan.periodEnd = input.periodEnd;
  plan.steps = [
    "Enter the pay exactly as it appears on the old pay stub or check.",
    "Enter each tax that was taken out.",
    "Check that the take-home amount matches.",
    "Save. It counts toward year-to-date totals and tax forms. No money moves.",
  ];
  plan.questions = [
    { id: "reason", ask: "Why is this pay being recorded?", choices: [{ value: "BEFORE_GO_LIVE", label: "It was paid before we started using this system" }, { value: "HAND_WRITTEN_CHECK", label: "It was paid by a hand-written check" }], defaultValue: null, help: "Either way, no payment is created." },
    { id: "taxesAlreadyDeposited", ask: "Were the taxes on this pay already sent in?", choices: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], defaultValue: input.reason === "BEFORE_GO_LIVE" ? "yes" : "no", help: "If not, they are added to what the clinic owes." },
  ];
  const who = p.staffId;
  if (![input.payday, input.periodStart, input.periodEnd].every(isDate)) {
    plan.blocks.push(problem("BAD_DATES", "A date is missing or not valid.", "Check the payday and pay period.", who));
    return finish(plan);
  }
  if (!input.recordId || !input.runId) plan.blocks.push(problem("NO_ID", "This record has no id.", null, who));
  if (input.reason === "BEFORE_GO_LIVE") {
    if (!input.goLiveDate || !isDate(input.goLiveDate)) {
      plan.blocks.push(problem("NO_GO_LIVE_DATE", "The date of the first pay run in this system is needed.", "Set the go-live date in payroll settings.", who));
    } else if (input.payday >= input.goLiveDate) {
      plan.blocks.push(problem("NOT_BEFORE_GO_LIVE", "That payday is on or after the first pay run in this system.", "Record it as a hand-written check instead.", who));
    }
  } else if (!(input.reference ?? "").trim()) {
    plan.blocks.push(problem("NO_REFERENCE", "A hand-written check needs its check number.", "Enter the check number.", who));
  }
  const amounts = [...input.employeeTaxesWithheld, ...(input.employerTaxes ?? [])];
  if (amounts.some((t) => !isWholeCents(t.cents) || t.cents < 0) || !isWholeCents(input.netPaidCents) || input.netPaidCents < 0) {
    plan.blocks.push(problem("BAD_AMOUNT", "An amount is not valid.", "Enter the amounts again.", who));
  }
  if (input.employeeTaxesWithheld.some((t) => !EMPLOYEE_CODES.includes(t.code)) || (input.employerTaxes ?? []).some((t) => !EMPLOYER_CODES.includes(t.code))) {
    plan.blocks.push(problem("WRONG_TAX", "A tax was entered on the wrong side (employee or employer).", "Check which taxes were taken from the person and which the clinic paid.", who));
  }
  if (plan.blocks.length > 0) return finish(plan);

  // The engine supplies the taxable wages for each line and a figure to compare with.
  let figured: PayResult;
  try {
    figured = calculatePay({
      staffId: p.staffId,
      payday: input.payday,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      earnings: input.earnings,
      // This pay already happened elsewhere: the amount taken is a fact to record, not one to limit.
      deductions: input.deductions.map((d) => (d.kind === "GARNISHMENT" ? { ...d, maxDisposableBasisPoints: null, noPercentageLimit: true } : d)),
      reimbursementCents: input.reimbursementCents,
      yearToDate: p.yearToDate,
      profile: p.profile,
      employer: input.employer,
      supplemental: input.supplemental ?? null,
      denverOpt: p.denverOpt ?? null,
    }, input.options ?? {});
  } catch (e) {
    plan.blocks.push(problem("CANNOT_FIGURE", `This pay could not be checked. ${(e as Error).message}`, "Fix the entry, or send it to the CPA.", who));
    return finish(plan);
  }
  const entered = (list: { code: TaxCode; cents: Cents }[] | undefined, code: TaxCode): Cents | null => {
    if (!list) return null;
    return sum(list.filter((t) => t.code === code).map((t) => t.cents));
  };
  const rebuild = (lines: TaxLine[], list: { code: TaxCode; cents: Cents }[] | undefined): TaxLine[] =>
    lines.map((l) => {
      const cents = entered(list, l.code);
      if (cents === null) return { ...l };
      if (cents !== l.cents) plan.differences.push({ code: l.code, enteredCents: cents, figuredCents: l.cents });
      return { code: l.code, taxableWagesCents: l.taxableWagesCents, cents };
    });
  const employeeTaxes = rebuild(figured.employeeTaxes, input.employeeTaxesWithheld);
  const employerTaxes = rebuild(figured.employerTaxes, input.employerTaxes);
  const net = figured.grossCents - sum(employeeTaxes.map((l) => l.cents)) - sum(input.deductions.map((d) => d.cents)) + input.reimbursementCents;
  if (net !== input.netPaidCents) {
    plan.blocks.push(problem(
      "DOES_NOT_ADD_UP",
      `The lines add up to take-home pay of ${money(net)}, but ${money(input.netPaidCents)} was entered as paid.`,
      "Check each amount against the pay stub or check.",
      who,
    ));
    return finish(plan);
  }
  for (const d of plan.differences) {
    plan.warnings.push(problem(
      "DIFFERS_FROM_FIGURED",
      `${d.code}: ${money(d.enteredCents)} was entered, and the system figures ${money(d.figuredCents)}.`,
      "Recorded as entered. If the entry is right, tell the CPA so any shortfall is made up.",
      who,
    ));
  }

  plan.record = {
    staffId: p.staffId,
    payday: input.payday,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    earnings: input.earnings.map((e) => ({ ...e })),
    grossCents: figured.grossCents,
    deductions: input.deductions.map((d) => ({ ...d, lowers: [...d.lowers] })),
    employeeTaxes,
    employerTaxes,
    reimbursementCents: input.reimbursementCents,
    netCents: net,
    tablesVersion: figured.tablesVersion,
    warnings: [input.reason === "BEFORE_GO_LIVE" ? "Recorded from before go-live. No payment was created." : `Paid by hand-written check ${input.reference}. No payment was created.`],
    stubId: input.recordId,
    runId: input.runId,
  };
  plan.afterwards = [
    { kind: "RECORD_ONLY", what: "No payment is created. This pay counts toward year-to-date totals, the quarter's returns and the Form W-2.", dueBy: null, forms: ["Form 941", "Form W-2"], source: null },
    input.taxesAlreadyDeposited
      ? { kind: "RECORD_ONLY", what: "The taxes were already sent in, so mark them as paid; nothing is added to what the clinic owes.", dueBy: null, forms: [], source: null }
      : { kind: "TAX_DEPOSIT", what: "The taxes on this pay have not been sent in. They are added to what the clinic owes as of this payday; check whether a deposit is already late.", dueBy: null, forms: [], source: null },
    input.reason === "HAND_WRITTEN_CHECK"
      ? { kind: "JOURNAL_ENTRY", what: `Post the pay to the books and match it to check ${input.reference} on the bank statement.`, dueBy: null, forms: [], source: null }
      : { kind: "CPA_REVIEW", what: "Ask the CPA whether this history is already in the books before posting anything, so it is not counted twice.", dueBy: null, forms: [], source: null },
  ];
  return finish(plan);
}
