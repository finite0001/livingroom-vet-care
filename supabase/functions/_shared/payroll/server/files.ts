// payroll-files: shows what one run would pay, and builds the files a person
// carries to the bank or an agency. Nothing here sends anything. Numbers are decrypted in memory only after every
// other check has passed, and the file is recorded (hash and who took it)
// before its bytes are returned.
//
// Nothing is shown as ready or built for a year whose tax tables are not signed
// now, even when the run was calculated while they were. A file that holds
// Social Security numbers, practice or not, also needs a second person's yes.

import { TAX_LABEL } from "../accounting/index.ts";
import type { EarningKind } from "../contract.ts";
import type { AccountType, BankAccount, CheckPrintJob, CheckStubLine, PaymentBatch, PaymentItem, PaymentProblem } from "../payments/index.ts";
import {
  addBankingDays, AGENCY_NAMES, blockingProblems, buildAgencySiteInstruction, buildCheckPrintJob, buildNachaFile, buildPaymentBatch, checkAgencyAchConfig, checkPaymentRisks, formatCents, isReviewable, last4, MAX_ABOVE_USUAL, sha256Hex,
} from "../payments/index.ts";
import type { Check, StateAccount } from "../filings/index.ts";
import { buildCdorEfw2, buildCoUiWageFile, buildEfw2, buildFamliCsv, cleanStateAccount, coUnemploymentReport, famliReport, unsentCheck, w2Figures } from "../filings/index.ts";
import type { Quarter } from "../schedule/index.ts";
import { formatDate } from "../schedule/index.ts";
import type {
  AgencyInstructionsResponse, BankFileResponse, ChecksResponse, MarkSentResponse, OutstandingPayment, PaymentFileKind, PaymentsPreviewResponse, PreviewPayment, PreviewProblem, WageFileRequest, WageFileResponse,
} from "./api-types.ts";
import { bankCalendar } from "./calendar.ts";
import { checkWithholding } from "./contractors.ts";
import type { FieldKeyring, SensitiveField } from "./crypto.ts";
import { bankFingerprint, cleanAccount, cleanRouting, constantTimeEqual, decrypt, toBase64 } from "./crypto.ts";
import { DbRefusal } from "./db.ts";
import type { FileKind, FilingInputs, PayeeAccount, PaymentInputs, PaymentLimits, PayrollGateway, RunPayments, RecordedItem, SensitiveValue, TakenBack } from "./db.ts";
import type { Body, KeyedDependencies, PayrollCaller, PayrollRequest, RefusalItem } from "./http.ts";
import { checkPaydays } from "./law.ts";
import { ownerOf } from "./rotation.ts";
import { day } from "./shape.ts";
import { createPayrollHandler, denverDate, explain, onlyKeys, Refusal, requireId, requirePayManager } from "./http.ts";

export interface FundingAccount {
  routingNumber: string;
  accountNumber: string;
  accountType: AccountType;
}
export interface FilesDependencies extends KeyedDependencies {
  /** The clinic's own account, from a server secret. Null when not set up. */
  fundingAccount(): FundingAccount | null;
}

export function parseFundingAccount(secret: string | undefined): FundingAccount | null {
  try {
    const v = JSON.parse(secret ?? "") as Partial<FundingAccount>;
    if (v.accountType !== "CHECKING" && v.accountType !== "SAVINGS") return null;
    return { routingNumber: cleanRouting(v.routingNumber), accountNumber: cleanAccount(v.accountNumber), accountType: v.accountType };
  } catch {
    return null;
  }
}

/** The text of an earlier layout may be used for a practice file only. */
const DRAFT_LAYOUT_YEAR = 2026;
const BATCH_KINDS: readonly PaymentFileKind[] = ["BANK_FILE", "AGENCY_INSTRUCTIONS", "CHECKS"];
const FILING_KINDS: readonly WageFileRequest["kind"][] = ["W2_EFW2", "CO_W2", "CO_UI_WAGES", "CO_FAMLI_WAGES"];

const paymentItems = (problems: PaymentProblem[], items: PaymentItem[] = []): RefusalItem[] =>
  problems.map((p) => ({ code: p.code, message: p.message, about: items.find((i) => i.idempotencyKey === p.idempotencyKey)?.payeeId ?? null }));
const bankItems = (batch: PaymentBatch) => batch.items.filter((i) => i.method === "ACH");
/** A tax payment by check has no stored check number or address, so a person writes it. */
const checkItems = (batch: PaymentBatch) => batch.items.filter((i) => i.method === "CHECK" && i.purpose !== "TAX");

function replaceReason(body: Body): string | null {
  if (body.replaceReason === undefined || body.replaceReason === null) return null;
  const reason = typeof body.replaceReason === "string" ? body.replaceReason.trim() : "";
  // The reason is kept in the audit log, so it must not carry a number.
  if (reason.length < 3 || reason.length > 300 || /\d{4,}|\d{3}[- ]\d{2}[- ]\d{4}/.test(reason)) throw new Refusal(400, "BAD_REASON", "Say why the file is being made again, in a few words and without any account numbers.");
  return reason;
}

/** The person looked, and the file being replaced never went to the bank. */
function checkedNotSent(body: Body): boolean {
  if (body.notSent === undefined || typeof body.notSent === "boolean") return body.notSent === true;
  throw new Refusal(400, "BAD_REQUEST", "Say whether you checked that the earlier file was not sent.");
}

function sentDay(body: Body): string | null {
  if (body.sentOn === undefined || body.sentOn === null) return null;
  try {
    return day(body.sentOn, "sentOn");
  } catch {
    throw new Refusal(400, "BAD_DATE", "Choose the day this file was sent.");
  }
}

