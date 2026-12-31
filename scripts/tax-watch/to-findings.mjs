// Turns a watcher report into the findings the app stores, leaving out what a
// previous report already had.
//   node scripts/tax-watch/to-findings.mjs report.json [previous.json]
import { readFileSync } from "node:fs";
import { toFindings } from "./core.mjs";

const [reportPath, previousPath] = process.argv.slice(2);
if (!reportPath) throw new Error("Give the report file.");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
process.stdout.write(`${JSON.stringify(toFindings(read(reportPath), previousPath ? read(previousPath) : undefined), null, 2)}\n`);
