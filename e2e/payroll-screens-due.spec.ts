import { expect, test } from "@playwright/test";
import { buildDue } from "../supabase/functions/_shared/payroll/server/due.ts";
import { dueFacts } from "./payroll-c/due-facts.ts";
import { checkWidths, open } from "./payroll-c/fixture";

test("what is due: agency steps, copy amount, record the payment", async ({ page }) => {
  const sent = await open(page, "due");
  await expect(page.getByText(/^Pay \$200\.00 to .+ Start by .+\.$/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Pay", exact: true }).click();
  await expect(page.getByText("Choose Synthetic tax for", { exact: false })).toBeVisible();
  await expect(page.getByText("Enter $200.00 and submit.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy amount" })).toBeVisible();
  await expect(page.getByRole("button", { name: "By direct deposit file" })).toHaveCount(0);
  await checkWidths(page, "due");
  await page.getByLabel("Confirmation number").fill("Synthetic-123");
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect.poll(() => sent.find((s) => s.name === "payroll_ledger_command")?.body.p_data).toMatchObject({
    agency: "IRS_941", amount_cents: 20000, method: "AGENCY_SITE", confirmation: "Synthetic-123", paid_on: "2027-03-01",
  });
  await page.getByRole("tab", { name: "History" }).click();
  await expect(page.getByRole("heading", { name: "Paid and filed" })).toBeVisible();
});

test("what is due: unconfirmed steps say needs setup, and a refused save keeps its request number", async ({ page }) => {
  const sent = await open(page, "due", {
    answers: { payroll_payment_setup_read: { limits: null, agencies: [] } },
    refusals: { payroll_ledger_command: { status: 403, json: { code: "42501", message: "Two-step sign-in required" } } },
  });
  await page.getByRole("button", { name: "Pay", exact: true }).click({ timeout: 30_000 });
  await expect(page.getByText("Needs setup: the steps for paying", { exact: false })).toBeVisible();
  await page.getByLabel("Confirmation number").fill("Synthetic-123");
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByRole("alert")).toContainText("Two-step sign-in required. Set up two-step sign-in");
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect.poll(() => sent.filter((s) => s.name === "payroll_ledger_command").length).toBe(2);
  const ids = sent.filter((s) => s.name === "payroll_ledger_command").map((s) => s.body.p_id);
  expect(ids[0]).toBe(ids[1]);
});

test("due soon summary shows the count and the top items", async ({ page }) => {
  await open(page, "soon");
  await expect(page.getByRole("heading", { name: /Due soon \(\d+\)/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "See everything due" })).toBeVisible();
  await checkWidths(page, "due-soon");
});

test("what is due: a deposit paid after a credit is not shown as overdue", async ({ page }) => {
  const over = { payday: "2027-06-04", returnPeriodEnd: "2027-06-30", cents: 113748, deposit: 78842, credit: 34906 };
  await open(page, "due", { today: "2027-07-20T17:00:00Z", answers: { "payroll-due": buildDue(dueFacts(over), "2027-07-20") } });
  await expect(page.getByRole("heading", { name: "Later" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("$349.06", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Overdue" })).toHaveCount(0);
});

for (const [season, today] of [["December", "2026-12-15T17:00:00Z"], ["mid-year", "2027-06-15T17:00:00Z"]]) {
  test(`${season}: tax with no rules yet is shown at the top with its amount, on every tab`, async ({ page }) => {
    const message = "$200.00 is owed to IRS for paydays in 2028. The due date cannot be shown yet. The 2028 rules are not in the app yet.";
    const due = buildDue(dueFacts({}), today.slice(0, 10));
    await open(page, "due", { today, answers: { "payroll-due": { ...due, problems: [{ message, setup: false }] } } });
    await expect(page.getByText(message)).toBeVisible({ timeout: 30_000 });
    await page.getByRole("tab", { name: "History" }).click();
    await expect(page.getByText(message)).toBeVisible();
    await open(page, "soon", { today, answers: { "payroll-due": { ...due, problems: [{ message, setup: false }] } } });
    await expect(page.getByText(message)).toBeVisible({ timeout: 30_000 });
  });
}
