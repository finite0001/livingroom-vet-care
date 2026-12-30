import { errorText } from "../errors";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { plain } from "../words";
import { Button } from "@/components/ui/button";
import { PageShell } from "@/hub/components/shared/PageShell";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { TwoStepRequired } from "@/hub/features/account/TwoStepRequired";
import { readPayroll, readPayrollPeriod } from "../api";
import { readPeople } from "../../workforce/people-api";
import { readPaymentSetup } from "../setup/api";
import { readStubs } from "../stubs/api";
import { FixMistake } from "./FixMistake";
import { NoRulesYet } from "./NoRulesYet";
import { fixFor, ROUTES, todayInDenver } from "./model";
import { availableRunKinds, earliestPayday, missingOn, rulesDate, setupWords, type RunKind, hasRunRules } from "./requests";
import { readContractors, readEmployer } from "./more-api";
import { NewRun, type Facts, type Fixing } from "./NewRun";

async function readFacts() {
  const year = Number(todayInDenver().slice(0, 4));
  const [overview, people] = await Promise.all([readPayroll(), readPeople()]);
  // Only the manager's own rows came back: never show that as the whole list.
  if (overview.two_step_needed || people.two_step_needed) throw new Error("Two-step sign-in required");
  // Stubs are filed by payday, so in December a January payday is already in next year's.
  const [employer, contractors, ahead, now, last, payment] = await Promise.all([
    readEmployer(), readContractors(), readStubs(year + 1, null), readStubs(year, null), readStubs(year - 1, null), readPaymentSetup(),
  ]);
  const open = overview.periods.find((p) => !p.submitted && p.payday);
  const detail = open ? await readPayrollPeriod(open.id) : null;
  const lines = detail?.preview?.lines ?? [];
  return { overview, people, employer, contractors, bankLeadDays: payment.in_use?.bank_lead_days ?? null, transferService: payment.in_use?.transfer_service ?? null, stubs: [...ahead, ...now], lastYear: last, open, unpaidWork: lines.some((l) => l.worked_hours + l.sick_hours + l.pto_hours + l.holiday_hours > 0 || l.basis === "ANNUAL_SALARY") };
}

function Blocked({ reason }: { reason: string }) {
  // "Add a contractor" or "add an employee" name no code, so people is the fallback for those.
  const fix = fixFor("", reason) ?? (/employee/i.test(reason) ? { to: ROUTES.people, label: "Open people" } : null);
  return (
    <p className="text-sm">
      {reason}{" "}
      {fix && (
        <Button asChild variant="outline"><Link to={fix.to}>
          {fix.label}
        </Link></Button>
      )}
    </p>
  );
}

