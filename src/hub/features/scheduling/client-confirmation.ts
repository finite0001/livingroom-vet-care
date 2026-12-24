export interface ClientConfirmation {
  appointment_id: string;
  version: number;
  confirmed: boolean;
  method: string | null;
  recorded_at: string;
  profiles: { full_name: string | null } | null;
}

/** How staff heard it, in the order they are offered. */
export const confirmationMethods = [
  { value: "phone", label: "By phone" },
  { value: "text", label: "By text" },
  { value: "email", label: "By email" },
  { value: "in_person", label: "In person" },
] as const;

/** Latest record per visit. An undone or cleared confirmation stays as its latest record. */
export function currentConfirmations(rows: ClientConfirmation[]) {
  const latest = new Map<string, ClientConfirmation>();
  for (const row of rows) {
    const known = latest.get(row.appointment_id);
    if (!known || row.version > known.version) latest.set(row.appointment_id, row);
  }
  return latest;
}

const when = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

export function describeConfirmation(row: ClientConfirmation) {
  const how = confirmationMethods.find(({ value }) => value === row.method)?.label.toLowerCase() ?? "";
  return `Confirmed ${how}. Recorded by ${row.profiles?.full_name?.trim() || "a staff member"}, ${when.format(new Date(row.recorded_at))}.`;
}
