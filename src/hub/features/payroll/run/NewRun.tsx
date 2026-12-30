import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money, periodLabel, shortDay } from "../model";
import { plain } from "../words";
import { readPayrollPeriod } from "../api";
import { planUsContractorPay, planNonUsContractorPay } from "../../../../../supabase/functions/_shared/payroll/runs/contractors.ts";
import { planSkipRun } from "../../../../../supabase/functions/_shared/payroll/runs/regular.ts";
import { runRulesFor } from "../../../../../supabase/functions/_shared/payroll/runs/rules.ts";
import { bankCalendar } from "../../../../../supabase/functions/_shared/payroll/server/calendar.ts";
import { Ask, Field, Pick } from "./fields";
import { PayrollRefusal, ROUTES, todayInDenver } from "./model";
import { planExternalPayment, savePlan, type ExternalPlan } from "./api";
import { amount, bonusWeeks, earliestPayday, rulesDate, guide, NO_LEAD_DAYS, paymentSpeed, realChoice, typedWeek, type Contractor, type FreezeData, type Period, type RunKind } from "./requests";
import { freezeRun, type readEmployer } from "./more-api";
import { Card, Refused, useSave } from "./shared";

export interface Facts {
  staff: { id: string; name: string }[];
  periods: Period[];
  /** Newest first. */
  rates: { staff_id: string; effective_on: string; amount_cents: number; basis: "HOURLY" | "ANNUAL_SALARY" }[];
  employer: Awaited<ReturnType<typeof readEmployer>>;
  contractors: Contractor[];
  /** Staff who had federal income tax taken from regular wages this year or last. */
  taxed: Set<string>;
  /** From the payment setup in use. */
  bankLeadDays: number | null;
  transferService: string | null;
}

/** The paycheck an underpayment is being made up for. */
export interface Fixing {
  staffId: string;
  runId: string;
  stubId: string;
  periodStart: string;
  periodEnd: string;
}

type Values = Record<string, string>;

const TAXES: [string, string][] = [
  ["FIT", "Federal income tax taken"],
  ["SS_EE", "Social Security taken"],
  ["MED_EE", "Medicare taken"],
  ["CO_SIT", "Colorado income tax taken"],
  ["CO_FAMLI_EE", "Colorado family leave taken"],
];

const yearTotals = (contractor: Contractor, payday: string) => contractor.year_totals.find((t) => t.year === Number(payday.slice(0, 4)));

/** The yearly total for the payday's year, with what is approved and still waiting beside it. */
function YearSoFar({ contractor, payday }: { contractor: Contractor; payday: string }) {
  const totals = yearTotals(contractor, payday);
  if (!totals) return null;
  return <>Paid in {totals.year}: {money(totals.paid_cents)}. Approved, not sent yet: {money(totals.pending_cents)}.</>;
}

interface NewRunProps {
  kind: RunKind;
  facts: Facts;
  fixing?: Fixing;
  onFix?: () => void;
  /** Answers already known, such as who is paid again and the new payday. */
  initial?: Record<string, string>;
}

