import { test, expect, type Page } from "@playwright/test";

// Client confirmed is not checked in, and a visit is not completed by accident.
test.describe.configure({ timeout: 90_000 });

const staff = "11111111-1111-4111-8111-111111111111";
const client = "33333333-3333-4333-8333-333333333333";
const luna = "22222222-2222-4222-8222-222222222222";
const visitId = "44444444-4444-4444-8444-444444444441";
const encounter = "66666666-6666-4666-8666-666666666669";
const backend = "http://127.0.0.1:54321";
const user = { id: staff, aud: "authenticated", role: "authenticated", email: "safety@example.test", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };

interface Consent { name: string; consent: string }
interface Options { status?: string; note?: boolean; consents?: Consent[]; reviewFails?: boolean; at?: string }

async function fixture(page: Page, { status = "SCHEDULED", note = true, consents = [], reviewFails = false, at = "2030-01-10T17:00:00Z" }: Options = {}) {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const token = Buffer.from(JSON.stringify({ sub: staff, exp: expires, role: "authenticated", aud: "authenticated" })).toString("base64url");
  const session = { access_token: `eyJhbGciOiJIUzI1NiJ9.${token}.synthetic`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: expires, user };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const state = { status, reviewFails, confirmations: [] as Record<string, unknown>[], confirmed: [] as unknown[], completed: 0, checkedIn: 0 };
  const visit = () => ({
    id: visitId, client_id: client, pet_id: luna, appointment_type: "Annual exam", duration_minutes: 45, visit_type: "clinic", assigned_dvm_id: staff,
    version: 1, notes: null, address_snapshot: "2619 Spruce Street, Boulder, CO", resource_name: null, travel_before_minutes: 0, travel_after_minutes: 0,
    reminder_offsets: [], status: state.status, scheduled_at: at, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    pets: { name: "Luna", species: "Dog" }, clients: { full_name: "Ada Lovelace" }, profiles: { full_name: "Synthetic Staff" },
  });
  await page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/rest/v1/", "");
    const body = () => route.request().postDataJSON();
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "profiles") return route.fulfill({ json: [{ id: staff, full_name: "Synthetic Staff", first_name: "Synthetic", last_name: "Staff", role: "STAFF", is_active: true }] });
    if (path === "user_roles") return route.fulfill({ json: [{ user_id: staff, role: "STAFF" }] });
    if (path === "appointments") return route.fulfill({ headers: { "content-range": "0-0/1", "access-control-expose-headers": "content-range" }, json: [visit()] });
    if (path === "clients" || path === "rpc/search_clients") return route.fulfill({ json: [{ id: client, full_name: "Ada Lovelace", housecall_address: null }] });
    if (path === "pets") return route.fulfill({ json: [{ id: luna, client_id: client, name: "Luna", species: "Dog", archived_at: null, deceased_at: null, allergies: null }] });
    if (path === "rpc/schedule_clinicians") return route.fulfill({ json: [{ id: staff, full_name: "Synthetic Staff" }] });
    if (["rpc/list_operational_tasks", "rpc/list_operational_templates", "rpc/list_appointment_catalog"].includes(path)) return route.fulfill({ json: { items: [], next: null } });
    if (path === "rpc/read_operational_generation_policy" || path === "rpc/read_appointment_catalog_binding") return route.fulfill({ json: null });
    if (path === "rpc/read_patient_treatment_alerts") return route.fulfill({ json: { source_hash: "a".repeat(64), snapshot: { schema_version: 1, pet_id: luna, patient_version: 1, important_problems: [], legacy_allergies: { text: null, provenance: "Synthetic" } } } });
    if (path === "appointment_client_confirmations") return route.fulfill({ json: state.confirmations });
    if (path === "rpc/record_client_confirmation") {
      const input = body();
      state.confirmed.push(input);
      const row = { appointment_id: visitId, version: state.confirmations.length + 1, confirmed: input.p_confirmed, method: input.p_method ?? null, recorded_at: "2026-12-23T16:10:00Z", profiles: { full_name: "Synthetic Staff" } };
      state.confirmations = [row, ...state.confirmations];
      return route.fulfill({ json: row });
    }
    if (path === "rpc/read_procedure_visit") {
      if (state.reviewFails) return route.fulfill({ status: 500, json: { message: "Synthetic outage" } });
      return route.fulfill({ json: {
        actor_id: staff, client_id: client, pet_id: luna, appointment_id: visitId, appointment_version: 1,
        encounter_id: note ? encounter : null, encounter_version: note ? 1 : null, can_record: false, matching_plan: true, status: state.status,
        procedures: consents.map((item, index) => ({
          id: `77777777-7777-4777-8777-77777777777${index}`, name: item.name, version: 1, history: [], evidence: [], consent: item.consent,
          authorization_id: item.consent === "approved" ? encounter : null, consent_text: null, estimate: null, estimate_text: null, payment_text: null,
          invoice: null, outstanding_cents: null, reconciliation: false,
        })),
        prescriptions: [], documents: [], encounter_release: null, reminders: [], followup: null, vaccines: [],
      } });
    }
    if (path === "rpc/save_appointment") {
      state.checkedIn++;
      state.status = body().p_status;
      return route.fulfill({ json: visit() });
    }
    if (path === "rpc/prepare_next_visit_review") {
      state.completed++;
      return route.fulfill({ status: 500, json: { message: "Synthetic stop after the request" } });
    }
    return route.fulfill({ json: [] });
  });
  return state;
}

