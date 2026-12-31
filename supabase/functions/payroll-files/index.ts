import { createFilesHandler } from "../_shared/payroll/server/files.ts";
import { payrollRuntime, payrollFundingAccount, payrollKeyring } from "../_shared/payroll/server/runtime.ts";

Deno.serve(createFilesHandler({ ...payrollRuntime("FILES"), keyring: payrollKeyring, fundingAccount: payrollFundingAccount }));
