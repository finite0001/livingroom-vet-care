import type { QueryClient } from "@tanstack/react-query";

interface MoneyScope {
  /** Omit either id to refresh that kind of record everywhere. */
  invoiceId?: string;
  clientId?: string;
}

/**
 * The one list of screens that show money. Call it after anything that changes an
 * invoice, credit, payment or refund; add a new money screen's key here, not at
 * each save. Mounted drafts are kept: this only marks saved data as out of date.
 *
 * Resolves when the invoice itself is current. Every other screen refreshes in the
 * background, so a slow or failing one never holds up the next payment.
 */
export async function refreshMoney(cache: QueryClient, { invoiceId, clientId }: MoneyScope = {}): Promise<void> {
  const invoice = invoiceId ? [invoiceId] : [];
  const client = clientId ? [clientId] : [];
  for (const queryKey of [
    ["native-dispense-finance", ...invoice],
    ["billing", "drafts", ...client],
    // These keys start with the signed-in person, so they are refreshed as a group.
    ["issued-invoices-for-procedure-patient"],
    ["procedure-visit"],
    ["invoice-email-preview"],
    ["invoice-reminders"],
    ["patient-360"],
    ["household-360"],
    ["timeline-360"],
  ]) void cache.invalidateQueries({ queryKey });
  await Promise.all([
    ["invoice", ...invoice],
    ["invoice-details", ...invoice],
    ["household-invoices", ...client],
    ["procedure-billing"],
    ["procedure-billing-origins"],
  ].map((queryKey) => cache.invalidateQueries({ queryKey })));
}
