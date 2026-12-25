import assert from "node:assert/strict";
import test from "node:test";
import { contactChannels, defaultChannel } from "../../src/hub/features/communications/contact-channels.ts";
import { deliveryLabel, queuedToast } from "../../src/hub/features/communications/delivery-status.ts";

const phone = "+13035550100", email = "family@example.test";
const yes = { can_message: true, phone_number: "+1 (303) 555-0100" };
const no = { can_message: false, phone_number: phone, block_reason: "consent_missing" as const };

test("texts need the server's yes for the current number", () => {
  assert.equal(contactChannels({ phone, email, consent: yes, loaded: true }).SMS.allowed, true);
  assert.equal(contactChannels({ phone, email, consent: { ...yes, phone_number: "+13035550199" }, loaded: true }).SMS.allowed, false);
  assert.equal(contactChannels({ phone, email, consent: null, loaded: true }).SMS.reason, "no SMS consent on record for this number");
  const loading = contactChannels({ phone, email, consent: undefined, loaded: false });
  assert.deepEqual([loading.SMS.allowed, loading.SMS.reason], [false, null]);
  assert.equal(contactChannels({ phone: null, email: null, consent: null, loaded: true }).EMAIL.reason, "no email address on file");
});

test("a private note is the default only when the client cannot be reached", () => {
  const open = contactChannels({ phone, email, consent: yes, loaded: true });
  const blocked = contactChannels({ phone, email, consent: no, loaded: true });
  assert.equal(defaultChannel(open, "SMS"), "SMS");
  assert.equal(defaultChannel(open, "EMAIL"), "EMAIL");
  assert.equal(defaultChannel(blocked, "SMS"), "EMAIL");
  assert.equal(defaultChannel(contactChannels({ phone, email: null, consent: yes, loaded: true }), "EMAIL"), "SMS");
  assert.equal(defaultChannel(contactChannels({ phone, email: null, consent: no, loaded: true }), "SMS"), "NOTE");
});

test("accepted never reads as delivered, and unknown states say so", () => {
  assert.equal(deliveryLabel("accepted"), "Sent, delivery not confirmed yet");
  assert.equal(deliveryLabel("toString"), "Delivery status unavailable");
  assert.equal(queuedToast("pending", "SMS"), "Text queued");
});
