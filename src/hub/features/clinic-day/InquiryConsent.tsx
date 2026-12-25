import { displayPhone } from "@/lib/phone";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/hub/features/patient-360/model";
import { refreshConsent } from "@/hub/features/communications/refresh-consent";
import { notInstalled } from "@/shared/clinic-settings-api";
import { readInquiryConsent, recordInquiryConsent } from "./api";

const reasons = {
  not_given: "They did not agree to texts on the website.",
  not_linked: "",
  different_phone: "The website answer was for a different phone number, so it can't be used. Ask the client and record their answer on their page.",
  stopped: "This number has replied STOP or asked not to be texted, so the website answer can't be used. Ask the client directly.",
  already_recorded: "A text choice is already saved for this number. Change it on the client's page.",
  shared_phone: "More than one household uses this number, so the website answer can't be used. Ask the client directly.",
};
interface InquiryConsentProps { actor: string; inquiryId: string; clientId: string; clientName: string }

/** Offers the visitor's own website answer as evidence. The server decides whether it can be used. */
export function InquiryConsent({ actor, inquiryId, clientId, clientName }: InquiryConsentProps) {
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const consent = useQuery({
    queryKey: ["website-inquiries", actor, inquiryId, "consent", clientId],
    queryFn: () => readInquiryConsent(actor, inquiryId),
    staleTime: 0,
    retry: (failures, failure) => !notInstalled(failure) && failures < 1,
  });
  if (notInstalled(consent.error)) return null;
  const save = async () => {
    setBusy(true); setError("");
    try {
      await recordInquiryConsent(actor, inquiryId, clientId);
      setSaved(true);
    } catch {
      setError("The text consent was not saved. Check the reason shown here, or ask the client and record it on their page.");
    } finally {
      await refreshConsent(cache);
      setBusy(false);
    }
  };
  const data = consent.data;
  return (
    <section aria-label="Website text consent" className="space-y-2 rounded border p-4 text-sm">
      <h3 className="font-semibold">Text consent from the website</h3>
      {consent.isPending ? <p role="status">Checking…</p>
        : !data ? <p role="alert">Could not check. <button type="button" className="underline" onClick={() => void consent.refetch()}>Retry</button></p>
        : saved ? <p role="status">Saved. {clientName} can get texts at {displayPhone(data.phone)}.</p>
        : data.reason ? <p>{reasons[data.reason]}</p>
        : <>
          <p>{clientName} agreed to texts at {displayPhone(data.phone)} on {formatDateTime(data.agreed_at!)}. They agreed to:</p>
          <blockquote className="border-l-2 pl-3 text-muted-foreground">{data.wording}</blockquote>
          <Button disabled={busy} className="min-h-11" onClick={() => void save()}>{busy ? "Saving…" : "Save this text consent"}</Button>
        </>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  );
}
