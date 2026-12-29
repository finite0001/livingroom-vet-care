import { pageName } from "../src/hub/components/layout/nav-items.ts";
import { test, expect, type Page } from "@playwright/test";

// Home, Schedule, tasks and tickets: nothing typed is lost, and every save says so.
test.describe.configure({ timeout: 90_000 });

const staff = "11111111-1111-4111-8111-111111111111";
const backend = "http://127.0.0.1:54321";
const now = "2026-12-24T17:20:00Z"; // 10:20 AM in Denver
const user = { id: staff, aud: "authenticated", role: "authenticated", email: "today@example.test", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const uuid = (prefix: string, n: number) => `${prefix}-4444-4444-8444-${String(n).padStart(12, "0")}`;
const households = [
  { n: 1, client: "Ada Lovelace", pet: "Luna" },
  { n: 2, client: "Marcus Bell", pet: "Otis" },
  { n: 3, client: "Priya Raman", pet: "Pepper" },
];
const clients = households.map(({ n, client }) => ({ id: uuid("33333333", n), full_name: client, primary_phone: `+1720555010${n}`, housecall_address: `${n} Synthetic Street` }));
const pets = households.map(({ n, pet }) => ({ id: uuid("22222222", n), client_id: uuid("33333333", n), name: pet, species: "Dog", archived_at: null, deceased_at: null, allergies: null }));
const visit = (n: number, scheduled_at: string, status: string, visit_type = "clinic") => ({
  id: uuid("44444444", n), client_id: clients[n - 1].id, pet_id: pets[n - 1].id, appointment_type: "Annual exam", duration_minutes: 45, visit_type,
  assigned_dvm_id: staff, version: 1, notes: null, address_snapshot: "2619 Spruce Street, Boulder, CO", resource_name: null,
  travel_before_minutes: 0, travel_after_minutes: 0, reminder_offsets: [48, 24], status, scheduled_at, created_at: now, updated_at: now,
  pets: { name: pets[n - 1].name, species: "Dog" }, clients: { full_name: clients[n - 1].full_name }, profiles: { full_name: "Synthetic Staff" },
});
const ticketRow = {
  id: uuid("88888888", 1), created_at: now, updated_at: "2026-12-23T17:00:00+00:00", conversation_id: null, form_type: "WELLNESS", status: "READY_FOR_SCHEDULING",
  client_name: "Ada Lovelace", client_contact: "720-555-0101", pet_name: "Luna", species_breed: "Dog", dob_age: null, sex: "UNKNOWN", rdvm: null,
  rdvm_records_requested: false, vaccine_status_reviewed: false, new_client: false, form_contract_sent: false, estimate_sent: false, dvm_review_needed: false,
  symptom_summary: null, consent_form_sent: false, confirm_with_jane: false, destination_country: null, travel_date: null, health_cert_form_sent: false,
  assigned_to_id: null, notes: null as string | null,
};
const id = (n: number) => `54000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task = {
  id: id(1), version: 1, template_id: id(2), resource_id: id(3), source_key: "synthetic:1", appointment_id: null, use_id: null, day_key: "2026-12-24", batch: 0,
  enrollment: {
    id: id(4), template_id: id(2), template_version_id: id(5), source_snapshot: { day: "2026-12-24", resource_id: id(3) }, recorded_at: now,
    definition: {
      name: "Open exam room 1", category: "restock", trigger: "resource_day", selectors: { types: [], resources: [{ entry_id: id(3), version_id: id(6) }] },
      due: { offset_minutes: 0, local_time: "09:00", dst_resolution: "later" }, eligible_roles: ["STAFF", "ADMIN"], assignment: "unassigned", assignee_id: null,
      checklist: [{ id: id(7), label: "Restock gauze", required: true }], sop_reference: "Opening checklist",
    },
  },
  current: { id: id(8), task_id: id(1), enrollment_id: id(4), version: 1, event: "generated", state: "pending", due_at: "2026-12-24T16:00:00Z", assignee_id: null, checked_ids: [], note: "Added", source_snapshot: { day: "2026-12-24", resource_id: id(3) }, actor_id: null, recorded_at: now },
  actor_name: null, assignee_name: null, assignee_eligible: null, resource_name: "Exam room 1",
  context: { appointment: null, appointment_uses: [], use: null, coverage: [] }, context_hash: "a".repeat(32),
};

async function fixture(page: Page) {
  const expires = Math.floor(Date.parse(now) / 1000) + 360_000;
  const token = Buffer.from(JSON.stringify({ sub: staff, exp: expires, role: "authenticated", aud: "authenticated" })).toString("base64url");
  const session = { access_token: `eyJhbGciOiJIUzI1NiJ9.${token}.synthetic`, refresh_token: "synthetic", token_type: "bearer", expires_in: 360_000, expires_at: expires, user };
  const state = {
    visits: [visit(1, "2026-12-24T16:15:00Z", "CONFIRMED"), visit(2, "2026-12-24T17:00:00Z", "CONFIRMED"), visit(3, "2026-12-24T17:15:00Z", "SCHEDULED")],
    ticket: { ...ticketRow }, saves: [] as Record<string, unknown>[], patches: [] as Record<string, unknown>[], ticketQueries: [] as string[],
    ticketFails: false, inquiriesFail: false, prepared: [] as Record<string, unknown>[], completions: 0,
  };
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  await page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/rest/v1/", "");
    const fail = () => route.fulfill({ status: 500, json: { message: "Synthetic outage" } });
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "profiles") return route.fulfill({ json: [{ id: staff, full_name: "Synthetic Staff", first_name: "Synthetic", last_name: "Staff", role: "STAFF", is_active: true }] });
    if (path === "user_roles") return route.fulfill({ json: [{ user_id: staff, role: "STAFF" }] });
    if (path === "appointments") {
      const [from, until] = url.searchParams.getAll("scheduled_at").map((value) => Date.parse(value.slice(value.indexOf(".") + 1)));
      const rows = state.visits.filter((row) => Date.parse(row.scheduled_at) >= from && Date.parse(row.scheduled_at) < until);
      return route.fulfill({ headers: { "content-range": `0-${rows.length}/${rows.length}`, "access-control-expose-headers": "content-range" }, json: rows });
    }
    if (path === "clients") return route.fulfill({ json: clients.filter((row) => !url.searchParams.get("id") || url.searchParams.get("id") === `eq.${row.id}`) });
    if (path === "rpc/search_clients") return route.fulfill({ json: clients.filter((row) => row.full_name.toLowerCase().includes(request.postDataJSON().p_search.toLowerCase())) });
    if (path === "pets") return route.fulfill({ json: pets.filter((row) => url.searchParams.get("client_id") === `eq.${row.client_id}`) });
    if (path === "rpc/schedule_clinicians") return route.fulfill({ json: [{ id: staff, full_name: "Synthetic Staff" }, { id: uuid("11111111", 2), full_name: "Jordan Tech" }] });
    if (path === "rpc/list_operational_tasks") return route.fulfill({ json: { items: [task], next: null } });
    if (path === "rpc/list_operational_templates" || path === "rpc/list_appointment_catalog") return route.fulfill({ json: { items: [], next: null } });
    if (path === "rpc/read_operational_generation_policy" || path === "rpc/read_appointment_catalog_binding") return route.fulfill({ json: null });
    if (path === "rpc/prepare_operational_review") {
      state.prepared.push(request.postDataJSON());
      return fail();
    }
    if (path === "rpc/read_patient_treatment_alerts") return route.fulfill({ json: { source_hash: "a".repeat(64), snapshot: { schema_version: 1, pet_id: request.postDataJSON().p_pet_id, patient_version: 1, important_problems: [], legacy_allergies: { text: null, provenance: "Synthetic" } } } });
    if (path === "rpc/read_procedure_visit") {
      const row = state.visits.find((item) => item.id === request.postDataJSON().p_appointment_id)!;
      return route.fulfill({ json: { actor_id: staff, client_id: row.client_id, pet_id: row.pet_id, appointment_id: row.id, appointment_version: 1, encounter_id: null, encounter_version: null,
        can_record: false, matching_plan: true, status: row.status, procedures: [], prescriptions: [], documents: [], encounter_release: null, reminders: [], followup: null, vaccines: [] } });
    }
    if (path === "rpc/prepare_next_visit_review") {
      state.completions++;
      return fail();
    }
    if (path === "rpc/save_appointment") {
      const body = request.postDataJSON();
      state.saves.push(body);
      const existing = state.visits.find((row) => row.id === body.p_id);
      const n = clients.findIndex((row) => row.id === body.p_client_id) + 1;
      const saved = existing ?? { ...visit(n, body.p_scheduled_at, "SCHEDULED"), id: uuid("44444444", 90) };
      Object.assign(saved, { status: body.p_status, scheduled_at: body.p_scheduled_at });
      if (!existing) state.visits.push(saved);
      return route.fulfill({ json: saved });
    }
    if (path === "rpc/website_inquiry_open_count") return state.inquiriesFail ? fail() : route.fulfill({ json: 0 });
    if (path === "rpc/clock_in") return fail();
    if (path === "rpc/list_native_refills") return route.fulfill({ json: { refills: [], next: null } });
    if (path === "tickets") {
      if (state.ticketFails) return fail();
      if (request.method() === "PATCH") {
        const matches = url.searchParams.get("updated_at") === `eq.${state.ticket.updated_at}`;
        state.patches.push(request.postDataJSON());
        if (matches) Object.assign(state.ticket, request.postDataJSON());
        return route.fulfill({ json: matches ? [state.ticket] : [] });
      }
      state.ticketQueries.push(url.search);
      return route.fulfill({ json: [state.ticket] });
    }
    if (path === "time_entries") return route.fulfill({ json: [] });
    return route.fulfill({ json: [] });
  });
  return state;
}

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shot = (page: Page, name: string) => page.screenshot({ animations: "disabled", path: test.info().outputPath(`${name}.png`) });
const refocus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

test("a colleague's ticket change neither wipes nor is overwritten by unsaved notes", async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/hub/ticket/${ticketRow.id}`);
  const notes = page.getByPlaceholder("Internal notes…");
  await notes.fill("Owner prefers mornings", { timeout: 30_000 });
  Object.assign(state.ticket, { status: "DVM_REVIEW", updated_at: "2026-12-24T17:19:00+00:00" });
  await refocus(page);
  await expect(page.getByRole("combobox").first()).toHaveText("Vet review");
  await expect(notes).toHaveValue("Owner prefers mornings");
  await page.getByRole("button", { name: "Save ticket" }).click();
  await expect(page.getByText("Ticket saved")).toBeVisible();
  expect(Object.keys(state.patches[0]).sort()).toEqual(["notes", "updated_at"]);
  await expect(notes).toHaveValue("Owner prefers mornings");
  await expect(page.getByRole("button", { name: "Save ticket" })).toBeDisabled();
});

