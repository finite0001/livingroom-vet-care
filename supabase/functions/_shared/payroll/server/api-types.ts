// What each payroll server function takes and answers. Types only: a screen can
// import this file without pulling in any server code.
//
// Every call is a POST of JSON from the staff app, signed in with two-step
// sign-in. Any answer other than 200 is a PayrollErrorResponse.

import type { Agency, Cents, Deduction, DeductionKind, DenverOptInput, DepositTaskStatus, EarningLine, FilingTask, IsoDate, Paystub, TaxAmount, TaxCode, TaxLine } from "../contract.ts";
import type { AgencySiteInstruction } from "../payments/agency-site.ts";
import type { CheckPrintJob } from "../payments/checks.ts";
import type { InternationalTransferItem, PayeeKind, PaymentBatchTotals, PaymentMethod, PaymentPurpose } from "../payments/types.ts";
import type { ClinicYearFacts, LawFinding, ReviewResult, YearChecklist, YearSignoff, YearStatus } from "../lawwatch/readiness.ts";
import type { LawEntry } from "../lawwatch/register.ts";
import type { CorrectionRecord, MinimumWage, NextPaycheck, RecoveryStep } from "../runs/corrections.ts";
import type { AfterTask, Problem, Question, StaffMoney } from "../runs/types.ts";

export interface PayrollProblem {
  code: string;
  /** Plain wording that says what to do. */
  message: string;
  /** Who it is about: a staff or contractor id, or an agency code. Null when it is about the whole request. */
  about: string | null;
  /** In a preview's warnings: the real run will be refused until this is fixed. */
  blocking?: boolean;
}
export interface PayrollErrorResponse {
  error: string;
  code: string;
  problems?: PayrollProblem[];
}
/** A file to save. Decode `base64` to bytes; do not change them, or the recorded hash no longer matches. */
export interface DownloadFile {
  name: string;
  contentType: string;
  base64: string;
}

// ---------- payroll-sensitive ----------

export interface SaveSsnRequest {
  /** A new UUID for each entry; the same one when retrying. */
  requestId: string;
  staffId: string;
  kind: "SSN";
  ssn: string;
}
export interface SaveBankAccountRequest {
  requestId: string;
  /** A staff id or a contractor id. */
  staffId: string;
  kind: "BANK";
  routingNumber: string;
  accountNumber: string;
  accountNumberAgain: string;
  accountType: "CHECKING" | "SAVINGS";
  /** Left out: CONSUMER, a personal account. */
  holder?: "CONSUMER" | "BUSINESS";
}
/** A contractor's employer identification number, given instead of a Social Security number. Refused for staff. */
export interface SaveEinRequest {
  requestId: string;
  /** The contractor's id. */
  staffId: string;
  kind: "EIN";
  /** Nine digits, with or without the dash. */
  ein: string;
}
/** Not for screens. The clinic's scheduled job sends it with the server credential. See rotation.ts for the whole procedure. */
export interface RotateRequest {
  kind: "ROTATE";
  what: "KEYS" | "FINGERPRINTS";
  /** `next` from the answer before. Left out: from the start. */
  after?: string | null;
}
export interface RotateResponse {
  kind: "ROTATE";
  what: "KEYS" | "FINGERPRINTS";
  done: number;
  /** Changed by someone in between. Another round picks them up. */
  skipped: number;
  /** These could not be opened. Their owner has to enter them again. */
  unreadable: number;
  left: number;
  /** Null: this was the last part. */
  next: string | null;
}
export interface SaveEinResponse {
  staffId: string;
  kind: "EIN";
  last4: string;
}
export type SensitiveRequest = SaveSsnRequest | SaveEinRequest | SaveBankAccountRequest;
export interface SaveSsnResponse {
  staffId: string;
  kind: "SSN";
  last4: string;
}
export interface SaveBankAccountResponse {
  staffId: string;
  kind: "BANK";
  last4: string;
  accountType: "CHECKING" | "SAVINGS";
  /** The first day it can be paid, once confirmed. */
  holdUntil: IsoDate;
  next: string;
}
export type SensitiveResponse = SaveSsnResponse | SaveEinResponse | SaveBankAccountResponse;

// ---------- payroll-calculate ----------

