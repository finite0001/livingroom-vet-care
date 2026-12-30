import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { formForProcedure } from "../form-library/links";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hub/contexts/auth-context";
import {
  AuthorizationRecord, AuthorizationScopeView, AuthorizationStatus, AuthorizationTime,
} from "@/shared/ProcedureAuthorizationDocument";
import type { AuthorizationHandoff, StaffRequest } from "../../../../supabase/functions/procedure-authorization/contract.ts";
import { getHandoff, readVisit, revokeRequest, type AuthorizationVisit, type HistoryItem } from "./api";

export interface ProcedureDeliveryTarget {
  id: string;
  appointmentId: string;
  clientId: string;
  petId: string;
  recipientName: string;
  relationship: "owner" | "authorized_agent";
}
interface ProcedureAuthorizationsProps {
  appointmentId: string;
  petId: string;
  clientId?: string;
  renderDelivery?: (target: ProcedureDeliveryTarget) => ReactNode;
}

const selectClass = "h-11 w-full rounded-md border border-input bg-background px-2";
interface IssueProps {
  visit: AuthorizationVisit;
  item: AuthorizationVisit["planned"][number];
  busy: boolean;
  onRequest(request: StaffRequest): void;
}

function Issue({ visit, item, busy, onRequest }: IssueProps) {
  const [open, setOpen] = useState(false);
  const [relation, setRelation] = useState<"" | "owner" | "authorized_agent">("");
  const [agent, setAgent] = useState("");
  const [authority, setAuthority] = useState("");
  const [hours, setHours] = useState<24 | 72 | 168 | 720>(72);
  const [confirmed, setConfirmed] = useState(false);
  const [primary, setPrimary] = useState(false);
  const signer = relation === "owner" ? visit.owner_name : agent.trim();
  if (!item.scope || !item.scope_hash) return null;
  const tooSoon = Date.now() + hours * 3600000 <= Date.parse(item.scope.scheduled_at);
  if (!open) return <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setOpen(true)}>Review and issue</Button>;
  return <fieldset className="min-w-0 space-y-3" disabled={busy}>
    <AuthorizationScopeView scope={item.scope} />
    <label className="block space-y-1 font-medium">
      <span>Authorized signer</span>
      <select className={selectClass} value={relation} onChange={e => {
        setRelation(e.target.value as typeof relation); setAuthority(""); setConfirmed(false); setPrimary(false);
      }}>
        <option value="">Choose a signer</option>
        <option value="owner">Owner · {visit.owner_name}</option>
        <option value="authorized_agent">Authorized agent</option>
      </select>
    </label>
    {relation === "authorized_agent" && <label className="block space-y-1 font-medium">
      <span>Agent’s full name</span>
      <Input autoComplete="off" value={agent} maxLength={200} onChange={e => {
        setAgent(e.target.value); setConfirmed(false); setPrimary(false);
      }} />
    </label>}
    <label className="block space-y-1">
      <span className="font-medium">How did you verify identity and authority?</span>
      <Textarea rows={2} maxLength={500} value={authority} onChange={e => { setAuthority(e.target.value); setConfirmed(false); }} />
      <span className="text-muted-foreground">Internal note only. Leave out codes and identification numbers.</span>
    </label>
    <label className="block space-y-1 font-medium">
      <span>Authorization valid for</span>
      <select className={selectClass} value={hours} onChange={e => { setHours(Number(e.target.value) as typeof hours); setConfirmed(false); }}>
        <option value={24}>24 hours</option><option value={72}>3 days</option>
        <option value={168}>7 days</option><option value={720}>30 days</option>
      </select>
    </label>
    {tooSoon && <p role="alert">This would expire before the visit. Choose a longer period or issue closer to the appointment.</p>}
    {visit.has_primary && <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" disabled={!relation || !signer} checked={primary} onChange={e => setPrimary(e.target.checked)} />
      <span>I verified the household’s primary phone belongs to this signer. Allow separate SMS review.</span>
    </label>}
    <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" disabled={!relation || !signer} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
      <span>I verified the signer’s authority for this patient and reviewed this procedure, form and any linked estimate.</span>
    </label>
    <p className="text-muted-foreground">Issuing creates a private link. Share the verification code separately by phone or in person. No message is sent here.</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={!confirmed || !signer || !authority.trim() || tooSoon} onClick={() => {
        if (relation) onRequest({
          action: "issue", request_id: crypto.randomUUID(), actor_id: visit.actor_id,
          appointment_id: visit.appointment_id, pet_id: visit.pet_id, client_id: visit.client_id,
          procedure_id: item.id, scope_hash: item.scope_hash!, recipient_name: signer,
          relationship: relation, authority_note: authority.trim(), primary_confirmed: primary, confirmed: true, hours,
        });
      }}>Issue private link</Button>
      <Button type="button" variant="ghost" onClick={() => { setOpen(false); setConfirmed(false); setPrimary(false); }}>Cancel</Button>
    </div>
  </fieldset>;
}

