// payroll-approvals: one item that waits for the signed-in person as the second
// person, with exactly the figures they need to decide it. The database says
// what waits for whom (payroll_waiting_for_me), so this shows nothing else.
// It decides nothing: the approve buttons call the database. Last four digits only.

import type { SetupValues, WaitingItemRequest, WaitingItemResponse } from "./api-types.ts";
import { calculateRun } from "./calculate.ts";
import type { FilesDependencies } from "./files.ts";
import { paymentsPreview } from "./files.ts";
import { createPayrollHandler, onlyKeys, Refusal } from "./http.ts";
import type { PayrollRequest } from "./http.ts";
import { LAW_REGISTER } from "../lawwatch/register.ts";
import { yearsWithAllTables } from "../lawwatch/tables.ts";
import { valueInUse } from "./law-display.ts";
import { row } from "./shape.ts";

const KINDS: readonly WaitingItemRequest["kind"][] = ["RUN", "PAYMENTS", "PAYMENT_SETUP", "AGENCY_SETUP", "SAFETY", "BANK_ACCOUNT", "PAY_SPLIT", "DEDUCTIONS", "LAW_CHALLENGE", "EXPORT"];
const gone = () => new Refusal(409, "NOT_WAITING", "This is not waiting for you any more. Refresh the list.");
const lastFour = (value: unknown) => (typeof value === "string" && value !== "" ? `••••${value.slice(-4)}` : null);
const BANK_NUMBERS = ["immediateDestination", "immediateOrigin", "companyId", "odfiRouting"];

/** The clinic's payment setup, with the bank's and the clinic's numbers cut to their last four. */
function paymentValues(v: SetupValues): SetupValues {
  const originator = v.originator === null || v.originator === undefined ? null : row(v.originator, "payment_setup.originator");
  return {
    limits: v.limits ?? null, bankLeadDays: v.bank_lead_days ?? null, transferService: v.transfer_service ?? null, handoutHoldMinutes: v.handout_hold_minutes ?? null,
    originator: originator && Object.fromEntries(Object.entries(originator).map(([key, value]) => [key, BANK_NUMBERS.includes(key) ? lastFour(value) : value])),
  };
}
/** One agency's setup. The database already cuts its two bank numbers; they are cut here again in case it ever does not. */
function agencyValues(v: SetupValues): SetupValues {
  const ach = v.ach === null || v.ach === undefined ? null : row(v.ach, "payment_setup.ach");
  const cut = (value: unknown) => (value && typeof value === "object" ? { ...value, value: lastFour((value as { value?: unknown }).value) } : value);
  return { method: v.method ?? null, site: v.site ?? null, ach: ach && Object.fromEntries(Object.entries(ach).map(([key, value]) => [key, key === "routingNumber" || key === "accountNumber" ? cut(value) : value])) };
}

export async function waitingItem(deps: Pick<FilesDependencies, "fundingAccount">, request: PayrollRequest, kind: WaitingItemRequest["kind"], id: string): Promise<WaitingItemResponse> {
  const { gateway } = request.caller;
  const item = (await gateway.waitingForMe()).find((w) => w.kind === kind && w.id === id);
  if (!item) throw gone();
  const { version, staffId, name, askedBy, askedAt } = item;
  const base = { id, version, staffId, name, askedBy, askedAt };
  const about = () => {
    if (staffId === null) throw gone();
    return staffId;
  };
  switch (kind) {
    case "RUN": {
      const { contentHash } = await gateway.approvalRead(id);
      return { ...base, kind, contentHash, preview: await calculateRun(request, id, true) };
    }
    case "PAYMENTS":
      return { ...base, kind, preview: await paymentsPreview(deps, request, id) };
    case "PAYMENT_SETUP": {
      const setup = await gateway.paymentSetup();
      if (setup.can_decide !== true || setup.version !== version) throw gone();
      return { ...base, kind, proposed: paymentValues(setup), inUse: setup.in_use ? paymentValues(row(setup.in_use, "payment_setup.in_use")) : null };
    }
    case "AGENCY_SETUP": {
      const { agencies } = await gateway.paymentSetup();
      const found = (Array.isArray(agencies) ? agencies : []).map((a) => row(a, "payment_setup.agencies")).find((a) => a.agency === id);
      if (!found || found.can_decide !== true || found.version !== version) throw gone();
      return { ...base, kind, proposed: agencyValues(found), inUse: found.in_use ? agencyValues(row(found.in_use, "payment_setup.in_use")) : null };
    }
    case "BANK_ACCOUNT": {
      const found = (await gateway.bankAccounts(about())).find((a) => a.accountId === id && a.canConfirm);
      if (!found) throw gone();
      const { last4, accountType, holder, holdUntil } = found;
      return { ...base, kind, account: { last4, accountType, holder, holdUntil } };
    }
    case "PAY_SPLIT": {
      const found = (await gateway.paySplits(about())).find((s) => s.id === id && s.canConfirm);
      if (!found) throw gone();
      return { ...base, kind, holdUntil: found.holdUntil, parts: found.parts };
    }
    case "DEDUCTIONS": {
      const found = (await gateway.deductions(about())).find((d) => d.id === id && d.canDecide);
      if (!found) throw gone();
      return { ...base, kind, effectiveFrom: found.effectiveFrom, reason: found.reason, lines: found.lines };
    }
    case "SAFETY": {
      const { inUse, pending } = await gateway.safety();
      if (!pending || !pending.canDecide || pending.version !== version) throw gone();
      const { bankHoldDays, sensitiveRetentionDays } = pending;
      return { ...base, kind, proposed: { bankHoldDays, sensitiveRetentionDays }, inUse };
    }
    case "LAW_CHALLENGE": {
      // The list does not say which year it is about. Only a year with tables can have been signed and then questioned.
      for (const year of yearsWithAllTables()) {
        const found = (await gateway.lawRead(year, null)).challenges.find((c) => c.id === id && c.canDecide);
        if (!found) continue;
        const entry = LAW_REGISTER.find((e) => e.key === found.key);
        return { ...base, kind, year, key: found.key, valueName: entry?.name ?? found.key, valueInUse: valueInUse(found.key, year), sourceUrl: entry?.sourceUrl ?? null, result: found.result, note: found.note };
      }
      throw gone();
    }
    case "EXPORT": {
      const found = (await gateway.exportRequests()).find((e) => e.id === id && e.canDecide);
      if (!found) throw gone();
      const { fileKind, period, draft, reason, expiresAt } = found;
      return { ...base, kind, fileKind, period, draft, reason, expiresAt };
    }
  }
}

export function createApprovalsHandler(deps: FilesDependencies) {
  return createPayrollHandler("payroll-approvals", deps, async (request): Promise<WaitingItemResponse> => {
    const { body } = request;
    onlyKeys(body, ["kind", "id"]);
    const kind = KINDS.find((k) => k === body.kind);
    if (!kind || typeof body.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(body.id)) throw new Refusal(400, "BAD_REQUEST", "Choose one of the items waiting for you.");
    return await waitingItem(deps, request, kind, body.id);
  });
}
