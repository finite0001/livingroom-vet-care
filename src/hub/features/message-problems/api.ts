import { supabase } from "@/integrations/supabase/client";
import { listDailyCommunications } from "@/hub/features/daily-communications/api";
import { initialFilters, type CommunicationCursor } from "@/hub/features/daily-communications/model";
import { messageProblems, patientNoLongerActive, possibleProblemFilter, type MessageProblem, type QueuedMessage } from "./model";

const pageSize = 500;
const batch = 100;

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
      .select("id,state,last_error,first_attempt_at,created_at")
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

export async function readMessageProblems(now = Date.now()): Promise<MessageProblem[]> {
  const messages = await readMessages(now);
  const neverTried = messages.filter((message) => message.first_attempt_at === null).map((message) => message.id);
  const [reasons, held] = await Promise.all([
    readReminderReasons(neverTried),
    messages.some((message) => message.state === "pending") ? readHeld() : new Set<string>(),
  ]);
  return messageProblems(messages, reasons, held);
}
