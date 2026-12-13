import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedChanges } from "../clinical/use-unsaved-changes";
import { usePrescriptionOperation } from "../prescriptions/usePrescriptionOperation";
import { PrescriptionOperationControls } from "../prescriptions/PrescriptionOperationControls";
import { DestinationEditor, DestinationSummary } from "./PharmacyDestination";
import { PharmacyHandoff } from "./PharmacyHandoff";
import { recordEvent, recoverEvent } from "./api";
import {
  availableActions, destinationCurrent, initialFields, pharmacyAction, requiresClassification, reservedName,
  sameDestination, validateFields, type PharmacyRoute, type Stage,
} from "./model";

interface ActionProps {
  route: PharmacyRoute;
  onSaved: (stage: Stage) => void;
  onRefresh: () => void;
}

const labels: Record<Stage, string> = {
  prepared: "Save pharmacy", in_progress: "Start handoff", submitted: "Record submission",
  received: "Confirm receipt", declined: "Record refusal", not_sent: "Confirm unsent", resolved: "Close follow-up",
};
const confirmations: Record<Stage, string> = {
  prepared: "I confirmed the client’s pharmacy choice, destination and method.",
  in_progress: "I verified this patient, signed order and destination. I checked that the order has not already been submitted.",
  submitted: "I completed this exact handoff outside the app and verified the submission details.",
  received: "The pharmacy confirmed it received this order. Filling remains unconfirmed.",
  declined: "The pharmacy confirmed it has not filled this order and will not fill it.",
  not_sent: "I verified the order never went out. It is safe to choose a pharmacy again.",
  resolved: "I checked the outcome with the pharmacy or verified the order never went out. No further stop request is pending.",
};
const noteLabels: Partial<Record<Stage, string>> = {
  submitted: "Submission reference or handoff details", received: "Pharmacy confirmation or contact",
  declined: "Who declined the order and why?", not_sent: "How did you verify nothing was sent?",
  resolved: "Pharmacy contact and final outcome",
};

