// Synthetic accounts, real authenticator codes, and one browser page per person.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { API, APP, TREE, WORK, sql } from "./stack.mjs";
import { ahead, aheadMs } from "./dates.mjs";

const { chromium } = createRequire(path.join(TREE, "package.json"))("@playwright/test");

/** RFC 6238 code: six digits, 30 seconds, SHA-1, as authenticator apps make it. */
export function totp(secret, at = Date.now()) {
  const bits = [...secret.replace(/=+$/, "")].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const mac = createHmac("sha1", key).update(step).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}

async function request(url, { method = "POST", headers = {}, body } = {}) {
  const answer = await fetch(url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await answer.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: answer.status, ok: answer.ok, data };
}

/** The latest accepted input of every payroll call, from the screens and from direct calls. The access check plays these back as other people. */
export const accepted = new Map();
export function remember(name, body) {
  if (!/^(payroll[_-]|people_)/.test(name)) return;
  accepted.set([name, body?.p_action ?? body?.mode ?? body?.kind ?? body?.action ?? ""].join(":"), { name, body: body ?? {} });
}

export class Backend {
  constructor(state) {
    this.anon = state.status.ANON_KEY;
    this.service = state.status.SERVICE_ROLE_KEY;
    this.secret = state.status.SECRET_KEY;
  }
  auth(route, options = {}, token = this.anon) {
    return request(`${API}/auth/v1/${route}`, { ...options, headers: { apikey: this.anon, authorization: `Bearer ${token}` } });
  }
  /** A database call. `token` null means no sign-in at all, only the public key. */
  rpc(name, args = {}, token = null) {
    return request(`${API}/rest/v1/rpc/${name}`, { body: args, headers: { apikey: this.anon, authorization: `Bearer ${token ?? this.anon}` } }).then((a) => { if (a.ok) remember(name, args); return a; });
  }
  fn(name, body, token = null, headers = { origin: APP }) {
    return request(`${API}/functions/v1/${name}`, { body, headers: { apikey: this.anon, authorization: `Bearer ${token ?? this.anon}`, ...headers } }).then((a) => { if (a.ok) remember(name, body); return a; });
  }
  /** A request from the scheduler: the server key, no Origin and no person. */
  worker(name, body) { return request(`${API}/functions/v1/${name}`, { body, headers: { authorization: `Bearer ${this.service}` } }); }
  async account(key, first, last, { role = null, staff = true } = {}) {
    const email = `synthetic.${key}@example.test`;
    const password = `Synthetic-${randomBytes(12).toString("hex")}`;
    const made = await request(`${API}/auth/v1/admin/users`, { headers: { apikey: this.service, authorization: `Bearer ${this.service}` }, body: { email, password, email_confirm: true, user_metadata: { first_name: first, last_name: last } } });
    if (!made.ok) throw new Error(`Account ${key}: ${JSON.stringify(made.data)}`);
    const person = { key, id: made.data.id, email, password, name: `${first} ${last}`, secret: null };
    if (staff) sql(`update public.profiles set is_active=true${role ? `,role='${role}'` : ""} where id='${person.id}'; insert into public.user_roles(user_id,role) values('${person.id}','${role ?? "STAFF"}');`);
    return person;
  }
  async signIn(person) {
    const answer = await this.auth("token?grant_type=password", { body: { email: person.email, password: person.password } });
    if (!answer.ok) throw new Error(`Sign in ${person.key}: ${JSON.stringify(answer.data)}`);
    return answer.data.access_token;
  }
  /** Signs in with the password and the code. The token is a real aal2 one. */
  async signInTwice(person) {
    const first = await this.signIn(person);
    if (!person.secret) {
      const factor = await this.auth("factors", { body: { factor_type: "totp", friendly_name: "Synthetic app", issuer: "Synthetic" } }, first);
      if (!factor.ok) throw new Error(`Authenticator ${person.key}: ${JSON.stringify(factor.data)}`);
      person.secret = factor.data.totp.secret;
      person.factor = factor.data.id;
    }
    person.factor ??= (await this.auth("user", { method: "GET" }, first)).data.factors.find((f) => f.status === "verified").id;
    const challenge = await this.auth(`factors/${person.factor}/challenge`, { body: {} }, first);
    const done = await this.auth(`factors/${person.factor}/verify`, { body: { challenge_id: challenge.data.id, code: totp(person.secret) } }, first);
    if (!done.ok) throw new Error(`Code ${person.key}: ${JSON.stringify(done.data)}`);
    const token = done.data.access_token;
    const { aal } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    if (aal !== "aal2") throw new Error(`${person.key} reached ${aal}`);
    person.token = token;
    return token;
  }
  /** A call that has to work, for setup. */
  async must(person, name, args = {}) {
    const answer = await this.rpc(name, args, person.token);
    if (!answer.ok) throw new Error(`${name} as ${person.key}: ${JSON.stringify(answer.data)}`);
    return answer.data;
  }
  command(person, area, action, data, id = randomUUID()) {
    return this.must(person, `${area}_command`, { p_action: action, p_id: id, p_data: data }).then(() => id);
  }
}

