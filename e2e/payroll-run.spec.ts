import { expect, test, type Page } from "@playwright/test";
import { syntheticToken, twoStepFunctionRefusal, twoStepRefusal } from "./fixtures/payroll-session";

const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const employee = "22222222-2222-4222-8222-222222222222";
const runId = "44444444-4444-4444-8444-444444444444";
const stubId = "55555555-5555-4555-8555-555555555555";
const periodId = "33333333-3333-4333-8333-333333333333";
const now = "2027-01-11T15:00:00+00:00";
const hash = "a".repeat(64);
const name = "Synthetic Casey Example-Longname";

const paystub = {
  stubId, runId, staffId: employee, payday: "2027-01-15", periodStart: "2027-01-03", periodEnd: "2027-01-09",
  earnings: [{ kind: "REGULAR", hours: 40, cents: 80000 }],
  grossCents: 80000, deductions: [], reimbursementCents: 0, netCents: 68000, tablesVersion: "synthetic", warnings: [],
  employeeTaxes: [{ code: "FIT", taxableWagesCents: 80000, cents: 5880 }, { code: "SS_EE", taxableWagesCents: 80000, cents: 6120 }],
  employerTaxes: [{ code: "SS_ER", taxableWagesCents: 80000, cents: 6120 }],
};
const stubRow = { id: stubId, run_id: runId, staff_id: employee, payday: "2027-01-15", superseded: false, run_kind: "REGULAR", correction_role: null, corrects_stub_id: null, corrected: false, content_sha256: hash, content: paystub };
const totals = { people: 1, grossCents: 80000, employeeTaxCents: 12000, deductionCents: 0, reimbursementCents: 0, netCents: 68000, employerTaxCents: 6120 };

interface Options {
  approver?: boolean;
  /** Answers by RPC or function name, used instead of the defaults. */
  answers?: Record<string, unknown>;
  aal?: "aal1" | "aal2";
}

/** Synthetic pay manager and an in-memory payroll backend. Nothing leaves this browser. */
async function fixture(page: Page, { approver = true, answers = {}, aal = "aal2" }: Options = {}) {
  // Far enough ahead that the fixed 2027 clock below still sees a live session.
  const exp = Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000);
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "synthetic@example.test", app_metadata: {}, user_metadata: {}, created_at: now };
  const claims = { sub: actor, exp, role: "authenticated", aud: "authenticated" };
  const session = {
    access_token: syntheticToken(claims, aal),
    refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user,
  };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const state = { approved: false, written: false, payApproved: false, released: false, fileMade: false, sent: false, frozen: null as null | Record<string, unknown> };
  const app = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === app ? route.continue() : route.abort()));
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().method() === "POST" ? (route.request().postDataJSON() ?? {}) : {};
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    if (path === "/auth/v1/user") return json(user);
    if (path === "/auth/v1/token") return json(session);
    if (path === "/rest/v1/profiles") return json([{ id: actor, first_name: "Synthetic", last_name: "Avery", full_name: "Synthetic Avery", role: "ADMIN", is_active: true }]);
    if (path === "/rest/v1/user_roles") return json([{ role: "ADMIN" }]);
    const given = answers[path.split("/").pop()!];
    if (given !== undefined) return json(typeof given === "function" ? given(body) : given);
    if (path.endsWith("/payroll_approval_read"))
      return json({
        period_id: periodId,
        run: { id: runId, kind: "REGULAR", content_hash: hash, frozen_by: employee, frozen_by_name: "Synthetic Blair", content: { payday: "2027-01-15", rows: [{ staff_id: employee, name }] } },
        approval: state.approved ? { approved_by_name: "Synthetic Avery", approved_at: now } : null,
        changed: false, change_problem: null, can_approve: approver, problem: approver ? null : "You froze this run, so someone else has to approve it.", setup_checks: [],
      });
    if (path.endsWith("/functions/v1/payroll-calculate")) {
      if (body.mode === "CALCULATE") state.written = true;
      return json({
        status: state.written ? "CALCULATED" : "PREVIEW", stored: state.written, runId, payday: "2027-01-15", totals,
        warnings: [{ code: "SYNTHETIC", message: "Synthetic warning: check the hours.", about: employee }],
        owed: [{ agency: "IRS_941", cents: 18120 }],
        people: [{ staffId: employee, grossCents: 80000, employeeTaxCents: 12000, deductionCents: 0, reimbursementCents: 0, netCents: 68000, warnings: [] }],
      });
    }
    if (path.endsWith("/functions/v1/payroll-approvals"))
      return json({
        kind: "RUN", id: runId, version: 1, staffId: null, name: null, askedBy: "Synthetic Blair", askedAt: now, contentHash: hash,
        preview: { status: "PREVIEW", stored: false, runId, payday: "2027-01-15", totals, warnings: [], owed: [], people: [{ staffId: employee, grossCents: 80000, employeeTaxCents: 12000, deductionCents: 0, reimbursementCents: 0, netCents: 68000, warnings: [] }] },
      });
    if (path.endsWith("/payroll_approve")) { state.approved = true; return json({ run_id: runId, action: "approve" }); }
    if (path.endsWith("/payroll_stubs_read")) return json(body.p_year === 2027 ? [stubRow] : []);
    if (path.endsWith("/payroll_staff_info_read")) return json([{ staff_id: employee, name, first_name: "Synthetic", middle_name: null, last_name: "Casey", suffix: null }]);
    if (path.endsWith("/payroll_payments_read"))
      return json({
        run_id: runId, payment_started: state.fileMade, sending_again: [],
        files: state.fileMade ? [{ id: stubId, kind: "BANK_FILE", created_at: now, created_by: "Synthetic Avery", replaced: false, items: [], status: state.sent ? "SENT" : "MADE", sent_on: state.sent ? "2027-01-13" : null }] : [],
        approval: state.payApproved ? { batch_hash: hash, total_cents: 68000, approved_by: "Synthetic Avery", approved_at: now } : null,
      });
    if (path.endsWith("/functions/v1/payroll-files")) {
      if (body.kind === "MARK_SENT") {
        state.sent = true;
        return json({ kind: "MARK_SENT", runId, fileId: body.fileId, sentOn: "2027-01-13", paymentComplete: true, outstanding: [] });
      }
      if (body.kind === "BANK_FILE") {
        state.fileMade = true;
        return json({ kind: "BANK_FILE", runId, sha256: hash, file: { name: "synthetic.ach", contentType: "text/plain", base64: Buffer.from("SYNTHETIC").toString("base64") } });
      }
      return json({
        kind: "PAYMENTS_PREVIEW", runId, payday: "2027-01-15", batchHash: hash, totalCents: 68000, approval: state.payApproved ? "CURRENT" : "NONE", sendingAgain: false,
        payments: [{ idempotencyKey: "one", payeeId: employee, payeeName: name, method: "ACH", accountLast4: "0000", amountCents: 68000, effectiveDate: "2027-01-15" }],
        internationalTransfers: [],
        problems: state.released ? [] : [{ code: "NEW_PAYEE", message: "This is the first payment to this person. Confirm the account with them.", about: employee, blocking: true, reviewable: true, file: null }],
      });
    }
    if (path.endsWith("/payroll_payment_review")) { state.released = true; return json({ id: body.p_id, action: "review" }); }
    if (path.endsWith("/payroll_payments_approve")) { state.payApproved = true; return json({ id: body.p_id, action: "approve" }); }
    if (path.endsWith("/payroll_read"))
      return json({
        me: actor, can_pay: true, can_close: true, can_submit: true, staff: [{ id: employee, name, active: true }], provider: "Auris", matches: [],
        periods: [{ id: periodId, starts_on: "2027-01-03", ends_on: "2027-01-09", state: "OPEN", payday: "2027-01-15", payday_version: 1, run_version: 0, submitted: false }],
        adjustments: [], reimbursements: [],
      });
    if (path.endsWith("/payroll_period")) return json({ id: periodId, state: "OPEN", close_checks: [], preview: null, changed: false, export_checks: [], runs: [], submission: null, old_summary: null });
    if (path.endsWith("/people_read")) return json({ can_pay: true, staff: [{ id: employee, name }], rates: [], bonuses: [], benefits: [], periods: [], cycles: [], results: [] });
    if (path.endsWith("/payroll_employer_read")) return json({ needs_setup: [], settings: null, co_sui_today: { base: null, support: null, solvency: null } });
    if (path.endsWith("/payroll_contractors_read")) return json([]);
    if (path.endsWith("/payroll_payment_setup_read")) {
      const used = { version: 1, limits: null, originator: null, bank_lead_days: 2, transfer_service: "Synthetic Transfers" };
      return json({ ...used, status: "IN_USE", in_use: used, needs_setup: [], agencies: [] });
    }
    if (path.endsWith("/payroll_second_people_read")) return json([]);
    if (path.endsWith("/payroll_special_freeze")) { state.frozen = body; return json({ id: body.p_id, action: "special_freeze" }); }
    if (path.endsWith("/inbox_unread_totals")) return json([{ unread_conversations: 0, unread_messages: 0 }]);
    return json([]);
  });
  return state;
}

