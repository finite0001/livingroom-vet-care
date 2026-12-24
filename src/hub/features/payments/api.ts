import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import type { InPersonIntent } from "./in-person";

type Functions = Database["public"]["Functions"];
export const paymentDb = supabase;

export async function sendInPersonIntent(intent: InPersonIntent): Promise<{ code: string; message: string } | null> {
  const { error } = intent.action === "record_invoice_payment"
    ? await paymentDb.rpc(intent.action, intent.args as Functions["record_invoice_payment"]["Args"])
    : intent.action === "record_invoice_in_person_refund"
      ? await paymentDb.rpc(intent.action, intent.args as Functions["record_invoice_in_person_refund"]["Args"])
      : await paymentDb.rpc(intent.action, intent.args as Functions["undo_invoice_in_person_entry"]["Args"]);
  return error;
}
