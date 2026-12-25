import { SWITCHED_OFF_STATUS } from "../../../../supabase/functions/_shared/switched-off.ts";
import type { z } from "zod";
import { displayTime, type overviewSchema, type schedulerJobSchema } from "./OperationsState.ts";

export interface Overview extends z.infer<typeof overviewSchema> {}
export interface SchedulerJob extends z.infer<typeof schedulerJobSchema> {}

/** A section under Technical details. */
export type AttentionSection =
  | { section: "outgoing"; filter: string }
  | { section: "blocks" | "runs" | "jobs" | "payments" };
/** Where an item is dealt with: another page, or a section on this one. */
export type AttentionTarget = { to: string } | AttentionSection;

export interface AttentionItem {
  text: string;
  action: string;
  target: AttentionTarget;
}

const jobNames: Record<SchedulerJob["job"], string> = {
  "dispatch-outbox": "Sending messages",
  "process-inbound": "Reading incoming messages",
  "process-stripe-events": "Payment updates",
  "queue-reminders": "Reminders",
  "cleanup-abandoned-attachment": "File cleanup",
  "reconcile-operational-tasks": "Daily task checks",
};

/** Work normally moves within a minute or two. Waiting longer than this is a problem. */
const messageWaitMinutes = 15;
const reminderWaitHours = 24;
const olderThan = (at: string | null, now: string, minutes: number) =>
  at !== null && Date.parse(now) - Date.parse(at) > minutes * 60_000;

type Row = [number, string, string, string, AttentionTarget];
const written = (rows: Row[]): AttentionItem[] => rows
  .filter(([n]) => n > 0)
  .map(([n, one, many, action, target]) => ({ text: `${n} ${n === 1 ? one : many}`, action, target }));

/** Messages that failed, may not have sent, got stuck, or are still waiting. */
export function messageItems({ outbox, observed_at }: Pick<Overview, "outbox" | "observed_at">): AttentionItem[] {
  return [
    ...written([
      [outbox.uncertain, "message may not have sent", "messages may not have sent", "Check now", { section: "outgoing", filter: "uncertain" }],
      [outbox.failed, "message failed to send", "messages failed to send", "Check now", { section: "outgoing", filter: "failed" }],
      [outbox.expired_claims, "message got stuck while sending", "messages got stuck while sending", "Check now", { section: "outgoing", filter: "expired_claim" }],
    ]),
    ...(olderThan(outbox.oldest_pending_at, observed_at, messageWaitMinutes)
      ? [{ text: `Messages are not going out. The oldest has waited since ${displayTime(outbox.oldest_pending_at)}`, action: "Check now", target: { section: "outgoing" as const, filter: "pending" } }]
      : []),
  ];
}
/** The same four problems as messageItems, as a filter on the message queue every staff member can read. */
export function messageProblemFilter(now: number): string {
  const waitedSince = new Date(now - messageWaitMinutes * 60_000).toISOString();
  return `state.in.(failed,uncertain),and(state.eq.claimed,lease_expires_at.lte.${new Date(now).toISOString()}),and(state.eq.pending,created_at.lte.${waitedSince})`;
}

function otherItems(o: Overview): AttentionItem[] {
  return [
    ...written([
      [o.inbound.unassigned, "message is not matched to a client", "messages are not matched to a client", "Match to a client", { to: "/hub/inbox/review" }],
      [o.inbound.processing_review, "incoming message needs review", "incoming messages need review", "Review", { to: "/hub/inbox/processing" }],
      [o.stripe.quarantined, "card payment update is on hold", "card payment updates are on hold", "Review", { section: "payments" }],
      [o.reminders.blocked_handoffs, "reminder was stopped before sending", "reminders were stopped before sending", "See why", { section: "blocks" }],
      [o.reminders.unresolved_runs, "reminder run never recorded a finish", "reminder runs never recorded a finish", "See details", { section: "runs" }],
    ]),
    // The oldest time also counts updates on hold, which have their own line above.
    ...(o.stripe.quarantined === 0 && o.stripe.queued + o.stripe.processing > 0 && olderThan(o.stripe.oldest_unfinished_at, o.observed_at, messageWaitMinutes)
      ? [{ text: `Card payment updates are not being read. The oldest has waited since ${displayTime(o.stripe.oldest_unfinished_at)}`, action: "Review", target: { section: "payments" as const } }]
      : []),
    ...(o.reminders.candidate_count > 0 && olderThan(o.reminders.oldest_candidate_at, o.observed_at, reminderWaitHours * 60)
      ? [{ text: `Reminders are due but not queued. The oldest was due ${displayTime(o.reminders.oldest_candidate_at)}`, action: "See details", target: { section: "runs" as const } }]
      : []),
  ];
}

/** Recorded problems in plain words. Zero counts are left out. */
export function countItems(o: Overview): AttentionItem[] {
  return [...messageItems(o), ...otherItems(o)];
}

/** Workers that answered, but whose own switch is off, so they did nothing. */
export function isSwitchedOff(job: SchedulerJob): boolean {
  return job.outcome === "ok" && job.status_code === SWITCHED_OFF_STATUS;
}
export function switchedOffNames(jobs: SchedulerJob[]): string[] {
  return jobs.filter(isSwitchedOff).map(({ job }) => jobNames[job]);
}
/** Every background job that needs a look, including any that never ran at all. */
export function backgroundItems(jobs: SchedulerJob[]): AttentionItem[] {
  const seen = new Set(jobs.map(({ job }) => job));
  return [
    ...jobItems(jobs),
    ...(Object.keys(jobNames) as SchedulerJob["job"][]).filter((job) => !seen.has(job))
      .map((job) => ({ text: `Background job “${jobNames[job]}” has never run`, action: "See details", target: { section: "jobs" as const } })),
    // With sending off nothing reaches clients, so it is never just a setting.
    ...(jobs.some((job) => job.job === "dispatch-outbox" && isSwitchedOff(job))
      ? [{ text: "Sending messages is switched off", action: "See details", target: { section: "jobs" as const } }]
      : []),
  ];
}
/** Everything on the Operations list except messages, which Home counts for every staff member. */
export function systemItems(o: Overview, jobs: SchedulerJob[]): AttentionItem[] {
  return [...otherItems(o), ...backgroundItems(jobs)];
}

export function jobItems(jobs: SchedulerJob[]): AttentionItem[] {
  return jobs.flatMap((job) => {
    const problem =
      job.outcome === "configuration_missing"
        ? "is not set up yet"
        : job.outcome === "failed"
          ? "failed the last time it ran"
          : job.stale
            ? "has not run on time"
            : null;
    return problem
      ? [{ text: `Background job “${jobNames[job.job]}” ${problem}`, action: "See details", target: { section: "jobs" as const } }]
      : [];
  });
}
