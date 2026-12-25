import assert from "node:assert/strict";
import test from "node:test";
import { reportRange, reportToday } from "../../src/hub/features/controlled-drugs/register/report-range.ts";

const now = new Date("2026-12-24T18:30:00.000Z");
const hours = (range: { from_at: string; to_at: string }) => (Date.parse(range.to_at) - Date.parse(range.from_at)) / 3600000;
test("a report covers whole Boulder days and today stops at the time shown", () => {
  assert.deepEqual(reportRange("2026-12-20", "2026-12-22", now), { from_at: "2026-12-20T07:00:00.000Z", to_at: "2026-12-23T07:00:00.000Z" });
  assert.deepEqual(reportRange("2026-12-24", "2026-12-24", now), { from_at: "2026-12-24T07:00:00.000Z", to_at: now.toISOString() });
  assert.equal(reportToday(new Date("2026-12-24T06:30:00.000Z")), "2026-12-23");
});
test("the 23-hour and 25-hour days are covered completely", () => {
  const later = new Date("2027-06-01T12:00:00.000Z");
  assert.equal(hours(reportRange("2027-03-14", "2027-03-14", later)), 23);
  assert.equal(hours(reportRange("2026-11-01", "2026-11-01", later)), 25);
});
test("the 31-day limit is kept, and the extra fall hour is explained instead of trimmed", () => {
  assert.equal(hours(reportRange("2026-11-02", "2026-12-02", now)), 31 * 24);
  assert.throws(() => reportRange("2026-10-20", "2026-11-19", now), /one hour longer/);
  assert.throws(() => reportRange("2026-11-02", "2026-12-03", now), /up to 31 days/);
});
test("empty, reversed and future days are refused", () => {
  assert.throws(() => reportRange("", "2026-12-22", now), /Choose the first/);
  assert.throws(() => reportRange("2026-12-23", "2026-12-22", now), /on or before/);
  assert.throws(() => reportRange("2026-12-23", "2026-12-25", now), /future/);
});
