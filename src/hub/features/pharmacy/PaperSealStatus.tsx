import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, QrCode } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useReviewStaffSessions } from "../controlled-drugs/record-review/staff-session-context";
import { formatDateTime } from "../patient-360/model";
import { checkHandoff, issuePaperSeal, readHandoffPrint, readPaperSeal, readRoute, revokePaperSeal } from "./api";
import { sealLabel, type PharmacyRoute } from "./model";
import type { SealStatus } from "../../../../supabase/functions/prescription-verification/contract";

interface PaperSealProps {
  route: PharmacyRoute;
  reviewed?: PharmacyRoute | null;
  onCloseReview?: () => void;
  onBusyChange: (busy: boolean) => void;
}
interface SessionProps extends PaperSealProps {
  sessionGeneration: number;
  isCurrent: () => boolean;
}
interface Confirmation {
  action: "replace" | "void";
  id: string;
}

const unavailable = "QR verification is unavailable. If using the practice’s written prescription pad, check for an earlier original and void any unused QR before recording delivery.";
const changed = "Could not verify the current order. Refresh before creating a paper prescription.";

function statusLabel(route: PharmacyRoute, seal: NonNullable<SealStatus["seal"]>) {
  if (seal.revoked_at) return "QR voided";
  if (route.state !== "active" || route.blocked_by) return "Verification unavailable for this order";
  const [latest, prior, earlier] = route.events;
  if (latest.id === seal.event_id) return "Awaiting owner handoff";
  if ((latest.stage === "submitted" && prior?.id === seal.event_id) ||
      (latest.stage === "received" && prior?.stage === "submitted" && earlier?.id === seal.event_id)) {
    return "Available for verification";
  }
  return "Earlier handoff · verification unavailable";
}

