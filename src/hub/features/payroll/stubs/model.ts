import { z } from "zod";

const uuid = z.string().uuid();
const day = z.iso.date();
const cents = z.number().int();

const earningSchema = z.object({ kind: z.string(), hours: z.number().nullable(), cents, rateCents: cents.nullish() });
const deductionSchema = z.object({ kind: z.string(), label: z.string(), cents });
const taxSchema = z.object({ code: z.string(), taxableWagesCents: cents, cents });

/** The stored paystub (Paystub in supabase/functions/_shared/payroll/contract.ts). Extra keys are dropped. */
export const stubContentSchema = z.object({
  stubId: uuid,
  runId: uuid,
  staffId: uuid,
  payday: day,
  periodStart: day,
  periodEnd: day,
  earnings: z.array(earningSchema),
  grossCents: cents,
  deductions: z.array(deductionSchema),
  employeeTaxes: z.array(taxSchema),
  employerTaxes: z.array(taxSchema),
  reimbursementCents: cents,
  netCents: cents,
  tablesVersion: z.string(),
  warnings: z.array(z.string()),
});
export const stubRowSchema = z.object({
  id: uuid,
  run_id: uuid,
  staff_id: uuid,
  payday: day,
  superseded: z.boolean(),
  run_kind: z.string(),
  correction_role: z.enum(["REVERSAL", "REPLACEMENT"]).nullable(),
  corrects_stub_id: uuid.nullable(),
  corrected: z.boolean(),
  content: stubContentSchema,
});
export const stubRowsSchema = z.array(stubRowSchema);
export interface StubContent extends z.infer<typeof stubContentSchema> {}
export interface StubRow extends z.infer<typeof stubRowSchema> {}

const EARNINGS: Record<string, string> = {
  REGULAR: "Regular pay",
  OVERTIME_BASE: "Overtime hours",
  OVERTIME_PREMIUM_FLSA: "Overtime extra half (federal)",
  OVERTIME_PREMIUM_CO: "Overtime extra half (Colorado)",
  SALARY: "Salary",
  SICK: "Sick leave",
  PTO: "Paid time off",
  HOLIDAY: "Holiday pay",
  BONUS: "Bonus",
  COMMISSION: "Commission",
  ADJUSTMENT: "Pay adjustment",
};
const TAXES: Record<string, string> = {
  FIT: "Federal income tax",
  SS_EE: "Social Security",
  SS_ER: "Social Security",
  MED_EE: "Medicare",
  MED_ER: "Medicare",
  ADDL_MED: "Additional Medicare",
  FUTA: "Federal unemployment",
  CO_SIT: "Colorado income tax",
  CO_SUI_BASE: "Colorado unemployment",
  CO_SUI_SUPPORT: "Colorado unemployment support",
  CO_SUI_SOLVENCY: "Colorado extra unemployment rate",
  CO_FAMLI_EE: "Colorado family leave",
  CO_FAMLI_ER: "Colorado family leave",
  DEN_OPT_EE: "Denver head tax",
  DEN_OPT_ER: "Denver head tax",
  BACKUP_WH: "Backup withholding",
};
export const earningLabel = (kind: string) => EARNINGS[kind] ?? kind;
export const taxLabel = (code: string) => TAXES[code] ?? code;

export const total = (lines: { cents: number }[]) => lines.reduce((sum, l) => sum + l.cents, 0);

