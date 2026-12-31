// The only place payroll server code talks to the database. Each method wraps
// one RPC and checks what comes back against contract.ts. When the database
// changes shape, change it here.
//
// Two connections: `service` (service role, for RPCs that take the actor as an
// argument and check that person's access themselves) and `caller` (the signed-in
// person's own token, for RPCs that read auth.uid()).

import type {
  ContractorPayment,
  Agency, BankAccountRef, CoSuiRate, ContractorPaymentMethod, Deduction, DenverOptInput, Dr0004, EarningLine, EmployeeTaxProfile,
  EmployerTaxSettings, InternationalTransfer, Liability, Paystub, PriorRegularPay, StaffPayrollInfo, TaxAmount, TaxCode,
  TaxDeposit, TaxLine, W4Current, W4Legacy, YearToDate,
} from "../contract.ts";
import { AGENCIES, EARNING_KINDS, EMPLOYEE_TAX_CODES, EMPLOYER_TAX_CODES, TAX_CODES } from "../contract.ts";
import type { AccountMapping, LedgerAccount } from "../accounting/index.ts";
import type {
  AgencyAchConfig, AgencySiteConfig, NachaOriginator, PayeeHistory, PaymentItem, PaymentStatus, ReissueInput, RiskReview, SplitRule,
  StaffCorrectionInput, StaffPayee, TaxDepositInput,
} from "../payments/index.ts";
import type { ClinicYearFacts, LawFinding, LawReview, YearSignoff } from "../lawwatch/readiness.ts";
import type { FiledReturns, RunKind } from "../runs/index.ts";
import { quarterKey } from "../runs/index.ts";
import type { ContractorTotals, StoredContractorPayment } from "./contractors.ts";
import type { SensitiveField } from "./crypto.ts";
import { SENSITIVE_FIELDS } from "./crypto.ts";
import type { Check, Row } from "./shape.ts";
import {
  amount, anyText, cents, count, day, digest, flag, instant, last4, list, maybe, oneOf, orNull, personName, row, shape, ShapeError, text, uuid,
} from "./shape.ts";

export interface RpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/** The database said no. `message` is safe to show. */
export class DbRefusal extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DbRefusal";
    this.status = status;
    this.code = code;
  }
}

/** The database's hints that a screen acts on, and the code each one becomes. Any other hint is dropped. */
const HINTS: Record<string, string> = {
  TWO_STEP_REQUIRED: "TWO_STEP_NEEDED", PAY_OUT_OF_ORDER: "PAY_OUT_OF_ORDER", TAX_YEAR_NOT_SIGNED: "TAX_YEAR_NOT_READY", AUDIT_ANCHOR_MISMATCH: "AUDIT_LOG_CHANGED",
  FILE_NOT_CURRENT: "FILE_NOT_CURRENT", FILE_HANDED_OUT: "FILE_HANDED_OUT", REVIEWS_MISSING: "NOT_READY_TO_SIGN", NOT_INDEPENDENT: "NOT_INDEPENDENT",
};
export const TWO_STEP_MESSAGE = "Payroll needs two-step sign-in. Turn it on for your account, then sign in again.";

