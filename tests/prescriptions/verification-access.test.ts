import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bootstrapPrescriptionVerification } from "../../src/shared/PrescriptionVerificationAccess.ts";
import { verifiedRecord as record } from "./seal-fixture.ts";

const seal = "rx1." + "a".repeat(48);
const code = "0123456789";

function session(fetcher: typeof fetch = async () => Response.json(record)) {
  const events = new EventTarget();
  const location = { origin: "http://127.0.0.1:8080", pathname: "/rx", hash: "#" + seal, search: "" };
  const document = Object.assign(new EventTarget(), { hidden: false });
  const browser = {
    location, document,
    history: { replaceState(_: unknown, __: string, url?: URL | string | null) {
      Object.assign(location, { pathname: url, hash: "", search: "" });
    } },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  };
  const requests: Request[] = [];
  const transport = {
    baseUrl: "http://127.0.0.1:54321", publishableKey: "test-placeholder",
    fetcher: (async (url, init) => {
      requests.push(new Request(url, init));
      return fetcher(url, init);
    }) as typeof fetch,
  };
  return { browser, events, transport, requests, open: () => bootstrapPrescriptionVerification(browser, transport)! };
}

test("strips even malformed scans synchronously, leaving unrelated routes alone", async () => {
  for (const change of [
    { pathname: "/rx/extra" }, { pathname: "/RX" }, { pathname: "/contact" }, { hash: "" },
    { search: "?extra=1" }, { hash: "#" + seal.toUpperCase() }, { hash: "#" + seal + "0" },
    { hash: "#" + seal.slice(0, -1) }, { hash: "#rx1.wrong" }, { hash: "#" + seal + "&next" },
  ]) {
    const { browser, open, requests } = session();
    Object.assign(browser.location, change);
    const access = open();
    assert.equal(browser.location.pathname, "/rx");
    assert.equal(browser.location.hash + browser.location.search, "");
    assert.equal(access.getSnapshot(), "unavailable");
    await access.verify(code);
    assert.equal(requests.length, 0);
  }
  const { browser, open } = session();
  browser.history.replaceState = () => { throw new Error("Unavailable"); };
  assert.equal(open().getSnapshot(), "unavailable");
  Object.assign(browser.location, { pathname: "/hub", hash: "#login" });
  assert.equal(open(), null);
});

test("accepts the clinic origin, isolated HTTPS staging and paired loopback only", () => {
  const production = "https://mgadheotkdnrsatfivjy.supabase.co";
  const staging = "https://kothoqicubowyhwfsrte.supabase.co";
  const clinic = "https://thelivingroom.vet";
  for (const [origin, baseUrl, permitted] of [
    [clinic, production, true], ["https://preview.example", staging, true],
    ["http://localhost:8000", "http://127.0.0.1:54321", true],
    ["https://other.example", production, false], [clinic, production + "/extra", false],
    ["http://preview.example", staging, false], [clinic, "http://127.0.0.1", false],
    [clinic, "https://unapproved.example", false],
  ] as const) {
    const { browser, transport, open } = session();
    browser.location.origin = origin;
    transport.baseUrl = baseUrl;
    const access = open();
    assert.equal(access.getSnapshot(), permitted ? "entry" : "unavailable");
    access.retire();
  }
});

test("the code is explicit, one-shot and separate from the seal, with no login or persistence", async () => {
  const { open, browser, requests } = session();
  const access = open();
  assert.equal(browser.location.hash, "");
  assert.equal(JSON.stringify(access), "{}");
  assert.equal(access.getSnapshot(), "entry");
  for (const bad of ["", "012345678", "01234567890", "01234 56789", " 0123456789"]) await access.verify(bad);
  assert.equal(requests.length, 0);
  const transitions: unknown[] = [];
  const unsubscribe = access.subscribe(() => transitions.push(access.getSnapshot()));
  await Promise.all([access.verify(code), access.verify(code)]);
  assert.deepEqual(access.getSnapshot(), record);
  await access.verify(code);
  const [request] = requests;
  assert.equal(requests.length, 1);
  assert.equal(request.url, "http://127.0.0.1:54321/functions/v1/prescription-verification");
  assert.equal(request.method, "POST");
  assert.equal(request.credentials, "omit");
  assert.equal(request.referrerPolicy, "no-referrer");
  assert.equal(request.redirect, "error");
  assert.equal(request.cache, "no-store");
  assert.equal(request.headers.get("x-prescription-seal"), seal);
  assert.equal(request.headers.get("apikey"), "test-placeholder");
  assert.equal(request.headers.get("authorization"), null);
  assert.deepEqual(await request.json(), { action: "verify", code });
  access.retire();
  unsubscribe();
  assert.deepEqual(transitions, ["checking", record, "closed"]);
  assert.equal(access.getSnapshot(), "closed");
});

test("a retired scan cannot be restored by a late response, even if the transport ignores abort", async () => {
  for (const event of ["hashchange", "pagehide", "visibilitychange"]) {
    const started = Promise.withResolvers<void>();
    const delayed = Promise.withResolvers<Response>();
    const { events, browser, open, requests } = session(async () => {
      started.resolve();
      return delayed.promise;
    });
    const access = open();
    const check = access.verify(code);
    await started.promise;
    if (event === "visibilitychange") {
      browser.document.hidden = true;
      browser.document.dispatchEvent(new Event(event));
    } else {
      if (event === "hashchange") browser.location.hash = "#" + seal;
      events.dispatchEvent(new Event(event));
    }
    assert.equal(requests[0].signal.aborted, true);
    assert.equal(browser.location.hash, "");
    delayed.resolve(Response.json(record));
    await check;
    assert.equal(access.getSnapshot(), "closed");
    await access.verify(code);
    assert.equal(requests.length, 1);
  }
});

test("unavailable, redirected, stale, malformed and excessive responses expose no clinical information", async () => {
  const redirected = Response.json(record);
  Object.defineProperty(redirected, "redirected", { value: true });
  for (const response of [
    redirected, Response.json(record, { status: 404 }), Response.json({ ...record, staff_id: "unexpected" }),
    Response.json({ ...record, expires_on: "2026-12-11" }), Response.json({ ...record, prior_checks: -1 }),
    new Response(JSON.stringify(record)), Response.json(record, { headers: { "Content-Length": "65537" } }),
    new Response(" ".repeat(65536) + JSON.stringify(record), { headers: { "Content-Type": "application/json" } }),
  ]) {
    const { open, requests } = session(async () => response);
    const access = open();
    await access.verify(code);
    assert.equal(access.getSnapshot(), "unavailable");
    await access.verify(code);
    assert.equal(requests.length, 1);
  }
});

test("the deployed private route prevents referrers, caching and indexing", () => {
  const config = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"));
  const route = config.headers.find(({ source }) => source === "/rx/:path*");
  const headers = Object.fromEntries(route.headers.map(({ key, value }) => [key, value]));
  assert.equal(headers["Referrer-Policy"], "no-referrer");
  assert.equal(headers["Cache-Control"], "private, no-store");
  assert.equal(headers["X-Robots-Tag"], "noindex, nofollow, noarchive");
});
