import { test, expect, type Page } from "@playwright/test";
import { pageName } from "../src/hub/components/layout/nav-items.ts";

// Hub linkage: nav active state, mobile sign-out, sign-in return URL and
// cold-load `?tab=&section=` deep links.
test.describe.configure({ timeout: 120_000 });

const staff = "11111111-1111-4111-8111-111111111111";
const client = "33333333-3333-4333-8333-333333333333";
const luna = "22222222-2222-4222-8222-222222222222";
const backend = "http://127.0.0.1:54321";
const user = { id: staff, aud: "authenticated", role: "authenticated", email: "linkage@example.test", app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };

function session() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = Buffer.from(JSON.stringify({ sub: staff, exp, role: "authenticated", aud: "authenticated" })).toString("base64url");
  return { access_token: `eyJhbGciOiJIUzI1NiJ9.${token}.synthetic`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user };
}

interface Options { signedIn?: boolean; patientDelayMs?: number; role?: "STAFF" | "ADMIN" }

async function fixture(page: Page, { signedIn = true, patientDelayMs = 0, role = "STAFF" }: Options = {}) {
  const calls: string[] = [];
  const current = session();
  if (signedIn) await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), current);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(test.info().project.use.baseURL as string).origin ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/rest/v1/rpc/list_operational_tasks" || path === "/rest/v1/rpc/list_operational_templates" || path === "/rest/v1/rpc/list_appointment_catalog") return route.fulfill({json:{items:[],next:null}});
    if (path === "/rest/v1/rpc/read_operational_generation_policy") return route.fulfill({json:null});
    calls.push(path);
    if (path === "/auth/v1/token") return route.fulfill({ json: current });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/logout") return route.fulfill({ status: 204, body: "" });
    if (path === "/rest/v1/profiles") return route.fulfill({ json: [{ ...user, full_name: "Linkage Staff", first_name: "Linkage", last_name: "Staff", role, is_active: true }] });
    if (path === "/rest/v1/user_roles") return route.fulfill({ json: [{ role }] });
    if (path === "/rest/v1/pets" && url.searchParams.get("id") === `eq.${luna}`) {
      // A slow record read: the section must still be scrolled to once it renders.
      if (patientDelayMs) await new Promise((resolve) => setTimeout(resolve, patientDelayMs));
      return route.fulfill({ json: { id: luna, client_id: client, name: "Luna", species: "Dog", breed: "Mixed", dob: "2020-01-01", birth_date_precision: "exact", color: "Brown", sex: "female", neuter_status: "spayed", allergies: null, microchip_id: null, weight_lbs: null, archived_at: null, deceased_at: null, version: 1 } });
    }
    if (path === "/rest/v1/clients") {
      const row = { id: client, full_name: "Ada Lovelace", first_name: "Ada", last_name: "Lovelace", primary_phone: null, primary_email: null, preferred_channel: "EMAIL", housecall_address: null, mailing_address: null, version: 1, ezyvet_id: null, created_at: "2026-01-01T00:00:00Z" };
      const single = (route.request().headers()["accept"] ?? "").includes("vnd.pgrst.object");
      return route.fulfill({ json: single ? row : [row] });
    }
    if (path.startsWith("/rest/v1/rpc/read_") || path.startsWith("/rest/v1/rpc/list_patient_timeline")) return route.fulfill({ status: 404, json: { code: "PGRST202", message: "Synthetic summary unavailable" } });
    if (path === "/rest/v1/rpc/inbox_unread_totals") return route.fulfill({ json: [{ unread_conversations: 0, unread_messages: 0 }] });
    return route.fulfill({ json: [] });
  });
  return calls;
}

