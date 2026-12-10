/** Offline official CLI framing for the procedures-catalog successor. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frameSource, readRegular } from "./frame-cli.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const migration = "20261209000000_procedures_catalog.sql";
const mode = process.argv.slice(2);
assert(mode.length === 1 && ["--check", "--write-candidate"].includes(mode[0]));
const result = {
  kind: "procedures-catalog-cli215-source-v1", cli_version: "2.118.0",
  prefix_migration_count: 214, migration_count: 215, migration,
  framing: frameSource(readRegular(path.join(root, "supabase/migrations", migration))),
  database_operations: 0,
};
const destination = path.join(root, "scripts/narcotics-log/procedures-catalog-migration215.json");
const bytes = Buffer.from(JSON.stringify(result, null, 2) + "\n");
if (mode[0] === "--write-candidate" && !fs.existsSync(destination)) {
  fs.writeFileSync(destination, bytes, { flag: "wx", mode: 0o600 });
} else {
  assert(readRegular(destination).equals(bytes), "Differing procedures-catalog framing candidate already exists");
}
console.log(JSON.stringify({ database_operations: 0, migration, sha256: result.framing.sha256,
  statement_count: result.framing.statement_count, runtime_acceptance: false }));
