// Check data only: what a printed or mailed check must say. No MICR line and no
// printing here; a mailed-check service plugs in through CheckSender.

import type { Cents, IsoDate } from "../contract.ts";
import type { PaymentItem } from "./types.ts";
import { formatCents, formatLongDate, isIsoDate } from "./util.ts";

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES = ["", " thousand", " million", " billion"];

function underThousand(n: number): string {
  const parts: string[] = [];
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} hundred`);
    n %= 100;
  }
  if (n >= 20) parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ""));
  else if (n > 0) parts.push(ONES[n]);
  return parts.join(" ");
}

/** 123456 -> "One thousand two hundred thirty-four and 56/100 dollars". */
export function amountToWords(cents: Cents): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("A check amount must be a whole number of cents, zero or more.");
  let dollars = Math.floor(cents / 100);
  if (dollars >= 1_000_000_000_000) throw new Error("A check amount must be under one trillion dollars.");
  const groups: string[] = [];
  for (let scale = 0; dollars > 0; scale++) {
    const chunk = dollars % 1000;
    if (chunk > 0) groups.unshift(underThousand(chunk) + SCALES[scale]);
    dollars = Math.floor(dollars / 1000);
  }
  const words = groups.length > 0 ? groups.join(" ") : "zero";
  const fraction = `${String(cents % 100).padStart(2, "0")}/100`;
  return `${words[0].toUpperCase()}${words.slice(1)} and ${fraction} dollars`;
}

export interface CheckStubLine {
  label: string;
  cents: Cents;
}

export interface CheckPrintJob {
  idempotencyKey: string;
  /** Assigned by the caller from the check register; null when a mail service numbers it. */
  checkNumber: string | null;
  payeeName: string;
  /** Mailing address lines, when the check is mailed. */
  payeeAddressLines: string[];
  amountCents: Cents;
  /** "**1,234.56" */
  amountDigits: string;
  amountWords: string;
  date: IsoDate;
  dateText: string;
  memo: string;
  stubLines: CheckStubLine[];
  /**
   * The bank line at the bottom (routing and account number) is already on the
   * check stock. This job never carries those numbers, so plain paper cannot be used.
   */
  micr: "PRE_PRINTED_STOCK";
}

export interface BuildCheckInput {
  item: PaymentItem;
  date: IsoDate;
  checkNumber: string | null;
  payeeAddressLines: string[];
  /** Detail printed on the stub, for example gross, each tax, each deduction, net. */
  stubLines: CheckStubLine[];
}

export function buildCheckPrintJob(input: BuildCheckInput): CheckPrintJob {
  const { item } = input;
  if (item.method !== "CHECK") throw new Error(`${item.payeeName}: this payment is not set to be paid by check.`);
  if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0) throw new Error(`${item.payeeName}: a check must be for more than zero.`);
  if (!isIsoDate(input.date)) throw new Error("The check date is not a valid date.");
  if (!item.payeeName.trim()) throw new Error("The check has no payee name.");
  return {
    idempotencyKey: item.idempotencyKey,
    checkNumber: input.checkNumber,
    payeeName: item.payeeName.trim(),
    payeeAddressLines: input.payeeAddressLines,
    amountCents: item.amountCents,
    amountDigits: `**${formatCents(item.amountCents).slice(1)}`,
    amountWords: amountToWords(item.amountCents),
    date: input.date,
    dateText: formatLongDate(input.date),
    memo: item.memo.slice(0, 60),
    stubLines: input.stubLines,
    micr: "PRE_PRINTED_STOCK",
  };
}

export interface CheckSendReceipt {
  /** The service's own id for the mailed check. */
  providerId: string;
  checkNumber: string | null;
  expectedDeliveryDate: IsoDate | null;
}

/**
 * A service that prints and mails a check for us. No implementation yet.
 * An implementation must pass `job.idempotencyKey` to the service so a retry
 * cannot mail a second check, and must only be called after a person approves.
 */
export interface CheckSender {
  send(job: CheckPrintJob): Promise<CheckSendReceipt>;
  status(providerId: string): Promise<"QUEUED" | "MAILED" | "DEPOSITED" | "CANCELLED" | "RETURNED">;
  cancel(providerId: string): Promise<{ cancelled: boolean; reason: string }>;
}
