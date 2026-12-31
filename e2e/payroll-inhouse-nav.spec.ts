import { expect, test, type Page } from "@playwright/test";
import { syntheticToken } from "./fixtures/payroll-session";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const employee = "22222222-2222-4222-8222-222222222222";
const periodId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const factorId = "66666666-6666-4666-8666-666666666666";
const now = "2027-01-11T15:00:00+00:00";
const name = "Synthetic Casey Example-Longname";
const home = "/hub/team/payroll";

type Who = "manager" | "staff" | "accountant";
interface Options { who?: Who; enrolled?: boolean; aal?: "aal1" | "aal2" }

/** A synthetic person and an in-memory backend, including two-step sign-in. Nothing leaves this browser. */
async function fixture(page: Page, { who = "manager", enrolled = true, aal = "aal2" }: Options = {}) {
  const state = { factor: enrolled as boolean, verified: enrolled as boolean, aal: aal as string, refused: 0 };
  const exp = Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000);
  const factor = () => ({ id: factorId, factor_type: "totp", status: state.verified ? "verified" : "unverified", friendly_name: "Authenticator app", created_at: now, updated_at: now });
  const user = () => ({
    id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: now,
    factors: state.factor ? [factor()] : [],
  });
  const session = () => {
    const claims = { sub: actor, exp, role: "authenticated", aud: "authenticated", aal: state.aal };
    return {
      access_token: syntheticToken(claims, state.aal as "aal1" | "aal2"),
      refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user: user(),
    };
  };
  if (who !== "accountant")
    await page.addInitScript((value) => {
      if (!localStorage.getItem("sb-127-auth-token")) localStorage.setItem("sb-127-auth-token", JSON.stringify(value));
    }, session());

  const time = { regular_hours: 40, overtime_hours: 0, sick_hours: 0, pto_hours: 0, holiday_hours: 0 };
  const week = { staff_id: employee, name, week_from: "2027-01-03", week_until: "2027-01-09", basis: "HOURLY" };
  const content = {
    period: { id: periodId, starts_on: "2027-01-03", ends_on: "2027-01-09" }, payday: "2027-01-15", entries: [], breaks: [], days: [],
    lines: [{ ...week, ...time, employment_type: "HOURLY", amount_cents: 2000, worked_hours: 40, rest_premium_hours: 0 }],
    rows: [{ ...week, ...time, rate_cents: 2000, several_rates: false, bonus_cents: 0, adjustment_cents: 0, reimbursement_cents: 0 }],
    bonuses: [], adjustments: [], reimbursements: [], estimated_gross_cents: 80000, checks: [],
  };

  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === app ? route.continue() : route.abort()));
  await page.route(`${backend}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value, headers: { "access-control-allow-origin": "*" } });
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    const body = method === "POST" ? (request.postDataJSON() ?? {}) : {};

    if (path === "/auth/v1/user") return json(user());
    if (path === "/auth/v1/token") return json(session());
    if (path === "/auth/v1/logout") return json({});
    if (path === "/auth/v1/factors") {
      state.factor = true;
      state.verified = false;
      return json({ id: factorId, type: "totp", friendly_name: body.friendly_name, totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg>', secret: "SYNTHETICKEY", uri: "otpauth://totp/synthetic" } });
    }
    if (path === `/auth/v1/factors/${factorId}/challenge`) return json({ id: "challenge", type: "totp", expires_at: exp });
    if (path === `/auth/v1/factors/${factorId}/verify`) {
      if (body.code !== "123456") return json({ code: "mfa_verification_failed", message: "Invalid TOTP code entered" }, 422);
      state.verified = true;
      state.aal = "aal2";
      return json(session());
    }
    if (path === `/auth/v1/factors/${factorId}` && method === "DELETE") {
      state.factor = false;
      state.aal = "aal1";
      return json({ id: factorId });
    }

    const staffRole = who === "manager" ? "ADMIN" : "STAFF";
    if (path === "/rest/v1/profiles")
      return json([{ id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role: staffRole, is_active: who !== "accountant" }]);
    if (path === "/rest/v1/user_roles") return json(who === "accountant" ? [] : [{ role: staffRole }]);

    if (who === "accountant") {
      if (path.endsWith("/auditor_read")) {
        if (state.aal !== "aal2") return json({ code: "42501", message: "Two-step sign-in required", hint: "TWO_STEP_REQUIRED" }, 403);
        return json({ data: body.p_resource === "audit_verify" ? { ok: true } : [] });
      }
      state.refused += 1;
      return json({ code: "42501", message: "Active staff account required" }, 403);
    }

    if (path.endsWith("/auditor_read")) return json({ code: "42501", message: "Auditor access is separate from staff access" }, 403);
    if (path.endsWith("/payroll_read"))
      return json({
        me: actor, can_pay: who === "manager", can_close: who === "manager", can_submit: who === "manager", staff: [{ id: employee, name, active: true }], provider: null, matches: [],
        periods: who === "manager" ? [{ id: periodId, starts_on: "2027-01-03", ends_on: "2027-01-09", state: "CLOSED", payday: "2027-01-15", payday_version: 1, run_version: 1, submitted: false }] : [],
        adjustments: [], reimbursements: [],
      });
    if (path.endsWith("/payroll_period"))
      return json({
        id: periodId, state: "CLOSED", close_checks: [], preview: content, changed: false, export_checks: [], submission: null, old_summary: null,
        runs: [{ id: runId, version: 1, reason: "", created_at: now, created_by: "Synthetic Blair", content, exports: [] }],
      });
    if (path.endsWith("/payroll_waiting_for_me"))
      return json(who === "manager" ? [{ kind: "RUN", id: runId, version: 1, run_kind: "REGULAR", payday: "2027-01-15", staff_id: null, name: null, asked_by: "Synthetic Blair", asked_at: now, total_cents: 80000 }] : []);
    if (path.endsWith("/payroll_approval_read"))
      return json({
        period_id: periodId,
        run: { id: runId, kind: "REGULAR", content_hash: "a".repeat(64), frozen_by: employee, frozen_by_name: "Synthetic Blair", content: { payday: "2027-01-15", rows: [{ staff_id: employee, name }] } },
        approval: null, changed: false, change_problem: null, can_approve: true, problem: null, setup_checks: [],
      });
    if (path.endsWith("/functions/v1/payroll-approvals"))
      return json({
        kind: "RUN", id: runId, version: 1, staffId: null, name: null, askedBy: "Synthetic Blair", askedAt: now, contentHash: "a".repeat(64),
        preview: {
          status: "PREVIEW", stored: false, runId, payday: "2027-01-15",
          totals: { people: 1, grossCents: 80000, employeeTaxCents: 12000, deductionCents: 0, reimbursementCents: 0, netCents: 68000, employerTaxCents: 6120 },
          warnings: [], owed: [], people: [{ staffId: employee, grossCents: 80000, employeeTaxCents: 12000, deductionCents: 0, reimbursementCents: 0, netCents: 68000, warnings: [] }],
        },
      });
    if (path.endsWith("/functions/v1/payroll-calculate"))
      return json({
        status: "PREVIEW", stored: false, runId, payday: "2027-01-15",
        totals: { people: 1, grossCents: 80000, employeeTaxCents: 12000, deductionCents: 0, reimbursementCents: 0, netCents: 68000, employerTaxCents: 6120 },
        warnings: [], owed: [], people: [{ staffId: employee, grossCents: 80000, employeeTaxCents: 12000, deductionCents: 0, reimbursementCents: 0, netCents: 68000, warnings: [] }],
      });
    if (path.endsWith("/people_read"))
      return json({ can_pay: who === "manager", staff: [{ id: actor, name: "Synthetic Avery" }], rates: [], bonuses: [], benefits: [], periods: [], cycles: [], results: [] });
    if (path.endsWith("/inbox_unread_totals")) return json([{ unread_conversations: 0, unread_messages: 0 }]);
    return json([]);
  });
  return state;
}

const title = (page: Page, text: string) => page.getByRole("heading", { level: 1, name: text });
const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => [...document.querySelectorAll("html, #main-content")].every((e) => e.scrollWidth <= e.clientWidth))).toBe(true);

const fromMenu: [string, string, string][] = [
  ["What's due", "due", "What's due"],
  ["Extra, final or contractor pay", "more", "More pay options"],
  ["People's pay details", "people-setup", "Payroll details for each person"],
  ["Contractors", "contractors", "Contractors"],
  ["Filings", "filings", "Filings"],
  ["Books", "books", "Books"],
  ["Accountant access", "accountant-access", "Accountant access"],
  ["Accountant's view", "accountant", "Accountant's view"],
  ["My paystubs", "paystubs", "My paystubs"],
  ["My pay details", "my-details", "My pay details"],
];

test("a pay manager reaches every screen from Payroll in at most two clicks", async ({ page }) => {
  test.setTimeout(120_000);
  await fixture(page);
  await page.goto(home);
  // The frozen run is finished right here: no clicks. Nothing about an outside provider.
  await expect(page.getByRole("heading", { name: "Check the paychecks" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: /Download|Mark submitted/ })).toHaveCount(0);

  await page.getByRole("region", { name: "Waiting for you" }).getByRole("link", { name: /Approve payroll/ }).click();
  await expect(page).toHaveURL(`${home}/approve/RUN/${runId}`);
  await expect(title(page, "Approve payroll")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve this payroll" })).toBeEnabled();

  await page.goto(home);
  await page.getByRole("link", { name: /^(Setup|Finish payroll setup)$/ }).click();
  await expect(title(page, "Payroll setup")).toBeVisible();

  for (const [item, path, heading] of fromMenu) {
    await page.goto(home);
    await page.getByRole("button", { name: "More pay options" }).click();
    await page.getByRole("menuitem", { name: item }).click();
    await expect(page).toHaveURL(`${home}/${path}`);
    await expect(title(page, heading)).toBeVisible();
  }
  await page.goto(`${home}/run/${runId}/paystubs`);
  await expect(title(page, "Paystubs for this pay run")).toBeVisible();
});

test("staff see their paystubs and pay details, and nothing to run payroll with", async ({ page }) => {
  await fixture(page, { who: "staff" });
  await page.goto("/hub/team/people");
  await page.getByRole("link", { name: "My paystubs" }).click();
  await expect(title(page, "My paystubs")).toBeVisible();
  await page.goBack();
  await page.getByRole("link", { name: "My pay details" }).click();
  await expect(title(page, "My pay details")).toBeVisible();

  await page.goto(home);
  await expect(title(page, "Payroll")).toBeVisible();
  await expect(page.getByRole("button", { name: "More pay options" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Setup|payroll setup/ })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Waiting for you" })).toHaveCount(0);
  await expect(page.getByText("Payroll changes need two-step sign-in.")).toHaveCount(0);
  await page.goto(`${home}/setup`);
  await expect(page.getByText("Only a pay manager can set this up.")).toBeVisible();
});

test("an accountant signs in to the accountant's view and gets nowhere else", async ({ page }) => {
  await fixture(page, { who: "accountant", aal: "aal1" });
  await page.goto("/hub/login");
  await page.getByLabel("Email").fill("synthetic@example.test");
  await page.getByLabel("Password").fill("synthetic-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${home}/accountant`, { timeout: 30_000 });
  await page.getByRole("button", { name: "Enter your code" }).click();
  await page.getByLabel("6-digit code").fill("123456");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByLabel("Show")).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  for (const path of ["/hub", home, `${home}/setup`, `${home}/paystubs`, "/hub/admin"]) {
    await page.goto(path);
    await expect(page).toHaveURL(`${home}/accountant`);
  }
  await page.goto("/hub/account/two-step");
  await expect(title(page, "Two-step sign-in")).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
});

