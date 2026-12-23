import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import {
  breakCommandSchema,
  rulesCommandSchema,
  shiftBreaksSchema,
  timeRulesSchema,
  workedHoursSchema,
} from "./time-rules-model";
interface RpcClient {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}
async function call(name: string, args: Record<string, unknown> = {}) {
  const { data, error } = await (supabase as unknown as RpcClient).rpc(
    name,
    args,
  );
  if (error) throw new Error(error.message);
  return data;
}
async function command(
  name: string,
  action: string,
  data: unknown,
  id: string,
) {
  const receipt = z
    .object({ id: z.string().uuid(), action: z.string() })
    .parse(
      await call(name, {
        p_action: action,
        p_id: z.string().uuid().parse(id),
        p_data: data,
      }),
    );
  if (receipt.id !== id || receipt.action !== action)
    throw new Error(
      "The action could not be verified. Refresh before retrying.",
    );
}
const problem = (error: z.ZodError) =>
  new Error(error.issues.map((i) => i.message).join("; "));
export async function readShiftBreaks() {
  return shiftBreaksSchema.parse(await call("workforce_break_read"));
}
export async function readWorkedHours(from: string, until: string) {
  return workedHoursSchema.parse(
    await call("workforce_hours_read", {
      p_from: z.iso.date().parse(from),
      p_until: z.iso.date().parse(until),
    }),
  );
}
export async function readTimeRules() {
  return timeRulesSchema.parse(await call("workforce_time_rules_read"));
}
export async function breakCommand(action: string, data: unknown, id: string) {
  const parsed = breakCommandSchema.safeParse({ action, data });
  if (!parsed.success) throw problem(parsed.error);
  return command("workforce_break_command", action, parsed.data.data, id);
}
export async function timeRulesCommand(
  action: string,
  data: unknown,
  id: string,
) {
  const parsed = rulesCommandSchema.safeParse({ action, data });
  if (!parsed.success) throw problem(parsed.error);
  return command("workforce_time_rules_command", action, parsed.data.data, id);
}
