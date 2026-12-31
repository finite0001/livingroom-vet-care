// Is a tax year ready, may this payday be paid, and what is left to do.
// Pure: every date is passed in. Storage and screens supply ReadinessInput.

import type { Cents, CoSuiRates, FederalDepositSchedule, IsoDate } from "../contract.ts";
import { movedRenewalDay } from "../tax/exempt-w4.ts";
import { isRealDate } from "../tax/money.ts";
import { addDays } from "../schedule/dates.ts";
import { depositRulesFor, federalScheduleFromLookback } from "../schedule/rules.ts";
import { famliRulesFor } from "../filings/tables.ts";
import { NOT_ENCODED, type LawEntry } from "./register.ts";

export type ReviewResult = "UNCHANGED" | "UPDATED" | "PROBLEM";

/** A person's check of one register entry for one year. */
export interface LawReview {
  key: string;
  year: number;
  reviewedOn: IsoDate;
  reviewedBy: string;
  result: ReviewResult;
  /** The code's tables version the person compared. Left out, the review does not count. */
  tablesVersion?: string;
}

/** One person's sign-off of a year's tables. A year needs two different people, at least one of them the clinic's. */
export interface YearSignoff {
  year: number;
  signedBy: string;
  signedOn: IsoDate;
  role: "CLINIC" | "OUTSIDE_ACCOUNTANT";
  /** tablesVersionFor() at signing. A sign-off of older tables no longer counts. */
  tablesVersion: string;
}

export type FindingKind = "NEW_YEAR_PUBLISHED" | "TEXT_CHANGED" | "CANNOT_CHECK";

/** What scripts/tax-watch/to-findings.mjs produces. */
export interface LawFinding {
  key: string;
  year: number;
  kind: FindingKind;
  seenOn: IsoDate;
  excerpt: string;
}

/** The clinic's own yearly facts, for the year being asked about. */
export interface ClinicYearFacts {
  /** From the unemployment rate notice on file. Null when none was entered. */
  coSuiRates: CoSuiRates | null;
  /** Only employees whose W-4 on file claims exempt. */
  exemptW4s: { staffId: string; signedOn: IsoDate }[];
  federalDepositSchedule: FederalDepositSchedule | null;
  /** Someone confirmed that schedule for the year. Left out counts as no. */
  depositScheduleConfirmed?: boolean;
  /** Form 941 tax in the lookback period. Null means no payroll in it. */
  lookbackTaxCents: Cents | null;
  /** The $100,000 next-day rule was hit this year or last. */
  nextDayRuleTripped: boolean;
  famliHeadcount: { year: number; employees: number; recordedOn: IsoDate } | null;
  famliEmployerSharePaid: boolean;
}

export interface ReadinessInput {
  register: readonly LawEntry[];
  /** supportedYears(), or yearsWithAllTables(). */
  yearsWithTables: readonly number[];
  /** Year to the tables version in use, for example { 2027: "US-2027.1/CO-2027.1" }. */
  tablesVersions: Readonly<Record<number, string>>;
  reviews: readonly LawReview[];
  signoffs: readonly YearSignoff[];
  findings: readonly LawFinding[];
  clinic: ClinicYearFacts;
  today: IsoDate;
}

export interface OpenItem {
  code:
    | "TABLES_MISSING" | "SIGNOFF" | "REVIEW" | "UPDATED" | "PROBLEM" | "FINDING"
    | "SUI_RATE" | "EXEMPT_W4" | "DEPOSIT_SCHEDULE" | "FAMLI_HEADCOUNT" | "FAMLI_SHARE";
  key: string | null;
  sentence: string;
  fix: string;
  /** False for reminders that do not stop the year from being READY. */
  blocking: boolean;
}

export type YearReadiness = "READY" | "NEEDS_REVIEW" | "MISSING_TABLES";

export interface YearStatus {
  year: number;
  status: YearReadiness;
  items: OpenItem[];
}

export interface PaydayCheck {
  ok: boolean;
  /** One sentence naming what is missing. Null when ok. */
  refusal: string | null;
  warnings: string[];
}

export interface ChecklistItem {
  key: string;
  title: string;
  sentence: string;
  fix: string;
  done: boolean;
  publishes: number | null;
  /** True when no script can check it. */
  byHand: boolean;
  sourceUrl: string | null;
  whereInCode: string[];
}

