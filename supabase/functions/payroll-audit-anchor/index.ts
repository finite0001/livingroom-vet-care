import { createAuditAnchorHandler } from "../_shared/payroll/server/audit-anchor.ts";
import { payrollAnchorMail, payrollRuntime, payrollWorker } from "../_shared/payroll/server/runtime.ts";

Deno.serve(createAuditAnchorHandler({ ...payrollRuntime("AUDIT_ANCHOR"), worker: payrollWorker, mail: payrollAnchorMail() }));
