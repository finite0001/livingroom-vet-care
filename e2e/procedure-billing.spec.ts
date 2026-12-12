import { expect, test, type Page } from "@playwright/test";
import type { ProcedureInvoice } from "../src/hub/features/billing/procedure-billing";

const actor = "11111111-1111-4111-8111-111111111111";
const client = "22222222-2222-4222-8222-222222222222";
const pet = "33333333-3333-4333-8333-333333333333";
const procedure = "44444444-4444-4444-8444-444444444444";
const appointment = "55555555-5555-4555-8555-555555555555";
const encounter = "66666666-6666-4666-8666-666666666666";
const review = "77777777-7777-4777-8777-777777777777";
const estimate = "88888888-8888-4888-8888-888888888888";
const publication = "99999999-9999-4999-8999-999999999999";
const line = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const invoice = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const treatment = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const instant = "2026-12-12T18:00:00Z";
const service = {
  id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", name: "Reviewed test fee",
  unit: "visit", version: 3, unit_price_cents: 1234,
};
const source = {
  appointment_id: appointment, appointment_version: 2, encounter_id: encounter,
  procedure_id: procedure, procedure_version: 1, review_id: review,
};
const routeTo = (section: string) =>
  "/hub/client/" + client + "?" + new URLSearchParams({
    tab: "billing", section, planned_pet: pet, planned_appointment: appointment,
    planned_encounter: encounter, planned_procedure: procedure,
  });
type Scenario = "settings" | "estimate" | "accepted" | "declined" | "treatment" | "withdrawn";

