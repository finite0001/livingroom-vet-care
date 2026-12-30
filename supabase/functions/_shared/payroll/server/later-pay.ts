// Pay dated before a paycheck that was already made for the same person. Only
// final pay (Colorado wants it at once) and pay already made outside payroll may
// be dated like that. It is worked out against the whole year so far, later
// paychecks included, so the year comes out exact. That puts tax in the wrong
// quarter when a yearly limit falls between this pay and a later quarter's
// paycheck, so then it is refused.

import type { DenverOptInput, PayResult, TaxCode, YearToDate } from "../contract.ts";
import type { Problem } from "../runs/index.ts";
import { addYtd, calculatePlanned, isSupplemental, problem, quarterKey, sum, ytdFrom } from "../runs/index.ts";
import { formatDate } from "../schedule/index.ts";
import { federalTablesFor } from "../tax/tables/index.ts";
import type { CalcInputs, LaterStub, PayrollGateway, StubRow } from "./db.ts";
import { explain, Refusal } from "./http.ts";
import { planRun } from "./plan.ts";

interface ThisPay {
  staffId: string;
  payday: string;
  periodStart: string;
  periodEnd: string;
}

export interface LaterPay {
  /** Their other paychecks that year, on or after this payday, that still stand. Oldest first. */
  standing: LaterStub[];
  /** The ids of those, for the database to compare. */
  stubIds: string[];
  /** A year to date with this quarter's later pay added, and with all of it added. */
  withQuarter: (before: YearToDate) => YearToDate;
  withAll: (before: YearToDate) => YearToDate;
  /** Denver's tax is taken once a month, whichever paycheck comes first. */
  denverOpt: (entered: DenverOptInput | null) => DenverOptInput | null;
}

/** The year's paystubs in the form payroll_calc_inputs gives later ones for final pay. Here the year to date holds only pay before this payday. */
export const laterRows = (rows: StubRow[], pay: { staffId: string; payday: string; runId: string }): LaterStub[] =>
  rows.filter((r) => r.stub.staffId === pay.staffId && !r.superseded && r.stub.runId !== pay.runId && r.stub.payday >= pay.payday && r.stub.payday.slice(0, 4) === pay.payday.slice(0, 4))
    .map(({ stub: s, corrected, role }) => ({ ...s, standing: !corrected && role !== "REVERSAL", inYearToDate: false }));

/** `rows`: corrected paychecks and the reversals of them too, so together they come to nothing. */
export function laterPay(rows: LaterStub[], payday: string): LaterPay {
  const standing = rows.filter((r) => r.standing).sort((a, b) => (a.payday < b.payday ? -1 : 1));
  const counted = rows.filter((r) => !r.inYearToDate);
  const plus = (list: LaterStub[]) => (before: YearToDate) => list.reduce((t, r) => addYtd(t, ytdFrom(r)), before);
  const taken = (code: TaxCode) => standing.some((s) => s.payday.slice(0, 7) === payday.slice(0, 7) && [...s.employeeTaxes, ...s.employerTaxes].some((l) => l.code === code && l.cents > 0));
  return {
    standing,
    stubIds: standing.map((r) => r.stubId).sort(),
    withQuarter: plus(counted.filter((r) => quarterKey(r.payday) === quarterKey(payday))),
    withAll: plus(counted),
    denverOpt: (d) => d && {
      ...d, alreadyTakenThisMonth: d.alreadyTakenThisMonth || taken("DEN_OPT_EE"),
      employerAlreadyPaidThisMonth: (d.employerAlreadyPaidThisMonth ?? d.alreadyTakenThisMonth) || taken("DEN_OPT_ER"),
    },
  };
}

const LIMITS: Partial<Record<TaxCode, string>> = {
  SS_EE: "Social Security", SS_ER: "Social Security", ADDL_MED: "Additional Medicare", FUTA: "federal unemployment", CO_SUI_BASE: "Colorado unemployment", CO_SUI_SUPPORT: "Colorado unemployment",
  CO_SUI_SOLVENCY: "Colorado unemployment", CO_FAMLI_EE: "family leave", CO_FAMLI_ER: "family leave",
};

/**
 * The yearly limits that fall between this pay and a later quarter's paychecks.
 * `quarter` is this pay worked out with only this quarter's later pay counted,
 * `all` with all of it. The same taxed wages both ways means nothing moves
 * between quarters.
 */
export function limitsCrossed(quarter: PayResult, all: PayResult, before: YearToDate, later: LaterPay): string[] {
  const wages = (p: PayResult) => new Map([...p.employeeTaxes, ...p.employerTaxes].map((l) => [l.code, l.taxableWagesCents]));
  const [a, b] = [wages(quarter), wages(all)];
  const out = new Set((Object.keys(LIMITS) as TaxCode[]).filter((code) => a.get(code) !== b.get(code)).map((code) => LIMITS[code]!));
  const bonus = sum(all.earnings.filter(isSupplemental).map((e) => e.cents));
  const limit = federalTablesFor(all.payday).supplemental.yearlyThresholdCents;
  const over = (y: YearToDate) => Math.min(bonus, Math.max(0, (y.supplementalWagesCents ?? 0) + bonus - limit));
  if (over(later.withQuarter(before)) !== over(later.withAll(before))) out.add("bonus pay");
  return [...out];
}

/**
 * Whether money for these later paychecks went out, by run. Pay made outside and
 * corrections were settled some other way. `rows` is the year's paystubs, which
 * only a pay manager can read. Without them, null: not known.
 */
