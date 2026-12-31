import assert from "node:assert/strict";
import { test } from "node:test";
import { createAuditAnchorHandler } from "../../supabase/functions/_shared/payroll/server/audit-anchor.ts";
import { anchorMail } from "../../supabase/functions/_shared/payroll/server/anchor-mail.ts";
import { GENESIS_HASH } from "../../supabase/functions/_shared/payroll/evidence/index.ts";
import { post, send, world, WORKER_KEY } from "./helpers.ts";
import type { Rpc, Setup } from "./helpers.ts";

const hash = (seq: number) => (seq === 0 ? GENESIS_HASH : seq.toString(16).padStart(64, "0"));
/** As payroll_audit_day returns a day whose records run from `first` to `last`. */
const day = (first: number, last: number, over: Record<string, unknown> = {}) => (a: Record<string, unknown>) => ({
  date: a.p_day,
  rows: Array.from({ length: last - first + 1 }, (_, i) => ({ seq: first + i, created_at: `${a.p_day}T18:00:00+00:00`, denver_date: a.p_day, prev_hash: hash(first + i - 1), row_hash: hash(first + i) })),
  total_count: last, last: last > 0 ? { seq: last, hash: hash(last) } : null,
  verify: { ok: true, first_bad_seq: null, rows: 450, head_seq: 450, head_hash: hash(450) }, ...over,
});
function start(handler: Rpc, setup: Setup = {}) {
  const w = world({ ...setup, handlers: { payroll_audit_day: handler, payroll_audit_anchor_record: (a) => ({ day: a.p_day, count: a.p_count, last_hash: a.p_last_hash, recorded: true }) } });
  const made = createAuditAnchorHandler(w.deps);
  return { ...w, made, ask: (date?: unknown) => send(made, post(date === undefined ? {} : { date })) };
}
const byWorker = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://functions.example.test/x", { method: "POST", headers: { apikey: WORKER_KEY, ...headers }, body: JSON.stringify(body) });

test("the anchor covers one finished day and is not sent", async () => {
  const s = start(day(201, 400));
  const answer = await s.ask("2027-05-11");
  assert.equal(answer.status, 200, answer.text);
  const { anchor, sent } = answer.json;
  assert.equal(sent, false);
  assert.deepEqual([anchor.date, anchor.count, anchor.totalCount, anchor.firstSeq, anchor.lastSeq, anchor.lastHash], ["2027-05-11", 200, 400, 201, 400, hash(400)]);
  assert.equal((await start(day(1, 3)).ask("2027-05-11")).json.anchor.firstSeq, 1);
});

test("a day with no records still carries the last hash; an empty log carries the first", async () => {
  const quiet = (await start(day(401, 400)).ask("2027-05-11")).json.anchor;
  assert.deepEqual([quiet.count, quiet.totalCount, quiet.lastSeq, quiet.lastHash], [0, 400, 400, hash(400)]);
  const empty = (await start(day(1, 0)).ask("2027-05-11")).json.anchor;
  assert.deepEqual([empty.count, empty.totalCount, empty.lastSeq, empty.lastHash], [0, 0, null, GENESIS_HASH]);
});

test("no day given means yesterday; today and unreadable dates are refused", async () => {
  assert.equal((await start(day(1, 3)).ask()).json.anchor.date, "2027-05-11");
  assert.equal((await start(day(1, 3)).ask("2027-05-12")).json.code, "DAY_NOT_OVER");
  assert.equal((await start(day(1, 3)).ask("2027-02-31")).json.code, "BAD_DATE");
  assert.equal((await start(day(1, 3)).ask(null)).json.code, "BAD_DATE");
});

