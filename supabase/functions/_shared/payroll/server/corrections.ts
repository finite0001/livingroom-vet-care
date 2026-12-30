// Works out a correction before anyone commits to it. A plan stores nothing and
// pays nothing: the answer is the plan in runs/corrections.ts. Saving one works
// it out again and freezes the paystubs made here as a FIX_MISTAKE run for a
// second person to approve. Figures the browser shows are never stored, only
// compared, and any difference is named.
//
// The database keeps paystubs, not what the tax engine was given. So each
// paycheck is worked out again from its frozen run, and used only when that
// gives the stored paystub to the cent. Otherwise the CPA has to look.

import type { EarningLine, Paystub } from "../contract.ts";
import type {
  ApprovedPaycheck, CorrectionRecord, FixPlan, MinimumWage, NextPaycheck, OriginalRun, PaymentSpeed, Problem, StaffMoney,
} from "../runs/index.ts";
import { planOverpaidFix, planReverseRun, planReverseUnpaid, planReverseUnpaidContractors, planUnderpaidFix, problem } from "../runs/index.ts";
import type { CanceledContractorPayment, PlanCorrectionResponse, SavedPlanResponse } from "./api-types.ts";
import { bankCalendar } from "./calendar.ts";
import type { CalcInputs, PayrollGateway, RunPayments, StubRow } from "./db.ts";
import { paidStaff } from "./earnings.ts";
import type { PayrollRequest } from "./http.ts";
import { explain, onlyKeys, Refusal, requireId } from "./http.ts";
import { stableId } from "./ids.ts";
import { checkPayday, checkPaydays, hasTables } from "./law.ts";
import { canceledSummary, expectedIn, requireSamePlan, summaryOf } from "./plan-check.ts";
import { earning, planRun } from "./plan.ts";
import type { Check } from "./shape.ts";
import { amount, count, day, flag, list, maybe, oneOf, orNull, shape, ShapeError, text, uuid } from "./shape.ts";

interface CorrectedPerson {
  staffId: string;
  earnings?: EarningLine[];
  reimbursementCents?: number;
}
const corrected = shape<CorrectedPerson>({ staffId: uuid, earnings: maybe(list(earning)), reimbursementCents: maybe(count) });
const nextPaycheck = shape<NextPaycheck>({ payday: day, periodStart: day, periodEnd: day, grossCents: count, netBeforeRecoveryCents: count, hoursWorked: orNull(amount) });
const minimumWage = shape<MinimumWage>({ centsPerHour: count, source: text });

function ask<T>(check: Check<T>, value: unknown, message: string): T {
  try {
    return check(value, "request");
  } catch (error) {
    if (error instanceof ShapeError) throw new Refusal(400, "BAD_REQUEST", message);
    throw error;
  }
}

const COMMON = ["mode", "runId", "correctionRunId", "mistake", "reason", "expected"];
const KEYS = {
  UNDERPAID: [...COMMON, "people", "payday", "paymentMethod"],
  OVERPAID: [...COMMON, "people", "method", "repaymentDate", "nextPaycheck", "writtenAgreementOnFile", "writtenAgreementSignedOn", "writtenNoticeGivenOn", "minimumWage"],
  REVERSE_SENT: COMMON,
  REVERSE_UNPAID: [...COMMON, "staffIds", "paymentIds"],
} as const;

/** The kinds whose paychecks can be worked out again from the frozen run. */
const REPEATABLE: readonly CalcInputs["kind"][] = ["REGULAR", "OFF_CYCLE", "EXTRA_PAY", "FINAL_PAY", "FIRST_PAY"];

/** One run worked out again the way it was. The payday is in the past by now, so the planner is told it is that day, and that no bank wait applies. */
function repeat(inputs: CalcInputs): Map<string, Pick<ApprovedPaycheck, "input" | "options" | "fitMethod">> {
  if (!REPEATABLE.includes(inputs.kind) || inputs.content.payday === null) return new Map();
  const request = "paymentSpeed" in inputs.request ? { ...inputs.request, paymentSpeed: { method: "CHECK" } } : inputs.request;
  try {
    const { plan } = planRun({ ...inputs, request, setupChecks: [] }, inputs.content.payday);
    return new Map(plan.payInputs.map((p) => [p.input.staffId, { input: p.input, options: p.options, fitMethod: p.fitMethod }]));
  } catch (error) {
    // Setup or a rule changed since. The caller sends it to the CPA.
    if (error instanceof Refusal || error instanceof ShapeError || (error instanceof Error && error.constructor === Error)) return new Map();
    throw error;
  }
}

