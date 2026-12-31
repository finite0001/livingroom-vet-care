// Pay made outside this system: what was typed in is checked against the
// person's tax forms and totals, and the paystub is made here. Only that
// paystub is ever frozen. No payment is created.

import type { Deduction, DenverOptInput, EarningLine, TaxAmount, TaxCode } from "../contract.ts";
import { TAX_CODES } from "../contract.ts";
import type { ExternalPayPlan } from "../runs/index.ts";
import { filingTasks, planExternalPay, problem, runRulesFor } from "../runs/index.ts";
import type { PlanExternalPayResponse, SavedPlanResponse } from "./api-types.ts";
import type { Body, PayrollRequest } from "./http.ts";
import { explain, onlyKeys, Refusal, requireId } from "./http.ts";
import { stableId } from "./ids.ts";
import { crossesLimit, laterPay, laterRows, laterWarnings, limitsCrossed } from "./later-pay.ts";
import { checkPaydays, hasTables } from "./law.ts";
import { earning } from "./plan.ts";
import { expectedIn, requireSamePlan, summaryOf } from "./plan-check.ts";
import type { Check } from "./shape.ts";
import { cents, count, day, flag, list, maybe, oneOf, orNull, shape, ShapeError, text, uuid } from "./shape.ts";

interface Entered {
  staffId: string;
  why: "BEFORE_GO_LIVE" | "HAND_WRITTEN_CHECK";
  reference: string | null;
  payday: string;
  periodStart: string;
  periodEnd: string;
  earnings: EarningLine[];
  deductions: Deduction[];
  reimbursementCents: number;
  employeeTaxesWithheld: TaxAmount[];
  netPaidCents: number;
  taxesAlreadyDeposited: boolean;
  denverOpt: DenverOptInput | null;
  reason: string | null;
}
const taxCode = oneOf<TaxCode>(TAX_CODES);
const entered: Check<Entered> = shape<Entered>({
  staffId: uuid, why: oneOf(["BEFORE_GO_LIVE", "HAND_WRITTEN_CHECK"] as const), reference: orNull(text), payday: day, periodStart: day, periodEnd: day, earnings: list(earning),
  deductions: list(shape<Pick<Deduction, "kind" | "label" | "cents" | "lowers">>({ kind: oneOf(["RETIREMENT_PRETAX", "HEALTH_PRETAX", "GARNISHMENT", "OTHER_POSTTAX"] as const), label: text, cents: count, lowers: list(taxCode) })),
  reimbursementCents: count, employeeTaxesWithheld: list(shape<TaxAmount>({ code: taxCode, cents })), netPaidCents: count, taxesAlreadyDeposited: flag,
  denverOpt: orNull(shape<DenverOptInput>({
    denverEarningsThisPaycheckCents: count, denverEarningsEarlierThisMonthCents: count, alreadyTakenThisMonth: flag,
    employeeCoveredByOtherEmployer: maybe(flag), employerAlreadyPaidThisMonth: maybe(flag),
  })),
  reason: orNull(text),
});
const KEYS = ["staffId", "why", "reference", "payday", "periodStart", "periodEnd", "earnings", "deductions", "reimbursementCents", "employeeTaxesWithheld", "netPaidCents", "taxesAlreadyDeposited", "denverOpt", "reason"];

function enteredIn(body: Body): Entered {
  onlyKeys(body, ["mode", "runId", "expected", ...KEYS]);
  try {
    const found = entered({ reimbursementCents: 0, ...body }, "request");
    const notes = [found.reference, found.reason, ...found.deductions.map((d) => d.label)].join(" ");
    if (notes.length <= 600 && !/\d{9,}|\d{3}[- ]\d{2}[- ]\d{4}/.test(notes)) return found;
  } catch (error) {
    if (!(error instanceof ShapeError)) throw error;
  }
  throw new Refusal(400, "BAD_REQUEST", "Check the pay entered. Use a check number, never an account or Social Security number.");
}