function refusal(error: unknown): DbRefusal {
  const e = (error ?? {}) as { code?: unknown; message?: unknown; hint?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  const hint = typeof e.hint === "string" && Object.hasOwn(HINTS, e.hint) ? HINTS[e.hint] : null;
  if (hint === "TWO_STEP_NEEDED") return new DbRefusal(403, hint, TWO_STEP_MESSAGE);
  if (code === "42501") {
    // Our own sentences say who can do it. The database's built-in ones name its functions and tables.
    const own = typeof e.message === "string" && e.message.length <= 300 && !/permission|policy|privilege|must be owner|relation|function/i.test(e.message);
    return new DbRefusal(403, "NOT_ALLOWED", own ? `${(e.message as string).replace(/\.$/, "")}.` : "You do not have access to do this.");
  }
  if (code === "PGRST202") return new DbRefusal(503, "NOT_SET_UP", "This part of payroll is not set up yet.");
  if (code === "PT409" || code === "23514") {
    // Our own raised messages are plain sentences. The database's built-in ones can repeat the row, so they are replaced.
    const own = typeof e.message === "string" && e.message.length <= 300 && !/violates|constraint|failing row|relation|column/i.test(e.message);
    return new DbRefusal(code === "PT409" ? 409 : 400, hint ?? (code === "PT409" ? "CONFLICT" : "REFUSED"), own ? (e.message as string) : "The database did not accept this. Refresh and try again.");
  }
  return new DbRefusal(503, "DATABASE_UNAVAILABLE", "Payroll is not available right now. Try again in a few minutes.");
}

// ---------- Contract shapes ----------

const taxCode = oneOf<TaxCode>(TAX_CODES);
const agency = oneOf<Agency>(AGENCIES);
const earning = shape<EarningLine>({ kind: oneOf(EARNING_KINDS), hours: orNull(amount), cents, rateCents: maybe(count) });
const deductionWith = (money: Check<number>) => shape<Deduction>({
  kind: oneOf(["RETIREMENT_PRETAX", "HEALTH_PRETAX", "GARNISHMENT", "OTHER_POSTTAX"] as const),
  label: text, cents: money, lowers: list(taxCode), payeeRef: maybe(text), maxDisposableBasisPoints: maybe(count), noPercentageLimit: maybe(flag),
});
const deduction = deductionWith(count);
const taxAmount = shape<TaxAmount>({ code: taxCode, cents });
const taxLine = (codes: readonly TaxCode[], money: Check<number> = cents) => shape<TaxLine>({ code: oneOf(codes), taxableWagesCents: money, cents: money });
const paystubWith = (money: Check<number>) => shape<Paystub>({
  stubId: uuid, runId: uuid, staffId: uuid, payday: day, periodStart: day, periodEnd: day, earnings: list(earning), grossCents: money,
  deductions: list(deductionWith(money)), employeeTaxes: list(taxLine(EMPLOYEE_TAX_CODES, money)), employerTaxes: list(taxLine(EMPLOYER_TAX_CODES, money)),
  reimbursementCents: money, netCents: money, tablesVersion: text, warnings: list(anyText),
});
// As workforce.valid_paystub (180900): no amount is below zero, except an earnings line that takes back pay. A reversal is
// an ordinary paystub with every sign turned, so on it no amount is above zero.
const paystub = paystubWith(count);
const reversal = paystubWith((v, p) => {
  if (cents(v, p) > 0) throw new ShapeError(p);
  return v as number;
});
const paystubAs = (role: unknown): Check<Paystub> => (role === "REVERSAL" ? reversal : paystub);
/** For the lists that do not say which paystubs are reversals. All of one paystub's amounts still go one way. */
const eitherPaystub: Check<Paystub> = (v, p) => {
  const s = row(v, p);
  return [s.grossCents, s.netCents, s.reimbursementCents].some((x) => typeof x === "number" && x < 0) ? reversal(v, p) : paystub(v, p);
};
const liability = shape<Liability>({ runId: uuid, payday: day, agency, returnPeriodEnd: day, lines: list(taxAmount), cents });
const taxCents: Check<Partial<Record<TaxCode, number>>> = (v, p) => {
  const out: Partial<Record<TaxCode, number>> = {};
  for (const [code, value] of Object.entries(row(v ?? {}, p))) out[taxCode(code, `${p}.code`)] = cents(value, `${p}.${code}`);
  return out;
};
const yearToDate = shape<YearToDate>({
  grossCents: cents, socialSecurityWagesCents: cents, medicareWagesCents: cents, futaWagesCents: cents, coSuiWagesCents: cents, coFamliWagesCents: cents,
  supplementalWagesCents: orNull(cents), taxCents, // not known stays not known; the tax engine says so on the paystub
});
const staffInfo = shape<StaffPayrollInfo>({
  staffId: uuid, staffGroup: text, workersCompClass: orNull(text), retirementPlanType: orNull(oneOf(["401K", "403B", "SIMPLE_IRA"] as const)),
});
const accountRef = shape<BankAccountRef>({ accountId: text, last4, fingerprint: text });

/** Setup a person fills in. What is missing is listed by name instead of failing, so the refusal can say exactly what to enter. */
export interface Setup<T> {
  value: T | null;
  missing: string[];
}

function setup<T extends object>(v: unknown, path: string, fields: { [K in keyof T]-?: { check: Check<T[K]>; label: string } }): Setup<T> {
  const labels = Object.values(fields) as { label: string }[];
  if (v === null || v === undefined) return { value: null, missing: labels.map((f) => f.label) };
  const r = row(v, path);
  const out: Row = {};
  const missing: string[] = [];
  for (const key of Object.keys(fields) as (keyof T & string)[]) {
    try {
      out[key] = fields[key].check(r[key], `${path}.${key}`);
    } catch (error) {
      if (!(error instanceof ShapeError)) throw error;
      missing.push(fields[key].label);
    }
  }
  return { value: missing.length === 0 ? (out as T) : null, missing };
}

const suiRate = shape<CoSuiRate>({ ratePerMillion: count, effectiveFrom: day, effectiveTo: maybe(day) });
const employerSetup = (v: unknown): Setup<EmployerTaxSettings> =>
  setup<EmployerTaxSettings>(v, "employer", {
    payPeriodsPerYear: { check: count, label: "how many paydays a year" },
    coSuiRates: { check: shape({ base: suiRate, support: suiRate, solvency: suiRate }), label: "the three Colorado unemployment rates from the rate notice" },
    famliEmployerSharePaid: { check: flag, label: "whether the clinic pays the employer FAMLI share" },
    federalDepositSchedule: { check: oneOf(["MONTHLY", "SEMIWEEKLY"] as const), label: "the federal tax deposit schedule" },
    coloradoWithholdingFrequency: { check: oneOf(["QUARTERLY", "MONTHLY", "WEEKLY"] as const), label: "how often Colorado withholding is paid" },
    denverOptEnabled: { check: flag, label: "whether Denver occupational tax applies" },
  });

const w4: Check<W4Current | W4Legacy> = (v, p) =>
  row(v, p).version === "2019_OR_EARLIER"
    ? shape<W4Legacy>({ version: oneOf(["2019_OR_EARLIER"] as const), maritalStatus: oneOf(["SINGLE", "MARRIED"] as const), allowances: count, extraCents: count, exempt: flag, signedOn: day })(v, p)
    : shape<W4Current>({
      version: oneOf(["2020_OR_LATER"] as const), filingStatus: oneOf(["SINGLE_OR_MFS", "MARRIED_JOINT", "HEAD_OF_HOUSEHOLD"] as const), step2Checkbox: flag,
      step3CreditsCents: count, step4aOtherIncomeCents: count, step4bDeductionsCents: count, step4cExtraCents: count, exempt: flag, signedOn: day,
    })(v, p);
const dr0004 = shape<Dr0004>({ formYear: count, annualAllowanceCents: orNull(count), line2Blank: flag, taxCreditAllowanceCents: count, extraCents: count });
const profileSetup = (v: unknown): Setup<EmployeeTaxProfile> =>
  setup<EmployeeTaxProfile>(v, "profile", {
    staffId: { check: uuid, label: "a tax form record" },
    w4: { check: w4, label: "a complete, signed Form W-4" },
    dr0004: { check: orNull(dr0004), label: "a complete Colorado Form DR 0004 (or none)" },
    exemptFrom: { check: list(taxCode), label: "tax exemptions (none for most people)" },
  });

// ---------- Results ----------

export interface CallerAccess {
  staffId: string;
  payManager: boolean;
}

export interface SensitiveWrite extends EncryptedColumns {
  /** EIN: a contractor's employer number, given instead of a Social Security number. */
  field: "SSN" | "EIN";
  id: string;
  actorId: string;
  staffId: string;
}
/** Both numbers of one account, saved together. */
export interface BankAccountWrite {
  id: string;
  actorId: string;
  staffId: string;
  accountType: "CHECKING" | "SAVINGS";
  holder: "CONSUMER" | "BUSINESS";
  fingerprint: string;
  routing: EncryptedColumns;
  account: EncryptedColumns;
}
export interface EncryptedColumns {
  ciphertext: string;
  nonce: string;
  keyId: string;
  last4: string;
}
export interface SensitiveValue extends EncryptedColumns {
  id: string;
  staffId: string;
  field: SensitiveField;
  /** Ties a routing and an account number together when a person has more than one account. */
  accountId: string | null;
}

export interface RunLine {
  staff_id: string;
  name: string;
  week_start: string;
  week_from: string;
  week_until: string;
  employment_type: string | null;
  basis: string | null;
  amount_cents: number | null;
  regular_hours: number;
  overtime_hours: number;
  rest_premium_hours: number;
  salary_days: number;
}
export interface RunRow {
  staff_id: string;
  name: string;
  employment_type: string | null;
  basis: string | null;
  rate_cents: number | null;
  regular_hours: number;
  overtime_hours: number;
  sick_hours: number;
  pto_hours: number;
  holiday_hours: number;
  bonus_cents: number;
  adjustment_cents: number;
  reimbursement_cents: number;
}
export interface RunContent {
  payday: string | null;
  period: { starts_on: string; ends_on: string };
  lines: RunLine[];
  rows: RunRow[];
  /** Bonuses, already summed into the rows. `discretionary` false: promised in advance. Null: nobody has said. */
  bonuses: { staff_id: string; amount_cents: number; discretionary: boolean | null }[];
  adjustments: { staff_id: string; kind: string }[];
  /** An off-cycle run that makes up for a mistake: the paychecks that were short. */
  corrects_stub_ids: string[];
  estimated_gross_cents: number | null;
}
const runLine = shape<RunLine>({
  staff_id: uuid, name: personName, week_start: day, week_from: day, week_until: day, employment_type: orNull(text), basis: orNull(text), amount_cents: orNull(count),
  regular_hours: amount, overtime_hours: amount, rest_premium_hours: amount, salary_days: count,
});
const runRow = shape<RunRow>({
  staff_id: uuid, name: personName, employment_type: orNull(text), basis: orNull(text), rate_cents: orNull(count), regular_hours: amount, overtime_hours: amount,
  sick_hours: amount, pto_hours: amount, holiday_hours: amount, bonus_cents: cents, adjustment_cents: cents, reimbursement_cents: cents,
});
function listOrEmpty<T>(check: Check<T>): Check<T[]> {
  return (v, p) => (v === null || v === undefined ? [] : list(check)(v, p));
}
const runContent = shape<RunContent>({
  payday: orNull(day), period: shape({ starts_on: day, ends_on: day }), lines: listOrEmpty(runLine), rows: listOrEmpty(runRow),
  bonuses: listOrEmpty(shape({ staff_id: uuid, amount_cents: cents, discretionary: orNull(flag) })), adjustments: listOrEmpty(shape({ staff_id: uuid, kind: text })), corrects_stub_ids: listOrEmpty(uuid), estimated_gross_cents: orNull(cents),
});
const RUN_KINDS: readonly RunKind[] = ["REGULAR", "SKIP", "OFF_CYCLE", "EXTRA_PAY", "FIX_MISTAKE", "FINAL_PAY", "FIRST_PAY", "US_CONTRACTOR", "NON_US_CONTRACTOR", "EXTERNAL_PAY"];

export interface CalcStaff {
  staffId: string;
  profile: Setup<EmployeeTaxProfile>;
  yearToDate: YearToDate;
  reimbursementCents: number;
  /** Null when nobody has entered them, which is not the same as none. */
  regularDeductions: Deduction[] | null;
  /** Null when no Denver pay was entered for this run. */
  denverOpt: DenverOptInput | null;
  lastRegularPay: PriorRegularPay | null;
  /** Federal income tax was taken from regular wages this year or last: the condition for the flat bonus rate. */
  hadIncomeTaxWithheld: boolean;
}
/** A paycheck of the same person from another run, paid on this run's payday or later that year. */
export interface LaterStub extends Pick<Paystub, "stubId" | "runId" | "staffId" | "payday" | "grossCents" | "earnings" | "employeeTaxes" | "employerTaxes"> {
  /** Not a reversal, and not corrected since. */
  standing: boolean;
  /** Paid the same day, so the year to date already holds it. */
  inYearToDate: boolean;
}
const laterStub = shape<LaterStub>({
  stubId: uuid, runId: uuid, staffId: uuid, payday: day, grossCents: cents, earnings: list(earning), employeeTaxes: list(taxLine(EMPLOYEE_TAX_CODES)), employerTaxes: list(taxLine(EMPLOYER_TAX_CODES)),
  standing: flag, inYearToDate: flag,
});
export interface CanceledPayment {
  paymentId: string;
  contractorId: string;
  payday: string;
  backupWithholdingCents: number;
}
export interface CalcInputs {
  runId: string;
  kind: RunKind;
  /** The run this one corrects or makes up for. */
  correctsRunId: string | null;
  /** Names the paychecks the year-to-date figures were read from. Sent back when storing, so the database can tell if someone was paid since. */
  basis: string;
  /** Pay already worked out for the same people on a later day, which this run would leave wrong. In plain words, with what to do. Null: none. */
  orderProblem: string | null;
  /** Final pay must count these. */
  laterStubs: LaterStub[];
  content: RunContent;
  /** What the person entered for a run that is not the regular one. Shape depends on the kind; plan.ts checks it. */
  request: Row;
  /** Corrections and pay recorded from outside: the finished paystubs that were approved. */
  approvedStubs: Paystub[];
  /** Contractor runs: who is paid, and transfers abroad. */
  contractorPayments: StoredContractorPayment[];
  contractorTotals: ContractorTotals[];
  /** The yearly Form 1099 amount frozen with a US contractor run. It came from the browser: compare it, never use it. */
  form1099NecThresholdCents: number | null;
  internationalTransfers: InternationalTransfer[];
  /** A correction that takes contractor payments out of the run it corrects, because they never went out. */
  canceledPayments: CanceledPayment[];
  /** Contractor runs: backup withholding, summed. Below zero for canceled payments. */
  backupWithholdingCents: number;
  approved: boolean;
  written: boolean;
  setupChecks: { code: string; staffId: string | null; message: string }[];
  employer: Setup<EmployerTaxSettings>;
  denverOptFrequency: "MONTHLY" | "QUARTERLY" | null;
  staff: CalcStaff[];
}
const priorPay = shape<PriorRegularPay>({
  fitTaxableWagesCents: cents, fitWithheldCents: cents, earlierSupplementalWagesCents: maybe(cents), earlierSupplementalFitWithheldCents: maybe(cents),
});
const calcStaff: Check<CalcStaff> = (v, p) => {
  const r = row(v, p);
  return {
    staffId: uuid(r.staffId, `${p}.staffId`),
    profile: profileSetup(r.profile),
    yearToDate: yearToDate(r.yearToDate, `${p}.yearToDate`),
    reimbursementCents: count(r.reimbursementCents, `${p}.reimbursementCents`),
    regularDeductions: orNull(list(deduction))(r.regularDeductions, `${p}.regularDeductions`),
    denverOpt: orNull(shape<DenverOptInput>({
      denverEarningsThisPaycheckCents: count, denverEarningsEarlierThisMonthCents: count, alreadyTakenThisMonth: flag,
      employeeCoveredByOtherEmployer: maybe(flag), employerAlreadyPaidThisMonth: maybe(flag),
    }))(r.denverOpt, `${p}.denverOpt`),
    lastRegularPay: orNull(priorPay)(r.lastRegularPay, `${p}.lastRegularPay`),
    hadIncomeTaxWithheld: flag(r.incomeTaxWithheldFromRegularWages, `${p}.incomeTaxWithheldFromRegularWages`),
  };
};
export interface RunApproval {
  runId: string;
  canApprove: boolean;
  /** Why this person cannot approve it. */
  problem: string | null;
  /** Null when nobody approved it, or the approval was reversed. */
  approvedBy: string | null;
  frozenBy: string | null;
  /** Something behind the frozen run changed since. */
  changed: boolean;
  /** What to pass back when approving. */
  contentHash: string;
}
export interface StubsReceipt {
  runId: string;
  stubs: number;
  sha256: string;
}

/** What is known about a stored account without decrypting it. */
export interface PayeeAccount extends BankAccountRef {
  ownerId: string;
  ownerName: string;
  accountType: "CHECKING" | "SAVINGS";
  holder: "CONSUMER" | "BUSINESS";
  /** When a second person confirmed the account with the payee. Null: not confirmed. */
  confirmedAt: string | null;
  /** The account cannot be paid before this moment. */
  holdUntil: string;
}
export interface PaymentLimits {
  /** Percent above the usual amount, times 100: 5000 is 50 percent above, one and a half times the usual. */
  maxOverAverageBasisPoints: number;
  minHistoryCount: number;
  agencyConfirmedOnOrAfter: string;
}
export interface TakenBack {
  staffIds: string[];
  paymentIds: string[];
}
const takenBack = shape<TakenBack>({ staffIds: list(uuid), paymentIds: list(text) });
export interface PaymentInputs {
  runId: string;
  kind: RunKind;
  payday: string;
  approved: boolean;
  written: boolean;
  /** A payment file was already made for this run. */
  paymentStarted: boolean;
  /** Something still has to go into a new file, and the approved payments changed. Null: the database did not say. */
  approvalNeeded: boolean | null;
  /** Pay taken back because it never went out. These people are still listed here, so the approved payments can be matched, and must never be paid. */
  takenBack: TakenBack & { afterApproval: TakenBack };
  /** A payment came back and is being sent again. Only that payment is listed. */
  sendingAgain: boolean;
  stubs: Paystub[];
  staff: (StaffPayee & { requestedMethod: "ACH" | "CHECK" | null; methodReason: string | null })[];
  contractorPayments: StoredContractorPayment[];
  contractorTotals: ContractorTotals[];
  /** As in CalcInputs. */
  form1099NecThresholdCents: number | null;
  /** `liabilities` already have the adjustments taken off. */
  taxDeposits: (TaxDepositInput & { adjustments: { run_id: string; cents: number }[] })[];
  staffCorrections: StaffCorrectionInput[];
  reissues: ReissueInput[];
  internationalTransfers: InternationalTransfer[];
  accounts: PayeeAccount[];
  /** The approval of these payments. Null: nobody has approved them. */
  approval: { batchHash: string; totalCents: number } | null;
  history: PayeeHistory[];
  reviews: RiskReview[];
  limits: PaymentLimits | null;
  /** The bank's setup values. The clinic's own account number is not here; it is a server secret. */
  originator: Omit<NachaOriginator, "offsetAccount"> | null;
  /** Banking days the bank needs between getting a file and paying it. Null: nobody has entered it. */
  bankLeadDays: number | null;
  /** The service the clinic sends money abroad with. Null: none chosen. */
  transferService: string | null;
  ein: string | null;
  agencies: Partial<Record<Agency, AgencyAchConfig>>;
  agencySites: Partial<Record<Agency, AgencySiteConfig>>;
  checks: { payeeId: string; checkNumber: string | null; addressLines: string[] }[];
  /** Bank files already recorded today, for the file's one-letter marker. */
  bankFilesToday: number;
}
const splitRule: Check<SplitRule> = (v, p) => {
  const kind = row(v, p).kind;
  if (kind === "FIXED") return shape<{ kind: "FIXED"; cents: number }>({ kind: oneOf(["FIXED"] as const), cents: count })(v, p);
  if (kind === "PERCENT") return shape<{ kind: "PERCENT"; basisPoints: number }>({ kind: oneOf(["PERCENT"] as const), basisPoints: count })(v, p);
  return shape<{ kind: "REMAINDER" }>({ kind: oneOf(["REMAINDER"] as const) })(v, p);
};
const METHODS: readonly ContractorPaymentMethod[] = ["ACH", "CHECK", "CARD_OR_PAYMENT_APP", "INTERNATIONAL_TRANSFER"];
const staffMethod = oneOf(["ACH", "CHECK"] as const);
/** Agency setup is checked in detail (source, date, layout) by payments/. Here: an object filed under the right agency. */
function byAgency<T extends { agency: Agency }>(): Check<Partial<Record<Agency, T>>> {
  return (v, p) => {
    const out: Partial<Record<Agency, T>> = {};
    for (const [key, value] of Object.entries(row(v, p))) {
      const name = agency(key, `${p}.agency`);
      if (row(value, `${p}.${name}`).agency !== name) throw new ShapeError(`${p}.${name}.agency`);
      out[name] = value as T;
    }
    return out;
  };
}
/** Left out of a stored contractor payment when nobody wrote one. */
const note: Check<string> = (v, p) => (v === null || v === undefined ? "" : anyText(v, p));
const contractorTotals = shape<ContractorTotals>({ contractorId: uuid, year: count, backupWithholding: flag, paidCents: count, pendingCents: count });
const contractorPaymentWith = (account: Check<BankAccountRef>) => shape<StoredContractorPayment>({
  paymentId: text, contractorId: uuid, displayName: text, paidOn: day, grossCents: count, reportableCents: count, backupWithholdingCents: count, netCents: count,
  method: oneOf(METHODS), account: orNull(account), memo: note, reportedOrWithheldLastYear: orNull(flag),
});
const contractorPayment = contractorPaymentWith(accountRef);
/** As frozen in the run: the account is named, but its fingerprint is only given with the payments. */
const frozenContractorPayment = contractorPaymentWith((v, p) => ({ ...shape<{ accountId: string; last4: string }>({ accountId: text, last4 })(v, p), fingerprint: "" }));
const internationalTransfer = shape<InternationalTransfer>({
  paymentId: text, contractorId: uuid, payeeName: text, amountMinorUnits: count, currency: text, feePayer: oneOf(["CLINIC", "CONTRACTOR", "SHARED"] as const), service: note, sendOn: day, memo: note,
});
const paymentFacts = shape<Omit<PaymentInputs, "approvalNeeded" | "takenBack" | "paymentStarted" | "sendingAgain" | "contractorTotals">>({
  runId: uuid, kind: oneOf(RUN_KINDS), payday: day, approved: flag, written: flag, stubs: list(eitherPaystub),
  staff: list(shape<PaymentInputs["staff"][number]>({
    // A blank name is let through here: the batch refuses to pay that person and says why.
    staffId: uuid, displayName: anyText, method: staffMethod, requestedMethod: orNull(staffMethod), methodReason: orNull(text),
    destinations: list(shape({ account: accountRef, rule: splitRule })),
  })),
  contractorPayments: list(contractorPayment), form1099NecThresholdCents: orNull(count),
  taxDeposits: list(shape<PaymentInputs["taxDeposits"][number]>({
    depositId: text, agency, taxPeriodEnd: day, dueDate: day, effectiveDate: day, method: oneOf(["ACH", "AGENCY_SITE", "CHECK"] as const), liabilities: list(liability),
    adjustments: listOrEmpty(shape({ run_id: uuid, cents })),
  })),
  staffCorrections: list(shape<StaffCorrectionInput>({ correctionId: text, staffId: uuid, amountCents: count, effectiveDate: day, sourceIds: list(text), memo: anyText })),
  reissues: list(shape<ReissueInput>({ staffId: uuid, stubId: text, amountCents: count, method: staffMethod, account: orNull(accountRef), effectiveDate: day, keyPart: text, memo: anyText })),
  internationalTransfers: list(internationalTransfer),
  accounts: list(shape<PayeeAccount>({
    accountId: uuid, last4, fingerprint: digest, ownerId: uuid, ownerName: personName, accountType: oneOf(["CHECKING", "SAVINGS"] as const),
    holder: oneOf(["CONSUMER", "BUSINESS"] as const), confirmedAt: orNull(instant), holdUntil: instant,
  })),
  approval: orNull(shape({ batchHash: digest, totalCents: count })),
  history: list(shape<PayeeHistory>({ payeeId: text, paidAccountFingerprints: list(text), recentAmountsCents: list(count) })),
  reviews: list(shape<RiskReview>({ payeeId: text, code: oneOf(["NEW_PAYEE", "ACCOUNT_CHANGED", "AMOUNT_ABOVE_AVERAGE"] as const), reviewedBy: text })),
  limits: orNull(shape({ maxOverAverageBasisPoints: count, minHistoryCount: count, agencyConfirmedOnOrAfter: day })),
  originator: orNull(shape<Omit<NachaOriginator, "offsetAccount">>({
    immediateDestination: text, immediateDestinationName: text, immediateOrigin: text, immediateOriginName: text, companyName: text, companyId: text,
    companyDiscretionaryData: anyText, odfiRouting: text, balanced: flag, lineEnding: oneOf(["LF", "CRLF"] as const), contractorEntryDescription: text, referenceCode: anyText,
  })),
  bankLeadDays: orNull(count), transferService: orNull(text), ein: orNull(text), agencies: byAgency<AgencyAchConfig>(), agencySites: byAgency<AgencySiteConfig>(),
  checks: list(shape({ payeeId: text, checkNumber: orNull(text), addressLines: list(text) })), bankFilesToday: count,
});

export interface FilingPerson {
  staffId: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  suffix?: string;
  address: { locationAddress?: string; deliveryAddress: string; city: string; state: string; zip: string; zipExtension?: string } | null;
  ownerOrOfficer: boolean;
}
export interface FilingEmployer {
  ein: string;
  legalName: string;
  deliveryAddress: string;
  locationAddress?: string;
  city: string;
  state: string;
  zip: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  /** Social Security Business Services Online user ID of the person sending the file. */
  ssaUserId: string | null;
  coWithholdingAccount: string | null;
  coUiAccount: string | null;
  coFamliId: string | null;
}
export interface UnsentPay {
  runId: string;
  payday: string;
  staffIds: string[];
}
export interface FilingInputs {
  /** Every paystub paid in the year that still stands. */
  stubs: Paystub[];
  /** Counted in the year of their payday, `paidOn`. `sentOn` only says when one went out. Null: not recorded as sent. */
  contractorPayments: (ContractorPayment & { sentOn: string | null })[];
  /** Staff pay in the year that is approved and not marked as sent, or that came back. */
  unsentPay: UnsentPay[];
  staffInfo: StaffPayrollInfo[];
  people: FilingPerson[];
  employer: FilingEmployer | null;
  settings: Setup<EmployerTaxSettings>;
}
const filingPerson = shape<FilingPerson>({
  staffId: uuid, firstName: text, middleName: maybe(text), lastName: text, suffix: maybe(text), ownerOrOfficer: flag,
  address: orNull(shape<NonNullable<FilingPerson["address"]>>({ locationAddress: maybe(text), deliveryAddress: text, city: text, state: text, zip: text, zipExtension: maybe(text) })),
});
const filingEmployer = shape<FilingEmployer>({
  ein: text, legalName: text, deliveryAddress: text, locationAddress: maybe(text), city: text, state: text, zip: text, contactName: text, contactPhone: text, contactEmail: text,
  ssaUserId: orNull(text), coWithholdingAccount: orNull(text), coUiAccount: orNull(text), coFamliId: orNull(text),
});

export type FileKind = "BANK_FILE" | "AGENCY_INSTRUCTIONS" | "CHECKS" | "W2_EFW2" | "CO_W2" | "CO_UI_WAGES" | "CO_FAMLI_WAGES";
export interface FileRecord {
  id: string;
  actorId: string;
  kind: FileKind;
  runId: string | null;
  /** For a filing: "2027" or "2027-Q1". */
  period: string | null;
  batchHash: string | null;
  fileName: string;
  sha256: string;
  /** Why a file is being made again. Null the first time. */
  replaceReason: string | null;
  /** A practice file. It does not count as the real one. */
  draft: boolean;
  /** The person checked that the file this one replaces was not sent. */
  confirmReplace: boolean;
  /** The payments in the file. Null for a filing. */
  items: RecordedItem[] | null;
}
/** What is kept about one payment. No name, memo or number. */
export type RecordedItem = Pick<PaymentItem, "runId" | "idempotencyKey" | "purpose" | "payeeKind" | "payeeId" | "method" | "accountId" | "accountFingerprint" | "amountCents" | "effectiveDate">;

export interface AccountingInputs {
  /** The run's paystubs, or an empty list for a deposit. */
  stubs: Paystub[];
  deposit: TaxDeposit | null;
  mapping: AccountMapping | null;
  staffInfo: StaffPayrollInfo[];
  /** 1 for the first posting, 2 and up for a replacement. */
  version: number;
}
const ledgerAccount = shape<LedgerAccount>({ name: text, id: orNull(text), type: oneOf(["Expense", "Other Current Liability", "Bank"] as const) });
const mapping: Check<AccountMapping> = (v, p) => {
  const r = row(v, p);
  const accounts: Record<string, LedgerAccount> = {};
  for (const [role, value] of Object.entries(row(r.accounts, `${p}.accounts`))) accounts[role] = ledgerAccount(value, `${p}.accounts.${role}`);
  const version = text(r.version, `${p}.version`);
  if (!/^\d{1,9}$/.test(version)) throw new ShapeError(`${p}.version`);
  return { version, accounts };
};
const deposit = shape<TaxDeposit>({
  depositId: text, agency, period: text, periodStart: day, periodEnd: day, dueDate: day, settlementDate: day, method: oneOf(["ACH", "AGENCY_SITE", "CHECK"] as const),
  lines: list(taxAmount), cents: count, confirmationNumber: orNull(text),
});

/** What was written to the audit log on one Denver day that has ended. Positions and hashes only. */
export interface AuditDay {
  date: string;
  rows: { seq: number; denver_date: string; prev_hash: string; row_hash: string }[]; // oldest first
  /** Every record up to the end of that day, and the last of them. */
  total_count: number;
  last: { seq: number; hash: string } | null;
  /** The database's own check of the whole log. `count`: records in it now. `anchor`: the newest one sent outside. The log must still hold its last record. */
  verify: { ok: boolean; first_bad_seq: number | null; count?: number; anchor?: { count: number; last_hash: string } | null };
}
const auditDay = shape<AuditDay>({
  date: day, rows: list(shape({ seq: count, denver_date: day, prev_hash: digest, row_hash: digest })), total_count: count,
  last: orNull(shape({ seq: count, hash: digest })), verify: shape({ ok: flag, first_bad_seq: orNull(count), count: maybe(count), anchor: orNull(shape({ count, last_hash: digest })) }),
});

/** What people and the watcher recorded about one year's tax tables, as lawwatch/readiness.ts takes it. */
export interface LawFacts {
  year: number;
  /** The database's part of "may I sign": something was reviewed, nothing is wrong, and this person has not signed. */
  canSign: boolean;
  /** The database's own answer: two people signed, one of them the clinic's, and for which tables. */
  signedOff: boolean;
  signedVersion: string | null;
  reviews: (LawReview & { note: string })[];
  /** Only signatures that still count. */
  signoffs: LawSignature[];
  voidedSignoffs: (LawSignature & { reason: string })[];
  findings: (LawFinding & { id: string })[];
  /** Reported as changed or wrong after the year was signed, waiting for a second person. */
  challenges: { id: string; key: string; result: "UPDATED" | "PROBLEM"; note: string; canDecide: boolean }[];
  clinic: ClinicYearFacts;
  depositScheduleConfirmedBy: string | null;
  /** The day the watcher last delivered findings. Null when the database does not say. */
  watcherLastDeliveredOn: string | null;
}
export interface LawSignature extends YearSignoff {
  id: string;
  name: string;
}
const lawSignature: Check<LawSignature> = (v, p) => {
  const o = row(v, p);
  const id = uuid(o.id, `${p}.id`);
  const name = personName(o.signed_by, `${p}.signed_by`);
  return {
    // A person has one signature that counts per year, so its id tells people apart even when two share a name.
    id, name, signedBy: `${name} ${id}`,
    year: count(o.year, `${p}.year`), signedOn: day(o.signed_on, `${p}.signed_on`), role: oneOf(["CLINIC", "OUTSIDE_ACCOUNTANT"] as const)(o.role, `${p}.role`),
    tablesVersion: text(o.tables_version, `${p}.tables_version`),
  };
};
const lawRate: Check<CoSuiRate> = (v, p) => {
  const r = row(v, p);
  return suiRate({ ratePerMillion: r.rate_per_million, effectiveFrom: r.effective_from, effectiveTo: r.effective_to }, p);
};
const lawClinic = (v: unknown, confirmed: boolean, p: string): ClinicYearFacts => {
  const r = row(v, p);
  const head = orNull(shape<{ year: number; employees: number; recorded_on: string }>({ year: count, employees: count, recorded_on: day }))(r.famli_headcount, `${p}.famli_headcount`);
  return {
    coSuiRates: orNull(shape({ base: lawRate, support: lawRate, solvency: lawRate }))(r.co_sui_rates, `${p}.co_sui_rates`),
    exemptW4s: list(shape<{ staff_id: string; signed_on: string }>({ staff_id: uuid, signed_on: day }))(r.exempt_w4s, `${p}.exempt_w4s`).map((x) => ({ staffId: x.staff_id, signedOn: x.signed_on })),
    federalDepositSchedule: orNull(oneOf(["MONTHLY", "SEMIWEEKLY"] as const))(r.federal_deposit_schedule, `${p}.federal_deposit_schedule`),
    depositScheduleConfirmed: confirmed,
    lookbackTaxCents: orNull(cents)(r.lookback_tax_cents, `${p}.lookback_tax_cents`),
    // Null only without that year's deposit rules, and then readiness names those as missing.
    nextDayRuleTripped: orNull(flag)(r.next_day_rule_tripped, `${p}.next_day_rule_tripped`) ?? false,
    famliHeadcount: head && { year: head.year, employees: head.employees, recordedOn: head.recorded_on },
    famliEmployerSharePaid: flag(r.famli_employer_share_paid, `${p}.famli_employer_share_paid`),
  };
};
const lawFacts: Check<LawFacts> = (v, p) => {
  const r = row(v, p);
  const confirmation = orNull(shape<{ confirmed: boolean; confirmed_by: string | null }>({ confirmed: flag, confirmed_by: orNull(personName) }))(r.deposit_schedule_confirmed, `${p}.deposit_schedule_confirmed`);
  const confirmed = confirmation?.confirmed === true;
  return {
    year: count(r.year, `${p}.year`),
    canSign: flag(r.can_sign, `${p}.can_sign`),
    signedOff: flag(r.signed_off, `${p}.signed_off`),
    signedVersion: orNull(text)(r.tables_version, `${p}.tables_version`),
    reviews: list((x, q): LawFacts["reviews"][number] => {
      const o = row(x, q);
      return {
        key: text(o.key, `${q}.key`), year: count(o.year, `${q}.year`), reviewedOn: day(o.reviewed_on, `${q}.reviewed_on`), reviewedBy: personName(o.reviewed_by, `${q}.reviewed_by`),
        result: oneOf(["UNCHANGED", "UPDATED", "PROBLEM"] as const)(o.result, `${q}.result`),
        tablesVersion: text(o.tables_version, `${q}.tables_version`), note: anyText(o.note, `${q}.note`),
      };
    })(r.reviews, `${p}.reviews`),
    signoffs: list(lawSignature)(r.signoffs, `${p}.signoffs`),
    voidedSignoffs: list((x, q) => ({ ...lawSignature(x, q), reason: text(row(x, q).void_reason, `${q}.void_reason`) }))(r.voided_signoffs, `${p}.voided_signoffs`),
    findings: list((x, q): LawFacts["findings"][number] => {
      const o = row(x, q);
      return {
        id: uuid(o.id, `${q}.id`),
        key: text(o.key, `${q}.key`), year: count(o.year, `${q}.year`), kind: oneOf(["NEW_YEAR_PUBLISHED", "TEXT_CHANGED", "CANNOT_CHECK"] as const)(o.kind, `${q}.kind`),
        seenOn: day(o.seen_on, `${q}.seen_on`), excerpt: anyText(o.excerpt, `${q}.excerpt`),
      };
    })(r.findings, `${p}.findings`),
    challenges: listOrEmpty((x, q): LawFacts["challenges"][number] => {
      const o = row(x, q);
      return { id: uuid(o.id, `${q}.id`), key: text(o.key, `${q}.key`), result: oneOf(["UPDATED", "PROBLEM"] as const)(o.result, `${q}.result`), note: anyText(o.note, `${q}.note`), canDecide: flag(o.can_decide, `${q}.can_decide`) };
    })(r.challenges, `${p}.challenges`),
    clinic: lawClinic(r.clinic, confirmed, `${p}.clinic`),
    depositScheduleConfirmedBy: confirmed ? confirmation!.confirmed_by : null,
    watcherLastDeliveredOn: orNull(day)(r.watcher_last_delivered_on, `${p}.watcher_last_delivered_on`),
  };
};

/** The forms in force on a day, as workforce.tax_profile_on (180600) picks them. Before their first W-4 here, the ones in force today. */
function profileOn(answer: Row, staffId: string, on: string): unknown {
  const forms = listOrEmpty((v, p) => {
    const f = row(v, p);
    return { kind: text(f.kind, `${p}.kind`), from: day(f.effective_on, `${p}.effective_on`), until: orNull(day)(f.ended_on, `${p}.ended_on`), content: f.content };
  })(answer.forms, "tax_profile.forms"); // newest first
  const form = (kind: string) => forms.find((f) => f.kind === kind && f.from <= on && (f.until === null || f.until > on))?.content ?? null;
  return form("W4") === null ? answer.profile : { staffId, w4: form("W4"), dr0004: form("DR0004"), exemptFrom: form("EXEMPT_FROM") ?? [] };
}

export interface ExternalFacts {
  /** As in force on that payday. */
  profile: Setup<EmployeeTaxProfile>;
  /** Pay before that day, in its year. */
  yearToDate: YearToDate;
  /** As in force on that payday. */
  employer: Setup<EmployerTaxSettings>;
  /** The first payday on the pay schedule here. */
  firstPayday: string | null;
}
/** Employer setup as people saved it, with every unemployment rate. */
export interface EmployerRecord {
  payPeriodsPerYear: number | null;
  famliEmployerSharePaid: boolean | null;
  federalDepositSchedule: "MONTHLY" | "SEMIWEEKLY" | null;
  coloradoWithholdingFrequency: "QUARTERLY" | "MONTHLY" | "WEEKLY" | null;
  denverOptEnabled: boolean | null;
  denverOptFrequency: "MONTHLY" | "QUARTERLY" | null;
  /**
   * Total tax on the clinic's Form 945 two years before each calendar year, by that calendar year; 0 when none was
   * filed. Empty until someone enters it, and then those deposits get no dates.
   */
  form945LookbackCents: Record<number, number>;
  rates: (CoSuiRate & { component: "BASE" | "SUPPORT" | "SOLVENCY"; savedAt: string })[];
}
const employerRecord: Check<EmployerRecord> = (v, p) => {
  const r = row(v, p);
  const s = row(r.settings ?? {}, `${p}.settings`);
  const at = `${p}.settings`;
  return {
    payPeriodsPerYear: orNull(count)(s.pay_periods_per_year, `${at}.pay_periods_per_year`), famliEmployerSharePaid: orNull(flag)(s.famli_employer_share_paid, `${at}.famli_employer_share_paid`),
    federalDepositSchedule: orNull(oneOf(["MONTHLY", "SEMIWEEKLY"] as const))(s.federal_deposit_schedule, `${at}.federal_deposit_schedule`),
    coloradoWithholdingFrequency: orNull(oneOf(["QUARTERLY", "MONTHLY", "WEEKLY"] as const))(s.co_withholding_frequency, `${at}.co_withholding_frequency`),
    denverOptEnabled: orNull(flag)(s.denver_opt_enabled, `${at}.denver_opt_enabled`), denverOptFrequency: orNull(oneOf(["MONTHLY", "QUARTERLY"] as const))(s.denver_opt_frequency, `${at}.denver_opt_frequency`),
    form945LookbackCents: Object.fromEntries(Object.entries(row(s.form_945_lookback ?? {}, `${at}.form_945_lookback`)).map(([year, value]) => {
      if (!/^20\d{2}$/.test(year)) throw new ShapeError(`${at}.form_945_lookback`);
      return [Number(year), count(value, `${at}.form_945_lookback.${year}`)];
    })),
    rates: listOrEmpty((x, q): EmployerRecord["rates"][number] => {
      const o = row(x, q);
      return {
        component: oneOf(["BASE", "SUPPORT", "SOLVENCY"] as const)(o.component, `${q}.component`), ratePerMillion: count(o.rate_per_million, `${q}.rate_per_million`),
        effectiveFrom: day(o.effective_from, `${q}.effective_from`), effectiveTo: day(o.effective_to, `${q}.effective_to`), savedAt: text(o.saved_at, `${q}.saved_at`),
      };
    })(r.co_sui_rates, `${p}.co_sui_rates`),
  };
};
/** The three rates in force on a day: the newest entry for each. Undefined where nobody entered one. */
export function ratesOn(employer: EmployerRecord, on: string): Partial<EmployerTaxSettings["coSuiRates"]> {
  const pick = (component: EmployerRecord["rates"][number]["component"]): CoSuiRate | undefined => {
    const found = employer.rates.filter((r) => r.component === component && r.effectiveFrom <= on && r.effectiveTo! >= on).sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1))[0];
    return found && { ratePerMillion: found.ratePerMillion, effectiveFrom: found.effectiveFrom, effectiveTo: found.effectiveTo };
  };
  return { base: pick("BASE"), support: pick("SUPPORT"), solvency: pick("SOLVENCY") };
}
const employerOn = (e: EmployerRecord, on: string): Setup<EmployerTaxSettings> => employerSetup({ ...e, coSuiRates: ratesOn(e, on) });