test("a signed-in account with no grant is told there is no access", async ({ page }) => {
  await fixture(page, { who: "accountant" });
  await page.route(`${backend}/rest/v1/rpc/auditor_read`, (route) =>
    route.fulfill({ status: 403, json: { code: "42501", message: "Auditor access required" }, headers: { "access-control-allow-origin": "*" } }));
  await page.goto("/hub/login");
  await page.getByLabel("Email").fill("synthetic@example.test");
  await page.getByLabel("Password").fill("synthetic-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Staff access unavailable" })).toBeVisible({ timeout: 30_000 });
});

test("two-step sign-in can be set up, then removed with a new code", async ({ page }) => {
  await fixture(page, { enrolled: false, aal: "aal1" });
  await page.goto(home);
  await page.getByRole("link", { name: "Turn on two-step sign-in" }).click();
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByRole("img", { name: "QR code for your authenticator app" })).toBeVisible();
  await expect(page.getByText("SYNTHETICKEY")).toBeVisible();
  await page.getByLabel("6-digit code").fill("000000");
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("alert")).toContainText("That code did not work.");
  await page.getByLabel("6-digit code").fill("123456");
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByText("Two-step sign-in is on.")).toBeVisible();
  await expect(page.getByText("You can save payroll now.")).toBeVisible();

  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByLabel("6-digit code").fill("123456");
  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("Two-step sign-in is off.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Set up" })).toBeVisible();
});

for (const width of [390, 768, 1024, 1440]) {
  test(`payroll home, two-step and entry points fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page, { aal: "aal1" });
    for (const [path, ready] of [[home, "Payroll"], ["/hub/team/people", "Pay & benefits"], ["/hub/account/two-step", "Two-step sign-in"]] as const) {
      await page.goto(path);
      await expect(title(page, ready)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/Loading|Checking/)).toHaveCount(0, { timeout: 20_000 });
      await noOverflow(page);
      await page.screenshot({ path: test.info().outputPath(`${ready.replace(/\W+/g, "-")}-${width}.png`) });
    }
  });
}
