import { createLawHandler } from "../_shared/payroll/server/law.ts";
import { payrollRuntime, payrollWorker } from "../_shared/payroll/server/runtime.ts";

Deno.serve(createLawHandler({ ...payrollRuntime("LAW"), worker: payrollWorker }));