export interface CalculateRequest {
  runId: string;
  /** PREVIEW stores nothing. CALCULATE needs an approved run. */
  mode: "PREVIEW" | "CALCULATE";
}
export interface CalculatedPerson {
  staffId: string;
  grossCents: Cents;
  employeeTaxCents: Cents;
  deductionCents: Cents;
  reimbursementCents: Cents;
  netCents: Cents;
  warnings: string[];
  /** The lines behind the totals above, as the paystub will show them. */
  earnings: EarningLine[];
  /** Always all 7 lines, zeros included. */
  employeeTaxes: TaxLine[];
  /** Paid by the clinic on top of gross pay. Always all 8 lines. */
  employerTaxes: TaxLine[];
  deductions: { kind: DeductionKind; label: string; cents: Cents }[];
}
export interface CalculatedRun {
  payday: IsoDate | null;
  totals: {
    people: number;
    grossCents: Cents;
    employeeTaxCents: Cents;
    deductionCents: Cents;
    reimbursementCents: Cents;
    netCents: Cents;
    employerTaxCents: Cents;
  };
  owed: { agency: Agency; cents: Cents }[];
  /** One entry per paystub, so a correction can list a person twice. */
  people: CalculatedPerson[];
}
export interface CalculatePreviewResponse extends CalculatedRun {
  status: "PREVIEW";
  stored: false;
  runId: string;
  approved: boolean;
  notice: string;
  warnings: PayrollProblem[];
}
export interface CalculateStoredResponse extends CalculatedRun {
  status: "CALCULATED";
  stored: true;
  runId: string;
  /** True when it had been calculated before; the stored paystubs were read back. */
  alreadyStored: boolean;
  /** Hash of what was stored. Only the first time. */
  receipt?: string;
  warnings: PayrollProblem[];
}
export type CalculateResponse = CalculatePreviewResponse | CalculateStoredResponse;

interface PlanCorrectionBase {
  mode: "PLAN_CORRECTION";
  /** The run that was wrong. */
  runId: string;
  /** A new UUID. Use it as p_id when freezing the correction; the paystubs carry it. */
  correctionRunId: string;
  /** A few words, without numbers of accounts or people. REVERSE_SENT needs it. */
  reason?: string;
}
/** What someone should have been paid. Anything left out stays as it was. */
export interface CorrectedPay {
  staffId: string;
  earnings?: EarningLine[];
  reimbursementCents?: Cents;
}
export interface PlanUnderpaidRequest extends PlanCorrectionBase {
  mistake: "UNDERPAID";
  people: CorrectedPay[];
  /** Left out: the earliest day that works. */
  payday?: IsoDate | null;
  /** Left out: ACH, which waits the bank's lead time. */
  paymentMethod?: "ACH" | "CHECK";
}
export interface PlanOverpaidRequest extends PlanCorrectionBase {
  mistake: "OVERPAID";
  /** One person at a time. */
  people: [CorrectedPay];
  /** Left out: NEXT_PAYCHECK. */
  method?: "NEXT_PAYCHECK" | "REPAYMENT";
  /** For REPAYMENT. Left out: today. */
  repaymentDate?: IsoDate | null;
  /** For NEXT_PAYCHECK: the paycheck it will come out of. */
  nextPaycheck?: NextPaycheck | null;
  /** The person signed an agreement allowing the deduction. Left out: no. */
  writtenAgreementOnFile?: boolean;
  /** The date on that agreement. It must not be before the written notice. */
  writtenAgreementSignedOn?: IsoDate | null;
  /** The day they were told in writing how much will be taken. */
  writtenNoticeGivenOn?: IsoDate | null;
  minimumWage?: MinimumWage | null;
}
export interface PlanReversalRequest extends PlanCorrectionBase {
  mistake: "REVERSE_SENT";
  reason: string;
}
/**
 * Takes named people out of a run others were paid from, because their payment never went out.
 * Send staffIds for a payroll, paymentIds for a contractor run. Who can be picked: `outstanding` of the
 * payments, except RETURNED. Someone on an unsent check list is fine: the approval voids only their check.
 * Someone in an unsent bank file is refused until that file is canceled.
 */