/** Route: /hub/team/payroll/more (pay managers). */
export default function MorePayPage() {
  const [params] = useSearchParams();
  /** Undefined: nothing picked yet, so a "pay them again" link decides. */
  const [picked, setKind] = useState<RunKind | null | undefined>(params.has("fix") ? "FIX_MISTAKE" : undefined);
  const [fixing, setFixing] = useState<Fixing>();
  const facts = useQuery({ queryKey: ["workforce", "more-pay"], queryFn: readFacts });
  const header = (
    <PageHeader
      title="More pay options"
      description={
        <Button asChild variant="outline"><Link to={ROUTES.periods}>
          Back to pay periods
        </Link></Button>
      }
    />
  );
  if (facts.error || !facts.data)
    return (
      <PageShell>
        {header}
        {facts.error && twoStepHelp.needed(errorText(facts.error)) ? (
          <TwoStepRequired />
        ) : facts.error ? (
          <LoadErrorState label="Pay options" detail={errorText(facts.error)} onRetry={() => void facts.refetch()} />
        ) : (
          <LoadingState label="Loading pay options…" />
        )}
      </PageShell>
    );
  const d = facts.data;
  const staff = d.overview.staff.filter((s) => s.active);
  // In January the pay to fix is often last year's.
  const all = [...d.stubs, ...d.lastYear];
  const runs = new Set(all.filter((s) => !s.superseded).map((s) => s.run_id)).size;
  const on = rulesDate();
  const missing = missingOn(d.employer, on);
  const options = availableRunKinds({
    today: todayInDenver(),
    // The payday a new run starts with; each run then checks the payday that is picked.
    payday: earliestPayday("ACH", on, d.bankLeadDays),
    setupComplete: missing.length === 0,
    setupMissing: setupWords(missing),
    activeStaffCount: staff.length,
    scheduledRunOpen: !!d.open,
    openPeriodHasUnpaidWork: d.unpaidWork,
    unsentApprovedRunCount: runs,
    sentRunCount: runs,
    usContractorCount: d.contractors.filter((c) => c.active && !c.outside_us).length,
    nonUsContractorCount: d.contractors.filter((c) => c.active && c.outside_us).length,
    internationalTransferServiceSetUp: !!d.transferService,
  }).filter((o) => o.kind !== "REGULAR");
  const data: Facts = {
    staff,
    periods: d.overview.periods,
    rates: [...d.people.rates].sort((a, b) => b.effective_on.localeCompare(a.effective_on)) as Facts["rates"],
    employer: d.employer,
    contractors: d.contractors,
    bankLeadDays: d.bankLeadDays,
    transferService: d.transferService,
    taxed: new Set(
      all.filter((s) => !s.superseded && s.content.employeeTaxes.some((t) => t.code === "FIT" && t.cents > 0) && s.content.earnings.some((e) => e.kind !== "BONUS" && e.kind !== "COMMISSION" && e.cents > 0)).map((s) => s.staff_id),
    ),
  };
  // Paying someone again after their pay was reversed: who, and a payday in the new year, filled in.
  const again = params.get("again");
  const after = params.get("after");
  const abroad = d.contractors.find((c) => c.contractor_id === again)?.outside_us;
  const againKind: RunKind | null = !again ? null : params.get("type") !== "contractor" ? "OFF_CYCLE" : abroad ? "NON_US_CONTRACTOR" : "US_CONTRACTOR";
  const kind = picked === undefined ? againKind : picked;
  const nextYear = after && todayInDenver().slice(0, 4) > after.slice(0, 4);
  const initial: Record<string, string> | undefined =
    again && kind === againKind
      ? {
          [params.get("type") === "contractor" ? "contractor" : "staff"]: again,
          ...(params.get("period") ? { period: params.get("period")! } : {}),
          ...(nextYear ? { payday: earliestPayday("ACH", on, d.bankLeadDays) } : {}),
        }
      : undefined;
  const chosen = options.find((o) => o.kind === kind);
  return (
    <PageShell>
      {header}
      {!chosen ? (
        <ul className="grid gap-3 md:grid-cols-2">
          {options.map((o) => (
            <li key={o.kind} className="space-y-2 rounded-xl border bg-card p-4">
              {o.available ? (
                <>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setFixing(undefined);
                      setKind(o.kind);
                    }}
                  >
                    {plain(o.title)}
                  </Button>
                  <p className="text-sm text-muted-foreground">{plain(o.description)}</p>
                </>
              ) : (
                <>
                  <h2 className="font-display text-lg">{plain(o.title)}</h2>
                  <p className="text-sm text-muted-foreground">{plain(o.description)}</p>
                  <Blocked reason={plain(`${o.blockedReason} ${o.fix}`)} />
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="max-w-3xl space-y-4">
          <Button variant="ghost" onClick={() => setKind(null)}>
            All pay options
          </Button>
          <h2 className="font-display text-xl">{fixing ? "Pay what was missed" : plain(chosen.title)}</h2>
          {!chosen.available ? (
            // Reached from a link, such as "Pay them in a new run".
            !hasRunRules(on) ? <NoRulesYet year={on.slice(0, 4)} /> : <Blocked reason={plain(`${chosen.blockedReason} ${chosen.fix}`)} />
          ) : chosen.kind === "FIX_MISTAKE" ? (
            <FixMistake
              stubs={all}
              names={new Map(d.overview.staff.map((s) => [s.id, s.name]))}
              onUnderpaid={(stub) => {
                setFixing({ staffId: stub.staff_id, runId: stub.run_id, stubId: stub.id, periodStart: stub.content.periodStart, periodEnd: stub.content.periodEnd });
                setKind("OFF_CYCLE");
              }}
            />
          ) : (
            <NewRun key={`${chosen.kind}-${fixing?.stubId ?? ""}`} initial={initial} kind={chosen.kind} facts={data} fixing={fixing} onFix={() => setKind("FIX_MISTAKE")} />
          )}
        </div>
      )}
    </PageShell>
  );
}