export function PharmacyActions({ route, onSaved, onRefresh }: ActionProps) {
  const options = availableActions(route);
  const latest = route.events[0];
  const [action, setAction] = useState<Stage | null>(null);
  const [fields, setFields] = useState(() => initialFields());
  const [note, setNote] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [routine, setRoutine] = useState(false);
  const [validation, setValidation] = useState("");
  const operation = usePrescriptionOperation({
    actor: route.actor_id, patientId: route.pet_id,
    execute: op => recordEvent(route, op),
    recover: op => recoverEvent(route, op),
    onConfirmed: event => { setAction(null); onSaved(event.stage); },
  });
  const dirty = action !== null || operation.dirty;
  const guard = useUnsavedChanges(dirty,
    "Leaving discards your pharmacy edits. If a save was interrupted, check the order history before trying again.", true);
  const prepared = validateFields(fields, route.portals);
  const usable = latest && destinationCurrent(latest.destination, route.portals);
  const needsClassification = action && requiresClassification(route, action);
  const confirmed = reviewed && (!needsClassification || routine);
  const paper = latest?.destination.method === "paper";
  const confirmation = action === "submitted" && paper
    ? "I signed the paper original and gave it to the owner or their representative."
    : action === "prepared" && fields.provider === "owner"
      ? "I confirmed the owner wants a paper prescription to take or mail to a pharmacy."
      : action && confirmations[action];

  function actionLabel(stage: Stage) {
    if (stage === "submitted" && paper) return latest?.stage === "prepared" ? "Record earlier paper handoff" : "Record owner handoff";
    if (stage === "submitted" && (latest?.stage === "prepared" || !usable)) return "Record earlier submission";
    if (stage === "declined" && latest?.stage === "received") return "Record refusal after receipt";
    return labels[stage];
  }

  function edit(next: Stage | null) {
    setAction(next);
    setFields(initialFields(next === "prepared" && latest?.stage === "prepared" && usable ? latest.destination : null));
    setNote("");
    setReviewed(false);
    setRoutine(false);
    setValidation("");
  }

  function review() {
    if (!action) return;
    if (action === "prepared") {
      if (!prepared.success) {
        setValidation([fields.name, fields.address, fields.service].some(reservedName)
          ? "This provider cannot be entered manually. Choose an available pharmacy above."
          : "Check the pharmacy, method and required details. Use 10-digit US numbers and omit links and email addresses.");
        return;
      }
      if (latest?.stage === "prepared" && sameDestination(latest.destination, prepared.data)) {
        setValidation("These details are already saved. Choose Cancel to return to the order.");
        return;
      }
    }
    try {
      const destination = action === "prepared" && prepared.success ? prepared.data : null;
      operation.review(pharmacyAction(route, action, destination, note, reviewed, routine));
      setValidation("");
    } catch {
      setValidation("Include a brief confirmation without links or email addresses and check the review boxes.");
    }
  }

  return (
    <div className="space-y-4">
      {guard}
      {!action && <>
        {latest?.stage === "in_progress" && usable && options.includes("submitted") && <PharmacyHandoff route={route} />}
        {options.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {options.map((next, index) => (
              <Button type="button" key={next} variant={index ? "outline" : "default"}
                className="h-auto min-h-11 whitespace-normal" onClick={() => edit(next)}>
                {next === "prepared" ? (latest?.stage === "prepared" ? "Change pharmacy" : "Choose pharmacy") : actionLabel(next)}
              </Button>
            ))}
          </div>
        )}
        <Button type="button" variant="outline" onClick={onRefresh}>Refresh order</Button>
      </>}
      {action && !operation.dirty && (
        <div className="space-y-4 rounded-xl border p-3 md:p-4">
          <h3 className="font-semibold">{actionLabel(action)}</h3>
          {action === "prepared" &&
            <DestinationEditor fields={fields} previous={route.previous_destination} settings={route.portals} onChange={values => {
              setFields(values); setReviewed(false); setValidation("");
            }} />}
          {noteLabels[action] &&
            <div className="space-y-1">
              <Label htmlFor="pharmacy-note">{paper && action === "submitted" ? "Who received the signed original and when?" : noteLabels[action]}</Label>
              <Textarea id="pharmacy-note" maxLength={500} rows={3} value={note}
                onChange={e => { setNote(e.target.value); setReviewed(false); setValidation(""); }} />
              <p className="text-xs text-muted-foreground">Omit passwords, links and email addresses. This entry stays in the history.</p>
            </div>}
          {needsClassification && (
            <label className="flex items-start gap-2 text-sm">
              <input className="mt-1 size-4 shrink-0" type="checkbox" checked={routine} onChange={e => setRoutine(e.target.checked)} />
              <span>I verified this is a noncontrolled medication. Use a separate approved process for controlled or uncertain medications.</span>
            </label>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input className="mt-1 size-4 shrink-0" type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />
            <span>{confirmation}</span>
          </label>
          {validation && <p role="alert" className="text-sm text-clinical-alert">{validation}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={!confirmed || (!!noteLabels[action] && !note.trim())} onClick={review}>Review details</Button>
            <Button type="button" variant="outline" onClick={() => edit(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {action && operation.dirty && (
        <div aria-label="Review pharmacy action" role="region" className="space-y-2 rounded-xl bg-muted p-4 text-sm">
          <h3 className="font-semibold">{actionLabel(action)} · {route.artifact.patient.name}</h3>
          {action === "prepared" && prepared.success && <DestinationSummary destination={prepared.data} />}
          {note.trim() && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.trim()}</p>}
          {action === "in_progress" && <p>Verified noncontrolled. Starting a handoff reserves this order for you to complete separately.</p>}
          <p>{confirmation}</p>
          <p className="text-xs text-muted-foreground">Saving updates only the practice record. Nothing is sent to the pharmacy.</p>
        </div>
      )}
      <PrescriptionOperationControls state={operation.state} error={operation.error} notice={operation.notice}
        commitLabel={action ? actionLabel(action) : "Save"} reviewConfirmed={confirmed}
        onCommit={operation.commit} onRecover={operation.recoverOriginal} onDiscard={operation.discard} />
      {operation.error && !operation.dirty && <p className="text-sm">Cancel local edits and refresh to check the latest order and your access.</p>}
    </div>
  );
}
