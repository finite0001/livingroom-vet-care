import { supabase } from "@/integrations/supabase/client";
import { parseCollectionPreview } from "./PaymentCollectionState";

export const collectionDb = supabase;

// Keep the new read scoped here until the hosted types are regenerated.
interface PreviewDatabase {
  rpc(
    name: "preview_payment_collection",
    args: { p_invoice_id: string; p_client_id: string; p_days: number },
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export async function previewPaymentCollection(
  invoice: string,
  client: string,
  days: number,
) {
  const db = supabase as unknown as PreviewDatabase;
  const { data, error } = await db.rpc("preview_payment_collection", {
    p_invoice_id: invoice,
    p_client_id: client,
    p_days: days,
  });
  if (error) throw error;
  return parseCollectionPreview(data, invoice, client, days);
}
