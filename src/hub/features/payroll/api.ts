import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { commandSchemas, overviewSchema, periodDetailSchema, providerCodesSchema, type PayrollAction, type ProviderCodes } from "./model";

interface RpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}
async function call(name: string, args: Record<string, unknown>) {
  const { data, error } = await (supabase as unknown as RpcClient).rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}
export async function readPayroll() {
  return overviewSchema.parse(await call("payroll_read", {}));
}
export async function readPayrollPeriod(id: string) {
  return periodDetailSchema.parse(await call("payroll_period", { p_id: z.string().uuid().parse(id) }));
}
export async function readProviderCodes() {
  return providerCodesSchema.parse(await call("payroll_codes_read", {}));
}
export async function saveProviderCodes(provider: string, codes: ProviderCodes, version: number) {
  return providerCodesSchema.parse(await call("payroll_codes_save", { p_provider: provider, p_codes: codes, p_version: version }));
}
export async function payrollCommand(action: PayrollAction, data: unknown, id: string) {
  const input = commandSchemas[action].safeParse(data);
  if (!input.success) throw new Error(input.error.issues.map((i) => i.message).join("; "));
  const receipt = z
    .object({ id: z.string(), action: z.string() })
    .parse(await call("payroll_command", { p_action: action, p_id: z.string().uuid().parse(id), p_data: input.data }));
  if (receipt.id !== id || receipt.action !== action) throw new Error("The change could not be confirmed. Refresh before retrying.");
}
