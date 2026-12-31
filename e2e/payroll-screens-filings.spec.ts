import { expect, test } from "@playwright/test";
import { checkWidths, open } from "./payroll-c/fixture";

test("filings: figures, checks, and recording a filed return", async ({ page }) => {
  const sent = await open(page, "filings", { today: "2027-04-02T17:00:00Z" });
  await page.getByLabel("Return", { exact: true }).selectOption("FORM_941:2027-Q1", { timeout: 30_000 });
  await expect(page.getByText("Line 2: Wages and other pay")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Checks" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Print" })).toBeVisible();
  await checkWidths(page, "filings-941");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "Print" })).toBeHidden();
  await expect(page.getByText("Signature", { exact: false })).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  await page.getByLabel("Confirmation number").fill("Synthetic-941");
  await page.getByRole("button", { name: "Record as filed" }).click();
  await expect.poll(() => sent.find((s) => s.name === "payroll_ledger_command")?.body.p_data).toMatchObject({
    agency: "IRS_941", form: "941", period_start: "2027-01-01", period_end: "2027-03-31", filed_on: "2027-04-02",
    figures: { title: expect.any(String), lines: expect.any(Array) },
  });
  // No file was made, so the database fingerprints the figures itself.
  expect(sent.find((s) => s.name === "payroll_ledger_command")?.body.p_data).not.toHaveProperty("file_sha256");
  expect(sent.find((s) => s.name === "payroll-due" && s.body.kind === "FILING_FIGURES")?.body).toEqual({ kind: "FILING_FIGURES", year: 2027, taskId: "FORM_941:2027-Q1" });
  await page.getByLabel("Return", { exact: true }).selectOption("CO_UI_REPORT:2027-Q1");
  await expect(page.getByRole("cell", { name: "Synthetic Casey" })).toBeVisible();
  await checkWidths(page, "filings-unemployment");
  await page.getByLabel("Return", { exact: true }).selectOption("tie-out");
  await expect(page.getByRole("heading", { name: "Year-end check" })).toBeVisible();
  await checkWidths(page, "filings-tie-out");
});

test("filings: a practice file is labelled DRAFT and a repeat file asks why", async ({ page }) => {
  const sent = await open(page, "filings", {
    today: "2028-01-05T18:00:00Z",
    answers: {
      "payroll-files": {
        sha256: "a".repeat(64), draft: true, layoutConfirmed: false, people: 1, checks: [], notes: [],
        file: { name: "synthetic-draft.txt", contentType: "text/plain", base64: Buffer.from("Synthetic").toString("base64") },
      },
    },
  });
  await page.getByLabel("Return", { exact: true }).selectOption("W2_SSA:2027", { timeout: 30_000 });
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download practice draft" }).click();
  expect((await waiting).suggestedFilename()).toBe("synthetic-draft.txt");
  await expect(page.getByText("DRAFT: do not upload this file.")).toBeVisible();
  expect(sent.find((s) => s.name === "payroll-files")?.body).toEqual({ kind: "W2_EFW2", year: 2027, draft: true });
  await checkWidths(page, "filings-draft");
});