interface HandoffProps {
  handoff: AuthorizationHandoff;
  dismiss(): void;
}
function Handoff({ handoff, dismiss }: HandoffProps) {
  const [reveal, setReveal] = useState(false);
  const [copy, setCopy] = useState("");
  return <div className="space-y-2 rounded-lg border bg-background p-3 print:hidden">
    <p>Give the verification code to the named signer by phone or in person. Never send it with the private link.</p>
    {reveal && <p className="font-mono text-xl tracking-widest">{handoff.code}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" onClick={() => setReveal(!reveal)}>{reveal ? "Hide code" : "Show separate code"}</Button>
      <CopyButton size="sm" value={handoff.url} label="Copy private link" quiet
        onCopied={() => setCopy("Link copied. The code stays separate.")}
        onFailure={() => setCopy("Copying failed. Check clipboard permissions or use the approved SMS handoff.")} />
      <Button type="button" variant="ghost" size="sm" onClick={dismiss}>Hide</Button>
    </div>
    {copy && <p role="status">{copy}</p>}
  </div>;
}

interface RevokeProps {
  record: HistoryItem;
  actor: string;
  refresh(): Promise<unknown>;
}
function Revoke({ record, actor, refresh }: RevokeProps) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  return <details className="space-y-2">
    <summary className="cursor-pointer font-medium">Revoke request or approval</summary>
    <label className="block space-y-1">
      <span>Reason for revoking this request</span>
      <Textarea rows={2} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} />
    </label>
    <p>The old link will stop working. Any signed decision stays in history. Review the current form before reissuing.</p>
    <Button type="button" variant="destructive" size="sm" disabled={!reason.trim() || busy} onClick={async () => {
      setBusy(true);
      setError(false);
      try { await revokeRequest(actor, record.id, reason); }
      catch { setError(true); }
      finally { await refresh(); setBusy(false); }
    }}>Confirm revocation</Button>
    {error && <p role="alert">Revocation could not be confirmed. Review the current record.</p>}
  </details>;
}

interface VisitProps extends ProcedureAuthorizationsProps { actor: string }

