import { csvCell } from "../workforce/people-model.ts";
import { shortDay, type EmployeeMatch, type PayrollContent, type PayrollRow } from "./model.ts";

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
export interface PayrollAdapter {
  key: string;
  handles: (provider: string) => boolean;
  columns: Column[];
  steps: string[];
}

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

const adapters = [gustoAdapter, plainAdapter];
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

export function fileName(content: Pick<PayrollContent, "period">, version: number): string {
  return `payroll-${content.period.starts_on}-to-${content.period.ends_on}-v${version}.csv`;
}
