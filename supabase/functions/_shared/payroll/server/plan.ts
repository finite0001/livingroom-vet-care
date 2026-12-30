// Picks the planner in runs/ for the run's kind and hands it the stored facts.
// For a run that is not the regular one, `content.request` holds what the
// person entered and an approver saw; tax forms, totals and settings always
// come from the database.

import type { EarningLine, EmployeeTaxProfile, EmployerTaxSettings } from "../contract.ts";
import { EARNING_KINDS } from "../contract.ts";
import type { BonusWeek, ExtraPayPerson, PaymentSpeed, RunPlan, StaffForRun, WorkPeriod } from "../runs/index.ts";
import { deductionsMissing, planExtraPayRun, planFinalPay, planFirstPay, planOffCycleRun, planRegularRun } from "../runs/index.ts";
import { exemptW4RenewBy } from "../tax/index.ts";
import { bankCalendar } from "./calendar.ts";
import type { CalcInputs } from "./db.ts";
import { earningsFromRun, paidStaff } from "./earnings.ts";
import type { RefusalItem } from "./http.ts";
import { Refusal } from "./http.ts";
import type { Check } from "./shape.ts";
import { amount, anyText, cents, count, day, flag, list, maybe, oneOf, orNull, row, shape, uuid } from "./shape.ts";

export const earning = shape<EarningLine>({ kind: oneOf(EARNING_KINDS), hours: orNull(amount), cents, rateCents: maybe(count) });
const workPeriod = shape<WorkPeriod>({ periodStart: day, periodEnd: day, regular: flag });
const speed: Check<PaymentSpeed> = (v, p) =>
  row(v, p).method === "CHECK" ? { method: "CHECK" } : shape<{ method: "ACH"; bankingDaysNeeded: number }>({ method: oneOf(["ACH"] as const), bankingDaysNeeded: count })(v, p);
/** The database leaves out a reimbursement of nothing. */
const reimbursement: Check<number> = (v, p) => (v === undefined || v === null ? 0 : count(v, p));

const offCycle = shape({
  reason: oneOf(["FIX_MISTAKE", "EXTRA_PAY", "OTHER"] as const), otherType: orNull(oneOf(["REIMBURSEMENT", "ADVANCE", "MISSED_WAGES"] as const)), name: orNull(anyText),
  workPeriod, paymentSpeed: speed, applyBenefits: maybe(flag), applyOtherDeductions: maybe(flag), advanceAgreementSigned: maybe(flag),
  people: list(shape({ staffId: uuid, earnings: list(earning), reimbursementCents: reimbursement, garnishmentCents: orNull(count) })),
});
const payAmount: Check<ExtraPayPerson["amount"]> = shape({ kind: oneOf(["GROSS", "NET"] as const), cents: count });
const bonusWeek = shape<BonusWeek>({ weekStart: day, hourlyRateCents: amount, totalHoursWorked: amount, overtimeHours: amount, federalOvertimeHours: amount, bonusCents: maybe(count) });
const extraPay = shape({
  payType: oneOf(["BONUS", "COMMISSION"] as const), discretionary: flag, taxMethod: maybe(oneOf(["AGGREGATE", "FLAT"] as const)),
  bonusAllocation: maybe(oneOf(["BY_WEEK", "EQUAL_PER_WEEK", "EQUAL_PER_HOUR"] as const)), name: orNull(anyText), workPeriod, paymentSpeed: speed,
  people: list(shape({ staffId: uuid, amount: payAmount, earnsOvertime: flag, weeks: maybe(list(bonusWeek)), garnishmentCents: orNull(count) })),
});
const finalPay = shape({
  staffId: uuid, separation: oneOf(["EMPLOYER_ENDED", "EMPLOYEE_ENDED"] as const), lastDayWorked: day, nextRegularPayday: day, unpaidEarnings: list(earning),
  vacation: orNull(shape({ hours: amount, hourlyRateCents: count })), reimbursementCents: reimbursement, paymentSpeed: speed,
  applyBenefits: maybe(flag), applyOtherDeductions: maybe(flag), garnishmentCents: orNull(count),
});
const firstPay = shape({
  staffId: uuid, startDate: day, newHireReported: flag,
  pay: (v, p) =>
    row(v, p).kind === "SALARY"
      ? shape({ kind: oneOf(["SALARY"] as const), periodSalaryCents: count, method: maybe(oneOf(["WORKDAYS", "CALENDAR_DAYS"] as const)), workWeekdays: maybe(list(count)) })(v, p)
      : shape({ kind: oneOf(["HOURLY"] as const), earnings: list(earning) })(v, p),
});

