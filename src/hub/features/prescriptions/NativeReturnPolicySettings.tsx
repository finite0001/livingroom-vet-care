import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatDateTime } from "../patient-360/model";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hub/contexts/auth-context";
import {
  createNativeReturnPolicyApi,
  returnPolicyRequestSchema,
  type ReturnPolicy,
} from "./fulfillment-returns-api";
import { usePrescriptionOperation } from "./usePrescriptionOperation";
import { PrescriptionOperationControls } from "./PrescriptionOperationControls";
interface NativeReturnPolicySettingsProps {
  onDirtyChange: (dirty: boolean) => void;
}
export function NativeReturnPolicySettings({
  onDirtyChange,
}: NativeReturnPolicySettingsProps) {
  const { user, hasRole } = useAuth();
  return user ? (
    <PolicyWorkspace
      key={user.id}
      actor={user.id}
      canConfigure={hasRole("ADMIN") && hasRole("DVM")}
      onDirtyChange={onDirtyChange}
    />
  ) : null;
}
interface PolicyWorkspaceProps {
  actor: string;
  canConfigure: boolean;
  onDirtyChange: (dirty: boolean) => void;
}
function PolicyWorkspace({
  actor,
  canConfigure,
  onDirtyChange,
}: PolicyWorkspaceProps) {
  const referenceId = useId();
  const cache = useQueryClient(),
    api = useMemo(() => createNativeReturnPolicyApi(supabase, actor), [actor]);
  const alive = useRef(true);
  const [policy, setPolicy] = useState<ReturnPolicy | null>(null),
    [enabled, setEnabled] = useState(false),
    [reference, setReference] = useState(""),
    [modified, setModified] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [ack, setAck] = useState(false);
  const operation = usePrescriptionOperation({
    actor,
    patientId: "practice:return-policy",
    execute: api.execute,
    recover: api.recover,
    onConfirmed: (r) => {
      setPolicy(r.result);
      setEnabled(r.result.enabled);
      setReference("");
      setModified(false);
      setAck(false);
      void cache.invalidateQueries({ queryKey: ["native-return-policy"] });
    },
  });
  useEffect(() => {
    onDirtyChange(modified || operation.dirty);
    return () => onDirtyChange(false);
  }, [modified, operation.dirty, onDirtyChange]);
  async function load() {
    setBusy(true);
    setError("");
    try {
      const p = await api.read();
      if (alive.current) {
        setPolicy(p);
        if (!modified) setEnabled(p.enabled);
      }
    } catch (e) {
      if (alive.current)
        setError(
          e instanceof Error ? e.message : "Policy could not be loaded.",
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    }; /* actor-keyed workspace owns read */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);
  function review() {
    setError("");
    setAck(false);
    try {
      if (!policy) throw new Error("Load current policy first.");
      const request = returnPolicyRequestSchema.parse({
        expected_version: policy.version,
        enabled,
        review_reference: reference.trim(),
        attest_review: true,
      });
      operation.review({
        id: crypto.randomUUID(),
        kind: "configure_return_policy",
        payload: request,
      });
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Review reference is required.",
      );
    }
  }
  return (
    <section
      className="space-y-3 rounded border p-4"
      aria-label="Return to stock rules"
    >
      <h2 className="font-semibold">Restocking returned medication</h2>
      <p>
        This stays off until it is reviewed and turned on. It does not allow all
        returned medicine to be reused, and it does not replace Dr. Edler’s
        clinical review. Other stock changes are made in Inventory.
      </p>
      {policy && (
        <p>
          {policy.enabled ? "On, with strict checks" : "Off"} ·
          version {policy.version}
          {policy.review_reference && ` · ${policy.review_reference}`}{" "}
          {policy.actor_name &&
            ` · reviewed by ${policy.actor_name}${policy.reviewed_at ? `, ${formatDateTime(policy.reviewed_at)}` : ""}`}
        </p>
      )}
      {!canConfigure && (
        <p>
          Only a person who is both an administrator and a veterinarian can change this.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <Button
        variant="outline"
        disabled={busy || operation.dirty}
        onClick={() => void load()}
      >
        Refresh
      </Button>
      <fieldset
        disabled={!canConfigure || busy || !policy || operation.dirty}
        className="space-y-3"
      >
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              setEnabled(e.target.checked);
              setModified(true);
            }}
          />
          Allow returned medicine back into stock, with strict checks
        </label>
        <div className="space-y-1">
          <label htmlFor={referenceId} className="block">
            Where is this decision written down?
          </label>
          <Textarea
            id={referenceId}
            value={reference}
            onChange={(e) => {
              setReference(e.target.value);
              setModified(true);
            }}
          />
        </div>
        <p>
          Each time, a veterinarian must confirm it. The medicine must never have
          left the clinic or been picked up, the package must be sealed and
          intact, storage must have been controlled, the product must still be
          active with the same unit, and the lot must not be expired.
        </p>
        <Button onClick={review}>Review before saving</Button>
      </fieldset>
      {operation.state.phase === "review" && (
        <div className="space-y-2">
          <p>
            New rule:{" "}
            {enabled ? "allow returned medicine back into stock, with strict checks" : "do not put returned medicine back in stock"}.
            Written down in: {reference.trim()}
          </p>
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={ack}
              onChange={(e) => setAck(e.target.checked)}
            />
            I reviewed the practice policy, its restrictive native software
            checks and the recorded review reference. This is an explicit
            practice decision.
          </label>
        </div>
      )}
      <PrescriptionOperationControls
        state={operation.state}
        error={operation.error}
        notice={operation.notice}
        commitLabel="Save rules"
        reviewConfirmed={ack && canConfigure}
        onCommit={operation.commit}
        onRecover={operation.recoverOriginal}
        onDiscard={() => {
          operation.discard();
          setAck(false);
        }}
      />
    </section>
  );
}