export interface PlanUnpaidReversalRequest extends PlanCorrectionBase {
  mistake: "REVERSE_UNPAID";
  reason: string;
  staffIds?: string[];
  paymentIds?: string[];
}
export interface CanceledContractorPayment {
  paymentId: string;
  contractorId: string;
  name: string;
  grossCents: Cents;
  backupWithholdingCents: Cents;
  netCents: Cents;
}
export type PlanCorrectionRequest = PlanUnderpaidRequest | PlanOverpaidRequest | PlanReversalRequest | PlanUnpaidReversalRequest;
/** A plan only. Nothing was stored and nobody will be paid or charged from this. */
export interface PlanCorrectionResponse {
  status: "PLAN";
  stored: false;
  runId: string;
  correctionRunId: string;
  mistake: PlanCorrectionRequest["mistake"];
  /** True: `freeze` can be sent for approval. */
  ok: boolean;
  /** True: the CPA has to decide first. */
  markForCpa: boolean;
  name: string;
  /** The payday of the correction. For UNDERPAID, when the difference is paid. */
  payday: IsoDate | null;
  steps: string[];
  questions: Question[];
  /** What stops it, each with what to do. */
  blocks: Problem[];
  warnings: Problem[];
  afterwards: AfterTask[];
  /** The paystubs to approve: a REVERSAL of each wrong one and, unless the pay is undone, its REPLACEMENT. */
  records: CorrectionRecord[];
  /** REVERSE_UNPAID on a contractor run: the payments taken back. `records` is empty then. */
  canceledPayments?: CanceledContractorPayment[];
  payToStaff: StaffMoney[];
  recoverFromStaff: StaffMoney[];
  /** OVERPAID from the next paycheck: how much can come out of it, and what is left. */
  recovery: RecoveryStep | null;
  taxChange: { agency: Agency; cents: Cents; lines: TaxAmount[] }[];
  /** The figures shown. Send them back, unchanged, with SAVE_CORRECTION. Null while it is stopped. */
  expected: ExpectedPlan | null;
  /** What would be frozen, for showing only. The database no longer takes it from a browser: use SAVE_CORRECTION. Null while it is stopped. */
  freeze: {
    kind: "FIX_MISTAKE";
    data: {
      payday: IsoDate;
      period: { starts_on: IsoDate; ends_on: IsoDate };
      /** recalculatedStubIds: every later paycheck of theirs that year, worked out again whether it changed or not. The database refuses a fix that leaves one out. */
      request: { records: CorrectionRecord[]; recalculatedStubIds: string[]; reversesUnpaid?: { staffIds: string[] } | { paymentIds: string[] } };
      reason: string;
      corrects_run_id: string;
    };
  } | null;
}

/** The figures a person saw before saving a plan. The server works the plan out again and refuses if they differ. */
export interface ExpectedPlan {
  /** Covers every line of every paystub. */
  planHash: string;
  payday: IsoDate;
  /** Totals over the paystubs in the plan. For a correction they are the change: reversals count below zero. */
  people: { staffId: string; grossCents: Cents; taxCents: Cents; netCents: Cents }[];
}
type Saving<T extends { mode: string }, M extends string> = T extends unknown ? Omit<T, "mode"> & { mode: M; expected: ExpectedPlan } : never;
/** The same request as the plan, plus the figures shown. The server freezes its own paystubs for a second person to approve. */
export type SaveCorrectionRequest = Saving<PlanCorrectionRequest, "SAVE_CORRECTION">;
/** Pay already made outside this system, exactly as on the old pay stub or check. */
export interface PlanExternalPayRequest {
  mode: "PLAN_EXTERNAL_PAY";
  /** A new UUID: the run it becomes. */
  runId: string;
  staffId: string;
  why: "BEFORE_GO_LIVE" | "HAND_WRITTEN_CHECK";
  /** The check number, for HAND_WRITTEN_CHECK. */
  reference?: string | null;
  payday: IsoDate;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  earnings: EarningLine[];
  deductions: Pick<Deduction, "kind" | "label" | "cents" | "lowers">[];
  reimbursementCents?: Cents;
  /** A tax left out counts as zero. */
  employeeTaxesWithheld: TaxAmount[];
  netPaidCents: Cents;
  taxesAlreadyDeposited: boolean;
  /** Needed when Denver occupational tax applies. */
  denverOpt?: DenverOptInput | null;
  /** A short note for the records. */
  reason?: string | null;
}
export type SaveExternalPayRequest = Saving<PlanExternalPayRequest, "SAVE_EXTERNAL_PAY">;
export interface PlanExternalPayResponse {
  status: "PLAN";
  stored: false;
  runId: string;
  ok: boolean;
  name: string;
  payday: IsoDate;
  steps: string[];
  questions: Question[];
  blocks: Problem[];
  warnings: Problem[];
  /** Tax amounts that differ from what the system figures. */
  differences: { code: TaxCode; enteredCents: Cents; figuredCents: Cents }[];
  afterwards: AfterTask[];
  record: Paystub | null;
  expected: ExpectedPlan | null;
}
export interface SavedPlanResponse {
  status: "SAVED";
  stored: true;
  /** The frozen run. A second person approves it, then it is calculated like any other. */
  runId: string;
  kind: "FIX_MISTAKE" | "EXTERNAL_PAY";
  planHash: string;
}
export type CalculateFunctionRequest = CalculateRequest | PlanCorrectionRequest | SaveCorrectionRequest | PlanExternalPayRequest | SaveExternalPayRequest;
export type CalculateFunctionResponse = CalculateResponse | PlanCorrectionResponse | PlanExternalPayResponse | SavedPlanResponse;

