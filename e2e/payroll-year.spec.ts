import { expect, test, type Page } from "@playwright/test";
import { lawVersionFor } from "../supabase/functions/_shared/payroll/lawwatch/tables.ts";
import { createLawHandler } from "../supabase/functions/_shared/payroll/server/law.ts";
import { dbError, post, send, world } from "../tests/payroll-server/helpers.ts";
import { syntheticToken, twoStepFunctionRefusal, twoStepRefusal } from "./fixtures/payroll-session.ts";

const backend = "http://127.0.0.1:54321";
const manager = "11111111-1111-4111-8111-111111111111";
const staff = "22222222-2222-4222-8222-222222222222";
const accountant = "33333333-3333-4333-8333-333333333333";
const finding = "44444444-4444-4444-8444-444444444444";
const now = "2027-01-04T15:00:00Z";
const at = (path: string) => `/e2e/fixtures/payroll-year/index.html?at=${encodeURIComponent(`/hub/team/payroll/${path}`)}`;

interface Sent {
  name: string;
  body: Record<string, unknown>;
}
interface Options {
  who?: "manager" | "accountant";
  /** Start with every value checked and the clinic items done. */
  checked?: boolean;
  signedBy?: string[];
  watcher?: string;
  /** The liabilities reply is not the agreed shape. */
  garbled?: boolean;
  /** A reported change still waits for a second person, and the exempt W-4 has a name. */
  challenged?: boolean;
  aal?: "aal1" | "aal2";
}

