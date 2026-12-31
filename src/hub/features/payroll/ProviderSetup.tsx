import { errorText } from "./errors";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adapterFor, BY_HAND, type CodeField } from "./adapters";
import { readProviderCodes, saveProviderCodes } from "./api";
import type { PayrollOverview, ProviderCodes } from "./model";
import type { Act } from "./types";

interface ProviderSetupProps {
  data: PayrollOverview;
  pending: boolean;
  act: Act;
}

function readForm(form: HTMLFormElement, fields: CodeField[]): ProviderCodes {
  const values = new FormData(form);
  const codes: ProviderCodes = {};
  for (const field of fields) {
    const text = String(values.get(field.key) ?? "").trim();
    if (values.has(`${field.key}:hand`)) codes[field.key] = BY_HAND;
    else if (text) codes[field.key] = text;
  }
  return codes;
}

/** Names that differ in every provider account. Blank stays "Needs setup" and stops the file. */
export function ProviderSetup({ data, pending, act }: ProviderSetupProps) {
  const provider = data.provider;
  const fields = provider ? adapterFor(provider).codes : undefined;
  const query = useQuery({ queryKey: ["workforce", "payroll-codes", data.me, provider], queryFn: readProviderCodes, enabled: Boolean(fields) });
  if (!provider || !fields) return null;
  return (
    <section id="provider-codes" className="scroll-mt-20 space-y-3">
      <h2 className="font-display text-xl">{provider} setup</h2>
      <p className="text-sm text-muted-foreground">
        In {provider}, open Payroll, Schedule, Current Payroll, then View Time Import Spreadsheet. Copy each value exactly from the file it gives you.
      </p>
      {query.isPending ? (
        <p role="status">Loading {provider} setup…</p>
      ) : query.isError ? (
        <div role="alert" className="space-y-2">
          <p>
            {provider} setup could not load. {errorText(query.error)}
          </p>
          <Button onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      ) : (
        <form
          key={query.data.version}
          className="space-y-4 rounded-xl border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            const codes = readForm(event.currentTarget, fields);
            void act(() => saveProviderCodes(provider, codes, query.data.version), `${provider} setup saved.`, true);
          }}
        >
          <div className="grid gap-4 md:grid-cols-2">
            {fields.map((field) => {
              const saved = query.data.codes[field.key];
              const id = `code-${field.key}`;
              if (field.confirm)
                return (
                  <div key={field.key} className="space-y-1 text-sm md:col-span-2">
                    <label className="flex min-h-11 items-center gap-3">
                      <input type="checkbox" name={field.key} value="YES" defaultChecked={saved === "YES"} aria-describedby={`${id}-help`} className="h-5 w-5 shrink-0" />
                      <span>{field.label}</span>
                    </label>
                    <p id={`${id}-help`} className="text-muted-foreground">
                      {saved ? "" : "Needs setup. "}
                      {field.help}
                    </p>
                  </div>
                );
              return (
                <div key={field.key} className="space-y-1 text-sm">
                  <label htmlFor={id}>{field.label}</label>
                  <Input id={id} name={field.key} maxLength={100} autoComplete="off" defaultValue={saved === BY_HAND ? "" : saved} aria-describedby={`${id}-help`} className="h-11" />
                  <p id={`${id}-help`} className="text-muted-foreground">
                    {saved ? "" : "Needs setup. "}
                    {field.help}
                  </p>
                  {field.byHand && (
                    <label className="flex min-h-11 items-center gap-3">
                      <input type="checkbox" name={`${field.key}:hand`} defaultChecked={saved === BY_HAND} aria-label={`${field.label}: enter by hand instead`} className="h-5 w-5 shrink-0" />
                      <span>Enter by hand instead</span>
                    </label>
                  )}
                </div>
              );
            })}
          </div>
          <Button type="submit" disabled={pending}>
            Save setup
          </Button>
        </form>
      )}
    </section>
  );
}