/** An exempt W-4 from an earlier year stops counting after the renewal day. */
const exemptionEnded = ({ w4 }: EmployeeTaxProfile, payday: string): boolean =>
  w4.exempt && w4.signedOn.slice(0, 4) < payday.slice(0, 4) && payday > exemptW4RenewBy(Number(payday.slice(0, 4)));
/** With no earlier form to go by, tax is withheld as for a single person who entered nothing else. */
const withoutExemption = (profile: EmployeeTaxProfile): EmployeeTaxProfile => ({
  ...profile,
  w4: {
    version: "2020_OR_LATER", filingStatus: "SINGLE_OR_MFS", step2Checkbox: false, step3CreditsCents: 0, step4aOtherIncomeCents: 0, step4bDeductionsCents: 0, step4cExtraCents: 0,
    exempt: false, signedOn: profile.w4.signedOn,
  },
});
function endedExemptions(inputs: CalcInputs, staffIds: string[]): RefusalItem[] {
  const names = paidStaff(inputs.content);
  return inputs.staff.filter((s) => staffIds.includes(s.staffId) && s.profile.value && exemptionEnded(s.profile.value, inputs.content.payday!)).map((s) => ({
    code: "W4_EXEMPTION_ENDED", about: s.staffId,
    message: `${names.get(s.staffId) ?? "This person"}'s exempt W-4 was not renewed for ${inputs.content.payday!.slice(0, 4)}, so tax is withheld as single with no other entries. Collect a new W-4, or enter an earlier one that did not claim exempt.`,
  }));
}

export interface BuiltPlan {
  plan: RunPlan;
  /** Everyone who must end up with exactly one paystub. */
  staffIds: string[];
  warnings: RefusalItem[];
  /** Overtime owed on promised bonuses, which the approved gross leaves out. */
  topUpCents: number;
}

/** Only for kinds that make paychecks. Refuses when setup is missing or the planner says no. */
export function planRun(inputs: CalcInputs, today: string): BuiltPlan {
  const built = build(inputs, today);
  if (built.plan.ok) return { topUpCents: 0, ...built, warnings: [...built.plan.warnings.map((w) => ({ code: w.code, message: w.message, about: w.about })), ...(built.warnings ?? []), ...endedExemptions(inputs, built.staffIds)] };
  const problems = built.plan.blocks.map((b): RefusalItem => ({ code: b.code, message: b.fix ? `${b.message} ${b.fix}` : b.message, about: b.about }));
  throw new Refusal(409, "CANNOT_CALCULATE", "This run cannot be paid yet. Fix each item, then try again.", problems);
}

