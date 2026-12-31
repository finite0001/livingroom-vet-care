// payroll-law: is a tax year checked, what is left to do, and signing it.
//   STATUS    everything the year's page shows, worked out here so screens do not
//             read the code tables or the database themselves.
//   SIGN      one person's signature. The database cannot see the register, so
//             this is where "every value was reviewed" is checked. The clinic's
//             own yearly items must be done too.
//   FINDINGS  the tax watcher's report, from the clinic's own scheduled job only.
//
// Who may read and sign is decided by the database: pay managers,
// administrators, and an outside accountant with a current grant. checkPayday is the same check for payroll-calculate.

import type { LawFinding, PaydayCheck, ReadinessInput } from "../lawwatch/readiness.ts";
import { canRunPayday, checklistFor, entryOpen, latestReview, openFindings, reviewedYearly, yearStatus } from "../lawwatch/readiness.ts";
import { LAW_REGISTER, NOT_ENCODED } from "../lawwatch/register.ts";
import { lawVersionFor, yearsWithAllTables } from "../lawwatch/tables.ts";
import { depositRulesFor } from "../schedule/index.ts";
import type { LawEntryStatus, LawFindingsResponse, LawSignResponse, LawStatusResponse } from "./api-types.ts";
import type { WorkerDependencies } from "./audit-anchor.ts";
import type { LawFacts, PayrollGateway } from "./db.ts";
import { DbRefusal } from "./db.ts";
import type { Body, PayrollCaller } from "./http.ts";
import { createPayrollHandler, onlyKeys, Refusal, requireId } from "./http.ts";
import { valueInUse } from "./law-display.ts";
import { CHECKLIST_OPENS_ON, LAW_REVIEW_GRACE_DAYS } from "./law-config.ts";
import type { Check } from "./shape.ts";
import { anyText, count, day, list, oneOf, row, shape, ShapeError, text } from "./shape.ts";

const MAX_FINDINGS = 500; // the database's own limit
const MAX_FINDINGS_BYTES = 1_048_576;

/** The version people sign for a year. It holds a fingerprint of every table, so any change needs new signatures. Null when the code has none. */
function versionOf(year: number): string | null {
  return yearsWithAllTables().includes(year) ? lawVersionFor(year) : null;
}

/** The part of the year's rules the database needs to add up past tax. Null when the code has none. */
function federalDepositRules(year: number): object | null {
  try {
    return depositRulesFor(year).federal;
  } catch {
    return null; // yearStatus names what is missing
  }
}

export const hasTables = (payday: string): boolean => yearsWithAllTables().includes(Number(payday.slice(0, 4)));

/** Staff first. The database refuses everyone but pay managers and administrators there, and everyone but an outside accountant here. */
async function readForPage({ gateway, actorId }: PayrollCaller, year: number): Promise<LawFacts> {
  const rules = federalDepositRules(year);
  try {
    return await gateway.lawRead(year, rules);
  } catch (error) {
    if (error instanceof DbRefusal && error.status === 403) return gateway.lawAuditRead(actorId, year, rules);
    throw error;
  }
}

function readinessOf(facts: LawFacts, year: number, today: string): { facts: LawFacts; input: ReadinessInput; version: string | null } {
  if (facts.year !== year) throw new Refusal(503, "WRONG_YEAR", "A different year came back. Try again.");
  const version = versionOf(year);
  const { reviews, signoffs, findings, clinic } = facts;
  return {
    facts, version,
    input: { register: LAW_REGISTER, yearsWithTables: yearsWithAllTables(), tablesVersions: version === null ? {} : { [year]: version }, reviews, signoffs, findings, clinic, today },
  };
}

/** May this payday be paid. The rules here and the database's own answer must agree. */
export async function checkPayday(gateway: PayrollGateway, payday: string, today: string): Promise<PaydayCheck> {
  const year = Number(payday.slice(0, 4));
  const { facts, input, version } = readinessOf(await gateway.lawRead(year, federalDepositRules(year)), year, today);
  const check = canRunPayday(payday, input, { graceDays: LAW_REVIEW_GRACE_DAYS });
  if (!check.ok || (facts.signedOff && facts.signedVersion === version)) return check;
  return { ...check, ok: false, refusal: `Payday ${payday} cannot be run yet. The ${year} tax tables need sign-offs from two people, at least one of them at the clinic.` };
}

/** The fingerprint of the tables the server works with, for the year of each payday. The database compares it with what was signed. */
export function tablesOf(paydays: string[]): Record<string, string> {
  return Object.fromEntries([...new Set(paydays.map((d) => Number(d.slice(0, 4))))].sort().flatMap((y) => {
    const version = versionOf(y);
    return version === null ? [] : [[String(y), version]];
  }));
}

/** checkPayday for every payday a run touches. A correction can carry paydays other than its own. */
export async function checkPaydays(gateway: PayrollGateway, paydays: string[], today: string): Promise<{ refusals: string[]; warnings: string[] }> {
  const checks: PaydayCheck[] = [];
  for (const payday of [...new Set(paydays)].sort()) checks.push(await checkPayday(gateway, payday, today));
  return { refusals: checks.flatMap((c) => (c.refusal === null ? [] : [c.refusal])), warnings: [...new Set(checks.flatMap((c) => c.warnings))] };
}