/** One stored paystub and its place among corrections. */
export interface StubRow {
  stub: Paystub;
  /** Its run was reversed whole. */
  superseded: boolean;
  /** A later correction undid it. */
  corrected: boolean;
  role: "REVERSAL" | "REPLACEMENT" | null;
  runKind: RunKind;
}
/** What was already sent to the agencies for one year, leaving out anything reversed. */
export interface LedgerFacts {
  /** Runs covered by a recorded tax deposit. */
  depositRunIds: string[];
  filed: FiledReturns;
  /** Form 945 or Form 1099-NEC of that year went in. */
  contractorReturnsFiled: boolean;
}

/** KEYS: values under an older master key. FINGERPRINTS: every bank account, after the fingerprint secret changed. */
export type RotationWork = "KEYS" | "FINGERPRINTS";

/** A second person's yes to making one file that holds Social Security numbers. */
export interface ExportApproval {
  id: string;
  approvedBy: string;
}

/** Where the payments of one run stand. */
export interface RunPayments {
  complete: boolean;
  outstanding: { payeeId: string; payeeKind: "STAFF" | "CONTRACTOR" | "AGENCY"; name: string | null; paymentId: string | null; amountCents: number | null; problem: string; reason: string }[];
  files: { id: string; kind: string; name: string; status: "MADE" | "SENT" | "REPLACED" | "VOIDED"; resend: boolean; payday: string | null; items: { key: string; payeeId: string; amountCents: number; sent: boolean; void: boolean }[] }[];
}
const runPayments = (v: unknown): RunPayments => {
  const r = row(v, "payments_read");
  return {
    complete: flag(r.payment_complete, "payments_read.payment_complete"),
    outstanding: list((x, p): RunPayments["outstanding"][number] => {
      const o = row(x, p);
      return {
        payeeId: text(o.payee_id, `${p}.payee_id`), payeeKind: oneOf(["STAFF", "CONTRACTOR", "AGENCY"] as const)(o.payee_kind, `${p}.payee_kind`), name: orNull(personName)(o.name, `${p}.name`),
        paymentId: orNull(text)(o.payment_id, `${p}.payment_id`), amountCents: orNull(cents)(o.amount_cents, `${p}.amount_cents`), problem: text(o.problem, `${p}.problem`), reason: text(o.reason, `${p}.reason`),
      };
    })(r.outstanding, "payments_read.outstanding"),
    files: list((x, p): RunPayments["files"][number] => {
      const f = row(x, p);
      return {
        id: uuid(f.id, `${p}.id`), kind: text(f.kind, `${p}.kind`), name: text(f.file_name, `${p}.file_name`), resend: flag(f.resend, `${p}.resend`),
        status: oneOf(["MADE", "SENT", "REPLACED", "VOIDED"] as const)(f.status, `${p}.status`), payday: orNull(day)(f.payday, `${p}.payday`),
        items: listOrEmpty((y, q) => {
          const i = row(y, q);
          const voided = i.void === true;
          return { key: text(i.idempotency_key, `${q}.idempotency_key`), payeeId: text(i.payee_id, `${q}.payee_id`), amountCents: count(i.amount_cents, `${q}.amount_cents`), sent: !voided && (i.paid_on ?? null) !== null && !i.returned, void: voided };
        })(f.items, `${p}.items`),
      };
    })(r.files, "payments_read.files"),
  };
};

