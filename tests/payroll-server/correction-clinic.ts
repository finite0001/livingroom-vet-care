// A pretend payroll database that remembers several runs, for corrections.
// It answers in the shapes written above payroll_calc_inputs and
// payroll_stubs_read (180900), payroll_payments_read (181400),
// payroll_ledger_read (181000), payroll_accounting_postings_read (181700),
// and refuses a correction for the same reasons as workforce.correction_problem
// (181300). Synthetic data only.
import { isDeepStrictEqual } from "node:util";
import type { Deduction, Liability, Paystub, TaxCode, YearToDate } from "../../supabase/functions/_shared/payroll/contract.ts";
import { TAX_CODES } from "../../supabase/functions/_shared/payroll/contract.ts";
import type { CorrectionRecord } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { addYtd, negateStub, ytdFrom } from "../../supabase/functions/_shared/payroll/runs/index.ts";
import { createCalculateHandler } from "../../supabase/functions/_shared/payroll/server/calculate.ts";
import { calcInputs, calcStaff, dbError, line, post, regularContent, rowOf, RUN, send, STAFF_A, STAFF_B, world, YTD } from "./helpers.ts";
import type { Rpc } from "./helpers.ts";

export const RUN_2 = "00000000-0000-4000-8000-0000000000f2";
export const FIX = "00000000-0000-4000-8000-0000000000f9";
export const AFTER = new Date("2027-06-02T16:00:00Z"); // Wednesday, after both paydays

type Content = Record<string, unknown> & { payday: string; rows: { staff_id: string }[] };
interface StoredRun {
  kind: string;
  content: Content;
  approved: boolean;
  stubs: Paystub[];
  liabilities: Liability[];
  corrects: string | null;
}

/** Person A at $30 for the hours given in week 1 and 40 in week 2; person B on a salary. */
export function hours(payday: string, starts: string, ends: string, weekOne: number, weeks: [string, string]): Content {
  const at = (w: 1 | 2, over: Record<string, unknown> = {}) => {
    const from = weeks[w - 1];
    const until = new Date(Date.parse(from) + 6 * 86_400_000).toISOString().slice(0, 10);
    return { week_start: from, week_from: from, week_until: until, ...over };
  };
  const a = [line(STAFF_A, 1, at(1, { regular_hours: weekOne })), line(STAFF_A, 2, at(2))];
  const b = ([1, 2] as const).map((w) => line(STAFF_B, w, at(w, { employment_type: "SALARIED_EXEMPT", basis: "ANNUAL_SALARY", amount_cents: 9_100_000, regular_hours: 0, salary_days: 7 })));
  return regularContent({ payday, period: { starts_on: starts, ends_on: ends }, lines: [...a, ...b], rows: a.map((l) => rowOf(l)), estimated_gross_cents: null }) as unknown as Content;
}

