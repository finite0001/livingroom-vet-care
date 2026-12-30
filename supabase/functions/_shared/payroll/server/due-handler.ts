// payroll-due: the list of taxes to pay and returns to file, and the figures for
// each return. Reads only. It pays nothing and files nothing.

import type { DueFunctionResponse } from "./api-types.ts";
import { dueList } from "./due.ts";
import { filingFigures, yearChecks } from "./filing-figures.ts";
import type { PayrollDependencies } from "./http.ts";
import { createPayrollHandler, onlyKeys, Refusal, requirePayManager } from "./http.ts";

export function createDueHandler(deps: PayrollDependencies) {
  return createPayrollHandler("payroll-due", deps, async ({ body, caller, today }): Promise<DueFunctionResponse> => {
    if (body.kind === "DUE") {
      onlyKeys(body, ["kind"]);
      await requirePayManager(caller);
      return await dueList(caller.gateway, today);
    }
    if (body.kind !== "FILING_FIGURES" && body.kind !== "YEAR_CHECKS") throw new Refusal(400, "BAD_REQUEST", "Choose the due list or a return.");
    onlyKeys(body, body.kind === "YEAR_CHECKS" ? ["kind", "year"] : ["kind", "year", "taskId"]);
    const { year, taskId } = body;
    if (typeof year !== "number" || !Number.isInteger(year) || year < 2000 || year > 2100) throw new Refusal(400, "BAD_YEAR", "Choose a year.");
    if (body.kind === "YEAR_CHECKS") {
      await requirePayManager(caller);
      return await yearChecks(caller, year);
    }
    if (typeof taskId !== "string" || taskId.length > 100) throw new Refusal(400, "BAD_REQUEST", "Choose a return.");
    await requirePayManager(caller);
    return await filingFigures(caller, year, taskId, today);
  });
}
