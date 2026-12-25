import assert from "node:assert/strict";
import test from "node:test";
import { appWasUpdated, outcomeUnknown, plainError } from "../../src/hub/lib/plain-error.ts";

const words = { action: "clock you in", check: "your time clock" };

test("a lost reply never claims the change failed, in any browser's wording", () => {
  for (const message of ["Failed to fetch", "TypeError: Load failed", "NetworkError when attempting to fetch resource.", "Internal Server Error", "upstream request timeout", ""]) {
    assert.equal(outcomeUnknown({ message, code: "" }), true, message);
    assert.match(plainError({ message, code: "" }, words), /couldn't confirm that\. It may have saved\. Check your time clock/);
  }
  assert.equal(outcomeUnknown(undefined), true);
});

test("technical text is never shown", () => {
  for (const [code, message] of [["23505", 'duplicate key value violates unique constraint "x"'], ["PGRST202", "Could not find the function in the schema cache"], ["22P02", "invalid input syntax for type uuid"], ["42501", 'permission denied for table "y"'], ["PGRST301", "JWT expired"], ["", "Cannot read properties of undefined (reading 'id')"]]) {
    const text = plainError({ code, message }, words);
    assert.doesNotMatch(text, /constraint|schema|uuid|table|JWT|undefined/, text);
  }
});

test("the server's own plain sentences are kept", () => {
  assert.equal(plainError({ code: "PT409", message: "Already clocked in" }, words), "Already clocked in");
  assert.equal(plainError(new Error("This visit is missing its patient or assigned staff."), words), "This visit is missing its patient or assigned staff.");
  assert.equal(plainError({ message: "Error: Not sent. We can't confirm your access right now. Try again in a moment.", code: "" }, words), "Not sent. We can't confirm your access right now. Try again in a moment.");
});

test("a replaced app version is recognised", () => {
  for (const message of ["Failed to fetch dynamically imported module: https://x/a.js", "Importing a module script failed.", "error loading dynamically imported module"]) assert.equal(appWasUpdated(new TypeError(message)), true);
  assert.equal(appWasUpdated(new Error("Failed to fetch")), false);
});
