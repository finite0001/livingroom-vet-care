// The last backend rules, on the real app's own routes: two-step for staff reads, the accountant's order of asking,
// contractors paid another way, downloaded payment files, proposed safety settings and the accountant's refusals.
import { expect, test, type Page } from "@playwright/test";
import { syntheticToken, twoStepRefusal, type Assurance } from "./fixtures/payroll-session";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const employee = "22222222-2222-4222-8222-222222222222";
const periodId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const fileId = "55555555-5555-4555-8555-555555555555";
const factorId = "66666666-6666-4666-8666-666666666666";
const now = "2027-01-11T15:00:00+00:00";
const hash = "a".repeat(64);

type Who = "manager" | "staff" | "accountant";
type Reply = { status?: number; json: unknown } | undefined;
interface Options {
  who?: Who;
  aal?: Assurance;
  enrolled?: boolean;
  /** Answers by database or server function name. */
  answer?: (name: string, body: Record<string, unknown>) => Reply;
  /** The browser clock. */
  today?: string;
}

const nobody = { can_pay: false, staff: [], rates: [], bonuses: [], benefits: [], periods: [], cycles: [], results: [] };

async function fixture(page: Page, { who = "manager", aal = "aal2", enrolled = true, answer, today = now }: Options = {}) {
  await page.clock.setFixedTime(new Date(today));
  const state = { aal: aal as string, calls: [] as { name: string; body: Record<string, unknown> }[] };
  const exp = Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000);
  const user = {
    id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: now,
    factors: enrolled ? [{ id: factorId, factor_type: "totp", status: "verified", friendly_name: "Authenticator app", created_at: now, updated_at: now }] : [],
  };
  const session = () => ({
    access_token: syntheticToken({ sub: actor, exp, role: "authenticated", aud: "authenticated" }, state.aal as Assurance),
    refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user,
  });
  await page.addInitScript((value) => {
    if (!localStorage.getItem("sb-127-auth-token")) localStorage.setItem("sb-127-auth-token", JSON.stringify(value));
  }, session());
  const role = who === "manager" ? "ADMIN" : "STAFF";
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === app ? route.continue() : route.abort()));
  await page.route(`${backend}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value, headers: cors });
    const body = (request.method() === "POST" ? request.postDataJSON() : null) ?? {};
    if (path === "/auth/v1/user") return json(user);
    if (path === "/auth/v1/token") return json(session());
    if (path === `/auth/v1/factors/${factorId}/challenge`) return json({ id: "challenge", type: "totp", expires_at: exp });
    if (path === `/auth/v1/factors/${factorId}/verify`) {
      state.aal = "aal2";
      return json(session());
    }
    if (path === "/rest/v1/profiles") return json(who === "accountant" ? [] : [{ id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role, is_active: true }]);
    if (path === "/rest/v1/user_roles") return json(who === "accountant" ? [] : [{ role }]);
    const name = path.split("/").pop()!;
    if (path.startsWith("/rest/v1/rpc/") || path.startsWith("/functions/v1/")) state.calls.push({ name, body });
    const given = answer?.(name, body);
    if (given) return json(given.json, given.status);
    // As the database does: a pay period is refused without the code. The two older reads answer with the
    // manager's own rows only and say that the rest was left out.
    const partial = who === "manager" && state.aal !== "aal2";
    if (partial && name === "payroll_period") return json(twoStepRefusal.json, 403);
    if (name === "payroll_read")
      return json({
        me: actor, can_pay: who === "manager", two_step_needed: partial, can_close: who === "manager", can_submit: who === "manager",
        staff: partial ? [] : [{ id: employee, name: "Synthetic Casey", active: true }],
        provider: null, matches: [], periods: [], adjustments: [], reimbursements: [],
      });
    if (name === "people_read") return json({ ...nobody, can_pay: who === "manager", two_step_needed: partial, staff: [{ id: employee, name: "Synthetic Casey" }] });
    if (name === "inbox_unread_totals") return json([{ unread_conversations: 0, unread_messages: 0 }]);
    if (name === "payroll_employer_read") return json({ needs_setup: [], settings: null, co_sui_today: { base: null, support: null, solvency: null } });
    if (name === "payroll_tax_profile_read") return json({ staff_id: actor, today: "2027-01-11", forms: [] });
    if (name === "payroll_staff_info_read") return json([]);
    return json([]);
  });
  return state;
}

const gate = (page: Page) => page.getByText("Enter the code from your authenticator app to open this page.");
const enterCode = async (page: Page) => {
  await page.getByRole("button", { name: "Enter your code" }).click();
  await page.getByLabel("6-digit code").fill("123456");
  await page.getByRole("button", { name: "Confirm" }).click();
};
const failedLoad = (page: Page) => page.getByText(/could not (be )?load/i);

test.describe.configure({ timeout: 120_000 });

const screens = ["/hub/team/payroll", "/hub/team/people", "/hub/team/payroll/more", "/hub/team/payroll/setup"];

for (const path of screens) {
  test(`aal1: ${path} asks for the code, then loads`, async ({ page }) => {
    const state = await fixture(page, { aal: "aal1" });
    await page.goto(path);
    await expect(gate(page)).toBeVisible({ timeout: 60_000 });
    await expect(failedLoad(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Enter your code" })).toHaveCount(1);
    const before = state.calls.length;
    await enterCode(page);
    await expect(gate(page)).toHaveCount(0, { timeout: 30_000 });
    expect(state.calls.slice(before).some((c) => c.name === "payroll_read" || c.name === "people_read")).toBe(true);
  });

  test(`aal2: ${path} loads with no code asked`, async ({ page }) => {
    const state = await fixture(page);
    await page.goto(path);
    await expect.poll(() => state.calls.some((c) => c.name === "payroll_read" || c.name === "people_read"), { timeout: 60_000 }).toBe(true);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(gate(page)).toHaveCount(0);
  });

  test(`aal1 with no authenticator: ${path} leads to setup`, async ({ page }) => {
    await fixture(page, { aal: "aal1", enrolled: false });
    await page.goto(path);
    await expect(page).toHaveURL(/\/hub\/account\/two-step$/, { timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Set up" })).toBeVisible();
  });
}

test("aal1: a manager still opens their own pay details", async ({ page }) => {
  await fixture(page, { aal: "aal1" });
  await page.goto("/hub/team/payroll/my-details");
  await expect(page.getByText("2. Tax forms (federal and Colorado)")).toBeVisible({ timeout: 60_000 });
  await expect(gate(page)).toHaveCount(0);
});

test("a pay rate refused for want of the code is kept and saved after it", async ({ page }) => {
  let verified = false;
  const state = await fixture(page, {
    aal: "aal1",
    answer: (name, body) => {
      // The list was loaded; only the save is refused.
      if (name === "people_read") return { json: { ...nobody, can_pay: true, two_step_needed: false, staff: [{ id: employee, name: "Synthetic Casey" }] } };
      if (name !== "people_command") return undefined;
      if (!verified) return { status: 403, json: twoStepRefusal.json };
      return { json: { id: body.p_id, action: body.p_action } };
    },
  });
  await page.goto("/hub/team/people");
  await page.getByRole("button", { name: "Pay & payroll" }).click({ timeout: 60_000 });
  const form = page.locator("form", { hasText: "Record a pay rate or raise" });
  await form.getByLabel("Employee").selectOption(employee);
  await form.getByLabel("Effective date").fill("2027-02-01");
  await form.getByLabel("Amount (USD)").fill("21.50");
  await form.getByLabel("Basis").selectOption("HOURLY");
  await form.getByLabel("Reason / approval").fill("Synthetic raise");
  await form.getByRole("button", { name: "Save" }).click();
  await form.getByRole("button", { name: "Enter your code" }).click();
  verified = true;
  await page.getByLabel("6-digit code").fill("123456");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(form.getByText("Code accepted.", { exact: false })).toBeVisible();
  await expect(form.getByLabel("Amount (USD)")).toHaveValue("21.50");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByText("Saved.")).toBeVisible();
  const saves = state.calls.filter((c) => c.name === "people_command");
  expect(saves).toHaveLength(2);
  // The same request both times, so it cannot be recorded twice.
  expect(saves[1].body).toEqual(saves[0].body);
});

test("aal1: ordinary staff still open their own pay details", async ({ page }) => {
  const state = await fixture(page, { who: "staff", aal: "aal1" });
  await page.goto("/hub/team/payroll/my-details");
  await expect(page.getByText("2. Tax forms (federal and Colorado)")).toBeVisible({ timeout: 60_000 });
  await expect(gate(page)).toHaveCount(0);
  expect(state.calls.some((c) => c.name === "payroll_read")).toBe(true);
});

/** The accountant's reads: `refuse` names a resource the grant does not cover. */
const records = (aal: () => string, refuse: Record<string, string> = {}) => (name: string, body: Record<string, unknown>): Reply => {
  if (name !== "auditor_read") return undefined;
  if (aal() !== "aal2") return { status: 403, json: twoStepRefusal.json };
  const resource = body.p_resource as string;
  if (refuse[resource]) return { status: 403, json: { code: "42501", message: refuse[resource] } };
  if (resource === "audit_verify") return { json: { resource, data: { ok: true, first_bad_seq: null, rows: 1 } } };
  if (resource === "audit") return { json: { resource, data: { rows: [], next_before: null } } };
  if (resource === "liabilities" || resource === "runs" || resource === "stubs") return { json: { resource, data: [] } };
  return { json: { resource, data: [] } };
};
const accountantPage = "/hub/team/payroll/accountant";

for (const aal of ["aal1", "aal2"] as const) {
  test(`${aal}: an accountant makes no staff call`, async ({ page }) => {
    let level: string = aal;
    const state = await fixture(page, { who: "accountant", aal, answer: (n, b) => records(() => level)(n, b) });
    await page.goto(accountantPage);
    if (aal === "aal1") {
      await expect(page.getByRole("button", { name: "Enter your code" })).toBeVisible({ timeout: 60_000 });
      expect(state.calls.filter((c) => c.name === "payroll_read")).toEqual([]);
      level = "aal2";
      await enterCode(page);
    }
    await expect(page.getByLabel("Show", { exact: true })).toBeVisible({ timeout: 60_000 });
    expect(state.calls.filter((c) => c.name === "payroll_read")).toEqual([]);
  });

  test(`${aal}: a manager on the accountant's page is asked about a grant first`, async ({ page }) => {
    const state = await fixture(page, {
      aal,
      answer: (name) => (name === "auditor_read" ? { status: 403, json: { code: "42501", message: "Auditor access is separate from staff access" } } : undefined),
    });
    await page.goto(accountantPage);
    if (aal === "aal1") {
      await expect(gate(page)).toBeVisible({ timeout: 60_000 });
      await enterCode(page);
    }
    await expect(page.getByLabel("Show", { exact: true })).toBeVisible({ timeout: 60_000 });
    const order = state.calls.map((c) => c.name).filter((n) => n === "auditor_read" || n === "payroll_read");
    expect(order[0]).toBe("auditor_read");
    expect(order).toContain("payroll_read");
  });
}