export function createFilesHandler(deps: FilesDependencies) {
  return createPayrollHandler("payroll-files", deps, async (request) => {
    const { body, caller } = request;
    if (body.kind === "PAYMENTS_PREVIEW") {
      onlyKeys(body, ["kind", "runId"]);
      const runId = requireId(body, "runId");
      // The database decides who may look: a pay manager, or an administrator who has to be the second person.
      return await paymentsPreview(deps, request, runId);
    }
    if (body.kind === "MARK_SENT") {
      onlyKeys(body, ["kind", "runId", "fileId", "sentOn"]);
      const runId = requireId(body, "runId");
      const fileId = requireId(body, "fileId");
      await requirePayManager(caller);
      return await markSent(caller, runId, fileId, sentDay(body));
    }
    const paying = BATCH_KINDS.find((k) => k === body.kind);
    if (paying) {
      onlyKeys(body, ["kind", "runId", "batchHash", "replaceReason", "notSent"]);
      const runId = requireId(body, "runId");
      if (typeof body.batchHash !== "string" || !/^[0-9a-f]{64}$/.test(body.batchHash)) throw new Refusal(400, "BAD_REQUEST", "Open the approved payments again, then try again.");
      const reason = replaceReason(body);
      await requirePayManager(caller);
      return await paymentFile(deps, request, paying, runId, body.batchHash, reason, checkedNotSent(body));
    }
    const filing = FILING_KINDS.find((k) => k === body.kind);
    if (filing) {
      onlyKeys(body, ["kind", "year", "quarter", "draft", "replaceReason"]);
      const reason = replaceReason(body);
      await requirePayManager(caller);
      return await filingFile(deps, request, filing, reason);
    }
    throw new Refusal(400, "BAD_REQUEST", "Choose which file to make.");
  });
}

const kept = ({ runId, idempotencyKey, purpose, payeeKind, payeeId, method, accountId, accountFingerprint, amountCents, effectiveDate }: PaymentItem): RecordedItem =>
  ({ runId, idempotencyKey, purpose, payeeKind, payeeId, method, accountId, accountFingerprint, amountCents, effectiveDate });

async function record(caller: PayrollCaller, file: { kind: FileKind; runId: string | null; period: string | null; batchHash: string | null; fileName: string; reason: string | null; draft?: boolean; notSent?: boolean }, items: PaymentItem[] | null, bytes: Uint8Array, now: Date) {
  const sha256 = sha256Hex(bytes);
  const { reason, draft = false, notSent = false, ...rest } = file;
  const fileId = crypto.randomUUID();
  // This also records that the file was handed to this person, now.
  await caller.gateway.recordFile({ ...rest, id: fileId, actorId: caller.actorId, sha256, replaceReason: reason, draft, confirmReplace: notSent, items: items && items.map(kept) });
  return { fileId, sha256, handedOutAt: now.toISOString() };
}

// ---------- Payments ----------

/**
 * The payments of one run, from stored records. The preview a person approves
 * and every file are built here, so the same records always give the same hash.
 */
function buildBatch(inputs: PaymentInputs, runId: string): { batch: PaymentBatch; notes: string[] } {
  if (inputs.runId !== runId) throw new Refusal(409, "WRONG_RUN", "A different run came back. Refresh and try again.");
  if (!inputs.approved) throw new Refusal(409, "NOT_APPROVED", "Approve this run first.");
  if (!inputs.written) throw new Refusal(409, "NOT_CALCULATED", "Calculate this run first.");
  // A correction pays only its listed differences, and pay recorded from outside was already paid. Their paystubs must never be paid here.
  const stubs = inputs.kind === "FIX_MISTAKE" || inputs.kind === "EXTERNAL_PAY" ? [] : inputs.stubs;
  const abroad = new Set(inputs.internationalTransfers.map((t) => t.contractorId));
  const notes: string[] = [];
  const contractorPayments = inputs.contractorPayments.filter((c) => {
    if (c.method === "CARD_OR_PAYMENT_APP") notes.push(`${c.displayName}: paid by card or payment app, so nothing is sent from here.`);
    // Listed as a transfer abroad instead. One with no transfer stays, and is refused by name.
    return c.method !== "CARD_OR_PAYMENT_APP" && !(c.method === "INTERNATIONAL_TRANSFER" && abroad.has(c.contractorId));
  }).map((c) => (inputs.sendingAgain ? { ...c, paymentId: `${c.paymentId}:reissue-${c.paidOn}` } : c)); // the bank must not take it for the payment that came back
  const built = explain("CANNOT_BUILD", () => buildPaymentBatch({
    runId, stubs, staff: inputs.staff, contractorPayments, taxDeposits: inputs.taxDeposits,
    staffCorrections: inputs.staffCorrections, reissues: inputs.reissues,
    internationalTransfers: inputs.internationalTransfers.map((t) => ({ ...t, service: t.service || (inputs.transferService ?? "") })),
  }));
  if (!built.ok) throw new Refusal(409, "CANNOT_BUILD", "These payments cannot be made yet. Fix each item.", paymentItems(built.problems));
  return { batch: built.batch, notes: [...notes, ...built.notes] };
}

/** Every payday a run touches: its own and those on its paystubs. */
const paydaysIn = (inputs: PaymentInputs) => (inputs.kind === "SKIP" ? [] : [inputs.payday, ...inputs.stubs.map((s) => s.payday)]);

/** The run's payments without some that were taken back. */
const without = (inputs: PaymentInputs, gone: TakenBack): PaymentInputs => ({
  ...inputs, stubs: inputs.stubs.filter((s) => !gone.staffIds.includes(s.staffId)),
  contractorPayments: inputs.contractorPayments.filter((c) => !gone.paymentIds.includes(c.paymentId)), internationalTransfers: inputs.internationalTransfers.filter((t) => !gone.paymentIds.includes(t.paymentId)),
});

interface RunBatch {
  /** What the approval covers, by hash and total. */
  batch: PaymentBatch;
  /** What may still be paid: the same, less anything taken back since. Every file and total shown comes from this. */
  pay: PaymentBatch;
  /** In `batch` but taken back. */
  gone: Set<string>;
  notes: string[];
}
/** Taking someone's pay back removes payments and changes none, so an approval from before it still covers the rest. */
function runBatch(inputs: PaymentInputs, runId: string): RunBatch {
  const { takenBack, approval } = inputs;
  const { batch: pay, notes } = buildBatch(without(inputs, takenBack), runId);
  const { afterApproval: since } = takenBack;
  if (approval && approval.batchHash !== pay.hash && since.staffIds.length + since.paymentIds.length > 0) {
    const before = { staffIds: takenBack.staffIds.filter((id) => !since.staffIds.includes(id)), paymentIds: takenBack.paymentIds.filter((id) => !since.paymentIds.includes(id)) };
    let batch: PaymentBatch | null = null;
    try {
      batch = buildBatch(without(inputs, before), runId).batch;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error; // it cannot be matched, so the payments are approved again
    }
    if (batch && batch.hash === approval.batchHash && batch.totals.totalCents === approval.totalCents) {
      const left = new Set(pay.items.map((i) => i.idempotencyKey));
      return { batch, pay, gone: new Set(batch.items.map((i) => i.idempotencyKey).filter((k) => !left.has(k))), notes };
    }
  }
  return { batch: pay, pay, gone: new Set(), notes };
}

