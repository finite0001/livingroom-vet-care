import assert from "node:assert/strict";
import test from "node:test";
import { forgetId, idAlreadySaved, rememberId, unconfirmedId } from "../../src/hub/lib/safe-retry.ts";
import { clearOtherTabWork } from "../../src/hub/lib/hub-storage.ts";
import { savePrivateNote } from "../../src/hub/features/communications/private-note.ts";
import { findSaved, sendingNew } from "../../src/hub/features/clinical/unconfirmed-save.ts";

const id = "10000000-0000-4000-8000-000000000001";
function storage() {
  const values = new Map<string, string>();
  return {
    values, get length() { return values.size; }, clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

test("an unconfirmed id survives a reload, holds nothing typed, and goes at sign-out", () => {
  const tab = storage();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: tab });
  rememberId("staff-a", "treatment:pet-1", "record_patient_treatment", id);
  assert.equal(unconfirmedId("staff-a", "treatment:pet-1", "record_patient_treatment"), id);
  assert.equal(unconfirmedId("staff-a", "treatment:pet-2", "record_patient_treatment"), null);
  assert.equal(unconfirmedId("staff-b", "treatment:pet-1", "record_patient_treatment"), null);
  assert.deepEqual([...tab.values.values()], [id]);
  rememberId("staff-a", "receive", "receive_inventory", "typed text must never be stored");
  assert.equal(tab.length, 1);
  clearOtherTabWork(tab, "staff-a");
  assert.equal(tab.length, 1);
  clearOtherTabWork(tab, null);
  assert.equal(tab.length, 0);
  rememberId("staff-a", "receive", "receive_inventory", id);
  forgetId("staff-a", "receive", "receive_inventory");
  assert.equal(tab.length, 0);
});

test("only a refusal of the same id counts as already saved", () => {
  assert.equal(idAlreadySaved({ code: "23514", message: "Treatment identifier already used" }), true);
  assert.equal(idAlreadySaved({ code: "23514", message: "Prescription operation identity cannot change" }), true);
  assert.equal(idAlreadySaved({ code: "23514", message: "Not enough stock" }), false);
  assert.equal(idAlreadySaved({ message: "Failed to fetch" }), false);
});

test("retrying a private note after a lost reply never adds it twice", async () => {
  const saved = new Map<string, string>();
  let loseReply = true;
  const store = {
    insert: async (noteId: string, content: string) => {
      if (saved.has(noteId)) return { error: { code: "23505", message: "duplicate key" } };
      saved.set(noteId, content);
      return { error: loseReply ? { message: "TypeError: Load failed", code: "" } : null };
    },
    read: async (noteId: string) => ({ data: saved.has(noteId) ? { content: saved.get(noteId)! } : null, error: null }),
  };
  assert.equal(await savePrivateNote("staff-a:conversation", "Call back", store), "unconfirmed");
  assert.equal(await savePrivateNote("staff-a:conversation", "Call back", store), "saved");
  assert.equal(saved.size, 1);
  assert.equal(await savePrivateNote("staff-a:conversation", "Second note", store), "unconfirmed");
  loseReply = false;
  assert.equal(await savePrivateNote("staff-a:conversation", "Second note, edited", store), "earlier-saved");
  assert.equal(await savePrivateNote("staff-a:conversation", "Second note, edited", store), "saved");
  assert.deepEqual([...saved.values()], ["Call back", "Second note", "Second note, edited"]);
});

test("a refused private note keeps no claim that it saved", async () => {
  const store = { insert: async () => ({ error: { code: "42501", message: "permission denied" } }), read: async () => ({ data: null, error: null }) };
  assert.equal(await savePrivateNote("staff-a:refused", "Text", store), "refused");
});

test("an unconfirmed visit note is matched only to the record that save created", () => {
  const text = { visit_at: "2026-09-12T15:30:00.000Z", subjective: "Exam", plan: "" };
  const row = { id: "new", created_by: "staff-a", ...text, visit_at: "2026-09-12T15:30:00+00:00" };
  const sent = sendingNew(text, [{ id: "old" }]);
  assert.equal(findSaved(sent, [row], "staff-a"), row);
  assert.equal(findSaved(sent, [{ ...row, id: "old" }], "staff-a"), undefined, "a note that already existed");
  assert.equal(findSaved(sent, [{ ...row, created_by: "staff-b" }], "staff-a"), undefined);
  assert.equal(findSaved(sent, [{ ...row, subjective: "Other" }], "staff-a"), undefined);
});
