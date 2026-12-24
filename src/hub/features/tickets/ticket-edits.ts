import type { Ticket, TicketFields } from "../../hooks/use-tickets.ts";

type FieldKey = keyof TicketFields;
interface TicketEdit {
  value: TicketFields[FieldKey];
  /** What the ticket said when this person started changing the field. */
  original: TicketFields[FieldKey];
}
export type TicketEdits = Partial<Record<FieldKey, TicketEdit>>;

export const ticketFieldLabels: Record<FieldKey, string> = {
  status: "Status",
  assigned_to_id: "Assigned to",
  client_name: "Client name",
  client_contact: "Contact",
  pet_name: "Pet name",
  species_breed: "Species / breed",
  dob_age: "DOB / age",
  sex: "Sex",
  rdvm: "Referring vet",
  symptom_summary: "Summary",
  notes: "Notes",
  destination_country: "Destination country",
  travel_date: "Travel date",
  dvm_review_needed: "Vet review needed",
  vaccine_status_reviewed: "Vaccine status reviewed",
  rdvm_records_requested: "Records requested from other vet",
  new_client: "New client",
  form_contract_sent: "Form / contract sent",
  estimate_sent: "Estimate sent",
  consent_form_sent: "Consent form sent",
  confirm_with_jane: "Confirm with provider",
  health_cert_form_sent: "Health cert form sent",
};

const keys = (edits: TicketEdits) => Object.keys(edits) as FieldKey[];

/** The latest saved ticket with this person's unsaved changes on top. */
export function ticketForm(ticket: Ticket, edits: TicketEdits): TicketFields {
  return { ...ticket, ...Object.fromEntries(keys(edits).map((key) => [key, edits[key]!.value])) };
}

/** Record a change; putting a field back to its saved value is no change. */
export function setEdit<K extends FieldKey>(ticket: Ticket, edits: TicketEdits, key: K, value: TicketFields[K]): TicketEdits {
  if (value === ticket[key]) {
    const rest = { ...edits };
    delete rest[key];
    return rest;
  }
  return { ...edits, [key]: { value, original: edits[key] ? edits[key].original : ticket[key] } };
}

/** Fields a colleague changed, to something else, after this person started editing them. */
export function conflictingFields(ticket: Ticket, edits: TicketEdits): FieldKey[] {
  return keys(edits).filter((key) => ticket[key] !== edits[key]!.original && ticket[key] !== edits[key]!.value);
}

/** After a save, keep only what was typed while it was saving. */
export function dropSaved(current: TicketEdits, saved: TicketEdits): TicketEdits {
  const next: TicketEdits = {};
  for (const key of keys(current)) {
    const edit = current[key]!;
    const sent = saved[key];
    if (!sent) next[key] = edit;
    else if (edit.value !== sent.value) next[key] = { value: edit.value, original: sent.value };
  }
  return next;
}
