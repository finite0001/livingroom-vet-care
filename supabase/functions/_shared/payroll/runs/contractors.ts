// Paying contractors. No payroll taxes are withheld from a contractor.
// US contractors need a Form W-9; backup withholding applies when the IRS
// rules call for it (once the year's pay reaches the yearly amount, or from the
// first dollar if last year was reported). Non-US contractors need a Form W-8 and a confirmation
// that all the work was done outside the United States; anything else goes
// to the CPA. Sources are in rules.ts.

import type { BankAccountRef, Cents, InternationalTransfer, IsoDate } from "../contract.ts";
import type { ContractorPaymentInput } from "../payments/batch.ts";
import type { BankCalendar } from "../payments/calendar.ts";
import { addDays } from "../schedule/dates.ts";
import { mulDivRound } from "../tax/index.ts";
import { runRulesFor } from "./rules.ts";
import type { PaymentSpeed, RunPlan } from "./types.ts";
import { emptyPlan, finish, isDate, isWholeCents, money, paydayProblems, problem, sum, yearNotReady } from "./util.ts";

export type ContractorLine =
  | { kind: "HOURLY"; hours: number; rateCents: Cents; memo?: string }
  | { kind: "FLAT"; cents: Cents; memo?: string }
  | { kind: "BONUS"; cents: Cents; memo?: string }
  /** `receiptsOnFile`: the contractor accounted for the expense with receipts. */
  | { kind: "REIMBURSEMENT"; cents: Cents; receiptsOnFile: boolean; memo?: string };

/**
 * Where the contractor's taxpayer number stands.
 * OK: a signed W-9 with a number, and no IRS notice.
 * MISSING: no number given. IRS_SAYS_WRONG: the IRS told the clinic the
 * number is wrong. IRS_SAYS_WITHHOLD: the IRS told the clinic to withhold.
 */
export type TinStatus = "OK" | "MISSING" | "IRS_SAYS_WRONG" | "IRS_SAYS_WITHHOLD";

/** A payment in another approved run that has not been sent yet. */
export interface PendingContractorPayment {
  payday: IsoDate;
  reportableCents: Cents;
}

export interface UsContractor {
  contractorId: string;
  label: string;
  w9OnFile: boolean;
  tinStatus: TinStatus;
  /** True when the W-9 says C corporation or S corporation. */
  isCorporation: boolean;
  /** True when the taxpayer number given is a Social Security number. */
  gaveSocialSecurityNumber: boolean;
  /** Reportable pay sent to this contractor so far in the payday's calendar year, before this payment. */
  paidYearToDateCents: Cents;
  /**
   * Payments in other approved runs that are not sent yet and not canceled. Never one already in
   * `paidYearToDateCents`, and never one by card or payment app. Those in the payday's year, on or before
   * the payday, come before this payment and count toward the yearly amount.
   */
  pendingPayments?: PendingContractorPayment[];
  /**
   * True when, for last calendar year, the clinic had to give this contractor a Form 1099 or had to
   * hold back backup withholding. Then backup withholding starts with this year's first dollar.
   * Leave it out, or null, when not known: a payment where it matters is stopped until someone says.
   */
  reportedOrWithheldLastYear?: boolean | null;
  /** First day they did paid work for the clinic. Null if not known. */
  firstWorkDate: IsoDate | null;
  /** True when they were already reported to the Colorado new-hire directory. */
  newHireReported: boolean;
}

export interface PaymentDestination {
  method: "ACH" | "CHECK";
  /** The stored account for ACH. Null for a check. Never an account number. */
  account: BankAccountRef | null;
}

export interface UsContractorPayInput {
  contractor: UsContractor;
  lines: ContractorLine[];
  /** The caller's id for this payment (for example the approved bill id). */
  paymentId: string;
  destination: PaymentDestination;
  today: IsoDate;
  payday?: IsoDate | null;
  paymentSpeed: PaymentSpeed;
  bankCalendar: BankCalendar;
  /** With no W-9 the payment is blocked unless this is true; then backup withholding is taken. */
  payWithoutW9?: boolean;
}

