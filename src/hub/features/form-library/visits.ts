import { z } from "zod";
import { addCareDays, denverCalendarDay } from "../care-reminders/date-tools.ts";

const status = z.enum(["needed", "pending", "approved", "declined", "changed", "revoked", "withdrawn",
  "expired", "wrong_recipient", "superseded", "blocked"]);
const id = z.string().guid();
const item = z.object({
  id, name: z.string().min(1), revision: z.number().int().positive(), status,
}).strict();
const visit = z.object({
  appointment_id: id, pet_id: id, client_id: id, scheduled_at: z.string().datetime({ offset: true }),
  patient_name: z.string().min(1), owner_name: z.string().min(1), procedures: z.array(item).min(1),
}).strict();
const response = z.object({ actor_id: id, visits: z.array(visit) }).strict();

export interface LibraryVisit extends z.infer<typeof visit> {}
export const visitLabels: Record<z.infer<typeof status>, string> = {
  needed: "Signature needed", approved: "Approved", pending: "Awaiting signature", declined: "Declined",
  changed: "Changed · review again", revoked: "Revoked", withdrawn: "Withdrawn", expired: "Expired",
  wrong_recipient: "Wrong recipient", superseded: "Replaced", blocked: "Check visit details",
};

export function throughDay(from: string, days: number) {
  if (!from || from < "1900-01-01" || from > "9999-11-30" || ![1, 7, 31].includes(days)) return null;
  try {
    // Validate even the one-day date. Calculate in calendar days to include both DST transitions.
    const end = addCareDays(from, Math.max(days - 1, 1));
    return days === 1 ? from : end;
  } catch { return null; }
}

export function parseFormVisits(input: unknown, actor: string, from: string, through: string): LibraryVisit[] {
  const data = response.parse(input);
  if (data.actor_id !== actor || new Set(data.visits.map(v => v.appointment_id)).size !== data.visits.length ||
    data.visits.some(row => {
      const day = denverCalendarDay(row.scheduled_at);
      return day < from || day > through || new Set(row.procedures.map(p => p.id)).size !== row.procedures.length;
    })) throw new Error("Refresh the visit list.");
  return data.visits;
}

export function matchingVisits(rows: LibraryVisit[], search: string, filter: string) {
  const needle = search.trim().toLowerCase();
  return rows.filter(row => {
    const contact = [row.patient_name, row.owner_name].some(name => name.toLowerCase().includes(needle));
    return row.procedures.some(p => (contact || p.name.toLowerCase().includes(needle)) &&
      (!filter || (filter === "review" ? !["needed", "pending", "approved"].includes(p.status) : filter === p.status)));
  });
}
