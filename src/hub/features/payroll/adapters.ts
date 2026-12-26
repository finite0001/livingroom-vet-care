import { csvCell } from "../workforce/people-model.ts";
import { money, shortDay, type EmployeeMatch, type PayrollContent, type PayrollRow, type ProviderCodes } from "./model.ts";
import { xlsx, type XlsxCell } from "./xlsx.ts";

/**
 * Turns a frozen, provider-neutral payroll run into one provider's file. Changing provider means adding an adapter
 * here; the frozen run, approvals and checks do not change.
 */
interface Column {
  header: string;
  label: string;
  /** True for hours and dollars, which are left blank when nothing applies. */
  amount?: boolean;
  value: (row: PayrollRow, person: EmployeeMatch | undefined) => string | number | null;
}
/** One name the clinic copies from its own provider account. Never guessed and never defaulted. */
export interface CodeField {
  key: string;
  label: string;
  help?: string;
  /** Present when the amount may be typed in by hand instead of sent in the file. */
  byHand?: boolean;
  /** A yes/no confirmation rather than a name. */
  confirm?: boolean;
}
export interface HandItem {
  name: string;
  text: string;
}
export interface PreparedFile {
  data: string | Uint8Array<ArrayBuffer>;
  extension: string;
  mime: string;
  /** Anything here means there is no safe file yet. */
  problems: string[];
  /** What the file leaves out, for a person to enter. */
  hand: HandItem[];
}
export interface PayrollAdapter {
  key: string;
  handles: (provider: string) => boolean;
  columns: Column[];
  steps: string[];
  /** Account-specific names this provider's file needs. */
  codes?: CodeField[];
  prepare?: (content: FileContent, matches: EmployeeMatch[], codes: ProviderCodes) => PreparedFile;
}
type FileContent = Pick<PayrollContent, "rows" | "lines">;

/** Half away from zero on the decimal text, matching the database's numeric rounding for the gross estimate. */
export function roundHours(value: number): number {
  if (Math.abs(value) < 0.001) return 0;
  return Math.sign(value) * Number(`${Math.round(Number(`${Math.abs(value)}e2`))}e-2`);
}
const blankZero = (value: number) => (value === 0 ? null : value);
type HourKey = "regular_hours" | "overtime_hours" | "pto_hours" | "sick_hours" | "holiday_hours";
type CentKey = "bonus_cents" | "adjustment_cents" | "reimbursement_cents";
const hours = (header: string, label: string, key: HourKey): Column => ({ header, label, amount: true, value: (r) => blankZero(roundHours(r[key])) });
const dollars = (header: string, label: string, key: CentKey): Column => ({ header, label, amount: true, value: (r) => blankZero(r[key] / 100) });
const hourColumns = [
  hours("regular_hours", "Regular hours", "regular_hours"),
  hours("overtime_hours", "Overtime hours", "overtime_hours"),
  hours("pto_hours", "PTO hours", "pto_hours"),
  hours("sick_hours", "Sick hours", "sick_hours"),
  hours("holiday_hours", "Holiday hours", "holiday_hours"),
];
const rate = (r: PayrollRow) => (r.rate_cents === null ? null : r.rate_cents / 100);

/**
 * Gusto does not publish exact employee column headers. Its help page says Smart Import matches columns automatically
 * and offers a "Download the CSV template" button inside a signed-in account. Compare these headers with that template
 * before a first real import. Only "workweeks" is documented.
 * https://support.gusto.com/article/999914471000000/run-payroll-with-smart-import
 */
export const gustoAdapter: PayrollAdapter = {
  key: "gusto",
  handles: (provider) => /^gusto\b/i.test(provider.trim()),
  steps: ["In Gusto, open Pay, then Run payroll, then Import payroll data.", "Check that every column and person matched, then compare totals before submitting."],
  columns: [
    { header: "last_name", label: "Last name", value: (_, p) => p?.last_name ?? null },
    { header: "first_name", label: "First name", value: (_, p) => p?.first_name ?? null },
    { header: "gusto_employee_id", label: "Employee ID", value: (_, p) => p?.external_employee_id ?? null },
    { header: "workweeks", label: "Workweek", value: (r) => `${r.week_from} to ${r.week_until}` },
    // Only filled when a raise splits the period; otherwise Gusto uses the rate it already has.
    { header: "rate", label: "Rate", value: (r) => (r.several_rates && r.basis === "HOURLY" ? rate(r) : null) },
    ...hourColumns,
    dollars("bonus", "Bonus", "bonus_cents"),
    dollars("correction_payment", "Correction payment", "adjustment_cents"),
    dollars("reimbursement", "Reimbursement", "reimbursement_cents"),
  ],
};

