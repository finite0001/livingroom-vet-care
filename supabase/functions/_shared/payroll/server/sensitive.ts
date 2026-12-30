// payroll-sensitive: a person (or a pay manager for them) enters a Social
// Security number, a contractor's EIN or a bank account. It is checked, encrypted and stored.
// The answer is the last four digits. Nothing here can read a number back.
//
// The clinic's own scheduled job may call it with ROTATE, to move stored values
// to a new key. See rotation.ts.

import type { SensitiveResponse } from "./api-types.ts";
import type { SensitiveField } from "./crypto.ts";
import { bankFingerprint, cleanAccount, cleanEin, cleanRouting, cleanSsn, einFingerprint, encrypt, ssnFingerprint } from "./crypto.ts";
import type { WorkerDependencies } from "./audit-anchor.ts";
import type { KeyedDependencies } from "./http.ts";
import { createPayrollHandler, onlyKeys, Refusal, requireId, requirePayManager } from "./http.ts";
import { stableId } from "./ids.ts";
import { rotate } from "./rotation.ts";

export type SensitiveDependencies = KeyedDependencies & Pick<WorkerDependencies, "worker">;

export function createSensitiveHandler(deps: SensitiveDependencies) {
  return createPayrollHandler("payroll-sensitive", deps, async ({ body, caller }): Promise<SensitiveResponse> => {
    const requestId = requireId(body, "requestId");
    const staffId = requireId(body, "staffId");
    // The database checks this again. A person may enter their own number; anyone else's needs a pay manager.
    if (staffId !== caller.actorId) await requirePayManager(caller);
    const ring = deps.keyring();

    // The id includes a keyed hash of what was entered: a retry is the same row, a corrected number is a new one.
    // The id is part of what is encrypted, so a stored value cannot be moved to another row.
    const seal = async (field: SensitiveField, rowId: string, value: string) => ({ ...await encrypt(ring, { ownerId: staffId, field, rowId }, value), last4: value.slice(-4) });

    if (body.kind === "SSN") {
      onlyKeys(body, ["requestId", "staffId", "kind", "ssn"]);
      const ssn = cleanSsn(body.ssn);
      const id = stableId("sensitive", requestId, "SSN", await ssnFingerprint(ring, ssn));
      await caller.gateway.writeTaxNumber({ ...await seal("SSN", id, ssn), field: "SSN", id, actorId: caller.actorId, staffId });
      return { staffId, kind: "SSN", last4: ssn.slice(-4) };
    }
    if (body.kind === "EIN") {
      // The database refuses this for staff: only a contractor can give one.
      onlyKeys(body, ["requestId", "staffId", "kind", "ein"]);
      const ein = cleanEin(body.ein);
      const id = stableId("sensitive", requestId, "EIN", await einFingerprint(ring, ein));
      await caller.gateway.writeTaxNumber({ ...await seal("EIN", id, ein), field: "EIN", id, actorId: caller.actorId, staffId });
      return { staffId, kind: "EIN", last4: ein.slice(-4) };
    }
    if (body.kind === "BANK") {
      onlyKeys(body, ["requestId", "staffId", "kind", "routingNumber", "accountNumber", "accountNumberAgain", "accountType", "holder"]);
      const routing = cleanRouting(body.routingNumber);
      const account = cleanAccount(body.accountNumber);
      if (typeof body.accountNumberAgain !== "string" || body.accountNumberAgain.trim() !== account) throw new Refusal(400, "NUMBERS_DIFFER", "The two account numbers do not match. Enter them again.");
      if (body.accountType !== "CHECKING" && body.accountType !== "SAVINGS") throw new Refusal(400, "ACCOUNT_TYPE", "Choose checking or savings.");
      const holder = body.holder ?? "CONSUMER"; // pay almost always goes to a personal account
      if (holder !== "CONSUMER" && holder !== "BUSINESS") throw new Refusal(400, "ACCOUNT_HOLDER", "Choose a personal or a business account.");
      const { accountType } = body;
      const fingerprint = await bankFingerprint(ring, routing, account);
      const id = stableId("bank", requestId, fingerprint, accountType, holder);
      const holdUntil = await caller.gateway.writeBankAccount({
        id, actorId: caller.actorId, staffId, accountType, holder, fingerprint,
        routing: await seal("BANK_ROUTING", id, routing), account: await seal("BANK_ACCOUNT", id, account),
      });
      return { staffId, kind: "BANK", last4: account.slice(-4), accountType, holdUntil, next: "A pay manager must confirm this account before it can be paid." };
    }
    throw new Refusal(400, "BAD_REQUEST", "Choose a Social Security number, an EIN or a bank account.");
  }, {
    authenticate: (request) => deps.worker(request),
    run: ({ body, gateway }) => rotate(deps.keyring(), gateway, body),
  });
}
