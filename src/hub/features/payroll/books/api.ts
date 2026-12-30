import { z } from "zod";
import { call, invoke } from "../due/api";
import { entrySchema, type Entry } from "./model";

export const readEntry = async (source: { runId: string } | { depositId: string }) => entrySchema.parse(await invoke("payroll-accounting", source));

const postedSchema = z.array(z.object({ posted_at: z.string(), posted_by: z.string().nullable(), version: z.number().int() }));
type Source = { runId: string } | { depositId: string };
/** When this entry was marked as posted, and by whom. Newest first. */
export const readPosted = async (source: Source) =>
  postedSchema.parse(await call("payroll_accounting_postings_read", "runId" in source ? { p_run: source.runId } : { p_deposit: source.depositId }));
export async function markPosted(id: string, source: Source, entry: Entry) {
  // The server's fingerprint of the entry, so the books can be checked against it later.
  const saved = z.object({ id: z.string() }).parse(
    await call("payroll_accounting_posted", {
      p_id: id,
      p_run: "runId" in source ? source.runId : null,
      p_deposit: "depositId" in source ? source.depositId : null,
      p_version: entry.version,
      p_mapping_version: entry.mappingVersion,
      p_entry_sha256: entry.entrySha256,
    }),
  );
  if (saved.id !== id) throw new Error("The save could not be checked. Refresh before trying again.");
}
const paymentsSchema = z.object({
  files: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      sha256: z.string(),
      replaced: z.boolean(),
      status: z.string().optional(),
      items: z.array(z.object({ purpose: z.string(), payee_kind: z.string(), amount_cents: z.number().int(), returned: z.unknown() })),
    }),
  ),
});
export const readPayments = async (runId: string) => paymentsSchema.parse(await call("payroll_payments_read", { p_run: runId })).files;
