import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { PrescriptionCurrentStatus } from "./prescription-api";
import { usageWords } from "./labels";

interface UsageEvidenceProps {
  usage: PrescriptionCurrentStatus["usage"];
  /** Left out only where the record does not carry the unit. */
  unit?: string;
  state?: string;
}
/** The amount left, then how it was used. Every prescription and refill screen shows it from here. */
export function UsageEvidence({ usage, unit, state }: UsageEvidenceProps) {
  const words = usageWords(usage, unit, state);
  return <div className="space-y-1 text-sm">
    <p className="text-base font-semibold">{words.left}</p>
    {words.detail.map(line => <p key={line}>{line}</p>)}
  </div>;
}

interface MoreActionsProps { children: ReactNode; about: string }
/** Rare actions, one press away. Keep the reason for a disabled action outside, where it can be read. */
export function MoreActions({ children, about }: MoreActionsProps) {
  return <details className="group/more min-w-0">
    <summary className="inline-flex min-h-11 cursor-pointer items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"><ChevronRight className="h-4 w-4 shrink-0 group-open/more:rotate-90" aria-hidden="true" />More<span className="sr-only"> actions for {about}</span></summary>
    <div className="space-y-3 pb-1 pt-1">{children}</div>
  </details>;
}