test("an opening visit type starts as an editable draft and requires explicit save", async ({ page }) => {
  const calls = await fixture(page, { role: "ADMIN" });
  const procedure = "33333333-3333-4333-8333-333333333334";
  await page.route(`${backend}/rest/v1/procedures?*`, (route) => route.fulfill({ json: [
    { id: procedure, name: "Urgent Care / Sick Exam", provided: true },
    { id: "33333333-3333-4333-8333-333333333335", name: "Unchecked procedure", provided: false },
  ] }));
  const editor = page.getByRole("dialog", { name: "Draft appointment type" });
  await page.goto("/hub/tools/appointment-catalog");
  await expect(page.getByRole("navigation", { name: "Related pages" }).getByRole("link", { name: pageName("/hub/procedures") })).toHaveAttribute("href", "/hub/procedures");
  await page.getByRole("button", { name: "Draft sick visit" }).click();
  await expect(editor.getByLabel("Name", { exact: true })).toHaveValue("Sick visit");
  await expect(editor.getByLabel("Visit category")).toHaveValue("sick");
  await expect(editor.getByLabel("Species (comma separated)")).toHaveValue("Dog, Cat");
  await expect(editor.getByLabel("Default duration (minutes)")).toHaveValue("40");
  await expect(editor.getByRole("button", { name: "Publish reviewed draft" })).toBeDisabled();
  expect(calls).not.toContain("/rest/v1/rpc/save_appointment_catalog");

  await page.route(`${backend}/rest/v1/rpc/save_appointment_catalog`, async (route) => {
    const request = route.request().postDataJSON();
    expect(request).toMatchObject({
      p_actor_id: staff,
      p_kind: "type",
      p_action: "draft",
      p_values: {
        attest_review: false,
        definition: { name: "Sick visit", duration_minutes: 45, procedure_ids: [procedure] },
      },
    });
    await route.fulfill({ json: {
      id: request.p_id,
      kind: request.p_kind,
      version: 1,
      published: null,
      current: {
        id: "44444444-4444-4444-8444-444444444444",
        entry_id: request.p_id,
        version: 1,
        state: "draft",
        definition: request.p_values.definition,
        review_note: request.p_values.review_note,
        actor_id: staff,
        recorded_at: "2026-12-11T12:00:00Z",
      },
    } });
  });
  await editor.getByLabel("Default duration (minutes)").fill("45");
  await expect(editor.getByRole("option", { name: "Unchecked procedure" })).toHaveCount(0);
  await editor.getByLabel("Procedures allowed for this visit type").selectOption(procedure);
  await editor.getByRole("textbox", { name: "Review note", exact: true }).fill("Synthetic duration review");
  await editor.getByRole("button", { name: "Save draft" }).click();
  await expect(editor).toBeHidden();
});

test("opening an appointment encounter explicitly recovers its planned procedures with the recorder closed", async ({ page }) => {
  await fixture(page);
  const appointmentId = "55555555-5555-4555-8555-555555555559";
  const encounterId = "66666666-6666-4666-8666-666666666669";
  const at = "2026-12-11T15:00:00Z";
  let linked = false;
  let confirmations = 0;
  await page.route(`${backend}/rest/v1/rpc/read_appointment_dictation`, (route) => route.fulfill({ json: {
    actor_id: staff, pet_id: luna, appointment_id: appointmentId, version: 2,
    patient_name: "Luna", species: "Dog", household_name: "Ada Lovelace",
    scheduled_at: at, visit_type: "clinic", location: "Synthetic clinic", appointment_type: "Wellness",
    status: "CONFIRMED", assigned_dvm_id: null, assigned_dvm_name: null, eligible: true,
    context_changed: false, encounter_id: linked ? encounterId : null, encounter_status: linked ? "draft" : null,
  } }));
  await page.route(`${backend}/rest/v1/rpc/prepare_appointment_dictation`, (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      p_actor_id: staff, p_pet_id: luna, p_appointment_id: appointmentId, p_expected_version: 2,
      p_existing_encounter_id: linked ? encounterId : null,
    });
    confirmations++;
    if (!linked) {
      linked = true;
      return route.abort('failed');
    }
    return route.fulfill({ json: {
      id: encounterId, pet_id: luna, visit_at: at, visit_type: "clinic", location: "Synthetic clinic",
      subjective: "Existing note", objective: "", assessment: "", plan: "", status: "draft", version: 1,
      created_by: staff, updated_by: staff, signed_by: null, signed_at: null, created_at: at, updated_at: at,
    } });
  });
  await page.route(`${backend}/rest/v1/rpc/read_encounter_appointment_plan`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ p_actor_id: staff, p_pet_id: luna, p_encounter_id: encounterId });
    return route.fulfill({ json: {
      actor_id: staff, pet_id: luna, encounter_id: encounterId, appointment_id: appointmentId,
      appointment_version: 2, actionable: true, planned_procedures: [{
        id: "77777777-7777-4777-8777-777777777779", name: "Annual Wellness Exam", version: 1,
      }],
    } });
  });
  await page.goto(`/hub/patient/${luna}?tab=medical&section=soap&encounter_appointment=${appointmentId}`);
  const confirmation = page.getByRole("region", { name: "Appointment encounter" });
  const open = confirmation.getByRole("button", { name: "Confirm patient and open encounter" });
  await expect(open).toBeDisabled();
  expect(confirmations).toBe(0);
  await confirmation.getByRole("checkbox").check();
  await open.click();
  await expect(confirmation.getByRole("alert")).toContainText("recover the same linked encounter");
  await confirmation.getByRole("button", { name: "Refresh appointment context" }).click();
  await expect(confirmation.getByText(/already has a linked draft/)).toBeVisible();
  await confirmation.getByRole("checkbox").check();
  await open.click();
  await expect(page.getByRole("region", { name: "Planned procedures" })).toContainText("Annual Wellness Exam");
  await expect(page.getByLabel("Subjective")).toHaveValue("Existing note");
  await expect(page.getByRole("button", { name: "Start dictation recording" })).toHaveCount(0);
  expect(confirmations).toBe(2);
});

