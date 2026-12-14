/** Independently frame each exact successor with the existing pinned CLI parser. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frameSource, readRegular } from "./frame-cli.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const sources = [
  [219, "20261212200503_procedure_services_and_reminders.sql"],
  [220, "20261212200506_procedure_billing.sql"],
  [221, "20261212200510_procedure_authorizations.sql"],
  [222, "20261212200514_procedure_communications.sql"],
  [223, "20261212201937_procedure_visit_review.sql"],
  [224, "20261212223200_payment_collection_preview.sql"],
  [225, "20261213034735_procedure_form_library.sql"],
  [226, "20261213150000_external_pharmacy_routing.sql"],
  [227, "20261213160000_prescription_report.sql"],
  [228, "20261213170000_prescription_seals.sql"],
];
const args = process.argv.slice(2);
assert(args.length === 1 && ["--check", "--write-candidate"].includes(args[0]));
for (const [count, migration] of sources) {
  const label = migration.slice(15, -4).replaceAll("_", "-");
  const framing = frameSource(readRegular(path.join(root, "supabase/migrations", migration)));
  const result = {
    kind: `${label}-cli${count}-source-v1`, cli_version: "2.118.0",
    prefix_migration_count: count - 1, migration_count: count, migration, framing, database_operations: 0,
  };
  const destination = path.join(here, `${label}-migration${count}.json`);
  const bytes = Buffer.from(JSON.stringify(result, null, 2) + "\n");
  if (args[0] === "--write-candidate" && !fs.existsSync(destination)) {
    fs.writeFileSync(destination, bytes, { flag: "wx", mode: 0o600 });
  } else {
    assert(readRegular(destination).equals(bytes), "Unexpected procedure successor framing for " + migration);
  }
  console.log(JSON.stringify({ database_operations: 0, migration, sha256: framing.sha256,
    statement_count: framing.statement_count, runtime_acceptance: false }));
}
