import { test } from "node:test";
import assert from "node:assert/strict";
import { fixTimeHref, isLikelyForgotten } from "../../src/hub/features/time-clock/my-time.ts";
import { backgroundItems, countItems, jobItems, messageItems, messageProblemFilter, switchedOffNames, systemItems, type Overview, type SchedulerJob } from "../../src/hub/features/operations/attention.ts";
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
  assert.deepEqual(countItems(quiet), []);
  const loud = countItems({
    ...quiet,
    outbox: { ...quiet.outbox, expired_claims: 1, uncertain: 1, failed: 2 },
    inbound: { processing_review: 1, unassigned: 2 },
    stripe: { ...quiet.stripe, quarantined: 1 },
    reminders: { ...quiet.reminders, blocked_handoffs: 1, unresolved_runs: 1 },
  }).map((item) => item.text);
  assert.equal(loud.length, 8);
  assert.ok(loud.includes("1 message may not have sent"));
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
  const texts = (o: Overview) => countItems(o).map((item) => item.text).join(" | ");
  assert.equal(texts({ ...quiet, outbox: { ...quiet.outbox, oldest_pending_at: recent } }), "");
  assert.match(texts({ ...quiet, outbox: { ...quiet.outbox, oldest_pending_at: late } }), /Messages are not going out\. The oldest has waited since/);
  assert.match(texts({ ...quiet, stripe: { ...quiet.stripe, queued: 2, oldest_unfinished_at: late } }), /Card payment updates are not being read/);
  assert.match(texts({ ...quiet, reminders: { ...quiet.reminders, oldest_candidate_at: "2026-11-28T00:00:00Z" } }), /Reminders are due but not queued/);
  assert.equal(texts({ ...quiet, reminders: { ...quiet.reminders, oldest_candidate_at: late } }), "");
});
test("Home and Operations use one definition of a message problem", () => {
  const now = Date.parse(quiet.observed_at);
  const filter = messageProblemFilter(now);
  // Fifteen minutes is the shared limit: the filter's cut-off is where messageItems starts to report.
  const cutoff = filter.match(/created_at\.lte\.([^)]+)/)![1];
  const at = (ms: number) => messageItems({ ...quiet, outbox: { ...quiet.outbox, oldest_pending_at: new Date(Date.parse(cutoff) + ms).toISOString() } }).length;
  assert.deepEqual([at(-1), at(1)], [1, 0]);
  for (const state of ["failed", "uncertain", "claimed", "pending"]) assert.ok(filter.includes(state));
  const loud = { ...quiet, outbox: { ...quiet.outbox, failed: 1 }, stripe: { ...quiet.stripe, quarantined: 1 } };
  assert.equal(messageItems(loud).length + systemItems(loud, []).length, countItems(loud).length + backgroundItems([]).length);
});
test("a job that never ran is listed, and a switched-off one is never reported as running", () => {
  assert.equal(backgroundItems([]).length, 6);
  assert.ok(backgroundItems([]).every((item) => /has never run$/.test(item.text)));
  const run = (job: SchedulerJob["job"], status_code: number): SchedulerJob => ({ job, requested_at: "2026-12-01T00:00:00Z", outcome: "ok", status_code, error_message: null, stale: false });
  const names = ["dispatch-outbox", "process-inbound", "process-stripe-events", "queue-reminders", "cleanup-abandoned-attachment", "reconcile-operational-tasks"] as const;
  assert.deepEqual(backgroundItems(names.map((name) => run(name, 200))), []);
  const off = names.map((name) => run(name, name === "queue-reminders" ? 203 : 200));
  assert.deepEqual([backgroundItems(off), switchedOffNames(off)], [[], ["Reminders"]]);
  assert.deepEqual(backgroundItems(names.map((name) => run(name, 203))).map((item) => item.text), ["Sending messages is switched off"]);
});

test("a server function's own explanation is shown, never a raw status or unreadable body", async () => {
  const from = (body: string) => functionErrorMessage({ context: new Response(body, { status: 400 }) }, "Fallback");
  assert.equal(await from('{"error":"Check whether this account already exists"}'), "Check whether this account already exists");
  assert.equal(await from("<html>"), "Fallback");
  assert.equal(await functionErrorMessage(new Error("non-2xx"), "Fallback"), "Fallback");
});
