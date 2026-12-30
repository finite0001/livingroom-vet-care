// Checks that must pass before a payment file or instruction is built.
// Everything returned is wording a person can read; no numbers beyond last four.

import type { Cents, IsoDate } from "../contract.ts";
import type { BankCalendar } from "./calendar.ts";
import { bankingDay } from "./calendar.ts";
import { hashPaymentBatch } from "./batch.ts";
import type { PaymentBatch, PaymentProblem, PaymentProblemCode } from "./types.ts";
import { formatCents, isIsoDate } from "./util.ts";

export interface PayeeHistory {
  payeeId: string;
  /** Fingerprints of accounts this payee has been paid into successfully before. */
  paidAccountFingerprints: string[];
  /** Total paid to this payee on each recent successful run, newest first. */
  recentAmountsCents: Cents[];
}

/** A person looked at a warning for one payee and chose to go ahead. */
export interface RiskReview {
  payeeId: string;
  code: "NEW_PAYEE" | "ACCOUNT_CHANGED" | "AMOUNT_ABOVE_AVERAGE";
  reviewedBy: string;
}

export interface RiskCheckInput {
  batch: PaymentBatch;
  /** The hash the approver saw and approved. */
  approvedBatchHash: string;
  /** The approved pay-run total, from the run itself and not from this batch. */
  approvedTotalCents: Cents;
  /** Today's date in America/Denver, supplied by the caller. */
  today: IsoDate;
  calendar: BankCalendar;
  history: PayeeHistory[];
  /** Flag a payee when this run is more than this far above their recent average: percent times 100, so 5000 is 50 percent above, 1.5 times the usual. */
  maxOverAverageBasisPoints: number;
  /** Runs of history needed before the average is trusted. */
  minHistoryCount: number;
  reviews: RiskReview[];
  /** Payments that are finished with: already sent, or taken back. They count toward the approved batch and its total, and are not looked at again. */
  settledKeys?: ReadonlySet<string>;
}

const REVIEWABLE: PaymentProblemCode[] = ["NEW_PAYEE", "ACCOUNT_CHANGED", "AMOUNT_ABOVE_AVERAGE"];

/** 1 percent to 10,000 percent above usual. */
export const MIN_ABOVE_USUAL = 100;
export const MAX_ABOVE_USUAL = 1_000_000;

