// Clinic-day rehearsal rig: the real hub and website against a throwaway local Supabase.
//
//   node tests/rehearsal/clinic-day.mjs --run-synthetic-local
//
// Builds a private copy of the migrations and edge functions, starts it under its own project id,
// creates synthetic staff, serves the app on 8310, and keeps one browser open per person. Send it
// steps as JavaScript:
//
//   curl -s --data-binary @- http://127.0.0.1:8311 <<'STEP'
//   const p = await open("admin"); await p.goto(APP + "/hub"); print(await text(p));
//   STEP
//
// Every delivery gate stays off and the browser can reach nothing except this machine.
// Ctrl-C stops and deletes only what this script started.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright";
import { createServer } from "vite";

if (!process.argv.includes("--run-synthetic-local")) throw new Error("Pass --run-synthetic-local");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ID = "lrv-beta-rehearsal", DB = `supabase_db_${ID}`;
const API = "http://127.0.0.1:58321", APP = "http://127.0.0.1:8310";
// The hub only accepts hosted-shaped backend URLs. The browser is told this one and every request
// to it is answered by the local stack; it never resolves outside.
const FAKE = "https://lrvbetarehearsallocl.supabase.co";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1 << 28, ...opts });

const portFree = (port) => new Promise((resolve) => {
  const s = net.createServer().once("error", () => resolve(false)).once("listening", () => s.close(() => resolve(true)));
  s.listen(port, "127.0.0.1");
});
for (const port of [8310, 8311, 58320, 58321, 58322, 58324, 58383]) if (!(await portFree(port))) throw new Error(`Port ${port} is in use`);
if (run("docker", ["ps", "-a", "--format", "{{.Names}}"]).split("\n").some((n) => n.endsWith(`_${ID}`))) throw new Error(`${ID} containers already exist; they are not this run's`);

const work = fs.mkdtempSync(path.join(os.tmpdir(), "lrv-rehearsal-"));
let vite, browser, started = false, stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  await browser?.close().catch(() => {});
  await vite?.close().catch(() => {});
  if (started) run("supabase", ["stop", "--no-backup", "--workdir", work]);
  fs.rmSync(work, { recursive: true, force: true });
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => void stop());

