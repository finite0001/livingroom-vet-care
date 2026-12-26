import { useControlledWriterIdentity } from "../controlled-drugs/entry/use-controlled-writer-identity";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { NativeDispense } from "./fulfillment-api";
import {
  createFulfillmentCorrectionsApi,
  correctionEqual,
  correctionRequestSchema,
  type CorrectionEvent,
  type CorrectionPreview,
  type CorrectionRequest,
} from "./fulfillment-corrections-api";
import { usePrescriptionOperation } from "./usePrescriptionOperation";
import { BoulderTime } from "../controlled-drugs/BoulderTime";
import { RecordDetails } from "../controlled-drugs/RecordDetails";
import { formatDateTime } from "../patient-360/model";
import { correctionKind, quantityText, saveWords } from "./labels";
interface Props {
  actor: string;
  evidenceRevision: number;
  dispense: NativeDispense;
  medicationName: string;
  disabled: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onConfirmed: () => void;
  onClose: () => void;
}
const boulder = (at: string | null | undefined) => at ? formatDateTime(at) : "time not recorded";
export function PrescriptionFulfillmentCorrections(props: Props) {
  return (
    <CorrectionWorkspace
      key={`${props.actor}:${props.dispense.pet_id}:${props.dispense.id}`}
      {...props}
    />
  );
}
function CorrectionWorkspace({
  actor,
  evidenceRevision,
  dispense,
  medicationName,
  disabled,
  onDirtyChange,
  onConfirmed,
  onClose,
}: Props) {
  const expectedIdentity = useControlledWriterIdentity();
  const target = useMemo(
    () => ({
      authorization_id: dispense.authorization_id,
      pet_id: dispense.pet_id,
      dispense_id: dispense.id,
    }),
    [dispense],
  );
  const api = useMemo(
    () =>
      createFulfillmentCorrectionsApi(
        supabase,
        actor,
        target,
        expectedIdentity,
      ),
    [actor, target, expectedIdentity],
  );
  const alive = useRef(true);
  const attemptedRevision = useRef(-1);
  const [observedRevision, setObservedRevision] = useState(-1);
  const [events, setEvents] = useState<CorrectionEvent[]>([]),
    [cursor, setCursor] = useState<number | null>(null),
    [loaded, setLoaded] = useState(false);
  const [current, setCurrent] =
    useState<Awaited<ReturnType<typeof api.read>>>(null);
  const [kind, setKind] = useState<CorrectionRequest["kind"]>(
      "operational_annotation",
    ),
    [reason, setReason] = useState(""),
    [note, setNote] = useState(""),
    [amends, setAmends] = useState("");
  const [disposition, setDisposition] = useState<
      "recorded_in_error" | "corrected_handoff"
    >("recorded_in_error"),
    [name, setName] = useState(""),
    [relationship, setRelationship] = useState(""),
    [time, setTime] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [preview, setPreview] = useState<CorrectionPreview | null>(null),
    [ack, setAck] = useState(false);
  const operation = usePrescriptionOperation({
    actor,
    patientId: dispense.pet_id,
    execute: api.execute,
    recover: api.recover,
    onConfirmed: () => {
      setPreview(null);
      setAck(false);
      setReason("");
      setNote("");
      setAmends("");
      setName("");
      setRelationship("");
      setTime("");
      onConfirmed();
      void load();
    },
  });
  const dirty =
    !!reason || !!note || !!name || !!relationship || !!time || operation.dirty;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      onDirtyChange(false);
    };
    // This keyed instance owns the initial read; editor changes must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  useEffect(() => {
    if (
      !dirty &&
      !busy &&
      observedRevision !== evidenceRevision &&
      attemptedRevision.current !== evidenceRevision
    ) {
      attemptedRevision.current = evidenceRevision;
      void load();
    }
    // Refresh only clean evidence; never replace an uncertain correction request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, busy, observedRevision, evidenceRevision]);
  async function load(more = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const [r, page] = await Promise.all([
        api.read(),
        api.history(more ? cursor : null),
      ]);
      if (!alive.current) return;
      if (!r || !page)
        throw new Error("This exact dispense could not be read.");
      if (
        !correctionEqual(r.context.head, page.head) ||
        (more && current && !correctionEqual(current.context.head, page.head))
      )
        throw new Error(
          "The notes changed while loading. Refresh before you load more.",
        );
      setCurrent(r);
      setObservedRevision(evidenceRevision);
      setEvents((old) => (more ? [...old, ...page.events] : page.events));
      setCursor(page.next_before_version);
      setLoaded(true);
    } catch (e) {
      if (alive.current)
        setError(
          e instanceof Error
            ? e.message
            : "Notes and corrections could not load.",
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function review() {
    setBusy(true);
    setError("");
    setAck(false);
    try {
      const p = await api.preview();
      if (!alive.current) return;
      if (
        p.context.dispense_artifact_hash !== dispense.artifact_hash ||
        p.context.authorization_hash !== dispense.authorization_hash ||
        p.context.dispensed_at !== dispense.dispensed_at
      )
        throw new Error(
          "Reviewed correction target differs from the selected immutable dispense.",
        );
      const pickup = p.context.original_pickup;
      if (kind === "pickup_amendment" && !pickup)
        throw new Error(
          "There is no recorded pickup to correct.",
        );
      const handoffTime = time ? new Date(time).toISOString() : "";
      if (
        kind === "pickup_amendment" &&
        disposition === "corrected_handoff" &&
        (!handoffTime ||
          Date.parse(handoffTime) < Date.parse(p.context.dispensed_at) ||
          Date.parse(handoffTime) > Date.parse(p.observed_at))
      )
        throw new Error(
          "Enter a pickup time after the medicine was dispensed and before now.",
        );
      const request = correctionRequestSchema.parse({
        ...target,
        kind,
        expected_context_hash: p.context_hash,
        expected_head: p.context.head,
        reason: reason.trim(),
        note: note.trim(),
        amends_event_id:
          kind === "pickup_amendment"
            ? (p.context.latest_pickup_amendment?.event_id ?? null)
            : amends || null,
        pickup_amendment:
          kind === "pickup_amendment"
            ? {
                original_pickup_id: pickup!.id,
                disposition,
                handoff:
                  disposition === "corrected_handoff"
                    ? {
                        picked_up_at: handoffTime,
                        recipient_name: name.trim(),
                        recipient_relationship: relationship.trim(),
                      }
                    : null,
              }
            : null,
        attest_review: true,
      });
      setPreview(p);
      setObservedRevision(evidenceRevision);
      setCurrent({
        version: 1,
        context: p.context,
        context_hash: p.context_hash,
      });
      operation.review({
        id: crypto.randomUUID(),
        kind: "append_correction",
        payload: request,
      });
    } catch (e) {
      if (alive.current)
        setError(
          e instanceof Error
            ? e.message
            : "The review could not finish. What you entered is kept.",
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const request = operation.state.operation?.payload as
    | CorrectionRequest
    | undefined;
  const blocked = disabled || busy || operation.dirty;
  return (
    <section
      className="space-y-3 rounded border p-3"
      aria-label="Notes and corrections"
    >
      <h4 className="font-medium">Notes and corrections</h4>
      {observedRevision !== evidenceRevision && loaded && (
        <p role="status">
          Something was saved since this was read. Refresh before you continue. What you entered, and any save still being checked, are kept.
        </p>
      )}
      <p>{medicationName}</p> <p> Dispensed: {quantityText(dispense.quantity, dispense.unit)} ·{" "} <BoulderTime at={dispense.dispensed_at} /> </p>
      <p className="whitespace-pre-wrap">{dispense.reason}</p>
      <p>
        A note is added beside the original record. It does not change stock, charges, how much can be dispensed or any refill request.
      </p>
      {current?.context.original_pickup && (
        <p>
          Original pickup: {current.context.original_pickup.recipient_name} (
          {current.context.original_pickup.recipient_relationship}) ·{" "}
          <BoulderTime at={current.context.original_pickup.picked_up_at} />
        </p>
      )}
      {current?.context.latest_pickup_amendment && (
        <p>
          Latest pickup correction:{" "}
          {current.context.latest_pickup_amendment.value.disposition ===
          "recorded_in_error"
            ? "The first pickup record was wrong. Who has the medicine is not established."
            : `Picked up by ${current.context.latest_pickup_amendment.value.handoff?.recipient_name}, ${boulder(current.context.latest_pickup_amendment.value.handoff?.picked_up_at)}`}
        </p>
      )}
      {(error || operation.error) && (
        <p role="alert">{error || operation.error}</p>
      )}
      {operation.notice && <p role="status">{operation.notice}</p>}
      <h5 className="font-medium">Notes added later</h5>
      {!loaded ? (
        <p>Notes have not loaded.</p>
      ) : !events.length ? (
        <p>No notes yet.</p>
      ) : (
        events.map((e) => (
          <article className="rounded border p-2" key={e.id}>
            <p>
              {correctionKind(e.kind)} · {e.actor.name} (
              {e.actor.authority === "active_dvm" ? "veterinarian" : "staff"}) ·{" "} <BoulderTime at={e.created_at} />
            </p>
            <p className="whitespace-pre-wrap">{e.reason}</p>
            <p className="whitespace-pre-wrap">{e.note}</p>
            {e.pickup_amendment && (
              <p>
                {e.pickup_amendment.disposition === "recorded_in_error"
                  ? "The first pickup record was wrong. No other pickup is recorded."
                  : `Picked up by ${e.pickup_amendment.handoff?.recipient_name} (${e.pickup_amendment.handoff?.recipient_relationship}) · ${boulder(e.pickup_amendment.handoff?.picked_up_at)}`}
              </p>
            )}
            <RecordDetails items={[{ label: "Entry number", value: String(e.sequence) }, { label: "Entry ID", value: e.id }, { label: "Follows entry ID", value: e.amends_event_id }]} />
          </article>
        ))
      )}
      <Button
        variant="outline"
        disabled={blocked || dirty}
        onClick={() => void load()}
      >
        Refresh notes
      </Button>
      {cursor && (
        <Button
          variant="outline"
          disabled={blocked || dirty}
          onClick={() => void load(true)}
        >
          Load earlier notes
        </Button>
      )}
      <fieldset disabled={blocked || !loaded} className="space-y-3">
        <label className="block">
          Kind of note <select
            className="block w-full rounded border bg-background p-2"
            aria-label="Kind of note"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as CorrectionRequest["kind"]);
              setAmends("");
            }}
          >
            <option value="operational_annotation">
              Note about the record
            </option>
            <option value="clinical_annotation">
              Clinical note (veterinarian only)
            </option>
            <option
              value="pickup_amendment"
              disabled={!current?.context.original_pickup}
            >
              Correct the pickup record
            </option>
          </select>
        </label>
        {kind === "clinical_annotation" && (
          <p>
            Only a veterinarian can save this. It does not sign or change a prescription.
          </p>
        )}
        {kind !== "pickup_amendment" && (
          <label className="block">
            Follows an earlier note <select
              className="block w-full rounded border bg-background p-2"
              aria-label="Follows an earlier note"
              value={amends}
              onChange={(e) => setAmends(e.target.value)}
            >
              <option value="">No, this is a new note</option>
              {events
                .filter((e) => e.kind === kind)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    Note {e.sequence}: {e.reason}
                  </option>
                ))}
            </select>
          </label>
        )}
        {kind === "pickup_amendment" && (
          <>
            <label className="block">
              What was wrong? <select
                className="block w-full rounded border bg-background p-2"
                aria-label="What was wrong?"
                value={disposition}
                onChange={(e) =>
                  setDisposition(e.target.value as typeof disposition)
                }
              >
                <option value="recorded_in_error">
                  The pickup record is wrong, and I am not recording another pickup
                </option>
                <option value="corrected_handoff">
                  The pickup happened, but the details were wrong
                </option>
              </select>
            </label>
            {disposition === "corrected_handoff" && (
              <>
                <label className="block">
                  Who really picked it up?
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label className="block">
                  Their relationship to the client
                  <Input
                    value={relationship}
                    onChange={(e) => setRelationship(e.target.value)}
                  />
                </label>
                <label className="block">
                  Real pickup time (
                  {Intl.DateTimeFormat().resolvedOptions().timeZone})
                  <Input
                    type="datetime-local"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                  />
                </label>
              </>
            )}
          </>
        )}
        <label className="block">
          Reason for this note
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <label className="block">
          Note <Textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p>
          These notes can be included when records are shared with the client. Write only facts that are fine for the client to read.
        </p>
        <Button onClick={() => void review()}>Review before saving</Button>
      </fieldset>
      {operation.state.phase === "review" && preview && request && (
        <section
          aria-label="Check before saving"
          className="space-y-2 rounded border p-3"
        >
          <h5>Check before saving: {correctionKind(request.kind).toLowerCase()}</h5>
          <p className="whitespace-pre-wrap">{request.reason}</p>
          <p className="whitespace-pre-wrap">{request.note}</p>
          {request.pickup_amendment && (
            <p>
              {request.pickup_amendment.disposition === "recorded_in_error"
                ? "Marks the first pickup record as wrong. No other pickup is recorded."
                : `Picked up by ${request.pickup_amendment.handoff?.recipient_name} (${request.pickup_amendment.handoff?.recipient_relationship}), ${boulder(request.pickup_amendment.handoff?.picked_up_at)}`}
            </p>
          )}
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={ack}
              disabled={disabled}
              onChange={(e) => setAck(e.target.checked)}
            />
            I reviewed the original record and proposed correction, attest any
            corrected handoff facts, and confirm this reason and note are
            suitable for a selected client medical-record release.
          </label>
          <Button
            disabled={disabled || !ack}
            onClick={() => void operation.commit()}
          >
            Save note
          </Button>
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => {
              operation.discard();
              setPreview(null);
              setAck(false);
            }}
          >
            Go back and edit </Button>
        </section>
      )}
      {operation.locked && (
        <div className="space-y-2">
          <p role="status">
            {saveWords.keepWaiting}
          </p>
          <Button
            disabled={
              disabled ||
              !["uncertain", "retryable"].includes(operation.state.phase)
            }
            onClick={() => void operation.recoverOriginal()}
          >
            {saveWords.checkSaved}
          </Button>
          {operation.state.phase === "retryable" && (
            <Button disabled={disabled} onClick={() => void operation.commit()}>
              {saveWords.sendAgain}
            </Button>
          )}
        </div>
      )}
      <Button
        variant="outline"
        disabled={disabled || busy || operation.locked}
        onClick={() => {
          operation.discard();
          onClose();
        }}
      >
        Close notes{dirty ? " and discard changes" : ""}
      </Button>
    </section>
  );
}
