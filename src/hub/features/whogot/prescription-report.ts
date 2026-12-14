import { z } from "zod";
import { nativePrescriptionInstantMicros as micros } from "../../../../supabase/functions/_shared/native-prescription-renderer.ts";
import { patientHref } from "../patient-360/model.ts";
import { pharmacyProviderSchema, pharmacyStageSchema, providerLabel, stageLabel } from "../pharmacy/model.ts";
import { csvCell } from "./model.ts";

const id = z.string().guid();
const instant = z.string().datetime({ offset: true }).refine(value => !/\.\d{7}/.test(value));
const count = z.number().int().nonnegative();
const mode = z.enum(["practice_stock", "external_pharmacy"]);
const day = z.union([z.literal(""), z.string().date().refine(value => !value.startsWith("0000"))]);
const term = z.string().trim().max(200);
export const reportFilters = z.object({
  medication: term,
  household: term,
  staff: term,
  mode: z.union([z.literal("all"), mode]),
  from: day,
  through: day,
}).strict().refine(f => !f.from || !f.through || f.from <= f.through);
export interface ReportFilters extends z.infer<typeof reportFilters> {}
export const blankReportFilters: ReportFilters = {
  medication: "", household: "", staff: "", mode: "all", from: "", through: "",
};

const record = z.object({
  authorization_id: id,
  pet_id: id,
  client_id: id,
  signed_at: instant,
  pet_name: z.string(),
  client_name: z.string(),
  medication: z.string().min(1),
  strength: z.string(),
  form: z.string(),
  quantity_per_fill: z.string().regex(/^(0|[1-9]\d{0,10})(\.\d{1,3})?$/).regex(/[1-9]/),
  unit: z.string(),
  refills_authorized: count.max(1000),
  fulfillment_mode: mode,
  state: z.enum(["active", "future", "cancelled", "replaced", "inactive", "expired"]),
  signer: z.string(),
  prepared_by: z.string().nullable(),
  dispense_count: count,
  pickup_count: count,
  correction_count: count,
  return_count: count,
  dispensed_by: z.array(z.string()),
  pickup_by: z.array(z.string()),
  corrected_by: z.array(z.string()),
  return_by: z.array(z.string()),
  handoff_by: z.array(z.string()),
  status_by: z.array(z.string()),
  last_dispensed_at: instant.nullable(),
  last_pickup_at: instant.nullable(),
  pharmacy_stage: pharmacyStageSchema.nullable(),
  pharmacy_provider: pharmacyProviderSchema.nullable(),
  pharmacy_by: z.string().nullable(),
}).strict().refine(row => {
  if (!!row.dispense_count !== !!row.last_dispensed_at || !!row.pickup_count !== !!row.last_pickup_at) return false;
  if (!row.pharmacy_stage && (row.pharmacy_by !== null || row.handoff_by.length)) return false;
  if (row.pharmacy_by?.trim() && !row.handoff_by.includes(row.pharmacy_by)) return false;
  if (row.status_by.length && row.state !== "cancelled" && row.state !== "replaced") return false;
  if ((!row.correction_count && row.corrected_by.length) || (!row.return_count && row.return_by.length)) return false;
  if (row.fulfillment_mode === "practice_stock") return !row.pharmacy_stage && !row.pharmacy_provider;
  return !!row.pharmacy_stage === !!row.pharmacy_provider && !row.dispense_count && !row.pickup_count
    && !row.correction_count && !row.return_count && !row.dispensed_by.length && !row.pickup_by.length;
});
export interface ReportRow extends z.infer<typeof record> {}
const pageSchema = z.object({
  version: z.literal(1),
  actor_id: id,
  as_of: instant,
  items: z.array(record).max(100),
  next_after: id.nullable(),
}).strict();
export interface ReportPage extends z.infer<typeof pageSchema> {}

// Preserve database microseconds when two signatures share the same millisecond.
function follows(row: ReportRow, previous: ReportRow): boolean {
  const delta = micros(row.signed_at) - micros(previous.signed_at);
  return delta < 0n || (delta === 0n && row.authorization_id < previous.authorization_id);
}