/** Payments of the batch that already went out and did not come back: the same payment, or everything the person is owed another way. */
function sentKeys({ pay }: RunBatch, inputs: PaymentInputs, state: RunPayments): Set<string> {
  if (inputs.sendingAgain) return new Set(); // only what came back is listed then
  const sent = new Map(state.files.flatMap((f) => f.items).filter((i) => i.sent).map((i) => [i.key, i]));
  const sum = (items: { payeeId: string; amountCents: number }[], payeeId: string) => items.filter((i) => i.payeeId === payeeId).reduce((t, i) => t + i.amountCents, 0);
  return new Set(pay.items.filter((i) => sent.get(i.idempotencyKey)?.amountCents === i.amountCents || (i.payeeKind !== "AGENCY" && sum([...sent.values()], i.payeeId) === sum(pay.items, i.payeeId))).map((i) => i.idempotencyKey));
}

/** Refuses unless the payments are exactly what was approved and nothing about the ones still to go out needs a look. */
function approvedBatch(inputs: PaymentInputs, runId: string, batchHash: string, today: string, kind: PaymentFileKind, state: RunPayments): RunBatch & { sent: Set<string>; settled: Set<string>; approval: { batchHash: string; totalCents: number }; limits: PaymentLimits } {
  const run = runBatch(inputs, runId);
  const { batch, gone } = run;
  const { limits, approval } = inputs;
  if (!approval) throw new Refusal(409, "PAYMENTS_NOT_APPROVED", "Approve these payments first.");
  if (batch.hash !== approval.batchHash) throw new Refusal(409, "APPROVE_AGAIN", "These payments changed after they were approved. Check them, then ask a second person to approve them again.");
  if (batchHash !== approval.batchHash) throw new Refusal(409, "APPROVAL_HASH_MISMATCH", "These are not the payments that were approved. Refresh and try again.");
  if (!limits) throw new Refusal(409, "LIMITS_NOT_SET_UP", "Set the payment safety limits first, and have them approved.");
  const sent = sentKeys(run, inputs, state);
  // Only a check list leaves out what was sent. Any other file is checked in full.
  const settled = new Set([...gone, ...(kind === "CHECKS" ? sent : [])]);
  const blocking = blockingProblems(checkPaymentRisks({ batch, ...riskRule(inputs, limits, approval, today), settledKeys: settled }));
  if (blocking.length > 0) throw new Refusal(409, "RISK_CHECK", "Look at each item before any money moves.", paymentItems(blocking, batch.items));
  return { ...run, sent, settled, approval, limits };
}

function riskRule(inputs: PaymentInputs, limits: PaymentLimits, approval: { batchHash: string; totalCents: number }, today: string) {
  return {
    approvedBatchHash: approval.batchHash, approvedTotalCents: approval.totalCents, today, calendar: bankCalendar(), history: inputs.history,
    maxOverAverageBasisPoints: limits.maxOverAverageBasisPoints, minHistoryCount: limits.minHistoryCount, reviews: inputs.reviews,
  };
}

/** Every account money would go to: known, unchanged since approval, confirmed, past its hold, and not replaced. */
function checkAccounts(items: PaymentItem[], accounts: PayeeAccount[], now: Date): { ready: PayeeAccount[]; problems: RefusalItem[] } {
  const payable = (a: PayeeAccount) => a.confirmedAt !== null && Date.parse(a.confirmedAt) <= now.getTime() && Date.parse(a.holdUntil) <= now.getTime();
  const problems: RefusalItem[] = [];
  const out = new Map<string, PayeeAccount>();
  for (const item of items) {
    const account = accounts.find((a) => a.accountId === item.accountId);
    const no = (code: string, message: string) => problems.push({ code, message: `${item.payeeName}: ${message}`, about: item.payeeId });
    if (!account || account.ownerId !== item.payeeId) no("MISSING_ACCOUNT", "there is no stored bank account for this payment.");
    else if (account.last4 !== item.accountLast4 || account.fingerprint !== item.accountFingerprint) no("ACCOUNT_CHANGED", "the bank account changed after approval. Approve the payments again.");
    else if (account.confirmedAt === null || Date.parse(account.confirmedAt) > now.getTime()) no("ACCOUNT_NOT_CONFIRMED", `the account ending ${account.last4} is not confirmed. Confirm it with them in person or by phone.`);
    else if (Date.parse(account.holdUntil) > now.getTime()) no("ACCOUNT_ON_HOLD", `the account ending ${account.last4} is new and on hold until ${formatDate(denverDate(new Date(account.holdUntil)))}. Pay by check, or wait.`);
    // Staff accounts are today's, and may be split. A contractor's was chosen when the run was made: only the newest one that can be paid still counts. The list is newest first.
    else if (item.payeeKind === "CONTRACTOR" && accounts.find((a) => a.ownerId === item.payeeId && payable(a)) !== account) no("ACCOUNT_REPLACED", `the account ending ${account.last4} was replaced by a newer one. Make this run again with the new account.`);
    else out.set(account.accountId, account);
  }
  return { ready: [...out.values()], problems };
}

/** The first day a bank file made today can pay. Null when nobody entered the bank's lead time. Same-day files are not used, so it is never today. */
function firstBankDay(inputs: PaymentInputs, today: string): string | null {
  if (inputs.bankLeadDays === null) return null;
  const first = addBankingDays(today, Math.max(1, inputs.bankLeadDays), bankCalendar());
  if (first === null) throw new Refusal(409, "CALENDAR_NOT_COVERED", "The bank holiday list does not reach far enough. Add next year's bank holidays.");
  return first;
}

