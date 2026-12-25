import { expect, test, type Page } from "@playwright/test";
import { builtInClinicDetails, type ClinicDetails } from "../src/shared/clinic-details";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const coworker = "22222222-2222-4222-8222-222222222222";
const at = "2026-12-24T16:00:00+00:00";
const uuid = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
type Body = Record<string, unknown>;

interface Options {
  role?: string;
  /** False is the database before the Clinic settings migration. */
  installed?: boolean;
  canPrice?: boolean;
  stopped?: boolean;
  /** Named records signers, as staff other than administrators see them. */
  signers?: string[];
}

/** Synthetic people only. Nothing leaves this browser. */
async function fixture(page: Page, { role = "ADMIN", installed = true, canPrice = false, stopped = false, signers = ["Synthetic Blair"] }: Options = {}) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: at };
  const claims = Buffer.from(JSON.stringify({ sub: actor, exp, role: "authenticated", aud: "authenticated" })).toString("base64url");
  const session = { access_token: `eyJhbGciOiJIUzI1NiJ9.${claims}.synthetic`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const people = [
    { id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role, is_active: true, phone: null },
    { id: coworker, first_name: "Synthetic", last_name: "Blair", full_name: "Synthetic Blair", role: "DVM", is_active: true, phone: null },
  ];
  const version = (n: number, definition: ClinicDetails, reason: string, who = "Synthetic Avery") => ({ id: uuid(n), version: n, definition, actor_id: actor, actor_name: who, reason, created_at: at });
  const state = {
    calls: [] as { name: string; body: Body }[], people, version, loseReply: false, conflict: null as ReturnType<typeof version> | null,
    history: [version(1, builtInClinicDetails, "Starting details")],
    price: { granted: false, version: 0, reason: null as string | null },
    template: { id: uuid(50), name: "Vaccine email", channel: "email", days_before: 7, body: "{{patient_name}}: {{care_name}} is due {{due_date}}.", active: true, version: 3, updated_by: coworker, review_note: "Reviewed" },
    policies: ["vaccine", "appointment"].map((source_kind, i) => ({ id: uuid(60 + i), source_kind, channel: "EMAIL", message_template_id: uuid(50), message_template_version: 3, subject: `${source_kind} subject`, enabled: true, version: 2, approved_by: coworker, approved_at: at })),
    blairActive: !stopped,
    signoffs: [] as Body[], loseSignoff: false, signer: [] as Body[],
  };
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === app ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const url = new URL(route.request().url()), path = url.pathname, name = path.split("/").pop()!;
    if (name === "token") return route.fulfill({ json: session });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (name === "profiles") {
      const id = url.searchParams.get("id") ?? "";
      const rows = people.filter((p) => !id || id.includes(p.id));
      return route.fulfill({ json: url.searchParams.has("is_active") ? rows.filter((p) => p.is_active && (p.id !== coworker || state.blairActive)) : rows });
    }
    if (name === "user_roles") return route.fulfill({ json: [{ role }] });
    if (name === "reminder_automation_policies") return route.fulfill({ json: state.policies });
    if (name === "care_message_templates") return route.fulfill({ json: [state.template] });
    if (route.request().method() === "HEAD") return route.fulfill({ status: 200, body: "" });
    const body = (route.request().method() === "POST" ? route.request().postDataJSON() : {}) as Body;
    const settingsCalls = ["public_clinic_details", "read_clinic_details", "save_clinic_details", "read_price_permissions", "save_price_permission", "read_staff_departure", "read_reminder_delivery_status", "read_record_release_signoff"];
    if (!installed && settingsCalls.includes(name)) return route.fulfill({ status: 404, json: { code: "PGRST202", message: "Could not find the function" } });
    const current = state.history[0];
    if (name === "public_clinic_details") return route.fulfill({ json: { version: current.version, ...current.definition } });
    if (name === "read_clinic_details") return route.fulfill({ json: { current, history: state.history } });
    if (name === "read_price_permissions") return route.fulfill({ json: {
      can_change_prices: role === "ADMIN" || canPrice,
      staff: role !== "ADMIN" ? null : people.map((p) => ({ id: p.id, name: p.full_name, active: p.is_active, admin: p.id === actor,
        ...(p.id === coworker ? state.price : { granted: false, version: 0, reason: null }), changed_at: state.price.version ? at : null, changed_by: state.price.version ? "Synthetic Avery" : null })),
    } });
    if (name === "read_record_release_signoff") {
      const last = state.signoffs[0], signed = state.signoffs.find((item) => item.action === "signed");
      return route.fulfill({ json: {
        form_version: 14, state: last ? last.action : "never", signed_by: signed?.actor_name ?? null, signed_at: signed ? at : null,
        signed_form_version: signed ? 14 : null, note: signed?.note ?? null, version: state.signoffs.length,
        can_sign: role === "DVM", can_withdraw: role === "DVM" || role === "ADMIN", history: state.signoffs,
        signers: role === "ADMIN" ? (state.signer[0]?.named ? ["Synthetic Blair"] : []) : signers, signer_current: signed ? state.signer[0]?.named !== false : null,
        staff: role !== "ADMIN" ? null : [{ id: coworker, name: "Synthetic Blair", active: true, veterinarian: true, named: state.signer[0]?.named ?? false,
          version: state.signer.length, history: state.signer }],
      } });
    }
    if (name === "save_record_release_signer") {
      state.calls.push({ name, body });
      state.signer = [{ id: body.p_id, named: body.p_named, reason: body.p_reason, changed_at: at, changed_by: "Synthetic Avery" }, ...state.signer];
      return route.fulfill({ json: { id: body.p_id, staff_id: body.p_staff_id, version: state.signer.length, named: body.p_named, reason: body.p_reason, changed_at: at } });
    }
    if (name === "save_record_release_signoff") {
      state.calls.push({ name, body });
      if (state.signoffs[0]?.id !== body.p_id) state.signoffs = [{ id: body.p_id, version: state.signoffs.length + 1, action: body.p_action,
        form_version: body.p_form_version, note: body.p_note, actor_id: actor, actor_name: "Synthetic Avery", created_at: at }, ...state.signoffs];
      if (state.loseSignoff) { state.loseSignoff = false; return route.abort("failed"); }
      return route.fulfill({ json: state.signoffs[0] });
    }
    if (name === "read_reminder_delivery_status") return route.fulfill({ json: state.policies.map((p) => ({
      policy_id: p.id, source_kind: p.source_kind, channel: p.channel, approved_by: p.approved_by,
      approved_by_name: p.approved_by === actor ? "Synthetic Avery" : "Synthetic Blair",
      status: p.approved_by === coworker && !state.blairActive ? "stopped_approver_inactive"
        : p.message_template_version !== state.template.version ? "stopped_wording_changed" : "on",
    })) });
    if (name === "read_staff_departure") return route.fulfill({ json: {
      staff: { id: coworker, name: "Synthetic Blair", active: true },
      reminder_approvals: state.policies.map((p) => ({ policy_id: p.id, source_kind: p.source_kind, channel: p.channel })), reminder_wording: [],
      visits_assigned: { count: 2, next: [{ id: uuid(70), scheduled_at: "2026-12-29T16:00:00+00:00", visit_type: "clinic" }] },
      visits_last_saved: 1, care_reminders: 0, invoice_reminders: 0, queued_messages: 0,
      secure_links: { documents: 1, payments: 0, estimates: 2, forms: 1 }, active_seals: 1, price_permission: false,
    } });
    if (["save_clinic_details", "save_price_permission", "admin_set_staff_active", "save_care_message_template", "save_reminder_automation_policy", "create_inventory_product"].includes(name)) {
      state.calls.push({ name, body });
      if (name === "save_clinic_details") {
        if (state.conflict) {
          state.history = [state.conflict, ...state.history];
          state.conflict = null;
          return route.fulfill({ status: 409, json: { code: "PT409", message: "Clinic details changed." } });
        }
        if (state.history[0].id !== body.p_id) state.history = [{ ...version(state.history[0].version + 1, body.p_definition as ClinicDetails, String(body.p_reason)), id: String(body.p_id) }, ...state.history];
        if (state.loseReply) { state.loseReply = false; return route.abort("failed"); }
        return route.fulfill({ json: state.history[0] });
      }
      if (name === "save_price_permission") {
        state.price = { granted: Boolean(body.p_granted), version: state.price.version + 1, reason: String(body.p_reason) };
        return route.fulfill({ json: { id: body.p_id, staff_id: body.p_staff_id, ...state.price, changed_at: at } });
      }
      if (name === "admin_set_staff_active") { people[1].is_active = Boolean(body._is_active); state.blairActive = people[1].is_active; return route.fulfill({ json: { success: true } }); }
      if (name === "save_care_message_template") {
        state.template = { ...state.template, version: state.template.version + 1, updated_by: actor };
        return route.fulfill({ json: state.template });
      }
      if (name === "save_reminder_automation_policy") {
        const policy = state.policies.find((p) => p.id === body.p_id)!;
        expect(body.p_expected_version).toBe(policy.version);
        expect(body.p_message_template_version).toBe(state.template.version);
        Object.assign(policy, { version: policy.version + 1, approved_by: actor, message_template_version: state.template.version });
        return route.fulfill({ json: policy });
      }
      return route.fulfill({ json: { id: body.p_id, version: 1 } });
    }
    if (name === "list_recurring_care_due" || name === "list_recurring_care_templates") return route.fulfill({ json: { rows: [], next: null } });
    return route.fulfill({ json: [] });
  });
  return state;
}
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true, animations: "disabled" });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
const save = (page: Page) => page.getByRole("button", { name: "Save clinic details" });

