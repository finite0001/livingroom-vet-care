import { procedureVisit } from "./fixtures/procedure-visit";
import { test, expect, type Page, type Request } from "@playwright/test";
import { deliveryLabel } from "../src/hub/features/communications/delivery-status";

const staff = "11111111-1111-4111-8111-111111111111";
const client = "33333333-3333-4333-8333-333333333333";
const luna = "22222222-2222-4222-8222-222222222222";
const milo = "22222222-2222-4222-8222-222222222223";
const thread = "44444444-4444-4444-8444-444444444444";

function denverToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function shift(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const today = denverToday();
// Cold dev-server chunks can be slow on a loaded machine; assertions keep their own bounds.
test.describe.configure({ timeout: 120_000 });
const household = {
  id: client, full_name: "Ada Lovelace", first_name: "Ada", last_name: "Lovelace",
  primary_phone: "+17205550360", primary_email: "ada@example.test", preferred_channel: "SMS",
  housecall_address: "100 Synthetic Street, Boulder, CO", mailing_address: null,
};
const pets = [
  { id: luna, name: "Luna", species: "Dog", breed: "Mixed", archived_at: null, deceased_at: null, allergies: "Penicillin" },
  { id: milo, name: "Milo", species: "Cat", breed: null, archived_at: null, deceased_at: null, allergies: null },
];
function signals(scope: "patient" | "household") {
  return {
    as_of: today,
    vaccines_overdue: [{ pet_id: luna, pet_name: "Luna", group_key: "rabies", group_name: "Rabies", due_on: shift(today, -35) }],
    vaccine_plans_awaiting_review: [],
    labs_overdue: scope === "household" ? [{ id: "lab-1", pet_id: milo, pet_name: "Milo", test_name: "Senior panel", status: "ordered", due_date: shift(today, -5) }] : [],
    labs_awaiting_results: [],
    unsigned_records: [{ kind: "encounter", id: "enc-1", pet_id: luna, pet_name: "Luna", at: `${shift(today, -2)}T18:00:00Z` }],
    prescriptions_unsigned: [],
    refills_open: [],
    invoices_draft: [],
    invoices_unpaid: [{ id: "inv-1", issued_at: `${shift(today, -15)}T18:00:00Z`, outstanding_cents: "4000" }],
    estimates_open: [],
    communication: { conversation_id: thread, unread: true, last_client_at: `${today}T15:00:00Z`, last_staff_at: `${today}T14:00:00Z`, awaiting_reply: true, missed_calls: 1, voicemails: 0 },
    upcoming_appointment: null,
    reminders_failing: [],
    release_emails_unsent: [],
  };
}
const patientRead = {
  version: 1, scope: "patient", generated_at: new Date().toISOString(),
  patient: { id: luna, client_id: client, name: "Luna", species: "Dog", breed: "Mixed", sex: "female", neuter_status: "spayed", dob: "2020-01-01", birth_date_precision: "exact", color: null, microchip_id: null, allergies: "Penicillin", archived_at: null, deceased_at: null, active_problem_count: 1 },
  household, pets,
  sms_consent: { opted_in: false, can_message: false, phone_number: "+17205550360", updated_at: null },
  balance: { outstanding_cents: "4000", open_invoice_count: 1 },
  high_priority_problems: [{ id: "prob-1", pet_id: luna, pet_name: "Luna", title: "Seizure history" }],
  signals: signals("patient"),
};
const householdRead = { ...patientRead, scope: "household", patient: null, signals: signals("household") };

function timelineEntry(kind: string, id: string, at: string, extra: Record<string, unknown> = {}) {
  return { kind, id, at, sort_key: `${kind}:${id}`, pet_id: luna, pet_name: "Luna", title: null, detail: null, status: null, amount_cents: null, ref: {}, ...extra };
}
const firstPage = [
  timelineEntry("message", "55555555-5555-4555-8555-000000000001", `${today}T15:00:00Z`, { pet_id: null, pet_name: null, title: "SMS", status: "CLIENT", detail: "Can Luna come in?", ref: { conversation_id: thread, internal: false } }),
  timelineEntry("call", "55555555-5555-4555-8555-000000000002", `${today}T14:30:00Z`, { pet_id: null, pet_name: null, title: "CALL_INBOUND", status: "CLIENT", detail: "Missed incoming call", ref: { conversation_id: thread, internal: false } }),
  timelineEntry("encounter", "55555555-5555-4555-8555-000000000003", `${shift(today, -2)}T18:00:00Z`, { status: "draft", detail: "housecall" }),
];
const secondPage = [
  timelineEntry("invoice", "55555555-5555-4555-8555-000000000004", `${shift(today, -15)}T18:00:00Z`, { pet_id: null, pet_name: null, title: "Invoice", status: "issued", amount_cents: "5000", ref: { outstanding_cents: "4000" } }),
];

interface Calls { timeline: Record<string, unknown>[] }

async function fixture(page: Page): Promise<Calls> {
  const calls: Calls = { timeline: [] };
  const user = { id: staff, aud: "authenticated", role: "authenticated", email: "p360@example.test", app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = Buffer.from(JSON.stringify({ sub: staff, exp, role: "authenticated", aud: "authenticated" })).toString("base64url");
  const session = { access_token: `eyJhbGciOiJIUzI1NiJ9.${token}.synthetic`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(test.info().project.use.baseURL as string).origin ? route.continue() : route.abort());
  const timeline = (request: Request) => {
    const body = request.postDataJSON() as Record<string, unknown>;
    calls.timeline.push(body);
    const kinds = body.p_kinds as string[] | undefined;
    if (kinds) {
      const entries = [...firstPage, ...secondPage].filter((e) => kinds.includes(e.kind));
      return { version: 1, entries, has_more: false, next_cursor: null };
    }
    return body.p_before_key
      ? { version: 1, entries: secondPage, has_more: false, next_cursor: null }
      : { version: 1, entries: firstPage, has_more: true, next_cursor: { before_at: firstPage[2].at, before_key: firstPage[2].sort_key } };
  };
  await page.route("http://127.0.0.1:54321/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/rest/v1/rpc/list_appointment_catalog") return route.fulfill({ json: { items: [], next: null } });
    if (path === "/rest/v1/rpc/read_appointment_catalog_binding") return route.fulfill({ json: null });
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/rest/v1/profiles") return route.fulfill({ json: [{ ...user, full_name: "Staff Test", first_name: "Staff", last_name: "Test", role: "STAFF", is_active: true }] });
    if (path === "/rest/v1/user_roles") return route.fulfill({ json: [{ role: "STAFF" }] });
    if (path === "/rest/v1/pets") {
      const url = new URL(route.request().url());
      if (url.searchParams.get("id") === `eq.${luna}`) {
        return route.fulfill({ json: { id: luna, client_id: client, name: "Luna", species: "Dog", breed: "Mixed", dob: "2020-01-01", birth_date_precision: "exact", color: "Brown", sex: "female", neuter_status: "spayed", allergies: "Penicillin", microchip_id: null, weight_lbs: null, archived_at: null, deceased_at: null, version: 1 } });
      }
      return route.fulfill({ json: pets.map((p) => ({ ...p, client_id: client, version: 1 })) });
    }
    if (path === "/rest/v1/clients") {
      const row = { ...household, version: 1, ezyvet_id: null, created_at: "2026-01-01T00:00:00Z" };
      const single = (route.request().headers()["accept"] ?? "").includes("vnd.pgrst.object");
      return route.fulfill({ json: single ? row : [row] });
    }
    if (path === "/rest/v1/rpc/read_patient_360") {
      expect(route.request().postDataJSON()).toEqual({ p_patient_id: luna });
      return route.fulfill({ json: patientRead });
    }
    if (path === "/rest/v1/rpc/read_household_360") {
      expect(route.request().postDataJSON()).toEqual({ p_client_id: client });
      return route.fulfill({ json: householdRead });
    }
    if (path === "/rest/v1/rpc/list_patient_timeline" || path === "/rest/v1/rpc/list_household_timeline") return route.fulfill({ json: timeline(route.request()) });
    if (path === "/rest/v1/rpc/current_sms_consent") return route.fulfill({ json: { id: null, client_id: client, phone_number: "+17205550360", opted_in: false, can_message: false, updated_at: null } });
    if (path === "/rest/v1/rpc/schedule_clinicians") return route.fulfill({ json: [{ id: staff, full_name: "Staff Test" }] });
    if (path === "/rest/v1/rpc/search_clients") return route.fulfill({ json: [] });
    return route.fulfill({ json: [] });
  });
  return calls;
}

