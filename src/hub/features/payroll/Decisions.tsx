import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { periodLabel, type PayrollOverview } from "./model";
import type { Send } from "./types";

const statusText = { PENDING: "Waiting for approval", APPROVED: "Approved", DENIED: "Denied", WITHDRAWN: "Withdrawn" } as const;

interface DecisionsProps {
  item: { id: string; staff_id: string; created_by: string; status: keyof typeof statusText; version: number; reverses_id?: string | null };
  kind: "adjustment" | "reimbursement";
  /** The period this item is paid in. */
  periodId: string;
  data: PayrollOverview;
  reversed: boolean;
  pending: boolean;
  send: Send;
}
/** Status, approve or deny, and reverse. The server enforces who may approve. */
export function Decisions({ item, kind, periodId, data, reversed, pending, send }: DecisionsProps) {
  const [reversing, setReversing] = useState(false);
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const decide = (decision: string) =>
    void send(kind === "adjustment" ? "decide_adjustment" : "decide_reimbursement", { version: item.version, decision }, item.id);
  const targets = data.periods.filter((p) => !p.submitted && (p.state === "OPEN" || p.id === periodId));
  return (
    <div className="space-y-2">
      <p className="text-sm">
        {statusText[item.status]}
        {item.reverses_id && " · Reversal"}
        {reversed && " · Reversed"}
      </p>
      {item.status === "PENDING" &&
        (item.created_by === data.me ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">Another pay manager must approve this.</p>
            <Button variant="outline" className="min-h-11" disabled={pending} onClick={() => decide("WITHDRAWN")}>
              Withdraw
            </Button>
          </div>
        ) : item.staff_id === data.me ? (
          <p className="text-sm text-muted-foreground">This pays you, so another pay manager must approve it.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" disabled={pending} onClick={() => decide("APPROVED")}>
              Approve
            </Button>
            <Button variant="outline" className="min-h-11" disabled={pending} onClick={() => decide("DENIED")}>
              Deny
            </Button>
          </div>
        ))}
      {item.status === "APPROVED" && !reversed && !reversing && (
        <Button variant="outline" className="min-h-11" disabled={pending} onClick={() => setReversing(true)}>
          Reverse
        </Button>
      )}
      {reversing && !reversed && (
        <form
          className="grid gap-3 rounded-lg border p-3 md:grid-cols-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const period = kind === "adjustment" ? { target_period_id: target } : { period_id: target };
            if (await send(kind, { reverses_id: item.id, reason, ...period }, requestId, "Reversal added. It needs approval.")) {
              setReversing(false);
              setRequestId(crypto.randomUUID());
            }
          }}
        >
          <label className="space-y-1 text-sm">
            <span>Pay period for the reversal</span>
            <select required value={target} onChange={(e) => setTarget(e.target.value)} className="h-11 w-full rounded-md border bg-background px-3">
              <option value="">Choose…</option>
              {targets.map((p) => (
                <option key={p.id} value={p.id}>
                  {periodLabel(p)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span>Reason</span>
            <Input required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className="h-11" />
          </label>
          <div className="flex gap-2">
            <Button type="submit" className="min-h-11" disabled={pending}>
              Add reversal
            </Button>
            <Button type="button" variant="ghost" className="min-h-11" onClick={() => setReversing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