const at = (path: string) => `/e2e/fixtures/payroll-screens-b/index.html?at=${encodeURIComponent(`/hub/team/payroll/${path}`)}`;
async function fits(page: Page, shot: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: `test-results/payroll-screens-b/${shot}.png`, fullPage: true });
}

test.describe.configure({ timeout: 120_000 });

for (const width of [390, 768, 1024, 1440]) {
  test(`finishing a pay run from preview to done at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto(at(`run/${runId}`));
    await expect(page.getByText("Synthetic warning: check the hours.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Total cost to the clinic")).toBeVisible();
    await expect(page.getByText("$861.20")).toBeVisible();
    await fits(page, `preview-${width}`);
    // One click: the paystubs are made as soon as it is approved.
    await page.getByRole("button", { name: "Approve this payroll" }).click();
    await expect(page.getByText(/account ending 0000/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve these payments" })).toBeDisabled();
    await fits(page, `payments-${width}`);
    await page.getByLabel("What did you check?").fill("Synthetic check");
    await page.getByRole("button", { name: "I checked, allow it" }).click();
    await page.getByRole("button", { name: "Approve these payments" }).click();
    const waiting = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download direct deposit file" }).click();
    expect((await waiting).suggestedFilename()).toBe("synthetic.ach");
    await fits(page, `bank-${width}`);
    await page.getByRole("button", { name: "I uploaded it" }).click();
    await expect(page.getByText("You cannot undo this here.")).toBeVisible();
    expect(state.sent).toBe(false);
    await page.getByRole("button", { name: "Yes, I uploaded it" }).click();
    await expect(page.getByRole("link", { name: "See when each is due" })).toHaveAttribute("href", "/hub/team/payroll/due");
    expect(state.fileMade).toBe(true);
    await fits(page, `done-${width}`);
    await page.getByRole("link", { name: "See the paystubs" }).click();
    await expect(page.getByRole("button", { name: "Download PDF to print" })).toBeVisible();
    await fits(page, `run-stubs-${width}`);
  });

  test(`my paystubs and more pay options at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.clock.setFixedTime(new Date("2027-01-20T18:00:00Z"));
    await page.goto(at("paystubs"));
    await expect(page.getByText("Total hours worked: 40 · Regular rate $20.00 an hour")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: /paid Jan 15, 2027/ })).toBeVisible();
    await fits(page, `my-stubs-${width}`);
    const waiting = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download PDF to print" }).click();
    expect((await waiting).suggestedFilename()).toBe("paystub-2027-01-15.pdf");

    await page.goto(at("more"));
    await expect(page.getByRole("heading", { name: "Pay US contractors" })).toBeVisible({ timeout: 30_000 });
    await fits(page, `more-${width}`);
    await page.getByRole("button", { name: "Run extra payroll" }).click();
    await expect(page.getByText("Pick who gets extra pay and enter each amount, before tax or as take-home.")).toBeVisible();
    await page.getByLabel(`Amount for ${name}`).fill("100");
    await page.getByLabel("Was this pay promised ahead of time or earned by a formula?").selectOption("no");
    await fits(page, `extra-${width}`);
    await page.getByRole("button", { name: "Save and review" }).click();
    await expect.poll(() => state.frozen).not.toBeNull();
    expect(state.frozen).toMatchObject({ p_kind: "EXTRA_PAY", p_data: { payday: expect.any(String), request: { discretionary: true, people: [{ staffId: employee, amount: { kind: "GROSS", cents: 10000 } }] } } });
  });
}

