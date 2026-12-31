import { errorText } from "../errors";
import { useEffect, useContext, createContext, useId, type FormEvent, type ReactNode, type SelectHTMLAttributes, type InputHTMLAttributes } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { LoadErrorState } from "@/hub/components/shared/LoadErrorState";
import { LoadingState } from "@/hub/components/shared/LoadingState";
import { PageHeader } from "@/hub/components/shared/PageHeader";
import { PageShell } from "@/hub/components/shared/PageShell";
import { useAuth } from "@/hub/contexts/auth-context";
import { twoStepHelp } from "@/hub/features/account/two-step";
import { TwoStepRequired } from "@/hub/features/account/TwoStepRequired";
import { readMe } from "./api";
import type { Save } from "./use-save";

/** Set on a setup step with one form: saving it goes on to the next step. */
export const SetupNext = createContext<(() => void) | null>(null);

export const paths = {
  setup: "/hub/team/payroll/setup",
  people: "/hub/team/payroll/people-setup",
  mine: "/hub/team/payroll/my-details",
  contractors: "/hub/team/payroll/contractors",
};

interface Labelled {
  label: string;
  help?: ReactNode;
}
function Wrap({ id, label, help, children }: Labelled & { id: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1 text-sm">
      <label htmlFor={id} className="font-medium">{label}</label>
      {children}
      {help && <p id={`${id}-help`} className="text-muted-foreground">{help}</p>}
    </div>
  );
}
export function Field({ label, help, ...input }: Labelled & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <Wrap id={id} label={label} help={help}>
      <Input id={id} autoComplete="off" aria-describedby={help ? `${id}-help` : undefined} {...input} />
    </Wrap>
  );
}
export function Select({ label, help, options, placeholder = "Choose…", ...select }: Labelled & SelectHTMLAttributes<HTMLSelectElement> & { options: Record<string, string>; placeholder?: string | null }) {
  const id = useId();
  return (
    <Wrap id={id} label={label} help={help}>
      <NativeSelect id={id} aria-describedby={help ? `${id}-help` : undefined} {...select}>
        {placeholder !== null && <option value="">{placeholder}</option>}
        {Object.entries(options).map(([value, text]) => (
          <option key={value} value={value}>{text}</option>
        ))}
      </NativeSelect>
    </Wrap>
  );
}
export function Check({ label, ...input }: { label: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex min-h-11 items-center gap-3 text-sm">
      <input type="checkbox" className="h-5 w-5 shrink-0 accent-[hsl(var(--primary))]" {...input} />
      <span className="min-w-0">{label}</span>
    </label>
  );
}
export function Card({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} aria-label={title} className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <h2 className="font-display text-lg">{title}</h2>
      {children}
    </section>
  );
}
/** A closed row that shows its own state, so a page stays short until someone opens one task. */
export function Section({ title, status, done, children, open }: { title: string; status?: string; done?: boolean; children: ReactNode; open?: boolean }) {
  return (
    <details className="min-w-0 rounded-xl border bg-card p-4" open={open}>
      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg">{title}</h2>
        {status && <span className={done ? "text-sm font-medium text-success" : "text-sm font-medium text-primary"}>{status}</span>}
      </summary>
      <div className="space-y-3 pt-3">{children}</div>
    </details>
  );
}
export const Grid = ({ children }: { children: ReactNode }) => <div className="grid gap-3 md:grid-cols-2">{children}</div>;

export function Result({ save }: { save: Save }) {
  if (save.error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {save.error}
        {/two-step/i.test(save.error) && <> <Link className="underline" to={twoStepHelp.path}>Set up two-step sign-in</Link></>}
      </p>
    );
  if (save.done) return <p role="status" className="text-sm font-medium text-success">{save.done}</p>;
  return null;
}
/** A form whose values are read once, on submit. The result sits beside the button. */
export function Form({ save, button = "Save", onSubmit, children, disabled }: {
  save: Save;
  button?: string;
  onSubmit: (get: (name: string) => string, form: HTMLFormElement) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  const next = useContext(SetupNext);
  const onwards = !!next && button === "Save";
  useEffect(() => {
    if (onwards && save.done) next!();
    // Only a new result moves on; the callback changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save.done]);
  return (
    <form
      className="space-y-3"
      noValidate
      autoComplete="off"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        onSubmit((name) => String(data.get(name) ?? "").trim(), form);
      }}
    >
      {children}
      <Result save={save} />
      <Button type="submit" disabled={save.pending || disabled}>{save.pending ? "Saving…" : onwards ? "Save and next" : button}</Button>
    </form>
  );
}

/** A query for one signed-in person, under the shared "workforce" key so any save refreshes it. */
export function useRead<T>(name: string, read: () => Promise<T>, enabled = true) {
  const user = useAuth().session?.user.id;
  return useQuery({ queryKey: ["workforce", "payroll-setup", user, name], queryFn: read, enabled: !!user && enabled });
}
interface Readable {
  isPending: boolean;
  isError: boolean;
  error: Error | null;
  refetch: () => unknown;
}
/** Loading and failure for a set of reads. Returns null when all have arrived. */
export function waiting(label: string, ...queries: Readable[]) {
  const failed = queries.find((q) => q.isError);
  if (failed && twoStepHelp.needed(errorText(failed.error))) return <TwoStepRequired />;
  if (failed)
    return <LoadErrorState compact label={label} detail={errorText(failed.error)} onRetry={() => void queries.forEach((q) => q.isError && q.refetch())} />;
  if (queries.some((q) => q.isPending)) return <LoadingState label={`Loading ${label.toLowerCase()}…`} />;
  return null;
}
/** Setup screens are for pay managers. Everyone else is pointed to their own details. */
export function ManagerPage({ title, description, children, admin }: { title: string; description?: ReactNode; children: (me: string) => ReactNode; admin?: ReactNode }) {
  const me = useRead("me", readMe);
  const { hasRole } = useAuth();
  return (
    <PageShell>
      <PageHeader title={title} description={description} />
      {waiting("Payroll", me) ??
        (me.data?.two_step_needed ? <TwoStepRequired /> : null) ??
        (me.data?.can_pay ? children(me.data.me) : admin && hasRole("ADMIN") ? admin : (
          <p>Only a pay manager can set this up. <Link className="underline" to={paths.mine}>See your own pay details</Link>.</p>
        ))}
    </PageShell>
  );
}
