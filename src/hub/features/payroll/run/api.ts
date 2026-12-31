import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { call } from "../../workforce/leave-api";
import { approvalSchema, calcSchema, paymentsSchema, PayrollRefusal, refusalSchema, reviewSchema } from "./model";

/** A payroll server function. A refusal comes back as its own sentence and list of problems. */
async function invoke(name: string, body: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (!error) return data;
  const context = (error as { context?: unknown }).context;
  if (context instanceof Response) {
    const parsed = refusalSchema.safeParse(await context.json().catch(() => null));
    if (parsed.success) throw new PayrollRefusal(parsed.data.code, parsed.data.error, (parsed.data.problems ?? []) as PayrollRefusal["problems"]);
  }
  throw new PayrollRefusal("UNREACHABLE", "Payroll could not be reached. Check the saved records before trying again.");
}

const receipt = z.object({ id: z.string().optional(), run_id: z.string().optional(), action: z.string() });
async function save(name: string, args: Record<string, unknown>) {
  return receipt.parse(await call(name, args));
}

export async function readApproval(runId: string) {
  return approvalSchema.parse(await call("payroll_approval_read", { p_run: runId }));
}
const waitingBase = { id: z.string(), version: z.number().nullable(), name: z.string().nullable(), askedBy: z.string().nullable() };
const values = z.record(z.string(), z.unknown());
const safety = z.object({ bankHoldDays: z.number().nullable(), sensitiveRetentionDays: z.number().nullable() });
const share = z.object({ kind: z.string(), cents: z.number().optional(), basisPoints: z.number().optional() });
const itemSchema = z.discriminatedUnion("kind", [
  z.object({ ...waitingBase, kind: z.literal("RUN"), contentHash: z.string(), preview: calcSchema }),
  z.object({ ...waitingBase, kind: z.literal("PAYMENTS"), preview: reviewSchema }),
  z.object({ ...waitingBase, kind: z.enum(["PAYMENT_SETUP", "AGENCY_SETUP"]), proposed: values, inUse: values.nullable() }),
  z.object({ ...waitingBase, kind: z.literal("BANK_ACCOUNT"), account: z.object({ last4: z.string(), accountType: z.string(), holder: z.string(), holdUntil: z.string().nullable() }) }),
  z.object({ ...waitingBase, kind: z.literal("PAY_SPLIT"), holdUntil: z.string().nullable(), parts: z.array(z.object({ last4: z.string(), accountType: z.string(), rule: share })) }),
  z.object({ ...waitingBase, kind: z.literal("DEDUCTIONS"), effectiveFrom: z.string(), reason: z.string().nullable(), lines: z.array(z.object({ kind: z.string(), label: z.string(), cents: z.number(), maxDisposableBasisPoints: z.number().nullish() })) }),
  z.object({ ...waitingBase, kind: z.literal("SAFETY"), proposed: safety, inUse: safety }),
  z.object({ ...waitingBase, kind: z.literal("LAW_CHALLENGE"), year: z.number(), key: z.string(), valueName: z.string(), valueInUse: z.string(), sourceUrl: z.string().nullable(), result: z.string(), note: z.string() }),
  z.object({ ...waitingBase, kind: z.literal("EXPORT"), fileKind: z.string(), period: z.string(), draft: z.boolean(), reason: z.string() }),
]);
export type WaitingFigures = z.infer<typeof itemSchema>;
/** One thing waiting for the second person, with the figures to decide it. */
export async function readWaitingItem(kind: string, id: string): Promise<WaitingFigures> {
  return itemSchema.parse(await invoke("payroll-approvals", { kind, id }));
}
export const approveRun = (runId: string, hash: string) => save("payroll_approve", { p_run: runId, p_content_hash: hash });
export async function calculate(runId: string, mode: "PREVIEW" | "CALCULATE") {
  return calcSchema.parse(await invoke("payroll-calculate", { runId, mode }));
}
export async function readPayments(runId: string) {
  return paymentsSchema.parse(await call("payroll_payments_read", { p_run: runId }));
}
const specials = z.array(z.object({ id: z.string(), corrects_run_id: z.string().nullable(), reverses_unpaid: z.unknown() }));
export async function readSpecials(year: number) {
  return specials.parse(await call("payroll_special_read", { p_year: year }));
}

export async function reviewPayments(runId: string) {
  return reviewSchema.parse(await invoke("payroll-files", { kind: "PAYMENTS_PREVIEW", runId }));
}
export const releasePayment = (id: string, runId: string, payee: string, code: string, note: string) =>
  save("payroll_payment_review", { p_id: id, p_run: runId, p_payee: payee, p_code: code, p_note: note });
export const approvePayments = (id: string, runId: string, hash: string, totalCents: number) =>
  save("payroll_payments_approve", { p_id: id, p_run: runId, p_batch_hash: hash, p_total_cents: totalCents });

