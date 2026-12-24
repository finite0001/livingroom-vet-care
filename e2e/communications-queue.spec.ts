import { test, expect, type Page } from "@playwright/test";
const backend = "http://127.0.0.1:54321";
const staff = "11111111-1111-4111-8111-111111111111";
const client = "22222222-2222-4222-8222-222222222222";
const conversation = "33333333-3333-4333-8333-333333333333";
const message = "44444444-4444-4444-8444-444444444444";
async function fixture(page: Page, mode: "lost" | "offline" | "rejected") {
  const user = {
    id: staff,
    aud: "authenticated",
    role: "authenticated",
    email: "synthetic@example.test",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    created_at: "2026-01-01T00:00:00Z",
  };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const token = Buffer.from(
    JSON.stringify({
      sub: staff,
      exp: expires,
      role: "authenticated",
      aud: "authenticated",
    }),
  ).toString("base64url");
  const session = {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${token}.synthetic`,
    refresh_token: "synthetic",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expires,
    user,
  };
  await page
    .context()
    .addInitScript(
      (value) =>
        localStorage.setItem("sb-127-auth-token", JSON.stringify(value)),
      session,
    );
  const prepared = new Map<
    string,
    {
      request_id: string;
      payload: Record<string, unknown> | null;
      status: string;
      receipt: unknown;
      actor: string;
      scope: string;
    }
  >();
  const state = {
    requests: [] as { request_id: string; body: string }[],
    stored: false,
    offline: mode === "offline",
    legacyCalls: 0,
    prepared,
    recoverOffline: false,
    prepareUnknown: false,
    prepareLost: false,
    ackOffline: false,
  };
  await page
    .context()
    .route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1"
        ? route.continue()
        : route.abort(),
    );
  await page.context().route(`${backend}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/auth/v1/token") return route.fulfill({ json: session });
    if (path === "/auth/v1/user") return route.fulfill({ json: user });
    if (path === "/rest/v1/profiles")
      return route.fulfill({
        json: [
          {
            id: staff,
            full_name: "Synthetic Staff",
            first_name: "Synthetic",
            last_name: "Staff",
            is_active: true,
          },
        ],
      });
    if (path === "/rest/v1/user_roles")
      return route.fulfill({ json: [{ role: "STAFF" }] });
    if (path === "/rest/v1/conversations")
      return route.fulfill({
        json: {
          id: conversation,
          client_id: client,
          status: "ACTIVE",
          is_read: true,
          priority: "NORMAL",
          tags: [],
          last_message_at: "2026-09-12T12:00:00Z",
        },
      });
    if (path === "/rest/v1/clients")
      return route.fulfill({
        json: {
          id: client,
          full_name: "Synthetic Household",
          first_name: "Synthetic",
          last_name: "Household",
          primary_email: "synthetic@example.test",
          primary_phone: "+13035550123",
          preferred_channel: "EMAIL",
        },
      });
    if (path === "/rest/v1/rpc/current_sms_consent")
      return route.fulfill({
        json: {
          client_id: client,
          opted_in: true,
          can_message: true,
          phone_number: "+13035550123",
          updated_at: null,
        },
      });
    if (path === "/rest/v1/rpc/search_clients")
      return route.fulfill({
        json: [
          {
            id: client,
            full_name: "Synthetic Household",
            first_name: "Synthetic",
            last_name: "Household",
            primary_phone: "+13035550123",
            primary_email: "synthetic@example.test",
            version: 1,
          },
        ],
      });
    if (path === "/rest/v1/rpc/ensure_active_conversation")
      return route.fulfill({ json: { id: conversation, client_id: client } });
    if (path === "/rest/v1/rpc/inbox_unread_totals")
      return route.fulfill({
        json: [{ unread_conversations: 0, unread_messages: 0 }],
      });
    if (path === "/rest/v1/rpc/list_inbox_workspace")
      return route.fulfill({ json: [] });
    if (
      path === "/functions/v1/send-email" ||
      path === "/functions/v1/send-sms"
    ) {
      state.legacyCalls++;
      return route.fulfill({ status: 500, json: { error: "Legacy bypass" } });
    }
    if (path === "/rest/v1/rpc/recover_message_request") {
      if (state.recoverOffline) return route.abort();
      const a = route.request().postDataJSON();
      const snapshot = a.p_request_id
        ? prepared.get(a.p_request_id)
        : [...prepared.values()].find(
            (r) =>
              r.actor === a.p_actor_id &&
              r.scope === a.p_scope &&
              r.status === "prepared",
          );
      return route.fulfill({
        json:
          snapshot &&
          snapshot.actor === a.p_actor_id &&
          snapshot.scope === a.p_scope
            ? snapshot
            : null,
      });
    }
    if (path === "/rest/v1/rpc/prepare_message_request") {
      const a = route.request().postDataJSON();
      if (state.prepareUnknown) return route.abort();
      if (!prepared.has(a.p_request_id))
        prepared.set(a.p_request_id, {
          request_id: a.p_request_id,
          actor: a.p_actor_id,
          scope: a.p_scope,
          status: "prepared",
          receipt: null,
          payload: {
            conversation_id: a.p_conversation_id,
            channel: a.p_channel,
            to: a.p_recipient,
            subject: a.p_subject,
            body: a.p_body,
            attachment_ids: a.p_attachment_ids,
          },
        });
      if (state.prepareLost) {
        state.recoverOffline = true;
        return route.abort();
      }
      return route.fulfill({ json: prepared.get(a.p_request_id) });
    }
    if (path === "/rest/v1/rpc/resolve_message_request") {
      if (state.ackOffline) return route.abort();
      const a = route.request().postDataJSON();
      const snapshot = prepared.get(a.p_request_id) ?? {
        request_id: a.p_request_id,
        actor: a.p_actor_id,
        scope: a.p_scope,
        status: "prepared",
        payload: null,
        receipt: null,
      };
      snapshot.status = snapshot.receipt ? "acknowledged" : "abandoned";
      prepared.set(a.p_request_id, snapshot);
      return route.fulfill({ json: snapshot });
    }
    if (path === "/functions/v1/enqueue-message") {
      const payload = route.request().postDataJSON();
      state.requests.push(payload);
      expect(prepared.get(payload.request_id)?.payload).toMatchObject({
        body: payload.body,
        to: payload.to,
      });
      if (mode === "rejected")
        return route.fulfill({
          status: 403,
          json: {
            error: "Delivery disabled in this environment",
            queue_rejected: true,
          },
        });
      if (state.offline) return route.abort();
      state.stored = true;
      prepared.get(payload.request_id)!.receipt = {
        success: true,
        queued: true,
        outbox_id: "queue",
        message_id: message,
        state: "pending",
      };
      if (mode === "lost") return route.abort();
      return route.fulfill({
        status: 202,
        json: {
          success: true,
          queued: true,
          outbox_id: "queue",
          message_id: message,
          state: "pending",
        },
      });
    }
    if (
      path === "/rest/v1/conversation_read_cursors" ||
      path === "/rest/v1/conversation_unread_flags"
    )
      return route.fulfill({ json: null });
    if (path === "/rest/v1/communication_outbox") {
      const row = {
        id: "queue",
        message_id: message,
        state: "pending",
        last_error: null,
      };
      return route.fulfill({
        json: url.searchParams.has("request_id")
          ? state.stored
            ? row
            : null
          : state.stored
            ? [row]
            : [],
      });
    }
    if (path === "/rest/v1/messages")
      return route.fulfill({
        json: state.stored
          ? [
              {
                id: message,
                conversation_id: conversation,
                type: "EMAIL",
                sender_type: "STAFF",
                content: "Synthetic queue test",
                is_internal: false,
                created_at: "2026-09-12T12:00:00Z",
              },
            ]
          : [],
      });
    return route.fulfill({ json: [] });
  });
  return state;
}
async function compose(page: Page) {
  await page.goto(`/hub/conversation/${conversation}`);
  await page.getByRole("tab", { name: "Email", exact: true }).click();
  await page
    .getByPlaceholder("Subject", { exact: true })
    .fill("Synthetic subject");
  await page.getByPlaceholder("Send EMAIL...").fill("Synthetic queue test");
}
test("lost response recovers durable queue and shows queued rather than delivered", async ({
  page,
}) => {
  const state = await fixture(page, "lost");
  await compose(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue("");
  await expect(
    page.getByRole("status").filter({ hasText: /^Queued$/ }),
  ).toBeVisible();
  expect(state.requests).toHaveLength(1);
  expect(state.legacyCalls).toBe(0);
});
test("offline retry preserves draft and request UUID; editing cannot create a new intent", async ({
  page,
}) => {
  const state = await fixture(page, "offline");
  await compose(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByText(/Queue confirmation was lost/)).toBeVisible();
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue(
    "Synthetic queue test",
  );
  await page.getByPlaceholder("Send EMAIL...").fill("Changed draft");
  await expect(
    page.getByRole("button", { name: "Send message", exact: true }),
  ).toBeDisabled();
  expect(state.requests).toHaveLength(1);
  state.offline = false;
  await page.getByRole("button", { name: "Restore saved draft" }).click();
  await page.getByRole("button", { name: "Replace with saved draft" }).click();
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue("");
  expect(state.requests).toHaveLength(2);
  expect(state.requests[0].request_id).toBe(state.requests[1].request_id);
  expect(state.legacyCalls).toBe(0);
});
test("disabled delivery leaves the draft and never claims queued", async ({
  page,
}) => {
  const state = await fixture(page, "rejected");
  await compose(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    page.getByText("Delivery disabled in this environment"),
  ).toBeVisible();
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue(
    "Synthetic queue test",
  );
  expect(state.stored).toBe(false);
  expect(state.legacyCalls).toBe(0);
});
test("consent records server version and preserves stale entry without bypassing suppression", async ({
  page,
}) => {
  await fixture(page, "rejected");
  let version = "2026-09-12T12:00:00Z";
  let conflict = true;
  let saved: Record<string, unknown> | null = null;
  await page.route(`${backend}/rest/v1/rpc/current_sms_consent`, (route) =>
    route.fulfill({
      json: {
        id: "consent",
        client_id: client,
        phone_number: "+13035550123",
        opted_in: true,
        can_message: false,
        updated_at: version,
        consent_details: "Existing synthetic record",
      },
    }),
  );
  await page.route(`${backend}/rest/v1/rpc/record_sms_consent`, (route) => {
    const args = route.request().postDataJSON();
    if (conflict) {
      conflict = false;
      version = "2026-09-12T13:00:00Z";
      return route.fulfill({
        status: 409,
        json: {
          code: "PT409",
          message: "Consent changed; reload before saving",
        },
      });
    }
    saved = args;
    return route.fulfill({
      json: { id: "consent", updated_at: "2026-09-12T14:00:00Z" },
    });
  });
  await page.goto(`/hub/client/${client}`);
  await page.getByRole("tab", { name: "Communication", exact: true }).click();
  const panel = page.getByRole("region", { name: "SMS consent" });
  await expect(panel).toContainText("SMS is blocked");
  await panel
    .getByRole("button", { name: "Record consent or withdrawal" })
    .click();
  await panel.getByLabel("Preference", { exact: true }).selectOption("yes");
  await panel
    .getByLabel("Consent evidence", { exact: true })
    .fill("Synthetic written preference, reviewed today");
  await panel.getByRole("button", { name: "Save consent record" }).click();
  await expect(panel.getByRole("alert")).toContainText(
    "Your entry is preserved",
  );
  await expect(
    panel.getByLabel("Consent evidence", { exact: true }),
  ).toHaveValue("Synthetic written preference, reviewed today");
  page.once("dialog", (dialog) => dialog.accept());
  await panel.getByRole("button", { name: "Discard and reload" }).click();
  await panel
    .getByRole("button", { name: "Record consent or withdrawal" })
    .click();
  await panel.getByLabel("Preference", { exact: true }).selectOption("yes");
  await panel
    .getByLabel("Consent evidence", { exact: true })
    .fill("Synthetic reviewed replacement evidence");
  await panel.getByRole("button", { name: "Save consent record" }).click();
  await expect(panel.getByRole("status")).toContainText("Consent record saved");
  expect(saved).toMatchObject({
    p_actor_id: staff,
    p_client_id: client,
    p_expected_updated_at: "2026-09-12T13:00:00Z",
    p_opted_in: true,
  });
  await expect(panel).toContainText("SMS is blocked");
});
test("consent panel names a STOP reply and the staff re-consent that resumed texts", async ({
  page,
}) => {
  await fixture(page, "rejected");
  let resumed = false;
  await page.route(`${backend}/rest/v1/rpc/current_sms_consent`, (route) =>
    route.fulfill({
      json: resumed
        ? {
            id: "consent", client_id: client, phone_number: "+13035550123", opted_in: true,
            can_message: true, updated_at: "2026-09-30T20:00:00Z", block_reason: null, blocked_since: null,
            consent_details: "Client re-signed SMS consent at front desk",
            last_resumed: { source: "staff_consent", keyword: null, at: "2026-09-30T20:00:00Z", by: "Synthetic Staff", after_reason: "cloudtalk_sms_stop", after_since: "2026-09-30T18:00:00Z" },
          }
        : {
            id: "consent", client_id: client, phone_number: "+13035550123", opted_in: false,
            can_message: false, updated_at: "2026-09-30T18:00:00Z", block_reason: "sms_stop",
            blocked_since: "2026-09-30T18:00:00Z", last_resumed: null,
          },
    }),
  );
  await page.route(`${backend}/rest/v1/rpc/record_sms_consent`, (route) => {
    resumed = true;
    return route.fulfill({ json: { id: "consent", updated_at: "2026-09-30T20:00:00Z" } });
  });
  await page.goto(`/hub/client/${client}`);
  await page.getByRole("tab", { name: "Communication", exact: true }).click();
  const panel = page.getByRole("region", { name: "SMS consent" });
  await expect(panel).toContainText("Client replied STOP on Sep 30, 2026. Texts resume if they reply START");
  await panel.getByRole("button", { name: "Record consent or withdrawal" }).click();
  await expect(panel).toContainText("Explicit agreement lifts a STOP reply");
  await panel.getByLabel("Preference", { exact: true }).selectOption("yes");
  await panel.getByLabel("Consent evidence", { exact: true }).fill("Client re-signed SMS consent at front desk");
  await panel.getByRole("button", { name: "Save consent record" }).click();
  await expect(panel.getByRole("status")).toContainText("Consent record saved");
  await expect(panel).toContainText("Texts resumed: re-consented by Synthetic Staff on Sep 30, 2026 (after STOP on Sep 30, 2026)");
});
for (const mobile of [false, true])
  test(`older messages preserve position and unread visibility on ${mobile ? "mobile" : "desktop"}`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await fixture(page, "rejected");
    const row = (index: number) => ({
      id: `55555555-5555-4555-8555-${String(index).padStart(12, "0")}`,
      conversation_id: conversation,
      type: "EMAIL",
      sender_type: "CLIENT",
      content: `Synthetic history ${index}`,
      is_internal: false,
      created_at: new Date(Date.UTC(2026, 8, 12, 12, 0, index)).toISOString(),
    });
    const latest = Array.from({ length: 50 }, (_, index) => row(50 - index));
    const reads: string[] = [];
    const cursors: string[] = [];
    await page.route(`${backend}/rest/v1/conversation_read_cursors*`, (route) =>
      route.fulfill({ json: null }),
    );
    await page.route(`${backend}/rest/v1/conversation_unread_flags*`, (route) =>
      route.fulfill({ json: { forced: true } }),
    );
    await page.route(
      `${backend}/rest/v1/rpc/mark_conversation_read`,
      (route) => {
        const body = route.request().postDataJSON();
        expect(body.p_actor_id).toBe(staff);
        reads.push(body.p_message_id);
        return route.fulfill({ json: null });
      },
    );
    await page.route(`${backend}/rest/v1/messages*`, (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === "HEAD")
        return route.fulfill({
          headers: { "content-range": "0-0/1" },
          body: "",
        });
      if (url.searchParams.get("limit") === "1")
        return route.fulfill({ json: [latest[0]] });
      expect(url.searchParams.get("limit")).toBe("50");
      const cursor = url.searchParams.get("or");
      if (cursor) cursors.push(cursor);
      return route.fulfill({ json: cursor ? [row(0)] : latest.slice(0, 50) });
    });
    await page.goto(`/hub/conversation/${conversation}`);
    await expect.poll(() => reads).toContain(row(50).id);
    await expect(
      page.getByRole("button", { name: "Send message", exact: true }),
    ).toBeInViewport();
    const history = page.getByRole("region", { name: "Conversation messages" });
    await history.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.getByRole("button", { name: "Load older messages" }).click();
    await expect(
      history.getByText("Synthetic history 0", { exact: true }),
    ).toBeAttached();
    expect(cursors[0]).toContain(row(1).id);
    const remaining = await history.evaluate(
      (element) =>
        element.scrollHeight - element.scrollTop - element.clientHeight,
    );
    expect(remaining).toBeGreaterThan(300);
    latest.unshift(row(51));
    // Polling observes the arrival without simulating a user reading the bottom.
    await expect(
      history.getByText("Synthetic history 51", { exact: true }),
    ).toBeAttached({ timeout: 22000 });
    expect(reads).not.toContain(row(51).id);
    await history.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect.poll(() => reads).toContain(row(51).id);
  });

