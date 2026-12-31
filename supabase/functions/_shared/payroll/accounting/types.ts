// Accounting export types. Pure types and one error class: no I/O.
// Money is integer cents. Dates are ISO strings (YYYY-MM-DD).
// Journals are summaries. Nothing here carries a name, SSN or bank number.

import type { Cents, DeductionKind, IsoDate, TaxCode } from "../contract.ts";

// The records one entry is made from live in the shared contract.
export type { ContractorPayment, NetPayDebit, Remittance, StaffPayrollInfo, TaxDeposit } from "../contract.ts";

/**
 * Employer-paid tax codes: the contract's EMPLOYER_TAX_CODES. Each one is an
 * expense and a liability. Colorado unemployment is three codes, never one.
 */
export type EmployerTaxCode =
  | "SS_ER"
  | "MED_ER"
  | "FUTA"
  | "CO_SUI_BASE"
  | "CO_SUI_SUPPORT"
  | "CO_SUI_SOLVENCY"
  | "CO_FAMLI_ER"
  | "DEN_OPT_ER";

/**
 * A posting role names what an amount is, not where it goes.
 * The mapping turns a role into one account in the clinic's chart.
 */
export type PostingRole =
  | `WAGES:${string}` // one per staff group; "WAGES:ALL" when not grouped
  | `EMPLOYER_TAX_EXPENSE:${EmployerTaxCode}`
  | `TAX_LIABILITY:${TaxCode}` // includes TAX_LIABILITY:BACKUP_WH for contractor backup withholding
  | "CONTRACTOR_EXPENSE" // contractor pay is never wages
  | `DEDUCTIONS_PAYABLE:${Exclude<DeductionKind, "GARNISHMENT">}`
  | "GARNISHMENTS_PAYABLE"
  | "REIMBURSEMENTS"
  | "NET_PAY_CLEARING"
  | "BANK";

export type LedgerAccountType = "Expense" | "Other Current Liability" | "Bank";

export interface LedgerAccount {
  /** Full account name. Sub-accounts are written "Parent:Sub". */
  name: string;
  /** The accounting system's own id. Needed for the direct connection, not for files. */
  id: string | null;
  type: LedgerAccountType;
}

/** Configuration: which account each role posts to. */
export interface AccountMapping {
  /** Changes whenever the mapping changes, so a posting records which one it used. */
  version: string;
  accounts: Record<string, LedgerAccount>;
}

export type Grouping =
  | { mode: "NONE" }
  | { mode: "BY_STAFF_GROUP"; groupOf: Record<string, string> };

export type EntryKind = "PAY_RUN" | "TAX_DEPOSIT" | "NET_PAY" | "REMITTANCE" | "CONTRACTOR_PAYMENT" | "CONTRACTOR_RUN";

export interface JournalLine {
  role: PostingRole;
  account: LedgerAccount;
  /** Exactly one of these is above zero. */
  debitCents: Cents;
  creditCents: Cents;
  description: string;
}

/** One balanced entry. Never edited after it is made: reverse and replace. */
export interface JournalEntry {
  kind: EntryKind;
  /** At most 21 characters. The same in the import file and the direct connection. */
  docNumber: string;
  /** At most 50 characters. Sent as the request id so a retry cannot post twice. */
  idempotencyKey: string;
  date: IsoDate;
  memo: string;
  sourceType: "pay_run" | "tax_deposit" | "bank_debit" | "remittance" | "contractor_payment" | "contractor_run";
  sourceId: string;
  /** 1 for the first posting; 2 and up for replacements. */
  version: number;
  mappingVersion: string;
  /** Set on a reversal or a replacement: the document it reverses or replaces. */
  reverses: string | null;
  replaces: string | null;
  lines: JournalLine[];
}

/** Thrown when an entry must not be posted. The message is safe to show a person. */
export class PostingBlockedError extends Error {
  code: string;
  missingRoles: string[];
  constructor(code: string, message: string, missingRoles: string[] = []) {
    super(message);
    this.name = "PostingBlockedError";
    this.code = code;
    this.missingRoles = missingRoles;
  }
}
