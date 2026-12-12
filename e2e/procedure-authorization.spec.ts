import { expect, test, type Page } from "@playwright/test";

const id = "aaff0000-1234-4321-a000-000000000001";
const token = "pa1.synthetic." + Buffer.alloc(32, 1).toString("base64url");
const endpoint = "http://127.0.0.1:54321/functions/v1/procedure-authorization";
const link = `/authorize/${id}#${token}`;
const owner = "Synthetic Owner";
const identity = { name: owner, relationship: "owner", code: "00112233" };
const scopeHash = "a".repeat(64);
const receipt = {
  id, recipient_name: owner, relationship: identity.relationship, scope_hash: scopeHash,
  issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3600000).toISOString(),
  scope: {
    appointment_id: "aaff0000-1234-4321-a000-000000000002", pet_id: "aaff0000-1234-4321-a000-000000000003",
    procedure_id: "aaff0000-1234-4321-a000-000000000004", patient_name: "Synthetic Patient",
    species: "Dog", visit_type: "teleconsult", scheduled_at: new Date().toISOString(), procedure_name: "Synthetic exam",
    procedure_version: 1, revision: 2, estimate: null,
    terms: { consent: "Synthetic consent v2", waiver: "Synthetic waiver v2", liability: "Synthetic liability v2" },
  },
};

async function mock(page: Page, loseWithdrawalResponse = false) {
  const actions: string[] = [];
  const requests: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/functions/v1/") || request.url().includes("/auth/v1/")) requests.push(request.url());
  });
  await page.route(endpoint, async route => {
    const request = route.request();
    const headers = request.headers();
    expect(request.method()).toBe("POST");
    expect(headers["x-procedure-capability"]).toBe(token);
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    const body = request.postDataJSON();
    actions.push(body.action);
    expect(body.request_id).toBe(id);
    if (body.action === "wrong_recipient") {
      expect(body).toEqual({ request_id: id, action: "wrong_recipient" });
      return route.fulfill({ json: { closed: true } });
    }
    if (body.code !== identity.code) return route.fulfill({ status: 404, json: { error: "Unavailable" } });
    expect(body).toMatchObject(identity);
    if (body.action === "open") return route.fulfill({ json: {
      ...receipt, status: "pending", decision: null, can_withdraw: false,
    } });
    expect(body).toMatchObject({ attested: true, signature: owner, scope_hash: scopeHash });
    if (body.action === "withdraw" && loseWithdrawalResponse) return route.abort("connectionreset");
    const choices = body.action === "withdraw" ? { consent: true, waiver: true, liability: true } : body.choices;
    const approved = Object.values(choices).every(Boolean);
    const status = body.action === "withdraw" ? "withdrawn" : approved ? "approved" : "declined";
    return route.fulfill({ json: {
      ...receipt, status, can_withdraw: status === "approved",
      ...(status === "withdrawn" && { withdrawn_at: new Date().toISOString() }),
      decision: { request_id: id, signer_name: owner, relationship: "owner", choices,
        approved, signed_at: new Date().toISOString(), scope_hash: scopeHash, attestation_version: 1 },
    } });
  });
  return { actions, requests };
}

async function verify(page: Page, code = identity.code) {
  await page.getByLabel("Your full name").fill(identity.name);
  await page.getByLabel("Your role").selectOption("owner");
  await page.getByLabel("Eight-digit verification code").fill(code);
  await page.getByRole("button", { name: "Review form" }).click();
}

