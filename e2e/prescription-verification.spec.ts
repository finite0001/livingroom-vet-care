import { expect, test, type Page, type Route } from "@playwright/test";
import type { Verification } from "../supabase/functions/prescription-verification/contract";

const seal = "rx1." + "b7".repeat(24);
const link = "/rx#" + seal;
const code = "0123456789";
const endpoint = "http://127.0.0.1:54321/functions/v1/prescription-verification";
const record: Verification = {
  version: 1, reference: "0caa6c27", seal_reference: "27c450f1", prior_checks: 2, checked_at: "2026-12-12T01:35:51.455997Z",
  issued_at: "2026-12-11T19:58:30Z", signed_at: "2026-12-11T19:42:00Z",
  starts_on: "2026-12-11", expires_on: "2027-01-11", patient_name: "Biscuit", species: "Dog",
  owner_name: "Test Family", prescriber_name: "Dr. Sample", license_number: "TEST-000", license_state: "CO",
  practice_name: "Sample Vet", practice_phone: "(720) 555-0100", medication: "Sample compound", strength: "Sample strength",
  form: "Liquid", route: "Example route", directions: "First line of test directions.\nSecond line as signed.",
  quantity_per_fill: "1.500", unit: "units", refills_authorized: 0,
};

async function mock(page: Page, respond: (route: Route) => Promise<void> = route => route.fulfill({ json: record })) {
  const posts: string[] = [];
  const unexpected: string[] = [];
  const log: string[] = [];
  page.on("console", message => log.push(message.text()));
  page.on("pageerror", error => log.push(error.message));
  await page.route("**/*", async route => {
    const request = route.request();
    const url = request.url();
    const headers = await request.allHeaders();
    expect(url).not.toContain(seal);
    expect(url).not.toContain(code);
    expect(headers.referer ?? "").not.toContain(seal);
    if (url === endpoint) {
      posts.push(url);
      expect(request.method()).toBe("POST");
      expect(request.postDataJSON()).toEqual({ action: "verify", code });
      expect(headers["x-prescription-seal"]).toBe(seal);
      expect(headers.apikey).toBe("foundation-browser-tests-placeholder");
      expect(headers.authorization).toBeUndefined();
      expect(headers.cookie).toBeUndefined();
      expect(headers.referer).toBeUndefined();
      return respond(route);
    }
    if (new URL(url).hostname !== "127.0.0.1" || new URL(url).port === "54321" ||
        /\/App\.tsx|\/auth\/v1|\/rest\/v1|\/functions\/v1|analytics|turnstile|tracking/i.test(url)) {
      unexpected.push(url);
      return route.abort();
    }
    return route.continue();
  });
  return { posts, unexpected, log };
}

async function submit(page: Page) {
  await page.goto(link);
  await page.getByLabel("Verification code").fill("01234  56789");
  await page.getByRole("button", { name: "Check prescription" }).click();
}

