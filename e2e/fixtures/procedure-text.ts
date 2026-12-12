import { expect, type Page } from "@playwright/test";

interface Target {
  actor: string;
  client: string;
  pet: string;
  family: "authorization" | "estimate";
  grantId: string;
  recipient: string;
  at?: string;
  expiresAt?: string;
}

export async function simulateText(page: Page, input: Target) {
  const state = {
    blocked: false, uncertain: false, id: "", count: 0,
    hash: "c".repeat(64),
  };
  const target = {
    p_actor_id: input.actor, p_client_id: input.client, p_pet_id: input.pet, p_grant_id: input.grantId,
    p_family: input.family,
  };
  const endpoint = "http://127.0.0.1:54321/rest/v1/rpc/";
  const outbox = "baef0000-1234-4321-a000-000000000082";
  const phone = "+13035550100";
  const at = input.at ?? "2030-01-10T17:00:00Z";
  await page.route(endpoint + "review_procedure_text", (route) => {
    expect(route.request().postDataJSON()).toEqual(target);
    return route.fulfill({json: {
      actor_id: input.actor, client_id: input.client, pet_id: input.pet, family: input.family, grant_id: input.grantId,
      recipient_label: input.recipient, phone, expires_at: input.expiresAt ?? "2030-01-11T17:00:00Z",
      body_template: input.family === "authorization"
        ? "The Living Room Vet: Review your visit forms securely. {{authorization_link}}"
        : "The Living Room Vet: Review your estimate securely. {{estimate_link}}",
      latest: state.id ? { id: state.id, outbox_id: outbox, state: state.uncertain ? "uncertain" : "pending",
        recipient: phone, queued_at: at, updated_at: at, attempted: state.uncertain } : null,
      block_reason: state.blocked ? "shared_phone" : null, review_hash: state.hash,
    }});
  });
  await page.route(endpoint + "queue_procedure_text", route => {
    const request = route.request().postDataJSON();
    expect(request).toEqual({ ...target, p_id: expect.stringMatching(/^[0-9a-f-]{36}$/), p_confirm_recipient: true,
      p_previous_id: null, p_review_hash: state.hash });
    state.count++;
    state.id = request.p_id;
    return route.fulfill({ json: {id: state.id, outbox_id: outbox} });
  });
  return state;
}
