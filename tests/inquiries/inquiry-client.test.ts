import assert from "node:assert/strict";
import test from "node:test";
import { inquiryClientValues } from "../../src/hub/features/inquiries/inquiry-client.ts";
import { normalizeClientForm, emptyClientForm } from "../../src/hub/components/clients/client-form.ts";

test("an inquiry becomes a client form that can be saved after review", () => {
  const values = inquiryClientValues({ name: " Mary Ann  Example ", email: " new@example.test ", phone: "(303) 555-0100" });
  assert.deepEqual(values, { first_name: "Mary Ann", last_name: "Example", primary_email: "new@example.test", primary_phone: "+1 303 555 0100" });
  assert.equal(normalizeClientForm({ ...emptyClientForm, ...values }).primary_phone, "+13035550100");
});

test("unclear details are left for staff to correct", () => {
  assert.deepEqual(inquiryClientValues({ name: "Sam", email: "a@example.test", phone: null }), {
    first_name: "Sam", last_name: "", primary_email: "a@example.test", primary_phone: "",
  });
  assert.equal(inquiryClientValues({ name: "A B", email: "", phone: "+44 20 7946 0000" }).primary_phone, "+44 20 7946 0000");
});