export interface StatementLine {
  label: string;
  /** Null when the line has no hours. */
  hours: number | null;
  cents: number;
  ytdCents: number;
  /** Hours at each rate the server recorded, for this pay. Left out when it recorded none. */
  rates?: { hours: number; rateCents: number }[];
}
export interface Statement {
  earnings: StatementLine[];
  taxes: StatementLine[];
  deductions: StatementLine[];
  gross: StatementLine;
  reimbursements: StatementLine;
  net: StatementLine;
  /** Hours actually worked. Null when the paystub records none (salary only). */
  hoursWorked: number | null;
  /** Straight-time hourly rate. Null without hourly lines, or when there was more than one. */
  regularRateCents: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** This person's paychecks of the same year, up to and including this one. Reversed runs do not count. */
function upTo(stub: StubRow, all: StubRow[]): StubContent[] {
  const year = stub.payday.slice(0, 4);
  return all
    .filter((r) => r.staff_id === stub.staff_id && r.payday.slice(0, 4) === year && r.payday <= stub.payday && (!r.superseded || r.id === stub.id))
    .map((r) => r.content);
}

export function statementOf(stub: StubRow, all: StubRow[]): Statement {
  const year = upTo(stub, all);
  const c = stub.content;
  function group<T extends { cents: number }>(pick: (s: StubContent) => T[], name: (line: T) => string, hours: (line: T) => number | null): StatementLine[] {
    const now = new Map<string, { cents: number; hours: number | null }>();
    const ytd = new Map<string, number>();
    for (const s of year) for (const l of pick(s)) ytd.set(name(l), (ytd.get(name(l)) ?? 0) + l.cents);
    for (const l of pick(c)) {
      const was = now.get(name(l)) ?? { cents: 0, hours: null };
      const h = hours(l);
      now.set(name(l), { cents: was.cents + l.cents, hours: h === null ? was.hours : round2((was.hours ?? 0) + h) });
    }
    const labels = new Set([...now.keys(), ...ytd.keys()]);
    return [...labels]
      .map((label) => ({ label, hours: now.get(label)?.hours ?? null, cents: now.get(label)?.cents ?? 0, ytdCents: ytd.get(label) ?? 0 }))
      .filter((l) => l.cents !== 0 || l.ytdCents !== 0);
  }
  const withRates = (lines: StatementLine[]) =>
    lines.map((line) => {
      const mine = c.earnings.filter((e) => earningLabel(e.kind) === line.label && e.hours);
      // A rate is shown only when every part of the line has its recorded one.
      return mine.length && mine.every((e) => e.rateCents != null) ? { ...line, rates: mine.map((e) => ({ hours: e.hours!, rateCents: e.rateCents! })) } : line;
    });
  const whole = (label: string, pick: (s: StubContent) => number): StatementLine => ({
    label,
    hours: null,
    cents: pick(c),
    ytdCents: year.reduce((sum, s) => sum + pick(s), 0),
  });
  const worked = c.earnings.filter((e) => (e.kind === "REGULAR" || e.kind === "OVERTIME_BASE") && e.hours !== null);
  const regular = c.earnings.filter((e) => e.kind === "REGULAR" && e.hours);
  const straight = regular.length ? regular : c.earnings.filter((e) => e.kind === "OVERTIME_BASE" && e.hours);
  const rates = new Set(straight.map((e) => e.rateCents ?? Math.round(e.cents / e.hours!)));
  return {
    earnings: withRates(group((s) => s.earnings, (l) => earningLabel(l.kind), (l) => l.hours)),
    taxes: group((s) => s.employeeTaxes, (l) => taxLabel(l.code), () => null),
    deductions: group((s) => s.deductions, (l) => l.label, () => null),
    gross: whole("Gross pay", (s) => s.grossCents),
    reimbursements: whole("Reimbursements (not taxed)", (s) => s.reimbursementCents),
    net: whole("Take-home pay", (s) => s.netCents),
    hoursWorked: worked.length === 0 ? null : round2(worked.reduce((sum, e) => sum + (e.hours ?? 0), 0)),
    regularRateCents: rates.size === 1 ? [...rates][0] : null,
  };
}

/** The other paystub in a correction: what replaced this one, or what this one replaces. */
export function linkedStub(stub: StubRow, all: StubRow[]): StubRow | null {
  if (stub.corrects_stub_id) return all.find((r) => r.id === stub.corrects_stub_id) ?? null;
  return (
    all.find((r) => r.corrects_stub_id === stub.id && r.correction_role === "REPLACEMENT" && !r.superseded) ??
    all.find((r) => r.corrects_stub_id === stub.id && !r.superseded) ??
    null
  );
}

export function stubNotice(stub: StubRow): string | null {
  if (stub.superseded) return "This pay run was reversed. This paystub no longer counts.";
  if (stub.correction_role === "REVERSAL") return "Correction: this takes back an earlier paystub.";
  if (stub.correction_role === "REPLACEMENT") return "Correction: this replaces an earlier paystub.";
  if (stub.corrected) return "This paystub was corrected.";
  return null;
}

/** What Colorado requires beside the amounts: who paid, who was paid, and the pay period. */
export interface StubNames {
  employee: string;
  employer: string;
  employerAddress: string;
}