const card = (page: Page) => page.locator(`[data-appointment-id="${visitId}"]`);
const warning = (page: Page) => page.getByRole("dialog", { name: "Before you complete this visit" });
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const now = () => new Date().toISOString();

for (const width of [320, 375]) {
  test(`staff record that a client confirmed without checking the visit in (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    const state = await fixture(page);
    await page.goto("/hub/schedule?date=2030-01-10");
    await card(page).getByRole("button", { name: "More for Luna" }).click({ timeout: 30_000 });
    await page.getByRole("menuitem", { name: "Mark client confirmed" }).click();
    const dialog = page.getByRole("dialog", { name: "Client confirmed" });
    await expect(dialog.getByRole("button", { name: /^(By|In) / })).toHaveText(["By phone", "By text", "By email", "In person"]);
    for (const button of await dialog.getByRole("button", { name: /^(By|In) / }).all()) expect(await button.evaluate((el) => (el as HTMLElement).offsetHeight)).toBeGreaterThanOrEqual(44);
    expect(await fits(page)).toBe(true);
    await dialog.getByRole("button", { name: "By phone" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(card(page).getByText("Client confirmed", { exact: true })).toBeVisible();
    await expect(card(page).locator("[data-status]")).toHaveText("Booked");
    await expect(card(page).getByRole("button", { name: "Check in" })).toBeVisible();
    expect(await fits(page)).toBe(true);
    expect(state.confirmed).toEqual([{ p_actor_id: staff, p_appointment_id: visitId, p_expected_version: 1, p_confirmation_version: 0, p_confirmed: true, p_method: "phone" }]);
    await page.screenshot({ path: test.info().outputPath(`client-confirmed-${width}.png`) });

    // Who and when are one tap away, and a mistake can be undone.
    await card(page).getByRole("button", { name: "More for Luna" }).click();
    await page.getByRole("menuitem", { name: "Client confirmation" }).click();
    await expect(dialog).toContainText("Confirmed by phone. Recorded by Synthetic Staff, Dec 23, 9:10 AM.");
    await dialog.getByRole("button", { name: "Undo" }).click();
    await expect(card(page).getByText("Client confirmed", { exact: true })).toHaveCount(0);
    expect(state.confirmed[1]).toMatchObject({ p_confirmation_version: 1, p_confirmed: false });
  });
}

test("Home keeps a client-confirmed visit up next until it is checked in", async ({ page }) => {
  const state = await fixture(page, { at: now() });
  state.confirmations = [{ appointment_id: visitId, version: 1, confirmed: true, method: "text", recorded_at: now(), profiles: null }];
  await page.goto("/hub");
  const hero = page.getByRole("region", { name: "Right now" });
  await expect(hero.getByText("Client confirmed", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(hero).toContainText("Up next ·");
  await hero.getByRole("button", { name: "Check in for this visit" }).click();
  await expect(page.getByText("Checked in", { exact: true }).first()).toBeVisible();
  await expect(hero).toContainText("Right now ·");
  await expect(hero.getByText("Client confirmed", { exact: true })).toHaveCount(0);
});

test("a checked-in visit says so on Schedule and in the editor", async ({ page }) => {
  await fixture(page, { status: "CONFIRMED" });
  await page.goto("/hub/schedule?date=2030-01-10");
  await expect(card(page).locator("[data-status]")).toHaveText("Checked in", { timeout: 30_000 });
  await card(page).getByRole("button", { name: "More for Luna" }).click();
  await expect(page.getByRole("menuitem", { name: /client confirm/i })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(page.getByLabel("Status", { exact: true }).locator("option:checked")).toHaveText("Checked in");
});

test("a failed confirmation read is stated, not shown as unconfirmed", async ({ page }) => {
  await fixture(page);
  await page.route(`${backend}/rest/v1/appointment_client_confirmations*`, (route) => route.fulfill({ status: 500, json: { message: "Synthetic outage" } }));
  await page.goto("/hub/schedule?date=2030-01-10");
  await expect(page.getByText("Client confirmations couldn't load.")).toBeVisible({ timeout: 30_000 });
});

test("a visit with its note and consents completes in one tap", async ({ page }) => {
  const state = await fixture(page, { status: "CONFIRMED", consents: [{ name: "Dental cleaning", consent: "approved" }, { name: "Exam", consent: "unconfigured" }] });
  await page.goto("/hub/schedule?date=2030-01-10");
  await card(page).getByRole("button", { name: "Complete", exact: true }).click({ timeout: 30_000 });
  await expect.poll(() => state.completed).toBe(1);
  await expect(warning(page)).toHaveCount(0);
});

for (const width of [320, 375, 1280]) {
  test(`Schedule names what is missing before completing (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    const state = await fixture(page, { status: "CONFIRMED", note: false, consents: [{ name: "Dental cleaning", consent: "needed" }, { name: "Exam", consent: "unconfigured" }] });
    await page.goto("/hub/schedule?date=2030-01-10");
    const complete = card(page).getByRole("button", { name: "Complete", exact: true });
    await complete.click({ timeout: 30_000 });
    const dialog = warning(page);
    await expect(dialog).toContainText("No medical note is linked to this visit.");
    await expect(dialog).toContainText("Consent isn't approved for Dental cleaning.");
    await expect(dialog).not.toContainText("Exam");
    await expect(dialog.getByRole("link", { name: "Open the note" })).toHaveAttribute("href", new RegExp(`/hub/patient/${luna}\\?.*encounter_appointment=${visitId}`));
    expect(await fits(page)).toBe(true);
    await expect(dialog.getByRole("button", { name: "Complete anyway" })).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: test.info().outputPath(`complete-warning-${width}.png`) });

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(state.completed).toBe(0);
    await complete.click();
    await dialog.getByRole("button", { name: "Review consent" }).click();
    await expect(page.getByRole("dialog", { name: "Edit appointment" })).toBeVisible();
    await page.keyboard.press("Escape");
    await complete.click();
    await dialog.getByRole("button", { name: "Complete anyway" }).click();
    await expect.poll(() => state.completed).toBe(1);
  });
}