export interface YearChecklist {
  year: number;
  title: string;
  opensOn: IsoDate;
  isOpen: boolean;
  items: ChecklistItem[];
}

function need(date: IsoDate, what: string): void {
  if (!isRealDate(date)) throw new Error(`${what} must be a real date like 2027-05-14. Got: ${String(date)}`);
}

const yearOfDate = (d: IsoDate) => Number(d.slice(0, 4));
const daysBetween = (from: IsoDate, to: IsoDate) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const person = (name: string) => name.trim().toLowerCase();

/** Entries a person confirms every year. */
export const reviewedYearly = (e: LawEntry) => e.changes !== "RARELY" && !e.whereInCode.includes(NOT_ENCODED);

export function latestReview(input: ReadinessInput, key: string, year: number): LawReview | null {
  const mine = input.reviews.filter((r) => r.key === key && r.year === year && r.reviewedOn <= input.today);
  // Same day: the later record wins.
  return mine.reduce<LawReview | null>((best, r) => (!best || r.reviewedOn >= best.reviewedOn ? r : best), null);
}

/**
 * What is left to do about one entry's own value, or null when it is done: the
 * newest review says the code's current tables hold the right value.
 */
export function entryOpen(input: ReadinessInput, e: LawEntry, year: number): OpenItem | null {
  const review = latestReview(input, e.key, year);
  const open = (code: OpenItem["code"], sentence: string, fix: string): OpenItem => ({ code, key: e.key, blocking: true, sentence, fix });
  if (review?.result === "PROBLEM") return open("PROBLEM", `A problem was recorded for "${e.name}".`, "Fix the value, then record a new review.");
  if (review?.result === "UPDATED") {
    return open("UPDATED", `"${e.name}": This value changed. The tables must be updated before signing.`, "Add the new value to the tables, then check it again.");
  }
  if (!reviewedYearly(e)) return null;
  if (!review) return open("REVIEW", `"${e.name}" has not been checked for ${year}.`, "Read the official source and record the review.");
  if (review.tablesVersion === undefined || review.tablesVersion !== input.tablesVersions[year]) {
    return open("REVIEW", `"${e.name}" was last checked against other ${year} tables than the ones in use.`, "Compare the value in use with the official source again.");
  }
  return null;
}

/** A finding stays open until the newest review, made on or after the day it was seen, says the value in use is right. */
export function openFindings(input: ReadinessInput): LawFinding[] {
  return input.findings.filter((f) => {
    const review = latestReview(input, f.key, f.year);
    return !(review?.result === "UNCHANGED" && review.reviewedOn >= f.seenOn);
  });
}

/** What the year's sign-offs still lack, or null when two different people signed and one of them is the clinic's. */
function signoffMissing(input: ReadinessInput, year: number): string | null {
  const version = input.tablesVersions[year];
  const signed = input.signoffs.filter((s) => s.year === year && s.tablesVersion === version && s.signedOn <= input.today && person(s.signedBy) !== "");
  const count = new Set(signed.map((s) => person(s.signedBy))).size;
  if (count === 0) return `The ${year} tax tables have not been signed off by anyone; two people are needed.`;
  if (count === 1) return `The ${year} tax tables have one sign-off; a second person is needed.`;
  if (!signed.some((s) => s.role === "CLINIC")) return `The ${year} tax tables were signed off only by outside accountants; someone at the clinic must sign too.`;
  return null;
}

function findingSentence(f: LawFinding, name: string): string {
  if (f.kind === "NEW_YEAR_PUBLISHED") return `A ${f.year} publication has appeared for "${name}" and has not been reviewed.`;
  if (f.kind === "TEXT_CHANGED") return `The official page for "${name}" changed and has not been reviewed.`;
  return `The watcher could not check "${name}".`;
}

/** The next business day when the date is a weekend or holiday. The plain date when there is no holiday table yet. */
function renewalDay(year: number, monthDay: string): string {
  try {
    return movedRenewalDay(year, monthDay);
  } catch {
    return `${year}-${monthDay}`;
  }
}

