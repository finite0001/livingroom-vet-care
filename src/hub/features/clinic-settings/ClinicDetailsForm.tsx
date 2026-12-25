import { useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { SectionCard } from "@/hub/components/shared/SectionCard";
import { useUnsavedChanges } from "@/hub/features/clinical/use-unsaved-changes";
import { builtInClinicDetails, clinicDetailsSchema, type ClinicDetails } from "@/shared/clinic-details";
import type { ClinicDetailsVersion } from "@/shared/clinic-settings-schemas";
import { errorCode, readClinicDetails, refreshClinicSettings, saveClinicDetails } from "@/shared/clinic-settings-api";
import { changedDetails, formatPhone } from "./clinic-details-model";

interface ClinicDetailsFormProps { actor: string; current: ClinicDetailsVersion }

export function ClinicDetailsForm({ actor, current }: ClinicDetailsFormProps) {
  const cache = useQueryClient();
  // The version these edits started from. A newer one never replaces typed work by itself.
  const [base, setBase] = useState(current);
  const [draft, setDraft] = useState(current.definition);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [newer, setNewer] = useState<ClinicDetailsVersion | null>(null);
  // The same save keeps its id, so trying again after a lost reply cannot save twice.
  const attempt = useRef({ id: "", content: "" });
  const dirty = changedDetails(base.definition, draft).length > 0;
  const guard = useUnsavedChanges(dirty || reason !== "", "Your changes to the clinic details are not saved yet.");

  function start(version: ClinicDetailsVersion) {
    setBase(version);
    setDraft(version.definition);
    setReason("");
    setErrors({});
    setNewer(null);
  }
  // With nothing typed, follow a change made elsewhere.
  if (!dirty && !reason && current.version > base.version) start(current);
  const save = useMutation({
    retry: false,
    mutationFn: (definition: ClinicDetails) => {
      const content = JSON.stringify([base.version, definition, reason.trim()]);
      if (attempt.current.content !== content) attempt.current = { id: crypto.randomUUID(), content };
      return saveClinicDetails(actor, { id: attempt.current.id, expectedVersion: base.version, definition, reason: reason.trim() });
    },
    onSuccess: async (saved) => {
      start(saved);
      toast.success("Clinic details saved");
      await refreshClinicSettings(cache);
    },
    onError: async (error) => {
      if (errorCode(error) !== "PT409") return;
      const latest = await readClinicDetails(actor).catch(() => null);
      if (latest) setNewer(latest.current);
    },
  });
  function submit(event: React.FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    const checked = clinicDetailsSchema.safeParse(draft);
    if (!checked.success) for (const issue of checked.error.issues) found[issue.path.join(".")] ??= issue.message;
    if (!reason.trim()) found.reason = "Say why you are changing this";
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) document.getElementById(`clinic-${first}`)?.focus();
    else if (checked.success) save.mutate(checked.data);
  }
  const text = (path: string, label: string, value: string, change: (value: string) => void, hint?: string, extra?: React.ComponentProps<typeof Input>) => (
    <Field path={path} label={label} hint={hint} error={errors[path]}>
      {(props) => <Input {...props} value={value} onChange={(event) => change(event.target.value)} onBlur={() => change(value.trim())} {...extra} />}
    </Field>
  );
  const address = (part: Partial<ClinicDetails["address"]>) => setDraft({ ...draft, address: { ...draft.address, ...part } });
  const stage = (mode: "clinic" | "housecall", label: string) => {
    const value = draft.opening[mode];
    const change = (part: Partial<typeof value>) => setDraft({ ...draft, opening: { ...draft.opening, [mode]: { ...value, ...part } } });
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <Field path={`opening.${mode}.status`} label={label} error={errors[`opening.${mode}.status`]}>
          {(props) => (
            <NativeSelect {...props} value={value.status} onChange={(event) => change({ status: event.target.value as typeof value.status })}>
              <option value="planned">Planned</option>
              <option value="open">Open now</option>
            </NativeSelect>
          )}
        </Field>
        {value.status === "planned" && text(`opening.${mode}.target`, `${label} target date`, value.target, (target) => change({ target }), `For example: ${builtInClinicDetails.opening.clinic.target}`, { maxLength: 60 })}
      </div>
    );
  };
  const code = errorCode(save.error);

  return (
    <SectionCard title="Clinic details">
      {guard}
      <form onSubmit={submit} onChange={() => setErrors({})} noValidate>
        <fieldset disabled={save.isPending} className="min-w-0 space-y-4">
          {text("name", "Clinic name", draft.name, (name) => setDraft({ ...draft, name }), "The name clients see.", { maxLength: 120 })}
          {text("legal_name", "Legal name", draft.legal_name, (legal_name) => setDraft({ ...draft, legal_name }), "The registered business name. If blank, the website keeps the one it shows now.", { maxLength: 200 })}
          <div className="grid gap-4 md:grid-cols-2">
            {text("phone", "Phone", draft.phone, (phone) => setDraft({ ...draft, phone }), undefined, { type: "tel", onBlur: () => setDraft({ ...draft, phone: formatPhone(draft.phone) }) })}
            {text("email", "Email", draft.email, (email) => setDraft({ ...draft, email }), undefined, { type: "email", maxLength: 254 })}
          </div>
          {text("address.street", "Street address", draft.address.street, (street) => address({ street }), undefined, { maxLength: 200 })}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <div className="col-span-2 md:col-span-1">{text("address.city", "City", draft.address.city, (city) => address({ city }), undefined, { maxLength: 100 })}</div>
            {text("address.state", "State", draft.address.state, (state) => address({ state: state.toUpperCase() }), undefined, { maxLength: 2 })}
            {text("address.postal_code", "ZIP code", draft.address.postal_code, (postal_code) => address({ postal_code }), undefined, { inputMode: "numeric", maxLength: 10 })}
          </div>
          <Field path="emergency_instructions" label="Emergency instructions" error={errors.emergency_instructions}>
            {(props) => (
              <Textarea {...props} rows={3} maxLength={1000} value={draft.emergency_instructions}
                onChange={(event) => setDraft({ ...draft, emergency_instructions: event.target.value.replace(/\n/g, " ") })}
                onBlur={() => setDraft({ ...draft, emergency_instructions: draft.emergency_instructions.trim() })} />
            )}
          </Field>
          {stage("clinic", "Clinic opening")}
          {stage("housecall", "Housecalls opening")}
          {dirty && (
            <Field path="reason" label="Why are you changing this?" hint="Kept in the change history." error={errors.reason}>
              {(props) => <Input {...props} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />}
            </Field>
          )}
          {newer ? (
            <div role="alert" className="space-y-3 rounded-md border border-destructive/40 p-4 text-sm">
              <p className="font-medium">{newer.actor_name} saved a change while you were editing. Your changes are not saved yet.</p>
              <ul className="space-y-1">
                {changedDetails(base.definition, newer.definition).map(({ label, value }) => <li key={label} className="break-words">{label} is now: {value || "blank"}</li>)}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => start(newer)}>Use their version</Button>
                <Button type="button" variant="outline" onClick={() => { setDraft(keepMine(base.definition, draft, newer.definition)); setBase(newer); setNewer(null); save.reset(); }}>
                  Add my changes to theirs
                </Button>
              </div>
            </div>
          ) : save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {code === "42501" ? "Only an active administrator can change these details."
                : code === "PT409" ? "Someone else saved a change. Reload the page to see it."
                : code === "23514" ? (save.error as { message?: string }).message
                : "We could not confirm the save. Check your connection and save again; it will not be saved twice."}
            </p>
          )}
          {dirty && (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={Boolean(newer)}>{save.isPending ? "Saving…" : "Save clinic details"}</Button>
              <Button type="button" variant="outline" onClick={() => { start(base); save.reset(); }}>Undo my changes</Button>
            </div>
          )}
        </fieldset>
      </form>
    </SectionCard>
  );
}

/** My edits win only on the fields I touched; everything else follows the newer version. */
function keepMine<T>(before: T, mine: T, theirs: T): T {
  if (typeof mine !== "object" || mine === null) return mine === before ? theirs : mine;
  return Object.fromEntries(Object.keys(mine).map((key) => [key,
    keepMine(before[key as keyof T], mine[key as keyof T], theirs[key as keyof T])])) as T;
}

interface FieldControl { id: string; "aria-invalid": boolean; "aria-describedby": string | undefined }
interface FieldProps { path: string; label: string; hint?: string; error?: string; children: (props: FieldControl) => ReactNode }
function Field({ path, label, hint, error, children }: FieldProps) {
  const id = `clinic-${path}`;
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": error || hint ? `${id}-note` : undefined })}
      {(error || hint) && <p id={`${id}-note`} className={error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{error || hint}</p>}
    </div>
  );
}
