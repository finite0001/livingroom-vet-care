import { expect, test } from "@playwright/test";
import { checkWidths, open, runId } from "./payroll-c/fixture";

const entry = {
  docNumber: "SYN-1", date: "2027-02-05", version: 1, mappingVersion: 3, entrySha256: "ab".repeat(32), debitCents: 200000, creditCents: 200000,
  lines: [
    { account: "Synthetic wages expense account with a long name", description: "Wages", debitCents: 200000, creditCents: 0 },
    { account: "Synthetic clearing", description: "Take-home pay", debitCents: 0, creditCents: 200000 },
  ],
  files: [
    { name: "SYN-1-quickbooks.csv", contentType: "text/csv", text: "Synthetic" },
    { name: "SYN-1-ledger.csv", contentType: "text/csv", text: "Synthetic" },
  ],
};

test("books: preview, download, mark posted, clearing and tax owed", async ({ page }) => {
  const sent = await open(page, "books", { answers: { "payroll-accounting": entry } });
  await page.getByRole("button", { name: "Show accounting file" }).click({ timeout: 30_000 });
  await expect(page.getByText("Balanced", { exact: true })).toBeVisible();
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download QuickBooks file" }).click();
  expect((await waiting).suggestedFilename()).toBe("SYN-1-quickbooks.csv");
  await checkWidths(page, "books-entry");
  await page.getByRole("button", { name: "Mark as posted" }).click();
  await expect.poll(() => sent.find((s) => s.name === "payroll_accounting_posted")?.body).toMatchObject({
    p_run: runId, p_deposit: null, p_version: 1, p_mapping_version: 3, p_entry_sha256: "ab".repeat(32),
  });
  await page.getByRole("tab", { name: "Did everyone get paid?" }).click();
  await expect(page.getByText("1 payday is not fully paid yet.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Check the .* payments$/ })).toBeVisible();
  await checkWidths(page, "books-clearing");
  await page.getByRole("tab", { name: "Tax owed" }).click();
  await expect(page.getByRole("cell", { name: "2027-Q1" })).toBeVisible();
  await checkWidths(page, "books-tax");
});

test("books: accounts not chosen links to setup", async ({ page }) => {
  await open(page, "books", {
    refusals: { "payroll-accounting": { status: 409, json: { error: "Choose the accounts payroll posts to first.", code: "ACCOUNTS_NOT_SET_UP" } } },
  });
  await page.getByRole("button", { name: "Show accounting file" }).click({ timeout: 30_000 });
  await expect(page.getByRole("alert")).toContainText("Choose the accounts payroll posts to first.");
  await expect(page.getByRole("link", { name: "Choose the accounts in payroll setup" })).toBeVisible();
});
