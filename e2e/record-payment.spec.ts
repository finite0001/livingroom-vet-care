import { expect, test, type Page } from "@playwright/test";
import { actor, backend, client, invoice } from "./invoice-email-fixture";
import { paymentFixture } from "./payment-fixture";
import type { InPersonEntry, PaymentAttempt } from "../src/hub/features/payments/state";

interface RecordArgs {
  p_request_id: string;
  p_method: string;
  p_amount_cents: number;
  p_received_on?: string;
  p_reference?: string | null;
  p_payment_id?: string;
  p_reason?: string;
  p_entry_id?: string;
}

const someoneElsesPage = (): PaymentAttempt => ({
  id: "88888888-8888-4888-8888-888888888888", invoice_id: invoice, client_id: client, actor_id: "12121212-1212-4121-8121-121212121212",
  source_hash: "a".repeat(64), amount_cents: "12500", created_at: "2026-09-12T18:00:00Z", state: "open",
});

/** A small stand-in for the server ledger; labels are synthetic, not the real list. */
async function recordFixture(page: Page, baseURL: string | undefined, role = "STAFF") {
  const { state, panel } = await paymentFixture(page, baseURL, role);
  const calls: { name: string; args: RecordArgs }[] = [];
  const control = { lose: "none" as "none" | "before" | "after", reject: "" };
  state.data.payment_methods = [
    { code: "cash", label: "Cash", reference_label: null, note_required: false },
    { code: "check", label: "Check", reference_label: "Check number", note_required: false },
    { code: "other", label: "Other", reference_label: "Reference", note_required: true },
  ];
  state.data.in_person = [];
  const balance = () => {
    const live = state.data.in_person.filter((row) => !row.undone);
    const sum = (kind: string) => live.filter((row) => row.kind === kind).reduce((n, row) => n + Number(row.amount_cents), 0);
    const paid = sum("payment"), refunded = sum("refund"), owed = Number(state.data.balance.obligation_cents);
    Object.assign(state.data.balance, {
      paid_cents: String(paid), refunded_cents: String(refunded), net_cash_cents: String(paid - refunded),
      outstanding_cents: String(Math.max(0, owed - paid + refunded)),
    });
    for (const row of live) if (row.kind === "payment") row.refundable_cents = String(Math.max(0, paid - refunded - owed));
    state.data.source_hash = String(calls.length % 10).repeat(64);
  };
  await page.route(/\/rest\/v1\/rpc\/(record_invoice_payment|record_invoice_in_person_refund|undo_invoice_in_person_entry)$/, async (route) => {
    const name = route.request().url().split("/").at(-1)!;
    const args = route.request().postDataJSON() as RecordArgs;
    calls.push({ name, args });
    if (control.lose === "before") {
      control.lose = "none";
      return route.abort("connectionfailed");
    }
    if (control.reject) {
      const message = control.reject;
      control.reject = "";
      return route.fulfill({ status: 400, json: { code: "23514", message } });
    }
    const now = new Date().toISOString();
    if (args.p_entry_id) {
      state.data.in_person.find((row) => row.id === args.p_entry_id)!.undone = {
        id: args.p_request_id, reason: args.p_reason!, created_at: now, undone_by: "Synthetic Staff",
      };
    } else if (!state.data.in_person.some((row) => row.id === args.p_request_id)) {
      state.data.in_person.push({
        id: args.p_request_id, kind: args.p_payment_id ? "refund" : "payment", invoice_id: invoice,
        payment_id: args.p_payment_id ?? null, actor_id: actor, recorded_by: "Synthetic Staff", method: args.p_method,
        method_label: state.data.payment_methods.find((row) => row.code === args.p_method)!.label,
        amount_cents: String(args.p_amount_cents), occurred_on: "2026-09-12", reference: args.p_reference ?? null,
        note: args.p_reason ?? null, created_at: now, refundable_cents: args.p_payment_id ? null : "0", undone: null,
      } as InPersonEntry);
    }
    balance();
    if (control.lose === "after") {
      control.lose = "none";
      return route.abort("connectionfailed");
    }
    return route.fulfill({ json: {} });
  });
  await panel.getByRole("button", { name: "Refresh payments" }).click();
  await expect(panel.getByRole("form", { name: "Record payment" })).toBeVisible();
  return { state, panel, calls, control, balance };
}