test("desktop sidebar highlights the owning list on detail pages and whole segments only", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await fixture(page);
  const nav = page.getByRole("navigation", { name: "Hub navigation" });

  await page.goto(`/hub/patient/${luna}`);
  await expect(nav.getByRole("button", { name: "Patients", exact: true })).toHaveAttribute("aria-current", "page", { timeout: 30_000 });
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);

  await page.goto("/hub/timesheet");
  await expect(nav.getByRole("button", { name: pageName("/hub/time"), exact: true })).toHaveAttribute("aria-current", "page", { timeout: 30_000 });
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath("desktop-timesheet.png") });
});

test("mobile More sheet offers sign-out", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const calls = await fixture(page);
  await page.goto("/hub");
  await page.getByRole("button", { name: "More", exact: true }).click({ timeout: 30_000 });
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await expect(signOut).toBeVisible();
  await page.waitForTimeout(600); // let the sheet finish sliding in for the evidence screenshot
  await page.screenshot({ path: test.info().outputPath("mobile-more-sheet.png") });
  await signOut.click();
  await expect(page).toHaveURL(/\/hub\/login$/);
  expect(calls).toContain("/auth/v1/logout");
});

test("on a short phone an administrator can open Procedures and sign out from More", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const calls = await fixture(page, { role: "ADMIN" });
  await page.goto("/hub");
  const more = page.getByRole("button", { name: "More", exact: true });
  const sheet = page.getByRole("dialog", { name: "More" });
  const signOut = sheet.getByRole("button", { name: "Sign out", exact: true });
  await expect(page.getByRole("button", { name: "Clock In", exact: true })).toBeInViewport({ ratio: 0.99, timeout: 30_000 });
  await more.click({ timeout: 30_000 });
  await expect(signOut).toBeInViewport({ ratio: 0.99 });
  await expect.poll(() => sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await sheet.getByRole("button", { name: "Procedures", exact: true }).click();
  await expect(page).toHaveURL(/\/hub\/procedures$/);
  await expect(sheet).toBeHidden();
  await more.click();
  await sheet.getByRole("button", { name: pageName("/hub/admin/staff"), exact: true }).scrollIntoViewIfNeeded();
  await expect(signOut).toBeInViewport({ ratio: 0.99 });
  await signOut.click();
  await expect(page).toHaveURL(/\/hub\/login$/);
  expect(calls).toContain("/auth/v1/logout");
});