test("a part the grant does not cover shows the server's sentence, not a failed load", async ({ page }) => {
  await fixture(page, { who: "accountant", answer: records(() => "aal2", { payment_files: "Your access does not include the employer's account numbers" }) });
  await page.goto(accountantPage);
  await page.getByLabel("Show", { exact: true }).selectOption("files", { timeout: 60_000 });
  // (The year checks above are not answered by this mock, so only the files' own part is looked at.)
  await expect(page.getByRole("alert").filter({ hasText: "does not include the employer's account numbers" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Payment files.*could not/i)).toHaveCount(0);
});

const run = (kind: string) => ({
  period_id: periodId,
  run: { id: runId, kind, content_hash: hash, frozen_by: employee, frozen_by_name: "Synthetic Blair", content: { payday: "2027-01-15" } },
  approval: { approved_by_name: "Synthetic Riley", approved_at: now }, changed: false, change_problem: null, can_approve: false, problem: null, setup_checks: [], sent_back: null,
});
const payments = (over: Record<string, unknown>) => ({
  run_id: runId, payment_started: false, sending_again: [], files: [], sent_back: null, payment_complete: false, outstanding: [], methods: [], can_approve: false, approve_problem: null,
  approval: { batch_hash: hash, total_cents: 68000, approved_by: "Synthetic Riley", approved_at: now }, ...over,
});
const calculated = { status: "CALCULATED", stored: true, runId, payday: "2027-01-15", totals: { people: 0, grossCents: 0, employeeTaxCents: 0, deductionCents: 0, reimbursementCents: 0, netCents: 0, employerTaxCents: 0 }, warnings: [], owed: [], people: [] };
const preview = (list: unknown[]) => ({
  kind: "PAYMENTS_PREVIEW", runId, payday: "2027-01-15", batchHash: hash, totalCents: 68000, approval: "CURRENT", sendingAgain: false, payments: list, internationalTransfers: [], problems: [],
});

test("a contractor paid another way is recorded after a confirm step", async ({ page }) => {
  let paid = false;
  const owed = { payee_id: employee, payee_kind: "CONTRACTOR", name: "Synthetic Contractor", payment_id: "bill-2", amount_cents: 15200, problem: "NOT_RECORDED", reason: "Not recorded as paid" };
  const record = (over: Record<string, unknown>) => ({
    id: fileId, payment_id: "abroad-1", payee_name: "Synthetic Abroad", amount_cents: null, currency: "EUR", amount_minor_units: 12550, paid_on: "2027-01-07", reference: "",
    recorded_by: "Synthetic Avery", recorded_at: now, undone_by: null, undone_at: null, undone_reason: null, ...over,
  });
  let undone = false;
  const records = () => [
    record(undone ? { undone_by: "Synthetic Avery", undone_at: now, undone_reason: "Synthetic: wrong day" } : {}),
    record({ id: periodId, payment_id: "bill-0", payee_name: "Synthetic Earlier", amount_cents: 5000, currency: null, amount_minor_units: null, undone_by: "Synthetic Avery", undone_at: now }),
  ];
  const state = await fixture(page, {
    answer: (name, body) => {
      if (name === "payroll_approval_read") return { json: run("US_CONTRACTOR") };
      if (name === "payroll-calculate") return { json: calculated };
      if (name === "payroll_payments_read") return { json: payments({ outstanding: paid ? [] : [owed], outside_payments: records() }) };
      if (name === "payroll-files") return { json: preview([]) };
      if (name === "payroll_outside_payment_save") {
        if (body.p_paid_on === null) undone = true;
        else paid = true;
        return { json: { id: body.p_id, action: "outside_payment" } };
      }
      return undefined;
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  const form = page.getByRole("form", { name: "Record Synthetic Contractor as paid" });
  await expect(form.getByText("Synthetic Contractor, $152.00")).toBeVisible({ timeout: 60_000 });
  await form.getByLabel("Day paid").fill("2027-01-08");
  await form.getByLabel(/Confirmation or reference/).fill("Synthetic ref");
  await form.getByRole("button", { name: "Record as paid" }).click();
  expect(state.calls.filter((c) => c.name === "payroll_outside_payment_save")).toEqual([]);
  await form.getByRole("button", { name: "Yes, record it" }).click();
  await expect(form).toHaveCount(0);
  expect(state.calls.find((c) => c.name === "payroll_outside_payment_save")?.body).toEqual({
    p_id: expect.any(String), p_run: runId, p_payment: "bill-2", p_paid_on: "2027-01-08", p_reference: "Synthetic ref",
  });

  const list = page.getByRole("list", { name: "Recorded payments" });
  await expect(list.getByText("Synthetic Abroad, €125.50 EUR")).toBeVisible();
  await expect(list.getByText("Replaced by a later record.")).toBeVisible();
  await expect(list.getByText("Undo this record")).toHaveCount(1);
  await list.getByText("Undo this record").click();
  const undo = list.getByRole("button", { name: "Undo: it is owed again" });
  await expect(undo).toBeDisabled();
  await list.getByLabel("Why is this record wrong? No account numbers.").fill("Synthetic: wrong day");
  await undo.click();
  await expect(list.getByText("Undone by Synthetic Avery: Synthetic: wrong day")).toBeVisible();
  expect(state.calls.filter((c) => c.name === "payroll_outside_payment_save")[1].body).toEqual({
    p_id: expect.any(String), p_run: runId, p_payment: "abroad-1", p_paid_on: null, p_reason: "Synthetic: wrong day",
  });
});

test("a downloaded file is replaced or cancelled only after \"It was not uploaded\"", async ({ page }) => {
  const file = {
    id: fileId, kind: "BANK_FILE", created_at: now, created_by: "Synthetic Avery", replaced: false, items: [], status: "MADE", sent_on: null,
    handouts: [{ handed_to: "Synthetic Avery", handed_at: now }], handed_out: "This file was given to Synthetic Avery on January 11. Check that it was not sent to the bank, then confirm",
  };
  const state = await fixture(page, {
    answer: (name, body) => {
      if (name === "payroll_approval_read") return { json: run("REGULAR") };
      if (name === "payroll-calculate") return { json: calculated };
      if (name === "payroll_payments_read") return { json: payments({ files: [file], payment_started: true }) };
      if (name === "payroll_file_void") return { json: { id: fileId, action: "void" } };
      if (name === "payroll-files")
        return body.kind === "BANK_FILE"
          ? { json: { kind: "BANK_FILE", runId, sha256: hash, file: { name: "synthetic.ach", contentType: "text/plain", base64: "U1lOVEhFVElD" } } }
          : { json: preview([{ idempotencyKey: "one", payeeId: employee, payeeName: "Synthetic Casey", method: "ACH", accountLast4: "0000", amountCents: 68000, effectiveDate: "2027-01-15" }]) };
      return undefined;
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  await page.getByText("Cancel this file").click({ timeout: 60_000 });
  const cancel = page.getByRole("button", { name: "Cancel file" });
  const ask = page.getByRole("group", { name: "Was it uploaded to the bank?" });
  await expect(ask.getByText(/Downloaded by Synthetic Avery on Jan 11/)).toBeVisible();
  await page.getByLabel("Why was it not sent? No account numbers.").fill("Synthetic reason");
  await expect(cancel).toBeDisabled();
  await ask.getByRole("button", { name: "It was uploaded, or I am not sure" }).click();
  await expect(cancel).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("people could be paid twice");
  await ask.getByRole("button", { name: "It was not uploaded" }).click();
  await cancel.click();
  await expect.poll(() => state.calls.find((c) => c.name === "payroll_file_void")?.body).toEqual({ p_file: fileId, p_reason: "Synthetic reason", p_confirm: true });

  await page.goto(`/hub/team/payroll/run/${runId}`);
  await page.getByText("Make the file again").click({ timeout: 60_000 });
  await page.getByLabel("Why? No account numbers.").fill("Synthetic lost copy");
  const again = page.getByRole("button", { name: "Download again" });
  await expect(again).toBeDisabled();
  await page.getByRole("group", { name: "Was it uploaded to the bank?" }).getByRole("button", { name: "It was not uploaded" }).click();
  await again.click();
  await expect.poll(() => state.calls.find((c) => c.name === "payroll-files" && c.body.kind === "BANK_FILE")?.body).toEqual({
    kind: "BANK_FILE", runId, batchHash: hash, replaceReason: "Synthetic lost copy", notSent: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("a saved safety change waits for a second person, beside the values in force", async ({ page }) => {
  const setup = { version: 1, limits: null, originator: null, bank_lead_days: 2, transfer_service: null, handout_hold_minutes: null };
  const state = await fixture(page, {
    answer: (name) => {
      if (name === "payroll_safety_read")
        return { json: { version: 2, bank_hold_days: 3, sensitive_retention_days: 30, two_step_required: true, needs_setup: [], pending: { version: 2, bank_hold_days: 1, sensitive_retention_days: 1, saved_by: "Synthetic Avery", saved_at: now, can_decide: false } } };
      if (name === "payroll_payment_setup_read") return { json: { ...setup, status: "IN_USE", in_use: setup, needs_setup: [], agencies: [] } };
      if (name === "payroll_safety_decide" || name === "payroll_payment_setup_save") return { json: {} };
      return undefined;
    },
  });
  await page.goto("/hub/team/payroll/setup?step=safety");
  await expect(page.getByText("In force now: changed bank accounts wait 3 days; numbers are kept 30 days after someone leaves.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Waiting for a second person. Saved by Synthetic Avery.")).toBeVisible();
  await expect(page.getByText("Asked for: changed bank accounts wait 1 days", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await page.getByRole("button", { name: "Take it back" }).click();
  await expect.poll(() => state.calls.find((c) => c.name === "payroll_safety_decide")?.body).toEqual({ p_version: 2, p_decision: "REJECTED" });
  await page.getByLabel(/Minutes after a download/).fill("120");
  await page.getByLabel(/Minutes after a download/).locator("xpath=ancestor::form").getByRole("button", { name: /^Save/ }).click();
  await expect.poll(() => (state.calls.find((c) => c.name === "payroll_payment_setup_save")?.body.p_data as Record<string, unknown> | undefined)?.handout_hold_minutes).toBe(120);
});

const person = {
  staff_id: employee, name: "Synthetic Casey", version: 1, first_name: "Synthetic", middle_name: null, last_name: "Casey", suffix: null, owner_or_officer: false,
  address: { deliveryAddress: "1 Synthetic Way", city: "Sample", state: "CO", zip: "80000" }, staff_group: "Staff", workers_comp_class: null, retirement_plan_type: null,
};

for (const [season, today] of [["December", "2026-12-15T17:00:00+00:00"], ["mid-year", "2027-06-15T17:00:00+00:00"]]) {
  test(`${season}: pay options are open, and pay outside the schedule is judged by its payday`, async ({ page }) => {
    // Settings and state rates start in 2027, so for today in December the database still lists the rates as missing.
    const early = today.startsWith("2026");
    await fixture(page, {
      today,
      answer: (name) => {
        if (name === "payroll_employer_read")
          return {
            json: {
              needs_setup: early ? ["CO_SUI_BASE_RATE", "CO_SUI_SUPPORT_RATE", "CO_SUI_SOLVENCY_RATE"] : [], settings: {
                effective_from: "2027-01-01", pay_periods_per_year: 26, famli_employer_share_paid: true, federal_deposit_schedule: "MONTHLY",
                co_withholding_frequency: "MONTHLY", denver_opt_enabled: false,
              },
              co_sui_today: { base: null, support: null, solvency: null },
              co_sui_rates: ["BASE", "SUPPORT", "SOLVENCY"].map((component) => ({ component, effective_from: "2027-01-01", effective_to: "2027-12-31" })),
            },
          };
        if (name === "payroll_payment_setup_read") return { json: { version: 0, limits: null, originator: null, needs_setup: [], agencies: [] } };
        return undefined;
      },
    });
    await page.goto("/hub/team/payroll/more");
    await expect(page.getByRole("button", { name: /extra payroll/i })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/have not been added yet|setup is not finished/i)).toHaveCount(0);
  });

  test(`${season}: a run paid partly by check is not Done while anyone is outstanding`, async ({ page }) => {
    const owed = [
      { payee_id: employee, payee_kind: "STAFF", name: "Synthetic Casey", payment_id: null, amount_cents: 41000, problem: "NOT_IN_A_FILE", reason: "Not in a payment file or check list yet" },
      { payee_id: "CO_DOR", payee_kind: "AGENCY", name: null, payment_id: fileId, amount_cents: 2200, problem: "NOT_RECORDED", reason: "Not recorded as paid" },
    ];
    const file = { id: fileId, kind: "BANK_FILE", created_at: now, created_by: "Synthetic Avery", replaced: false, items: [], status: "SENT", sent_on: "2027-01-12", handouts: [], handed_out: null };
    const item = (id: string, method: string) => ({ idempotencyKey: id, payeeId: id, payeeName: `Synthetic ${id}`, method, accountLast4: null, amountCents: 34000, effectiveDate: "2027-01-15" });
    await fixture(page, {
      today,
      answer: (name) => {
        if (name === "payroll_approval_read") return { json: run("REGULAR") };
        if (name === "payroll-calculate") return { json: calculated };
        // Even a server that says complete is not believed over its own list.
        if (name === "payroll_payments_read") return { json: payments({ files: [file], payment_started: true, payment_complete: true, outstanding: owed }) };
        if (name === "payroll-files") return { json: preview([item("one", "ACH"), item("two", "CHECK")]) };
        return undefined;
      },
    });
    await page.goto(`/hub/team/payroll/run/${runId}`);
    const list = page.getByRole("list", { name: "Still to do" });
    await expect(list.getByRole("listitem")).toHaveCount(2, { timeout: 60_000 });
    await expect(list.getByText("Make their direct deposit file or checks", { exact: false })).toBeVisible();
    await expect(list.getByRole("link", { name: "Pay or record it in What's due" })).toHaveAttribute("href", "/hub/team/payroll/due");
    await expect(page.getByRole("button", { name: "Show what to write on each check" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Done", exact: true })).toHaveCount(0);
  });

  test(`${season}: a person is not ready until regular deductions are answered`, async ({ page }) => {
    let saved = false;
    const state = await fixture(page, {
      today,
      answer: (name, body) => {
        if (name === "payroll_staff_info_read") return { json: [person] };
        if (name === "payroll_tax_profiles_read") return { json: [{ staff_id: employee, active: true, profile: {} }] };
        if (name === "payroll_tax_profile_read") return { json: { staff_id: employee, today: today.slice(0, 10), forms: [] } };
        if (name === "payroll_sensitive_read") return { json: [{ staff_id: employee, name: "Synthetic Casey", field: "SSN", last_four: "0000", erased: false }] };
        if (name === "payroll_employer_read")
          return { json: { version: 0, today: today.slice(0, 10), needs_setup: [], settings: null, in_force_version: null, co_sui_today: { base: null, support: null, solvency: null }, co_sui_rates: [] } };
        if (name === "payroll_deductions_read")
          return { json: saved ? [{ id: fileId, staff_id: employee, effective_from: today.slice(0, 10), lines: [], reason: "No regular deductions", saved_by: "Synthetic Avery", status: "IN_FORCE", can_decide: false }] : [] };
        if (name === "payroll_deductions_save") {
          saved = true;
          return { json: { id: body.p_id, action: "deductions" } };
        }
        return undefined;
      },
    });
    await page.goto("/hub/team/payroll/people-setup");
    await expect(page.getByText("Missing: regular deductions.")).toBeVisible({ timeout: 60_000 });
    await page.getByRole("link", { name: /Synthetic Casey/ }).click();
    const none = page.getByRole("button", { name: "No regular deductions" });
    if (!(await none.isVisible())) await page.getByText("Regular deductions", { exact: true }).click();
    await none.click();
    await expect(none).toHaveCount(0);
    expect(state.calls.find((c) => c.name === "payroll_deductions_save")?.body).toEqual({
      p_id: expect.any(String), p_staff: employee, p_data: { effective_from: today.slice(0, 10), lines: [], reason: "No regular deductions" },
    });
  });

  test(`${season}: the unusual-payment limit is shown in dollars and saved as the share above usual`, async ({ page }) => {
    const state = await fixture(page, {
      today,
      answer: (name, body) => {
        if (name === "payroll_payment_setup_read") return { json: { version: 0, limits: null, originator: null, needs_setup: ["PAYMENT_LIMITS"], agencies: [] } };
        if (name === "payroll_safety_read") return { json: { version: 0, bank_hold_days: null, sensitive_retention_days: null, needs_setup: [] } };
        if (name === "payroll_payment_setup_save") return { json: { version: 1, id: body.p_id } };
        return undefined;
      },
    });
    await page.goto("/hub/team/payroll/setup?step=safety");
    const over = page.getByLabel("Flag a payment this many percent above the person's usual");
    await over.fill("50", { timeout: 60_000 });
    await expect(page.getByText("someone usually paid $1,000.00 is flagged above $1,500.00.", { exact: false })).toBeVisible();
    await page.getByLabel("Past payments needed before comparing").fill("3");
    await page.getByLabel("Tax office details must be checked on or after").fill("2027-01-01");
    await page.locator("form", { has: over }).getByRole("button", { name: /^Save/ }).click();
    await expect.poll(() => (state.calls.find((c) => c.name === "payroll_payment_setup_save")?.body.p_data as { limits?: unknown })?.limits).toEqual({
      maxOverAverageBasisPoints: 5000, minHistoryCount: 3, agencyConfirmedOnOrAfter: "2027-01-01",
    });
  });
}

test("an unsent contractor payroll can be reversed from its own page", async ({ page }) => {
  const state = await fixture(page, {
    answer: (name, body) => {
      if (name === "payroll_approval_read") return { json: run("US_CONTRACTOR") };
      if (name === "payroll-calculate") return { json: calculated };
      if (name === "payroll_payments_read") return { json: payments({}) };
      if (name === "payroll-files") return { json: preview([]) };
      if (name === "payroll_reverse") return { json: { id: body.p_id, action: "reverse" } };
      return undefined;
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}?reverse=1`);
  await page.getByLabel("Why is this run being cancelled?").fill("Synthetic: pay the earlier one first", { timeout: 60_000 });
  await page.getByRole("button", { name: "Cancel this run" }).click();
  await expect(page.getByRole("link", { name: "Make the payment again" })).toBeVisible();
  expect(state.calls.find((c) => c.name === "payroll_reverse")?.body).toEqual({ p_id: expect.any(String), p_run: runId, p_reason: "Synthetic: pay the earlier one first" });
});

test("the server's WITHHOLDING_DIFFERS is shown in plain words with Calculate again", async ({ page }) => {
  const error = "The tax held back in this contractor payment is not right. Cancel it and make it again.";
  await fixture(page, {
    answer: (name) => {
      if (name === "payroll_approval_read") return { json: run("US_CONTRACTOR") };
      if (name === "payroll-calculate") return { status: 409, json: { error, code: "WITHHOLDING_DIFFERS", problems: [] } };
      if (name === "payroll_payments_read") return { json: payments({}) };
      if (name === "payroll-files") return { json: preview([]) };
      return undefined;
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  await expect(page.getByRole("alert").filter({ hasText: error }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("counting payments approved but not sent").first()).toBeVisible();
  await page.getByRole("button", { name: "Calculate again" }).first().click();
  await expect(page).toHaveURL(/\/hub\/team\/payroll\/more$/);
});

// Checks go on a tax form by the year they were handed over, which has to be the payday's year.
const checksRun = (payday: string, approved: string) => (name: string): Reply => {
  const file = { id: fileId, kind: "CHECKS", created_at: approved, created_by: "Synthetic Avery", replaced: false, items: [], status: "MADE", sent_on: null, handouts: [], handed_out: null };
  if (name === "payroll_approval_read") {
    const base = run("REGULAR");
    return { json: { ...base, run: { ...base.run, content: { payday } }, approval: { ...base.approval, approved_at: approved } } };
  }
  if (name === "payroll-calculate") return { json: { ...calculated, payday } };
  if (name === "payroll_payments_read")
    return { json: payments({ files: [file], payment_started: false, approval: { batch_hash: hash, total_cents: 68000, approved_by: "Synthetic Riley", approved_at: approved } }) };
  if (name === "payroll-files") return { json: { ...preview([{ idempotencyKey: "one", payeeId: employee, payeeName: "Synthetic Casey", method: "CHECK", accountLast4: null, amountCents: 68000, effectiveDate: payday }]), payday } };
  return undefined;
};
const askDate = async (page: Page) => {
  await page.getByRole("button", { name: "The checks are written" }).click({ timeout: 60_000 });
  return page.getByLabel("What date were the checks handed over or ready to collect?");
};
const confirmChecks = (page: Page) => page.getByRole("button", { name: "Yes, every check is written" });

for (const [title, today, payday, filled] of [
  ["December, on or after payday: the payday is filled in", "2026-12-29T17:00:00Z", "2026-12-28", "2026-12-28"],
  ["December, before payday: today is filled in", "2026-12-21T17:00:00Z", "2026-12-28", "2026-12-21"],
  ["January, for a December payday: still the payday", "2027-01-05T17:00:00Z", "2026-12-28", "2026-12-28"],
] as const) {
  test(`checks handed over, ${title}`, async ({ page }) => {
    const answer = checksRun(payday, "2026-12-18T17:00:00Z");
    const state = await fixture(page, {
      today,
      answer: (name, body) => (name === "payroll-files" && body.kind === "MARK_SENT" ? { json: { paymentComplete: true } } : answer(name)),
    });
    await page.goto(`/hub/team/payroll/run/${runId}`);
    const date = await askDate(page);
    await expect(date).toHaveValue(filled);
    await date.fill("2030-01-01");
    await expect(page.getByRole("alert")).toContainText("in the future");
    await expect(confirmChecks(page)).toBeDisabled();
    await date.fill("2026-12-17");
    await expect(page.getByRole("alert")).toContainText("before Dec 18");
    await expect(confirmChecks(page)).toBeDisabled();
    await date.fill(filled);
    await confirmChecks(page).click();
    await expect.poll(() => state.calls.find((c) => c.name === "payroll-files" && c.body.kind === "MARK_SENT")?.body).toEqual({ kind: "MARK_SENT", runId, fileId, sentOn: filled });
  });
}

for (const [title, today, payday, day, year] of [
  ["a January day for a December payday", "2027-01-05T17:00:00Z", "2026-12-28", "2027-01-04", "2027"],
  ["a December day for a January payday", "2026-12-29T17:00:00Z", "2027-01-04", null, "2026"],
] as const) {
  test(`checks handed over in another year: ${title} is explained, with the way to reverse`, async ({ page }) => {
    await fixture(page, { today, answer: checksRun(payday, "2026-12-18T17:00:00Z") });
    await page.goto(`/hub/team/payroll/run/${runId}`);
    const date = await askDate(page);
    if (day) await date.fill(day);
    await expect(page.getByRole("alert")).toContainText(`entered again with a payday in ${year}`);
    await expect(confirmChecks(page)).toBeDisabled();
    await page.getByRole("link", { name: "Reverse this payment" }).click();
    // Once the payday's year is over, whether the pay was ready then is asked first.
    if (day) await page.getByRole("button", { name: "No", exact: true }).click();
    await expect(page.getByText("First cancel the unsent payment file above.", { exact: false })).toBeVisible();
  });
}

test("paid another way in January for a December payday must be in December, or reversed", async ({ page }) => {
  const owed = { payee_id: employee, payee_kind: "CONTRACTOR", name: "Synthetic Contractor", payment_id: "bill-2", amount_cents: 15200, problem: "NOT_RECORDED", reason: "Not recorded as paid" };
  const state = await fixture(page, {
    today: "2027-01-05T17:00:00Z",
    answer: (name, body) => {
      if (name === "payroll_approval_read") {
        const base = run("US_CONTRACTOR");
        return { json: { ...base, run: { ...base.run, content: { payday: "2026-12-28" } } } };
      }
      if (name === "payroll-calculate") return { json: { ...calculated, payday: "2026-12-28" } };
      if (name === "payroll_payments_read") return { json: payments({ outstanding: [owed], outside_payments: [] }) };
      if (name === "payroll-files") return { json: preview([]) };
      if (name === "payroll_outside_payment_save") return { json: { id: body.p_id, action: "outside_payment" } };
      return undefined;
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  const form = page.getByRole("form", { name: "Record Synthetic Contractor as paid" });
  await expect(form.getByLabel("Day paid")).toHaveValue("2026-12-28", { timeout: 60_000 });
  await form.getByLabel("Day paid").fill("2027-01-04");
  await expect(form.getByRole("alert")).toContainText("entered again with a payday in 2027");
  await expect(form.getByRole("button", { name: "Record as paid" })).toBeDisabled();
  await expect(form.getByRole("link", { name: "Reverse this payment" })).toHaveAttribute("href", `/hub/team/payroll/run/${runId}?reverse=1`);
  await form.getByLabel("Day paid").fill("2026-12-30");
  await form.getByRole("button", { name: "Record as paid" }).click();
  await form.getByRole("button", { name: "Yes, record it" }).click();
  await expect.poll(() => state.calls.find((c) => c.name === "payroll_outside_payment_save")?.body.p_paid_on).toBe("2026-12-30");
});

test("checks sent again in a later year are not held to the payday's year", async ({ page }) => {
  const base = checksRun("2026-12-28", "2026-12-18T17:00:00Z");
  const state = await fixture(page, {
    today: "2027-01-05T17:00:00Z",
    answer: (name, body) => {
      if (name === "payroll-files" && body.kind === "MARK_SENT") return { json: { paymentComplete: true } };
      const given = base(name);
      if (name !== "payroll_payments_read" || !given) return given;
      const read = given.json as ReturnType<typeof payments> & { files: Record<string, unknown>[] };
      return { json: { ...read, payment_started: true, files: [{ ...read.files[0], resend: true, created_at: "2027-01-04T17:00:00Z" }] } };
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  const date = await askDate(page);
  await expect(date).toHaveValue("2027-01-05");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await confirmChecks(page).click();
  await expect.poll(() => state.calls.find((c) => c.name === "payroll-files" && c.body.kind === "MARK_SENT")?.body.sentOn).toBe("2027-01-05");
});

test("the server's WRONG_YEAR refusal is shown with the way to reverse", async ({ page }) => {
  const error = "These checks have a payday in 2026 but were handed over in 2027. Cancel this check list. Then use \"Fix a payroll mistake\" to take back the pay that never went out in 2026, and pay those people in a new payroll with a payday in 2027.";
  const base = checksRun("2026-12-28", "2026-12-18T17:00:00Z");
  await fixture(page, {
    today: "2026-12-29T17:00:00Z",
    answer: (name, body) => (name === "payroll-files" && body.kind === "MARK_SENT" ? { status: 409, json: { error, code: "WRONG_YEAR", problems: [] } } : base(name)),
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  await askDate(page);
  await confirmChecks(page).click();
  await expect(page.getByRole("alert").filter({ hasText: error })).toBeVisible();
  await expect(page.getByRole("link", { name: "Reverse this payment" })).toHaveAttribute("href", `/hub/team/payroll/run/${runId}?reverse=1`);
});

test("the database's refusal of an outside payment in another year is shown with the way to reverse", async ({ page }) => {
  const message = "The payday of this payment is in 2027, so it cannot be recorded as paid in 2026. Reverse this payment and enter it again with a payday in 2026";
  const owed = { payee_id: employee, payee_kind: "CONTRACTOR", name: "Synthetic Contractor", payment_id: "bill-2", amount_cents: 15200, problem: "NOT_RECORDED", reason: "Not recorded as paid" };
  await fixture(page, {
    answer: (name) => {
      if (name === "payroll_approval_read") return { json: run("US_CONTRACTOR") };
      if (name === "payroll-calculate") return { json: calculated };
      if (name === "payroll_payments_read") return { json: payments({ outstanding: [owed], outside_payments: [] }) };
      if (name === "payroll-files") return { json: preview([]) };
      if (name === "payroll_outside_payment_save") return { status: 400, json: { code: "23514", message } };
      return undefined;
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  const form = page.getByRole("form", { name: "Record Synthetic Contractor as paid" });
  await form.getByRole("button", { name: "Record as paid" }).click({ timeout: 60_000 });
  await form.getByRole("button", { name: "Yes, record it" }).click();
  await expect(form.getByRole("alert")).toContainText(message);
  await expect(form.getByRole("link", { name: "Reverse this payment" })).toHaveAttribute("href", `/hub/team/payroll/run/${runId}?reverse=1`);
});

for (const answer of ["Yes", "No"] as const) {
  test(`a bank file marked in a later year asks if the bank paid on the payday: ${answer}`, async ({ page }) => {
    const file = { id: fileId, kind: "BANK_FILE", created_at: "2026-12-18T17:00:00Z", created_by: "Synthetic Avery", replaced: false, items: [], status: "MADE", sent_on: null, handouts: [], handed_out: null };
    const state = await fixture(page, {
      today: "2027-01-05T17:00:00Z",
      answer: (name, body) => {
        if (name === "payroll_approval_read") {
          const base = run("REGULAR");
          return { json: { ...base, run: { ...base.run, content: { payday: "2026-12-28" } } } };
        }
        if (name === "payroll-calculate") return { json: { ...calculated, payday: "2026-12-28" } };
        if (name === "payroll_payments_read") return { json: payments({ files: [file] }) };
        if (name === "payroll-files")
          return body.kind === "MARK_SENT"
            ? { json: { paymentComplete: true } }
            : { json: preview([{ idempotencyKey: "one", payeeId: employee, payeeName: "Synthetic Casey", method: "ACH", accountLast4: "0000", amountCents: 68000, effectiveDate: "2026-12-28" }]) };
        return undefined;
      },
    });
    await page.goto(`/hub/team/payroll/run/${runId}`);
    await page.getByRole("button", { name: "I uploaded it" }).click({ timeout: 60_000 });
    await expect(page.getByText("Did the bank pay this on Dec 28, 2026?", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: answer, exact: true }).click();
    const marked = () => state.calls.filter((c) => c.name === "payroll-files" && c.body.kind === "MARK_SENT").map((c) => c.body);
    if (answer === "Yes") return void (await expect.poll(marked).toEqual([{ kind: "MARK_SENT", runId, fileId }]));
    await expect(page.getByRole("alert")).toContainText("Nothing has been recorded.");
    await expect(page.getByRole("link", { name: "Reverse this payment" })).toHaveAttribute("href", `/hub/team/payroll/run/${runId}?reverse=1`);
    expect(marked()).toEqual([]);
  });
}

// Across New Year: one person was paid by the bank in December, the other's check never changed hands.
const blair = "77777777-7777-4777-8777-777777777777";
const reversalId = "88888888-8888-4888-8888-888888888888";
const takenBack = (name: string, over: Record<string, unknown>) => ({ payee_kind: "STAFF", payee_id: employee, payment_id: null, amount_cents: 68000, problem: "NOT_IN_A_FILE", name, reason: "Not in a payment file", ...over });
const planned = (over: Record<string, unknown>) => ({
  status: "PLAN", stored: false, runId, correctionRunId: reversalId, mistake: "REVERSE_UNPAID", ok: true, markForCpa: false, steps: [], questions: [], blocks: [],
  warnings: [{ code: "READY_LAST_YEAR", message: "Pay that was ready for someone in 2026 still counts as 2026 pay.", fix: "Go on only if they could not have had it in 2026.", about: null }],
  afterwards: [], payToStaff: [], recoverFromStaff: [], recovery: null, canceledPayments: [], expected: { planHash: hash, payday: "2026-12-28", people: [{ staffId: employee, grossCents: 0, taxCents: 0, netCents: 0 }] }, ...over,
});
const acrossYear = (kind: string, read: () => Record<string, unknown>, plan: Record<string, unknown>) => (name: string, body: Record<string, unknown>): Reply => {
  if (name === "payroll_approval_read") {
    const base = run(kind);
    return { json: { ...base, run: { ...base.run, content: { payday: "2026-12-28" } } } };
  }
  if (name === "payroll-calculate") {
    if (body.mode === "PLAN_CORRECTION") return { json: plan };
    if (body.mode === "SAVE_CORRECTION") return { json: { status: "SAVED", stored: true, runId: reversalId } };
    return { json: { ...calculated, payday: "2026-12-28" } };
  }
  if (name === "payroll_payments_read") return { json: read() };
  if (name === "payroll-files")
    return { json: { ...preview([{ idempotencyKey: "one", payeeId: blair, payeeName: "Synthetic Blair", method: "ACH", accountLast4: "0000", amountCents: 68000, effectiveDate: "2026-12-28" }]), payday: "2026-12-28" } };
  return undefined;
};
const january = "2027-01-05T17:00:00Z";
const asked = (state: { calls: { name: string; body: Record<string, unknown> }[] }, mode: string) => state.calls.find((c) => c.name === "payroll-calculate" && c.body.mode === mode)?.body;
const reverseView = async (page: Page) => page.goto(`/hub/team/payroll/run/${runId}?reverse=1`);
const notReady = async (page: Page) => {
  await expect(page.getByText("Was the check ready for them by December 31, 2026?")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "No", exact: true }).click();
};

test("across New Year: an employee who was not paid is chosen already, others stay paid", async ({ page }) => {
  const read = () => payments({ payment_started: true, outstanding: [takenBack("Synthetic Casey", {})], methods: [] });
  const state = await fixture(page, { today: january, answer: acrossYear("REGULAR", read, planned({})) });
  await reverseView(page);
  await notReady(page);
  await expect(page.getByRole("checkbox", { name: "Synthetic Casey, $680.00" })).toBeChecked();
  await expect(page.getByText("Stays paid: Synthetic Blair.")).toBeVisible();
  await page.getByLabel("Why did this pay not go out?").fill("Synthetic: never collected");
  await page.getByRole("button", { name: "Check what happens" }).click();
  await expect(page.getByText("still counts as 2026 pay", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("link", { name: "Approve and finish this reversal" })).toHaveAttribute("href", `/hub/team/payroll/run/${reversalId}`);
  const request = { mistake: "REVERSE_UNPAID", runId, reason: "Synthetic: never collected", staffIds: [employee] };
  expect(asked(state, "PLAN_CORRECTION")).toMatchObject(request);
  expect(asked(state, "PLAN_CORRECTION")).not.toHaveProperty("paymentIds");
  expect(asked(state, "SAVE_CORRECTION")).toMatchObject({ ...request, expected: { planHash: hash } });
});

test("across New Year: pay that was ready in December is marked, not reversed", async ({ page }) => {
  const read = () => payments({ payment_started: true, outstanding: [takenBack("Synthetic Casey", {})] });
  const state = await fixture(page, { today: january, answer: acrossYear("REGULAR", read, planned({})) });
  await reverseView(page);
  await page.getByRole("button", { name: "Yes", exact: true }).click({ timeout: 60_000 });
  await expect(page.getByText("Do not reverse it: it is 2026 pay.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check what happens" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Mark the checks as written" })).toHaveAttribute("href", `/hub/team/payroll/run/${runId}`);
  expect(asked(state, "PLAN_CORRECTION")).toBeUndefined();
});

const listItem = (id: string, over: Record<string, unknown> = {}) => ({ id, payee_kind: "STAFF", payee_id: employee, amount_cents: 68000, account_last_four: null, returned: null, void: false, check_number: "1042", ...over });
const checkList = (items: unknown[]) => ({ id: fileId, kind: "CHECKS", created_at: "2026-12-18T17:00:00Z", created_by: "Synthetic Avery", replaced: false, status: "MADE", sent_on: null, handouts: [], handed_out: null, items });

test("across New Year: one check is taken back without canceling the list, and a returned payment is sent again", async ({ page }) => {
  const read = () => payments({
    payment_started: true, files: [checkList([listItem(periodId)])],
    outstanding: [takenBack("Synthetic Casey", { problem: "NOT_SENT" }), takenBack("Synthetic Drew", { payee_id: actor, problem: "RETURNED" })],
  });
  await fixture(page, { today: january, answer: acrossYear("REGULAR", read, planned({})) });
  await reverseView(page);
  await notReady(page);
  await expect(page.getByText("Do not hand over check 1042 for Synthetic Casey.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Send it again" }).first()).toHaveAttribute("href", "/hub/team/payroll/more?fix");
  await expect(page.getByRole("checkbox", { name: /Synthetic Drew/ })).toHaveCount(0);
  await expect(page.getByText("First cancel", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Check what happens" })).toBeEnabled();
});

test("a void check says not to hand it over, and the rest can still be marked written", async ({ page }) => {
  const list = checkList([listItem(periodId, { void: true }), listItem(actor, { payee_id: blair, check_number: "1043" })]);
  const base = checksRun("2026-12-28", "2026-12-18T17:00:00Z");
  await fixture(page, {
    today: january,
    answer: (name) => (name === "payroll_payments_read" ? { json: payments({ files: [list], payment_started: true, approval_needed: false }) } : base(name)),
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  await expect(page.getByText("Do not hand over check 1042 ($680.00). It is void.", { exact: false })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "The checks are written" })).toBeVisible();
});

test("a changed batch that needs approval again shows that as the next step", async ({ page }) => {
  const base = checksRun("2026-12-28", "2026-12-18T17:00:00Z");
  await fixture(page, {
    today: january,
    answer: (name) => {
      if (name === "payroll_payments_read") return { json: payments({ files: [], payment_started: true, approval_needed: true, approval: { batch_hash: hash, total_cents: 136000, approved_by: "Synthetic Riley", approved_at: "2026-12-18T17:00:00Z" } }) };
      const reply = base(name);
      return name === "payroll-files" ? { json: { ...(reply as { json: object }).json, approval: "OUT_OF_DATE", approvalNeeded: true } } : reply;
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  await expect(page.getByRole("button", { name: "Approve these payments" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Send the money" })).toHaveCount(0);
});

test("a canceled check list can be made again after the payday", async ({ page }) => {
  const base = checksRun("2026-12-28", "2026-12-18T17:00:00Z");
  const state = await fixture(page, {
    today: january,
    answer: (name, body) => {
      if (name === "payroll_payments_read") return { json: payments({ files: [], payment_started: true, approval_needed: false, approval: { batch_hash: hash, total_cents: 68000, approved_by: "Synthetic Riley", approved_at: "2026-12-18T17:00:00Z" } }) };
      if (name === "payroll-files" && body.kind === "CHECKS") return { json: { checks: [] } };
      return base(name);
    },
  });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  await page.getByRole("button", { name: "Show what to write on each check" }).click({ timeout: 60_000 });
  await expect.poll(() => state.calls.some((c) => c.name === "payroll-files" && (c.body as { kind?: string }).kind === "CHECKS")).toBe(true);
});

test("across New Year: a contractor payment is taken back by payment, and every block shows", async ({ page }) => {
  const read = () => payments({ payment_started: true, outstanding: [takenBack("Synthetic Contractor", { payee_kind: "CONTRACTOR", payment_id: "bill-2", amount_cents: 15200, problem: "NOT_RECORDED" })] });
  const plan = planned({
    ok: false, expected: null, warnings: [],
    blocks: [{ code: "DIFFERENT_YEAR", message: "Synthetic block for the CPA.", fix: "Send this one to the CPA.", about: null }],
    canceledPayments: [{ paymentId: "bill-2", contractorId: employee, name: "Synthetic Contractor", grossCents: 20000, backupWithholdingCents: 4800, netCents: 15200 }],
  });
  const state = await fixture(page, { today: january, answer: acrossYear("US_CONTRACTOR", read, plan) });
  await reverseView(page);
  await notReady(page);
  await page.getByLabel("Why did this pay not go out?").fill("Synthetic: never paid");
  await page.getByRole("button", { name: "Check what happens" }).click();
  await expect(page.getByRole("list", { name: "Payments taken back" })).toContainText("Synthetic Contractor: $152.00 ($48.00 of tax held back is undone)");
  await expect(page.getByRole("list", { name: "What stops this" })).toContainText("Send this one to the CPA.");
  await expect(page.getByRole("button", { name: "Send for approval" })).toHaveCount(0);
  expect(asked(state, "PLAN_CORRECTION")).toMatchObject({ paymentIds: ["bill-2"] });
  expect(asked(state, "PLAN_CORRECTION")).not.toHaveProperty("staffIds");
});

for (const [when, today, missing] of [["December 2026", "2026-12-29T17:00:00Z", false], ["mid-2027", "2027-07-14T17:00:00Z", false], ["January 2028", "2028-01-12T17:00:00Z", true]] as const) {
  test(`${when}: taken-back pay ${missing ? "says the new rules are missing" : "can be paid again without a rules warning"}`, async ({ page }) => {
    const read = () => payments({ payment_started: true, reversed_unpaid: [{ payee_id: employee, name: "Synthetic Casey", payment_id: null, run_id: reversalId }] });
    const base = acrossYear("REGULAR", read, planned({}));
    await fixture(page, { today, answer: (name, body) => base(name, body) });
    await page.goto(`/hub/team/payroll/run/${runId}`);
    const card = page.getByRole("region", { name: "Reversed: pay them again" });
    await expect(card.getByRole("link", { name: "Pay them in a new run" })).toBeVisible({ timeout: 60_000 });
    await expect(card.getByText("are not in the app yet", { exact: false })).toHaveCount(missing ? 1 : 0);
  });
}

for (const [when, today] of [["December 2026", "2026-12-29T17:00:00Z"], ["mid-2027", "2027-07-14T17:00:00Z"], ["January 2028", "2028-01-12T17:00:00Z"]] as const) {
  test(`${when}: a check list can be canceled and void checks show when nobody is left to pay by check`, async ({ page }) => {
    const list = checkList([listItem(periodId, { void: true }), listItem(actor, { payee_id: blair, check_number: "1043" })]);
    const base = checksRun("2026-12-28", "2026-12-18T17:00:00Z");
    await fixture(page, {
      today,
      answer: (name) => {
        if (name === "payroll_payments_read") return { json: payments({ files: [list], payment_started: true, approval_needed: false }) };
        // The only person left is now paid by deposit.
        if (name === "payroll-files") return { json: preview([{ idempotencyKey: "one", payeeId: blair, payeeName: "Synthetic Blair", method: "ACH", accountLast4: "0000", amountCents: 68000, effectiveDate: "2026-12-28" }]) };
        return base(name);
      },
    });
    await page.goto(`/hub/team/payroll/run/${runId}`);
    await expect(page.getByText("Do not hand over check 1042", { exact: false })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Cancel this file", { exact: true })).toBeVisible();
  });

  test(`${when}: a void check still shows after its whole list closed and the run is done`, async ({ page }) => {
    const list = { ...checkList([listItem(periodId, { void: true })]), status: "VOIDED" };
    const base = checksRun("2026-12-28", "2026-12-18T17:00:00Z");
    await fixture(page, {
      today,
      answer: (name) => {
        if (name === "payroll_payments_read") return { json: payments({ files: [list], payment_started: true, payment_complete: true, approval_needed: false, outstanding: [] }) };
        if (name === "payroll-files") return { json: preview([]) };
        return base(name);
      },
    });
    await page.goto(`/hub/team/payroll/run/${runId}`);
    await expect(page.getByText("Do not hand over check 1042", { exact: false })).toBeVisible({ timeout: 60_000 });
  });
}

test("after an approved reversal, each person can be paid again with a payday in the new year", async ({ page }) => {
  const read = () => payments({ payment_started: true, reversed_unpaid: [{ payee_id: employee, name: "Synthetic Casey", payment_id: null, run_id: reversalId }] });
  const base = acrossYear("REGULAR", read, planned({}));
  await fixture(page, { today: january, answer: (name, body) => base(name, body) });
  await page.goto(`/hub/team/payroll/run/${runId}`);
  const card = page.getByRole("region", { name: "Reversed: pay them again" });
  await expect(card).toContainText("Synthetic Casey", { timeout: 60_000 });
  await expect(card).toContainText("Everyone else stays paid.");
  await expect(card.getByRole("link", { name: "Pay them in a new run" })).toHaveAttribute("href", `/hub/team/payroll/more?again=${employee}&type=staff&after=2026-12-28&period=${periodId}`);
});

test("the approved reversal's own page offers to pay them again too", async ({ page }) => {
  const read = () => payments({ reversed_unpaid: [{ payee_id: employee, name: "Synthetic Casey", payment_id: "bill-2", run_id: reversalId }] });
  const base = acrossYear("FIX_MISTAKE", read, planned({}));
  await fixture(page, {
    today: january,
    answer: (name, body) =>
      name === "payroll_special_read" ? { json: [{ id: reversalId, corrects_run_id: runId, reverses_unpaid: { paymentIds: ["bill-2"] } }] }
      // Only the payroll the pay came out of lists it.
      : name === "payroll_payments_read" && body.p_run === reversalId ? { json: payments({}) }
      : base(name, body),
  });
  await page.goto(`/hub/team/payroll/run/${reversalId}`);
  const card = page.getByRole("region", { name: "Reversed: pay them again" });
  await expect(card.getByRole("link", { name: "Pay them in a new run" })).toHaveAttribute("href", `/hub/team/payroll/more?again=${employee}&type=contractor&after=2026-12-28`, { timeout: 60_000 });
});
