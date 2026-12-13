import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ClipboardCheck, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkHandoff, readOrderCopy } from "./api";
import { formatPhone, resources, type Destination, type PharmacyRoute } from "./model";

function instructions(d: Destination) {
  switch (d.method) {
    case "practicehub": return "Match the household, patient and medication in PracticeHub. Complete the request there, then record its reference here.";
    case "external_erx": return "Open " + d.service + " separately. Match this exact pharmacy, confirm that it accepts veterinary orders and complete the prescription there.";
    case "phone": return "Call the verified pharmacy at " + formatPhone(d.phone!) + ". Confirm the patient and repeat the order back before recording the handoff.";
    case "fax": return "Check the pharmacy fax number again. Use the clinic’s separate fax service and retain its confirmation.";
    case "paper": return "Use an original that meets the pharmacy’s requirements. Record when it was handed to the client. Confirm pharmacy receipt separately.";
  }
}

interface HandoffProps { route: PharmacyRoute }

// Reopening a chart should never be mistaken for permission to repeat a send.
// Keep the working copy ephemeral and bring in only reviewed signed fields.
export function PharmacyHandoff({ route }: HandoffProps) {
  const [current, setCurrent] = useState<PharmacyRoute | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const review = useRef(0);
  const popup = useRef<Window | null>(null);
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
        <Button type="button" className="h-auto min-h-11 whitespace-normal" disabled={busy} onClick={() => void open()}>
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
            <p>{a.quantity_per_fill} {a.unit} per fill · {a.refills_authorized} refills</p>
            <p>{a.starts_on} through {a.expires_on}</p>
            <div className="select-all">
              <p className="font-medium">{a.signature_name} · {a.prescriber.license_state} {a.prescriber.license_number}</p>
              <p>{a.prescriber.practice_name}</p><p className="whitespace-pre-wrap">{a.prescriber.practice_address}</p>
              <p>{a.prescriber.practice_phone || "Verify the practice phone before submission."}</p>
            </div>
          </div>
          {dest.method === "practicehub" &&
            <Button asChild className="h-auto min-h-11 whitespace-normal">
              <a href={resources.practicehub} target="_blank" rel="noopener noreferrer">
                Open Chewy PracticeHub <ArrowUpRight aria-hidden="true" />
              </a>
            </Button>}
          {(dest.method === "fax" || dest.method === "paper") && (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={() => void print()}>
                <Printer aria-hidden="true" /> Print order copy
              </Button>
              <p>Check original signature requirements. Printing leaves the handoff open.</p>
            </>
          )}
          <p className="text-xs text-muted-foreground">The practice must complete the handoff separately. Nothing on this page transmits an order.</p>
        </>
      )}
      {error && <p role="alert" className="text-clinical-alert">{error}</p>}
    </section>
  );
}