// ---------- payroll-files: payments ----------

export type PaymentFileKind = "BANK_FILE" | "AGENCY_INSTRUCTIONS" | "CHECKS";

export interface PaymentsPreviewRequest {
  kind: "PAYMENTS_PREVIEW";
  runId: string;
}
export interface PreviewPayment {
  idempotencyKey: string;
  purpose: PaymentPurpose;
  payeeKind: PayeeKind;
  payeeId: string;
  payeeName: string;
  method: PaymentMethod;
  /** Null for checks and tax payments. */
  accountLast4: string | null;
  amountCents: Cents;
  effectiveDate: IsoDate;
  tax: { depositId: string; taxPeriodEnd: IsoDate; dueDate: IsoDate; lines: TaxAmount[] } | null;
}
export interface PreviewProblem extends PayrollProblem {
  /** True: no file, or not the file named in `file`, can be made until it is fixed or reviewed. */
  blocking: boolean;
  /** True: a pay manager can clear it with payroll_payment_review(p_payee = about, p_code = code). */
  reviewable: boolean;
  /** The one file it stops. Null: it concerns every file. */
  file: PaymentFileKind | null;
}
export interface PaymentsPreviewResponse {
  kind: "PAYMENTS_PREVIEW";
  runId: string;
  payday: IsoDate;
  /** Pass these two, unchanged, to payroll_payments_approve as p_batch_hash and p_total_cents. */
  batchHash: string;
  totalCents: Cents;
  totals: PaymentBatchTotals;
  /** CURRENT: exactly these payments are approved. OUT_OF_DATE: they changed since; approve again. */
  /** CURRENT also when the payments differ from the approved ones but nothing has to go into a new file. */
  approval: "NONE" | "CURRENT" | "OUT_OF_DATE";
  /** Ask a second person to approve these payments now. */
  approvalNeeded: boolean;
  /** The first day a bank file made today can pay. Null: nothing goes in a bank file, or the bank's lead time is not entered. */
  firstBankFileDate: IsoDate | null;
  /** True when no problem is blocking. The files still need approval CURRENT. */
  ready: boolean;
  /** A returned payment is being sent again, so only that payment is listed. */
  sendingAgain: boolean;
  /** A payment file was already made for this run. */
  paymentStarted: boolean;
  payments: PreviewPayment[];
  internationalTransfers: Omit<InternationalTransferItem, "memo">[];
  /** Everyone was paid, by bank file, check or otherwise, and planned tax payments went out. */
  paymentComplete: boolean;
  outstanding: OutstandingPayment[];
  methods: PayMethod[];
  problems: PreviewProblem[];
  notes: string[];
}