/** Used for any provider without its own adapter: plain columns a person can read or map. */
export const plainAdapter: PayrollAdapter = {
  key: "plain",
  handles: () => true,
  steps: ["Enter or import these numbers with your payroll provider.", "Compare totals there before submitting."],
  columns: [
    { header: "employee_id", label: "Employee ID", value: (_, p) => p?.external_employee_id ?? null },
    { header: "last_name", label: "Last name", value: (_, p) => p?.last_name ?? null },
    { header: "first_name", label: "First name", value: (_, p) => p?.first_name ?? null },
    { header: "week_start", label: "Week start", value: (r) => r.week_from },
    { header: "week_end", label: "Week end", value: (r) => r.week_until },
    { header: "pay_basis", label: "Pay basis", value: (r) => (r.basis === "HOURLY" ? "hourly" : r.basis === "ANNUAL_SALARY" ? "salary" : null) },
    { header: "pay_rate", label: "Pay rate", value: rate },
    ...hourColumns,
    dollars("bonus", "Bonus", "bonus_cents"),
    dollars("adjustment", "Adjustment", "adjustment_cents"),
    dollars("reimbursement", "Reimbursement", "reimbursement_cents"),
  ],
};

/** Saved in place of a column name when the clinic chooses to type that amount in. */
export const BY_HAND = "BY_HAND";
const aurisAmounts = [
  { key: "regular_hours", label: "Regular hours", unit: "Hours" },
  { key: "overtime_hours", label: "Overtime hours", unit: "Hours" },
  { key: "sick_hours", label: "Sick hours", unit: "Hours", byHand: true },
  { key: "pto_hours", label: "PTO hours", unit: "Hours", byHand: true },
  { key: "holiday_hours", label: "Holiday hours", unit: "Hours", byHand: true },
  { key: "bonus_cents", label: "Bonus", unit: "Dollars", byHand: true },
  { key: "adjustment_cents", label: "Pay correction", unit: "Dollars", byHand: true },
  { key: "reimbursement_cents", label: "Reimbursement", unit: "Dollars", byHand: true },
] as const;
type AurisAmount = (typeof aurisAmounts)[number];
/** Rounded per row, as in the review and the gross estimate, so the file adds up to the same totals. */
const fileAmount = (row: PayrollRow, a: AurisAmount) => (a.unit === "Hours" ? roundHours(row[a.key]) : row[a.key]);
const plainLabel = (a: AurisAmount) => a.label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
const showAmount = (value: number, a: AurisAmount) => (a.unit === "Hours" ? `${value} ${plainLabel(a)}` : `${a.label} ${money(value)}`);

/**
 * Overtime that only Colorado requires. Auris pays all overtime as entered but needs these hours again under a memo code, so
 * they stay out of the federal overtime total on the W-2. Federal overtime is time actually worked over 40 in a workweek.
 * https://helpcenter.auris.io/hc/en-us/articles/59124697444123-How-to-Report-Overtime-That-Isn-t-Required-by-Federal-Law
 */
function stateOnlyOvertime(lines: PayrollContent["lines"]): HandItem[] {
  const weeks = new Map<string, { name: string; from: string; until: string; worked: number; overtime: number }>();
  for (const l of lines) {
    const key = `${l.staff_id}|${l.week_from}`;
    const week = weeks.get(key) ?? { name: l.name, from: l.week_from, until: l.week_until, worked: 0, overtime: 0 };
    week.worked += l.worked_hours;
    week.overtime += l.overtime_hours;
    weeks.set(key, week);
  }
  return [...weeks.values()].flatMap(({ name, from, until, worked, overtime }) => {
    if (roundHours(overtime) === 0) return [];
    const days = (Date.parse(until) - Date.parse(from)) / 86_400_000 + 1;
    if (days < 7)
      return [{ name, text: `Week of ${shortDay(from)}: this workweek crosses pay periods. Work out the Non FLSA OT memo hours from the full week.` }];
    const extra = roundHours(overtime - Math.max(0, worked - 40));
    return extra > 0 ? [{ name, text: `Week of ${shortDay(from)}: ${extra} ${extra === 1 ? "hour" : "hours"} under the Non FLSA OT memo code. This is a tax note, not extra pay.` }] : [];
  });
}

