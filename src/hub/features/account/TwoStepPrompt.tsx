import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CodeForm } from "./CodeForm";
import { useGateShown } from "./two-step-gate";
import { twoStepHelp } from "./two-step";
import { useTwoStep } from "./use-two-step";

/**
 * Open this where the server says two-step sign-in is needed. Someone with an
 * authenticator app gets "Enter your code"; anyone else is sent to set one up.
 */
export function TwoStepPrompt() {
  const state = useTwoStep();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  if (!state.data?.factorId)
    return (
      <Button asChild variant="outline">
        <Link to={twoStepHelp.path} state={{ from: `${location.pathname}${location.search}` }}>{twoStepHelp.label}</Link>
      </Button>
    );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">Enter your code</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Enter your code</DialogTitle>
          <DialogDescription>Open your authenticator app and type the code for The Living Room Vet. Then save again.</DialogDescription>
        </DialogHeader>
        <CodeForm factorId={state.data.factorId} button="Confirm" onAccepted={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

/** A strip above pages that save payroll, only while this sign-in has not passed the code. */
export function TwoStepNotice() {
  const state = useTwoStep();
  const asked = useGateShown();
  if (asked || !state.data || state.data.passed) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning bg-card p-3 text-sm">
      <p className="flex items-center gap-2">
        <ShieldCheck aria-hidden className="h-4 w-4 shrink-0 text-warning" />
        Payroll changes need two-step sign-in.
      </p>
      <TwoStepPrompt />
    </div>
  );
}