async function work({ body, caller, today }: PayrollRequest): Promise<{ answer: PlanExternalPayResponse; entry: Entered; recalculatedStubIds: string[] }> {
  const runId = requireId(body, "runId");
  const entry = enteredIn(body);
  const { gateway } = caller;
  if (entry.payday > today) throw new Refusal(400, "BAD_REQUEST", "Pay made outside payroll must already have been paid.");
  if (!hasTables(entry.payday)) throw new Refusal(409, "TAX_YEAR_NOT_READY", (await checkPaydays(gateway, [entry.payday], today)).refusals.join(" "));
  const year = Number(entry.payday.slice(0, 4));
  const [facts, rows, ledger, law] = await Promise.all([gateway.externalFacts(entry.staffId, entry.payday), gateway.stubsForYear(year), gateway.ledger(year), checkPaydays(gateway, [entry.payday], today)]);
  const missing = [...facts.profile.missing, ...facts.employer.missing];
  if (!facts.profile.value || !facts.employer.value) {
    throw new Refusal(409, "SETUP_MISSING", "Payroll setup is not finished. Add what is missing, then try again.", missing.map((what) => ({ code: "SETUP_MISSING", message: `Payroll setup needs ${what}.`, about: null })));
  }
  const { staffId, why, reason: _reason, ...paid } = entry;
  const profile = facts.profile.value;
  const employer = facts.employer.value;
  // It may be dated before pay that was already worked out. Then the whole year is counted, so the year still comes out exact.
  const later = laterPay(laterRows(rows, { ...entry, runId }), entry.payday);
  const planWith = (add: typeof later.withAll): ExternalPayPlan => explain("CANNOT_PLAN", () => planExternalPay({
    ...paid, reason: why, employer, goLiveDate: facts.firstPayday ?? today, runId, recordId: stableId("external", runId, staffId),
    person: { staffId, label: "this person", profile, yearToDate: add(facts.yearToDate), regularDeductions: [], denverOpt: later.denverOpt(entry.denverOpt) },
  }));
  const plan = planWith(later.withAll);
  const quarter = later.standing.length > 0 ? planWith(later.withQuarter) : plan;
  const limits = plan.record && quarter.record ? limitsCrossed(quarter.record, plan.record, facts.yearToDate, later) : [];
  // Its returns may be in already, and this pay belongs on them.
  const amended = plan.record ? filingTasks([{ stub: plan.record }], ledger.filed, runRulesFor(entry.payday)).filter((t) => t.kind === "AMENDED_FILING") : [];
  const blocks = [
    ...plan.blocks,
    ...(limits.length > 0 ? [await crossesLimit(gateway, rows, limits, later, staffId, false)] : []),
    ...law.refusals.map((refusal) => problem("TAX_YEAR_NOT_READY", refusal, "Finish the year's list, then try again.")),
  ];
  const ok = plan.ok && blocks.length === 0 && plan.record !== null;
  return {
    entry,
    recalculatedStubIds: later.stubIds,
    answer: {
      status: "PLAN", stored: false, runId, ok, name: plan.name, payday: entry.payday, steps: plan.steps, questions: plan.questions, blocks, differences: plan.differences, afterwards: [...plan.afterwards, ...amended],
      warnings: [...plan.warnings, ...await laterWarnings(gateway, rows, later, entry, false), ...law.warnings.map((w) => problem("TAX_LAW", w, "Check the official source and record a review."))],
      record: ok ? plan.record : null, expected: ok ? summaryOf(entry.payday, [{ stub: plan.record! }]) : null,
    },
  };
}

export const planExternal = async (request: PayrollRequest): Promise<PlanExternalPayResponse> => (await work(request)).answer;

export async function saveExternal(request: PayrollRequest): Promise<SavedPlanResponse> {
  const seen = expectedIn(request.body);
  const { entry, answer, recalculatedStubIds } = await work(request);
  if (!answer.expected || !answer.record) {
    throw new Refusal(409, "CANNOT_SAVE", "This pay cannot be recorded yet. Fix each item, then try again.", answer.blocks.map((b) => ({ code: b.code, message: b.fix ? `${b.message} ${b.fix}` : b.message, about: b.about })));
  }
  requireSamePlan(seen, answer.expected);
  const { actorId, gateway } = request.caller;
  await gateway.planFreeze({
    id: answer.runId, actorId, kind: "EXTERNAL_PAY",
    data: {
      payday: entry.payday, period: { starts_on: entry.periodStart, ends_on: entry.periodEnd }, reason: entry.reason ?? "",
      request: { records: [{ stub: answer.record }], recalculatedStubIds, taxesAlreadyDeposited: entry.taxesAlreadyDeposited, why: entry.why, reference: entry.reference },
    },
  });
  return { status: "SAVED", stored: true, runId: answer.runId, kind: "EXTERNAL_PAY", planHash: answer.expected.planHash };
}
