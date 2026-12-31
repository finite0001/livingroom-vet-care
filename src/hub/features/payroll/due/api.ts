import { supabase } from "@/integrations/supabase/client";
import { call } from "../../workforce/leave-api";
import { functionErrorMessage } from "@/hub/lib/function-error";
import { z } from "zod";
import {
  ledgerSchema, liabilityRowsSchema, paymentSetupSchema, stubRowsSchema,
} from "./reads";

export { call };

const cents = z.number().int();
const period = { key: z.string(), periodStart: z.string(), periodEnd: z.string(), periodLabel: z.string(), dueDate: z.string(), done: z.boolean(), sentence: z.string() };
const dueSchema = z.object({
  today: z.string(),
  payments: z.array(
    z.object({
      ...period, type: z.literal("PAY"), agency: z.string(), agencyName: z.string(), startBy: z.string(), creditCents: cents, amountCents: cents, outstandingCents: cents,
      lines: z.array(z.object({ code: z.string(), cents })), amountFinal: z.boolean(), runIds: z.array(z.string()), notes: z.array(z.string()),
    }),
  ),
  filings: z.array(
    z.object({
      ...period, type: z.literal("FILE"), form: z.string(), sendTo: z.string(), recordAs: z.object({ agency: z.string(), form: z.string() }),
      task: z.object({ taskId: z.string(), periodEnd: z.string(), where: z.string().default(""), status: z.string() }),
    }),
  ),
  credits: z.array(z.object({ agency: z.string(), agencyName: z.string(), returnPeriodEnd: z.string(), leftCents: cents, needsAmendedReturn: z.boolean() })),
  problems: z.array(z.object({ message: z.string(), setup: z.boolean() })),
});
export type Due = z.infer<typeof dueSchema>;
export type DuePayment = Due["payments"][number];
export type DueFiling = Due["filings"][number];
export type DueCredit = Due["credits"][number];
export const readDue = async () => dueSchema.parse(await invoke("payroll-due", { kind: "DUE" }));

const checks = z.array(z.object({ ok: z.boolean(), message: z.string() }));
const figuresSchema = z.object({
  title: z.string(),
  lines: z.array(z.tuple([z.string(), z.string()])),
  tables: z.array(z.object({ title: z.string(), headers: z.array(z.string()), rows: z.array(z.array(z.string())) })),
  checks,
  notes: z.array(z.string()),
});
export type Figures = z.infer<typeof figuresSchema>;
export const readFigures = async (year: number, taskId: string) => figuresSchema.parse(await invoke("payroll-due", { kind: "FILING_FIGURES", year, taskId }));
export const readYearChecks = async (year: number) => z.object({ checks }).parse(await invoke("payroll-due", { kind: "YEAR_CHECKS", year })).checks;

export const readLiabilities = async (year: number) => liabilityRowsSchema.parse(await call("payroll_liabilities_read", { p_year: year }));
export const readLedger = async (year: number) => ledgerSchema.parse(await call("payroll_ledger_read", { p_year: year }));
export const readPaymentSetup = async () => paymentSetupSchema.parse(await call("payroll_payment_setup_read"));
export const readStubs = async (year: number) => stubRowsSchema.parse(await call("payroll_stubs_read", { p_year: year, p_staff: null }));

const receipt = z.object({ id: z.string(), action: z.string() });
export async function ledgerCommand(action: "deposit" | "filing" | "reverse_deposit" | "reverse_filing", data: unknown, id: string) {
  const saved = receipt.parse(await call("payroll_ledger_command", { p_action: action, p_id: id, p_data: data }));
  if (saved.id !== id || saved.action !== action) throw new Error("The save could not be checked. Refresh before trying again.");
}
export async function planDeposit(id: string, runId: string, data: unknown) {
  const saved = receipt.extend(planAmounts).parse(await call("payroll_deposit_plan_save", { p_id: id, p_run: runId, p_data: data }));
  if (saved.id !== id) throw new Error("The save could not be checked. Refresh before trying again.");
  return saved;
}
/** What a planned payment pays, and what was taken off it for credits (negative cents, by pay run). */
const planAmounts = { cents: z.number().int().optional(), adjustments: z.array(z.object({ run_id: z.string(), cents: z.number().int() })).default([]) };
export interface PlanAmounts {
  cents?: number;
  adjustments: { run_id: string; cents: number }[];
}
const plansSchema = z.object({
  deposit_plans: z.array(z.object({ id: z.string(), agency: z.string(), tax_period_end: z.string(), pay_on: z.string(), cancelled_at: z.string().nullable(), ...planAmounts })),
});
export const readDepositPlans = async (runId: string) => plansSchema.parse(await call("payroll_payments_read", { p_run: runId })).deposit_plans;

export interface Problem {
  code: string;
  message: string;
}
/** A server function said no. Carries its own plain sentence and the items to fix. */
export class FunctionRefusal extends Error {
  code: string;
  problems: Problem[];
  constructor(message: string, code: string, problems: Problem[]) {
    super(message);
    this.code = code;
    this.problems = problems;
  }
}
const refusalBody = z.object({
  code: z.string(),
  problems: z.array(z.object({ code: z.string(), message: z.string() })).optional(),
});
export async function invoke(name: string, body: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (!error) return data;
  const message = await functionErrorMessage(error, "This could not be done right now. Try again in a few minutes.");
  const context: unknown = (error as { context?: unknown }).context;
  let detail: z.infer<typeof refusalBody> | null = null;
  if (context instanceof Response) {
    try {
      detail = refusalBody.parse(await context.clone().json());
    } catch {
      /* The sentence above is enough. */
    }
  }
  throw new FunctionRefusal(message, detail?.code ?? "", detail?.problems ?? []);
}