/** What of a run is still to be paid, whichever way each person is paid. */
export interface OutstandingPayment {
  payeeId: string;
  payeeKind: PayeeKind;
  name: string;
  /** Set for a contractor payment. */
  paymentId: string | null;
  /** Null for a transfer abroad, which is in another currency. */
  amountCents: Cents | null;
  /** NOT_IN_A_FILE, NOT_SENT, RETURNED or NOT_RECORDED. */
  problem: string;
  /** The same in plain words. */
  reason: string;
}
export interface PayMethod {
  staffId: string;
  name: string;
  /** What was asked for when the run was made. Null: nobody was asked. */
  requested: "ACH" | "CHECK" | null;
  /** What will be used. */
  method: "ACH" | "CHECK";
  /** Why it differs. Null when it does not. */
  reason: string | null;
}
/** "I uploaded this file", or handed over these checks. FILE_NOT_CURRENT: another file took its place; problems[0].about is that file's id. */
export interface MarkSentRequest {
  kind: "MARK_SENT";
  runId: string;
  fileId: string;
  /** Checks: the day they were handed over, needed, and in the payday's year (WRONG_YEAR if not). A bank file: left out means today, and any year is fine. */
  sentOn?: IsoDate | null;
}
export interface MarkSentResponse {
  kind: "MARK_SENT";
  runId: string;
  fileId: string;
  /** Only a record of when it went out. The payday decides the tax year. */
  sentOn: IsoDate;
  payday: IsoDate | null;
  paymentComplete: boolean;
  outstanding: OutstandingPayment[];
}

export interface PaymentFileRequest<K extends PaymentFileKind = PaymentFileKind> {
  kind: K;
  runId: string;
  /** The approved hash. */
  batchHash: string;
  /** Needed when this file was made before. It may not hold four digits in a row. */
  replaceReason?: string | null;
  /** True: the person checked that the earlier file was not sent. Needed after a FILE_HANDED_OUT refusal. */
  notSent?: boolean;
}
export type BankFileRequest = PaymentFileRequest<"BANK_FILE">;
export type AgencyInstructionsRequest = PaymentFileRequest<"AGENCY_INSTRUCTIONS">;
export type ChecksRequest = PaymentFileRequest<"CHECKS">;
/** What is in the bank file, to read before uploading it. The same facts as NachaSummary in payments/. */
export interface BankFileSummary {
  totalCreditCents: Cents;
  totalDebitCents: Cents;
  balanced: boolean;
  batches: {
    batchNumber: number;
    standardEntryClass: "PPD" | "CCD";
    entryDescription: string;
    effectiveDate: IsoDate;
    creditCents: Cents;
    debitCents: Cents;
    lines: { idempotencyKey: string | null; payeeName: string; accountLast4: string; amountCents: Cents; kind: "CREDIT" | "PRENOTE" | "OFFSET_DEBIT"; traceSequence: string; addenda: string | null }[];
  }[];
  /** Payments that are not in this file, and why. */
  leftOut: { idempotencyKey: string; payeeName: string; reason: string }[];
  /** Short lines a person can read. */
  text: string[];
}
/** Every file that was made. Recording it also records that it was handed to the person who asked. */
interface MadeFile {
  /** Pass to MARK_SENT once it was uploaded or handed over. */
  fileId: string;
  handedOutAt: string;
}
export interface BankFileResponse extends MadeFile {
  kind: "BANK_FILE";
  runId: string;
  sha256: string;
  file: DownloadFile;
  summary: BankFileSummary;
  warnings: PayrollProblem[];
}
export interface AgencyInstructionsResponse extends MadeFile {
  kind: "AGENCY_INSTRUCTIONS";
  runId: string;
  sha256: string;
  instructions: AgencySiteInstruction[];
  internationalTransfers: InternationalTransferItem[];
}
export interface ChecksResponse extends MadeFile {
  kind: "CHECKS";
  runId: string;
  sha256: string;
  /** For pre-printed stock: no job holds a routing or account number. The stub lines add up to the check. */
  checks: CheckPrintJob[];
}

// ---------- payroll-files: wage files ----------

export interface YearEndFileRequest {
  kind: "W2_EFW2" | "CO_W2";
  year: number;
  /** A practice file, never to be sent. */
  draft?: boolean;
  replaceReason?: string | null;
}
export interface QuarterlyFileRequest {
  kind: "CO_UI_WAGES" | "CO_FAMLI_WAGES";
  year: number;
  quarter: 1 | 2 | 3 | 4;
  replaceReason?: string | null;
}
export type WageFileRequest = YearEndFileRequest | QuarterlyFileRequest;
export interface WageFileResponse extends MadeFile {
  kind: WageFileRequest["kind"];
  /** "2027" or "2027-Q1". */
  period: string;
  sha256: string;
  draft: boolean;
  /** False: the file's layout is not confirmed by the agency yet. */
  layoutConfirmed: boolean;
  people: number;
  file: DownloadFile;
  checks: { ok: boolean; message: string }[];
  notes: string[];
}

