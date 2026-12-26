import { expect, test, type Page } from "@playwright/test";
import { administratorVeterinarian, roleChoiceLabel, roleLabels } from "../src/hub/lib/roles";
import { ANSWER_TARGET_MINUTES, LONG_SHIFT_HOURS } from "../src/hub/lib/staff-settings";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const coworker = "22222222-2222-4222-8222-222222222222";
const shiftId = "33333333-3333-4333-8333-333333333333";
const hour = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * hour).toISOString();

interface Options {
  role?: string;
  signedIn?: boolean;
  manager?: boolean;
  balances?: { staff_id: string; kind: string; hours: number }[];
  access?: { staff_id: string; time_manager: boolean; pay_manager: boolean }[];
  openSince?: string | null;
  refuse?: string;
  failing?: string[];
  /** The coworker is shown as this role; `both` saves administrator and veterinarian for them. */
  coworkerRole?: string;
  both?: boolean;
  mismatches?: { id: string; saved_roles: string[] }[];
}

/** Synthetic people only. Nothing leaves this browser. */
async function fixture(page: Page, options: Options = {}) {
  const { role = "STAFF", signedIn = true, manager = false } = options;
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: ago(1) };
  const claims = Buffer.from(JSON.stringify({ sub: actor, exp, role: "authenticated", aud: "authenticated" })).toString("base64url");
  const session = { access_token: `eyJhbGciOiJIUzI1NiJ9.${claims}.synthetic`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user };
  if (signedIn) await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const people = [
    { id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role, is_active: true, phone: null },
    { id: coworker, first_name: "Synthetic", last_name: "Blair", full_name: "Synthetic Blair", role: options.coworkerRole ?? "TECH", is_active: true, phone: "+17205550100" },
  ];
  const entry = { id: shiftId, staff_id: actor, clock_in_at: options.openSince ?? ago(30), clock_out_at: options.openSince ? null as string | null : ago(26), note: null, created_at: ago(30) };
  const state = { calls: [] as { name: string; body: Record<string, unknown> }[], people, refuse: options.refuse, reads: [] as Record<string, string>[] };
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === app ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const url = new URL(route.request().url()), path = url.pathname, name = path.split("/").pop()!;
    if (options.failing?.includes(name)) return route.fulfill({ status: 403, json: { message: "Synthetic read unavailable" } });
    if (name === "token") return signedIn ? route.fulfill({ json: session }) : route.fulfill({ status: 400, json: { error_code: "invalid_credentials", msg: "Invalid login credentials" } });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (name === "profiles") {
      const id = url.searchParams.get("id");
      return route.fulfill({ json: id ? people.filter((p) => id === `eq.${p.id}`) : people });
    }
    if (name === "read_staff_role_mismatches") return route.fulfill({ json: options.mismatches ?? [] });
    if (name === "user_roles" && !url.searchParams.has("user_id")) return route.fulfill({ json: people.flatMap((p) => p.id === coworker && options.both
      ? [{ user_id: p.id, role: "ADMIN" }, { user_id: p.id, role: "DVM" }] : [{ user_id: p.id, role: p.role }]) });
    if (name === "user_roles") return route.fulfill({ json: [{ role: people[0].role }] });
    if (name === "time_entries") return route.fulfill({ json: url.searchParams.get("clock_out_at") === "is.null" && entry.clock_out_at ? [] : [entry] });
    if (name === "clock_out") { entry.clock_out_at = new Date().toISOString(); return route.fulfill({ json: null }); }
    if (name === "workforce_read") {
      state.reads.push(route.request().postDataJSON());
      const shift = (id: string, staff_id: string) => ({ id, staff_id, starts_at: ago(50), ends_at: ago(42), note: "", cancelled: false, version: 1 });
      return route.fulfill({ json: {
        can_manage: manager, job_active: false, can_pay: false, can_assign: role === "ADMIN",
        staff: people.map((p) => ({ id: p.id, name: p.full_name })), access: options.access ?? [],
        settings: { singleton: true, version: 1, workweek_start: null, weekly_hours: null, daily_hours: null, auto_close_hours: null, late_grace_minutes: null, payroll_provider: null, updated_at: ago(1) },
        policies: [], balances: options.balances ?? [{ staff_id: actor, kind: "PTO", hours: 16 }], requests: [], off: [],
        shifts: [shift("44444444-4444-4444-8444-444444444441", actor), shift("44444444-4444-4444-8444-444444444442", coworker)],
        holidays: [], periods: [], approvals: [], corrections: [], flags: [], entries: [entry],
      } });
    }
    // The leave and hours reads on these pages. An invalid reply would retry and hold up each save.
    if (name === "workforce_leave_statement") return route.fulfill({ json: {
      staff_id: actor, name: "Synthetic Avery", year: new Date().getFullYear(), this_year: new Date().getFullYear(), today: ago(0).slice(0, 10),
      can_manage: false, staff: [], sick: null, pto: null, accounts: [],
    } });
    if (name === "workforce_hours_read") return route.fulfill({ json: { hours: [], open: [], needs_type: [], breaks: [] } });
    if (name === "workforce_break_read") return route.fulfill({ json: { entry: null, breaks: [], rest_due: 0 } });
    if (["workforce_command", "admin_set_staff_active", "admin_update_staff_role", "admin_set_staff_roles", "invite-staff"].includes(name)) {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" } });
      const body = route.request().postDataJSON();
      state.calls.push({ name, body });
      if (state.refuse) return route.fulfill({ status: 400, headers: { "Access-Control-Allow-Origin": "*" }, json: { message: state.refuse, error: state.refuse } });
      if (name === "admin_set_staff_active") people.find((p) => p.id === body._target_user)!.is_active = body._is_active;
      if (name === "admin_update_staff_role") people.find((p) => p.id === body._target_user)!.role = body._new_role;
      if (name === "admin_set_staff_roles") {
        options.both = body._roles.length === 2;
        if (!options.both) people.find((p) => p.id === body._target_user)!.role = body._roles[0];
      }
      if (name === "admin_update_staff_role") options.mismatches = options.mismatches?.filter((item) => item.id !== body._target_user);
      return route.fulfill({ json: name === "workforce_command" ? { id: body.p_id, action: body.p_action } : { success: true } });
    }
    if (route.request().method() === "HEAD") return route.fulfill({ status: 200, body: "" });
    return route.fulfill({ json: [] });
  });
  return state;
}
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

