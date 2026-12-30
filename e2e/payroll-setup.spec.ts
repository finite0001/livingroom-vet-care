import { expect, test, type Page } from "@playwright/test";
import { syntheticToken, twoStepRefusal } from "./fixtures/payroll-session";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const employee = "22222222-2222-4222-8222-222222222222";
const account = "33333333-3333-4333-8333-333333333333";
const second = "44444444-4444-4444-8444-444444444444";
const contractor = "55555555-5555-4555-8555-555555555555";
const now = "2027-01-04T15:00:00+00:00";
const base = "/hub/team/payroll";
const at = (path: string) => `/e2e/fixtures/payroll-setup/index.html?at=${encodeURIComponent(`${base}/${path}`)}`;

interface Sent {
  name: string;
  body: Record<string, unknown>;
}

/** A synthetic pay manager (or staff member) and an in-memory backend. Nothing leaves this browser. */
async function fixture(page: Page, manager = true, { aal = "aal2", factor = false, over = {} as Record<string, unknown> } = {}) {
  const me = manager ? actor : employee;
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: me, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: now,
    factors: factor ? [{ id: second, factor_type: "totp", status: "verified", created_at: now, updated_at: now }] : [] };
  const claims = { sub: me, exp, role: "authenticated", aud: "authenticated" };
  const session = {
    access_token: syntheticToken(claims, aal as "aal1" | "aal2"),
    refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user,
  };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const bank = (id: string, last: string, status: string, canConfirm: boolean) => ({
    account_id: id, staff_id: employee, name: "Synthetic Casey", last_four: last, account_type: "CHECKING", holder: "CONSUMER",
    hold_until: "2027-01-09", written_by: "Synthetic Casey", status, can_confirm: canConfirm,
  });
  const answers: Record<string, unknown> = {
    payroll_read: { me, can_pay: manager },
    public_clinic_details: {
      version: 1, name: "Synthetic Clinic", legal_name: "Synthetic Clinic LLC", phone: "(303) 555-0100", email: "synthetic@example.test",
      address: { street: "1 Synthetic Way", city: "Sample", state: "CO", postal_code: "80000" }, emergency_instructions: "Synthetic.",
      opening: { housecall: { status: "open", target: "" }, clinic: { status: "open", target: "" } },
    },
    payroll_employer_read: {
      version: 0, today: "2027-01-04", needs_setup: ["EIN", "DENVER_OPT"], settings: null, in_force_version: null,
      co_sui_today: { base: null, support: null, solvency: null }, co_sui_rates: [],
    },
    payroll_employer_filing_read: { version: 0, employer: null },
    payroll_safety_read: { version: 0, bank_hold_days: null, sensitive_retention_days: null, needs_setup: ["BANK_HOLD_DAYS", "SENSITIVE_RETENTION_DAYS"] },
    payroll_payment_setup_read: { version: 0, limits: null, originator: null, needs_setup: ["PAYMENT_LIMITS", "BANK_FILE_SETTINGS"], agencies: [] },
    payroll_accounting_mapping_read: { version: 0, accounts: null },
    payroll_staff_info_read: [{
      staff_id: employee, name: "Synthetic Casey Longname-Hyphenated", version: 0, first_name: null, middle_name: null, last_name: null, suffix: null,
      owner_or_officer: null, address: null, staff_group: null, workers_comp_class: null, retirement_plan_type: null,
    }],
    payroll_tax_profiles_read: [{ staff_id: employee, active: true, profile: null }],
    payroll_tax_profile_read: { staff_id: employee, today: "2027-01-04", forms: [] },
    payroll_sensitive_read: [],
    payroll_bank_accounts_read: [bank(account, "1111", "UNCONFIRMED", manager), bank(second, "2222", "IN_USE", false)],
    payroll_pay_split_read: [],
    payroll_denver_other_employer_read: [],
    payroll_setup_registrations_read: [],
    payroll_second_people_read: [],
    payroll_deductions_read: [],
    payroll_notices_read: manager ? [] : [{ id: second, kind: "BANK_ACCOUNT_CHANGED", seen_at: null, created_at: now, details: { last_four: "1111", by_you: false, by: "Synthetic Avery" } }],
    payroll_contractors_read: [{
      contractor_id: contractor, version: 1, name: "Synthetic Relief Vet", outside_us: false, active: true, entity_type: "INDIVIDUAL",
      tax_form: null, tax_form_on: null, tin_status: "MISSING", gave_ssn: false, backup_withholding: true, services_outside_us_confirmed_on: null,
      first_work_date: null, new_hire_reported: false, address: null, paid_this_year_cents: 0,
    }],
  };
  Object.assign(answers, over);
  const sent: Sent[] = [];
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === app ? route.continue() : route.abort()));
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const name = path.split("/").pop()!;
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/rest/v1/profiles")
      return route.fulfill({ json: [{ id: me, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role: "ADMIN", is_active: true }] });
    if (path === "/rest/v1/user_roles") return route.fulfill({ json: [{ role: "ADMIN" }] });
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    if (path === "/functions/v1/payroll-sensitive") {
      const body = route.request().postDataJSON();
      sent.push({ name, body });
      return route.fulfill({ json: { staffId: body.staffId, kind: body.kind, last4: "6789" }, headers: { "access-control-allow-origin": "*" } });
    }
    if (name in answers) return route.fulfill({ json: answers[name] });
    if (name.startsWith("payroll_")) {
      sent.push({ name, body: route.request().postDataJSON() });
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ json: [] });
  });
  return sent;
}

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const screens = [
  "setup", "setup?step=employer", "setup?step=accounts", "setup?step=choices", "setup?step=rates", "setup?step=agencies", "setup?step=safety", "setup?step=books",
  "setup?step=registrations", "people-setup", `people-setup?person=${employee}`, "my-details", "contractors", `contractors?contractor=${contractor}`,
];

