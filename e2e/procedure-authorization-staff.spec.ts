import { expect, test, type Page } from "@playwright/test";
import { simulateText } from "./fixtures/procedure-text";
import { procedureVisit } from "./fixtures/procedure-visit";

const ids = {
  actor: "aaef0000-1234-4321-a000-000000000001", appointment: "aaef0000-1234-4321-a000-000000000002",
  client: "aaef0000-1234-4321-a000-000000000003", pet: "aaef0000-1234-4321-a000-000000000004",
  procedure: "aaef0000-1234-4321-a000-000000000005",
};
const { actor, client, pet, appointment, procedure } = ids;
const date = "2030-01-10T17:00:00Z";
const name = "Annual Wellness Exam";
const terms = { consent: "Synthetic clinical text", waiver: "Synthetic waiver", liability: "Synthetic liability" };
const code = "00112233";
const token = "pa1.synthetic." + Buffer.alloc(32, 1).toString("base64url");

async function fixture(page: Page, primaryConfirmed = false) {
  const user = { id: actor, aud: "authenticated", role: "authenticated", email: "test@example.test",
    app_metadata: {}, user_metadata: {}, created_at: date };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = Buffer.from(JSON.stringify({ sub: actor, role: user.role, aud: user.aud, exp })).toString("base64url");
  const session = { access_token: "eyJhbGciOiJIUzI1NiJ9." + jwt + ".synthetic", refresh_token: "synthetic",
    expires_in: 3600, expires_at: exp, user, token_type: "bearer" };
  const clinician = { id: actor, full_name: "Synthetic Reviewer", first_name: "Synthetic", last_name: "Reviewer", role: "ADMIN", is_active: true };
  const family = { id: client, full_name: "Synthetic Owner", housecall_address: null };
  const patient = { id: pet, name: "Synthetic Patient", species: "Dog", client_id: client, version: 1, archived_at: null, deceased_at: null,
    allergies: null, dob: "2020-01-01", sex: "female", neuter_status: "spayed", birth_date_precision: "exact", weight_lbs: null };
  const service = { id: procedure, name, version: 1 };
  const fields = { client_id: client, pet_id: pet, appointment_type: name, visit_type: "clinic",
    duration_minutes: 30, resource_name: null, travel_before_minutes: 0, travel_after_minutes: 0 };
  const published = { id: procedure, entry_id: procedure, version: 1, state: "published", review_note: "Synthetic",
    actor_id: actor, recorded_at: date, definition: { name, category: "well", species: ["Dog"], visit_types: ["clinic"],
      duration_minutes: 30, travel_before_minutes: 0, travel_after_minutes: 0, resource_kind: null, staffing: "staff",
      allow_override: false, procedure_ids: [procedure] } };
  const scope = {
    appointment_id: appointment, pet_id: pet, procedure_id: procedure, patient_name: patient.name,
    species: "Dog", visit_type: "clinic", scheduled_at: new Date(Date.now() + 3600000).toISOString(), procedure_name: name,
    procedure_version: 1, revision: 1, estimate: null, terms,
  };
  const state = { writes: [] as string[], views: 0, current: "", revoked: false };
  const history = () => state.current ? [{
    id: state.current, actor_id: actor, scope, scope_hash: "a".repeat(64), relationship: "authorized_agent",
    recipient_name: "Synthetic Agent", primary_confirmed: primaryConfirmed, authority_note: "Synthetic authority", issuer: clinician.full_name,
    status: state.revoked ? "revoked" : "pending", issued_at: date, expires_at: "2030-01-11T17:00:00Z",
    completed_at: null, decision: null, closure: state.revoked ? {
      actor_id: actor, closed_at: date, request_id: state.current, state: "revoked", reason: "Synthetic revocation",
    } : null,
  }] : [];
  await page.addInitScript(value => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  await page.route("**/*", route => new URL(route.request().url()).origin === test.info().project.use.baseURL
    ? route.continue() : route.abort());
  await page.route("http://127.0.0.1:54321/**", async route => {
    const path = new URL(route.request().url());
    const rpc = path.pathname.split("/").at(-1);
    const args = route.request().postDataJSON() ?? {};
    const send = (json: unknown) => route.fulfill({ json });
    if (rpc?.match(/^(publish|queue|revoke|send|save|dispatch|procedure-authorization)/)) state.writes.push(rpc);
    switch (rpc) {
      case "token": return send(session);
      case "user": return send(user);
      case "user_roles": return send([{ role: "DVM" }, { role: "ADMIN" }]);
      case "profiles": case "schedule_clinicians": return send([clinician]);
      case "search_clients": return send([family]);
      case "clients": return send(route.request().headers().accept?.includes("object") ? family : [family]);
      case "pets": return send(path.searchParams.has("id") ? patient : [patient]);
      case "procedures": return send([{ ...service, category: "wellness", species: "both", synonyms: [], sort_order: 1, provided: true }]);
      case "list_operational_tasks": case "list_operational_templates": return send({ items: [], next: null });
      case "read_operational_generation_policy": return send(null);
      case "list_appointment_catalog": return send({ items: args.p_kind === "type" ?
        [{ id: procedure, kind: "type", version: 1, published, current: published }] : [], next: null });
      case "appointments": return send([{ ...fields, id: appointment, version: 1, status: "SCHEDULED", scheduled_at: date,
        profiles: clinician, clients: family, pets: patient, reminder_offsets: [], notes: null,
        address_snapshot: "2619 Spruce Street", assigned_dvm_id: actor }]);
      case "read_appointment_catalog_binding": return send({ type: published, fields, resource: null, override_note: "", planned_procedures: [service] });
      case "read_patient_treatment_alerts": return send({ source_hash: "a".repeat(64), snapshot: {
        schema_version: 1, pet_id: pet, patient_version: 1, important_problems: [], legacy_allergies: { text: null, provenance: "Synthetic record" },
      } });
      case "read_procedure_visit":
        state.views++;
        return send(procedureVisit({ ...ids, item: {
          consent: state.revoked ? "revoked" : state.current ? "pending" : "needed", authorization_id: state.current || null,
        } }));
      case "read_procedure_authorizations": return send({
        actor_id: actor, appointment_id: appointment, pet_id: pet, patient_name: patient.name,
        client_id: client, owner_name: family.full_name, has_primary: true, can_issue: true, history: history(),
        planned: [{ ...service, required: true, scope, scope_hash: "a".repeat(64) }],
      });
      case "procedure-authorization":
        expect(args).toMatchObject({ actor_id: actor, appointment_id: appointment, pet_id: pet, client_id: client, action: "issue",
          relationship: "authorized_agent", recipient_name: "Synthetic Agent", primary_confirmed: primaryConfirmed,
          scope_hash: "a".repeat(64), confirmed: true, authority_note: "Synthetic authority" });
        expect(route.request().headers().authorization).toBe(`Bearer ${session.access_token}`);
        state.current = args.request_id;
        return send({ id: state.current, code, expires_at: "2030-01-11T17:00:00Z",
          url: `${test.info().project.use.baseURL}/authorize/${state.current}#${token}` });
      case "revoke_procedure_authorization":
        expect(args).toEqual({ p_actor_id: actor, p_request_id: state.current, p_reason: "Synthetic revocation" });
        state.revoked = true;
        return send(state.current);
      default: return send([]);
    }
  });
  return state;
}

test("the checklist opens the central form for the selected procedure without publishing", async ({ page }) => {
  const state = await fixture(page);
  await page.goto("/hub/procedures");
  await expect(page.getByRole("link", { name: "Forms & waivers", exact: true })).toHaveAttribute("href", "/hub/tools/form-library");
  await expect(page.getByRole("link", { name: "Review form for Annual Wellness Exam" }))
    .toHaveAttribute("href", "/hub/tools/form-library?procedure=" + procedure);
  await expect(page.getByRole("button", { name: "Add approved wording" })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test("Send & track checks the signed-in staff member, visit and SMS permission before queuing a link", async ({ page }) => {
  const state = await fixture(page, true);
  await page.setViewportSize({ width: 375, height: 820 });
  const base = "http://127.0.0.1:54321/rest/v1/rpc/";
  await page.route(base + "read_procedure_form_library", route =>
    route.fulfill({ json: { actor_id: actor, can_manage: true, sections: [], procedures: [] } }));
  await page.route(base + "read_procedure_form_visits", route => {
    const query = route.request().postDataJSON();
    expect(query.p_actor_id).toBe(actor);
    const scheduled_at = query.p_from + "T16:00:00Z";
    return route.fulfill({ json: { actor_id: actor, visits: [{
      appointment_id: appointment, pet_id: pet, client_id: client, scheduled_at,
      patient_name: "Synthetic Patient", owner_name: "Synthetic Owner",
      procedures: [{ id: procedure, name, revision: 1, status: state.current ? "pending" : "needed" }],
    }] } });
  });
  await page.goto("/hub/tools/form-library?tab=visits");
  await page.getByLabel("Signature status").selectOption("needed");
  await page.getByLabel("Find a visit").fill("Wellness");
  await page.getByRole("button", { name: /Open visit for Synthetic Patient/ }).click();
  await page.getByRole("button", { name: "Review and issue" }).click();
  await expect(page.getByText(terms.liability, { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Authorized signer", exact: true }).selectOption("authorized_agent");
  await page.getByLabel("Agent’s full name").fill("Synthetic Agent");
  await page.getByLabel("How did you verify identity and authority?").fill("Synthetic authority");
  await page.getByLabel(/I verified the household/).check();
  await page.getByLabel(/I verified the signer’s authority/).check();
  await page.getByRole("button", { name: "Issue private link" }).click();
  await expect(page.getByRole("button", { name: "Show separate code" })).toBeVisible();
  expect(state.current).toBeTruthy();
  const receipt = await simulateText(page, { actor, client, pet, family: "authorization", grantId: state.current, recipient: "Synthetic Agent" });
  await page.getByText("Text a secure link", { exact: true }).click();
  const queue = page.getByRole("button", { name: "Queue secure text" });
  await expect(queue).toBeDisabled();
  expect(receipt.count).toBe(0);
  await page.getByLabel("I verified this number belongs").check();
  await queue.click();
  await expect(page.getByText(/Queued ·/)).toBeVisible();
  expect(receipt.count).toBe(1);
  expect(state.writes).toEqual(["procedure-authorization"]);
  await page.getByRole("button", { name: "Back to visits" }).click();
  await page.getByLabel("Signature status").selectOption("pending");
  await expect(page.getByText("Awaiting signature", { exact: true }).last()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(token);
});

test("schedule staff issue, separately verify and revoke an agent link before the encounter", async ({ page }) => {
  const state = await fixture(page);
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto("/hub/schedule?date=2030-01-10");
  await page.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Visit review, consent and follow-up", { exact: true }).click();
  await dialog.getByRole("button", { name: "Review and issue" }).click();
  await dialog.getByRole("combobox", { name: "Authorized signer", exact: true }).selectOption("authorized_agent");
  await dialog.getByLabel("Agent’s full name").fill("Synthetic Agent");
  await dialog.getByLabel("How did you verify identity and authority?").fill("Synthetic authority");
  const issue = dialog.getByRole("button", { name: "Issue private link" });
  await expect(issue).toBeDisabled();
  await dialog.getByLabel("I verified the signer’s authority").check();
  await issue.click();
  await expect(dialog.getByText("Primary phone unverified", { exact: false })).toBeVisible();
  await expect(dialog.getByText(code)).toHaveCount(0);
  await page.evaluate(() => {
    const copied: string[] = [];
    Object.assign(window, { copied, refuseCopy: true });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => {
      if ((window as unknown as { refuseCopy: boolean }).refuseCopy) throw new Error("Synthetic refusal");
      copied.push(text);
    } } });
  });
  const copy = dialog.getByRole("button", { name: "Copy private link", exact: true });
  await copy.click();
  await expect(dialog.getByRole("button", { name: "Not copied", exact: true })).toBeVisible();
  await expect(dialog.getByText("Copying failed. Check clipboard permissions", { exact: false })).toBeVisible();
  await expect(dialog.getByText("Link copied.", { exact: false })).toHaveCount(0);
  await page.evaluate(() => Object.assign(window, { refuseCopy: false }));
  await copy.click();
  await expect(dialog.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  await expect(dialog.getByText("Link copied. The code stays separate.")).toBeVisible();
  await expect(copy).toBeVisible();
  const shared = await page.evaluate(() => (window as unknown as { copied: string[] }).copied);
  expect(shared).toHaveLength(1);
  expect(shared[0]).toContain(token);
  expect(shared[0]).not.toContain(code);
  await dialog.getByRole("button", { name: "Show separate code" }).click();
  await expect(dialog.getByText(code)).toBeVisible();
  await dialog.locator("summary").filter({ hasText: "Awaiting signature" }).click();
  await dialog.getByText("Revoke request or approval", { exact: true }).click();
  await dialog.getByLabel("Reason for revoking this request").fill("Synthetic revocation");
  await dialog.getByRole("button", { name: "Confirm revocation" }).click();
  await expect(dialog.getByText("Revoked by practice", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Review and issue" })).toBeVisible();
  await expect(dialog.getByText(code)).toHaveCount(0);
  expect(state.views).toBeGreaterThanOrEqual(3);
  expect(state.writes).toEqual(["procedure-authorization", "revoke_procedure_authorization"]);
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(storage).not.toContain(code);
  expect(storage).not.toContain(token);
});

test("mobile scheduling queues a private link only for a verified signer and protects uncertain delivery", async ({ page }) => {
  const state = await fixture(page, true);
  state.current = "aaef0000-1234-4321-a000-000000000099";
  const receipt = await simulateText(page, {actor, client, pet, family: "authorization", grantId: state.current, recipient: "Synthetic Agent"});
  receipt.blocked = true;
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto("/hub/schedule?date=2030-01-10");
  await page.getByRole("button", { name: /^More for / }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Visit review, consent and follow-up", { exact: true }).click();
  await dialog.getByText("Text a secure link", { exact: true }).click();
  const group = dialog.locator("details").filter({has: page.locator("summary").filter({hasText: /^Text a secure link$/})}).last();
  const queue = group.getByRole("button", {name: "Queue secure text"});
  await expect(group.getByText(/number is shared by more than one household/)).toBeVisible();
  await expect(queue).toHaveCount(0);
  receipt.blocked = false;
  await group.getByRole("button", {name: "Refresh status"}).click();
  await expect(group.getByText("The Living Room Vet: Review your visit forms securely. [private link]")).toBeVisible();
  await expect(group.getByText(/Give the verification code separately/)).toBeVisible();
  await expect(group).not.toContainText(code);
  await expect(group).not.toContainText(token);
  await expect(queue).toBeDisabled();
  const verified = group.getByLabel("I verified this number belongs");
  await verified.check();
  await expect(queue).toBeEnabled();
  receipt.hash = "d".repeat(64);
  await group.getByRole("button", {name: "Refresh status"}).click();
  await expect(verified).not.toBeChecked();
  await expect(queue).toBeDisabled();
  await verified.check();
  await queue.click();
  await expect(group.getByText(/Queued ·/)).toBeVisible();
  receipt.uncertain = true;
  await group.getByRole("button", {name: "Refresh status"}).click();
  await expect(group.getByText(/This text may have reached the recipient/)).toBeVisible();
  await expect(group.getByRole("button", {name: /queue/i})).toHaveCount(0);
  await expect(group.getByRole("link", {name: "Messages"})).toHaveAttribute("href", `/hub/client/${client}?tab=communication&section=messages`);
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  expect(receipt.count).toEqual(1);
  expect(state.writes).toEqual([]);
});