test("Home gives the same warning and leads to the visit's consent", async ({ page }) => {
  const state = await fixture(page, { status: "CONFIRMED", at: now(), consents: [{ name: "Dental cleaning", consent: "needed" }] });
  await page.goto("/hub");
  await page.getByRole("button", { name: "Complete visit" }).click({ timeout: 30_000 });
  await expect(warning(page)).not.toContainText("medical note");
  await warning(page).getByRole("link", { name: "Review consent" }).click();
  await expect(page.getByRole("dialog", { name: "Edit appointment" })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/visit=/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.completed).toBe(0);
});

test("a check that cannot load is stated and can be retried", async ({ page }) => {
  const state = await fixture(page, { status: "CONFIRMED", reviewFails: true });
  await page.goto("/hub/schedule?date=2030-01-10");
  await card(page).getByRole("button", { name: "Complete", exact: true }).click({ timeout: 30_000 });
  await expect(warning(page)).toContainText("We couldn't check this visit's note and consents.");
  expect(state.completed).toBe(0);
  state.reviewFails = false;
  await warning(page).getByRole("button", { name: "Check again" }).click();
  await expect.poll(() => state.completed).toBe(1);
});

test("the editor warns before saving a visit as completed", async ({ page }) => {
  const state = await fixture(page, { status: "CONFIRMED", note: false });
  await page.goto("/hub/schedule?date=2030-01-10");
  await card(page).getByRole("button", { name: "More for Luna" }).click({ timeout: 30_000 });
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const editor = page.getByRole("dialog", { name: "Edit appointment" });
  await editor.getByLabel("Status", { exact: true }).selectOption("COMPLETED");
  await editor.getByRole("button", { name: "Save appointment" }).click();
  await expect(warning(page)).toContainText("No medical note is linked to this visit.");
  expect(state.completed).toBe(0);
  // Going back leaves the visit checked in, ready to fix.
  await warning(page).getByRole("button", { name: "Go back" }).click();
  await expect(editor.getByLabel("Status", { exact: true })).toHaveValue("CONFIRMED");
  await editor.getByLabel("Status", { exact: true }).selectOption("COMPLETED");
  await editor.getByRole("button", { name: "Save appointment" }).click();
  await warning(page).getByRole("button", { name: "Complete anyway" }).click();
  await expect.poll(() => state.completed).toBe(1);
});