for (const width of [390, 768, 1024, 1440]) {
  test(`every setup screen fits at ${width}px`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 900 });
    await fixture(page);
    for (const [index, screen] of screens.entries()) {
      const [path, query] = screen.split("?");
      await page.goto(at(query ? `${path}?${query}` : path));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/^Loading /)).toHaveCount(0);
      await expect(page.getByRole("alert")).toHaveCount(0);
      for (const summary of await page.locator("details:not([open]) > summary").all()) if (await summary.isVisible()) await summary.click();
      expect(await fits(page), `${screen} overflows`).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`${index}-${width}.png`), fullPage: true });
    }
  });
}

test("the checklist says what is missing and links to it", async ({ page }) => {
  await fixture(page);
  await page.goto(at("setup"));
  await expect(page.getByRole("link", { name: /Colorado unemployment rates.*Needs setup/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: /Each person's payroll details.*Waiting for a second person/ })).toBeVisible();
  await page.getByRole("link", { name: /Colorado unemployment rates/ }).click();
  await page.getByLabel("Base rate (%)").fill("1.53");
  await page.getByLabel("Where these came from").fill("Synthetic notice");
  await page.getByLabel("First payday covered").fill("2027-01-01");
  await expect(page.getByRole("link", { name: "Back", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save and next" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Paying the tax offices" })).toBeVisible();
});

test("line 2 of the Colorado form must be answered; blank and zero are sent differently", async ({ page }) => {
  const sent = await fixture(page);
  await page.goto(at(`people-setup?person=${employee}`));
  await page.getByRole("heading", { name: "Tax forms" }).click();
  await page.getByLabel("What did they give you?").selectOption("DR0004");
  await page.getByRole("button", { name: "Save forms" }).click();
  await expect(page.getByRole("alert")).toHaveText("Say whether line 2 was left blank or has a number.");
  await page.getByLabel("They left line 2 blank").check();
  await page.getByRole("button", { name: "Save forms" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await page.getByLabel("What did they give you?").selectOption("DR0004");
  await page.getByLabel("They wrote a number (0 counts)").check();
  await page.getByLabel("The number on line 2 ($ a year)").fill("0");
  await page.getByRole("button", { name: "Save forms" }).click();
  await expect.poll(() => sent.length).toBe(2);
  const forms = sent.map((s) => (s.body.p_data as { dr0004: unknown }).dr0004);
  expect(forms[0]).toMatchObject({ line2Blank: true, annualAllowanceCents: null });
  expect(forms[1]).toMatchObject({ line2Blank: false, annualAllowanceCents: 0 });
  expect(sent[0].body.p_id).not.toBe(sent[1].body.p_id);
});

test("numbers are masked, sent only to the server function, and cleared", async ({ page }) => {
  const sent = await fixture(page, false);
  await page.goto(at("my-details"));
  await expect(page.getByText(/changed your bank account ending 1111/)).toBeVisible({ timeout: 30_000 });
  const routing = page.getByLabel("Routing number", { exact: true });
  // The first thing still to do is open; the bank account may be further down.
  if (!(await routing.isVisible())) await page.getByRole("heading", { name: "Bank account" }).click();
  await expect(routing).toHaveAttribute("type", "password");
  await expect(routing).toHaveAttribute("autocomplete", "off");
  await routing.fill("000111222");
  await page.getByLabel("Account number", { exact: true }).fill("987654321");
  await page.getByLabel("Account number again").fill("987654321");
  await page.getByRole("button", { name: "Save bank account" }).click();
  await expect(page.getByRole("status").filter({ hasText: "must confirm it" })).toBeVisible();
  for (const label of ["Routing number", "Account number", "Account number again"]) await expect(page.getByLabel(label, { exact: true })).toHaveValue("");
  expect(sent.map((s) => s.name)).toEqual(["payroll-sensitive"]);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]))).not.toContain("987654321");
  await expect(page.getByRole("button", { name: "I checked this with them" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "This is not mine" })).toBeVisible();
});

test("a second pay manager confirms a bank account", async ({ page }) => {
  const sent = await fixture(page);
  await page.goto(at(`people-setup?person=${employee}`));
  await page.getByRole("heading", { name: "Bank account" }).click();
  await page.getByRole("button", { name: "I checked this with them" }).click();
  await expect.poll(() => sent.at(-1)?.body.p_decision).toBe("CONFIRMED");
});

test("staff are pointed to their own details", async ({ page }) => {
  await fixture(page, false);
  await page.goto(at("setup"));
  await expect(page.getByText("Only a pay manager can set this up.")).toBeVisible({ timeout: 30_000 });
});

// ---------- States added with the server's newest replies ----------

async function look(page: Page, name: string) {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await fits(page), `${name} at ${width}px`).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

const staffInfo = (address: unknown) => [{
  staff_id: employee, name: "Synthetic Casey", version: 3, first_name: "Synthetic", middle_name: null, last_name: "Casey", suffix: null,
  owner_or_officer: false, address, staff_group: "ALL", workers_comp_class: null, retirement_plan_type: null,
}];

test("staff save their own mailing address", async ({ page }) => {
  const sent = await fixture(page, false, { over: { payroll_staff_info_read: staffInfo(null) } });
  await page.route("**/rest/v1/rpc/payroll_my_address_save", (route) => {
    sent.push({ name: "payroll_my_address_save", body: route.request().postDataJSON() });
    return route.fulfill({ json: { staff_id: employee, version: 4 } });
  });
  await page.goto(at("my-details"));
  const street = page.getByLabel("Street address");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
  const section = page.getByRole("heading", { name: "5. Name and mailing address" });
  await expect(section).toBeVisible();
  if (!(await street.isVisible())) await section.click();
  await street.fill("2 Synthetic Lane");
  await page.getByLabel("City").fill("Sample");
  await page.getByLabel("State (2 letters)").fill("co");
  await page.getByLabel("ZIP code").fill("80000");
  await look(page, "own-address");
  await page.getByRole("button", { name: "Save address" }).click();
  await expect.poll(() => sent.find((s) => s.name === "payroll_my_address_save")?.body).toEqual({
    p_address: { deliveryAddress: "2 Synthetic Lane", city: "Sample", state: "CO", zip: "80000" }, p_version: 3,
  });
});

for (const [factor, role] of [[false, "link"], [true, "button"]] as const) {
  test(`own address waits for two-step sign-in (${factor ? "app set up" : "no app yet"})`, async ({ page }) => {
    await fixture(page, false, { aal: "aal1", factor, over: { payroll_staff_info_read: staffInfo(null) } });
    await page.goto(at("my-details"));
    await expect(page.getByRole(role, { name: factor ? "Enter your code" : "Turn on two-step sign-in" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Save address" })).toHaveCount(0);
    await expect(page.getByRole(role, { name: factor ? "Enter your code" : "Turn on two-step sign-in" })).toHaveCount(1);
    await look(page, `own-address-two-step-${factor ? "code" : "setup"}`);
  });
}

const employer = (lookback: Record<string, number> | null) => ({
  version: 2, today: "2027-01-04", needs_setup: [], in_force_version: 2,
  settings: {
    effective_from: "2027-01-01", federal_deposit_schedule: "MONTHLY", pay_periods_per_year: 26, famli_employer_share_paid: false,
    co_withholding_frequency: "QUARTERLY", denver_opt_enabled: false, denver_opt_frequency: null, ein: null, co_withholding_account: null,
    co_ui_account: null, co_famli_account: null, form_945_lookback: lookback,
  },
  co_sui_today: { base: null, support: null, solvency: null }, co_sui_rates: [],
});
const lookbackLabel = "Total backup withholding reported on Form 945 for 2025. Enter 0 if you did not file one.";

for (const [typed, saved] of [["0", { "2027": 0 }], ["", {}]] as const) {
  test(`Form 945: ${typed ? "0 is an answer" : "blank stays not entered"}`, async ({ page }) => {
    const sent = await fixture(page, true, { over: { payroll_employer_read: employer(null) } });
    await page.goto(at("setup?step=choices"));
    const card = page.getByRole("region", { name: "Form 945 lookback" });
    await expect(card.getByLabel(lookbackLabel)).toHaveValue("", { timeout: 30_000 });
    await look(page, "form-945");
    await card.getByLabel(lookbackLabel).fill(typed);
    await expect(card.getByLabel("Takes effect")).toHaveCount(0);
    await card.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(() => sent.find((s) => s.name === "payroll_employer_save")?.body.p_data).toMatchObject({ federal_deposit_schedule: "MONTHLY", effective_from: "2027-01-01", reason: "Form 945 lookback" });
    expect((sent[0].body.p_data as { form_945_lookback: unknown }).form_945_lookback).toEqual(saved);
  });
}

test("Form 945: a saved 0 shows as 0, and nobody is asked without backup withholding", async ({ page }) => {
  await fixture(page, true, { over: { payroll_employer_read: employer({ "2027": 0 }) } });
  await page.goto(at("setup?step=choices"));
  await expect(page.getByLabel(lookbackLabel)).toHaveValue("0.00", { timeout: 30_000 });
  await page.route("**/rest/v1/rpc/payroll_contractors_read", (route) => route.fulfill({ json: [] }));
  await page.reload();
  await expect(page.getByRole("region", { name: "Tax choices" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel(lookbackLabel)).toHaveCount(0);
});

test("garnishment: the order's limit must be answered, and each answer is sent", async ({ page }) => {
  const sent = await fixture(page);
  await page.goto(at(`people-setup?person=${employee}`));
  await page.getByRole("heading", { name: "Regular deductions" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Add a deduction" }).click();
  await page.getByLabel("Kind").selectOption("GARNISHMENT");
  await page.getByLabel("Name on the pay stub").fill("Synthetic order");
  await page.getByLabel("Dollars each paycheck").fill("50");
  await page.getByLabel("Short code for who receives it").fill("SYNTHETIC");
  await page.getByLabel("Why it is changing").fill("Synthetic order received");
  const question = page.getByLabel("Does the order limit how much of each paycheck can be taken?");
  const save = page.getByRole("button", { name: "Save deductions" });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("Answer whether the order limits each paycheck.");
  expect(sent).toHaveLength(0);
  await look(page, "garnishment-unanswered");
  await question.selectOption("PERCENT");
  await page.getByLabel("Percent of take-home pay the order allows").fill("25");
  await look(page, "garnishment-percent");
  await save.click();
  await expect.poll(() => sent.length).toBe(1);
  await question.selectOption("NONE");
  await save.click();
  await expect.poll(() => sent.length).toBe(2);
  const lines = sent.map((s) => (s.body.p_data as { lines: Record<string, unknown>[] }).lines[0]);
  expect(lines[0]).toMatchObject({ kind: "GARNISHMENT", cents: 5000, maxDisposableBasisPoints: 2500 });
  expect(lines[0]).not.toHaveProperty("noPercentageLimit");
  expect(lines[1]).toMatchObject({ noPercentageLimit: true });
  expect(lines[1]).not.toHaveProperty("maxDisposableBasisPoints");
});


for (const [screen, path] of [["the setup checklist", "setup"], ["a setup step", "setup?step=choices"], ["staff payroll details", "people-setup"], ["contractors", "contractors"]] as const) {
  test(`without two-step, ${screen} offers it`, async ({ page }) => {
    await fixture(page, true, { aal: "aal1" });
    await page.route("**/rest/v1/rpc/payroll_**", (route) =>
      route.request().url().endsWith("/payroll_read") ? route.fallback() : route.fulfill(twoStepRefusal));
    const [name, query] = path.split("?");
    await page.goto(at(query ? `${name}?${query}` : name));
    // Where the server would not load the page at all, someone with no authenticator is led straight to setting one up.
    await expect(page.getByRole("heading", { name: "Two-step setup page" })).toBeVisible({ timeout: 30_000 });
  });
}

test("state account numbers: a changed number is shown first, and a saved bad one needs a fix", async ({ page }) => {
  const read = employer({});
  const sent = await fixture(page, true, { over: { payroll_employer_read: { ...read, settings: { ...read.settings, co_ui_account: "1234" } } } });
  await page.goto(at("setup?step=accounts"));
  const ui = page.getByLabel("Colorado unemployment account");
  const withholding = page.getByLabel("Colorado withholding account");
  await expect(page.getByText(/^Needs a fix\. The unemployment account number must be 8 digits/)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("What changed").fill("Synthetic numbers");
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByRole("alert")).toContainText("must be 8 digits");
  expect(sent).toHaveLength(0);
  await ui.fill("123456.12-1");
  await expect(page.getByText("Colorado filings will use 01234561. Check this against your letter.")).toBeVisible();
  await withholding.fill("12345678-0001");
  await expect(page.getByText("Colorado filings will use 12345678. Check this against your letter.")).toBeVisible();
  await look(page, "state-accounts");
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect.poll(() => sent.find((s) => s.name === "payroll_employer_save")?.body.p_data).toMatchObject({
    co_ui_account: "01234561", co_withholding_account: "12345678-0001", co_famli_account: null,
  });
});