interface History {
  /** Paychecks of the run being fixed, by person. */
  originals: Map<string, ApprovedPaycheck>;
  /** Everything of theirs paid later in the year, oldest first. */
  later: Map<string, ApprovedPaycheck[]>;
  blocks: Problem[];
}

async function historyOf(gateway: PayrollGateway, actorId: string, inputs: CalcInputs, rows: StubRow[], staffIds: string[]): Promise<History> {
  const names = paidStaff(inputs.content);
  const out: History = { originals: new Map(), later: new Map(), blocks: [] };
  const cpa = (code: string, message: string, staffId: string) => out.blocks.push(problem(code, `${names.get(staffId) ?? "This person"}: ${message}`, "Send this one to the CPA.", staffId));
  const live = rows.filter((r) => !r.superseded && !r.corrected && r.role !== "REVERSAL");
  const runs = new Map([[inputs.runId, Promise.resolve(inputs)]]);
  const worked = new Map<string, ReturnType<typeof repeat>>();

  const paycheck = async (row: StubRow, staffId: string): Promise<ApprovedPaycheck | null> => {
    const { runId, payday } = row.stub;
    if (!runs.has(runId)) runs.set(runId, gateway.calcInputs(actorId, runId));
    const run = await runs.get(runId)!;
    if (!worked.has(runId)) worked.set(runId, repeat(run));
    const found = worked.get(runId)!.get(staffId);
    if (found) return { ...found, stub: row.stub, label: names.get(staffId) ?? "This person" };
    cpa("CANNOT_REPEAT", `the paycheck of ${payday} was a correction, was paid outside payroll, or its setup has changed, so it cannot be worked out again.`, staffId);
    return null;
  };

  for (const staffId of staffIds) {
    const own = rows.filter((r) => r.stub.runId === inputs.runId && r.stub.staffId === staffId);
    if (own.length !== 1) { cpa("PAYCHECK_NOT_FOUND", "no single paycheck was found in this run.", staffId); continue; }
    if (own[0].corrected) { cpa("ALREADY_CORRECTED", "this paycheck was already corrected.", staffId); continue; }
    const { payday, stubId } = own[0].stub;
    const theirs = live.filter((r) => r.stub.staffId === staffId && r.stub.stubId !== stubId && r.stub.payday >= payday);
    if (theirs.some((r, i) => r.stub.payday === payday || theirs.findIndex((x) => x.stub.payday === r.stub.payday) !== i)) {
      cpa("TWO_ON_ONE_PAYDAY", "they have two paychecks on one payday since then, and which came first is not on record.", staffId);
      continue;
    }
    const original = await paycheck(own[0], staffId);
    const later: ApprovedPaycheck[] = [];
    let whole = original !== null;
    for (const row of theirs.sort((a, b) => (a.stub.payday < b.stub.payday ? -1 : 1))) {
      const p = whole ? await paycheck(row, staffId) : null;
      if (p) later.push(p);
      else whole = false;
    }
    if (!whole) continue;
    out.originals.set(staffId, original!);
    out.later.set(staffId, later);
  }
  return out;
}

/** The planner names new records after the old ones. The database wants plain ids. */
function withIds(plan: FixPlan): Pick<PlanCorrectionResponse, "records" | "payToStaff" | "recoverFromStaff"> {
  const id = (name: string) => stableId("correction", name);
  const money = (list: StaffMoney[]) => list.map((m) => ({ ...m, sourceIds: m.sourceIds.map(id) }));
  return {
    records: plan.records.map((r): CorrectionRecord => ({ ...r, stub: { ...r.stub, stubId: id(r.stub.stubId) } satisfies Paystub })),
    payToStaff: money(plan.payToStaff),
    recoverFromStaff: money(plan.recoverFromStaff),
  };
}

