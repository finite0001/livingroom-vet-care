// Turns a frozen regular run (hours, salaries, extras) into earning lines.
// Whatever cannot be worked out safely is refused with what to do instead.

import type { EarningKind, EarningLine } from "../contract.ts";
import { formatCents } from "../payments/index.ts";
import type { BonusWeek } from "../runs/index.ts";
import { overtimeTopUp } from "../runs/index.ts";
import { splitOvertime } from "../tax/index.ts";
import type { RunContent, RunLine, RunRow } from "./db.ts";
import type { RefusalItem } from "./http.ts";

export interface StaffEarnings {
  staffId: string;
  name: string;
  earnings: EarningLine[];
  reimbursementCents: number;
}
export interface RunEarnings {
  staff: StaffEarnings[];
  problems: RefusalItem[];
  warnings: RefusalItem[];
  /** Extra overtime owed because of promised bonuses. The gross the approver saw does not include it. */
  topUpCents: number;
}

/** The frozen run rounds hours to hundredths, so this does too. */
const hundredths = (hours: number) => Math.round((hours + Number.EPSILON) * 100);
const cents = (rateCents: number, hours: number) => Number((BigInt(rateCents) * BigInt(hundredths(hours)) * 2n + 100n) / 200n);

/** Everyone the run pays. Owners appear in a run for review only. */
export function paidStaff(content: RunContent): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of [...content.lines, ...content.rows]) if (line.employment_type !== "OWNER") out.set(line.staff_id, line.name);
  return out;
}

export function earningsFromRun(content: RunContent): RunEarnings {
  const problems: RefusalItem[] = [];
  const warnings: RefusalItem[] = [];
  let topUpCents = 0;
  const staff: StaffEarnings[] = [];
  for (const [staffId, name] of paidStaff(content)) {
    const block = (code: string, message: string) => problems.push({ code, message: `${name}: ${message}`, about: staffId });
    // One line per kind and rate, so the paystub shows the hours paid at each rate.
    const totals = new Map<string, { kind: EarningKind; rate: number | null; hundredths: number; cents: number }>();
    const add: Add = (kind, hours, amount, rate = null) => {
      const key = `${kind} ${rate}`;
      const t = totals.get(key) ?? { kind, rate, hundredths: 0, cents: 0 };
      totals.set(key, { ...t, hundredths: t.hundredths + hundredths(hours), cents: t.cents + amount });
    };
    const lines = content.lines.filter((l) => l.staff_id === staffId && l.employment_type !== "OWNER");
    const rows = content.rows.filter((r) => r.staff_id === staffId && r.employment_type !== "OWNER");

    for (const r of rows) hourly(r, add, block);
    if (content.adjustments.some((a) => a.staff_id === staffId && a.kind === "OVERTIME_HOURS")) {
      block("OVERTIME_ADJUSTMENT", "overtime hours were adjusted, but the week they belong to is not known. Reverse that and enter the amount as pay.");
    }
    const weeks = overtime(lines, add, block);

    // Salaries: yearly amount / 364 for each day, rounded once per person.
    let salary = 0n; // cents * 364
    for (const l of lines) {
      if (l.basis !== "ANNUAL_SALARY" || l.salary_days <= 0) continue;
      if (l.amount_cents === null) block("RATE_MISSING", "there is no pay rate.");
      else salary += BigInt(l.amount_cents) * BigInt(l.salary_days);
    }
    if (salary > 0n) add("SALARY", 0, Number((salary * 2n + 364n) / 728n));

    const bonus = rows.reduce((s, r) => s + r.bonus_cents, 0);
    const adjustment = rows.reduce((s, r) => s + r.adjustment_cents, 0);
    if (bonus < 0) block("BONUS_BELOW_ZERO", "the bonus is below zero. Use a pay adjustment.");
    const bonuses = content.bonuses.filter((b) => b.staff_id === staffId);
    if (rows.length > 0 && bonuses.reduce((s, b) => s + b.amount_cents, 0) !== bonus) block("BONUS_MISMATCH", "the bonus total does not match the bonuses recorded.");
    const overtimeWorked = lines.some((l) => l.overtime_hours > 0);
    if (overtimeWorked && bonuses.some((b) => b.discretionary === null)) block("BONUS_KIND_MISSING", "say whether the bonus was promised in advance. A promised bonus raises overtime.");
    const promised = bonuses.reduce((s, b) => s + (b.discretionary === false ? b.amount_cents : 0), 0);
    if (promised > 0 && lines.some((l) => l.employment_type !== "SALARIED_EXEMPT")) {
      // 29 CFR 778.209: with nothing saying which week earned it, an equal share to each week worked.
      const topUp = overtimeWorked && weeks.length > 0 ? overtimeTopUp(promised, weeks, "EQUAL_PER_WEEK") : null;
      if (topUp && topUp.totalCents > 0) {
        add("OVERTIME_PREMIUM_FLSA", 0, topUp.flsaCents);
        add("OVERTIME_PREMIUM_CO", 0, topUp.coCents);
        topUpCents += topUp.totalCents;
      }
      warnings.push({
        code: "PROMISED_BONUS", about: staffId,
        message: `${name}: the promised bonus was spread evenly over the weeks worked in this pay period${topUp ? `, which adds ${formatCents(topUp.totalCents)} of overtime` : ""}. If it covers other weeks, take it off and use an extra pay run.`,
      });
    }
    if (bonus !== 0) add("BONUS", 0, bonus);
    if (adjustment !== 0) add("ADJUSTMENT", 0, adjustment);

    staff.push({
      staffId, name,
      earnings: [...totals.values()].filter((t) => t.cents !== 0 || t.hundredths !== 0).map((t): EarningLine => ({
        kind: t.kind, hours: t.hundredths === 0 ? null : t.hundredths / 100, cents: t.cents,
        // A salary's hourly rate, or half of an odd rate, can hold a part of a cent. It is left out rather than shown rounded.
        ...(t.rate !== null && Number.isSafeInteger(t.rate) ? { rateCents: t.rate } : {}),
      })),
      reimbursementCents: rows.reduce((s, r) => s + r.reimbursement_cents, 0),
    });
  }
  return { staff, problems, warnings, topUpCents };
}