test("isolated procedure form verifies the signer, records each choice and supports withdrawal", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 790 });
  const { actions, requests } = await mock(page);
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Verify your identity" })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  expect(requests).toEqual([]);
  await verify(page, "00000000");
  await expect(page.getByRole("alert")).toContainText("couldn’t verify");
  await expect(page.getByText("Synthetic consent v2")).toHaveCount(0);
  await verify(page);
  await expect(page.getByText("Teleconsult", { exact: false })).toBeVisible();
  await expect(page.getByText("Synthetic consent v2")).toBeVisible();
  await expect(page.getByText("Synthetic waiver v2")).toBeVisible();
  await expect(page.getByText("Synthetic liability v2")).toBeVisible();
  expect(await page.locator("input[type=radio]:checked").count()).toBe(0);
  await page.getByLabel("Type your full name to sign").fill(owner);
  await page.getByLabel("I have authority").check();
  await expect(page.getByRole("button", { name: "Sign and submit" })).toBeDisabled();
  for (const option of await page.getByRole("radio", { name: "I agree" }).all()) await option.check();
  await page.getByRole("button", { name: "Sign and submit" }).click();
  await expect(page.getByText("Signed decision", { exact: false })).toContainText("Agreed to every section");
  // Chromium removes the temporary print frame synchronously after printing.
  // Observe the actual document at beforeprint, before its privacy cleanup.
  const capture = await page.evaluateHandle(() => {
    const result = { text: "" };
    const original = document.body.appendChild;
    document.body.appendChild = function <T extends Node>(node: T): T {
      const added = original.call(document.body, node);
      if (node instanceof HTMLIFrameElement && node.title === "Printable procedure record") {
        document.body.appendChild = original;
        node.contentWindow?.addEventListener("beforeprint", () => {
          result.text = node.contentDocument?.body.textContent ?? "";
        });
      }
      return added;
    };
    return result;
  });
  await page.getByRole("button", { name: "Print or save receipt" }).click();
  const printable = await capture.evaluate(result => result.text);
  expect(printable).toContain("Synthetic waiver v2");
  expect(printable).toContain("Teleconsult");
  expect(printable).toContain("Signed by Synthetic Owner");
  expect(printable).not.toContain(identity.code);
  expect(printable).not.toContain(token);
  await capture.dispose();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Withdraw approval" }).click();
  await expect(page.getByRole("button", { name: "Confirm withdrawal" })).toBeDisabled();
  await page.getByLabel("Type your full name to sign").fill(owner);
  await page.getByLabel("I confirm I am the signer").check();
  await page.getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(page.getByText("You withdrew your approval.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Close private session" }).click();
  await expect(page.getByText("Synthetic consent v2")).toHaveCount(0);
  expect(actions).toEqual(["open", "open", "decide", "withdraw"]);
  expect(requests.every(url => url === endpoint)).toBe(true);
  const stored = await page.evaluate(() => JSON.stringify([window.localStorage, window.sessionStorage, history.state]));
  for (const privateValue of [token, identity.code, owner, "Synthetic Patient"]) expect(stored).not.toContain(privateValue);
});

test("a lost withdrawal response closes private access and directs the signer to confirm with the practice", async ({ page }) => {
  const { actions } = await mock(page, true);
  await page.goto(link);
  await verify(page);
  await expect(page.getByRole("radio", { name: "I agree" })).toHaveCount(3);
  for (const option of await page.getByRole("radio", { name: "I agree" }).all()) await option.check();
  await page.getByLabel("Type your full name to sign").fill(owner);
  await page.getByLabel("I have authority").check();
  await page.getByRole("button", { name: "Sign and submit" }).click();
  await page.getByRole("button", { name: "Withdraw approval" }).click();
  await page.getByLabel("Type your full name to sign").fill(owner);
  await page.getByLabel("I confirm I am the signer").check();
  await page.getByRole("button", { name: "Confirm withdrawal" }).click();
  await expect(page.getByRole("heading", { name: "Private visit form" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("couldn’t confirm your withdrawal");
  await expect(page.getByRole("status")).toContainText("Contact the practice");
  await expect(page.getByText("Synthetic consent v2")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /withdrawal|review form/i })).toHaveCount(0);
  expect(actions).toEqual(["open", "decide", "withdraw"]);
});

test("one declined section keeps the whole procedure unauthorized", async ({ page }) => {
  await mock(page);
  await page.goto(link);
  await verify(page);
  await page.getByRole("group", { name: "Procedure consent" }).getByLabel("I agree").check();
  await page.getByRole("group", { name: "Waiver" }).getByLabel("I decline").check();
  await page.getByRole("group", { name: "Liability acknowledgment" }).getByLabel("I agree").check();
  await page.getByLabel("Type your full name to sign").fill(owner);
  await page.getByLabel("I have authority").check();
  await page.getByRole("button", { name: "Sign and decline" }).click();
  await expect(page.getByText("Declined one or more sections", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Withdraw approval" })).toHaveCount(0);
});

test("misdirected or malformed links reveal no clinical details", async ({ page }) => {
  const { actions } = await mock(page);
  await page.goto(link);
  await page.getByRole("button", { name: "This message was meant for someone else" }).click();
  await page.getByRole("button", { name: "Report wrong recipient" }).click();
  await expect(page.getByText("Thank you for letting us know.", { exact: false })).toBeVisible();
  await page.goto(`/authorize/${id}?token=bad#${token}`);
  await expect(page.getByText("Reopen your original private link", { exact: false })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  expect(new URL(page.url()).search).toBe("");
  expect(actions).toEqual(["wrong_recipient"]);
});
