import { displayPhone } from "@/lib/phone";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ClipboardCheck, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkHandoff, readOrderCopy } from "./api";
import { formatDay } from "../patient-360/model";
import { signedAllowance } from "../prescriptions/labels";
import { PaperSealStatus } from "./PaperSealStatus";
import { formatPhone, isPortal, providerLabel, resources, type Destination, type PharmacyRoute } from "./model";

function instructions(d: Destination) {
  switch (d.method) {
    case "portal": return "Sign in to " + providerLabel(d.provider) + " with your practice account. Match the household, patient and medication there, then record the reference here.";
    case "external_erx": return "Open " + d.service + " separately. Match this exact pharmacy, confirm that it accepts veterinary orders and complete the prescription there.";
    case "phone": return "Call the verified pharmacy at " + formatPhone(d.phone!) + ". Confirm the patient and repeat the order back before recording the handoff.";
    case "fax": return "Check the pharmacy fax number again. Use the clinic’s separate fax service and retain its confirmation.";
    case "paper": return "Print one original, check every field and sign it by hand. The owner can take or mail the signed original to a pharmacy. Record who received it and when.";
  }
}

interface HandoffProps {
  route: PharmacyRoute;
  paperBusy: boolean;
  onPaperBusy: (busy: boolean) => void;
}

// Reopening a chart should never be mistaken for permission to repeat a send.
// Keep the working copy ephemeral and bring in only reviewed signed fields.
export function PharmacyHandoff({ route, paperBusy, onPaperBusy }: HandoffProps) {
  const [current, setCurrent] = useState<PharmacyRoute | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const review = useRef(0);
  const popup = useRef<Window | null>(null);
  const pendingPortal = useRef<Window | null>(null);
  useEffect(() => {
    alive.current = true;
    function hide() {
      review.current++;
      setCurrent(null);
    }
    // The chart or the clinician's access can change in another tab.
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      alive.current = false;
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
      popup.current?.close();
      pendingPortal.current?.close();
    };
  }, []);
  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setCurrent(null), 120_000);
    return () => window.clearTimeout(timer);
  }, [current]);
  const dest = route.events[0].destination;

  async function open() {
    if (busy) return;
    setBusy(true);
    setError("");
    const attempt = ++review.current;
    try {
      const verified = await checkHandoff(route);
      if (alive.current && attempt === review.current && !document.hidden) setCurrent(verified);
    } catch {
      if (alive.current) setError("The current handoff could not be verified. Refresh the order before continuing.");
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  // Open a blank window while the click is active. Do not expose a reusable
  // link from a stale tab. Only navigate after a new, authorized server read.
  async function openPortal() {
    if (busy || pendingPortal.current || !current || !isPortal(dest.provider)) return;
    const tab = window.open("", "_blank");
    if (!tab) { setError("Allow pop-ups for this site to open the pharmacy portal."); return; }
    tab.opener = null;
    pendingPortal.current = tab;
    setBusy(true);
    setCurrent(null);
    setError("");
    try {
      const verified = await checkHandoff(current);
      if (!alive.current || tab.closed) return;
      const provider = verified.events[0].destination.provider;
      if (!isPortal(provider)) throw new Error("Select an available portal.");
      const link = tab.document.createElement("a");
      link.href = resources[provider];
      link.rel = "noopener noreferrer";
      link.referrerPolicy = "no-referrer";
      tab.document.body.appendChild(link);
      link.click();
    } catch {
      tab.close();
      if (alive.current) setError("Could not verify portal access. Refresh the order before continuing.");
    } finally {
      pendingPortal.current = null;
      if (alive.current) setBusy(false);
    }
  }

  async function print() {
    if (busy) return;
    const copy = window.open("", "_blank");
    if (!copy) { setError("Allow pop-ups for this site to print the order copy."); return; }
    copy.opener = null;
    popup.current?.close();
    popup.current = copy;
    setBusy(true);
    setError("");
    try {
      const html = await readOrderCopy(route);
      if (!alive.current || copy.closed) return;
      copy.document.open();
      copy.document.write(html);
      copy.document.close();
      copy.focus();
      copy.print();
    } catch {
      copy.close();
      if (alive.current) {
        setCurrent(null);
        setError("Could not verify a current order copy. Refresh before printing.");
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const a = current?.artifact;
  return (
    <section aria-label="Veterinarian handoff" className="space-y-3 rounded-xl bg-muted p-4 text-sm">
      <p className="font-semibold">Check for an earlier submission first</p>
      <p>If the outcome is uncertain, check with the pharmacy before trying again. Keep this handoff open until you know what happened.</p>
      {!a ? (
        <Button type="button" className="h-auto min-h-11 whitespace-normal" disabled={busy || paperBusy} onClick={() => void open()}>
          <ClipboardCheck aria-hidden="true" /> {busy ? "Checking order…" : "Review handoff details"}
        </Button>
      ) : (
        <>
          <p>{instructions(dest)}</p>
          <div className="space-y-2 rounded-lg border bg-background p-3 [overflow-wrap:anywhere]">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Signed order · for reference</p>
            <div className="select-all">
              <p className="font-medium">{a.patient.name} · {a.patient.species}</p>
              <p>{a.household.name}</p><p className="whitespace-pre-wrap">{a.household.address}</p>
            </div>
            <p className="select-all font-medium">{a.medication.name} · {a.medication.strength} · {a.medication.form}</p>
            <p className="select-all whitespace-pre-wrap">{a.medication.directions}</p>
            <p>Route · {a.medication.route}</p>
            <p>{signedAllowance(a.quantity_per_fill, a.unit, a.refills_authorized)}</p>
            <p>{formatDay(a.starts_on)} through {formatDay(a.expires_on)}</p>
            <div className="select-all">
              <p className="font-medium">{a.signature_name} · {a.prescriber.license_state} {a.prescriber.license_number}</p>
              <p>{a.prescriber.practice_name}</p><p className="whitespace-pre-wrap">{a.prescriber.practice_address}</p>
              <p>{displayPhone(a.prescriber.practice_phone) || "Verify the practice phone before submission."}</p>
            </div>
          </div>
          {dest.method === "portal" &&
            <Button type="button" className="h-auto min-h-11 whitespace-normal" disabled={busy || paperBusy} onClick={() => void openPortal()}>
              Open {providerLabel(dest.provider)} <ArrowUpRight aria-hidden="true" />
            </Button>}
          {dest.method === "fax" && (
            <>
              <Button type="button" variant="outline" disabled={busy || paperBusy} onClick={() => void print()}>
                <Printer aria-hidden="true" /> Print order copy
              </Button>
              <p>Check original signature requirements. Printing leaves the handoff open.</p>
            </>
          )}
          <p className="text-xs text-muted-foreground">The practice must complete the handoff separately. Nothing on this page transmits an order.</p>
        </>
      )}
      {dest.method === "paper" && (
        <PaperSealStatus route={route} reviewed={current} onCloseReview={() => setCurrent(null)} onBusyChange={onPaperBusy} />
      )}
      {error && <p role="alert" className="text-clinical-alert">{error}</p>}
    </section>
  );
}