const fileSchema = z.object({ name: z.string(), contentType: z.string(), base64: z.string() });
/** notSent: the person checked that the earlier file, which someone already has, was never sent. */
export interface MakeAgain {
  replaceReason: string | null;
  notSent?: boolean;
}
/** The bytes are returned to the caller once. Never put this in the query cache. */
export async function makeBankFile(runId: string, batchHash: string, again: MakeAgain) {
  return z.object({ file: fileSchema }).parse(await invoke("payroll-files", { kind: "BANK_FILE", runId, batchHash, ...again })).file;
}
const checkSchema = z.object({
  checkNumber: z.string().nullable().optional(),
  payeeName: z.string(),
  amountCents: z.number().int(),
  date: z.string(),
  // The rest of the server's check job; a printable check is offered when it is there.
  payeeAddressLines: z.array(z.string()).optional(),
  amountDigits: z.string().optional(),
  amountWords: z.string().optional(),
  dateText: z.string().optional(),
  memo: z.string().optional(),
  stubLines: z.array(z.object({ label: z.string(), cents: z.number().int() })).optional(),
});
export interface Check extends z.infer<typeof checkSchema> {}
export async function makeChecks(runId: string, batchHash: string, again: MakeAgain) {
  return z
    .object({ checks: z.array(checkSchema) })
    .parse(await invoke("payroll-files", { kind: "CHECKS", runId, batchHash, ...again })).checks;
}
/** "I uploaded it", dated today by the server, or "the checks are written" on the day they were handed over. */
export async function markSent(runId: string, fileId: string, sentOn?: string) {
  return z.object({ paymentComplete: z.boolean() }).parse(await invoke("payroll-files", { kind: "MARK_SENT", runId, fileId, ...(sentOn ? { sentOn } : {}) }));
}
export const sendBack = (id: string, runId: string, kind: "RUN" | "PAYMENTS", reason: string) =>
  save("payroll_send_back", { p_id: id, p_run: runId, p_kind: kind, p_reason: reason });
export const answerSendBack = (id: string, note: string) => save("payroll_send_back_answer", { p_id: id, p_note: note });
/** A file that was never sent, thrown away with the reason. */
/** `notSent`: the person has said a downloaded file never reached the bank. */
export const fileVoid = (fileId: string, reason: string, notSent = false) =>
  save("payroll_file_void", { p_file: fileId, p_reason: reason, ...(notSent ? { p_confirm: true } : {}) });
export const recordOutsidePayment = (id: string, runId: string, paymentId: string, paidOn: string, reference: string) =>
  save("payroll_outside_payment_save", { p_id: id, p_run: runId, p_payment: paymentId, p_paid_on: paidOn, p_reference: reference });
/** The first record stays on file; the payment is owed again. */
export const undoOutsidePayment = (id: string, runId: string, paymentId: string, reason: string) =>
  save("payroll_outside_payment_save", { p_id: id, p_run: runId, p_payment: paymentId, p_paid_on: null, p_reason: reason });
export const saveCheckNumber = (id: string, runId: string, payee: string, number: string) =>
  save("payroll_check_number_save", { p_id: id, p_run: runId, p_payee: payee, p_check_number: number });
export async function accountingFiles(runId: string) {
  return z
    .object({ files: z.array(z.object({ name: z.string(), contentType: z.string(), text: z.string() })) })
    .parse(await invoke("payroll-accounting", { runId, action: "FILES" })).files;
}

const problem = z.object({ code: z.string(), message: z.string(), fix: z.string().nullable(), about: z.string().nullable() });
const owedMoney = z.array(z.object({ label: z.string(), cents: z.number().int() }));
/** The figures shown. Sent back unchanged when saving, so the server can refuse if they moved. */
const expected = z.object({
  planHash: z.string(),
  payday: z.string(),
  people: z.array(z.object({ staffId: z.string(), grossCents: z.number().int(), taxCents: z.number().int(), netCents: z.number().int() })),
});
/** A correction worked out by the server. Nothing is stored until it is saved. */
const correctionSchema = z.object({
  status: z.literal("PLAN"),
  correctionRunId: z.string(),
  ok: z.boolean(),
  markForCpa: z.boolean(),
  steps: z.array(z.string()),
  questions: z.array(z.object({ id: z.string(), ask: z.string(), help: z.string().nullish() })),
  blocks: z.array(problem),
  warnings: z.array(problem),
  afterwards: z.array(z.object({ what: z.string(), dueBy: z.string().nullable() })),
  payToStaff: owedMoney,
  recoverFromStaff: owedMoney,
  recovery: z.object({ takeCents: z.number().int(), leftCents: z.number().int() }).nullable(),
  expected: expected.nullable(),
  canceledPayments: z.array(z.object({ paymentId: z.string(), name: z.string(), netCents: z.number().int(), backupWithholdingCents: z.number().int() })).optional(),
});
export interface Correction extends z.infer<typeof correctionSchema> {}
export async function planCorrection(body: Record<string, unknown>): Promise<Correction> {
  return correctionSchema.parse(await invoke("payroll-calculate", { mode: "PLAN_CORRECTION", ...body })) as Correction;
}

/** Stores what the server worked out, only if it still matches what was shown. The server writes the paystubs. */
export async function savePlan(mode: "SAVE_CORRECTION" | "SAVE_EXTERNAL_PAY", request: Record<string, unknown>, seen: z.infer<typeof expected>) {
  z.object({ status: z.literal("SAVED") }).parse(await invoke("payroll-calculate", { ...request, mode, expected: seen }));
}

const external = z.object({
  status: z.literal("PLAN"),
  ok: z.boolean(),
  name: z.string(),
  blocks: z.array(problem),
  warnings: z.array(problem),
  differences: z.array(z.object({ code: z.string(), enteredCents: z.number().int(), figuredCents: z.number().int() })),
  expected: expected.nullable(),
});
export interface ExternalPlan extends z.infer<typeof external> {}
export async function planExternalPayment(request: Record<string, unknown>): Promise<ExternalPlan> {
  return external.parse(await invoke("payroll-calculate", { ...request, mode: "PLAN_EXTERNAL_PAY" })) as ExternalPlan;
}
