import { expect, test, type Page } from "@playwright/test";
import type { IssuedSeal, SealStatus } from "../../supabase/functions/prescription-verification/contract";
import { id } from "../../tests/prescriptions/fulfillment-fixture";
import { addEvent, orderFixture, rowFixture, signedExternal } from "../../tests/prescriptions/pharmacy-fixture";
import { upgradeReturnPrint } from "../../tests/prescriptions/reconciliation-fixture";
import { isPortal, resources, type Portal, type Stage } from "../../src/hub/features/pharmacy/model";

const checked = "2026-10-17T18:30:00Z";
export async function mockPharmacy(page: Page, signer = true, admin = false) {
  const order = orderFixture(signer);
  const state = {
    order, writes: [] as Stage[], searches: [] as string[], outside: [] as string[],
    failRead: false, loseSave: false, stale: false, printReads: 0,
    seal: null as SealStatus["seal"], sealReads: 0, failSealRead: false, loseIssue: false,
    issuedAgainst: [] as (string | null)[], revocations: [] as string[], submittedSeals: [] as (string | null)[],
    afterIssue: null as ((issued: IssuedSeal) => void | Promise<void>) | null,
    settingsReads: 0, changes: [] as Portal[], settingConflict: false, loseChange: false,
    launches: [] as { url: string; method: string; referrer: string | null }[],
  };
  const actor = order.actor_id;
  const role = admin ? "ADMIN" : signer ? "DVM" : "STAFF";
  const user = { id: actor, email: "test@example.test", role: "authenticated", aud: "authenticated",
    app_metadata: {}, user_metadata: {}, created_at: checked };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = Buffer.from(JSON.stringify({ sub: actor, session_id: id(303), role: user.role, aud: user.aud, exp })).toString("base64url");
  const session = { access_token: "eyJhbGciOiJIUzI1NiJ9." + jwt + ".synthetic", refresh_token: "synthetic",
    expires_in: 3600, expires_at: exp, user, token_type: "bearer" };
  const profile = { id: actor, full_name: "Test Staff", first_name: "Test", last_name: "Staff", role, is_active: true };
  await page.addInitScript(value => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  await page.context().route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === test.info().project.use.baseURL) return route.continue();
    if (url.origin !== "http://127.0.0.1:54321") {
      if ([resources.vetcove, resources.vetsource].some(target => url.href === target)) {
        state.launches.push({ url: url.href, method: route.request().method(), referrer: await route.request().headerValue("referer") });
        return route.fulfill({ contentType: "text/html", body: "<title>Local practice portal</title>" });
      }
      if (/chewy|practicehub|vetsource|vetcove|cvs|walgreens|fdbvela/i.test(url.hostname)) state.outside.push(url.hostname);
      return route.abort();
    }
    const rpc = url.pathname.split("/").at(-1)!;
    const args = route.request().postDataJSON() ?? {};
    const send = (json: unknown) => route.fulfill({ json });
    if (rpc.includes("external_pharmacy")) expect(args.p_actor_id).toBe(actor);
    const sealStatus = () => ({ version: 1 as const, actor_id: actor, authorization_id: order.authorization_id, seal: state.seal });
    const sealTarget = { p_actor_id: actor, p_authorization_id: order.authorization_id, p_pet_id: order.pet_id, p_client_id: order.client_id };
    const conflict = () => route.fulfill({ status: 409, json: { code: "PT409", message: "Refresh the current QR." } });
    if (url.pathname === "/functions/v1/prescription-verification") {
      expect(route.request().method()).toBe("POST");
      expect(await route.request().headerValue("authorization")).toBe("Bearer " + session.access_token);
      expect(args).toEqual({
        action: "issue", actor_id: actor, authorization_id: order.authorization_id, authorization_hash: order.authorization_hash,
        pet_id: order.pet_id, client_id: order.client_id, event_id: order.events[0].id, expected_seal_id: args.expected_seal_id,
      });
      state.issuedAgainst.push(args.expected_seal_id);
      if (args.expected_seal_id !== (state.seal?.id ?? null) || !order.signer_eligible || order.state !== "active" ||
        order.events[0].stage !== "in_progress" || order.events[0].destination.method !== "paper") return conflict();
      const number = state.issuedAgainst.length;
      state.seal = { id: crypto.randomUUID(), event_id: order.events[0].id, issued_at: checked,
        revoked_at: null, check_count: 0, last_checked_at: null };
      const body: IssuedSeal = {
        status: { ...sealStatus(), seal: { ...state.seal } },
        url: test.info().project.use.baseURL + "/rx#rx1." + number.toString(16).padStart(48, "0"),
        code: String(4609100000 + number),
      };
      await state.afterIssue?.(body);
      if (state.loseIssue) return route.fulfill({ status: 503, json: { message: "Lost issuance reply" } });
      return send(body);
    }
    if (/^(queue_|send_|dispatch|sign_|dispense_|release_|confirm_record|publish_|collect_|save_)/.test(rpc)
      || url.pathname.includes("/functions/")) state.outside.push(rpc);
    switch (rpc) {
      case "user": return send(user);
      case "token": return send(session);
      case "user_roles": return send([{ role }]);
      case "profiles": return send([profile]);
      case "read_prescription_seal":
        expect(args).toEqual(sealTarget);
        state.sealReads++;
        return state.failSealRead ? route.fulfill({ status: 503, json: { message: "No status" } }) : send(sealStatus());
      case "revoke_prescription_seal":
        expect(args).toEqual({ ...sealTarget, p_seal_id: args.p_seal_id });
        state.revocations.push(args.p_seal_id);
        if (!order.signer_eligible || !state.seal || state.seal.id !== args.p_seal_id) return conflict();
        state.seal.revoked_at = "2026-10-17T19:15:00Z";
        return send(sealStatus());
      case "read_external_pharmacy_portals":
        state.settingsReads++;
        expect(admin).toBeTruthy();
        return send({ version: 1, actor_id: actor, portals: order.portals });
      case "set_external_pharmacy_portal": {
        const provider = args.p_provider;
        if (!admin || !isPortal(provider)) throw new Error("Administrator and supported portal required");
        const setting = order.portals[provider];
        expect(args.p_id).toMatch(/^[\da-f-]{36}$/);
        expect(args.p_expected_revision).toBe(setting.revision);
        expect(args.p_enabled).toBe(!setting.enabled);
        if (state.settingConflict) return route.fulfill({ status: 409, json: { code: "PT409", message: "Stale setting" } });
        state.changes.push(provider);
        setting.enabled = args.p_enabled;
        setting.revision++;
        if (state.loseChange) {
          state.loseChange = false;
          return route.fulfill({ status: 503, json: { message: "Lost response" } });
        }
        return send(setting.revision);
      }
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
        const submittedSeal = request.stage === "submitted" && prior?.stage === "in_progress" &&
          prior.destination.method === "paper" && state.seal?.event_id === prior.id && !state.seal.revoked_at
          ? state.seal.id : null;
        if (submittedSeal ? request.paper_seal_id !== submittedSeal : "paper_seal_id" in request) return conflict();
        if (request.stage === "submitted") state.submittedSeals.push(request.paper_seal_id ?? null);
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