try {
  fs.mkdirSync(path.join(work, "supabase"));
  for (const d of ["migrations", "functions"]) fs.cpSync(path.join(ROOT, "supabase", d), path.join(work, "supabase", d), {
    recursive: true, filter: (f) => !path.basename(f).startsWith(".env"), // never copy anyone's real settings
  });
  const config = fs.readFileSync(path.join(ROOT, "supabase/config.toml"), "utf8").replace(/^project_id.*$/m, `project_id = "${ID}"`);
  fs.writeFileSync(path.join(work, "supabase/config.toml"), `${config}
[api]
port = 58321
[db]
port = 58322
shadow_port = 58320
major_version = 17
[studio]
enabled = false
[analytics]
enabled = false
[local_smtp]
port = 58324
[auth]
site_url = "${APP}"
additional_redirect_urls = ["${APP}/hub/reset-password"]
enable_signup = false
[edge_runtime]
inspector_port = 58383
`);
  fs.writeFileSync(path.join(work, "supabase/functions/.env"), Object.entries({
    APP_ENV: "development", OUTBOUND_DELIVERY_MODE: "disabled", APP_URL: APP,
    CONTACT_VERIFICATION: "none", CONTACT_EMAIL_HASH_SECRET: randomBytes(24).toString("hex"),
    CONTACT_ALLOWED_ORIGINS: APP, CONTACT_ALLOWED_HOSTNAMES: "127.0.0.1",
    DOCUMENT_LINK_ORIGIN: APP, DOCUMENT_LINK_ACTIVE_KEY_VERSION: "local1", DOCUMENT_LINK_PUBLIC_ENABLED: "true",
    DOCUMENT_LINK_KEYS: JSON.stringify({ local1: randomBytes(32).toString("base64") }),
    RESEND_FROM: "hub@example.test", AGENTMAIL_INBOX_ADDRESS: "inbox@example.test", RESEND_REPLY_TO: "inbox@example.test",
  }).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
  console.log("Starting the local backend (about two minutes)…");
  started = true;
  run("supabase", ["start", "--workdir", work, "--exclude", "realtime,imgproxy,postgres-meta,studio,logflare,vector,supavisor", "--ignore-health-check"]);
  const st = JSON.parse(run("supabase", ["status", "--workdir", work, "--output", "json"]));
  if (st.API_URL !== API) throw new Error("Unexpected backend address");

  const sql = (q) => run("docker", ["exec", "-i", DB, "psql", "-X", "-qAt", "-F", " | ", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"], { input: q }).trim();
  const service = createClient(API, st.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const people = {};
  // Only the first administrator is made directly. Give everyone else access in Staff Management,
  // as a real administrator would, so that step is rehearsed too.
  for (const [key, first_name, last_name] of [["admin", "Avery", "Admin"], ["dvm", "Dana", "Vetson"], ["tech", "Toni", "Techley"], ["staff", "Sam", "Frontdesk"], ["staffb", "Blair", "Deskmate"], ["owner", "Olive", "Ownervet"]]) {
    const email = `${key}@example.test`, password = `Synthetic-${randomUUID()}`;
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { first_name, last_name } });
    if (error) throw error;
    people[key] = { id: data.user.id, email, password };
  }
  sql(`update public.profiles set is_active=true, role='ADMIN' where id='${people.admin.id}';
       insert into public.user_roles(user_id, role) values ('${people.admin.id}', 'ADMIN') on conflict do nothing;`);

  // Its own package cache, filled from every screen first. Otherwise the dev server finds a new package
  // halfway through the day and reloads the page under someone.
  Object.assign(process.env, { VITE_SUPABASE_PROJECT_ID: "lrvbetarehearsallocl", VITE_SUPABASE_URL: FAKE, VITE_SUPABASE_PUBLISHABLE_KEY: st.PUBLISHABLE_KEY, VITE_CONTACT_INTAKE_URL: `${FAKE}/functions/v1/public-contact` });
  vite = await createServer({
    root: ROOT, logLevel: "silent", cacheDir: path.join(ROOT, "node_modules/.vite-rehearsal"), optimizeDeps: { entries: ["index.html", "src/**/*.{ts,tsx}"] },
    server: { host: "127.0.0.1", port: 8310, strictPort: true },
  });
  await vite.listen();
  for (let i = 0; i < 120 && !(await fetch(APP).then((r) => r.ok, () => false)); i++) await sleep(500);
  // Playwright would otherwise answer Ctrl-C itself and exit before stop() can remove the backend.
  browser = await chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"] });

  const P = {}, log = {};
  // open("staff") or open("staff390", { width: 390, height: 844 }): trailing digits only name a second window.
  async function open(name, { width = 1280, height = 900, signedIn = true } = {}) {
    if (P[name]) return P[name];
    const ctx = await browser.newContext({ viewport: { width, height }, timezoneId: "America/Denver", ...(width < 500 ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.route("**/*", async (r) => {
      const u = new URL(r.request().url());
      if (u.origin === FAKE) return r.fetch({ url: API + u.pathname + u.search, maxRedirects: 0 }).then((response) => r.fulfill({ response })).catch(() => r.abort().catch(() => {}));
      return u.origin === APP || u.origin === API || ["blob:", "data:"].includes(u.protocol) ? r.continue() : r.abort();
    });
    const p = await ctx.newPage(); p.setDefaultTimeout(12_000);
    const seen = (log[name] = []);
    p.on("pageerror", (e) => seen.push(`PAGEERROR ${e.message}`));
    p.on("response", async (r) => { if (r.status() >= 400) seen.push(`${r.status()} ${r.request().method()} ${r.url().replace(/\?.*/, "")} ${(await r.text().catch(() => "")).slice(0, 300)}`); });
    p.on("dialog", (d) => { seen.push(`DIALOG ${d.message()}`); void d.accept(); });
    if (signedIn) {
      const who = people[name.replace(/\d+$/, "")];
      await p.goto(`${APP}/hub/login`);
      await p.getByLabel(/email/i).first().fill(who.email); await p.getByLabel(/^password/i).first().fill(who.password);
      await p.keyboard.press("Enter"); await p.waitForURL((u) => !u.pathname.includes("login"), { timeout: 30_000 });
    }
    return (P[name] = p);
  }
  const text = async (p, sel = "main") => (await p.locator(sel).first().innerText()).replace(/\n{2,}/g, "\n");
  const errs = (name) => log[name]?.splice(0) ?? [];
  // What the app does when someone comes back to the tab: tells a slow screen from one that never updates.
  const focus = async (p) => { await p.evaluate(() => window.dispatchEvent(new Event("visibilitychange"))); await sleep(5000); };
  // mark() before a click, then await diff(): which tables that click really changed.
  const counts = () => Object.fromEntries(sql("select schemaname||'.'||relname, n_tup_ins+n_tup_upd+n_tup_del from pg_stat_user_tables where schemaname not in ('cron','net','supabase_migrations','auth','realtime')").split("\n").map((l) => l.split(" | ")));
  let base = {};
  const mark = () => { base = counts(); };
  const diff = async () => { await sleep(1200); const now = counts(); const d = Object.keys(now).filter((k) => now[k] !== base[k]).map((k) => `${k} +${now[k] - (base[k] ?? 0)}`); base = now; return d; };

  const tools = { open, P, text, errs, focus, mark, diff, sql, service, people, sleep, APP };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  http.createServer(async (q, s) => {
    // Runs whatever it is sent, so refuse anything a web page could have posted.
    if (q.headers.origin || q.headers.host !== "127.0.0.1:8311") { s.statusCode = 403; return s.end(); }
    let body = ""; for await (const c of q) body += c;
    const out = [], print = (...a) => out.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x, null, 1))).join(" "));
    try { await new AsyncFunction(...Object.keys(tools), "print", body)(...Object.values(tools), print); } catch (e) { out.push(`ERR ${String(e.stack ?? e).slice(0, 1800)}`); }
    s.end(`${out.join("\n")}\n`);
  }).listen(8311, "127.0.0.1", () => console.log("Ready on http://127.0.0.1:8311. Ctrl-C to stop and delete everything."));
} catch (e) {
  console.error(e.stderr ? String(e.stderr).slice(-1500).replace(/(eyJ|sb_)[\w.-]+/g, "[KEY]") : e);
  await stop(1);
}
