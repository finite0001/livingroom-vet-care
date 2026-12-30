import { z } from "zod";
import { call } from "../../workforce/leave-api";
import { stubRowsSchema } from "./model";

/** Staff get their own paystubs; pay managers may read everyone's (staff null). */
export async function readStubs(year: number, staffId: string | null) {
  return stubRowsSchema.parse(await call("payroll_stubs_read", { p_year: year, p_staff: staffId }));
}

const personSchema = z.object({
  staff_id: z.string().uuid(),
  name: z.string().nullable(),
  first_name: z.string().nullable(),
  middle_name: z.string().nullable(),
  last_name: z.string().nullable(),
  suffix: z.string().nullable(),
});
/** Legal names by staff id, for the statement. Falls back to the account name. */
export async function readStaffNames(staffId: string | null): Promise<Record<string, string>> {
  const rows = z.array(personSchema).parse(await call("payroll_staff_info_read", { p_staff: staffId }));
  return Object.fromEntries(
    rows.map((r) => [r.staff_id, [r.first_name, r.middle_name, r.last_name, r.suffix].filter(Boolean).join(" ") || r.name || "Staff"]),
  );
}
