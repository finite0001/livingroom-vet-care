// Account mapping: posting roles -> accounts in the clinic's chart.
// The mapping is configuration. The chart below is a suggestion for the
// accountant to confirm; it holds no clinic facts.

import type { DeductionKind, StaffPayrollInfo, TaxCode } from "../contract.ts";
import { EMPLOYER_TAX_CODES as CONTRACT_EMPLOYER_TAX_CODES } from "../contract.ts";
import { startsLikeFormula } from "./money.ts";
import type {
  AccountMapping,
  EmployerTaxCode,
  Grouping,
  LedgerAccount,
  LedgerAccountType,
  PostingRole,
} from "./types.ts";
import { PostingBlockedError } from "./types.ts";

export const ALL_STAFF_GROUP = "ALL";

/** The contract's employer codes, in the contract's order. */
export const EMPLOYER_TAX_CODES: readonly EmployerTaxCode[] = CONTRACT_EMPLOYER_TAX_CODES as readonly EmployerTaxCode[];

/**
 * Grouping for `journalForRun` from the contract's staff records. A person
 * with no record, or a blank group, blocks the journal there as before.
 */
export function groupingFromStaff(staff: StaffPayrollInfo[]): Grouping {
  const groupOf: Record<string, string> = {};
  for (const person of staff) groupOf[person.staffId] = person.staffGroup;
  return { mode: "BY_STAFF_GROUP", groupOf };
}

export const TAX_LABEL: Record<TaxCode, string> = {
  FIT: "Federal income tax withheld",
  SS_EE: "Social Security, employee",
  SS_ER: "Social Security, employer",
  MED_EE: "Medicare, employee",
  MED_ER: "Medicare, employer",
  ADDL_MED: "Additional Medicare, employee",
  FUTA: "Federal unemployment tax",
  CO_SIT: "State income tax withheld",
  CO_SUI_BASE: "State unemployment premium, base rate",
  CO_SUI_SUPPORT: "State unemployment premium, support surcharge",
  CO_SUI_SOLVENCY: "State unemployment premium, solvency surcharge",
  CO_FAMLI_EE: "Family leave premium, employee",
  CO_FAMLI_ER: "Family leave premium, employer",
  DEN_OPT_EE: "City occupational privilege tax, employee",
  DEN_OPT_ER: "City occupational privilege tax, employer",
  BACKUP_WH: "Backup withholding on contractor payments",
};

const DEDUCTION_LABEL: Record<Exclude<DeductionKind, "GARNISHMENT">, string> = {
  RETIREMENT_PRETAX: "Retirement deductions",
  HEALTH_PRETAX: "Health plan deductions",
  OTHER_POSTTAX: "Other deductions",
};

export function wagesRole(group: string): PostingRole {
  return `WAGES:${group}`;
}

export function deductionRole(kind: DeductionKind): PostingRole {
  return kind === "GARNISHMENT" ? "GARNISHMENTS_PAYABLE" : `DEDUCTIONS_PAYABLE:${kind}`;
}

/** A short name for a role, for messages and line descriptions. */
export function roleLabel(role: string): string {
  const [head, tail = ""] = role.split(":");
  if (head === "WAGES") return tail === ALL_STAFF_GROUP ? "Gross wages" : `Gross wages, ${groupLabel(tail)}`;
  if (head === "EMPLOYER_TAX_EXPENSE") return `${TAX_LABEL[tail as TaxCode] ?? tail} (expense)`;
  if (head === "TAX_LIABILITY") return `${TAX_LABEL[tail as TaxCode] ?? tail} (owed)`;
  if (head === "DEDUCTIONS_PAYABLE") {
    return `${DEDUCTION_LABEL[tail as Exclude<DeductionKind, "GARNISHMENT">] ?? tail} (owed)`;
  }
  if (head === "GARNISHMENTS_PAYABLE") return "Garnishments (owed)";
  if (head === "CONTRACTOR_EXPENSE") return "Contractor payments";
  if (head === "REIMBURSEMENTS") return "Reimbursements";
  if (head === "NET_PAY_CLEARING") return "Net pay clearing";
  if (head === "BANK") return "Bank account";
  return role;
}