export type FilesRequest = PaymentsPreviewRequest | MarkSentRequest | PaymentFileRequest | WageFileRequest;
export type FilesResponse = PaymentsPreviewResponse | MarkSentResponse | BankFileResponse | AgencyInstructionsResponse | ChecksResponse | WageFileResponse;

// ---------- payroll-accounting ----------

export type AccountingSource = { runId: string; depositId?: undefined } | { depositId: string; runId?: undefined };
export type AccountingFilesRequest = AccountingSource & { action?: "FILES" };
export type QuickBooksPostRequest = AccountingSource & { action: "POST_TO_QUICKBOOKS" };
export type AccountingRequest = AccountingFilesRequest | QuickBooksPostRequest;
export interface AccountingEntry {
  docNumber: string;
  date: IsoDate;
  /** Pass these two to payroll_accounting_posted as p_version and p_mapping_version. */
  version: number;
  mappingVersion: number;
  debitCents: Cents;
  creditCents: Cents;
  /** SHA-256 of the whole journal entry. Pass it, unchanged, to payroll_accounting_posted as p_entry_sha256. Never work it out from this response. */
  entrySha256: string;
}
export interface AccountingFilesResponse extends AccountingEntry {
  /** What this entry leaves out, in plain words. Usually empty. */
  notes: string[];
  lines: { account: string; description: string; debitCents: Cents; creditCents: Cents }[];
  files: { name: string; contentType: string; text: string }[];
}
export interface QuickBooksPostResponse extends AccountingEntry {
  posted: { id: string; alreadyPosted: boolean };
}
export type AccountingResponse = AccountingFilesResponse | QuickBooksPostResponse;

// ---------- payroll-audit-anchor ----------

export interface AuditAnchorRequest {
  /** A Denver day that has ended. Left out: yesterday. */
  date?: IsoDate;
}
export interface AuditAnchorResponse {
  anchor: {
    date: IsoDate;
    count: number;
    totalCount: number;
    firstSeq: number | null;
    lastSeq: number | null;
    lastHash: string;
    subject: string;
    body: string;
  };
  /** Whether this call emailed it. Only the scheduled job does. */
  sent: boolean;
  /** True for the scheduled job: the database kept the count and last hash, and later checks compare the log with them. */
  recorded: boolean;
}

// ---------- payroll-law ----------

