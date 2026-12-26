import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
const backend = "http://127.0.0.1:54321";
const staff = "11111111-1111-4111-8111-111111111111";
const clientId = "22222222-2222-4222-8222-222222222222";
const productId = "33333333-3333-4333-8333-333333333333";
async function fixture(page: Page, role = "STAFF") {
  const user = {
    id: staff,
    aud: "authenticated",
    role: "authenticated",
    email: "staff@example.test",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    created_at: "2026-01-01T00:00:00Z",
  };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(
    JSON.stringify({
      sub: staff,
      exp,
      role: "authenticated",
      aud: "authenticated",
    }),
  ).toString("base64url");
  const session = {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`,
    refresh_token: "synthetic",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user,
  };
  await page.addInitScript(
    (value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)),
    session,
  );
  const state = {
    invoice: null as Record<string, unknown> | null,
    items: [] as Record<string, unknown>[],
    credits: [] as Record<string, unknown>[],
    creates: [] as string[],
    services: [] as string[],
    loseCreate: true,
    loseService: true,
    failDocument: false,
  };
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === test.info().project.use.baseURL!
      ? route.continue()
      : route.abort(),
  );
  await page.route(`${backend}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/rest/v1/profiles")
      return route.fulfill({
        json: [{ id: staff, full_name: "Synthetic Staff", is_active: true }],
      });
    if (path === "/rest/v1/user_roles")
      return route.fulfill({ json: [{ role }] });
    if (path === "/rest/v1/clients")
      return route.fulfill({
        json: {
          id: clientId,
          full_name: "Synthetic Billing Household",
          first_name: "Synthetic",
          last_name: "Household",
          created_at: "2026-01-01T00:00:00Z",
        },
      });
    if (path === "/rest/v1/catalog_products")
      return route.fulfill({
        json: [
          {
            id: productId,
            name: "Housecall examination",
            kind: "service",
            unit_price_cents: 12500,
            active: true,
          },
        ],
      });
    if (path === "/rest/v1/billing_invoices")
      return route.fulfill({
        json: url.searchParams.has("id")
          ? state.invoice
          : state.invoice
            ? [state.invoice]
            : [],
      });
    if (path === "/rest/v1/billing_invoice_items")
      return route.fulfill({ json: state.items });
    if (path === "/rest/v1/billing_credits")
      return route.fulfill({ json: state.credits });
    // The database before the Clinic settings migration: documents use the built-in details.
    if (path === "/rest/v1/rpc/clinic_details_at")
      return route.fulfill({ status: 404, json: { code: "PGRST202", message: "Clinic settings are not installed" } });
    if (path === "/rest/v1/rpc/read_invoice_document") {
      const body = route.request().postDataJSON();
      expect(body.p_invoice_id).toBe(state.invoice?.id);
      expect(body.p_client_id).toBe(clientId);
      if (state.failDocument)
        return route.fulfill({
          status: 403,
          json: { message: "Unavailable", code: "42501" },
        });
      return route.fulfill({
        json: {
          ...state.invoice,
          currency: "usd",
          issued_at:
            state.invoice?.status === "draft" ? null : "2026-09-12T18:00:00Z",
          voided_at:
            state.invoice?.status === "void" ? "2026-09-12T19:00:00Z" : null,
          rendered_at: "2026-09-12T20:00:00Z",
          client: {
            id: clientId,
            name: "Synthetic <script> Household",
            mailing_address: "123 A & B\nBoulder, CO",
          },
          total_cents: String(state.invoice?.total_cents ?? 12500),
          items: state.items.map((item) => ({
            ...item,
            quantity: String(item.quantity),
            unit_price_cents: String(item.unit_price_cents),
            amount_cents: String(item.amount_cents),
          })),
          credits: state.credits.map((item) => ({
            ...item,
            amount_cents: String(item.amount_cents),
          })),
        },
      });
    }
    if (path === "/rest/v1/rpc/create_billing_invoice") {
      const body = route.request().postDataJSON();
      state.creates.push(body.p_id);
      expect(body.p_client_id).toBe(clientId);
      state.invoice ??= {
        id: body.p_id,
        client_id: clientId,
        status: "draft",
        total_cents: null,
        version: 1,
        created_at: "2026-09-12T18:00:00Z",
      };
      if (state.loseCreate) {
        state.loseCreate = false;
        return route.abort("connectionfailed");
      }
      return route.fulfill({ json: state.invoice });
    }
    if (path === "/rest/v1/rpc/add_invoice_service") {
      const body = route.request().postDataJSON();
      state.services.push(body.p_id);
      expect(body.p_invoice_id).toBe(state.invoice?.id);
      if (!state.items.some((item) => item.id === body.p_id)) {
        state.items.push({
          id: body.p_id,
          description: "Housecall examination",
          quantity: body.p_quantity,
          unit_price_cents: 12500,
          amount_cents: 12500 * body.p_quantity,
        });
        state.invoice!.version = 2;
      }
      if (state.loseService) {
        state.loseService = false;
        return route.abort("connectionfailed");
      }
      return route.fulfill({ json: state.items[0] });
    }
    if (path === "/rest/v1/rpc/issue_billing_invoice") {
      const body = route.request().postDataJSON();
      expect(body.p_expected_version).toBe(2);
      state.invoice = {
        ...state.invoice,
        status: "issued",
        version: 3,
        total_cents: 12500,
      };
      return route.fulfill({ json: state.invoice });
    }
    if (path === "/rest/v1/rpc/credit_billing_invoice") {
      const body = route.request().postDataJSON();
      expect(body.p_amount_cents).toBe(29);
      expect(body.p_reason).toBe("Courtesy adjustment");
      state.credits.push({
        id: body.p_id,
        amount_cents: body.p_amount_cents,
        reason: body.p_reason,
        created_at: "2026-09-12T18:00:00Z",
      });
      return route.fulfill({ json: state.credits[0] });
    }
    return route.fulfill({ json: [] });
  });
  return state;
}
const plannedPet = "44444444-4444-4444-8444-444444444444";
const plannedAppointment = "55555555-5555-4555-8555-555555555555";
const plannedEncounter = "66666666-6666-4666-8666-666666666666";
const plannedProcedure = "77777777-7777-4777-8777-777777777777";
const issuedInvoice = "88888888-8888-4888-8888-888888888888";
const siblingInvoice = "99999999-9999-4999-8999-999999999999";
const draftInvoice = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function plannedFinanceHref(section: "estimates" | "invoices") {
  return `/hub/client/${clientId}?${new URLSearchParams({
    tab: "billing",
    section,
    planned_pet: plannedPet,
    planned_appointment: plannedAppointment,
    planned_encounter: plannedEncounter,
    planned_procedure: plannedProcedure,
  })}`;
}