function clinicItems(year: number, input: ReadinessInput): OpenItem[] {
  const { clinic, today } = input;
  const items: OpenItem[] = [];
  const add = (code: OpenItem["code"], sentence: string, fix: string, blocking = true, key: string | null = null) =>
    items.push({ code, key, sentence, fix, blocking });

  const rates = clinic.coSuiRates;
  const covers = rates !== null && [rates.base, rates.support, rates.solvency].every(
    (r) => yearOfDate(r.effectiveFrom) <= year && year <= yearOfDate(r.effectiveTo ?? r.effectiveFrom),
  );
  if (!covers) {
    add("SUI_RATE", `The ${year} Colorado unemployment rates have not been entered.`, "Enter the three rates from the state's rate notice in payroll settings.");
  }

  const w4 = input.register.find((e) => e.deadlineMonthDay);
  for (const x of clinic.exemptW4s) {
    if (yearOfDate(x.signedOn) >= year) continue;
    if (!w4) throw new Error("The register has no exempt W-4 renewal deadline.");
    const due = renewalDay(year, w4.deadlineMonthDay!);
    add(
      "EXEMPT_W4",
      today > due
        ? `An exempt W-4 for ${year} was due ${due} and has not been renewed, so it no longer counts and tax must be withheld.`
        : `An employee's exempt W-4 must be renewed by ${due}.`,
      "Collect a new W-4 from the employee, or turn the exemption off.",
      false, // it ends that person's exemption, not everyone's year
      x.staffId,
    );
  }

  try {
    depositRulesFor(year);
    const expected = clinic.nextDayRuleTripped ? "SEMIWEEKLY" : federalScheduleFromLookback(year, clinic.lookbackTaxCents);
    if (clinic.federalDepositSchedule !== expected) {
      add(
        "DEPOSIT_SCHEDULE",
        `The federal deposit schedule for ${year} should be ${expected.toLowerCase()} by the lookback rule.`,
        "Update the federal deposit schedule in payroll settings, or confirm it with the accountant.",
      );
    } else if (clinic.depositScheduleConfirmed !== true) {
      add("DEPOSIT_SCHEDULE", `The federal deposit schedule for ${year} has not been confirmed.`, "Confirm the schedule on the year's page.");
    }
  } catch {
    add("DEPOSIT_SCHEDULE", `The ${year} tax payment rules are not in the app yet, so the federal deposit schedule cannot be worked out.`, `The ${year} rules must be added to the app and checked.`);
  }

  const head = clinic.famliHeadcount;
  if (!head || head.year !== year) {
    // The count looks back at the year before, so it cannot be due before the year starts.
    add("FAMLI_HEADCOUNT", `The ${year} family leave employee count has not been recorded.`, "Record the count reported to Colorado FAMLI.", today >= `${year}-01-01`);
  } else {
    try {
      const from = famliRulesFor(year).employerShareFromEmployees;
      if (head.employees >= from && !clinic.famliEmployerSharePaid) {
        add("FAMLI_SHARE", `With ${head.employees} employees the family leave employer share is owed, but it is switched off.`, "Turn on the employer share in payroll settings.");
      }
    } catch {
      // Missing tables are reported as TABLES_MISSING.
    }
  }
  return items;
}

export function yearStatus(year: number, input: ReadinessInput): YearStatus {
  need(input.today, "Today");
  const items: OpenItem[] = [];
  const hasTables = input.yearsWithTables.includes(year);
  if (!hasTables) {
    items.push({
      code: "TABLES_MISSING", key: null, blocking: true,
      sentence: `There are no ${year} tax tables.`,
      fix: `Add the ${year} tables from the official publications.`,
    });
  } else {
    const missing = signoffMissing(input, year);
    if (missing) {
      items.push({ code: "SIGNOFF", key: null, blocking: true, sentence: missing, fix: "Have two different people sign off the year, at least one of them from the clinic." });
    }
  }
  for (const e of input.register) {
    const open = entryOpen(input, e, year);
    if (open) items.push(open);
  }
  for (const f of openFindings(input).filter((x) => x.year === year)) {
    const name = input.register.find((e) => e.key === f.key)?.name ?? f.key;
    items.push({ code: "FINDING", key: f.key, blocking: f.kind !== "CANNOT_CHECK", sentence: findingSentence(f, name), fix: "Check the official source and record a review." });
  }
  items.push(...clinicItems(year, input));
  const status: YearReadiness = !hasTables ? "MISSING_TABLES" : items.some((i) => i.blocking) ? "NEEDS_REVIEW" : "READY";
  return { year, status, items };
}

/**
 * May this payday be paid. Refuses for missing tables, a missing sign-off, or a
 * change that can happen mid-year left unreviewed for more than `graceDays`.
 */
