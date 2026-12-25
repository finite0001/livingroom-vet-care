import { test } from "node:test";
import assert from "node:assert/strict";
import {
  denverChosenInstant,
  denverDayStart,
  denverOccurrences,
  formatDenverDateTime,
  denverInstant,
  denverLocal,
  shiftDay,
  defaultBookingTime,
  shortLocalLabel,
  reminderOffsets,
  formatDenverTime,
  formatDenverDayLabel,
} from "../../src/hub/features/scheduling/time.ts";
test("Denver conversion does not depend on workstation timezone", () => {
  assert.equal(denverInstant("2026-10-28T09:00"), "2026-10-28T15:00:00.000Z");
  assert.equal(denverInstant("2027-01-28T09:00"), "2027-01-28T16:00:00.000Z");
  assert.equal(denverLocal("2027-01-28T16:00:00Z"), "2027-01-28T09:00");
});
test("formatDenverTime renders a big 12-hour label in the practice timezone", () => {
  assert.equal(formatDenverTime("2027-01-28T16:00:00Z"), "9:00 AM");
  assert.equal(formatDenverTime("2026-10-28T15:00:00.000Z"), "9:00 AM");
  assert.equal(formatDenverTime("2027-01-28T04:30:00Z"), "9:30 PM");
});
test("formatDenverDayLabel renders a human day for a practice day", () => {
  assert.equal(formatDenverDayLabel("2026-09-23"), "Wednesday, September 23");
  assert.equal(formatDenverDayLabel("2027-01-01"), "Friday, January 1");
});
test("spring gap and autumn repeated hour cannot silently shift bookings", () => {
  assert.throws(() => denverInstant("2027-03-14T02:30"), /does not exist/);
  assert.throws(() => denverInstant("2026-11-01T01:30"), /occurs twice/);
  assert.throws(() => denverInstant("2026-02-30T12:00"), /does not exist/);
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
});
test("reminder settings accept disabled/default/custom and reject unsafe values", () => {
  assert.deepEqual(reminderOffsets(""), []);
  assert.deepEqual(reminderOffsets("48,24"), [48, 24]);
  for (const value of ["0", "-2", "24,24", "1.5", "721", "1,2,3,4,5,6"])
    assert.throws(() => reminderOffsets(value));
});

test("a new booking starts at the next half hour today, otherwise at 9:00 AM", () => {
  const at = (local: string) => defaultBookingTime("2027-01-28", new Date(denverInstant(local)));
  assert.equal(at("2027-01-28T10:20"), "2027-01-28T10:30");
  assert.equal(at("2027-01-28T10:30"), "2027-01-28T11:00");
  assert.equal(at("2027-01-28T10:45"), "2027-01-28T11:00");
  assert.equal(at("2027-01-28T07:10"), "2027-01-28T09:00");
  assert.equal(at("2027-01-28T23:40"), "2027-01-28T09:00");
  assert.equal(at("2027-01-27T15:00"), "2027-01-28T09:00");
});
test("a saved time reads as a short practice-local label", () => {
  assert.equal(shortLocalLabel("2026-12-29T09:00"), "Tue Dec 29, 9:00 AM");
});
test("a repeated fall hour gives both real instants and is never chosen silently", () => {
  assert.deepEqual(denverOccurrences("2026-11-01T01:30:15"), [
    { instant: "2026-11-01T07:30:15.000Z", offset: "-06:00" },
    { instant: "2026-11-01T08:30:15.000Z", offset: "-07:00" },
  ]);
  assert.throws(() => denverChosenInstant("2026-11-01T01:30"), /happened twice/);
  assert.throws(() => denverChosenInstant("2026-11-01T01:30", "-05:00"), /happened twice/);
  assert.equal(denverChosenInstant("2026-11-01T01:30", "-06:00"), "2026-11-01T07:30:00.000Z");
  assert.equal(denverChosenInstant("2026-11-01T01:30", "-07:00"), "2026-11-01T08:30:00.000Z");
});
test("the skipped spring hour has no instant, and the times beside it are unchanged", () => {
  assert.deepEqual(denverOccurrences("2027-03-14T02:30"), []);
  assert.throws(() => denverChosenInstant("2027-03-14T02:30"), /does not exist/);
  assert.throws(() => denverChosenInstant("2027-03-14T02:30", "-06:00"), /does not exist/);
  assert.equal(denverChosenInstant("2027-03-14T01:59:59"), "2027-03-14T08:59:59.000Z");
  assert.equal(denverChosenInstant("2027-03-14T03:00"), "2027-03-14T09:00:00.000Z");
});
test("a shown time names its zone, so the two repeated times differ on screen", () => {
  assert.equal(formatDenverDateTime("2026-11-01T07:30:15.000000Z"), "Nov 1, 2026, 1:30:15 AM MDT");
  assert.equal(formatDenverDateTime("2026-11-01T08:30:15.000000Z"), "Nov 1, 2026, 1:30:15 AM MST");
  assert.equal(denverDayStart("2026-11-01"), "2026-11-01T06:00:00.000Z");
  assert.equal(denverDayStart("2026-11-02"), "2026-11-02T07:00:00.000Z");
});
