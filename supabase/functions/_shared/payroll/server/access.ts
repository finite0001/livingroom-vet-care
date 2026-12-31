// Who may work with one run. A pay manager may always. Anyone else only as the
// second person for this run: the database says whether they may approve it,
// or did. That lets them see the figures they approve and have the paystubs
// stored once they have approved, and nothing else.

import type { PayrollCaller } from "./http.ts";
import { Refusal } from "./http.ts";
import { DbRefusal } from "./db.ts";

export interface RunAccess {
  payManager: boolean;
  /** This person approved the run, and the approval stands. */
  approvedByMe: boolean;
}

const no = () => new Refusal(403, "NOT_ALLOWED", "Only a pay manager, or the person who has to approve this run, can do this.");

export async function runAccess(caller: PayrollCaller, runId: string): Promise<RunAccess> {
  const access = await caller.gateway.access();
  if (access.staffId !== caller.actorId) throw no();
  if (access.payManager) return { payManager: true, approvedByMe: false };
  let approval;
  try {
    approval = await caller.gateway.approvalRead(runId);
  } catch (error) {
    if (error instanceof DbRefusal && error.code === "NOT_ALLOWED") throw no();
    throw error;
  }
  const approvedByMe = approval.approvedBy === caller.actorId;
  if (approval.runId !== runId || !(approval.canApprove || approvedByMe)) throw no();
  return { payManager: false, approvedByMe };
}
