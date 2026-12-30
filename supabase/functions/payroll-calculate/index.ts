import { createCalculateHandler } from "../_shared/payroll/server/calculate.ts";
import { payrollRuntime } from "../_shared/payroll/server/runtime.ts";

Deno.serve(createCalculateHandler(payrollRuntime("CALCULATE")));
