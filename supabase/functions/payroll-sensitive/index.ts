import { createSensitiveHandler } from "../_shared/payroll/server/sensitive.ts";
import { payrollRuntime, payrollKeyring, payrollWorker } from "../_shared/payroll/server/runtime.ts";

Deno.serve(createSensitiveHandler({ ...payrollRuntime("SENSITIVE"), keyring: payrollKeyring, worker: payrollWorker }));