type Add = (kind: EarningKind, hours: number, amount: number, rate?: number | null) => void;
type Block = (code: string, message: string) => void;

function hourly(r: RunRow, add: Add, block: Block): void {
  const parts: [EarningKind, number][] = [["REGULAR", r.regular_hours], ["SICK", r.sick_hours], ["PTO", r.pto_hours], ["HOLIDAY", r.holiday_hours]];
  if (parts.some(([, hours]) => hours < 0)) return block("HOURS_BELOW_ZERO", "an adjustment takes hours below zero. Reverse it and enter a dollar amount.");
  if (r.basis !== "HOURLY") return; // a salary already covers these hours
  if (r.rate_cents === null) return block("RATE_MISSING", "there is no pay rate.");
  for (const [kind, hours] of parts) if (hours > 0) add(kind, hours, cents(r.rate_cents, hours), r.rate_cents);
}

/** Overtime is worked out one workweek at a time, so federal and Colorado-only overtime stay apart. Returns the weeks worked, for a promised bonus. */
function overtime(lines: RunLine[], add: Add, block: Block): BonusWeek[] {
  const weeks: BonusWeek[] = [];
  for (const week of new Set(lines.map((l) => l.week_start))) {
    const inWeek = lines.filter((l) => l.week_start === week);
    const over = inWeek.reduce((s, l) => s + l.overtime_hours, 0);
    const worked = inWeek.reduce((s, l) => s + l.regular_hours + l.overtime_hours, 0);
    const missedRest = inWeek.reduce((s, l) => s + l.rest_premium_hours, 0); // extra pay under Colorado rules, already in the totals, not time worked
    if (over <= 0) {
      if (worked > missedRest) weeks.push({ weekStart: week, hourlyRateCents: 0, totalHoursWorked: hundredths(worked - missedRest) / 100, overtimeHours: 0, federalOvertimeHours: 0 });
      continue;
    }
    const rates = new Set(inWeek.filter((l) => l.regular_hours + l.overtime_hours > 0).map((l) => `${l.basis}:${l.amount_cents}`));
    const { basis, amount_cents: rate, week_from, week_until } = inWeek.find((l) => l.overtime_hours > 0)!;
    if (rate === null) { block("RATE_MISSING", "there is no pay rate."); continue; }
    if (rates.size > 1) { block("OVERTIME_TWO_RATES", `the week of ${week} has overtime and two pay rates. Ask the accountant for the overtime amount.`); continue; }
    if (week_from !== week || (Date.parse(week_until) - Date.parse(week)) / 86_400_000 !== 6) {
      block("OVERTIME_SPLIT_WEEK", `the week of ${week} has overtime but is split between two pay periods. Ask the accountant for the overtime amount.`);
      continue;
    }
    const overHours = hundredths(over) / 100;
    const federal = Math.min(overHours, Math.max(0, hundredths(worked - missedRest - 40) / 100));
    const hourlyRateCents = basis === "ANNUAL_SALARY" ? rate / 2080 : rate;
    weeks.push({ weekStart: week, hourlyRateCents, totalHoursWorked: Math.max(overHours, hundredths(worked - missedRest) / 100), overtimeHours: overHours, federalOvertimeHours: federal });
    const split = splitOvertime({
      hourlyRateCents,
      totalHoursWorked: hundredths(worked) / 100,
      overtimeHours: overHours,
      federalOvertimeHours: federal,
      nondiscretionaryBonusCents: 0,
    });
    add("OVERTIME_BASE", overHours, split.overtimeBaseCents, hourlyRateCents);
    if (split.overtimePremiumFlsaCents > 0) add("OVERTIME_PREMIUM_FLSA", federal, split.overtimePremiumFlsaCents, hourlyRateCents / 2);
    if (split.overtimePremiumCoCents > 0) add("OVERTIME_PREMIUM_CO", hundredths(overHours - federal) / 100, split.overtimePremiumCoCents, hourlyRateCents / 2);
  }
  return weeks;
}