export interface LawStatusRequest {
  kind: "STATUS";
  year: number;
}
export interface LawEntryStatus {
  key: string;
  name: string;
  agency: string;
  sourceUrl: string;
  /** The value the system uses, as text. "See source" when it is a form or table with no single value. */
  value: string;
  /** MANUAL: only a person can check it. The other kinds are also watched by a script. */
  checkKind: LawEntry["check"]["kind"];
  /** True: a person checks it every year. False: only when something changed. */
  yearly: boolean;
  done: boolean;
  /** What is left to do. Null when done. */
  todo: string | null;
  /** The newest one for the year. */
  review: { by: string; on: IsoDate; result: ReviewResult; note: string; tablesVersion: string } | null;
}
export type LawSignoff = Pick<YearSignoff, "role" | "signedOn" | "tablesVersion"> & { name: string };
export interface LawStatusResponse {
  kind: "STATUS";
  year: number;
  /** The version in the code. Send it as tables_version when saving a review. Null: no tables for that year yet. */
  tablesVersion: string | null;
  status: YearStatus;
  checklist: YearChecklist;
  /** Days a change that can take effect mid-year may wait for a review before paydays stop. */
  graceDays: number;
  /** True: this person can sign the year now. */
  canSign: boolean;
  /** Two people signed the tables in use, at least one of them the clinic's. */
  signedOff: boolean;
  entries: LawEntryStatus[];
  /** The signatures that count. */
  signoffs: LawSignoff[];
  /** `reason`: UPDATED_LATER, PROBLEM_LATER or NEWER_TABLES. */
  voidedSignoffs: (LawSignoff & { reason: string })[];
  /** Open ones, of this year and earlier. `id` is what payroll_law_finding_close takes. */
  findings: (LawFinding & { id: string; name: string })[];
  /** Null when not on record. */
  watcherLastDeliveredOn: IsoDate | null;
  /** The clinic's own yearly facts. What is still open about them is in `status.items`. */
  clinic: Pick<ClinicYearFacts, "coSuiRates" | "federalDepositSchedule" | "famliHeadcount" | "famliEmployerSharePaid"> & {
    depositScheduleConfirmed: boolean;
    depositScheduleConfirmedBy: string | null;
  };
}
export interface LawSignRequest {
  kind: "SIGN";
  year: number;
  /** A new UUID for each signature; the same one when retrying. */
  requestId: string;
}
export interface LawSignResponse {
  kind: "SIGN";
  year: number;
  tablesVersion: string;
  /** False: a second person still has to sign. */
  signedOff: boolean;
}
/** Not for screens. The scheduled tax watcher sends it with the server credential, up to 500 at a time. */
export interface LawFindingsRequest {
  kind: "FINDINGS";
  findings: LawFinding[];
}
export interface LawFindingsResponse {
  kind: "FINDINGS";
  received: number;
  /** Leaves out what was already recorded. */
  written: number;
}
export type LawRequest = LawStatusRequest | LawSignRequest;
export type LawResponse = LawStatusResponse | LawSignResponse;

// ---------- payroll-due: what to pay and file ----------

export interface DueRequest {
  kind: "DUE";
}
/** One tax payment. amountCents = beforeCreditsCents - creditCents, and outstandingCents = amountCents - paidCents, never below zero. */
export interface DuePayment {
  type: "PAY";
  key: string;
  agency: Agency;
  agencyName: string;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  periodLabel: string;
  dueDate: IsoDate;
  startBy: IsoDate;
  status: DepositTaskStatus;
  done: boolean;
  /** Tax on the paydays in the period. */
  beforeCreditsCents: Cents;
  /** Lowered by an earlier correction. Each credit is counted once. */
  creditCents: Cents;
  amountCents: Cents;
  paidCents: Cents;
  outstandingCents: Cents;
  lines: TaxAmount[];
  /** False: the period is still open and the amount can grow. */
  amountFinal: boolean;
  runIds: string[];
  payTo: string;
  how: string;
  sentence: string;
  notes: string[];
}
export interface DueFiling {
  type: "FILE";
  key: string;
  form: string;
  sendTo: string;
  periodStart: IsoDate;
  periodEnd: IsoDate;
  periodLabel: string;
  dueDate: IsoDate;
  done: boolean;
  sentence: string;
  /** What to pass to payroll_ledger_command as agency and form when it was filed. */
  recordAs: { agency: string; form: string };
  task: FilingTask;
}
export interface DueCredit {
  agency: Agency;
  agencyName: string;
  returnPeriodEnd: IsoDate;
  /** Not used by any payment on this list. */
  leftCents: Cents;
  /** True: the return was filed, so it takes an amended return to get this back. */
  needsAmendedReturn: boolean;
}
export interface DueResponse {
  kind: "DUE";
  today: IsoDate;
  payments: DuePayment[];
  /** This year's and last year's, a later year's once it has a payday, and anything older that is still open. */
  filings: DueFiling[];
  credits: DueCredit[];
  /** What could not be worked out, with the amount when tax is owed but its due date is not known. `setup`: something has to be entered first. */
  problems: { message: string; setup: boolean }[];
}
export interface FilingFiguresRequest {
  kind: "FILING_FIGURES";
  /** The year the return is for. */
  year: number;
  /** DueFiling.key. */
  taskId: string;
}
export interface FilingFiguresResponse {
  kind: "FILING_FIGURES";
  year: number;
  taskId: string;
  title: string;
  /** Label and value, ready to show. */
  lines: [string, string][];
  tables: { title: string; headers: string[]; rows: string[][] }[];
  checks: { ok: boolean; message: string }[];
  notes: string[];
}
/** Do the wages agree across the quarterly, state and year-end forms. */
export interface YearChecksRequest {
  kind: "YEAR_CHECKS";
  year: number;
}
export interface YearChecksResponse {
  kind: "YEAR_CHECKS";
  year: number;
  checks: { ok: boolean; message: string }[];
}
export type DueFunctionRequest = DueRequest | FilingFiguresRequest | YearChecksRequest;
export type DueFunctionResponse = DueResponse | FilingFiguresResponse | YearChecksResponse;

