import { expect, test } from "@playwright/test";
import { answers, checkWidths, open, runId, staff, stubContent } from "./payroll-c/fixture";

const data: Record<string, unknown> = {
  runs: [{ id: runId, kind: "REGULAR", version: 1, approved: true, superseded: false, reason: null, frozen_at: "2027-02-02T00:00:00Z", frozen_by: "Synthetic Avery", content: { payday: "2027-02-05" } }],
  stubs: [{ id: "p1", run_id: runId, staff_id: staff, name: "Synthetic Casey", payday: "2027-02-05", superseded: false, ssn_last_four: "0000", bank_last_four: "1111", content: stubContent }],
  liabilities: answers.payroll_liabilities_read,
  deposits: [],
  filings: [],
  approvals: [],
  audit: { rows: [{ seq: 1, id: "a1", created_at: "2027-02-03T12:00:00Z", actor_name: "Synthetic Riley", action: "inhouse:approve", subject: runId, details: { version: 1 }, row_hash: "x" }], next_before: null },
  audit_verify: { ok: false, first_bad_seq: 7, rows: 9 },
  payment_files: [{ id: "f1", kind: "BANK_FILE", run_id: runId, payday: "2027-02-05", period: null, file_name: "synthetic.ach", sha256: "a".repeat(64), status: "SENT", made_by: "Synthetic Avery", made_at: "2027-02-03T12:00:00Z", sent_on: "2027-02-03", sent_by: "Synthetic Avery", replace_reason: null, void_reason: null }],
  accounting_postings: [{ id: "a2", run_id: runId, deposit_id: null, version: 1, mapping_version: 3, entry_sha256: "b".repeat(64), posted_by: "Synthetic Riley", posted_at: "2027-02-06T12:00:00Z", payday: "2027-02-05", agency: null, period_end: null }],
};

test("accountant: read-only records, broken chain indicator and evidence", async ({ page }) => {
  const sent = await open(page, "accountant", {
    refusals: { payroll_read: { status: 403, json: { code: "42501", message: "Staff access required" } } },
  });
  await page.route("**/rest/v1/rpc/auditor_read", async (route) => {
    const resource = route.request().postDataJSON().p_resource as string;
    await route.fulfill({ json: { resource, data: data[resource] } });
  });
  await page.reload();
  await expect(page.getByRole("cell", { name: "Regular payroll" })).toBeVisible({ timeout: 30_000 });
  // The year checks answer too: nothing on this page is left failing.
  await expect(page.getByRole("region", { name: "2027 tax year check" }).getByRole("heading", { name: /2027 needs \d+ checks/ })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByLabel("Show", { exact: true }).selectOption("stubs");
  await expect(page.getByRole("cell", { name: "ends 0000" })).toBeVisible();
  await checkWidths(page, "accountant-stubs");
  await page.getByLabel("Show", { exact: true }).selectOption("files");
  await expect(page.getByRole("cell", { name: /^Sent\./ })).toBeVisible();
  await checkWidths(page, "accountant-files");
  await page.getByLabel("Show", { exact: true }).selectOption("posted");
  await expect(page.getByRole("cell", { name: "1 (accounts version 3)" })).toBeVisible();
  await checkWidths(page, "accountant-posted");
  await page.getByLabel("Show", { exact: true }).selectOption("evidence");
  await page.getByLabel("Evidence for").selectOption(runId);
  await expect(page.getByText("Something is still missing.")).toBeVisible();
  await checkWidths(page, "accountant-evidence");
  await page.getByLabel("Show", { exact: true }).first().selectOption("log");
  await expect(page.getByText("Broken: the first broken link is entry 7.")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Synthetic Riley" })).toBeVisible();
  await checkWidths(page, "accountant-log");
  await expect(page.getByRole("button", { name: /save|record|approve|delete|give|end access/i })).toHaveCount(0);
  expect(sent.filter((s) => /command|save|posted|approve$/.test(s.name))).toEqual([]);
});

test("accountant: no access shows the server's sentence and the email to send", async ({ page }) => {
  await open(page, "accountant", {
    refusals: {
      payroll_read: { status: 403, json: { code: "42501", message: "Staff access required" } },
      auditor_read: { status: 403, json: { code: "42501", message: "Auditor access required" } },
    },
  });
  await expect(page.getByRole("alert")).toContainText("Auditor access required.", { timeout: 30_000 });
  await expect(page.getByText("synthetic@example.test")).toBeVisible();
  await checkWidths(page, "accountant-refused");
});

test("accountant access: an administrator grants with account numbers off by default", async ({ page }) => {
  const sent = await open(page, "accountant-access");
  await page.getByLabel("Their email").fill("accountant@example.test", { timeout: 30_000 });
  await expect(page.getByLabel("Let them see the employer's account numbers")).not.toBeChecked();
  await checkWidths(page, "access");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect.poll(() => sent.find((s) => s.name === "payroll_auditor_command")?.body).toMatchObject({
    p_action: "grant",
    p_data: { auditor_email: "accountant@example.test", show_account_numbers: false, expires_at: "2027-03-31T23:59:00-07:00" },
  });
});
