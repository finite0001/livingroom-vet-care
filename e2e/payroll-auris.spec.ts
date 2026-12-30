import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { syntheticToken, twoStepRefusal } from "./fixtures/payroll-session";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const employee = "22222222-2222-4222-8222-222222222222";
const periodId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const now = "2026-04-20T15:00:00+00:00";
const name = "Synthetic Casey";

/** Synthetic pay manager and an in-memory payroll backend. Nothing leaves this browser. */
async function fixture(page: Page, { aal = "aal2" as "aal1" | "aal2" } = {}) {
  const signIn = { aal };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: now };
  const claims = { sub: actor, exp, role: "authenticated", aud: "authenticated" };
  const factors = [{ id: "factor", factor_type: "totp", status: "verified", friendly_name: "Authenticator app", created_at: now, updated_at: now }];
  Object.assign(user, { factors });
  const session = {
    access_token: syntheticToken(claims, aal),
    refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user,
  };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const week = { staff_id: employee, name, week_from: "2026-04-05", week_until: "2026-04-11", basis: "HOURLY" };
  const time = { regular_hours: 37, overtime_hours: 1, sick_hours: 4, pto_hours: 0, holiday_hours: 0 };
  const content = {
    period: { id: periodId, starts_on: "2026-04-05", ends_on: "2026-04-18" }, payday: "2026-04-24", entries: [], breaks: [], days: [],
    lines: [{ ...week, ...time, employment_type: "HOURLY", amount_cents: 2500, worked_hours: 38, rest_premium_hours: 0 }],
    rows: [{ ...week, ...time, rate_cents: 2500, several_rates: false, bonus_cents: 0, adjustment_cents: 0, reimbursement_cents: 4210 }],
    bonuses: [], adjustments: [], reimbursements: [], estimated_gross_cents: 106250, checks: [],
  };
  const overview = {
    me: actor, can_pay: true, can_close: true, can_submit: true, staff: [{ id: employee, name, active: true }], provider: "Auris",
    matches: [{ staff_id: employee, external_employee_id: "007", first_name: "Synthetic", last_name: "Casey", version: 1 }],
    periods: [{ id: periodId, starts_on: "2026-04-05", ends_on: "2026-04-18", state: "CLOSED", payday: "2026-04-24", payday_version: 1, run_version: 1, submitted: false }],
    adjustments: [], reimbursements: [],
  };
  const detail = {
    id: periodId, state: "CLOSED", close_checks: [], preview: content, changed: false, export_checks: [], submission: null, old_summary: null,
    runs: [{ id: runId, version: 1, reason: "", created_at: now, created_by: "Synthetic Avery", content, exports: [] }],
  };
  const state = { saves: [] as Record<string, unknown>[], codes: {} as Record<string, string>, version: 0, exports: [] as { file_name: string; file_sha256: string }[] };
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === app ? route.continue() : route.abort()));
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/auth/v1/factors/factor/challenge") return route.fulfill({ json: { id: "challenge", type: "totp", expires_at: exp } });
    if (path === "/auth/v1/factors/factor/verify") {
      signIn.aal = "aal2";
      session.access_token = syntheticToken(claims, "aal2");
      return route.fulfill({ json: session });
    }
    if (path === "/rest/v1/profiles")
      return route.fulfill({ json: [{ id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role: "ADMIN", is_active: true }] });
    if (path === "/rest/v1/user_roles") return route.fulfill({ json: [{ role: "ADMIN" }] });
    if (path.endsWith("/payroll_read")) return route.fulfill({ json: overview });
    if (path.endsWith("/payroll_period")) return route.fulfill({ json: detail });
    if (path.endsWith("/payroll_codes_save")) {
      state.saves.push(route.request().postDataJSON());
      if (signIn.aal !== "aal2") return route.fulfill({ status: 403, json: twoStepRefusal.json });
      state.codes = route.request().postDataJSON().p_codes;
      state.version += 1;
    }
    if (/\/payroll_codes_(read|save)$/.test(path)) return route.fulfill({ json: { provider: "auris", codes: state.codes, version: state.version } });
    if (path.endsWith("/payroll_command")) {
      const body = route.request().postDataJSON();
      if (body.p_action === "export") state.exports.push(body.p_data);
      return route.fulfill({ json: { id: body.p_id, action: body.p_action } });
    }
    if (path.endsWith("/inbox_unread_totals")) return route.fulfill({ json: [{ unread_conversations: 0, unread_messages: 0 }] });
    return route.fulfill({ json: [] });
  });
  return state;
}

