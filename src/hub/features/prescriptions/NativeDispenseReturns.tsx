import { useControlledWriterIdentity } from "../controlled-drugs/entry/use-controlled-writer-identity";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { NativeDispense } from "./fulfillment-api";
import { correctionEqual } from "./fulfillment-corrections-api";
import {
  createNativeReconciliationApi,
  createNativeReturnDiscrepancyApi,
  reconciliationIntentSchema,
  discrepancyIntentSchema,
  reconciliationAttestations,
  type ReconciliationHistoryEvent,
} from "./fulfillment-reconciliation-api";
import {
  returnMilli,
  type ReturnIntakeBalance,
} from "./fulfillment-returns-api";
import type {
  ReconciliationIntent as ReturnIntent,
  ReconciliationPreview as ReturnPreview,
  ReconciliationRead as ReturnRead,
  ReturnDiscrepancyIntent,
  ReturnDiscrepancyPreview,
} from "../../../../supabase/functions/_shared/native-return-reconciliation-contract";
import { usePrescriptionOperation } from "./usePrescriptionOperation";
import { BoulderTime } from "../controlled-drugs/BoulderTime";
import { RecordDetails } from "../controlled-drugs/RecordDetails";
import { formatDateTime, formatDay } from "../patient-360/model";
import { discrepancyActions, discrepancyStates, packageConditions, packageCondition, quantityText, returnActions, returnCustodies, returnCustody, storageHistories, storageHistory } from "./labels";
import { plainLabel } from "../controlled-drugs/labels";
import { PrescriptionOperationControls } from "./PrescriptionOperationControls";
interface Props {
  actor: string;
  dispense: NativeDispense;
  medicationName: string;
  evidenceRevision: number;
  disabled: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onConfirmed: () => void;
  onClose: () => void;
}
const blockerLabels: Record<string, string> = {
  policy_disabled:
    "Putting returned medicine back in stock is turned off in Clinic settings.",
  dvm_required: "Only a veterinarian can put medicine back in stock.",
  custody_not_retained: "This medicine left the clinic.",
  package_not_sealed: "The package was not recorded as sealed and intact.",
  storage_not_controlled: "Controlled storage was not established.",
  original_pickup_exists:
    "A pickup was recorded for this medicine, even if that record was later corrected.",
  product_inactive: "This product is no longer active in our stock list.",
  unit_changed: "This product is now counted in a different unit than when it was dispensed.",
  lot_review_hold: "This lot is on hold because a count problem is still open.",
  insufficient_available_stock:
    "There is not enough in stock to take this amount out. Report a count problem instead.",
  lot_expired: "One or more of the chosen lots has expired.",
};
const returnActionLabel = (action: ReturnIntent["action"]) => plainLabel(returnActions, action);
export function NativeDispenseReturns(p: Props) {
  return (
    <ReturnsWorkspace
      key={`${p.actor}:${p.dispense.pet_id}:${p.dispense.id}`}
      {...p}
    />
  );
}
function ReturnsWorkspace({
  actor,
  dispense,
  medicationName,
  evidenceRevision,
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
        createNativeReconciliationApi(
          supabase,
          actor,
          target,
        expectedIdentity,
        ),
      [actor, target, expectedIdentity],
    ),
    cache = useQueryClient();
  const alive = useRef(true),
    readGeneration = useRef(0),
    attempted = useRef(-1);
  const [current, setCurrent] = useState<ReturnRead | null>(null),
    [events, setEvents] = useState<ReconciliationHistoryEvent[]>([]),
    [cursor, setCursor] = useState<number | null>(null),
    [observed, setObserved] = useState(-1),
    [policyStale, setPolicyStale] = useState(false);
  const [action, setAction] = useState<ReturnIntent["action"]>("intake"),
    [sourceId, setSourceId] = useState(""),
    [discrepancyId, setDiscrepancyId] = useState(""),
    [physicalAck, setPhysicalAck] = useState(false),
    [intakeId, setIntakeId] = useState(""),
    [intake, setIntake] = useState<ReturnIntakeBalance | null>(null),
    [quantities, setQuantities] = useState<Record<string, string>>({}),
    [custody, setCustody] = useState<ReturnIntent["custody"]>("unknown"),
    [condition, setCondition] =
      useState<ReturnIntent["package_condition"]>("unknown"),
    [storage, setStorage] =
      useState<ReturnIntent["storage_history"]>("unknown"),
    [reason, setReason] = useState(""),
    [note, setNote] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [preview, setPreview] = useState<ReturnPreview | null>(null),
    [ack, setAck] = useState(false),
    [restockAck, setRestockAck] = useState(false),
    [modified, setModified] = useState(false);
  const operation = usePrescriptionOperation({
    actor,
    patientId: dispense.pet_id,
    execute: api.execute,
    recover: api.recover,
    onConfirmed: () => {
      setModified(false);
      setReason("");
      setNote("");
      setQuantities({});
      setIntakeId("");
      setSourceId("");
      setDiscrepancyId("");
      setPhysicalAck(false);
      setIntake(null);
      setPreview(null);
      setAck(false);
      setRestockAck(false);
      onConfirmed();
      void load();
    },
  });
  const [discrepancyDirty, setDiscrepancyDirty] = useState(false);
  const dirty = modified || operation.dirty;
  useEffect(() => {
    onDirtyChange(dirty || discrepancyDirty);
  }, [dirty, discrepancyDirty, onDirtyChange]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Invalidate responses for this keyed workspace, not a DOM ref.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      readGeneration.current++;
      onDirtyChange(false);
    };
  }, [onDirtyChange]);
  useEffect(
    () =>
      cache.getQueryCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          event.query.queryKey[0] === "native-return-policy" &&
          event.query.state.isInvalidated
        )
          setPolicyStale(true);
      }),
    [cache],
  );
  useEffect(() => {
    if (
      !dirty &&
      !busy &&
      observed !== evidenceRevision &&
      attempted.current !== evidenceRevision
    ) {
      attempted.current = evidenceRevision;
      void load();
    } // guarded keyed read, no draft-triggered reload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, busy, observed, evidenceRevision]);
  async function load(more = false) {
    setBusy(true);
    setError("");
    const generation = ++readGeneration.current;
    try {
      const [r, p] = await Promise.all([
        api.read(),
        api.history(more ? cursor : null),
      ]);
      if (!alive.current || generation !== readGeneration.current) return;
      if (
        !r ||
        !correctionEqual(r.head, p.head) ||
        !correctionEqual(r.discrepancies.head, p.discrepancy_head) ||
        (more && current && !correctionEqual(current.head, p.head))
      )
        throw new Error(
          "The returns changed while loading. Refresh before you load more.",
        );
      if (
        r.authorization_hash !== dispense.authorization_hash ||
        r.dispensed_at !== dispense.dispensed_at
      )
        throw new Error("This does not match the original dispense. Refresh and try again.");
      setCurrent(r);
      setEvents((old) => (more ? [...old, ...p.events] : p.events));
      setCursor(p.next_before_version);
      setObserved(evidenceRevision);
    } catch (e) {
      if (alive.current)
        setError(
          e instanceof Error ? e.message : "Returns could not load.",
        );
    } finally {
      if (alive.current && generation === readGeneration.current)
        setBusy(false);
    }
  }
  async function chooseIntake(id: string) {
    setIntakeId(id);
    setIntake(null);
    setQuantities({});
    setModified(true);
    setError("");
    if (!id) return;
    setBusy(true);
    const generation = ++readGeneration.current;
    try {
      const r = await api.readIntake(id);
      if (!alive.current || generation !== readGeneration.current) return;
      if (!r) throw new Error("That return is not available.");
      if (
        current &&
        (!correctionEqual(current.head, r.head) ||
          !correctionEqual(current.discrepancies.head, r.discrepancy_head))
      )
        setObserved(-1);
      setIntake(r.intake);
    } catch (e) {
      if (alive.current)
        setError(e instanceof Error ? e.message : "That return could not load.");
    } finally {
      if (alive.current && generation === readGeneration.current)
        setBusy(false);
    }
  }
  async function review() {
    setBusy(true);
    setError("");
    setAck(false);
    setRestockAck(false);
    try {
      const allocations = Object.entries(quantities)
        .filter(([, v]) => v.trim() !== "")
        .map(([allocation_id, quantity]) => ({
          allocation_id,
          quantity: quantity.trim(),
        }))
        .sort((a, b) => a.allocation_id.localeCompare(b.allocation_id));
      const source = events.find((e) => e.id === sourceId);
      const intent = reconciliationIntentSchema.parse({
        target,
        action,
        intake_id: action === "intake" ? null : intakeId,
        correction_target:
          action.startsWith("retract_") && source
            ? { event_id: source.id, record_hash: source.record_hash }
            : null,
        discrepancy_id: action.startsWith("retract_")
          ? discrepancyId || null
          : null,
        allocations,
        custody: action === "intake" ? custody : null,
        package_condition: action === "intake" ? condition : null,
        storage_history: action === "intake" ? storage : null,
        reason: reason.trim(),
        note: note.trim(),
      });
      const p = await api.preview(intent);
      if (!alive.current) return;
      if (
        p.context.authorization_hash !== dispense.authorization_hash ||
        p.context.dispensed_at !== dispense.dispensed_at ||
        p.context.allocations.length !== dispense.allocations.length ||
        p.context.allocations.some(
          (a) =>
            !dispense.allocations.some(
              (original) =>
                original.lot_id === a.lot_id &&
                original.quantity === a.dispensed_quantity,
            ),
        )
      )
        throw new Error(
          "Return review differs from the selected original dispense allocations.",
        );
      if (
        p.context.stock_review &&
        p.blockers.includes("unit_changed") !==
          (p.context.stock_review.product.unit !== dispense.unit)
      )
        throw new Error(
          "Current product unit evidence is inconsistent; refresh before restocking.",
        );
      setPreview(p);
      setPolicyStale(false);
      setObserved(evidenceRevision);
      if (p.context.intake) setIntake(p.context.intake);
      if (p.allowed)
        operation.review({
          id: crypto.randomUUID(),
          kind: "record_return_v2",
          payload: {
            intent,
            expected_context_hash: p.context_hash,
            expected_head: p.context.head,
            expected_discrepancy_head: p.context.discrepancy_head,
            physical_attestations: reconciliationAttestations(action),
            attest_review: true,
            attest_restock: action === "restock",
          },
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
  const isCorrection = action.startsWith("retract_");
  const selectedSource = events.find((e) => e.id === sourceId);
  const locked = disabled || busy || operation.dirty || discrepancyDirty;
  const correctionRemaining = current?.replay.correction_remaining.find(
    (e) => e.event_id === sourceId,
  );
  const rows =
    current?.allocations.filter(
      (a) =>
        action === "intake" ||
        intake?.allocations.some((i) => i.allocation_id === a.allocation_id),
    ) ?? [];
  return (
    <section
      className="space-y-3 rounded border p-3"
      aria-label="Returned medicine"
    >
      <h4 className="font-medium">Returned medicine</h4>
      <p>
        {medicationName} · {quantityText(dispense.quantity, dispense.unit)} dispensed{" "} <BoulderTime at={dispense.dispensed_at} />
      </p>
      <p>
        Receiving medicine back, or disposing of it, does not change stock. Putting it back in stock is a separate step. Nothing here changes charges, payments, refill requests or how much can be dispensed.
      </p>
      {(observed !== evidenceRevision || policyStale) && current && (
        <p role="status">
          Something changed since this was read. Refresh and review again. What you entered, and any save still being checked, are kept.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <Button
        variant="outline"
        disabled={locked || dirty}
        onClick={() => void load()}
      >
        Refresh returns
      </Button>
      {current && (
        <ReturnDiscrepancies
          actor={actor}
          evidenceRevision={evidenceRevision}
          target={target}
          current={current}
          events={events}
          disabled={disabled || busy || dirty}
          onDirtyChange={setDiscrepancyDirty}
          onConfirmed={() => {
            onConfirmed();
            void load();
          }}
        />
      )}
      <h5 className="font-medium">Where this medicine is now</h5>
      <p>
        Corrections are included. The original entries stay in the history below.
      </p>
      {current?.allocations.map((a) => (
        <div className="rounded border p-2" key={a.allocation_id}>
          <p>
            Lot {a.lot_number} · expires {formatDay(a.expires_on)}
          </p>
          <p>
            {quantityText(a.dispensed_quantity, dispense.unit)} dispensed · {quantityText(a.returned_quantity)} returned · {quantityText(a.remaining_returnable_quantity)} could still come back
          </p>
          <p>
            Held at the clinic: {quantityText(a.held_quantity)} · disposed of: {quantityText(a.disposed_quantity)} · back in stock: {quantityText(a.restocked_quantity)}
          </p>
        </div>
      ))}
      <fieldset disabled={locked || !current} className="space-y-3">
        <label className="block">
          What happened? <select
            aria-label="What happened?"
            className="block w-full rounded border bg-background p-2"
            value={action}
            onChange={(e) => {
              setAction(e.target.value as ReturnIntent["action"]);
              setQuantities({});
              setSourceId("");
              setDiscrepancyId("");
              setPhysicalAck(false);
              setIntakeId("");
              setIntake(null);
              setPreview(null);
              setModified(true);
            }}
          >
            <option value="intake">
              Medicine came back and is held at the clinic
            </option>
            <option value="dispose">Held medicine was disposed of</option>
            <option value="restock">Put held medicine back in stock</option>
            <option value="retract_intake">
              Correct a return that was entered wrong
            </option>
            <option value="retract_disposal">
              Correct a disposal that did not happen
            </option>
            <option value="retract_restock">
              Take wrongly returned medicine out of stock
            </option>
          </select>
        </label>
        {isCorrection && (
          <>
            <label className="block">
              Entry to correct <select
                aria-label="Entry to correct"
                className="block w-full rounded border bg-background p-2"
                value={sourceId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSourceId(id);
                  setPhysicalAck(false);
                  const source = events.find((e) => e.id === id);
                  void chooseIntake(
                    source
                      ? source.action === "intake"
                        ? source.id
                        : source.intake_id!
                      : "",
                  );
                }}
              >
                <option value="">Choose the entry</option>
                {events
                  .filter(
                    (e) =>
                      e.action ===
                      (action === "retract_intake"
                        ? "intake"
                        : action === "retract_disposal"
                          ? "dispose"
                          : "restock"),
                  )
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      Entry {e.sequence} · {e.reason} </option>
                  ))}
              </select>
            </label>
            <p>
              The earlier entry stays visible. You can only correct the amounts shown. This does not give back money or let more be dispensed.
            </p>
            <label className="block">
              Link an open count problem (optional)
              <select
                aria-label="Link an open count problem"
                className="block w-full rounded border bg-background p-2"
                value={discrepancyId}
                onChange={(e) => {
                  setDiscrepancyId(e.target.value);
                  setModified(true);
                }}
              >
                <option value="">No link</option>
                {current?.discrepancies.cases
                  .filter(
                    (c) =>
                      c.status === "open" && c.source.event_id === sourceId,
                  )
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      Report {c.report.sequence} · {c.report.observation}
                    </option>
                  ))}
              </select>
            </label>
            {selectedSource && (
              <p>
                Entry {selectedSource.sequence}: {selectedSource.note}
              </p>
            )}
          </>
        )}
        {action !== "intake" && !isCorrection && (
          <>
            <label className="block">
              Which return? <select
                aria-label="Which return?"
                className="block w-full rounded border bg-background p-2"
                value={intakeId}
                onChange={(e) => void chooseIntake(e.target.value)}
              >
                <option value="">Choose the return</option>
                {events
                  .filter((e) => e.action === "intake")
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      Entry {e.sequence} · {formatDateTime(e.created_at)} · {e.reason}
                    </option>
                  ))}
              </select>
            </label>
            <p>
              Choose a recorded return. If it is not listed, load earlier entries below. Amounts show what is still held.
            </p>
            {intake && (
              <p>
                When it came back: {returnCustody(intake.custody)} · package: {packageCondition(intake.package_condition)} · storage: {storageHistory(intake.storage_history)}
              </p>
            )}
          </>
        )}
        {action === "intake" && (
          <>
            <label className="block">
              Who had it before? <select
                aria-label="Who had it before?"
                className="block w-full rounded border bg-background p-2"
                value={custody ?? "unknown"}
                onChange={(e) => {
                  setCustody(e.target.value as ReturnIntent["custody"]);
                  setModified(true);
                }}
              >
                {Object.entries(returnCustodies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="block">
              Packaging condition
              <select
                aria-label="Packaging condition"
                className="block w-full rounded border bg-background p-2"
                value={condition ?? "unknown"}
                onChange={(e) => {
                  setCondition(
                    e.target.value as ReturnIntent["package_condition"],
                  );
                  setModified(true);
                }}
              >
                {Object.entries(packageConditions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="block">
              Storage history
              <select
                aria-label="Storage history"
                className="block w-full rounded border bg-background p-2"
                value={storage ?? "unknown"}
                onChange={(e) => {
                  setStorage(e.target.value as ReturnIntent["storage_history"]);
                  setModified(true);
                }}
              >
                {Object.entries(storageHistories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </>
        )}
        {rows.map((a) => {
          const available = isCorrection
            ? (() => {
                const remaining =
                  correctionRemaining?.allocations.find(
                    (b) => b.allocation_id === a.allocation_id,
                  )?.quantity ?? "0.000";
                const held =
                  intake?.allocations.find(
                    (b) => b.allocation_id === a.allocation_id,
                  )?.held_quantity ?? "0.000";
                return action === "retract_intake" &&
                  returnMilli(held) < returnMilli(remaining)
                  ? held
                  : remaining;
              })()
            : action === "intake"
              ? a.remaining_returnable_quantity
              : (intake?.allocations.find(
                  (i) => i.allocation_id === a.allocation_id,
                )?.held_quantity ?? "0.000");
          return (
            <label className="block" key={a.allocation_id}>
              Amount from lot {a.lot_number} · up to {quantityText(available, dispense.unit)}
              <Input
                aria-label={`Amount from lot ${a.lot_number}`}
                inputMode="decimal"
                value={quantities[a.allocation_id] ?? ""}
                disabled={returnMilli(available) === 0n}
                onChange={(e) => {
                  setQuantities((old) => ({
                    ...old,
                    [a.allocation_id]: e.target.value,
                  }));
                  setModified(true);
                }}
              />
            </label>
          );
        })}
        <label className="block">
          Reason for this return entry
          <Textarea
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setModified(true);
            }}
          />
        </label>
        <label className="block">
          What happened to the medicine
          <Textarea
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              setModified(true);
            }}
          />
        </label>
        <p>
          Only lots from this dispense can be used. Write what really happened and who had the medicine. This note can be included when records are shared with the client.
        </p>
        <Button onClick={() => void review()}>Review before saving</Button>
      </fieldset>
      {preview && (
        <section
          className="space-y-2 rounded border p-3"
          aria-label="Check before saving"
        >
          <h5>Check before saving: {returnActionLabel(preview.context.intent.action).toLowerCase()}</h5>
          {preview.context.intent.allocations.map((a) => (
            <p key={a.allocation_id}>
              {
                preview.context.allocations.find(
                  (b) => b.allocation_id === a.allocation_id,
                )?.lot_number
              }
              : {quantityText(a.quantity, dispense.unit)}
            </p>
          ))}
          <p>{preview.context.intent.reason}</p>
          <p className="whitespace-pre-wrap">{preview.context.intent.note}</p>
          {preview.context.stock_review && (
            <p>
              {preview.context.stock_review.product.name}, counted by{" "} {preview.context.stock_review.product.unit}. Checked for{" "} {formatDay(preview.context.stock_review.practice_date)}.
            </p>
          )}
          {!preview.allowed && (
            <div role="alert">
              <p>This cannot be saved because:</p>
              <ul>
                {preview.blockers.map((b) => (
                  <li key={b}>
                    {blockerLabels[b] ??
                      "Another check failed: " + b}
                  </li>
                ))}
              </ul>
              <Link to="/hub/settings">Open return-to-stock settings</Link>
            </div>
          )}
          {operation.state.phase === "review" && (
            <>
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={ack}
                  disabled={disabled}
                  onChange={(e) => setAck(e.target.checked)}
                />
                I verified the exact original lots, actual quantities and
                custody or completed disposition. This reason and note are
                suitable for a selected client medical-record release.
              </label>
              {isCorrection && (
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={physicalAck}
                    disabled={disabled}
                    onChange={(e) => setPhysicalAck(e.target.checked)}
                  />
                  {action === "retract_intake"
                    ? "I confirmed this original intake claim is incorrect for the selected quantities."
                    : action === "retract_disposal"
                      ? "I confirmed these quantities were not destroyed and remain physically held."
                      : "I confirmed these quantities have been removed from available stock and remain physically held."}
                </label>
              )}
              {action === "restock" && (
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={restockAck}
                    disabled={disabled}
                    onChange={(e) => setRestockAck(e.target.checked)}
                  />
                  As the reviewing DVM, I explicitly attest this guarded return
                  to available stock under the current reviewed policy.
                </label>
              )}
            </>
          )}
        </section>
      )}
      <fieldset disabled={disabled}>
        <PrescriptionOperationControls
          state={operation.state}
          error={operation.error}
          notice={operation.notice}
          commitLabel="Save return entry"
          reviewConfirmed={
            ack &&
            (!isCorrection || physicalAck) &&
            (action !== "restock" || restockAck) &&
            !policyStale &&
            observed === evidenceRevision
          }
          onCommit={operation.commit}
          onRecover={operation.recoverOriginal}
          onDiscard={() => {
            operation.discard();
            setPreview(null);
            setAck(false);
            setRestockAck(false);
          }}
        />
      </fieldset>
      <h5 className="font-medium">Return history</h5>
      {events.map((e) => (
        <article className="rounded border p-2" key={e.id}>
          <p>
            {returnActionLabel(e.action)} · {e.actor.name} · <BoulderTime at={e.created_at} />
          </p>
          <p>{e.reason}</p>
          <p className="whitespace-pre-wrap">{e.note}</p>
          {e.allocations.map((a) => (
            <p key={a.allocation_id}>
              {current?.allocations.find(
                (b) => b.allocation_id === a.allocation_id,
              )?.lot_number ?? a.lot_id}{" "}
              · {quantityText(a.quantity, dispense.unit)} {a.movement_id ? " · stock count changed" : ""}
            </p>
          ))}
        </article>
      ))}
      {cursor && (
        <Button
          variant="outline"
          disabled={disabled || busy}
          onClick={() => void load(true)}
        >
          Load earlier entries
        </Button>
      )}
      <Button
        variant="outline"
        disabled={disabled || busy || operation.locked || discrepancyDirty}
        onClick={onClose}
      >
        Close returns{dirty ? " and discard changes" : ""}
      </Button>
    </section>
  );
}

interface DiscrepancyProps {
  actor: string;
  evidenceRevision: number;
  target: { authorization_id: string; pet_id: string; dispense_id: string };
  current: ReturnRead;
  events: ReconciliationHistoryEvent[];
  disabled: boolean;
  onDirtyChange: (value: boolean) => void;
  onConfirmed: () => void;
}
function ReturnDiscrepancies({
  actor,
  evidenceRevision,
  target,
  current,
  events,
  disabled,
  onDirtyChange,
  onConfirmed,
}: DiscrepancyProps) {
  const expectedIdentity = useControlledWriterIdentity();
  const api = useMemo(
    () =>
      createNativeReturnDiscrepancyApi(
        supabase,
        actor,
        target,
        expectedIdentity,
      ),
    [actor, target, expectedIdentity],
  );
  const [action, setAction] =
      useState<ReturnDiscrepancyIntent["action"]>("report"),
    [sourceId, setSourceId] = useState(""),
    [caseId, setCaseId] = useState(""),
    [quantities, setQuantities] = useState<Record<string, string>>({}),
    [observation, setObservation] = useState(""),
    [correctionIds, setCorrectionIds] = useState<string[]>([]),
    [modified, setModified] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [preview, setPreview] = useState<ReturnDiscrepancyPreview | null>(null),
    [ack, setAck] = useState(false),
    [confirmedOriginal, setConfirmedOriginal] = useState(false);
  const alive = useRef(true);
  const [reviewedLocal, setReviewedLocal] = useState<{
    revision: number;
    head: ReturnRead["head"];
    discrepancyHead: ReturnRead["head"];
  } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      onDirtyChange(false);
    };
  }, [onDirtyChange]);
  const operation = usePrescriptionOperation({
    actor,
    patientId: target.pet_id,
    execute: api.execute,
    recover: api.recover,
    onConfirmed: () => {
      setModified(false);
      setPreview(null);
      setObservation("");
      setQuantities({});
      setCaseId("");
      setSourceId("");
      setCorrectionIds([]);
      setAck(false);
      setConfirmedOriginal(false);
      onConfirmed();
    },
  });
  const dirty = modified || operation.dirty;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  const selectedCase = current.discrepancies.cases.find((c) => c.id === caseId);
  const source = events.find(
    (e) => e.id === (selectedCase?.source.event_id ?? sourceId),
  );
  const locked = disabled || busy || operation.dirty;
  const fresh =
    !preview ||
    (reviewedLocal?.revision === evidenceRevision &&
      correctionEqual(reviewedLocal.head, current.head) &&
      correctionEqual(
        reviewedLocal.discrepancyHead,
        current.discrepancies.head,
      ));
  async function review() {
    setBusy(true);
    setError("");
    setAck(false);
    setConfirmedOriginal(false);
    try {
      if (!source && !selectedCase)
        throw new Error(
          "Choose the exact source event; load earlier return history if necessary.",
        );
      const allocations = selectedCase
        ? selectedCase.allocations.map((a) => ({
            allocation_id: a.allocation_id,
            quantity: a.quantity,
          }))
        : Object.entries(quantities)
            .filter(([, v]) => v.trim())
            .map(([allocation_id, quantity]) => ({
              allocation_id,
              quantity: quantity.trim(),
            }))
            .sort((a, b) => a.allocation_id.localeCompare(b.allocation_id));
      const intent = discrepancyIntentSchema.parse({
        target,
        action,
        case_id: action === "report" ? null : caseId,
        source: selectedCase?.source ?? {
          event_id: source!.id,
          record_hash: source!.record_hash,
        },
        allocations,
        observation: observation.trim(),
        correction_ids:
          action === "resolve_corrected" ? [...correctionIds].sort() : [],
      });
      const p = await api.preview(intent);
      if (!alive.current) return;
      setPreview(p);
      setReviewedLocal({
        revision: evidenceRevision,
        head: current.head,
        discrepancyHead: current.discrepancies.head,
      });
      if (p.allowed)
        operation.review({
          id: crypto.randomUUID(),
          kind: "record_return_discrepancy",
          payload: {
            intent,
            expected_context_hash: p.context_hash,
            expected_return_head: p.context.return_head,
            expected_discrepancy_head: p.context.discrepancy_head,
            attest_physical_review: true,
            attest_original_quantities_custody_and_stock_accurate:
              action === "resolve_confirmed_original",
          },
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
  return (
    <section
      className="space-y-3 rounded border p-3"
      aria-label="Count problems"
    >
      <h5 className="font-medium">Count problems</h5>
      <p>
        Report it here when the medicine on hand does not match the record. An open report puts its lots on hold. A note does not change any amount or lift the hold.
      </p>
      <p role="status">
        {current.discrepancies.open_case_count} open {current.discrepancies.open_case_count === 1 ? "report" : "reports"} ·{" "} {current.discrepancies.held_lot_ids.length} {current.discrepancies.held_lot_ids.length === 1 ? "lot" : "lots"} on hold
      </p>
      {current.discrepancies.cases.map((c) => (
        <article className="rounded border p-2" key={c.id}>
          <p>
            Report {c.report.sequence} · {plainLabel(discrepancyStates, c.status)}
          </p>
          <p>
            {c.report.actor.name} · <BoulderTime at={c.report.created_at} />
          </p>
          <p className="whitespace-pre-wrap">{c.report.observation}</p>
          {c.allocations.map((a) => (
            <p key={a.allocation_id}>
              {current.allocations.find(
                (b) => b.allocation_id === a.allocation_id,
              )?.lot_number ?? a.lot_id}
              : {a.quantity}
            </p>
          ))}
          {c.decisions.map((d) => (
            <p key={d.id}>
              {plainLabel(discrepancyActions, d.action)} · {d.actor.name}: {d.observation}
            </p>
          ))}
        </article>
      ))}
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={locked} className="space-y-3">
        <label className="block">
          What do you want to do? <select
            aria-label="What do you want to do?"
            className="block w-full rounded border bg-background p-2"
            value={action}
            onChange={(e) => {
              setAction(e.target.value as ReturnDiscrepancyIntent["action"]);
              setCaseId("");
              setSourceId("");
              setCorrectionIds([]);
              setQuantities({});
              setPreview(null);
              setModified(true);
            }}
          >
            <option value="report">Report a count problem</option>
            <option value="note">Add a note</option>
            <option value="resolve_corrected">
              Settle it with corrections already saved
            </option>
            <option value="resolve_confirmed_original">
              Veterinarian confirms the original record is right
            </option>
          </select>
        </label>
        {action === "report" ? (
          <label className="block">
            Which entry looks wrong? <select
              aria-label="Which entry looks wrong?"
              className="block w-full rounded border bg-background p-2"
              value={sourceId}
              onChange={(e) => {
                setSourceId(e.target.value);
                setQuantities({});
                setModified(true);
              }}
            >
              <option value="">Choose the entry</option>
              {events
                .filter((e) => !e.action.startsWith("retract_"))
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    Entry {e.sequence} · {returnActionLabel(e.action)} · {e.reason}
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <label className="block">
            Open report <select
              aria-label="Open report"
              className="block w-full rounded border bg-background p-2"
              value={caseId}
              onChange={(e) => {
                setCaseId(e.target.value);
                setCorrectionIds([]);
                setModified(true);
              }}
            >
              <option value="">Choose an open report</option>
              {current.discrepancies.cases
                .filter((c) => c.status === "open")
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    Report {c.report.sequence} · {c.report.observation}
                  </option>
                ))}
            </select>
          </label>
        )}
        {action === "report" &&
          source?.allocations.map((a) => (
            <label key={a.allocation_id} className="block">
              Amount in question from lot{" "}
              {current.allocations.find(
                (b) => b.allocation_id === a.allocation_id,
              )?.lot_number ?? a.lot_id}{" "}
              · entered as {quantityText(a.quantity)}
              <Input
                aria-label={`Amount in question from lot ${current.allocations.find((b) => b.allocation_id === a.allocation_id)?.lot_number ?? a.lot_id}`}
                inputMode="decimal"
                value={quantities[a.allocation_id] ?? ""}
                onChange={(e) => {
                  setQuantities((old) => ({
                    ...old,
                    [a.allocation_id]: e.target.value,
                  }));
                  setModified(true);
                }}
              />
            </label>
          ))}
        {selectedCase && (
          <p>
            The amounts and entry in this report cannot be changed.
          </p>
        )}
        {action === "resolve_corrected" && (
          <>
            <p>
              Choose the saved corrections linked to this report. Together they must match its amounts exactly. A written note is not enough.
            </p>
            {events
              .filter(
                (e) =>
                  e.version === 2 &&
                  e.discrepancy_id === caseId &&
                  e.action.startsWith("retract_"),
              )
              .map((e) => (
                <label key={e.id} className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={correctionIds.includes(e.id)}
                    onChange={(v) => {
                      setCorrectionIds((old) =>
                        v.target.checked
                          ? [...old, e.id]
                          : old.filter((id) => id !== e.id),
                      );
                      setModified(true);
                    }}
                  />
                  Correction {e.sequence} · {e.reason}
                </label>
              ))}
          </>
        )}
        <p className="text-sm text-muted-foreground">
          Observations become part of the patient record and may be included in
          records shared with the client.
        </p>
        <label className="block">
          What did you find?
          <Textarea
            value={observation}
            onChange={(e) => {
              setObservation(e.target.value);
              setModified(true);
            }}
          />
        </label>
        <p>
          Your name is saved with this. It does not correct amounts, money or how much can be dispensed.
        </p>
        <Button onClick={() => void review()}>
          Review report
        </Button>
      </fieldset>
      {preview && (
        <section
          aria-label="Check report before saving"
          className="space-y-2 rounded border p-3"
        >
          <p>{plainLabel(discrepancyActions, preview.context.intent.action)}</p>
          <p>{preview.context.intent.observation}</p>
          {preview.context.intent.allocations.map((a) => (
            <p key={a.allocation_id}>
              {current.allocations.find(
                (b) => b.allocation_id === a.allocation_id,
              )?.lot_number ?? a.allocation_id} : {quantityText(a.quantity)}
            </p>
          ))}
          {!preview.allowed && (
            <div role="alert">
              {preview.blockers.map((b) => (
                <p key={b}>
                  {blockerLabels[b] ?? `Another check failed: ${b}`}
                </p>
              ))}
            </div>
          )}
          {!fresh && (
            <p role="status">
              Something changed since you reviewed this. Go back and review it again. What you entered is kept.
            </p>
          )}
          {operation.state.phase === "review" && (
            <>
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={ack}
                  disabled={disabled}
                  onChange={(e) => setAck(e.target.checked)}
                />
                I reviewed the exact source, quantities and current physical
                evidence.
              </label>
              {action === "resolve_confirmed_original" && (
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={confirmedOriginal}
                    disabled={disabled}
                    onChange={(e) => setConfirmedOriginal(e.target.checked)}
                  />
                  As the reviewing DVM, I confirm the original quantities,
                  custody and stock records are accurate.
                </label>
              )}
            </>
          )}
        </section>
      )}
      <fieldset disabled={disabled}>
        <PrescriptionOperationControls
          state={operation.state}
          error={operation.error}
          notice={operation.notice}
          commitLabel="Save report"
          reviewConfirmed={
            ack &&
            fresh &&
            (action !== "resolve_confirmed_original" || confirmedOriginal)
          }
          onCommit={operation.commit}
          onRecover={operation.recoverOriginal}
          onDiscard={() => {
            operation.discard();
            setPreview(null);
            setAck(false);
            setConfirmedOriginal(false);
          }}
        />
      </fieldset>
      {modified && !operation.dirty && (
        <Button
          variant="outline"
          disabled={disabled || busy}
          onClick={() => {
            setModified(false);
            setObservation("");
            setQuantities({});
            setCaseId("");
            setSourceId("");
            setPreview(null);
          }}
        >
          Discard changes
        </Button>
      )}
    </section>
  );
}