test("signing in returns staff to the hub page they first asked for", async ({ page }) => {
  await fixture(page, { signedIn: false });
  await page.goto("/hub/tools/refills?view=open");
  await expect(page).toHaveURL(/\/hub\/login$/, { timeout: 30_000 });
  await page.getByLabel("Email").fill("linkage@example.test");
  await page.getByLabel("Password").fill("synthetic-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/hub\/tools\/refills\?view=open$/);
});

test("staff following an admin link are told why they landed on Home", async ({ page }) => {
  await fixture(page);
  await page.goto("/hub/admin/operations");
  await expect(page).toHaveURL(/\/hub$/, { timeout: 30_000 });
  await expect(page.getByText("That page is for administrators", { exact: true })).toBeVisible();
});

for (const width of [390, 1280]) {
  test(`cold-load section deep link scrolls once the record renders (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixture(page, { patientDelayMs: 1500 });
    await page.goto(`/hub/patient/${luna}?tab=medical&section=labs`);
    const target = page.locator("#p360-labs");
    await expect(target).toBeAttached({ timeout: 30_000 });
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`deep-link-labs-${width}.png`) });

    // Leave for the household, then come back to the deep link: it re-seeks.
    await page.getByRole("link", { name: "Ada Lovelace", exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/hub/client/${client}$`));
    await expect(target).not.toBeAttached({ timeout: 30_000 });
    // The URL and patient unmount can precede the household's loaded render.
    // Finish that navigation before testing a separate browser Back traversal.
    await expect(page.getByRole("heading", { name: "Ada Lovelace", exact: true })).toBeVisible();
    await expect(page.getByRole("tablist", { name: "Household sections", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/tab=medical&section=labs$/);
    await expect(target).toBeInViewport();
  });
}

test("the staff color theme covers the hub and never the public site", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await fixture(page);
  await page.goto("/");
  await expect(page.locator("#main-content, main").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("html")).not.toHaveClass(/hub-theme/);
  await page.goto("/hub/clients");
  await expect(page.getByRole("heading", { name: "Clients", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("html")).toHaveClass(/hub-theme/);
});

test("setup screens start folded in the sidebar and open on request", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await fixture(page);
  await page.goto("/hub/clients");
  const nav = page.getByRole("navigation", { name: "Hub navigation" });
  const setup = nav.getByRole("button", { name: "Setup", exact: true });
  await expect(setup).toHaveAttribute("aria-expanded", "false", { timeout: 30_000 });
  await setup.click();
  await nav.getByRole("button", { name: "Forms & waivers", exact: true }).click();
  await expect(page).toHaveURL(/\/hub\/tools\/form-library$/);
  await expect(setup).toHaveAttribute("aria-expanded", "true");
});

test("the sidebar brings the current page into view in a short window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  await fixture(page, { role: "ADMIN" });
  await page.goto("/hub/admin/staff");
  const nav = page.getByRole("navigation", { name: "Hub navigation" });
  await expect(nav.getByRole("button", { name: pageName("/hub/admin/staff"), exact: true })).toBeInViewport({ ratio: 0.99, timeout: 30_000 });
  await page.goto("/hub/clients");
  await expect(nav.getByRole("button", { name: "Admin", exact: true })).toHaveAttribute("aria-expanded", "false", { timeout: 30_000 });
});

test("staff are not offered set-up pages they cannot change", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await fixture(page);
  await page.goto("/hub/tools/form-library");
  const nav = page.getByRole("navigation", { name: "Hub navigation" });
  await expect(nav.getByRole("button", { name: "Forms & waivers", exact: true })).toBeVisible({ timeout: 30_000 });
  for (const name of ["/hub/tools/task-templates", "/hub/tools/appointment-catalog", "/hub/admin/operations"].map(pageName)) await expect(nav.getByRole("button", { name, exact: true })).toHaveCount(0);
});

