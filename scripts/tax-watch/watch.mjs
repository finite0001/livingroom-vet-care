// Checks the official sources in the register and prints a JSON report.
//   node --experimental-strip-types scripts/tax-watch/watch.mjs [--year 2028] [--only fed.futa]
// Findings are data: the exit code is 0 whenever the run itself worked.
import { parseArgs } from "node:util";
import { LAW_REGISTER } from "../../supabase/functions/_shared/payroll/lawwatch/register.ts";
import { politeFetcher, runChecks } from "./core.mjs";

const { values } = parseArgs({ options: { year: { type: "string" }, only: { type: "string" } } });
const year = values.year === undefined ? undefined : Number(values.year);
if (year !== undefined && !(Number.isInteger(year) && year > 2000 && year < 2100)) throw new Error("--year must be a year like 2028.");

const report = await runChecks(LAW_REGISTER, {
  get: politeFetcher(fetch),
  today: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver" }).format(new Date()),
  year,
  only: values.only,
});
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
