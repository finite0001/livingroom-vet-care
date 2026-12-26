import { expect, test, type Page } from "@playwright/test";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const coworker = "22222222-2222-4222-8222-222222222222";
const now = new Date().toISOString();
// A clinic-local day inside the page's default range, whenever the test runs.
const leaveDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" })
  .format(new Date(Date.now() + 7 * 86_400_000));

interface LeaveRow {
  id: string;
  staff_id: string;
  status: string;
  version: number;
  starts_on: string;
  ends_on: string;
  [field: string]: unknown;
}

/** Synthetic manager session and an in-memory leave backend. Nothing leaves this browser. */
async function fixture(page: Page) {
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
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const requests: LeaveRow[] = [];
  const off: Pick<LeaveRow, "id" | "staff_id" | "starts_on" | "ends_on">[] = [];
  const workforce = {
    can_manage: true, job_active: false, can_pay: true, can_assign: true,
    staff: [{ id: actor, name: "Synthetic Avery" }, { id: coworker, name: "Synthetic Casey" }],
    access: [],
    settings: {
      singleton: true, version: 1, workweek_start: null, weekly_hours: null, daily_hours: null,
      auto_close_hours: null, late_grace_minutes: null, payroll_provider: null, updated_at: now,
    },
    policies: [], balances: [{ staff_id: actor, kind: "PTO", hours: 16 }],
    requests, off, shifts: [], holidays: [], periods: [], approvals: [], corrections: [], flags: [], entries: [],
  };
  const state = { fail: false, loseNextCreate: false, requestIds: [] as string[], requests };
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === app ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/rest/v1/profiles") return route.fulfill({ json: [{
      id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery",
      role: "ADMIN", is_active: true,
    }] });
    if (path === "/rest/v1/user_roles") return route.fulfill({ json: [{ role: "ADMIN" }] });
    if (path.endsWith("/workforce_read")) return state.fail
      ? route.fulfill({ status: 503, json: { message: "Synthetic workforce read failed" } })
      : route.fulfill({ json: workforce });
    if (path.endsWith("/workforce_command")) {
      const body = route.request().postDataJSON();
      if (body.p_action === "request_leave") {
        // The server's receipt makes a repeated ID return the original request.
        if (!requests.some((row) => row.id === body.p_id)) {
          requests.push({ id: body.p_id, staff_id: actor, status: "PENDING", version: 1, ...body.p_data });
        }
        state.requestIds.push(body.p_id);
        if (state.loseNextCreate) {
          state.loseNextCreate = false;
          return route.abort("connectionreset");
        }
      }
      if (body.p_action === "decide_leave") {
        const row = requests.find((item) => item.id === body.p_id);
        if (!row) return route.fulfill({ status: 400, json: { message: "Request not found" } });
        row.status = body.p_data.decision;
        row.version += 1;
        if (row.status === "APPROVED") {
          off.push({ id: row.id, staff_id: row.staff_id, starts_on: row.starts_on, ends_on: row.ends_on });
        }
      }
      return route.fulfill({ json: { id: body.p_id, action: body.p_action } });
    }
    if (path.endsWith("/inbox_unread_totals")) {
      return route.fulfill({ json: [{ unread_conversations: 0, unread_messages: 0 }] });
    }
    return route.fulfill({ json: [] });
  });
  return state;
}

async function requestLeave(page: Page, note: string) {
  await page.getByLabel("Leave type", { exact: true }).selectOption("PTO");
  await page.getByLabel("First day", { exact: true }).fill(leaveDay);
  await page.getByLabel("Last day", { exact: true }).fill(leaveDay);
  await page.getByLabel("Total hours requested").fill("8");
  await page.getByLabel("Private note to approvers").fill(note);
  await page.getByRole("button", { name: "Send request", exact: true }).click();
}

for (const width of [390, 768, 1280, 1920]) {
  test(`leave request and approval stay usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto("/hub/team/time-off");
    await expect(page.getByRole("heading", { name: "Time & leave", exact: true })).toBeVisible();
    await requestLeave(page, "Synthetic appointment");
    await expect(page.getByText("Synthetic appointment", { exact: true })).toBeVisible();
    // Nobody approves their own leave; a coworker's request can be approved.
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    state.requests.push({
      ...state.requests[0], id: "33333333-3333-4333-8333-333333333333", staff_id: coworker, reason: "Synthetic coworker request",
    });
    await page.reload();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("APPROVED", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Who's off & shifts" }).click();
    await expect(page.getByText(`Synthetic Casey · ${leaveDay} – ${leaveDay}`, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("a failed read stays an error and never shows an invented balance", async ({ page }) => {
  const state = await fixture(page);
  state.fail = true;
  await page.goto("/hub/team/time-off");
  await expect(page.getByText("Synthetic workforce read failed", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(page.getByText("0 hours", { exact: true })).toHaveCount(0);
});

test("an unconfirmed leave save retries the same request without a duplicate", async ({ page }) => {
  const state = await fixture(page);
  state.loseNextCreate = true;
  await page.goto("/hub/team/time-off");
  await requestLeave(page, "Synthetic retry");
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Send request", exact: true }).click();
  await expect(page.getByText("Synthetic retry", { exact: true })).toHaveCount(1);
  expect(state.requestIds).toHaveLength(2);
  expect(state.requestIds[0]).toBe(state.requestIds[1]);
  expect(state.requests).toHaveLength(1);
});
