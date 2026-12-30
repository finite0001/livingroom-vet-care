import { expect, test, type Page } from "@playwright/test";
import { syntheticToken, twoStepRefusal } from "./fixtures/payroll-session";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const coworker = "22222222-2222-4222-8222-222222222222";
const group = "99999999-9999-4999-8999-999999999999";
const now = new Date().toISOString();
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" }).format(new Date());
const year = Number(today.slice(0, 4));
const switchOn = `${year}-01-01`;

interface Command {
  p_action: string;
  p_id: string;
  p_data: Record<string, unknown>;
}

/** Synthetic manager session and an in-memory PTO backend. Nothing leaves this browser. */
async function fixture(page: Page, { passwordOnly = false } = {}) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = {
    id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test",
    app_metadata: {}, user_metadata: {}, created_at: now,
  };
  const claims = { sub: actor, exp, role: "authenticated", aud: "authenticated" };
  const session = {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.synthetic`,
    refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user,
  };
  // Signed in with the password alone, with an authenticator app set up.
  const signIn = { aal: "aal1" as "aal1" | "aal2" };
  const withFactor = { ...user, factors: [{ id: "factor", factor_type: "totp", status: "verified", friendly_name: "Authenticator app", created_at: now, updated_at: now }] };
  const lowered = () => ({ ...session, access_token: syntheticToken(claims, signIn.aal), user: withFactor });
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), passwordOnly ? lowered() : session);
  const person = (staff_id: string, name: string) => ({
    staff_id, name, active: true, enrolled_on: switchOn, employment_type: "HOURLY",
    assignments: [] as Record<string, unknown>[], rate: null as number | null, cap: null as number | null,
    gap: "GROUP" as string | null, gap_from: null, monthly_due: false, available: 12.5,
    at_limit: false, limit_since: null, departure: null,
  });
  const setup = {
    today, switch_on: null as string | null, job_active: false,
    state: { active: false, waiting_days: null, last_run_at: null, last_error: null },
    allow_negative: false, rules: [] as Record<string, unknown>[],
    groups: [] as { id: string; name: string; rates: Record<string, unknown>[] }[],
    people: [person(actor, "Synthetic Avery"), person(coworker, "Synthetic Casey")],
  };
  const commands: Command[] = [];
  const apply = ({ p_action, p_data }: Command) => {
    if (p_action === "group") setup.groups.push({ id: group, name: String(p_data.name), rates: [] });
    if (p_action === "rate") setup.groups[0].rates.unshift({ ...p_data, group_id: undefined, version: 1 });
    if (p_action === "rule") {
      setup.switch_on = String(p_data.effective_from);
      setup.rules = [{ effective_from: p_data.effective_from, overtime: p_data.overtime, exempt: p_data.exempt, version: 1 }];
    }
    if (p_action === "assign") {
      const row = setup.people.find((p) => p.staff_id === p_data.staff_id);
      if (row) {
        row.assignments = [{ effective_from: p_data.effective_from, group_id: p_data.group_id, part_time: p_data.part_time, cap_hours: p_data.cap_hours, version: 1 }];
        Object.assign(row, { rate: 0.025, cap: p_data.cap_hours ?? 60, gap: null });
      }
    }
  };
  const statement = {
    staff_id: actor, name: "Synthetic Avery", year, this_year: year, today, can_manage: true,
    staff: [{ id: actor, name: "Synthetic Avery" }], sick: null,
    pto: {
      switch_on: switchOn, group: "Group A", rate: 0.025, cap: 60, earns: true, needs_setup: false, normal_week: false,
      overtime_counts: true, week_40: false, usable_from: null, counted_hours: 1200, at_limit: true, limit_since: switchOn,
    },
    accounts: [{
      kind: "PTO", enrolled_on: switchOn, carried_over: 38, earned: 30, used: 8, scheduled: 4, other: 0, available: 56,
      entries: [{ id: group, date: switchOn, category: "EARNED", hours: 30, note: "Earned on 1200 hours; PTO limit reached" }],
    }],
  };
  const workforce = {
    can_manage: true, job_active: false, can_pay: true, can_assign: true,
    staff: [{ id: actor, name: "Synthetic Avery" }, { id: coworker, name: "Synthetic Casey" }], access: [],
    settings: {
      singleton: true, version: 1, workweek_start: null, weekly_hours: null, daily_hours: null,
      auto_close_hours: null, late_grace_minutes: null, payroll_provider: null, updated_at: now,
    },
    policies: [], balances: [], requests: [], off: [], shifts: [], holidays: [], periods: [],
    approvals: [], corrections: [], flags: [], entries: [],
  };
  const state = { commands, failSetup: false };
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === app ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === "/auth/v1/user") return json(passwordOnly ? withFactor : user);
    if (path === "/auth/v1/token") return json(passwordOnly ? lowered() : session);
    if (path === "/auth/v1/factors/factor/challenge") return json({ id: "challenge", type: "totp", expires_at: exp });
    if (path === "/auth/v1/factors/factor/verify") {
      signIn.aal = "aal2";
      return json(lowered());
    }
    if (path === "/rest/v1/profiles") return json([{
      id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role: "ADMIN", is_active: true,
    }]);
    if (path === "/rest/v1/user_roles") return json([{ role: "ADMIN" }]);
    if (path.endsWith("/workforce_read")) return json(workforce);
    if (path.endsWith("/workforce_leave_statement")) return json(statement);
    if (path.endsWith("/workforce_sick_setup")) return json({
      today, job_active: false, last_run_at: null, allow_negative: false, rules: [], people: [], late_reductions: [],
    });
    // Every hub page reads this. An invalid reply would retry and hold up each save.
    if (path.endsWith("/team_read")) return json({
      can_manage: true, staff: [], posts: [], tasks: [], events: [], my_milestones: null, milestones: [], rotations: [],
    });
    if (path.endsWith("/workforce_time_rules_read"))
      return json({ today, standards: [], types: [], staff: passwordOnly ? [{ id: coworker, name: "Synthetic Casey", current: null }] : [] });
    if (path.endsWith("/workforce_time_rules_command")) {
      const body: Command = route.request().postDataJSON();
      if (signIn.aal !== "aal2") return route.fulfill({ status: 403, json: twoStepRefusal.json });
      commands.push(body);
      return json({ id: body.p_id, action: body.p_action });
    }
    if (path.endsWith("/workforce_pto_setup")) return state.failSetup
      ? route.fulfill({ status: 503, json: { message: "Synthetic PTO read failed" } })
      : json(setup);
    if (path.endsWith("/workforce_pto_toggle")) {
      setup.state.active = route.request().postDataJSON().p_enabled;
      return json(setup.state.active);
    }
    if (path.endsWith("/workforce_pto_command")) {
      const body: Command = route.request().postDataJSON();
      commands.push(body);
      apply(body);
      return json({ id: body.p_id, action: body.p_action });
    }
    if (path.endsWith("/inbox_unread_totals")) return json([{ unread_conversations: 0, unread_messages: 0 }]);
    return json([]);
  });
  return state;
}

for (const width of [390, 768, 1280, 1920]) {
  test(`a manager sets up hourly PTO at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto("/hub/team/time-off");
    await page.getByRole("button", { name: "Policies & setup" }).click();
    const pto = page.getByRole("region", { name: "PTO", exact: true });
    const todo = pto.getByRole("region", { name: "PTO needs setup" });
    await expect(todo).toContainText("No PTO group: Synthetic Avery, Synthetic Casey");
    await expect(todo).toContainText("Waiting period before PTO can be used");
    await expect(pto.getByRole("button", { name: "Turn PTO on" })).toHaveCount(0);

    const add = pto.locator("form", { hasText: "Add a PTO group" });
    await add.getByLabel("Group name").fill("Group A");
    await add.getByRole("button", { name: "Save" }).click();
    await expect(pto.getByText("Rate needs setup")).toBeVisible();

    const rate = pto.locator("form", { hasText: "PTO rate and limit" });
    await rate.getByLabel("PTO group").selectOption(group);
    await rate.getByLabel("Rate starts on").fill(switchOn);
    await rate.getByLabel("PTO hours earned per hour worked").fill("0.025");
    await rate.getByLabel("Most PTO hours banked, full time").fill("40");
    await rate.getByRole("button", { name: "Save" }).click();
    await expect(pto.getByText("a year of full-time work earns 52 hours")).toBeVisible();

    const assign = pto.locator("form", { hasText: "Assign an employee" });
    await assign.getByLabel("Employee for PTO").selectOption(coworker);
    await assign.getByLabel("Assigned group").selectOption(group);
    await assign.getByLabel("Assignment starts on").fill(switchOn);
    await assign.getByLabel("Schedule").selectOption("PART");
    await assign.getByLabel("Personal limit in hours").fill("30");
    await assign.getByRole("button", { name: "Save" }).click();
    await expect(pto.getByText("Group A · part-time · 0.025 per hour worked · limit 30 hours")).toBeVisible();
    await expect(todo).toContainText("No PTO group: Synthetic Avery");
    await expect(todo).not.toContainText("Casey");

    const rule = pto.locator("form", { hasText: "Switch to hourly PTO" });
    await rule.getByLabel("Rule starts on").fill(switchOn);
    await rule.getByLabel("Overtime hours").selectOption("WEEK_40");
    await rule.getByRole("button", { name: "Save" }).click();
    await expect(pto.getByText("Up to 40 hours a week earn PTO.")).toBeVisible();
    await expect(pto.getByText("Exempt staff need setup")).toBeVisible();
    await expect(pto.getByText("Automatic earning: Off")).toBeVisible();
    await pto.getByRole("button", { name: "Turn PTO on" }).click();
    await expect(pto.getByText("PTO updates with the hourly sick leave job, which is not running")).toBeVisible();

    expect(state.commands.map((c) => c.p_action)).toEqual(["group", "rate", "assign", "rule"]);
    expect(state.commands[2].p_data).toEqual({
      staff_id: coworker, group_id: group, effective_from: switchOn, part_time: true, cap_hours: 30, version: null,
    });
    expect(state.commands[3].p_data.exempt).toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const short = await pto.locator("button, select, input, a").evaluateAll((nodes) =>
      nodes.filter((n) => n.getBoundingClientRect().height < 44).map((n) => n.outerHTML.slice(0, 80)));
    expect(short).toEqual([]);
    await test.info().attach("pto", { body: await pto.screenshot(), contentType: "image/png" });
  });
}