for (const width of [390, 1280]) {
  test(`Auris setup blocks the file until complete, then downloads it at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto("/hub/team/payroll");
    await expect(page.getByText("Needs setup: Auris column for sick hours.", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Download for Auris" })).toHaveCount(0);

    await page.getByLabel("Legal", { exact: true }).fill("TESTCO");
    await page.getByLabel("Pay group", { exact: true }).fill("Biweekly");
    await page.getByLabel("Column for regular hours", { exact: true }).fill("E_Regular_Hours");
    await page.getByLabel("Column for overtime hours", { exact: true }).fill("E_Overtime_Hours");
    await page.getByLabel("Column for sick hours", { exact: true }).fill("E_TestSick_Hours");
    await page.getByLabel("Column for reimbursement: enter by hand instead").check();
    await page.getByLabel(/Time Entry in Minutes/).check();
    await page.getByRole("button", { name: "Save setup" }).click();

    await expect(page.getByRole("heading", { name: "Enter in Auris by hand" })).toBeVisible();
    await expect(page.getByText(`${name}: Reimbursement $42.10.`, { exact: true })).toBeVisible();
    await expect(page.getByText(/Week of Apr 5: 1 hour under the Non FLSA OT memo code/)).toBeVisible();
    const waiting = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download for Auris" }).click();
    const download = await waiting;
    expect(download.suggestedFilename()).toBe("payroll-2026-04-05-to-2026-04-18-v1.xlsx");
    const text = await readFile(await download.path(), "utf8");
    for (const value of ["E_TestSick_Hours", "TESTCO", ">007<", "<v>37</v>"]) expect(text).toContain(value);
    expect(text).not.toContain("42.1");
    expect(state.exports.map((e) => e.file_name)).toEqual([download.suggestedFilename()]);
    expect(state.codes.reimbursement_cents).toBe("BY_HAND");
    expect(state.codes.pto_hours).toBeUndefined();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator("#provider-codes").screenshot({ path: test.info().outputPath(`setup-${width}.png`) });
  });
}

for (const aal of ["aal1", "aal2"] as const) {
  test(`${aal}: the payroll provider names are saved${aal === "aal1" ? " once the code is entered, without retyping" : " at once"}`, async ({ page }) => {
    const state = await fixture(page, { aal });
    await page.goto("/hub/team/payroll");
    await page.getByLabel("Legal", { exact: true }).fill("TESTCO", { timeout: 30_000 });
    await page.getByLabel("Pay group", { exact: true }).fill("Biweekly");
    await page.getByRole("button", { name: "Save setup" }).click();
    if (aal === "aal1") {
      const refused = page.getByRole("alert").filter({ hasText: "Not saved yet" });
      await expect(refused).toBeVisible();
      await expect(page.getByLabel("Legal", { exact: true })).toHaveValue("TESTCO");
      await refused.getByRole("button", { name: "Enter your code" }).click();
      await page.getByLabel("6-digit code").fill("123456");
      await page.getByRole("button", { name: "Confirm" }).click();
    }
    await expect(page.getByText("Auris setup saved.")).toBeVisible();
    await expect(page.getByLabel("Legal", { exact: true })).toHaveValue("TESTCO");
    expect(state.saves).toHaveLength(aal === "aal1" ? 2 : 1);
    expect(state.saves.at(-1)).toEqual(state.saves[0]);
  });
}