// ---------- payroll-approvals: one waiting item with its figures ----------

/** `kind` and `id` exactly as payroll_waiting_for_me() gave them. */
export interface WaitingItemRequest {
  kind: "RUN" | "PAYMENTS" | "PAYMENT_SETUP" | "AGENCY_SETUP" | "SAFETY" | "BANK_ACCOUNT" | "PAY_SPLIT" | "DEDUCTIONS" | "LAW_CHALLENGE" | "EXPORT";
  id: string;
}
interface WaitingBase {
  id: string;
  /** Pass back when deciding, where the decision takes one. */
  version: number | null;
  /** Whom it is about, for an account, a split or deductions. */
  staffId: string | null;
  name: string | null;
  askedBy: string | null;
  askedAt: string;
}
/** How much goes to an account: a set amount, a share in hundredths of a percent, or what is left. */
export type PayShare = { kind: "FIXED"; cents: Cents } | { kind: "PERCENT"; basisPoints: number } | { kind: "REMAINDER" };
/** Setup values as saved. Bank and tax numbers are cut to their last four. */
export type SetupValues = Record<string, unknown>;
export interface SafetySettings {
  bankHoldDays: number | null;
  sensitiveRetentionDays: number | null;
}
export type WaitingItemResponse = WaitingBase & (
  /** Approve with payroll_approve, then ask payroll-calculate to CALCULATE. */
  | { kind: "RUN"; contentHash: string; preview: CalculateResponse }
  /** Approve with payroll_payments_approve and the preview's batchHash and totalCents. */
  | { kind: "PAYMENTS"; preview: PaymentsPreviewResponse }
  | { kind: "PAYMENT_SETUP" | "AGENCY_SETUP"; proposed: SetupValues; inUse: SetupValues | null }
  | { kind: "BANK_ACCOUNT"; account: { last4: string; accountType: string; holder: string; holdUntil: IsoDate | null } }
  | { kind: "PAY_SPLIT"; holdUntil: IsoDate | null; parts: { last4: string; accountType: string; rule: PayShare }[] }
  | { kind: "DEDUCTIONS"; effectiveFrom: IsoDate; reason: string | null; lines: { kind: string; label: string; cents: Cents; maxDisposableBasisPoints: number | null; noPercentageLimit: boolean }[] }
  /** Decide with payroll_safety_decide and `version`. Days; null where nothing was ever entered. */
  | { kind: "SAFETY"; proposed: SafetySettings; inUse: SafetySettings }
  /** Decide with payroll_law_challenge_decide: CONFIRMED takes the year's signatures away, DISMISSED needs a note. */
  | { kind: "LAW_CHALLENGE"; year: number; key: string; valueName: string; valueInUse: string; sourceUrl: string | null; result: "UPDATED" | "PROBLEM"; note: string }
  /** Decide with payroll_export_decide. No number from the file is shown. */
  | { kind: "EXPORT"; fileKind: "W2_EFW2" | "CO_W2" | "CO_UI_WAGES" | "CO_FAMLI_WAGES"; period: string; draft: boolean; reason: string; expiresAt: string }
);

/** Function name to what it takes and answers. */
export interface PayrollFunctions {
  "payroll-sensitive": { request: SensitiveRequest; response: SensitiveResponse };
  "payroll-calculate": { request: CalculateFunctionRequest; response: CalculateFunctionResponse };
  "payroll-files": { request: FilesRequest; response: FilesResponse };
  "payroll-accounting": { request: AccountingRequest; response: AccountingResponse };
  "payroll-audit-anchor": { request: AuditAnchorRequest; response: AuditAnchorResponse };
  "payroll-law": { request: LawRequest; response: LawResponse };
  "payroll-due": { request: DueFunctionRequest; response: DueFunctionResponse };
  "payroll-approvals": { request: WaitingItemRequest; response: WaitingItemResponse };
}