test("the employee statement shows earned, used, booked and available PTO, and the limit", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await fixture(page);
  await page.goto("/hub/team/time-off");
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "PTO", exact: true }) });
  await expect(card).toContainText("56 hours");
  await expect(card).toContainText("Earned this year30 hours");
  await expect(card).toContainText("Used this year8 hours");
  await expect(card).toContainText("Approved for later4 hours");
  await expect(card).toContainText("You earn 0.025 hours of PTO for every hour worked, until you have 60 hours banked");
  await expect(card).toContainText("You reached the limit on Jan 1");
  await test.info().attach("statement", { body: await card.screenshot(), contentType: "image/png" });
});

test("a failed PTO read stays an error with a retry", async ({ page }) => {
  const state = await fixture(page);
  state.failSetup = true;
  await page.goto("/hub/team/time-off");
  await page.getByRole("button", { name: "Policies & setup" }).click();
  const pto = page.getByRole("region", { name: "PTO", exact: true });
  await expect(pto.getByText("Synthetic PTO read failed")).toBeVisible({ timeout: 30_000 });
  state.failSetup = false;
  await pto.getByRole("button", { name: "Retry" }).click();
  await expect(pto.getByRole("region", { name: "PTO needs setup" })).toBeVisible();
});

test("a save that needs the code keeps what was typed and goes through once it is entered", async ({ page }) => {
  const state = await fixture(page, { passwordOnly: true });
  await page.goto("/hub/team/time-off");
  await page.getByRole("button", { name: "Policies & setup" }).click();
  const form = page.locator("form", { has: page.getByLabel("Starts", { exact: true }) });
  await form.getByLabel("Employee").selectOption(coworker);
  await form.getByLabel("Type").selectOption({ index: 1 });
  await form.getByLabel("Starts", { exact: true }).fill(switchOn);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Not saved yet: this needs your sign-in code.", { exact: false })).toBeVisible();
  await form.getByRole("button", { name: "Enter your code" }).click();
  await page.getByLabel("6-digit code").fill("123456");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(form.getByText("Code accepted.", { exact: false })).toBeVisible();
  // Nothing was saved by itself, and nothing typed was lost.
  expect(state.commands).toEqual([]);
  await expect(form.getByLabel("Starts", { exact: true })).toHaveValue(switchOn);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved.")).toBeVisible();
  expect(state.commands.map((c) => [c.p_action, c.p_data.staff_id, c.p_data.effective_from])).toEqual([["employment_type", coworker, switchOn]]);
});
