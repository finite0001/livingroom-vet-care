import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fixTimeHref, isLikelyForgotten } from "../../src/hub/features/time-clock/my-time.ts";
import { backgroundItems, jobItems, messageItems, otherItems, switchedOffNames, systemItems, type Overview, type SchedulerJob } from "../../src/hub/features/operations/attention.ts";
import { messageProblems, patientNoLongerActive, possibleProblemFilter, writtenAgain, type QueuedMessage } from "../../src/hub/features/message-problems/model.ts";
import { schedulerStatusSchema } from "../../src/hub/features/operations/OperationsState.ts";
import { validRange } from "../../src/hub/features/workforce/model.ts";
import { functionErrorMessage } from "../../src/hub/lib/function-error.ts";
import { canManageSetup, isAdministrator, roleLabels, staffRoles } from "../../src/hub/lib/roles.ts";
import { LONG_SHIFT_HOURS } from "../../src/hub/lib/staff-settings.ts";

test("every role has a name, and only administrators and veterinarians manage set-up", () => {
  for (const role of staffRoles) assert.ok(roleLabels[role]);
  const who = (check: typeof canManageSetup) => staffRoles.filter((role) => check((r) => r === role));
  assert.deepEqual(who(canManageSetup), ["ADMIN", "DVM"]);
  assert.deepEqual(who(isAdministrator), ["ADMIN"]);
});

test("a shift counts as forgotten only past the clinic's long-shift limit", () => {
  assert.equal(isLikelyForgotten(LONG_SHIFT_HOURS * 3600), false);
  assert.equal(isLikelyForgotten(LONG_SHIFT_HOURS * 3600 + 1), true);
  assert.equal(fixTimeHref("a b"), "/hub/team/time-off?tab=time&fix=a%20b");
});

test("a cleared, half-typed, reversed or over-long date range is never sent", () => {
  assert.equal(validRange("2026-12-01", "2026-12-01"), true);
  for (const [from, until] of [["", "2026-12-01"], ["0002-12-01", "2026-12-01"], ["2026-12-02", "2026-12-01"], ["2025-01-01", "2026-12-01"]])
    assert.equal(validRange(from, until), false);
});

const quiet: Overview = {
  observed_at: "2026-12-01T00:00:00Z",
  outbox: { pending: 4, expired_claims: 0, uncertain: 0, failed: 0, oldest_pending_at: null },
  inbound: { processing_review: 0, unassigned: 0 },
  stripe: { queued: 0, processing: 0, quarantined: 0, oldest_unfinished_at: null },
  reminders: { candidate_count: 3, blocked_handoffs: 0, oldest_candidate_at: null, last_run: null, last_completed_at: null, unresolved_runs: 0 },
};
test("ordinary waiting work is not a problem, and every recorded problem is listed", () => {
  assert.deepEqual(otherItems(quiet, 0), []);
  const loud = otherItems({
    ...quiet,
    inbound: { processing_review: 1, unassigned: 2 },
    stripe: { ...quiet.stripe, quarantined: 1 },
    reminders: { ...quiet.reminders, unresolved_runs: 1 },
  }, 1).map((item) => item.text);
  assert.equal(loud.length, 5);
  assert.ok(loud.includes("2 messages are not matched to a client"));
});
test("late, failed and unset background jobs are listed; healthy ones are not", () => {
  const job = (values: Partial<SchedulerJob>): SchedulerJob => ({
    job: "queue-reminders", requested_at: "2026-12-01T00:00:00Z", outcome: "ok", status_code: 200, error_message: null, stale: false, ...values,
  });
  assert.deepEqual(jobItems([job({}), job({ outcome: "dispatched" })]), []);
  assert.equal(jobItems([job({ stale: true }), job({ outcome: "failed" }), job({ outcome: "configuration_missing" })]).length, 3);
});

