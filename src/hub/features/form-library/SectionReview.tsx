import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { publishSection, refreshLibrary } from "./api";
import { formTargets, linkedProcedures, previewForms, sectionLabels } from "./helpers";
import type { FormLibrary } from "./model";
import { ReviewForms } from "./ReviewForms";
import { SectionUsage } from "./SectionHistory";

interface ReviewProps {
  library: FormLibrary;
  id: string;
  stale: boolean;
  onFinish(message?: string, needsReview?: boolean): void;
}

export function SectionReview({ library, id, stale, onFinish }: ReviewProps) {
  // A background refresh must never replace the wording or target set under a checked review.
  const [snapshot] = useState(library);
  const cache = useQueryClient();
  const [confirmed, setConfirmed] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const outdated = stale || snapshot !== library;
  const section = snapshot.sections.find(row => row.id === id);
  const draft = section?.draft;
  useEffect(() => {
    if (outdated) {
      setConfirmed(false);
      setNote("");
    }
  }, [outdated]);

  if (!draft || !section) return <>
    <p role="alert">This draft is no longer available. Check the latest version.</p>
    <Button type="button" variant="outline" onClick={() => onFinish()}>Back to section</Button>
  </>;
  const linked = linkedProcedures(snapshot, section);
  const offered = linked.filter(row => row.provided);
  const inactive = linked.filter(row => !row.provided);
  const preview = previewForms(snapshot, offered, {}, section);
  const blocked = saving || outdated || !!preview.error || !library.can_manage || !note.trim() || !confirmed;

  async function publish() {
    if (blocked) return;
    setSaving(true);
    setError("");
    try {
      const count = await publishSection(snapshot.actor_id, id, draft.version, formTargets(offered), note, confirmed);
      await refreshLibrary(cache, snapshot.actor_id);
      onFinish(count
        ? `Section published. Updated ${count} ${count === 1 ? "procedure" : "procedures"}. No messages sent.`
        : "Section published. Choose By procedure to assign this wording.", offered.some(p => p.open_requests > 0));
    } catch {
      setConfirmed(false);
      setError("Couldn’t confirm publication. Check the saved version and affected procedures before trying again.");
      await refreshLibrary(cache, snapshot.actor_id);
      setSaving(false);
    }
  }

  return <div className="min-w-0 space-y-4 text-sm">
    <h2 className="font-display text-xl [overflow-wrap:anywhere]">Review {draft.title}</h2>
    <div className="space-y-2 rounded-lg border p-4 [overflow-wrap:anywhere]">
      <p className="font-semibold">{sectionLabels[section.kind]} · Draft v{draft.version}</p>
      <p className="whitespace-pre-wrap leading-relaxed">{draft.body}</p>
    </div>
    {section.approved && <details className="rounded-lg border p-3 [overflow-wrap:anywhere]">
      <summary className="cursor-pointer font-medium">Current wording · Published v{section.approved.version}</summary>
      <p className="mt-3 whitespace-pre-wrap leading-relaxed">{section.approved.body}</p>
    </details>}
    {preview.error ? <p role="alert" className="text-destructive">{preview.error}</p>
      : <ReviewForms forms={preview.forms} actor={snapshot.actor_id} />}
    <SectionUsage rows={inactive} inactive />
    {outdated && !saving && <p role="alert" className="text-destructive">
      The library changed or could not refresh. Return to the section and review the current wording and procedures again.
    </p>}
    {!preview.error && <fieldset disabled={saving || outdated} className="min-w-0 space-y-3">
      <label className="block space-y-1">
        <span className="font-medium">Review note</span>
        <Textarea required maxLength={500} rows={2} className="text-base md:text-sm" value={note}
          placeholder="Record who approved this version and why."
          onChange={e => { setNote(e.target.value); setConfirmed(false); }} />
      </label>
      <label className="flex min-h-11 cursor-pointer items-start gap-3">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" required
          checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        <span>I verified practice approval of this wording and the changes shown.</span>
      </label>
    </fieldset>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={blocked} onClick={publish}>
        <Check aria-hidden="true" /> {saving ? "Publishing…" : "Publish section"}
      </Button>
      <Button type="button" variant="ghost" disabled={saving} onClick={() => onFinish()}>Back to section</Button>
    </div>
  </div>;
}
