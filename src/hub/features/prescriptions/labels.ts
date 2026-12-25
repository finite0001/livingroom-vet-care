/**
 * The one place for the plain words staff read about prescriptions, dispensing and refills.
 * Meanings follow public.native_rx_usage_context: a "slot" is one fill (the first fill or a refill),
 * it opens with its first dispense, and a fill closed early never gives its rest back.
 * Display only: the saved codes, quantities, signed text and attestations never change here.
 */
import type { z } from "zod";
import { printedQuantity } from "../../../../supabase/functions/_shared/native-prescription-renderer.ts";
import { plainLabel } from "../controlled-drugs/labels.ts";
import { formatDateTime } from "../patient-360/model.ts";
import type { prescriptionUsageSchema } from "./prescription-api.ts";

type Usage = z.infer<typeof prescriptionUsageSchema>;

export const prescriptionStatuses: Record<string, string> = {
  active: "Active", future: "Starts later", expired: "Expired", cancelled: "Cancelled", replaced: "Replaced", inactive: "Inactive patient",
};
export const prescriptionStatus = (code: string) => plainLabel(prescriptionStatuses, code);

export const fulfillmentModes: Record<string, string> = {
  practice_stock: "Practice stock", external_pharmacy: "Outside pharmacy",
};
export const fulfillmentMode = (code: string) => plainLabel(fulfillmentModes, code);

const eventActions: Record<string, string> = {
  create: "Request recorded", assign: "Assigned", link: "Signed prescription linked", close: "Request closed", deny: "Request turned down", dispense: "Dispensed", pickup: "Picked up",
};
export const refillEvent = (code: string) => plainLabel(eventActions, code);

export const returnActions: Record<string, string> = {
  intake: "Received back", dispose: "Disposed of", restock: "Put back in stock",
  retract_intake: "Correction: was not received back", retract_disposal: "Correction: was not disposed of", retract_restock: "Correction: taken out of stock again",
};
export const returnCustodies: Record<string, string> = {
  unknown: "Not known", client_returned: "The client had it", clinic_retained: "It never left the clinic",
};
export const packageConditions: Record<string, string> = {
  unknown: "Not known", sealed_intact: "Sealed and intact", opened: "Opened", damaged: "Damaged",
};
/** "Controlled" is a storage judgement the software cannot define, so the recorded word stays. */
export const storageHistories: Record<string, string> = {
  unknown: "Not known", controlled: "Controlled storage", compromised: "Storage was compromised",
};
export const returnCustody = (code: string | null) => plainLabel(returnCustodies, code ?? "unknown");
export const packageCondition = (code: string | null) => plainLabel(packageConditions, code ?? "unknown");
export const storageHistory = (code: string | null) => plainLabel(storageHistories, code ?? "unknown");
export const discrepancyActions: Record<string, string> = {
  report: "Problem reported", note: "Note added", resolve_corrected: "Settled by corrections", resolve_confirmed_original: "Veterinarian confirmed the original record",
};
export const discrepancyStates: Record<string, string> = {
  open: "Open", resolved_corrected: "Settled by corrections", resolved_confirmed_original: "Original record confirmed",
};

const noteKinds: Record<string, string> = {
  operational_annotation: "Record note", clinical_annotation: "Clinical note", pickup_amendment: "Pickup correction",
};
export const correctionKind = (code: string) => plainLabel(noteKinds, code);

/** Exact quantity without padding zeros. Never rounded. */
export const quantityText = (amount: string, unit = "") => printedQuantity(amount, unit).trim();
const isZero = (amount: string) => /^0+(?:\.0+)?$/.test(amount);
const refills = (count: number) => `${count} ${count === 1 ? "refill" : "refills"}`;

/** What the signed prescription allows, before any dispensing. */
export const signedAllowance = (perFill: string, unit: string, authorized: number) =>
  `Up to ${quantityText(perFill, unit)} per fill · ${authorized ? `${refills(authorized)} after the first fill` : "no refills"}`;

/** A fill is named by its position: slot 0 is the first fill, slot 1 the first refill. */
export const fillName = (index: number) => index === 0 ? "First fill" : `Refill ${index}`;

/** Choices that would read the same get the end of their exact reference, so none is picked by mistake. */
export function distinctLabels<T extends { readonly id: string }>(rows: readonly T[], label: (row: T) => string): Map<string, string> {
  const texts = rows.map(label);
  return new Map(rows.map((row, index) => [row.id, texts.filter(text => text === texts[index]).length > 1 ? `${texts[index]} · reference ending ${row.id.slice(-6)}` : texts[index]]));
}