async function fixture(page: Page, scenario: Scenario) {
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "billing@example.test",
    app_metadata: {}, user_metadata: {}, created_at: instant };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = Buffer.from(JSON.stringify({ sub: actor, role: user.role, aud: user.aud, exp })).toString("base64url");
  const session = { access_token: "eyJhbGciOiJIUzI1NiJ9." + jwt + ".synthetic", refresh_token: "synthetic",
    expires_in: 3600, expires_at: exp, user, token_type: "bearer" };
  const fromTreatment = scenario === "treatment" || scenario === "withdrawn";
  const offered = { id: procedure, category: fromTreatment ? "urgent_care" : "wellness", species: "both",
    name: fromTreatment ? "Urgent-Care Injection" : "Technician Appointment",
    provided: true, version: 1, synonyms: [], sort_order: 1 };
  const patient = { id: pet, client_id: client, name: "Juniper" };
  let retiredProposal = false;
  const decision = scenario === "accepted" ? "accept" : "decline";
  const current = { estimate_id: estimate, draft_version: 2, publication_id: publication,
    title: "Reviewed proposal", total_cents: "2468", decision };
  const pricing = {
    procedure_id: procedure, procedure_version: 1, actor_id: actor, current: true,
    reviewed_at: instant, version: 1, decision: fromTreatment ? "treatment" : "service",
    review_note: "Approved test fee", service: fromTreatment ? null : service,
  };
  const writes: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  let reviewId = scenario === "settings" ? "" : review;
  let linked: ProcedureInvoice | null = null;
  await page.addInitScript(value => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  await page.route("**/*", r => new URL(r.request().url()).origin === test.info().project.use.baseURL
    ? r.continue() : r.abort());
  await page.route("http://127.0.0.1:54321/**", async r => {
    const url = new URL(r.request().url());
    const name = url.pathname.split("/").at(-1);
    const json = (value: unknown) => r.fulfill({ json: value });
    if (url.pathname === "/auth/v1/token") return json(session);
    if (url.pathname === "/auth/v1/user") return json(user);
    if (name === "profiles") return json([{ id: actor, full_name: "Synthetic reviewer", is_active: true }]);
    if (name === "user_roles") return json([{ role: "ADMIN" }]);
    if (name === "clients") return json({ id: client, full_name: "Synthetic Household", created_at: instant });
    if (name === "procedures") return json([offered]);
    if (name === "pets") return json([patient]);
    if (name === "catalog_products") return json([{ ...service, active: true, kind: "service" }]);
    if (name === "read_encounter_appointment_plan") return json({
      actor_id: actor, pet_id: pet, encounter_id: encounter, appointment_id: appointment, appointment_version: 2,
      actionable: !fromTreatment, planned_procedures: [{ id: procedure, version: 1, name: offered.name }],
    });
    if (name === "read_procedure_billing_reviews")
      return json({ actor_id: actor, reviews: reviewId ? [{ id: reviewId, ...pricing }] : [] });
    if (name === "read_procedure_billing") return json({
      actor_id: actor, client_id: client, pet_id: pet, encounter_id: encounter, appointment_id: appointment,
      appointment_version: 2, actionable: true, procedures: [{
        procedure_id: procedure, procedure_version: 1, pricing: { ...pricing, id: reviewId },
        estimate: scenario === "accepted" || scenario === "declined" ? {
          ...current, status: scenario, source: { ...source, line_id: line },
          decided_at: instant, quantity: "2", service,
        } : scenario === "withdrawn" && !retiredProposal ? {
          ...current, publication_id: null, decision: null, status: scenario,
          source: { ...source, line_id: line }, decided_at: null, quantity: "2", service,
        } : null,
        current_estimate: scenario === "accepted" ? current : null, invoice: linked,
      }], treatments: fromTreatment && !linked ? [{
        id: treatment, invoice_id: invoice, invoice_version: 2, event_version: 1, procedure_ids: [procedure],
        description: "Existing test treatment", amount_cents: "875", administered_at: instant,
      }, {
        id: line, invoice_id: invoice, invoice_version: 2, event_version: 1, procedure_ids: [],
        description: "Wrong category", amount_cents: "500", administered_at: instant,
      }] : [],
    });
    if (name === "list_native_estimate_drafts")
      return json({ version: 1, actor_id: actor, client_id: client, drafts: [], has_more: false, next_cursor: null });
    if (name === "billing_invoices") {
      const row = linked && {
        id: linked.invoice_id, client_id: client, status: linked.status === "retired" ? "draft" : linked.status, version: linked.invoice_version,
        total_cents: null, currency: "usd", created_at: instant,
      };
      return json(url.searchParams.has("id") ? row : row ? [row] : []);
    }
    if (name === "billing_invoice_items" && linked && fromTreatment) return json([{
      id: linked.item_id, invoice_id: linked.invoice_id, pet_id: pet, product_id: service.id,
      description: linked.description, quantity: Number(linked.quantity),
      unit_price_cents: fromTreatment ? 875 : 1234, amount_cents: Number(linked.amount_cents),
    }]);
    if (name === "read_procedure_billing_origins") return json({
      actor_id: actor, client_id: client, estimates: [], invoices: linked ? [{
        id: linked.invoice_id, pet_id: pet, appointment_id: appointment, encounter_id: encounter,
        procedure_id: procedure, name: offered.name, retired: linked.status === "retired", treatment: fromTreatment,
        item_id: linked.item_id, description: linked.description, linked_version: linked.linked_version,
        invoice_version: linked.invoice_version, quantity: linked.quantity, unit_price_cents: fromTreatment ? "875" : "1234",
        amount_cents: linked.amount_cents,
      }] : [],
    });
    if (!name || !/^(save_|create_|publish_|send_|enqueue_|issue_|prepare_|add_|link_|retire_|procedure_estimate_draft)/.test(name))
      return json([]);
    writes.push(name);
    const q = r.request().postDataJSON();
    bodies.push(q);
    expect(q.p_actor_id).toBe(actor);
    if (name === "save_procedure_billing_review") {
      expect(q).toMatchObject({ p_procedure_id: procedure, p_procedure_version: 1, p_product_version: 3,
        p_product_id: service.id, p_expected_version: null, p_decision: "service", p_review_note: pricing.review_note });
      reviewId = q.p_id;
      return json({ id: reviewId, ...pricing });
    }
    if (name === "procedure_estimate_draft") {
      const request = q.p_request;
      expect(request).toMatchObject({ pet_id: pet, client_id: client, expected_version: null });
      expect(request.fields.lines).toHaveLength(1);
      expect(q.p_source).toEqual({ ...source, line_id: request.fields.lines[0].id });
      expect(request.fields.lines[0]).toMatchObject({ product_id: service.id, product_version: 3, quantity: "2",
        pricing: { kind: "unit", unit_price_cents: "1234" } });
      if (q.p_action === "save") return json({ malformed: true });
      expect(q.p_action).toBe("recover");
      return json({ source: q.p_source, result: {
        version: 1, id: q.p_id, actor_id: actor, request, request_hash: "a".repeat(64), created_at: instant,
        result: { id: request.estimate_id, client_id: client, pet_id: pet, version: 1,
          fields: request.fields, total_cents: "2468", created_by: actor, updated_by: actor,
          created_at: instant, updated_at: instant },
      } });
    }
    if (name === "retire_procedure_estimate") {
      expect(q).toMatchObject({ p_estimate_id: estimate, p_draft_version: 2, p_pet_id: pet, p_client_id: client,
        p_appointment_id: appointment, p_procedure_id: procedure, p_reason: "Use actual treatment" });
      retiredProposal = true;
      return json(estimate);
    }
    if (name === "retire_procedure_invoice_draft" && linked) {
      expect(q).toMatchObject({ p_item_id: linked.item_id, p_invoice_id: linked.invoice_id, p_client_id: client,
        p_expected_version: linked.invoice_version, p_reason: "Review this link again" });
      linked = { ...linked, invoice_version: linked.invoice_version + 1, status: "retired" };
      return json({ invoice_id: linked.invoice_id, item_id: linked.item_id, status: "retired" });
    }
    if (name === "issue_reviewed_procedure_invoice" && linked) {
      expect(q).toMatchObject({ p_id: linked.invoice_id, p_expected_version: linked.invoice_version,
        p_expected_items: [linked.item_id] });
      return r.fulfill({ status: 409, json: { code: "PT409", message: "Check required consent." } });
    }
    if (name === "add_procedure_invoice_service" || name === "link_procedure_treatment_charge") {
      expect(q.p_source).toEqual(source);
      expect(q).toMatchObject({ p_client_id: client, p_pet_id: pet });
      if (fromTreatment) expect(q).toMatchObject({ p_invoice_id: invoice, p_treatment_id: treatment,
        p_expected_version: 2, p_event_version: 1 });
      else expect(q).toMatchObject({ p_estimate_id: estimate, p_draft_version: 2, p_publication_id: publication,
        p_product_id: service.id, p_product_version: 3, p_quantity: "2", p_expected_version: null });
      linked = {
        item_id: q.p_item_id ?? treatment, invoice_id: q.p_invoice_id,
        invoice_version: fromTreatment ? 3 : 2, linked_version: fromTreatment ? 3 : 2,
        review_id: review, estimate_id: q.p_estimate_id ?? null, draft_version: q.p_draft_version ?? null,
        publication_id: q.p_publication_id ?? null, treatment_id: fromTreatment ? treatment : null, status: "draft",
        description: fromTreatment ? "Existing test treatment" : service.name,
        quantity: fromTreatment ? "1" : "2", amount_cents: fromTreatment ? "875" : "2468",
        total_cents: null, outstanding_cents: null, reconciliation: false,
      };
      return json(!fromTreatment && bodies.length === 1 ? { malformed: true } : linked);
    }
    throw new Error("Unexpected billing action " + name);
  });
  return { writes, bodies };
}