/** Tax owed for one run to one agency, as stored. Below zero: a correction gave it back. */
export interface LiabilityRow {
  id: string;
  runId: string;
  agency: Agency;
  payday: string;
  returnPeriodEnd: string;
  cents: number;
  /** Null: not counted in anything owed here, because its run was reversed or its tax was sent in elsewhere. */
  liability: Liability | null;
}
export interface RecordedDeposit {
  id: string;
  agency: Agency;
  periodStart: string;
  periodEnd: string;
  amountCents: number;
  dueOn: string;
  paidOn: string;
  confirmation: string;
}
export interface RecordedFiling {
  id: string;
  form: string;
  periodStart: string;
  periodEnd: string;
  filedOn: string;
  confirmation: string;
}
export interface TaxCreditRow {
  runId: string;
  agency: Agency;
  returnPeriodEnd: string;
  creditCents: number;
  usedCents: number;
  /** What is left can no longer lower a payment: the return was filed. */
  needsAmendedReturn: boolean;
}
/** The year's standing records: anything reversed is left out. */
export interface LedgerRows {
  deposits: RecordedDeposit[];
  filings: RecordedFiling[];
  credits: TaxCreditRow[];
}
const standingRows = (v: unknown, p: string) => listOrEmpty((x, q) => {
  const r = row(x, q);
  return { r, q, stands: !flag(r.reversed, `${q}.reversed`) && orNull(uuid)(r.reverses_id, `${q}.reverses_id`) === null };
})(v, p).filter((x) => x.stands);
const ledgerRows = (v: unknown): LedgerRows => {
  const r = row(v, "ledger");
  return {
    deposits: standingRows(r.deposits, "ledger.deposits").map(({ r: d, q }) => ({
      id: uuid(d.id, `${q}.id`), agency: agency(d.agency, `${q}.agency`), periodStart: day(d.period_start, `${q}.period_start`), periodEnd: day(d.period_end, `${q}.period_end`),
      amountCents: cents(d.amount_cents, `${q}.amount_cents`), dueOn: day(d.due_on, `${q}.due_on`), paidOn: day(d.paid_on, `${q}.paid_on`), confirmation: text(d.confirmation, `${q}.confirmation`),
    })),
    filings: standingRows(r.filings, "ledger.filings").map(({ r: f, q }) => ({
      id: uuid(f.id, `${q}.id`), form: text(f.form, `${q}.form`), periodStart: day(f.period_start, `${q}.period_start`), periodEnd: day(f.period_end, `${q}.period_end`),
      filedOn: day(f.filed_on, `${q}.filed_on`), confirmation: text(f.confirmation, `${q}.confirmation`),
    })),
    credits: listOrEmpty((x, q): TaxCreditRow => {
      const c = row(x, q);
      return {
        runId: uuid(c.run_id, `${q}.run_id`), agency: agency(c.agency, `${q}.agency`), returnPeriodEnd: day(c.tax_period_end, `${q}.tax_period_end`), creditCents: count(c.credit_cents, `${q}.credit_cents`),
        usedCents: count(c.used_cents, `${q}.used_cents`), needsAmendedReturn: flag(c.needs_amended_return, `${q}.needs_amended_return`),
      };
    })(r.tax_credits, "ledger.tax_credits"),
  };
};
export interface ContractorRow {
  contractorId: string;
  name: string;
  active: boolean;
  entityType: string;
  paidThisYearCents: number;
}

