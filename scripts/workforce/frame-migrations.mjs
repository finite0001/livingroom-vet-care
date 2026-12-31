/**
 * Independently frame each workforce and payroll successor with the pinned CLI parser.
 * Append one line per migration, in timestamp order. The position sets its number.
 * docs/payroll-rollout.md lists the other places each new migration must be named.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frameSource, readRegular } from "../narcotics-log/frame-cli.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const first = 229;
const sources = [
  "20261223100000_workforce_time_and_leave.sql",
  "20261223100100_workforce_people.sql",
  "20261224100000_scheduling_safety.sql",
  "20261224150000_recorded_payments.sql",
  "20261224160000_clinic_settings.sql",
  "20261224165000_clinic_day_fixes.sql",
  "20261224166000_security_fixes.sql",
  "20261224167000_message_recovery.sql",
  "20261224168000_records_release_signoff.sql",
  "20261224169000_role_limits.sql",
  "20261226230000_record_care_and_alerts.sql",
  "20261227180000_payroll_time_rules.sql",
  "20261227180100_payroll_sick_leave.sql",
  "20261227180200_pto_accrual.sql",
  "20261227180300_payroll_handoff.sql",
  "20261227180400_payroll_codes.sql",
  "20261227180500_employer_tax_settings.sql",
  "20261227180600_employee_tax_profiles.sql",
  "20261227180700_sensitive_store.sql",
  "20261227180800_approval_lock.sql",
  "20261227180900_paystubs_liabilities.sql",
  "20261227181000_deposits_filings.sql",
  "20261227181100_audit_chain.sql",
  "20261227181200_auditor_access.sql",
  "20261227181300_special_runs.sql",
  "20261227181400_payment_records.sql",
  "20261227181500_people_setup.sql",
  "20261227181600_payment_setup.sql",
  "20261227181700_filing_accounting.sql",
  "20261227181800_tax_year_readiness.sql",
  "20261227181900_older_reads_two_step.sql",
];
const args = process.argv.slice(2);
assert(args.length === 1 && ["--check", "--write-candidate"].includes(args[0]));
const inventory = fs.readdirSync(path.join(root, "supabase/migrations"))
  .filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
assert.deepEqual(inventory.slice(first - 1), sources, "Every migration after 228 must be listed here in order");
for (const [index, migration] of sources.entries()) {
  const count = first + index;
  const label = migration.slice(15, -4).replaceAll("_", "-");
  const framing = frameSource(readRegular(path.join(root, "supabase/migrations", migration)));
  const result = {
    kind: `${label}-cli${count}-source-v1`, cli_version: "2.118.0",
    prefix_migration_count: count - 1, migration_count: count, migration, framing, database_operations: 0,
  };
  const destination = path.join(root, "scripts/narcotics-log", `${label}-migration${count}.json`);
  const bytes = Buffer.from(JSON.stringify(result, null, 2) + "\n");
  if (args[0] === "--write-candidate" && !fs.existsSync(destination)) {
    fs.writeFileSync(destination, bytes, { flag: "wx", mode: 0o600 });
  } else {
    assert(readRegular(destination).equals(bytes), "Unexpected workforce successor framing for " + migration);
  }
  console.log(JSON.stringify({ database_operations: 0, migration, sha256: framing.sha256,
    statement_count: framing.statement_count, runtime_acceptance: false }));
}