for (const width of [1280, 390]) {
  test(`cash for the whole amount takes two taps at ${width}px`, async ({ page, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const { panel, calls } = await recordFixture(page, baseURL);
    await expect(panel.getByLabel("Amount", { exact: true })).toHaveValue("125.00");
    await expect(panel.getByRole("button", { name: "Record payment" })).toBeDisabled();
    await panel.screenshot({ path: testInfo.outputPath(`before-${width}.png`) });
    await panel.getByLabel("Cash").check();
    await panel.getByRole("button", { name: "Record $125.00 cash payment" }).click();
    await expect(panel.getByText("Recorded $125.00 cash payment. Amount due is now $0.00.")).toBeVisible();
    await expect(panel.getByText("Paid. Nothing more is due.")).toBeVisible();
    await expect(panel.getByRole("form", { name: "Record payment" })).toHaveCount(0);
    await expect(panel.getByRole("list", { name: "Payments received" })).toContainText("$125.00 payment · Cash · Sep 12, 2026 · Recorded by Synthetic Staff");
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toMatchObject({ p_method: "cash", p_amount_cents: 12500, p_reference: null });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await panel.screenshot({ path: testInfo.outputPath(`after-${width}.png`) });
  });
}

test("part payments by different methods add up, and too much is refused before sending", async ({ page, baseURL }) => {
  const { panel, calls } = await recordFixture(page, baseURL);
  await panel.getByLabel("Check", { exact: true }).check();
  await panel.getByLabel("Amount", { exact: true }).fill("125.01");
  await expect(panel.getByText("More than the $125.00 due.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Record $125.01 check payment" })).toBeDisabled();
  await panel.getByLabel("Amount", { exact: true }).fill("50");
  await panel.getByLabel("Check number (optional)").fill("1042");
  await expect(panel.getByRole("button", { name: "Set up $125.00 card payment" })).toBeDisabled();
  await panel.getByRole("button", { name: "Record $50.00 check payment" }).click();
  await expect(panel.getByText("Recorded $50.00 check payment. Amount due is now $75.00.")).toBeVisible();
  await expect(panel.getByLabel("Amount", { exact: true })).toHaveValue("75.00");
  await panel.getByLabel("Other", { exact: true }).check();
  await expect(panel.getByRole("button", { name: "Record $75.00 other payment" })).toBeDisabled();
  await panel.getByLabel("Note").fill("Gift certificate");
  await panel.getByRole("button", { name: "Record $75.00 other payment" }).click();
  await expect(panel.getByText("Paid. Nothing more is due.")).toBeVisible();
  expect(calls.map((call) => call.args.p_amount_cents)).toEqual([5000, 7500]);
});

test("a lost response never records twice, even after a reload", async ({ page, baseURL }) => {
  const { panel, calls, control, state } = await recordFixture(page, baseURL);
  control.lose = "after";
  await panel.getByLabel("Cash").check();
  await panel.getByRole("button", { name: "Record $125.00 cash payment" }).click();
  await expect(panel.getByText(/Recorded \$125.00 cash payment/)).toBeVisible();
  expect(calls).toHaveLength(1);
  state.data.in_person = [];
  state.data.balance = { ...state.data.balance, paid_cents: "0", net_cash_cents: "0", outstanding_cents: "12500" };
  await panel.getByRole("button", { name: "Refresh payments" }).click();
  control.lose = "before";
  await panel.getByLabel("Cash").check();
  await panel.getByRole("button", { name: "Record $125.00 cash payment" }).click();
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /issued.*125.00/ }).first().click();
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.getByText(/Recorded \$125.00 cash payment/)).toBeVisible();
  expect(calls[2].args).toEqual(calls[1].args);
  expect(state.data.in_person).toHaveLength(1);
});

test("a refused payment explains why and keeps the form", async ({ page, baseURL }) => {
  const { panel, control } = await recordFixture(page, baseURL);
  control.reject = "The invoice balance changed. Check the new amount due.";
  await panel.getByLabel("Cash").check();
  await panel.getByRole("button", { name: "Record $125.00 cash payment" }).click();
  await expect(panel.getByRole("alert")).toHaveText("The invoice balance changed. Check the new amount due.");
  await expect(panel.getByRole("button", { name: "Record $125.00 cash payment" })).toBeEnabled();
});