test("the person who froze a run is told to wait for a second person", async ({ page }) => {
  await fixture(page, { approver: false });
  await page.goto(at(`run/${runId}`));
  await expect(page.getByText("Waiting for a second person")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Approve this payroll" })).toHaveCount(0);
});

const contractor = (outside: boolean) => ({
  contractor_id: "66666666-6666-4666-8666-666666666666", name: "Synthetic Relief Vet", outside_us: outside, active: true, entity_type: "INDIVIDUAL",
  tax_form: outside ? "W-8BEN" : "W-9", tin_status: outside ? "NOT_NEEDED" : "OK", gave_ssn: true, first_work_date: "2027-01-04", new_hire_reported: true,
  paid_this_year_cents: 0, account: null,
  year_totals: [2026, 2027, 2028].map((year) => ({ year, paid_cents: 0, pending_cents: 0, pending: [] as { payday: string; reportableCents: number }[] })),
});
const people = { can_pay: true, staff: [{ id: employee, name }], rates: [{ id: stubId, reason: "Synthetic", staff_id: employee, basis: "HOURLY", amount_cents: 2000, effective_on: "2027-01-01" }], bonuses: [], benefits: [], periods: [], cycles: [], results: [] };

async function openForm(page: Page, title: string, answers: Record<string, unknown> = {}) {
  const state = await fixture(page, { answers: { people_read: people, ...answers } });
  await page.clock.setFixedTime(new Date("2027-01-12T18:00:00Z"));
  await page.goto(at("more"));
  await page.getByRole("button", { name: title }).click({ timeout: 30_000 });
  return state;
}
const answer = (page: Page, label: string | RegExp, value: string) => page.getByLabel(label).selectOption(value);
async function frozen(page: Page, state: { frozen: null | Record<string, unknown> }, expected: Record<string, unknown>, button = "Save and review") {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: button }).click();
  await expect.poll(async () => state.frozen ?? (await page.getByRole("alert").allTextContents()).join(" ")).toMatchObject(expected);
}

test("extra payday form", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await openForm(page, "Run an extra payday");
  await page.getByLabel(`Amount for ${name}`).fill("50");
  await frozen(page, state, { p_kind: "OFF_CYCLE", p_data: { request: { reason: "OTHER", otherType: "MISSED_WAGES", people: [{ staffId: employee, earnings: [{ kind: "REGULAR", cents: 5000 }] }] } } });
});

test("final pay form", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await openForm(page, "Pay someone who is leaving");
  await answer(page, "Who?", employee);
  await answer(page, /Who ended the job/, "EMPLOYEE_ENDED");
  await page.getByLabel(/What was their last day/).fill("2027-01-08");
  await page.getByLabel("Hours worked and not yet paid").fill("10");
  await frozen(page, state, { p_kind: "FINAL_PAY", p_data: { request: { staffId: employee, separation: "EMPLOYEE_ENDED", unpaidEarnings: [{ hours: 10, cents: 20000 }] } } });
});

test("first pay form", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  const state = await openForm(page, "First pay for a new hire");
  await answer(page, "Who?", employee);
  await page.getByLabel(/first day of work/).fill("2027-01-04");
  await page.getByLabel("Hours worked in this period").fill("30");
  await answer(page, /new-hire report/, "yes");
  await frozen(page, state, { p_kind: "FIRST_PAY", p_data: { request: { staffId: employee, newHireReported: true, pay: { kind: "HOURLY", earnings: [{ hours: 30, cents: 60000 }] } } } });
});

test("US contractor form, by the hour", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await openForm(page, "Pay US contractors", { payroll_contractors_read: [contractor(false)] });
  await page.getByLabel("Hours (if paid by the hour)").fill("5");
  await page.getByLabel("Rate per hour ($)").fill("80");
  await frozen(page, state, { p_kind: "US_CONTRACTOR", p_data: { request: { contractors: [{ netCents: 40000 }], form1099NecThresholdCents: 210000 } } });
});

test("US contractor with no good taxpayer number: last year's answer goes with the payment", async ({ page }) => {
  const state = await openForm(page, "Pay US contractors", { payroll_contractors_read: [{ ...contractor(false), tin_status: "MISSING" }] });
  await page.getByLabel("Hours (if paid by the hour)").fill("5");
  await page.getByLabel("Rate per hour ($)").fill("80");
  // The first try asks the question; nothing is saved until it is answered.
  await page.getByRole("button", { name: "Save and review" }).click();
  await page.getByRole("group", { name: /1099/ }).or(page.getByLabel(/1099/)).first().waitFor();
  expect(state.frozen).toBeNull();
  const no = page.getByRole("radio", { name: "No", exact: true });
  if (await no.count()) await no.check();
  else await page.getByLabel(/1099/).selectOption("no");
  await frozen(page, state, { p_kind: "US_CONTRACTOR", p_data: { request: { contractors: [{ reportedOrWithheldLastYear: false, backupWithholdingCents: 0 }], form1099NecThresholdCents: 210000 } } });
});

// No good taxpayer number: tax is held back once the year's pay, sent and waiting, reaches the yearly amount.
const unverified = (pending: { payday: string; reportableCents: number }[]) => {
  const cents = pending.reduce((sum, p) => sum + p.reportableCents, 0);
  return {
    ...contractor(false), tin_status: "MISSING",
    year_totals: [2026, 2027, 2028].map((year) => ({ year, paid_cents: 0, pending_cents: year === 2027 ? cents : 0, pending: year === 2027 ? pending : [] })),
  };
};
for (const [title, pending, today, held, waiting] of [
  ["nothing pending", [], null, 0, "$0.00"],
  ["a pending payment brings the total to the limit", [{ payday: "2027-01-08", reportableCents: 170000 }], null, 9600, "$1,700.00"],
  // In December the payday is in the next year, so that year's totals are the ones that count.
  ["a December run uses the next year's totals for a January payday", [{ payday: "2027-01-08", reportableCents: 170000 }], "2026-12-15T17:00:00Z", 9600, "$1,700.00"],
] as const) {
  test(`US contractor withholding: ${title}`, async ({ page }) => {
    if (today) await page.clock.setFixedTime(new Date(today));
    const state = await openForm(page, "Pay US contractors", { payroll_contractors_read: [unverified([...pending])] });
    if (today) await page.getByLabel("Payday").fill("2027-01-14");
    await page.getByLabel("Hours (if paid by the hour)").fill("5");
    await page.getByLabel("Rate per hour ($)").fill("80");
    await expect(page.getByText(`Paid in 2027: $0.00. Approved, not sent yet: ${waiting}.`)).toBeVisible();
    if (!held) {
      // Under the limit, last year's answer is asked first.
      await page.getByRole("button", { name: "Save and review" }).click();
      await page.getByLabel(/1099/).selectOption("no");
    }
    await frozen(page, state, { p_kind: "US_CONTRACTOR", p_data: { request: { contractors: [{ backupWithholdingCents: held, netCents: 40000 - held }] } } });
  });
}