function groupLabel(group: string): string {
  const words = group.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words || group;
}

export interface SuggestedAccount {
  role: PostingRole;
  name: string;
  type: LedgerAccountType;
  note: string;
}

/**
 * A suggested chart for a small clinic. The accountant should confirm it
 * before the first posting. Staff groups here are examples; the clinic's own
 * groups are configuration.
 */
export const SUGGESTED_CHART: SuggestedAccount[] = [
  { role: "WAGES:ALL", name: "Payroll Expenses:Wages", type: "Expense", note: "Used when wages are not split by staff group." },
  { role: "WAGES:VETERINARIANS", name: "Payroll Expenses:Wages - Veterinarians", type: "Expense", note: "Example staff group." },
  { role: "WAGES:TECHNICIANS", name: "Payroll Expenses:Wages - Technicians", type: "Expense", note: "Example staff group." },
  { role: "WAGES:FRONT_DESK", name: "Payroll Expenses:Wages - Front Desk", type: "Expense", note: "Example staff group." },
  { role: "WAGES:MANAGEMENT", name: "Payroll Expenses:Wages - Management", type: "Expense", note: "Owner wages may need their own account. Ask the accountant." },
  { role: "EMPLOYER_TAX_EXPENSE:SS_ER", name: "Payroll Expenses:Employer Social Security and Medicare", type: "Expense", note: "" },
  { role: "EMPLOYER_TAX_EXPENSE:MED_ER", name: "Payroll Expenses:Employer Social Security and Medicare", type: "Expense", note: "" },
  { role: "EMPLOYER_TAX_EXPENSE:FUTA", name: "Payroll Expenses:Employer Federal Unemployment", type: "Expense", note: "" },
  { role: "EMPLOYER_TAX_EXPENSE:CO_SUI_BASE", name: "Payroll Expenses:Employer State Unemployment", type: "Expense", note: "" },
  { role: "EMPLOYER_TAX_EXPENSE:CO_SUI_SUPPORT", name: "Payroll Expenses:Employer State Unemployment", type: "Expense", note: "The three parts can share one account or have one each." },
  { role: "EMPLOYER_TAX_EXPENSE:CO_SUI_SOLVENCY", name: "Payroll Expenses:Employer State Unemployment", type: "Expense", note: "Used only in a year the state charges the surcharge." },
  { role: "EMPLOYER_TAX_EXPENSE:CO_FAMLI_ER", name: "Payroll Expenses:Employer Family Leave Premium", type: "Expense", note: "Used only when the employer pays a share." },
  { role: "EMPLOYER_TAX_EXPENSE:DEN_OPT_ER", name: "Payroll Expenses:Employer City Occupational Tax", type: "Expense", note: "Used only when the city tax is switched on." },
  { role: "CONTRACTOR_EXPENSE", name: "Contract Labor", type: "Expense", note: "Contractor pay is not wages. Ask the accountant which account feeds the year-end contractor forms." },
  { role: "REIMBURSEMENTS", name: "Employee Reimbursements", type: "Expense", note: "Or the real expense account, such as mileage." },
  { role: "TAX_LIABILITY:FIT", name: "Payroll Liabilities:Federal Income Tax Withholding", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:SS_EE", name: "Payroll Liabilities:Social Security and Medicare", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:SS_ER", name: "Payroll Liabilities:Social Security and Medicare", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:MED_EE", name: "Payroll Liabilities:Social Security and Medicare", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:MED_ER", name: "Payroll Liabilities:Social Security and Medicare", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:ADDL_MED", name: "Payroll Liabilities:Social Security and Medicare", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:FUTA", name: "Payroll Liabilities:Federal Unemployment", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:CO_SIT", name: "Payroll Liabilities:State Withholding", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:CO_SUI_BASE", name: "Payroll Liabilities:State Unemployment", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:CO_SUI_SUPPORT", name: "Payroll Liabilities:State Unemployment", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:CO_SUI_SOLVENCY", name: "Payroll Liabilities:State Unemployment", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:CO_FAMLI_EE", name: "Payroll Liabilities:Family Leave Premium", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:CO_FAMLI_ER", name: "Payroll Liabilities:Family Leave Premium", type: "Other Current Liability", note: "" },
  { role: "TAX_LIABILITY:DEN_OPT_EE", name: "Payroll Liabilities:City Occupational Tax", type: "Other Current Liability", note: "Used only when the city tax is switched on." },
  { role: "TAX_LIABILITY:DEN_OPT_ER", name: "Payroll Liabilities:City Occupational Tax", type: "Other Current Liability", note: "Used only when the city tax is switched on." },
  { role: "TAX_LIABILITY:BACKUP_WH", name: "Payroll Liabilities:Backup Withholding", type: "Other Current Liability", note: "Tax held back from a contractor payment, paid to the IRS apart from payroll taxes." },
  { role: "GARNISHMENTS_PAYABLE", name: "Payroll Liabilities:Garnishments", type: "Other Current Liability", note: "" },
  { role: "DEDUCTIONS_PAYABLE:RETIREMENT_PRETAX", name: "Payroll Liabilities:Retirement Deductions", type: "Other Current Liability", note: "" },
  { role: "DEDUCTIONS_PAYABLE:HEALTH_PRETAX", name: "Payroll Liabilities:Health Plan Deductions", type: "Other Current Liability", note: "" },
  { role: "DEDUCTIONS_PAYABLE:OTHER_POSTTAX", name: "Payroll Liabilities:Other Deductions", type: "Other Current Liability", note: "" },
  { role: "NET_PAY_CLEARING", name: "Net Pay Clearing", type: "Other Current Liability", note: "Must return to zero after every payday." },
  { role: "BANK", name: "Checking", type: "Bank", note: "The account payroll is paid from." },
];

