import { errorText } from "../errors";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useAuth } from "@/hub/contexts/auth-context";
import { denverToday, niceMoment } from "../due/dates";
import { Card, ErrorText, Field, SaveForm } from "../due/ui";
import { useSave } from "../due/use-save";
import { auditorCommand, readGrants } from "./api";

function Revoke({ id }: { id: string }) {
  const state = useSave();
  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" disabled={state.pending} onClick={() => void state.save(() => auditorCommand("revoke", id, {}))}>End access now</Button>
      {state.error && <ErrorText message={state.error} />}
    </div>
  );
}

const plusDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

function Grant() {
  const state = useSave();
  const [made, setMade] = useState(0);
  const today = denverToday();
  return (
    <Card>
      <h2 className="font-display text-lg">Give an accountant access</h2>
      <p className="text-sm text-muted-foreground">They create their own account first. Then enter the email they signed up with.</p>
      <SaveForm
        key={made}
        state={state}
        button="Give access"
        onSave={async (values, id) => {
          await auditorCommand("grant", id, {
            auditor_email: String(values.get("auditor")).trim(),
            expires_at: `${String(values.get("until"))}T23:59:00-07:00`,
            note: String(values.get("note")).trim(),
            show_account_numbers: values.get("numbers") === "on",
          });
          setMade((n) => n + 1);
        }}
      >
        <Field label="Their email">
          <Input name="auditor" type="email" autoComplete="off" required />
        </Field>
        <Field label="Last day of access">
          <Input name="until" type="date" required min={today} max={plusDays(today, 399)} defaultValue={plusDays(today, 30)} />
        </Field>
        <Field label="Who is this? (optional)"><Input name="note" maxLength={300} /></Field>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="numbers" className="h-5 w-5" />
          Let them see the employer's account numbers
        </label>
      </SaveForm>
    </Card>
  );
}

/** Administrators give and end access. Pay managers can see who has it. */
export default function AccessPage() {
  const { session, hasRole } = useAuth();
  const admin = hasRole("ADMIN");
  const grants = useQuery({ queryKey: ["workforce", "payroll-accountant-access", session?.user.id], queryFn: readGrants, enabled: Boolean(session) });
  return (
    <PageShell>
      <PageHeader title="Accountant access" description="Who outside the clinic can read the payroll records, and until when." />
      {grants.isPending ? (
        <LoadingState label="Loading access…" />
      ) : grants.isError ? (
        <LoadErrorState label="Accountant access" detail={errorText(grants.error)} onRetry={() => void grants.refetch()} />
      ) : (
        <>
          {admin ? <Grant /> : <p className="text-sm">An administrator gives and ends access.</p>}
          <Card>
            <h2 className="font-display text-lg">Access given</h2>
            {grants.data.length === 0 && <p className="text-sm">Nobody outside the clinic has access.</p>}
            <ul className="space-y-3">
              {grants.data.map((g) => (
                <li key={g.id} className="space-y-2 border-b pb-3 text-sm last:border-0">
                  <p className="font-medium">{g.note || "Accountant"}: {g.active ? "has access" : g.revoked_at ? "ended" : "expired"}</p>
                  <p className="text-muted-foreground">
                    Until {niceMoment(g.expires_at)}. Given by {g.granted_by ?? "an administrator"}. {g.show_account_numbers ? "Can see" : "Cannot see"} employer account numbers.
                  </p>
                  <p className="break-all font-mono text-xs">{g.auditor_email ?? g.auditor_id}</p>
                  {g.active && admin && <Revoke id={g.id} />}
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </PageShell>
  );
}