/**
 * Auris "Time Import Spreadsheet" (Excel). Auris generates this sheet per account and its guide shows the headings
 * Legal, PayGroup, Division, Department, Key, Name, E_Regular_Hours, E_Overtime_Hours and E_Salary_Dollars. The E_ headings
 * depend on the account's earnings, so a person copies them. Division, Department and Name are for information only and may be left out.
 * One row per person for the whole pay period. The CSV layout is not used: Auris gives it only on request.
 * https://helpcenter.auris.io/hc/en-us/articles/46793073068315-Importing-Payroll-Time-Import-Spreadsheet
 */
function prepareAuris(content: FileContent, matches: EmployeeMatch[], codes: ProviderCodes): PreparedFile {
  const problems = aurisProblems(codes);
  const hand: HandItem[] = [];
  const people = new Map(matches.map((m) => [m.staff_id, m]));
  const staff = new Map<string, PayrollRow[]>();
  for (const row of content.rows) staff.set(row.staff_id, [...(staff.get(row.staff_id) ?? []), row]);
  const used = new Set<string>(["regular_hours", "overtime_hours"]);
  const sheet: { key: string; amounts: Map<string, number> }[] = [];
  for (const [id, rows] of staff) {
    const name = rows[0].name;
    // The sheet has one pay rate per person; Auris asks for a custom file to override it.
    if (rows.some((r) => r.several_rates)) {
      hand.push({ name, text: "The pay rate changed in this period, so nothing for this person is in the file." });
      for (const row of rows) {
        const list = aurisAmounts.filter((a) => fileAmount(row, a) !== 0).map((a) => showAmount(fileAmount(row, a), a));
        const at = row.basis === "HOURLY" && row.rate_cents !== null ? ` at ${money(row.rate_cents)} an hour` : "";
        if (list.length > 0) hand.push({ name, text: `Week of ${shortDay(row.week_from)}${at}: ${list.join(", ")}.` });
      }
      continue;
    }
    const amounts = new Map<string, number>();
    for (const a of aurisAmounts) {
      const total = rows.reduce((sum, row) => sum + fileAmount(row, a), 0);
      const value = a.unit === "Hours" ? roundHours(total) : total;
      if (value === 0) continue;
      if (codes[a.key] === BY_HAND) hand.push({ name, text: `${showAmount(value, a)}.` });
      else if (value < 0) hand.push({ name, text: `${showAmount(value, a)}. Negative amounts are not in the file.` });
      else {
        if (!codes[a.key]) problems.push(`Needs setup: Auris column for ${plainLabel(a)}.`);
        used.add(a.key);
        amounts.set(a.key, a.unit === "Hours" ? value : value / 100);
      }
    }
    if (amounts.size === 0) continue;
    const key = people.get(id)?.external_employee_id;
    if (!key) problems.push(`${name} needs the employee number shown in Auris.`);
    sheet.push({ key: key ?? "", amounts });
  }
  hand.push(...stateOnlyOvertime(content.lines));
  for (const [id, rows] of staff) {
    const total = (list: { overtime_hours: number }[]) => list.reduce((sum, r) => sum + r.overtime_hours, 0);
    // A correction belongs to an earlier workweek, which this payroll does not contain.
    if (roundHours(total(rows) - total(content.lines.filter((l) => l.staff_id === id))) !== 0)
      hand.push({ name: rows[0].name, text: "Overtime includes a correction from an earlier period. Work out any Non FLSA OT memo hours from that workweek." });
  }
  const columns = aurisAmounts.filter((a) => used.has(a.key));
  const unique = [...new Set(problems)];
  const cells: XlsxCell[][] = [
    ["Legal", "PayGroup", "Key", ...columns.map((a) => codes[a.key] ?? null)],
    ...sheet.map((p) => [codes.legal ?? null, codes.pay_group ?? null, p.key, ...columns.map((a) => p.amounts.get(a.key) ?? null)]),
  ];
  return {
    data: unique.length ? "" : xlsx(cells),
    extension: "xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    problems: unique,
    hand,
  };
}
function aurisProblems(codes: ProviderCodes): string[] {
  const problems: string[] = [];
  if (!codes.legal) problems.push("Needs setup: Legal code.");
  if (!codes.pay_group) problems.push("Needs setup: pay group.");
  if (codes.decimal_hours !== "YES") problems.push("Needs setup: confirm that Auris reads hours as decimals, not minutes.");
  const seen = new Set<string>();
  for (const a of aurisAmounts) {
    const code = codes[a.key];
    const required = !("byHand" in a);
    if (!code || (required && code === BY_HAND)) {
      if (required) problems.push(`Needs setup: Auris column for ${plainLabel(a)}.`);
      continue;
    }
    if (code === BY_HAND) continue;
    if (!code.endsWith(`_${a.unit}`)) problems.push(`The Auris column for ${plainLabel(a)} must end in _${a.unit}. Copy it again from the spreadsheet.`);
    if (seen.has(code)) problems.push(`Two amounts use the Auris column ${code}. Each needs its own.`);
    seen.add(code);
  }
  return problems;
}
export const aurisAdapter: PayrollAdapter = {
  key: "auris",
  handles: (provider) => /^auris\b/i.test(provider.trim()),
  columns: [],
  steps: [
    "In Auris, open Payroll, then Time Card Import. If an earlier version is there, remove it with Undo Time Card Import and check that Time Entry is empty.",
    "Choose New Time Card Import: Import Type Timecard, Template Default, File Format Spreadsheet (Excel), your pay group, Import Key Employee Number. Attach the file and choose Validate.",
    "Open View Validation Details. Stop if there is any error or warning. Otherwise choose Import.",
    "Enter the items listed below by hand, then compare hours and gross wages in the Payroll Register before processing.",
  ],
  codes: [
    { key: "legal", label: "Legal", help: "The value in the Legal column." },
    { key: "pay_group", label: "Pay group", help: "The value in the PayGroup column." },
    ...aurisAmounts.map((a) => ({
      key: a.key,
      label: `Column for ${plainLabel(a)}`,
      help: `The full heading, ending in _${a.unit}.`,
      byHand: "byHand" in a,
    })),
    { key: "decimal_hours", label: "In Auris, Payroll Settings, Time Entry Options, “Time Entry in Minutes” is set to No", help: "If it is Yes, Auris reads 8.45 as 8 hours 45 minutes.", confirm: true },
  ],
  prepare: prepareAuris,
};