test("a scan stays private until submitted, then shows the original details and previous checks", async ({ page }, info) => {
  const { posts, unexpected, log } = await mock(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Verify a prescription" })).toBeVisible();
  await expect(page).toHaveURL("/rx");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow, noarchive");
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(page.locator('link[rel="canonical"], nav')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("rx-entry-390.png") });
  const field = page.getByLabel("Verification code");
  await expect(field).toHaveAttribute("inputmode", "numeric");
  const check = page.getByRole("button", { name: "Check prescription" });
  for (const invalid of ["", "012345678", "01234A56789", "01234567890"]) {
    await field.fill(invalid);
    await expect(check).toBeDisabled();
  }
  await field.fill("");
  await field.pressSequentially(code);
  await expect(field).toHaveValue("01234 56789");
  expect(posts).toEqual([]);
  await check.click();
  await expect(page.getByRole("alert")).toContainText("2 previous checks");
  // WebKit uses “at” where Chromium and Firefox use a comma.
  await expect(page.getByRole("status")).toHaveText(/^Active when checked on Dec 11, 2026(?:,| at) 6:35:51\sPM MST$/);
  await expect(page.getByText(/cannot confirm a fill or authorize dispensing/)).toBeVisible();
  await expect(page.getByText(/original handwritten signature/)).toBeVisible();
  await expect(page.getByText("Order reference (first 8 characters)")).toBeVisible();
  await expect(page.getByText("27C450F1")).toBeVisible();
  for (const value of [record.patient_name, record.species, record.owner_name, record.medication,
    record.strength, record.form, record.route, record.directions, "1.500 units", "CO TEST-000",
    record.prescriber_name, record.practice_name, record.practice_phone, record.reference, record.starts_on, record.expires_on]) {
    await expect(page.getByRole("article")).toContainText(value);
  }
  for (const date of [record.checked_at, record.signed_at, record.issued_at]) {
    await expect(page.locator(`time[datetime="${date}"]`)).toBeVisible();
  }
  const browser = await page.evaluate(() => JSON.stringify({
    localStorage, sessionStorage, state: history.state, cookies: document.cookie, url: location.href,
  }));
  for (const value of [seal, code, "01234 56789", record.patient_name, record.owner_name]) {
    expect(browser).not.toContain(value);
    expect(log.join(" ")).not.toContain(value);
  }
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (width === 390 || width === 1280) await page.screenshot({ path: info.outputPath(`rx-checked-${width}.png`), fullPage: true });
  }
  await page.getByRole("button", { name: "Close record" }).click();
  await expect(page.getByRole("heading", { name: "Private session closed" })).toBeVisible();
  await expect(page.getByText(record.patient_name)).toHaveCount(0);
  expect(posts).toEqual([endpoint]);
  expect(unexpected).toEqual([]);
});

test("missing or malformed scans stay isolated, with no request or code field", async ({ page }) => {
  const { posts, unexpected } = await mock(page);
  for (const path of ["/rx", "/rx#bad", "/rx/other#" + seal, "/rx?invalid=1#" + seal]) {
    await page.goto("about:blank");
    await page.goto(path);
    await expect(page.getByRole("alert")).toContainText("independently confirmed number");
    await expect(page).toHaveURL("/rx");
    await expect(page.locator("input,nav")).toHaveCount(0);
  }
  expect(posts).toEqual([]);
  expect(unexpected).toEqual([]);
});

for (const kind of ["revoked", "unexpected field", "network error"]) {
  test(`${kind} hides all record details and directs the pharmacist to contact the practice`, async ({ page }) => {
    const { posts, unexpected } = await mock(page, route => kind === "network error" ? route.abort() :
      route.fulfill({ status: kind === "revoked" ? 404 : 200, json: { ...record, private_reason: "Secret reason" } }));
    await submit(page);
    await expect(page.getByRole("alert")).toContainText("Verification unavailable");
    await expect(page.getByRole("alert")).toContainText("independently confirmed number");
    await expect(page.getByText(/Biscuit|Secret reason/)).toHaveCount(0);
    await expect(page.locator("input")).toHaveCount(0);
    expect(posts).toEqual([endpoint]);
    expect(unexpected).toEqual([]);
  });
}

test("leaving the tab, navigating back or waiting two minutes clears the verified record", async ({ page }) => {
  const { posts, unexpected } = await mock(page, route => route.fulfill({ json: { ...record, prior_checks: 0 } }));
  await page.clock.install();
  for (const action of ["back", "timer", "fragment", "hidden"]) {
    await page.goto("about:blank");
    await submit(page);
    await expect(page.getByText(record.patient_name)).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    if (action === "back") {
      await page.goto("about:blank");
      await page.goBack();
    } else if (action === "timer") {
      await page.clock.fastForward(121_000);
    } else if (action === "fragment") {
      await page.goto("/rx#rx1." + "f".repeat(48));
      await expect(page).toHaveURL("/rx");
    } else {
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { value: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }
    await expect(page.getByRole("heading", { name: /Private session closed|Verification unavailable/ })).toBeVisible();
    await expect(page.getByText(record.patient_name)).toHaveCount(0);
  }
  expect(posts).toHaveLength(4);
  expect(unexpected).toEqual([]);
});