/** A synthetic person and an in-memory backend that keeps what is saved. Nothing leaves this browser. */
async function fixture(page: Page, { who = "manager", checked = false, signedBy = [], watcher, garbled = false, challenged = false, aal = "aal2" }: Options = {}) {
  await page.clock.setFixedTime(new Date(now));
  const me = who === "manager" ? manager : accountant;
  const myName = who === "manager" ? "Synthetic Avery" : "Synthetic Ledger";
  const exp = Math.floor(Date.parse(now) / 1000) + 30 * 86400;
  const user = { id: me, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: now };
  const claims = { sub: me, exp, role: "authenticated", aud: "authenticated" };
  const session = {
    access_token: syntheticToken(claims, aal),
    refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user,
  };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);

  // Signatures are for the exact numbers, so the version carries their fingerprint.
  const version = lawVersionFor(2027);
  const rate = { rate_per_million: 100, effective_from: "2027-01-01", effective_to: "2027-12-31" };
  const reviews: Record<string, unknown>[] = [];
  const signoffs: Record<string, unknown>[] = [];
  let findings = checked
    ? []
    : [{ id: finding, key: "fed.fica-rates", year: 2027, kind: "TEXT_CHANGED", seen_on: "2027-01-02", excerpt: "Synthetic excerpt from an official page, long enough to wrap on a narrow phone screen without trouble." }];
  let confirmed = checked;
  let headcount = checked ? 4 : null;
  const sign = (name: string, role = "CLINIC") =>
    signoffs.push({ id: `00000000-0000-4000-8000-00000000006${signoffs.length}`, year: 2027, signed_by: name, signed_on: "2027-01-04", role, tables_version: version });
  signedBy.forEach((name) => sign(name));
  if (checked) {
    for (const key of [
      "fed.ss-wage-base", "fed.withholding-tables", "fed.publication-15", "fed.exempt-w4", "fed.futa-credit-reduction", "fed.form-941", "fed.form-940", "fed.form-945", "fed.form-945-lookback", "fed.w2-instructions",
      "fed.qualified-overtime", "fed.efw2", "fed.1099-nec-threshold", "fed.1099-nec-form", "fed.iris-columns", "fed.bank-holidays", "pay.agency-payment-details",
      "co.withholding-worksheet", "co.dr0004", "co.bracket-litigation", "co.year-end-filing", "co.ui-wage-base", "co.ui-surcharge", "co.ui-report-layout", "co.famli-premium",
      "co.famli-wage-cap", "co.minimum-wage", "co.overtime-order", "co.wage-act", "co.state-holidays", "local.boulder-minimum-wage", "den.head-tax", "den.head-tax-threshold", "den.tax-guide",
    ]) reviews.push({ key, year: 2027, result: "UNCHANGED", note: "", tables_version: version, reviewed_by: "Synthetic Avery", reviewed_on: "2027-01-03" });
  }
  const facts = (year: number) => ({
    year,
    signed_off: year === 2027 && signoffs.length >= 2,
    tables_version: year === 2027 && signoffs.length >= 2 ? version : null,
    latest_tables_version: year === 2027 && (reviews.length || signoffs.length) ? version : null,
    can_sign: year === 2027 && reviews.length > 0 && !signoffs.some((s) => s.signed_by === myName),
    reviews: year === 2027 ? reviews : [],
    signoffs: year === 2027 ? signoffs : [],
    voided_signoffs: [],
    findings: year === 2027 ? findings : [],
    closed_findings: [],
    clinic: {
      co_sui_rates: { base: rate, support: rate, solvency: rate },
      exempt_w4s: checked ? [] : [{ staff_id: staff, signed_on: "2026-03-01", ...(challenged ? { name: "Synthetic Casey" } : {}) }],
      federal_deposit_schedule: "MONTHLY",
      lookback_tax_cents: null,
      next_day_rule_tripped: false,
      famli_headcount: headcount === null ? null : { year, employees: headcount, recorded_on: "2027-01-03" },
      famli_employer_share_paid: false,
    },
    deposit_schedule_confirmed: confirmed ? { confirmed: true, schedule: "MONTHLY", confirmed_by: "Synthetic Avery", confirmed_at: now } : null,
    years_with_approved_paystubs: [],
    watcher_last_delivered_on: watcher ?? null,
  });

  // The real server function answers, over this in-memory database.
  const refuse = () => {
    throw dbError("42501", "Assigned manager access required");
  };
  const server = createLawHandler(
    world({
      now: new Date(now),
      role: who === "manager" ? "PAY_MANAGER" : "AUDITOR",
      handlers: {
        payroll_law_read: (a) => (who === "manager" ? facts(a.p_year as number) : refuse()),
        payroll_law_audit_read: (a) => facts(a.p_year as number),
        payroll_law_signoff: (a) => {
          sign(myName, who === "manager" ? "CLINIC" : "OUTSIDE_ACCOUNTANT");
          return { id: a.p_id, action: "law_signoff", year: a.p_year, signed_off: signoffs.length >= 2, tables_version: version };
        },
      },
    }).deps,
  );

  const sent: Sent[] = [];
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === app ? route.continue() : route.abort()));
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const name = path.split("/").pop()!;
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/rest/v1/profiles")
      return route.fulfill({ json: who === "manager" ? [{ id: me, first_name: "Synthetic", last_name: "Avery", full_name: myName, role: "ADMIN", is_active: true }] : [] });
    if (path === "/rest/v1/user_roles") return route.fulfill({ json: who === "manager" ? [{ role: "ADMIN" }] : [] });
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    const data = (body.p_data ?? {}) as Record<string, unknown>;
    if (path === "/functions/v1/payroll-law") {
      if (body.kind === "SIGN") sent.push({ name: "SIGN", body });
      const answer = await send(server, post(body));
      return route.fulfill({ status: answer.status, headers: { "access-control-allow-origin": "*" }, json: answer.json });
    }
    if (name === "payroll_read") return route.fulfill(who === "manager" ? { json: { can_pay: true } } : { status: 403, json: { message: "Not staff" } });
    if (name === "auditor_read") return route.fulfill({ json: { data: [] } });
    // A reply that is not the agreed shape, for the what's due page.
    if (name === "payroll_liabilities_read") return route.fulfill({ json: garbled ? { unexpected: true } : [] });
    if (name === "payroll_law_read") {
      const open = { id: "77777777-7777-4777-8777-777777777777", key: "fed.ss-wage-base", result: "UPDATED", note: "Synthetic new figure", reviewed_by: "Synthetic Blair", reviewed_on: "2027-01-03", can_decide: true };
      return route.fulfill({ json: { ...facts(body.p_year as number), ...(challenged ? { challenged: true, challenges: [open] } : {}) } });
    }
    if (name.startsWith("payroll_law_")) {
      sent.push({ name, body });
      if (name === "payroll_law_review_save") reviews.push({ note: "", ...data, reviewed_by: myName, reviewed_on: "2027-01-04" });
      if (name === "payroll_law_finding_close") findings = findings.filter((f) => f.id !== body.p_id);
      if (name === "payroll_law_confirm_save") {
        if (data.kind === "FAMLI_EMPLOYEE_COUNT") headcount = data.count as number;
        else confirmed = true;
      }
      return route.fulfill({ json: { id: body.p_id } });
    }
    return route.fulfill({ json: [] });
  });
  return sent;
}

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const headline = (page: Page, text: string | RegExp) => expect(page.getByRole("status").filter({ hasText: text })).toBeVisible({ timeout: 30_000 });
const signButton = (page: Page) => page.getByRole("button", { name: "Sign off 2027" });