test("a log that fails its check, has a gap or a broken link, or does not end at its last record gives no anchor", async () => {
  const bad = await start(day(1, 3, { verify: { ok: false, first_bad_seq: 7 } })).ask("2027-05-11");
  assert.equal(bad.json.code, "AUDIT_LOG_CHANGED");
  assert.match(bad.json.error, /record 7/);
  const good = day(1, 5)({ p_day: "2027-05-11" });
  const cases: Record<string, unknown>[] = [
    { rows: good.rows.filter((r) => r.seq !== 3) }, { rows: good.rows.map((r) => (r.seq === 3 ? { ...r, prev_hash: hash(9) } : r)) },
    { rows: good.rows.map((r) => (r.seq === 1 ? { ...r, prev_hash: hash(9) } : r)) }, { last: { seq: 5, hash: hash(9) } }, { last: null }, { total_count: 6 },
  ];
  for (const over of cases) assert.equal((await start(() => ({ ...good, ...over })).ask("2027-05-11")).json.code, "AUDIT_LOG_CHANGED", JSON.stringify(Object.keys(over)));
  assert.equal((await start(() => ({ ...good, date: "2027-05-10" })).ask("2027-05-11")).json.code, "WRONG_DAY");
});

test("the scheduled job needs no person, only the server credential", async () => {
  const s = start(day(1, 3), { role: "ANONYMOUS" });
  const answer = await send(s.made, byWorker({ sentTo: "scheduled job" }));
  assert.equal(answer.status, 200, answer.text);
  assert.deepEqual([answer.json.anchor.date, answer.json.sent], ["2027-05-11", false]);
  assert.deepEqual(s.db.calls.map((c) => c.name), ["payroll_audit_day", "payroll_audit_anchor_record"]);
  assert.equal(answer.json.recorded, true);
  assert.deepEqual(s.db.calls[1].args, { p_day: "2027-05-11", p_count: 3, p_last_hash: hash(3), p_sent_to: "scheduled job" });
  assert.equal((await send(s.made, byWorker({ sentTo: "account 12345678" }))).status, 400);
  assert.equal((await send(s.made, byWorker({ sentTo: "scheduled job", date: "2027-05-12" }))).json.code, "DAY_NOT_OVER");
  assert.equal((await send(s.made, byWorker({ extra: 1 }))).status, 400);
  assert.equal((await send(s.made, byWorker({}, { apikey: "wrong" }))).status, 403);
  assert.equal((await send(s.made, byWorker({}, { origin: "https://staff.example.test" }))).status, 401, "a browser never takes this path");
  const off = start(day(1, 3), { enabled: false });
  assert.equal((await send(off.made, byWorker({}))).json.code, "SWITCHED_OFF");
  assert.equal(off.db.calls.length, 0);
});

test("a log cut short, or rewritten, is caught against the last anchor that was kept", async () => {
  const verify = (over: Record<string, unknown>) => ({ verify: { ok: true, first_bad_seq: null, count: 3, anchor: { count: 3, last_hash: hash(3) }, ...over } });
  assert.equal((await start(day(1, 3, verify({}))).ask("2027-05-11")).status, 200);
  const cut = await start(day(1, 3, verify({ anchor: { count: 5, last_hash: hash(5) } }))).ask("2027-05-11");
  assert.equal(cut.json.code, "AUDIT_LOG_CHANGED");
  assert.match(cut.json.error, /record 4/);
  assert.equal((await start(day(1, 3, verify({ anchor: { count: 3, last_hash: hash(9) } }))).ask("2027-05-11")).json.code, "AUDIT_LOG_CHANGED");
});

// ---------- The daily email ----------

const MAIL_ENV = { APP_ENV: "production", OUTBOUND_DELIVERY_MODE: "live", RESEND_API_KEY: "synthetic-mail-key", RESEND_FROM: "Clinic <clinic@example.test>", AGENTMAIL_INBOX_ADDRESS: "replies@example.test", PAYROLL_AUDIT_ANCHOR_EMAIL: "accountant@example.test" };
interface Sent { url: string; init: RequestInit; body: Record<string, unknown> }
function mailer(env: Record<string, string | undefined> = {}, answer: () => Response | Promise<Response> = () => new Response('{"id":"synthetic"}', { status: 200 })) {
  const sent: Sent[] = [];
  const mail = anchorMail({ ...MAIL_ENV, ...env }, async (url, init) => {
    sent.push({ url: String(url), init: init!, body: JSON.parse(init!.body as string) });
    return await answer();
  });
  return { sent, mail };
}