export interface ContractorYearToDate {
  beforeCents: Cents;
  afterCents: Cents;
  thresholdCents: Cents;
  /** True when this payment takes the year's total to the threshold or past it. */
  crossesThreshold: boolean;
  /** True when the year's total is at or past the threshold after this payment. */
  form1099Expected: boolean;
}

export interface UsContractorPlan extends RunPlan {
  /** Everything billed on this payment. */
  grossCents: Cents;
  /** The part that counts toward Form 1099-NEC. */
  reportableCents: Cents;
  backupWithholdingCents: Cents;
  netCents: Cents;
  yearToDate: ContractorYearToDate | null;
  /** Ready for the payments module. Null while blocked. */
  payment: ContractorPaymentInput | null;
}

export interface WithholdingFacts {
  /** No W-9, or something wrong with the taxpayer number. */
  subject: boolean;
  /** The year's reportable pay that comes before this payment: sent, and approved but not sent yet. */
  beforeCents: Cents;
  reportableCents: Cents;
  reportedOrWithheldLastYear?: boolean | null;
}
/** LATER: subject to it, but the year's pay has not reached the yearly amount. */
export interface Withholding {
  status: "NONE" | "LATER" | "HELD" | "LAST_YEAR_UNKNOWN";
  cents: Cents;
}

/**
 * Backup withholding on one payment. The planner and the server both use this.
 * 26 CFR 31.3406(b)(3)-1(b)(3): a payment is subject to backup withholding only if it and the earlier
 * payments of the year reach the yearly amount. The amount subject to withholding is "the entire amount
 * of the payment that causes the total" to reach it, and every later payment that year; nothing is taken
 * for the earlier ones. The yearly amount does not apply, so withholding starts at the first dollar, when
 * the clinic had to file an information return for this payee, or withhold, for the year before.
 * The regulation still prints $600. Public Law 119-21 raised it; IRS Publication 15 (2027), What's New,
 * gives $2,100 for 2027, the same amount as for Form 1099-NEC.
 */
export function backupWithholdingOn(payday: IsoDate, facts: WithholdingFacts): Withholding {
  const rules = runRulesFor(payday).contractors;
  if (!facts.subject || facts.reportableCents <= 0) return { status: "NONE", cents: 0 };
  if (facts.beforeCents + facts.reportableCents < rules.form1099NecThresholdCents) {
    if (typeof facts.reportedOrWithheldLastYear !== "boolean") return { status: "LAST_YEAR_UNKNOWN", cents: 0 };
    if (!facts.reportedOrWithheldLastYear) return { status: "LATER", cents: 0 };
  }
  // Nearest cent, half up, on the reportable part of this payment.
  return { status: "HELD", cents: mulDivRound(facts.reportableCents, rules.backupWithholdingRateBasisPoints, 10000) };
}

function lineCents(line: ContractorLine): Cents {
  if (line.kind !== "HOURLY") return line.cents;
  // Hours to the thousandth, times the rate, nearest cent, half up.
  return mulDivRound(Math.round(line.hours * 1000), line.rateCents, 1000);
}

function lineOk(line: ContractorLine): boolean {
  if (line.kind === "HOURLY") return Number.isFinite(line.hours) && line.hours > 0 && isWholeCents(line.rateCents) && line.rateCents > 0;
  return isWholeCents(line.cents) && line.cents > 0;
}

/**
 * The note on the payment and the check. Never an id: a random id can look like a Social Security number, and the
 * database refuses text that does. Notes the person typed are kept whole, so the database checks them.
 */
function usMemo(lines: ContractorLine[], withheld: boolean): string {
  const typed = lines.map((l) => l.memo?.trim()).filter(Boolean).join("; ");
  return `Contractor payment${withheld ? ", backup withholding taken out" : ""}${typed ? `: ${typed}` : ""}`;
}