test("Home says when client confirmations can't load", async ({ page }) => {
  await fixture(page, { at: now() });
  await page.route(`${backend}/rest/v1/appointment_client_confirmations*`, (route) => route.fulfill({ status: 500, json: { message: "Synthetic outage" } }));
  await page.goto("/hub");
  await expect(page.getByText("Client confirmations couldn't load. Refresh to try again.")).toBeVisible({ timeout: 30_000 });
});

for (const width of [320, 375]) {
  test(`Home and editor completion warnings fit a ${width}px phone`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await fixture(page, { status: "CONFIRMED", at: now(), note: false, consents: [{ name: "Dental cleaning", consent: "needed" }] });
    await page.goto("/hub");
    await page.getByRole("button", { name: "Complete visit" }).click({ timeout: 30_000 });
    await expect(warning(page)).toContainText("No medical note is linked to this visit.");
    expect(await fits(page)).toBe(true);
    await expect(warning(page).getByRole("button", { name: "Complete anyway" })).toBeInViewport({ ratio: 0.99 });

    await warning(page).getByRole("link", { name: "Review consent" }).click();
    const editor = page.getByRole("dialog", { name: "Edit appointment" });
    await editor.getByLabel("Status", { exact: true }).selectOption("COMPLETED", { timeout: 30_000 });
    await editor.getByRole("button", { name: "Save appointment" }).click();
    await expect(warning(page)).toContainText("No medical note is linked to this visit.");
    expect(await fits(page)).toBe(true);
    await expect(warning(page).getByRole("button", { name: "Complete anyway" })).toBeInViewport({ ratio: 0.99 });
  });
}