/** The date on a payment was approved with it, so a date the bank cannot meet is refused, never moved. */
function bankDateProblems(inputs: PaymentInputs, items: PaymentItem[], today: string): RefusalItem[] {
  if (items.length === 0) return [];
  const first = firstBankDay(inputs, today);
  if (first === null) return [{ code: "BANK_LEAD_DAYS_MISSING", message: "Enter how many business days the bank needs before payday, and have it approved.", about: null }];
  return items.filter((i) => i.effectiveDate < first).map((i) => ({
    code: "TOO_LATE_FOR_BANK_FILE", about: i.payeeId,
    message: `${i.payeeName}: the payment is dated ${formatDate(i.effectiveDate)}, but a direct deposit file sent today cannot pay before ${formatDate(first)}. Pay another way, or use a later date.`,
  }));
}

/** Everything a pay manager must see before approving. Reads only; no number is decrypted and no key is touched. */
export async function paymentsPreview(deps: Pick<FilesDependencies, "fundingAccount">, { caller, today, now }: PayrollRequest, runId: string): Promise<PaymentsPreviewResponse> {
  const inputs = await caller.gateway.paymentInputs(caller.actorId, runId);
  const state = await caller.gateway.runPayments(runId);
  const run = runBatch(inputs, runId);
  // Shown and counted: only what may still be paid. The hash is the one the approval covers.
  const { batch: covered, pay: batch, gone, notes } = run;
  // Once a file is out this only shows what was sent.
  if (!inputs.paymentStarted && !inputs.sendingAgain) checkWithholding(inputs, inputs.payday);
  for (const d of inputs.taxDeposits) {
    const lowered = -d.adjustments.reduce((s, a) => s + a.cents, 0);
    if (lowered !== 0) notes.push(`${AGENCY_NAMES[d.agency]}: ${formatCents(lowered)} less, because of an earlier correction.`);
  }
  const { hash: batchHash } = covered;
  const { totals } = batch;
  const { totalCents } = totals;
  const { limits, approval } = inputs;
  const problems: PreviewProblem[] = [];
  const stop = (item: RefusalItem, file: PaymentFileKind | null = null, blocking = true) => problems.push({ ...item, blocking, reviewable: false, file });
  const about = (p: PaymentProblem) => paymentItems([p], batch.items)[0];

  for (const message of (await checkPaydays(caller.gateway, paydaysIn(inputs), today)).refusals) stop({ code: "TAX_YEAR_NOT_READY", message, about: null });

  if (!limits) stop({ code: "LIMITS_NOT_SET_UP", message: "Set the payment safety limits first, and have them approved.", about: null });
  // Without limits the size check cannot run. These stand-ins only turn it off; the problem above still blocks.
  const rule = limits ?? { maxOverAverageBasisPoints: MAX_ABOVE_USUAL, minHistoryCount: Number.MAX_SAFE_INTEGER, agencyConfirmedOnOrAfter: today };
  const settledKeys = new Set([...gone, ...sentKeys(run, inputs, state)]);
  for (const p of checkPaymentRisks({ batch: covered, ...riskRule(inputs, rule, { batchHash, totalCents: covered.totals.totalCents }, today), settledKeys })) {
    problems.push({ ...about(p), blocking: p.blocking, reviewable: isReviewable(p.code), file: null });
  }

  const ach = bankItems(batch);
  for (const p of checkAccounts(ach.filter((i) => i.purpose !== "TAX"), inputs.accounts, now).problems) stop(p, "BANK_FILE");
  for (const p of bankDateProblems(inputs, ach, today)) stop(p, "BANK_FILE");
  if (ach.length > 0 && !inputs.originator) stop({ code: "BANK_NOT_SET_UP", message: "Enter the bank's file settings first, and have them approved.", about: null }, "BANK_FILE");
  if (ach.some((i) => i.purpose === "TAX") && !inputs.ein) stop({ code: "EIN_MISSING", message: "Enter the employer identification number first.", about: null }, "BANK_FILE");
  const sites = batch.items.filter((i) => i.method === "AGENCY_SITE" && i.tax);
  const funding = deps.fundingAccount();
  const needsFunding = (file: PaymentFileKind) => stop({ code: "FUNDING_ACCOUNT_MISSING", message: "The clinic's own bank account is not set up on the server.", about: null }, file);
  if (!funding && ach.length > 0 && inputs.originator?.balanced) needsFunding("BANK_FILE");
  if (!funding && (sites.length > 0 || batch.internationalTransfers.length > 0)) needsFunding("AGENCY_INSTRUCTIONS");
  if (limits) {
    const confirm = { today, confirmedOnOrAfter: limits.agencyConfirmedOnOrAfter };
    for (const i of ach) if (i.tax) for (const p of checkAgencyAchConfig(inputs.agencies[i.tax.agency], AGENCY_NAMES[i.tax.agency], confirm)) stop({ code: p.code, message: p.message, about: i.payeeId }, "BANK_FILE");
    for (const i of sites) {
      const result = buildAgencySiteInstruction(i, inputs.agencySites[i.tax!.agency], funding ? last4(funding.accountNumber) : "0000", confirm);
      if (!result.ok) for (const p of result.problems) stop(about(p), "AGENCY_INSTRUCTIONS");
    }
  }
  for (const i of checkItems(batch)) {
    if (!inputs.checks.find((c) => c.payeeId === i.payeeId)?.checkNumber) stop({ code: "CHECK_NUMBER_MISSING", message: `${i.payeeName}: no check number is entered yet.`, about: i.payeeId }, "CHECKS", false);
  }
  for (const i of batch.items) {
    if (i.method === "CHECK" && i.purpose === "TAX") stop({ code: "WRITE_THIS_CHECK", message: `${i.payeeName}: write this check yourself. It is not in the check file.`, about: i.payeeId }, null, false);
  }

  const matches = approval !== null && approval.batchHash === batchHash && approval.totalCents === covered.totals.totalCents;
  // An open file that holds everyone left needs no new approval.
  const open = state.files.some((f) => f.status === "MADE" || f.status === "SENT");
  const newFile = (!inputs.paymentStarted && !open) || inputs.approvalNeeded === true || state.outstanding.some((o) => o.problem === "NOT_IN_A_FILE" || o.problem === "RETURNED");
  return {
    kind: "PAYMENTS_PREVIEW", runId, payday: inputs.payday, paymentComplete: state.complete, outstanding: outstanding(state),
    methods: inputs.staff.map((s) => ({ staffId: s.staffId, name: s.displayName, requested: s.requestedMethod, method: s.method, reason: s.methodReason })),
    batchHash, totalCents, totals,
    approval: !approval ? "NONE" : matches || !newFile ? "CURRENT" : "OUT_OF_DATE", approvalNeeded: !matches && newFile,
    firstBankFileDate: ach.length > 0 ? firstBankDay(inputs, today) : null,
    ready: !problems.some((p) => p.blocking), sendingAgain: inputs.sendingAgain, paymentStarted: inputs.paymentStarted,
    payments: batch.items.map(({ idempotencyKey, purpose, payeeKind, payeeId, payeeName, method, accountLast4, amountCents, effectiveDate, tax }): PreviewPayment => ({
      idempotencyKey, purpose, payeeKind, payeeId, payeeName, method, accountLast4, amountCents, effectiveDate,
      tax: tax && { depositId: tax.depositId, taxPeriodEnd: tax.taxPeriodEnd, dueDate: tax.dueDate, lines: tax.lines },
    })),
    internationalTransfers: batch.internationalTransfers.map(({ memo: _memo, ...t }) => t), problems, notes,
  };
}

