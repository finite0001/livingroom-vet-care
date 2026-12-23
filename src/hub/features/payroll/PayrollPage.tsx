import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hub/contexts/auth-context";
import { usePageTitle } from "@/hooks/use-page-title";
import { payrollCommand, readPayroll } from "./api";
import type { PayrollAction } from "./model";
import { Adjustments } from "./Adjustments";
import { EmployeeMatches } from "./EmployeeMatches";
import { PeriodSteps } from "./PeriodSteps";
import { MyReimbursements, Reimbursements } from "./Reimbursements";

export default function PayrollPage() {
  usePageTitle("Payroll");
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
  async function act(work: () => Promise<unknown>, done = "Saved.") {
    setPending(true);
    setError("");
    setNotice("");
    try {
      await work();
      setNotice(done);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
      return false;
    } finally {
      await cache.invalidateQueries({ queryKey: ["workforce"] });
      setPending(false);
    }
  }
  const send = (action: PayrollAction, data: unknown, id: string, done?: string) =>
    act(() => payrollCommand(action, data, id), done);
  const d = query.data;
  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-6">
      <header>
        <h1 className="font-display text-2xl">Payroll</h1>
        <p className="text-sm text-muted-foreground">
          {d && !d.can_pay
            ? "Your expense reimbursements."
            : "Prepare approved hours and pay. Your payroll provider calculates taxes and pays the team."}
        </p>
      </header>
      {query.isPending ? (
        <p role="status">Loading payroll…</p>
      ) : query.isError ? (
        <div role="alert" className="space-y-2">
          <p>Payroll could not load. {query.error.message}</p>
          <Button className="min-h-11" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      ) : d && !d.can_pay ? (
        <MyReimbursements data={d} />
      ) : (
        d && (
          <>
            <PeriodSteps data={d} pending={pending} act={act} send={send} />
            <Adjustments data={d} pending={pending} send={send} />
            <Reimbursements data={d} pending={pending} send={send} />
            <EmployeeMatches data={d} pending={pending} send={send} />
          </>
        )
      )}
      {(error || notice) && (
        <div className="sticky bottom-20 z-10 rounded-xl border bg-card p-3 text-sm shadow-lg md:bottom-4">
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : (
            <p role="status">{notice}</p>
          )}
        </div>
      )}
    </div>
  );
}
