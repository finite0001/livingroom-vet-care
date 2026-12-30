import { createDueHandler } from "../_shared/payroll/server/due-handler.ts";
import { payrollRuntime } from "../_shared/payroll/server/runtime.ts";

Deno.serve(createDueHandler(payrollRuntime("DUE")));
