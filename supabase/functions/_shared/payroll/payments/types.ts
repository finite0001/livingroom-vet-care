// Types for payment instructions. Nothing here moves money. A PaymentBatch is
// safe to store and show: it never holds a full account or routing number.

import type { Agency, Cents, InternationalTransfer, IsoDate, TaxAmount, TaxPaymentMethod } from "../contract.ts";

export type PaymentPurpose = "NET_PAY" | "CONTRACTOR" | "TAX";
export type PayeeKind = "STAFF" | "CONTRACTOR" | "AGENCY";

/** ACH = bank file or bank connection; AGENCY_SITE = a person pays on the agency's own site. */
export type PaymentMethod = TaxPaymentMethod;

/** Tracked by the caller. Not part of the batch hash. */
export type PaymentStatus =
  | "PENDING"
  | "APPROVED"
  | "SUBMITTED"
  | "SETTLED"
  | "RETURNED"
  | "CANCELLED"
  | "FAILED";

export interface TaxPaymentDetail {
  agency: Agency;
  depositId: string;
  /** Last day of the return period this deposit belongs to, not the payment date. */
  taxPeriodEnd: IsoDate;
  dueDate: IsoDate;
  lines: TaxAmount[];
}

export interface PaymentItem {
  /** Stable for the same run, payee, purpose and destination. Safe to send to a bank as a duplicate guard. */
  idempotencyKey: string;
  runId: string;
  purpose: PaymentPurpose;
  payeeKind: PayeeKind;
  /** staffId, contractor id, or the Agency code. */
  payeeId: string;
  payeeName: string;
  method: PaymentMethod;
  /** Reference to the stored destination account. Null for checks and agency payments. */
  accountId: string | null;
  /** Last four digits only. */
  accountLast4: string | null;
  /**
   * Opaque value that changes whenever the stored routing or account number
   * changes (for example a keyed hash made by the database layer). Never the
   * number itself.
   */
  accountFingerprint: string | null;
  amountCents: Cents;
  effectiveDate: IsoDate;
  status: PaymentStatus;
  /** Stub ids, contractor payment ids or liability run ids this item pays. */
  sourceIds: string[];
  memo: string;
  tax: TaxPaymentDetail | null;
}

/**
 * A payment abroad, as an instruction for a person to carry out through the
 * clinic's transfer service. It has no bank account fields and is never a
 * PaymentItem, so it cannot be put in a domestic bank file.
 */
export interface InternationalTransferItem extends InternationalTransfer {
  idempotencyKey: string;
  runId: string;
  status: PaymentStatus;
}

export interface PaymentBatchTotals {
  itemCount: number;
  /** US dollars only: net pay, contractor payments and tax. International transfers are not added in (other currencies). */
  totalCents: Cents;
  netPayCents: Cents;
  contractorCents: Cents;
  taxCents: Cents;
  internationalTransferCount: number;
}

export interface PaymentBatch {
  runId: string;
  /** Domestic payments. The bank file, checks and agency instructions are built from these alone. */
  items: PaymentItem[];
  /** Payments abroad. Never in `items`. Covered by the approval hash. */
  internationalTransfers: InternationalTransferItem[];
  totals: PaymentBatchTotals;
  /** SHA-256 over every field that affects who is paid, how much, how and when. */
  hash: string;
}

export type PaymentProblemCode =
  | "INVALID_INPUT"
  | "APPROVAL_HASH_MISMATCH"
  | "TOTAL_MISMATCH"
  | "DUPLICATE_KEY"
  | "DATE_IN_PAST"
  | "DATE_NOT_BUSINESS_DAY"
  | "CALENDAR_NOT_COVERED"
  | "NEW_PAYEE"
  | "ACCOUNT_CHANGED"
  | "AMOUNT_ABOVE_AVERAGE"
  | "MISSING_ACCOUNT"
  | "INVALID_ACCOUNT"
  | "INVALID_ROUTING"
  | "AGENCY_NOT_CONFIGURED"
  | "AGENCY_NOT_CONFIRMED"
  | "TXP_INVALID"
  | "SAME_DAY_NOT_ALLOWED"
  | "AMOUNT_OUT_OF_RANGE"
  | "NOTHING_TO_SEND";

export interface PaymentProblem {
  code: PaymentProblemCode;
  /** True stops the file or instruction from being built. */
  blocking: boolean;
  idempotencyKey: string | null;
  /** Plain wording for the person approving. Never contains a full account, routing or taxpayer number. */
  message: string;
}

/** A configured value with where it came from and when a person last confirmed it. */
export interface Confirmed<T> {
  value: T;
  source: string;
  /** Null means nobody has confirmed it; payments that need it are refused. */
  confirmedOn: IsoDate | null;
}

export type AccountType = "CHECKING" | "SAVINGS";

/** Full destination details. Passed in only at generation time; never returned. */
export interface BankAccount {
  routingNumber: string;
  accountNumber: string;
  accountType: AccountType;
  /** CONSUMER accounts get PPD entries, BUSINESS accounts get CCD entries. */
  holder: "CONSUMER" | "BUSINESS";
}
