// The real `payroll-law` server function answers the accountant's year checks, over a year nobody has reviewed yet.
import { createLawHandler } from "../../supabase/functions/_shared/payroll/server/law.ts";
import { dbError, lawFacts, post, send, world } from "../../tests/payroll-server/helpers.ts";

const facts = (year: number) =>
  lawFacts({ year, signed_off: false, tables_version: null, latest_tables_version: null, can_sign: false, reviews: [], signoffs: [] });

export async function lawReply(body: unknown) {
  const server = createLawHandler(
    world({
      now: new Date("2027-03-01T17:00:00Z"),
      role: "AUDITOR",
      handlers: {
        // The accountant is not a pay manager, so the function falls back to the auditor's read.
        payroll_law_read: () => {
          throw dbError("42501", "Assigned manager access required");
        },
        payroll_law_audit_read: (a) => facts(a.p_year as number),
      },
    }).deps,
  );
  return send(server, post(body));
}
