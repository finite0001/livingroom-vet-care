import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { QueryClient } from "@tanstack/react-query";
import { createServer, type ViteDevServer } from "vite";
import { builtInClinicDetails } from "../../src/shared/clinic-details.ts";

type Api = typeof import("../../src/shared/clinic-settings-api.ts");
type Store = typeof import("../../src/shared/clinic-details-store.ts");
type Facts = typeof import("../../src/shared/use-practice-facts.ts");
type Config = typeof import("../../src/config/practice.ts");
const actor = "c1000000-0000-4000-8000-000000000001";
const at = "2026-12-24T16:00:00+00:00";
const originalFetch = globalThis.fetch;
const calls: { url: string; body: unknown }[] = [];
let reply: unknown, status = 200;
let vite: ViteDevServer, api: Api, store: Store, facts: Facts, config: Config;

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
  store = await vite.ssrLoadModule("/src/shared/clinic-details-store.ts") as Store;
  facts = await vite.ssrLoadModule("/src/shared/use-practice-facts.ts") as Facts;
  config = await vite.ssrLoadModule("/src/config/practice.ts") as Config;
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
    visits_last_saved: 0, care_reminders: 0, invoice_reminders: 0, queued_messages: 0, active_seals: 2, price_permission: false, secure_links: { documents: 1, payments: 0, estimates: 0, forms: 0 } };
  assert.deepEqual(await api.readStaffDeparture(actor, actor), reply);
  assert.deepEqual(calls.at(-1)?.body, { p_actor_id: actor, p_staff_id: actor });
});

const stored = { version: 2, ...builtInClinicDetails, phone: "(303) 555-0100" };

test("a page keeps the built-in details until the saved ones arrive", async () => {
  // The database before the Clinic settings migration answers 404.
  status = 404; reply = { code: "PGRST202", message: "not found" };
  await store.reloadClinicDetails();
  assert.equal(store.currentClinicDetails().phone, builtInClinicDetails.phone);
  status = 200; reply = { ...stored, phone: null };
  await store.reloadClinicDetails();
  assert.equal(store.currentClinicDetails().phone, builtInClinicDetails.phone);
  reply = stored;
  await store.reloadClinicDetails();
  assert.equal(store.currentClinicDetails().phone, "(303) 555-0100");
  status = 500; reply = {};
  await store.reloadClinicDetails();
  assert.equal(store.currentClinicDetails().phone, "(303) 555-0100");
});

test("a slow earlier reply never replaces a newer one", async () => {
  const usual = globalThis.fetch;
  let release: (response: Response) => void;
  globalThis.fetch = () => new Promise((resolve) => { release = resolve; });
  const slow = store.reloadClinicDetails();
  globalThis.fetch = usual;
  reply = { ...stored, version: 3, phone: "(303) 555-0101" };
  await store.reloadClinicDetails();
  release!(new Response(JSON.stringify(stored), { status: 200 }));
  await slow;
  assert.equal(store.currentClinicDetails().phone, "(303) 555-0101");
});

test("one refresh covers every clinic setting", async () => {
  const client = new QueryClient();
  client.setQueryData([...api.clinicSettingsKey, "prices", actor], {});
  client.setQueryData(["unrelated"], {});
  reply = { ...stored, version: 4, phone: "(303) 555-0102" };
  await api.refreshClinicSettings(client);
  assert.equal(store.currentClinicDetails().phone, "(303) 555-0102");
  assert.deepEqual(client.getQueryCache().getAll().filter((query) => query.state.isInvalidated).map((query) => query.queryKey.at(1)), ["prices"]);
  client.clear();
});

test("saved details reach every phrase built from them", () => {
  const saved = { ...builtInClinicDetails, name: "Synthetic Clinic", opening: { ...builtInClinicDetails.opening, clinic: { status: "open" as const, target: "Early May 2027" } } };
  const settings = facts.withClinicDetails(saved);
  const phrases = config.getPracticeFacts(settings);
  assert.equal(phrases.practice.name, "Synthetic Clinic");
  assert.equal(phrases.anyStageOpen, true);
  assert.equal(settings.legalName, builtInClinicDetails.legal_name || config.practice.legalName);
  assert.deepEqual(config.getPracticeFacts(facts.withClinicDetails(builtInClinicDetails)).practiceAddress, config.practiceAddress);
});

test("a records sign-off sends the form that was on screen", async () => {
  const entry = { id: version.id, version: 1, action: "signed" as const, form_version: 14, note: "Synthetic review", actor_id: actor, actor_name: "Synthetic Vet", created_at: at };
  reply = entry;
  assert.deepEqual(await api.saveRecordsSignoff(actor, { id: entry.id, expectedVersion: 0, action: "signed", formVersion: 14, note: entry.note }), entry);
  assert.deepEqual(calls[0].body, { p_actor_id: actor, p_id: entry.id, p_expected_version: 0, p_action: "signed", p_form_version: 14, p_note: entry.note });
  const never = { form_version: 14, state: "never", signed_by: null, signed_at: null, signed_form_version: null, note: null, version: 0, can_sign: false, can_withdraw: false, signers: ["Synthetic Vet"], history: [], signer_current: null, staff: null };
  reply = never;
  assert.deepEqual(await api.readRecordsSignoff(actor), never);
  reply = { id: entry.id, staff_id: actor, version: 1, named: true, reason: "Synthetic", changed_at: at };
  assert.deepEqual(await api.saveRecordsSigner(actor, { id: entry.id, staffId: actor, expectedVersion: 0, named: true, reason: "Synthetic" }), reply);
  assert.deepEqual(calls[2].body, { p_actor_id: actor, p_id: entry.id, p_staff_id: actor, p_expected_version: 0, p_named: true, p_reason: "Synthetic" });
  reply = { ...never, state: "assumed" };
  await assert.rejects(api.readRecordsSignoff(actor));
});
