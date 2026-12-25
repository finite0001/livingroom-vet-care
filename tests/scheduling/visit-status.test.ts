import assert from "node:assert/strict";
import test from "node:test";
import { countVisits, daySummary, todaySummary } from "../../src/hub/features/scheduling/visit-status.ts";

const visit = (status: Parameters<typeof countVisits>[0][number]["status"], visit_type = "clinic") => ({ status, visit_type });

test("cancelled and no-show visits are counted apart from the day's visits", () => {
  const day = [visit("COMPLETED"), visit("CONFIRMED"), visit("SCHEDULED", "housecall"), visit("CANCELLED", "housecall"), visit("NO_SHOW")];
  assert.deepEqual(countVisits(day), { visits: 3, housecalls: 1, open: 2, missed: 2 });
  assert.equal(daySummary(day), "3 visits · 1 house call · 2 cancelled or no-show");
  assert.equal(todaySummary(day), "3 visits today, 2 still to go");
});

test("day summaries read naturally at the edges", () => {
  assert.equal(daySummary([]), "Nothing scheduled");
  assert.equal(todaySummary([visit("CANCELLED")]), "No visits on the books today");
  assert.equal(todaySummary([visit("SCHEDULED")]), "1 visit today");
  assert.equal(todaySummary([visit("COMPLETED")]), "1 visit today, all done");
});
