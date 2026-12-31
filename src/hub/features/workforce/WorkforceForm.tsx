import { hubTabStorage } from "../../lib/hub-storage.ts";
import { z } from "zod";
import { useAuth } from "@/hub/contexts/auth-context";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { TwoStepRefusal } from "@/hub/features/account/TwoStepRefusal";
export interface FormField {
  name: string;
  label: string;
  type?:
    | "text"
    | "number"
    | "date"
    | "datetime-local"
    | "checkbox"
    | "textarea";
  optional?: boolean;
  value?: string | number | boolean | null;
  options?: { value: string; label: string }[];
}
interface WorkforceFormProps {
  title: string;
  fields: FormField[];
  pending: boolean;
  submit: (
    values: Record<string, string | boolean>,
    requestId: string,
  ) => Promise<boolean>;
  button?: string;
  description?: string;
  onDirtyChange?: (dirty: boolean) => void;
  /** Shown beside the button once the save is confirmed. */
  success?: string;
  /** Changing this reloads the starting values without losing the last result. */
  valuesKey?: string | number;
  /** Values to fill in for other fields when this field changes. */
  autofill?: (name: string, value: string) => Record<string, string>;
  /** Why this form cannot be used yet. Replaces the fields. */
  unavailable?: string;
  /** Save by itself once the sign-in code is accepted. */
  finishAfterCode?: boolean;
  /** Told what was chosen when the save needs the code, to bring it back after setting up an authenticator. */
  onNeedsCode?: (values: Record<string, string | boolean>) => void;
}
export function WorkforceForm({
  title,
  fields,
  pending,
  submit,
  button = "Save",
  description,
  onDirtyChange,
  success = "Saved.",
  valuesKey,
  autofill,
  unavailable,
  finishAfterCode,
  onNeedsCode,
}: WorkforceFormProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const { session } = useAuth();
  const pointerKey = `lrv:staff-form-request:${session?.user.id}:${title}`;
  const newRequestId = () => {
    const value = crypto.randomUUID();
    try {
      hubTabStorage.setItem(pointerKey, value);
    } catch {
      /* ID-only recovery is best effort in restricted browser storage. */
    }
    return value;
  };
  const [requestId, setRequestId] = useState(() => {
    try {
      const saved = hubTabStorage.getItem(pointerKey);
      if (saved && z.string().uuid().safeParse(saved).success) return saved;
    } catch {
      /* Restricted browser storage. */
    }
    return newRequestId();
  });
  const id = useId();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  if (unavailable)
    return (
      <section className="space-y-2 rounded-xl border bg-card p-4">
        <h2 className="font-display text-lg">{title}</h2>
        <p>{unavailable}</p>
      </section>
    );
  return (
    <form
      ref={formRef}
      key={`${id}-${valuesKey ?? ""}-${revision}`}
      className="space-y-3 rounded-xl border bg-card p-4"
      onChange={(event) => {
        setSent(false);
        onDirtyChange?.(true);
        const changed = event.target;
        if (!autofill || !(changed instanceof HTMLSelectElement)) return;
        for (const [name, value] of Object.entries(
          autofill(changed.name, changed.value),
        )) {
          const field = event.currentTarget.elements.namedItem(name);
          if (field instanceof HTMLInputElement) field.value = value;
        }
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const values = Object.fromEntries(
          fields.map((f) => [
            f.name,
            f.type === "checkbox"
              ? data.has(f.name)
              : String(data.get(f.name) ?? ""),
          ]),
        );
        try {
          setError("");
          setSent(false);
          if (await submit(values, requestId)) {
            setSent(true);
            setRevision((v) => v + 1);
            setRequestId(newRequestId());
            onDirtyChange?.(false);
          }
        } catch (e) {
          const message = e instanceof Error ? e.message : "Please check the form.";
          if (twoStepHelp.needed(message)) onNeedsCode?.(values);
          setError(message);
        }
      }}
    >
      <h2 className="font-display text-lg">{title}</h2>
      {description && (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {fields.map((f) => (
          <div key={f.name} className="space-y-1 text-sm">
            <label htmlFor={`${id}-${f.name}`}>{f.label}</label>
            {f.options ? (
              <select
                id={`${id}-${f.name}`}
                name={f.name}
                required={!f.optional}
                defaultValue={String(f.value ?? "")}
                className="h-11 w-full rounded-md border bg-background px-3"
              >
                <option value="">Choose…</option>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : f.type === "checkbox" ? (
              <input
                id={`${id}-${f.name}`}
                name={f.name}
                type="checkbox"
                defaultChecked={Boolean(f.value)}
                className="ml-3 h-5 w-5 align-middle"
              />
            ) : (
              <Input
                id={`${id}-${f.name}`}
                name={f.name}
                type={f.type ?? "text"}
                step={f.type === "number" ? "any" : undefined}
                required={!f.optional}
                defaultValue={
                  f.value === null || f.value === undefined
                    ? ""
                    : String(f.value)
                }
                className="h-11"
              />
            )}
          </div>
        ))}
      </div>
      {/* The result sits beside the button so it is in view on a phone. */}
      {error && twoStepHelp.needed(error) ? (
        <TwoStepRefusal onAccepted={finishAfterCode ? () => formRef.current?.requestSubmit() : undefined} />
      ) : (
        error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )
      )}
      {sent && (
        <p role="status" className="text-sm font-medium text-success">
          {success}
        </p>
      )}
      <Button disabled={pending} type="submit">
        {pending ? "Saving…" : button}
      </Button>
      <Button
        type="button"
        variant="ghost"
        disabled={pending}
        onClick={() => {
          if (
            window.confirm(
              "Reset this form? If a save was not confirmed, check saved records before creating a new request.",
            )
          ) {
            setRequestId(newRequestId());
            setRevision((v) => v + 1);
            setError("");
            setSent(false);
            onDirtyChange?.(false);
          }
        }}
      >
        Reset form
      </Button>
    </form>
  );
}