function download(bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = "prescription-to-sign.pdf";
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

export function PaperSealStatus(props: PaperSealProps) {
  const sessions = useReviewStaffSessions();
  const identity = useSyncExternalStore(sessions.subscribe, sessions.getSnapshot, sessions.getSnapshot);
  if (!identity || identity.actorId !== props.route.actor_id) {
    return <p role="alert">Check your staff session before managing paper verification.</p>;
  }
  return <PaperSeal key={identity.generation} sessionGeneration={identity.generation} {...props} isCurrent={() => sessions.isCurrent(identity)} />;
}

function PaperSeal({ route, reviewed, onBusyChange, onCloseReview, sessionGeneration, isCurrent }: SessionProps) {
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prepared, setPrepared] = useState("");
  const mounted = useRef(true);
  const locked = useRef(false);
  const generation = useRef(0);
  const currentReview = useRef(reviewed);
  currentReview.current = reviewed;
  const status = useQuery({
    queryKey: ["paper-seal", route.actor_id, sessionGeneration, route.authorization_id, route.pet_id, route.client_id, route.events[0].id],
    queryFn: () => readPaperSeal(route),
    gcTime: 0, retry: false, networkMode: "always", refetchOnWindowFocus: !busy, refetchOnReconnect: !busy,
  });
  const fresh = status.isSuccess && !status.isFetching;
  const seal = fresh ? status.data.seal : null;
  const prompt = seal && !seal.revoked_at && confirmation?.id === seal.id ? confirmation.action : null;

  useEffect(() => {
    setConfirmation(null);
    if (reviewed) { setError(""); setPrepared(""); }
  }, [reviewed]);

  useEffect(() => {
    mounted.current = true;
    function invalidate() { generation.current++; setConfirmation(null); }
    window.addEventListener("blur", invalidate);
    document.addEventListener("visibilitychange", invalidate);
    return () => {
      mounted.current = false;
      onBusyChange(false);
      window.removeEventListener("blur", invalidate);
      document.removeEventListener("visibilitychange", invalidate);
    };
  }, [onBusyChange]);

  async function perform(action: "download" | "void") {
    if (!fresh || locked.current || !route.signer_eligible || !isCurrent() || document.hidden) return;
    if (action === "void" && (!seal || seal.revoked_at)) return;
    if (action === "download" && !reviewed) return;
    const kind = action === "void" ? "void" : "replace";
    if (seal && !seal.revoked_at && prompt !== kind) {
      setConfirmation({ action: kind, id: seal.id });
      return;
    }
    const attempt = generation.current;
    const active = () => mounted.current && isCurrent();
    const visible = () => active() && !document.hidden && attempt === generation.current && currentReview.current === reviewed;
    locked.current = true;
    setBusy(true);
    onBusyChange(true);
    setError("");
    setPrepared("");
    setConfirmation(null);
    let failure = action === "void" ? "Could not confirm the QR was voided. Refresh before trying again." : changed;
    try {
      if (action === "void" && seal) {
        const latest = await readRoute(route.actor_id, route);
        if (!visible() || !latest.signer_eligible || latest.authorization_hash !== route.authorization_hash) throw new Error();
        await revokePaperSeal(latest, seal);
        if (active()) await status.refetch();
        return;
      }
      if (!reviewed) return;
      const { preflightPaperPrescription, createPaperPrescription, PaperFormatError } = await import("./paper-prescription");
      const { verified, bundle } = await readHandoffPrint(reviewed);
      if (!visible()) return;
      // Complete the layout checks before replacing a working QR.
      failure = unavailable;
      try {
        await preflightPaperPrescription(verified, bundle);
      } catch (cause) {
        if (cause instanceof PaperFormatError) failure = cause.message;
        throw cause;
      }
      if (!visible()) return;
      failure = "No PDF was downloaded. Check the latest QR before trying again. " + unavailable;
      const issued = await issuePaperSeal(verified, status.data);
      if (!visible()) throw new Error();
      const bytes = await createPaperPrescription(verified, bundle, issued);
      if (!visible()) throw new Error();
      // Neither the issuance response nor an earlier order read is enough
      // to release the file after local PDF rendering.
      const current = await checkHandoff(verified);
      if (!visible() || JSON.stringify(current.artifact) !== JSON.stringify(verified.artifact)) throw new Error();
      const result = await status.refetch({ throwOnError: true });
      const latest = result.data?.seal;
      if (!visible() || !latest || latest.id !== issued.status.seal.id || latest.revoked_at ||
          latest.event_id !== current.events[0].id || latest.issued_at !== issued.status.seal.issued_at) throw new Error();
      download(bytes);
      setPrepared(latest.id);
    } catch {
      // A lost response can follow a committed issue or revocation. Read the
      // staff status back and require a new explicit decision. Never retry.
      if (active()) {
        const result = await status.refetch();
        const latest = result.isSuccess ? result.data.seal : null;
        const voidConfirmed = action === "void" && latest?.revoked_at && latest.id === seal?.id;
        if (active() && !voidConfirmed) setError(failure);
      }
    } finally {
      locked.current = false;
      if (mounted.current) {
        setBusy(false);
        onBusyChange(false);
        onCloseReview?.();
      }
    }
  }

  return (
    <section aria-label="Paper verification" className="space-y-2 rounded-lg border bg-background p-3 text-sm">
      <h3 className="flex items-center gap-2 font-semibold"><QrCode aria-hidden="true" className="size-4" /> Paper verification</h3>
      {status.isFetching && <p role="status">Checking the latest QR…</p>}
      {status.isError && !status.isFetching && !error && <p role="alert" className="text-clinical-alert">{unavailable}</p>}
      {fresh && (seal ? (
        <div className="space-y-1">
          <p className="font-medium">{statusLabel(route, seal)}</p>
          <p><span className="font-mono">{sealLabel(seal.id)}</span> · Issued {formatDateTime(seal.issued_at)}{seal.revoked_at && " · Voided " + formatDateTime(seal.revoked_at)}</p>
          <p>Checks · {seal.check_count}{seal.last_checked_at && " · Last checked " + formatDateTime(seal.last_checked_at)}</p>
          {seal.revoked_at && <p>If the original left the practice, contact the owner and pharmacy. Voiding a QR does not cancel the order or notify anyone.</p>}
        </div>
      ) : <p>No QR issued for this prescription.</p>)}
      {reviewed && <>
        <p>Verification starts when you record the owner handoff. Each new original invalidates the previous QR.</p>
        <p>Save only on a private practice device. The PDF needs your handwritten signature. Check the receiving pharmacy’s requirements before handing it over.</p>
      </>}
      {busy && <p role="status">Updating paper verification…</p>}
      {!busy && prompt && (prompt === "void" || reviewed) ? (
        <div className="space-y-2">
          <p>{prompt === "void"
            ? "Void the latest QR? Anyone checking this paper will lose verification. The signed order stays in the chart."
            : "Replace the latest original? Its QR will stop working as soon as the new one is issued. Check where the earlier copy is first."}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant={prompt === "void" ? "destructive" : "default"}
              onClick={() => void perform(prompt === "void" ? "void" : "download")}>
              {prompt === "void" ? "Confirm void" : "Confirm replacement"}
            </Button>
            <Button type="button" variant="outline" onClick={() => setConfirmation(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {reviewed && <Button type="button" className="h-auto min-h-11 whitespace-normal" disabled={!fresh || busy}
            onClick={() => void perform("download")}><Download aria-hidden="true" /> Download PDF to sign</Button>}
          {route.signer_eligible && seal && !seal.revoked_at &&
            <Button type="button" variant="outline" disabled={busy} onClick={() => void perform("void")}>Void latest QR</Button>}
          <Button type="button" variant="ghost" disabled={busy || status.isFetching} onClick={() => { setError(""); void status.refetch(); }}>Refresh QR status</Button>
        </div>
      )}
      {prepared && seal?.id === prepared && !seal.revoked_at &&
        <p role="status">PDF prepared. Sign one printed original by hand. Record the owner handoff only after delivery. Delete the local file when finished.</p>}
      {error && <p role="alert" className="text-clinical-alert">{error}</p>}
    </section>
  );
}