export function planUsContractorPay(input: UsContractorPayInput): UsContractorPlan {
  const c = input.contractor;
  const plan: UsContractorPlan = {
    ...emptyPlan("US_CONTRACTOR", `Pay ${c.label}`, {
      payrollTaxes: false,
      fitMethod: "NONE",
      benefits: false,
      otherDeductions: false,
      summary: "Contractors are paid in full. No payroll taxes or deductions are taken.",
    }),
    grossCents: 0,
    reportableCents: 0,
    backupWithholdingCents: 0,
    netCents: 0,
    yearToDate: null,
    payment: null,
  };
  plan.steps = [
    "Pick the contractor.",
    "Enter hours or a flat amount, plus any bonus or expenses.",
    "Pick the payment date. The earliest possible day is filled in.",
    "Approve. The year's running total is kept for Form 1099-NEC.",
  ];
  plan.questions = [
    { id: "lines", ask: "What are you paying for?", choices: null, defaultValue: null, help: "Hours at a rate, a flat amount, a bonus, or expenses to pay back." },
    { id: "receiptsOnFile", ask: "Did they give receipts for the expenses?", choices: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], defaultValue: "yes", help: "Expenses backed by receipts do not count toward their Form 1099-NEC." },
    { id: "payday", ask: "When should they be paid?", choices: null, defaultValue: null, help: "The earliest day the money can arrive is filled in for you." },
  ];

  const when = paydayProblems(input.payday ?? null, input.today, input.paymentSpeed, input.bankCalendar);
  plan.blocks.push(...when.blocks);
  plan.payday = when.payday;
  if (plan.blocks.length > 0 || plan.payday === null) return finish(plan);
  const payday = plan.payday;
  const notReady = yearNotReady(payday);
  if (notReady) {
    plan.blocks.push(notReady);
    return finish(plan);
  }
  const rules = runRulesFor(payday).contractors;

  if (!input.paymentId) plan.blocks.push(problem("NO_ID", "This payment has no id.", null, c.contractorId));
  if (input.lines.length === 0 || !input.lines.every(lineOk)) {
    plan.blocks.push(problem("BAD_AMOUNT", "Each line needs an amount above zero.", "Check the hours, rates and amounts.", c.contractorId));
    return finish(plan);
  }
  if (input.destination.method === "ACH" && (!input.destination.account || !input.destination.account.accountId || !input.destination.account.fingerprint)) {
    plan.blocks.push(problem("NO_ACCOUNT", `${c.label} has no bank account on file.`, "Add their bank account, or pay by check.", c.contractorId));
  }

  // W-9 and backup withholding.
  let backup = false;
  if (!c.w9OnFile) {
    if (input.payWithoutW9 !== true) {
      plan.blocks.push(problem("NO_W9", `${c.label} has not given a Form W-9.`, "Get a signed W-9 before paying them.", c.contractorId));
    } else {
      backup = true;
    }
  } else if (c.tinStatus !== "OK") {
    backup = true;
  }
  if (plan.blocks.length > 0) return finish(plan);

  plan.grossCents = sum(input.lines.map(lineCents));
  plan.reportableCents = sum(input.lines.filter((l) => !(l.kind === "REIMBURSEMENT" && l.receiptsOnFile)).map(lineCents));
  const pending = c.pendingPayments ?? [];
  if (![c.paidYearToDateCents, ...pending.map((p) => p.reportableCents)].every((v) => isWholeCents(v) && v >= 0)) {
    plan.blocks.push(problem("BAD_AMOUNT", "The year-to-date total for this contractor is not valid.", null, c.contractorId));
    return finish(plan);
  }
  // One on the same payday was approved first, so it comes first.
  const waitingCents = sum(pending.filter((p) => p.payday <= payday && p.payday.slice(0, 4) === payday.slice(0, 4)).map((p) => p.reportableCents));
  const before = c.paidYearToDateCents + waitingCents;
  const after = before + plan.reportableCents;
  const threshold = rules.form1099NecThresholdCents;
  const held = backupWithholdingOn(payday, { subject: backup, beforeCents: before, reportableCents: plan.reportableCents, reportedOrWithheldLastYear: c.reportedOrWithheldLastYear });
  if (held.status === "LAST_YEAR_UNKNOWN") {
    const lastYear = Number(payday.slice(0, 4)) - 1;
    plan.questions.push({
      id: "reportedOrWithheldLastYear",
      ask: `Did ${c.label} need a Form 1099 for ${lastYear}, or was tax held back from their pay in ${lastYear}?`,
      choices: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }],
      defaultValue: null,
      help: `If yes, tax is held back from the first payment of the year. If no, it starts once the year's pay reaches ${money(threshold)}.`,
    });
    plan.blocks.push(problem("LAST_YEAR_UNKNOWN", `Say whether ${c.label} needed a Form 1099 for ${lastYear}, or had tax held back.`, "If you are not sure, ask the CPA. It decides whether tax is held back from this payment.", c.contractorId));
    return finish(plan);
  }
  if (held.status === "LATER") {
    plan.warnings.push(problem(
      "BACKUP_WITHHOLDING_LATER",
      `Nothing is held back from ${c.label} yet. Once the year's pay reaches ${money(threshold)}, ${rules.backupWithholdingRateBasisPoints / 100}% of that whole payment and each later one is held back.`,
      "Get a correct, signed W-9 before then.",
      c.contractorId,
    ));
  } else if (held.status === "HELD") {
    plan.backupWithholdingCents = held.cents;
    const why = !c.w9OnFile || c.tinStatus === "MISSING"
      ? "they have not given a taxpayer number"
      : c.tinStatus === "IRS_SAYS_WRONG"
        ? "the IRS said their taxpayer number is wrong"
        : "the IRS told the clinic to withhold";
    plan.applies = { ...plan.applies, fitMethod: "BACKUP", summary: `Backup withholding of ${rules.backupWithholdingRateBasisPoints / 100}% is taken because ${why}. Nothing else is taken.` };
    plan.warnings.push(problem(
      "BACKUP_WITHHOLDING",
      `${money(plan.backupWithholdingCents)} is being held back from ${c.label} and sent to the IRS, because ${why}.`,
      "It stops once they give a correct, signed W-9.",
      c.contractorId,
    ));
  }
  plan.netCents = plan.grossCents - plan.backupWithholdingCents;

  // Running total against the Form 1099-NEC threshold.
  plan.yearToDate = {
    beforeCents: before,
    afterCents: after,
    thresholdCents: threshold,
    crossesThreshold: before < threshold && after >= threshold,
    form1099Expected: after >= threshold,
  };
  const year = payday.slice(0, 4);
  if (plan.yearToDate.crossesThreshold) {
    plan.warnings.push(problem(
      "REACHED_1099_THRESHOLD",
      `With this payment${waitingCents > 0 ? " and those waiting to be sent" : ""} ${c.label} has been paid ${money(after)} in ${year}, which reaches the ${money(threshold)} mark for Form 1099-NEC.`,
      c.isCorporation ? "Their W-9 says corporation; most corporations do not get a 1099. The CPA will confirm." : "A Form 1099-NEC will be due after year end.",
      c.contractorId,
    ));
  }

  plan.payment = {
    paymentId: input.paymentId,
    contractorId: c.contractorId,
    displayName: c.label,
    paidOn: payday,
    grossCents: plan.grossCents,
    reportableCents: plan.reportableCents,
    backupWithholdingCents: plan.backupWithholdingCents,
    netCents: plan.netCents,
    method: input.destination.method,
    account: input.destination.method === "ACH" && input.destination.account ? { ...input.destination.account } : null,
    memo: usMemo(input.lines, plan.backupWithholdingCents > 0),
  };
  plan.afterwards = [
    { kind: "PAY_CONTRACTOR", what: `Send ${money(plan.netCents)} to ${c.label}.`, dueBy: payday, forms: [], source: null },
    { kind: "JOURNAL_ENTRY", what: "Record the payment in the books as a contractor expense, not as wages.", dueBy: null, forms: [], source: null },
  ];
  if (plan.backupWithholdingCents > 0) {
    plan.afterwards.push(
      { kind: "TAX_DEPOSIT", what: `Deposit the ${money(plan.backupWithholdingCents)} held back with the IRS. It is reported on ${rules.backupWithholdingReturn}, not on Form 941.`, dueBy: null, forms: [rules.backupWithholdingReturn], source: rules.backupSource.name },
      { kind: "FILING", what: `A Form 1099-NEC is required for ${c.label} whatever the year's total, because tax was held back.`, dueBy: null, forms: ["Form 1099-NEC", rules.backupWithholdingReturn], source: rules.backupSource.name },
      { kind: "CPA_REVIEW", what: "Tell the CPA backup withholding was taken, so the deposit and year-end forms are handled.", dueBy: null, forms: [], source: null },
    );
  } else if (plan.yearToDate.form1099Expected) {
    plan.afterwards.push({ kind: "FILING", what: `${c.label} is at or over the Form 1099-NEC amount for ${year}.${c.isCorporation ? " They are a corporation, so the CPA will confirm whether one is needed." : ""}`, dueBy: null, forms: ["Form 1099-NEC"], source: rules.thresholdSource.name });
  }
  if (!c.newHireReported && c.gaveSocialSecurityNumber) {
    plan.afterwards.push({
      kind: "NEW_HIRE_REPORT",
      what: `Report ${c.label} to the Colorado State Directory of New Hires. Colorado asks for contractors who give a Social Security number to be reported, within ${rules.coloradoNewHireDays} days of their first work.`,
      dueBy: c.firstWorkDate && isDate(c.firstWorkDate) ? addDays(c.firstWorkDate, rules.coloradoNewHireDays) : null,
      forms: ["Colorado new-hire report"],
      source: rules.coloradoNewHireSource.name,
    });
  }
  return finish(plan);
}

