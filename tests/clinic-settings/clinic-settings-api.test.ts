import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createServer, type ViteDevServer } from "vite";
import { builtInClinicDetails } from "../../src/shared/clinic-details.ts";

type Api = typeof import("../../src/shared/clinic-settings-api.ts");
type Hook = typeof import("../../src/shared/use-clinic-details.ts");
const actor = "c1000000-0000-4000-8000-000000000001";
const at = "2026-12-24T16:00:00+00:00";
const originalFetch = globalThis.fetch;
const calls: { url: string; body: unknown }[] = [];
let reply: unknown, status = 200;
let vite: ViteDevServer, api: Api, hook: Hook;

before(async () => {
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply), { status, headers: { "Content-Type": "application/json" } });
  };
  vite = await createServer({
    root: fileURLToPath(new URL("../../", import.meta.url)), server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true },
    define: { "import.meta.env.VITE_SUPABASE_URL": '"http://clinic.test"', "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": '"public-key"' },
  });
  api = await vite.ssrLoadModule("/src/shared/clinic-settings-api.ts") as Api;
  hook = await vite.ssrLoadModule("/src/shared/use-clinic-details.ts") as Hook;
});
after(async () => { globalThis.fetch = originalFetch; await vite.close(); });
beforeEach(() => { calls.length = 0; status = 200; });

const version = { id: "c1200000-0000-4000-8000-000000000001", version: 2, definition: builtInClinicDetails, actor_id: actor, actor_name: "Synthetic Admin", reason: "New phone", created_at: at };

test("a save sends its id and the version it was based on", async () => {
  reply = version;
  assert.deepEqual(await api.saveClinicDetails(actor, { id: version.id, expectedVersion: 1, definition: builtInClinicDetails, reason: "New phone" }), version);
  assert.match(calls[0].url, /\/rpc\/save_clinic_details$/);
  assert.deepEqual(calls[0].body, { p_actor_id: actor, p_id: version.id, p_expected_version: 1, p_definition: builtInClinicDetails, p_reason: "New phone" });
});

test("a conflict reaches the screen with its code", async () => {
  status = 409; reply = { code: "PT409", message: "Clinic details changed. Review the newer version." };
  await assert.rejects(api.saveClinicDetails(actor, { id: version.id, expectedVersion: 1, definition: builtInClinicDetails, reason: "New phone" }), { code: "PT409" });
});

test("replies with missing or extra facts are refused", async () => {
  reply = { current: { ...version, actor_id: null }, history: [version] };
  assert.equal((await api.readClinicDetails(actor)).current.actor_id, null);
  reply = { current: null, history: [] };
  await assert.rejects(api.readClinicDetails(actor));
  reply = { can_change_prices: false, staff: null };
  assert.deepEqual(await api.readPricePermissions(actor), reply);
  reply = [{ policy_id: "p", source_kind: "invoice", channel: null, status: "stopped_approver_inactive", approved_by: actor, approved_by_name: "Synthetic Admin" }];
  assert.deepEqual(await api.readReminderDeliveryStatus(actor), reply);
  reply = [{ ...(reply as object[])[0], status: "resumed" }];
  await assert.rejects(api.readReminderDeliveryStatus(actor));
  reply = { staff: { id: actor, name: "Synthetic Admin", active: true }, reminder_approvals: [], reminder_wording: [], visits_assigned: { count: 1, next: [{ id: "v", scheduled_at: at, visit_type: "clinic" }] },
    visits_last_saved: 0, care_reminders: 0, invoice_reminders: 0, queued_messages: 0, active_seals: 2, price_permission: false };
  assert.deepEqual(await api.readStaffDeparture(actor, actor), reply);
  assert.deepEqual(calls.at(-1)?.body, { p_actor_id: actor, p_staff_id: actor });
});

function show(client: QueryClient) {
  const Page = () => {
    const { details, builtIn } = hook.useClinicDetails();
    return createElement("p", null, `${details.phone} ${builtIn ? "built-in" : "saved"}`);
  };
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Page)));
}

test("a page shows built-in details until the saved ones arrive, and one refresh covers every clinic setting", async () => {
  const client = new QueryClient();
  assert.equal(show(client), `<p>${builtInClinicDetails.phone} built-in</p>`);
  client.setQueryData([...api.clinicSettingsKey, "public"], { version: 2, ...builtInClinicDetails, phone: "(303) 555-0100" });
  client.setQueryData([...api.clinicSettingsKey, "prices", actor], {});
  client.setQueryData(["unrelated"], {});
  assert.equal(show(client), "<p>(303) 555-0100 saved</p>");
  await api.refreshClinicSettings(client);
  assert.deepEqual(client.getQueryCache().getAll().filter((query) => query.state.isInvalidated).map((query) => query.queryKey.at(1)), ["public", "prices"]);
  client.clear();
});
