import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePracticeFacts } from "@/shared/use-practice-facts";
import { isEndOfLifeProcedure } from "@/config/crisis-support";
import { CrisisSupport } from "./CrisisSupport";
import { PrivacyLink } from "./PrivacyLink";
import { sendProcedureAuthorization, type ProcedureAuthorizationAccess } from "./ProcedureAuthorizationAccess";
import { AuthorizationRecord, AuthorizationScopeView, AuthorizationTime } from "./ProcedureAuthorizationDocument";
import {
  attestations, sections, type AuthorizationChoices, type PublicReceipt, type PublicRequest,
} from "../../supabase/functions/procedure-authorization/contract.ts";

interface PageProps {
  access: ProcedureAuthorizationAccess;
}

const selectClass = "h-11 w-full rounded-md border border-input bg-background px-3";
const transport = {
  baseUrl: import.meta.env.VITE_SUPABASE_URL,
  publishableKey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
};

export default function ProcedureAuthorizationPage({ access }: PageProps) {
  const { practice } = usePracticeFacts();
  const [name, setName] = useState("");
  const [relation, setRelation] = useState<"" | "owner" | "authorized_agent">("");
  const [code, setCode] = useState("");
  const [record, setRecord] = useState<PublicReceipt | null>(null);
  const [answers, setAnswers] = useState<Partial<AuthorizationChoices>>({});
  const [signature, setSignature] = useState("");
  const [attested, setAttested] = useState(false);
  const [wrongRecipient, setWrongRecipient] = useState(false);
  const [withdraw, setWithdraw] = useState(false);
  const [closed, setClosed] = useState(access.available() ? "" : "Reopen your original private link to review this form.");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const clearSigning = useCallback(() => {
    setAnswers({});
    setSignature("");
    setAttested(false);
    setWithdraw(false);
    setWrongRecipient(false);
  }, []);
  const clearPrivateDetails = useCallback(() => {
    clearSigning();
    setCode("");
    setName("");
    setRelation("");
    setRecord(null);
  }, [clearSigning]);

  useEffect(() => {
    function close() {
      access.retire();
      clearPrivateDetails();
      setClosed(previous => previous || "This private session has ended. Reopen your original link to continue.");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    function expire() {
      if (!record) return;
      const remaining = Date.parse(record.expires_at) - Date.now();
      if (remaining <= 0) close();
      else timer = setTimeout(expire, Math.min(remaining, 2147483647));
    }
    expire();
    window.addEventListener("pagehide", close);
    window.addEventListener("hashchange", close);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", close);
      window.removeEventListener("hashchange", close);
    };
  }, [access, clearPrivateDetails, record]);

  const complete = !!record && sections.every(key => !record.scope.terms[key] || typeof answers[key] === "boolean");
  const declined = Object.values(answers).includes(false);
  const signed = attested && signature.trim().toLowerCase() === name.trim().toLowerCase();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || !access.available()) return;
    const request_id = access.requestId;
    let input: PublicRequest;
    if (wrongRecipient) {
      input = { action: "wrong_recipient", request_id };
    } else {
      if (!relation) return;
      const identity = { request_id, name, relationship: relation, code };
      if (!record) {
        input = { ...identity, action: "open" };
      } else {
        if (!signed) return;
        const confirmation = { ...identity, scope_hash: record.scope_hash, signature, attested: true as const };
        if (withdraw && record.can_withdraw) {
          input = { ...confirmation, action: "withdraw" };
        } else {
          if (!complete || record.status !== "pending") return;
          input = { ...confirmation, action: "decide", choices: answers as AuthorizationChoices };
        }
      }
    }
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await sendProcedureAuthorization(access, input, transport);
      if (!access.available()) return;
      clearSigning();
      if (!result) {
        access.retire();
        clearPrivateDetails();
        setClosed("Thank you for letting us know. Please delete the original message.");
      } else {
        setRecord(result);
        if (result.status === "withdrawn") {
          access.retire();
          setCode("");
        }
      }
    } catch {
      clearPrivateDetails();
      if (input.action === "withdraw") {
        access.retire();
        setClosed("We couldn’t confirm your withdrawal. The link may already be closed. Contact the practice" +
          (practice.phone ? ` at ${practice.phone}` : "") + " now to confirm your decision before the procedure.");
      } else {
        setError(input.action === "decide"
          ? "We couldn’t confirm the outcome. Verify again to check your record before trying a second time."
          : "We couldn’t verify this request. Check your name, role and code. The link may have expired or changed. After five unsuccessful attempts, wait 15 minutes or contact the practice.");
      }
    } finally {
      sending.current = false;
      setBusy(false);
      heading.current?.focus();
    }
  }

  return <main className="min-h-screen bg-background px-4 py-8 text-foreground md:py-16">
    <div className="mx-auto max-w-2xl space-y-5">
      <p className="flex items-center gap-2 font-display text-primary">
        <ShieldCheck aria-hidden="true" size={20} />{practice.name}
      </p>
      <h1 ref={heading} tabIndex={-1} className="font-display text-2xl outline-none md:text-3xl">
        {closed ? "Private visit form" : wrongRecipient ? "Wrong recipient?" : !record ? "Verify your identity" :
          record.status === "pending" ? "Review your procedure" : "Your signed record"}
      </h1>
      {closed ? <p role="status">{closed}</p> : <form onSubmit={submit} autoComplete="off">
        <fieldset disabled={busy} className="min-w-0 space-y-5 rounded-2xl border bg-card p-5 shadow-sm md:p-7">
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {!record && !wrongRecipient && <>
            <p>Before showing any visit details, we’ll check your name, your role and the code the practice gave you by phone or in person.</p>
            <label className="block space-y-1 text-sm font-medium">
              <span>Your full name</span>
              <Input value={name} onChange={e => setName(e.target.value)} required maxLength={200} autoComplete="off" />
            </label>
            <label className="block space-y-1 text-sm font-medium">
              <span>Your role</span>
              <select className={selectClass} required value={relation}
                onChange={e => setRelation(e.target.value as typeof relation)}>
                <option value="">Choose your role</option>
                <option value="owner">Pet owner</option>
                <option value="authorized_agent">Authorized agent</option>
              </select>
            </label>
            <label className="block space-y-1 text-sm font-medium">
              <span>Eight-digit verification code</span>
              <Input type="password" required inputMode="numeric" pattern="[0-9]{8}" maxLength={8}
                value={code} autoComplete="one-time-code" onChange={e => setCode(e.target.value)} />
            </label>
            <Button type="submit" className="min-h-11 w-full" disabled={!name.trim() || !relation || !/^\d{8}$/.test(code)}>Review form</Button>
            <Button type="button" variant="link" className="h-auto p-0"
              onClick={() => { clearPrivateDetails(); setWrongRecipient(true); setError(""); }}>This message was meant for someone else</Button>
          </>}
          {wrongRecipient && <>
            <p>Report this message to the practice and disable any unanswered request. No visit details will be displayed.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit">Report wrong recipient</Button>
              <Button type="button" variant="outline" onClick={() => setWrongRecipient(false)}>Go back</Button>
            </div>
          </>}
          {record?.status === "pending" && <>
            <p className="text-sm">For {record.recipient_name} · Expires <AuthorizationTime value={record.expires_at} /></p>
            <p>Choose an answer for each section. If you decline any section, the procedure will remain unapproved. Contact the practice with questions before signing.</p>
            <AuthorizationScopeView scope={record.scope} answers={answers}
              onChoice={(key, answer) => setAnswers(current => ({ ...current, [key]: answer }))} />
          </>}
          {record && record.status !== "pending" && <>
            <AuthorizationRecord record={record} closedAt={record.withdrawn_at} />
            {record.can_withdraw && !withdraw && <Button type="button" variant="outline" onClick={() => setWithdraw(true)}>Withdraw approval</Button>}
            {record.status === "withdrawn" && <p role="status">You withdrew your approval. Save this receipt before leaving. This link is now closed.</p>}
          </>}
          {record && (record.status === "pending" || withdraw) && <div className="space-y-4 border-t pt-4">
            <p className="font-medium" role="status">{withdraw ? "Withdraw your approval for this procedure?" :
              !complete ? "Answer every section before signing." : declined ? "This signature will record a decline." : "This signature will approve the procedure."}</p>
            <label className="block space-y-1 text-sm font-medium">
              <span>Type your full name to sign</span>
              <Input value={signature} onChange={e => setSignature(e.target.value)} required maxLength={200} autoComplete="off" />
            </label>
            {signature && signature.trim().toLowerCase() !== name.trim().toLowerCase() &&
              <p className="text-sm text-muted-foreground">Use the same full name you verified.</p>}
            <label className="flex cursor-pointer items-start gap-3 text-sm">
              <input className="mt-1" type="checkbox" required checked={attested} onChange={e => setAttested(e.target.checked)} />
              <span>{withdraw ? "I confirm I am the signer and I withdraw this approval." :
                attestations[1]}</span>
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" className="min-h-11" disabled={!signed || (!withdraw && !complete)}>
                {withdraw ? "Confirm withdrawal" : declined ? "Sign and decline" : "Sign and submit"}
              </Button>
              {withdraw && <Button type="button" variant="outline" onClick={clearSigning}>Cancel</Button>}
            </div>
          </div>}
          {busy && <p role="status">Checking your request…</p>}
        </fieldset>
      </form>}
      {record && isEndOfLifeProcedure(record.scope.procedure_name) && <CrisisSupport />}
      <div className="space-y-3 text-sm text-muted-foreground">
        <p>Need help or a new code? {practice.phone && <a className="font-medium text-primary underline" href={`tel:${practice.phone.replace(/\D/g, "")}`}>Call {practice.phone}</a>}</p>
        <p><PrivacyLink /></p>
        {record && <Button type="button" variant="link" className="px-0" onClick={() => {
          access.retire(); clearPrivateDetails(); setClosed("Your private session has ended.");
        }}>Close private session</Button>}
      </div>
    </div>
  </main>;
}