const outstanding = (state: RunPayments): OutstandingPayment[] =>
  state.outstanding.map((o) => ({ ...o, name: o.name ?? (o.payeeKind === "AGENCY" ? AGENCY_NAMES[o.payeeId as keyof typeof AGENCY_NAMES] ?? o.payeeId : "Someone") }));

/** Records that a person sent a file. If another file took its place meanwhile, the refusal names the one that counts. */
async function markSent({ gateway }: PayrollCaller, runId: string, fileId: string, sentOn: string | null): Promise<MarkSentResponse> {
  const before = (await gateway.runPayments(runId)).files.find((f) => f.id === fileId);
  if (!before) throw new Refusal(409, "WRONG_RUN", "This file is not one of this run's payment files. Refresh and try again.");
  if (before.kind === "CHECKS") {
    if (sentOn === null) throw new Refusal(400, "BAD_DATE", "Enter the day these checks were handed over.");
    // The payday decides the tax year, so the checks must change hands in that year. One sent again after the first came back stays in its year.
    const [paid, handed] = [before.payday?.slice(0, 4), sentOn.slice(0, 4)];
    if (paid && paid !== handed && !before.resend) {
      throw new Refusal(409, "WRONG_YEAR", `These checks have a payday in ${paid} but were handed over in ${handed}. Do not mark them. Use "Fix a payroll mistake" to take back the pay that never went out in ${paid}, then pay those people in a new payroll with a payday in ${handed}. The rest of this check list stays.`);
    }
  }
  let day: string;
  try {
    day = await gateway.markSent(fileId, sentOn);
  } catch (error) {
    if (!(error instanceof DbRefusal) || error.code !== "FILE_NOT_CURRENT") throw error;
    const current = (await gateway.runPayments(runId)).files.find((f) => f.kind === before.kind && f.resend === before.resend && (f.status === "MADE" || f.status === "SENT"));
    throw new Refusal(409, "FILE_NOT_CURRENT", error.message, current ? [{ code: "CURRENT_FILE", message: `The current file is ${current.name}.`, about: current.id }] : []);
  }
  const state = await gateway.runPayments(runId);
  return { kind: "MARK_SENT", runId, fileId, sentOn: day, payday: before.payday, paymentComplete: state.complete, outstanding: outstanding(state) };
}

