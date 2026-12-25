import { useEffect, useRef, useState } from "react";
import { commitPrescriptionOperation, discardPrescriptionReview, emptyPrescriptionOperation, prescriptionOperationConfirmed, prescriptionOperationFailed, prescriptionOperationLocked, prescriptionRecoveryAbsent, prescriptionRecoveryFailed, recoverPrescriptionOperation, reviewPrescriptionOperation } from "./prescription-state";
import { earlierWasSaved, forgetId, idAlreadySaved, rememberId, unconfirmedId } from "@/hub/lib/safe-retry";
import type { PrescriptionOperation, PrescriptionOperationState } from "./prescription-state";
interface Options<Receipt> {
  actor: string;
  patientId: string;
  execute: (operation: Readonly<PrescriptionOperation>) => Promise<Receipt>;
  recover: (operation: Readonly<PrescriptionOperation>) => Promise<Receipt | null>;
  onConfirmed: (receipt: Receipt) => void;
}
/** execute/recover must validate exact server receipt identity before returning. */
export function usePrescriptionOperation<Receipt>({ actor, patientId, execute, recover, onConfirmed }: Options<Receipt>) {
  const [state, setState] = useState(() => emptyPrescriptionOperation(actor, patientId));
  const current = useRef(state), lock = useRef<number | null>(null), alive = useRef(true);
  const [stateGeneration, setStateGeneration] = useState(0);
  const scope = `prescription:${patientId}`;
  const identity = `${actor}:${patientId}`, activeIdentity = useRef(identity);
  const identityGeneration = useRef(0);
  if (activeIdentity.current !== identity) { activeIdentity.current = identity; identityGeneration.current += 1; }
  const generation = identityGeneration.current;
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  function update(next: PrescriptionOperationState) { current.current = next; setState(next); setStateGeneration(generation); }
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { current.current = emptyPrescriptionOperation(actor, patientId); setState(current.current); setStateGeneration(generation); setError(""); setNotice(""); }, [actor, patientId, generation]);
  const valid = () => alive.current && activeIdentity.current === identity && identityGeneration.current === generation;
  function confirmedView(receipt: Receipt) {
    try { onConfirmed(receipt); }
    catch { setError("The operation is saved, but this view could not refresh. Reopen its saved history; do not submit a new operation."); }
  }
  function review(operation: PrescriptionOperation) {
    if (!valid() || lock.current === generation || current.current.actor !== actor || current.current.patientId !== patientId) return;
    // An earlier attempt that was never confirmed keeps its id, so it cannot be recorded twice.
    const earlier = unconfirmedId(actor, scope, operation.kind);
    update(reviewPrescriptionOperation(current.current, earlier ? { ...operation, id: earlier } : operation)); setError("");
    setNotice(earlier ? "An earlier attempt was not confirmed. Check the saved history before you continue." : "");
  }
  function discard() {
    if (!valid() || lock.current === generation || current.current.actor !== actor || current.current.patientId !== patientId) return;
    const next = discardPrescriptionReview(current.current);
    if (next === current.current) return;
    update(next); setError(""); setNotice("");
  }
  async function commit() {
    if (!valid() || lock.current === generation || current.current.actor !== actor || current.current.patientId !== patientId) return;
    const pending = commitPrescriptionOperation(current.current);
    if (pending.phase !== "committing" || !pending.operation) return;
    const reply = { actor, patientId, operationId: pending.operation.id };
    const { id, kind } = pending.operation;
    const repeated = unconfirmedId(actor, scope, kind) === id;
    rememberId(actor, scope, kind, id);
    lock.current = generation; update(pending); setError(""); setNotice("");
    try {
      const receipt = await execute(pending.operation);
      forgetId(actor, scope, kind);
      if (!valid()) return;
      update(prescriptionOperationConfirmed(pending, reply));
      setNotice("The saved operation was confirmed."); confirmedView(receipt);
    } catch (failure) {
      if (!valid()) return;
      const next = prescriptionOperationFailed(pending, reply, failure); update(next);
      const alreadySaved = repeated && next.phase === "editing" && idAlreadySaved(failure);
      // A refusal of a repeated id says nothing about the first attempt, so keep the id.
      if (next.phase === "editing" && (!repeated || alreadySaved)) forgetId(actor, scope, kind);
      setError(alreadySaved ? earlierWasSaved : next.phase === "editing" ? "The server rejected this operation. Refresh its current evidence and review again; your draft is retained." : "The operation result is uncertain. Recover the original request before retrying. Its reviewed values are locked.");
    } finally { if (lock.current === generation) lock.current = null; }
  }
  async function recoverOriginal() {
    if (!valid() || lock.current === generation || current.current.actor !== actor || current.current.patientId !== patientId) return;
    const pending = recoverPrescriptionOperation(current.current);
    if (pending.phase !== "recovering" || !pending.operation) return;
    const reply = { actor, patientId, operationId: pending.operation.id };
    lock.current = generation; update(pending); setError(""); setNotice("");
    try {
      const receipt = await recover(pending.operation);
      if (!valid()) return;
      if (receipt === null) {
        update(prescriptionRecoveryAbsent(pending, reply));
        setNotice("No saved receipt was found yet. Check again or retry this identical request. The original transaction may still be running.");
      } else {
        forgetId(actor, scope, pending.operation.kind);
        update(prescriptionOperationConfirmed(pending, reply));
        setNotice("The original saved operation was recovered."); confirmedView(receipt);
      }
    } catch {
      if (valid()) { update(prescriptionRecoveryFailed(pending, reply)); setError("Recovery could not be confirmed. Keep the original request and check again."); }
    } finally { if (lock.current === generation) lock.current = null; }
  }
  const sameContext = stateGeneration === generation && state.actor === actor && state.patientId === patientId;
  const visibleState = sameContext ? state : emptyPrescriptionOperation(actor, patientId);
  return { state: visibleState, error: sameContext ? error : "", notice: sameContext ? notice : "", review, discard, commit, recoverOriginal, locked: prescriptionOperationLocked(visibleState), dirty: visibleState.phase === "review" || prescriptionOperationLocked(visibleState) };
}