export function checkPaymentRisks(input: RiskCheckInput): PaymentProblem[] {
  const { batch } = input;
  const problems: PaymentProblem[] = [];
  const add = (code: PaymentProblemCode, message: string, key: string | null = null) =>
    problems.push({ code, blocking: true, idempotencyKey: key, message });

  const above = input.maxOverAverageBasisPoints;
  if (!Number.isInteger(above) || above < MIN_ABOVE_USUAL || above > MAX_ABOVE_USUAL) {
    add("INVALID_INPUT", "The unusual-amount check is not set up. In payment settings, enter how many percent above the usual amount to flag, from 1 to 10,000.");
  }
  if (!Number.isInteger(input.minHistoryCount) || input.minHistoryCount < 1) {
    add("INVALID_INPUT", "The unusual-amount check is not set up. In payment settings, enter how many past payments to compare with.");
  }
  if (!isIsoDate(input.today)) add("INVALID_INPUT", "Today's date was not supplied.");

  if (hashPaymentBatch(batch) !== batch.hash || batch.hash !== input.approvedBatchHash) {
    add("APPROVAL_HASH_MISMATCH", "These payments changed after they were approved. Approve them again.");
  }
  const total = batch.items.reduce((a, i) => a + i.amountCents, 0);
  if (total !== input.approvedTotalCents) {
    add("TOTAL_MISMATCH", `The payments add up to ${formatCents(total)}, but the approved total is ${formatCents(input.approvedTotalCents)}.`);
  }

  const settled = (key: string) => input.settledKeys?.has(key) === true;
  const seen = new Set<string>();
  for (const i of batch.items) {
    if (seen.has(i.idempotencyKey)) add("DUPLICATE_KEY", `${i.payeeName} appears twice for the same payment.`, i.idempotencyKey);
    seen.add(i.idempotencyKey);
    if (settled(i.idempotencyKey)) continue;

    if (!Number.isSafeInteger(i.amountCents) || i.amountCents <= 0) {
      add("AMOUNT_OUT_OF_RANGE", `${i.payeeName}: the amount must be more than zero.`, i.idempotencyKey);
    }
    if (!isIsoDate(i.effectiveDate)) {
      add("INVALID_INPUT", `${i.payeeName}: the payment date is not a valid date.`, i.idempotencyKey);
      continue;
    }
    if (i.effectiveDate < input.today) {
      // A person can still be handed a check after payday, and must be: it is late pay. The bank cannot pay on a day that has passed.
      const byHand = i.method === "CHECK" && i.payeeKind !== "AGENCY";
      problems.push({
        code: "DATE_IN_PAST", blocking: !byHand, idempotencyKey: i.idempotencyKey,
        message: byHand ? `${i.payeeName}: the payday ${i.effectiveDate} has passed. Hand over this check as soon as you can.` : `${i.payeeName}: the payment date ${i.effectiveDate} has passed.`,
      });
    } else if (i.method !== "CHECK") {
      const answer = bankingDay(i.effectiveDate, input.calendar);
      if (answer === "NO") add("DATE_NOT_BUSINESS_DAY", `${i.payeeName}: ${i.effectiveDate} is a weekend or bank holiday.`, i.idempotencyKey);
      if (answer === "UNKNOWN") add("CALENDAR_NOT_COVERED", `${i.payeeName}: the bank holiday list does not cover ${i.effectiveDate}.`, i.idempotencyKey);
    }
  }

  const historyById = new Map(input.history.map((h) => [h.payeeId, h]));
  const reviewed = (payeeId: string, code: PaymentProblemCode) => input.reviews.some((r) => r.payeeId === payeeId && r.code === code && r.reviewedBy);
  const people = batch.items.filter((i) => i.payeeKind !== "AGENCY");
  for (const payeeId of new Set(people.filter((i) => !settled(i.idempotencyKey)).map((i) => i.payeeId))) {
    const mine = people.filter((i) => i.payeeId === payeeId);
    const name = mine[0].payeeName;
    const history = historyById.get(payeeId);
    const flag = (code: PaymentProblemCode, message: string) =>
      problems.push({ code, blocking: !reviewed(payeeId, code), idempotencyKey: mine[0].idempotencyKey, message });

    if (!history || history.recentAmountsCents.length === 0) {
      flag("NEW_PAYEE", `${name} has not been paid before. Check the bank details with them directly.`);
      continue;
    }
    for (const i of mine) {
      if (i.method === "ACH" && !settled(i.idempotencyKey) && (!i.accountFingerprint || !history.paidAccountFingerprints.includes(i.accountFingerprint))) {
        flag("ACCOUNT_CHANGED", `${name}: the account ending ${i.accountLast4 ?? "?"} is new or changed since their last payment. Confirm the change with them directly.`);
        break;
      }
    }
    if (history.recentAmountsCents.length >= input.minHistoryCount) {
      const average = history.recentAmountsCents.reduce((a, c) => a + c, 0) / history.recentAmountsCents.length;
      const now = mine.reduce((a, i) => a + i.amountCents, 0);
      if (average > 0 && now * 10000 > average * (10000 + above)) {
        flag("AMOUNT_ABOVE_AVERAGE", `${name}: ${formatCents(now)} is well above their recent average of ${formatCents(Math.round(average))}.`);
      }
    }
  }
  return problems;
}

export function blockingProblems(problems: PaymentProblem[]): PaymentProblem[] {
  return problems.filter((p) => p.blocking);
}

/** True for warnings a named person may review and release. Everything else must be fixed. */
export function isReviewable(code: PaymentProblemCode): boolean {
  return REVIEWABLE.includes(code);
}
