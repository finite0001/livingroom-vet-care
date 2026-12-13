import { expect, test, type Page } from "@playwright/test";
import { addEvent, orderFixture, rowFixture, signedExternal } from "../../tests/prescriptions/pharmacy-fixture";
import { upgradeReturnPrint } from "../../tests/prescriptions/reconciliation-fixture";
import type { Stage } from "../../src/hub/features/pharmacy/model";

const checked = "2026-10-17T18:30:00Z";
export async function mockPharmacy(page: Page, signer = true) {
  const order = orderFixture(signer);
  const state = {
    order, writes: [] as Stage[], searches: [] as string[], outside: [] as string[],
    failRead: false, loseSave: false, stale: false, printReads: 0,
  };
  const actor = order.actor_id;
  const role = signer ? "DVM" : "STAFF";
  const user = { id: actor, email: "test@example.test", role: "authenticated", aud: "authenticated",
    app_metadata: {}, user_metadata: {}, created_at: checked };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = Buffer.from(JSON.stringify({ sub: actor, role: user.role, aud: user.aud, exp })).toString("base64url");
  const session = { access_token: "eyJhbGciOiJIUzI1NiJ9." + jwt + ".synthetic", refresh_token: "synthetic",
    expires_in: 3600, expires_at: exp, user, token_type: "bearer" };
  const profile = { id: actor, full_name: "Test Staff", first_name: "Test", last_name: "Staff", role, is_active: true };
  await page.addInitScript(value => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  await page.context().route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === test.info().project.use.baseURL) return route.continue();
    if (url.origin !== "http://127.0.0.1:54321") {
      if (/chewy|cvs|walgreens|fdbvela/i.test(url.hostname)) state.outside.push(url.hostname);
      return route.abort();
    }
    const rpc = url.pathname.split("/").at(-1)!;
    const args = route.request().postDataJSON() ?? {};
    const send = (json: unknown) => route.fulfill({ json });
    if (rpc.includes("external_pharmacy")) expect(args.p_actor_id).toBe(actor);
    if (/^(queue_|send_|dispatch|sign_|dispense_|release_|confirm_record|publish_|collect_|save_)/.test(rpc)
      || url.pathname.includes("/functions/")) state.outside.push(rpc);
    switch (rpc) {
      case "user": return send(user);
      case "token": return send(session);
      case "user_roles": return send([{ role }]);
      case "profiles": return send([profile]);
      case "list_external_pharmacy_work": {
        state.searches.push(args.p_filter + ":" + args.p_search);
        const item = rowFixture(order);
        const visible = args.p_search !== "missing" && (args.p_filter !== "follow_up" || item.follow_up);
        return send({ version: 1, actor_id: actor, items: visible ? [item] : [], next_after: null });
      }
      case "read_external_pharmacy_route":
        expect(args).toMatchObject({ p_authorization_id: order.authorization_id, p_pet_id: order.pet_id, p_client_id: order.client_id });
        return state.failRead ? route.fulfill({ status: 503, json: { message: "Unavailable" } }) : send(order);
      case "record_external_pharmacy_event": {
        const request = args.p_request;
        const prior = order.events[0];
        expect(request).toMatchObject({
          authorization_id: order.authorization_id, pet_id: order.pet_id, client_id: order.client_id,
          authorization_hash: order.authorization_hash, expected_event_id: prior?.id ?? null, attest_review: true,
          attest_noncontrolled: request.stage === "in_progress" || (request.stage === "submitted" && prior?.stage === "prepared"),
        });
        if (state.stale) return route.fulfill({ status: 409, json: { code: "PT409", message: "Stale" } });
        state.writes.push(request.stage);
        if (request.stage !== "prepared") expect(request.destination).toBeNull();
        const event = addEvent(order, request.stage, request.destination ?? prior?.destination, request.note);
        event.id = args.p_id;
        if (state.loseSave) {
          state.loseSave = false;
          return route.fulfill({ status: 503, json: { message: "Lost response" } });
        }
        return send(event);
      }
      case "read_external_pharmacy_event": return send(order.events.find(e => e.id === args.p_id) ?? null);
      case "read_native_prescription_authorization": return send(signedExternal());
      case "read_native_prescription_print_v4": {
        state.printReads++;
        const empty = { version: 1 as const, event_count: 0, affected_dispense_count: 0,
          heads_hash: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945" };
        return send(upgradeReturnPrint({ version: 3, correction_summary: empty, dispense_corrections: null, original_pickup: null,
          return_summary: empty, dispense_returns: null, prescription: order.artifact,
          status: { authorization_id: order.authorization_id, authorization_hash: order.authorization_hash,
            checked_at: checked, state: "active", reason: null, replacement_id: null }, dispense: null }));
      }
      default: return send([]);
    }
  });
  return state;
}