/** Why a payment cannot be taken back, or null when it is still waiting and in no live file. */
function notWaiting({ files }: RunPayments, found: RunPayments["outstanding"][number] | undefined, name: string, about: string): Problem | null {
  if (!found) return problem("ALREADY_PAID", `${name} was already paid, or has nothing waiting in this run.`, "Pick only people whose pay never went out.", about);
  if (found.problem === "RETURNED") return problem("SEND_AGAIN", `${name}'s payment went out and came back.`, "Send it again. It keeps its payday.", about);
  // Approving this voids their check on a list, and the list stands for the others. A deposit cannot be taken out of a bank file.
  if (files.some((f) => f.kind === "BANK_FILE" && f.status === "MADE" && f.items.some((i) => i.payeeId === found.payeeId && !i.void && (found.payeeKind === "STAFF" || i.amountCents === found.amountCents)))) {
    return problem("CANCEL_FILE_FIRST", `${name} is in a direct deposit file that is not marked as sent.`, "If it was not sent to the bank, cancel that file first. Then plan this again.", about);
  }
  return null;
}

/** Contractor payments of one run that never went out. There are no paychecks, only the tax held back. */
async function planUnpaidContractors(
  { caller: { gateway }, today }: PayrollRequest, inputs: CalcInputs, payday: string, ids: string[], answer: Pick<PlanCorrectionResponse, "status" | "stored" | "runId" | "correctionRunId" | "mistake">, reason: string,
): Promise<PlanCorrectionResponse> {
  const { runId } = inputs;
  const canceled = ids.map((paymentId): CanceledContractorPayment => {
    const p = inputs.contractorPayments.find((c) => c.paymentId === paymentId);
    if (p) return { paymentId, contractorId: p.contractorId, name: p.displayName, grossCents: p.grossCents, backupWithholdingCents: p.backupWithholdingCents, netCents: p.netCents };
    const t = inputs.internationalTransfers.find((x) => x.paymentId === paymentId);
    if (!t) throw new Refusal(409, "PAYMENT_NOT_FOUND", "A payment you picked is not in this run. Refresh and try again.");
    const cents = t.currency === "USD" ? t.amountMinorUnits : 0; // in another currency, the dollars are only known from the bank
    return { paymentId, contractorId: t.contractorId, name: t.payeeName, grossCents: cents, backupWithholdingCents: 0, netCents: cents };
  });
  const [payments, state, ledger, journalPosted, law] = await Promise.all([
    gateway.paymentStatuses(runId), gateway.runPayments(runId), gateway.ledger(Number(payday.slice(0, 4))), gateway.journalPosted(runId), checkPaydays(gateway, [payday], today),
  ]);
  const plan = planReverseUnpaidContractors({
    run: { runId, payday, journalPosted, taxDepositsPaid: ledger.depositRunIds.includes(runId), paymentStatuses: payments }, payments: canceled, returnsFiled: ledger.contractorReturnsFiled, today,
  });
  const blocks = [
    ...canceled.map((c) => notWaiting(state, state.outstanding.find((o) => o.payeeKind === "CONTRACTOR" && o.paymentId === c.paymentId), c.name, c.contractorId)).filter((b) => b !== null),
    ...law.refusals.map((refusal) => problem("TAX_YEAR_NOT_READY", refusal, `Finish the "Ready for ${payday.slice(0, 4)}" list, then plan this again.`)),
  ];
  const ok = blocks.length === 0;
  return {
    ...answer, ok, markForCpa: false, name: plan.name, payday, steps: plan.steps, questions: plan.questions, blocks,
    warnings: [...plan.warnings, ...law.warnings.map((w) => problem("TAX_LAW", w, "Check the official source and record a review."))],
    afterwards: ok ? plan.afterwards : [], records: [], canceledPayments: ok ? canceled : [], payToStaff: [], recoverFromStaff: [], recovery: null, taxChange: ok ? plan.taxChange : [],
    expected: ok ? canceledSummary(payday, canceled) : null,
    freeze: ok ? { kind: "FIX_MISTAKE", data: { payday, period: inputs.content.period, request: { records: [], recalculatedStubIds: [], reversesUnpaid: { paymentIds: ids } }, reason, corrects_run_id: runId } } : null,
  };
}