test("a mistake is undone with a reason and stays in the history", async ({ page, baseURL }) => {
  const { panel, calls } = await recordFixture(page, baseURL, "ADMIN");
  await panel.getByLabel("Cash").check();
  await panel.getByRole("button", { name: "Record $125.00 cash payment" }).click();
  await panel.getByRole("button", { name: "Undo this entry" }).click();
  await expect(panel.getByRole("button", { name: "Undo $125.00 payment" })).toBeDisabled();
  await panel.getByLabel("Why is this entry being undone?").fill("Wrong family");
  await panel.getByRole("button", { name: "Undo $125.00 payment" }).click();
  await expect(panel.getByText("Entry undone. Amount due is now $125.00.")).toBeVisible();
  await expect(panel.getByText("Undone by Synthetic Staff: Wrong family")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Undo this entry" })).toHaveCount(0);
  expect(calls[1].args).toMatchObject({ p_entry_id: calls[0].args.p_request_id, p_reason: "Wrong family" });
});

test("money overpaid after a credit can be given back from its entry", async ({ page, baseURL }) => {
  const { panel, calls, state, balance } = await recordFixture(page, baseURL, "ADMIN");
  await panel.getByLabel("Cash").check();
  await panel.getByRole("button", { name: "Record $125.00 cash payment" }).click();
  await expect(panel.getByText("Paid. Nothing more is due.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Give money back" })).toHaveCount(0);
  state.data.balance.obligation_cents = "10000";
  balance();
  await panel.getByRole("button", { name: "Refresh payments" }).click();
  await panel.getByRole("button", { name: "Give money back" }).click();
  await panel.getByLabel("Reason").fill("Credited service");
  await panel.getByRole("button", { name: "Record $25.00 cash refund" }).click();
  await expect(panel.getByText("Recorded $25.00 cash refund.")).toBeVisible();
  expect(calls[1]).toMatchObject({ name: "record_invoice_in_person_refund", args: { p_payment_id: calls[0].args.p_request_id, p_amount_cents: 2500 } });
});

test("an open card payment page must be finished or cancelled first", async ({ page, baseURL }) => {
  const { panel, state } = await recordFixture(page, baseURL);
  state.data.attempts = [{
    id: "88888888-8888-4888-8888-888888888888", invoice_id: invoice, client_id: client, actor_id: actor,
    source_hash: "a".repeat(64), amount_cents: "12500", created_at: new Date().toISOString(), state: "open",
  }];
  await panel.getByRole("button", { name: "Refresh payments" }).click();
  await expect(panel.getByText(/A card payment or refund is still open/)).toBeVisible();
  await expect(panel.getByLabel("Cash")).toBeDisabled();
});

