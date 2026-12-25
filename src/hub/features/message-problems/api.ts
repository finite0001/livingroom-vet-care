import { supabase } from "@/integrations/supabase/client";
import { z } from "zod";
import { listDailyCommunications } from "@/hub/features/daily-communications/api";
import { initialFilters, type CommunicationCursor } from "@/hub/features/daily-communications/model";
import { messageProblems, patientNoLongerActive, possibleProblemFilter, writtenAgain, type MessageProblem, type QueuedMessage } from "./model";

const pageSize = 500;
const batch = 100;

interface MessageProblemRpc {
  rpc(name: "read_message_problem_facts" | "read_handled_messages" | "mark_message_handled", args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}
// Newer than the generated types, so every answer is checked here instead.
const db = supabase as unknown as MessageProblemRpc;

const factsSchema = z.array(z.object({ id: z.string().guid(), revision: z.number().int(), handled: z.boolean(), written_again: z.boolean() }));
const handledSchema = z.object({
  items: z.array(z.object({
    id: z.string().guid(), outbox_id: z.string().guid(), reason: z.string().min(1), handled_at: z.string(),
    handled_by: z.string().nullable(), unchanged: z.boolean(),
  })).max(100),
  has_more: z.boolean(),
});
export type HandledMessage = z.infer<typeof handledSchema>["items"][number];
export interface HandledCursor {
  at: string;
  id: string;
}

async function inBatches<T>(ids: string[], read: (ids: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let at = 0; at < ids.length; at += batch) {
    const { data, error } = await read(ids.slice(at, at + batch));
    if (error) throw error;
    rows.push(...(data ?? []));
  }
  return rows;
}

async function readMessages(now: number): Promise<QueuedMessage[]> {
  const rows: QueuedMessage[] = [];
  for (;;) {
    let query = supabase
      .from("communication_outbox")
      .select("id,state,last_error,first_attempt_at,created_at,revision")
      .or(possibleProblemFilter(now))
      .order("id")
      .limit(pageSize);
    const last = rows.at(-1);
    if (last) query = query.gt("id", last.id);
    const { data, error } = await query;
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

async function readReminderReasons(ids: string[]): Promise<Map<string, string | null>> {
  const links = await inBatches(ids, (some) =>
    supabase.from("reminder_outbox_links").select("outbox_id,job_kind,job_id").in("outbox_id", some));
  const jobs = (kind: string) => links.filter((link) => link.job_kind === kind).map((link) => link.job_id);
  const [care, visits] = await Promise.all([
    inBatches(jobs("care"), (some) =>
      supabase.from("care_reminder_jobs").select("id,invalidation_reason,pets(archived_at,deceased_at)").eq("status", "invalidated").in("id", some)),
    inBatches(jobs("appointment"), (some) =>
      supabase.from("appointment_reminders").select("id,error_message").eq("status", "SKIPPED").in("id", some)),
  ]);
  const reasons = new Map<string, string | null>([
    ...care.map((job) => [`care:${job.id}`, job.pets?.archived_at || job.pets?.deceased_at ? patientNoLongerActive : job.invalidation_reason] as const),
    ...visits.map((job) => [`appointment:${job.id}`, job.error_message] as const),
  ]);
  return new Map(links.flatMap((link) =>
    link.outbox_id ? [[link.outbox_id, reasons.get(`${link.job_kind}:${link.job_id}`) ?? null] as const] : []));
}

/** The server marks a reminder "scheduled" while it waits for the sending hours. */
async function readHeld(): Promise<Set<string>> {
  const held = new Set<string>();
  let cursor: CommunicationCursor | null = null;
  do {
    const page = await listDailyCommunications(initialFilters("scheduled"), cursor);
    for (const row of page.rows) if (row.source === "outbox") held.add(row.id);
    cursor = page.next;
  } while (cursor);
  return held;
}

/** Marked handled and unchanged since, or written again with the pet's current details. */
async function readFacts(actor: string, ids: string[]) {
  const facts = await inBatches(ids, async (some) => {
    const { data, error } = await db.rpc("read_message_problem_facts", { p_actor_id: actor, p_outbox_ids: some });
    return { data: error ? null : factsSchema.parse(data), error };
  });
  const those = (which: "handled" | "written_again") => new Set(facts.filter((fact) => fact[which]).map((fact) => fact.id));
  return { handled: those("handled"), again: those("written_again") };
}

export async function readHandledMessages(actor: string, before: HandledCursor | null) {
  const { data, error } = await db.rpc("read_handled_messages", { p_actor_id: actor, p_before_at: before?.at ?? null, p_before_id: before?.id ?? null, p_limit: 20 });
  if (error) throw error;
  return handledSchema.parse(data);
}

export interface HandledMark {
  requestId: string;
  outboxId: string;
  revision: number;
  reason: string;
}
/** Records that a person dealt with it. The message itself is not sent, cancelled or changed. */
export async function markMessageHandled(actor: string, mark: HandledMark): Promise<void> {
  const { error } = await db.rpc("mark_message_handled", {
    p_actor_id: actor, p_request_id: mark.requestId, p_outbox_id: mark.outboxId, p_expected_revision: mark.revision, p_reason: mark.reason,
  });
  if (error) throw error;
}

export async function readMessageProblems(actor: string, now = Date.now()): Promise<MessageProblem[]> {
  const messages = await readMessages(now);
  const neverTried = messages.filter((message) => message.first_attempt_at === null).map((message) => message.id);
  const [reasons, held, facts] = await Promise.all([
    readReminderReasons(neverTried),
    messages.some((message) => message.state === "pending") ? readHeld() : new Set<string>(),
    readFacts(actor, messages.map((message) => message.id)),
  ]);
  for (const id of facts.again) reasons.set(id, writtenAgain);
  return messageProblems(messages, reasons, held, facts.handled);
}
