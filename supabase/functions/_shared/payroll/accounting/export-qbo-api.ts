// Request builders for the QuickBooks Online accounting API. Pure: no HTTP.
// Each returns the JSON body, the path, and the request id to send as the
// "requestid" query parameter so a retry cannot create a second record.
// Field names follow Intuit's JournalEntry and Purchase API reference.

import { centsToNumber } from "./money.ts";
import { assertBalanced } from "./journal.ts";
import type { JournalEntry, JournalLine } from "./types.ts";
import { PostingBlockedError } from "./types.ts";

export const PRIVATE_NOTE_MAX = 4000;

export interface QboRef {
  value: string;
  name?: string;
}

export interface QboRequest<Body> {
  method: "POST";
  /** Replace {realmId} with the company id when sending. */
  path: "/v3/company/{realmId}/journalentry" | "/v3/company/{realmId}/purchase";
  /** Send as ?requestid=. Retry with the same id and the same body. */
  requestId: string;
  body: Body;
}

export interface QboJournalEntryBody {
  TxnDate: string;
  DocNumber: string;
  PrivateNote: string;
  Line: {
    DetailType: "JournalEntryLineDetail";
    Amount: number;
    Description: string;
    JournalEntryLineDetail: {
      PostingType: "Debit" | "Credit";
      AccountRef: QboRef;
      ClassRef?: QboRef;
      DepartmentRef?: QboRef;
    };
  }[];
}

export interface QboPurchaseBody {
  PaymentType: "Cash" | "Check";
  AccountRef: QboRef;
  TxnDate: string;
  DocNumber: string;
  PrivateNote: string;
  EntityRef?: QboRef & { type: "Vendor" };
  Line: {
    DetailType: "AccountBasedExpenseLineDetail";
    Amount: number;
    Description: string;
    AccountBasedExpenseLineDetail: { AccountRef: QboRef };
  }[];
}

export interface QboJournalOptions {
  /** Class ids by posting role. Needs class tracking (Plus or Advanced). */
  classIdByRole?: Record<string, string>;
  /** Location id, sent as DepartmentRef. Needs location tracking. */
  locationId?: string;
}

export interface QboPurchaseOptions {
  /** "Cash" for electronic payments (default). "Check" for a paper check. */
  paymentType?: "Cash" | "Check";
  /** Vendor id of the payee, such as the tax agency. Optional. */
  payeeVendorId?: string;
}

function accountRef(line: JournalLine, entry: JournalEntry): QboRef {
  if (!line.account.id) {
    throw new PostingBlockedError(
      "ACCOUNT_NOT_LINKED",
      `Cannot send ${entry.docNumber} to QuickBooks. The account "${line.account.name}" is not linked yet. ` +
        "Link it in payroll accounting settings, or use the import file.",
    );
  }
  return { value: line.account.id, name: line.account.name };
}

function note(entry: JournalEntry): string {
  return entry.memo.slice(0, PRIVATE_NOTE_MAX);
}

/** Body for POST /v3/company/{realmId}/journalentry. */
export function qboJournalEntryRequest(entry: JournalEntry, options: QboJournalOptions = {}): QboRequest<QboJournalEntryBody> {
  assertBalanced(entry);
  return {
    method: "POST",
    path: "/v3/company/{realmId}/journalentry",
    requestId: entry.idempotencyKey,
    body: {
      TxnDate: entry.date,
      DocNumber: entry.docNumber,
      PrivateNote: note(entry),
      Line: entry.lines.map((line) => {
        const detail: QboJournalEntryBody["Line"][number]["JournalEntryLineDetail"] = {
          PostingType: line.debitCents > 0 ? "Debit" : "Credit",
          AccountRef: accountRef(line, entry),
        };
        const classId = options.classIdByRole?.[line.role];
        if (classId) detail.ClassRef = { value: classId };
        if (options.locationId) detail.DepartmentRef = { value: options.locationId };
        return {
          DetailType: "JournalEntryLineDetail",
          Amount: centsToNumber(line.debitCents > 0 ? line.debitCents : line.creditCents),
          Description: line.description,
          JournalEntryLineDetail: detail,
        };
      }),
    },
  };
}

/**
 * Body for POST /v3/company/{realmId}/purchase: one money movement out of the
 * bank (a tax deposit, a net pay debit or a remittance). The entry must have
 * exactly one credit, to the bank. Reversals go as journal entries instead.
 */
export function qboPurchaseRequest(entry: JournalEntry, options: QboPurchaseOptions = {}): QboRequest<QboPurchaseBody> {
  assertBalanced(entry);
  const credits = entry.lines.filter((line) => line.creditCents > 0);
  if (entry.kind === "PAY_RUN" || entry.reverses !== null || credits.length !== 1 || credits[0].role !== "BANK") {
    throw new PostingBlockedError(
      "NOT_A_PAYMENT",
      `Entry ${entry.docNumber} is not a single payment from the bank. Send it as a journal entry.`,
    );
  }
  const body: QboPurchaseBody = {
    PaymentType: options.paymentType ?? "Cash",
    AccountRef: accountRef(credits[0], entry),
    TxnDate: entry.date,
    DocNumber: entry.docNumber,
    PrivateNote: note(entry),
    Line: entry.lines
      .filter((line) => line.debitCents > 0)
      .map((line) => ({
        DetailType: "AccountBasedExpenseLineDetail",
        Amount: centsToNumber(line.debitCents),
        Description: line.description,
        AccountBasedExpenseLineDetail: { AccountRef: accountRef(line, entry) },
      })),
  };
  if (options.payeeVendorId) body.EntityRef = { value: options.payeeVendorId, type: "Vendor" };
  return { method: "POST", path: "/v3/company/{realmId}/purchase", requestId: entry.idempotencyKey, body };
}