for (const width of [1280, 390]) {
  test(`staff record payments but ask an administrator to undo them at ${width}px`, async ({ page, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const { panel, state, balance } = await recordFixture(page, baseURL);
    await panel.getByLabel("Cash").check();
    await panel.getByRole("button", { name: "Record $125.00 cash payment" }).click();
    await expect(panel.getByText("Ask an administrator to undo a payment or give money back.")).toBeVisible();
    state.data.balance.obligation_cents = "10000";
    balance();
    await panel.getByRole("button", { name: "Refresh payments" }).click();
    await expect(panel.getByText("Invoice credits")).toBeVisible();
    await expect(panel.getByRole("button", { name: /Undo this entry|Give money back/ })).toHaveCount(0);
    await panel.screenshot({ path: testInfo.outputPath(`staff-history-${width}.png`) });
  });

  test(`an administrator cancels a page someone else set up at ${width}px`, async ({ page, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const { panel, state } = await paymentFixture(page, baseURL, "ADMIN");
    const row = someoneElsesPage();
    state.data.attempts = [row];
    await panel.getByRole("button", { name: "Refresh payments" }).click();
    await panel.getByRole("button", { name: /125.00 · open/ }).click();
    await expect(panel.getByText("Another staff member set this up. As an administrator, you can cancel it.")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Get payment page" })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Cancel this payment page" })).toBeDisabled();
    await panel.getByRole("checkbox").check();
    await panel.screenshot({ path: testInfo.outputPath(`admin-cancel-${width}.png`) });
    row.cancel_requested_by = "Synthetic Staff";
    await panel.getByRole("button", { name: "Cancel this payment page" }).click();
    await expect(panel.getByText("Saved card payment: $125.00 · expired")).toBeVisible();
    await expect(panel.getByText("Cancellation requested by Synthetic Staff.")).toBeVisible();
    expect(state.providerCalls).toEqual([{ p_request_id: row.id, action: "expire" }]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("other staff cannot cancel someone else's page, and an unconfirmed page offers no cancel", async ({ page, baseURL }) => {
  const { panel, state } = await paymentFixture(page, baseURL);
  state.data.attempts = [someoneElsesPage()];
  await panel.getByRole("button", { name: "Refresh payments" }).click();
  await panel.getByRole("button", { name: /125.00 · open/ }).click();
  await expect(panel.getByText("Only the staff member who set this up can continue it. Ask an administrator to cancel it.")).toBeVisible();
  await expect(panel.getByRole("button", { name: /payment page/ })).toHaveCount(0);
  await page.route(`${backend}/rest/v1/user_roles*`, (route) => route.fulfill({ json: [{ role: "ADMIN" }] }));
  state.data.attempts[0].state = "prepared";
  await page.reload();
  await page.getByRole("button", { name: /issued.*125.00/ }).first().click();
  await panel.getByRole("button", { name: /125.00 · prepared/ }).click();
  await expect(panel.getByText(/Its status stays visible here/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Cancel this payment page" })).toHaveCount(0);
});

test("less used areas start closed and cannot hide unfinished work", async ({ page, baseURL }) => {
  await recordFixture(page, baseURL, "ADMIN");
  const reason = page.getByLabel("Credit or void reason");
  await expect(reason).toBeHidden();
  await page.locator("summary", { hasText: "Correct or void" }).click();
  await reason.fill("Courtesy");
  await page.locator("summary", { hasText: "Correct or void" }).click();
  await expect(reason).toBeVisible();
  await reason.fill("");
  await page.locator("summary", { hasText: "Correct or void" }).click();
  await expect(reason).toBeHidden();
});

test("draft charges can be removed and an unwanted draft discarded", async ({ page, baseURL }, testInfo) => {
  await paymentFixture(page, baseURL);
  const item = "99999999-9999-4999-8999-999999999999";
  const calls: string[] = [];
  const draft: Record<string, unknown> = {
    id: invoice, client_id: client, status: "draft", total_cents: null, version: 2, created_at: "2026-09-12T18:00:00Z", issued_at: null, voided_at: null,
  };
  let removed = false;
  await page.route(`${backend}/rest/v1/**`, async (route) => {
    const url = new URL(route.request().url()), name = url.pathname.split("/").at(-1);
    if (name === "billing_invoices") return route.fulfill({ json: url.searchParams.has("id") ? draft : [draft] });
    if (name === "billing_invoice_items")
      return route.fulfill({ json: [
        { id: item, invoice_id: invoice, pet_id: null, description: "Extra examination", quantity: 1, unit_price_cents: 12500, amount_cents: 12500,
          catalog_products: { kind: "service" }, billing_invoice_item_removals: removed ? { id: item } : null },
        { id: "aaaaaaaa-9999-4999-8999-999999999999", invoice_id: invoice, pet_id: null, description: "Synthetic vaccine", quantity: 1, unit_price_cents: 4000, amount_cents: 4000,
          catalog_products: { kind: "vaccine" }, billing_invoice_item_removals: null },
      ] });
    if (name === "remove_invoice_line") {
      calls.push(name);
      expect(route.request().postDataJSON()).toEqual({ p_item_id: item, p_invoice_id: invoice, p_expected_version: 2 });
      removed = true;
      return route.fulfill({ json: {} });
    }
    if (name === "discard_invoice_draft") {
      calls.push(name);
      Object.assign(draft, { status: "void", total_cents: 4000, issued_at: "2026-09-12T19:00:00Z", voided_at: "2026-09-12T19:00:00Z", void_reason: "Draft discarded" });
      return route.fulfill({ json: draft });
    }
    return route.fallback();
  });
  await page.reload();
  await page.getByRole("button", { name: / · draft · / }).first().click();
  await expect(page.getByRole("button", { name: "Remove Synthetic vaccine" })).toHaveCount(0);
  // On a phone the line and its Remove button are on screen together, with no sideways scroll.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.getByRole("button", { name: "Remove Extra examination" }).scrollIntoViewIfNeeded();
  await expect(page.getByText("Extra examination")).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Remove Extra examination" })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("draft-390.png") });
  // The same with a wide font, as some phones and larger text settings have.
  const wide = await page.addStyleTag({ content: '* { font-family: Verdana, "DejaVu Sans", sans-serif !important; }' });
  expect(await page.getByRole("button", { name: "Remove Extra examination" }).evaluate((button) => {
    const box = button.closest("table")!.parentElement!;
    return box.scrollWidth - box.clientWidth;
  })).toBeLessThanOrEqual(0);
  await wide.evaluate((style) => (style as HTMLElement).remove());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Remove Extra examination" }).click();
  await expect(page.getByText("Extra examination removed.")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Extra examination" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Issue invoice for $40.00" })).toBeVisible();
  await page.getByText("Discard draft", { exact: true }).click();
  await page.getByRole("button", { name: "Discard this draft" }).click();
  await expect(page.getByRole("region", { name: "Invoice details" }).getByText("discarded draft", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Invoice payments" })).toHaveCount(0);
  expect(calls).toEqual(["remove_invoice_line", "discard_invoice_draft"]);
});
