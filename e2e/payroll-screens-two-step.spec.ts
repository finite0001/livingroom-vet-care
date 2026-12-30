// Signed in without the code: each of these screens is refused by the backend and offers the way through.
import { expect, test } from "@playwright/test";
import { twoStepFunctionRefusal, twoStepRefusal } from "./fixtures/payroll-session.ts";
import { open } from "./payroll-c/fixture";

for (const screen of ["due", "filings", "books", "accountant", "accountant-access"]) {
  test(`without two-step, ${screen} offers it`, async ({ page }) => {
    const rpc = ["payroll_liabilities_read", "payroll_ledger_read", "payroll_stubs_read", "payroll_staff_info_read", "payroll_payment_setup_read", "payroll_employer_read", "payroll_auditor_read", "payroll_approval_read", "payroll_audit_read", "payroll_audit_verify", "payroll_accounting_postings_read", "auditor_read"];
    const functions = ["payroll-due", "payroll-law", "payroll-accounting"];
    await open(page, screen, {
      aal: "aal1",
      refusals: { ...Object.fromEntries(rpc.map((n) => [n, twoStepRefusal])), ...Object.fromEntries(functions.map((n) => [n, twoStepFunctionRefusal])) },
    });
    await expect(page.getByRole("link", { name: "Turn on two-step sign-in" }).first()).toBeVisible({ timeout: 30_000 });
  });
}