test("reload restores exact prepared payload after an ambiguous prepare without auto-send", async ({
  page,
}) => {
  const state = await fixture(page, "offline");
  await compose(page);
  state.prepareLost = true;
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Saved message recovery" }),
  ).toContainText("Message preparation is not confirmed");
  expect(state.requests).toHaveLength(0);
  const id = [...state.prepared.keys()][0];
  const values = await page.evaluate(() =>
    Object.entries(sessionStorage).filter(([key]) =>
      key.startsWith("lrv-message-request:"),
    ),
  );
  expect(values).toEqual([
    [`lrv-message-request:${staff}:conversation:${conversation}`, id],
  ]);
  state.prepareLost = false;
  state.recoverOffline = false;
  state.offline = false;
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Saved message recovery" }),
  ).toContainText("A saved message needs review");
  expect(state.requests).toHaveLength(0);
  await page.getByRole("button", { name: "Restore saved draft" }).click();
  await expect(page.getByPlaceholder("Subject", { exact: true })).toHaveValue(
    "Synthetic subject",
  );
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue(
    "Synthetic queue test",
  );
  await expect(
    page.getByText(
      "Saved recipient: synthetic@example.test. Retry keeps this exact recipient.",
    ),
  ).toBeVisible();
  expect(state.requests).toHaveLength(0);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue("");
  expect(state.requests[0].request_id).toBe(id);
});

