import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import {
  addsUp,
  leaveStatementSchema,
  sickCommandSchema,
  sickSetupSchema,
} from "./leave-model";

interface RpcClient {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}
export async function call(name: string, args: Record<string, unknown> = {}) {
  const { data, error } = await (supabase as unknown as RpcClient).rpc(
    name,
    args,
  );
  if (error) throw new Error(error.message);
  return data;
}
/** Omit the employee for your own statement and the year for the current one. */
export async function readLeaveStatement(
  staffId: string | null,
  year: number | null,
) {
  const statement = leaveStatementSchema.parse(
    await call("workforce_leave_statement", {
      p_staff: staffId,
      p_year: year,
    }),
  );
  if (!statement.accounts.every(addsUp))
    throw new Error("These leave totals do not add up. Tell a manager.");
  return statement;
}
export async function readSickSetup() {
  return sickSetupSchema.parse(await call("workforce_sick_setup"));
}
export async function sickCommand(action: string, data: unknown, id: string) {
  const parsed = sickCommandSchema.safeParse({ action, data });
  if (!parsed.success)
    throw new Error(parsed.error.issues.map((i) => i.message).join(" "));
  const receipt = z.object({ id: z.string().uuid(), action: z.string() }).parse(
    await call("workforce_sick_command", {
      p_action: parsed.data.action,
      p_id: z.string().uuid().parse(id),
      p_data: parsed.data.data,
    }),
  );
  if (receipt.id !== id || receipt.action !== action)
    throw new Error("The save could not be verified. Refresh and check first.");
}
export async function toggleSickJob(enabled: boolean) {
  return z
    .boolean()
    .parse(await call("workforce_sick_toggle", { p_enabled: enabled }));
}
export async function runSickJob() {
  return z
    .object({ entries: z.number().int() })
    .parse(await call("workforce_sick_run"));
}
