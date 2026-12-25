import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { denverOccurrences, formatDenverDateTime, occurrenceLabels, skippedTimeMessage } from "../scheduling/time.ts";

interface BoulderTimeFieldProps {
  readonly label: string;
  readonly local: string;
  /** Set only when staff picked one of two identical fall clock times. */
  readonly offset: string;
  readonly onChange: (value: { readonly local: string; readonly offset: string }) => void;
  readonly disabled?: boolean;
  readonly required?: boolean;
}
/** Enter a Boulder clock time. A skipped spring time is refused here; a repeated fall time asks which one. */
export function BoulderTimeField({ label, local, offset, onChange, disabled, required = true }: BoulderTimeFieldProps) {
  const id = useId();
  const choices = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(local) ? denverOccurrences(local) : [];
  const problem = local && !choices.length ? skippedTimeMessage : "";
  const chosen = choices.length === 1 ? choices[0] : choices.find(choice => choice.offset === offset);
  return <div className="grid min-w-0 content-start gap-1"><Label htmlFor={id}>{label}</Label>
    <Input id={id} className="min-h-11" type="datetime-local" step="1" required={required} disabled={disabled} value={local} aria-describedby={`${id}-zone ${id}-problem`} aria-invalid={problem ? true : undefined}
      onChange={event => onChange({ local: event.target.value, offset: "" })} />
    <p id={`${id}-zone`} className="text-xs text-muted-foreground">Boulder time{chosen && `: ${formatDenverDateTime(chosen.instant)}`}</p>
    <p id={`${id}-problem`} aria-live="polite" className="text-sm text-destructive empty:hidden">{problem}</p>
    {choices.length > 1 && <><Label htmlFor={`${id}-occurrence`}>This time happened twice that night. Which one?</Label>
      <select id={`${id}-occurrence`} required={required} disabled={disabled} className="min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm" value={offset}
        onChange={event => onChange({ local, offset: event.target.value })}>
        <option value="">Choose the first or second time</option>
        {choices.map((choice, index) => <option key={choice.instant} value={choice.offset}>{occurrenceLabels[index]} ({formatDenverDateTime(choice.instant).slice(-3)})</option>)}
      </select></>}
  </div>;
}
