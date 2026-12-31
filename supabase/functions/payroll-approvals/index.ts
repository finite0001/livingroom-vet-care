import { createApprovalsHandler } from "../_shared/payroll/server/approvals.ts";
import { payrollFundingAccount, payrollKeyring, payrollRuntime } from "../_shared/payroll/server/runtime.ts";

Deno.serve(createApprovalsHandler({ ...payrollRuntime("APPROVALS"), keyring: payrollKeyring, fundingAccount: payrollFundingAccount }));
