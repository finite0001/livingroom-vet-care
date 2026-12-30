// payroll-calculate: works out taxes, take-home pay and what is owed for one
// run. PREVIEW works on a frozen run and stores nothing. CALCULATE needs an
// approved run and stores every paystub and liability in one database call.
// Asking twice gives the same answer: record ids are derived from the run, and
// a run that is already stored is read back, never worked out again.
// Nothing is worked out for a payday whose year of tax law is not checked and
// signed (law.ts); a preview says so and still shows the figures.
// PLAN_CORRECTION works out a fix for an earlier run and stores nothing. An
// unsigned year for any payday on its records stops the plan. SAVE_CORRECTION and
// SAVE_EXTERNAL_PAY work it out again here and freeze the server's own paystubs;
// what the browser sends is only compared with them.
//
// A run dated before pay that was already worked out for the same people is
// refused: that later paycheck counted wages this one would change. Final pay and
// pay made outside may be, because they count that later pay (later-pay.ts).

import type { Agency, Liability, Paystub, TaxCode } from "../contract.ts";
import { AGENCY_OF, EMPLOYEE_TAX_CODES, EMPLOYER_TAX_CODES } from "../contract.ts";
import { yearsWithAllTables } from "../lawwatch/tables.ts";
import { calculatePlanned } from "../runs/index.ts";
import { liabilitiesFor, returnPeriodEndFor } from "../schedule/index.ts";
import { runAccess } from "./access.ts";
import type { CalculatedRun, CalculateResponse, PlanCorrectionResponse, PlanExternalPayResponse, SavedPlanResponse } from "./api-types.ts";
import { checkWithholding } from "./contractors.ts";
import { planCorrection, saveCorrection } from "./corrections.ts";
import type { CalcInputs, PayrollGateway } from "./db.ts";
import { paidStaff } from "./earnings.ts";
import { planExternal, saveExternal } from "./external-pay.ts";
import type { Body, PayrollCaller, PayrollDependencies, PayrollRequest, RefusalItem } from "./http.ts";
import { createPayrollHandler, explain, onlyKeys, Refusal, requireId, requirePayManager } from "./http.ts";
import { stableId } from "./ids.ts";
import { countLaterPay } from "./later-pay.ts";
import { checkPaydays, tablesOf } from "./law.ts";
import { planRun } from "./plan.ts";

const total = (values: number[]) => values.reduce((a, b) => a + b, 0);

type Checked = Pick<CalcInputs, "runId" | "kind" | "content" | "backupWithholdingCents"> & Partial<Pick<CalcInputs, "canceledPayments">> & { staff: Pick<CalcInputs["staff"][number], "staffId" | "reimbursementCents">[] };
/** Corrections and outside pay store finished paystubs. A correction may carry several paydays and amounts below zero. */
const finished = (kind: CalcInputs["kind"]) => kind === "FIX_MISTAKE" || kind === "EXTERNAL_PAY";
const contractors = (kind: CalcInputs["kind"]) => kind === "US_CONTRACTOR" || kind === "NON_US_CONTRACTOR";
/** Runs that owe backup withholding of their own: contractor runs, and a correction that takes contractor payments back. */
const withholds = (inputs: Checked) => contractors(inputs.kind) || (inputs.canceledPayments ?? []).length > 0;
/** The contractor payments a correction was approved to take back. */
function namedPayments({ kind, request }: CalcInputs): string[] {
  const named = kind === "FIX_MISTAKE" ? (request.reversesUnpaid as { paymentIds?: unknown } | undefined)?.paymentIds : undefined;
  return Array.isArray(named) ? named.map(String).sort() : [];
}