test("the ticket Save button keeps its size while it saves", async ({ page }) => {
  await fixture(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/rest/v1/**", async (route) => {
    if (route.request().method() === "PATCH") await held;
    await route.fallback();
  });
  await page.goto(`/hub/ticket/${ticketRow.id}`);
  await page.getByPlaceholder("Internal notes…").fill("Owner prefers mornings", { timeout: 30_000 });
  const save = page.getByRole("button", { name: "Save", exact: true });
  const before = await save.boundingBox();
  await save.click();
  const saving = page.getByRole("button", { name: "Saving…", exact: true }).first();
  await expect(saving).toBeDisabled();
  const during = await saving.boundingBox();
  expect([during!.width, during!.height]).toEqual([before!.width, before!.height]);
  await shot(page, "ticket-saving");
  release();
  await expect(page.getByText("Ticket saved")).toBeVisible();
  await expect(save).toBeVisible();
});

test("two people changing the same ticket field are asked which to keep", async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/hub/ticket/${ticketRow.id}`);
  const notes = page.getByPlaceholder("Internal notes…");
  await notes.fill("Mine", { timeout: 30_000 });
  Object.assign(state.ticket, { notes: "Theirs", updated_at: "2026-12-24T17:19:00+00:00" });
  await page.getByRole("button", { name: "Save ticket" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Notes is now: Theirs" })).toBeInViewport();
  expect(state.patches).toEqual([]);
  await shot(page, "ticket-conflict");
  await page.getByRole("button", { name: "Keep mine" }).click();
  await page.getByRole("button", { name: "Save ticket" }).click();
  await expect(page.getByText("Ticket saved")).toBeVisible();
  expect(state.ticket.notes).toBe("Mine");
});

test("leaving a ticket with unsaved changes asks first", async ({ page }) => {
  await fixture(page);
  await page.goto(`/hub/ticket/${ticketRow.id}`);
  await page.getByPlaceholder("Internal notes…").fill("Mine", { timeout: 30_000 });
  await page.getByRole("link", { name: `Back to ${pageName("/hub/tickets").toLowerCase()}` }).click();
  await expect(page.getByRole("alertdialog")).toContainText("You have unsaved changes to this ticket.");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByPlaceholder("Internal notes…")).toHaveValue("Mine");
});

test("a ticket that can't load says so, and recovers", async ({ page }) => {
  const state = await fixture(page);
  state.ticketFails = true;
  await page.goto(`/hub/ticket/${ticketRow.id}`);
  await expect(page.getByText("This ticket could not be loaded.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Ticket not found")).toHaveCount(0);
  state.ticketFails = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByPlaceholder("Internal notes…")).toBeVisible();
});

test("a ready ticket books for its household, and closed tickets are out of the way", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/hub/tickets");
  await expect(page.getByText("Ready to book").first()).toBeVisible({ timeout: 30_000 });
  expect(state.ticketQueries.some((query) => query.includes("status=neq.CLOSED"))).toBe(true);
  await shot(page, "tickets");
  await page.setViewportSize({ width: 390, height: 800 });
  await shot(page, "tickets-390");
  await page.getByText("Luna", { exact: true }).click();
  await expect(page.getByRole("link", { name: "Book visit" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeInViewport({ ratio: 1 });
  expect(await fits(page)).toBe(true);
  await shot(page, "ticket-390");
  await page.getByRole("link", { name: "Book visit" }).click();
  const dialog = page.getByRole("dialog", { name: "Book appointment" });
  await expect(dialog.getByLabel("Household", { exact: true })).toHaveValue("Ada Lovelace", { timeout: 30_000 });
  await expect(dialog.getByLabel("Patient", { exact: true })).toHaveValue(pets[0].id);
});

for (const width of [390, 1280]) {
  test(`booking is short, says what it saved and leads to that day (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const state = await fixture(page);
    await page.goto("/hub/schedule");
    await expect(page.getByText("3 visits · 0 house calls")).toBeVisible({ timeout: 30_000 });
    await shot(page, `schedule-${width}`);
    await page.getByRole("button", { name: "Book appointment" }).click();
    const dialog = page.getByRole("dialog", { name: "Book appointment" });
    await dialog.getByLabel("Household", { exact: true }).fill("bell");
    await dialog.getByRole("button", { name: "Marcus Bell" }).click();
    await expect(dialog.getByLabel("Patient", { exact: true })).toHaveValue(pets[1].id);
    await expect(dialog.getByLabel("Assigned staff")).toHaveValue(staff);
    await expect(dialog.getByLabel("Date and time (America/Denver)")).toHaveValue("2026-12-24T10:30");
    await expect(dialog.getByLabel("Status", { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel(/Room or equipment/)).toBeHidden();
    await expect(dialog.getByRole("link", { name: pageName("/hub/tools/appointment-catalog") })).toHaveCount(0);
    const save = dialog.getByRole("button", { name: "Save appointment" });
    await expect(save).toBeInViewport({ ratio: 0.99 });
    expect(await fits(page)).toBe(true);
    // Nothing shows below the Save bar.
    const [form, bar] = await Promise.all([dialog.boundingBox(), save.locator("xpath=../..").boundingBox()]);
    expect(Math.abs(form!.y + form!.height - (bar!.y + bar!.height))).toBeLessThanOrEqual(2);
    await shot(page, `booking-${width}`);
    await dialog.getByLabel("Visit reason").fill("Nail trim");
    await dialog.getByLabel("Date and time (America/Denver)").fill("2026-12-29T09:00");
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Booked: Otis, Tue Dec 29, 9:00 AM")).toBeVisible();
    await shot(page, `booked-${width}`);
    expect(state.saves[0]).toMatchObject({ p_status: "SCHEDULED", p_assigned_dvm_id: staff, p_pet_id: pets[1].id, p_reminder_offsets: [48, 24], p_resource_name: "" });
    await page.getByRole("button", { name: "View day" }).click();
    await expect(page.getByRole("heading", { name: "Tuesday, December 29", exact: true })).toBeVisible();
    await expect(page.getByText("Nail trim").or(page.getByText("Annual exam")).first()).toBeVisible();
  });
}

test("a problem hidden under More options opens it", async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/hub/schedule?book=1&client=${clients[0].id}`);
  const dialog = page.getByRole("dialog", { name: "Book appointment" });
  await dialog.getByLabel("Visit reason").fill("Exam", { timeout: 30_000 });
  const more = dialog.getByRole("button", { name: "More options" });
  await more.click();
  await dialog.getByLabel(/Travel time before/).fill("");
  await dialog.getByLabel(/Reminders \(hours/).fill("soon");
  await more.click();
  await expect(dialog.getByLabel(/Travel time before/)).toBeHidden();
  await dialog.getByRole("button", { name: "Save appointment" }).click();
  await expect(dialog.getByLabel(/Travel time before/)).toBeFocused();
  await dialog.getByLabel(/Travel time before/).fill("0");
  await more.click();
  await dialog.getByRole("button", { name: "Save appointment" }).click();
  await expect(dialog.getByLabel(/Reminders \(hours/)).toBeVisible();
  await expect(dialog.getByRole("alert").first()).toBeVisible();
  expect(state.saves).toEqual([]);
});

test("a house call always shows its address and travel time", async ({ page }) => {
  await fixture(page);
  await page.goto(`/hub/schedule?book=1&client=${clients[0].id}`);
  const dialog = page.getByRole("dialog", { name: "Book appointment" });
  await dialog.getByLabel("Location", { exact: true }).selectOption("housecall", { timeout: 30_000 });
  await expect(dialog.getByLabel("Visit address")).toHaveValue("1 Synthetic Street");
  await expect(dialog.getByLabel(/Travel time before/)).toBeVisible();
});

for (const [item, title, status, toast] of [
  ["Cancel visit…", "Cancel Pepper's 10:15 AM visit?", "CANCELLED", "Visit cancelled"],
  ["Mark no-show…", "Mark Pepper's 10:15 AM visit as a no-show?", "NO_SHOW", "Marked no-show"],
]) {
  test(`${item} is in the More menu and asks once`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const state = await fixture(page);
    await page.goto("/hub/schedule");
    const more = page.getByRole("button", { name: "More for Pepper" });
    await more.click({ timeout: 30_000 });
    await page.getByRole("menuitem", { name: item }).click();
    const ask = page.getByRole("alertdialog", { name: title });
    await expect(ask).toContainText("This can't be undone.");
    // A background refresh must not take the question away.
    await refocus(page);
    await shot(page, `close-${status}`);
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Keep visit" }).click();
    expect(state.saves).toEqual([]);
    await more.click();
    await page.getByRole("menuitem", { name: item }).click();
    await ask.getByRole("button", { name: item.replace("…", "") }).click();
    await expect(page.getByText(toast, { exact: true })).toBeVisible();
    await expect(ask).toHaveCount(0);
    expect(state.saves).toMatchObject([{ p_status: status, p_id: uuid("44444444", 3) }]);
    await expect(page.getByText("2 visits · 0 house calls · 1 cancelled or no-show")).toBeVisible();
    // A checked-in visit has no such shortcut.
    await page.getByRole("button", { name: "More for Otis" }).click();
    await expect(page.getByRole("menuitem", { name: item })).toHaveCount(0);
  });
}

for (const width of [390, 1280]) {
  test(`Home acts on every live visit, with the completion check (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto("/hub");
    const rest = page.getByRole("region", { name: "The rest of your day" });
    await rest.getByRole("button", { name: "Check in Pepper" }).click({ timeout: 30_000 });
    await expect(rest.getByRole("button", { name: "Complete Pepper" })).toBeVisible();
    await expect(page.getByText("3 visits today", { exact: false })).toBeVisible();
    await expect(page.getByText(/first house call/)).toHaveCount(0);
    expect(await fits(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`home-${width}.png`), fullPage: true });
    await rest.getByRole("button", { name: "Complete Otis" }).click();
    const warning = page.getByRole("dialog", { name: "Before you complete this visit" });
    await expect(warning).toContainText("No medical note is linked to this visit.");
    expect(state.completions).toBe(0);
    await warning.getByRole("button", { name: "Complete anyway" }).click();
    await expect.poll(() => state.completions).toBe(1);
  });
}

test("a visit past its time is not called up next", async ({ page }) => {
  const state = await fixture(page);
  state.visits = [visit(3, "2026-12-24T17:15:00Z", "SCHEDULED")];
  await page.goto("/hub");
  await expect(page.getByRole("region", { name: "Right now" })).toContainText("Not checked in yet · 10:15 AM", { timeout: 30_000 });
});

test("Guided mode never says all clear for a count it couldn't check", async ({ page }) => {
  const state = await fixture(page);
  state.inquiriesFail = true;
  await page.addInitScript(() => localStorage.setItem("lrv:guided-mode", "on"));
  await page.goto("/hub");
  const steps = page.getByRole("region", { name: "Start your day" });
  await expect(steps).toContainText("Checking new inquiries…", { timeout: 30_000 });
  await expect(steps).toContainText("Couldn't check new inquiries", { timeout: 30_000 });
  await expect(steps).not.toContainText("The website inbox is handled.");
  await shot(page, "home-guided");
  await steps.getByRole("button", { name: "Clock in" }).click();
  await expect(page.getByText(/^We couldn't (confirm that\. It may have saved|clock you in)/)).toBeVisible();
});

test("tasks are short on Home, and the dialog asks only for what it needs", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const state = await fixture(page);
  await page.goto("/hub");
  const panel = page.getByRole("region", { name: "Today's tasks" });
  await expect(panel).toContainText("Due 9:00 AM · overdue", { timeout: 30_000 });
  await expect(panel.getByRole("combobox")).toHaveCount(0);
  await expect(panel.getByRole("link", { name: "See all tasks" })).toHaveAttribute("href", "/hub/tasks?date=2026-12-24");
  await panel.getByRole("button", { name: "Open Open exam room 1" }).click();
  const dialog = page.getByRole("dialog", { name: "Open exam room 1" });
  const note = dialog.getByLabel("Note (required)");
  await dialog.getByRole("checkbox", { name: /Restock gauze/ }).check();
  await dialog.getByRole("button", { name: "Mark done" }).click();
  await expect(dialog.getByText("Add a short note first.")).toBeVisible();
  await expect(note).toBeFocused();
  expect(state.prepared).toEqual([]);
  await shot(page, "task-390");
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot(page, "task-1280");
  await dialog.getByRole("button", { name: "Claim this task" }).click();
  await expect.poll(() => state.prepared.length).toBe(1);
  expect(JSON.stringify(state.prepared[0])).toContain('"note":"Claimed"');
});

test("the full task list keeps its filters without setup talk for staff", async ({ page }) => {
  await fixture(page);
  await page.goto("/hub/tasks");
  await expect(page.getByLabel("Who can do it")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Room or equipment")).toBeVisible();
  await expect(page.getByText(/New tasks are/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open checklist: Open exam room 1" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("tasks.png"), fullPage: true });
});

test("Home and the visit say which way a reminder goes after a client stops texts, and why", async ({ page }, info) => {
  const state = await fixture(page);
  const coming = (n: number) => ({ id: state.visits[n - 1].id, scheduled_at: state.visits[n - 1].scheduled_at, client_id: clients[n - 1].id, client_name: clients[n - 1].full_name });
  await page.route(`${backend}/rest/v1/rpc/read_visits_without_reminder`, (route) => route.fulfill({ json: {
    count: 1, visits: [{ ...coming(2), phone: "+17205550102", pet_name: "Otis", channel: "SMS", email_blocker: "no_wording" }],
    by_email: { count: 1, visits: [{ ...coming(3), email: "priya@example.test" }] },
  } }));
  const shots = async (name: string) => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      if (name.startsWith("home")) await page.getByRole("region", { name: "Good to know" }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  };
  await page.goto("/hub");
  const none = page.getByRole("region", { name: "Visits with no reminder" });
  await expect(none).toContainText("No reminder will go out for 1 coming visit");
  await expect(none).toContainText("no email wording is approved for this kind of visit. An administrator can approve it in Care reminders.");
  await expect(none).toContainText("Call Marcus Bell at (720) 555-0102 to confirm.");
  const email = page.getByRole("region", { name: "Reminders going by email instead of text" });
  await expect(email).toContainText("1 visit reminder will go by email, not text");
  await expect(email).toContainText("Priya Raman stopped texts. Nothing to do.");
  await expect(page.getByText("1 small thing")).toBeVisible();
  await email.scrollIntoViewIfNeeded();
  await shots("home-reminder-channel");
  await email.getByRole("link", { name: "Open the visit" }).click();
  await expect(page.getByText("The reminder will go by email to priya@example.test. Priya Raman stopped texts.")).toBeVisible();
  await shots("visit-reminder-channel");
});
