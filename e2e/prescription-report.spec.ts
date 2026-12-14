import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const id = (n: number) => "11111111-0000-4000-8000-" + String(n).padStart(12, "0");
const actor = id(200), pet = id(201), client = id(202), product = id(203);
const asOf = "2026-12-12T01:02:03.123456+00:00";
const signed = {
  authorization_id: id(1), pet_id: pet, client_id: client, signed_at: "2026-12-11T08:30:00+00:00",
  pet_name: "Biscuit", client_name: "Test Family", medication: "Custom compound", strength: "Sample strength",
  form: "Liquid", quantity_per_fill: "1.500", unit: "units", refills_authorized: 0,
  fulfillment_mode: "external_pharmacy", state: "active", signer: "Dr. Sample", prepared_by: "Test tech",
  corrected_by: [], return_by: [], handoff_by: ["Dr. Sample", "Earlier technician"], status_by: [],
  dispense_count: 0, pickup_count: 0, correction_count: 0, return_count: 0, dispensed_by: [], pickup_by: [],
  last_dispensed_at: null, last_pickup_at: null, pharmacy_stage: "submitted", pharmacy_provider: "owner", pharmacy_by: "Dr. Sample",
};
const stock = {
  ...signed, authorization_id: id(101), pet_name: "Pepper", fulfillment_mode: "practice_stock", state: "cancelled",
  corrected_by: ["Review tech"], return_by: ["Intake tech"], handoff_by: [], status_by: ["Dr. Sample"],
  dispense_count: 2, pickup_count: 1, correction_count: 1, return_count: 1,
  dispensed_by: ["Test tech"], pickup_by: ["Sample Staff"], last_dispensed_at: "2026-12-11T10:30:00Z",
  last_pickup_at: "2026-12-11T12:30:00Z", pharmacy_stage: null, pharmacy_provider: null, pharmacy_by: null,
};
const reportPath = "/hub/whogot?report=prescriptions";
const search = (page: Page) => page.getByRole("button", { name: "Search prescriptions" });
const download = (page: Page) => page.getByRole("button", { name: "Export all matches CSV" });

async function setup(page: Page, verified = true) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "staff@example.test",
    app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  const claims = { sub: actor, role: user.role, exp, session_id: verified ? id(204) : undefined };
  const session = {
    access_token: "eyJhbGciOiJIUzI1NiJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".synthetic",
    refresh_token: "synthetic", expires_at: exp, expires_in: 3600, token_type: "bearer", user,
  };
  await page.addInitScript(value => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const state = { queries: [] as Record<string, unknown>[], careSearches: 0, catalogs: 0,
    many: false, drift: false, wrongActor: false, downloads: 0, holdExport: null as Promise<void> | null };
  page.on("download", () => state.downloads++);
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === test.info().project.use.baseURL) return route.continue();
    if (url.origin !== "http://127.0.0.1:54321") return route.abort();
    const json = (value: unknown) => route.fulfill({ json: value });
    switch (url.pathname.split("/").at(-1)) {
      case "user": return json(user);
      case "token": return json(session);
      case "profiles": return json([{ id: actor, full_name: "Test staff", role: "STAFF", is_active: true }]);
      case "user_roles": return json([{ role: "STAFF" }]);
      case "search_whogot_products":
        state.catalogs++;
        return json([{ id: product, name: "Catalog item", kind: "medication", active: true, aliases: [] }]);
      case "search_whogot":
        state.careSearches++;
        return json({ as_of: asOf, rows: [], next: null });
      case "search_prescription_report": {
        const query = route.request().postDataJSON();
        state.queries.push(query);
        if (query.p_as_of && state.holdExport) await state.holdExport;
        const first = state.many && !query.p_after;
        const items = first ? Array.from({ length: 100 }, (_, i) => ({ ...stock, authorization_id: id(101 - i),
          pet_name: i ? "Patient " + (101 - i) : "Pepper" }))
          : query.p_mode === "practice_stock" ? [stock]
          : query.p_medication === "Absent" ? []
          : [{ ...signed, medication: state.drift ? "Different" : signed.medication,
              pharmacy_by: "@Sample Staff", handoff_by: ["@Sample Staff", "Earlier technician"] }];
        return json({ version: 1, actor_id: state.wrongActor ? id(500) : actor, as_of: asOf,
          items, next_after: first ? id(2) : null });
      }
      default: return json([]);
    }
  });
  return state;
}

