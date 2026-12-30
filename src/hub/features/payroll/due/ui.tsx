import { cloneElement, useId, type FormEvent, type ReactElement, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { needsTwoStep, twoStepPath } from "./links";
import type { useSave } from "./use-save";

/** The sentence the server gave, with where to go when it asks for two-step sign-in. */
export function ErrorText({ message }: { message: string }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {message.replace(/[.\s]*$/, ".")}{" "}
      {needsTwoStep(message) && <Link className="underline" to={twoStepPath}>Set up two-step sign-in</Link>}
    </p>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`min-w-0 space-y-3 rounded-xl border bg-card p-4 ${className}`}>{children}</section>;
}

interface SaveFormProps {
  state: ReturnType<typeof useSave>;
  button: string;
  onSave: (values: FormData, id: string) => Promise<unknown>;
  children: ReactNode;
}
export function SaveForm({ state, button, onSave, children }: SaveFormProps) {
  return (
    <form
      className="space-y-3"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        void state.save((id) => onSave(values, id));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
      {state.error && <ErrorText message={state.error} />}
      {state.saved && <p role="status" className="text-sm font-medium text-success">Saved.</p>}
      <Button type="submit" disabled={state.pending}>{state.pending ? "Saving…" : button}</Button>
    </form>
  );
}

/** A label above one control, tied to it by id so it is named by the label alone. */
export function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1 text-sm">
      <label className="block" htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
    </div>
  );
}

/** A table that scrolls inside its own box on a narrow screen. */
export function Table({ headers, rows, label }: { headers: string[]; rows: ReactNode[][]; label: string }) {
  return (
    // A box that scrolls has to be reachable with the keyboard.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="max-w-full overflow-x-auto" role="region" aria-label={label} tabIndex={0}>
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b text-muted-foreground">
            {headers.map((h) => (
              <th key={h} scope="col" className="py-2 pr-4 font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b last:border-0 align-top">
              {row.map((cell, j) => (
                <td key={j} className="py-2 pr-4">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