test("technician budget guidance never preselects a fee and saving requires a reviewed service price", async ({ page }) => {
  const { writes } = await fixture(page, "settings");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/hub/procedures");
  await page.getByText("Procedure billing", { exact: true }).click();
  await page.getByLabel("Procedure to review").selectOption(procedure);
  await expect(page.getByText(/budget suggests \$50/)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Billing decision", exact: true })).toHaveValue("");
  await expect(page.getByRole("option", { name: "Use the recorded treatment charge" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Billing decision", exact: true }).selectOption("service");
  await page.getByLabel("Service and price").selectOption(service.id);
  await page.getByLabel("Staff review note").fill("Approved test fee");
  await page.getByRole("button", { name: "Review billing decision" }).click();
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "Save reviewed billing decision" }).click();
  await expect(page.getByText("Billing decision saved for Technician Appointment.")).toBeVisible();
  await expect(page.getByText("Reviewed test fee · $12.34 / visit")).toBeVisible();
  expect(writes).toEqual(["save_procedure_billing_review"]);
});

test("a linked estimate uses the reviewed fee once and recovers its exact visit and draft request", async ({ page }) => {
  const { writes, bodies } = await fixture(page, "estimate");
  await page.goto(routeTo("estimates"));
  await page.getByRole("button", { name: "Start estimate for planned procedure" }).click();
  await expect(page.getByLabel("Description for line 1")).toHaveValue(service.name);
  await expect(page.getByLabel("Unit price in dollars for line 1")).not.toBeEditable();
  await page.getByLabel("Quantity for line 1").fill("2");
  await page.getByLabel("Acceptance deadline").fill("2030-12-01");
  await page.getByLabel("Estimate terms and exclusions").fill("Synthetic proposal");
  await page.getByRole("button", { name: "Review draft save" }).click();
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "Save reviewed draft" }).click();
  await page.getByRole("button", { name: "Recover original estimate save" }).click();
  await expect(page.getByText("The exact estimate draft revision was saved.")).toBeVisible();
  expect(writes).toEqual(["procedure_estimate_draft", "procedure_estimate_draft"]);
  expect(bodies[1]).toEqual({ ...bodies[0], p_action: "recover" });
});

