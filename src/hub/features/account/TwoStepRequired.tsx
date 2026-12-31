import { useEffect } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { twoStepHelp } from "./two-step";
import { showingGate } from "./two-step-gate";
import { TwoStepPrompt } from "./TwoStepPrompt";
import { useTwoStep } from "./use-two-step";

/**
 * In place of a page the server would not load without the code. Someone with no authenticator app goes straight to
 * setting one up; anyone else enters the code here, and everything that was refused then loads again.
 */
export function TwoStepRequired() {
  const state = useTwoStep();
  const location = useLocation();
  useEffect(() => showingGate(), []);
  if (state.isPending) return <LoadingState label="Checking your sign-in…" />;
  if (state.data && !state.data.factorId)
    return <Navigate to={twoStepHelp.path} replace state={{ from: `${location.pathname}${location.search}` }} />;
  return (
    <div role="status" className="space-y-3 rounded-xl border border-warning bg-card p-4 text-sm">
      <p>Enter the code from your authenticator app to open this page.</p>
      <TwoStepPrompt />
    </div>
  );
}