test("the Guided switch appears only where it changes the page", async ({ page }) => {
  await fixture(page);
  await page.goto("/hub");
  const guided = page.getByRole("switch", { name: "Guided mode" });
  await expect(guided).toBeVisible({ timeout: 30_000 });
  await page.goto("/hub/schedule");
  await expect(guided).toBeVisible({ timeout: 30_000 });
  await page.goto("/hub/clients");
  await expect(page.getByRole("heading", { name: "Clients", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(guided).toHaveCount(0);
});

test("phones get 44px controls and no switch that hides the menu", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.goto("/hub/tools/templates");
  const name = pageName("/hub/tools/templates");
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveTitle(new RegExp(`^${name} \\| `));
  await expect(page.getByRole("button", { name: "Hide navigation" })).toBeHidden();
  for (const control of [
    page.getByRole("button", { name: "New template" }),
    page.getByRole("textbox", { name: "Search templates" }),
    page.getByRole("button", { name: "Search clients and patients" }),
    page.getByRole("button", { name: "Clock In", exact: true }),
  ]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("staff who ask for less motion get none in the hub", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await fixture(page);
  await page.goto("/hub/clients");
  const main = page.locator("#main-content");
  await expect(main).toBeVisible({ timeout: 30_000 });
  expect(await main.evaluate((el) => parseFloat(getComputedStyle(el).animationDuration))).toBeLessThan(0.001);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await main.evaluate((el) => getComputedStyle(el).animationDuration)).toBe("0.15s");
});

test("a visit shows its next step and keeps everything else under More", async ({ page }) => {
  const visit = { client_id: client, pet_id: luna, appointment_type: "Annual exam", duration_minutes: 45, visit_type: "clinic", assigned_dvm_id: staff, version: 1, notes: null, address_snapshot: null, reminder_offsets: [], pets: { name: "Luna", species: "Dog" }, clients: { full_name: "Ada Lovelace" }, profiles: { full_name: "Linkage Staff" } };
  const booked = "44444444-4444-4444-8444-444444444441";
  const cancelled = "44444444-4444-4444-8444-444444444442";
  await page.setViewportSize({ width: 320, height: 640 });
  await fixture(page);
  await page.route(`${backend}/rest/v1/appointments?*`, (route) => route.fulfill({ headers: { "content-range": "0-1/2", "access-control-expose-headers": "content-range" }, json: [
    { ...visit, id: booked, status: "SCHEDULED", scheduled_at: "2030-01-10T17:00:00Z" },
    { ...visit, id: cancelled, status: "CANCELLED", scheduled_at: "2030-01-10T18:00:00Z" },
  ] }));
  await page.goto("/hub/schedule?date=2030-01-10");
  const card = page.locator(`[data-appointment-id="${booked}"]`);
  await expect(card.getByRole("button")).toHaveText(["Check in", "More"], { timeout: 30_000 });
  await expect(page.locator(`[data-appointment-id="${cancelled}"]`).getByRole("button")).toHaveText(["More"]);

  // Keyboard: open, move, choose; focus goes into the dialog and Escape closes it.
  const more = card.getByRole("button", { name: "More for Luna" });
  await more.focus();
  await page.keyboard.press("Enter");
  const items = page.getByRole("menuitem");
  await expect(items).toHaveText(["Mark client confirmed", "Open encounter", "Open dictation", "Visit treatments", "Resource use", "Edit", "Cancel visit…", "Mark no-show…"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.keyboard.press("End");
  await expect(items.filter({ hasText: "Mark no-show…" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(items.filter({ hasText: "Cancel visit…" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(items.filter({ hasText: "Edit" })).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // A cancelled visit has no encounter or dictation to open.
  await page.locator(`[data-appointment-id="${cancelled}"]`).getByRole("button", { name: "More for Luna" }).click();
  await expect(items).toHaveText(["Visit treatments", "Resource use", "Edit"]);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Week", exact: true }).click();
  await card.getByRole("button", { name: "More for Luna" }).click();
  await expect(items).toHaveText(["Mark client confirmed", "Open encounter", "Open dictation", "Visit treatments", "Cancel visit…", "Mark no-show…"]);
  await items.filter({ hasText: "Visit treatments" }).click();
  await expect(page).toHaveURL(new RegExp(`/hub/patient/${luna}\\?tab=medical&section=treatments&usage_appointment=${booked}`));
});
