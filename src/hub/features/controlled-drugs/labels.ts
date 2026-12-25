import type { z } from "zod";
import type { EntryOptions, EntryReply } from "./entry/schema.ts";
import type { reviewEventKindSchema } from "./record-review/queue-model.ts";
import type { WitnessPreparation, WitnessReply } from "./witness/schema.ts";

/**
 * The one place that turns stored controlled-drug codes into words on screen.
 * Display only: these words are never sent, signed or hashed. A code with no
 * entry here is shown exactly as recorded (see `plainLabel`), never guessed.
 */
export function plainLabel(labels: Readonly<Record<string, string>>, code: unknown): string {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(labels, code) ? labels[code] : String(code ?? "Not recorded");
}
/** Said beside a list that waits for a button. Each of these reads locks the stock tables while it runs. */
export const loadOnRequestNote = "This loads only when you press the button, because loading it briefly holds up other stock saves.";
/** For a read that failed. Never use this for a save, whose result may be uncertain. */
export const readFailed = (what: string) => `${what} could not load. Nothing was submitted. Check your connection and sign-in, then try again.`;

type EntryContainer = EntryOptions["containers"][number];
export const channelLabels: Readonly<Record<EntryOptions["effect_lines"][number]["channel"], string>> = Object.freeze({
  available: "Available stock", prepared: "Prepared stock", return_held: "Held return",
});
export const custodyLabels: Readonly<Record<EntryContainer["head"]["status"], string>> = Object.freeze({
  onsite: "On site", handed_off: "Handed off", disposed: "Disposed",
});
export const afterModeLabels: Readonly<Record<EntryContainer["after_modes"][number], string>> = Object.freeze({
  preserve: "Stays where it is now", handoff: "Handed off", dispose: "Disposed", restore_onsite: "Put back at a location on site",
});
export const containerKindLabels: Readonly<Record<EntryContainer["kind"], string>> = Object.freeze({
  stock: "Stock container", prepared: "Prepared container",
});
export const entryStateLabels: Readonly<Record<EntryReply["state"], string>> = Object.freeze({
  not_found: "Not found yet", prepared: "Ready to review, not recorded yet", saved: "Recorded",
  abandoned: "Closed without recording", expired: "Expired, not recorded", stale: "Out of date, not recorded",
});
/** Progress of a count, an investigation or a stock correction. */
export const progressLabels: Readonly<Record<string, string>> = Object.freeze({
  open: "Observations in progress", collecting: "Observations in progress", agreement: "Count agrees", variance: "Count has differences",
  stale: "Out of date, needs to be repeated", cancelled: "Cancelled", prepared: "Waiting for approval", approved: "Approved, not applied yet",
  executed: "Applied, waiting for confirmation", confirmed: "Confirmed", current: "Up to date", expired: "Expired", blocked: "On hold",
});
export const administrationStateLabels: Readonly<Record<string, string>> = Object.freeze({
  not_found: "Not found yet", prepared: "Ready to review, not saved yet", saved: "Saved", abandoned: "Closed without saving", expired: "Expired, not saved",
});
export const administrationActionLabels: Readonly<Record<string, string>> = Object.freeze({
  site_register: "Register a site and locations", stock_opening: "Opening stock", stock_policy: "Stock permissions",
  review_administration: "Review administrators", review_configuration: "Record-review settings",
});
export const reviewConfigurationLabels: Readonly<Record<string, string>> = Object.freeze({
  eligibility: "Staff record access", routing: "Escalation recipients", calendar: "Staffed review calendar", policy: "Independent record-review policy",
});
export const reviewCapabilityLabels: Readonly<Record<string, string>> = Object.freeze({
  audit: "Read review audit", manage_eligibility: "Manage review access", manage_escalation: "Manage escalation",
  publish_calendar: "Publish staffed calendar", publish_policy: "Publish review policy", publish_routing: "Publish escalation routing",
});
export const staffRoleLabels: Readonly<Record<string, string>> = Object.freeze({
  ADMIN: "Administrator", DVM: "Veterinarian", STAFF: "Staff", TECH: "Technician",
});
export const supportingFileLabels: Readonly<Record<string, string>> = Object.freeze({
  supplier_receipt: "Supplier receipt", registration: "Registration", order_form: "Order form", other: "Other supporting file",
});
export const escalationReasonLabels: Readonly<Record<string, string>> = Object.freeze({
  rejected: "The review was rejected", overdue: "The review is overdue", discrepancy_report: "A discrepancy was reported",
  no_eligible_reviewer: "No one is eligible to review", routing_unavailable: "Escalation recipients are not set", evidence_unavailable: "The evidence is unavailable",
});

