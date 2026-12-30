// Starts and stops the disposable local Supabase stack, the payroll functions
// and the staff app for the connected payroll check. Everything it makes goes in
// a work folder outside the repository. Nothing hosted is contacted.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ahead, aheadMs, setAhead } from "./dates.mjs";

export const REPO = path.resolve(import.meta.dirname, "../..");
export const PROJECT = "lrv-payroll-connected";
export const PORTS = { api: 58421, db: 58422, shadow: 58420, app: 58480 };
export const WORK = path.resolve(process.env.PAYROLL_CONNECTED_WORK ?? path.join(os.tmpdir(), "lrv-payroll-connected"));
export const TREE = path.join(WORK, "tree");
export const APP = `http://127.0.0.1:${PORTS.app}`;
export const API = `http://127.0.0.1:${PORTS.api}`;
const STATE = path.join(WORK, "state.json");

// Only what the tools need. No hosted token or project setting is passed on.
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => ["PATH", "HOME", "USER", "TMPDIR", "SHELL", "LANG", "DOCKER_HOST", "DOCKER_CONTEXT"].includes(k)));

function run(command, args, options = {}) {
  const done = spawnSync(command, args, { encoding: "utf8", env: cleanEnv(), maxBuffer: 1 << 28, ...options });
  if (done.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(" ")} failed:\n${(done.stderr || done.stdout || String(done.error)).slice(-3000)}`);
  return done.stdout;
}

/** What was tested: sha256 over "sha256  path" of every copied file, in path order, before the two edits this folder makes. This folder itself is left out. The list is kept as snapshot.sha256. */
function fingerprint() {
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(path.join(TREE, dir), { withFileTypes: true })) {
    const name = path.posix.join(dir, e.name);
    if (["node_modules", "supabase/.temp", "supabase/.branches", "scripts/payroll-connected"].includes(name)) continue;
    if (e.isDirectory()) walk(name); else if (e.isFile()) files.push(name);
  } };
  walk("");
  const list = files.sort().map((f) => `${createHash("sha256").update(fs.readFileSync(path.join(TREE, f))).digest("hex")}  ${f}\n`).join("");
  fs.writeFileSync(path.join(WORK, "snapshot.sha256"), list);
  // The product alone: the app, the server and database, and the settings at the top of the tree that build them. Notes, tests and evidence can change without changing this one.
  const product = list.split("\n").filter((l) => /^\S+ {2}(src\/|supabase\/|public\/|[^/]+$)/.test(l) && !l.endsWith(".md")).map((l) => `${l}\n`);
  fs.writeFileSync(path.join(WORK, "product.sha256"), product.join(""));
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  return `${hash(list)} (${files.length} files)\nProduct sha256 ${hash(product.join(""))} (${product.length} files)`;
}
/** Copies the working tree and gives back its fingerprint. */
export function sync() {
  fs.mkdirSync(path.join(WORK, "shots"), { recursive: true });
  fs.mkdirSync(TREE, { recursive: true });
  run("rsync", ["-a", "--delete", "--exclude=/node_modules", "--exclude=.git", "--exclude=/dist", "--exclude=/test-results", "--exclude=/tmp", "--exclude=/evidence",
    "--exclude=/docs", "--exclude=.env*", "--exclude=__pycache__", "--exclude=/supabase/.temp", "--exclude=/supabase/.branches", `${REPO}/`, `${TREE}/`]);
  const link = path.join(TREE, "node_modules");
  if (!fs.existsSync(link)) fs.symlinkSync(fs.realpathSync(path.join(REPO, "node_modules")), link);
  const print = fingerprint();
  const file = path.join(TREE, "supabase/config.toml");
  // The repository may switch authenticator codes on itself. This stack always does, and a section may appear only once.
  const source = fs.readFileSync(file, "utf8").replace(/^\[auth\.mfa\.totp\]\n(?:[a-z_]+\s*=.*\n?)*/m, "");
  if (/^\[(db|api|auth|studio)[\].]/m.test(source)) throw new Error("config.toml now has its own [db], [api], [auth] or [studio]; review stack.mjs");
  const config = source.replace(/^project_id\s*=.*$/m, `project_id = "${PROJECT}"`);
  if (config === source) throw new Error("project_id was not found in config.toml");
  fs.writeFileSync(file, `${config}
[api]
port = ${PORTS.api}
[db]
port = ${PORTS.db}
shadow_port = ${PORTS.shadow}
major_version = 17
[studio]
enabled = false
[analytics]
enabled = false
[realtime]
enabled = false
[local_smtp]
enabled = false
[auth]
site_url = "${APP}"
enable_signup = false
[auth.mfa.totp]
enroll_enabled = true
verify_enabled = true
[auth.rate_limit]
sign_in_sign_ups = 3000
token_refresh = 3000
token_verifications = 3000
`);
  if (!ahead) return print;
  const runtime = path.join(TREE, "supabase/functions/_shared/payroll/server/runtime.ts");
  const code = fs.readFileSync(runtime, "utf8");
  if (code.split("now: () => new Date(),").length !== 2) throw new Error("The functions' clock is no longer one line in runtime.ts; review stack.mjs");
  fs.writeFileSync(runtime, code.replace("now: () => new Date(),", 'now: () => new Date(Date.now() + Number(Deno.env.get("SYNTHETIC_CLOCK_AHEAD_MS") ?? "0")),'));
  return print;
}

// ---------- The clock ----------
// A run may take place on a later day. Then three clocks move together, by the same whole number of days, in this disposable copy only:
//  database   now() and clock_timestamp() are redefined over a setting. Column defaults, checks, SQL and PL/pgSQL all use those two.
//             (current_timestamp does not move. Only the defaults of run_pto and run_sick_leave use it, and no journey calls them.)
//  functions  the one place they read the time, payrollRuntime().now, adds the same amount. No rule is touched.
//  browser    Playwright's own clock, in people.mjs. Sign-in servers keep the real time, so tokens stay valid.
// The computer, Docker's clock and every other container keep the real time.
const CLOCK_SQL = `begin;
create schema test_clock;
create table test_clock.setting(only_row boolean primary key default true check(only_row),ahead interval not null);
insert into test_clock.setting values(true,interval '0');
create function test_clock.real_clock()returns timestamptz language internal volatile strict parallel safe as 'clock_timestamp';
create function test_clock.shifted_now()returns timestamptz language sql stable security definer set search_path=pg_catalog as 'select transaction_timestamp()+(select ahead from test_clock.setting)';
create function test_clock.shifted_clock()returns timestamptz language sql volatile security definer set search_path=pg_catalog as 'select test_clock.real_clock()+(select ahead from test_clock.setting)';
grant usage on schema test_clock to public;
grant execute on all functions in schema test_clock to public;
create or replace function pg_catalog.now()returns timestamptz language sql stable parallel safe as 'select test_clock.shifted_now()';
create or replace function pg_catalog.clock_timestamp()returns timestamptz language sql volatile parallel safe as 'select test_clock.shifted_clock()';
commit;`;
const setClock = () => sql(`update test_clock.setting set ahead=make_interval(days=>${ahead}) where only_row;`, "supabase_admin");
export function installClock() {
  if (!ahead) return;
  sql(CLOCK_SQL, "supabase_admin");
  setClock();
}
/** Moves this program, the database and the functions to `days` in front of the real time. Browsers have to be opened again after it. */
export async function moveClock(days) {
  if (!ahead) throw new Error("Today's run keeps the real clock");
  setAhead(days);
  setClock();
  await serveFunctions(readState());
}

const supabase = (args, options) => run("supabase", args, { cwd: TREE, timeout: 900_000, ...options });
export const stopStack = () => { if (fs.existsSync(path.join(TREE, "supabase/config.toml"))) supabase(["stop", "--no-backup"]); };

export function startStack() {
  supabase(["start", "-x", "studio,imgproxy,realtime,logflare,vector,mailpit,postgres-meta,supavisor,edge-runtime"]);
  const status = JSON.parse(supabase(["status", "-o", "json"]).replace(/^[^{]*/, ""));
  const key = () => randomBytes(32).toString("base64");
  const secrets = {
    APP_URL: APP,
    PAYROLL_INHOUSE_ENABLED: "true",
    ...Object.fromEntries(["SENSITIVE", "CALCULATE", "FILES", "ACCOUNTING", "AUDIT_ANCHOR", "LAW", "DUE", "APPROVALS"].map((f) => [`PAYROLL_${f}_ENABLED`, "true"])),
    PAYROLL_FIELD_KEYS: JSON.stringify({ "local-1": key() }),
    PAYROLL_FIELD_ACTIVE_KEY_ID: "local-1",
    PAYROLL_FINGERPRINT_KEY: key(),
    // A published test routing number and a made-up account.
    PAYROLL_FUNDING_ACCOUNT: JSON.stringify({ routingNumber: "021000021", accountNumber: "000111222", accountType: "CHECKING" }),
  };
  const state = { status, secrets };
  fs.writeFileSync(STATE, JSON.stringify(state), { mode: 0o600 });
  return state;
}
export const readState = () => JSON.parse(fs.readFileSync(STATE, "utf8"));

function background(name, command, args, options) {
  const log = fs.openSync(path.join(WORK, `${name}.log`), "w");
  const child = spawn(command, args, { stdio: ["ignore", log, log], detached: true, ...options });
  return { pid: child.pid, stop: () => { try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ } } };
}
async function until(what, check, seconds = 120) {
  for (let i = 0; i < seconds * 2; i++) {
    try { if (await check()) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} did not start; see the logs in ${WORK}`);
}

