import { test, expect } from "@playwright/test";
import { paymentFixture, reopenPayment } from "./payment-fixture";
import { actor, invoice } from "./invoice-email-fixture";
for (const loss of ["none", "before", "after"] as const)
  test(`Checkout ${loss} preparation loss keeps exact intent and provider action explicit`, async ({
    page,
    baseURL,
  }) => {
    const { state, panel } = await paymentFixture(page, baseURL);
    state.losePrepare = loss;
    await panel.getByRole("checkbox").check();
    await expect(
      page.getByRole("button", { name: /issued.*125.00/ }).last(),
    ).toBeDisabled();
    await panel
      .getByRole("button", { name: "Set up $125.00 card payment", exact: true })
      .click();
    if (loss === "before") {
      await expect(
        panel.getByRole("button", { name: "Retry same payment preparation" }),
      ).toBeEnabled();
      await reopenPayment(page);
      await panel
        .getByRole("button", { name: "Retry same payment preparation" })
        .click();
    }
    await expect(
      panel.getByText("Saved card payment: $125.00 · prepared", { exact: true }),
    ).toBeVisible();
    expect(state.providerCalls).toHaveLength(0);
    expect(new Set(state.prepares.map((a) => a.p_request_id)).size).toBe(1);
    if (loss === "after") {
      await reopenPayment(page);
      await panel.getByRole("button", { name: /125.00.*prepared/ }).click();
    }
    await panel.getByRole("checkbox").check();
    state.loseProvider = true;
    await panel
      .getByRole("button", {
        name: "Get payment page",
      })
      .click();
    await expect(panel.getByText(/Stripe response is uncertain/)).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Open Stripe Checkout" }),
    ).toHaveCount(0);
    await panel.getByRole("checkbox").check();
    await panel
      .getByRole("button", {
        name: "Get payment page",
      })
      .click();
    await expect(
      panel.getByRole("link", { name: "Open Stripe Checkout" }),
    ).toHaveAttribute(
      "href",
      "https://checkout.stripe.com/c/pay/cs_test_synthetic#memory-only",
    );
    expect(new Set(state.providerCalls.map((a) => a.p_request_id)).size).toBe(
      1,
    );
    const storage = await page.evaluate(() =>
      JSON.stringify({ local: localStorage, session: sessionStorage }),
    );
    expect(storage).not.toContain("checkout.stripe.com");
    expect(storage).not.toContain("memory-only");
    await panel.getByRole("checkbox").check();
    await panel
      .getByRole("button", { name: "Cancel this payment page" })
      .click();
    await expect(
      panel.getByText("Saved card payment: $125.00 · expired", { exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Open Stripe Checkout" }),
    ).toHaveCount(0);
  });
test("refund requires credited cash and reserves it before an explicit Stripe submission", async ({
  page,
  baseURL,
}) => {
  const { state, panel } = await paymentFixture(page, baseURL, "ADMIN");
  state.data.balance = {
    obligation_cents: "10000",
    paid_cents: "12500",
    refunded_cents: "0",
    net_cash_cents: "12500",
    outstanding_cents: "0",
    pending_refund_cents: "0",
    refundable_cents: "2500",
  };
  state.data.payments = [
    {
      id: "77777777-7777-4777-8777-777777777777",
      invoice_id: invoice,
      request_id: "88888888-8888-4888-8888-888888888888",
      amount_cents: "12500",
      created_at: new Date().toISOString(),
      payment_id: "pi_synthetic",
    },
  ];
  await panel
    .getByRole("button", { name: "Refresh payments" })
    .click();
  await expect(panel.getByText("$25.00", { exact: true })).toHaveCount(2);
  await panel.getByText("Refunds", { exact: true }).click();
  await panel
    .getByLabel("Captured payment for refund")
    .selectOption(state.data.payments[0].id);
  await panel.getByLabel("Refund amount in dollars").fill("25.00");
  await panel
    .getByLabel("Refund reason")
    .fill("Previously credited service adjustment");
  await panel.getByRole("checkbox").check();
  await panel
    .getByRole("button", { name: "Set up this card refund" })
    .click();
  await expect(
    panel.getByText("Saved refund: $25.00 · pending", { exact: true }),
  ).toBeVisible();
  expect(state.providerCalls).toHaveLength(0);
  await expect(panel.getByText("Confirmed refunds")).toHaveCount(0);
  await panel.getByRole("checkbox").check();
  state.refundStatus = "succeeded";
  await panel
    .getByRole("button", { name: "Send this refund through Stripe" })
    .click();
  await expect(
    panel
      .getByText("Confirmed refunds")
      .locator("xpath=following-sibling::dd[1]"),
  ).toHaveText("$25.00");
  expect(state.refunds[0].p_amount_cents).toBe(2500);
  expect(state.providerCalls).toHaveLength(1);
});
test("empty configuration and provider-disabled responses preserve recorded balances without pretending collection", async ({
  page,
  baseURL,
}) => {
  const { state, panel } = await paymentFixture(page, baseURL);
  state.profile = false;
  await panel
    .getByRole("button", { name: "Refresh payments" })
    .click();
  await expect(panel.getByText(/Stripe setup is required/)).toBeVisible();
  await expect(
    panel.getByRole("button", {
      name: "Set up $125.00 card payment",
      exact: true,
    }),
  ).toBeDisabled();
  state.profile = true;
  await panel
    .getByRole("button", { name: "Refresh payments" })
    .click();
  await panel.getByRole("checkbox").check();
  await panel
    .getByRole("button", { name: "Set up $125.00 card payment", exact: true })
    .click();
  await expect(
    panel.getByText("Saved card payment: $125.00 · prepared", { exact: true }),
  ).toBeVisible();
  state.disabled = true;
  await panel.getByRole("checkbox", {
    name: "I reviewed this saved $125.00 card payment. The next action opens or cancels its Stripe payment page.",
    exact: true,
  }).check();
  await panel
    .getByRole("button", {
      name: "Get payment page",
    })
    .click();
  await expect(
    panel.getByText(/Stripe payments are not enabled/),
  ).toBeVisible();
  await expect(
    panel.getByText("Saved card payment: $125.00 · prepared", { exact: true }),
  ).toBeVisible();
});
test("reconciliation observations block new collection and refunds without hiding cash", async ({
  page,
  baseURL,
}) => {
  const { state, panel } = await paymentFixture(page, baseURL);
  state.data.reconciliation_observations = [
    {
      id: "review",
      family: "checkout",
      request_id: "request",
      reason: "provider_context_mismatch",
      created_at: new Date().toISOString(),
    },
  ];
  await panel
    .getByRole("button", { name: "Refresh payments" })
    .click();
  await expect(
    panel.getByText(/Payment reconciliation is required/),
  ).toBeVisible();
  await expect(panel.getByRole("checkbox")).toBeDisabled();
  await expect(
    panel.getByText("Amount due").locator("xpath=following-sibling::dd[1]"),
  ).toHaveText("$125.00");
});

for (const { role, allowed } of [
  { role: "STAFF", allowed: false },
  { role: "TECH", allowed: false },
  { role: "DVM", allowed: false },
  { role: "ADMIN", allowed: true },
  { role: "ADMIN+DVM", allowed: true },
])
  for (const width of [1280, 390])
    test(`${role} ${allowed ? "can" : "asks an administrator to"} void, credit or refund at ${width}px`, async ({
      page,
      baseURL,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      const { state, panel } = await paymentFixture(page, baseURL, role);
      const paid = {
        id: "77777777-7777-4777-8777-777777777777",
        invoice_id: invoice,
        request_id: "88888888-8888-4888-8888-888888888888",
        amount_cents: "12500",
        created_at: "2026-09-12T18:00:00Z",
        payment_id: "pi_synthetic",
      };
      state.data.payments = [paid];
      // Set up by this person earlier, while they were still an administrator.
      state.data.refund_requests = [{
        id: "99999999-9999-4999-8999-999999999999", invoice_id: invoice, actor_id: actor,
        payment_id: paid.id, amount_cents: "2500", reason: "Synthetic credit", created_at: "2026-09-12T19:00:00Z", state: "pending",
      }];
      await panel.getByRole("button", { name: "Refresh payments" }).click();
      const refunds = panel.locator("summary", { hasText: "Refunds" });
      if (!(await panel.getByRole("button", { name: /25.00 refund · pending/ }).isVisible())) await refunds.click();
      const askRefund = panel.getByText("Ask an administrator to refund a card.", { exact: true });
      const askInvoice = page.getByText("Ask an administrator to void this invoice or give a credit.", { exact: true });
      await expect(askRefund).toHaveCount(allowed ? 0 : 1);
      await expect(askInvoice).toHaveCount(allowed ? 0 : 1);
      await expect(page.locator("summary", { hasText: "Correct or void" })).toHaveCount(allowed ? 1 : 0);
      await expect(panel.getByLabel("Captured payment for refund")).toHaveCount(allowed ? 1 : 0);
      if (!allowed) await page.screenshot({ path: testInfo.outputPath(`ask-an-administrator-${width}.png`), fullPage: true });
      await panel.getByRole("button", { name: /25.00 refund · pending/ }).click();
      if (allowed) return expect(panel.getByRole("button", { name: "Send this refund through Stripe" })).toBeVisible();
      await expect(panel.getByText("Only an administrator can refund a card, so you cannot send this one.")).toBeVisible();
      await expect(panel.getByRole("button", { name: "Send this refund through Stripe" })).toHaveCount(0);
    });