export const reviewEventLabels: Readonly<Record<z.infer<typeof reviewEventKindSchema>, string>> = Object.freeze({
  receive_inventory: "Stock received", adjust_inventory: "Stock adjustments", record_patient_treatment: "Patient treatments",
  record_anesthesia_drug_administration: "Anesthesia administrations", record_native_dispense: "Medication dispensed", record_native_pickup: "Medication pickups",
  "record_native_dispense_return:intake": "Returns received", "record_native_dispense_return:dispose": "Returns disposed", "record_native_dispense_return:restock": "Returns restocked",
  "record_native_dispense_return_v2:intake": "Returns received · current workflow", "record_native_dispense_return_v2:dispose": "Returns disposed · current workflow", "record_native_dispense_return_v2:restock": "Returns restocked · current workflow",
  "record_native_dispense_return_v2:retract_intake": "Return intake reversals", "record_native_dispense_return_v2:retract_disposal": "Return disposal reversals", "record_native_dispense_return_v2:retract_restock": "Return restock reversals",
  "record_native_return_discrepancy:report": "Return discrepancies", "record_native_return_discrepancy:note": "Return discrepancy notes",
  "record_native_return_discrepancy:resolve_corrected": "Corrected return discrepancies", "record_native_return_discrepancy:resolve_confirmed_original": "Confirmed original returns",
  "append_native_dispense_correction:clinical_annotation": "Clinical correction notes", "append_native_dispense_correction:operational_annotation": "Operational correction notes", "append_native_dispense_correction:pickup_amendment": "Pickup amendments",
});
/** The same actions, worded for one record. */
export const recordedEventLabels: Record<string, string> = {
  receive_inventory: "Inventory received", adjust_inventory: "Inventory adjustment", record_patient_treatment: "Patient treatment",
  record_anesthesia_drug_administration: "Anesthesia drug administration", record_native_dispense: "Dispense prepared", record_native_pickup: "Dispense picked up",
  "record_native_dispense_return:intake": "Retained medication intake", "record_native_dispense_return:dispose": "Retained medication disposal",
  "record_native_dispense_return:restock": "Retained medication restock", "record_native_dispense_return_v2:intake": "Retained medication intake",
  "record_native_dispense_return_v2:dispose": "Retained medication disposal", "record_native_dispense_return_v2:restock": "Retained medication restock",
  "record_native_dispense_return_v2:retract_intake": "Intake correction", "record_native_dispense_return_v2:retract_disposal": "Disposal correction",
  "record_native_dispense_return_v2:retract_restock": "Restock correction", "record_native_return_discrepancy:report": "Discrepancy reported",
  "record_native_return_discrepancy:note": "Discrepancy note", "record_native_return_discrepancy:resolve_corrected": "Discrepancy resolved with corrections",
  "record_native_return_discrepancy:resolve_confirmed_original": "Discrepancy resolved by confirming original",
  "append_native_dispense_correction:clinical_annotation": "Clinical annotation", "append_native_dispense_correction:operational_annotation": "Operational annotation",
  "append_native_dispense_correction:pickup_amendment": "Pickup amendment",
};
export const witnessBasisLabels = {
  physical_record: "Physical observation", correction_assertion: "Correction assertion",
  annotation: "Record annotation", discrepancy_assertion: "Discrepancy assertion",
} satisfies Record<WitnessPreparation["context"]["basis"]["kind"], string>;
export const witnessBlockedLabels = {
  parent_expired: "The original preparation has expired",
  parent_cancelled: "The recorder closed the original preparation",
  parent_saved: "The recorder has already recorded the original action",
  source_changed: "The original source or stock rule has changed",
  current_witness_ineligible: "The witness account is not currently eligible to attest this action",
} satisfies Record<NonNullable<WitnessReply["data"]["blocked_reason"]>, string>;
/** Record-review queue, deadline and signing states. */
export const reviewStatusCopy: Record<string, string> = {
  not_required: "Not required", awaiting_review: "Awaiting review", approved: "Approved", rejected: "Rejected",
  not_configured: "Deadline not configured", not_assigned: "Deadline not assigned", historical_policy_unavailable: "Historical policy unavailable",
  calendar_unavailable: "Calendar unavailable", not_due: "Not yet due", overdue: "Overdue", completed_on_time: "Completed on time",
  completed_late: "Completed late", completed_time_unassessable: "Completion timing unavailable", available: "Available",
  blocked: "Unavailable", terminal: "Already decided", none: "Eligible for review", own_record: "Original performer cannot review",
  no_current_policy: "No current review policy", disabled_current_policy: "Current review policy is disabled", no_read_eligibility: "Read permission unavailable",
  no_review_eligibility: "Review permission unavailable", unsupported_provenance: "Source evidence unavailable", evidence_limit_exceeded: "Evidence exceeds the review limit",
  terminal_outcome: "Recorded decision is final", kind_not_configured: "Event kind not configured", other_native_kind_selected: "Another event kind sets this deadline",
  no_policy_at_anchor: "No historical policy at the event time", policy_disabled_at_anchor: "Historical policy was disabled",
  missing_managed_dispense_family: "Original dispense evidence unavailable", family_site_unproven: "Original dispense site unproven",
  anchor_outside_calendar_range: "Event outside the calendar range", anchor_outside_coverage: "Event outside calendar coverage",
  no_later_staffed_day_in_coverage: "No later staffed day in calendar coverage", site_unproven: "Event site unproven",
};