test("mobile patient 360 shows header, red flags, next steps and a unified timeline", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const calls = await fixture(page);
  await page.goto(`/hub/patient/${luna}`);

  const header = page.getByRole("region", { name: "Patient summary" });
  await expect(header.getByRole("heading", { name: "Luna" })).toBeVisible({ timeout: 30_000 });
  await expect(header.getByRole("link", { name: "Ada Lovelace", exact: true })).toBeVisible();
  const flags = header.getByRole("list", { name: "Alerts" });
  const status = header.getByRole("list", { name: "Status" });
  await expect(flags).toContainText("Allergy: Penicillin");
  await expect(flags).toContainText("Seizure history");
  await expect(status).toContainText("SMS blocked");
  await expect(status).toContainText("Prefers Text");
  await expect(status.getByRole("link", { name: "Balance due $40.00" })).toHaveAttribute("href", `/hub/client/${client}?tab=billing&section=invoices`);
  await expect(header.getByRole("link", { name: "Call Ada Lovelace at (720) 555-0360" })).toHaveAttribute("href", "tel:+17205550360");
  await expect(header).not.toContainText("+1720");
  await expect(header.getByRole("link", { name: "ada@example.test" })).toHaveAttribute("href", "mailto:ada@example.test");

  const actions = page.getByRole("navigation", { name: "Quick actions" });
  await expect(actions.getByRole("button", { name: "Message" })).toBeVisible();
  await expect(actions.getByRole("link", { name: "Book visit" })).toHaveAttribute("href", `/hub/schedule?book=1&client=${client}&pet=${luna}`);
  await expect(actions.getByRole("link", { name: "Issue certificate" })).toHaveAttribute("href", `/hub/patient/${luna}?tab=documents&section=certificates`);

  const steps = page.getByRole("list", { name: "Next steps" }).getByRole("listitem");
  await expect(steps.first()).toContainText("Visit note (SOAP) not signed");
  await expect(steps.nth(1)).toContainText("Rabies overdue");
  await expect(page.getByRole("list", { name: "Next steps" })).toContainText("Return 1 missed call");
  await expect(page.getByRole("list", { name: "Next steps" })).toContainText("Reply to Ada Lovelace");
  await page.getByRole("button", { name: /Show \d+ more/ }).click();
  await expect(page.getByRole("list", { name: "Next steps" })).toContainText("Collect $40.00 balance");
  await expect(page.getByRole("list", { name: "Next steps" })).toContainText("Texting is blocked for this household");

  const timeline = page.getByRole("region", { name: "Timeline" });
  await expect(timeline.getByRole("link", { name: /Text from client/ })).toHaveAttribute("href", `/hub/conversation/${thread}`);
  await expect(timeline.getByRole("link", { name: /Incoming call/ })).toContainText("Missed incoming call");
  await expect(timeline.getByRole("link", { name: /Visit note \(SOAP\)/ })).toHaveAttribute("href", `/hub/patient/${luna}?tab=medical&section=soap&record=55555555-5555-4555-8555-000000000003`);
  await timeline.getByRole("button", { name: "Load older entries" }).click();
  await expect(timeline.getByRole("link", { name: /Invoice/ })).toContainText("$40.00 due");
  await expect(timeline.getByRole("button", { name: "Load older entries" })).toHaveCount(0);
  expect(calls.timeline[1]).toMatchObject({ p_patient_id: luna, p_before_at: firstPage[2].at, p_before_key: firstPage[2].sort_key, p_limit: 20 });

  await timeline.getByRole("button", { name: "Billing" }).click();
  await expect(timeline.getByRole("button", { name: "Billing" })).toHaveAttribute("aria-pressed", "true");
  await expect(timeline.getByRole("listitem").filter({ hasText: "Text from client" })).toHaveCount(0);
  expect(calls.timeline.at(-1)).toMatchObject({ p_kinds: ["estimate", "invoice", "payment", "refund", "credit"] });

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test("on a phone many red alerts stay short, counted and one tap away", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  const problems = ["Seizure history", "Bites when handled around the back legs", "Heart murmur", "Collapsed trachea", "Kidney disease"];
  await page.route("**/rest/v1/rpc/read_patient_360", (route) => route.fulfill({ json: {
    ...patientRead,
    high_priority_problems: problems.map((title, i) => ({ id: `prob-${i}`, pet_id: luna, pet_name: "Luna", title })),
  } }));
  await page.goto(`/hub/patient/${luna}`);
  const alerts = page.getByRole("list", { name: "Alerts" });
  await expect(alerts.getByText("Allergy: Penicillin")).toBeVisible({ timeout: 30_000 });
  await expect(alerts.getByText("Kidney disease")).toBeHidden();
  expect((await alerts.locator("xpath=..").boundingBox())!.height).toBeLessThan(844 * 0.2);
  await page.getByRole("region", { name: "Timeline" }).getByRole("listitem").last().scrollIntoViewIfNeeded();
  await expect(alerts.getByText("Allergy: Penicillin")).toBeInViewport();
  await expect(page.getByRole("list", { name: "Status" })).not.toBeInViewport();
  await alerts.getByRole("button", { name: "Show all 6 alerts" }).click();
  for (const problem of problems) await expect(alerts.getByText(problem)).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const problem of problems) await expect(alerts.getByText(problem)).toBeVisible();
  await expect(alerts.getByRole("button")).toBeHidden();
});