test("a year needing checks: mark a value, record a change, close a finding", async ({ page }) => {
  const sent = await fixture(page);
  await page.goto(at("year/2027"));
  await headline(page, /2027 needs \d+ checks/);
  await expect(page.getByText(/Checked automatically: \d+ values/)).toBeVisible();
  await expect(signButton(page)).toBeDisabled();
  await expect(page.getByText(/Finish the \d+ open checks first\./)).toBeVisible();

  const wage = page.getByRole("listitem", { name: "Social Security wage base", exact: true });
  await expect(wage.getByText("The system uses: $192,300 a year")).toBeVisible();
  await expect(wage.getByRole("link", { name: /official page/ })).toHaveAttribute("target", "_blank");
  await wage.getByRole("button", { name: "Still correct" }).click();
  await page.getByText(/^Already checked: 1$/).click();
  await expect(page.getByRole("listitem", { name: "Social Security wage base", exact: true }).getByText(/Still correct, Synthetic Avery/)).toBeVisible();
  expect(sent[0].body.p_data).toEqual({ key: "fed.ss-wage-base", year: 2027, result: "UNCHANGED", tables_version: lawVersionFor(2027) });

  // Only the first agency with something open is unfolded.
  const futa = page.getByRole("listitem", { name: "FUTA credit reduction states" });
  await expect(futa).toBeHidden();
  await page.getByText(/^US Department of Labor \(\d+\)$/).click();
  await futa.getByRole("button", { name: "It changed" }).click();
  await expect(futa.getByText(/stops this year from being signed/)).toBeVisible();
  await expect(futa.getByRole("button", { name: "Save note" })).toBeDisabled();
  await futa.getByLabel("What changed? (one line)").fill("Synthetic change");
  await futa.getByRole("button", { name: "Save note" }).click();
  await expect(futa.getByText(/Changed, Synthetic Avery.*Synthetic change.*must be updated before signing/)).toBeVisible();
  await expect(futa.getByRole("button", { name: "Still correct" })).toBeVisible();
  expect(sent[1].body.p_data).toMatchObject({ result: "UPDATED", note: "Synthetic change" });
  await expect(futa.getByText("Saved. This is now on the Payroll page's waiting list and blocks signing until it is fixed.")).toBeVisible();
  await expect(futa.getByRole("button", { name: "Copy details" })).toBeVisible();

  const row = page.getByRole("listitem", { name: /Social Security and Medicare rates/ });
  await row.getByRole("button", { name: "Dismiss" }).click();
  await row.getByLabel("Why can this be dismissed?").fill("Synthetic reason");
  await row.getByRole("button", { name: "Dismiss it" }).click();
  await expect(row).toHaveCount(0);
  expect(sent[2]).toMatchObject({ name: "payroll_law_finding_close", body: { p_id: finding, p_status: "DISMISSED", p_reason: "Synthetic reason" } });
});

