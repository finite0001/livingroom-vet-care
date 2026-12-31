import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { Question } from "./requests";

export function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {help && <span className="block text-muted-foreground">{help}</span>}
    </label>
  );
}

interface AskProps {
  question: Question | undefined;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "date";
  required?: boolean;
}
/** A planner's question, in its own words. */
export function Ask({ question, value, onChange, type = "text", required = true }: AskProps) {
  if (!question) return null;
  return (
    <Field label={question.ask} help={question.help}>
      {question.choices ? (
        <NativeSelect value={value} required={required} onChange={(e) => onChange(e.target.value)}>
          {!value && <option value="">Choose…</option>}
          {question.choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </NativeSelect>
      ) : (
        <Input type={type} required={required} value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </Field>
  );
}

export function Pick({ label, value, onChange, options, help }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][]; help?: string }) {
  return (
    <Field label={label} help={help}>
      <NativeSelect value={value} required onChange={(e) => onChange(e.target.value)}>
        {!value && <option value="">Choose…</option>}
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}
