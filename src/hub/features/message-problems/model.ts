/**
 * The one rule for "a person must act on this message". Home's count, the
 * Operations list and the page both link to all come from it.
 * Anything it cannot explain stays on the list.
 */
export const messageProblemsPath = "/hub/deliveries?show=problems";

/** Messages normally leave within a minute or two. Waiting longer than this is a problem. */
export const messageWaitMinutes = 15;

export interface QueuedMessage {
  id: string;
  state: string;
  last_error: string | null;
  first_attempt_at: string | null;
  created_at: string;
}
export type MessageProblemKind = "uncertain" | "failed" | "stuck" | "waiting";
export interface MessageProblem {
  id: string;
  kind: MessageProblemKind;
  created_at: string;
}

/** Server filter for the messages worth looking at. The rule below has the last word. */
export function possibleProblemFilter(now: number): string {
  const waitedSince = new Date(now - messageWaitMinutes * 60_000).toISOString();
  return `state.in.(failed,uncertain),and(state.eq.claimed,lease_expires_at.lte.${new Date(now).toISOString()}),and(state.eq.pending,created_at.lte.${waitedSince})`;
}

/** Recorded on a reminder when the visit or care it was about changed. No longer wanted, so rightly not sent. */
const noLongerNeeded = new Set([
  "Appointment revised",
  "Vaccine plan revised or retired",
  "Lab order revised or cancelled",
  "Recurring care plan revised, completed, paused or retired",
]);
/**
 * "Patient status, household or name changed" is not on the list above: a renamed pet
 * still needs its care, and that reminder is not written again. Only a pet that has
 * died or been archived excuses it, which api.ts checks and passes as this reason.
 */
export const patientNoLongerActive = "patient_no_longer_active";
/** Invoice reminders are checked again every hour, and a new one is written if the client still owes. */
const invoiceReminderStops = new Set(["invoice_reminder_source_ineligible", "invoice_reminder_superseded"]);
const reminderStop = "reminder_source_or_recipient_ineligible";

/** Stopped on purpose, before anything was sent. An attempted or uncertain message never qualifies. */
export function rightlyStopped(message: QueuedMessage, reminderReason: string | null | undefined): boolean {
  if (message.first_attempt_at !== null || message.state === "uncertain") return false;
  if (message.state === "failed" && invoiceReminderStops.has(message.last_error ?? "")) return true;
  return (reminderReason === patientNoLongerActive || noLongerNeeded.has(reminderReason ?? ""))
    && (message.state !== "failed" || message.last_error === reminderStop);
}

const kinds: Record<string, MessageProblemKind> = { uncertain: "uncertain", failed: "failed", claimed: "stuck", pending: "waiting" };

export function messageProblems(
  messages: QueuedMessage[],
  /** Why the reminder behind a message was stopped, by message. */
  reminderReasons: ReadonlyMap<string, string | null>,
  /** Messages held on purpose until the sending hours open. */
  held: ReadonlySet<string>,
): MessageProblem[] {
  return messages
    .filter((message) => !rightlyStopped(message, reminderReasons.get(message.id)))
    .filter((message) => !(message.state === "pending" && held.has(message.id)))
    .map(({ id, state, created_at }) => ({ id, created_at, kind: kinds[state] ?? "failed" }))
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
}
