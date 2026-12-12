import type { ProcedureVisit, VisitItem } from "../../src/hub/features/procedures/visit-model";

interface Fixture {
  actor: string;
  pet: string;
  client: string;
  appointment: string;
  encounter?: string;
  procedure: string;
  name?: string;
  item?: Partial<VisitItem>;
}

export function procedureVisit(input: Fixture): ProcedureVisit {
  return {
    actor_id: input.actor, appointment_id: input.appointment, appointment_version: 1,
    pet_id: input.pet, client_id: input.client, encounter_id: input.encounter ?? null,
    encounter_version: input.encounter ? 1 : null, status: "SCHEDULED",
    matching_plan: true, can_record: Boolean(input.encounter),
    procedures: [{
      id: input.procedure, version: 1, name: input.name ?? "Annual Wellness Exam",
      history: [], consent: "needed", authorization_id: null,
      estimate: null, invoice: null, outstanding_cents: null, reconciliation: false,
      evidence: [], consent_text: null, estimate_text: null, payment_text: null,
      ...input.item,
    }],
    documents: [], reminders: [], prescriptions: [], encounter_release: null, vaccines: [], followup: null,
  };
}
