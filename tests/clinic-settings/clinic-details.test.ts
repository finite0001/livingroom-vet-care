import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { practice, practiceAddress } from "../../src/config/practice.ts";
import { builtInClinicDetails, clinicDetailsSchema, publicClinicDetailsSchema } from "../../src/shared/clinic-details.ts";
import { practiceDetails } from "../../supabase/functions/_shared/practice-details.ts";

const migration = await readFile(new URL("../../supabase/migrations/20261224160000_clinic_settings.sql", import.meta.url), "utf8");

test("the database starts with the details the website already shows", () => {
  const seed = /declare d jsonb:='(\{[\s\S]*?\n\})';/.exec(migration);
  assert.ok(seed, "The migration seeds one set of details");
  assert.deepEqual(JSON.parse(seed[1].replaceAll("''", "'")), { ...builtInClinicDetails, legal_name: "" });
});

test("documents made by edge functions carry the website's clinic details", () => {
  assert.deepEqual({ ...practiceDetails }, { name: practice.name, address: practiceAddress, domain: practice.domain });
  assert.ok(migration.includes(`"name":"${practice.name}","address":"${practiceAddress}","domain":"${practice.domain}"`),
    "New estimates carry the same details");
});

test("the built-in details are complete enough to show and to save", () => {
  assert.equal(clinicDetailsSchema.safeParse(builtInClinicDetails).success, true);
  assert.equal(publicClinicDetailsSchema.safeParse({ version: 1, ...builtInClinicDetails }).success, true);
  assert.equal(publicClinicDetailsSchema.safeParse(builtInClinicDetails).success, false);
});

test("the form refuses what the database refuses", () => {
  const good = builtInClinicDetails;
  const bad: [string, unknown][] = [
    ["unknown field", { ...good, fax: "none" }],
    ["empty name", { ...good, name: "" }],
    ["padded name", { ...good, name: " The Living Room Vet" }],
    ["name on two lines", { ...good, name: "The Living\nRoom Vet" }],
    ["unformatted phone", { ...good, phone: "3035550100" }],
    ["impossible area code", { ...good, phone: "(103) 555-0100" }],
    ["email without a full domain", { ...good, email: "a@b" }],
    ["long state", { ...good, address: { ...good.address, state: "Colorado" } }],
    ["short ZIP", { ...good, address: { ...good.address, postal_code: "8030" } }],
    ["empty emergency instructions", { ...good, emergency_instructions: "" }],
    ["planned without a target", { ...good, opening: { ...good.opening, clinic: { status: "planned", target: "" } } }],
    ["unknown status", { ...good, opening: { ...good.opening, clinic: { status: "closed", target: "Soon" } } }],
  ];
  for (const [label, value] of bad) assert.equal(clinicDetailsSchema.safeParse(value).success, false, label);
  assert.equal(clinicDetailsSchema.safeParse({ ...good, legal_name: "Synthetic Clinic PLLC", opening: { ...good.opening, clinic: { status: "open", target: "" } } }).success, true);
});