function Visit({ appointmentId, petId, clientId, actor, renderDelivery }: VisitProps) {
  const cache = useQueryClient();
  const active = useRef<AbortController | null>(null);
  const [handoff, setHandoff] = useState<AuthorizationHandoff | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const query = useQuery({
    queryKey: ["procedure-authorizations", actor, appointmentId, petId, clientId],
    queryFn: () => readVisit(actor, appointmentId, petId, clientId),
    refetchInterval: 30000, gcTime: 0,
  });
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!handoff) return;
    const clear = () => setHandoff(null);
    const timeout = setTimeout(clear, Math.min(90000, Date.parse(handoff.expires_at) - Date.now()));
    window.addEventListener("pagehide", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("pagehide", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [handoff]);

  async function refresh() {
    await Promise.all([
      query.refetch(),
      cache.invalidateQueries({ queryKey: ["procedure-visit", actor, appointmentId] }),
      cache.invalidateQueries({ queryKey: ["procedure-form-visits", actor] }),
      cache.invalidateQueries({ queryKey: ["procedure-form-library", actor] }),
      cache.invalidateQueries({ queryKey: ["procedure-billing", actor] }),
    ]);
  }

  async function request(input: StaffRequest) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 20000);
    setHandoff(null);
    setError("");
    setBusy(true);
    try {
      const credentials = await getHandoff(input, controller.signal);
      if (!controller.signal.aborted) setHandoff(credentials);
    } catch {
      setError("The private link could not be confirmed. Check history before issuing again. If no link is available, verify that the practice has enabled secure authorization links.");
    } finally {
      clearTimeout(timer);
      await refresh();
      active.current = null;
      setBusy(false);
    }
  }

  const visit = query.data;
  if (query.isError) return <div className="text-sm" role="alert">
    Couldn’t verify procedure authorizations. <Button type="button" size="sm" variant="link" onClick={() => query.refetch()}>Retry</Button>
  </div>;
  if (!visit) return <p className="text-sm text-muted-foreground" role="status">Checking procedure authorizations…</p>;
  if (!visit.planned.length && !visit.history.length) return null;
  return <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-display text-base">Procedure authorizations</h3>
      <Button type="button" size="sm" variant="link" disabled={query.isFetching} onClick={() => query.refetch()}>Refresh</Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {busy && <p role="status">Verifying the request…</p>}
    {visit.planned.map(item => {
      const current = visit.history.find(record => record.scope.procedure_id === item.id);
      const pending = current?.status === "pending";
      const issued = pending || current?.status === "approved";
      return <div key={item.id} className="space-y-2 border-t pt-3">
        <p className="break-words"><span className="font-medium">{item.name}</span> · {current ?
          <AuthorizationStatus status={current.status} /> : item.required ? "Signature required" : "No form configured"}</p>
        {!item.required && <p className="text-muted-foreground">There is no automatic signature requirement for this procedure.</p>}
        {current?.status === "changed" && item.required && visit.can_issue &&
          <p>Review the current form and visit before requesting a new signature. The previous link no longer applies.</p>}
        <Link className="inline-flex min-h-11 items-center text-primary underline" target="_blank" rel="noopener noreferrer"
          to={formForProcedure(item.id)} aria-label={`Review form for ${item.name} in a new tab`}>Forms &amp; waivers</Link>
        {item.required && visit.can_issue && !item.scope && <p>Check the procedure version, approved form and any linked estimate publication before issuing.</p>}
        {current && <p className="break-words text-muted-foreground">
          {current.recipient_name} · Form v{current.scope.revision} · {current.decision ?
            <>Signed <AuthorizationTime value={current.decision.signed_at} /></> :
            <>Issued <AuthorizationTime value={current.issued_at} /></>}
          {current.completed_at ? <> · Approved at visit completion</> : issued && <> · Expires <AuthorizationTime value={current.expires_at} /></>}
        </p>}
        {!issued && visit.can_issue && item.scope && <Issue key={item.scope_hash} item={item} visit={visit} busy={busy} onRequest={request} />}
        {pending && current && current.actor_id === actor && <>
          {handoff?.id === current.id ? <Handoff key={current.id} handoff={handoff} dismiss={() => setHandoff(null)} /> :
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => request({
              action: "recover", actor_id: actor, request_id: current.id,
            })}>Retrieve link and code</Button>}
          {current.primary_confirmed ? renderDelivery?.({
            id: current.id, clientId: visit.client_id, petId, appointmentId,
            recipientName: current.recipient_name, relationship: current.relationship,
          }) : <p className="text-muted-foreground">Primary phone unverified for this signer. SMS is unavailable.</p>}
        </>}
        {pending && current?.actor_id !== actor && <p>Only {current?.issuer || "the issuing staff member"} can retrieve or deliver this link.</p>}
      </div>;
    })}
    {visit.history.length > 0 && <div className="space-y-2 border-t pt-3">
      <h4 className="font-medium">Request history</h4>
      {visit.history.map(record => <details key={record.id} className="space-y-3 rounded-lg border p-3">
        <summary className="cursor-pointer break-words">
          {record.scope.procedure_name} · <AuthorizationStatus status={record.status} /> · <AuthorizationTime value={record.issued_at} />
        </summary>
        <AuthorizationRecord record={record} closedAt={record.closure?.closed_at} />
        <div className="space-y-1 break-words text-muted-foreground">
          <p>Issued by {record.issuer || record.actor_id} · {record.authority_note}</p>
          {record.completed_at && <p>Approval verified at completion · <AuthorizationTime value={record.completed_at} /></p>}
          {record.closure && <p>{record.closure.reason} {record.closure.actor_id && <>· Staff {record.closure.actor_id}</>}</p>}
        </div>
        {!record.closure && !record.completed_at && ["pending", "approved", "changed"].includes(record.status) &&
          <Revoke actor={actor} record={record} refresh={refresh} />}
      </details>)}
    </div>}
  </section>;
}

export function ProcedureAuthorizations(props: ProcedureAuthorizationsProps) {
  const { session } = useAuth();
  return session && props.petId && props.appointmentId ?
    <Visit key={`${session.user.id}:${props.appointmentId}:${props.petId}:${props.clientId}`} actor={session.user.id} {...props} /> : null;
}