/** What waits for the signed-in person, by the database's own rules. */
export const WAITING_KINDS = ["RUN", "PAYMENTS", "PAYMENT_SETUP", "AGENCY_SETUP", "SAFETY", "BANK_ACCOUNT", "PAY_SPLIT", "DEDUCTIONS", "LAW_CHALLENGE", "EXPORT"] as const;
export type WaitingKind = (typeof WAITING_KINDS)[number];
export interface WaitingItem {
  kind: WaitingKind;
  id: string;
  /** What to pass back when deciding, where the decision takes one. */
  version: number | null;
  payday: string | null;
  staffId: string | null;
  name: string | null;
  askedBy: string | null;
  askedAt: string;
  totalCents: number | null;
}
export interface WaitingAccount {
  accountId: string;
  last4: string;
  accountType: string;
  holder: string;
  holdUntil: string | null;
  canConfirm: boolean;
}
export interface WaitingSplit {
  id: string;
  parts: { last4: string; accountType: string; rule: SplitRule }[];
  holdUntil: string | null;
  status: string;
  canConfirm: boolean;
}
export interface WaitingDeductions {
  id: string;
  effectiveFrom: string;
  lines: { kind: string; label: string; cents: number; maxDisposableBasisPoints: number | null; noPercentageLimit: boolean }[];
  reason: string | null;
  status: string;
  canDecide: boolean;
}

