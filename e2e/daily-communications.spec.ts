import { test, expect, type Page } from "@playwright/test";
import { deliveryLabel } from "../src/hub/features/communications/delivery-status";
import { navItems } from "../src/hub/components/layout/nav-items";

const navLabel = (path: string) => navItems.find((item) => item.path === path)!.label;
const backend = "http://127.0.0.1:54321";
const staffId = "11111111-1111-4111-8111-111111111111",
  clientId = "33333333-3333-4333-8333-333333333333",
  conversationId = "44444444-4444-4444-8444-444444444444";
const stamp = "2026-10-09T18:00:00Z";
const row = {
  source: "outbox",
  id: "55555555-5555-4555-8555-555555555555",
  activity_at: stamp,
  created_at: stamp,
  updated_at: stamp,
  channel: "EMAIL",
  status: "accepted",
  summary: "Staff message",
  client_id: clientId,
  client_name: "Synthetic family",
  pet_id: null,
  patient_name: null,
  conversation_id: conversationId,
  recipient: "synthetic@example.test",
  attempt_count: 2,
  accepted_at: stamp,
  delivered_at: null,
  reason: null,
  source_href: `/hub/conversation/${conversationId}`,
};
async function setup(page: Page, admin = false) {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const user = {
    id: staffId,
    aud: "authenticated",
    role: "authenticated",
    email: "staff@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: stamp,
  };
  const value = {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: staffId, exp: expires, role: "authenticated" })).toString("base64url")}.synthetic`,
    refresh_token: "synthetic",
    expires_at: expires,
    expires_in: 3600,
    token_type: "bearer",
    user,
  };
  await page.addInitScript(
    (s) => localStorage.setItem("sb-127-auth-token", JSON.stringify(s)),
    value,
  );
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin ===
    new URL(String(test.info().project.use.baseURL)).origin
      ? route.continue()
      : route.abort(),
  );
  await page.route(`${backend}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/auth/v1/token") return route.fulfill({ json: value });
    if (path === "/rest/v1/profiles")
      return route.fulfill({
        json: [{ id: staffId, full_name: "Synthetic staff", is_active: true }],
      });
    if (path === "/rest/v1/user_roles")
      return route.fulfill({ json: [{ role: admin ? "ADMIN" : "STAFF" }] });
    return route.fulfill({ json: [] });
  });
}
test("mobile daily filters, pagination and attempt history keep acceptance distinct", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  const queries: Record<string, unknown>[] = [];
  const second = {
    ...row,
    id: "66666666-6666-4666-8666-666666666666",
    status: "uncertain",
    client_name: "Synthetic second family",
    reason: "Delivery is unconfirmed; do not resend without reconciliation",
  };
  await page.route(
    `${backend}/rest/v1/rpc/list_daily_communications`,
    (route) => {
      const query = route.request().postDataJSON();
      queries.push(query);
      return route.fulfill({
        json: {
          read_at: stamp,
          rows: query.p_before ? [second] : [row],
          next: query.p_before
            ? null
            : { activity_at: stamp, source: row.source, id: row.id },
        },
      });
    },
  );
  await page.route(`${backend}/rest/v1/rpc/read_daily_communication`, (route) =>
    route.fulfill({
      json: {
        record: row,
        attempts: [
          {
            attempt_number: 1,
            started_at: stamp,
            finished_at: stamp,
            outcome: "failed",
          },
          {
            attempt_number: 2,
            started_at: stamp,
            finished_at: stamp,
            outcome: "accepted",
          },
        ],
      },
    }),
  );
  await page.goto("/hub/deliveries");
  await expect(
    page.getByRole("heading", { name: navLabel("/hub/deliveries"), exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByText(deliveryLabel("accepted"), { exact: true })
      .last(),
  ).toBeVisible();
  expect(queries[0].p_from).toEqual(queries[0].p_to);
  expect(queries[0].p_channel).toBeNull();
  await page.getByLabel("From (Denver date)").fill("2026-10-01");
  await page.getByLabel("Through (Denver date)").fill("2026-10-09");
  await page.getByLabel("Channel", { exact: true }).selectOption("EMAIL");
  await page.getByLabel("Client or patient name").fill("Synthetic");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect.poll(() => queries.at(-1)?.p_search).toBe("Synthetic");
  await page
    .getByRole("button", { name: "Load more communications", exact: true })
    .click();
  await expect(
    page.getByText("Synthetic second family", { exact: true }),
  ).toBeVisible();
  expect(queries.at(-1)).toMatchObject({
    p_from: "2026-10-01",
    p_to: "2026-10-09",
    p_channel: "EMAIL",
    p_search: "Synthetic",
    p_before: { activity_at: stamp, source: "outbox", id: row.id },
  });
  await page
    .getByRole("button", { name: "Status and attempts", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("region", { name: "Communication history" }),
  ).toBeVisible();
  await expect(page.getByText(/Attempt 2/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Review retry", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: info.outputPath("daily-communications-mobile.png"),
  });
});
test("the list Home links to shows exactly the messages someone must act on", async ({ page }, info) => {
  await setup(page, true);
  const uid = (n: number) => `77777777-7777-4777-8777-${String(n).padStart(12, "0")}`;
  const message = (n: number, values: Record<string, unknown> = {}) => ({
    id: uid(n), state: "failed", last_error: "provider_rejected", first_attempt_at: stamp, created_at: stamp, revision: 4, ...values,
  });
  const stopped = { last_error: "reminder_source_or_recipient_ineligible", first_attempt_at: null };
  let messages = [
    message(1),
    message(2, { state: "uncertain" }),
    message(3, stopped), // the visit moved
    message(4, { last_error: "invoice_reminder_source_ineligible", first_attempt_at: null }), // the invoice was paid
    message(5, stopped), // no recorded reason, so it stays
  ];
  await page.route(`${backend}/rest/v1/communication_outbox*`, (route) => route.fulfill({ json: messages }));
  await page.route(`${backend}/rest/v1/reminder_outbox_links*`, (route) => route.fulfill({ json: [3, 5].map((n) => ({ outbox_id: uid(n), job_kind: "appointment", job_id: uid(n + 100) })) }));
  await page.route(`${backend}/rest/v1/appointment_reminders*`, (route) => route.fulfill({ json: [{ id: uid(103), error_message: "Appointment revised" }, { id: uid(105), error_message: "Reminder invalidated before provider attempt" }] }));
  await page.route(`${backend}/rest/v1/rpc/read_daily_communication`, (route) => {
    const id = route.request().postDataJSON().p_id;
    return route.fulfill({ json: { record: { ...row, id, status: id === uid(2) ? "uncertain" : "failed", accepted_at: null }, attempts: [] } });
  });
  await page.goto("/hub/deliveries?show=problems");
  await expect(page.getByText("3 to check.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Review retry", exact: true })).toHaveCount(2);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.screenshot({ path: info.outputPath(`to-check-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  messages = messages.slice(2, 4);
  await page.reload();
  await expect(page.getByText("No failed or stuck messages")).toBeVisible();
});
test("marking a message handled clears it from the list and keeps who, when and why", async ({ page }, info) => {
  await setup(page, false);
  const id = "77777777-7777-4777-8777-000000000001";
  let revision = 4, answer = 200;
  const marks: Record<string, unknown>[] = [], touched: string[] = [];
  const handled = () => marks.some((mark) => mark.p_expected_revision === revision);
  await page.route(`${backend}/rest/v1/communication_outbox*`, (route) => route.fulfill({ json: [{ id, state: "uncertain", last_error: null, first_attempt_at: stamp, created_at: stamp, revision }] }));
  await page.route(`${backend}/rest/v1/reminder_outbox_links*`, (route) => route.fulfill({ json: [] }));
  await page.route(`${backend}/rest/v1/rpc/read_message_problem_facts`, (route) => route.fulfill({ json: [{ id, revision, handled: handled(), written_again: false }] }));
  await page.route(`${backend}/rest/v1/rpc/read_daily_communication`, (route) => route.fulfill({ json: { record: { ...row, id, status: "uncertain", accepted_at: null, reason: "Delivery is unconfirmed; do not resend without reconciliation" }, attempts: [] } }));
  await page.route(`${backend}/rest/v1/rpc/mark_message_handled`, (route) => {
    marks.push(route.request().postDataJSON());
    return answer === 0 ? route.abort("connectionreset") : route.fulfill({ json: { id, outbox_id: id, handled_at: stamp } });
  });
  await page.route(`${backend}/rest/v1/rpc/read_handled_messages`, (route) => route.fulfill({ json: { items: marks.length ? [{ id: marks[0].p_request_id, outbox_id: id, reason: marks[0].p_reason, handled_at: stamp, handled_by: "Synthetic Staff", unchanged: handled() }] : [], has_more: false } }));
  page.on("request", (request) => { if (/retry|requeue|cancel|enqueue|functions/.test(request.url()) && request.method() === "POST") touched.push(request.url()); });
  const shots = async (name: string) => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  };
  await page.goto("/hub/deliveries?show=problems");
  await expect(page.getByText("The client may have received this message.")).toBeVisible();
  await page.getByRole("button", { name: "Mark handled" }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await page.getByLabel("What did you do?").fill("Called the client");
  await shots("mark-handled");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("No failed or stuck messages")).toBeVisible();
  expect(marks).toEqual([{ p_actor_id: expect.any(String), p_request_id: expect.any(String), p_outbox_id: id, p_expected_revision: 4, p_reason: "Called the client" }]);
  await page.getByRole("link", { name: "Handled", exact: true }).click();
  await expect(page.getByText("Called the client")).toBeVisible();
  await expect(page.getByText(/Handled by Synthetic Staff/)).toBeVisible();
  await expect(page.getByText("The client may have received this message.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark handled" })).toHaveCount(0);
  await shots("handled");
  // The message moved on afterwards, so it needs a person again.
  revision = 6;
  await page.getByRole("link", { name: "To check", exact: true }).click();
  await page.reload();
  await expect(page.getByText("1 to check.")).toBeVisible();
  // A lost reply is repeated with the same id.
  answer = 0;
  await page.getByRole("button", { name: "Mark handled" }).click();
  await page.getByLabel("What did you do?").fill("Called again");
  marks.length = 0;
  revision = 7;
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("We couldn't confirm that");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => marks.length).toBe(2);
  expect(marks[0].p_request_id).toBe(marks[1].p_request_id);
  expect(touched).toEqual([]);
});
test("admin retry links use the existing review, uncertain sends have no resend control", async ({
  page,
}) => {
  await setup(page, true);
  const failed = { ...row, status: "failed", accepted_at: null };
  const uncertain = {
    ...row,
    id: "66666666-6666-4666-8666-666666666666",
    status: "uncertain",
    source: "legacy",
    conversation_id: null,
    source_href: null,
  };
  await page.route(
    `${backend}/rest/v1/rpc/list_daily_communications`,
    (route) =>
      route.fulfill({
        json: { read_at: stamp, rows: [failed, uncertain], next: null },
      }),
  );
  await page.goto("/hub/deliveries");
  await expect(
    page.getByRole("link", { name: "Review retry", exact: true }),
  ).toHaveAttribute("href", `/hub/admin/outbox/${row.id}`);
  await expect(
    page.getByRole("button", { name: /Retry retained/ }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: /resend/i })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Open source", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "Open source", exact: true }),
  ).toHaveAttribute("href", row.source_href);
});
test("failed next page retains results and refresh restarts at the first page", async ({
  page,
}) => {
  await setup(page);
  let fail = true;
  const cursors: unknown[] = [];
  await page.route(
    `${backend}/rest/v1/rpc/list_daily_communications`,
    (route) => {
      const cursor = route.request().postDataJSON().p_before;
      cursors.push(cursor);
      if (cursor && fail)
        return route.fulfill({
          status: 503,
          json: { message: "Synthetic outage" },
        });
      return route.fulfill({
        json: {
          read_at: stamp,
          rows: [row],
          next: cursor
            ? null
            : { activity_at: stamp, source: "outbox", id: row.id },
        },
      });
    },
  );
  await page.goto("/hub/deliveries");
  await expect(
    page.getByText("Synthetic family", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Load more communications", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    "Your loaded results are retained",
  );
  await expect(
    page.getByText("Synthetic family", { exact: true }),
  ).toBeVisible();
  fail = false;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => cursors.at(-1)).toBeNull();
  await expect(
    page.getByRole("button", { name: "Load more communications", exact: true }),
  ).toBeVisible();
});
test("invalid filters stay editable and safe projection failures are explicit", async ({
  page,
}) => {
  await setup(page);
  await page.route(
    `${backend}/rest/v1/rpc/list_daily_communications`,
    (route) =>
      route.fulfill({
        json: {
          read_at: stamp,
          rows: [{ ...row, lease_token: "PRIVATE" }],
          next: null,
        },
      }),
  );
  await page.goto("/hub/deliveries");
  await expect(page.getByRole("alert")).toContainText(
    "Communications could not be loaded.",
  );
  await page.getByLabel("From (Denver date)").fill("2026-10-09");
  await page.getByLabel("Through (Denver date)").fill("2026-10-01");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(
    page.getByText(/Choose a range of up to 366 days/),
  ).toBeVisible();
  await expect(page.getByLabel("Through (Denver date)")).toHaveValue(
    "2026-10-01",
  );
});
test("scheduled retained delivery cancels through its original version-checked RPC", async ({
  page,
}) => {
  await setup(page);
  let cancelled = false;
  const retained = {
    ...row,
    source: "legacy",
    status: "scheduled",
    accepted_at: null,
    summary: "Retained staff delivery",
    attempt_count: 0,
  };
  await page.route(
    `${backend}/rest/v1/rpc/list_daily_communications`,
    (route) =>
      route.fulfill({
        json: {
          read_at: stamp,
          rows: [
            { ...retained, status: cancelled ? "cancelled" : "scheduled" },
          ],
          next: null,
        },
      }),
  );
  await page.route(
    `${backend}/rest/v1/rpc/cancel_outbound_delivery`,
    (route) => {
      expect(route.request().postDataJSON()).toMatchObject({
        p_delivery_id: row.id,
        p_expected_updated_at: stamp,
      });
      cancelled = true;
      return route.fulfill({ json: { id: row.id, status: "CANCELED" } });
    },
  );
  await page.goto("/hub/deliveries");
  await expect(
    page.getByRole("button", { name: "Cancel retained delivery", exact: true }),
  ).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Cancel retained delivery", exact: true })
    .click();
  await expect(
    page.getByText("Cancelled", { exact: true }).last(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Cancel retained delivery", exact: true }),
  ).toHaveCount(0);
});
