import { useEffect, useRef, useState } from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { practice } from "@/config/practice";
import {
  attestations, sections, type AuthorizationChoices, type AuthorizationReceipt,
  type AuthorizationScope, type AuthorizationTerms,
} from "../../supabase/functions/procedure-authorization/contract.ts";

const labels = { consent: "Procedure consent", waiver: "Waiver", liability: "Liability acknowledgment" };
const visitTypes = { clinic: "Clinic", housecall: "House call", teleconsult: "Teleconsult" };
const statuses = {
  pending: "Awaiting signature", approved: "Approved", declined: "Declined",
  withdrawn: "Approval withdrawn", revoked: "Revoked by practice", expired: "Expired",
  wrong_recipient: "Reported wrong recipient", changed: "Scope changed", superseded: "Replaced",
};

interface TimeProps { value: string }
interface StatusProps { status: AuthorizationReceipt["status"] }

export function AuthorizationTime({ value }: TimeProps) {
  return <time dateTime={value}>{new Date(value).toLocaleString("en-US", {
    timeZone: practice.timezone, month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  })}</time>;
}

export function AuthorizationStatus({ status }: StatusProps) {
  return <strong>{statuses[status]}</strong>;
}

interface TermsProps {
  terms: AuthorizationTerms;
  answers?: Partial<AuthorizationChoices>;
  onChoice?: (key: keyof AuthorizationTerms, accepted: boolean) => void;
}

export function AuthorizationTermsView({ terms, answers, onChoice }: TermsProps) {
  return <div className="space-y-4">
    {sections.map(key => terms[key] && (
      <fieldset key={key} className="min-w-0 space-y-3 rounded-xl border bg-background p-4">
        <legend className="px-1 font-medium">{labels[key]}</legend>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{terms[key]}</p>
        {onChoice ? <div className="flex flex-wrap gap-x-6">
          {[true, false].map(choice => (
            <label key={String(choice)} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
              <input type="radio" name={key} checked={answers?.[key] === choice}
                onChange={() => onChoice(key, choice)} required />
              {choice ? "I agree" : "I decline"}
            </label>
          ))}
        </div> : answers && <strong className="block text-sm">{answers[key] ? "Agreed" : "Declined"}</strong>}
      </fieldset>
    ))}
  </div>;
}

interface ScopeProps extends Omit<TermsProps, "terms"> {
  scope: AuthorizationScope;
}

export function AuthorizationScopeView({ scope, answers, onChoice }: ScopeProps) {
  const estimate = scope.estimate;
  return <div className="space-y-3 break-words">
    <div>
      <h3 className="font-display text-lg">{scope.procedure_name} for {scope.patient_name}</h3>
      <p className="text-sm text-muted-foreground">
        {scope.species} · {visitTypes[scope.visit_type]} · <AuthorizationTime value={scope.scheduled_at} /> · Form v{scope.revision}
      </p>
    </div>
    {estimate && <div className="rounded-lg bg-muted px-3 py-2 text-sm">
      <p>Related estimate · {estimate.title} · Revision {estimate.draft_version} ·
        {" "}{(Number(estimate.total_cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}</p>
      <p className="break-all text-xs text-muted-foreground">Publication {estimate.publication_id}</p>
    </div>}
    <p className="text-sm">This form covers this procedure only. Estimate approval and payment are separate.</p>
    <AuthorizationTermsView terms={scope.terms} answers={answers} onChoice={onChoice} />
  </div>;
}

interface RecordProps {
  record: AuthorizationReceipt;
  closedAt?: string;
}

/** Print only the signed record, even when staff view it inside a patient chart. */
export function AuthorizationRecord({ record, closedAt }: RecordProps) {
  const content = useRef<HTMLDivElement>(null);
  const [printError, setPrintError] = useState(false);
  const printFrame = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => () => printFrame.current?.remove(), []);
  function print() {
    if (!content.current) return;
    printFrame.current?.remove();
    const frame = document.createElement("iframe");
    printFrame.current = frame;
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;pointer-events:none";
    frame.setAttribute("aria-hidden", "true");
    frame.title = "Printable procedure record";
    frame.referrerPolicy = "no-referrer";
    document.body.appendChild(frame);
    try {
      if (!frame.contentWindow || !frame.contentDocument) throw new Error();
      const printable = frame.contentDocument.createElement("main");
      printable.style.cssText = "font:12pt/1.5 sans-serif; white-space:pre-wrap; overflow-wrap:anywhere";
      printable.textContent = content.current.innerText;
      frame.contentDocument.title = "Procedure decision";
      frame.contentDocument.body.appendChild(printable);
      frame.contentWindow.onafterprint = () => frame.remove();
      frame.contentWindow.print();
      setTimeout(() => frame.remove(), 60000);
      setPrintError(false);
    } catch {
      frame.remove();
      setPrintError(true);
    }
  }
  return <div className="space-y-3">
    <div ref={content} className="space-y-4">
      <div>
        <p className="text-sm text-muted-foreground">{practice.name} · Procedure authorization</p>
        <AuthorizationStatus status={record.status} />
        {closedAt && <span> · <AuthorizationTime value={closedAt} /></span>}
      </div>
      <AuthorizationScopeView scope={record.scope} answers={record.decision?.choices} />
      <div className="space-y-1 break-words text-sm">
        <p>{record.recipient_name} · {record.relationship === "owner" ? "Owner" : "Authorized agent"}</p>
        <p>Issued <AuthorizationTime value={record.issued_at} /> · Expires <AuthorizationTime value={record.expires_at} /></p>
        {record.decision && <>
          <p>Signed by {record.decision.signer_name} on <AuthorizationTime value={record.decision.signed_at} /></p>
          <p>Signed decision · {record.decision.approved ? "Agreed to every section" : "Declined one or more sections"}</p>
          <p className="text-xs">“{attestations[record.decision.attestation_version]}”</p>
        </>}
        <p className="break-all text-xs text-muted-foreground">Request {record.id} · Procedure v{record.scope.procedure_version}</p>
        <p className="break-all text-xs text-muted-foreground">Visit {record.scope.appointment_id}</p>
        <p className="break-all text-xs text-muted-foreground">Record fingerprint {record.scope_hash}</p>
      </div>
    </div>
    {record.decision && <Button type="button" variant="outline" onClick={print}>
      <Printer aria-hidden="true" className="mr-2 h-4 w-4" />Print or save receipt
    </Button>}
    {printError && <p role="alert" className="text-sm text-destructive">Printing failed. Contact the practice for your receipt.</p>}
  </div>;
}
