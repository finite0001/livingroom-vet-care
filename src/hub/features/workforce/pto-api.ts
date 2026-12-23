import { z } from "zod";
import { call } from "./leave-api";
import { ptoCommandSchema, ptoSetupSchema } from "./pto-model";

export async function readPtoSetup() {
  return ptoSetupSchema.parse(await call("workforce_pto_setup"));
}
export async function ptoCommand(action: string, data: unknown, id: string) {
  const parsed = ptoCommandSchema.safeParse({ action, data });
  if (!parsed.success)
    throw new Error(parsed.error.issues.map((i) => i.message).join(" "));
  const receipt = z.object({ id: z.string().uuid(), action: z.string() }).parse(
    await call("workforce_pto_command", {
      p_action: parsed.data.action,
      p_id: z.string().uuid().parse(id),
      p_data: parsed.data.data,
    }),
  );
  if (receipt.id !== id || receipt.action !== action)
    throw new Error("The save could not be verified. Refresh and check first.");
}
export async function togglePto(enabled: boolean) {
  return z
    .boolean()
    .parse(await call("workforce_pto_toggle", { p_enabled: enabled }));
}
export async function runPto() {
  return z
    .object({ entries: z.number().int() })
    .parse(await call("workforce_pto_run"));
}