test("the daily job emails the summary to the address in the settings, then records it", async () => {
  const { sent, mail } = mailer();
  const s = start(day(1, 3), { mail });
  const answer = await send(s.made, byWorker({}));
  assert.equal(answer.status, 200, answer.text);
  assert.deepEqual([answer.json.sent, answer.json.recorded, sent.length], [true, true, 1]);
  const [{ url, init, body }] = sent;
  assert.equal(url, "https://api.resend.com/emails");
  assert.deepEqual(body, { from: MAIL_ENV.RESEND_FROM, reply_to: "replies@example.test", to: ["accountant@example.test"], subject: answer.json.anchor.subject, text: answer.json.anchor.body });
  assert.equal((init.headers as Record<string, string>)["Idempotency-Key"], "payroll-audit-anchor/2027-05-11");
  assert.equal(s.db.calls.at(-1)!.args.p_sent_to, "daily email");
  assert.ok(!answer.text.includes("accountant@") && !JSON.stringify([s.logs, s.db.calls]).includes("accountant@"));
  // The same day again: the mail service drops the repeat by its key, and the text is the same.
  await send(s.made, byWorker({}));
  assert.deepEqual([sent[1].body, (sent[1].init.headers as Record<string, string>)["Idempotency-Key"]], [body, "payroll-audit-anchor/2027-05-11"]);
});

test("without its settings nothing is sent or recorded, and the answer says what is missing", async () => {
  for (const env of [{ PAYROLL_AUDIT_ANCHOR_EMAIL: undefined }, { PAYROLL_AUDIT_ANCHOR_EMAIL: "a@example.test, b@example.test" }, { OUTBOUND_DELIVERY_MODE: undefined }, { OUTBOUND_DELIVERY_MODE: "disabled" }, { APP_ENV: undefined },
    { RESEND_API_KEY: undefined }, { OUTBOUND_DELIVERY_MODE: "test", OUTBOUND_TEST_EMAILS: "someone@example.test" }]) {
    const { sent, mail } = mailer(env);
    const s = start(day(1, 3), { mail });
    const answer = await send(s.made, byWorker({}));
    assert.deepEqual([answer.status, answer.json.code, sent.length, s.db.calls.length], [503, "ANCHOR_EMAIL_NOT_SET_UP", 0, 0], JSON.stringify(env));
    assert.ok(!answer.text.includes("@"));
  }
  const none = start(day(1, 3));
  assert.equal((await send(none.made, byWorker({}))).json.code, "ANCHOR_EMAIL_NOT_SET_UP");
});

test("a changed log is never emailed, and an email that fails is not recorded as sent", async () => {
  const changed = mailer();
  const bad = start(day(1, 3, { verify: { ok: false, first_bad_seq: 2 } }), { mail: changed.mail });
  assert.equal((await send(bad.made, byWorker({}))).json.code, "AUDIT_LOG_CHANGED");
  assert.equal(changed.sent.length, 0);
  for (const answer of [() => new Response("accountant@example.test is blocked", { status: 422 }), () => Promise.reject(new Error("synthetic-mail-key"))]) {
    const { mail } = mailer({}, answer);
    const s = start(day(1, 3), { mail });
    const failed = await send(s.made, byWorker({}));
    assert.deepEqual([failed.status, failed.json.code], [502, "ANCHOR_EMAIL_FAILED"]);
    assert.ok(!/@|synthetic-mail-key/.test(failed.text + JSON.stringify(s.logs)));
    assert.equal(s.db.count("payroll_audit_anchor_record"), 0);
  }
});

test("a pay manager looking at the summary never sends it", async () => {
  const { sent, mail } = mailer();
  assert.equal((await start(day(1, 3), { mail }).ask()).json.sent, false);
  assert.equal(sent.length, 0);
});

test("switched off, the scheduler gets the status it records as switched off", async () => {
  const off = start(day(1, 3), { enabled: false, mail: mailer().mail });
  assert.equal((await send(off.made, byWorker({}))).status, 203);
  assert.equal((await off.ask()).status, 503);
  assert.equal((await send(off.made, byWorker({}, { apikey: "wrong" }))).status, 503);
  assert.equal(off.db.calls.length, 0);
});