test("a refusal because the totals moved offers Calculate again", async ({ page }) => {
  await openForm(page, "Pay US contractors", { payroll_contractors_read: [contractor(false)] });
  let reads = 0;
  await page.route("**/rest/v1/rpc/payroll_contractors_read", (route) => (reads++, route.fulfill({ json: [contractor(false)] })));
  await page.route("**/rest/v1/rpc/payroll_special_freeze", (route) =>
    route.fulfill({ status: 400, json: { code: "23514", message: "Synthetic Relief Vet needs backup withholding: their Form W-9 or taxpayer number is missing or wrong" } }));
  await page.getByLabel("Hours (if paid by the hour)").fill("5");
  await page.getByLabel("Rate per hour ($)").fill("80");
  await page.getByRole("button", { name: "Save and review" }).click();
  await page.getByRole("button", { name: "Calculate again" }).click();
  await expect.poll(() => reads).toBeGreaterThan(0);
  await expect(page.getByLabel("Hours (if paid by the hour)")).toHaveValue("5");
});

test("an earlier payment that would leave an approved later one short links to it", async ({ page }) => {
  const message = "With this payment, the one to Synthetic Relief Vet already approved for February 12, 2027 needs tax held back. Reverse that payroll and save it again first";
  await openForm(page, "Pay US contractors", { payroll_contractors_read: [contractor(false)] });
  await page.route("**/rest/v1/rpc/payroll_special_freeze", (route) => route.fulfill({ status: 400, json: { code: "23514", message } }));
  await page.route("**/rest/v1/rpc/payroll_special_read", (route) =>
    route.fulfill({ json: [{ id: periodId, kind: "US_CONTRACTOR", payday: "2027-02-12", approved: true }] }));
  await page.getByLabel("Hours (if paid by the hour)").fill("5");
  await page.getByLabel("Rate per hour ($)").fill("80");
  await page.getByRole("button", { name: "Save and review" }).click();
  await expect(page.getByRole("alert")).toContainText(message);
  await expect(page.getByRole("link", { name: "Open the Feb 12 payroll to reverse it" })).toHaveAttribute("href", `/hub/team/payroll/run/${periodId}?reverse=1`);
});

// The database names a stored account by id and last four only: it never sends the fingerprint.
test("US contractor with a bank account on file is paid by deposit", async ({ page }) => {
  const account = { accountId: "77777777-7777-4777-8777-777777777777", last4: "0004" };
  const state = await openForm(page, "Pay US contractors", { payroll_contractors_read: [{ ...contractor(false), account }] });
  await expect(page.getByText("Deposit to the account ending 0004.", { exact: false })).toBeVisible();
  await page.getByLabel("Flat amount for their work ($)").fill("400");
  await frozen(page, state, { p_kind: "US_CONTRACTOR", p_data: { request: { contractors: [{ netCents: 40000, method: "ACH" }] } } });
});

test("contractor abroad form", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const state = await openForm(page, "Pay non-US contractors", { payroll_contractors_read: [contractor(true)] });
  await answer(page, /outside the United States/, "YES");
  await page.getByLabel(/How much/).fill("100");
  await expect(page.getByText("Sent through Synthetic Transfers.")).toBeVisible();
  await frozen(page, state, { p_kind: "NON_US_CONTRACTOR", p_data: { request: { internationalTransfers: [{ amountMinorUnits: 10000, currency: "USD" }] } } });
});

test("pay made outside the system form", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const asked: Record<string, unknown>[] = [];
  const expected = { planHash: "h", payday: "2027-01-08", people: [{ staffId: employee, grossCents: 80000, taxCents: 0, netCents: 80000 }] };
  await openForm(page, "Record pay made outside the system", {
    payroll_employer_read: {
      needs_setup: [],
      settings: { pay_periods_per_year: 26, famli_employer_share_paid: false, federal_deposit_schedule: "MONTHLY", co_withholding_frequency: "QUARTERLY", denver_opt_enabled: true },
      co_sui_today: Object.fromEntries(["base", "support", "solvency"].map((k) => [k, { ratePerMillion: 1700, effectiveFrom: "2027-01-01", effectiveTo: "2027-12-31" }])),
    },
    "payroll-calculate": (body: Record<string, unknown>) => {
      asked.push(body);
      return body.mode === "SAVE_EXTERNAL_PAY"
        ? { status: "SAVED", stored: true, runId: body.runId, kind: "EXTERNAL_PAY", planHash: "h" }
        : { status: "PLAN", stored: false, runId: body.runId, ok: true, name: "Pay made outside payroll", payday: "2027-01-08", steps: [], questions: [], blocks: [], warnings: [], differences: [], afterwards: [], record: null, expected };
    },
  });
  await answer(page, "Who?", employee);
  await answer(page, /Why is this pay being recorded/, "HAND_WRITTEN_CHECK");
  await page.getByLabel("Check number").fill("1001");
  await page.getByLabel("Day it was handed over").fill("2027-01-08");
  await page.getByLabel("Gross pay ($)").fill("800");
  await page.getByLabel("Take-home pay ($)").fill("800");
  await answer(page, /already sent in/, "no");
  await answer(page, /Denver head tax already taken/, "no");
  await page.getByRole("button", { name: "Check the figures" }).click();
  await expect(page.getByText("Gross $800.00, taxes $0.00, take-home $800.00.")).toBeVisible();
  // Only what was typed goes up: no paystub from the browser.
  expect(asked[0]).toMatchObject({ mode: "PLAN_EXTERNAL_PAY", staffId: employee, why: "HAND_WRITTEN_CHECK", payday: "2027-01-08", netPaidCents: 80000, taxesAlreadyDeposited: false });
  expect(asked[0]).not.toHaveProperty("records");
  await page.getByRole("button", { name: "Save these figures" }).click();
  await expect.poll(() => asked.at(-1)).toMatchObject({ mode: "SAVE_EXTERNAL_PAY", runId: asked[0].runId, expected });
});

