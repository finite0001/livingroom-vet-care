import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { safeHubRedirect } from "@/hub/lib/safe-redirect";
import { supabase } from "@/integrations/supabase/client";
import { CodeForm } from "./CodeForm";
import { useTwoStep } from "./use-two-step";

interface Enrolment {
  id: string;
  qr: string;
  secret: string;
}

/** A new authenticator app. An earlier unfinished attempt is cleared first. */
async function enrol(): Promise<Enrolment> {
  const factors = await supabase.auth.mfa.listFactors();
  if (factors.error) throw factors.error;
  for (const stale of factors.data.all.filter((f) => f.factor_type === "totp" && f.status === "unverified")) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId: stale.id });
    if (error) throw error;
  }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", issuer: "The Living Room Vet", friendlyName: "Authenticator app" });
  if (error) throw error;
  return { id: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

export default function TwoStepPage() {
  const state = useTwoStep();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  const [setup, setSetup] = useState<Enrolment | null>(null);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function start() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setSetup(await enrol());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(factorId: string) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId });
    if (error) throw error;
    await supabase.auth.refreshSession();
    setRemoving(false);
    setNotice("Two-step sign-in is off.");
  }

  const factorId = state.data?.factorId ?? null;
  return (
    <PageShell>
      <PageHeader title="Two-step sign-in" description="A code from your phone, on top of your password. Payroll needs it." />
      <div className="max-w-xl space-y-4">
        {notice && <p role="status" className="text-sm font-medium text-success">{notice}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {state.isError ? (
          <LoadErrorState label="Two-step sign-in" detail={state.error.message} onRetry={() => void state.refetch()} />
        ) : !state.data ? (
          <LoadingState label="Checking two-step sign-in…" />
        ) : factorId ? (
          <section className="space-y-3 rounded-xl border bg-card p-4">
            <h2 className="font-display text-lg">On</h2>
            {removing ? (
              <>
                <p className="text-sm">Type a new code to turn it off.</p>
                <CodeForm factorId={factorId} button="Turn off" onAccepted={() => remove(factorId)} />
                <Button variant="ghost" onClick={() => setRemoving(false)}>Keep it on</Button>
              </>
            ) : (
              <>
                {state.data.passed ? (
                  <p className="text-sm">You can save payroll now.</p>
                ) : (
                  <>
                    <p className="text-sm">Type the code from your authenticator app to save payroll.</p>
                    <CodeForm factorId={factorId} button="Confirm" />
                  </>
                )}
                <Button variant="outline" onClick={() => { setRemoving(true); setNotice(""); }}>Remove</Button>
              </>
            )}
          </section>
        ) : setup ? (
          <section className="space-y-3 rounded-xl border bg-card p-4">
            <h2 className="font-display text-lg">Scan with your authenticator app</h2>
            <img src={setup.qr} alt="QR code for your authenticator app" className="h-44 w-44 rounded-lg border bg-card p-1" />
            <p className="text-sm">Cannot scan? Type this key into the app:</p>
            <p className="break-all font-mono text-sm">{setup.secret}</p>
            <CodeForm factorId={setup.id} button="Finish" onAccepted={() => { setSetup(null); setNotice("Two-step sign-in is on."); }} />
          </section>
        ) : (
          <section className="space-y-3 rounded-xl border bg-card p-4">
            <h2 className="font-display text-lg">Off</h2>
            <p className="text-sm">You need an authenticator app on your phone, such as Google Authenticator or your phone's password app.</p>
            <Button disabled={busy} onClick={() => void start()}>Set up</Button>
          </section>
        )}
        {from && (
          <p className="text-sm">
            <Link className="underline" to={safeHubRedirect(from)}>Go back</Link>
          </p>
        )}
      </div>
    </PageShell>
  );
}
