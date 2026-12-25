import test from "node:test";
import assert from "node:assert/strict";
import { practiceDetails, practiceDetailsAt } from "../../supabase/functions/_shared/practice-details.ts";

const issued = "2026-12-24T16:00:00.123456+00:00";
const saved = { version: 2, name: "Synthetic Clinic", address: { street: "1 Synthetic Way", city: "Boulder", state: "CO", postal_code: "80302" } };
const db = (data: unknown, error: unknown = null) => ({ rpc: async (name: string, args: Record<string, unknown>) => {
  assert.deepEqual([name, args], ["clinic_details_at", { p_at: issued }]);
  return { data, error };
} });

test("an invoice prints the details saved for its issue date", async () => {
  assert.deepEqual(await practiceDetailsAt(db(saved), issued), { name: "Synthetic Clinic", address: "1 Synthetic Way, Boulder, CO", domain: practiceDetails.domain });
});

test("before the settings migration, documents print the built-in details", async () => {
  assert.deepEqual(await practiceDetailsAt(db(null, { code: "PGRST202", message: "Could not find the function" }), issued), practiceDetails);
});

test("a failed or incomplete read stops the document", async () => {
  await assert.rejects(practiceDetailsAt(db(null, { code: "57014" }), issued), { code: "57014" });
  for (const bad of [null, {}, { ...saved, name: "" }, { ...saved, address: { street: "1 Synthetic Way" } }]) {
    await assert.rejects(practiceDetailsAt(db(bad), issued), /unavailable/);
  }
});