for (const width of [390, 1280]) {
  test(`a refused leave request says why beside the button at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const state = await fixture(page, { refuse: "Synthetic refusal" });
    await page.goto("/hub/team/time-off");
    await page.getByLabel("Leave type").selectOption("PTO");
    const day = new Date(Date.now() + 72 * hour).toISOString().slice(0, 10);
    await page.getByLabel("First day").fill(day);
    await page.getByLabel("Last day").fill(day);
    await page.getByLabel("Total hours requested").fill("8");
    const send = page.getByRole("button", { name: "Send request" });
    await send.click();
    const alert = page.getByRole("alert").filter({ hasText: "Synthetic refusal" });
    await expect(alert).toBeInViewport();
    expect((await send.boundingBox())!.y - (await alert.boundingBox())!.y).toBeLessThan(80);
    await expect(page.getByLabel("Total hours requested")).toHaveValue("8");
    await shot(page, `leave-refused-${width}`);
    state.refuse = undefined;
    await send.click();
    await expect(page.getByRole("status").filter({ hasText: "Request sent." })).toBeInViewport();
    expect(state.calls[0].body.p_id).toBe(state.calls[1].body.p_id);
  });

  test(`a forgotten clock-out leads to a filled-in correction at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const state = await fixture(page, { openSince: ago(LONG_SHIFT_HOURS + 11) });
    await page.goto("/hub/time");
    await expect(page.getByText(/Still clocked in from .+ Forgot to clock out\?/)).toBeVisible();
    await shot(page, `clock-forgotten-${width}`);
    await page.locator("main, #root").first().getByRole("button", { name: "Clock out", exact: true }).last().click();
    await expect(page).toHaveURL(new RegExp(`tab=time&fix=${shiftId}`));
    await expect(page.getByLabel("Existing entry")).toHaveValue(shiftId);
    await expect(page.getByLabel("Start (Denver)")).not.toHaveValue("");
    await expect(page.getByLabel("End (Denver)")).not.toHaveValue("");
    await page.getByLabel("What needs correcting?").fill("Left at the usual time");
    await shot(page, `correction-${width}`);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByRole("status").filter({ hasText: "An approver will review it" })).toBeInViewport();
    await expect(page.getByLabel("Existing entry")).toHaveValue("");
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0].body).toMatchObject({ p_action: "correction", p_data: { entry_id: shiftId } });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test(`somebody whose saved role is missing is named and fixed with one click at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page, { role: "ADMIN", mismatches: [{ id: coworker, saved_roles: [] }] });
    await page.goto("/hub/admin/staff");
    const notice = page.getByRole("group", { name: "Check the role for Synthetic Blair" });
    await expect(notice).toContainText("Synthetic Blair can't use the hub yet, because no role was saved for them.");
    await expect(page.getByText("No role", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await notice.getByRole("button", { name: "Save as Technician" }).click();
    await expect(notice).toHaveCount(0);
    expect(state.calls).toEqual([{ name: "admin_update_staff_role", body: { _target_user: coworker, _new_role: "TECH" } }]);
  });

  test(`turning off access and administrator changes wait for a yes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const state = await fixture(page, { role: "ADMIN" });
    await page.goto("/hub/admin/staff");
    const off = page.getByRole("button", { name: "Turn off access for Synthetic Blair" });
    await expect(off).toBeVisible();
    await shot(page, `staff-${width}`);
    await off.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Turn off Synthetic Blair's access?");
    await shot(page, `staff-confirm-${width}`);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(state.calls).toHaveLength(0);

    const role = page.getByRole("combobox", { name: "Role for Synthetic Blair" });
    await role.click();
    await page.getByRole("option", { name: roleLabels.ADMIN }).click();
    await expect(dialog).toContainText("Make Synthetic Blair an administrator?");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(role).toHaveText(roleLabels.TECH);
    expect(state.calls).toHaveLength(0);

    await off.click();
    await dialog.getByRole("button", { name: "Turn off access" }).click();
    await expect(page.getByRole("button", { name: "Turn on access for Synthetic Blair" })).toBeVisible();
    expect(state.calls).toEqual([{ name: "admin_set_staff_active", body: { _target_user: coworker, _is_active: false } }]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const width of [390, 1280]) {
  test(`the veterinarian part of an administrator is added and removed on purpose at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page, { role: "ADMIN", coworkerRole: "ADMIN", both: true });
    await page.goto("/hub/admin/staff");
    const role = page.getByRole("combobox", { name: "Role for Synthetic Blair" }), dialog = page.getByRole("alertdialog");
    const choose = async (name: string) => { await role.click(); await page.getByRole("option", { name, exact: true }).click(); };
    await expect(role).toHaveText("Administrator and veterinarian");
    await expect(page.getByRole("group", { name: "Check the role for Synthetic Blair" })).toHaveCount(0);
    expect(await role.locator("span").first().evaluate((node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight + 1)).toBe(true);
    await shot(page, `staff-both-${width}`);

    await choose(roleLabels.TECH);
    await expect(dialog).toContainText("no longer be an administrator or a veterinarian");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await choose(roleLabels.DVM);
    await expect(dialog).toContainText("no longer be an administrator, so they lose clinic settings");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(state.calls).toEqual([]);

    await choose(roleLabels.ADMIN);
    await expect(dialog).toContainText("no longer be a veterinarian, so they can't sign prescriptions or certificates. They stay an administrator.");
    await shot(page, `staff-remove-veterinarian-${width}`);
    await dialog.getByRole("button", { name: "Remove veterinarian" }).click();
    await expect(role).toHaveText(roleLabels.ADMIN);

    await choose(roleChoiceLabel(administratorVeterinarian));
    await expect(dialog).toContainText("They stay an administrator. They will also be able to do what only a veterinarian can");
    await shot(page, `staff-add-veterinarian-${width}`);
    await dialog.getByRole("button", { name: "Add veterinarian" }).click();
    await expect(role).toHaveText("Administrator and veterinarian");
    expect(state.calls).toEqual([
      { name: "admin_set_staff_roles", body: { _target_user: coworker, _roles: ["ADMIN"] } },
      { name: "admin_set_staff_roles", body: { _target_user: coworker, _roles: ["ADMIN", "DVM"] } },
    ]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("both roles stay visible when veterinarian is the role shown, and are not offered to other people", async ({ page }) => {
  const options: Options = { role: "ADMIN", coworkerRole: "DVM", both: true };
  await fixture(page, options);
  await page.goto("/hub/admin/staff");
  const role = page.getByRole("combobox", { name: "Role for Synthetic Blair" });
  await expect(role).toHaveText("Administrator and veterinarian");
  options.both = false;
  await page.reload();
  await expect(role).toHaveText(roleLabels.DVM);
  await role.click();
  await expect(page.getByRole("option", { name: "Administrator and veterinarian" })).toHaveCount(0);
});

test("roles can't be changed while the saved ones could not be loaded", async ({ page }) => {
  const options: Options = { role: "ADMIN" };
  await fixture(page, options);
  await page.route("**/rest/v1/user_roles?select=user_id*", (route) => route.fulfill({ status: 403, json: { message: "Synthetic read unavailable" } }));
  await page.goto("/hub/admin/staff");
  await expect(page.getByRole("alert").filter({ hasText: "Roles can't be changed right now" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("combobox", { name: "Role for Synthetic Blair" })).toBeDisabled();
});

test("a different saved role is shown, and an administrator's access is only changed after a yes", async ({ page }) => {
  const state = await fixture(page, { role: "ADMIN", mismatches: [{ id: coworker, saved_roles: ["ADMIN", "TECH"] }] });
  await page.goto("/hub/admin/staff");
  const notice = page.getByRole("group", { name: "Check the role for Synthetic Blair" });
  await expect(notice).toContainText("the access saved for Synthetic Blair is Administrator and Technician");
  await notice.getByRole("button", { name: "Keep only Technician" }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  expect(state.calls).toEqual([]);
});

test("a failed invitation shows the server's own explanation", async ({ page }) => {
  await fixture(page, { role: "ADMIN", refuse: "Check whether this account already exists." });
  await page.goto("/hub/admin/staff");
  await page.getByLabel("First name").fill("Synthetic");
  await page.getByLabel("Last name").fill("Casey");
  await page.getByLabel("Email").fill("casey@example.test");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Check whether this account already exists." })).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue("casey@example.test");
});

test("staff see their own attendance only, without manager set-up notes", async ({ page }) => {
  await fixture(page);
  await page.goto("/hub/team/time-off?tab=time");
  const missing = page.getByText("No clock-in found for this shift");
  await expect(missing).toHaveCount(1);
  await expect(missing).toContainText("Synthetic Avery");
  await expect(page.getByText(/need setup|Grace rule/)).toHaveCount(0);
});

test("managers still see everyone's attendance", async ({ page }) => {
  await fixture(page, { manager: true });
  await page.goto("/hub/team/time-off?tab=time");
  await expect(page.getByText("No clock-in found for this shift")).toHaveCount(2);
  await expect(page.getByText("Lateness rules need setup.")).toBeVisible();
});

test("picking a shift fills in its times and keeps what was typed", async ({ page }) => {
  await fixture(page);
  await page.goto("/hub/team/time-off?tab=time");
  await page.getByLabel("What needs correcting?").fill("Typed first");
  await page.getByLabel("Existing entry").selectOption(shiftId);
  await expect(page.getByLabel("Start (Denver)")).not.toHaveValue("");
  await expect(page.getByLabel("What needs correcting?")).toHaveValue("Typed first");
});

test("an administrator is told nobody can approve, and chooses the person", async ({ page }) => {
  const state = await fixture(page, { role: "ADMIN" });
  await page.goto("/hub/team/time-off");
  await expect(page.getByText("Nobody can approve time off yet.")).toBeVisible();
  await shot(page, "no-approver");
  await page.getByRole("button", { name: "Choose an approver" }).click();
  await expect(page.getByRole("heading", { name: "Assign approver permissions" })).toBeVisible();
  expect(state.calls).toHaveLength(0);
});

test("the approver note goes away once somebody is assigned", async ({ page }) => {
  await fixture(page, { role: "ADMIN", access: [{ staff_id: coworker, time_manager: true, pay_manager: false }] });
  await page.goto("/hub/team/time-off");
  await expect(page.getByRole("button", { name: "Send request" })).toBeVisible();
  await expect(page.getByText("Nobody can approve time off yet.")).toHaveCount(0);
});

test("staff without a leave balance are not offered a request that will be refused", async ({ page }) => {
  await fixture(page, { balances: [] });
  await page.goto("/hub/team/time-off");
  await expect(page.getByText("Your time off isn't set up yet. Ask your manager.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send request" })).toHaveCount(0);
});

test("clearing or changing dates keeps the page and a half-filled request", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/hub/team/time-off");
  await page.getByLabel("Private note to approvers").fill("Half typed");
  const reads = state.reads.length, start = page.getByLabel("Range start");
  await start.fill("");
  await expect(page.getByText("Choose a first and last day", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Private note to approvers")).toHaveValue("Half typed");
  expect(state.reads).toHaveLength(reads);
  await start.fill(ago(24 * 90).slice(0, 10));
  await expect.poll(() => state.reads.length).toBeGreaterThan(reads);
  await expect(page.getByLabel("Private note to approvers")).toHaveValue("Half typed");
});

for (const role of ["STAFF", "DVM", "ADMIN"]) {
  test(`settings for ${role} show only what that person can use`, async ({ page }) => {
    await fixture(page, { role });
    await page.goto("/hub/settings");
    await expect(page.getByRole("button", { name: "Save signature" })).toBeVisible();
    if (role === "ADMIN") await expect(page.getByText("Vaccine status display")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Restocking returned medication" })).toHaveCount(role === "STAFF" ? 0 : 1);
    await expect(page.getByText("Data retention")).toHaveCount(0);
    await shot(page, `settings-${role}`);
  });
}

test("failed clinic figures say so and can be retried; no data is a dash", async ({ page }) => {
  const options: Options = { role: "ADMIN", failing: ["response_metrics"] };
  await fixture(page, options);
  await page.goto("/hub/admin");
  await expect(page.getByRole("alert").filter({ hasText: "Clinic figures could not be loaded." })).toBeVisible({ timeout: 20_000 });
  options.failing = [];
  await page.getByRole("button", { name: "Try again" }).click();
  const answered = page.getByText(`Answered within ${ANSWER_TARGET_MINUTES} min`).locator("xpath=..");
  await expect(answered).toContainText("—");
  await expect(answered).not.toContainText("%");
  await expect(page.getByText(/SLA/)).toHaveCount(0);
  await shot(page, "dashboard");
});

test("a wrong password stays on the page with a way to reset it", async ({ page }) => {
  await fixture(page, { signedIn: false });
  await page.goto("/hub/login");
  await expect(page.getByLabel("Email")).toHaveAttribute("autocomplete", "username");
  await expect(page.getByLabel("Password")).toHaveAttribute("autocomplete", "current-password");
  await page.getByLabel("Email").fill("synthetic@example.test");
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const alert = page.getByRole("alert").filter({ hasText: "That email and password don't match." });
  await expect(alert).toBeVisible();
  await shot(page, "login-wrong");
  await alert.getByRole("button", { name: "reset your password" }).click();
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
});

test("signed-in staff skip the sign-in page", async ({ page }) => {
  await fixture(page);
  await page.goto("/hub/login");
  await expect(page).toHaveURL(/\/hub$/);
});

test("an expired link offers a new one, even while somebody is signed in", async ({ page }) => {
  await fixture(page);
  await page.goto("/hub/reset-password");
  await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  await shot(page, "expired-link");
  await page.getByRole("link", { name: "Send a new link" }).click();
  await expect(page.getByRole("button", { name: "Send reset link" })).toBeVisible();
  await expect(page).toHaveURL(/\/hub\/login$/);
});

test("the clock and the timesheet are one page with both addresses working", async ({ page }) => {
  await fixture(page);
  await page.goto("/hub/timesheet");
  await expect(page.getByRole("link", { name: "Timesheet", exact: true })).toHaveAttribute("aria-current", "page");
  await shot(page, "timesheet");
  await page.getByRole("link", { name: "Clock", exact: true }).click();
  await expect(page).toHaveURL(/\/hub\/time$/);
  await expect(page.getByRole("link", { name: /^Fix a time for / })).toBeVisible();
  await shot(page, "clock");
});