test("skip a payroll form", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await openForm(page, "Skip this payroll");
  await page.getByLabel(/being skipped/).fill("Synthetic closure");
  await frozen(page, state, { p_kind: "SKIP", p_data: { reason: "Synthetic closure", request: {} } }, "Skip this payroll");
});

test("an overpayment shows the server's plan and sends it for approval", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const asked: Record<string, unknown>[] = [];
  const state = await openForm(page, "Fix a payroll mistake", {
    payroll_payments_read: { run_id: runId, payment_started: true, sending_again: [], files: [], approval: null },
    "payroll-calculate": (body: Record<string, unknown>) => {
      asked.push(body);
      if (body.mode === "SAVE_CORRECTION") return { status: "SAVED", stored: true, runId: body.correctionRunId, kind: "FIX_MISTAKE", planHash: "h" };
      return {
        status: "PLAN", stored: false, runId, correctionRunId: body.correctionRunId, ok: true, markForCpa: false,
        expected: { planHash: "h", payday: "2027-01-15", people: [{ staffId: employee, grossCents: -10000, taxCents: 0, netCents: -10000 }] },
        steps: ["Approve. The original paycheck stays on record."], questions: [], blocks: [], warnings: [], afterwards: [], payToStaff: [],
        recoverFromStaff: [{ label: name, cents: 10000 }], recovery: null,
        freeze: { kind: "FIX_MISTAKE", data: { payday: "2027-01-15", period: { starts_on: "2027-01-03", ends_on: "2027-01-09" }, request: { records: [] }, reason: "Synthetic", corrects_run_id: runId } },
      };
    },
  });
  await answer(page, "Who is it about?", employee);
  await answer(page, "Which paycheck?", stubId);
  await page.getByRole("button", { name: /Someone was paid too much/ }).click();
  await page.getByLabel(/Regular pay: hours/).fill("35");
  await expect(page.getByLabel(/Regular pay: amount/)).toHaveValue("800.00");
  await page.getByLabel(/Regular pay: amount/).fill("700");
  await answer(page, "How will the extra come back?", "REPAYMENT");
  await page.getByLabel("Why?").fill("Synthetic hours mistake");
  await page.getByRole("button", { name: "Check what happens" }).click();
  await expect(page.getByText(`To get back from ${name}: $100.00`)).toBeVisible();
  expect(asked[0]).toMatchObject({ mode: "PLAN_CORRECTION", mistake: "OVERPAID", method: "REPAYMENT", people: [{ staffId: employee, earnings: [{ kind: "REGULAR", hours: 35, cents: 70000 }] }] });
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByText("Sent for approval.", { exact: false })).toBeVisible();
  expect(asked[1]).toMatchObject({ mode: "SAVE_CORRECTION", correctionRunId: asked[0].correctionRunId, expected: { planHash: "h" } });
  expect(state.frozen).toBeNull();
});

test("an underpayment keeps the chosen paycheck and links the new pay to it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await openForm(page, "Fix a payroll mistake", { payroll_payments_read: { run_id: runId, payment_started: true, sending_again: [], files: [], approval: null } });
  await answer(page, "Who is it about?", employee);
  await answer(page, "Which paycheck?", stubId);
  await page.getByRole("button", { name: /paid too little/i }).click();
  await page.getByRole("button", { name: "Pay it now on an extra payday" }).click();
  await page.getByLabel(`Amount for ${name}`).fill("25");
  await frozen(page, state, { p_kind: "OFF_CYCLE", p_data: { corrects_run_id: runId, corrects_stub_ids: [stubId], request: { reason: "FIX_MISTAKE", people: [{ staffId: employee, earnings: [{ kind: "ADJUSTMENT", cents: 2500 }] }] } } });
});

test("a reversed run says so and offers no payment controls", async ({ page }) => {
  await fixture(page, {
    answers: {
      payroll_approval_read: {
        period_id: periodId,
        run: { id: runId, kind: "REGULAR", content_hash: hash, frozen_by: employee, frozen_by_name: "Synthetic Blair", content: { payday: "2027-01-15", rows: [{ staff_id: employee, name }] } },
        approval: { approved_by_name: "Synthetic Avery", approved_at: now }, changed: false, change_problem: null, can_approve: false, problem: null, setup_checks: [],
        reversals: [{ id: stubId, run_id: runId, version: 1, reason: "Synthetic", recorded_at: now, recorded_by: "Synthetic Avery" }],
      },
    },
  });
  await page.goto(at(`run/${runId}`));
  await expect(page.getByRole("heading", { name: "This pay run was reversed" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Reversed by Synthetic Avery on Jan 11, 2027/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Approve|Download|uploaded|checks are written/ })).toHaveCount(0);
});

test("the approval page shows the figures with the button, and no button without them", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await fixture(page);
  await page.goto(at(`approve/RUN/${runId}`));
  await expect(page.getByText("Total cost", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  await fits(page, "approve-390");
  await page.getByRole("button", { name: "Approve this payroll" }).click();
  await expect(page.getByText("Approved, and the paystubs are made.")).toBeVisible();
  expect(state.written).toBe(true);
});

test("an answer the app cannot read is a plain sentence with a retry", async ({ page }) => {
  await fixture(page, { answers: { payroll_approval_read: { nonsense: true } } });
  await page.goto(at(`approve/RUN/${runId}`));
  await expect(page.getByText(/The app could not read the answer/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /try again|retry/i })).toBeVisible();
  await expect(page.getByText(/invalid_type|ZodError|"code"/)).toHaveCount(0);
});

