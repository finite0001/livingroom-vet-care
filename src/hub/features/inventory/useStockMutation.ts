import { refreshStock } from "./refresh";
import { snapshotControlledLegacyIntent } from "../controlled-drugs/entry/legacy-intent";
import { useControlledWriterIdentity } from "../controlled-drugs/entry/use-controlled-writer-identity";
import { ControlledStockWriteError } from "../controlled-drugs/entry/gateway";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hub/contexts/auth-context";
import { errorMessage, isDefinitiveRejection } from "./stock-policy";
import { earlierUnconfirmed, earlierWasSaved, forgetId, idAlreadySaved, rememberId, unconfirmedId } from "@/hub/lib/safe-retry";
import {
  mutateInventory,
  type InventoryMutation,
  type InventoryMutationArgs,
} from "./api";
interface PendingRequest {
  actor: string;
  name: InventoryMutation;
  args: InventoryMutationArgs;
  intentBody: string;
}
/** Saving an existing product repeats its own id and is protected by its version instead. */
type NewEntry = Exclude<InventoryMutation, "save_catalog_product">;
const newEntries: NewEntry[] = ["create_inventory_product", "receive_inventory", "adjust_inventory", "record_patient_treatment", "correct_patient_treatment"];
const pendingRequests = new Map<string, PendingRequest>();
export function useStockMutation(scope = "inventory") {
  const { user } = useAuth();
  const expectedIdentity = useControlledWriterIdentity();
  const queryClient = useQueryClient();
  const storageKey = `${user?.id}:${scope}`;
  const operation = useRef<PendingRequest | null>(
    pendingRequests.get(storageKey) ?? null,
  );
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(Boolean(operation.current));
  const [error, setError] = useState(() =>
    user && !operation.current && newEntries.some((name) => unconfirmedId(user.id, scope, name)) ? earlierUnconfirmed : "");
  const [success, setSuccess] = useState("");
  useEffect(() => {
    if (!busy && !uncertain) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy, uncertain]);
  /** The id for a new entry: the same one again if an earlier attempt was never confirmed. */
  function entryId(name: NewEntry): string {
    return (user && unconfirmedId(user.id, scope, name)) ?? crypto.randomUUID();
  }
  async function run(
    name: InventoryMutation,
    args: InventoryMutationArgs,
  ): Promise<boolean> {
    if (lock.current) return false;
    if ((name === "receive_inventory" || name === "adjust_inventory" || name === "record_patient_treatment") &&
      (!expectedIdentity || expectedIdentity.actorId !== user?.id)) {
      setError("Confirm your staff session before recording this entry.");
      return false;
    }
    if (!user || (operation.current && operation.current.actor !== user.id)) {
      setError("Sign in with the staff account that started this request.");
      return false;
    }
    let intentBody: string;
    try {
      intentBody = name === "receive_inventory" || name === "adjust_inventory" || name === "record_patient_treatment"
        ? snapshotControlledLegacyIntent(name, args).requestBody : JSON.stringify(args);
    } catch {
      setError("Review the complete entry before submitting it.");
      return false;
    }
    if (operation.current && (operation.current.name !== name || operation.current.intentBody !== intentBody)) {
      setError("Recover the original request before submitting different values.");
      return false;
    }
    operation.current ??= { actor: user.id, name, args: JSON.parse(intentBody) as InventoryMutationArgs, intentBody };
    pendingRequests.set(storageKey, operation.current);
    const sentId = name === "save_catalog_product" ? null : operation.current.args.p_id;
    const repeated = sentId !== null && unconfirmedId(user.id, scope, name) === sentId;
    if (sentId) rememberId(user.id, scope, name, sentId);
    lock.current = true;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await mutateInventory(operation.current.name, operation.current.args, expectedIdentity);
      operation.current = null;
      pendingRequests.delete(storageKey);
      forgetId(user.id, scope, name);
      setUncertain(false);
      setSuccess("Saved.");
      void refreshStock(queryClient);
      if (name === "correct_patient_treatment")
        void queryClient.invalidateQueries({ queryKey: ["treatment-appointment", user.id] });
      return true;
    } catch (failure) {
      const definitive = failure instanceof ControlledStockWriteError
        ? failure.definitive && (!uncertain || failure.code === "CONTROLLED_ENTRY_CANCELLED")
        : isDefinitiveRejection(failure);
      const alreadySaved = repeated && definitive && idAlreadySaved(failure);
      if (definitive) {
        operation.current = null;
        pendingRequests.delete(storageKey);
        // A refusal of a repeated id says nothing about the first attempt, so keep the id.
        if (!repeated || alreadySaved || (failure instanceof ControlledStockWriteError && failure.code === "CONTROLLED_ENTRY_CANCELLED"))
          forgetId(user.id, scope, name);
      }
      if (alreadySaved) void refreshStock(queryClient);
      setUncertain(!definitive);
      setError(alreadySaved ? earlierWasSaved :
        errorMessage(failure) +
          (!definitive
            ? " Outcome unconfirmed. Retry uses the same operation; do not enter it again elsewhere."
            : ""),
      );
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function retry(): Promise<boolean> {
    if (!operation.current) return false;
    return run(operation.current.name, operation.current.args);
  }
  return {
    run,
    retry,
    entryId,
    busy,
    uncertain,
    error,
    success,
    locked: busy || uncertain,
  };
}
