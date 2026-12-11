import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

interface ProcedureChoice {
  id: string;
  name: string;
}

interface ProcedureChoicesProps {
  label: string;
  options: ProcedureChoice[];
  selected: ProcedureChoice[];
  limit: number;
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
}

export function ProcedureChoices({
  label,
  options,
  selected,
  limit,
  onAdd,
  onRemove,
}: ProcedureChoicesProps) {
  const inputId = useId();
  const remaining = options.filter(
    (option) => !selected.some((item) => item.id === option.id),
  );

  return (
    <div className="space-y-2">
      <Label htmlFor={inputId}>{label}</Label>
      <select
        id={inputId}
        className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        disabled={remaining.length === 0 || selected.length >= limit}
        value=""
        onChange={(event) => onAdd(event.target.value)}
      >
        <option value="">
          {selected.length >= limit
            ? `Limit of ${limit} procedures reached`
            : remaining.length ? "Add a procedure" : "No more eligible procedures"}
        </option>
        {remaining.map((option) => (
          <option key={option.id} value={option.id}>{option.name}</option>
        ))}
      </select>
      {selected.length > 0 && (
        <ul className="divide-y rounded-md border px-3">
          {selected.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-2 text-sm">
              <span>{item.name}</span>
              <Button
                type="button"
                variant="ghost"
                aria-label={`Remove ${item.name}`}
                onClick={() => onRemove(item.id)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