test("a waiting bank account shows the account with Approve and Send back", async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await fixture(page, {
    answers: {
      "payroll-approvals": { kind: "BANK_ACCOUNT", id: stubId, version: null, staffId: employee, name, askedBy: "Synthetic Blair", askedAt: now, account: { last4: "0000", accountType: "CHECKING", holder: "CONSUMER", holdUntil: null } },
      payroll_bank_account_decide: (body: Record<string, unknown>) => (sent.push(body), { id: stubId, action: "decide" }),
    },
  });
  await page.goto(at(`approve/BANK_ACCOUNT/${stubId}`));
  await expect(page.getByText("Checking ending 0000")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Send back" }).click();
  await expect(page.getByText("Sent back. It will not be used.")).toBeVisible();
  expect(sent).toEqual([{ p_account: stubId, p_decision: "REJECTED", p_note: "" }]);
});

// ---------- States that need a particular server reply. Shapes follow api-types.ts and the migrations. ----------

async function look(page: Page, name: string) {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} at ${width}px`).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`${name}-${width}.png`), fullPage: true });
  }
}
const sentBackRow = (kind: "RUN" | "PAYMENTS", reason: string) => ({ id: stubId, kind, reason, sent_by: "Synthetic Blair", sent_at: now, answer: null, answered_by: null, answered_at: null });
const approvalRead = (over: Record<string, unknown> = {}) => ({
  period_id: periodId,
  run: { id: runId, kind: "REGULAR", content_hash: hash, frozen_by: employee, frozen_by_name: "Synthetic Blair", content: { payday: "2027-01-15", rows: [{ staff_id: employee, name }] } },
  approval: null, changed: false, change_problem: null, can_approve: true, problem: null, setup_checks: [], sent_back: null, ...over,
});
const approved = { approval: { approved_by_name: "Synthetic Avery", approved_at: now }, can_approve: false };
const calculated = {
  status: "CALCULATED", stored: true, runId, payday: "2027-01-15", totals, warnings: [], owed: [],
  people: [{ staffId: employee, grossCents: 80000, employeeTaxCents: 12000, deductionCents: 0, reimbursementCents: 0, netCents: 68000, warnings: [] }],
};
const paymentsRead = (over: Record<string, unknown> = {}) => ({
  run_id: runId, payment_started: false, sending_again: [], files: [], approval: null, sent_back: null, payment_complete: false, outstanding: [], methods: [], can_approve: true, approve_problem: null, ...over,
});

test("the second person sends a payroll back with a reason", async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  let returned = false;
  await fixture(page, {
    answers: {
      payroll_send_back: (body: Record<string, unknown>) => ((returned = true), sent.push(body), { id: body.p_id, action: "send_back" }),
    },
  });
  await page.route("**/rest/v1/rpc/payroll_approval_read", (route) => route.fulfill({ json: approvalRead(returned ? { sent_back: sentBackRow("RUN", "Synthetic: Friday hours are missing"), can_approve: false } : {}) }));
  await page.goto(at(`approve/RUN/${runId}`));
  await page.getByLabel(/Or say what to correct/).fill("Synthetic: Friday hours are missing", { timeout: 30_000 });
  await look(page, "send-back-form");
  await page.getByRole("button", { name: "Send back" }).click();
  await expect(page.getByText("Sent back to be corrected: Synthetic: Friday hours are missing")).toBeVisible();
  expect(sent).toEqual([{ p_id: expect.any(String), p_run: runId, p_kind: "RUN", p_reason: "Synthetic: Friday hours are missing" }]);
  await look(page, "sent-back-approver");

  // The preparer sees why, and what to do.
  await page.goto(at(`run/${runId}`));
  await expect(page.getByText("Correct it and save it again. It then comes back for approval.")).toBeVisible({ timeout: 30_000 });
  await look(page, "sent-back-preparer");
});

test("payments sent back wait for the preparer's answer", async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await fixture(page, {
    answers: {
      payroll_approval_read: approvalRead(approved),
      "payroll-calculate": calculated,
      payroll_send_back_answer: (body: Record<string, unknown>) => (sent.push(body), { id: body.p_id, action: "send_back_answer" }),
      payroll_payments_read: paymentsRead({ sent_back: sentBackRow("PAYMENTS", "Synthetic: check the account"), can_approve: false, approve_problem: "These payments were sent back: Synthetic: check the account. A pay manager must answer first" }),
    },
  });
  await page.goto(at(`run/${runId}`));
  await expect(page.getByText("Sent back by Synthetic Blair:")).toBeVisible({ timeout: 30_000 });
  await look(page, "payments-sent-back");
  await page.getByLabel("What did you correct or check?").fill("Synthetic: confirmed by phone");
  await page.getByRole("button", { name: "Answer and ask again" }).click();
  await expect.poll(() => sent).toEqual([{ p_id: stubId, p_note: "Synthetic: confirmed by phone" }]);
});

test("a file that was replaced is refused by name", async ({ page }) => {
  const file = { id: stubId, kind: "BANK_FILE", created_at: now, created_by: "Synthetic Avery", replaced: false, items: [], status: "MADE", sent_on: null };
  await fixture(page, {
    answers: {
      payroll_approval_read: approvalRead(approved),
      "payroll-calculate": calculated,
      payroll_payments_read: paymentsRead({ payment_started: true, files: [file], approval: { batch_hash: hash, total_cents: 68000, approved_by: "Synthetic Avery", approved_at: now } }),
    },
  });
  await page.route("**/functions/v1/payroll-files", (route) =>
    route.request().postDataJSON()?.kind === "MARK_SENT"
      ? route.fulfill({ status: 409, json: { error: "Another file has taken the place of this one.", code: "FILE_NOT_CURRENT", problems: [{ code: "CURRENT_FILE", message: "The current file is synthetic-2.ach.", about: periodId }] } })
      : route.fallback(),
  );
  await page.goto(at(`run/${runId}`));
  await page.getByRole("button", { name: "I uploaded it" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Yes, I uploaded it" }).click();
  await expect(page.getByText("The current file is synthetic-2.ach.")).toBeVisible();
  await expect(page.getByText("Use the current file shown here: upload or mark that one instead.")).toBeVisible();
  await look(page, "file-not-current");
});

const waitingItem = (kind: string, id: string, version: number | null, rest: Record<string, unknown>) => ({ kind, id, version, staffId: null, name: null, askedBy: "Synthetic Blair", askedAt: now, ...rest });

async function decideItem(page: Page, kind: string, id: string, rpc: string, item: Record<string, unknown>) {
  const sent: Record<string, unknown>[] = [];
  await fixture(page, { answers: { "payroll-approvals": item, [rpc]: (body: Record<string, unknown>) => (sent.push(body), { id }) } });
  await page.goto(at(`approve/${kind}/${id}`));
  await expect(page.getByText("Asked by Synthetic Blair.")).toBeVisible({ timeout: 30_000 });
  return sent;
}

test("approving safety settings", async ({ page }) => {
  const sent = await decideItem(page, "SAFETY", "SAFETY", "payroll_safety_decide",
    waitingItem("SAFETY", "SAFETY", 3, { proposed: { bankHoldDays: 5, sensitiveRetentionDays: null }, inUse: { bankHoldDays: 7, sensitiveRetentionDays: 1460 } }));
  await expect(page.getByText("A changed bank account waits: 5 days (now 7 days).")).toBeVisible();
  await expect(page.getByText("Numbers are kept: not set (now 1460 days).")).toBeVisible();
  await look(page, "approve-safety");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect.poll(() => sent).toEqual([{ p_version: 3, p_decision: "APPROVED" }]);
});

test("approving a file with Social Security numbers", async ({ page }) => {
  const sent = await decideItem(page, "EXPORT", stubId, "payroll_export_decide",
    waitingItem("EXPORT", stubId, null, { fileKind: "CO_UI_WAGES", period: "2027-Q1", draft: false, reason: "Synthetic: quarterly report", expiresAt: "2027-01-13T12:00:00Z" }));
  await expect(page.getByText(/Make the Colorado unemployment wage file for 2027-Q1/)).toBeVisible();
  await look(page, "approve-export");
  await page.getByRole("button", { name: "Send back" }).click();
  await expect.poll(() => sent).toEqual([{ p_id: stubId, p_decision: "REJECTED", p_note: "" }]);
});

for (const [answerName, decision, note] of [["Yes, it is a real problem", "CONFIRMED", ""], ["Dismiss it", "DISMISSED", "Synthetic: the page shows the same figure"]] as const) {
  test(`a reported tax change: ${decision.toLowerCase()}`, async ({ page }) => {
    const sent = await decideItem(page, "LAW_CHALLENGE", stubId, "payroll_law_challenge_decide",
      waitingItem("LAW_CHALLENGE", stubId, null, {
        year: 2027, key: "fed.ss-wage-base", valueName: "Social Security wage base", valueInUse: "$192,300 a year",
        sourceUrl: "https://example.test/official", result: "UPDATED", note: "Synthetic: the official page shows a new figure",
      }));
    await expect(page.getByText("The system uses: $192,300 a year")).toBeVisible();
    await expect(page.getByRole("button", { name: "Dismiss it" })).toBeDisabled();
    await look(page, `approve-law-${decision.toLowerCase()}`);
    if (note) await page.getByLabel("Note (needed to dismiss it)").fill(note);
    await page.getByRole("button", { name: answerName }).click();
    await expect.poll(() => sent).toEqual([{ p_id: stubId, p_decision: decision, p_note: note }]);
  });
}

const planChanged = {
  error: "The figures are not the ones you saw, so nothing was saved. Look at the new ones, then save again.", code: "PLAN_CHANGED",
  problems: [{ code: "AMOUNT", message: "Take-home pay comes to $790.00, not $800.00.", about: employee }],
};
const seen = (netCents: number) => ({ planHash: `h${netCents}`, payday: "2027-01-08", people: [{ staffId: employee, grossCents: 80000, taxCents: 80000 - netCents, netCents }] });

test("outside pay: changed figures are named and the new ones shown", async ({ page }) => {
  let refused = false;
  const asked: Record<string, unknown>[] = [];
  await openForm(page, "Record pay made outside the system", {
    payroll_employer_read: {
      needs_setup: [],
      settings: { pay_periods_per_year: 26, famli_employer_share_paid: false, federal_deposit_schedule: "MONTHLY", co_withholding_frequency: "QUARTERLY", denver_opt_enabled: false },
      co_sui_today: { base: null, support: null, solvency: null },
    },
  });
  await page.route("**/functions/v1/payroll-calculate", (route) => {
    const body = route.request().postDataJSON() ?? {};
    asked.push(body);
    if (body.mode === "SAVE_EXTERNAL_PAY") return ((refused = true), route.fulfill({ status: 409, json: planChanged }));
    return route.fulfill({
      json: {
        status: "PLAN", stored: false, runId: body.runId, ok: true, name: "Pay made outside payroll", payday: "2027-01-08", steps: [], questions: [], blocks: [], warnings: [],
        differences: refused ? [{ code: "FIT", enteredCents: 0, figuredCents: 1000 }] : [], afterwards: [], record: null, expected: seen(refused ? 79000 : 80000),
      },
    });
  });
  await answer(page, "Who?", employee);
  await answer(page, /Why is this pay being recorded/, "HAND_WRITTEN_CHECK");
  await page.getByLabel("Check number").fill("1001");
  await page.getByLabel("Day it was handed over").fill("2027-01-08");
  await page.getByLabel("Gross pay ($)").fill("800");
  await page.getByLabel("Take-home pay ($)").fill("800");
  await answer(page, /already sent in/, "no");
  await look(page, "outside-pay-form");
  await page.getByRole("button", { name: "Check the figures" }).click();
  await expect(page.getByText("Gross $800.00, taxes $0.00, take-home $800.00.")).toBeVisible();
  await look(page, "outside-pay-figures");
  await page.getByRole("button", { name: "Save these figures" }).click();
  await expect(page.getByText("Take-home pay comes to $790.00, not $800.00.")).toBeVisible();
  await expect(page.getByText("Gross $800.00, taxes $10.00, take-home $790.00.")).toBeVisible();
  await look(page, "outside-pay-changed");
  expect(asked.map((a) => a.mode)).toEqual(["PLAN_EXTERNAL_PAY", "SAVE_EXTERNAL_PAY", "PLAN_EXTERNAL_PAY"]);
});

test("correction: changed figures are named and nothing is saved", async ({ page }) => {
  let planned = 0;
  await openForm(page, "Fix a payroll mistake", { payroll_payments_read: paymentsRead({ payment_started: true }) });
  await page.route("**/functions/v1/payroll-calculate", (route) => {
    const body = route.request().postDataJSON() ?? {};
    if (body.mode === "SAVE_CORRECTION") return route.fulfill({ status: 409, json: planChanged });
    planned += 1;
    return route.fulfill({
      json: {
        status: "PLAN", stored: false, runId, correctionRunId: body.correctionRunId, ok: true, markForCpa: false,
        steps: ["Approve. The original paycheck stays on record."], questions: [], blocks: [], warnings: [], afterwards: [], payToStaff: [],
        recoverFromStaff: [{ label: name, cents: 10000 }], recovery: null, expected: seen(80000), freeze: null,
      },
    });
  });
  await answer(page, "Who is it about?", employee);
  await answer(page, "Which paycheck?", stubId);
  await page.getByRole("button", { name: /Someone was paid too much/ }).click();
  await page.getByLabel(/Regular pay: amount/).fill("700");
  await answer(page, "How will the extra come back?", "REPAYMENT");
  await page.getByLabel("Why?").fill("Synthetic hours mistake");
  await look(page, "correction-form");
  await page.getByRole("button", { name: "Check what happens" }).click();
  await expect(page.getByRole("button", { name: "Send for approval" })).toBeVisible();
  await look(page, "correction-plan");
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByText("Take-home pay comes to $790.00, not $800.00.")).toBeVisible();
  await expect(page.getByText("Sent for approval.", { exact: false })).toHaveCount(0);
  await look(page, "correction-changed");
  expect(planned).toBe(2);
});


// Signed in without the code. The database and the functions refuse, and the screen offers the way through.
const prompt = (page: Page) => page.getByRole("link", { name: "Turn on two-step sign-in" }).first();

for (const [screen, path] of [["a pay run", `run/${runId}`], ["approving", `approve/RUN/${runId}`], ["more pay options", "more"], ["a run's paystubs", `run/${runId}/paystubs`]] as const) {
  test(`without two-step, ${screen} offers it`, async ({ page }) => {
    await fixture(page, { aal: "aal1" });
    await page.route("**/rest/v1/rpc/payroll_**", (route) => route.fulfill(twoStepRefusal));
    await page.route("**/rest/v1/rpc/people_read", (route) => route.fulfill(twoStepRefusal));
    await page.route("**/functions/v1/payroll-**", (route) => route.fulfill(twoStepFunctionRefusal));
    await page.goto(at(path));
    // Where the server would not load the page at all, someone with no authenticator is led straight to setting one up.
    if (path === "more") await expect(page.getByRole("heading", { name: "Two-step setup page" })).toBeVisible({ timeout: 30_000 });
    else await expect(prompt(page)).toBeVisible({ timeout: 30_000 });
  });
}

test("paying someone again after a reversal opens with them chosen and a payday in the new year", async ({ page }) => {
  await fixture(page, { answers: { people_read: people, payroll_contractors_read: [contractor(false)] } });
  await page.clock.setFixedTime(new Date("2027-01-12T18:00:00Z"));
  await page.goto(at("more?again=66666666-6666-4666-8666-666666666666&type=contractor&after=2026-12-28"));
  await expect(page.getByLabel("Payday")).toHaveValue(/^2027-/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Pay US contractors" })).toBeVisible();
  await page.goto(at(`more?again=${employee}&type=staff&after=2026-12-28`));
  await expect(page.getByLabel("Payday")).toHaveValue(/^2027-/, { timeout: 30_000 });
  await expect(page.getByLabel(`Amount for ${name}`)).toBeVisible();
});

// A year with no pay rules yet must close what cannot be done, never break the page.
test("January 2028: mistakes can still be fixed, and paying again says the 2028 rules are missing", async ({ page }) => {
  await fixture(page, { answers: { people_read: people, payroll_contractors_read: [contractor(false)] } });
  await page.route("**/rest/v1/rpc/payroll_stubs_read", (route) => route.fulfill({ json: route.request().postDataJSON().p_year === 2027 ? [stubRow] : [] }));
  await page.clock.setFixedTime(new Date("2028-01-12T18:00:00Z"));
  await page.goto(at("more"));
  await page.getByRole("button", { name: "Fix a payroll mistake" }).click({ timeout: 30_000 });
  await answer(page, "Who is it about?", employee);
  await answer(page, "Which paycheck?", stubId);
  await expect(page.getByRole("button", { name: /Someone was paid too much/ })).toBeVisible();
  for (const [who, type] of [[employee, "staff"], ["66666666-6666-4666-8666-666666666666", "contractor"]]) {
    await page.goto(at(`more?again=${who}&type=${type}&after=2027-12-28`));
    await expect(page.getByText("The 2028 tax tables and pay rules are not in the app yet", { exact: false })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("link", { name: "Open the 2028 tax year check" })).toHaveAttribute("href", /\/hub\/team\/payroll\/year\/2028/);
    await expect(page.getByRole("button", { name: "Save and review" })).toHaveCount(0);
  }
});

test("January 2027: paying again after a December payday fills a 2027 payday", async ({ page }) => {
  await fixture(page, { answers: { people_read: people } });
  await page.clock.setFixedTime(new Date("2027-01-05T18:00:00Z"));
  await page.goto(at(`more?again=${employee}&type=staff&after=2026-12-28`));
  await expect(page.getByLabel("Payday")).toHaveValue(/^2027-/, { timeout: 30_000 });
});

// The rules that matter are those of the new payday, not of today's year.
for (const [when, today, open] of [["December 2026", "2026-12-21T18:00:00Z", true], ["mid-2027", "2027-07-14T18:00:00Z", true], ["January 2028", "2028-01-12T18:00:00Z", false]] as const) {
  test(`${when}: "paid too little" is ${open ? "open" : "closed with its reason"}`, async ({ page }) => {
    await fixture(page, { answers: { people_read: people } });
    await page.route("**/rest/v1/rpc/payroll_stubs_read", (route) => route.fulfill({ json: route.request().postDataJSON().p_year === 2027 ? [stubRow] : [] }));
    await page.clock.setFixedTime(new Date(today));
    await page.goto(at("more"));
    await page.getByRole("button", { name: "Fix a payroll mistake" }).click({ timeout: 30_000 });
    await answer(page, "Who is it about?", employee);
    await answer(page, "Which paycheck?", stubId);
    const little = page.getByRole("button", { name: /Someone was paid too little/ });
    if (open) await expect(little).toBeEnabled();
    else {
      await expect(little).toBeDisabled();
      await expect(little).toContainText(/2028 .*not been added yet/);
    }
  });
}