/** One signed-in browser. Every refusal the page receives is kept, so a mismatch can be reported exactly. */
export class Screen {
  static browser = null;
  static async open(person) {
    Screen.browser ??= await chromium.launch();
    const context = await Screen.browser.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true, timezoneId: "America/Denver", permissions: [] });
    // Only the local stack may be reached from the page.
    await context.route((url) => !["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol.startsWith("http"), (route) => route.abort());
    if (ahead) {
      // The same later day as the database and the functions. Sign-ins are dated by the real time, so only the page's own note of when one ends moves along.
      await context.clock.install({ time: Date.now() + aheadMs() });
      await context.route(`${API}/auth/v1/**`, async (route) => {
        const answer = await route.fetch();
        let body = await answer.text();
        try {
          const data = JSON.parse(body);
          if (typeof data.expires_at === "number") body = JSON.stringify({ ...data, expires_at: data.expires_at + aheadMs() / 1000 });
        } catch { /* not JSON */ }
        await route.fulfill({ response: answer, body });
      });
    }
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const screen = new Screen(person, page);
    page.on("request", (r) => {
      // Leaving a page drops whatever it was still asking for.
      if (r.isNavigationRequest() && r.frame() === page.mainFrame()) screen.inFlight.clear();
      screen.inFlight.add(r);
    });
    for (const end of ["requestfinished", "requestfailed"]) page.on(end, (r) => { screen.inFlight.delete(r); });
    page.on("response", async (r) => {
      if (!r.url().startsWith(API)) return;
      if (r.status() < 400) {
        const name = new URL(r.url()).pathname.match(/^\/(?:rest\/v1\/rpc|functions\/v1)\/([\w-]+)$/)?.[1];
        if (name && r.request().method() === "POST") try { remember(name, r.request().postDataJSON()); } catch { /* not JSON */ }
        return;
      }
      const text = await r.text().catch(() => "");
      // After an approval the page asks once more for the item it just decided. That answer is expected.
      if (text.includes('"NOT_WAITING"')) return;
      screen.refusals.push(`${r.request().method()} ${new URL(r.url()).pathname} ${(r.request().postData() ?? "").slice(0, 600)} -> ${r.status()} ${text.slice(0, 600)}`);
    });
    page.on("pageerror", (e) => screen.refusals.push(`page error: ${e.message.slice(0, 400)}`));
    return screen;
  }
  static async closeAll() { await Screen.browser?.close(); Screen.browser = null; }
  constructor(person, page) { this.person = person; this.page = page; this.refusals = []; this.shots = 0; this.inFlight = new Set(); }

  async go(route) {
    await this.page.goto(`${APP}/hub/${route}`);
    await this.settle();
  }
  /** Quiet: no request in flight for a moment, and nothing on the page still says it is loading. */
  async settle(seconds = 25) {
    const until = Date.now() + seconds * 1000;
    let quiet = 0;
    while (Date.now() < until && quiet < 4) {
      await this.page.waitForTimeout(100);
      const busy = this.inFlight.size > 0 || await this.page.evaluate(() => { const t = document.querySelector("main")?.innerText; return !t || /(Loading|Checking|Working out|Saving|Making|Building)[^\n]*…/.test(t); }).catch(() => true);
      quiet = busy ? 0 : quiet + 1;
    }
  }
  text() { return this.page.locator("main").first().innerText(); }
  async shot(name) { await this.page.screenshot({ path: path.join(WORK, "shots", `${name}.png`), fullPage: true }); }
  async signIn() {
    await this.page.goto(`${APP}/hub/login`);
    await this.page.getByLabel("Email").fill(this.person.email);
    await this.page.getByLabel("Password", { exact: true }).fill(this.person.password);
    await this.page.getByRole("button", { name: /^(sign in|log in)$/i }).click();
    await this.page.waitForURL((u) => !u.pathname.endsWith("/login"));
    await this.settle();
  }
  /** Turns two-step sign-in on through its own page, or types a new code when it is on already. */
  async twoStep() {
    await this.go("account/two-step");
    if (!this.person.secret) {
      await this.page.getByRole("button", { name: "Set up" }).click();
      this.person.secret = (await this.page.locator("p.font-mono").innerText()).trim();
      await this.page.getByLabel("6-digit code").fill(totp(this.person.secret));
      await this.page.getByRole("button", { name: "Finish" }).click();
    } else {
      await this.page.getByLabel("6-digit code").fill(totp(this.person.secret));
      await this.page.getByRole("button", { name: "Confirm" }).click();
    }
    await this.page.getByText("You can save payroll now.").waitFor();
  }
  async fill(label, value, scope = this.page) { await scope.getByLabel(label, { exact: true }).fill(String(value)); }
  async choose(label, value, scope = this.page) { await scope.getByLabel(label, { exact: true }).selectOption(value); }
  async press(name, scope = this.page) { await scope.getByRole("button", { name, exact: typeof name === "string" }).click(); }
  /** Presses a button and waits for its answer. Fails with the sentence on the screen and what the server said. */
  async save(name, scope = this.page, expected = null) {
    const before = this.refusals.length;
    await this.press(name, scope);
    await this.page.waitForTimeout(250);
    await this.settle();
    if (expected) await this.page.getByText(expected).first().waitFor({ timeout: 10_000 }).catch(async () => { throw new Error(`"${name}": expected "${expected}". ${await this.problem(before)}`); });
    // A page may ask for something it is not allowed and carry on. What counts is what it says, and what each journey then reads from the database.
    // A return's own list of what to fix first is a warning that stays on its page, not an answer to the button.
    if (await this.page.locator('[role=alert]:not([aria-label="Fix before filing"])').count() || this.refusals.slice(before).some((r) => r.startsWith("page error"))) throw new Error(`"${name}": ${await this.problem(before)}`);
  }
  async problem(before = 0) {
    await this.shot(`problem-${this.person.key}-${++this.shots}`);
    return `Screen: ${(await this.page.getByRole("alert").allInnerTexts()).join(" | ") || "(no message)"} Server: ${this.refusals.slice(before).join(" || ") || "(nothing refused)"}`;
  }
}