export function NewRun({ kind, facts, fixing, onFix, initial }: NewRunProps) {
  const navigate = useNavigate();
  const save = useSave();
  const [v, setValues] = useState<Values>(initial ?? {});
  /** People whose weeks the bonus covers have to be typed in. */
  const [askWeeks, setAskWeeks] = useState<string[]>([]);
  const get = (name: string, fallback = "") => v[name] ?? fallback;
  /** Outside pay: what the server made of the answers, shown before it is saved. */
  const [external, setExternal] = useState<{ request: Record<string, unknown>; plan: ExternalPlan } | null>(null);
  const [lastYear, setLastYear] = useState<{ ask: string; help?: string | null } | null>(null);
  const set = (name: string) => (value: string) => {
    setValues((was) => ({ ...was, [name]: value }));
    setExternal(null);
  };
  const today = todayInDenver();
  const flatAllowed =
    kind === "EXTRA_PAY" && facts.staff.some((s) => get(`amount:${s.id}`)) && facts.staff.filter((s) => get(`amount:${s.id}`)).every((s) => facts.taxed.has(s.id));
  const offReason = fixing ? "FIX_MISTAKE" : get("reason", "OTHER");
  const otherType = get("otherType", "MISSED_WAGES");
  const { steps, questions } = guide(kind, { flatAllowed, reason: offReason, otherType });
  const q = (id: string) => questions.find((x) => x.id === id);
  // A mistake is fixed from one place, so it is not offered as a reason here.
  const reasons = q("reason");
  const offReasons = reasons && { ...reasons, choices: reasons.choices?.filter((c) => c.value !== "FIX_MISTAKE") };
  const fixedPeriod = fixing && facts.periods.find((p) => p.starts_on === fixing.periodStart && p.ends_on === fixing.periodEnd)?.id;
  // A fix, or paying someone again, is about one person.
  const only = fixing?.staffId ?? initial?.staff;
  const people = only ? facts.staff.filter((s) => s.id === only) : facts.staff;

  const periods = facts.periods.map((p): [string, string] => [p.id, periodLabel(p)]);
  const openPeriods = facts.periods.filter((p) => !p.submitted);
  const periodId = get("period", fixedPeriod ?? (kind === "SKIP" ? openPeriods[0] : facts.periods[0])?.id ?? "");
  const period = facts.periods.find((p) => p.id === periodId);
  const method = get("method_of_payment", "ACH");
  const payday = get("payday", earliestPayday(method, rulesDate(today), facts.bankLeadDays));
  const weekCount = (id: string) => Number(get(`weeks:${id}`, "1"));
  const staffId = get("staff");
  const rate = facts.rates.find((r) => r.staff_id === staffId && r.effective_on <= (period?.ends_on ?? today));
  const contractors = facts.contractors.filter((c) => c.active && c.outside_us === (kind === "NON_US_CONTRACTOR"));
  const contractor = contractors.find((c) => c.contractor_id === get("contractor", contractors.length === 1 ? contractors[0].contractor_id : ""));
  const nameOf = (id: string) => facts.staff.find((s) => s.id === id)?.name ?? "this person";
  const needsPeriod = ["OFF_CYCLE", "EXTRA_PAY", "FINAL_PAY", "FIRST_PAY", "EXTERNAL_PAY", "SKIP"].includes(kind);

  const blocked = (plan: { blocks: { message: string; fix: string | null }[] }) => {
    if (plan.blocks.length) throw new Error(plan.blocks.map((b) => [b.message, b.fix].filter(Boolean).join(" ")).join(" "));
  };

  /** Turns the answers into what gets frozen. Throws the sentence to show. */
  async function build(id: string): Promise<FreezeData> {
    if (needsPeriod && !period) throw new Error("Choose the pay period this is for.");
    const dates = period ? { starts_on: period.starts_on, ends_on: period.ends_on } : { starts_on: payday, ends_on: payday };
    const workPeriod = { periodStart: dates.starts_on, periodEnd: dates.ends_on, regular: true };
    // A contractor with no bank account is paid by check, so no bank days are needed.
    const speed = kind === "SKIP" || kind === "NON_US_CONTRACTOR" || (kind === "US_CONTRACTOR" && !contractor?.account) ? paymentSpeed("CHECK") : paymentSpeed(method, facts.bankLeadDays);
    const base = { payday, period: dates, reason: get("note") };

    if (kind === "SKIP") {
      const due = period!.payday ?? dates.ends_on;
      blocked(planSkipRun({ periodStart: dates.starts_on, periodEnd: dates.ends_on, payday: due, reason: get("note"), work: [] }));
      return { ...base, payday: due, request: {} };
    }
    if (kind === "OFF_CYCLE" || kind === "EXTRA_PAY") {
      const paid = facts.staff.filter((s) => get(`amount:${s.id}`).trim());
      if (!paid.length) throw new Error("Enter an amount for at least one person.");
      if (kind === "OFF_CYCLE") {
        const type = offReason === "OTHER" ? otherType : null;
        const people = paid.map((s) => {
          const cents = amount(get(`amount:${s.id}`), s.name);
          const line = offReason === "EXTRA_PAY" ? "BONUS" : offReason === "FIX_MISTAKE" ? "ADJUSTMENT" : type === "ADVANCE" ? "ADJUSTMENT" : "REGULAR";
          return type === "REIMBURSEMENT"
            ? { staffId: s.id, earnings: [], reimbursementCents: cents, garnishmentCents: null }
            : { staffId: s.id, earnings: [{ kind: line, hours: null, cents }], reimbursementCents: 0, garnishmentCents: null };
        });
        return {
          ...base,
          // Linked to the paycheck that was short.
          ...(fixing ? { corrects_run_id: fixing.runId, corrects_stub_ids: [fixing.stubId] } : {}),
          request: { reason: offReason, otherType: type, name: null, workPeriod, paymentSpeed: speed, ...(type === "ADVANCE" ? { advanceAgreementSigned: get("agreement") === "yes" } : {}), people },
        };
      }
      const discretionary = get("discretionary", "yes") === "no";
      const lines = discretionary ? [] : ((await readPayrollPeriod(periodId)).preview?.lines ?? []);
      const overtime = (id: string) => facts.rates.find((r) => r.staff_id === id)?.basis === "HOURLY";
      const missing = discretionary ? [] : paid.filter((s) => overtime(s.id) && !bonusWeeks(lines, s.id).length);
      if (missing.some((s) => !askWeeks.includes(s.id))) {
        setAskWeeks(missing.map((s) => s.id));
        throw new Error(`${missing.map((s) => s.name).join(" and ")} earns overtime and this pay counts toward the overtime rate, so enter the weeks it covers.`);
      }
      const people = paid.map((s) => {
        const earnsOvertime = overtime(s.id);
        const weeks = missing.includes(s)
          ? Array.from({ length: weekCount(s.id) }, (_, i) =>
              typedWeek(get(`week:${s.id}:${i}:start`), get(`week:${s.id}:${i}:rate`), get(`week:${s.id}:${i}:hours`), get(`week:${s.id}:${i}:over`), s.name))
          : bonusWeeks(lines, s.id);
        return {
          staffId: s.id,
          amount: { kind: get("amountKind", "GROSS"), cents: amount(get(`amount:${s.id}`), s.name) },
          earnsOvertime,
          ...(!discretionary && earnsOvertime && weeks.length ? { weeks } : {}),
          garnishmentCents: null,
        };
      });
      return {
        ...base,
        request: {
          payType: get("payType", "BONUS"),
          discretionary,
          ...(flatAllowed ? { taxMethod: get("taxMethod", "AGGREGATE") } : {}),
          name: null,
          workPeriod,
          paymentSpeed: speed,
          people,
        },
      };
    }
    if (kind === "FINAL_PAY" || kind === "FIRST_PAY") {
      if (!rate) throw new Error(`${nameOf(staffId)} has no pay rate yet. Add it under People first.`);
      const hourly = rate.basis === "HOURLY";
      const hours = Number(get("hours", "0"));
      if (hourly && !(hours >= 0)) throw new Error("Enter the hours worked.");
      const earnings = hourly && hours > 0 ? [{ kind: "REGULAR", hours, cents: Math.round(hours * rate.amount_cents) }] : [];
      if (kind === "FIRST_PAY") {
        const periodsAYear = facts.employer.settings?.pay_periods_per_year;
        if (!hourly && !periodsAYear) throw new Error("Needs setup: pay periods a year.");
        const pay = hourly
          ? { kind: "HOURLY", earnings }
          : { kind: "SALARY", periodSalaryCents: Math.round(rate.amount_cents / periodsAYear!), method: get("method", "WORKDAYS") };
        return { ...base, payday: get("payday", period!.payday ?? payday), request: { staffId, startDate: get("startDate"), newHireReported: get("reported") === "yes", pay } };
      }
      const vacationHours = Number(get("vacationHours", "0"));
      if (!(vacationHours >= 0)) throw new Error("Enter the vacation hours, or 0.");
      const hourlyCents = hourly ? rate.amount_cents : Math.round(rate.amount_cents / 2080);
      const salaryOwed = !hourly && get("salary").trim() ? [{ kind: "SALARY", hours: null, cents: amount(get("salary"), "the unpaid salary", true) }] : [];
      return {
        ...base,
        request: {
          staffId,
          separation: get("separation"),
          lastDayWorked: get("lastDayWorked"),
          nextRegularPayday: get("nextPayday", openPeriods[0]?.payday ?? payday),
          unpaidEarnings: hourly ? earnings : salaryOwed,
          vacation: vacationHours > 0 ? { hours: vacationHours, hourlyRateCents: hourlyCents } : null,
          reimbursementCents: amount(get("reimbursement", "0") || "0", "expenses", true),
          paymentSpeed: speed,
          garnishmentCents: null,
        },
      };
    }
    if (kind === "US_CONTRACTOR") {
      const c = contractor!;
      const lines = [];
      if (get("contractorHours").trim() || get("contractorRate").trim()) {
        const hours = Number(get("contractorHours"));
        if (!(hours > 0)) throw new Error("Enter the hours they worked.");
        lines.push({ kind: "HOURLY" as const, hours, rateCents: amount(get("contractorRate"), "the hourly rate") });
      }
      if (get("fee").trim()) lines.push({ kind: "FLAT" as const, cents: amount(get("fee"), c.name) });
      if (get("expenses").trim()) lines.push({ kind: "REIMBURSEMENT" as const, cents: amount(get("expenses"), "expenses"), receiptsOnFile: get("receiptsOnFile", "yes") === "yes" });
      // Backup withholding counts the payday's year: what is sent, plus what is approved and waiting to be sent.
      const totals = yearTotals(c, payday);
      if (!totals) throw new Error(`What ${c.name} has been paid in ${payday.slice(0, 4)} could not be read. Choose a payday this year or next.`);
      const plan = planUsContractorPay({
        contractor: {
          contractorId: c.contractor_id, label: c.name, w9OnFile: c.tax_form === "W-9", tinStatus: c.tin_status as never,
          isCorporation: /CORPORATION|LLC_C|LLC_S/.test(c.entity_type), gaveSocialSecurityNumber: c.gave_ssn,
          paidYearToDateCents: totals.paid_cents, pendingPayments: totals.pending, firstWorkDate: c.first_work_date, newHireReported: c.new_hire_reported,
          reportedOrWithheldLastYear: get("lastYear1099") ? get("lastYear1099") === "yes" : null,
        },
        lines,
        paymentId: id,
        destination: c.account ? { method: "ACH", account: c.account } : { method: "CHECK", account: null },
        today,
        payday,
        paymentSpeed: c.account ? speed : { method: "CHECK" },
        bankCalendar: bankCalendar(),
      });
      const asked = plan.questions.find((x) => x.id === "reportedOrWithheldLastYear");
      if (asked) setLastYear(asked);
      blocked(plan);
      // The database applies the same backup withholding rule, so it needs the yearly amount and last year's answer.
      const answered = get("lastYear1099") ? { reportedOrWithheldLastYear: get("lastYear1099") === "yes" } : {};
      return {
        ...base,
        request: { contractors: [{ ...plan.payment!, ...answered }], form1099NecThresholdCents: runRulesFor(payday).contractors.form1099NecThresholdCents },
      };
    }
    if (kind === "NON_US_CONTRACTOR") {
      const c = contractor!;
      const plan = planNonUsContractorPay({
        contractor: { contractorId: c.contractor_id, label: c.name, w8OnFile: c.tax_form?.startsWith("W-8") ? (c.tax_form as "W-8BEN") : null },
        allWorkDoneOutsideUs: get("allWorkDoneOutsideUs") as "YES",
        amountMinorUnits: amount(get("fee"), c.name),
        currency: get("currency", "USD").toUpperCase(),
        feePayer: get("feePayer", "CLINIC") as "CLINIC",
        transferService: facts.transferService,
        paymentId: id,
        today,
        sendOn: get("sendOn", today),
      });
      blocked(plan);
      return { payday: plan.payday!, period: { starts_on: plan.payday!, ends_on: plan.payday! }, reason: get("note"), request: { internationalTransfers: [plan.transfer] } };
    }
    throw new Error("Choose what this pay is.");
  }

  /** Pay made outside this system: only what was typed is sent. The server writes the paystub. */
  function outsidePay() {
    const staff = staffId;
    const due = get("paidOn");
    if (!staff || !due) throw new Error("Choose the person and the day they were paid.");
    if (!period) throw new Error("Choose the pay period this is for.");
    const denver = facts.employer.settings?.denver_opt_enabled;
    return {
      runId: crypto.randomUUID(),
      staffId: staff,
      why: get("reason"),
      reference: get("reference") || null,
      payday: due,
      periodStart: period.starts_on,
      periodEnd: period.ends_on,
      earnings: [{ kind: "REGULAR", hours: get("hours") ? Number(get("hours")) : null, cents: amount(get("gross"), "gross pay") }],
      deductions: get("deductions").trim() ? [{ kind: "OTHER_POSTTAX", label: "Deductions", cents: amount(get("deductions"), "deductions", true), lowers: [] }] : [],
      employeeTaxesWithheld: TAXES.map(([code, label]) => ({ code, cents: amount(get(`tax:${code}`, "0") || "0", label, true) })),
      netPaidCents: amount(get("net"), "take-home pay", true),
      taxesAlreadyDeposited: get("taxesAlreadyDeposited") === "yes",
      denverOpt: denver
        ? {
            denverEarningsThisPaycheckCents: amount(get("denverNow", get("gross")) || "0", "Denver pay", true),
            denverEarningsEarlierThisMonthCents: amount(get("denverEarlier", "0") || "0", "earlier Denver pay", true),
            alreadyTakenThisMonth: get("denverTaken") === "yes",
          }
        : null,
      reason: get("note") || null,
    };
  }

  async function saveOutsidePay() {
    const { request, plan } = external!;
    const ok = await save.run(async () => {
      try {
        await savePlan("SAVE_EXTERNAL_PAY", request, plan.expected!);
      } catch (e) {
        if (e instanceof PayrollRefusal && e.code === "PLAN_CHANGED") setExternal({ request, plan: await planExternalPayment(request) });
        throw e;
      }
    });
    if (ok) navigate(ROUTES.run(request.runId as string));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (kind === "EXTERNAL_PAY") {
      setExternal(null);
      await save.run(async () => {
        const request = outsidePay();
        setExternal({ request, plan: await planExternalPayment(request) });
      });
      return;
    }
    let run = "";
    const ok = await save.run(async (id) => {
      await freezeRun(id, kind, await build(id));
      run = id;
    });
    if (ok) navigate(ROUTES.run(run));
  }

  const input = (name: string, label: string, props: { type?: string; inputMode?: "decimal"; required?: boolean; fallback?: string; help?: string } = {}) => (
    <Field label={label} help={props.help}>
      <Input type={props.type ?? "text"} inputMode={props.inputMode} required={props.required} value={get(name, props.fallback)} onChange={(e) => set(name)(e.target.value)} />
    </Field>
  );
  const person = <Pick label="Who?" value={staffId} onChange={set("staff")} options={facts.staff.map((s) => [s.id, s.name])} />;
  const periodPick = (label: string) => <Pick label={label} value={periodId} onChange={set("period")} options={periods} />;
  const paidBy = (
    <Pick
      label="How should they be paid?"
      help="This is a request. Someone with no confirmed bank account is paid by check; the payments step shows how each person is actually paid."
      value={method}
      onChange={set("method_of_payment")}
      options={[["ACH", "Bank deposit"], ["CHECK", "Check"]]}
    />
  );
  const noLeadDays = method === "ACH" && facts.bankLeadDays == null && (["OFF_CYCLE", "EXTRA_PAY", "FINAL_PAY"].includes(kind) || (kind === "US_CONTRACTOR" && !!contractor?.account));
  const paydayInput = input("payday", "Payday", { type: "date", required: true, fallback: payday, help: q("payday")?.help ?? undefined });

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <Card title="How it works">
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          {steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </Card>
      <Card title="Fill in">
        <div className="grid gap-3 md:grid-cols-2">
          {kind === "SKIP" && (
            <>
              <Pick label="Which pay period?" value={periodId} onChange={set("period")} options={openPeriods.map((p) => [p.id, periodLabel(p)])} />
              <Ask question={q("reason")} value={get("note")} onChange={set("note")} />
            </>
          )}
          {kind === "OFF_CYCLE" && (
            <>
              {!fixing && (
                <>
                  <Ask question={offReasons} value={offReason} onChange={set("reason")} />
                  <div className="flex flex-wrap items-center gap-2 text-sm md:col-span-2">
                    <span>Fixing a mistake on an earlier paycheck?</span>
                    <Button type="button" variant="outline" onClick={onFix}>
                      Fix a payroll mistake
                    </Button>
                  </div>
                  <Ask question={q("otherType")} value={otherType} onChange={set("otherType")} />
                </>
              )}
              {periodPick(q("workPeriod")?.ask ?? "Pay period")}
              {paidBy}
              {paydayInput}
              {offReason === "OTHER" && otherType === "ADVANCE" && (
                <Pick label="Have they signed an agreement to repay it from later pay?" value={get("agreement")} onChange={set("agreement")} options={[["yes", "Yes"], ["no", "No"]]} />
              )}
            </>
          )}
          {kind === "EXTRA_PAY" && (
            <>
              <Pick label="What is it?" value={get("payType", "BONUS")} onChange={set("payType")} options={[["BONUS", "Bonus"], ["COMMISSION", "Commission"]]} />
              <Ask question={q("amountKind")} value={get("amountKind", "GROSS")} onChange={set("amountKind")} />
              <Ask question={q("discretionary")} value={get("discretionary", "yes")} onChange={set("discretionary")} />
              {realChoice(q("taxMethod")) && <Ask question={q("taxMethod")} value={get("taxMethod", "AGGREGATE")} onChange={set("taxMethod")} />}
              {periodPick("Which pay period does it cover?")}
              {paidBy}
              {paydayInput}
            </>
          )}
          {kind === "FINAL_PAY" && (
            <>
              {person}
              <Ask question={q("separation")} value={get("separation")} onChange={set("separation")} />
              <Ask question={q("lastDayWorked")} value={get("lastDayWorked")} onChange={set("lastDayWorked")} type="date" />
              {periodPick("Which pay period is their last?")}
              {rate?.basis === "ANNUAL_SALARY"
                ? input("salary", "Salary not yet paid ($)", { inputMode: "decimal" })
                : input("hours", "Hours worked and not yet paid", { inputMode: "decimal", required: true })}
              <Ask question={q("vacationHours")} value={get("vacationHours", "0")} onChange={set("vacationHours")} />
              <Ask question={q("reimbursement")} value={get("reimbursement", "0")} onChange={set("reimbursement")} required={false} />
              {input("nextPayday", "Next regular payday", { type: "date", fallback: openPeriods[0]?.payday ?? "" })}
              {paidBy}
              {paydayInput}
            </>
          )}
          {kind === "FIRST_PAY" && (
            <>
              {person}
              <Ask question={q("startDate")} value={get("startDate")} onChange={set("startDate")} type="date" />
              {periodPick("Which pay period?")}
              {rate?.basis === "HOURLY" && input("hours", "Hours worked in this period", { inputMode: "decimal", required: true })}
              {rate?.basis === "ANNUAL_SALARY" && <Ask question={q("method")} value={get("method", "WORKDAYS")} onChange={set("method")} />}
              {input("payday", "Payday", { type: "date", required: true, fallback: period?.payday ?? payday })}
              <Pick label="Has the Colorado new-hire report been sent?" value={get("reported")} onChange={set("reported")} options={[["yes", "Yes"], ["no", "Not yet"]]} />
            </>
          )}
          {(kind === "US_CONTRACTOR" || kind === "NON_US_CONTRACTOR") && (
            <Pick label="Contractor" value={contractor?.contractor_id ?? ""} onChange={set("contractor")} options={contractors.map((c) => [c.contractor_id, c.name])} />
          )}
          {kind === "US_CONTRACTOR" && contractor && (
            <>
              <p className="text-sm text-muted-foreground md:col-span-2">
                <YearSoFar contractor={contractor} payday={payday} />{" "}
                {contractor.account ? `Deposit to the account ending ${contractor.account.last4}.` : "Paid by check: no bank account on file."}
              </p>
              {input("contractorHours", "Hours (if paid by the hour)", { inputMode: "decimal" })}
              {input("contractorRate", "Rate per hour ($)", { inputMode: "decimal" })}
              {input("fee", "Flat amount for their work ($)", { inputMode: "decimal" })}
              {input("expenses", "Expenses to pay back ($)", { inputMode: "decimal" })}
              {get("expenses") && <Ask question={q("receiptsOnFile")} value={get("receiptsOnFile", "yes")} onChange={set("receiptsOnFile")} />}
              {paydayInput}
              {lastYear && <Pick label={plain(lastYear.ask)} help={lastYear.help ? plain(lastYear.help) : undefined} value={get("lastYear1099")} onChange={set("lastYear1099")} options={[["yes", "Yes"], ["no", "No"]]} />}
            </>
          )}
          {kind === "NON_US_CONTRACTOR" && contractor && (
            <>
              <Ask question={q("allWorkDoneOutsideUs")} value={get("allWorkDoneOutsideUs")} onChange={set("allWorkDoneOutsideUs")} />
              {input("fee", q("amount")?.ask ?? "Amount", { inputMode: "decimal", required: true })}
              {input("currency", "Currency (three letters)", { required: true, fallback: "USD" })}
              <Ask question={q("feePayer")} value={get("feePayer", "CLINIC")} onChange={set("feePayer")} />
              <p className="text-sm md:col-span-2">
                {facts.transferService ? (
                  `Sent through ${facts.transferService}.`
                ) : (
                  <>
                    No transfer service is set up yet. <Link className="font-medium underline" to={`${ROUTES.setup}?step=safety`}>Add it in payroll setup</Link>.
                  </>
                )}
              </p>
              {input("sendOn", "Day to send it", { type: "date", required: true, fallback: today })}
            </>
          )}
          {kind === "EXTERNAL_PAY" && (
            <>
              {person}
              <Ask question={q("reason")} value={get("reason")} onChange={set("reason")} />
              {get("reason") === "HAND_WRITTEN_CHECK" && input("reference", "Check number", { required: true })}
              {input("paidOn", get("reason") === "HAND_WRITTEN_CHECK" ? "Day it was handed over" : "Day they were paid", { type: "date", required: true })}
              {periodPick("Which pay period?")}
              {input("gross", "Gross pay ($)", { inputMode: "decimal", required: true })}
              {input("hours", "Hours (leave blank for salary)", { inputMode: "decimal" })}
              {TAXES.map(([code, label]) => (
                <div key={code}>{input(`tax:${code}`, `${label} ($)`, { inputMode: "decimal", fallback: "0" })}</div>
              ))}
              {input("deductions", "Other deductions ($)", { inputMode: "decimal" })}
              {input("net", "Take-home pay ($)", { inputMode: "decimal", required: true })}
              {facts.employer.settings?.denver_opt_enabled && (
                <>
                  {input("denverNow", "Of the gross, for work in Denver ($)", { inputMode: "decimal", fallback: get("gross") })}
                  {input("denverEarlier", "Denver pay earlier that month ($)", { inputMode: "decimal", fallback: "0" })}
                  <Pick label="Was that month's Denver head tax already taken?" value={get("denverTaken")} onChange={set("denverTaken")} options={[["no", "No"], ["yes", "Yes"]]} />
                </>
              )}
              <Ask question={q("taxesAlreadyDeposited")} value={get("taxesAlreadyDeposited")} onChange={set("taxesAlreadyDeposited")} />
            </>
          )}
        </div>
        {(kind === "OFF_CYCLE" || kind === "EXTRA_PAY") && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{q("people")?.ask}</legend>
            <p className="text-sm text-muted-foreground">Leave blank anyone you are not paying.</p>
            {people.map((s) => (
              <label key={s.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 break-words">{s.name}</span>
                <Input aria-label={`Amount for ${s.name}`} inputMode="decimal" placeholder="$" className="w-32 shrink-0 text-right" value={get(`amount:${s.id}`)} onChange={(e) => set(`amount:${s.id}`)(e.target.value)} />
              </label>
            ))}
          </fieldset>
        )}
        {kind === "EXTRA_PAY" && get("discretionary", "yes") === "no" && askWeeks.map((id) => (
          <fieldset key={id} className="space-y-3 rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">Weeks this pay covers for {nameOf(id)}</legend>
            {Array.from({ length: weekCount(id) }, (_, i) => (
              <div key={i} className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {input(`week:${id}:${i}:start`, "First day of the week", { type: "date", required: true })}
                {input(`week:${id}:${i}:rate`, "Hourly rate ($)", { inputMode: "decimal", required: true })}
                {input(`week:${id}:${i}:hours`, "Hours worked", { inputMode: "decimal", required: true })}
                {input(`week:${id}:${i}:over`, "Overtime hours", { inputMode: "decimal", fallback: "0" })}
              </div>
            ))}
            <Button type="button" variant="outline" onClick={() => set(`weeks:${id}`)(String(weekCount(id) + 1))}>Add a week</Button>
          </fieldset>
        ))}
        {period && kind !== "SKIP" && needsPeriod && <p className="text-sm text-muted-foreground">Pay period ends {shortDay(period.ends_on)}.</p>}
        {noLeadDays && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning p-3 text-sm">
            <span>{NO_LEAD_DAYS} Add it, or choose check.</span>
            <Button asChild variant="outline">
              <Link to={`${ROUTES.setup}?step=safety`}>Open payroll setup</Link>
            </Button>
          </div>
        )}
        <Refused error={save.error} />
        {external && (
          <div role="status" aria-label="What will be saved" className="space-y-2 rounded-lg border p-3 text-sm">
            <p className="font-medium">{external.plan.name}</p>
            {external.plan.expected?.people.map((p) => (
              <p key={p.staffId}>
                Gross {money(p.grossCents)}, taxes {money(p.taxCents)}, take-home {money(p.netCents)}.
              </p>
            ))}
            {external.plan.differences.map((d) => (
              <p key={d.code}>
                {TAXES.find(([code]) => code === d.code)?.[1] ?? d.code}: you entered {money(d.enteredCents)}, the system figures {money(d.figuredCents)}.
              </p>
            ))}
            {[...external.plan.blocks, ...external.plan.warnings].map((p, i) => (
              <p key={`${p.code}-${i}`} className="rounded-lg border border-warning/50 p-2">
                {plain(`${p.message} ${p.fix ?? ""}`)}
              </p>
            ))}
            {external.plan.ok && external.plan.expected && (
              <Button type="button" disabled={save.busy} onClick={() => void saveOutsidePay()}>
                Save these figures
              </Button>
            )}
          </div>
        )}
        <Button type="submit" variant={external ? "outline" : "default"} disabled={save.busy || noLeadDays || ((kind === "US_CONTRACTOR" || kind === "NON_US_CONTRACTOR") && !contractor) || (kind === "NON_US_CONTRACTOR" && !facts.transferService)}>
          {kind === "SKIP" ? "Skip this payroll" : kind === "EXTERNAL_PAY" ? "Check the figures" : "Save and review"}
        </Button>
      </Card>
    </form>
  );
}