const denverClock = (at: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Denver", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at).replace(":", "");

/** Decrypts the accounts and proves each is the one approved, by last four digits and keyed hash of both numbers. */
async function openAccounts(gateway: PayrollGateway, ring: FieldKeyring, actorId: string, runId: string, accounts: PayeeAccount[]): Promise<Record<string, BankAccount>> {
  if (accounts.length === 0) return {};
  const values = await gateway.fetchSensitive({ actorId, purpose: "BANK_FILE", fields: ["BANK_ROUTING", "BANK_ACCOUNT"], staffIds: [...new Set(accounts.map((a) => a.ownerId))], runId, approvalId: null });
  const out: Record<string, BankAccount> = {};
  for (const account of accounts) {
    const only = accounts.filter((a) => a.ownerId === account.ownerId).length === 1;
    const pick = (field: SensitiveField): SensitiveValue => {
      const found = values.filter((v) => v.staffId === account.ownerId && v.field === field && (v.accountId === null ? only : v.accountId === account.accountId));
      if (found.length !== 1) throw new Refusal(409, "MISSING_ACCOUNT", "A bank account is missing. Enter it again.", [{ code: "MISSING_ACCOUNT", message: `${account.ownerName}: the bank account is not complete. Enter it again.`, about: account.ownerId }]);
      return found[0];
    };
    const open = async (field: SensitiveField) => {
      const value = pick(field);
      const plain = await decrypt(ring, ownerOf(value), value);
      return { plain, matches: plain.slice(-4) === value.last4 };
    };
    const routing = await open("BANK_ROUTING");
    const number = await open("BANK_ACCOUNT");
    const same = constantTimeEqual(await bankFingerprint(ring, routing.plain, number.plain), account.fingerprint);
    if (!same || !routing.matches || !number.matches || last4(number.plain) !== account.last4) {
      throw new Refusal(409, "ACCOUNT_CHANGED", "A bank account is not the one that was approved. No file was made.", [{ code: "ACCOUNT_CHANGED", message: `${account.ownerName}: the stored account does not match the approved one. Enter it again and confirm it.`, about: account.ownerId }]);
    }
    out[account.accountId] = { routingNumber: routing.plain, accountNumber: number.plain, accountType: account.accountType, holder: account.holder };
  }
  return out;
}

async function paymentFile(deps: FilesDependencies, { caller, today, now }: PayrollRequest, kind: PaymentFileKind, runId: string, batchHash: string, reason: string | null, notSent: boolean): Promise<BankFileResponse | AgencyInstructionsResponse | ChecksResponse> {
  const { gateway, actorId } = caller;
  const inputs = await gateway.paymentInputs(actorId, runId);
  const { pay: batch, batch: covered, gone, sent, settled, approval, limits } = approvedBatch(inputs, runId, batchHash, today, kind, await gateway.runPayments(runId));
  const file = { kind, runId, period: null, batchHash, reason, notSent };
  // The run may have been calculated before a signature was taken back or a table changed.
  const { refusals } = await checkPaydays(gateway, paydaysIn(inputs), today);
  if (refusals.length > 0) throw new Refusal(409, "TAX_YEAR_NOT_READY", refusals.join(" "));
  // A payment sent again was checked before it first went out.
  if (!inputs.sendingAgain) checkWithholding(inputs, inputs.payday);

  if (kind === "CHECKS") {
    const items = checkItems(batch).filter((i) => !sent.has(i.idempotencyKey));
    if (items.length === 0) throw new Refusal(409, "NOTHING_TO_SEND", "No payment in this run is by check.");
    const checks = explain("CANNOT_BUILD", () => items.map((item): CheckPrintJob => {
      const setup = inputs.checks.find((c) => c.payeeId === item.payeeId);
      return buildCheckPrintJob({ item, date: item.effectiveDate, checkNumber: setup?.checkNumber ?? null, payeeAddressLines: setup?.addressLines ?? [], stubLines: checkLines(item, inputs) });
    }));
    const recorded = await record(caller, { ...file, fileName: `checks-${inputs.payday}.json` }, items, new TextEncoder().encode(JSON.stringify(checks)), now);
    return { kind, runId, ...recorded, checks };
  }

  const funding = deps.fundingAccount();
  if (kind === "AGENCY_INSTRUCTIONS") {
    const items = batch.items.filter((i) => i.method === "AGENCY_SITE" && i.tax);
    if (items.length === 0 && batch.internationalTransfers.length === 0) throw new Refusal(409, "NOTHING_TO_SEND", "Nothing in this run is paid on an agency site.");
    if (!funding) throw new Refusal(503, "FUNDING_ACCOUNT_MISSING", "The clinic's own bank account is not set up on the server.");
    const problems: PaymentProblem[] = [];
    const instructions = items.flatMap((item) => {
      const result = buildAgencySiteInstruction(item, inputs.agencySites[item.tax!.agency], last4(funding.accountNumber), { today, confirmedOnOrAfter: limits.agencyConfirmedOnOrAfter });
      if (result.ok) return [result.instruction];
      problems.push(...result.problems);
      return [];
    });
    if (problems.length > 0) throw new Refusal(409, "CANNOT_BUILD", "Finish the agency setup first.", paymentItems(problems));
    const answer = { instructions, internationalTransfers: batch.internationalTransfers };
    const recorded = await record(caller, { ...file, fileName: `agency-payments-${inputs.payday}.json` }, items, new TextEncoder().encode(JSON.stringify(answer)), now);
    return { kind, runId, ...recorded, ...answer };
  }

  const ach = bankItems(batch);
  if (ach.length === 0) throw new Refusal(409, "NOTHING_TO_SEND", "No payment in this run goes through the direct deposit file.");
  const { ready: accounts, problems: notReady } = checkAccounts(ach.filter((i) => i.purpose !== "TAX"), inputs.accounts, now);
  if (notReady.length > 0) throw new Refusal(409, "ACCOUNTS_NOT_READY", "Some bank accounts cannot be paid yet.", notReady);
  const late = bankDateProblems(inputs, ach, today);
  if (late.length > 0) throw new Refusal(409, "BANK_DATES", "The bank cannot pay these on time.", late);
  if (!inputs.originator) throw new Refusal(409, "BANK_NOT_SET_UP", "Enter the bank's file settings first, and have them approved.");
  if (inputs.originator.balanced && !funding) throw new Refusal(503, "FUNDING_ACCOUNT_MISSING", "The clinic's own bank account is not set up on the server.");
  if (ach.some((i) => i.purpose === "TAX") && !inputs.ein) throw new Refusal(409, "EIN_MISSING", "Enter the employer identification number first.");
  const marker = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[inputs.bankFilesToday];
  if (!marker) throw new Refusal(409, "TOO_MANY_FILES", "Too many direct deposit files were made today. Try again tomorrow.");
  const ring = deps.keyring();

  const opened = await openAccounts(gateway, ring, actorId, runId, accounts);
  const result = explain("CANNOT_BUILD", () => buildNachaFile({
    batch: covered, leaveOut: gone, risk: { ...riskRule(inputs, limits, approval, today), settledKeys: settled }, originator: { ...inputs.originator!, offsetAccount: inputs.originator!.balanced ? funding : null },
    include: ["NET_PAY", "CONTRACTOR", "TAX"], accounts: opened, agencies: inputs.agencies, taxpayerIds: inputs.ein ? { EIN: inputs.ein } : {},
    agencyConfirmedOnOrAfter: limits.agencyConfirmedOnOrAfter, sameDay: null, fileCreationTime: denverClock(now), fileIdModifier: marker,
  }));
  if (!result.ok) throw new Refusal(409, "CANNOT_BUILD", "The direct deposit file could not be made. Fix each item.", paymentItems(result.problems, batch.items));
  if (sha256Hex(result.bytes) !== result.summary.fileSha256) throw new Refusal(500, "FILE_HASH", "The direct deposit file could not be checked, so it was not made. Ask for help.");
  const recorded = await record(caller, { ...file, fileName: result.fileName }, ach, result.bytes, now);
  return { kind, runId, ...recorded, file: { name: result.fileName, contentType: "text/plain", base64: toBase64(result.bytes) }, summary: result.summary, warnings: paymentItems(result.warnings) };
}

const EARNING_LABELS: Record<EarningKind, string> = {
  REGULAR: "Regular", OVERTIME_BASE: "Overtime", OVERTIME_PREMIUM_FLSA: "Overtime extra half", OVERTIME_PREMIUM_CO: "Colorado overtime extra half", SALARY: "Salary", SICK: "Sick",
  PTO: "Vacation", HOLIDAY: "Holiday", BONUS: "Bonus", COMMISSION: "Commission", ADJUSTMENT: "Adjustment",
};

/** What is printed beside the check. Amounts taken out are below zero, so the lines add up to the check. */
function checkLines(item: PaymentItem, inputs: PaymentInputs): CheckStubLine[] {
  if (item.purpose === "CONTRACTOR") {
    // A payment sent again carries a longer id than the one stored.
    const paid = inputs.contractorPayments.find((c) => c.contractorId === item.payeeId && item.sourceIds.some((id) => id === c.paymentId || id === `${c.paymentId}:reissue-${c.paidOn}`));
    if (!paid) return [{ label: "Amount paid", cents: item.amountCents }];
    return [{ label: "Amount billed", cents: paid.grossCents }, { label: "Backup withholding", cents: -paid.backupWithholdingCents }].filter((l) => l.cents !== 0);
  }
  const stub = inputs.stubs.find((s) => s.staffId === item.payeeId && item.sourceIds.includes(s.stubId) && s.netCents === item.amountCents);
  // A correction pays a difference, not a whole paystub.
  if (!stub || inputs.kind === "FIX_MISTAKE") return [{ label: item.memo || "Amount paid", cents: item.amountCents }];
  return [
    ...stub.earnings.map((e) => ({ label: `${EARNING_LABELS[e.kind]}${e.hours === null ? "" : ` ${e.hours} h`}${e.rateCents === undefined ? "" : ` at ${formatCents(e.rateCents)}`}`, cents: e.cents })),
    ...stub.employeeTaxes.map((t) => ({ label: TAX_LABEL[t.code], cents: -t.cents })),
    ...stub.deductions.map((d) => ({ label: d.label, cents: -d.cents })),
    { label: "Expenses paid back", cents: stub.reimbursementCents },
  ].filter((l) => l.cents !== 0);
}

// ---------- Year-end and quarterly wage files ----------

const PERIOD_ENDS = ["03-31", "06-30", "09-30", "12-31"];

/** Before any number is opened: the period is over and its tax tables are signed, and a second person said yes to this file. Gives the id of that yes. */
async function allowExport({ caller, today }: PayrollRequest, kind: FileKind, period: string, end: string, draft: boolean): Promise<string> {
  if (!draft) {
    if (today <= end) throw new Refusal(409, "PERIOD_NOT_OVER", `This period ends ${formatDate(end)}. Make the file after that, when every payday is in it.`);
    const { refusals } = await checkPaydays(caller.gateway, [end], today);
    if (refusals.length > 0) throw new Refusal(409, "TAX_YEAR_NOT_READY", refusals.join(" "));
  }
  const approval = await caller.gateway.exportApproval({ actorId: caller.actorId, kind, period, draft });
  if (!approval || approval.approvedBy === caller.actorId) throw new Refusal(409, "EXPORT_NOT_APPROVED", "This file holds Social Security numbers. Ask a second person to approve making it first.");
  return approval.id;
}

async function filingFile(deps: FilesDependencies, request: PayrollRequest, kind: WageFileRequest["kind"], reason: string | null): Promise<WageFileResponse> {
  const { body, caller, today, now } = request;
  const { year, quarter } = body;
  const quarterly = kind === "CO_UI_WAGES" || kind === "CO_FAMLI_WAGES";
  if (typeof year !== "number" || !Number.isInteger(year) || year < 2027 || year > 2100) throw new Refusal(400, "BAD_REQUEST", "Choose the year.");
  if (quarterly ? ![1, 2, 3, 4].includes(quarter as number) : quarter !== undefined) throw new Refusal(400, "BAD_REQUEST", quarterly ? "Choose the quarter." : "This file covers the whole year, not a quarter.");
  if (body.draft !== undefined && (typeof body.draft !== "boolean" || quarterly)) throw new Refusal(400, "BAD_REQUEST", "Only the year-end wage files have a practice version.");
  const draft = body.draft === true;

  const inputs = await caller.gateway.filingInputs(caller.actorId, year);
  const report = explain("CANNOT_BUILD", () => wageReport(inputs, kind, year, quarter as Quarter));
  const employer = inputs.employer ? { ...inputs.employer } : null;
  if (!employer) throw new Refusal(409, "EMPLOYER_MISSING", "Enter the clinic's legal name, address and tax numbers first.");
  const needed: Partial<Record<FileKind, [string | null, string]>> = {
    W2_EFW2: [employer.ssaUserId, "the Social Security Business Services Online user ID"],
    CO_W2: [employer.ssaUserId && employer.coWithholdingAccount, "the Social Security user ID and the Colorado withholding account number"],
    CO_UI_WAGES: [employer.coUiAccount, "the Colorado unemployment account number"],
  };
  if (needed[kind] && !needed[kind]![0]) throw new Refusal(409, "EMPLOYER_MISSING", `Employer setup needs ${needed[kind]![1]}.`);
  // Clean the saved numbers now, before anyone's Social Security number is read. The clean one goes in the file.
  const account = (agency: StateAccount, saved: string): string => {
    const clean = cleanStateAccount(agency, saved);
    if (!clean.ok) throw new Refusal(409, "ACCOUNT_NUMBER_WRONG", `${clean.message} Correct it in employer setup.`);
    return clean.value;
  };
  if (kind === "CO_UI_WAGES") employer.coUiAccount = account("CO_UI", employer.coUiAccount!);
  if (kind === "CO_W2") employer.coWithholdingAccount = account("CO_WITHHOLDING", employer.coWithholdingAccount!);
  if (kind === "CO_FAMLI_WAGES") employer.coFamliId = employer.coFamliId?.trim() ? account("CO_FAMLI", employer.coFamliId) : null;
  if (report.staffIds.length === 0) throw new Refusal(409, "NOTHING_TO_REPORT", "Nobody was paid in this period. A zero report is entered on the agency's site.");

  const people = report.staffIds.map((id) => inputs.people.find((p) => p.staffId === id));
  const problems: RefusalItem[] = [];
  report.staffIds.forEach((id, i) => {
    if (!people[i]) problems.push({ code: "NAME_MISSING", message: "A person paid in this period has no legal name on file.", about: id });
    else if (!quarterly && !people[i]!.address) problems.push({ code: "ADDRESS_MISSING", message: `${people[i]!.firstName} ${people[i]!.lastName} needs a home address.`, about: id });
  });
  if (problems.length > 0) throw new Refusal(409, "PEOPLE_MISSING", "Finish these records first.", problems);

  const period = quarterly ? `${year}-Q${quarter}` : String(year);
  const approvalId = await allowExport(request, kind, period, `${year}-${PERIOD_ENDS[quarterly ? (quarter as Quarter) - 1 : 3]}`, draft);

  // Last, because every value fetched is logged against the person asking.
  const ring = deps.keyring();
  const values = await caller.gateway.fetchSensitive({ actorId: caller.actorId, purpose: kind, fields: ["SSN"], staffIds: report.staffIds, runId: null, approvalId });
  const ready: (NonNullable<(typeof people)[number]> & { ssn: string })[] = [];
  for (const person of people) {
    const found = values.filter((v) => v.staffId === person!.staffId && v.field === "SSN");
    if (found.length !== 1) problems.push({ code: "SSN_MISSING", message: `${person!.firstName} ${person!.lastName} needs a Social Security number on file.`, about: person!.staffId });
    else ready.push({ ...person!, ssn: await decrypt(ring, ownerOf(found[0]), found[0]) });
  }
  if (problems.length > 0) throw new Refusal(409, "PEOPLE_MISSING", "Finish these records first.", problems);

  const built = explain("CANNOT_BUILD", () => report.build(ready, employer, draft, today));
  // Listed, and never a reason to refuse the file: wages are counted by payday, sent or not.
  const nameOf = (id: string) => { const p = inputs.people.find((x) => x.staffId === id); return p ? `${p.firstName} ${p.lastName}` : "Someone"; };
  const inPeriod = (d: string) => !quarterly || Math.ceil(Number(d.slice(5, 7)) / 3) === quarter;
  const unsent = unsentCheck(inputs.unsentPay.filter((u) => inPeriod(u.payday)).flatMap((u) => u.staffIds.map((id) => ({ who: nameOf(id), payday: u.payday }))), true);
  requireChecks([...report.checks, ...built.checks], built.draft);
  const fileName = `${built.draft ? "DRAFT-DO-NOT-SEND-" : ""}${kind.toLowerCase().replace(/_/g, "-")}-${period}.${kind === "CO_FAMLI_WAGES" || kind === "CO_UI_WAGES" ? "csv" : "txt"}`;
  const bytes = new TextEncoder().encode(built.text);
  const recorded = await record(caller, { kind, runId: null, period, batchHash: null, fileName, reason, draft: built.draft }, null, bytes, now);
  return {
    kind, period, ...recorded, draft: built.draft, layoutConfirmed: built.confirmed && !built.draft, people: ready.length,
    file: { name: fileName, contentType: "text/plain", base64: toBase64(bytes) }, checks: [...report.checks, ...built.checks, unsent], notes: built.notes,
  };
}

function requireChecks(checks: Check[], draft: boolean): void {
  const failed = checks.filter((c) => !c.ok && !(draft && c.message.startsWith("Draft only:")));
  if (failed.length > 0) throw new Refusal(409, "FILE_CHECKS_FAILED", "The file did not pass its checks, so it was not made.", failed.map((c) => ({ code: "FILE_CHECK", message: c.message, about: null })));
}

type ReadyPerson = FilingInputs["people"][number] & { ssn: string };
interface BuiltWageFile {
  text: string;
  draft: boolean;
  confirmed: boolean;
  checks: Check[];
  notes: string[];
}
interface WageReport {
  staffIds: string[];
  checks: Check[];
  build(people: ReadyPerson[], employer: NonNullable<FilingInputs["employer"]>, draft: boolean, today: string): BuiltWageFile;
}

function wageReport(inputs: FilingInputs, kind: FileKind, year: number, quarter: Quarter): WageReport {
  const settings = () => {
    if (!inputs.settings.value) throw new Refusal(409, "SETUP_MISSING", "Employer tax setup is not finished.", inputs.settings.missing.map((what) => ({ code: "EMPLOYER_SETUP_MISSING", message: `Employer tax setup needs ${what}.`, about: null })));
    return inputs.settings.value;
  };
  if (kind === "CO_UI_WAGES") {
    const report = coUnemploymentReport({ stubs: inputs.stubs, year, quarter, rates: settings().coSuiRates });
    return {
      staffIds: report.employees.map((e) => e.staffId), checks: report.checks,
      build: (people, employer) => ({
        draft: false, ...buildCoUiWageFile({ report, employerAccountNumber: employer.coUiAccount!, people, ownerOfficerStaffIds: people.filter((p) => p.ownerOrOfficer).map((p) => p.staffId) }),
      }),
    };
  }
  if (kind === "CO_FAMLI_WAGES") {
    const report = famliReport({ stubs: inputs.stubs, year, quarter, employerSharePaid: settings().famliEmployerSharePaid });
    return {
      staffIds: report.employees.map((e) => e.staffId), checks: report.checks,
      build: (people, employer, _draft, today) => ({
        draft: false,
        ...buildFamliCsv({
          report, employerFein: employer.ein, employerFamliId: employer.coFamliId ?? undefined, employerLegalName: employer.legalName, submissionDate: today, people,
          address: { street1: employer.deliveryAddress, street2: employer.locationAddress, city: employer.city, state: employer.state, zip: employer.zip },
        }),
      }),
    };
  }
  const figures = w2Figures({ stubs: inputs.stubs, year, staff: inputs.staffInfo });
  return {
    staffIds: figures.employees.map((e) => e.staffId), checks: figures.checks,
    build: (people, employer, draft) => {
      const place = { locationAddress: employer.locationAddress, deliveryAddress: employer.deliveryAddress, city: employer.city, state: employer.state, zip: employer.zip };
      const contact = { contactName: employer.contactName, contactPhone: employer.contactPhone, contactEmail: employer.contactEmail };
      const common = {
        taxYear: year, draftLayoutFromYear: draft ? DRAFT_LAYOUT_YEAR : undefined,
        submitter: { ...place, ...contact, ein: employer.ein, userId: employer.ssaUserId!, companyName: employer.legalName },
        employer: { ...place, ...contact, ein: employer.ein, name: employer.legalName },
        employees: people.map((p) => ({
          ...p.address!, figures: figures.employees.find((e) => e.staffId === p.staffId)!, ssn: p.ssn, firstName: p.firstName, middleName: p.middleName, lastName: p.lastName, suffix: p.suffix,
        })),
      };
      if (kind === "W2_EFW2") {
        const file = buildEfw2(common);
        return { text: file.text, draft: file.draft, confirmed: true, checks: file.checks, notes: [...figures.notes, ...file.notes] };
      }
      const file = buildCdorEfw2({ ...common, coloradoAccountNumber: employer.coWithholdingAccount! });
      return { text: file.text, draft: file.checks.some((c) => !c.ok && c.message.startsWith("Draft only:")), confirmed: file.confirmed, checks: file.checks, notes: [...figures.notes, ...file.notes] };
    },
  };
}