// --- Non-US contractors ------------------------------------------------------

export interface NonUsContractorPayInput {
  contractor: {
    contractorId: string;
    label: string;
    /** Which Form W-8 is on file: W-8BEN for a person, W-8BEN-E for a company. Null if none. */
    w8OnFile: "W-8BEN" | "W-8BEN-E" | null;
  };
  /** "Was all of this work done outside the United States?" */
  allWorkDoneOutsideUs: "YES" | "NO" | "UNSURE";
  /** The amount in the smallest unit of `currency` (cents for USD). */
  amountMinorUnits: number;
  /** Three-letter currency code, for example "USD" or "CAD". */
  currency: string;
  /** Who pays the transfer fee. */
  feePayer: "CLINIC" | "CONTRACTOR" | "SHARED";
  /** The international transfer service the clinic set up. Null when none is set up. */
  transferService: string | null;
  paymentId: string;
  today: IsoDate;
  /** The day to send it. Defaults to today. */
  sendOn?: IsoDate | null;
}

/**
 * An instruction for a person to send through the clinic's transfer service.
 * Never a domestic direct deposit file. This is the contract's record; pass it to the
 * payment batch as `internationalTransfers`.
 */
export type InternationalTransferInstruction = InternationalTransfer;

export interface NonUsContractorPlan extends RunPlan {
  transfer: InternationalTransferInstruction | null;
}

