import { useEffect, useRef } from "react";
import { TwoStepPrompt } from "./TwoStepPrompt";
import { useTwoStep } from "./use-two-step";

/** Beside a save the server refused for want of the code. The form stays as typed, so it only needs pressing again. */
export function TwoStepRefusal({ onAccepted }: { onAccepted?: () => void }) {
  const state = useTwoStep().data;
  const passed = !!state?.passed;
  // Finish only when the code is entered here: never again for a refusal that arrives already passed.
  const waiting = useRef(false);
  useEffect(() => {
    if (state && !state.passed) waiting.current = true;
    else if (state?.passed && waiting.current) {
      waiting.current = false;
      onAccepted?.();
    }
  }, [state, onAccepted]);
  return (
    <div role="alert" className="space-y-2 rounded-lg border border-warning p-3 text-sm">
      <p>{passed ? "Code accepted. Press the button again: what you typed is still here." : "Not saved yet: this needs your sign-in code. What you typed is kept."}</p>
      {!passed && <TwoStepPrompt />}
    </div>
  );
}
