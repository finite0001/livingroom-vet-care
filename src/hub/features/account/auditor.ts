import { call } from "@/hub/features/workforce/leave-api";
import { twoStepHelp } from "./two-step";

/**
 * Whether this signed-in, non-staff account holds an accountant grant. The
 * database checks the grant before the code, so "two-step needed" means yes.
 */
export async function auditorStatus(): Promise<"ready" | "needs-code" | "none"> {
  try {
    const answer = await call("auditor_read", { p_resource: "audit_verify", p_params: {} });
    // Only the database's own reply shape counts as a grant.
    return answer && typeof answer === "object" && "data" in answer ? "ready" : "none";
  } catch (cause) {
    return twoStepHelp.needed(cause instanceof Error ? cause.message : "") ? "needs-code" : "none";
  }
}