export function planNonUsContractorPay(input: NonUsContractorPayInput): NonUsContractorPlan {
  const c = input.contractor;
  const plan: NonUsContractorPlan = {
    ...emptyPlan("NON_US_CONTRACTOR", `Pay ${c.label} (outside the US)`, {
      payrollTaxes: false,
      fitMethod: "NONE",
      benefits: false,
      otherDeductions: false,
      summary: "Nothing is withheld, because all the work was done outside the United States. No Form 1099 is filed.",
    }),
    transfer: null,
  };
  plan.steps = [
    "Pick the contractor.",
    "Confirm that all of this work was done outside the United States.",
    "Enter the amount, the currency and who pays the transfer fee.",
    "Approve, then send it through the clinic's international transfer service.",
  ];
  plan.questions = [
    { id: "allWorkDoneOutsideUs", ask: "Was all of this work done outside the United States?", choices: [{ value: "YES", label: "Yes, all of it" }, { value: "NO", label: "No, some was done in the US" }, { value: "UNSURE", label: "Not sure" }], defaultValue: null, help: "Where the work was done decides whether US tax must be held back." },
    { id: "amount", ask: "How much, and in which currency?", choices: null, defaultValue: null, help: "Enter the amount the contractor billed." },
    { id: "feePayer", ask: "Who pays the transfer fee?", choices: [{ value: "CLINIC", label: "The clinic" }, { value: "CONTRACTOR", label: "The contractor" }, { value: "SHARED", label: "Split" }], defaultValue: "CLINIC", help: "If the contractor pays, they receive a little less than the amount sent." },
  ];
  const sendOn = input.sendOn ?? input.today;
  if (!isDate(sendOn) || sendOn < input.today) {
    plan.blocks.push(problem("BAD_DATE", "The send date is missing or in the past.", "Pick today or a later day.", c.contractorId));
    return finish(plan);
  }
  plan.payday = sendOn;
  const notReady = yearNotReady(sendOn);
  if (notReady) {
    plan.blocks.push(notReady);
    return finish(plan);
  }
  const rules = runRulesFor(sendOn).foreignContractors;

  if (c.w8OnFile === null) {
    plan.blocks.push(problem("NO_W8", `${c.label} has not given a Form W-8BEN (or W-8BEN-E for a company).`, "Get the signed form before paying them.", c.contractorId));
  }
  if (input.allWorkDoneOutsideUs !== "YES") {
    plan.blocks.push(problem(
      "US_SOURCE_PAY",
      `Pay to a foreign person for work done in the United States is US-source income. It may need ${rules.usSourceWithholdingBasisPoints / 100}% tax held back and a ${rules.forms.join(" and ")}.`,
      "Do not pay this here. Send it to the CPA.",
      c.contractorId,
    ));
  }
  if (!Number.isSafeInteger(input.amountMinorUnits) || input.amountMinorUnits <= 0) {
    plan.blocks.push(problem("BAD_AMOUNT", "The amount must be more than zero.", "Enter the amount again.", c.contractorId));
  }
  if (!/^[A-Z]{3}$/.test(input.currency ?? "")) {
    plan.blocks.push(problem("BAD_CURRENCY", "The currency must be a three-letter code such as USD.", "Pick the currency.", c.contractorId));
  }
  if (!input.transferService) {
    plan.blocks.push(problem("NO_TRANSFER_SERVICE", "No international transfer service is set up. A domestic direct deposit file cannot pay someone abroad.", "Set up the transfer service in payment settings.", c.contractorId));
  }
  if (!input.paymentId) plan.blocks.push(problem("NO_ID", "This payment has no id.", null, c.contractorId));
  if (plan.blocks.length > 0) return finish(plan);

  plan.transfer = {
    paymentId: input.paymentId,
    contractorId: c.contractorId,
    payeeName: c.label,
    amountMinorUnits: input.amountMinorUnits,
    currency: input.currency,
    feePayer: input.feePayer,
    service: input.transferService!,
    sendOn,
    memo: "Contractor payment, work done outside the US",
  };
  plan.afterwards = [
    { kind: "INTERNATIONAL_TRANSFER", what: `Send the payment to ${c.label} through ${input.transferService} and save the confirmation.`, dueBy: sendOn, forms: [], source: null },
    { kind: "RECORD_ONLY", what: `Keep the ${c.w8OnFile} and the "all work done outside the United States" answer with this payment. No Form 1099 is filed for it.`, dueBy: null, forms: [c.w8OnFile!], source: rules.sourceRule.name },
    { kind: "JOURNAL_ENTRY", what: "Record the payment and any transfer fee in the books as contractor expense.", dueBy: null, forms: [], source: null },
  ];
  return finish(plan);
}
