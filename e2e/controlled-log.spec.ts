import { expect, test, type Page } from "@playwright/test";

/** Renders the real narcotics pages inside the staff hub with synthetic replies only. */
const backend = "http://127.0.0.1:54321";
const project = "abcdefghijklmnopqrst";
const hosted = `https://${project}.supabase.co`;
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000001`;
const actor = id(1), session = id(90), product = id(30), site = id(31);
const at = "2026-10-26T18:00:00.000000Z";
const scope = {
  product_id: product, product_name: "Synthetic ketamine 100 mg/mL", site_id: site, site_name: "Synthetic clinic",
  policy_id: id(40), policy_version: "2",
  capabilities: { configure: true, read: true, observe: true, manage: true, reconciliation_prepare: false,
    reconciliation_approve: false, reconciliation_execute: false, reconciliation_confirm: false, cause_resolve: false },
};
const waiting = { ...scope, product_id: id(32), product_name: "Synthetic butorphanol 10 mg/mL", policy_id: null, policy_version: null,
  capabilities: Object.fromEntries(Object.keys(scope.capabilities).map(key => [key, key === "configure"])) };

async function fixture(page: Page, options: { empty?: boolean; failOnce?: boolean } = {}) {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: at };
  // The narcotics pages require a session_id claim; a token without one reads as signed out.
  const claims = Buffer.from(JSON.stringify({ sub: actor, session_id: session, exp: expires, role: "authenticated" })).toString("base64url");
  const stored = { access_token: `eyJhbGciOiJIUzI1NiJ9.${claims}.synthetic`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: expires, user };
  await page.addInitScript(value => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), stored);
  // These clients accept only a hosted project address, so give those modules a synthetic one.
  await page.route(/\/src\/hub\/features\/controlled-drugs\/[^?]+\.tsx/, async route => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace(/"VITE_SUPABASE_URL": ?"[^"]*"/, `"VITE_SUPABASE_URL": "${hosted}"`)
      .replace(/"VITE_SUPABASE_PUBLISHABLE_KEY": ?"[^"]*"/, `"VITE_SUPABASE_PUBLISHABLE_KEY": "sb_publishable_synthetic", "VITE_SUPABASE_PROJECT_ID": "${project}"`);
    return route.fulfill({ response, body });
  });
  await page.route(`${backend}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/token") return route.fulfill({ json: stored });
    if (path === "/rest/v1/profiles") return route.fulfill({ json: [{ id: actor, full_name: "Synthetic Staff", role: "ADMIN", is_active: true }] });
    if (path === "/rest/v1/user_roles") return route.fulfill({ json: [{ role: "ADMIN" }] });
    return route.fulfill({ json: [] });
  });
  const calls: string[] = [];
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  await page.route(`${hosted}/**`, route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const name = new URL(route.request().url()).pathname.split("/").at(-1)!;
    calls.push(name);
    const reply = (json: unknown) => route.fulfill({ json, headers });
    if (name === "narcotics_recovery_status_v1") return reply({ schema_version: 1, actor_id: actor, session_id: session, is_admin: true, fresh_session: true,
      mode: "idle", head_id: id(50), head_hash: "a".repeat(64), arm_id: null, epoch_id: null, epoch_started_at: null, latest_epoch_started_at: null,
      needs_new_epoch: false, native_server: { boot: at, database_oid: "5", database_name: "postgres" }, scopes: [], evidence: [] });
    if (name === "list_controlled_count_scopes_v1") {
      if (options.failOnce) { options.failOnce = false; return route.fulfill({ status: 503, json: { message: "Synthetic outage" }, headers }); }
      return reply({ schema_version: 1, items: options.empty ? [] : [scope, waiting], next_cursor: null, has_more: false });
    }
    if (name === "discover_controlled_counts_v1") return reply({ schema_version: 1, product_id: product, site_id: site,
      capabilities: { observe: true, manage: true, reconciliation_prepare: false, reconciliation_approve: false, reconciliation_execute: false, reconciliation_confirm: false, cause_resolve: false },
      available_actions: ["start", "statement", "finalize", "cancel", "read", "recover", "operation_closure", "discovery"],
      observers: [{ id: actor, name: "Synthetic Staff" }, { id: id(2), name: "Synthetic Observer" }],
      counts: [{ count_id: id(10), captured_at: at, history_state: "open", participants: [{ slot: "A", id: actor, name: "Synthetic Staff", submitted: true }, { slot: "B", id: id(2), name: "Synthetic Observer", submitted: false }] }],
      next_cursor: null, has_more: false });
    if (name === "discover_controlled_record_review_scopes_v1") return reply({ schema_version: 1, items: [{ product_id: product, product_name: scope.product_name, view: "site",
      site_id: site, site_name: scope.site_name, event_kinds: ["adjust_inventory", "receive_inventory", "record_patient_treatment"] }], next_cursor: null, has_more: false });
    return route.fulfill({ status: 404, json: { message: "Not part of this synthetic test" }, headers });
  });
  return calls;
}

for (const width of [390, 1280]) {
  test(`the narcotics log opens with its medication list and no saves at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    const calls = await fixture(page);
    const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
    const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goto("/hub/inventory/narcotics");
    const chooser = page.getByRole("region", { name: "Choose controlled medication and site" });
    await expect(chooser.getByText(scope.product_name, { exact: true })).toBeVisible();
    await expect(chooser.getByText("Counting not set up", { exact: false })).toBeVisible();
    await fits(); await shot("log");
    expect(calls.filter(name => name === "list_controlled_count_scopes_v1")).toHaveLength(1);
    await chooser.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect.poll(() => calls.filter(name => name === "list_controlled_count_scopes_v1").length).toBe(2);
    await chooser.getByRole("link", { name: "Open medication" }).first().click();
    await page.getByRole("button", { name: "Load counts" }).click();
    await expect(page.getByRole("button", { name: "Open count" })).toBeVisible();
    await fits(); await shot("counts");
    await page.goto("/hub/inventory/narcotics/records");
    await page.getByRole("button", { name: "Show records I can read" }).click();
    await expect(page.getByRole("heading", { name: scope.product_name })).toBeVisible();
    await fits(); await shot("records");
    for (const [path, title] of [["witness", "Independent stock witness"], ["setup", "Narcotics log setup"], ["reports", "Narcotics reports and supporting files"], ["recovery", "Narcotics recovery"]]) {
      await page.goto(`/hub/inventory/narcotics/${path}`);
      const heading = page.getByRole("heading", { level: 1, name: title, exact: true });
      await expect(heading).toBeVisible();
      // The tool links sit below the page title, never above it.
      const tools = page.getByRole("link", { name: "Backup and recovery" }).or(page.getByRole("link", { name: "Recovery overview" })).first();
      expect((await tools.boundingBox())!.y).toBeGreaterThan((await heading.boundingBox())!.y);
      await fits(); await shot(path);
    }
    // Opening these pages reads only; it never records anything.
    expect(calls.filter(name => !/^(narcotics_recovery_status|narcotics_recovery_preflight|list_|discover_|read_)/.test(name))).toEqual([]);
  });
}

test("the narcotics log explains an empty list and recovers from a failed load", async ({ page }) => {
  await fixture(page, { empty: true, failOnce: true });
  await page.goto("/hub/inventory/narcotics");
  await expect(page.getByRole("alert").filter({ hasText: "The medication list could not load. Nothing was submitted." })).toBeVisible();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByText("No controlled medications are set up for you yet. Ask an administrator.")).toBeVisible();
});
