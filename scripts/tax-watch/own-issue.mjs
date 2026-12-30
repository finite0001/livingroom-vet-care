// For the scheduled workflow: reads the repository's issues with the watcher's
// label and prints the label, the title and the number of its own open issue (or nothing).
//   node scripts/tax-watch/own-issue.mjs issues.json
import { readFileSync } from "node:fs";
import { ISSUE_LABEL, ISSUE_TITLE, ownIssue } from "./core.mjs";

const [issuesPath] = process.argv.slice(2);
const number = issuesPath ? ownIssue(JSON.parse(readFileSync(issuesPath, "utf8")).flat()) : null;
process.stdout.write(`label=${ISSUE_LABEL}\ntitle=${ISSUE_TITLE}\nnumber=${number ?? ""}\n`);
