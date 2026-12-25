/**
 * The one list of everything the hub keeps in browser storage, and the only way
 * hub code reaches it. A key that is not listed here cannot be written.
 *
 * "tab" work is forgotten as soon as someone else, or nobody, is signed in.
 * "device" entries stay on purpose; each says why that is safe.
 */
interface TabRule {
  prefix: string;
  area: "tab";
  /** Set only where forgetting would break a safeguard. Say which one. */
  keptBecause?: string;
}
interface DeviceRule {
  prefix: string;
  area: "device";
  /** Why it is safe to keep after sign-out. */
  keptBecause: string;
}
export type HubStorageRule = TabRule | DeviceRule;

const recoveryIds =
  "Record numbers only, no patient or client text. The same person needs them to finish an unconfirmed save after signing back in.";

const tab = (...prefixes: string[]): TabRule[] => prefixes.map((prefix) => ({ prefix, area: "tab" }));
const recovery = (...prefixes: string[]): DeviceRule[] =>
  prefixes.map((prefix) => ({ prefix, area: "device", keptBecause: recoveryIds }));

/** Every tab key carries its owner's staff id as one of its colon-separated parts. */
export const hubStorageRules: readonly HubStorageRule[] = [
  ...tab(
    "communication-processing-intent:",
    "document-link-intent:",
    "external-record-intent:",
    "ezyvet-history-intent:",
    "ezyvet-prescription-review:",
    "ezyvet-vaccination-review:",
    "inbound-assignment-intent:",
    "invoice-email-intent:",
    "invoice-payment-intent:",
    "lab-result-intent:",
    "lrv-attachment-decision:",
    "lrv-ezyvet-attachment-capture:",
    "lrv-ezyvet-attachment-run:",
    "lrv-ezyvet-clinical-run:",
    "lrv-ezyvet-prescription-run:",
    "lrv-ezyvet-prescriptionitem-run:",
    "lrv-ezyvet-vaccination-run:",
    "lrv-ezyvet-weight-approval:",
    "lrv-ezyvet-weight-change:",
    "lrv-ezyvet-weight-run:",
    "lrv-message-request:",
    "lrv:call-capture:",
    "lrv:call-note-policy:",
    "lrv:call-note:",
    "lrv:call-policy:",
    "lrv:clinical-note-configuration:",
    "lrv:clinical-note-pending:",
    "lrv:diagnostic-action:",
    "lrv:diagnostics-open:",
    "lrv:estimate-publication:preparation:",
    "lrv:imaging-action:",
    "lrv:recap-pending:",
    "lrv:recap-policy:",
    "lrv:safe-retry:",
    "lrv:staff-form-request:",
    "native-dispense-finance:",
    "native-estimate-draft:",
    "outbox-retry-intent:",
  ),
  {
    prefix: "lrv:estimate-witness:",
    area: "tab",
    keptBecause: "A witnessed decision may still be on its way. Its exact request must stay until it is confirmed or closed. Ends with the tab.",
  },
  {
    prefix: "lrv:estimate-publication:mutation:",
    area: "tab",
    keptBecause: "A published estimate change may still be on its way. Its exact request must stay until it is confirmed or closed. Ends with the tab.",
  },
  ...recovery(
    "lrv-patient-photo-v1:",
    "lrv:controlled-count-operation:",
    "lrv:controlled-draft-review:",
    "lrv:controlled-stock-administration:",
    "lrv:controlled-stock-entry:",
    "lrv:controlled-stock-witness:",
    "lrv:inventory-identity-review:",
    "lrv:narcotics-recovery:",
    "lrv:narcotics-register:",
    "lrv:next-visit-reviews:",
    "lrv:operational-reviews:",
    "lrv:record-review:",
  ),
  { prefix: "lrv:guided-mode", area: "device", keptBecause: "A display choice with nothing about a person." },
  { prefix: "cloudtalk-phone-active", area: "device", keptBecause: "Whether the phone panel was open." },
  { prefix: "lrv:signed-out-at", area: "device", keptBecause: "The time of the last sign-out, so other tabs close too." },
];

export function hubStorageRule(key: string): HubStorageRule | undefined {
  return hubStorageRules.find((rule) => key.startsWith(rule.prefix));
}

interface ClearableStorage {
  length: number;
  key: (index: number) => string | null;
  removeItem: (key: string) => void;
}
/** Forget unfinished tab work that does not belong to the signed-in person. */
export function clearOtherTabWork(storage: ClearableStorage, actorId: string | null): void {
  const remove: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    const rule = key ? hubStorageRule(key) : undefined;
    if (!key || rule?.area !== "tab" || rule.keptBecause) continue;
    if (!actorId || !key.split(":").includes(actorId)) remove.push(key);
  }
  for (const key of remove) storage.removeItem(key);
}

function guarded(area: HubStorageRule["area"], open: () => Storage) {
  return {
    get length() {
      return open().length;
    },
    key: (index: number) => open().key(index),
    getItem: (key: string) => open().getItem(key),
    setItem(key: string, value: string) {
      if (hubStorageRule(key)?.area !== area)
        throw new Error("This browser storage key is not in the hub storage list.");
      open().setItem(key, value);
    },
    removeItem: (key: string) => open().removeItem(key),
  };
}
/** This tab only. Cleared for anyone but the signed-in person. */
export const hubTabStorage = guarded("tab", () => globalThis.sessionStorage);
/** Kept on this device after sign-out. Nothing about a patient or client belongs here. */
export const hubDeviceStorage = guarded("device", () => globalThis.localStorage);
