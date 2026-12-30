import { z } from "zod";
import { twoStepHelp } from "../../account/two-step.ts";
import type { AgencyCode } from "./text.ts";

const uuid = z.string().uuid();
const day = z.iso.date();
const cents = z.number().int();

/** A second person returned it, with the reason, instead of approving. */
const sentBack = z
  .object({ id: uuid, reason: z.string(), sent_by: z.string().nullable(), answer: z.string().nullable(), answered_by: z.string().nullable() })
  .nullable()
  .optional();
export type SentBack = NonNullable<z.infer<typeof sentBack>>;
// The database reads answer in snake_case, the server function in camelCase.
const outstanding = z
  .array(
    z.object({
      payee_id: z.string().optional(),
      payeeId: z.string().optional(),
      payee_kind: z.string().optional(),
      payment_id: z.string().nullish(),
      amount_cents: cents.nullish(),
      problem: z.string().optional(),
      name: z.string().nullable(),
      reason: z.string(),
    }),
  )
  .optional();

export const approvalSchema = z.object({
  sent_back: sentBack,
  period_id: uuid.nullable(),
  run: z
    .object({
      id: uuid,
      kind: z.string(),
      content_hash: z.string(),
      frozen_by: uuid,
      frozen_by_name: z.string().nullable(),
      content: z.object({
        payday: day.nullable().optional(),
        rows: z.array(z.object({ staff_id: uuid, name: z.string() })).default([]),
        request: z
          .object({
            contractors: z.array(z.object({ contractorId: uuid, displayName: z.string(), netCents: cents })).optional(),
            internationalTransfers: z.array(z.object({ payeeName: z.string(), amountMinorUnits: cents, currency: z.string() })).optional(),
          })
          .optional(),
      }),
    })
    .nullable(),
  approval: z
    .object({
      approved_by_name: z.string().nullable(),
      approved_at: z.string(),
      /** False once the approval was reversed: history, not permission to pay. */
      current: z.boolean().optional(),
      reversed_by: z.string().nullable().optional(),
      reversed_at: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  changed: z.boolean().optional(),
  reversals: z.array(z.object({ run_id: uuid, recorded_at: z.string(), recorded_by: z.string().nullable(), reason: z.string().nullish() })).optional(),
  change_problem: z.string().nullable().optional(),
  can_approve: z.boolean(),
  problem: z.string().nullable(),
  setup_checks: z.array(z.object({ code: z.string(), blocks: z.boolean(), staff_id: uuid.nullable(), message: z.string() })),
});
export interface Approval extends z.infer<typeof approvalSchema> {}

const taxLines = z.array(z.object({ code: z.string(), cents })).optional();
export const calcSchema = z.object({
  status: z.enum(["PREVIEW", "CALCULATED"]),
  stored: z.boolean(),
  runId: uuid,
  payday: day.nullable(),
  warnings: z.array(z.object({ code: z.string(), message: z.string(), about: z.string().nullable() })),
  totals: z.object({
    people: cents,
    grossCents: cents,
    employeeTaxCents: cents,
    deductionCents: cents,
    reimbursementCents: cents,
    netCents: cents,
    employerTaxCents: cents,
  }),
  owed: z.array(z.object({ agency: z.string(), cents })),
  people: z.array(
    z.object({
      staffId: uuid,
      grossCents: cents,
      employeeTaxCents: cents,
      deductionCents: cents,
      reimbursementCents: cents,
      netCents: cents,
      warnings: z.array(z.string()),
      // Itemised taxes and deductions are shown when the server sends them.
      employeeTaxes: taxLines,
      employerTaxes: taxLines,
      deductions: z.array(z.object({ label: z.string(), cents })).optional(),
    }),
  ),
});
export interface Calculation extends z.infer<typeof calcSchema> {}
export type { AgencyCode };

/** Total cost to the clinic: take-home, the employees' taxes and deductions sent on their behalf, and the clinic's own taxes. */
export const clinicCost = (t: Calculation["totals"]) => t.netCents + t.employeeTaxCents + t.deductionCents + t.employerTaxCents;

export const paymentsSchema = z.object({
  run_id: uuid,
  sent_back: sentBack,
  payment_complete: z.boolean().optional(),
  outstanding,
  /** How each person will be paid, and why when that is not what was asked for. */
  methods: z.array(z.object({ staff_id: uuid, name: z.string().nullable(), method: z.string(), reason: z.string().nullable() })).optional(),
  payment_started: z.boolean(),
  approval_needed: z.boolean().optional(),
  /** Pay taken back by an approved reversal because it never went out. */
  reversed_unpaid: z.array(z.object({ payee_id: z.string(), name: z.string().nullable(), payment_id: z.string().nullable(), run_id: uuid })).optional(),
  /** Records of payments made outside payroll, newest first. */
  outside_payments: z
    .array(
      z.object({
        id: uuid,
        payment_id: z.string(),
        payee_name: z.string().nullable(),
        amount_cents: cents.nullable(),
        currency: z.string().nullable(),
        amount_minor_units: z.number().int().nullable(),
        paid_on: z.string(),
        reference: z.string().nullable(),
        recorded_by: z.string().nullable(),
        recorded_at: z.string(),
        undone_by: z.string().nullable(),
        undone_at: z.string().nullable(),
        undone_reason: z.string().nullable(),
      }),
    )
    .optional(),
  files: z.array(
    z.object({
      id: uuid,
      kind: z.string(),
      created_at: z.string(),
      created_by: z.string().nullable(),
      replaced: z.boolean(),
      // MADE: downloaded, not yet marked uploaded. SENT: uploaded or written. VOIDED: thrown away unsent.
      status: z.enum(["MADE", "SENT", "REPLACED", "VOIDED"]).optional(),
      sent_on: z.string().nullish(),
      // Payments that came back, sent again: that payroll can no longer be reversed.
      resend: z.boolean().optional(),
      // Who has downloaded it. `handed_out` is the server's sentence while it must be asked about before another is made.
      handouts: z.array(z.object({ handed_to: z.string().nullable(), handed_at: z.string() })).optional(),
      handed_out: z.string().nullish(),
      items: z
        .array(
          z.object({
            id: uuid,
            payee_kind: z.string(),
            payee_id: z.string(),
            amount_cents: cents,
            account_last_four: z.string().max(4).nullable(),
            returned: z.object({ reason: z.string() }).nullable(),
            // A check taken back with an approved reversal: its number is never paid.
            void: z.boolean().optional(),
            check_number: z.string().nullish(),
          }),
        )
        .default([]),
    }),
  ),
  sending_again: z.array(z.object({ payee_id: z.string() })).default([]),
  can_approve: z.boolean().optional(),
  approve_problem: z.string().nullish(),
  approval: z.object({ batch_hash: z.string(), total_cents: cents, approved_by: z.string().nullable(), approved_at: z.string() }).nullable(),
});
export interface Payments extends z.infer<typeof paymentsSchema> {}
/** A file that still counts: not made again and not thrown away. */
export const liveFile = (f: Payments["files"][number]) => !f.replaced && f.status !== "REPLACED" && f.status !== "VOIDED";

/** The payments exactly as they would be approved (PaymentsPreviewResponse in the server's api-types). */
export const reviewSchema = z.object({
  kind: z.literal("PAYMENTS_PREVIEW"),
  runId: uuid,
  batchHash: z.string().regex(/^[0-9a-f]{64}$/),
  totalCents: cents,
  approval: z.enum(["NONE", "CURRENT", "OUT_OF_DATE"]),
  /** A new file is needed for payments a second person has not approved. */
  approvalNeeded: z.boolean().optional(),
  sendingAgain: z.boolean(),
  paymentComplete: z.boolean().optional(),
  outstanding,
  payments: z.array(
    z.object({
      idempotencyKey: z.string(),
      payeeId: z.string(),
      payeeName: z.string(),
      method: z.enum(["ACH", "AGENCY_SITE", "CHECK"]),
      accountLast4: z.string().max(4).nullable(),
      amountCents: cents,
      effectiveDate: day,
    }),
  ),
  internationalTransfers: z.array(z.object({ payeeName: z.string(), amountMinorUnits: cents, currency: z.string(), service: z.string(), sendOn: day })),
  problems: z.array(
    z.object({ code: z.string(), message: z.string(), about: z.string().nullable(), blocking: z.boolean(), reviewable: z.boolean(), file: z.string().nullable() }),
  ),
});
export interface Review extends z.infer<typeof reviewSchema> {}
/** A problem that has to be settled before the payments can be approved. */
export const holdsApproval = (p: Review["problems"][number]) => p.blocking && (p.reviewable || p.file === null);

/** CHECK is done by saving the hours; it is only ever shown as behind you. */
export type FinishStep = "CHECK" | "APPROVE" | "LOCK" | "PAYMENTS" | "BANK_FILE" | "DONE";
export const STEP_NAMES: Record<FinishStep, string> = {
  CHECK: "Check the paychecks",
  APPROVE: "Second person approves",
  LOCK: "Paystubs",
  PAYMENTS: "Approve payments",
  BANK_FILE: "Send the money",
  DONE: "Done",
};
export interface FinishFacts {
  kind: string;
  approved: boolean;
  written: boolean;
  /** The latest payment approval matches the payments as they are now. */
  paymentsApproved: boolean;
  approvalNeeded?: boolean;
  nothingToPay: boolean;
  fileMade: boolean;
  /** Every acknowledgement the payments need has been given. */
  uploaded: boolean;
  /** Anyone or anything the server still lists as to be paid or recorded. */
  outstanding?: boolean;
}
export function finishStep(f: FinishFacts): FinishStep {
  if (!f.approved) return "APPROVE";
  if (f.kind === "SKIP") return "DONE";
  if (!f.written) return "LOCK";
  if (f.uploaded && !f.outstanding) return "DONE";
  // The payments changed and a new file needs them approved first.
  if (f.approvalNeeded) return "PAYMENTS";
  if (f.fileMade || f.uploaded) return "BANK_FILE";
  if (f.nothingToPay) return f.outstanding ? "BANK_FILE" : "DONE";
  return f.paymentsApproved ? "BANK_FILE" : "PAYMENTS";
}
export const stepsFor = (kind: string): FinishStep[] =>
  kind === "SKIP" ? ["APPROVE", "DONE"] : ["CHECK", "APPROVE", "LOCK", "PAYMENTS", "BANK_FILE", "DONE"];

/**
 * Paid partly by direct deposit and partly by check needs both said: the file uploaded and the checks written.
 * `methods` is unknown when the payments could not be read; then every file that was made has to be marked.
 */
export function allSent(files: { kind: string; status?: string }[], methods: string[] | undefined): boolean {
  const needed = methods
    ? [...(methods.includes("ACH") ? ["BANK_FILE"] : []), ...(methods.includes("CHECK") ? ["CHECKS"] : [])]
    : [...new Set(files.map((f) => f.kind))];
  return needed.length > 0 && needed.every((kind) => files.some((f) => f.kind === kind && f.status === "SENT"));
}

/** Who reversed this run and when, or null while its approval stands. */
export function reversalOf(approval: Approval, runId: string) {
  const found = approval.reversals?.find((r) => r.run_id === runId);
  if (approval.approval?.current === false) return { recorded_at: approval.approval.reversed_at ?? null, recorded_by: approval.approval.reversed_by ?? null };
  return found ?? null;
}

export interface Fix {
  to: string;
  label: string;
}
export const ROUTES = {
  periods: "/hub/team/payroll",
  more: "/hub/team/payroll/more",
  run: (id: string) => `/hub/team/payroll/run/${id}`,
  stubs: (id: string, year: string) => `/hub/team/payroll/run/${id}/paystubs?year=${year}`,
  due: "/hub/team/payroll/due",
  setup: "/hub/team/payroll/setup",
  people: "/hub/team/payroll/people-setup",
  contractors: "/hub/team/payroll/contractors",
  twoStep: twoStepHelp.path,
};
/** Where to go to fix a refusal, from its code and its sentence. Null when this screen is the place. */
export function fixFor(code: string, message = ""): Fix | null {
  const text = `${code} ${message}`;
  if (/contractor|W-9|W-8/i.test(text)) return { to: ROUTES.contractors, label: "Open contractors" };
  if (/TWO_STEP|two-step/i.test(text)) return { to: ROUTES.twoStep, label: "Set up two-step sign-in" };
  if (/PAY_OUT_OF_ORDER|already worked out|already paid on|paid again after/i.test(text)) return { to: ROUTES.periods, label: "Go to pay periods" };
  if (/TAX_PROFILE|TAX_FORM|DEDUCTION|DENVER_PAY|ACCOUNT_(NOT|CHANGED|ON)|MISSING_ACCOUNT|INVALID_(ACCOUNT|ROUTING)|NAME_MISSING|W-4|W-9|deductions|bank account/i.test(text))
    return { to: ROUTES.people, label: "Open people" };
  if (/transfer service/i.test(text)) return { to: `${ROUTES.setup}?step=safety`, label: "Open payroll setup" };
  if (/EMPLOYER|SETUP|LIMITS_NOT|BANK_NOT|EIN_|AGENCY_NOT|ACCOUNTS_NOT_SET|FUNDING|setup/i.test(text)) return { to: ROUTES.setup, label: "Open payroll setup" };
  if (/changed after it was frozen|newer version|PAYDAY_MISSING/i.test(text)) return { to: ROUTES.periods, label: "Go to pay periods" };
  return null;
}

export interface ProblemItem {
  code: string;
  message: string;
  about: string | null;
}
export class PayrollRefusal extends Error {
  code: string;
  problems: ProblemItem[];
  constructor(code: string, message: string, problems: ProblemItem[] = []) {
    super(message);
    this.name = "PayrollRefusal";
    this.code = code;
    this.problems = problems;
  }
}
export const refusalSchema = z.object({
  error: z.string(),
  code: z.string(),
  problems: z.array(z.object({ code: z.string(), message: z.string(), about: z.string().nullable() })).optional(),
});

/** Dollars as typed ("1,200.50") to whole cents. Null when it is not an amount. */
export function toCents(value: string): number | null {
  const clean = value.replace(/[$,\s]/g, "");
  if (!/^\d{1,9}(\.\d{0,2})?$/.test(clean)) return null;
  const [whole, part = ""] = clean.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}
export function todayInDenver(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The database's refusal when an earlier payment would leave an approved later one short of tax held back. */
export const laterRunIn = (message: string) => {
  const found = /the one to (.+) already approved for ([A-Z][a-z]+ \d{1,2}, \d{4}) needs tax held back/.exec(message);
  return found ? { name: found[1], payday: new Date(`${found[2]} 12:00 UTC`).toISOString().slice(0, 10) } : null;
};

/** The payday, unless it is still to come (or before `min`): then today. */
export const suggestedDay = (payday: string | null, today: string, min = "") => (payday && payday <= today && payday >= min ? payday : today);

export const otherYear = (day: string, payday: string | null) => !!day && !!payday && day.slice(0, 4) !== payday.slice(0, 4);

const TAKEABLE = ["NOT_SENT", "NOT_IN_A_FILE", "NOT_RECORDED"];
export type Owed = NonNullable<Payments["outstanding"]>[number];
export const payeeOf = (o: Owed) => o.payee_id ?? o.payeeId ?? "";
/** What the server takes: a person for a payroll, one payment for a contractor run. */
export const pickOf = (o: Owed) => (o.payee_kind === "CONTRACTOR" ? o.payment_id ?? "" : payeeOf(o));

/** Pay in this run that never went out and can be taken back. */
export const takeable = (payments: Payments) => (payments.outstanding ?? []).filter((o) => o.payee_kind !== "AGENCY" && TAKEABLE.includes(o.problem ?? "") && pickOf(o));