/** How long a changed bank account waits, and how long numbers are kept, in days. Null: never entered. */
export interface SafetyValues {
  bankHoldDays: number | null;
  sensitiveRetentionDays: number | null;
}
const safetyValues: Check<SafetyValues> = (v, p) => {
  const r = row(v, p);
  return { bankHoldDays: orNull(count)(r.bank_hold_days, `${p}.bank_hold_days`), sensitiveRetentionDays: orNull(count)(r.sensitive_retention_days, `${p}.sensitive_retention_days`) };
};
/** Someone asked to make one file that holds Social Security numbers. */
export interface ExportRequest {
  id: string;
  fileKind: "W2_EFW2" | "CO_W2" | "CO_UI_WAGES" | "CO_FAMLI_WAGES";
  /** "2027" or "2027-Q1". */
  period: string;
  draft: boolean;
  reason: string;
  expiresAt: string;
  canDecide: boolean;
}

export interface PayrollGateway {
  access(): Promise<CallerAccess>;
  writeTaxNumber(value: SensitiveWrite): Promise<void>;
  /** Service only, nobody signed in. The next stored values that need work, oldest first, and how many are left. See rotation.ts. */
  rotationBatch(args: { what: RotationWork; keyId: string; after: string | null; limit: number }): Promise<{ rows: (SensitiveValue & { fingerprint: string | null })[]; left: number }>;
  /** Saves only the rows that are still as they were read. Returns how many. */
  rotationSave(what: RotationWork, rows: object[]): Promise<number>;
  /** Returns the first day the account can be paid once it is confirmed. */
  writeBankAccount(value: BankAccountWrite): Promise<string>;
  /** `approvalId`: the second person's yes to a file with Social Security numbers. Null for bank details. */
  fetchSensitive(args: { actorId: string; purpose: string; fields: SensitiveField[]; staffIds: string[]; runId: string | null; approvalId: string | null }): Promise<SensitiveValue[]>;
  /** One run as an approver sees it. The database lets in pay managers, and an administrator while they can approve this run or once they did. */
  approvalRead(runId: string): Promise<RunApproval>;
  calcInputs(actorId: string, runId: string): Promise<CalcInputs>;
  /** `tables`: the fingerprint of the server's own tax tables for the year of every payday in the run. */
  writeStubs(args: { actorId: string; runId: string; stubs: Paystub[]; liabilities: Liability[]; basis: string; tables: Record<string, string>; recalculatedStubIds: string[] | null }): Promise<StubsReceipt>;
  /** Freezes a correction or outside pay from the server's own plan. The database takes these from nobody else. */
  planFreeze(args: { id: string; actorId: string; kind: "FIX_MISTAKE" | "EXTERNAL_PAY"; data: object }): Promise<void>;
  /** What is needed to check pay made outside the system. */
  externalFacts(staffId: string, payday: string): Promise<ExternalFacts>;
  stubsForRun(runId: string, year: number): Promise<Paystub[]>;
  stubsForYear(year: number): Promise<StubRow[]>;
  /** What is still to be paid for a run, and its files. */
  runPayments(runId: string): Promise<RunPayments>;
  /** A person says they uploaded this file, or handed over these checks. */
  markSent(fileId: string, sentOn: string | null): Promise<string>;
  /** Null: nobody but the person asking has approved making this file. */
  exportApproval(args: { actorId: string; kind: FileKind; period: string; draft: boolean }): Promise<ExportApproval | null>;
  liabilities(year: number): Promise<LiabilityRow[]>;
  ledgerRows(year: number): Promise<LedgerRows>;
  employer(): Promise<EmployerRecord>;
  contractors(): Promise<ContractorRow[]>;
  /** Names, by record id, for staff. */
  staffNames(): Promise<{ staffId: string; name: string }[]>;
  waitingForMe(): Promise<WaitingItem[]>;
  safety(): Promise<{ inUse: SafetyValues; pending: (SafetyValues & { version: number; canDecide: boolean }) | null }>;
  exportRequests(): Promise<ExportRequest[]>;
  /** Setup with every account number cut to its last four by the database. */
  paymentSetup(): Promise<Record<string, unknown>>;
  bankAccounts(staffId: string): Promise<WaitingAccount[]>;
  paySplits(staffId: string): Promise<WaitingSplit[]>;
  deductions(staffId: string): Promise<WaitingDeductions[]>;
  /** Where every payment made for a run stands. */
  paymentStatuses(runId: string): Promise<PaymentStatus[]>;
  ledger(year: number): Promise<LedgerFacts>;
  /** The run's journal was marked as posted. */
  journalPosted(runId: string): Promise<boolean>;
  paymentInputs(actorId: string, runId: string): Promise<PaymentInputs>;
  filingInputs(actorId: string, year: number): Promise<FilingInputs>;
  recordFile(record: FileRecord): Promise<void>;
  accountingInputs(actorId: string, source: { runId: string } | { depositId: string }): Promise<AccountingInputs>;
  /** Needs nobody signed in, so callers check who is asking. */
  auditDay(date: string): Promise<AuditDay>;
  /** Keeps the count and last hash that were sent outside. The database refuses one that is not in the log. */
  recordAnchor(anchor: { date: string; count: number; lastHash: string; sentTo: string }): Promise<void>;
  /** `depositRules`: that year's depositRulesFor(year).federal, or null when there are none. */
  lawRead(year: number, depositRules: object | null): Promise<LawFacts>;
  /** The same for an outside accountant with a current grant. The database logs each look. */
  lawAuditRead(actorId: string, year: number, depositRules: object | null): Promise<LawFacts>;
  /** One signature. `keys`: every value in the register the year needs; the database checks each one was reviewed for these tables. */
  lawSignoff(args: { id: string; actorId: string; year: number; tablesVersion: string; keys: string[] }): Promise<{ signedOff: boolean }>;
  /** Needs nobody signed in, so callers check who is asking. */
  lawFindingsWrite(findings: LawFinding[]): Promise<{ received: number; written: number }>;
}

const sensitiveValue: Check<SensitiveValue> = (v, p) => {
  const r = row(v, p);
  return {
    id: uuid(r.id, `${p}.id`), staffId: uuid(r.staff_id, `${p}.staff_id`), field: oneOf(SENSITIVE_FIELDS)(r.field, `${p}.field`),
    ciphertext: text(r.ciphertext, `${p}.ciphertext`), nonce: text(r.nonce, `${p}.nonce`), keyId: text(r.key_id, `${p}.key_id`), last4: last4(r.last_four, `${p}.last_four`),
    accountId: orNull(uuid)(r.account_id, `${p}.account_id`),
  };
};

