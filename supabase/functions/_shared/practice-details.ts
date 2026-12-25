import type { InvoicePractice } from "./invoice-document.ts";

/**
 * What documents print about the clinic before Clinic settings exists in the database.
 * Edge functions cannot import src/config/practice.ts; a test keeps the two equal.
 * The website address is not a setting, so it always comes from here.
 */
export const practiceDetails = {
  name: "The Living Room Vet",
  address: "2619 Spruce Street, Boulder, CO",
  domain: "thelivingroom.vet",
} as const;

interface ClinicDetailsDatabase {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
}

/**
 * The clinic's saved details on the day an invoice was issued, or now for a draft.
 * Any failed read stops the document: a wrong name must never be printed as fact.
 * The one exception is a database without Clinic settings yet (PGRST202, no such function).
 */
export async function practiceDetailsAt(db: ClinicDetailsDatabase, issuedAt: string | null): Promise<InvoicePractice> {
  const { data, error } = await db.rpc("clinic_details_at", { p_at: issuedAt });
  if ((error as { code?: string } | null)?.code === "PGRST202") return practiceDetails;
  if (error) throw error;
  const saved = data as { name?: unknown; address?: Record<string, unknown> } | null;
  const address = [saved?.address?.street, saved?.address?.city, saved?.address?.state];
  if (![saved?.name, ...address].every((value) => typeof value === "string" && value.trim())) {
    throw new Error("Clinic details are unavailable");
  }
  return { name: saved!.name as string, address: address.join(", "), domain: practiceDetails.domain };
}