export function canRunPayday(payday: IsoDate, input: ReadinessInput, options: { graceDays: number }): PaydayCheck {
  need(payday, "Payday");
  need(input.today, "Today");
  if (!Number.isInteger(options?.graceDays) || options.graceDays < 0) {
    throw new Error("graceDays must be a whole number of days, zero or more.");
  }
  const year = yearOfDate(payday);
  const warnings: string[] = [];
  const refuse = (refusal: string): PaydayCheck => ({ ok: false, refusal, warnings });

  if (!input.yearsWithTables.includes(year)) {
    return refuse(`Payday ${payday} cannot be run because there are no ${year} tax tables yet.`);
  }
  const missing = signoffMissing(input, year);
  if (missing) return refuse(`Payday ${payday} cannot be run yet. ${missing}`);

  const overdue: string[] = [];
  for (const f of openFindings(input)) {
    if (f.year > year) continue; // about a later year
    const entry = input.register.find((e) => e.key === f.key);
    const name = entry?.name ?? f.key;
    const sentence = findingSentence(f, name);
    // An unknown key is treated as able to change mid-year.
    const midYear = entry?.canChangeMidYear ?? true;
    if (f.kind !== "CANNOT_CHECK" && midYear && daysBetween(f.seenOn, input.today) > options.graceDays) overdue.push(name);
    else warnings.push(sentence);
  }
  for (const e of input.register) {
    const open = entryOpen(input, e, year);
    if (open?.code === "PROBLEM" || open?.code === "UPDATED") warnings.push(open.sentence);
  }
  // The headcount and the employer share can change after the year was signed.
  for (const item of clinicItems(year, input).filter((i) => i.code === "FAMLI_SHARE" || i.code === "FAMLI_HEADCOUNT")) {
    const waiting = item.code === "FAMLI_HEADCOUNT" && input.today <= addDays(`${year}-01-01`, options.graceDays);
    if (!waiting) return refuse(`Payday ${payday} cannot be run yet. ${item.sentence} ${item.fix}`);
    warnings.push(item.sentence);
  }
  if (overdue.length > 0) {
    const names = [...new Set(overdue)].map((n) => `"${n}"`).join(", ");
    return refuse(`Payday ${payday} cannot be run until someone reviews the change seen more than ${options.graceDays} days ago in ${names}.`);
  }
  return { ok: true, refusal: null, warnings: [...new Set(warnings)] };
}

/** The "Ready for <year>" list, in the order next year's values are published. */
export function checklistFor(year: number, today: IsoDate, opensOn: IsoDate, input: ReadinessInput): YearChecklist {
  need(today, "Today");
  need(opensOn, "The opening date");
  const at = { ...input, today };
  // Months of the year before, then months inside the year, then unknown.
  const order = (e: LawEntry) => (e.publishes === null ? 100 : e.publishes + (e.publishesInTaxYear ? 12 : 0));
  const fromRegister: ChecklistItem[] = at.register
    .filter((e) => reviewedYearly(e) || entryOpen(at, e, year) !== null)
    .slice()
    .sort((a, b) => order(a) - order(b))
    .map((e) => {
      const open = entryOpen(at, e, year);
      return {
        key: e.key,
        title: e.name,
        sentence: open?.sentence ?? `"${e.name}" was checked for ${year}.`,
        fix: open && open.code !== "REVIEW" ? open.fix : e.check.kind === "MANUAL" ? e.check.why : "Read the official source and record the review.",
        done: open === null,
        publishes: e.publishes,
        byHand: e.check.kind === "MANUAL",
        sourceUrl: e.sourceUrl,
        whereInCode: e.whereInCode.map((w) => w.replace("{year}", String(year))),
      };
    });
  const own: ChecklistItem[] = yearStatus(year, at)
    .items.filter((i) => !["REVIEW", "UPDATED", "PROBLEM"].includes(i.code))
    .map((i) => ({
      key: i.key ? `${i.code}:${i.key}` : i.code,
      title: i.sentence,
      sentence: i.sentence,
      fix: i.fix,
      done: false,
      publishes: null,
      byHand: true,
      sourceUrl: null,
      whereInCode: [],
    }));
  return { year, title: `Ready for ${year}`, opensOn, isOpen: today >= opensOn, items: [...fromRegister, ...own] };
}