/** Draft invoices to charge, by the day and time they were started. */
export const draftInvoiceNames = (invoices: readonly { readonly id: string; readonly created_at: string }[]) =>
  distinctLabels(invoices, invoice => `Draft invoice from ${formatDateTime(invoice.created_at)}`);

/** Said the same way by every prescription, dispensing, refund and refill save. */
export const saveWords = {
  saved: "Saved.",
  saving: "Saving…",
  checking: "Checking whether it saved…",
  checkSaved: "Check whether it saved",
  sendAgain: "Send the same save again",
  keepWaiting: "We do not know yet whether this saved. Check before you do anything else. Leaving this page does not cancel it. Do not enter it a second time.",
  uncertain: "We could not confirm whether this saved. Check whether it saved before you try again. What you reviewed is locked.",
  refused: "This save was refused. Refresh to see what changed, then review again. What you entered is still here.",
  notFoundYet: "No saved record was found yet. The first save may still be running. Check again, or send the same save again.",
  checkFailed: "We could not check whether it saved. Stay on this page and check again.",
  recovered: "Your earlier save went through. Do not enter it again.",
  viewFailed: "This was saved, but the page could not refresh. Open the saved history. Do not enter it again.",
} as const;

interface FillState {
  readonly index: number; readonly state: string; readonly closure_kind?: string | null;
  readonly dispensed_quantity: string; readonly remaining_quantity: string;
}
export function fillSummary(slot: FillState, unit: string): string {
  const dispensed = `${quantityText(slot.dispensed_quantity, unit)} dispensed`;
  if (slot.state === "open") return `${fillName(slot.index)}: ${dispensed}, ${quantityText(slot.remaining_quantity, unit)} left in this fill`;
  if (slot.closure_kind === "filled") return `${fillName(slot.index)}: complete, ${dispensed}`;
  if (slot.closure_kind === "forfeited") return `${fillName(slot.index)}: closed early, ${dispensed}`;
  return `${fillName(slot.index)}: ${slot.state}, ${dispensed}`;
}

/** What can still be used depends on the current status, never on the arithmetic alone. */
const allowanceUse: Record<string, string> = {
  active: "", expired: "This prescription has expired, so what is left cannot be dispensed.",
  cancelled: "This prescription is cancelled, so what is left cannot be dispensed.",
  replaced: "A newer prescription replaced this one, so what is left cannot be dispensed.",
};

export interface UsageWords {
  /** The amount left, first and strongest. */
  readonly left: string;
  readonly detail: readonly string[];
}
/** One reading of the usage record for every screen. `state` is the current status, when the screen has it. */
export function usageWords(usage: Usage, unit = "", state?: string): UsageWords {
  if (usage.version === 1) return {
    left: "Amount left: not known",
    detail: ["This older record does not show what was dispensed.", "Fills at an outside pharmacy are not tracked here."],
  };
  const dispensed = isZero(usage.dispensed_quantity) ? "Nothing dispensed from practice stock yet" : `${quantityText(usage.dispensed_quantity, unit)} dispensed from practice stock so far`;
  const forfeited = isZero(usage.forfeited_quantity) ? [] : [`${quantityText(usage.forfeited_quantity, unit)} given up when a fill was closed early. This cannot be dispensed.`];
  if (usage.allowance_basis === "external_unknown" || usage.remaining_quantity === null || usage.unopened_fill_slots === null) return {
    left: "Amount left: not known",
    detail: ["Ask the pharmacy what it has filled. Its fills are not tracked here.", `${dispensed}.`, ...forfeited],
  };
  const unopened = usage.unopened_fill_slots;
  // Before the first dispense, the unopened fills include the first fill itself.
  const fills = usage.used_fill_slots === 0
    ? `The first fill has not started. ${unopened > 1 ? `${refills(unopened - 1)} after it` : "No refills after it"}`
    : unopened ? `${refills(unopened)} left` : "No refills left";
  const open = usage.open_slot ? [`${fillName(usage.open_slot.index)} is partly dispensed, with ${quantityText(usage.open_slot.remaining_quantity, unit)} left in it.`] : [];
  const use = state === undefined ? "What can be dispensed depends on the prescription's current status." : allowanceUse[state] ?? "Check the prescription's current status before dispensing.";
  return {
    left: isZero(usage.remaining_quantity) ? "Nothing left on this prescription" : `${quantityText(usage.remaining_quantity, unit)} left on this prescription`,
    detail: [`${dispensed}. ${fills}.`, ...open, ...forfeited, "Fills at an outside pharmacy are not tracked here.", ...(use && !isZero(usage.remaining_quantity) ? [use] : [])],
  };
}
