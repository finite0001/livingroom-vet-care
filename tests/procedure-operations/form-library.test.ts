import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLibrary, type FormProcedure, type SectionKind } from "../../src/hub/features/form-library/model.ts";
import { formTargets, isChanged, linkedProcedures, previewForms } from "../../src/hub/features/form-library/helpers.ts";
import { matchingVisits, parseFormVisits, throughDay } from "../../src/hub/features/form-library/visits.ts";
import { starters } from "../../src/hub/features/form-library/starters.ts";
import { termsSchema } from "../../supabase/functions/procedure-authorization/contract.ts";

const id = (n: number) => "12340000-0000-4000-8000-" + String(n).padStart(12, "0");
const actor = id(1);
const date = "2030-10-06T19:00:00Z";
const ref = (n: number) => ({ id: id(n), version: 1 });
function section(n: number, kind: SectionKind) {
  return { id: id(n), kind, draft: null, approved: {
    version: 1, title: "Section " + n, body: "Words " + n, reviewed_at: date, reviewed_by: actor,
    reviewer: "Reviewer", review_note: "Synthetic review",
  } };
}
const base: FormProcedure = {
  id: id(6), name: "Blood test", version: 3, provided: true, category: "diagnostics",
  species: "both", subcategory: "laboratory", revision: 2, procedure_version: 3,
  open_requests: 1, consent: ref(2), waiver: ref(4), liability: ref(5),
};
function example() {
  const library = parseLibrary({
    actor_id: actor, can_manage: true, sections: [
      section(2, "consent"), section(3, "consent"), section(4, "waiver"),
      { ...section(5, "liability"), draft: {
        title: "Updated", body: "New language", version: 2, edited_at: date, edited_by: actor, editor: null,
      } },
    ],
    procedures: [base, { ...base, id: id(7), name: "Urine test", consent: ref(3), waiver: null },
      { ...base, id: id(8), name: "Inactive test", provided: false }],
  }, actor);
  return { library, rows: library.procedures.filter(p => p.provided), publishing: library.sections[3] };
}

test("preview combines one shared change with both specific consents and no new optional choices", () => {
  const { library, rows, publishing } = example();
  assert.equal(linkedProcedures(library, publishing).length, 3);
  const next = previewForms(library, rows, {}, publishing);
  assert.equal(next.error, null);
  assert.deepEqual(next.forms.map(f => termsSchema.parse(f.terms)), [
    { consent: "Words 2", waiver: "Words 4", liability: "New language" },
    { consent: "Words 3", liability: "New language" },
  ]);
  assert.equal(publishing.approved?.body, "Words 5");
  assert.deepEqual(formTargets(rows)[0], { procedure_id: base.id, expected_revision: 2, procedure_version: 3 });
  for (const bad of [rows.slice(0, 1), [...rows, rows[0]], library.procedures]) {
    assert.ok(previewForms(library, bad, {}, publishing).error);
  }
});

test("assignment excludes unchanged procedures, rejects stale or wrong-kind wording and requires consent", () => {
  const { library, rows } = example();
  const changes = { waiver: null };
  assert.equal(isChanged(rows[0], changes), true);
  assert.equal(isChanged(rows[1], changes), false);
  assert.equal(isChanged({ ...rows[1], version: 4 }, { consent: ref(3) }), true);
  assert.deepEqual(previewForms(library, [rows[0]], changes).forms[0].terms, { consent: "Words 2", liability: "Words 5" });
  for (const invalid of [{ consent: ref(4) }, { liability: { id: id(5), version: 2 } }, { waiver: ref(99) }]) {
    const preview = previewForms(library, rows, invalid);
    assert.ok(preview.error);
    assert.equal(preview.forms.length, 0);
  }
  assert.ok(previewForms(library, [rows[0], { ...rows[1], consent: null }], changes).error);
});

test("form reads reject mismatched sessions, duplicated identifiers, leaked drafts and unbound versions", () => {
  const { library, rows } = example();
  assert.throws(() => parseLibrary(library, id(99)));
  assert.throws(() => parseLibrary({ ...library, can_manage: false }, actor));
  assert.throws(() => parseLibrary({ ...library, procedures: [...rows, rows[0]] }, actor));
  for (const invalid of [{ consent: null }, { consent: ref(4) }, { waiver: ref(12) }, { revision: 0 },
    { liability: { id: id(5), version: 2 } }]) {
    assert.throws(() => parseLibrary({ ...library, procedures: [{ ...base, ...invalid }] }, actor));
  }
  assert.throws(() => parseLibrary({ ...library, sections: [...library.sections, library.sections[0]] }, actor));
});

test("the visit list uses Mountain calendar dates and blocks data outside its scope", () => {
  assert.equal(throughDay("2027-03-13", 7), "2027-03-19");
  assert.equal(throughDay("2027-11-06", 31), "2027-12-06");
  assert.equal(throughDay("2027-02-29", 1), null);
  assert.equal(throughDay("2028-02-29", 1), "2028-02-29");
  assert.equal(throughDay("2027-04-12", 32), null);
  const from = "2027-03-14";
  const row = { appointment_id: id(7), pet_id: id(8), client_id: id(9), patient_name: "Poppy", owner_name: "Owner",
    scheduled_at: "2027-03-15T05:59:59Z", procedures: [
      { id: id(3), name: "Blood test", status: "changed", revision: 2 },
      { id: id(4), name: "Ultrasound", status: "approved", revision: 1 },
    ] };
  const payload = { actor_id: actor, visits: [row] };
  const rows = parseFormVisits(payload, actor, from, from);
  assert.equal(matchingVisits(rows, "BLOOD", "review").length, 1);
  assert.equal(matchingVisits(rows, "blood", "approved").length, 0);
  assert.equal(matchingVisits(rows, "poppy", "approved").length, 1);
  assert.throws(() => parseFormVisits(payload, id(99), from, from));
  assert.throws(() => parseFormVisits({ ...payload, visits: [row, row] }, actor, from, from));
  for (const extra of [{ scheduled_at: "2027-03-15T06:00:00Z" }, { url: "private" }, { procedures: [] }]) {
    assert.throws(() => parseFormVisits({ ...payload, visits: [{ ...row, ...extra }] }, actor, from, from));
  }
});

test("starter language is unassigned plain text without imported clinic policies", () => {
  assert.equal(starters.length, new Set(starters.map(s => s.title)).size);
  assert.deepEqual(new Set(starters.map(s => s.kind)), new Set(["consent", "liability", "waiver"]));
  for (const example of starters) {
    assert.deepEqual(Object.keys(example).sort(), ["body", "kind", "title"]);
    assert.doesNotMatch(example.body, /Green ?Tree|California|all liability|15 days|https?:|\$\d/i);
    assert.ok(example.body.trim() && example.body.length <= 12000);
  }
});