test("filings: a missing rate says needs setup", async ({ page }) => {
  await open(page, "filings", { today: "2027-04-02T17:00:00Z" });
  // The list loads; only the figures are refused.
  await page.route("**/functions/v1/payroll-due", (route) =>
    route.request().postDataJSON().kind === "FILING_FIGURES"
      ? route.fulfill({ status: 409, json: { error: "Needs setup: the Colorado unemployment rates.", code: "SETUP_MISSING" } })
      : route.fallback(),
  );
  await page.getByLabel("Return", { exact: true }).selectOption("CO_UI_REPORT:2027-Q1", { timeout: 30_000 });
  await expect(page.getByText("Needs setup: the Colorado unemployment rates", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open payroll setup" })).toBeVisible();
});

for (const [task, kind, period] of [["W2_SSA:2027", "W2_EFW2", "2027"], ["CO_UI_REPORT:2027-Q1", "CO_UI_WAGES", "2027-Q1"]] as const) {
  test(`filings: ${kind} with numbers asks a second person first`, async ({ page }) => {
    const sent = await open(page, "filings", {
      today: "2028-01-05T18:00:00Z",
      refusals: { "payroll-files": { status: 409, json: { error: "This file holds Social Security numbers. Ask a second person to approve making it first.", code: "EXPORT_NOT_APPROVED" } } },
      answers: { payroll_export_request: { id: "66666666-6666-4666-8666-666666666666", status: "WAITING" } },
    });
    if (period.includes("Q")) await page.getByLabel("Year", { exact: true }).selectOption("2027", { timeout: 30_000 });
    await page.getByLabel("Return", { exact: true }).selectOption(task, { timeout: 30_000 });
    await page.getByRole("button", { name: "Download upload file" }).click();
    await page.getByLabel("What is the file for? (no numbers)").fill("Synthetic filing");
    await checkWidths(page, `export-ask-${period}`);
    await page.getByRole("button", { name: "Ask for approval" }).click();
    await expect(page.getByText("Asked. A second person approves it", { exact: false })).toBeVisible();
    expect(sent.find((s) => s.name === "payroll_export_request")?.body).toEqual({ p_id: expect.any(String), p_kind: kind, p_period: period, p_draft: false, p_reason: "Synthetic filing" });
    await checkWidths(page, `export-asked-${period}`);
  });
}

test("filings: earlier requests for a file show as waiting, approved, used and refused", async ({ page }) => {
  const request = (status: string, over: Record<string, unknown> = {}) => ({
    id: `request-${status}`, kind: "W2_EFW2", period: "2027", draft: false, requested_by: "Synthetic Avery", requested_at: "2028-01-04T18:00:00Z",
    status, decided_by: "Synthetic Riley", decided_at: "2028-01-04T19:00:00Z", note: "", expires_at: "2028-01-05T19:00:00Z", ...over,
  });
  await open(page, "filings", {
    today: "2028-01-05T18:00:00Z",
    refusals: { "payroll-files": { status: 409, json: { error: "This file holds Social Security numbers. Ask a second person to approve making it first.", code: "EXPORT_NOT_APPROVED" } } },
    answers: {
      payroll_export_requests_read: [
        request("WAITING"), request("APPROVED"), request("USED"), request("REJECTED", { note: "Synthetic: wrong year" }),
        request("WAITING", { id: "other-file", kind: "CO_W2", requested_by: "Synthetic Other" }),
      ],
    },
  });
  await page.getByLabel("Return", { exact: true }).selectOption("W2_SSA:2027", { timeout: 30_000 });
  const list = page.getByRole("list", { name: "Requests for this file" });
  await expect(list.getByRole("listitem")).toHaveCount(4);
  await expect(list.getByText("Waiting for a second person. Asked by Synthetic Avery", { exact: false })).toBeVisible();
  await expect(list.getByText("Approved by Synthetic Riley. Download it before Jan 5", { exact: false })).toBeVisible();
  await expect(list.getByText("Used: the file was downloaded.", { exact: false })).toBeVisible();
  await expect(list.getByText("Refused by Synthetic Riley: Synthetic: wrong year")).toBeVisible();
  // One is already asked, so there is nothing more to ask for.
  await page.getByRole("button", { name: "Download upload file" }).click();
  await expect(page.getByRole("alert")).toContainText("Ask a second person");
  await expect(page.getByRole("button", { name: "Ask for approval" })).toHaveCount(0);
  await checkWidths(page, "export-requests");
});

test("filings: only a final return can be recorded before its period ends", async ({ page }) => {
  const sent = await open(page, "filings", { today: "2027-03-15T17:00:00Z" });
  await page.getByLabel("Return", { exact: true }).selectOption("FORM_941:2027-Q1", { timeout: 30_000 });
  await expect(page.getByText("which has not ended", { exact: false })).toBeVisible();
  await page.getByLabel("This is our final return because the business has stopped paying wages").check();
  await page.getByLabel("Confirmation number").fill("Synthetic-final");
  await page.getByRole("button", { name: "Record as filed" }).click();
  await expect.poll(() => sent.find((s) => s.name === "payroll_ledger_command")?.body.p_data).toMatchObject({ filed_on: "2027-03-15", final_return: true });
});

test("filings: no final-return box once the period has ended", async ({ page }) => {
  await open(page, "filings", { today: "2027-04-02T17:00:00Z" });
  await page.getByLabel("Return", { exact: true }).selectOption("FORM_941:2027-Q1", { timeout: 30_000 });
  await expect(page.getByLabel("Confirmation number")).toBeVisible();
  await expect(page.getByLabel("This is our final return because the business has stopped paying wages")).toHaveCount(0);
});

test("filings: pay not marked as sent is shown first, above the figures", async ({ page }) => {
  await open(page, "filings", { today: "2027-04-02T17:00:00Z" });
  const problem = "Synthetic Casey (payday 2027-01-15) is not marked as sent, and is counted here. Mark it as sent, or cancel it, before filing.";
  await page.route("**/functions/v1/payroll-due", (route) =>
    route.request().postDataJSON().kind === "FILING_FIGURES"
      ? route.fulfill({ json: { kind: "FILING_FIGURES", title: "Synthetic return", lines: [], tables: [], notes: [], checks: [{ ok: false, message: problem }] }, headers: { "access-control-allow-origin": "*" } })
      : route.fallback(),
  );
  await page.getByLabel("Return", { exact: true }).selectOption("CO_UI_REPORT:2027-Q1", { timeout: 30_000 });
  await expect(page.getByRole("alert", { name: "Fix before filing" })).toContainText(problem);
});
