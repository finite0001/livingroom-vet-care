import { createAccountingHandler } from "../_shared/payroll/server/accounting.ts";
import { payrollRuntime } from "../_shared/payroll/server/runtime.ts";

Deno.serve(createAccountingHandler({ ...payrollRuntime("ACCOUNTING"), qboPoster: null, qboPostingEnabled: Deno.env.get("PAYROLL_QBO_POSTING_ENABLED") === "true" }));