test("unknown prepare survives reload until explicit tombstone while keeping a new typed draft", async ({
  page,
}) => {
  const state = await fixture(page, "offline");
  await compose(page);
  state.prepareUnknown = true;
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Saved message recovery" }),
  ).toContainText("Message preparation is not confirmed");
  const id = await page.evaluate(
    (key) => sessionStorage.getItem(key),
    `lrv-message-request:${staff}:conversation:${conversation}`,
  );
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Discard saved request" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Email", exact: true }).click();
  await page.getByPlaceholder("Subject", { exact: true }).fill("New subject");
  await page.getByPlaceholder("Send EMAIL...").fill("New unrelated draft");
  await expect(
    page.getByRole("button", { name: "Send message", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Discard saved request" }).click();
  await page.getByRole("button", { name: "Confirm discard" }).click();
  await expect(
    page.getByRole("region", { name: "Saved message recovery" }),
  ).toHaveCount(0);
  expect(state.prepared.get(id!)?.status).toBe("abandoned");
  expect(state.requests).toHaveLength(0);
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue(
    "New unrelated draft",
  );
  await expect(page.getByPlaceholder("Subject", { exact: true })).toHaveValue(
    "New subject",
  );
});

test("reload acknowledges an already queued receipt without clearing a different draft", async ({
  page,
}) => {
  const state = await fixture(page, "lost");
  await compose(page);
  state.ackOffline = true;
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Saved message recovery" }),
  ).toContainText("already queued");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Acknowledge queued message" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Email", exact: true }).click();
  await page
    .getByPlaceholder("Subject", { exact: true })
    .fill("Different subject");
  await page.getByPlaceholder("Send EMAIL...").fill("Different draft");
  state.ackOffline = false;
  await page
    .getByRole("button", { name: "Acknowledge queued message" })
    .click();
  await expect(
    page.getByRole("region", { name: "Saved message recovery" }),
  ).toHaveCount(0);
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue(
    "Different draft",
  );
  expect(state.requests).toHaveLength(1);
});