async function plannedFinanceFixture(page: Page, foreignHousehold = false) {
  const billing = await fixture(page);
  const calls = { plans: 0, writes: [] as string[] };
  await page.route(`${backend}/rest/v1/**`, async (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/").at(-1);
    if (name === "pets" && url.searchParams.get("select") === "id,client_id,name") {
      expect(url.searchParams.get("id")).toBe(`eq.${plannedPet}`);
      expect(url.searchParams.get("client_id")).toBe(`eq.${clientId}`);
      return route.fulfill({ json: foreignHousehold ? [] : [{ id: plannedPet, client_id: clientId, name: "Juniper" }] });
    }
    if (name === "read_encounter_appointment_plan") {
      calls.plans++;
      expect(route.request().postDataJSON()).toEqual({
        p_actor_id: staff, p_pet_id: plannedPet, p_encounter_id: plannedEncounter,
      });
      return route.fulfill({ json: {
        actor_id: staff, pet_id: plannedPet, encounter_id: plannedEncounter,
        appointment_id: plannedAppointment, appointment_version: 4, actionable: true,
        planned_procedures: [{ id: plannedProcedure, version: 5, name: "Housecall examination" }],
      } });
    }
    if (name === "list_native_estimate_drafts") {
      return route.fulfill({ json: {
        version: 1, actor_id: staff, client_id: clientId,
        drafts: [], has_more: false, next_cursor: null,
      } });
    }
    if (name === "billing_invoices" && url.searchParams.has("billing_invoice_items.pet_id")) {
      expect(url.searchParams.get("client_id")).toBe(`eq.${clientId}`);
      expect(url.searchParams.get("status")).toBe("eq.issued");
      expect(url.searchParams.get("billing_invoice_items.pet_id")).toBe(`eq.${plannedPet}`);
      return route.fulfill({ json: [{
        id: issuedInvoice, client_id: clientId, billing_invoice_items: [{ pet_id: plannedPet }],
      }] });
    }
    if (name === "billing_invoices" && !url.searchParams.has("id") && billing.invoice) {
      return route.fulfill({ json: [
        billing.invoice, { ...billing.invoice, id: siblingInvoice },
        { ...billing.invoice, id: draftInvoice, status: "draft" },
      ] });
    }
    if (name && /^(?:save|publish|create|prepare|enqueue|issue|send)_/.test(name)) calls.writes.push(name);
    return route.fallback();
  });
  return { billing, calls };
}

