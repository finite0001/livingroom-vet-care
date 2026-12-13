import { useEffect, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, Eye, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AuthorizationTime } from "@/shared/ProcedureAuthorizationDocument";
import { linkedProcedures, sectionLabels } from "./helpers";
import type { FormLibrary } from "./model";
import { SectionDraft } from "./SectionDraft";
import { ApprovedWording, SectionHistory, SectionUsage } from "./SectionHistory";
import { SectionReview } from "./SectionReview";

interface SectionEditorProps {
  library: FormLibrary;
  sectionId: string;
  creating: boolean;
  stale: boolean;
  onDirtyChange(dirty: boolean): void;
  onCancelNew(): void;
  onSaved(): void;
  onProcedures(): void;
  onOpenVisits(): void;
}

export function SectionEditor({ library, sectionId, creating, stale, onDirtyChange, onCancelNew, onSaved, onProcedures, onOpenVisits }: SectionEditorProps) {
  const [mode, setMode] = useState<"view" | "edit" | "review">(creating ? "edit" : "view");
  const [notice, setNotice] = useState("");
  const [followUp, setFollowUp] = useState(false);
  const region = useRef<HTMLElement>(null);
  const section = library.sections.find(s => s.id === sectionId);
  const rows = section ? linkedProcedures(library, section) : [];
  const offered = rows.filter(p => p.provided);
  const inactive = rows.filter(p => !p.provided);
  const { draft, approved } = section ?? {};
  const current = draft ?? approved;
  const identical = draft && draft.body.trim() === approved?.body.trim();

  useEffect(() => {
    region.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView({ block: "nearest" });
  }, [mode, sectionId]);

  function open(next: "edit" | "review") {
    setMode(next);
    setNotice("");
    setFollowUp(false);
    onDirtyChange(true);
  }

  function finish(message = "", needsReview = false) {
    setMode("view");
    setNotice(message);
    setFollowUp(needsReview);
    onDirtyChange(false);
    if (message) onSaved();
    else if (creating) onCancelNew();
  }

  return <section ref={region} tabIndex={-1} aria-label="Section details"
    className="min-w-0 space-y-4 rounded-xl border bg-card p-4 shadow-soft outline-none md:p-6">
    {notice && <p role="status" className="flex items-start gap-2 rounded-lg bg-success/10 p-3 text-sm">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" /> {notice}
    </p>}
    {followUp && <Button type="button" variant="outline" onClick={onOpenVisits}>Open Send &amp; track</Button>}
    {mode !== "view" && !library.can_manage ? <>
      <p role="alert">Your access has changed. A veterinarian or administrator can continue this review.</p>
      <Button type="button" onClick={() => finish()}>Back to section</Button>
    </> : mode === "edit" ? (
      <SectionDraft actor={library.actor_id} id={sectionId} section={section} stale={stale} onFinish={finish} />
    ) : mode === "review" ? (
      <SectionReview library={library} id={sectionId} stale={stale} onFinish={finish} />
    ) : section && current ? <>
      <header className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
        <p className="text-sm font-medium text-muted-foreground">{sectionLabels[section.kind]}</p>
        <h2 className="font-display text-xl">{current.title}</h2>
      </header>
      {draft && <section className="space-y-3 rounded-xl border border-warning/30 bg-warning/5 p-4 text-sm [overflow-wrap:anywhere]">
        <h3 className="font-semibold">Saved draft v{draft.version}</h3>
        <p className="whitespace-pre-wrap leading-relaxed">{draft.body}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Saved by {draft.editor || draft.edited_by} on <AuthorizationTime value={draft.edited_at} />. Only reviewers see this draft.
        </p>
      </section>}
      {identical && <p className="text-sm text-muted-foreground">Change the client wording before publishing. A new title alone won’t change the form.</p>}
      {library.can_manage && <div className="flex flex-wrap gap-2">
        {draft && <Button type="button" disabled={stale || !!identical} onClick={() => open("review")}>
          <Eye aria-hidden="true" /> Review &amp; publish
        </Button>}
        <Button type="button" variant="outline" disabled={stale} onClick={() => open("edit")}>
          <Pencil aria-hidden="true" /> {draft ? "Edit draft" : "Edit wording"}
        </Button>
      </div>}
      {approved && <>
        <section className="space-y-3 rounded-xl border p-4">
          <h3 className="font-semibold [overflow-wrap:anywhere]">Published v{approved.version} · {approved.title}</h3>
          <ApprovedWording version={approved} />
        </section>
        <div className="space-y-3">
          {offered.length === 0 && <p className="text-sm text-muted-foreground">No offered procedures use this section yet.</p>}
          <SectionUsage rows={offered} />
          <SectionUsage inactive rows={inactive} />
          <Button type="button" variant="link" className="h-auto min-h-11 whitespace-normal px-0" onClick={onProcedures}>
            {library.can_manage ? "Manage by procedure" : "View by procedure"} <ArrowRight aria-hidden="true" />
          </Button>
        </div>
        <SectionHistory actor={library.actor_id} id={sectionId} version={approved.version} />
      </>}
    </> : <p role="alert">This section is unavailable. Refresh the library or select another section.</p>}
  </section>;
}