test("only the accepted service and exact publication reach a draft invoice, with safe lost-reply retry", async ({ page }) => {
  const { writes, bodies } = await fixture(page, "accepted");
  await page.goto(routeTo("invoices"));
  await page.getByRole("button", { name: "Review procedure charge" }).click();
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "Save reviewed charge to draft" }).click();
  await page.getByRole("button", { name: "Retry same request" }).click();
  await expect(page.getByRole("button", { name: "Issue invoice for $24.68" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review procedure charge" })).toHaveCount(0);
  expect(writes).toEqual(["add_procedure_invoice_service", "add_procedure_invoice_service"]);
  expect(bodies[0]).toEqual(bodies[1]);
  await page.getByRole("button", { name: "Issue invoice for $24.68" }).click();
  await expect(page.getByText("Check required consent.")).toBeVisible();
  expect(writes.at(-1)).toBe("issue_reviewed_procedure_invoice");
  await page.getByText(/Remove proposed service ·/).click();
  await page.getByLabel("Reason for removal").fill("Review this link again");
  await page.getByRole("button", { name: "Confirm service removal" }).click();
  await expect(page.getByText(/Service proposal removed ·/).first()).toBeVisible();
  expect(writes.at(-1)).toBe("retire_procedure_invoice_draft");
});

test("a declined estimate cannot be copied as an approved charge", async ({ page }) => {
  const { writes } = await fixture(page, "declined");
  await page.goto(routeTo("invoices"));
  await expect(page.getByRole("link", { name: "Review linked estimate" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review procedure charge" })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("linked treatment billing from a signed chart reuses the recorded charge", async ({ page }) => {
  const { writes } = await fixture(page, "treatment");
  await page.goto(routeTo("invoices"));
  await expect(page.getByRole("option", { name: /Wrong category/ })).toHaveCount(0);
  await page.getByLabel("Recorded treatment charge").selectOption(treatment);
  await page.getByRole("button", { name: "Review treatment link" }).click();
  await page.getByRole("button", { name: "Link existing treatment charge" }).click();
  await expect(page.getByRole("button", { name: "Issue invoice for $8.75" })).toBeVisible();
  expect(writes).toEqual(["link_procedure_treatment_charge"]);
  await page.getByText(/Correct treatment link ·/).click();
  await page.getByLabel("Reason for removal").fill("Review this link again");
  await page.getByRole("button", { name: "Remove association and keep charge" }).click();
  await expect(page.getByText(/Treatment link removed, charge retained/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Issue invoice for $8.75" })).toBeEnabled();
  expect(writes).toEqual(["link_procedure_treatment_charge", "retire_procedure_invoice_draft"]);
});

test("a withdrawn proposal can be retired when the fee now comes from a treatment", async ({ page }) => {
  const { writes } = await fixture(page, "withdrawn");
  await page.goto(routeTo("estimates"));
  await page.getByText("Retire estimate proposal", { exact: true }).click();
  const confirm = page.getByRole("button", { name: "Confirm estimate retirement" });
  await expect(confirm).toBeDisabled();
  await page.getByLabel("Reason for retiring this estimate").fill("Use actual treatment");
  await confirm.click();
  await expect(page.getByText("Retire estimate proposal", { exact: true })).toHaveCount(0);
  await page.goto(routeTo("invoices"));
  await expect(page.getByLabel("Recorded treatment charge")).toBeVisible();
  expect(writes).toEqual(["retire_procedure_estimate"]);
});
