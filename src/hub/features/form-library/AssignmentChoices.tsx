import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { applySections, refreshLibrary } from "./api";
import { formTargets, isChanged, previewForms, sectionKinds, sectionLabels } from "./helpers";
import type { FormLibrary, FormProcedure, SectionChanges, SectionKind } from "./model";
import { ReviewForms } from "./ReviewForms";

interface ChoiceProps {
  library: FormLibrary;
  procedures: FormProcedure[];
  stale: boolean;
  onDone: (count: number) => void;
}

export function AssignmentChoices({ library, procedures, stale, onDone }: ChoiceProps) {
  const cache = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [changes, setChanges] = useState<SectionChanges>({});
  const [review, setReview] = useState(false);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  const changed = Object.keys(changes).length ? procedures.filter(row => isChanged(row, changes)) : [];
  const unchanged = procedures.length - changed.length;
  const preview = previewForms(library, changed, changes);
  const ready = !!preview.forms.length && !preview.error && !saving && !stale && !error;
  const canApply = ready && review && confirmed && !!note.trim() && library.can_manage;
  useEffect(() => { heading.current?.focus(); }, [review]);
  useEffect(() => {
    if (stale) {
      setNote("");
      setConfirmed(false);
    }
  }, [stale]);

  function choose(kind: SectionKind, id: string) {
    const next = { ...changes };
    if (!id) delete next[kind];
    else if (id === "remove" && kind !== "consent") next[kind] = null;
    else {
      const chosen = library.sections.find(s => s.id === id && s.kind === kind);
      if (!chosen?.approved) return;
      next[kind] = { id, version: chosen.approved.version };
    }
    setChanges(next);
    setNote("");
    setConfirmed(false);
  }

  async function apply() {
    if (!canApply) return;
    setSaving(true);
    try {
      const count = await applySections(library.actor_id, formTargets(changed), changes, note, confirmed);
      await refreshLibrary(cache, library.actor_id);
      onDone(count);
    } catch {
      setError(true);
      setConfirmed(false);
      await refreshLibrary(cache, library.actor_id);
    } finally {
      setSaving(false);
    }
  }

  return <section className="min-w-0 space-y-4 rounded-xl border bg-card p-4 text-sm shadow-card md:p-6">
    <h2 tabIndex={-1} ref={heading} className="font-display text-lg focus:outline-none">
      {review ? "Review assignments" : "Choose approved wording"}
    </h2>
    {error ? <p role="alert" className="text-destructive">
      Couldn’t confirm your changes. Check the current forms before trying again.
    </p> : stale && !saving && <p role="alert" className="text-destructive">
      The library changed while you were working. Return to the list and review the latest forms.
    </p>}
    {!review ? <>
      <details>
        <summary className="cursor-pointer py-1.5 font-medium">
          {procedures.length} {procedures.length === 1 ? "procedure selected" : "procedures selected"}
        </summary>
        <ul className="my-2 max-h-40 list-inside list-disc overflow-y-auto text-muted-foreground">
          {procedures.map(p => <li key={p.id} className="[overflow-wrap:anywhere]">{p.name}</li>)}
        </ul>
      </details>
      <p>Choose only what should change. Each form needs procedure consent. Any waiver or liability acknowledgment you include will also need the signer’s agreement.</p>
      {procedures.some(p => p.revision && p.procedure_version !== p.version) && <p className="text-warning">
        Some procedures have changed. Choose the current wording and review the complete form before using it again.
      </p>}
      <fieldset disabled={stale || saving} className="grid min-w-0 gap-3 lg:grid-cols-3">
        {sectionKinds.map(kind => {
          const options = library.sections.filter(s => s.kind === kind && s.approved)
            .sort((a, b) => a.approved!.title.localeCompare(b.approved!.title));
          const canRemove = kind !== "consent" && procedures.some(p => p[kind]);
          return <label key={kind} className="min-w-0 space-y-1">
            <span className="block font-medium">{sectionLabels[kind]}</span>
            <select className="h-11 w-full min-w-0 truncate rounded-md border bg-background px-2"
              value={changes[kind] === null ? "remove" : changes[kind]?.id ?? ""}
              onChange={e => choose(kind, e.target.value)} disabled={!options.length && !canRemove}>
              <option value="">Keep current choice</option>
              {options.map(s => <option key={s.id} value={s.id}>{s.approved!.title} · v{s.approved!.version}</option>)}
              {canRemove && <option value="remove">Remove {sectionLabels[kind].toLowerCase()}</option>}
            </select>
            {!options.length && <span className="block text-xs text-muted-foreground">No approved wording yet.</span>}
          </label>;
        })}
      </fieldset>
      {preview.error && <p role="alert" className="text-destructive [overflow-wrap:anywhere]">{preview.error}</p>}
      {!preview.error && Object.keys(changes).length > 0 && <p role="status" className="text-muted-foreground">
        {changed.length ? `${changed.length} will change.` : "All selected procedures already use these choices."}
        {changed.length > 0 && unchanged > 0 && ` ${unchanged} already match and will stay unchanged.`}
      </p>}
    </> : <>
      <ReviewForms forms={preview.forms} actor={library.actor_id} />
      {unchanged > 0 && <p>{unchanged} already match and will stay unchanged.</p>}
      <fieldset className="min-w-0 space-y-3" disabled={!ready}>
        <label className="block space-y-1">
          <span className="font-medium">Review note</span>
          <Textarea rows={2} maxLength={500} value={note} placeholder="Why the practice approved these changes"
            onChange={e => { setNote(e.target.value); setConfirmed(false); }} />
        </label>
        <label className="flex min-h-11 cursor-pointer items-start gap-2">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={confirmed}
            onChange={e => setConfirmed(e.target.checked)} />
          <span>I confirm the practice approved these forms and understand that affected open visits need fresh signatures.</span>
        </label>
      </fieldset>
    </>}
    <div className="flex flex-wrap gap-2">
      {review ? <>
        <Button type="button" disabled={!canApply} onClick={apply}>{saving ? "Applying…" : "Apply changes"}</Button>
        <Button type="button" variant="outline" disabled={saving || stale || error}
          onClick={() => { setReview(false); setNote(""); setConfirmed(false); }}>Edit choices</Button>
      </> : <Button type="button" disabled={!ready} onClick={() => setReview(true)}>Preview changes</Button>}
      <Button type="button" variant="ghost" disabled={saving} onClick={() => onDone(0)}>
        {stale || error ? "Return to list" : "Cancel assignment"}
      </Button>
    </div>
  </section>;
}