export function parsePrescriptionReport(value: unknown, actorId: string, asOf: string | null = null,
  after: string | null = null): ReportPage {
  const page = pageSchema.parse(value);
  const seen = new Set<string>();
  if (page.actor_id !== actorId || (asOf !== null && asOf !== page.as_of)
    || (after !== null && (!asOf || !page.items.length))
    || (page.next_after !== null && (page.items.length !== 100 || page.next_after !== page.items[99].authorization_id))) {
    throw new Error("The report changed. Run the search again.");
  }
  const snapshot = micros(page.as_of);
  for (const [index, row] of page.items.entries()) {
    if (row.authorization_id === after || seen.has(row.authorization_id)
      || (index > 0 && !follows(row, page.items[index - 1]))
      || micros(row.signed_at) > snapshot
      || (row.last_dispensed_at && micros(row.last_dispensed_at) > snapshot)
      || (row.last_pickup_at && micros(row.last_pickup_at) > snapshot)) {
      throw new Error("The report rows changed. Run the search again.");
    }
    seen.add(row.authorization_id);
  }
  return page;
}

export function prescriptionHref(row: ReportRow) {
  return patientHref(row.pet_id, "medical", "prescriptions") + "&authorization=" + row.authorization_id;
}

export const orderStates: Record<ReportRow["state"], string> = {
  active: "Active", future: "Starts later", cancelled: "Cancelled", replaced: "Replaced",
  inactive: "Inactive patient", expired: "Expired",
};
export const destinations: Record<ReportRow["fulfillment_mode"], string> = {
  practice_stock: "Practice stock", external_pharmacy: "Outside pharmacy",
};

export function prescriptionReportCsv(rows: ReportRow[], asOf: string, actorId: string) {
  const header = [
    "Patient", "Client", "Medication", "Strength", "Form", "Quantity per fill", "Unit", "Refills authorized",
    "Signed at (ISO)", "Signed by", "Draft created by", "Order status", "Destination",
    "Practice dispenses", "Dispensed by", "Last dispense (ISO)", "Practice pickups", "Pickup recorded by",
    "Last pickup (ISO)", "Corrections", "Return intakes", "Outside destination", "Latest handoff step",
    "Latest handoff recorded by", "All handoff staff", "Corrections recorded by", "Return staff",
    "Cancellation or replacement by", "Outside fill status", "Authorization ID", "Patient ID", "Client ID", "Chart",
    "Report as of (ISO)", "Report staff ID",
  ];
  const lines = rows.map(r => {
    const outside = r.fulfillment_mode === "external_pharmacy";
    return [
      r.pet_name, r.client_name, r.medication, r.strength, r.form, r.quantity_per_fill, r.unit, r.refills_authorized,
      r.signed_at, r.signer, r.prepared_by, orderStates[r.state], destinations[r.fulfillment_mode],
      outside ? null : r.dispense_count, r.dispensed_by.join(", "), r.last_dispensed_at,
      outside ? null : r.pickup_count, r.pickup_by.join(", "), r.last_pickup_at,
      outside ? null : r.correction_count, outside ? null : r.return_count,
      r.pharmacy_provider && providerLabel(r.pharmacy_provider), r.pharmacy_stage && stageLabel(r.pharmacy_stage, r.pharmacy_provider),
      r.pharmacy_by, r.handoff_by.join(", "), r.corrected_by.join(", "), r.return_by.join(", "),
      r.status_by.join(", "), outside ? "Unknown" : null, r.authorization_id, r.pet_id, r.client_id,
      prescriptionHref(r), asOf, actorId,
    ];
  });
  return "\ufeff" + [header, ...lines].map(values => values.map(csvCell).join(",")).join("\r\n");
}

// Re-read even the first page so permission changes and drift in already
// reviewed rows stop the download. Never deliver a partial report.
export async function collectReportRows(
  reviewed: ReportPage[],
  readPage: (asOf: string, after: string | null) => Promise<ReportPage>,
  current: () => boolean,
): Promise<ReportRow[]> {
  const first = reviewed[0];
  if (!first?.items.length) throw new Error("Run a search before exporting.");
  const rows: ReportRow[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  let index = 0;
  do {
    if (!current()) throw new Error("Export cancelled.");
    const page = await readPage(first.as_of, after);
    if (!current()) throw new Error("Export cancelled.");
    if (first.as_of !== page.as_of || first.actor_id !== page.actor_id
      || (reviewed[index] && JSON.stringify(page) !== JSON.stringify(reviewed[index]))) {
      throw new Error("The report changed. Run the search again.");
    }
    for (const row of page.items) {
      if (seen.has(row.authorization_id) || (rows.length && !follows(row, rows[rows.length - 1]))) {
        throw new Error("Unexpected row order. Run the search again.");
      }
      seen.add(row.authorization_id);
      rows.push(row);
    }
    after = page.next_after;
    index++;
  } while (after);
  return rows;
}
