import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { libraryKey, saveSection } from "./api";
import { sectionKinds, sectionLabels } from "./helpers";
import type { FormSection, SaveSection, SectionKind } from "./model";
import { starters } from "./starters";

interface DraftProps {
  actor: string;
  id: string;
  section?: FormSection;
  stale: boolean;
  onFinish(message?: string): void;
}

function initialValues(id: string, section?: FormSection): SaveSection {
  const current = section?.draft ?? section?.approved;
  return {
    id, kind: section?.kind ?? "consent", title: current?.title ?? "", body: current?.body ?? "",
    expectedVersion: current?.version ?? 0, expectedPublishedVersion: section?.approved?.version ?? 0,
  };
}

const selectClass = "h-11 w-full rounded-md border border-input bg-background px-3 text-base md:text-sm";

export function SectionDraft({ actor, id, section, stale, onFinish }: DraftProps) {
  const cache = useQueryClient();
  const [draft, setDraft] = useState(() => initialValues(id, section));
  const [starter, setStarter] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const current = section?.draft ?? section?.approved;
  const outdated = draft.expectedVersion !== (current?.version ?? 0)
    || draft.expectedPublishedVersion !== (section?.approved?.version ?? 0);
  const sameWords = section?.approved && section.approved.body.trim() === draft.body.trim();
  const unchanged = current && draft.title.trim() === current.title && draft.body.trim() === current.body;
  const startingPoint = starters.find(item => item.title === starter);
  const edited = draft.body !== (startingPoint?.body ?? "") || draft.title !== (startingPoint?.title ?? "");
  const blocked = saving || stale || outdated || sameWords || unchanged || !draft.title.trim() || !draft.body.trim();

  function choose(title: string) {
    const example = starters.find(item => item.title === title);
    setStarter(title);
    setDraft({ ...draft, kind: example?.kind ?? "consent", title, body: example?.body ?? "" });
  }

  async function save() {
    if (blocked) return;
    setSaving(true);
    setError("");
    try {
      await saveSection(actor, draft);
      await cache.invalidateQueries({ queryKey: libraryKey(actor) });
      onFinish("Draft saved. Review it before publishing.");
    } catch {
      setError("Couldn’t confirm the save. Check the latest version and your access. Your edits are still here.");
      await cache.invalidateQueries({ queryKey: libraryKey(actor) });
      setSaving(false);
    }
  }

  return <fieldset className="min-w-0 space-y-4 text-sm" disabled={saving}>
    <legend className="font-display text-xl">{draft.expectedVersion ? "Edit wording" : "New section"}</legend>
    <p className="text-muted-foreground">A saved draft is visible to reviewers only. Linked forms stay as they are until publication.</p>
    {draft.expectedVersion === 0 && <>
      <label className="block space-y-1">
        <span className="font-medium">Starting point</span>
        <select value={starter} disabled={edited} onChange={e => choose(e.target.value)} className={selectClass}>
          <option value="">Blank section</option>
          {starters.map(example => <option value={example.title} key={example.title}>{example.title}</option>)}
        </select>
      </label>
      {starter && <p className="rounded-lg bg-warning/10 p-3">This example needs practice review. Verify the exact wording before publishing.</p>}
    </>}
    <label className="block space-y-1">
      <span className="font-medium">Section type</span>
      <select value={draft.kind} className={selectClass} disabled={draft.expectedVersion > 0}
        onChange={e => setDraft({ ...draft, kind: e.target.value as SectionKind })}>
        {sectionKinds.map(kind => <option key={kind} value={kind}>{sectionLabels[kind]}</option>)}
      </select>
    </label>
    {draft.kind === "waiver" && <p className="text-muted-foreground">Have Colorado counsel review this waiver before publication.</p>}
    <label className="block space-y-1">
      <span className="font-medium">Section title</span>
      <Input value={draft.title} className="h-11" autoComplete="off" required maxLength={120} aria-describedby="section-title-note"
        onChange={e => setDraft({ ...draft, title: e.target.value })} />
    </label>
    <p id="section-title-note" className="text-xs text-muted-foreground">This name helps staff find the section. Clients see its type and wording.</p>
    <label className="block space-y-1">
      <span className="font-medium">Client wording</span>
      <Textarea value={draft.body} required rows={8} maxLength={12000} autoComplete="off" aria-describedby="section-body-note"
        className="text-base leading-relaxed md:text-sm md:leading-relaxed"
        onChange={e => setDraft({ ...draft, body: e.target.value })} />
    </label>
    <div id="section-body-note" className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
      <span>Use plain text. Leave out patient details and private links.</span>
      <span>{draft.body.length.toLocaleString("en-US")} / 12,000</span>
    </div>
    {sameWords && <p className="text-muted-foreground">Change the published wording to save a new version. A title change alone is not enough.</p>}
    {outdated && !saving && <p role="alert" className="text-destructive">Another version was saved. Copy your edits before discarding them, then reopen the latest version.</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={blocked} onClick={save}><Save aria-hidden="true" /> {saving ? "Saving…" : "Save draft"}</Button>
      <AlertDialog>
        <AlertDialogTrigger asChild><Button type="button" variant="ghost">Discard changes</Button></AlertDialogTrigger>
        <AlertDialogContent className="w-[94vw] rounded-xl">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your edits?</AlertDialogTitle>
            <AlertDialogDescription>The last saved version will stay in the library. You’ll lose any unsaved edits.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => onFinish()}>Discard edits</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  </fieldset>;
}