test("Whogot keeps care filters, blocks ambiguous catalog searches and looks up a noncatalog drug by name", async ({ page }, info) => {
  const state = await setup(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/hub/whogot?product=" + product);
  await expect(page.getByLabel("Product, vaccine or service")).toHaveValue(product);
  await page.getByLabel("Exact lot number").fill("Test lot");
  await page.getByLabel("Find a catalog item").fill("compound");
  await page.getByRole("button", { name: "Search Whogot" }).click();
  await expect(page.getByText(/Choose a catalog item from the list/)).toBeVisible();
  expect(state.careSearches).toBe(0);
  await page.getByRole("button", { name: "Prescription report" }).click();
  await expect(page.getByLabel("Medication name")).toHaveValue("compound");
  await page.getByLabel("Client or patient name").fill(" Family ");
  await page.getByLabel("Prescriber or staff name").fill("Sample");
  await page.getByLabel("Signed from (Denver date)").fill("2026-12-11");
  await page.getByLabel("Signed through (Denver date)").fill("2026-12-11");
  await page.getByLabel("Dispensing destination").selectOption("external_pharmacy");
  await search(page).click();
  await expect(page.getByText("Original given to owner")).toBeVisible();
  await expect(page.getByText("Earlier handoff steps by Earlier technician")).toBeVisible();
  await expect(page.getByText(/Outside pharmacy fills remain unknown/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Open signed order for Biscuit/ })).toHaveAttribute("href",
    `/hub/patient/${pet}?tab=medical&section=prescriptions&authorization=${id(1)}`);
  await expect(page.getByRole("link", { name: /Review handoff for Biscuit/ })).toHaveAttribute("href",
    `/hub/tools/pharmacies?order=${id(1)}&pet=${pet}&client=${client}`);
  expect(state.queries).toEqual([{ p_actor_id: actor, p_medication: "compound", p_household: "Family", p_staff: "Sample",
    p_mode: "external_pharmacy", p_from: "2026-12-11", p_through: "2026-12-11", p_after: null, p_as_of: null }]);
  for (const width of [360, 390, 768, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(search(page)).toBeVisible();
    for (const label of ["Signed from (Denver date)", "Signed through (Denver date)"]) {
      expect(await page.getByLabel(label).evaluate(field => field.scrollWidth - field.clientWidth)).toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (width === 390 || width === 1440) {
      await page.getByRole("heading", { name: "Whogot" }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath("report-" + width + ".png") });
      await page.getByRole("link", { name: /Review handoff for Biscuit/ }).scrollIntoViewIfNeeded();
      if (width === 390) await page.screenshot({ path: info.outputPath("report-mobile-results.png") });
    }
  }
  await page.getByRole("button", { name: "Care received" }).click();
  await expect(page.getByLabel("Exact lot number")).toHaveValue("Test lot");
  await expect(page).toHaveURL("/hub/whogot?product=" + product);
});

test("direct report exports all 101 matches at the same instant, even before load more", async ({ page }) => {
  const state = await setup(page);
  state.many = true;
  await page.goto(reportPath);
  await search(page).click();
  await expect(page.getByText("2 dispenses · Test tech").first()).toBeVisible();
  await expect(page.getByText("1 correction · 1 return intake").first()).toBeVisible();
  await expect(page.getByText("Corrections by Review tech").first()).toBeVisible();
  await expect(page.getByText("Returns handled by Intake tech").first()).toBeVisible();
  await expect(page.getByText("Cancelled by Dr. Sample").first()).toBeVisible();
  await expect(page.getByText("1 pickup · Sample Staff").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Biscuit" })).toHaveCount(0);
  const saved = page.waitForEvent("download");
  await download(page).click();
  const file = await saved;
  const csv = await readFile((await file.path())!, "utf8");
  expect(csv.split("\r\n")).toHaveLength(102);
  expect(csv).toContain('"Pepper"');
  expect(csv).toContain('"Biscuit"');
  expect(csv).toContain('"\'@Sample Staff"');
  expect(csv).toContain('"Original given to owner"');
  expect(csv).toContain("Earlier technician");
  expect(csv).toContain('"Review tech"');
  expect(csv).toContain('"Intake tech"');
  expect(csv).toContain(asOf);
  expect(state.catalogs + state.careSearches).toBe(0);
  expect(state.queries.map(q => [q.p_as_of, q.p_after])).toEqual([[null, null], [asOf, null], [asOf, id(2)]]);
  await page.getByRole("button", { name: "Load more prescriptions" }).click();
  await expect(page.getByRole("heading", { name: "Biscuit" })).toBeVisible();
  expect(state.queries.at(-1)).toMatchObject({ p_actor_id: actor, p_as_of: asOf, p_after: id(2) });
  await page.getByLabel("Medication name").fill("Absent");
  await expect(download(page)).toHaveCount(0);
  state.many = false;
  await search(page).click();
  await expect(page.getByText(/No signed prescriptions match/)).toBeVisible();
  await expect(download(page)).toBeDisabled();
});

test("invalid dates, changed evidence and mismatched staff prevent exporting a misleading report", async ({ page }) => {
  const state = await setup(page);
  await page.goto(reportPath);
  await page.getByLabel("Signed from (Denver date)").fill("2026-12-12");
  await page.getByLabel("Signed through (Denver date)").fill("2026-12-11");
  await search(page).click();
  await expect(page.getByText(/Check the signing dates/)).toBeVisible();
  expect(state.queries).toHaveLength(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await search(page).click();
  await expect(download(page)).toBeEnabled();
  state.drift = true;
  await download(page).click();
  await expect(page.getByText(/No file was downloaded/)).toBeVisible();
  expect(state.downloads).toBe(0);
  state.wrongActor = true;
  await search(page).click();
  await expect(page.getByText(/Couldn’t verify this prescription report/)).toBeVisible();
  await expect(download(page)).toHaveCount(0);
});

test("missing staff session cannot query the prescription audit", async ({ page }) => {
  const state = await setup(page, false);
  await page.goto(reportPath);
  await expect(page.getByText(/Check your staff session/)).toBeVisible();
  await expect(search(page)).toHaveCount(0);
  expect(state.queries).toHaveLength(0);
});

test("leaving the report mid-export stops further pages and the download", async ({ page }) => {
  const state = await setup(page);
  state.many = true;
  let release!: () => void;
  state.holdExport = new Promise<void>(resolve => { release = resolve; });
  await page.goto(reportPath);
  await search(page).click();
  await download(page).click();
  await expect.poll(() => state.queries.length).toBe(2);
  await expect(page.getByLabel("Medication name")).toBeDisabled();
  await expect(search(page)).toBeDisabled();
  await page.getByRole("button", { name: "Care received" }).click();
  await expect(page.getByLabel("Find a catalog item")).toBeVisible();
  const finished = page.waitForResponse(r => r.url().endsWith("/search_prescription_report"));
  release();
  await (await finished).finished();
  await page.getByRole("button", { name: "Prescription report" }).click();
  await expect(search(page)).toBeEnabled();
  await expect(download(page)).toHaveCount(0);
  expect(state.queries).toHaveLength(2);
  expect(state.downloads).toBe(0);
});