const adapters = [gustoAdapter, aurisAdapter, plainAdapter];
export function adapterFor(provider: string): PayrollAdapter {
  return adapters.find((a) => a.handles(provider)) ?? plainAdapter;
}

/** Blank cells are truly empty: an importer may treat a zero as a value that overwrites what is there. */
export function payrollFile(adapter: PayrollAdapter, content: Pick<PayrollContent, "rows">, matches: EmployeeMatch[]): string {
  const people = new Map(matches.map((m) => [m.staff_id, m]));
  const cell = (value: string | number | null) => (value === null || value === "" ? "" : csvCell(value));
  return [
    adapter.columns.map((c) => c.header).join(","),
    ...content.rows.map((row) => adapter.columns.map((c) => cell(c.value(row, people.get(row.staff_id)))).join(",")),
  ]
    .map((line) => `${line}\r\n`)
    .join("");
}

export function prepareFile(adapter: PayrollAdapter, content: FileContent, matches: EmployeeMatch[], codes: ProviderCodes): PreparedFile {
  return (
    adapter.prepare?.(content, matches, codes) ?? { data: payrollFile(adapter, content, matches), extension: "csv", mime: "text/csv;charset=utf-8", problems: [], hand: [] }
  );
}

/**
 * Amounts an earlier version sent that the new version leaves blank. A blank may not clear the provider,
 * so a person must clear these by hand if the earlier file was imported.
 */
export function clearedAmounts(adapter: PayrollAdapter, earlier: Pick<PayrollContent, "rows">, current: Pick<PayrollContent, "rows">): string[] {
  const key = (r: PayrollRow) => `${r.staff_id}|${r.week_from}|${r.several_rates ? r.rate_cents : ""}`;
  const now = new Map(current.rows.map((r) => [key(r), r]));
  return earlier.rows.flatMap((row) =>
    adapter.columns
      .filter((c) => {
        const next = now.get(key(row));
        return c.amount && c.value(row, undefined) !== null && (!next || c.value(next, undefined) === null);
      })
      .map((c) => `${row.name}, week of ${shortDay(row.week_from)}: ${c.label}`),
  );
}

export function fileName(content: Pick<PayrollContent, "period">, version: number, extension = "csv"): string {
  return `payroll-${content.period.starts_on}-to-${content.period.ends_on}-v${version}.${extension}`;
}
