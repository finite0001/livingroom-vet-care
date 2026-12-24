import type { Tables } from "@/integrations/supabase/types";

type InvoiceStatus = Pick<Tables<"billing_invoices">, "status" | "issued_at" | "voided_at">;

/** The database closes a discarded draft as void with the same issue and void time. */
export function isDiscardedDraft(invoice: InvoiceStatus): boolean {
  return invoice.status === "void" && Boolean(invoice.voided_at) && invoice.voided_at === invoice.issued_at;
}

export function invoiceStatusLabel(invoice: InvoiceStatus): string {
  return isDiscardedDraft(invoice) ? "discarded draft" : invoice.status;
}
