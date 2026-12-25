import { test, expect, type Page, type TestInfo } from "@playwright/test";

const backend = "http://127.0.0.1:54321";
const petId = "22222222-2222-4222-8222-222222222222";
const clientId = "33333333-3333-4333-8333-333333333333";
const people = {
  first: { id: "11111111-1111-4111-8111-111111111111", email: "first@example.test", name: "Synthetic First" },
  second: { id: "11111111-1111-4111-8111-111111111112", email: "second@example.test", name: "Synthetic Second" },
};
type Person = keyof typeof people;

function sessionFor(person: Person, lifetime = 3600) {
  const { id, email } = people[person];
  const expires = Math.floor(Date.now() / 1000) + lifetime;
  const payload = Buffer.from(JSON.stringify({ sub: id, exp: expires, role: "authenticated", aud: "authenticated", person })).toString("base64url");
  return {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`, refresh_token: `synthetic-${person}`, token_type: "bearer", expires_in: lifetime, expires_at: expires,
    user: { id, aud: "authenticated", role: "authenticated", email, app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
  };
}

interface Options { staff: "ok" | "down" | "inactive" | "no-role"; refresh: "ok" | "down" | "ended"; logout: "ok" | "down"; writes: string[] }

async function open(page: Page) {
  const state: Options = { staff: "ok", refresh: "ok", logout: "ok", writes: [] };
  await page.addInitScript((value) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "yes");
    localStorage.setItem("sb-127-auth-token", JSON.stringify(value));
  }, sessionFor("first"));
  const origin = new URL(test.info().project.use.baseURL!).origin;
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const token = request.headers().authorization?.split(".")[1];
    const person: Person = token ? JSON.parse(Buffer.from(token, "base64url").toString()).person ?? "first" : "first";
    if (path === "/auth/v1/token") {
      if (url.searchParams.get("grant_type") === "password")
        return route.fulfill({ json: sessionFor(request.postDataJSON().email === people.second.email ? "second" : "first") });
      if (state.refresh === "down") return route.abort("connectionfailed");
      if (state.refresh === "ended") return route.fulfill({ status: 400, json: { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" } });
      return route.fulfill({ json: sessionFor("first") });
    }
    if (path === "/auth/v1/logout") return state.logout === "down" ? route.abort("connectionfailed") : route.fulfill({ status: 204 });
    if (path === "/auth/v1/user") return route.fulfill({ json: sessionFor(person).user });
    if (path === "/rest/v1/profiles" || path === "/rest/v1/user_roles") {
      if (state.staff === "down") return route.abort("connectionfailed");
      if (path.endsWith("user_roles")) return route.fulfill({ json: state.staff === "no-role" ? [] : [{ role: "STAFF" }] });
      return route.fulfill({ json: [{ id: people[person].id, first_name: "Synthetic", last_name: "Staff", full_name: people[person].name, role: "STAFF", is_active: state.staff !== "inactive" }] });
    }
    if (path === "/rest/v1/pets") return route.fulfill({ json: [{ id: petId, client_id: clientId, name: "Synthetic Juniper", species: "Dog", breed: null, dob: "2020-09-12", birth_date_precision: "exact", color: "Black", sex: "female", neuter_status: "neutered", archived_at: null, deceased_at: null, version: 1 }] });
    if (path === "/rest/v1/clients") return route.fulfill({ json: { id: clientId, full_name: "Synthetic Household", housecall_address: "Synthetic address" } });
    if (path === "/rest/v1/rpc/save_new_clinical_encounter") state.writes.push(path);
    return route.fulfill({ json: [] });
  });
  await page.goto(`/hub/patient/${petId}?tab=medical`);
  await page.getByRole("button", { name: "New visit note", exact: true }).click();
  await note(page).fill("Typed before the laptop slept");
  return state;
}
const note = (page: Page) => page.getByLabel("Subjective", { exact: true });
const again = (page: Page) => page.getByRole("dialog", { name: "Sign in again" });

async function shots(page: Page, info: TestInfo, name: string) {
  const original = page.viewportSize()!;
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
  }
  await page.setViewportSize(original);
}

/** The library re-checks the sign-in when the tab becomes visible, and renews it when it is old. */
async function wake(page: Page, expired = false) {
  await page.evaluate(({ value }) => {
    if (value) localStorage.setItem("sb-127-auth-token", JSON.stringify(value));
    window.dispatchEvent(new Event("visibilitychange"));
  }, { value: expired ? sessionFor("first", -60) : null });
}

test("a typed visit note survives a staff check that gets no answer, and saves wait", async ({ page }, info) => {
  const state = await open(page);
  state.staff = "down";
  await wake(page);
  const notice = page.getByText("Can't confirm your access, retrying.");
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(note(page)).toHaveValue("Typed before the laptop slept");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(page.getByText("We can't confirm your access right now", { exact: false }).first()).toBeVisible();
  expect(state.writes).toEqual([]);
  await shots(page, info, "unconfirmed");
  state.staff = "ok";
  await expect(notice).toBeHidden({ timeout: 40_000 });
  await expect(note(page)).toHaveValue("Typed before the laptop slept");
});

for (const answer of ["inactive", "no-role"] as const) test(`a definite ${answer} answer closes the page at once`, async ({ page }) => {
  const state = await open(page);
  state.staff = answer;
  await wake(page);
  if (answer === "inactive") await expect(page).toHaveURL(/\/hub\/login/);
  else await expect(page.getByRole("heading", { name: "Staff access unavailable" })).toBeVisible();
  await expect(note(page)).toHaveCount(0);
  await expect(again(page)).toHaveCount(0);
});

test("signing in again as the same person brings the typed note back", async ({ page }, info) => {
  const state = await open(page);
  state.refresh = "ended";
  await wake(page, true);
  await expect(again(page)).toBeVisible({ timeout: 30_000 });
  await expect(note(page)).toBeHidden();
  await shots(page, info, "sign-in-again");
  state.refresh = "ok";
  await again(page).getByLabel("Password").fill("synthetic-password");
  await again(page).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(again(page)).toBeHidden();
  await expect(note(page)).toHaveValue("Typed before the laptop slept");
});

test("a different person signing in never sees the previous person's note", async ({ page }) => {
  const state = await open(page);
  state.refresh = "ended";
  await wake(page, true);
  await expect(again(page)).toBeVisible({ timeout: 30_000 });
  state.refresh = "ok";
  await again(page).getByLabel("Email").fill(people.second.email);
  await expect(again(page)).toContainText("Signing in as someone else clears the page");
  await again(page).getByLabel("Password").fill("synthetic-password");
  await again(page).getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(again(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: "Synthetic Juniper" })).toBeVisible();
  await expect(page.getByText("Typed before the laptop slept")).toHaveCount(0);
  await expect(page.locator("textarea").filter({ hasText: "Typed before" })).toHaveCount(0);
});

test("signing out without a connection still signs this device out", async ({ page }, info) => {
  const state = await open(page);
  state.logout = "down";
  await page.evaluate(() => sessionStorage.setItem("lab-result-intent:11111111-1111-4111-8111-111111111111:pet", "synthetic"));
  const desktop = page.getByRole("button", { name: "Sign Out", exact: true });
  if (!(await desktop.isVisible())) await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: /^sign out$/i }).click();
  await expect(page).toHaveURL(/\/hub\/login/, { timeout: 40_000 });
  await expect(page.getByText("You're signed out on this device.", { exact: false })).toBeVisible();
  await shots(page, info, "signed-out-offline");
  expect(await page.evaluate(() => [localStorage.getItem("sb-127-auth-token"), Object.keys(sessionStorage).filter((key) => key.startsWith("lab-result-intent"))])).toEqual([null, []]);
  await page.goto(`/hub/patient/${petId}`);
  await expect(page).toHaveURL(/\/hub\/login/);
});

test("a deliberate sign-out in another tab closes this page instead of holding it", async ({ page, context }) => {
  await open(page);
  // Another tab of the same browser: the shared marker, then the library's own broadcast.
  await page.evaluate(() => {
    localStorage.setItem("lrv:signed-out-at", String(Date.now()));
    localStorage.removeItem("sb-127-auth-token");
    const channel = new BroadcastChannel("sb-127-auth-token");
    channel.postMessage({ event: "SIGNED_OUT", session: null });
  });
  await expect(page).toHaveURL(/\/hub\/login/);
  await expect(again(page)).toHaveCount(0);
  expect(context.pages()).toHaveLength(1);
});
