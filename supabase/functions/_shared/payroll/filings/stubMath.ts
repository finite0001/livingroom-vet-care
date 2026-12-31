// Small shared helpers for adding up paystubs. Years and quarters go by payday.

import type { Cents, IsoDate, Paystub, TaxCode } from "../contract.ts";
import { CO_SUI_CODES, coSuiCents, coSuiTaxableWagesCents } from "../contract.ts";
import { quarterOf, yearOf } from "../schedule/dates.ts";
import type { Quarter } from "../schedule/dates.ts";

export interface Check {
  ok: boolean;
  message: string;
}

export function check(ok: boolean, good: string, bad: string): Check {
  return { ok, message: ok ? good : bad };
}

/** Pay that is still unsent when a return is prepared. `who`: names or record ids. It is a problem to clear, never dropped silently. */
export function unsentCheck(unsent: { who: string; payday: IsoDate }[], counted: boolean): Check {
  const list = unsent.map((u) => `${u.who} (payday ${u.payday})`).join(", ");
  const one = unsent.length === 1;
  return check(
    unsent.length === 0,
    "Every payment for this period is marked as sent.",
    `${list} ${one ? "is" : "are"} not marked as sent, and ${one ? "is" : "are"} ${counted ? "counted" : "left out"} here. Mark ${one ? "it" : "each one"} as sent, or cancel it, before filing.`,
  );
}

export function inYear(stubs: Paystub[], year: number): Paystub[] {
  return stubs.filter((s) => yearOf(s.payday) === year);
}

export function inQuarter(stubs: Paystub[], year: number, quarter: Quarter): Paystub[] {
  return stubs.filter((s) => yearOf(s.payday) === year && quarterOf(s.payday) === quarter);
}

export function taxCents(stub: Paystub, code: TaxCode): Cents {
  let sum = 0;
  for (const l of stub.employeeTaxes) if (l.code === code) sum += l.cents;
  for (const l of stub.employerTaxes) if (l.code === code) sum += l.cents;
  return sum;
}

export function sumTax(stubs: Paystub[], code: TaxCode): Cents {
  return stubs.reduce((s, stub) => s + taxCents(stub, code), 0);
}

/** Gross pay less the deductions that lower wages for this tax. No yearly cap applied. */
export function wagesBeforeCap(stub: Paystub, code: TaxCode): Cents {
  const lowered = stub.deductions.filter((d) => d.lowers.includes(code)).reduce((s, d) => s + d.cents, 0);
  return stub.grossCents - lowered;
}

export function deductionsLowering(stub: Paystub, code: TaxCode): Cents {
  return stub.deductions.filter((d) => d.lowers.includes(code)).reduce((s, d) => s + d.cents, 0);
}

/** The whole Colorado unemployment premium on these paystubs: the three parts added up. */
export function sumCoSui(stubs: Paystub[]): Cents {
  return stubs.reduce((s, stub) => s + coSuiCents(stub.employerTaxes), 0);
}

/**
 * Colorado unemployment chargeable wages on these paystubs. The three parts
 * are figured on the same wages, so the base line's wages are used once.
 */
export function sumCoSuiWages(stubs: Paystub[]): Cents {
  return stubs.reduce((s, stub) => s + coSuiTaxableWagesCents(stub.employerTaxes), 0);
}

/** Gross pay less the deductions that lower Colorado unemployment wages (any of its three codes). */
export function coSuiWagesBeforeCap(stub: Paystub): Cents {
  const lowered = stub.deductions
    .filter((d) => d.lowers.some((c) => CO_SUI_CODES.includes(c)))
    .reduce((s, d) => s + d.cents, 0);
  return stub.grossCents - lowered;
}

/**
 * Taxable wages for a tax on one paystub. Uses the first matching tax line.
 * The contract puts a line for every code on every paystub, so a line is
 * always there for current data. The rest is kept only so an old paystub
 * without the line is still read safely: income taxes fall back to gross
 * less pre-tax deductions (wages are still reported when nothing is
 * withheld); capped and payroll taxes count as zero.
 */
export function taxableWages(stub: Paystub, code: TaxCode, alsoTry?: TaxCode): Cents {
  const lines = [...stub.employeeTaxes, ...stub.employerTaxes];
  const hit = lines.find((l) => l.code === code) ?? (alsoTry ? lines.find((l) => l.code === alsoTry) : undefined);
  if (hit) return hit.taxableWagesCents;
  if (code === "FIT" || code === "CO_SIT") return wagesBeforeCap(stub, code);
  return 0;
}

export function sumWages(stubs: Paystub[], code: TaxCode, alsoTry?: TaxCode): Cents {
  return stubs.reduce((s, stub) => s + taxableWages(stub, code, alsoTry), 0);
}

export function sumGross(stubs: Paystub[]): Cents {
  return stubs.reduce((s, stub) => s + stub.grossCents, 0);
}

export function byStaff(stubs: Paystub[]): Map<string, Paystub[]> {
  const map = new Map<string, Paystub[]>();
  for (const s of stubs) {
    if (!map.has(s.staffId)) map.set(s.staffId, []);
    map.get(s.staffId)!.push(s);
  }
  return new Map([...map.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

/** Staff with a pay period that includes the date. */
export function paidForPeriodIncluding(stubs: Paystub[], date: IsoDate): Set<string> {
  return new Set(stubs.filter((s) => s.periodStart <= date && date <= s.periodEnd).map((s) => s.staffId));
}

/** cents x numerator / denominator, rounded half up. Whole-number math. */
export function mulRate(cents: Cents, numerator: number, denominator: number): Cents {
  if (cents < 0) return -mulRate(-cents, numerator, denominator);
  return Math.floor((cents * numerator * 2 + denominator) / (denominator * 2));
}

export function money(cents: Cents): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}

/** "12345.67" for upload files. */
export function plainAmount(cents: Cents): string {
  if (!Number.isInteger(cents) || cents < 0) throw new Error(`Amount must be whole cents, zero or more. Got ${cents}.`);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}