test("on a phone an allergy is never behind the button, however it was recorded", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  const problems = ["Seizure history", "Heart murmur", "Allergy: Cephalexin", "Severe chicken allergy"];
  await page.route("**/rest/v1/rpc/read_patient_360", (route) => route.fulfill({ json: {
    ...patientRead,
    high_priority_problems: problems.map((title, i) => ({ id: `prob-${i}`, pet_id: luna, pet_name: "Luna", title })),
  } }));
  await page.goto(`/hub/patient/${luna}`);
  const alerts = page.getByRole("list", { name: "Alerts" });
  for (const allergy of ["Allergy: Penicillin", "Allergy: Cephalexin", "Severe chicken allergy"])
    await expect(alerts.getByText(allergy)).toBeInViewport({ timeout: 30_000 });
  await expect(alerts.getByText("Seizure history")).toBeHidden();
  await alerts.getByRole("button", { name: "Show all 5 alerts" }).click();
  for (const problem of problems) await expect(alerts.getByText(problem)).toBeVisible();
});

test("next steps deep-link into the owning tab and section", async ({ page }) => {
  await fixture(page);
  await page.goto(`/hub/patient/${luna}`);
  await page.getByRole("link", { name: /Visit note \(SOAP\) not signed/ }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`/hub/patient/${luna}\\?tab=medical&section=soap$`));
  await expect(page.getByRole("tab", { name: "Medical" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#p360-soap")).toBeFocused();
  await expect(page.getByRole("region", { name: "Clinical records" })).toBeVisible();
  // Switching tabs keeps the record on the same page (no leave-confirmation) and back again.
  await page.getByRole("tab", { name: "Documents" }).click();
  await expect(page).toHaveURL(new RegExp(`tab=documents`));
  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.getByRole("region", { name: "Next steps" })).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("household 360 aggregates pets and keeps legacy tab links working", async ({ page }) => {
  const calls = await fixture(page);
  await page.goto(`/hub/client/${client}`);
  const header = page.getByRole("region", { name: "Household summary" });
  await expect(header.getByRole("heading", { name: "Ada Lovelace" })).toBeVisible({ timeout: 30_000 });
  await expect(header).toContainText("2 active patients");
  await expect(header.getByRole("list", { name: "Alerts" })).toContainText("Allergy (Luna): Penicillin");
  await expect(header.getByRole("list", { name: "Alerts" })).toContainText("Luna: Seizure history");
  const nextSteps = page.getByRole("list", { name: "Next steps" });
  await expect(nextSteps).toContainText("Luna: Visit note (SOAP) not signed");
  await expect(nextSteps.getByRole("link", { name: /Milo: Senior panel overdue/ })).toHaveAttribute("href", `/hub/patient/${milo}?tab=medical&section=labs`);
  await expect(page.getByRole("region", { name: "Household timeline" })).toBeVisible();
  expect(calls.timeline[0]).toMatchObject({ p_client_id: client, p_limit: 20 });

  await page.goto(`/hub/client/${client}?tab=invoices`);
  await expect(page.getByRole("tab", { name: "Billing" })).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await page.goto(`/hub/client/${client}?tab=consent`);
  await expect(page.getByRole("tab", { name: "Communication" })).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(page.getByRole("region", { name: "SMS consent" })).toBeVisible();

  await page.getByRole("tab", { name: "Patients" }).click();
  const actions = page.getByRole("group", { name: "Actions for Milo" });
  await expect(actions.getByRole("link", { name: "Visit note" })).toHaveAttribute("href", `/hub/patient/${milo}?tab=medical&section=soap`);
});

test("book visit quick action opens the existing booking form prefilled", async ({ page }) => {
  await fixture(page);
  await page.goto(`/hub/patient/${luna}`);
  await page.getByRole("navigation", { name: "Quick actions" }).getByRole("link", { name: "Book visit" }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/hub\/schedule\?book=1/);
  const dialog = page.getByRole("dialog", { name: "Book appointment" });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByLabel("Household", { exact: true })).toHaveValue("Ada Lovelace");
  await dialog.getByRole("button", { name: /cancel|close/i }).first().click();
  await expect(page).toHaveURL(/\/hub\/schedule$/);

  // The next booking starts empty: the earlier household and pet must not carry over.
  await page.getByRole("button", { name: "Book appointment", exact: true }).click();
  await expect(dialog.getByLabel("Household", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("Patient", { exact: true })).toHaveValue("");
});

test("reviewed booking saves only the chosen species-eligible planned procedures", async ({ page }) => {
  await fixture(page);
  const exam = "55555555-5555-4555-8555-555555555551";
  const kitten = "55555555-5555-4555-8555-555555555552";
  const trim = "55555555-5555-4555-8555-555555555553";
  const entry = "66666666-6666-4666-8666-666666666661";
  const type = {
    id: "66666666-6666-4666-8666-666666666662", entry_id: entry, version: 1, state: "published",
    review_note: "Reviewed pilot", actor_id: staff, recorded_at: "2026-12-11T12:00:00Z",
    definition: {
      name: "Wellness pilot", category: "well", species: ["Dog", "Cat"], visit_types: ["clinic"],
      duration_minutes: 30, travel_before_minutes: 0, travel_after_minutes: 0,
      resource_kind: null, staffing: "staff", allow_override: false, procedure_ids: [exam, kitten, trim],
    },
  };
  const api = "http://127.0.0.1:54321/rest/v1";
  await page.route(`${api}/rpc/list_appointment_catalog`, (route) => route.fulfill({ json: {
    items: route.request().postDataJSON().p_kind === "type"
      ? [{ id: entry, kind: "type", version: 1, current: type, published: type }]
      : [], next: null,
  } }));
  await page.route(`${api}/procedures?*`, (route) => route.fulfill({ json: [
    { id: exam, name: "Annual Wellness Exam", species: "both", version: 3, provided: true },
    { id: kitten, name: "Kitten Exam", species: "cat", version: 1, provided: true },
    { id: trim, name: "Nail Trim", species: "both", version: 2, provided: true },
  ] }));
  await page.route(`${api}/rpc/read_patient_treatment_alerts`, (route) => route.fulfill({ json: {
    source_hash: "a".repeat(64),
    snapshot: { schema_version: 1, pet_id: luna, patient_version: 1, important_problems: [], legacy_allergies: { text: null, provenance: "Synthetic" } },
  } }));
  await page.route(`${api}/rpc/save_catalog_appointment`, (route) => {
    const request = route.request().postDataJSON();
    expect(request.p_actor_id).toBe(staff);
    expect(request.p_values.planned_procedures).toEqual([{ id: trim, version: 2 }, { id: exam, version: 3 }]);
    const fields = {
      client_id: client, pet_id: luna, appointment_type: type.definition.name, visit_type: "clinic",
      duration_minutes: 30, travel_before_minutes: 0, travel_after_minutes: 0, resource_name: null,
    };
    return route.fulfill({ json: {
      appointment: { ...fields, id: "77777777-7777-4777-8777-777777777771", version: 1, status: "SCHEDULED" },
      binding: { fields, type, resource: null, override_note: "", planned_procedures: [
        { id: trim, version: 2, name: "Nail Trim" }, { id: exam, version: 3, name: "Annual Wellness Exam" },
      ] },
    } });
  });
  await page.goto(`/hub/patient/${luna}`);
  await page.getByRole("link", { name: "Book visit" }).click();
  const dialog = page.getByRole("dialog", { name: "Book appointment" });
  await dialog.locator("#booking-catalog-type").selectOption(type.id);
  await dialog.getByLabel("Assigned staff").selectOption(staff);
  const procedures = dialog.getByLabel("Planned procedures", { exact: true });
  await procedures.selectOption(trim);
  await expect(procedures.getByRole("option", { name: "Kitten Exam" })).toHaveCount(0);
  await procedures.selectOption(exam);
  await dialog.getByRole("button", { name: "Save appointment" }).click();
  await expect(dialog).toBeHidden();
});

test("message quick action opens the existing send dialog for the household", async ({ page }) => {
  await fixture(page);
  await page.goto(`/hub/patient/${luna}`);
  await page.getByRole("navigation", { name: "Quick actions" }).getByRole("button", { name: "Message" }).click({ timeout: 30_000 });
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("encounter plan carries the same appointment and patient into each handoff", async ({ page }) => {
  await fixture(page);
  const encounter = "66666666-6666-4666-8666-666666666663";
  const appointment = "66666666-6666-4666-8666-666666666664";
  const lab = "66666666-6666-4666-8666-666666666665";
  const vaccine = "66666666-6666-4666-8666-666666666666";
  const api = "http://127.0.0.1:54321/rest/v1";
  const visitAt = "2026-12-11T17:00:00Z";
  await page.route(`${api}/clinical_encounters?*`, (route) => route.fulfill({ json: [{
    id: encounter, pet_id: luna, visit_at: visitAt, visit_type: "clinic", location: "Clinic",
    subjective: "", objective: "", assessment: "", plan: "", status: "draft", version: 1,
    created_by: staff, updated_by: staff, signed_by: null, signed_at: null,
    created_at: visitAt, updated_at: visitAt,
  }] }));
  await page.route(`${api}/rpc/read_encounter_appointment_plan`, (route) => {
    expect(route.request().postDataJSON()).toEqual({
      p_actor_id: staff, p_pet_id: luna, p_encounter_id: encounter,
    });
    return route.fulfill({ json: {
      actor_id: staff, pet_id: luna, encounter_id: encounter, appointment_id: appointment,
      appointment_version: 3, actionable: true, planned_procedures: [
        { id: lab, name: "Complete Blood Count (CBC)", version: 2 },
        { id: vaccine, name: "Rabies Vaccine (Canine)", version: 1 },
      ],
    } });
  });
  await page.route(`${api}/rpc/read_lab_order_procedure_link`, (route) => route.fulfill({ json: null }));
  await page.route(`${api}/procedures?*`, (route) => route.fulfill({ json: [
    { id: lab, category: "diagnostics", subcategory: "laboratory", name: "Complete Blood Count (CBC)" },
    { id: vaccine, category: "vaccines", subcategory: null, name: "Rabies Vaccine (Canine)" },
  ] }));
  await page.goto(`/hub/patient/${luna}?tab=medical&section=soap`);
  const clinical = page.getByRole("region", { name: "Clinical records" });
  await clinical.getByRole("button", { name: /Dec 11, 2026.*clinic.*draft/ }).click();
  const labLink = clinical.getByRole("link", { name: "Open lab work for Complete Blood Count (CBC)" });
  const vaccineLink = clinical.getByRole("link", { name: "Open treatment for Rabies Vaccine (Canine)" });
  await expect(labLink).toHaveAttribute("href", `/hub/patient/${luna}?tab=medical&section=labs&planned_appointment=${appointment}&planned_encounter=${encounter}&planned_procedure=${lab}`);
  await expect(vaccineLink).toHaveAttribute("href", `/hub/patient/${luna}?tab=medical&section=treatments&usage_appointment=${appointment}&planned_encounter=${encounter}&planned_procedure=${vaccine}`);
  await expect(clinical.getByRole("link", { name: "Open external pharmacy prescriptions" })).toHaveAttribute("href", `/hub/patient/${luna}?tab=medical&section=prescriptions&rx_appointment=${appointment}&rx_encounter=${encounter}`);
  await clinical.getByText("Estimates and payment", { exact: true }).click();
  const financeParams = `planned_pet=${luna}&planned_appointment=${appointment}&planned_encounter=${encounter}&planned_procedure=${lab}`;
  await expect(clinical.getByRole("link", { name: "Prepare estimate for Complete Blood Count (CBC)" })).toHaveAttribute("href", `/hub/client/${client}?tab=billing&section=estimates&${financeParams}`);
  await expect(clinical.getByRole("link", { name: /find issued invoice.*Complete Blood Count/i })).toHaveAttribute("href", `/hub/client/${client}?tab=billing&section=invoices&${financeParams}`);
  await labLink.click();
  await expect(page).toHaveURL(/section=labs/);
  await expect(page.getByRole("button", { name: "Start lab draft for Complete Blood Count (CBC)" })).toBeVisible();
});

test("a failed summary never hides the patient record", async ({ page }) => {
  await fixture(page);
  await page.route("http://127.0.0.1:54321/rest/v1/rpc/read_patient_360", (route) => route.fulfill({ status: 500, json: { message: "boom" } }));
  await page.goto(`/hub/patient/${luna}`);
  await expect(page.getByRole("heading", { name: "Luna" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Next steps could not be loaded.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("tab", { name: "Medical" })).toBeVisible();
});

interface PhotoFixture {
  version: number;
  current: string | null;
  uploads: number;
  chosen: number;
  reservations: Record<string, Record<string, unknown>>;
}
async function photos(page: Page, lose?: string) {
  await fixture(page);
  // Keep the mocked original independent of a page that may be reloading.
  const pixelBytes = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    return canvas.toDataURL("image/png").split(",")[1];
  }), "base64");
  const state: PhotoFixture = {
    version: 0,
    current: null,
    uploads: 0,
    chosen: 0,
    reservations: {},
  };
  const objects = new Set<string>(), actions = new Map<string, unknown>();
  let lost = false;
  await page.route("http://127.0.0.1:54321/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/rest/v1/rpc/list_appointment_catalog") return route.fulfill({ json: { items: [], next: null } });
    if (path === "/rest/v1/rpc/read_appointment_catalog_binding") return route.fulfill({ json: null });
    const method = route.request().method();
    const body = method === "POST" &&
        !path.startsWith("/storage/v1/object/patient-documents/")
      ? route.request().postDataJSON()
      : null;
    const reply = async (step: string, json: unknown) => {
      if (lose === step && !lost) {
        lost = true;
        return route.abort("failed");
      }
      return route.fulfill({ json });
    };
    if (path === "/rest/v1/rpc/read_patient_photo") {
      const d = state.current ? state.reservations[state.current] : null;
      return route.fulfill({
        json: {
          pet_id: luna,
          version: state.version,
          document_id: state.current,
          document: d
            ? {
              id: d.id,
              pet_id: luna,
              file_path: d.file_path,
              mime_type: "image/png",
            }
            : null,
        },
      });
    }
    if (path === "/rest/v1/rpc/prepare_patient_photo") {
      const d = state.reservations[body.p_id] ??= {
        id: body.p_id,
        pet_id: luna,
        created_by: staff,
        file_path: `${staff}/${luna}/${body.p_id}/original`,
        status: "uploading",
      };
      return reply("prepare", {
        document: d,
        expected_version: body.p_expected_version,
        expected_sha256: body.p_sha256,
      });
    }
    if (path === "/storage/v1/object/list/patient-documents") {
      return route.fulfill({
        json: objects.has(`${body.prefix}/original`)
          ? [{ name: "original" }]
          : [],
      });
    }
    if (path.startsWith("/storage/v1/object/patient-documents/")) {
      objects.add(path.replace("/storage/v1/object/patient-documents/", ""));
      state.uploads++;
      return reply("upload", { Key: path });
    }
    if (path === "/functions/v1/verify-patient-photo") {
      return reply("verify", { id: body.id });
    }
    if (path === "/rest/v1/rpc/finalize_patient_document") {
      state.reservations[body.p_id].status = "ready";
      return reply("finalize", state.reservations[body.p_id]);
    }
    if (path === "/rest/v1/rpc/set_patient_photo") {
      let receipt = actions.get(body.p_id);
      if (!receipt) {
        if (body.p_expected_version !== state.version) {
          return route.fulfill({
            status: 409,
            json: {
              code: "PT409",
              message: "Photo changed; reload before choosing another image",
            },
          });
        }
        state.current = body.p_document_id;
        state.version++;
        state.chosen++;
        receipt = {
          id: body.p_id,
          pet_id: luna,
          document_id: state.current,
          version: state.version,
        };
        actions.set(body.p_id, receipt);
      }
      return reply("choose", receipt);
    }
    if (path.startsWith("/storage/v1/object/sign/patient-documents/")) {
      if (method === "POST") {
        return route.fulfill({
          json: {
            signedURL:
              "/object/sign/patient-documents/synthetic?token=synthetic",
          },
        });
      }
      return route.fulfill({
        body: pixelBytes,
        contentType: "image/png",
      });
    }
    return route.fallback();
  });
  return state;
}
async function openPhoto(page: Page) {
  await page.getByRole("button", { name: "Photo options for Luna" }).click();
  await expect(page.getByLabel("Upload photo", { exact: true })).toBeEnabled();
}
async function uploadPixel(page: Page) {
  const encoded = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 2;
    const ctx = c.getContext("2d")!;
    ctx.fillRect(0, 0, 2, 2);
    return c.toDataURL("image/png").split(",")[1];
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: "luna.png",
    mimeType: "image/png",
    buffer: Buffer.from(encoded, "base64"),
  });
}
test("patient photo supports mobile upload, rejected replacement and retained-history removal", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await photos(page);
  await page.goto(`/hub/patient/${luna}`);
  await openPhoto(page);
  await uploadPixel(page);
  await expect(page.getByText("Photo action confirmed.")).toBeVisible();
  await expect(page.getByRole("img", { name: "Luna", exact: true }).first())
    .toBeVisible();
  const original = state.current;
  await page.locator('input[type="file"]').setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("corrupt"),
  });
  await expect(page.getByRole("alert")).toBeVisible();
  expect(state.current).toBe(original);
  expect(state.uploads).toBe(1);
  await page.getByRole("button", { name: "Remove current photo" }).click();
  await expect(page.getByLabel("Upload photo", { exact: true })).toBeEnabled();
  expect(state.current).toBeNull();
  expect(state.version).toBe(2);
  expect(Object.keys(state.reservations)).toHaveLength(1);
});
for (const stage of ["upload", "verify", "finalize", "choose"]) {
  test(`patient photo recovers lost ${stage} acknowledgment after reload`, async ({ page }) => {
    const state = await photos(page, stage);
    await page.goto(`/hub/patient/${luna}`);
    await openPhoto(page);
    await uploadPixel(page);
    await expect(page.getByRole("button", { name: "Retry photo save" }))
      .toBeEnabled();
    await page.reload();
    await page.getByRole("button", { name: "Photo options for Luna" }).click();
    await page.getByRole("button", { name: "Retry photo save" }).click();
    await expect(page.getByText("Photo action confirmed.")).toBeVisible();
    expect(state.uploads).toBe(1);
    expect(state.chosen).toBe(1);
    expect(state.version).toBe(1);
  });
}
test("lost prepare acknowledgment requires file reselection", async ({ page }) => {
  const state = await photos(page, "prepare");
  await page.goto(`/hub/patient/${luna}`);
  await openPhoto(page);
  await uploadPixel(page);
  await expect(page.getByRole("button", { name: "Retry photo save" }))
    .toBeEnabled();
  await page.reload();
  await page.getByRole("button", { name: "Photo options for Luna" }).click();
  await page.getByRole("button", { name: "Retry photo save" }).click();
  await expect(page.getByRole("alert")).toContainText("choose the image again");
  expect(state.chosen).toBe(0);
  await page.getByRole("button", { name: "Discard photo draft" }).click();
  await uploadPixel(page);
  await expect(page.getByText("Photo action confirmed.")).toBeVisible();
  expect(state.uploads).toBe(1);
});
test("concurrent photo removal rejects a stale upload choice", async ({ page }) => {
  const state = await photos(page, "verify");
  await page.goto(`/hub/patient/${luna}`);
  await openPhoto(page);
  await uploadPixel(page);
  await expect(page.getByRole("button", { name: "Retry photo save" }))
    .toBeEnabled();
  state.version = 1;
  await page.getByRole("button", { name: "Retry photo save" }).click();
  await expect(page.getByRole("alert")).toContainText("Photo changed");
  expect(state.chosen).toBe(0);
  expect(state.current).toBeNull();
});
test("photo retry journals reject another actor or patient's reservation", async ({ page }) => {
  const state = await photos(page);
  await page.addInitScript(({ staff, luna, milo }) => {
    localStorage.setItem(
      `lrv-patient-photo-v1:${staff}:${luna}`,
      JSON.stringify({
        id: crypto.randomUUID(),
        actionId: crypto.randomUUID(),
        petId: milo,
        actorId: staff,
        expectedVersion: 0,
        sha256: "a".repeat(64),
        size: 100,
        mime: "image/png",
        kind: "upload",
      }),
    );
  }, { staff, luna, milo });
  await page.goto(`/hub/patient/${luna}`);
  await openPhoto(page);
  await expect(page.getByRole("button", { name: "Retry photo save" }))
    .toHaveCount(0);
  expect(state.chosen).toBe(0);
  expect(state.uploads).toBe(0);
});
test("unconfirmed photo action participates in the patient navigation guard", async ({ page }) => {
  await photos(page, "verify");
  await page.goto(`/hub/patient/${luna}`);
  await openPhoto(page);
  await uploadPixel(page);
  await expect(page.getByRole("button", { name: "Retry photo save" }))
    .toBeEnabled();
  await page.keyboard.press("Escape");
  await page.getByRole("region", { name: "Patient summary" }).getByRole(
    "link",
    { name: "Ada Lovelace", exact: true },
  ).click();
  await expect(
    page.getByRole("heading", { name: "Leave with unsaved changes?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page).toHaveURL(new RegExp(`/hub/patient/${luna}`));
});
test("failed signed-image loading falls back and explicitly retries private access",async({page})=>{
  await photos(page);let unavailable=true;
  await page.route("**/storage/v1/object/sign/patient-documents/**",route=>{
    if(route.request().method()==="GET"&&unavailable)return route.fulfill({status:503,body:"Unavailable"});
    return route.fallback();
  });
  await page.goto(`/hub/patient/${luna}`);await openPhoto(page);await uploadPixel(page);
  await expect(page.getByText("Photo could not be loaded. The patient chart is still available.")).toBeVisible();
  await expect(page.getByRole("img",{name:"Luna",exact:true})).toHaveCount(0);
  unavailable=false;await page.getByRole("button",{name:"Retry photo",exact:true}).click();
  await expect(page.getByRole("img",{name:"Luna",exact:true}).first()).toBeVisible();
});

test("visit review keeps a deferred procedure separate from estimate acceptance and payment", async ({page}) => {
  await fixture(page);
  const encounter = "66666666-6666-4666-8666-666666666663";
  const appointment = "66666666-6666-4666-8666-666666666664";
  const procedure = "66666666-6666-4666-8666-666666666665";
  const name = "Complete Blood Count (CBC)";
  const api = "http://127.0.0.1:54321/rest/v1";
  const visitAt = "2026-12-11T17:00:00Z";
  const visit = procedureVisit({actor: staff, pet: luna, client, appointment, encounter, procedure, name,
    item: { consent: "needed", estimate: "accepted", invoice: "issued", outstanding_cents: "9550",
      estimate_text: "delivered", payment_text: "accepted" },
  });
  const note = "Deferred pending discussion with the owner.";
  let writes = 0;
  await page.route(`${api}/clinical_encounters?*`, (route) => route.fulfill({ json: [{
    id: encounter, pet_id: luna, visit_at: visitAt, visit_type: "clinic", location: "Clinic",
    subjective: "", objective: "", assessment: "", plan: "", status: "draft", version: 1,
    created_by: staff, updated_by: staff, signed_by: null, signed_at: null, created_at: visitAt, updated_at: visitAt,
  }] }));
  await page.route(`${api}/rpc/read_encounter_appointment_plan`, route => route.fulfill({ json: {
    actor_id: staff, pet_id: luna, encounter_id: encounter, appointment_id: appointment,
    appointment_version: 1, actionable: true, planned_procedures: [{ id: procedure, name, version: 1 }],
  }}));
  await page.route(`${api}/rpc/read_procedure_authorizations`, (route) => route.fulfill({ json: {
    actor_id: staff, pet_id: luna, client_id: client, appointment_id: appointment, patient_name: "Luna", owner_name: "Synthetic Owner",
    has_primary: true, can_issue: false, planned: [], history: [],
  }}));
  await page.route(`${api}/rpc/read_procedure_visit`, (route) => {
    expect(route.request().postDataJSON()).toEqual({
      p_actor_id: staff, p_pet_id: luna, p_client_id: client, p_appointment_id: appointment, p_encounter_id: encounter,
    });
    return route.fulfill({ json: visit });
  });
  await page.route(`${api}/rpc/record_procedure_visit_outcome`, (route) => {
    const request = route.request().postDataJSON();
    expect(request).toEqual({
      p_id: expect.stringMatching(/^[0-9a-f-]{36}$/), p_actor_id: staff, p_pet_id: luna, p_client_id: client,
      p_appointment_id: appointment, p_appointment_version: 1, p_encounter_id: encounter, p_encounter_version: 1,
      p_procedure_id: procedure, p_procedure_version: 1, p_confirm: true,
      p_previous_id: null, p_authorization_id: null, p_source_id: null, p_source_type: "chart", p_outcome: "deferred", p_note: note,
    });
    writes++;
    visit.procedures[0].history = [{
      id: request.p_id, outcome: "deferred", current: true, operator: "Synthetic Staff", recorded_at: visitAt, note,
      source_type: "chart", source_id: null, authorization_id: null,
    }];
    return route.fulfill({json: request.p_id});
  });
  await page.goto(`/hub/patient/${luna}?tab=medical&section=soap`);
  const clinical = page.getByRole("region", { name: "Clinical records" });
  await clinical.getByRole("button", {name: /Dec 11, 2026.*clinic.*draft/}).click();
  await clinical.getByText("Visit review, consent and follow-up", {exact: true}).click();
  await expect(clinical.getByText("Form required", {exact: true})).toBeVisible();
  await expect(clinical.getByText("Accepted · Text delivered")).toBeVisible();
  await expect(clinical.getByText(`$95.50 outstanding · Text ${deliveryLabel("accepted").toLowerCase()}`)).toBeVisible();
  await clinical.getByRole("button", {name: "Record outcome"}).click();
  const dialog = page.getByRole("dialog", {name});
  await expect(dialog.getByRole("option", {name: "Performed"})).toHaveJSProperty("disabled", true);
  await dialog.getByRole("combobox", {name: "Outcome"}).selectOption("deferred");
  await dialog.getByLabel("Review note").fill(note);
  const save = dialog.getByRole("button", {name: "Save outcome"});
  await expect(save).toBeDisabled();
  await dialog.getByLabel("I verified the patient").check();
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(clinical.getByRole("button", {name: "Correct outcome"})).toBeVisible();
  await clinical.getByText("Outcome history (1)").click();
  await expect(clinical.getByText(note)).toBeVisible();
  await expect(clinical.getByText("Form required", {exact:true})).toBeVisible();
  const followup = clinical.getByRole("navigation", {name: "Follow-up actions"});
  await expect(followup.getByRole("link", {name: "Record releases"})).toHaveAttribute("href",
    `/hub/patient/${luna}?tab=documents&section=releases&visit_encounter=${encounter}&visit_appointment=${appointment}`);
  await followup.getByRole("link", {name: "Attach instructions"}).click();
  await expect(page.getByLabel("Related encounter")).toHaveValue("");
  await page.getByRole("button", {name: "Use this encounter"}).click();
  await expect(page.getByLabel("Related encounter")).toHaveValue(encounter);
  await expect(page.getByLabel("Document visibility")).toHaveValue("internal");
  await expect(page.getByText(/Files, signed external prescriptions and the encounter from this visit/)).toBeVisible();
  expect(writes).toEqual(1);
  await page.route(`${api}/rpc/read_procedure_visit`, route => route.fulfill({json: {...visit, client_id: staff}}));
  await page.reload();
  await expect(page.getByText(/The visit could not be matched to this patient/)).toBeVisible();
  await expect(page.getByRole("button", {name: "Use this encounter"})).toHaveCount(0);
  await expect(page.getByText(/We couldn’t verify the visit/)).toBeVisible();
});

const api360 = "http://127.0.0.1:54321/rest/v1";
interface NoteRow { id: string; pet_id: string; visit_at: string; visit_type: string; location: string; subjective: string; objective: string; assessment: string; plan: string; status: string; version: number; created_by: string; updated_by: string; signed_by: string | null; signed_at: string | null; created_at: string; updated_at: string }
function noteRow(extra: Partial<NoteRow> = {}): NoteRow {
  const at = `${shift(today, -2)}T18:00:00Z`;
  return { id: "55555555-5555-4555-8555-000000000003", pet_id: luna, visit_at: at, visit_type: "clinic", location: "Clinic", subjective: "Saved history", objective: "", assessment: "", plan: "", status: "draft", version: 1, created_by: staff, updated_by: staff, signed_by: null, signed_at: null, created_at: at, updated_at: at, ...extra };
}
async function notes(page: Page, rows: NoteRow[]) {
  await fixture(page);
  await page.route(`${api360}/clinical_encounters?*`, (route) => route.fulfill({ json: rows }));
  await page.route(`${api360}/rpc/read_encounter_appointment_plan`, (route) => route.fulfill({ json: null }));
  await page.route(`${api360}/rpc/save_new_clinical_encounter`, (route) => {
    const body = route.request().postDataJSON();
    const row = noteRow({ id: "55555555-5555-4555-8555-000000000009", visit_at: body.p_visit_at, subjective: body.p_subjective });
    rows.unshift(row);
    return route.fulfill({ json: row });
  });
}

for (const width of [390, 1280]) {
  test(`New visit note opens a blank note ready to type and stays put after saving (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await notes(page, []);
    await page.goto(`/hub/patient/${luna}`);
    await page.getByRole("navigation", { name: "Quick actions" }).getByRole("link", { name: "New visit note" }).click({ timeout: 30_000 });
    const text = page.getByLabel("Subjective", { exact: true });
    await expect(text).toBeFocused();
    await expect(text).toBeInViewport();
    await page.waitForTimeout(1_800); // longer than the section alignment window
    await expect(text).toBeFocused();
    await page.keyboard.type("Limping since Tuesday");
    await page.screenshot({ path: test.info().outputPath(`new-note-${width}.png`) });
    const save = page.getByRole("button", { name: "Save draft", exact: true });
    await save.scrollIntoViewIfNeeded();
    const before = (await text.boundingBox())!.y;
    await save.click();
    await expect(page.getByRole("status").filter({ hasText: "Draft saved" })).toBeInViewport();
    await page.waitForTimeout(500);
    expect(Math.abs((await text.boundingBox())!.y - before)).toBeLessThan(60);
    await expect(text).toHaveValue("Limping since Tuesday");
    const helpers = page.getByRole("button", { name: /Dictation and note helpers/ });
    await expect(helpers).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#note-helpers")).toBeHidden();
    await expect(page.locator("#note-helpers").locator("> *")).not.toHaveCount(0);
    await helpers.click();
    await expect(page.locator("#note-helpers")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`saved-note-${width}.png`) });
  });
}

test("New visit note offers today's saved draft before starting another", async ({ page }) => {
  await notes(page, [noteRow({ visit_at: new Date().toISOString(), subjective: "Started this morning" })]);
  await page.goto(`/hub/patient/${luna}`);
  await page.getByRole("link", { name: "New visit note" }).click({ timeout: 30_000 });
  const offer = page.getByRole("group", { name: "Today's draft" });
  await expect(offer).toBeInViewport();
  await expect(page.getByLabel("Subjective", { exact: true })).toHaveCount(0);
  await offer.getByRole("button", { name: "Continue today's draft" }).click();
  await expect(page.getByLabel("Subjective", { exact: true })).toHaveValue("Started this morning");
  await expect(page.getByLabel("Subjective", { exact: true })).toBeFocused();
  await expect(offer).toHaveCount(0);
});

test("a timeline visit opens that note, and never replaces unsaved text", async ({ page }) => {
  await notes(page, [noteRow()]);
  await page.goto(`/hub/patient/${luna}`);
  await page.getByRole("link", { name: /Visit note \(SOAP\).*Draft/ }).click({ timeout: 30_000 });
  const text = page.getByLabel("Subjective", { exact: true });
  await expect(text).toHaveValue("Saved history");
  await expect(page.getByRole("heading", { name: "Draft visit note" })).toBeInViewport();
  await text.fill("Not saved yet");
  await page.getByRole("link", { name: "New visit note" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "unfinished work" })).toBeInViewport();
  await expect(text).toHaveValue("Not saved yet");
});

test("a timeline lab result opens that lab order", async ({ page }) => {
  await fixture(page);
  const id = "55555555-5555-4555-8555-00000000000a";
  const row = { id, pet_id: luna, test_name: "Senior panel", status: "resulted", due_date: null, result_date: today, collected_date: null, accession: "", notes: "", template_id: null, template_version: null, interval_days: null, interval_anchor: null, override_reason: "", result_document_id: null, reminders_enabled: false, version: 1, created_at: `${today}T12:00:00Z` };
  await page.route(`${api360}/patient_lab_orders?*`, (route) => route.fulfill({ json: [row] }));
  await page.route(`${api360}/rpc/list_patient_timeline`, (route) => route.fulfill({ json: { version: 1, entries: [timelineEntry("lab", id, `${today}T12:00:00Z`, { title: "Senior panel", status: "resulted", ref: { lab: "order" } })], has_more: false, next_cursor: null } }));
  await page.goto(`/hub/patient/${luna}`);
  await page.getByRole("link", { name: /Senior panel/ }).click({ timeout: 30_000 });
  await expect(page.getByLabel("Test name")).toHaveValue("Senior panel");
  await expect(page.getByRole("group", { name: /Edit saved lab work/ })).toBeInViewport();
});

test("Add allergy saves a red alert that shows in the header at once", async ({ page }) => {
  await fixture(page);
  const alerts = [...patientRead.high_priority_problems];
  await page.route(`${api360}/rpc/read_patient_360`, (route) => route.fulfill({ json: { ...patientRead, high_priority_problems: alerts } }));
  await page.route(`${api360}/rpc/save_patient_problem`, (route) => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ p_title: "Allergy: Cephalexin", p_importance: "high", p_status: "active" });
    alerts.push({ id: "prob-2", pet_id: luna, pet_name: "Luna", title: body.p_title });
    return route.fulfill({ json: { id: "prob-2", pet_id: luna, title: body.p_title, notes: "", onset_date: null, status: "active", importance: "high", version: 1 } });
  });
  await page.goto(`/hub/patient/${luna}?tab=medical`);
  await page.getByRole("navigation", { name: "Jump to" }).getByRole("link", { name: "Problems and allergies" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Add allergy", exact: true }).click();
  const title = page.getByLabel("Problem or diagnosis", { exact: true });
  await expect(title).toBeFocused();
  await expect(page.getByRole("button", { name: "Save problem" })).toBeDisabled();
  await page.keyboard.type("Cephalexin");
  await page.getByRole("button", { name: "Save problem" }).click();
  await expect(page.getByRole("list", { name: "Alerts" })).toContainText("Allergy: Cephalexin");
});

test("household cards fit a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.goto(`/hub/client/${client}`);
  await expect(page.getByRole("region", { name: "Household timeline" })).toBeVisible({ timeout: 30_000 });
  for (const name of ["Household details", "Household timeline"]) {
    const box = (await page.getByRole("region", { name }).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  const add = (await page.getByRole("region", { name: "Household details" }).getByRole("button", { name: "Add patient" }).boundingBox())!;
  expect(add.x + add.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath("household-390.png"), fullPage: true });
});
