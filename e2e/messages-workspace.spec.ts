import { test, expect, type Page } from "@playwright/test";
import { deliveryAdvice, deliveryLabel } from "../src/hub/features/communications/delivery-status";

const backend = "http://127.0.0.1:54321";
const staff = "11111111-1111-4111-8111-111111111111";
const client = "22222222-2222-4222-8222-222222222222";
const conversation = "33333333-3333-4333-8333-333333333333";
const failedMessage = "44444444-4444-4444-8444-444444444444";
const at = "2026-09-12T12:00:00Z";
const thread = `/hub/conversation/${conversation}`;

interface Options {
  phone?: string | null;
  email?: string | null;
  consent?: boolean;
  preferred?: "SMS" | "EMAIL";
}

async function fixture(page: Page, options: Options = {}) {
  const { phone = "+13035550123", email = "family@example.test", consent = true, preferred = "SMS" } = options;
  const user = { id: staff, aud: "authenticated", role: "authenticated", email: "staff@example.test", app_metadata: {}, user_metadata: {}, created_at: at };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(JSON.stringify({ sub: staff, exp, role: "authenticated", aud: "authenticated" })).toString("base64url");
  const session = { access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`, refresh_token: "synthetic", token_type: "bearer", expires_in: 3600, expires_at: exp, user };
  await page.addInitScript((value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)), session);
  const state = { failConversation: false, notes: [] as Record<string, unknown>[], sends: [] as Record<string, unknown>[] };
  const household = {
    id: client, full_name: "Synthetic Household", first_name: "Robin", last_name: "Household",
    primary_phone: phone, primary_email: email, preferred_channel: preferred, version: 1,
  };
  await page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const single = route.request().headers().accept?.includes("vnd.pgrst.object");
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === "/auth/v1/user") return json(user);
    if (path === "/auth/v1/token") return json(session);
    if (path === "/auth/v1/logout") return route.fulfill({ status: 204 });
    if (path === "/rest/v1/profiles") return json([{ id: staff, full_name: "Synthetic Staff", first_name: "Synthetic", last_name: "Staff", is_active: true }]);
    if (path === "/rest/v1/user_roles") return json([{ role: "STAFF" }]);
    if (path === "/rest/v1/conversations") {
      if (state.failConversation) return route.fulfill({ status: 400, json: { message: "Synthetic outage" } });
      const row = { id: conversation, client_id: client, status: "ACTIVE", is_read: true, priority: "NORMAL", tags: [], last_message_at: at };
      return json(single ? row : [row]);
    }
    if (path === "/rest/v1/clients") return json(single ? household : [household]);
    if (path === "/rest/v1/rpc/search_clients") return json([household]);
    if (path === "/rest/v1/rpc/current_sms_consent")
      return json({ client_id: client, opted_in: consent, can_message: consent, phone_number: phone, updated_at: null });
    if (path === "/rest/v1/rpc/inbox_unread_totals") return json([{ unread_conversations: 0, unread_messages: 0 }]);
    if (path === "/rest/v1/message_templates")
      return json([{ id: "55555555-5555-4555-8555-555555555555", title: "Visit ready", category: "Visits", content: "Hi {{client_name}}, {{pet_name}} is ready.", created_at: at, updated_at: at }]);
    if (path === "/rest/v1/messages") {
      if (route.request().method() === "POST") {
        state.notes.push(route.request().postDataJSON());
        return route.fulfill({ status: 201, body: "" });
      }
      return json([{
        id: failedMessage, conversation_id: conversation, client_id: client, type: "EMAIL", direction: "OUTBOUND",
        content: "Your visit summary", subject: "Visit summary", created_at: at, sent_at: at, sent_by_id: staff, sender_type: "STAFF", is_internal: false,
      }]);
    }
    if (path === "/rest/v1/communication_outbox")
      return json([{ message_id: failedMessage, state: "failed", last_error: "synthetic_provider_code", delivery_failure_kind: null }]);
    if (path === "/functions/v1/enqueue-message") {
      state.sends.push(route.request().postDataJSON());
      return route.abort();
    }
    if (path === "/rest/v1/rpc/recover_message_request") return json(null);
    return json([]);
  });
  return state;
}

async function goTo(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).first().click();
}

test("a private note never looks like a message to the client", async ({ page }) => {
  const state = await fixture(page, { consent: false, email: null });
  await page.goto(thread);
  // Nobody can be reached, so a note is the only choice, and it says so.
  await expect(page.getByText("Private note. Only staff will see this.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message" })).toHaveCount(0);
  await page.getByPlaceholder("Private note. The client will not see this.").fill("Prefers mornings");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(page.getByText("Private note saved. Not sent to the client.")).toBeVisible();
  expect(state.notes).toHaveLength(1);
  expect(state.notes[0]).toMatchObject({ type: "NOTE", content: "Prefers mornings" });
  expect(state.sends).toHaveLength(0);
});

test("a private note whose reply was lost is retried with the same id", async ({ page }) => {
  const state = await fixture(page, { consent: false, email: null });
  const sent: { id: string; content: string }[] = [];
  await page.route("**/rest/v1/messages**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST") {
      const row = route.request().postDataJSON();
      const repeated = sent.some(({ id }) => id === row.id);
      sent.push(row);
      return repeated ? route.fulfill({ status: 409, json: { code: "23505", message: "duplicate key value violates unique constraint" } }) : route.abort("connectionreset");
    }
    if (url.searchParams.get("select") === "content") return route.fulfill({ json: [{ content: sent[0].content }] });
    return route.fallback();
  });
  await page.goto(thread);
  const box = page.getByPlaceholder("Private note. The client will not see this.");
  await box.fill("Prefers mornings");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(page.getByText("We couldn't confirm that the note saved.", { exact: false })).toBeVisible();
  await expect(box).toHaveValue("Prefers mornings");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(page.getByText("Private note saved. Not sent to the client.")).toBeVisible();
  expect(new Set(sent.map(({ id }) => id)).size).toBe(1);
  expect(state.sends).toHaveLength(0);
});

test("without texting consent the composer starts on email, not a note", async ({ page }) => {
  await fixture(page, { consent: false });
  await page.goto(thread);
  await expect(page.getByPlaceholder("Send EMAIL...")).toBeVisible();
  await expect(page.getByText(/SMS unavailable:/)).toBeVisible();
});

test("a template adds to the draft and unfilled blanks cannot be sent", async ({ page }) => {
  const state = await fixture(page);
  await page.goto(thread);
  const box = page.getByPlaceholder("Send SMS...");
  await box.fill("Good news.");
  await page.getByRole("button", { name: "Insert template" }).click();
  await page.getByRole("button", { name: /Visit ready/ }).click();
  await expect(box).toHaveValue(/^Good news\.\s+Hi Robin, \{\{pet_name\}\} is ready\.$/);
  await expect(page.getByText("Fill in {{pet_name}} before sending.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  await box.fill("Good news. Hi Robin, Juniper is ready.");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  expect(state.sends).toHaveLength(0);
});

test("a draft survives leaving the page, stays out of browser storage and ends at sign-out", async ({ page }) => {
  await fixture(page);
  await page.goto(thread);
  await page.getByPlaceholder("Send SMS...").fill("Half-written reply");
  await goTo(page, "Clients");
  await expect(page).toHaveURL(/\/hub\/clients$/);
  await page.goBack();
  await expect(page.getByPlaceholder("Send SMS...")).toHaveValue("Half-written reply");
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(stored).not.toContain("Half-written reply");
  await goTo(page, "Sign Out");
  await expect(page).toHaveURL(/\/hub\/login/);
  expect(await page.evaluate(() => document.body.innerText)).not.toContain("Half-written reply");
});

test("a failed message says so and can be copied into a new reply", async ({ page }) => {
  await fixture(page, { preferred: "EMAIL" });
  await page.goto(thread);
  await expect(page.getByText(`${deliveryLabel("failed")}. ${deliveryAdvice("failed", "EMAIL")}`)).toBeVisible();
  await page.getByRole("button", { name: "Copy to new reply" }).click();
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue("Your visit summary");
});

test("a conversation that cannot load is not called missing", async ({ page }) => {
  const state = await fixture(page);
  state.failConversation = true;
  await page.goto(thread);
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/not found/i)).toHaveCount(0);
  state.failConversation = false;
  await retry.click();
  await expect(page.getByPlaceholder("Send SMS...")).toBeVisible();
});

test("a family with only an email can be messaged, and closing asks first", async ({ page }) => {
  await fixture(page, { phone: null, consent: false });
  await page.goto("/hub/chats");
  await goTo(page, "New");
  await page.getByLabel("Household", { exact: true }).fill("Synthetic");
  await page.getByRole("button", { name: "Synthetic Household · family@example.test" }).click();
  await expect(page.getByText("SMS unavailable: no phone number on file.")).toBeVisible();
  await expect(page.getByLabel("Recipient (EMAIL)", { exact: true })).toHaveValue("family@example.test");
  await page.getByLabel("Message", { exact: true }).fill("Synthetic hello");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Keep writing" }).click();
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("Synthetic hello");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Discard message" }).click();
  await goTo(page, "New");
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue("");
});

for (const width of [1280, 390])
  test(`the phone button never covers Send at ${width}px`, async ({ page }) => {
    test.skip(process.env.VITE_CLOUDTALK_ENABLED !== "true", "Phone is off in this build");
    await page.setViewportSize({ width, height: 800 });
    await fixture(page);
    await page.goto("/hub/clients");
    await expect(page.getByRole(width < 440 ? "link" : "button", { name: "Open phone" })).toHaveCount(1);
    await page.goto(thread);
    const phone = page.getByRole(width < 440 ? "link" : "button", { name: "Open phone" });
    const send = page.getByRole("button", { name: "Send message" });
    await expect(phone).toHaveCount(1);
    const [a, b] = [await phone.boundingBox(), await send.boundingBox()];
    expect(a && b).toBeTruthy();
    expect(a!.y + a!.height <= b!.y || a!.x >= b!.x + b!.width || b!.x >= a!.x + a!.width).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
