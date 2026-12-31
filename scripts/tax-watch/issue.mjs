// For the scheduled workflow: writes the issue body (only when there is one)
// and prints the state name and whether to open or update the issue.
//   node scripts/tax-watch/issue.mjs report.json body.md
// PREVIOUS_STATE is the last run's state name; leave it unset if unknown.
import { readFileSync, writeFileSync } from "node:fs";
import { issueBody, stateName } from "./core.mjs";

const [reportPath, bodyPath] = process.argv.slice(2);
const report = JSON.parse(readFileSync(reportPath, "utf8"));
const body = issueBody(report, process.env.PREVIOUS_STATE ?? null);
if (body !== null) writeFileSync(bodyPath, `${body}\n`);
process.stdout.write(`state=${stateName(report)}\nraise=${body !== null}\n`);