test("clinic items are confirmed in place", async ({ page }) => {
  const sent = await fixture(page);
  await page.goto(at("year/2027"));
  await expect(page.getByRole("link", { name: "Collect a new W-4" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("An employee's exempt W-4 must be renewed by 2027-02-16.")).toBeVisible();
  await expect(page.getByText(/Checked automatically/)).toBeVisible();
  await page.getByText(/^Checked automatically/).click();
  await expect(page.getByText("The automatic check has not reported yet.")).toBeVisible();
  await page.getByRole("button", { name: "Yes, confirm" }).click();
  await expect(page.getByText(/Confirmed by Synthetic Avery/)).toBeVisible();
  await page.getByLabel(/Employees reported to Colorado family leave/).fill("4");
  await page.getByRole("button", { name: "Save count" }).click();
  await expect(page.getByText("4 employees")).toBeVisible();
  expect(sent.map((s) => s.body.p_data)).toEqual([
    { year: 2027, kind: "FEDERAL_DEPOSIT_SCHEDULE", schedule: "MONTHLY" },
    { year: 2027, kind: "FAMLI_EMPLOYEE_COUNT", count: 4 },
  ]);
});

test("first sign-off, then the signer waits for someone else", async ({ page }) => {
  const sent = await fixture(page, { checked: true });
  await page.goto(at("year/2027"));
  await headline(page, "2027 needs 2 sign-offs");
  await signButton(page).click();
  await headline(page, "2027 needs 1 sign-off");
  await expect(signButton(page)).toBeDisabled();
  await expect(page.getByText("You already signed. A different person signs next.")).toBeVisible();
  expect(sent[0]).toMatchObject({ name: "SIGN", body: { kind: "SIGN", year: 2027 } });
});

test("second sign-off makes the year ready", async ({ page }) => {
  await fixture(page, { checked: true, signedBy: ["Synthetic Other"], watcher: "2027-01-02" });
  await page.goto(at("year/2027"));
  await page.getByText(/^Checked automatically/).click();
  await expect(page.getByText("The automatic check last reported on Jan 2, 2027.")).toBeVisible();
  await signButton(page).click();
  await headline(page, "2027 is ready");
  await expect(page.getByText(/Synthetic Avery.*\(Clinic\) signed on Jan 4, 2027/)).toBeVisible();
});

test("an open challenge and whose exempt W-4 it is show on the year page", async ({ page }) => {
  await fixture(page, { challenged: true });
  await page.goto(at("year/2027"));
  const open = page.getByRole("region", { name: "Reported changes" });
  await expect(open.getByText("Social Security wage base")).toBeVisible({ timeout: 30_000 });
  await expect(open.getByText("Reported as changed by Synthetic Blair on Jan 3, 2027: Synthetic new figure")).toBeVisible();
  await expect(open.getByRole("link", { name: "Check this change" })).toHaveAttribute("href", "/hub/team/payroll/approve/LAW_CHALLENGE/77777777-7777-4777-8777-777777777777");
  await expect(page.getByText("Synthetic Casey's exempt W-4 must be renewed by 2027-02-16.")).toBeVisible();
  expect(await fits(page)).toBe(true);
});

test("a year with no tables", async ({ page }) => {
  await fixture(page);
  await page.goto(at("year/2028"));
  await headline(page, "2028 tax numbers are not in the system yet");
  await expect(page.getByRole("button", { name: "Still correct" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign off 2028" })).toBeDisabled();
});

test("the home notice and the setup row lead to the year", async ({ page }) => {
  await fixture(page);
  await page.goto(at("entry"));
  await expect(page.getByRole("link", { name: /Tax year check.*2027 needs \d+ checks/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: /Get ready for 2027/ }).click();
  await headline(page, /2027 needs/);
});

test("the accountant reads the checks and only signs", async ({ page }) => {
  const sent = await fixture(page, { who: "accountant", checked: true, signedBy: ["Synthetic Avery"] });
  await page.goto(at("accountant"));
  const year = page.getByRole("region", { name: "2027 tax year check" });
  await expect(year.getByText(/Synthetic Avery.*\(Clinic\) signed on/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Still correct" })).toHaveCount(0);
  await year.getByRole("button", { name: "Sign off 2027" }).click();
  await expect(year.getByRole("heading", { name: "2027 is ready" })).toBeVisible();
  expect(sent.map((s) => s.name)).toEqual(["SIGN"]);
});

test("a reply that is not understood shows the usual error, not schema text", async ({ page }) => {
  await fixture(page, { garbled: true });
  await page.goto(at("due"));
  await expect(page.getByRole("alert")).toContainText("The app could not read the answer.", { timeout: 30_000 });
  await expect(page.getByRole("alert")).not.toContainText("invalid_type");
});

for (const width of [390, 768, 1024, 1440]) {
  test(`the tax year screens fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page);
    for (const [index, path] of ["year/2027", "year/2028", "entry", "accountant"].entries()) {
      await page.goto(at(path));
      await expect(page.getByText(/2027 needs|2028 tax numbers|Get ready/).first()).toBeVisible({ timeout: 30_000 });
      for (const summary of await page.locator("details:not([open]) > summary").all()) if (await summary.isVisible()) await summary.click();
      const changed = page.getByRole("button", { name: "It changed" }).first();
      if (await changed.isVisible()) await changed.click();
      expect(await fits(page), `${path} overflows`).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`${index}-${width}.png`), fullPage: true });
    }
  });
}


test("without two-step, the tax year screen offers it", async ({ page }) => {
  await fixture(page, { aal: "aal1" });
  await page.route("**/functions/v1/payroll-law", (route) => route.fulfill(twoStepFunctionRefusal));
  await page.goto(at("year/2027"));
  await expect(page.getByRole("link", { name: "Turn on two-step sign-in" })).toBeVisible({ timeout: 30_000 });
});