/** `deductions`: each person's regular deductions, none when left out. */
export function correctionClinic(now: Date, extra: Record<string, Rpc> = {}, deductions: Record<string, Deduction[]> = {}) {
  const runs = new Map<string, StoredRun>();
  const db = { runs, sent: new Set<string>(), posted: new Set<string>(), deposits: [] as Record<string, unknown>[], filings: [] as Record<string, unknown>[], frozenIn: new Map<string, string>() };
  const rows = () => [...runs].flatMap(([id, run]) => run.stubs.map((stub) => ({ id, run, stub, record: ((run.content.request as { records?: CorrectionRecord[] })?.records ?? []).find((r) => r.stub.stubId === stub.stubId) })));
  const corrected = (stubId: string) => rows().some((r) => r.record?.role === "REVERSAL" && r.record.originalStubId === stubId);
  const ytd = (staffId: string, payday: string, runId: string): YearToDate => {
    const zero: YearToDate = { ...YTD, taxCents: Object.fromEntries((TAX_CODES as TaxCode[]).filter((c) => c !== "BACKUP_WH").map((c) => [c, 0])) };
    return rows().filter((r) => r.stub.staffId === staffId && r.id !== runId && r.stub.payday <= payday).reduce((t, r) => addYtd(t, ytdFrom(r.stub)), zero);
  };
  /** workforce.order_problem (180900): every other paycheck of theirs from this payday on must be named in recalculatedStubIds. */
  const missed = (runId: string, mine: { staffId: string; payday: string }[], request: { records?: Partial<CorrectionRecord>[]; recalculatedStubIds?: string[] }, sameDay: boolean) =>
    rows().find((x) => x.id !== runId && x.record?.role !== "REVERSAL" && !corrected(x.stub.stubId) && !(request.records ?? []).some((r) => r.originalStubId === x.stub.stubId)
      && mine.some((m) => m.staffId === x.stub.staffId && m.payday.slice(0, 4) === x.stub.payday.slice(0, 4) && (x.stub.payday > m.payday || (sameDay && x.stub.payday === m.payday)))
      && !(request.recalculatedStubIds ?? []).includes(x.stub.stubId));
  const refuseOrder = (...args: Parameters<typeof missed>) => {
    const late = missed(...args);
    if (late) throw new Error(`The database would refuse this: already paid on ${late.stub.payday}, which it does not count.`);
  };
  const w = world({
    now,
    handlers: {
      payroll_calc_inputs: (a) => {
        const run = runs.get(a.p_run as string);
        if (!run) throw dbError("23514", "Payroll run not found");
        const people = run.kind === "REGULAR" ? [STAFF_A, STAFF_B] : run.kind === "FINAL_PAY" ? [STAFF_A] : [];
        // later_stubs of 180900: every other paycheck of theirs from this payday to the end of the year.
        const later = run.kind !== "FINAL_PAY" ? [] : rows().filter((x) => x.id !== a.p_run && x.stub.staffId === STAFF_A && x.stub.payday >= run.content.payday).map(({ id, stub: s, record }) => ({
          stubId: s.stubId, runId: id, staffId: s.staffId, payday: s.payday, inYearToDate: s.payday === run.content.payday, role: record?.role ?? null, corrected: corrected(s.stubId), standing: record?.role !== "REVERSAL" && !corrected(s.stubId),
          grossCents: s.grossCents, earnings: s.earnings, employeeTaxes: s.employeeTaxes, employerTaxes: s.employerTaxes,
        }));
        return calcInputs({
          run: { id: a.p_run, kind: run.kind, corrects_run_id: run.corrects, content: run.content }, approved: run.approved, written: run.stubs.length > 0, later_stubs: later,
          staff: people.map((id) => calcStaff(id, { payday: run.content.payday, regularDeductions: deductions[id] ?? [], yearToDate: ytd(id, run.content.payday, a.p_run as string) })),
        });
      },
      payroll_stubs_write: (a) => {
        const run = runs.get(a.p_run as string)!;
        if (run.kind !== "FINAL_PAY" && a.p_recalculated_stub_ids !== undefined) throw dbError("23514", "Invalid request");
        if (run.kind === "FINAL_PAY") refuseOrder(a.p_run as string, a.p_stubs as Paystub[], { recalculatedStubIds: a.p_recalculated_stub_ids as string[] }, true);
        run.stubs = a.p_stubs as Paystub[];
        run.liabilities = a.p_liabilities as Liability[];
        return { run_id: a.p_run, stubs: run.stubs.length, sha256: "b".repeat(64) };
      },
      payroll_stubs_read: () => rows().map((r) => ({ id: r.stub.stubId, run_id: r.id, staff_id: r.stub.staffId, payday: r.stub.payday, superseded: false, run_kind: r.run.kind, correction_role: r.record?.role ?? null, corrects_stub_id: r.record?.originalStubId ?? null, corrected: corrected(r.stub.stubId), content: r.stub })),
      payroll_payments_read: (a) => ({ run_id: a.p_run, payment_complete: false, outstanding: [], payment_started: db.sent.has(a.p_run as string), files: db.sent.has(a.p_run as string) ? [{ id: a.p_run, file_name: "synthetic.ach", resend: false, kind: "BANK_FILE", status: "SENT", sent_on: "2027-05-12", items: [{ payee_kind: "STAFF", payee_id: STAFF_A, returned: null }] }] : [] }),
      payroll_ledger_read: () => ({ year: 2027, tax_credits: [], deposits: db.deposits, filings: db.filings }),
      payroll_accounting_postings_read: (a) => (db.posted.has(a.p_run as string) ? [{ id: a.p_run, version: 1 }] : []),
      ...extra,
    },
  });
  const calculate = createCalculateHandler(w.deps);
  const ask = (body: Record<string, unknown>) => send(calculate, post(body));
  const add = async (id: string, content: Content) => {
    runs.set(id, { kind: "REGULAR", content, approved: true, stubs: [], liabilities: [], corrects: null });
    const answer = await ask({ runId: id, mode: "CALCULATE" });
    if (answer.status !== 200) throw new Error(answer.text);
  };
  /** payroll_special_freeze for a correction, with the checks that matter here. */
  const freeze = (id: string, kind: string, data: { payday: string; period: unknown; request: { records: CorrectionRecord[]; recalculatedStubIds: string[] }; corrects_run_id: string }) => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    for (const r of data.request.records) {
      const was = rows().find((x) => x.stub.stubId === r.originalStubId)?.stub;
      const same = (s: Paystub) => JSON.parse(JSON.stringify({ ...s, stubId: "", runId: "", payday: "", warnings: [] }));
      const bad = !was || corrected(was.stubId) ? "not there, or already corrected" : r.stub.runId !== id || !uuid.test(r.stub.stubId) ? "ids"
        : ![was.payday, data.payday].includes(r.stub.payday) ? "payday" : r.stub.warnings.some((x) => /\d{3}[- ]?\d{2}[- ]?\d{4}/.test(x)) ? "looks like a number"
        : r.role === "REVERSAL" && !isDeepStrictEqual(same(r.stub), same(negateStub(was, { stubId: "", runId: "" }))) ? "not the exact opposite" : null;
      if (bad) throw new Error(`The database would refuse this correction: ${bad}.`);
    }
    refuseOrder(id, data.request.records.map((r) => r.stub), data.request, true);
    const staff = [...new Set(data.request.records.map((r) => r.stub.staffId))];
    const content = regularContent({ kind, payday: data.payday, period: data.period, lines: [], rows: staff.map((s) => rowOf(line(s, 1), { regular_hours: 0 })), request: data.request, estimated_gross_cents: null }) as unknown as Content;
    runs.set(id, { kind, content, approved: false, stubs: [], liabilities: [], corrects: data.corrects_run_id });
  };
  /** payroll_special_freeze and payroll_plan_freeze for final pay and pay made outside. Approved at once. */
  const freezeEarly = (id: string, kind: "FINAL_PAY" | "EXTERNAL_PAY", data: { payday: string; period: unknown; request: { staffId?: string; records?: { stub: Paystub }[]; recalculatedStubIds?: string[] } }) => {
    const content = regularContent({ kind, payday: data.payday, period: data.period, lines: [], rows: [rowOf(line(STAFF_A, 1), { regular_hours: 0 })], request: data.request, estimated_gross_cents: null }) as unknown as Content;
    runs.set(id, { kind, content, approved: true, stubs: [], liabilities: [], corrects: null });
  };
  return { ...w, state: db, ask, add, freeze, freezeEarly };
}

/** Two regular runs: paydays May 14 and May 28, 2027. Person A was paid for 30 hours in the first week. */
export async function twoRuns(now: Date = AFTER, extra: Record<string, Rpc> = {}, deductions: Record<string, Deduction[]> = {}) {
  const c = correctionClinic(now, extra, deductions);
  await c.add(RUN, hours("2027-05-14", "2027-04-26", "2027-05-09", 30, ["2027-04-26", "2027-05-03"]));
  await c.add(RUN_2, hours("2027-05-28", "2027-05-10", "2027-05-23", 40, ["2027-05-10", "2027-05-17"]));
  return c;
}