/** Every value the page lists: those checked yearly, those a script watches, and any with something open. */
function entriesOf(input: ReadinessInput, facts: LawFacts, year: number): LawEntryStatus[] {
  return LAW_REGISTER.filter((e) => !e.whereInCode.includes(NOT_ENCODED) || latestReview(input, e.key, year)).map((e) => {
    const open = entryOpen(input, e, year);
    const review = latestReview({ ...input, reviews: facts.reviews }, e.key, year) as LawFacts["reviews"][number] | null;
    return {
      key: e.key, name: e.name, agency: e.agency, sourceUrl: e.sourceUrl, value: valueInUse(e.key, year), checkKind: e.check.kind, yearly: reviewedYearly(e),
      done: open === null, todo: open && `${open.sentence} ${open.fix}`,
      review: review && { by: review.reviewedBy, on: review.reviewedOn, result: review.result, note: review.note, tablesVersion: review.tablesVersion! },
    };
  });
}

const nameOf = (key: string) => LAW_REGISTER.find((e) => e.key === key)?.name ?? key;

function yearIn(body: Body): number {
  const { year } = body;
  if (typeof year !== "number" || !Number.isInteger(year) || year < 2000 || year > 2100) throw new Refusal(400, "BAD_YEAR", "Choose a year.");
  return year;
}

const finding = shape<LawFinding>({ key: text, year: count, kind: oneOf(["NEW_YEAR_PUBLISHED", "TEXT_CHANGED", "CANNOT_CHECK"] as const), seenOn: day, excerpt: anyText });
const onlyFinding: Check<LawFinding> = (v, p) => {
  if (Object.keys(row(v, p)).length !== 5) throw new ShapeError(p);
  return finding(v, p);
};

function findingsIn(body: Body): LawFinding[] {
  onlyKeys(body, ["kind", "findings"]);
  try {
    const found = list(onlyFinding)(body.findings, "findings");
    if (found.length <= MAX_FINDINGS) return found;
  } catch (error) {
    if (!(error instanceof ShapeError)) throw error;
  }
  throw new Refusal(400, "BAD_FINDINGS", "The findings are not in the agreed form. Send what scripts/tax-watch/to-findings.mjs writes.");
}

export function createLawHandler(deps: WorkerDependencies) {
  return createPayrollHandler("payroll-law", deps, async ({ body, caller, today }): Promise<LawStatusResponse | LawSignResponse> => {
    if (body.kind === "FINDINGS") throw new Refusal(403, "NOT_ALLOWED", "Only the scheduled tax watcher can send findings.");
    if (body.kind !== "STATUS" && body.kind !== "SIGN") throw new Refusal(400, "BAD_REQUEST", "Choose status or sign.");
    const signing = body.kind === "SIGN";
    onlyKeys(body, signing ? ["kind", "year", "requestId"] : ["kind", "year"]);
    const year = yearIn(body);
    const requestId = signing ? requireId(body, "requestId") : null;

    const { facts, input, version } = readinessOf(await readForPage(caller, year), year, today);
    const status = yearStatus(year, input);
    // Everything that keeps the year from being ready, except the signatures themselves, and any open finding.
    const open = status.items.filter((i) => i.code !== "SIGNOFF" && (i.blocking || i.code === "FINDING"));

    if (requestId === null) {
      return {
        kind: "STATUS", year, tablesVersion: version, status, checklist: checklistFor(year, today, `${year - 1}-${CHECKLIST_OPENS_ON}`, input),
        graceDays: LAW_REVIEW_GRACE_DAYS, canSign: open.length === 0 && facts.canSign,
        signedOff: facts.signedOff && facts.signedVersion === version,
        entries: entriesOf(input, facts, year),
        signoffs: facts.signoffs.map(({ name, role, signedOn, tablesVersion }) => ({ name, role, signedOn, tablesVersion })),
        voidedSignoffs: facts.voidedSignoffs.map(({ name, role, signedOn, tablesVersion, reason }) => ({ name, role, signedOn, tablesVersion, reason })),
        findings: openFindings({ ...input, findings: facts.findings }).map((f) => ({ ...(f as LawFacts["findings"][number]), name: nameOf(f.key) })),
        watcherLastDeliveredOn: facts.watcherLastDeliveredOn,
        clinic: {
          coSuiRates: facts.clinic.coSuiRates, federalDepositSchedule: facts.clinic.federalDepositSchedule, depositScheduleConfirmed: facts.clinic.depositScheduleConfirmed === true,
          depositScheduleConfirmedBy: facts.depositScheduleConfirmedBy, famliHeadcount: facts.clinic.famliHeadcount, famliEmployerSharePaid: facts.clinic.famliEmployerSharePaid,
        },
      };
    }
    if (version === null || open.length > 0) {
      throw new Refusal(409, "NOT_READY_TO_SIGN", `Finish the ${year} list before signing.`, open.map((i) => ({ code: i.code, message: `${i.sentence} ${i.fix}`, about: i.key })));
    }
    const { signedOff } = await caller.gateway.lawSignoff({ id: requestId, actorId: caller.actorId, year, tablesVersion: version, keys: LAW_REGISTER.filter(reviewedYearly).map((e) => e.key) });
    return { kind: "SIGN", year, tablesVersion: version, signedOff };
  }, {
    authenticate: (request) => deps.worker(request),
    maxBodyBytes: MAX_FINDINGS_BYTES,
    run: async ({ body, gateway }): Promise<LawFindingsResponse> => {
      if (body.kind !== "FINDINGS") throw new Refusal(400, "BAD_REQUEST", "The scheduled job can only send findings.");
      return { kind: "FINDINGS", ...await gateway.lawFindingsWrite(findingsIn(body)) };
    },
  });
}
