// Fetch and compare logic for the tax year watcher. No I/O of its own: the
// network, clock and waiting are passed in, so tests run on saved page text.

/** Says what it is. A site that refuses it is reported, never worked around. */
export const USER_AGENT = "tax-watch/1.0";

const FINDING_STATUSES = ["NEW_YEAR_PUBLISHED", "TEXT_CHANGED", "CANNOT_CHECK"];
const BLOCK_PAGE = /captcha|access denied|just a moment|verify you are (a )?human|request rejected|enable javascript and cookies/i;

export function normalizeText(body) {
  return body
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&#36;/g, "$")
    .replace(/&rsquo;|&#8217;|&#39;/g, "’")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

const fill = (template, year) => template.replaceAll("{year}", String(year));
const cannot = (reason, url) => ({ status: "CANNOT_CHECK", excerpt: reason, url });

function why(response) {
  if (response.error) return response.error;
  if (response.status === 401 || response.status === 403 || response.status === 429) return `blocked (HTTP ${response.status})`;
  if (response.status === 404 || response.status === 410) return `page moved or removed (HTTP ${response.status})`;
  return `HTTP ${response.status}`;
}

/** "found", "absent", or a reason the answer cannot be trusted. */
function fileState(url, response) {
  if (response.status === 404 || response.status === 410) return "absent";
  if (response.error || response.status !== 200) return why(response);
  if (url.endsWith(".pdf") && !/pdf|octet-stream/i.test(response.contentType ?? "")) return "a web page was served instead of the file";
  return "found";
}

async function checkUrlExists(check, year, get) {
  const url = fill(check.urlTemplate, year);
  const state = fileState(url, await get(url));
  if (state === "found") return { status: "NEW_YEAR_PUBLISHED", excerpt: `The ${year} file is now at ${url}`, url };
  if (state !== "absent") return cannot(state, url);
  // "Not there yet" only counts if the address pattern still works for a year we know.
  const known = fill(check.urlTemplate, check.knownYear);
  const control = fileState(known, await get(known));
  if (control !== "found") return cannot(`the ${check.knownYear} file is no longer at its address (${control === "absent" ? "moved" : control})`, known);
  return { status: "UNCHANGED", url };
}

export function compareText(check, year, body) {
  const text = normalizeText(body);
  if (text.length < 200) return cannot("the page returned almost no text", check.url);
  const around = (match) => text.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60).trim();
  if (check.nextYearPattern) {
    const next = new RegExp(fill(check.nextYearPattern, year), "i").exec(text);
    if (next) return { status: "NEW_YEAR_PUBLISHED", excerpt: around(next), url: check.url };
  }
  const matches = [...text.matchAll(new RegExp(check.pattern, "gi"))];
  if (matches.some((m) => (m[1] ?? m[0]) === check.expect)) return { status: "UNCHANGED", url: check.url };
  if (matches.length === 0 && text.length < 3000 && BLOCK_PAGE.test(text)) return cannot("the site served a block page", check.url);
  const after = matches.length ? around(matches[0]) : "(the line was not found on the page)";
  return { status: "TEXT_CHANGED", before: check.expect, after, excerpt: `was "${check.expect}"; now: ${after}`, url: check.url };
}

async function checkText(check, year, get) {
  const response = await get(check.url);
  if (response.error || response.status !== 200) return cannot(why(response), check.url);
  return compareText(check, year, response.text ?? "");
}

/**
 * One request per host at a time, one fetch per URL per run (retries aside),
 * a timeout, and two retries for errors that may pass.
 */
export function politeFetcher(fetchImpl, { timeoutMs = 25_000, retries = 2, pauseMs = 1_500, sleep } = {}) {
  const wait = sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  const hosts = new Map();
  const cache = new Map();

  async function once(url) {
    try {
      const response = await fetchImpl(url, {
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/json,application/pdf,*/*" },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const contentType = response.headers.get("content-type") ?? "";
      let text = "";
      if (response.status === 200 && /text|json|xml/i.test(contentType)) text = await response.text();
      else await response.body?.cancel();
      return { status: response.status, contentType, text };
    } catch (error) {
      return { status: 0, error: error?.name === "TimeoutError" ? "timeout" : `request failed (${error?.message ?? error})` };
    }
  }

  async function withRetries(url) {
    let result = await once(url);
    for (let attempt = 1; attempt <= retries && (result.status === 0 || result.status >= 500 || result.status === 429); attempt++) {
      await wait(pauseMs * attempt);
      result = await once(url);
    }
    await wait(pauseMs);
    return result;
  }

  return function get(url) {
    if (!cache.has(url)) {
      const host = new URL(url).host;
      const turn = (hosts.get(host) ?? Promise.resolve()).then(() => withRetries(url));
      hosts.set(host, turn);
      cache.set(url, turn);
    }
    return cache.get(url);
  };
}

/** `year` overrides the year looked for; otherwise it is the one after the last known. */
export async function runChecks(register, { get, today, year, only }) {
  const chosen = only ? register.filter((e) => e.key === only) : register;
  if (only && chosen.length === 0) throw new Error(`No register entry "${only}".`);
  const entries = await Promise.all(
    chosen.map(async (entry) => {
      const { check } = entry;
      const known = check.knownYear ?? entry.lastVerified.year;
      const target = year ?? known + 1;
      let result;
      try {
        if (check.kind === "MANUAL") result = { status: "MANUAL", excerpt: check.why, url: entry.sourceUrl };
        else if (check.kind === "URL_EXISTS") result = await checkUrlExists(check, target, get);
        else result = await checkText(check, target, get);
      } catch (error) {
        result = cannot(`check failed (${error.message})`, entry.sourceUrl);
      }
      // A new publication is about the later year; anything else about the values in use.
      const about = result.status === "NEW_YEAR_PUBLISHED" ? target : entry.lastVerified.year;
      return { key: entry.key, name: entry.name, sourceUrl: entry.sourceUrl, whereInCode: entry.whereInCode, year: about, ...result };
    }),
  );
  return { generatedOn: today, entries };
}

const identity = (e) => [e.key, e.year, e.status, e.status === "CANNOT_CHECK" ? "" : e.excerpt].join("|");

/** The payload the app stores. Anything already in the previous report is left out. */
export function toFindings(report, previous) {
  const seen = new Set((previous?.entries ?? []).map(identity));
  return report.entries
    .filter((e) => FINDING_STATUSES.includes(e.status) && !seen.has(identity(e)))
    .map((e) => ({ key: e.key, year: e.year, kind: e.status, seenOn: report.generatedOn, excerpt: (e.excerpt ?? "").slice(0, 300) }));
}

const STATE_PREFIX = "tax-watch-state_";

/** Carries the entries that could not be checked to the next run, as an artifact name. */
export function stateName(report) {
  const keys = report.entries.filter((e) => e.status === "CANNOT_CHECK").map((e) => e.key);
  const joined = keys.join("+") || "none";
  return STATE_PREFIX + (joined.length > 200 ? "ALL" : joined);
}

/** Page text goes into a public issue, so nothing in it may mention or format. */
const plain = (text) => String(text ?? "").replace(/[@`<>|#[\]]/g, " ").replace(/\s+/g, " ").slice(0, 300);

/**
 * The issue body, or null when there is nothing to raise. `previousName` is the
 * last run's state name; null means it could not be read, so every failure
 * is raised at once rather than risk staying silent.
 */
export function issueBody(report, previousName) {
  const before = previousName === null ? null : previousName.replace(STATE_PREFIX, "").split("+");
  const list = report.entries.filter(
    (e) =>
      e.status === "NEW_YEAR_PUBLISHED" ||
      e.status === "TEXT_CHANGED" ||
      (e.status === "CANNOT_CHECK" && (before === null || before.includes("ALL") || before.includes(e.key))),
  );
  if (list.length === 0) return null;
  const lines = list.map(
    (e) =>
      `- **${e.name}** (\`${e.key}\`, ${e.year}): ${e.status}\n  - ${plain(e.excerpt)}\n  - Source: ${e.url ?? e.sourceUrl}\n  - In code: ${e.whereInCode.join("; ")}`,
  );
  const byHand = report.entries.filter((e) => e.status === "MANUAL").length;
  return [
    `Run of ${report.generatedOn}. A person reviews each item; the watcher never edits code.`,
    "",
    ...lines,
    "",
    `${byHand} other entries cannot be checked by script and are on the yearly checklist in the app.`,
    "The yearly steps are at the top of supabase/functions/_shared/payroll/lawwatch/register.ts.",
  ].join("\n");
}

export const ISSUE_TITLE = "Tax year watch: review needed";
/** Only people who can write to the repository, and the workflow, can put a label on an issue. */
export const ISSUE_LABEL = "tax-watch-bot";

/**
 * The number of the open issue this workflow opened, or null. Anyone can open an
 * issue with the same title in a public repository, so the author and the label count.
 */
export function ownIssue(issues) {
  if (!Array.isArray(issues)) throw new Error("GitHub did not return a list of issues.");
  const own = issues.filter(
    (i) =>
      i.state === "open" && !i.pull_request && i.title === ISSUE_TITLE &&
      i.user?.login === "github-actions[bot]" && i.user.type === "Bot" &&
      i.labels.some((l) => l.name === ISSUE_LABEL),
  );
  return own.length === 0 ? null : Math.min(...own.map((i) => i.number));
}
