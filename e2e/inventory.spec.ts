import { test, expect, type Page } from "@playwright/test";
import { unmanagedStockProbe } from "./helpers/unmanaged-stock";
import { readFileSync } from "node:fs";
const backend = "http://127.0.0.1:54321";
const actor = "11111111-1111-4111-8111-111111111111";
const pet = "22222222-2222-4222-8222-222222222222";
const client = "33333333-3333-4333-8333-333333333333";
const lot = "44444444-4444-4444-8444-444444444444";
const invoice = "55555555-5555-4555-8555-555555555555";

test("Susan catalog drafts retain blanks and recover a product save without duplicate stock or treatment", async ({
  page,
}, testInfo) => {
  test.setTimeout(120000);
  await fixture(page);
  const raw = JSON.parse(
    readFileSync(
      new URL("../docs/inventory/catalog-source.json", import.meta.url),
      "utf8",
    ),
  );
  const sources = raw.map((row) => ({
    ...row,
    source_url: "https://docs.google.com/spreadsheets/d/source/edit",
    captured_on: "2026-11-10",
    products: [],
  }));
  const vaccine = sources.find((row) => row.source_tab === "Vax");
  const calls: Array<Record<string, unknown>> = [];
  let stockWrites = 0;
  await page.route(
    `${backend}/rest/v1/rpc/search_catalog_source_items`,
    (route) => {
      const needle = route.request().postDataJSON().p_search.toLowerCase();
      return route.fulfill({
        json: sources.filter((row) =>
          `${row.name} ${row.source_tab}`.toLowerCase().includes(needle),
        ),
      });
    },
  );
  await page.route(
    `${backend}/rest/v1/rpc/configure_catalog_source_item`,
    (route) => {
      const body = route.request().postDataJSON();
      calls.push(body);
      if (calls.length === 1) return route.abort("failed");
      vaccine.products = [{ id: body.p_id, name: body.p_name, active: true }];
      return route.fulfill({ json: { id: body.p_id, name: body.p_name } });
    },
  );
  await page.route(
    `${backend}/rest/v1/rpc/{receive_inventory,record_patient_treatment}`,
    (route) => {
      stockWrites++;
      return route.abort();
    },
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/hub/inventory", { waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("Search catalog drafts", { exact: true })).toHaveCount(0);
  await page
    .getByRole("button", { name: "Open inventory setup", exact: true })
    .click({ timeout: 60000 });
  await expect(
    page.getByText("217 matching source rows.", { exact: false }),
  ).toBeVisible({ timeout: 60000 });
  await page
    .getByLabel("Search catalog drafts", { exact: true })
    .fill(vaccine.name);
  await expect(
    page.getByRole("button", { name: "Set up variants", exact: true }),
  ).toHaveCount(1);
  await page
    .getByRole("button", { name: "Set up variants", exact: true })
    .click();
  await expect(page.locator("#source-product-unit")).toHaveValue("");
  await expect(page.locator("#source-product-price")).toHaveValue("");
  await expect(page.getByText("Not recorded", { exact: true })).toBeVisible();
  await page
    .locator("#source-product-name")
    .fill("Synthetic rabies vaccine · single dose");
  await page.locator("#source-product-unit").fill("dose");
  await page.locator("#source-product-price").fill("25.00");
  await page
    .getByRole("button", { name: "Create exact product", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Retry same product", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#source-product-unit")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Close setup", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Retry same product", exact: true })
    .click();
  await expect(
    page.getByRole("link", {
      name: "Find patients who received this",
      exact: true,
    }),
  ).toBeVisible();
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[0].p_actor_id).toBe(actor);
  expect(calls[0].p_unit_price_cents).toBe(2500);
  expect(stockWrites).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("catalog-drafts-mobile.png"),
    fullPage: true,
  });
});
async function fixture(
  page: Page,
  firstOutcome: "uncertain" | "stale" = "uncertain",
  validTreatmentReceipt = false,
) {
  const user = {
    id: actor,
    aud: "authenticated",
    role: "authenticated",
    email: "synthetic@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-01-01T00:00:00Z",
  };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: actor, session_id: "99999999-9999-4999-8999-999999999999", exp: expires, role: "authenticated" })).toString("base64url")}.synthetic`,
    refresh_token: "synthetic",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expires,
    user,
  };
  await page.addInitScript(
    (s) => localStorage.setItem("sb-127-auth-token", JSON.stringify(s)),
    session,
  );
  const patientRow = {
    id: pet,
    client_id: client,
    name: "Stock Juniper",
    species: "Dog",
    allergies: "Legacy antibiotic allergy",
    version: 1,
    birth_date_precision: "unknown",
    sex: "unknown",
    neuter_status: "unknown",
    color: null as string | null,
  };
  const calls: unknown[] = [];
  const problems = [
    {
      id: "reaction",
      pet_id: pet,
      title: "Vaccine reaction",
      notes: "Monitor closely",
      importance: "high",
      status: "resolved",
      version: 1,
      onset_date: null,
      updated_at: "2026-09-12T12:00:00Z",
    },
  ];
  let alertRevision = 1;

  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/rest/v1/rpc/probe_controlled_stock_intent_v1")
      return route.fulfill({
        contentType: "application/json",
        body: unmanagedStockProbe(
          route.request().postDataJSON(),
          "77777777-7777-4777-8777-777777777777",
        ),
      });
    if (path === "/rest/v1/rpc/read_price_permissions")
      return route.fulfill({ json: { can_change_prices: true, staff: null } });
    if (path === "/rest/v1/rpc/list_appointment_catalog")
      return route.fulfill({ json: { items: [], next: null } });
    if (path === "/rest/v1/rpc/read_appointment_catalog_binding")
      return route.fulfill({ json: null });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/rest/v1/profiles")
      return route.fulfill({
        json: [
          {
            id: actor,
            full_name: "Synthetic Staff",
            role: "STAFF",
            is_active: true,
          },
        ],
      });
    if (path === "/rest/v1/user_roles")
      return route.fulfill({ json: [{ role: "STAFF" }] });
    if (path === "/rest/v1/pets") return route.fulfill({ json: [patientRow] });
    if (path === "/rest/v1/rpc/save_patient") {
      const body = route.request().postDataJSON();
      patientRow.color = body.p_color;
      patientRow.version++;
      alertRevision++;
      return route.fulfill({ json: patientRow });
    }
    if (path === "/rest/v1/rpc/search_clients")
      return route.fulfill({
        json: [{ id: client, full_name: "Synthetic Family" }],
      });
    if (path === "/rest/v1/clients")
      return route.fulfill({
        json: route.request().headers().accept?.includes("object")
          ? { id: client, full_name: "Synthetic Family" }
          : [{ id: client, full_name: "Synthetic Family" }],
      });
    if (path === "/rest/v1/patient_problems")
      return route.fulfill({ json: problems });
    if (path === "/rest/v1/rpc/read_patient_treatment_alerts")
      return route.fulfill({
        json: {
          source_hash: String(alertRevision).repeat(64),
          snapshot: {
            schema_version: 1,
            pet_id: pet,
            patient_version: patientRow.version,
            important_problems: problems.filter((p) => p.importance === "high"),
            legacy_allergies: {
              text: patientRow.allergies,
              provenance:
                "Existing patient profile; source date and verification not established",
            },
          },
        },
      });
    if (path === "/rest/v1/rpc/save_patient_problem") {
      const request = route.request().postDataJSON();
      const problem = {
        id: "new-problem",
        pet_id: pet,
        title: request.p_title,
        notes: request.p_notes,
        importance: request.p_importance,
        status: request.p_status,
        version: 1,
        onset_date: null,
        updated_at: "2026-09-12T13:00:00Z",
      };
      problems.push(problem);
      alertRevision++;
      return route.fulfill({ json: problem });
    }
    if (path === "/rest/v1/billing_invoices")
      return route.fulfill({
        json: [
          {
            id: invoice,
            client_id: client,
            status: "draft",
            created_at: "2026-09-12T12:00:00Z",
          },
        ],
      });
    if (path === "/rest/v1/rpc/read_inventory_restock_alerts")
      return route.fulfill({
        json: { as_of: "2026-11-10T00:00:00Z", rows: [] },
      });
    if (path === "/rest/v1/rpc/search_inventory_products")
      return route.fulfill({ json: [] });
    if (path === "/rest/v1/rpc/inventory_lot_balances")
      return route.fulfill({
        json: [
          {
            id: lot,
            product_id: "77777777-7777-4777-8777-777777777777",
            product_name: "Rabies vaccine",
            kind: "vaccine",
            unit: "dose",
            active: true,
            lot_number: "R123",
            expires_on: "2099-12-31",
            location: "Clinic",
            balance: 9,
          },
        ],
      });
    if (
      path === "/rest/v1/rpc/record_patient_treatment" ||
      path === "/rest/v1/rpc/create_inventory_product"
    ) {
      const request = route.request().postDataJSON();
      calls.push(request);
      if (calls.length === 1 && firstOutcome === "stale") {
        alertRevision++;
        return route.fulfill({
          status: 409,
          json: {
            code: "PT409",
            message:
              "Patient alerts changed; reload and review the current alerts before recording treatment",
          },
        });
      }
      if (calls.length === 1)
        return route.fulfill({
          status: 503,
          json: { message: "Outcome unavailable" },
        });
      if (validTreatmentReceipt && path === "/rest/v1/rpc/record_patient_treatment")
        return route.fulfill({ json: { id: request.p_id, created_by: actor, request: request.p_request } });
      return route.fulfill({ json: { id: "saved" } });
    }
    return route.fulfill({ json: [] });
  });
  return Object.assign(calls, {
    changeLegacyAllergy: () => {
      patientRow.allergies = "Updated external allergy history";
      patientRow.version++;
      alertRevision++;
    },
  });
}
test("catalog create retains exact operation after ambiguous response", async ({
  page,
}, testInfo) => {
  const calls = await fixture(page);
  await page.goto("/hub/inventory");
  await page
    .getByLabel("Product name", { exact: true })
    .fill("Synthetic vaccine");
  await page.getByLabel("Stock unit (e.g. tablet, dose, mL)").fill("dose");
  await page.getByLabel("Price per unit (USD)").fill("35.00");
  await page
    .getByRole("button", { name: "Create product", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Outcome unconfirmed");
  await expect(page.getByLabel("Product name", { exact: true })).toBeDisabled();
  await page
    .getByRole("button", { name: "Retry same product request" })
    .click();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]).toEqual(calls[0]);
  await expect(page.getByText("Synthetic vaccine added.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Product name", { exact: true })).toHaveValue("");
  await page.screenshot({
    path: testInfo.outputPath("inventory-workflow.png"),
    fullPage: true,
  });
});
test("entering a product again after a reload reuses the unconfirmed id and stores only that id", async ({ page }) => {
  const calls = await fixture(page);
  const enter = async (name: string) => {
    await page.getByLabel("Product name", { exact: true }).fill(name);
    await page.getByLabel("Stock unit (e.g. tablet, dose, mL)").fill("dose");
    await page.getByLabel("Price per unit (USD)").fill("35.00");
    await page.getByRole("button", { name: "Create product", exact: true }).click();
  };
  await page.goto("/hub/inventory");
  await enter("Synthetic vaccine");
  await expect(page.getByRole("alert")).toContainText("Outcome unconfirmed");
  page.on("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByText("An earlier save was not confirmed.", { exact: false })).toBeVisible();
  const kept = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith("lrv:safe-retry:")));
  expect(kept).toHaveLength(1);
  expect(kept[0][1]).toBe((calls[0] as { p_id: string }).p_id);
  await enter("Synthetic vaccine");
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]).toEqual(calls[0]);
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).some((key) => key.startsWith("lrv:safe-retry:")))).toBe(false);
});
for (const width of [390, 1280]) {
  test(`a short count is entered as a removal and shows the resulting stock at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await fixture(page);
    let balance = 9;
    const writes: Array<Record<string, unknown>> = [];
    await page.route(`${backend}/rest/v1/rpc/inventory_lot_balances`, (route) =>
      route.fulfill({
        json: [
          {
            id: lot,
            product_id: "77777777-7777-4777-8777-777777777777",
            product_name: "Rabies vaccine",
            kind: "vaccine",
            unit: "dose",
            active: true,
            lot_number: "R123",
            expires_on: "2099-12-31",
            location: "Clinic",
            balance,
          },
        ],
      }),
    );
    await page.route(`${backend}/rest/v1/rpc/adjust_inventory`, (route) => {
      const body = route.request().postDataJSON();
      writes.push(body);
      if (writes.length === 1)
        return route.fulfill({ status: 503, json: { message: "Outcome unavailable" } });
      balance += body.p_quantity;
      return route.fulfill({
        json: {
          id: body.p_id,
          lot_id: lot,
          kind: "adjust",
          quantity: body.p_quantity,
          treatment_id: null,
          reason: body.p_reason,
          created_by: actor,
          created_at: "2026-11-10T01:30:00Z",
        },
      });
    });
    await page.goto("/hub/inventory");
    const open = page.getByRole("button", { name: "Add or remove stock", exact: true });
    await open.click();
    await expect(
      page.getByRole("heading", { name: /^Add or remove stock: Rabies vaccine/ }),
    ).toBeFocused();
    const amount = page.getByLabel("Change in stock (dose)", { exact: true });
    await amount.fill("8");
    // A count of 8 typed here must not silently become 17.
    await page.getByLabel("Reason for the change").fill("Monthly shelf count");
    await page.getByRole("button", { name: "Save stock change" }).click();
    expect(writes).toHaveLength(0);
    await page.getByLabel("Add or remove?").selectOption("remove");
    await expect(page.getByText("9 dose now → 1 dose after this change")).toBeVisible();
    await amount.fill("10");
    await expect(page.getByText("This removes more than the 9 dose recorded", { exact: false })).toBeVisible();
    await amount.fill("1");
    await expect(page.getByText("9 dose now → 8 dose after this change")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("stock-change.png"), fullPage: true });
    await page.getByRole("button", { name: "Save stock change" }).click();
    await expect(page.getByRole("button", { name: "Retry same change" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
    await expect(open).toBeDisabled();
    await page.getByRole("button", { name: "Retry same change" }).click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[0]).toMatchObject({ p_lot_id: lot, p_quantity: -1, p_reason: "Monthly shelf count" });
    await expect(page.getByText("8 dose now", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(open).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
test("receive stock keeps its product while the product list is searched, and edit can be cancelled", async ({
  page,
}, testInfo) => {
  await fixture(page);
  const listed = ["Gabapentin 100 mg", "Carprofen 75 mg"].map((name, index) => ({
    id: `7777777${index}-7777-4777-8777-777777777777`,
    name,
    kind: "medication",
    unit: "tablet",
    active: true,
    manufacturer: "",
    unit_price_cents: 100,
    version: 1,
  }));
  await page.route(`${backend}/rest/v1/rpc/search_inventory_products`, (route) => {
    const needle = route.request().postDataJSON().p_search.toLowerCase();
    return route.fulfill({ json: listed.filter((p) => p.name.toLowerCase().includes(needle)) });
  });
  await page.goto("/hub/inventory");
  const receive = page.getByLabel("Stock product", { exact: true });
  await receive.selectOption({ label: "Gabapentin 100 mg (tablet)" });
  await page.getByLabel("Lot number", { exact: true }).fill("G-1");
  await page.getByLabel("Search products", { exact: true }).fill("Carprofen");
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(1);
  await expect(receive).toHaveValue(listed[0].id);
  await page.getByLabel("Find product to receive", { exact: true }).fill("Carprofen");
  await expect(receive.getByRole("option", { name: /Carprofen/ })).toHaveCount(1);
  await expect(receive).toHaveValue(listed[0].id);
  await expect(page.getByLabel("Lot number", { exact: true })).toHaveValue("G-1");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Edit Carprofen 75 mg" })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("edit-product.png"), fullPage: true });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("heading", { name: "New product", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeFocused();
});
test("treatment requires historical alert review and retries same debit and charge", async ({
  page,
}, testInfo) => {
  const calls = await fixture(page);
  await page.goto(`/hub/patient/${pet}?tab=medical`);
  const tab = page.getByRole("tab", { name: "Treatments", exact: true });
  if (await tab.count()) await tab.click();
  await expect(
    page.getByRole("heading", { name: "Important patient alerts" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Existing allergy information" }),
  ).toBeVisible();
  await page.getByLabel("Lot to dispense").selectOption(lot);
  await page.getByLabel("Draft invoice", { exact: true }).selectOption(invoice);
  await page.getByLabel("Stock quantity", { exact: true }).fill("1");
  await page.getByLabel("Clinical dose", { exact: true }).fill("1 mL");
  await page.getByLabel("Route", { exact: true }).fill("SC");
  await page.getByLabel("Veterinarian", { exact: true }).fill("Dr Synthetic");
  await page
    .getByLabel("Administration date/time (America/Denver)")
    .fill("2026-09-12T09:00");
  await page.getByRole("button", { name: "Record treatment & charge" }).click();
  expect(calls).toHaveLength(0);
  await page
    .getByLabel(
      "I reviewed the important patient history and recorded allergy information before recording this treatment.",
    )
    .check();
  await page.getByRole("button", { name: "Record treatment & charge" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Outcome unconfirmed" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Retry same treatment" }).click();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(
    (calls[0] as { p_request: { alert_review: unknown } }).p_request
      .alert_review,
  ).toEqual({ source_hash: "1".repeat(64), acknowledged: true });
  expect(
    (calls[0] as { p_request: { administered_at: string } }).p_request
      .administered_at,
  ).toBe("2026-09-12T15:00:00.000Z");
  await page.screenshot({
    path: testInfo.outputPath("inventory-workflow.png"),
    fullPage: true,
  });
});

test("planned vaccination requires manual administration and a separate visit link confirmation", async ({ page }) => {
  const calls = await fixture(page, "uncertain", true);
  const appointmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const encounterId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const procedureId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const scheduledAt = "2026-09-12T15:00:00Z";
  const visit = { id: appointmentId, version: 2, scheduled_at: scheduledAt, appointment_type: "Wellness", status: "COMPLETED" };
  const appointmentWrites: unknown[] = [];
  await page.route(`${backend}/rest/v1/rpc/read_encounter_appointment_plan`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ p_actor_id: actor, p_pet_id: pet, p_encounter_id: encounterId });
    return route.fulfill({ json: {
      actor_id: actor, pet_id: pet, encounter_id: encounterId, appointment_id: appointmentId, appointment_version: 2, actionable: true,
      planned_procedures: [{ id: procedureId, name: "Rabies vaccination (canine)", version: 3 }],
    } });
  });
  await page.route(`${backend}/rest/v1/procedures?*`, (route) => route.fulfill({ json: [
    { id: procedureId, name: "Rabies vaccination", category: "vaccines", subcategory: null, provided: false },
  ] }));
  const treatmentId = () => (calls.at(-1) as { p_id?: string } | undefined)?.p_id;
  await page.route(`${backend}/rest/v1/patient_treatments?*`, (route) => route.fulfill({ json: calls.length === 2 ? [{
    id: treatmentId(), pet_id: pet, kind: "vaccine", historical: false, product_name: "Rabies vaccine", administered_at: scheduledAt,
    manufacturer: "", lot_number: "R123", expires_on: "2099-12-31", dose: "1 mL", route: "SC", site: "", veterinarian: "Dr Synthetic",
    veterinarian_license: "", next_due_on: null, source: "Practice administration",
  }] : [] }));
  await page.route(`${backend}/rest/v1/rpc/read_treatment_appointment`, (route) => route.fulfill({ json: {
    pet_id: pet, treatment_id: treatmentId(), current: null, appointments: [visit], history: [],
  } }));
  await page.route(`${backend}/rest/v1/rpc/set_treatment_appointment`, (route) => {
    const request = route.request().postDataJSON();
    appointmentWrites.push(request);
    return route.fulfill({ json: {
      id: request.p_id, treatment_id: treatmentId(), appointment_id: appointmentId, version: 1, appointment_snapshot: visit,
      reason: request.p_reason, created_at: scheduledAt,
    } });
  });

  await page.goto(`/hub/patient/${pet}?tab=medical&section=treatments&usage_appointment=${appointmentId}&planned_procedure=${procedureId}&planned_encounter=${encounterId}`);
  await expect(page.getByRole("heading", { name: "Planned vaccination" })).toBeVisible();
  await expect(page.getByText("Rabies vaccination (canine)")).toBeVisible();
  await expect(page.getByLabel("Lot to dispense")).toHaveValue("");
  await expect(page.getByLabel("Draft invoice", { exact: true })).toHaveValue("");
  expect(calls).toHaveLength(0);
  expect(appointmentWrites).toHaveLength(0);

  await page.getByLabel("Lot to dispense").selectOption(lot);
  await page.getByLabel("Draft invoice", { exact: true }).selectOption(invoice);
  await page.getByLabel("Stock quantity", { exact: true }).fill("1");
  await page.getByLabel("Clinical dose", { exact: true }).fill("1 mL");
  await page.getByLabel("Route", { exact: true }).fill("SC");
  await page.getByLabel("Veterinarian", { exact: true }).fill("Dr Synthetic");
  await page.getByLabel("Administration date/time (America/Denver)").fill("2026-09-12T09:00");
  await page.getByLabel("I reviewed the important patient history and recorded allergy information before recording this treatment.").check();
  await page.getByRole("button", { name: "Record treatment & charge" }).click();
  await page.getByRole("button", { name: "Retry same treatment" }).click();
  await expect(page.getByLabel("Appointment on this date")).toHaveValue(appointmentId);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(appointmentWrites).toHaveLength(0);
  await page.getByLabel("Link or change reason").fill("Confirmed vaccine was administered at this visit");
  await page.getByRole("button", { name: "Save appointment link" }).click();
  await expect(page.getByText("Appointment link saved.")).toBeVisible();
  expect(appointmentWrites).toHaveLength(1);
  expect(appointmentWrites[0]).toMatchObject({ p_actor_id: actor, p_pet_id: pet, p_treatment_id: treatmentId(), p_appointment_id: appointmentId, p_appointment_version: 2 });
});

test("a planned vaccination from another patient is never offered", async ({ page }) => {
  const calls = await fixture(page);
  const appointmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const encounterId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const procedureId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  await page.route(`${backend}/rest/v1/rpc/read_encounter_appointment_plan`, (route) => route.fulfill({ json: {
    actor_id: actor, pet_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    encounter_id: encounterId, appointment_id: appointmentId, appointment_version: 2, actionable: true,
    planned_procedures: [{ id: procedureId, name: "Other patient planned vaccination", version: 3 }],
  } }));
  await page.goto(`/hub/patient/${pet}?tab=medical&section=treatments&usage_appointment=${appointmentId}&planned_procedure=${procedureId}&planned_encounter=${encounterId}`);
  await expect(page.getByText("This planned vaccination could not be verified.", { exact: false })).toBeVisible();
  await expect(page.getByText("Other patient planned vaccination")).toHaveCount(0);
  expect(calls).toHaveLength(0);
});

test("saving an important diagnosis refreshes treatment and booking alerts in the same session", async ({
  page,
}) => {
  await fixture(page);
  await page.goto(`/hub/patient/${pet}?tab=medical`);
  const checkbox = page.getByLabel(
    "I reviewed the important patient history and recorded allergy information before recording this treatment.",
  );
  await checkbox.check();
  await page.getByRole("button", { name: "Add problem", exact: true }).click();
  await page
    .getByLabel("Problem or diagnosis", { exact: true })
    .fill("Newly flagged reaction");
  await page.getByLabel("History flag", { exact: true }).selectOption("high");
  await page.getByRole("button", { name: "Save problem", exact: true }).click();
  const treatmentAlerts = page.getByRole("alert").filter({
    has: page.getByRole("heading", { name: "Important patient alerts" }),
  });
  await expect(treatmentAlerts).toContainText("Newly flagged reaction");
  await expect(checkbox).not.toBeChecked();
  await page
    .getByRole("button", { name: "Schedule", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: "Book appointment", exact: true })
    .click();
  await page.getByLabel("Household", { exact: true }).fill("Synthetic");
  await page.getByRole("button", { name: "Synthetic Family", exact: true }).click();
  await expect(page.getByLabel("Patient", { exact: true })).toHaveValue(pet);
  await expect(
    page.getByRole("note").filter({ hasText: "Important patient history" }),
  ).toContainText("Newly flagged reaction");
});

async function fillTreatment(page: Page) {
  await page.getByLabel("Lot to dispense").selectOption(lot);
  await page.getByLabel("Draft invoice", { exact: true }).selectOption(invoice);
  await page.getByLabel("Stock quantity", { exact: true }).fill("1");
  await page.getByLabel("Clinical dose", { exact: true }).fill("1 mL");
  await page.getByLabel("Route", { exact: true }).fill("SC");
  await page.getByLabel("Veterinarian", { exact: true }).fill("Dr Synthetic");
  await page
    .getByLabel("Administration date/time (America/Denver)")
    .fill("2026-09-12T09:00");
}
test("stale server review preserves treatment fields and allows a fresh acknowledged request", async ({
  page,
}) => {
  const calls = await fixture(page, "stale");
  await page.goto(`/hub/patient/${pet}?tab=medical`);
  await fillTreatment(page);
  const checkbox = page.getByLabel(
    "I reviewed the important patient history and recorded allergy information before recording this treatment.",
  );
  await checkbox.check();
  await page.getByRole("button", { name: "Record treatment & charge" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Patient alerts changed" }),
  ).toBeVisible();
  await expect(checkbox).not.toBeChecked();
  await expect(page.getByLabel("Clinical dose", { exact: true })).toHaveValue(
    "1 mL",
  );
  await checkbox.check();
  await page.getByRole("button", { name: "Record treatment & charge" }).click();
  await expect.poll(() => calls.length).toBe(2);
  const requests = calls as Array<{
    p_id: string;
    p_request: { alert_review: { source_hash: string } };
  }>;
  expect(requests[1].p_id).not.toBe(requests[0].p_id);
  expect(requests[1].p_request.alert_review.source_hash).toBe("2".repeat(64));
});
test("malformed alert response shows a local retry control instead of crashing the patient page", async ({
  page,
}) => {
  await fixture(page);
  let malformed = true;
  await page.route(
    `${backend}/rest/v1/rpc/read_patient_treatment_alerts`,
    (route) =>
      route.fulfill({
        json: {
          source_hash: "a".repeat(64),
          snapshot: {
            schema_version: 1,
            pet_id: pet,
            patient_version: 1,
            important_problems: malformed ? [null] : [],
            legacy_allergies: { text: null, provenance: "Existing profile" },
          },
        },
      }),
  );
  await page.goto(`/hub/patient/${pet}?tab=medical`);
  await expect(
    page.getByRole("button", { name: "Reload patient alerts" }),
  ).toBeVisible();
  malformed = false;
  await page.getByRole("button", { name: "Reload patient alerts" }).click();
  await expect(
    page.getByLabel("I reviewed the current patient alert summary.", {
      exact: false,
    }),
  ).toBeEnabled();
});

test("patient edit and refreshed external allergy history each clear the treatment acknowledgment", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.goto(`/hub/patient/${pet}?tab=medical`);
  const checkbox = page.getByLabel(
    "I reviewed the important patient history and recorded allergy information before recording this treatment.",
  );
  await checkbox.check();
  await page.getByRole("button", { name: "Edit patient", exact: true }).click();
  await page
    .getByLabel("Color / markings", { exact: true })
    .fill("Black and white");
  await page.getByRole("button", { name: "Save patient", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  state.changeLegacyAllergy();
  await page
    .getByRole("button", { name: "Refresh patient alerts", exact: true })
    .click();
  await expect(
    page.getByText("Updated external allergy history", { exact: true }),
  ).toBeVisible();
  await expect(checkbox).not.toBeChecked();
});

test("a product threshold drives the in-app alert and links to patient usage", async ({
  page,
}) => {
  await fixture(page);
  const product = "77777777-7777-4777-8777-777777777777";
  let setting: {
    id: string;
    name: string;
    unit: string;
    threshold: number;
    version: number;
    counted: boolean;
    balance: number;
  } | null = null;
  await page.route(
    `${backend}/rest/v1/rpc/search_inventory_products`,
    (route) =>
      route.fulfill({
        json: [
          {
            id: product,
            name: "Rabies vaccine",
            kind: "vaccine",
            unit: "dose",
            active: true,
            manufacturer: "",
            unit_price_cents: 2500,
            version: 1,
          },
        ],
      }),
  );
  await page.route(
    `${backend}/rest/v1/rpc/read_inventory_restock_alerts`,
    (route) =>
      route.fulfill({
        json: { as_of: "2026-11-10T00:00:00Z", rows: setting ? [setting] : [] },
      }),
  );
  await page.route(
    `${backend}/rest/v1/rpc/save_inventory_restock_setting`,
    (route) => {
      expect(route.request().postDataJSON()).toEqual({
        p_actor_id: actor,
        p_product_id: product,
        p_threshold: 3,
        p_expected_version: 0,
      });
      setting = {
        id: product,
        name: "Rabies vaccine",
        unit: "dose",
        threshold: 3,
        version: 1,
        counted: true,
        balance: 3,
      };
      return route.fulfill({ json: setting });
    },
  );
  await page.goto("/hub/inventory");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Alert at or below (dose)").fill("3");
  await page.getByRole("button", { name: "Save restocking threshold" }).click();
  const alerts = page.getByRole("region", { name: "Restocking alerts" });
  await expect(alerts.getByText("1 product needs restocking.")).toBeVisible();
  await expect(
    alerts.getByText("3 dose remaining", { exact: false }),
  ).toBeVisible();
  await expect(
    alerts.getByRole("link", { name: "View patient usage" }),
  ).toHaveAttribute("href", `/hub/whogot?product=${product}`);
});

test("Whogot links a recorded treatment to a visit and retries the same save", async ({
  page,
}) => {
  const stockWrites = await fixture(page);
  const treatment = "88888888-8888-4888-8888-888888888888";
  const administeredAt = "2026-11-10T01:42:00Z";
  const visit = {
    id: "99999999-9999-4999-8999-999999999998",
    scheduled_at: "2026-11-10T01:30:00Z",
    appointment_type: "Wellness",
    status: "COMPLETED",
    version: 2,
  };
  let current: Record<string, unknown> | null = null;
  const requests: Array<Record<string, unknown>> = [];
  await page.route(`${backend}/rest/v1/rpc/read_whogot_source`, (route) =>
    route.fulfill({
      json: {
        event_type: "administered",
        record: {
          id: treatment,
          pet_id: pet,
          product_name: "Rabies vaccine",
          historical: false,
          administered_at: administeredAt,
          veterinarian: "Test DVM",
          dose: "1 dose",
          route: "",
          site: "",
          lot_number: "R123",
          source: "Practice administration",
        },
        corrections: [],
      },
    }),
  );
  await page.route(
    `${backend}/rest/v1/rpc/read_treatment_appointment`,
    (route) => {
      expect(route.request().postDataJSON()).toEqual({
        p_pet_id: pet,
        p_treatment_id: treatment,
        p_day: "2026-11-09",
      });
      return route.fulfill({
        json: {
          pet_id: pet,
          treatment_id: treatment,
          current,
          appointments: [visit],
          history: current ? [current] : [],
        },
      });
    },
  );
  await page.route(
    `${backend}/rest/v1/rpc/set_treatment_appointment`,
    (route) => {
      const body = route.request().postDataJSON();
      requests.push(body);
      current = {
        id: body.p_id,
        treatment_id: treatment,
        appointment_id: visit.id,
        version: 1,
        appointment_snapshot: visit,
        reason: body.p_reason,
        created_at: administeredAt,
        context_changed: false,
      };
      if (requests.length === 1) return route.abort("failed");
      return route.fulfill({ json: current });
    },
  );
  await page.goto(
    `/hub/whogot/source/administered/${treatment}?patient=${pet}`,
  );
  await page
    .getByText("Link a recorded treatment to a visit", { exact: true })
    .click();
  await page.getByLabel("Appointment on this date").selectOption(visit.id);
  await page.getByLabel("Link or change reason").fill("Checked visit chart");
  await page.getByRole("button", { name: "Save appointment link" }).click();
  await page
    .getByRole("button", { name: "Retry same appointment link" })
    .click();
  await expect(
    page.getByRole("link", { name: "Open appointment day" }),
  ).toHaveAttribute(
    "href",
    `/hub/schedule?date=2026-11-09#appointment-${visit.id}`,
  );
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0]).toMatchObject({
    p_actor_id: actor,
    p_pet_id: pet,
    p_treatment_id: treatment,
    p_appointment_id: visit.id,
    p_appointment_version: 2,
    p_expected_version: 0,
  });
  expect(stockWrites).toHaveLength(0);
});