/** Every rule the results must meet before anything is stored. Returns codes; an empty list means all hold. */
export function brokenRules(inputs: Checked, staffIds: string[], stubs: Paystub[], liabilities: Liability[], topUpCents = 0): string[] {
  const broken = new Set<string>();
  const { kind } = inputs;
  const { payday, period, estimated_gross_cents: estimate } = inputs.content;
  if (!finished(kind) && (stubs.length !== staffIds.length || staffIds.some((id) => stubs.filter((s) => s.staffId === id).length !== 1))) broken.add("ONE_STUB_EACH");
  if (new Set(stubs.map((s) => s.stubId)).size !== stubs.length) broken.add("STUB_IDS");
  const taxes = new Map<string, number>(); // by payday and tax code
  const add = (map: Map<string, number>, day: string | null, code: TaxCode, cents: number) => map.set(`${day} ${code}`, (map.get(`${day} ${code}`) ?? 0) + cents);
  for (const s of stubs) {
    if (s.runId !== inputs.runId || (kind !== "FIX_MISTAKE" && s.payday !== payday)) broken.add("RUN_DATES");
    if (!finished(kind) && (s.periodStart !== period.starts_on || s.periodEnd !== period.ends_on)) broken.add("RUN_DATES");
    const all = [s.grossCents, s.netCents, s.reimbursementCents, ...[...s.earnings, ...s.deductions, ...s.employeeTaxes, ...s.employerTaxes].map((l) => l.cents)];
    if (!all.every(Number.isSafeInteger)) broken.add("WHOLE_CENTS");
    if (total(s.earnings.map((e) => e.cents)) !== s.grossCents) broken.add("GROSS");
    if (s.grossCents - total(s.employeeTaxes.map((t) => t.cents)) - total(s.deductions.map((d) => d.cents)) + s.reimbursementCents !== s.netCents) broken.add("NET");
    if (kind !== "FIX_MISTAKE" && (s.netCents < 0 || s.grossCents < 0)) broken.add("BELOW_ZERO");
    for (const [lines, codes] of [[s.employeeTaxes, EMPLOYEE_TAX_CODES], [s.employerTaxes, EMPLOYER_TAX_CODES]] as const) {
      if (lines.length !== codes.length || codes.some((c, i) => lines[i].code !== c) || (kind !== "FIX_MISTAKE" && lines.some((l) => l.cents < 0))) broken.add("TAX_LINES");
      for (const l of lines) add(taxes, s.payday, l.code, l.cents);
    }
    if (!finished(kind) && s.reimbursementCents !== inputs.staff.find((p) => p.staffId === s.staffId)?.reimbursementCents) broken.add("REIMBURSEMENTS");
  }
  if (withholds(inputs)) add(taxes, payday, "BACKUP_WH", inputs.backupWithholdingCents);
  const owed = new Map<string, number>();
  const seen = new Set<string>();
  for (const l of liabilities) {
    const key = `${l.payday} ${l.agency}`;
    if (l.runId !== inputs.runId || seen.has(key) || total(l.lines.map((x) => x.cents)) !== l.cents) broken.add("LIABILITIES");
    seen.add(key);
    for (const x of l.lines) {
      if (AGENCY_OF[x.code] !== l.agency) broken.add("LIABILITIES");
      add(owed, l.payday, x.code, x.cents);
    }
  }
  for (const key of new Set([...taxes.keys(), ...owed.keys()])) if ((taxes.get(key) ?? 0) !== (owed.get(key) ?? 0)) broken.add("LIABILITIES");
  if (kind === "REGULAR") {
    // The approver saw this gross, plus the overtime a promised bonus adds. Rounding overtime in parts can move it by a few cents a line, never more.
    const leeway = 3 * (inputs.content.rows.length + inputs.content.lines.length);
    if (estimate !== null && Math.abs(total(stubs.map((s) => s.grossCents)) - topUpCents - estimate) > leeway) broken.add("APPROVED_GROSS");
  }
  return [...broken];
}

function summary(payday: string | null, stubs: Paystub[], liabilities: Pick<Liability, "agency" | "cents">[]): CalculatedRun {
  const side = (key: "employeeTaxes" | "employerTaxes" | "deductions") => total(stubs.flatMap((s) => s[key].map((l) => l.cents)));
  return {
    payday,
    totals: {
      people: new Set(stubs.map((s) => s.staffId)).size,
      grossCents: total(stubs.map((s) => s.grossCents)),
      employeeTaxCents: side("employeeTaxes"),
      deductionCents: side("deductions"),
      reimbursementCents: total(stubs.map((s) => s.reimbursementCents)),
      netCents: total(stubs.map((s) => s.netCents)),
      employerTaxCents: side("employerTaxes"),
    },
    owed: liabilities.map((l) => ({ agency: l.agency, cents: l.cents })),
    people: stubs.map((s) => ({
      staffId: s.staffId, grossCents: s.grossCents, employeeTaxCents: total(s.employeeTaxes.map((t) => t.cents)), deductionCents: total(s.deductions.map((d) => d.cents)),
      reimbursementCents: s.reimbursementCents, netCents: s.netCents, warnings: s.warnings,
      earnings: s.earnings, employeeTaxes: s.employeeTaxes, employerTaxes: s.employerTaxes, deductions: s.deductions.map(({ kind, label, cents }) => ({ kind, label, cents })),
    })),
  };
}

interface Worked {
  stubs: Paystub[];
  staffIds: string[];
  warnings: RefusalItem[];
  topUpCents: number;
}

