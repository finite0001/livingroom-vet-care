import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
  clearSentDraft, draftKey, dropEmptyDraft, emptyDraft, readDraft, updateDraft,
} from "../../src/hub/features/communications/message-drafts.ts";
import { clearInvoiceEmailSession } from "../../src/hub/contexts/session-draft-retention.ts";

beforeEach(() => clearInvoiceEmailSession(null));
const mine = draftKey("staff-a", "conversation:1");

test("drafts are separate for each person and conversation", () => {
  updateDraft(mine, { content: "Private to A", channel: "NOTE" });
  assert.equal(readDraft(mine).content, "Private to A");
  assert.equal(readDraft(draftKey("staff-b", "conversation:1")), emptyDraft);
  assert.equal(readDraft(draftKey("staff-a", "conversation:2")), emptyDraft);
});

test("changing who is signed in forgets everyone else's drafts, and signing out forgets all", () => {
  const theirs = draftKey("staff-b", "conversation:1");
  updateDraft(mine, { content: "Private to A" });
  updateDraft(theirs, { content: "Private to B" });
  clearInvoiceEmailSession("staff-b");
  assert.equal(readDraft(mine), emptyDraft);
  assert.equal(readDraft(theirs).content, "Private to B");
  clearInvoiceEmailSession(null);
  assert.equal(readDraft(theirs), emptyDraft);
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
