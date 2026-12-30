// Granting payroll or time approval needs the two-step code; the person and choices made are never lost.
import { expect, test, type Page } from "@playwright/test";
import { syntheticToken, twoStepRefusal, type Assurance } from "./fixtures/payroll-session";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const employee = "22222222-2222-4222-8222-222222222222";
const now = "2027-01-04T15:00:00+00:00";

async function fixture(page: Page, aal: Assurance, enrolled = true) {
  const state = { aal: aal as string, saves: [] as Record<string, unknown>[] };
  const exp = 4_102_444_800;
  const user = {
    id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: now,
    factors: enrolled ? [{ id: "factor", factor_type: "totp", status: "verified", friendly_name: "Authenticator app", created_at: now, updated_at: now }] : [],
  };
  const session = () => ({
    access_token: syntheticToken({ sub: actor, exp, role: "authenticated", aud: "authenticated" }, state.aal as Assurance),
    refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user,
  });
  await page.addInitScript((value) => {
    if (!localStorage.getItem("sb-127-auth-token")) localStorage.setItem("sb-127-auth-token", JSON.stringify(value));
  }, session());
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === app ? route.continue() : route.abort()));
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const name = path.split("/").pop()!;
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    if (path === "/auth/v1/user") return json(user);
    if (path === "/auth/v1/token") return json(session());
    if (path === "/auth/v1/factors/factor/challenge") return json({ id: "challenge", type: "totp", expires_at: exp });
    if (path === "/auth/v1/factors/factor/verify") {
      state.aal = "aal2";
      return json(session());
    }
    if (path === "/rest/v1/profiles") return json([{ id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role: "ADMIN", is_active: true }]);
    if (path === "/rest/v1/user_roles") return json([{ role: "ADMIN" }]);
    if (name === "workforce_read")
      return json({
        can_manage: true, job_active: false, can_pay: false, can_assign: true,
        staff: [{ id: actor, name: "Synthetic Avery" }, { id: employee, name: "Synthetic Casey" }], access: [],
        settings: { singleton: true, version: 1, workweek_start: null, weekly_hours: null, daily_hours: null, auto_close_hours: null, late_grace_minutes: null, payroll_provider: null, updated_at: now },
        policies: [], balances: [], requests: [], off: [], shifts: [], holidays: [], periods: [], approvals: [], corrections: [], flags: [], entries: [],
      });
    if (name === "workforce_command") {
      const body = route.request().postDataJSON();
      state.saves.push(body);
      if (state.aal !== "aal2") return json(twoStepRefusal.json, 403);
      return json({ id: body.p_id, action: body.p_action });
    }
    if (name === "inbox_unread_totals") return json([{ unread_conversations: 0, unread_messages: 0 }]);
    return json([]);
  });
  return state;
}

const choose = async (page: Page) => {
  await page.goto("/hub/team/time-off");
  await page.getByRole("button", { name: "Approvers", exact: true }).click({ timeout: 30_000 });
  await page.getByLabel("Employee").selectOption(employee);
  await page.getByLabel("Manage private pay and benefits").check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
};
const sent = { p_action: "access", p_id: employee, p_data: { time_manager: false, pay_manager: true } };

test("aal2: the approver is saved at once", async ({ page }) => {
  const state = await fixture(page, "aal2");
  await choose(page);
  await expect(page.getByText("Saved.")).toBeVisible();
  expect(state.saves).toEqual([sent]);
});

test("aal1: the code is asked for, the choice is kept, and the save finishes by itself", async ({ page }) => {
  const state = await fixture(page, "aal1");
  await choose(page);
  await page.getByRole("button", { name: "Enter your code" }).click();
  await expect(page.getByLabel("Employee")).toHaveValue(employee);
  await page.getByLabel("6-digit code").fill("123456");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  expect(state.saves).toEqual([sent, sent]);
});

test("no authenticator yet: setup is offered and leads back to the same person and choices", async ({ page }) => {
  await fixture(page, "aal1", false);
  await choose(page);
  await page.getByRole("link", { name: "Turn on two-step sign-in" }).click();
  await expect(page).toHaveURL(/\/hub\/account\/two-step$/);
  const from = await page.evaluate(() => (history.state?.usr as { from?: string } | null)?.from);
  expect(from).toBe(`/hub/team/time-off?tab=access&person=${employee}&time=&pay=1`);
  // Coming back, as the setup page's own link does.
  await page.goto(from!);
  await expect(page.getByLabel("Employee")).toHaveValue(employee, { timeout: 30_000 });
  await expect(page.getByLabel("Manage private pay and benefits")).toBeChecked();
  await expect(page.getByLabel("Approve time and leave")).not.toBeChecked();
});
