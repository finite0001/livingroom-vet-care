import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { errorText } from "./errors";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { TwoStepNotice } from "@/hub/features/account/TwoStepPrompt";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { refreshStaffFacts } from "@/hub/lib/refresh-staff";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { TwoStepRefusal } from "@/hub/features/account/TwoStepRefusal";
import { TwoStepRequired } from "@/hub/features/account/TwoStepRequired";
import { payrollCommand, readPayroll } from "./api";
import type { PayrollAction } from "./model";
import { Adjustments } from "./Adjustments";
import { EmployeeMatches } from "./EmployeeMatches";
import { DueSoon } from "./due/DueSoon";
import { PayrollActions } from "./PayrollActions";
import { WaitingForYou } from "./WaitingForYou";
import { PeriodSteps } from "./PeriodSteps";
import { ProviderSetup } from "./ProviderSetup";
import { MyReimbursements, Reimbursements } from "./Reimbursements";
import { YearFixLink, YearNotice } from "./year/Entry";

export default function PayrollPage() {
  const { session } = useAuth();
  const user = session?.user.id;
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ["workforce", "payroll", user],
    queryFn: readPayroll,
    enabled: Boolean(user),
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  /** Runs one change at a time, then reloads. Returns false when it was not saved. */
  /** A save to finish by itself once the code is accepted. */
  const [afterCode, setAfterCode] = useState<() => void>();
  async function act(work: () => Promise<unknown>, done = "Saved.", finishAfterCode = false) {
    setAfterCode(undefined);
    setPending(true);
    setError("");
    setNotice("");
    try {
      await work();
      setNotice(done);
      return true;
    } catch (e) {
      setError(errorText(e, "Could not save."));
      if (finishAfterCode) setAfterCode(() => () => void act(work, done, true));
      return false;
    } finally {
      await refreshStaffFacts(cache);
      setPending(false);
    }
  }
  const send = (action: PayrollAction, data: unknown, id: string, done?: string) =>
    act(() => payrollCommand(action, data, id), done);
  const d = query.data;
  const [params] = useSearchParams();
  return (
    <PageShell>
      <PageHeader
        path="/hub/team/payroll"
        description={
          d && !d.can_pay
            ? "Your expense reimbursements."
            : d?.provider
              ? "Prepare approved hours and pay. Your payroll provider calculates taxes and pays the team."
              : "Approve hours, check the paychecks and pay the team."
        }
        actions={
          d && (
            <>
              <Button asChild variant="ghost">
                <Link to="/hub/team/payroll/paystubs">My paystubs</Link>
              </Button>
              {d.can_pay && <PayrollActions />}
            </>
          )
        }
      />
      {d?.can_pay && <TwoStepNotice />}
      {d && !d.two_step_needed && <WaitingForYou staff={d.staff} />}
      {query.isPending ? (
        <LoadingState label="Loading payroll…" />
      ) : d?.two_step_needed || (query.isError && twoStepHelp.needed(errorText(query.error))) ? (
        <TwoStepRequired />
      ) : query.isError ? (
        <LoadErrorState label="Payroll" detail={errorText(query.error)} onRetry={() => void query.refetch()} />
      ) : d && !d.can_pay ? (
        <MyReimbursements data={d} />
      ) : (
        d && (
          <>
            <YearNotice />
            <PeriodSteps data={d} pending={pending} act={act} send={send} />
            <DueSoon />
            {!d.provider && (
              <section aria-label="Fix a mistake" className="space-y-2">
                <Button asChild variant="outline">
                  <Link to="/hub/team/payroll/more?fix=1">Fix a payroll mistake</Link>
                </Button>
              </section>
            )}
            {/* With no outside provider, a new adjustment starts from "Fix a payroll mistake". */}
            {(d.provider || d.adjustments.length > 0 || params.has("adjust")) && (
              <Adjustments data={d} pending={pending} send={send} open={params.has("adjust")} canAdd={!!d.provider || params.has("adjust")} />
            )}
            <Reimbursements data={d} pending={pending} send={send} />
            {d.provider && (
              <>
                <EmployeeMatches data={d} pending={pending} send={send} />
                <ProviderSetup data={d} pending={pending} act={act} />
              </>
            )}
          </>
        )
      )}
      {(error || notice) && (
        <div className="sticky bottom-20 z-10 rounded-xl border bg-card p-3 text-sm shadow-lg md:bottom-4">
          {error && twoStepHelp.needed(error) ? (
            <TwoStepRefusal onAccepted={afterCode} />
          ) : error ? (
            <p role="alert" className="text-destructive">
              {error} <YearFixLink message={error} />
            </p>
          ) : (
            <p role="status">{notice}</p>
          )}
        </div>
      )}
    </PageShell>
  );
}