test("a planned procedure offers an explicit estimate draft without approving care or setting a price", async ({ page }) => {
  const { calls } = await plannedFinanceFixture(page);
  await page.goto(plannedFinanceHref("estimates"));
  const handoff = page.getByRole("region", { name: "Estimate from planned procedure" });
  await expect(handoff.getByRole("heading", { name: "Juniper · Housecall examination" })).toBeVisible();
  await expect(handoff.getByText("Clinical consent is handled separately.", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Estimate title")).toHaveCount(0);
  await handoff.getByRole("button", { name: "Start estimate for planned procedure" }).click();
  await expect(page.getByLabel("Estimate title")).toHaveValue("Housecall examination");
  await expect(page.getByText("Patient: Juniper · fixed for this estimate")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Catalog product", exact: true })).toHaveValue("");
  expect(calls.writes).toEqual([]);
});

test("a planned procedure on another household cannot prefill an estimate", async ({ page }) => {
  const { calls } = await plannedFinanceFixture(page, true);
  await page.goto(plannedFinanceHref("estimates"));
  const handoff = page.getByRole("region", { name: "Estimate from planned procedure" });
  await expect(handoff.getByRole("alert")).toHaveText("The planned procedure could not be verified for this household.");
  await expect(handoff.getByRole("button", { name: "Start estimate for planned procedure" })).toHaveCount(0);
  expect(calls.plans).toBe(0);
  expect(calls.writes).toEqual([]);
});

test("procedure payment review requires selecting an issued invoice with a charge for the verified patient", async ({ page }) => {
  const { billing, calls } = await plannedFinanceFixture(page);
  billing.invoice = {
    id: issuedInvoice, client_id: clientId, status: "issued", total_cents: 12500, version: 2,
    created_at: "2026-09-12T18:00:00Z", issued_at: "2026-09-12T18:00:00Z",
  };
  billing.items = [{
    id: productId, invoice_id: issuedInvoice, pet_id: plannedPet,
    description: "Housecall examination", quantity: 1, unit_price_cents: 12500, amount_cents: 12500,
  }];
  await page.goto(plannedFinanceHref("invoices"));
  const paymentOption = page.getByRole("button", { name: /Review payment.*88888888/ });
  await expect(paymentOption).toBeVisible();
  await expect(page.getByRole("button", { name: /Review payment.*(?:99999999|aaaaaaaa)/ })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Invoice details" })).toHaveCount(0);
  await paymentOption.click();
  await expect(page.getByRole("heading", { name: "Review payment for this invoice" })).toBeFocused();
  await expect(page.getByRole("region", { name: "Payment message delivery" })).toBeVisible();
  expect(calls.writes).toEqual([]);
});

test("invoice creation and service retries retain operation IDs; issuance and credits remain distinct from payment", async ({
  page,
}, testInfo) => {
  const state = await fixture(page, "ADMIN");
  await page.goto(`/hub/client/${clientId}`);
  await page.getByRole("tab", { name: "Billing", exact: true }).click();
  await page.getByRole("button", { name: "New draft invoice" }).click();
  await page.getByRole("button", { name: "Retry creating invoice" }).click();
  await expect(
    page.getByRole("region", { name: "Invoice details" }),
  ).toBeVisible();
  expect(state.creates).toHaveLength(2);
  expect(new Set(state.creates).size).toBe(1);
  await page.getByLabel("Service", { exact: true }).selectOption(productId);
  await page.getByRole("button", { name: "Add service charge" }).click();
  await expect(
    page.getByRole("button", { name: "Retry service charge" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "New draft invoice" }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Clients", exact: true })
    .first()
    .click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Stay and reconcile" }).click();
  await page.getByRole("button", { name: "Retry service charge" }).click();
  expect(state.services).toHaveLength(2);
  expect(new Set(state.services).size).toBe(1);
  await expect(page.getByText("Housecall examination added.")).toBeVisible();
  await expect(page.getByLabel("Service", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Service quantity")).toHaveValue("1");
  await page.getByRole("button", { name: "Issue invoice for $125.00" }).click();
  await expect(
    page.getByRole("button", { name: "Add service charge" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Credit or void reason")).toBeHidden();
  await page.getByText("Correct or void", { exact: true }).click();
  await page.getByLabel("Credit or void reason").fill("Courtesy adjustment");
  await page.getByLabel("Accounting credit (USD)").fill("0.29");
  await page.getByRole("button", { name: "Record accounting credit" }).click();
  await expect(page.getByText("$124.71", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Void invoice and retain history" }),
  ).toBeDisabled();
  await expect(page.getByText("$0.29 credit recorded.")).toBeVisible();
  await expect(page.getByLabel("Credit or void reason")).toHaveValue("");
  await expect(page.getByLabel("Accounting credit (USD)")).toHaveValue("");
  await page.screenshot({
    path: testInfo.outputPath("invoice-credit-history.png"),
    fullPage: true,
  });
});

for (const mobile of [false, true]) {
  test(`invoice document preview, download and refresh ${mobile ? "mobile" : "desktop"}`, async ({
    page,
  }, testInfo) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const state = await fixture(page);
    state.invoice = {
      id: "55555555-5555-4555-8555-555555555555",
      client_id: clientId,
      status: "issued",
      version: 3,
      total_cents: 12500,
      created_at: "2026-09-12T18:00:00Z",
    };
    state.items = [
      {
        id: productId,
        description: "Housecall examination",
        quantity: 1,
        unit_price_cents: 12500,
        amount_cents: 12500,
      },
    ];
    state.credits = [
      {
        id: "66666666-6666-4666-8666-666666666666",
        amount_cents: 29,
        reason: "Internal",
        created_at: "2026-09-12T19:00:00Z",
      },
    ];
    await page.goto(`/hub/client/${clientId}`);
    await page.getByRole("tab", { name: "Billing", exact: true }).click();
    await page.getByRole("button", { name: /issued.*125.00/ }).click();
    await page
      .getByRole("button", { name: "Preview invoice document" })
      .click();
    const frame = page.frameLocator('iframe[title="Invoice document preview"]');
    await expect(
      frame.getByRole("heading", { name: "Invoice", exact: true }),
    ).toBeVisible();
    await expect(
      frame.getByText("Synthetic <script> Household", { exact: true }),
    ).toBeVisible();
    await expect(
      frame.getByText(/Net charges after accounting credits/),
    ).toContainText("$124.71");
    await expect(frame.locator("script")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Print / save PDF" }),
    ).toBeInViewport();
    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download HTML copy" }).click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toMatch(/invoice-.*\.html$/);
    const fs = await import("node:fs/promises");
    const contents = await fs.readFile((await download.path())!, "utf8");
    expect(contents).toContain("$124.71");
    expect(contents).toContain("&lt;script&gt;");
    expect(contents).not.toContain("Internal");
    if (!mobile) {
      const popupPromise = page.waitForEvent("popup");
      await page.getByRole("button", { name: "Print / save PDF" }).click();
      const popup = await popupPromise;
      await expect(
        popup.getByRole("heading", { name: "Invoice", exact: true }),
      ).toBeVisible();
      expect(await popup.evaluate(() => window.opener === null)).toBe(true);
      const pdf = await popup.pdf({ format: "Letter" });
      expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
      await testInfo.attach("invoice-print.pdf", {
        body: pdf,
        contentType: "application/pdf",
      });
      await popup.close();
    }
    await page.screenshot({
      path: testInfo.outputPath("invoice-preview.png"),
      fullPage: true,
    });
    state.invoice.status = "void";
    await page
      .getByRole("button", { name: "Refresh invoice document" })
      .click();
    await expect(
      frame.getByRole("heading", { name: "VOID — CANCELLED INVOICE" }),
    ).toBeVisible();
    await expect(
      frame.getByText("This invoice is void. Do not pay this invoice."),
    ).toBeVisible();
    state.failDocument = true;
    await page
      .getByRole("button", { name: "Refresh invoice document" })
      .click();
    await expect(page.getByRole("alert")).toContainText("could not be loaded");
    await expect(
      page.getByRole("button", { name: "Download HTML copy" }),
    ).toBeDisabled();
    await expect(
      page.locator('iframe[title="Invoice document preview"]'),
    ).toHaveCount(0);
  });
}
