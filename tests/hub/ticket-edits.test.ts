import assert from "node:assert/strict";
import test from "node:test";
import { conflictingFields, dropSaved, setEdit, ticketForm } from "../../src/hub/features/tickets/ticket-edits.ts";
import type { Ticket } from "../../src/hub/hooks/use-tickets.ts";

const ticket = { id: "t", status: "OPEN", notes: null, pet_name: "Luna", new_client: false } as Ticket;

test("a colleague's change to another field shows through and is never an edit", () => {
  const edits = setEdit(ticket, {}, "notes", "Mine");
  const latest = { ...ticket, status: "DVM_REVIEW" } as Ticket;
  assert.equal(ticketForm(latest, edits).status, "DVM_REVIEW");
  assert.equal(ticketForm(latest, edits).notes, "Mine");
  assert.deepEqual(Object.keys(edits), ["notes"]);
  assert.deepEqual(conflictingFields(latest, edits), []);
});

test("a colleague's change to the same field is a conflict unless it matches", () => {
  const edits = setEdit(ticket, setEdit(ticket, {}, "notes", "M"), "notes", "Mine");
  assert.deepEqual(conflictingFields({ ...ticket, notes: "Theirs" }, edits), ["notes"]);
  assert.deepEqual(conflictingFields({ ...ticket, notes: "Mine" }, edits), []);
});

test("putting a field back is no change", () => {
  assert.deepEqual(setEdit(ticket, setEdit(ticket, {}, "notes", "Mine"), "notes", null), {});
});

test("typing during a save is kept", () => {
  const sent = setEdit(ticket, setEdit(ticket, {}, "notes", "Mine"), "pet_name", "Lunar");
  const typed = setEdit(ticket, sent, "notes", "Mine too");
  assert.deepEqual(dropSaved(typed, sent), { notes: { value: "Mine too", original: "Mine" } });
});
