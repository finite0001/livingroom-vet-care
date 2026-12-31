import assert from "node:assert/strict";
import { test } from "node:test";
import { buildView, refusedYear, statusSchema, yearNeedingAction } from "../../src/hub/features/payroll/year/model.ts";
import { createLawHandler } from "../../supabase/functions/_shared/payroll/server/law.ts";
import { lawFacts, lawFinding, post, review, send, signatures, world } from "../payroll-server/helpers.ts";
import { LAW_REGISTER } from "../../supabase/functions/_shared/payroll/lawwatch/register.ts";

/** The view of what the real server function answers for these database facts. */
async function view(facts: Record<string, unknown> = {}, year = 2027, now = "2027-01-04T17:00:00Z") {
  const w = world({ now: new Date(now), handlers: { payroll_law_read: (a) => lawFacts({ year: a.p_year, ...facts }) } });
  const answer = await send(createLawHandler(w.deps), post({ kind: "STATUS", year }));
  assert.equal(answer.status, 200, answer.text);
  return buildView(statusSchema.parse(answer.json));
}
const unsigned = { signed_off: false, signoffs: [] };
const nothingChecked = { ...unsigned, reviews: [], latest_tables_version: null, can_sign: false };

test("an unchecked year says how many checks it needs and why it cannot be signed", async () => {
  const v = await view(nothingChecked);
  assert.equal(v.headline, `2027 needs ${v.openChecks} checks`);
  assert.match(v.signBlock!, /open checks? first/);
  assert.equal(v.groups.reduce((n, g) => n + g.entries.length, 0), v.openChecks);
  assert.ok(v.groups.every((g) => g.entries.every((c) => c.value && c.sourceUrl.startsWith("https://"))));
});

test("only still correct finishes a check", async () => {
  assert.equal((await view(unsigned)).signBlock, null);
  for (const result of ["UPDATED", "PROBLEM"]) {
    const v = await view({ ...unsigned, reviews: [...LAW_REGISTER.map((e) => review(e.key)), review("fed.ss-wage-base", { result })] });
    assert.equal(v.headline, "2027 needs 1 check");
  }
});

test("two signatures make the year ready; one asks for another person", async () => {
  const one = await view({ signed_off: false, signoffs: [signatures[0]], can_sign: false });
  assert.equal(one.headline, "2027 needs 1 sign-off");
  assert.match(one.signBlock!, /already signed/);
  assert.equal((await view()).headline, "2027 is ready");
});

test("an expired exempt W-4 warns and does not block", async () => {
  const clinic = { ...lawFacts().clinic, exempt_w4s: [{ staff_id: "22222222-2222-4222-8222-222222222222", signed_on: "2026-03-01" }] };
  const v = await view({ ...unsigned, clinic }, 2027, "2027-03-01T17:00:00Z");
  assert.equal(v.signBlock, null);
  assert.match(v.clinic.exempt[0].sentence, /was due 2027-02-16/);
});

test("the deposit schedule must be confirmed", async () => {
  const v = await view({ ...unsigned, deposit_schedule_confirmed: null });
  assert.equal(v.headline, "2027 needs 1 check");
});

test("an open finding holds up signing, even one the watcher could not check", async () => {
  const v = await view({ ...unsigned, findings: [lawFinding("fed.fica-rates", { kind: "CANNOT_CHECK", seen_on: "2027-01-02" })] });
  assert.match(v.signBlock!, /1 open check first/);
  assert.equal(v.findings[0].url?.startsWith("https://"), true);
});

test("a year with no tables says so, and is only raised once it is coming", async () => {
  const v = await view(nothingChecked, 2028, "2027-10-02T17:00:00Z");
  assert.equal(v.headline, "2028 tax numbers are not in the system yet");
  assert.equal(yearNeedingAction([v], "2027-10-02")?.year, 2028);
  assert.equal(yearNeedingAction([v], "2027-09-30"), null);
  assert.equal(yearNeedingAction([v], "2028-03-01"), null);
});

test("a refused pay run names the year", () => {
  assert.equal(refusedYear("2027 tax tables have not been reviewed. Open Payroll setup, Ready for 2027."), 2027);
  assert.equal(refusedYear("Payday 2028-01-07 cannot be run yet. The 2028 tax tables have one sign-off; a second person is needed."), 2028);
  assert.equal(refusedYear("Payroll changed; refresh"), null);
});