const PIDS = path.join(WORK, "functions.pid");
function stopFunctions() {
  if (!fs.existsSync(PIDS)) return false;
  try { process.kill(-Number(fs.readFileSync(PIDS, "utf8")), "SIGTERM"); } catch { /* already gone */ }
  fs.rmSync(PIDS);
  return true;
}
/** Starts the payroll functions, or starts them again with other settings (a new key, for one). */
export async function serveFunctions(state) {
  if (stopFunctions()) await new Promise((r) => setTimeout(r, 4000));
  fs.writeFileSync(STATE, JSON.stringify(state), { mode: 0o600 });
  const envFile = path.join(WORK, "functions.env");
  fs.writeFileSync(envFile, Object.entries({ ...state.secrets, SYNTHETIC_CLOCK_AHEAD_MS: String(aheadMs()) }).map(([k, v]) => `${k}='${v}'`).join("\n") + "\n", { mode: 0o600 });
  const functions = background("functions", "supabase", ["functions", "serve", "--env-file", envFile], { cwd: TREE, env: cleanEnv() });
  fs.writeFileSync(PIDS, String(functions.pid));
  await until("The payroll functions", async () => (await fetch(`${API}/functions/v1/payroll-law`, { method: "OPTIONS", headers: { origin: APP } })).status === 204);
}
export async function serve(state) {
  // A server left by an earlier --keep would answer instead of this copy's own.
  if (await fetch(APP).then(() => true, () => false)) throw new Error(`Something already answers on ${APP}. If an earlier run with --keep left it, stop it first`);
  const app = background("app", path.join(TREE, "node_modules/.bin/vite"), ["--config", "vite.legacy-e2e.config.ts", "--host", "127.0.0.1", "--port", String(PORTS.app), "--strictPort"], {
    cwd: TREE,
    env: { ...cleanEnv(), VITE_SUPABASE_URL: API, VITE_SUPABASE_PUBLISHABLE_KEY: state.status.ANON_KEY, VITE_SUPABASE_PROJECT_ID: PROJECT, E2E_VITE_CACHE_DIR: path.join(WORK, "vite-cache") },
  });
  await serveFunctions(state);
  await until("The staff app", async () => (await fetch(APP)).ok);
  return () => { app.stop(); stopFunctions(); };
}

/** Runs SQL as the database owner in this stack's own container. For test data, the clock, and reading results only. */
export function sql(text, as = "postgres") {
  return run("docker", ["exec", "-i", `supabase_db_${PROJECT}`, "psql", "-XqAt", "-d", "postgres", "-U", as, "-v", "ON_ERROR_STOP=1"], { input: text }).trim();
}
export const sqlJson = (query) => JSON.parse(sql(`select coalesce(json_agg(x),'[]') from (${query}) x;`));