export async function planCorrection(request: PayrollRequest): Promise<PlanCorrectionResponse> {
  const { body, caller, today } = request;
  const { gateway, actorId } = caller;
  const mistake = ask(oneOf(["UNDERPAID", "OVERPAID", "REVERSE_SENT", "REVERSE_UNPAID"] as const), body.mistake, "Choose what went wrong.");
  onlyKeys(body, [...KEYS[mistake]]);
  const runId = requireId(body, "runId");
  const correctionRunId = requireId(body, "correctionRunId");
  if (correctionRunId === runId) throw new Refusal(400, "BAD_REQUEST", "A correction needs its own new id.");
  const reason = ask(orNull(text), body.reason, "Type a short reason.")?.trim() ?? "";
  // It goes into the audit log, so it must not carry a number.
  if (reason.length > 300 || /\d{5,}|\d{3}[- ]\d{2}[- ]\d{4}/.test(reason)) throw new Refusal(400, "BAD_REASON", "Give the reason in a few words, without any account numbers.");
  const corrects = mistake === "UNDERPAID" || mistake === "OVERPAID";
  const people = !corrects ? [] : ask(list(corrected), body.people, "Enter what each person should have been paid.");
  if (corrects && (people.length === 0 || new Set(people.map((p) => p.staffId)).size !== people.length)) throw new Refusal(400, "BAD_REQUEST", "Pick each person once.");
  if (mistake === "OVERPAID" && people.length !== 1) throw new Refusal(400, "BAD_REQUEST", "Fix an overpayment for one person at a time.");
  const unpaid = {
    staffIds: ask(maybe(list(uuid)), body.staffIds, "Pick the people whose pay never went out."),
    paymentIds: ask(maybe(list(text)), body.paymentIds, "Pick the payments that never went out."),
  };
  if (mistake === "REVERSE_UNPAID") {
    const picked = unpaid.staffIds ?? unpaid.paymentIds ?? [];
    if ((unpaid.staffIds && unpaid.paymentIds) || picked.length === 0 || new Set(picked).size !== picked.length) throw new Refusal(400, "BAD_REQUEST", "Pick each person whose pay never went out, once.");
    if (reason === "") throw new Refusal(400, "BAD_REASON", "Type a short reason.");
  }
  const answers = {
    payday: ask(orNull(day), body.payday, "Pick a payday."),
    paymentMethod: ask(oneOf(["ACH", "CHECK"] as const), body.paymentMethod ?? "ACH", "Choose bank deposit or check."),
    method: ask(oneOf(["NEXT_PAYCHECK", "REPAYMENT"] as const), body.method ?? "NEXT_PAYCHECK", "Choose how the money comes back."),
    repaymentDate: ask(orNull(day), body.repaymentDate, "Enter the repayment date."),
    nextPaycheck: ask(orNull(nextPaycheck), body.nextPaycheck, "Check the details of the next paycheck."),
    writtenAgreementOnFile: ask(maybe(flag), body.writtenAgreementOnFile, "Say whether the agreement is signed.") ?? false,
    writtenAgreementSignedOn: ask(orNull(day), body.writtenAgreementSignedOn, "Enter the date on the signed agreement."),
    writtenNoticeGivenOn: ask(orNull(day), body.writtenNoticeGivenOn, "Enter the date of the written notice."),
    minimumWage: ask(orNull(minimumWage), body.minimumWage, "Enter the minimum wage and where it comes from."),
  };
  if (answers.writtenAgreementSignedOn !== null && answers.writtenAgreementSignedOn > today) throw new Refusal(400, "BAD_REQUEST", "The signed agreement cannot be dated in the future.");
  if (answers.writtenNoticeGivenOn !== null && answers.writtenNoticeGivenOn > today) throw new Refusal(400, "BAD_REQUEST", "The written notice cannot be dated in the future.");

  const inputs = await gateway.calcInputs(actorId, runId);
  if (inputs.runId !== runId) throw new Refusal(409, "WRONG_RUN", "A different run came back. Refresh and try again.");
  const { payday, period } = inputs.content;
  if (!inputs.approved || !inputs.written || payday === null) throw new Refusal(409, "NOT_CALCULATED", "Only a run that was approved and calculated can be corrected.");
  const answer = { status: "PLAN" as const, stored: false as const, runId, correctionRunId, mistake };
  if (mistake === "REVERSE_UNPAID") {
    if (inputs.kind === "FIX_MISTAKE" || inputs.kind === "EXTERNAL_PAY") throw new Refusal(409, "NOT_THIS_RUN", "Pay in a correction, or pay made outside, cannot be taken back this way.");
    if (inputs.kind === "US_CONTRACTOR" || inputs.kind === "NON_US_CONTRACTOR") {
      if (!unpaid.paymentIds) throw new Refusal(400, "PICK_PAYMENTS", "This is a contractor run. Pick the payments that never went out.");
      return await planUnpaidContractors(request, inputs, payday, unpaid.paymentIds, answer, reason);
    }
    if (!unpaid.staffIds) throw new Refusal(400, "PICK_PEOPLE", "This is a payroll for staff. Pick the people whose pay never went out.");
  }
  if (["SKIP", "US_CONTRACTOR", "NON_US_CONTRACTOR"].includes(inputs.kind)) throw new Refusal(409, "NO_PAYCHECKS", "This run has no paychecks to correct.");
  const year = Number(payday.slice(0, 4));
  const [rows, payments, ledger, journalPosted] = await Promise.all([gateway.stubsForYear(year), gateway.paymentStatuses(runId), gateway.ledger(year), gateway.journalPosted(runId)]);
  const ofRun = rows.filter((r) => r.stub.runId === runId);
  if (ofRun.length === 0) throw new Refusal(503, "STUBS_NOT_FOUND", "The paystubs of this run could not be read. Try again.");
  if (ofRun.some((r) => r.superseded)) throw new Refusal(409, "RUN_REVERSED", "This run was already reversed.");

  const run: OriginalRun = { runId, payday, journalPosted, taxDepositsPaid: ledger.depositRunIds.includes(runId), paymentStatuses: payments };
  const staffIds = mistake === "REVERSE_SENT" ? [...new Set(ofRun.map((r) => r.stub.staffId))] : mistake === "REVERSE_UNPAID" ? unpaid.staffIds! : people.map((p) => p.staffId);
  if (mistake === "REVERSE_UNPAID") {
    const state = await gateway.runPayments(runId);
    const names = paidStaff(inputs.content);
    const waiting = staffIds.map((id) => notWaiting(state, state.outstanding.find((o) => o.payeeKind === "STAFF" && o.payeeId === id), names.get(id) ?? "This person", id)).filter((b) => b !== null);
    if (waiting.length > 0) {
      return {
        ...answer, ok: false, markForCpa: false, name: `Take back pay of ${payday} that never went out`, payday, steps: [], questions: [], blocks: waiting, warnings: [], afterwards: [],
        records: [], payToStaff: [], recoverFromStaff: [], recovery: null, taxChange: [], expected: null, freeze: null,
      };
    }
  }
  const { originals, later, blocks } = await historyOf(gateway, actorId, inputs, rows, staffIds);
  const ready = blocks.length === 0;
  const common = { run, correctionRunId, filed: ledger.filed, today };
  const fixes = (ready ? people : []).map((p) => {
    const original = originals.get(p.staffId)!;
    const earnings = p.earnings ?? original.input.earnings;
    return { original, corrected: { ...original.input, earnings, reimbursementCents: p.reimbursementCents ?? original.input.reimbursementCents }, later: later.get(p.staffId)! };
  });

  // Without tables for the new payday there is nothing to work out, as for any run.
  // With no day picked, a fix made in December for a January payday goes out in January.
  const wanted = mistake === "UNDERPAID" ? answers.payday ?? (today.slice(0, 4) < payday.slice(0, 4) ? payday : today) : null;
  if (ready && wanted !== null && !hasTables(wanted)) {
    throw new Refusal(409, "TAX_YEAR_NOT_READY", (await checkPayday(gateway, wanted, today)).refusal!);
  }

  let plan: FixPlan | null = null;
  if (!ready) {
    plan = null; // the CPA has to look, so there is nothing to work out
  } else if (mistake === "UNDERPAID") {
    let paymentSpeed: PaymentSpeed = { method: "CHECK" };
    if (answers.paymentMethod === "ACH") {
      const { bankLeadDays } = await gateway.paymentInputs(actorId, runId);
      if (bankLeadDays === null) throw new Refusal(409, "BANK_LEAD_DAYS_MISSING", "Enter how many business days the bank needs before payday, and have it approved. Or pay by check.");
      paymentSpeed = { method: "ACH", bankingDaysNeeded: Math.max(1, bankLeadDays) }; // same-day files are not used
    }
    plan = explain("CANNOT_PLAN", () => planUnderpaidFix({ ...common, fixes, payday: answers.payday, paymentSpeed, bankCalendar: bankCalendar() }));
  } else if (mistake === "OVERPAID") {
    plan = planOverpaidFix({ ...common, fix: fixes[0], ...answers });
  } else {
    const undo = mistake === "REVERSE_UNPAID" ? planReverseUnpaid : planReverseRun;
    plan = undo({ ...common, paychecks: [...originals.values()], laterByStaff: Object.fromEntries(later), reason });
  }

  if (!plan) {
    return {
      ...answer, ok: false, markForCpa: true, name: `Fix for the run paid ${payday}`, payday: null, steps: ["Send this one to the CPA."], questions: [], blocks, warnings: [], afterwards: [],
      records: [], payToStaff: [], recoverFromStaff: [], recovery: null, taxChange: [], expected: null, freeze: null,
    };
  }
  // Money coming back in a later year is the CPA's to settle. The planner warns; here it stops the fix.
  const laterYear = plan.markForCpa && plan.blocks.length === 0;
  const planned = plan.ok && !plan.markForCpa;
  // The correction is a pay run of its own. Its payday's year, and the year of every paystub on it, must be checked and signed.
  const parts = withIds(plan);
  const law = planned && plan.payday !== null ? await checkPaydays(gateway, [plan.payday, ...parts.records.map((r) => r.stub.payday)], today) : null;
  const ok = planned && (law === null || law.refusals.length === 0);
  const stops = [...(laterYear ? plan.warnings : plan.blocks), ...(law?.refusals ?? []).map((refusal) => problem("TAX_YEAR_NOT_READY", refusal, `Finish the "Ready for ${plan.payday!.slice(0, 4)}" list, then plan this again.`))];
  const lawWarnings = (law?.warnings ?? []).map((w) => problem("TAX_LAW", w, "Check the official source and record a review."));
  return {
    ...answer, ...parts, ok, markForCpa: plan.markForCpa || stops.some((b) => b.code === "CANNOT_REPRODUCE" || b.code === "CANNOT_REFIGURE"), name: plan.name, payday: plan.payday, steps: plan.steps, questions: plan.questions,
    blocks: stops, warnings: [...(laterYear ? [] : plan.warnings), ...lawWarnings], afterwards: plan.afterwards, recovery: plan.recovery, taxChange: plan.taxChange,
    expected: ok ? summaryOf(plan.payday, parts.records) : null,
    freeze: ok && plan.payday !== null
      ? { kind: "FIX_MISTAKE", data: { payday: plan.payday, period, request: { records: parts.records, recalculatedStubIds: [...later.values()].flat().map((p) => p.stub.stubId).sort(), ...(mistake === "REVERSE_UNPAID" ? { reversesUnpaid: { staffIds } } : {}) }, reason, corrects_run_id: runId } }
      : null,
  };
}

/** Works the correction out again and freezes that. The browser says which figures the person saw; a difference stops it. */
export async function saveCorrection(request: PayrollRequest): Promise<SavedPlanResponse> {
  const { body, caller } = request;
  const expected = expectedIn(body);
  const plan = await planCorrection(request);
  if (!plan.freeze || !plan.expected) {
    throw new Refusal(409, "CANNOT_SAVE", plan.markForCpa ? "The CPA has to look at this one first. Nothing was saved." : "This fix cannot be saved yet. Fix each item, then try again.",
      plan.blocks.map((b) => ({ code: b.code, message: b.fix ? `${b.message} ${b.fix}` : b.message, about: b.about })));
  }
  requireSamePlan(expected, plan.expected);
  const { mode: _mode, expected: _expected, reason: _reason, ...answers } = body;
  await caller.gateway.planFreeze({
    id: plan.correctionRunId, actorId: caller.actorId, kind: "FIX_MISTAKE",
    data: { ...plan.freeze.data, request: { ...plan.freeze.data.request, plannedFrom: answers } }, // the answers it was worked out from, for whoever checks it later
  });
  return { status: "SAVED", stored: true, runId: plan.correctionRunId, kind: "FIX_MISTAKE", planHash: plan.expected.planHash };
}