test("old queues are problems even when nothing has failed", () => {
  const late = "2026-11-30T20:00:00Z", recent = "2026-11-30T23:55:00Z";
  const texts = (o: Overview) => otherItems(o, 0).map((item) => item.text).join(" | ");
  assert.equal(texts({ ...quiet, stripe: { ...quiet.stripe, queued: 2, oldest_unfinished_at: recent } }), "");
  assert.match(texts({ ...quiet, stripe: { ...quiet.stripe, queued: 2, oldest_unfinished_at: late } }), /Card payment updates are not being read/);
  assert.match(texts({ ...quiet, reminders: { ...quiet.reminders, oldest_candidate_at: "2026-11-28T00:00:00Z" } }), /Reminders are due but not queued/);
  assert.equal(texts({ ...quiet, reminders: { ...quiet.reminders, oldest_candidate_at: late } }), "");
});
test("rightly stopped messages never alarm, and real or uncertain ones are never hidden", () => {
  const at = "2026-12-01T00:00:00Z", moved = "Appointment revised";
  const message = (id: string, values: Partial<QueuedMessage>): QueuedMessage => ({ id, state: "failed", last_error: "reminder_source_or_recipient_ineligible", first_attempt_at: null, created_at: at, revision: 1, ...values });
  const kinds = (messages: QueuedMessage[], reason: string | null, held: string[] = []) =>
    messageProblems(messages, new Map(messages.map(({ id }) => [id, reason])), new Set(held), new Set()).map((problem) => problem.kind);
  // Nothing was sent because the visit moved, the care changed, or the invoice was settled or replaced.
  assert.deepEqual(kinds([message("a", {}), message("b", { state: "pending", last_error: null })], moved), []);
  assert.deepEqual(kinds([message("a", { last_error: "invoice_reminder_source_ineligible" }), message("b", { last_error: "invoice_reminder_superseded" })], null), []);
  assert.deepEqual(kinds([message("a", {})], patientNoLongerActive), []);
  // Written again after a rename: the new message carries it. A message that was tried still counts.
  assert.deepEqual(kinds([message("a", {}), message("b", { state: "uncertain" }), message("c", { first_attempt_at: at })], writtenAgain), ["uncertain", "failed"]);
  // Marked handled: it leaves the count and the list, whatever its state.
  assert.deepEqual(messageProblems([message("a", { state: "uncertain" }), message("b", {})], new Map(), new Set(), new Set(["a"])).map(({ id, revision }) => [id, revision]), [["b", 1]]);
  // The same reasons do not excuse a message that was tried, is uncertain, or failed for something else.
  assert.deepEqual(kinds([message("a", { first_attempt_at: at }), message("b", { state: "uncertain" }), message("c", { last_error: "provider_rejected" }), message("d", { last_error: "recipient_suppressed" })], moved), ["failed", "uncertain", "failed", "failed"]);
  assert.deepEqual(kinds([message("a", { last_error: "invoice_reminder_source_ineligible", first_attempt_at: at })], null), ["failed"]);
  // An unknown, unclear or missing reason stays on the list.
  for (const reason of [null, "Reminder invalidated before provider attempt", "Approved message template revised or retired", "Patient status, household or name changed"])
    assert.deepEqual(kinds([message("a", {})], reason), ["failed"]);
  // Waiting for the sending hours is planned. Waiting for no reason is not.
  const waiting = [message("a", { state: "pending", last_error: null }), message("b", { state: "pending", last_error: null }), message("c", { state: "claimed", last_error: null })];
  assert.deepEqual(kinds(waiting, null, ["a", "c"]), ["waiting", "stuck"]);
  assert.deepEqual(messageItems(messageProblems(waiting, new Map(), new Set(), new Set())).map((item) => item.target), [{ to: "/hub/deliveries?show=problems" }, { to: "/hub/deliveries?show=problems" }]);
  for (const state of ["failed", "uncertain", "claimed", "pending"]) assert.ok(possibleProblemFilter(Date.parse(at)).includes(state));
});
test("the reasons that excuse a stopped reminder are ones the database really records", () => {
  const model = readFileSync(new URL("../../src/hub/features/message-problems/model.ts", import.meta.url), "utf8");
  const reasons = [...model.match(/noLongerNeeded = new Set\(\[([^\]]+)/)![1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const folder = new URL("../../supabase/migrations/", import.meta.url);
  const sql = readdirSync(folder).filter((name) => /^2026(09|10[01])/.test(name)).map((name) => readFileSync(new URL(name, folder), "utf8")).join("\n");
  assert.equal(reasons.length, 4);
  for (const reason of reasons) assert.ok(sql.includes(`'${reason}'`), reason);
});
test("a job that never ran is listed, and a switched-off one is never reported as running", () => {
  assert.equal(backgroundItems([]).length, 10);
  assert.ok(backgroundItems([]).every((item) => /has never run$/.test(item.text)));
  const run = (job: SchedulerJob["job"], status_code: number): SchedulerJob => ({ job, requested_at: "2026-12-01T00:00:00Z", outcome: "ok", status_code, error_message: null, stale: false });
  const names = ["dispatch-outbox", "process-inbound", "process-stripe-events", "queue-reminders", "cleanup-abandoned-attachment", "reconcile-operational-tasks", "queue-invoice-reminders", "purge-expired-email-payloads", "scheduler-reconcile", "workforce-hourly"] as const;
  const stored = names.map((name): SchedulerJob => ({ ...run(name, 200), ...(name === "workforce-hourly" ? { outcome: "disabled", status_code: null, requested_at: null } : {}) }));
  assert.deepEqual([backgroundItems(stored), switchedOffNames(stored)], [[], ["Leave and automatic clock-out"]]);
  assert.deepEqual(backgroundItems(names.map((name) => run(name, 200))), []);
  const off = names.map((name) => run(name, name === "queue-reminders" ? 203 : 200));
  assert.deepEqual([backgroundItems(off), switchedOffNames(off)], [[], ["Reminders"]]);
  assert.deepEqual(backgroundItems(names.map((name) => run(name, 203))).map((item) => item.text), ["Sending messages is switched off"]);
});

test("the payroll audit summary is read and named, and is not called missing while switched off", () => {
  // The reply shape of operations_scheduler_jobs for this job, once it has run.
  const row = { job: "payroll-audit-anchor", requested_at: "2026-12-01T13:15:00Z", outcome: "failed", status_code: 500, cadence_seconds: 86400, reconciliation_run_id: null, error_message: null, stale: false };
  const { jobs } = schedulerStatusSchema.parse({ observed_at: "2026-12-01T14:00:00Z", jobs: [row] });
  assert.ok(backgroundItems(jobs).some((item) => item.text.includes("“Payroll audit summary”")));
  assert.ok(!backgroundItems([]).some((item) => item.text.includes("Payroll audit summary")));
});

test("a server function's own explanation is shown, never a raw status or unreadable body", async () => {
  const from = (body: string) => functionErrorMessage({ context: new Response(body, { status: 400 }) }, "Fallback");
  assert.equal(await from('{"error":"Check whether this account already exists"}'), "Check whether this account already exists");
  assert.equal(await from("<html>"), "Fallback");
  assert.equal(await functionErrorMessage(new Error("non-2xx"), "Fallback"), "Fallback");
});
