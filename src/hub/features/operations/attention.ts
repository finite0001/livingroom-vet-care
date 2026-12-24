import type { z } from "zod";
import type { overviewSchema, schedulerJobSchema } from "./OperationsState.ts";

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

/** Recorded problems in plain words. Zero counts are left out. */
export function countItems(o: Overview): AttentionItem[] {
  const rows: [number, string, string, string, AttentionTarget][] = [
    [o.outbox.uncertain, "message may not have sent", "messages may not have sent", "Check now", { section: "outgoing", filter: "uncertain" }],
    [o.outbox.failed, "message failed to send", "messages failed to send", "Check now", { section: "outgoing", filter: "failed" }],
    [o.outbox.expired_claims, "message got stuck while sending", "messages got stuck while sending", "Check now", { section: "outgoing", filter: "expired_claim" }],
    [o.inbound.unassigned, "message is not matched to a client", "messages are not matched to a client", "Match to a client", { to: "/hub/inbox/review" }],
    [o.inbound.processing_review, "incoming message needs review", "incoming messages need review", "Review", { to: "/hub/inbox/processing" }],
    [o.stripe.quarantined, "card payment update is on hold", "card payment updates are on hold", "Review", { section: "payments" }],
    [o.reminders.blocked_handoffs, "reminder was stopped before sending", "reminders were stopped before sending", "See why", { section: "blocks" }],
    [o.reminders.unresolved_runs, "reminder run never recorded a finish", "reminder runs never recorded a finish", "See details", { section: "runs" }],
  ];
  return rows
    .filter(([n]) => n > 0)
    .map(([n, one, many, action, target]) => ({ text: `${n} ${n === 1 ? one : many}`, action, target }));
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