/** The suggested chart as a mapping with no ids. Good for the import file as is. */
export function suggestedMapping(version = "suggested-1"): AccountMapping {
  const accounts: Record<string, LedgerAccount> = {};
  for (const row of SUGGESTED_CHART) accounts[row.role] = { name: row.name, id: null, type: row.type };
  return { version, accounts };
}

function accountProblem(account: LedgerAccount | undefined): string | null {
  if (!account || typeof account.name !== "string" || account.name.trim() === "") return "no account is set";
  if (startsLikeFormula(account.name)) return "the account name starts with a symbol a spreadsheet would run";
  if (/[\r\n"]/.test(account.name)) return "the account name has a quote mark or a line break";
  if (account.name.split(":").some((part) => part.trim() === "")) return "the account name has an empty part";
  return null;
}

/**
 * Finds the account for every role, or blocks with one message that lists
 * all the roles that still need an account.
 */
export function resolveAccounts(mapping: AccountMapping, roles: PostingRole[]): Map<PostingRole, LedgerAccount> {
  const found = new Map<PostingRole, LedgerAccount>();
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const role of roles) {
    if (found.has(role) || missing.includes(role)) continue;
    const account = mapping.accounts[role];
    const problem = accountProblem(account);
    if (!account || problem === "no account is set") missing.push(role);
    else if (problem) invalid.push(`${roleLabel(role)}: ${problem}`);
    else found.set(role, account);
  }
  if (missing.length > 0) {
    throw new PostingBlockedError(
      "UNMAPPED_ROLE",
      `Cannot post yet. Choose an account for: ${missing.map(roleLabel).join("; ")}. ` +
        "Set it in payroll accounting settings, then try again.",
      missing,
    );
  }
  if (invalid.length > 0) {
    throw new PostingBlockedError("BAD_ACCOUNT_NAME", `Cannot post yet. Fix these accounts: ${invalid.join("; ")}.`);
  }
  return found;
}

/** Every role in the mapping that points at the given role's account. */
export function rolesSharingAccount(mapping: AccountMapping, role: PostingRole): string[] {
  const target = mapping.accounts[role];
  if (!target) return [];
  return Object.keys(mapping.accounts).filter((key) => mapping.accounts[key].name === target.name);
}