async function sentRuns(gateway: PayrollGateway, rows: StubRow[] | null, later: LaterPay): Promise<Set<string> | null> {
  if (rows === null) return null;
  const kinds = new Map(rows.map((r) => [r.stub.runId, r.runKind]));
  const runs = [...new Set(later.standing.map((r) => r.runId))];
  const sent = await Promise.all(runs.map(async (runId) => {
    const kind = kinds.get(runId);
    return kind === "EXTERNAL_PAY" || kind === "FIX_MISTAKE" || (await gateway.paymentStatuses(runId)).some((s) => s === "SUBMITTED" || s === "SETTLED" || s === "RETURNED");
  }));
  return new Set(runs.filter((_, i) => sent[i]));
}

export async function crossesLimit(gateway: PayrollGateway, rows: StubRow[] | null, limits: string[], later: LaterPay, staffId: string, finalPay: boolean): Promise<Problem> {
  const sent = await sentRuns(gateway, rows, later);
  // Fix a payroll mistake starts from a paycheck that exists and cannot add an earlier one, so it is no way out here.
  const undo = "Cancel the later payroll, which has not been paid. Then save this pay, and make the later payroll again.";
  const cpa = `The later paychecks were already paid, so the CPA has to work out the taxes${finalPay ? " today" : ""}.`;
  const how = sent === null ? "Ask a pay manager to cancel the later payroll if it has not been paid. If it has, the CPA has to work out the taxes." : later.standing.some((r) => sent.has(r.runId)) ? cpa : undo;
  return problem(
    "CROSSES_YEARLY_LIMIT",
    `With this pay, they reach a yearly limit (${limits.join(", ")}) in an earlier quarter than their later paychecks say, so the quarterly returns would be wrong.`,
    `${finalPay ? "Do not hold their pay. " : ""}${how}`,
    staffId,
  );
}

/** Later paychecks for the same days, and ones still unpaid that a dismissed person is owed now as well. */
export async function laterWarnings(gateway: PayrollGateway, rows: StubRow[] | null, later: LaterPay, pay: ThisPay, finalPay: boolean): Promise<Problem[]> {
  const sent = await sentRuns(gateway, rows, later);
  const periods = new Map((rows ?? []).map((r) => [r.stub.stubId, r.stub]));
  return later.standing.flatMap((s) => {
    const when = formatDate(s.payday);
    const period = periods.get(s.stubId);
    if (sent === null || !period) return [problem("LATER_PAYCHECK", `Their paycheck for ${when} is already made.`, "Check with a pay manager that it does not pay for the same days, and whether it was paid.", pay.staffId)];
    const unpaid = !sent.has(s.runId);
    const out: Problem[] = [];
    if (period.periodStart <= pay.periodEnd && period.periodEnd >= pay.periodStart) {
      out.push(problem("MAY_PAY_TWICE", `Their paycheck for ${when} covers some of the same days and ${unpaid ? "has not been paid yet" : "was already paid"}.`, unpaid ? "Leave those hours out here, or cancel that payroll, so they are not paid twice." : "Check that these hours are not in it, so they are not paid twice.", pay.staffId));
    }
    if (finalPay && unpaid) {
      out.push(problem("LATER_PAYCHECK_UNPAID", `Their paycheck for ${when} is made but not paid yet. If the clinic ended the job, that pay is owed now too.`, "Give them a check for it today, and do not also send it to the bank.", pay.staffId));
    }
    return out;
  });
}

export interface CountedPay {
  inputs: CalcInputs;
  warnings: Problem[];
  /** What the database compares when the paystub is stored. Null for a kind that has no such list. */
  recalculatedStubIds: string[] | null;
}
/** Final pay dated on or before pay that was already worked out: counts that pay, or refuses. Any other run comes back as it was. */
export async function countLaterPay(gateway: PayrollGateway, inputs: CalcInputs, payManager: boolean, today: string): Promise<CountedPay> {
  const { content, kind, laterStubs } = inputs;
  if (kind !== "FINAL_PAY") return { inputs, warnings: [], recalculatedStubIds: null };
  const person = inputs.staff.find((s) => s.staffId === inputs.request.staffId);
  if (laterStubs.length === 0 || content.payday === null || !person) return { inputs, warnings: [], recalculatedStubIds: [] };
  const pay: ThisPay = { staffId: person.staffId, payday: content.payday, periodStart: content.period.starts_on, periodEnd: content.period.ends_on };
  const later = laterPay(laterStubs, pay.payday);
  const rows = payManager ? await gateway.stubsForYear(Number(pay.payday.slice(0, 4))) : null;
  const counting = (add: LaterPay["withAll"]): CalcInputs => ({ ...inputs, staff: [{ ...person, yearToDate: add(person.yearToDate), denverOpt: later.denverOpt(person.denverOpt) }] });
  const all = counting(later.withAll);
  const [a, b] = explain("CANNOT_CALCULATE", () => [counting(later.withQuarter), all].map((i) => planRun(i, today).plan.payInputs.map(calculatePlanned)));
  const limits = a.length === 1 && b.length === 1 ? limitsCrossed(a[0], b[0], person.yearToDate, later) : [];
  if (limits.length > 0) {
    const p = await crossesLimit(gateway, rows, limits, later, person.staffId, true);
    throw new Refusal(409, "CROSSES_YEARLY_LIMIT", "This final pay cannot be worked out here.", [{ code: p.code, message: `${p.message} ${p.fix}`, about: p.about }]);
  }
  return { inputs: all, warnings: await laterWarnings(gateway, rows, later, pay, true), recalculatedStubIds: later.stubIds };
}