for (const width of [390, 1280]) {
  test(`an administrator changes a clinic detail once at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto("/hub/clinic-settings");
    await expect(page.getByLabel("Clinic name")).toHaveValue(builtInClinicDetails.name, { timeout: 30_000 });
    await expect(page.getByText("Search listings update at the next website release.")).toBeVisible();
    await expect(save(page)).toHaveCount(0);
    await shot(page, `clinic-settings-${width}`);
    await page.getByLabel("Phone").fill("3035550100");
    await page.getByLabel("Phone").blur();
    await expect(page.getByLabel("Phone")).toHaveValue("(303) 555-0100");
    await save(page).click();
    await expect(page.getByText("Say why you are changing this")).toBeVisible();
    expect(state.calls).toHaveLength(0);
    await page.getByLabel("Why are you changing this?").fill("New phone line");
    await shot(page, `clinic-settings-editing-${width}`);
    // A lost reply is tried again with the same id.
    state.loseReply = true;
    await save(page).click();
    await expect(page.getByRole("alert").filter({ hasText: "it will not be saved twice" })).toBeVisible();
    await save(page).click();
    await expect(page.getByText("Phone: (303) 555-0100")).toBeVisible();
    await expect(save(page)).toHaveCount(0);
    expect(state.calls.map((call) => call.body.p_id)).toEqual([state.calls[0].body.p_id, state.calls[0].body.p_id]);
    expect(state.calls[0].body).toMatchObject({ p_actor_id: actor, p_expected_version: 1, p_reason: "New phone line" });
    await fits(page);
  });

  test(`turning off an approver lists what stops, then asks for each approval at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto("/hub/admin/staff");
    await page.getByRole("button", { name: "Turn off access for Synthetic Blair" }).click({ timeout: 30_000 });
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("Vaccines by email, Clinic appointments by email");
    await expect(confirm).toContainText("Links they sent to clients stop opening");
    await shot(page, `turn-off-checklist-${width}`);
    await confirm.getByRole("button", { name: "Turn off access" }).click();

    const review = page.getByRole("dialog");
    await expect(review).toContainText("Vaccines by email");
    await expect(review).toContainText("vaccine subject");
    const approve = review.getByRole("button", { name: "Approve this reminder" });
    await expect(approve).toBeDisabled();
    await shot(page, `approve-reminder-${width}`);
    await review.getByRole("checkbox").check();
    await approve.click();
    // The next one starts unticked: one approval never covers two reminders.
    await expect(review).toContainText("Clinic appointments by email");
    await expect(review.getByRole("checkbox")).not.toBeChecked();
    await expect(approve).toBeDisabled();
    await review.getByRole("button", { name: "Leave for later" }).click();
    await expect(review).toContainText("1 approved, 1 left for later");
    await review.getByRole("button", { name: "Close" }).first().click();
    await expect(page.getByRole("heading", { name: "Automatic reminders that stopped" })).toBeVisible();
    expect(state.calls.map((call) => call.name)).toEqual(["admin_set_staff_active", "save_care_message_template", "save_reminder_automation_policy"]);
    expect(state.calls[1].body.p_body).toBe(state.template.body);
    await shot(page, `reminders-stopped-${width}`);
    await fits(page);
  });

  test(`an administrator approves someone for prices at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto("/hub/admin/staff");
    await page.getByRole("button", { name: "Approve price changes for Synthetic Blair" }).click({ timeout: 30_000 });
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Reason").fill("Manages the catalog");
    await shot(page, `price-approve-${width}`);
    await dialog.getByRole("button", { name: "Approve price changes" }).click();
    await expect(page.getByText("Can change prices. Approved by Synthetic Avery")).toBeVisible();
    await shot(page, `price-list-${width}`);
    expect(state.calls[0].body).toMatchObject({ p_staff_id: coworker, p_expected_version: 0, p_granted: true, p_reason: "Manages the catalog" });
    await fits(page);
  });

  test(`staff read clinic settings but cannot change them at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page, { role: "STAFF" });
    await page.goto("/hub/clinic-settings");
    await expect(page.getByText("Only administrators can change these.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("textbox", { name: "Clinic name" })).toHaveCount(0);
    await expect(page.getByText("Ask one of these people to sign it here: Synthetic Blair.")).toBeVisible();
    await expect(page.locator("#records-release").getByRole("button", { name: /sign/i })).toHaveCount(0);
    await shot(page, `clinic-settings-read-only-${width}`);
    await fits(page);
  });

  test(`a veterinarian signs off records release and withdraws it at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page, { role: "DVM" });
    await page.goto("/hub/clinic-settings#records-release");
    const section = page.locator("#records-release");
    await expect(section.getByText("Not signed off yet")).toBeInViewport({ timeout: 30_000 });
    await expect(section.getByText("Clinical acceptance of the release form and workflow, version 14")).toBeVisible();
    await shot(page, `records-signoff-never-${width}`);
    await section.getByRole("button", { name: "Review and sign off" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Sign off" })).toBeDisabled();
    await dialog.getByLabel("What did you review, and where is that kept?").fill("Synthetic sample packages, review binder");
    await page.screenshot({ path: test.info().outputPath(`records-signoff-dialog-${width}.png`), animations: "disabled" });
    // A lost reply is tried again with the same id.
    state.loseSignoff = true;
    await dialog.getByRole("button", { name: "Sign off" }).click();
    await expect(dialog.getByRole("alert")).toContainText("it will not be saved twice");
    await dialog.getByRole("button", { name: "Sign off" }).click();
    await expect(section.getByText("Signed off", { exact: true })).toBeVisible();
    await expect(section.getByText(/Signed by Synthetic Avery .* form version 14/)).toBeVisible();
    expect(state.calls.map((call) => call.body.p_id)).toEqual([state.calls[0].body.p_id, state.calls[0].body.p_id]);
    expect(state.calls[0].body).toMatchObject({ p_actor_id: actor, p_expected_version: 0, p_action: "signed", p_form_version: 14 });
    await section.getByRole("button", { name: "Withdraw sign-off" }).click();
    await dialog.getByLabel("Reason").fill("Synthetic concern");
    await dialog.getByRole("button", { name: "Withdraw sign-off" }).click();
    await expect(section.getByText("Withdrawn", { exact: true })).toBeVisible();
    expect(state.calls[2].body).toMatchObject({ p_expected_version: 1, p_action: "withdrawn", p_note: "Synthetic concern" });
    await section.getByText("Sign-off history").click();
    await expect(section.getByRole("listitem")).toHaveCount(2);
    await shot(page, `records-signoff-withdrawn-${width}`);
    await fits(page);
  });

  test(`a stopped reminder says so where reminders are set up at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page, { stopped: true });
    await page.goto("/hub/tools/care-reminders");
    await expect(page.getByRole("button", { name: "Review and approve" })).toBeVisible({ timeout: 30_000 });
    await page.getByText("Reminder setup").click();
    await expect(page.locator("details p").filter({ hasText: "Stopped: approver no longer active" })).toHaveCount(2);
    await shot(page, `reminder-setup-stopped-${width}`);
    await fits(page);
  });
}