/** The paystubs of a run that has not been stored yet. */
function workOut(inputs: CalcInputs, today: string): Worked {
  const { kind, runId } = inputs;
  if (kind === "SKIP") throw new Refusal(409, "NOTHING_TO_CALCULATE", "This pay run was skipped, so there is nothing to calculate.");
  if (contractors(kind)) return { stubs: [], staffIds: [], warnings: [], topUpCents: 0 };
  const named = namedPayments(inputs);
  const canceled = inputs.canceledPayments.map((c) => c.paymentId).sort();
  if (named.join("\n") !== canceled.join("\n") || inputs.canceledPayments.some((c) => c.payday !== inputs.content.payday)) {
    throw new Refusal(409, "PAYMENTS_DIFFER", "The contractor payments are not the ones that were approved. Refresh and try again.");
  }
  if (named.length > 0 && inputs.approvedStubs.length === 0) return { stubs: [], staffIds: [], warnings: [], topUpCents: 0 };
  if (finished(kind)) {
    if (inputs.approvedStubs.length === 0) throw new Refusal(409, "NOBODY_TO_PAY", "There are no paychecks in this run.");
    return { stubs: inputs.approvedStubs, staffIds: [], warnings: [], topUpCents: 0 };
  }
  const { plan, staffIds, warnings, topUpCents } = planRun(inputs, today);
  const names = paidStaff(inputs.content);
  const stubs = plan.payInputs.map((p): Paystub => {
    const { staffId } = p.input;
    try {
      return { ...calculatePlanned(p), runId, stubId: stableId("stub", runId, staffId) };
    } catch (error) {
      const why = error instanceof Error && error.constructor === Error ? error.message : "Something went wrong.";
      throw new Refusal(409, "CANNOT_CALCULATE", "One paycheck could not be worked out. Nothing was stored.", [{ code: "PAYCHECK", message: `${names.get(staffId) ?? "This person"}: ${why}`, about: staffId }]);
    }
  });
  return { stubs, staffIds, warnings, topUpCents };
}

/** Paydays the run's law check covers: its own, and every one on a finished paystub. */
export const paydaysOf = (payday: string | null, stubs: Paystub[]): string[] => [...new Set([...(payday === null ? [] : [payday]), ...stubs.map((s) => s.payday)])].sort();

/** Someone who is not a pay manager reads a run's paystubs with its payments: the database shows them only the run they approve. */
async function storedStubs(gateway: PayrollGateway, actorId: string, payManager: boolean, runId: string, year: number): Promise<Paystub[]> {
  return payManager ? gateway.stubsForRun(runId, year) : (await gateway.paymentInputs(actorId, runId)).stubs;
}

async function readBack({ gateway, actorId }: PayrollCaller, payManager: boolean, inputs: CalcInputs) {
  const { runId, content } = inputs;
  // Corrections can be filed under more than one payday, always within one year.
  const year = Number((inputs.approvedStubs[0]?.payday ?? content.payday ?? "0").slice(0, 4));
  const noStubs = withholds(inputs) && inputs.approvedStubs.length === 0;
  const stubs = noStubs ? [] : await storedStubs(gateway, actorId, payManager, runId, year);
  if (!noStubs && stubs.length === 0) throw new Refusal(503, "STUBS_NOT_FOUND", "This run is already calculated, but its paystubs could not be read. Try again.");
  const owed = new Map<Agency, number>();
  const add = (code: TaxCode, cents: number) => owed.set(AGENCY_OF[code], (owed.get(AGENCY_OF[code]) ?? 0) + cents);
  for (const l of stubs.flatMap((s) => [...s.employeeTaxes, ...s.employerTaxes])) add(l.code, l.cents);
  if (withholds(inputs)) add("BACKUP_WH", inputs.backupWithholdingCents);
  return summary(content.payday, stubs, [...owed].filter(([, cents]) => cents !== 0).map(([agency, cents]) => ({ agency, cents })));
}

function liabilitiesOf(inputs: CalcInputs, stubs: Paystub[]): Liability[] {
  const { runId, backupWithholdingCents: cents, content: { payday } } = inputs;
  if (withholds(inputs)) {
    if (cents === 0 || payday === null) return [];
    return [{ runId, payday, agency: "IRS_945", returnPeriodEnd: returnPeriodEndFor("IRS_945", payday), lines: [{ code: "BACKUP_WH", cents }], cents }];
  }
  return liabilitiesFor(stubs, { coloradoWithholdingFrequency: inputs.employer.value?.coloradoWithholdingFrequency, denverOptFrequency: inputs.denverOptFrequency ?? undefined });
}

