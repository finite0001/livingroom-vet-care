import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hub/contexts/auth-context";
import { AuthorizationTermsView, AuthorizationTime } from "@/shared/ProcedureAuthorizationDocument";
import { listProcedures, procedureCategoryLabels } from "../procedures/api";
import { publishTerms, readTerms, type TermsDraft } from "./api";

export function ProcedureTermsSettings() {
  const { session, hasRole } = useAuth();
  const actor = session?.user.id;
  const cache = useQueryClient();
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<TermsDraft | null>(null);
  const [preview, setPreview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const provided = useQuery({
    queryKey: ["procedures"],
    queryFn: listProcedures,
    select: rows => rows.filter(row => row.provided),
  });
  const procedure = provided.data?.find(p => p.id === selected);
  const revisions = useQuery({
    queryKey: ["procedure-authorization-terms", actor, selected],
    queryFn: () => readTerms(actor!, selected),
    enabled: Boolean(actor && procedure),
  });
  const latest = revisions.data?.[0];
  const stale = draft && draft.revision !== (latest?.revision ?? 0);
  const canReview = hasRole("ADMIN") || hasRole("DVM");

  function edit() {
    setDraft({
      revision: latest?.revision ?? 0, consent: latest?.consent ?? "",
      waiver: latest?.waiver ?? "", liability: latest?.liability ?? "", note: "",
    });
    setError("");
    setSaved("");
    setPreview(false);
    setConfirmed(false);
  }

  async function save() {
    if (!actor || !procedure || !draft || !preview || !confirmed || !canReview || saving || stale) return;
    setSaving(true);
    setError("");
    try {
      await publishTerms(actor, procedure.id, procedure.version, draft);
      setDraft(null);
      setSaved(`Published form v${draft.revision + 1} for ${procedure.name}.`);
    } catch {
      setError("Publication could not be confirmed. Review the latest version and your permissions before retrying.");
    } finally {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["procedure-authorization-terms", actor, selected] }),
        cache.invalidateQueries({ queryKey: ["procedure-authorizations"] }),
        cache.invalidateQueries({ queryKey: ["procedure-visit", actor] }),
        cache.invalidateQueries({ queryKey: ["procedure-billing", actor] }),
      ]);
      setSaving(false);
    }
  }

  return <details className="rounded-xl border bg-card p-4 text-sm shadow-sm">
    <summary className="cursor-pointer font-medium">Procedure consent, waivers and liability</summary>
    <div className="mt-3 space-y-4">
      <p className="text-muted-foreground">Publish the practice’s approved wording for each procedure that requires a signature. Every included section needs a separate answer. A new version requires a fresh signature on open visits.</p>
      <label className="block space-y-1 font-medium">
        <span>Offered procedure</span>
        <select className="h-11 w-full rounded-md border bg-background px-2" value={selected}
          disabled={!!draft || saving} onChange={e => { setSelected(e.target.value); setSaved(""); setError(""); }}>
          <option value="">Choose a procedure</option>
          {provided.data?.map(p => <option key={p.id} value={p.id}>{procedureCategoryLabels[p.category]} · {p.name}</option>)}
        </select>
      </label>
      {provided.data?.length === 0 && <p>Mark an offered procedure on the checklist first.</p>}
      {(provided.isError || revisions.isError) && <p role="alert" className="text-destructive">Couldn’t load approved forms. Refresh before editing.</p>}
      {selected && revisions.isLoading && <p role="status">Loading approved versions…</p>}
      {saved && <p role="status">{saved}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {selected && !procedure && <p role="alert">This procedure is no longer offered. Discard any open draft to continue.</p>}
      {procedure && revisions.data && !revisions.isError && <>
        <p>{latest ? `Published form v${latest.revision} · Procedure v${latest.procedure_version}` : "No approved form yet."}</p>
        {latest && latest.procedure_version !== procedure.version && <p role="alert">The checklist changed. Review and publish a version for the current procedure before issuing.</p>}
        {!canReview && <p>Only veterinarians and administrators can publish forms.</p>}
        {!draft && canReview && <Button type="button" variant="outline" disabled={saving} onClick={edit}>
          {latest ? "Review a new version" : "Add approved wording"}
        </Button>}
      </>}
      {draft && <fieldset className="min-w-0 space-y-4" disabled={saving}>
        <legend className="font-medium">{procedure?.name} · Draft v{draft.revision + 1}</legend>
        {stale && <p role="alert" className="text-destructive">A newer version was published. Copy your changes before discarding this draft.</p>}
        {!preview ? <>
          <p>Use the exact clinic-approved wording. Leave an optional section blank to omit it.</p>
          {(["consent", "waiver", "liability", "note"] as const).map(key => <label key={key} className="block space-y-1">
            <span className="font-medium">{{
              consent: "Procedure consent", waiver: "Waiver (optional)", liability: "Liability acknowledgment (optional)",
              note: "Internal review note or approval reference",
            }[key]}</span>
            <Textarea value={draft[key]} maxLength={key === "note" ? 500 : 12000} rows={key === "note" ? 2 : 5}
              onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
          </label>)}
        </> : <>
          <AuthorizationTermsView terms={{
            consent: draft.consent.trim(), waiver: draft.waiver.trim() || undefined, liability: draft.liability.trim() || undefined,
          }} />
          <p className="break-words text-muted-foreground">Review note · {draft.note}</p>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            <span>I verified clinic approval of this exact version. I understand it requires new signatures for this procedure.</span>
          </label>
        </>}
        <div className="flex flex-wrap gap-2">
          {preview ? <>
            <Button type="button" disabled={!confirmed || !!stale || !procedure || revisions.isError} onClick={save}>
              {saving ? "Publishing…" : "Publish approved form"}
            </Button>
            <Button type="button" variant="outline" onClick={() => { setPreview(false); setConfirmed(false); }}>Edit</Button>
          </> : <Button type="button" disabled={!draft.consent.trim() || !draft.note.trim() || !!stale || !procedure}
            onClick={() => setPreview(true)}>Preview wording</Button>}
          <Button type="button" variant="ghost" onClick={() => setDraft(null)}>Discard draft</Button>
        </div>
      </fieldset>}
      {revisions.data?.map(row => <details key={row.revision} className="rounded-lg border p-3">
        <summary className="cursor-pointer">Version {row.revision} · <AuthorizationTime value={row.reviewed_at} /></summary>
        <div className="mt-3 space-y-3">
          <p className="break-words">Reviewed by {row.reviewer || row.reviewed_by} · {row.review_note}</p>
          <AuthorizationTermsView terms={{ consent: row.consent, waiver: row.waiver ?? undefined, liability: row.liability ?? undefined }} />
        </div>
      </details>)}
    </div>
  </details>;
}