for (const width of [390, 1280]) {
  test(`an administrator names and removes who signs off records at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto("/hub/clinic-settings#records-release");
    const section = page.locator("#records-release"), dialog = page.getByRole("dialog");
    await expect(section.getByText("Nobody is named. Name Dr. Edler so the sign-off can be given.")).toBeVisible({ timeout: 30_000 });
    await expect(section.getByRole("button", { name: "Review and sign off" })).toHaveCount(0);
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`records-signers-none-${width}.png`), animations: "disabled" });
    await section.getByRole("button", { name: "Name Synthetic Blair to sign records release" }).click();
    await dialog.getByLabel("Reason").fill("Synthetic veterinarian");
    await dialog.getByRole("button", { name: "Name as signer" }).click();
    await expect(section.getByText("Can sign. Named by Synthetic Avery")).toBeVisible();
    await expect(section.getByText("Ask one of these people to sign it here: Synthetic Blair.")).toBeVisible();
    // Signed by the named veterinarian, who is then removed.
    state.signoffs = [{ id: uuid(80), version: 1, action: "signed", form_version: 14, note: "Synthetic review", actor_id: coworker, actor_name: "Synthetic Blair", created_at: at }];
    await section.getByRole("button", { name: "Remove Synthetic Blair from records signers" }).click();
    await expect(dialog.getByText("still counts until it is withdrawn")).toBeVisible();
    await dialog.getByLabel("Reason").fill("Synthetic departure");
    await dialog.getByRole("button", { name: "Remove" }).click();
    await expect(section.getByText("Synthetic Blair can no longer sign, but this sign-off still counts.")).toBeVisible();
    await section.getByText("Who was named, and when").click();
    await expect(section.getByRole("list").getByText("Synthetic departure")).toBeVisible();
    expect(state.calls.map((call) => call.body)).toMatchObject([
      { p_actor_id: actor, p_staff_id: coworker, p_expected_version: 0, p_named: true, p_reason: "Synthetic veterinarian" },
      { p_expected_version: 1, p_named: false, p_reason: "Synthetic departure" },
    ]);
    await page.screenshot({ path: test.info().outputPath(`records-signers-removed-${width}.png`), animations: "disabled" });
    await fits(page);
  });
}

test("with nobody named, staff are told to ask an administrator", async ({ page }) => {
  await fixture(page, { role: "STAFF", signers: [] });
  await page.goto("/hub/clinic-settings");
  await expect(page.getByText("Nobody can sign this yet. Ask an administrator to name Dr. Edler here.")).toBeVisible({ timeout: 30_000 });
});

test("a change made by someone else keeps mine until I choose", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/hub/clinic-settings");
  await page.getByLabel("Email").fill("mine@example.test", { timeout: 30_000 });
  await page.getByLabel("Why are you changing this?").fill("New mailbox");
  state.conflict = state.version(2, { ...builtInClinicDetails, phone: "(303) 555-0199" }, "New phone", "Synthetic Casey");
  await save(page).click();
  const alert = page.getByRole("alert").filter({ hasText: "Synthetic Casey saved a change" });
  await expect(alert).toContainText("Phone is now: (303) 555-0199");
  await expect(page.getByLabel("Email")).toHaveValue("mine@example.test");
  await shot(page, "conflict");
  await alert.getByRole("button", { name: "Add my changes to theirs" }).click();
  await expect(page.getByLabel("Phone")).toHaveValue("(303) 555-0199");
  await expect(page.getByLabel("Email")).toHaveValue("mine@example.test");
  await save(page).click();
  await expect(save(page)).toHaveCount(0);
  expect(state.calls[1].body).toMatchObject({ p_expected_version: 2, p_definition: { phone: "(303) 555-0199", email: "mine@example.test" } });
  expect(state.calls[1].body.p_id).not.toBe(state.calls[0].body.p_id);
});

for (const canPrice of [false, true]) {
  test(`staff ${canPrice ? "with" : "without"} permission see the price field ${canPrice ? "open" : "locked"}`, async ({ page }) => {
    const state = await fixture(page, { role: "STAFF", canPrice });
    await page.goto("/hub/inventory");
    await page.getByRole("button", { name: /add product|new product|create product/i }).first().click({ timeout: 30_000 });
    const price = page.locator('input[name="price"]').first();
    if (canPrice) {
      await expect(price).toBeEditable();
      await expect(price).toHaveValue("");
      return;
    }
    await expect(price).toHaveAttribute("readonly", "");
    await expect(page.getByText("Only an administrator, or someone they approve, can change prices")).toBeVisible();
    await expect(page.locator('select[name="kind"]').first().locator("option")).toHaveText(["medication", "vaccine"]);
    await shot(page, "price-locked");
    await page.locator('input[name="name"]').first().fill("Synthetic tablet");
    await page.locator('input[name="unit"]').first().fill("tablet");
    await page.getByRole("button", { name: "Create product" }).last().click();
    await expect.poll(() => state.calls.length).toBe(1);
    expect(state.calls[0].body.p_unit_price_cents).toBe(0);
  });
}

test("the public site shows saved details", async ({ page }) => {
  const state = await fixture(page);
  state.history = [state.version(2, { ...builtInClinicDetails, name: "Synthetic Clinic", phone: "(303) 555-0142" }, "Test")];
  await page.goto("/contact");
  await expect(page.getByText("(303) 555-0142").first()).toBeVisible({ timeout: 30_000 });
});

test("before the settings migration every screen works as it did", async ({ page }) => {
  const state = await fixture(page, { installed: false });
  await page.goto("/contact");
  await expect(page.getByText(builtInClinicDetails.phone).first()).toBeVisible({ timeout: 30_000 });
  await page.goto("/hub/clinic-settings");
  await expect(page.getByText("These can be changed here after the next database update.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(builtInClinicDetails.name, { exact: true }).last()).toBeVisible();
  await expect(page.getByText("This can be signed here after the next database update.")).toBeVisible();
  await page.goto("/hub/admin/staff");
  await page.getByRole("button", { name: "Turn off access for Synthetic Blair" }).click({ timeout: 30_000 });
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByRole("status")).toHaveCount(0);
  await expect(page.getByText("Who can change prices")).toHaveCount(0);
  await confirm.getByRole("button", { name: "Turn off access" }).click();
  await expect(page.getByRole("button", { name: "Turn on access for Synthetic Blair" })).toBeVisible();
  expect(state.calls.map((call) => call.name)).toEqual(["admin_set_staff_active"]);
});

test("before the settings migration staff can still set a price", async ({ page }) => {
  await fixture(page, { role: "STAFF", installed: false });
  await page.goto("/hub/inventory");
  await page.getByRole("button", { name: /add product|new product|create product/i }).first().click({ timeout: 30_000 });
  await expect(page.locator('input[name="price"]').first()).toBeEditable();
});
