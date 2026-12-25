import assert from "node:assert/strict";
import test from "node:test";
import { displayPhone, phoneFromEntry } from "../../src/lib/phone.ts";

test("saved US numbers are shown the way staff read them", () => {
  for (const value of ["+17205550142", "7205550142", "1 720-555-0142", "(720) 555-0142"]) assert.equal(displayPhone(value), "(720) 555-0142");
});
test("anything that is not a plain US number is shown exactly as recorded", () => {
  for (const value of ["+442071838750", "+17205550142 x12", "Call the barn first", "client@example.test", "555-0142", "+10205550142"]) assert.equal(displayPhone(value), value);
});
test("a missing number stays missing, so each screen keeps its own words for it", () => {
  assert.equal(displayPhone(null), null); assert.equal(displayPhone(undefined), null); assert.equal(displayPhone(""), null);
});
test("showing a number never loses it", () => assert.equal(phoneFromEntry(displayPhone("+17205550142")), "+17205550142"));