/** One run's figures. `preview` stores nothing. */
export async function calculateRun({ caller, today }: Pick<PayrollRequest, "caller" | "today">, runId: string, preview: boolean): Promise<CalculateResponse> {
  const { payManager, approvedByMe } = await runAccess(caller, runId);
  let inputs = await caller.gateway.calcInputs(caller.actorId, runId);
  if (inputs.runId !== runId) throw new Refusal(409, "WRONG_RUN", "A different run came back. Refresh and try again.");

  if (inputs.written) return { status: "CALCULATED", stored: true, alreadyStored: true, runId, warnings: [], ...await readBack(caller, payManager, inputs) };
  if (!preview && !inputs.approved) throw new Refusal(409, "NOT_APPROVED", "Approve this run before calculating it. Use preview to look at it first.");
  if (!preview && !payManager && !approvedByMe) throw new Refusal(403, "NOT_ALLOWED", "Only a pay manager, or the person who approved this run, can calculate it.");
  if (inputs.orderProblem !== null) throw new Refusal(409, "PAY_OUT_OF_ORDER", `${inputs.orderProblem.replace(/\.$/, "")}.`);

  const { payday } = inputs.content;
  const paydays = inputs.kind === "SKIP" ? [] : paydaysOf(payday, inputs.approvedStubs);
  const lawWarnings: RefusalItem[] = [];
  const law = await checkPaydays(caller.gateway, paydays, today);
  if (law.refusals.length > 0) {
    // Without tables there are no figures to preview.
    if (!preview || paydays.some((d) => !yearsWithAllTables().includes(Number(d.slice(0, 4))))) throw new Refusal(409, "TAX_YEAR_NOT_READY", law.refusals.join(" "));
    lawWarnings.push(...law.refusals.map((message) => ({ code: "TAX_YEAR_NOT_READY", message, about: null, blocking: true })));
  }
  lawWarnings.push(...law.warnings.map((message) => ({ code: "TAX_LAW", message, about: null })));

  checkWithholding(inputs, payday);
  const counted = await countLaterPay(caller.gateway, inputs, payManager, today);
  inputs = counted.inputs;
  const { stubs, staffIds, warnings: runWarnings, topUpCents } = explain("CANNOT_CALCULATE", () => workOut(inputs, today));
  const warnings = [...lawWarnings, ...counted.warnings.map((w) => ({ code: w.code, message: w.fix ? `${w.message} ${w.fix}` : w.message, about: w.about })), ...runWarnings];
  const liabilities = explain("CANNOT_CALCULATE", () => liabilitiesOf(inputs, stubs));
  const broken = brokenRules(inputs, staffIds, stubs, liabilities, topUpCents);
  if (broken.length > 0) {
    const belowZero = broken.includes("BELOW_ZERO");
    throw new Refusal(409, "DOES_NOT_ADD_UP", belowZero ? "Someone's pay comes out below zero. Change the run, then approve it again." : "The results do not add up, so nothing was stored. Ask for help and give these codes.",
      broken.map((code) => ({ code, message: `Check failed: ${code}.`, about: null })));
  }

  const result = summary(payday, stubs, liabilities);
  if (preview) return { status: "PREVIEW", stored: false, notice: "Preview only. Nothing was saved and nobody will be paid from this.", runId, approved: inputs.approved, warnings, ...result };
  const receipt = await caller.gateway.writeStubs({ actorId: caller.actorId, runId, stubs, liabilities, basis: inputs.basis, tables: tablesOf(paydays), recalculatedStubIds: counted.recalculatedStubIds });
  if (receipt.runId !== runId || receipt.stubs !== stubs.length) throw new Refusal(503, "RECEIPT_DIFFERS", "The saved paystubs could not be confirmed. Check the run before trying again.");
  return { status: "CALCULATED", stored: true, alreadyStored: false, runId, receipt: receipt.sha256, warnings, ...result };
}

type Planned = PlanCorrectionResponse | PlanExternalPayResponse | SavedPlanResponse;
const PLANS: Record<string, (request: PayrollRequest) => Promise<Planned>> = {
  PLAN_CORRECTION: planCorrection, SAVE_CORRECTION: saveCorrection, PLAN_EXTERNAL_PAY: planExternal, SAVE_EXTERNAL_PAY: saveExternal,
};
const plannerFor = ({ mode }: Body) => (typeof mode === "string" && Object.hasOwn(PLANS, mode) ? PLANS[mode] : null);

export function createCalculateHandler(deps: PayrollDependencies) {
  return createPayrollHandler("payroll-calculate", deps, async (request): Promise<CalculateResponse | Planned> => {
    const { body, caller } = request;
    const planner = plannerFor(body);
    if (planner) {
      await requirePayManager(caller);
      return await planner(request);
    }
    onlyKeys(body, ["runId", "mode"]);
    const runId = requireId(body, "runId");
    if (body.mode !== "PREVIEW" && body.mode !== "CALCULATE") throw new Refusal(400, "BAD_REQUEST", "Choose preview or calculate.");
    return await calculateRun(request, runId, body.mode === "PREVIEW");
  });
}
