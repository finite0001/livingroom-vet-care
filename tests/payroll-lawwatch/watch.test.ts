import assert from "node:assert/strict";
import test from "node:test";
import { LAW_REGISTER, type LawCheck, type LawEntry } from "../../supabase/functions/_shared/payroll/lawwatch/register.ts";
import { USER_AGENT, issueBody, politeFetcher, runChecks, stateName, toFindings } from "../../scripts/tax-watch/core.mjs";

// Synthetic pages only; nothing here touches the network.
const filler = " Synthetic agency page text for testing.".repeat(8);
const page = (line: string) => ({ status: 200, contentType: "text/html", text: `<html><body><p>${line}</p>${filler}</body></html>` });
const pdf = { status: 200, contentType: "application/pdf" };
const missing = { status: 404, contentType: "text/html" };

function fake(check: LawCheck, key = "k"): LawEntry {
  return {
    key, name: `Value ${key}`, agency: "A", covers: [], sourceUrl: "https://example.test/s", whereInCode: ["tax/x.ts"],
    changes: "YEARLY", publishes: null, canChangeMidYear: false, check, noise: "LOW",
    lastVerified: { date: "2026-12-01", year: 2027 },
  };
}

const text: LawCheck = {
  kind: "TEXT_PRESENT", url: "https://example.test/p", pattern: "base is (\\$[\\d,]+)", expect: "$100",
  nextYearPattern: "For use in {year}",
};
const file: LawCheck = { kind: "URL_EXISTS", urlTemplate: "https://example.test/f--{year}.pdf", knownYear: 2027 };

async function one(check: LawCheck, pages: Record<string, object>) {
  const get = async (url: string) => pages[url] ?? missing;
  return (await runChecks([fake(check)], { get, today: "2027-10-01" })).entries[0];
}

test("text checks tell unchanged, changed, new year and unreadable apart", async () => {
  const at = "https://example.test/p";
  assert.equal((await one(text, { [at]: page("The base is <b>$100</b>") })).status, "UNCHANGED");
  const changed = await one(text, { [at]: page("The base is $120") });
  assert.equal(changed.status, "TEXT_CHANGED");
  assert.equal(changed.before, "$100");
  assert.match(changed.after, /\$120/);
  assert.match((await one(text, { [at]: page("Nothing about it") })).after, /not found/);
  const next = await one(text, { [at]: page("For use in 2028. The base is $130") });
  assert.deepEqual([next.status, next.year], ["NEW_YEAR_PUBLISHED", 2028]);
  for (const response of [{ status: 403 }, missing, { status: 0, error: "timeout" }, { status: 200, text: "Access denied" }]) {
    assert.equal((await one(text, { [at]: response })).status, "CANNOT_CHECK");
  }
});

test("file checks need the known year's file before believing the new one is absent", async () => {
  const known = "https://example.test/f--2027.pdf";
  const next = "https://example.test/f--2028.pdf";
  assert.equal((await one(file, { [known]: pdf })).status, "UNCHANGED");
  assert.equal((await one(file, { [next]: pdf })).status, "NEW_YEAR_PUBLISHED");
  assert.equal((await one(file, {})).status, "CANNOT_CHECK");
  assert.equal((await one(file, { [next]: page("Sorry"), [known]: pdf })).status, "CANNOT_CHECK");
  assert.equal((await one(file, { [next]: { status: 403 }, [known]: pdf })).status, "CANNOT_CHECK");
});

test("fetching is polite: honest agent, one fetch per URL, one at a time per host, two retries", async () => {
  const calls: string[] = [];
  let busy = 0;
  let most = 0;
  const fetchImpl = async (url: string, options: { headers: Record<string, string> }) => {
    assert.equal(options.headers["user-agent"], USER_AGENT);
    assert.doesNotMatch(USER_AGENT, /mozilla|@/i);
    calls.push(url);
    most = Math.max(most, ++busy);
    await new Promise((done) => setImmediate(done));
    busy--;
    return new Response("body", { status: url.endsWith("down") ? 503 : 200, headers: { "content-type": "text/html" } });
  };
  const get = politeFetcher(fetchImpl, { sleep: async () => {} });
  const [a, b, c] = await Promise.all([get("https://h.test/a"), get("https://h.test/a"), get("https://h.test/down")]);
  assert.equal(a, b);
  assert.equal(c.status, 503);
  assert.equal(most, 1);
  assert.deepEqual(calls, ["https://h.test/a", "https://h.test/down", "https://h.test/down", "https://h.test/down"]);
});

test("findings are stored once, and manual entries are never reported as unchanged", async () => {
  const register = [fake(text, "t"), fake({ kind: "MANUAL", why: "By hand." }, "m"), fake(file, "f")];
  const get = async () => ({ status: 403 });
  const report = await runChecks(register, { get, today: "2027-10-01" });
  assert.deepEqual(report.entries.map((e: { status: string }) => e.status), ["CANNOT_CHECK", "MANUAL", "CANNOT_CHECK"]);
  const findings = toFindings(report, undefined);
  assert.deepEqual(findings[0], { key: "t", year: 2027, kind: "CANNOT_CHECK", seenOn: "2027-10-01", excerpt: "blocked (HTTP 403)" });
  assert.equal(findings.length, 2);
  assert.deepEqual(toFindings({ ...report, generatedOn: "2027-10-08" }, report), []);
});

test("a failed check is raised only the second time running, or when the last run is unknown", async () => {
  const report = await runChecks([fake(text, "t")], { get: async () => ({ status: 403 }), today: "2027-10-01" });
  assert.equal(stateName(report), "tax-watch-state_t");
  assert.equal(issueBody(report, "none"), null);
  assert.match(issueBody(report, "tax-watch-state_t")!, /CANNOT_CHECK/);
  assert.match(issueBody(report, null)!, /CANNOT_CHECK/);
});

test("the issue cannot mention anyone", async () => {
  const report = await runChecks([fake(text, "t")], { get: async () => page("The base is $1 ask @someone"), today: "2027-10-01" });
  assert.doesNotMatch(issueBody(report, "none")!, /@/);
});

test("--only runs one entry and rejects an unknown key", async () => {
  const get = async () => missing;
  const report = await runChecks(LAW_REGISTER, { get, today: "2027-01-01", only: "fed.efw2" });
  assert.equal(report.entries.length, 1);
  await assert.rejects(runChecks(LAW_REGISTER, { get, today: "2027-01-01", only: "nope" }));
});
