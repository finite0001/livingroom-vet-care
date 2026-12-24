import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
  clearAllDrafts, clearSentDraft, draftKey, dropEmptyDraft, emptyDraft, readDraft, updateDraft,
} from "../../src/hub/features/communications/message-drafts.ts";

beforeEach(clearAllDrafts);
const mine = draftKey("staff-a", "conversation:1");

test("drafts are separate for each person and conversation", () => {
  updateDraft(mine, { content: "Private to A", channel: "NOTE" });
  assert.equal(readDraft(mine).content, "Private to A");
  assert.equal(readDraft(draftKey("staff-b", "conversation:1")), emptyDraft);
  assert.equal(readDraft(draftKey("staff-a", "conversation:2")), emptyDraft);
  clearAllDrafts();
  assert.equal(readDraft(mine), emptyDraft);
});

test("sending clears the sent text but keeps newer typing and the chosen channel", () => {
  updateDraft(mine, { content: "Sent", channel: "NOTE" });
  clearSentDraft(mine, { content: "Sent", subject: "" });
  assert.deepEqual(readDraft(mine), { ...emptyDraft, channel: "NOTE" });
  updateDraft(mine, { content: "Typed later" });
  clearSentDraft(mine, { content: "Sent", subject: "" });
  assert.equal(readDraft(mine).content, "Typed later");
});

test("leaving keeps text and forgets an empty composer", () => {
  updateDraft(mine, { content: "Keep me" });
  dropEmptyDraft(mine);
  assert.equal(readDraft(mine).content, "Keep me");
  updateDraft(mine, { content: "", channel: "NOTE" });
  dropEmptyDraft(mine);
  assert.equal(readDraft(mine), emptyDraft);
});