test("navigation changes scope without exposing or discarding the previous prepared draft", async ({
  page,
}) => {
  const state = await fixture(page, "offline");
  await compose(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Restore saved draft" }),
  ).toBeVisible();
  await page.goto("/hub/conversation/66666666-6666-4666-8666-666666666666");
  await expect(
    page.getByRole("region", { name: "Saved message recovery" }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Email", exact: true }).click();
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue("");
  await page.goto(`/hub/conversation/${conversation}`);
  await expect(
    page.getByRole("button", { name: "Restore saved draft" }),
  ).toBeVisible();
  expect([...state.prepared.values()][0].status).toBe("prepared");
  expect(state.requests).toHaveLength(1);
});

test("a second tab recovers the same server claim without automatically sending", async ({
  page,
  context,
}) => {
  const state = await fixture(page, "offline");
  await compose(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Restore saved draft" }),
  ).toBeVisible();
  const second = await context.newPage();
  await second.goto(`/hub/conversation/${conversation}`);
  await expect(
    second.getByRole("button", { name: "Restore saved draft" }),
  ).toBeVisible();
  await second.getByRole("button", { name: "Restore saved draft" }).click();
  await expect(second.getByPlaceholder("Send EMAIL...")).toHaveValue(
    "Synthetic queue test",
  );
  expect(state.requests).toHaveLength(1);
  const id = await second.evaluate(
    (key) => sessionStorage.getItem(key),
    `lrv-message-request:${staff}:conversation:${conversation}`,
  );
  expect(id).toBe(state.requests[0].request_id);
  await second.close();
});

test("account switch hides the previous actors draft and saved request immediately", async ({
  page,
}) => {
  const state = await fixture(page, "offline");
  await compose(page);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Restore saved draft" }),
  ).toBeVisible();
  const other = "77777777-7777-4777-8777-777777777777";
  const user = {
    id: other,
    aud: "authenticated",
    role: "authenticated",
    email: "other@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-01-01T00:00:00Z",
  };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const token = Buffer.from(
    JSON.stringify({
      sub: other,
      exp: expires,
      role: "authenticated",
      aud: "authenticated",
    }),
  ).toString("base64url");
  const session = {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${token}.synthetic`,
    refresh_token: "other",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expires,
    user,
  };
  await page.route(`${backend}/auth/v1/user`, (route) =>
    route.fulfill({ json: user }),
  );
  await page.route(`${backend}/rest/v1/profiles*`, (route) =>
    route.fulfill({
      json: [
        {
          id: other,
          full_name: "Other Staff",
          first_name: "Other",
          last_name: "Staff",
          is_active: true,
        },
      ],
    }),
  );
  await page.evaluate((value) => {
    localStorage.setItem("sb-127-auth-token", JSON.stringify(value));
    const channel = new BroadcastChannel("sb-127-auth-token");
    channel.postMessage({ event: "SIGNED_IN", session: value });
    setTimeout(() => channel.close(), 100);
  }, session);
  await expect(
    page.getByRole("region", { name: "Saved message recovery" }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Email", exact: true }).click();
  await expect(page.getByPlaceholder("Send EMAIL...")).toHaveValue("");
  await expect(page.getByPlaceholder("Subject", { exact: true })).toHaveValue(
    "",
  );
  expect([...state.prepared.values()][0].actor).toBe(staff);
  expect(state.requests).toHaveLength(1);
});

test("new-message sheet reopens its saved household draft with exact recipient", async ({
  page,
}) => {
  const state = await fixture(page, "offline");
  await page.goto("/hub/chats");
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByLabel("Household", { exact: true }).fill("Synthetic");
  await page
    .getByRole("button", { name: "Synthetic Household · +13035550123" })
    .click();
  await page
    .getByLabel("Message", { exact: true })
    .fill("Synthetic sheet draft");
  // The household prefers email, so the text is a deliberate choice.
  await page.getByRole("button", { name: "Text +13035550123" }).click();
  await page.getByRole("button", { name: "Send text", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Restore saved draft" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "New", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Restore saved draft" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Restore saved draft" }).click();
  await expect(page.getByLabel("Household", { exact: true })).toHaveValue(
    "Synthetic Household",
  );
  await expect(page.getByLabel("Recipient (SMS)", { exact: true })).toHaveValue(
    "+13035550123",
  );
  await expect(page.getByLabel("Message", { exact: true })).toHaveValue(
    "Synthetic sheet draft",
  );
  expect(state.requests).toHaveLength(1);
});

test("client dialog reload restores saved email subject and body instead of new defaults", async ({
  page,
}) => {
  const state = await fixture(page, "offline");
  const pet = "77777777-7777-4777-8777-777777777777";
  await page.route(`${backend}/rest/v1/rpc/list_native_refills`, (route) =>
    route.fulfill({
      json: {
        version: 1,
        refills: [{
          version: 1,
          refill: {
            id: "88888888-8888-4888-8888-888888888888",
            pet_id: pet,
            client_id: client,
            version: 1,
            state: "open",
            medication_requested: "Synthetic refill",
            requester_note: null,
            channel: "email",
            assigned_to: null,
            authorization_id: null,
            authorization_hash: null,
            created_by: staff,
            created_at: "2026-09-16T12:00:00Z",
            updated_by: staff,
            updated_at: "2026-09-16T12:00:00Z",
          },
          head_id: "99999999-9999-4999-8999-999999999999",
          current_household_id: client,
          household_matches: true,
          authorization_status: null,
          authorization_usage: null,
          operational_only: true,
        }],
        has_more: false,
        next_cursor: null,
      },
    }),
  );
  await page.goto("/hub/tools/refills");
  await page.getByRole("button", { name: "Compose neutral client update" }).click();
  const dialog = page.getByRole("dialog", { name: "Send to client" });
  await dialog.getByRole("button", { name: "Email", exact: true }).click();
  await dialog
    .getByPlaceholder("Subject", { exact: true })
    .fill("Exact saved client subject");
  await dialog
    .getByPlaceholder("Type message…")
    .fill("Exact saved client body");
  await dialog.getByRole("button", { name: "Send email", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Restore saved draft" }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Compose neutral client update" }).click();
  await dialog.getByRole("button", { name: "Restore saved draft" }).click();
  await page.getByRole("button", { name: "Replace with saved draft" }).click();
  await expect(dialog.getByPlaceholder("Subject", { exact: true })).toHaveValue(
    "Exact saved client subject",
  );
  await expect(dialog.getByPlaceholder("Type message…")).toHaveValue(
    "Exact saved client body",
  );
  expect(state.requests).toHaveLength(1);
});

for (const mobile of [false, true]) {
  test(`attachment email requires file review before queueing (${mobile ? 'mobile' : 'desktop'})`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const state = await fixture(page, 'lost');
    const bytes = Buffer.from('%PDF-synthetic');
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256').update(bytes).digest('hex');
    let reservation: Record<string, unknown> = {};
    let queued = 0;
    await page.route(`${backend}/rest/v1/rpc/prepare_conversation_attachment`, async route => {
      const a = route.request().postDataJSON();
      reservation = { id: a.p_id, actor_id: staff, conversation_id: conversation, file_name: a.p_file_name,
        mime_type: a.p_mime_type, byte_length: a.p_byte_length, storage_path: `${staff}/${conversation}/${a.p_id}/original`, status: 'uploading', sha256: null };
      await route.fulfill({ json: reservation });
    });
    await page.route(`${backend}/storage/v1/object/conversation-attachment-uploads/**`, route => route.fulfill({ json: { Key: reservation.storage_path } }));
    await page.route(`${backend}/functions/v1/verify-conversation-attachment`, route => route.fulfill({ json: { ...reservation, status: 'ready', sha256: hash } }));
    await page.route(`${backend}/rest/v1/rpc/prepare_conversation_email`, async route => {
      const a = route.request().postDataJSON();
      const snapshot = { request_id: a.p_request_id, actor: staff, scope: a.p_scope, status: 'prepared', receipt: null,
        payload: { conversation_id: conversation, channel: 'EMAIL', to: a.p_recipient, subject: a.p_subject, body: a.p_body, attachment_ids: a.p_attachment_ids } };
      state.prepared.set(a.p_request_id, snapshot); await route.fulfill({ json: snapshot });
    });
    await page.route(`${backend}/functions/v1/capture-conversation-email`, async route => {
      const snapshot = state.prepared.get(route.request().postDataJSON().id)!;
      await route.fulfill({ json: { ...snapshot, captured: true, payload_hash: 'a'.repeat(64), attachment_manifest: [{ upload_id: reservation.id,
        file_name: 'report.pdf', mime_type: 'application/pdf', byte_length: bytes.length, sha256: hash }] } });
    });
    await page.route(`${backend}/rest/v1/rpc/read_conversation_email_attachment`, async route => {
      const a = route.request().postDataJSON();
      await route.fulfill({ json: { request_id: a.p_request_id, upload_id: a.p_upload_id, payload_hash: a.p_payload_hash,
        attachment: { filename: 'report.pdf', content_type: 'application/pdf', content: bytes.toString('base64') } } });
    });
    await page.route(`${backend}/rest/v1/rpc/enqueue_conversation_email`, async route => {
      const a = route.request().postDataJSON(); expect(a.p_attest).toBe(true); expect(a.p_reviewed_payload_hash).toBe('a'.repeat(64)); queued++;
      state.prepared.get(a.p_request_id)!.receipt = { success: true, queued: true, outbox_id: conversation, message_id: message, state: 'pending' };
      await route.fulfill({ json: { id: conversation } });
    });
    await page.goto(`/hub/conversation/${conversation}`);
    await page.getByPlaceholder('Subject', { exact: true }).fill('Reviewed attachment');
    await page.getByPlaceholder('Send EMAIL...').fill('Please review this file.');
    await page.getByLabel('Choose email attachments').setInputFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: bytes });
    await expect(page.getByRole('list', { name: 'Selected attachments' })).toContainText('report.pdf');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Review email and attachments' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Queue email' })).toBeDisabled(); expect(queued).toBe(0);
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download report.pdf for review' }).click();
    expect((await download).suggestedFilename()).toBe('report.pdf');
    await dialog.getByLabel('I reviewed the recipient, message, and attached files.').check();
    await dialog.getByRole('button', { name: 'Queue email' }).click();
    await expect.poll(() => queued).toBe(1);
    await expect(dialog).not.toBeVisible();
    await expect(page.getByPlaceholder('Send EMAIL...')).toHaveValue('');
    expect(state.legacyCalls).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('queued attachment appears in conversation history and downloads captured bytes', async ({ page }) => {
  await fixture(page, 'lost');
  const bytes = Buffer.from('%PDF-history');
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(bytes).digest('hex');
  await page.route(`${backend}/rest/v1/messages*`, route => route.fulfill({ json: [{ id: message,
    conversation_id: conversation, type: 'EMAIL', sender_type: 'STAFF', sender_id: staff,
    content: 'Your reviewed file', is_internal: false, created_at: '2026-09-16T12:00:00Z',
    audio_url: null, transcription: null, ivr_path: null }] }));
  await page.route(`${backend}/rest/v1/rpc/list_conversation_message_attachments`, route => route.fulfill({ json: [{ message_id: message,
    request_id: conversation, payload_hash: 'a'.repeat(64), files: [{ upload_id: client, file_name: 'history.pdf', mime_type: 'application/pdf', byte_length: bytes.length, sha256: hash }] }] }));
  await page.route(`${backend}/rest/v1/rpc/read_conversation_message_attachment`, async route => {
    expect(route.request().postDataJSON()).toEqual({ p_message_id: message, p_upload_id: client, p_payload_hash: 'a'.repeat(64) });
    await route.fulfill({ json: { message_id: message, request_id: conversation, upload_id: client, payload_hash: 'a'.repeat(64),
      attachment: { filename: 'history.pdf', content_type: 'application/pdf', content: bytes.toString('base64') } } });
  });
  await page.goto(`/hub/conversation/${conversation}`);
  const files = page.getByRole('list', { name: 'Message attachments' });
  await expect(files).toContainText('history.pdf');
  const download = page.waitForEvent('download');
  await files.getByRole('button', { name: /history.pdf/ }).click();
  expect((await download).suggestedFilename()).toBe('history.pdf');
});

for (const mobile of [false, true]) {
  test(`incoming image retrieval preserves binary download (${mobile ? 'mobile' : 'desktop'})`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await fixture(page, 'lost');
    const bytes = Buffer.from('89504e470d0a1a0a00ff80fe010203', 'hex');
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256').update(bytes).digest('hex');
    let ready = false;
    await page.route(`${backend}/rest/v1/messages*`, route => route.fulfill({ json: [{ id: message,
      conversation_id: conversation, type: 'EMAIL', sender_type: 'CLIENT', sender_id: null,
      content: 'Here is the photo', is_internal: false, created_at: '2026-09-16T12:00:00Z',
      audio_url: null, transcription: null, ivr_path: null }] }));
    await page.route(`${backend}/rest/v1/rpc/list_inbound_message_attachments`, route => route.fulfill({ json: [{
      inbound_id: conversation, inbound_version: 1, message_id: message, attachment_id: client,
      filename: 'pet.png', byte_length: bytes.length, mime_type: 'image/png',
      status: ready ? 'ready' : 'pending', capture_id: ready ? staff : null, sha256: ready ? hash : null,
    }] }));
    await page.route(`${backend}/functions/v1/capture-inbound-attachment`, async route => {
      expect(route.request().postDataJSON()).toEqual({ inbound_id: conversation, attachment_id: client, version: 1 });
      ready = true; await route.fulfill({ json: { status: 'ready' } });
    });
    await page.route(`${backend}/functions/v1/read-inbound-attachment`, async route => {
      expect(route.request().postDataJSON()).toEqual({ capture_id: staff, message_id: message });
      await route.fulfill({ contentType: 'image/png', body: bytes });
    });
    await page.goto(`/hub/conversation/${conversation}`);
    await expect(page.getByText('Here is the photo', { exact: true })).toBeVisible({ timeout: 15000 });
    const files = page.getByRole('list', { name: 'Incoming attachments' });
    await expect(files).toContainText('Not yet retrieved');
    await expect(files.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);
    await files.getByRole('button', { name: 'Retrieve file', exact: true }).click();
    await expect(files).toContainText('Verified file');
    const downloadEvent = page.waitForEvent('download');
    await files.getByRole('button', { name: 'Download', exact: true }).click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe('pet.png');
    const path = await download.path(); expect(path).toBeTruthy();
    const { readFile } = await import('node:fs/promises');
    expect(await readFile(path!)).toEqual(bytes);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

for (const scenario of ['capture-unavailable', 'changed-bytes']) {
  test(`incoming file failure stays actionable without downloading (${scenario})`, async ({ page }) => {
    await fixture(page, 'lost');
    const bytes = Buffer.from('%PDF-original');
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const ready = scenario === 'changed-bytes';
    let lists = 0, downloads = 0;
    page.on('download', () => downloads++);
    await page.route(`${backend}/rest/v1/messages*`, route => route.fulfill({ json: [{ id: message,
      conversation_id: conversation, type: 'EMAIL', sender_type: 'CLIENT', sender_id: null,
      content: 'Incoming failure fixture', is_internal: false, created_at: '2026-09-16T12:00:00Z',
      audio_url: null, transcription: null, ivr_path: null }] }));
    await page.route(`${backend}/rest/v1/rpc/list_inbound_message_attachments`, async route => {
      lists++;
      await route.fulfill({ json: [{ inbound_id: conversation, inbound_version: 1, message_id: message,
        attachment_id: client, filename: 'original.pdf', byte_length: bytes.length, mime_type: 'application/pdf',
        status: ready ? 'ready' : 'pending', capture_id: ready ? staff : null, sha256: ready ? hash : null }] });
    });
    await page.route(`${backend}/functions/v1/capture-inbound-attachment`, route => route.fulfill({ status: 503, json: { error: 'Unavailable' } }));
    await page.route(`${backend}/functions/v1/read-inbound-attachment`, route => route.fulfill({ contentType: 'application/pdf', body: Buffer.from('%PDF-modified') }));
    await page.goto(`/hub/conversation/${conversation}`);
    await expect(page.getByText('Incoming failure fixture', { exact: true })).toBeVisible({ timeout: 15000 });
    const files = page.getByRole('list', { name: 'Incoming attachments' });
    await files.getByRole('button', { name: ready ? 'Download' : 'Retrieve file', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText(ready ? 'download is unconfirmed' : 'retrieval is unconfirmed');
    expect(downloads).toBe(0);
    if (!ready) await expect(files.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);
    const refresh = page.getByRole('button', { name: 'Refresh file status', exact: true });
    await expect(refresh).toBeEnabled();
    const previousLists = lists;
    await refresh.click();
    await expect.poll(() => lists).toBeGreaterThan(previousLists);
    expect(downloads).toBe(0);
  });
}

test("CloudTalk texts and calls render in the household thread without widening media access", async ({ page }) => {
  await fixture(page, "rejected");
  const entry = (index: number, fields: Record<string, unknown>) => ({
    id: `77777777-7777-4777-8777-${String(index).padStart(12, "0")}`,
    conversation_id: conversation,
    is_internal: false,
    audio_url: null,
    transcription: null,
    provider: "cloudtalk",
    ...fields,
  });
  const rows = [
    entry(4, { type: "CALL_OUTBOUND", sender_type: "STAFF", content: "Outgoing call · 2m 05s", provider_message_id: "call:call-answered", created_at: "2026-09-27T17:00:00Z" }),
    entry(3, { type: "CALL_INBOUND", sender_type: "CLIENT", content: "Missed incoming call", provider_message_id: "call:call-missed", created_at: "2026-09-27T16:00:00Z" }),
    entry(2, { type: "SMS", sender_type: "STAFF", content: "Yes, see you Tuesday.", provider_message_id: "message:ct-2", created_at: "2026-09-27T15:05:00Z" }),
    entry(1, { type: "SMS", sender_type: "CLIENT", content: "Is Luna due for her visit?", provider_message_id: "message:ct-1", created_at: "2026-09-27T15:00:00Z" }),
  ];
  const outboxLookups: string[] = [];
  await page.route(`${backend}/rest/v1/communication_outbox*`, (route) => {
    outboxLookups.push(route.request().url());
    return route.fulfill({ json: [] });
  });
  await page.route(`${backend}/rest/v1/messages*`, (route) =>
    route.request().method() === "HEAD"
      ? route.fulfill({ headers: { "content-range": "0-0/4" }, body: "" })
      : route.fulfill({ json: rows }),
  );
  const call = (fields: Record<string, unknown>) => ({
    call_id: "101", external_number: "+13035550123", internal_number: "+17207646677", started_at: "2026-09-27T16:00:00Z",
    ended_at: "2026-09-27T16:01:00Z", is_voicemail: false, recording_ready: false, transcript_ready: false, ai_summary: null,
    ai_language: null, trusted_number: true, last_event_at: "2026-09-27T16:01:00Z", ...fields,
  });
  await page.route(`${backend}/rest/v1/cloudtalk_calls*`, (route) =>
    route.fulfill({
      json: [
        call({ call_uuid: "call-missed", direction: "incoming", duration_seconds: 44, talking_seconds: 0 }),
        call({ call_uuid: "call-answered", direction: "outgoing", duration_seconds: 130, talking_seconds: 125, recording_ready: true, ai_summary: "Confirmed Tuesday visit." }),
      ],
    }),
  );
  await page.goto(`/hub/conversation/${conversation}`);
  const history = page.getByRole("region", { name: "Conversation messages" });
  await expect(history.getByText("Client · SMS · Text via CloudTalk")).toBeVisible();
  await expect(history.getByText("Staff · SMS · Sent from CloudTalk Phone")).toBeVisible();
  await expect(history.getByText("Sent from CloudTalk Phone. CloudTalk reports carrier submission only, not handset delivery.")).toBeVisible();
  await expect(history.getByText("Missed incoming call", { exact: true })).toBeVisible();
  await expect(history.getByText("Incoming", { exact: true })).toBeVisible();
  await expect(history.getByText("Outgoing · Duration 2m 05s · Recording available")).toBeVisible();
  await expect(history.getByText("AI summary: Confirmed Tuesday visit.")).toBeVisible();
  await expect(history.getByText("Recordings and transcripts open for administrators only.")).toBeVisible();
  // Staff (non-admin) sessions never get a playback control; the Edge Function also refuses them.
  await expect(history.getByRole("button", { name: "Play recording" })).toHaveCount(0);
  await expect(history.getByText("No tracked delivery receipt")).toHaveCount(0);
  expect(outboxLookups.filter((url) => url.includes("77777777"))).toEqual([]);
});