/** `aal` is the sign-in level from the verified token. The service connection has none of its own, so each RPC is told. */
export function createGateway(service: RpcClient, caller: RpcClient, aal: string | null): PayrollGateway {
  const call = async (client: RpcClient, name: string, args: Record<string, unknown>): Promise<unknown> => {
    let result: { data: unknown; error: unknown };
    try {
      result = await client.rpc(name, args);
    } catch (error) {
      throw refusal(error);
    }
    if (result.error) throw refusal(result.error);
    return result.data;
  };

  return {
    async access() {
      const r = row(await call(caller, "payroll_read", {}), "payroll_read");
      return { staffId: uuid(r.me, "payroll_read.me"), payManager: flag(r.can_pay, "payroll_read.can_pay") };
    },
    async writeTaxNumber(v) {
      const r = row(await call(service, "payroll_sensitive_write", {
        p_id: v.id, p_actor: v.actorId, p_staff: v.staffId, p_field: v.field, p_ciphertext: v.ciphertext, p_nonce: v.nonce, p_key_id: v.keyId, p_last_four: v.last4, p_aal: aal,
      }), "payroll_sensitive_write");
      if (r.id !== v.id || r.staff_id !== v.staffId || r.field !== v.field) throw new ShapeError("payroll_sensitive_write.id");
    },
    async writeBankAccount(v) {
      if (v.routing.keyId !== v.account.keyId) throw new ShapeError("payroll_bank_account_write.key_id");
      const r = row(await call(service, "payroll_bank_account_write", {
        p_id: v.id, p_actor: v.actorId, p_staff: v.staffId, p_account_type: v.accountType, p_holder: v.holder, p_fingerprint: v.fingerprint, p_key_id: v.account.keyId,
        p_routing_ciphertext: v.routing.ciphertext, p_routing_nonce: v.routing.nonce, p_routing_last_four: v.routing.last4,
        p_account_ciphertext: v.account.ciphertext, p_account_nonce: v.account.nonce, p_account_last_four: v.account.last4, p_aal: aal,
      }), "payroll_bank_account_write");
      if (r.id !== v.id || r.staff_id !== v.staffId) throw new ShapeError("payroll_bank_account_write.id");
      return day(r.hold_until, "payroll_bank_account_write.hold_until");
    },
    async fetchSensitive({ actorId, purpose, fields, staffIds, runId, approvalId }) {
      const data = await call(service, "payroll_sensitive_fetch", { p_actor: actorId, p_purpose: purpose, p_fields: fields, p_staff: staffIds, p_run: runId, p_aal: aal, ...(approvalId === null ? {} : { p_approval: approvalId }) });
      return list(sensitiveValue)(data, "payroll_sensitive_fetch");
    },
    async rotationBatch({ what, keyId, after, limit }) {
      const r = row(await call(service, "payroll_sensitive_rotation_read", { p_what: what, p_key_id: keyId, p_after: after, p_limit: limit }), "rotation");
      return { left: count(r.left, "rotation.left"), rows: list((v, p) => ({ ...sensitiveValue(v, p), fingerprint: orNull(digest)(row(v, p).fingerprint, `${p}.fingerprint`) }))(r.rows, "rotation.rows") };
    },
    async rotationSave(what, rows) {
      return count(row(await call(service, "payroll_sensitive_rotation_write", { p_what: what, p_rows: rows }), "rotation_write").written, "rotation_write.written");
    },
    async runPayments(runId) {
      return runPayments(await call(caller, "payroll_payments_read", { p_run: runId }));
    },
    async markSent(fileId, sentOn) {
      const r = row(await call(caller, "payroll_file_sent", { p_file: fileId, p_sent_on: sentOn }), "file_sent");
      if (r.id !== fileId) throw new ShapeError("file_sent.id");
      return day(r.sent_on, "file_sent.sent_on");
    },
    async exportApproval({ actorId, kind, period, draft }) {
      return orNull((v, p): ExportApproval => ({ id: uuid(row(v, p).id, `${p}.id`), approvedBy: uuid(row(v, p).approved_by, `${p}.approved_by`) }))(
        await call(service, "payroll_export_approval_read", { p_actor: actorId, p_kind: kind, p_period: period, p_draft: draft, p_aal: aal }), "export_approval");
    },
    async liabilities(year) {
      return list((v, p): LiabilityRow => {
        const r = row(v, p);
        const content = liability(r.content, `${p}.content`);
        const counts = !flag(r.superseded, `${p}.superseded`) && !flag(r.paid_outside, `${p}.paid_outside`);
        return {
          id: text(String(r.id ?? ""), `${p}.id`), runId: uuid(r.run_id, `${p}.run_id`), agency: agency(r.agency, `${p}.agency`), payday: day(r.payday, `${p}.payday`), returnPeriodEnd: day(r.return_period_end, `${p}.return_period_end`),
          cents: cents(r.cents, `${p}.cents`), liability: counts ? content : null,
        };
      })(await call(caller, "payroll_liabilities_read", { p_year: year }), "liabilities");
    },
    async ledgerRows(year) {
      return ledgerRows(await call(caller, "payroll_ledger_read", { p_year: year }));
    },
    async employer() {
      return employerRecord(await call(caller, "payroll_employer_read", {}), "employer");
    },
    async contractors() {
      return list((v, p): ContractorRow => {
        const r = row(v, p);
        return {
          contractorId: uuid(r.contractor_id, `${p}.contractor_id`), name: text(r.name, `${p}.name`), active: flag(r.active, `${p}.active`), entityType: text(r.entity_type, `${p}.entity_type`),
          paidThisYearCents: cents(r.paid_this_year_cents, `${p}.paid_this_year_cents`),
        };
      })(await call(caller, "payroll_contractors_read", {}), "contractors");
    },
    async staffNames() {
      return list((v, p) => ({ staffId: uuid(row(v, p).staff_id, `${p}.staff_id`), name: orNull(personName)(row(v, p).name, `${p}.name`) ?? "Unnamed" }))(await call(caller, "payroll_staff_info_read", { p_staff: null }), "staff_info");
    },
    async waitingForMe() {
      return list((v, p): WaitingItem => {
        const r = row(v, p);
        return {
          kind: oneOf(WAITING_KINDS)(r.kind, `${p}.kind`), id: text(r.id, `${p}.id`), version: orNull(count)(r.version, `${p}.version`), payday: orNull(day)(r.payday, `${p}.payday`), staffId: orNull(uuid)(r.staff_id, `${p}.staff_id`),
          name: orNull(personName)(r.name, `${p}.name`), askedBy: orNull(personName)(r.asked_by, `${p}.asked_by`), askedAt: text(r.asked_at, `${p}.asked_at`), totalCents: orNull(cents)(r.total_cents, `${p}.total_cents`),
        };
      })(await call(caller, "payroll_waiting_for_me", {}), "waiting");
    },
    async safety() {
      const r = row(await call(caller, "payroll_safety_read", {}), "safety");
      return {
        inUse: safetyValues(r, "safety"),
        pending: orNull((v, p) => ({ ...safetyValues(v, p), version: count(row(v, p).version, `${p}.version`), canDecide: flag(row(v, p).can_decide, `${p}.can_decide`) }))(r.pending, "safety.pending"),
      };
    },
    async exportRequests() {
      return list((v, p): ExportRequest => {
        const r = row(v, p);
        return {
          id: uuid(r.id, `${p}.id`), fileKind: oneOf(["W2_EFW2", "CO_W2", "CO_UI_WAGES", "CO_FAMLI_WAGES"] as const)(r.kind, `${p}.kind`), period: text(r.period, `${p}.period`), draft: flag(r.draft, `${p}.draft`),
          reason: text(r.reason, `${p}.reason`), expiresAt: text(r.expires_at, `${p}.expires_at`), canDecide: flag(r.can_decide, `${p}.can_decide`),
        };
      })(await call(caller, "payroll_export_requests_read", {}), "export_requests");
    },
    async paymentSetup() {
      return row(await call(caller, "payroll_payment_setup_read", {}), "payment_setup");
    },
    async bankAccounts(staffId) {
      return list((v, p): WaitingAccount => {
        const r = row(v, p);
        return {
          accountId: uuid(r.account_id, `${p}.account_id`), last4: last4(r.last_four, `${p}.last_four`), accountType: text(r.account_type, `${p}.account_type`), holder: text(r.holder, `${p}.holder`),
          holdUntil: orNull(day)(r.hold_until, `${p}.hold_until`), canConfirm: flag(r.can_confirm, `${p}.can_confirm`),
        };
      })(await call(caller, "payroll_bank_accounts_read", { p_staff: staffId }), "bank_accounts");
    },
    async paySplits(staffId) {
      return list((v, p): WaitingSplit => {
        const r = row(v, p);
        return {
          id: uuid(r.id, `${p}.id`), holdUntil: orNull(day)(r.hold_until, `${p}.hold_until`), status: text(r.status, `${p}.status`), canConfirm: flag(r.can_confirm, `${p}.can_confirm`),
          parts: list((x, q) => ({ last4: last4(row(x, q).last_four, `${q}.last_four`), accountType: text(row(x, q).account_type, `${q}.account_type`), rule: splitRule(row(x, q).rule, `${q}.rule`) }))(r.parts, `${p}.parts`),
        };
      })(await call(caller, "payroll_pay_split_read", { p_staff: staffId }), "pay_splits");
    },
    async deductions(staffId) {
      return list((v, p): WaitingDeductions => {
        const r = row(v, p);
        return {
          id: uuid(r.id, `${p}.id`), effectiveFrom: day(r.effective_from, `${p}.effective_from`), reason: orNull(anyText)(r.reason, `${p}.reason`), status: text(r.status, `${p}.status`), canDecide: flag(r.can_decide, `${p}.can_decide`),
          lines: list(deduction)(r.lines, `${p}.lines`).map((d) => ({ kind: d.kind, label: d.label, cents: d.cents, maxDisposableBasisPoints: d.maxDisposableBasisPoints ?? null, noPercentageLimit: d.noPercentageLimit === true })),
        };
      })(await call(caller, "payroll_deductions_read", { p_staff: staffId }), "deductions");
    },
    async approvalRead(runId) {
      const r = row(await call(caller, "payroll_approval_read", { p_period: null, p_run: runId }), "approval");
      const run = row(r.run, "approval.run");
      const approval = orNull(shape({ approved_by: uuid, current: flag }))(r.approval, "approval.approval");
      return {
        runId: uuid(run.id, "approval.run.id"), canApprove: flag(r.can_approve, "approval.can_approve"), problem: orNull(text)(r.problem, "approval.problem"),
        approvedBy: approval?.current ? approval.approved_by : null, frozenBy: orNull(anyText)(run.frozen_by_name, "approval.run.frozen_by_name"),
        changed: flag(r.changed, "approval.changed"), contentHash: text(run.content_hash, "approval.run.content_hash"),
      };
    },
    async calcInputs(actorId, runId) {
      const r = row(await call(service, "payroll_calc_inputs", { p_actor: actorId, p_run: runId, p_aal: aal }), "calc");
      const run = row(r.run, "calc.run");
      const content = row(run.content, "calc.run.content");
      const kind = oneOf(RUN_KINDS)(run.kind, "calc.run.kind");
      const request = row(content.request ?? {}, "calc.run.content.request");
      const contractorPayments = listOrEmpty(frozenContractorPayment)(request.contractors, "calc.run.content.request.contractors");
      const canceledPayments = listOrEmpty(shape<CanceledPayment>({ paymentId: text, contractorId: uuid, payday: day, backupWithholdingCents: count }))(r.canceled_payments, "calc.canceled_payments");
      return {
        runId: uuid(run.id, "calc.run.id"),
        kind,
        correctsRunId: orNull(uuid)(run.corrects_run_id, "calc.run.corrects_run_id"),
        basis: digest(r.basis, "calc.basis"),
        orderProblem: orNull(text)(r.order_problem, "calc.order_problem"),
        laterStubs: kind === "FINAL_PAY" ? list(laterStub)(r.later_stubs, "calc.later_stubs") : [],
        content: runContent(content, "calc.run.content"),
        request,
        approvedStubs: kind === "FIX_MISTAKE" || kind === "EXTERNAL_PAY" ? list((v, p) => paystubAs(row(v, p).role)(row(v, p).stub, `${p}.stub`))(request.records, "calc.run.content.request.records") : [],
        contractorPayments,
        contractorTotals: listOrEmpty(contractorTotals)(r.contractor_totals, "calc.contractor_totals"),
        form1099NecThresholdCents: orNull(count)(request.form1099NecThresholdCents, "calc.run.content.request.form1099NecThresholdCents"),
        internationalTransfers: listOrEmpty(internationalTransfer)(request.internationalTransfers, "calc.run.content.request.internationalTransfers"),
        canceledPayments,
        backupWithholdingCents: contractorPayments.reduce((s, c) => s + c.backupWithholdingCents, 0) - canceledPayments.reduce((s, c) => s + c.backupWithholdingCents, 0),
        approved: flag(r.approved, "calc.approved"),
        written: flag(r.written, "calc.written"),
        setupChecks: list((v, p) => {
          const c = row(v, p);
          return { code: text(c.code, `${p}.code`), staffId: orNull(uuid)(c.staff_id, `${p}.staff_id`), message: text(c.message, `${p}.message`) };
        })(r.setup_checks, "calc.setup_checks"),
        employer: employerSetup(r.employer),
        denverOptFrequency: orNull(oneOf(["MONTHLY", "QUARTERLY"] as const))(r.denver_opt_frequency, "calc.denver_opt_frequency"),
        staff: list(calcStaff)(r.staff, "calc.staff"),
      };
    },
    async writeStubs({ actorId, runId, stubs, liabilities, basis, tables, recalculatedStubIds }) {
      const r = row(await call(service, "payroll_stubs_write", { p_actor: actorId, p_run: runId, p_stubs: stubs, p_liabilities: liabilities, p_aal: aal, p_basis: basis, p_tables: tables, ...(recalculatedStubIds === null ? {} : { p_recalculated_stub_ids: recalculatedStubIds }) }), "receipt");
      return { runId: uuid(r.run_id, "receipt.run_id"), stubs: count(r.stubs, "receipt.stubs"), sha256: digest(r.sha256, "receipt.sha256") };
    },
    async planFreeze({ id, actorId, kind, data }) {
      const r = row(await call(service, "payroll_plan_freeze", { p_id: id, p_actor: actorId, p_kind: kind, p_data: data, p_aal: aal }), "plan_freeze");
      if (r.id !== id) throw new ShapeError("plan_freeze.id");
    },
    async externalFacts(staffId, payday) {
      const [form, ytd, employer, periods] = await Promise.all([
        call(caller, "payroll_tax_profile_read", { p_staff: staffId }), call(caller, "payroll_ytd", { p_year: Number(payday.slice(0, 4)), p_staff: staffId, p_before: payday }),
        call(caller, "payroll_employer_read", {}), call(caller, "payroll_read", {}),
      ]);
      const paydays = listOrEmpty((v, p) => orNull(day)(row(v, p).payday, `${p}.payday`))(row(periods, "payroll_read").periods, "payroll_read.periods");
      return {
        profile: profileSetup(profileOn(row(form, "tax_profile"), staffId, payday)), yearToDate: yearToDate(ytd, "ytd"), employer: employerOn(employerRecord(employer, "employer"), payday),
        firstPayday: paydays.filter((d): d is string => d !== null).sort()[0] ?? null,
      };
    },
    async stubsForRun(runId, year) {
      const data = await call(caller, "payroll_stubs_read", { p_year: year });
      return list((v, p) => row(v, p))(data, "stubs").filter((r) => r.run_id === runId).map((r, i) => paystubAs(r.correction_role)(r.content, `stubs[${i}].content`));
    },
    async stubsForYear(year) {
      return list((v, p): StubRow => {
        const r = row(v, p);
        return {
          stub: paystubAs(r.correction_role)(r.content, `${p}.content`), superseded: flag(r.superseded, `${p}.superseded`), corrected: flag(r.corrected, `${p}.corrected`),
          role: orNull(oneOf(["REVERSAL", "REPLACEMENT"] as const))(r.correction_role, `${p}.correction_role`), runKind: oneOf(RUN_KINDS)(r.run_kind, `${p}.run_kind`),
        };
      })(await call(caller, "payroll_stubs_read", { p_year: year }), "stubs");
    },
    async paymentStatuses(runId) {
      const r = row(await call(caller, "payroll_payments_read", { p_run: runId }), "payments_read");
      return list((v, p) => {
        const f = row(v, p);
        const status = oneOf(["MADE", "SENT", "REPLACED", "VOIDED"] as const)(f.status, `${p}.status`);
        // A sent file that was replaced still went out.
        const sent = status === "SENT" || (status === "REPLACED" && orNull(day)(f.sent_on, `${p}.sent_on`) !== null);
        return list((i, at): PaymentStatus => (sent ? (row(i, at).returned ? "RETURNED" : "SUBMITTED") : status === "MADE" ? "APPROVED" : "CANCELLED"))(f.items, `${p}.items`);
      })(r.files, "payments_read.files").flat();
    },
    async ledger(year) {
      const r = row(await call(caller, "payroll_ledger_read", { p_year: year }), "ledger");
      const standing = shape({ reversed: flag, reverses_id: orNull(uuid) });
      const counts = (s: { reversed: boolean; reverses_id: string | null }) => !s.reversed && s.reverses_id === null;
      const deposits = listOrEmpty((v, p) => ({ ...standing(v, p), runs: list(uuid)(row(v, p).run_ids, `${p}.run_ids`) }))(r.deposits, "ledger.deposits").filter(counts);
      const filings = listOrEmpty((v, p) => ({ ...standing(v, p), agency: text(row(v, p).agency, `${p}.agency`), end: day(row(v, p).period_end, `${p}.period_end`) }))(r.filings, "ledger.filings").filter(counts);
      return {
        depositRunIds: [...new Set(deposits.flatMap((d) => d.runs))],
        filed: {
          quarters: [...new Set(filings.filter((f) => ["IRS_941", "CO_UI", "CO_FAMLI"].includes(f.agency)).map((f) => quarterKey(f.end)))],
          years: [...new Set(filings.filter((f) => ["SSA", "IRS_940"].includes(f.agency)).map((f) => Number(f.end.slice(0, 4))))],
        },
        contractorReturnsFiled: filings.some((f) => f.agency === "IRS_945"),
      };
    },
    async journalPosted(runId) {
      return list(row)(await call(caller, "payroll_accounting_postings_read", { p_run: runId }), "postings").length > 0;
    },
    // Setup nobody has entered comes back null or empty.
    async paymentInputs(actorId, runId) {
      const r = row(await call(service, "payroll_payment_inputs", { p_actor: actorId, p_run: runId, p_aal: aal }), "payments");
      const gone = row(r.taken_back, "payments.taken_back");
      return { ...paymentFacts(r, "payments"), approvalNeeded: maybe(flag)(r.approvalNeeded, "payments.approvalNeeded") ?? null,
        takenBack: { ...takenBack(gone, "payments.taken_back"), afterApproval: takenBack(gone.afterApproval, "payments.taken_back.afterApproval") }, contractorTotals: listOrEmpty(contractorTotals)(r.contractor_totals, "payments.contractor_totals"), paymentStarted: flag(r.payment_started, "payments.payment_started"), sendingAgain: flag(r.sending_again, "payments.sending_again") };
    },
    // Holds no Social Security numbers. Someone without a legal name on file is left out of `people`.
    async filingInputs(actorId, year) {
      const r = row(await call(service, "payroll_filing_inputs", { p_actor: actorId, p_year: year, p_aal: aal }), "filing");
      return {
        stubs: list(eitherPaystub)(r.stubs, "filing.stubs"),
        contractorPayments: listOrEmpty((v, p): FilingInputs["contractorPayments"][number] => {
          const c = row(v, p);
          const sentOn = orNull(day)(c.sentOn, `${p}.sentOn`);
          return {
            paymentId: text(c.paymentId, `${p}.paymentId`), contractorId: uuid(c.contractorId, `${p}.contractorId`), paidOn: day(c.payday, `${p}.payday`), method: oneOf(METHODS)(c.method, `${p}.method`),
            grossCents: count(c.grossCents, `${p}.grossCents`), reportableCents: count(c.reportableCents, `${p}.reportableCents`), backupWithholdingCents: count(c.backupWithholdingCents, `${p}.backupWithholdingCents`),
            netCents: count(c.netCents, `${p}.netCents`), account: null, memo: "", sentOn,
          };
        })(r.contractorPayments, "filing.contractorPayments"),
        unsentPay: listOrEmpty(shape<UnsentPay>({ runId: uuid, payday: day, staffIds: list(uuid) }))(r.unsentPay, "filing.unsentPay"),
        staffInfo: list(staffInfo)(r.staffInfo, "filing.staffInfo"), people: list(filingPerson)(r.people, "filing.people"),
        employer: orNull(filingEmployer)(r.employer, "filing.employer"), settings: employerSetup(r.settings),
      };
    },
    // Refuses (PT409) a second file for the same kind and run or period unless a reason is given, and checks each account again.
    async recordFile(f) {
      const r = row(await call(service, "payroll_file_record", {
        p_id: f.id, p_actor: f.actorId, p_kind: f.kind, p_run: f.runId, p_period: f.period, p_batch_hash: f.batchHash, p_file_name: f.fileName, p_sha256: f.sha256,
        p_replace_reason: f.replaceReason, p_items: f.items, p_aal: aal, p_draft: f.draft, p_confirm_replace: f.confirmReplace,
      }), "file_record");
      if (r.id !== f.id || r.sha256 !== f.sha256) throw new ShapeError("file_record.id");
    },
    async accountingInputs(actorId, source) {
      const r = row(await call(service, "payroll_accounting_inputs", {
        p_actor: actorId, p_run: "runId" in source ? source.runId : null, p_deposit: "depositId" in source ? source.depositId : null, p_aal: aal,
      }), "accounting");
      return {
        stubs: list(eitherPaystub)(r.stubs, "accounting.stubs"), deposit: orNull(deposit)(r.deposit, "accounting.deposit"), mapping: orNull(mapping)(r.mapping, "accounting.mapping"),
        staffInfo: list(staffInfo)(r.staffInfo, "accounting.staffInfo"), version: count(r.version, "accounting.version"),
      };
    },
    async auditDay(date) {
      return auditDay(await call(service, "payroll_audit_day", { p_day: date }), "audit_day");
    },
    async recordAnchor({ date, count: records, lastHash, sentTo }) {
      const r = row(await call(service, "payroll_audit_anchor_record", { p_day: date, p_count: records, p_last_hash: lastHash, p_sent_to: sentTo }), "anchor");
      if (r.day !== date || r.count !== records || r.last_hash !== lastHash) throw new ShapeError("anchor.day");
    },
    async lawRead(year, depositRules) {
      return lawFacts(await call(caller, "payroll_law_read", { p_year: year, p_deposit_rules: depositRules }), "law");
    },
    async lawAuditRead(actorId, year, depositRules) {
      return lawFacts(await call(service, "payroll_law_audit_read", { p_actor: actorId, p_year: year, p_deposit_rules: depositRules, p_aal: aal }), "law");
    },
    async lawSignoff({ id, actorId, year, tablesVersion, keys }) {
      const r = row(await call(service, "payroll_law_signoff", { p_id: id, p_actor: actorId, p_year: year, p_tables_version: tablesVersion, p_aal: aal, p_keys: keys }), "law_signoff");
      if (r.id !== id || r.year !== year) throw new ShapeError("law_signoff.id");
      return { signedOff: flag(r.signed_off, "law_signoff.signed_off") };
    },
    async lawFindingsWrite(findings) {
      const r = row(await call(service, "payroll_law_findings_write", { p_findings: findings }), "law_findings");
      return { received: count(r.received, "law_findings.received"), written: count(r.written, "law_findings.written") };
    },
  };
}
