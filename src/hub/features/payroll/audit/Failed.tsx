import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { TwoStepRequired } from "@/hub/features/account/TwoStepRequired";
import { ErrorText } from "../due/ui";
import { errorText } from "../errors";

/** A refusal is an answer, shown as its own sentence. Anything else is a load that can be tried again. */
export function Failed({ label, error, onRetry }: { label: string; error: unknown; onRetry: () => void }) {
  const said = errorText(error);
  if (twoStepHelp.needed(said)) return <TwoStepRequired />;
  if (/auditor access|access does not include|manager access required/i.test(said)) return <ErrorText message={said} />;
  return <LoadErrorState compact label={label} detail={said} onRetry={onRetry} />;
}