function build(inputs: CalcInputs, today: string): Omit<BuiltPlan, "warnings" | "topUpCents"> & Partial<BuiltPlan> {
  const { content, kind, request } = inputs;
  const payday = content.payday;
  if (payday === null) throw new Refusal(409, "PAYDAY_MISSING", "Choose a payday for this run first.");
  const names = paidStaff(content);
  const label = (staffId: string) => names.get(staffId) ?? "This person";
  const stored = (staffId: string) => inputs.staff.find((s) => s.staffId === staffId)!;
  const period = { periodStart: content.period.starts_on, periodEnd: content.period.ends_on };
  const calendar = bankCalendar();

  if (kind === "REGULAR") {
    const { staff, problems, warnings, topUpCents } = earningsFromRun(content);
    const { employer, person } = readySetup(inputs, staff.map((s) => s.staffId), label);
    if (problems.length > 0) throw new Refusal(409, "CANNOT_CALCULATE", "Some pay cannot be worked out yet. Fix each item, save these hours again, then approve them.", problems);
    const plan = planRegularRun({ ...period, payday, employer, staff: staff.map((s) => ({ ...person(s.staffId), earnings: s.earnings, reimbursementCents: s.reimbursementCents })) });
    return { plan, staffIds: staff.map((s) => s.staffId), warnings, topUpCents };
  }
  if (kind === "OFF_CYCLE") {
    const r = offCycle(request, "request");
    const staffIds = r.people.map((p) => p.staffId);
    const { employer, person } = readySetup(inputs, staffIds, label);
    const plan = planOffCycleRun({
      ...r, payday, today, employer, bankCalendar: calendar,
      fixes: inputs.correctsRunId === null ? null : { runId: inputs.correctsRunId, stubIds: content.corrects_stub_ids },
      people: r.people.map((p) => ({ ...person(p.staffId), earnings: p.earnings, reimbursementCents: p.reimbursementCents, garnishmentCents: p.garnishmentCents, lastRegularPay: stored(p.staffId).lastRegularPay })),
    });
    return { plan, staffIds };
  }
  if (kind === "EXTRA_PAY") {
    const r = extraPay(request, "request");
    const staffIds = r.people.map((p) => p.staffId);
    const { employer, person } = readySetup(inputs, staffIds, label);
    const plan = planExtraPayRun({
      ...r, payday, today, employer, bankCalendar: calendar,
      // Whether the flat bonus rate is allowed comes from stored paystubs, never from the request.
      people: r.people.map((p) => ({ ...p, ...person(p.staffId), incomeTaxWithheldFromRegularWagesThisOrLastYear: stored(p.staffId).hadIncomeTaxWithheld, lastRegularPay: stored(p.staffId).lastRegularPay })),
    });
    return { plan, staffIds };
  }
  if (kind === "FINAL_PAY") {
    const { staffId, ...r } = finalPay(request, "request");
    const { employer, person } = readySetup(inputs, [staffId], label);
    return { plan: planFinalPay({ ...r, ...period, person: person(staffId), payday, today, employer, bankCalendar: calendar, lastRegularPay: stored(staffId).lastRegularPay }), staffIds: [staffId] };
  }
  if (kind === "FIRST_PAY") {
    const { staffId, ...r } = firstPay(request, "request");
    const { employer, person } = readySetup(inputs, [staffId], label);
    return { plan: planFirstPay({ ...r, ...period, person: person(staffId), payday, employer }), staffIds: [staffId] };
  }
  throw new Refusal(409, "KIND_NOT_READY", "This kind of pay run does not make paychecks.");
}

/** Refuses with every missing item at once: what is missing, and for whom. */
function readySetup(inputs: CalcInputs, staffIds: string[], label: (id: string) => string): { employer: EmployerTaxSettings; person: (staffId: string) => StaffForRun } {
  const { payday } = inputs.content;
  const problems: RefusalItem[] = inputs.setupChecks.some((c) => c.staffId === null)
    ? [] // the database named them more exactly
    : inputs.employer.missing.map((what) => ({ code: "EMPLOYER_SETUP_MISSING", message: `Employer tax setup needs ${what}.`, about: null }));
  const people = new Map<string, StaffForRun>();
  if (staffIds.length === 0) throw new Refusal(409, "NOBODY_TO_PAY", "There is nobody to pay in this run.");
  if (new Set(staffIds).size !== staffIds.length) throw new Refusal(409, "LISTED_TWICE", "Someone is listed twice in this run. Fix that first.");
  for (const staffId of staffIds) {
    const found = inputs.staff.find((s) => s.staffId === staffId);
    const profile = found?.profile.value;
    if (!found || !profile) {
      const missing = found?.profile.missing ?? ["a tax form record"];
      problems.push({ code: "TAX_FORM_MISSING", message: `${label(staffId)} needs ${missing.join(" and ")}.`, about: staffId });
      continue;
    }
    if (profile.staffId !== staffId) throw new Refusal(409, "WRONG_TAX_FORM", "A tax form is filed under the wrong person. Nothing was calculated.");
    if (found.regularDeductions === null && !inputs.setupChecks.some((c) => c.staffId === staffId && c.code.startsWith("DEDUCTIONS_"))) {
      problems.push({ code: "DEDUCTIONS_MISSING", message: deductionsMissing(label(staffId)), about: staffId });
    }
    people.set(staffId, { staffId, label: label(staffId), profile: payday !== null && exemptionEnded(profile, payday) ? withoutExemption(profile) : profile, yearToDate: found.yearToDate, regularDeductions: found.regularDeductions ?? [], denverOpt: found.denverOpt });
  }
  // The database runs its own setup checks. Keep any that ours did not already name.
  for (const c of inputs.setupChecks) {
    if (c.staffId !== null && !people.has(c.staffId)) continue;
    problems.push({ code: c.code, message: c.message, about: c.staffId });
  }
  if (problems.length > 0 || !inputs.employer.value) throw new Refusal(409, "SETUP_MISSING", "Payroll setup is not finished. Add what is missing, then try again.", problems);
  return { employer: inputs.employer.value, person: (id) => people.get(id)! };
}
