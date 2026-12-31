import { SWITCHED_OFF_STATUS } from "../../../../supabase/functions/_shared/switched-off.ts";
import type { z } from "zod";
import { messageProblemsPath, type MessageProblem, type MessageProblemKind } from "../message-problems/model.ts";
import { displayTime, type overviewSchema, type schedulerJobSchema } from "./OperationsState.ts";

export interface Overview extends z.infer<typeof overviewSchema> {}
export interface SchedulerJob extends z.infer<typeof schedulerJobSchema> {}

/** A section under Technical details. */
export type AttentionSection = { section: "blocks" | "runs" | "jobs" | "payments" };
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
  "queue-invoice-reminders": "Invoice reminders",
  "payroll-audit-anchor": "Payroll audit summary",
  "purge-expired-email-payloads": "Email cleanup",
  "scheduler-reconcile": "Checking background jobs",
  "workforce-hourly": "Leave and automatic clock-out",
};

const queueWaitMinutes = 15;
const reminderWaitHours = 24;
const olderThan = (at: string | null, now: string, minutes: number) =>
  at !== null && Date.parse(now) - Date.parse(at) > minutes * 60_000;

type Row = [number, string, string, string, AttentionTarget];
const written = (rows: Row[]): AttentionItem[] => rows
  .filter(([n]) => n > 0)
  .map(([n, one, many, action, target]) => ({ text: `${n} ${n === 1 ? one : many}`, action, target }));

/** The shared message problems in plain words. Each opens the same list Home does. */
export function messageItems(problems: MessageProblem[]): AttentionItem[] {
  const count = (kind: MessageProblemKind) => problems.filter((problem) => problem.kind === kind).length;
  const list = { to: messageProblemsPath };
  return written([
    [count("uncertain"), "message may not have sent", "messages may not have sent", "Check now", list],
    [count("failed"), "message failed to send", "messages failed to send", "Check now", list],
    [count("stuck"), "message got stuck while sending", "messages got stuck while sending", "Check now", list],
    [count("waiting"), "message is still waiting to go out", "messages are still waiting to go out", "Check now", list],
  ]);
}

/** Recorded problems other than messages, in plain words. Zero counts are left out. */
export function otherItems(o: Overview, neverQueuedReminders: number): AttentionItem[] {
  return [
    ...written([
      [o.inbound.unassigned, "message is not matched to a client", "messages are not matched to a client", "Match to a client", { to: "/hub/inbox/review" }],
      [o.inbound.processing_review, "incoming message needs review", "incoming messages need review", "Review", { to: "/hub/inbox/processing" }],
      [o.stripe.quarantined, "card payment update is on hold", "card payment updates are on hold", "Review", { section: "payments" }],
      [neverQueuedReminders, "reminder could not be queued", "reminders could not be queued", "See why", { section: "blocks" }],
      [o.reminders.unresolved_runs, "reminder run never recorded a finish", "reminder runs never recorded a finish", "See details", { section: "runs" }],
    ]),
    // The oldest time also counts updates on hold, which have their own line above.
    ...(o.stripe.quarantined === 0 && o.stripe.queued + o.stripe.processing > 0 && olderThan(o.stripe.oldest_unfinished_at, o.observed_at, queueWaitMinutes)
      ? [{ text: `Card payment updates are not being read. The oldest has waited since ${displayTime(o.stripe.oldest_unfinished_at)}`, action: "Review", target: { section: "payments" as const } }]
      : []),
    ...(o.reminders.candidate_count > 0 && olderThan(o.reminders.oldest_candidate_at, o.observed_at, reminderWaitHours * 60)
      ? [{ text: `Reminders are due but not queued. The oldest was due ${displayTime(o.reminders.oldest_candidate_at)}`, action: "See details", target: { section: "runs" as const } }]
      : []),
  ];
}

/** Jobs whose own switch is off, so they did nothing. Older records say "ok" with the switched-off status. */
export function isSwitchedOff(job: SchedulerJob): boolean {
  return job.outcome === "disabled" || (job.outcome === "ok" && job.status_code === SWITCHED_OFF_STATUS);
}
export function switchedOffNames(jobs: SchedulerJob[]): string[] {
  return jobs.filter(isSwitchedOff).map(({ job }) => jobNames[job]);
}
/** Every background job that needs a look, including any that never ran at all. */
export function backgroundItems(jobs: SchedulerJob[]): AttentionItem[] {
  const seen = new Set(jobs.map(({ job }) => job));
  return [
    ...jobItems(jobs),
    // The audit summary is installed switched off and the database lists it only once it has run.
    ...(Object.keys(jobNames) as SchedulerJob["job"][]).filter((job) => !seen.has(job) && job !== "payroll-audit-anchor")
      .map((job) => ({ text: `Background job “${jobNames[job]}” has never run`, action: "See details", target: { section: "jobs" as const } })),
    // With sending off nothing reaches clients, so it is never just a setting.
    ...(jobs.some((job) => job.job === "dispatch-outbox" && isSwitchedOff(job))
      ? [{ text: "Sending messages is switched off", action: "See details", target: { section: "jobs" as const } }]
      : []),
  ];
}
/** Everything on the Operations list except messages, which Home counts for every staff member. */
export function systemItems(o: Overview, neverQueuedReminders: number, jobs: SchedulerJob[]): AttentionItem[] {
  return [...otherItems(o, neverQueuedReminders), ...backgroundItems(jobs)];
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
