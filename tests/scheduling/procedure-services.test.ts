import { test } from "node:test";
import assert from "node:assert/strict";
import { bookingValuesSchema, typeDefinitionSchema, resourceDefinitionSchema } from "../../src/hub/features/scheduling/catalog-model.ts";
import { serviceReviewIssue, starterProcedureIds } from "../../src/hub/features/scheduling/procedure-services.ts";
import { routeLegs, routeTimings, type RouteAppointment } from "../../src/hub/features/scheduling/housecall-route.ts";
import { appointmentDictationSchema } from "../../src/hub/features/clinical/appointment-dictation/model.ts";
import { visitTypeLabel, encounterVisitMode } from "../../src/hub/features/scheduling/visit-mode.ts";
import { encounterDraft } from "../../src/hub/features/clinical/editor-state.ts";
import type { Procedure } from "../../src/hub/features/procedures/api";

const id = "11111111-1111-4111-8111-111111111111";
const definition = {
  name: "Video review", category: "well", species: ["Dog","Cat"], visit_types: ["teleconsult"],
  duration_minutes: null, travel_before_minutes: 0, travel_after_minutes: 0, resource_kind: null,
  staffing: "dvm", allow_override: false, procedure_ids: [id],
};
function procedure(name: string, category: Procedure["category"] = "wellness", provided = true): Procedure {
  return { id: name, name, category, subcategory: null, synonyms: [], species: "both",
    sort_order: 1, updated_at: "", updated_by: null, provided, version: 1 };
}

test("the virtual booking contract prevents physical destinations and requires one explicit service", () => {
  assert.equal(typeDefinitionSchema.safeParse(definition).success, true);
  for (const patch of [{visit_types:["clinic","teleconsult"]},{resource_kind:"vehicle"},{travel_before_minutes:5}])
    assert.equal(typeDefinitionSchema.safeParse({...definition,...patch}).success,false);
  assert.equal(resourceDefinitionSchema.safeParse({name:"Room",resource_kind:"exam",
    visit_types:["teleconsult"],aliases:[]}).success,false);
  const values = {
    type_version_id: id, resource_version_id: null, client_id: id, pet_id: id,
    scheduled_at: "2030-01-01T16:00:00Z", duration_minutes: 30, status: "SCHEDULED",
    assigned_dvm_id: id, visit_type: "teleconsult", address_snapshot: "Teleconsult",
    travel_before_minutes: 0, travel_after_minutes: 0, notes: "", reminder_offsets: [48,24],
    override_note: "Review", planned_procedures: [{id,version:1}],
  };
  assert.equal(bookingValuesSchema.safeParse(values).success,true);
  for (const patch of [{address_snapshot:"Private link"},{planned_procedures:[]},{resource_version_id:id},{travel_after_minutes:10}])
    assert.equal(bookingValuesSchema.safeParse({...values,...patch}).success,false);
  assert.equal(appointmentDictationSchema.shape.visit_type.parse("teleconsult"),"teleconsult");
  assert.equal(visitTypeLabel("teleconsult"),"Teleconsult");
  assert.equal(visitTypeLabel("housecall"),"House call");
  assert.equal(visitTypeLabel(undefined),"Location unavailable");
  assert.equal(visitTypeLabel("other"),"Location unavailable");
});

test("teleconsult charts round-trip the protected non-travel category as remote", () => {
  const row = { visit_at: "2030-01-01T16:00:00Z", visit_type: "clinic", location: "Teleconsult",
    subjective: "Synthetic", objective: "", assessment: "", plan: "" };
  assert.equal(encounterDraft(row).visit_type, "teleconsult");
  assert.equal(encounterDraft(encounterDraft(row)).visit_type, "teleconsult");
  assert.equal(encounterVisitMode("clinic", "Exam room"), "clinic");
  assert.equal(encounterVisitMode("housecall", "Teleconsult"), "housecall");
});

test("virtual visits keep their scheduled time without becoming a map stop", () => {
  const visit: RouteAppointment = { id:"one", assigned_dvm_id:id, scheduled_at:"2030-01-01T16:00:00Z",
    status:"SCHEDULED",visit_type:"housecall", address_snapshot:"First stop", duration_minutes:30,
    travel_before_minutes:0, travel_after_minutes:0 };
  const stops = [visit, {...visit, id:"two", scheduled_at:"2030-01-01T17:00:00Z",
    visit_type:"teleconsult",address_snapshot:"Private link"},
    {...visit,id:"three",scheduled_at:"2030-01-01T18:00:00Z",address_snapshot:"Second stop"}];
  assert.equal(routeTimings(stops)[0].gapAfterMinutes,30);
  const legs = routeLegs(stops);
  assert.equal(legs[1].url,null);
  assert.equal(legs[2].origin,"First stop");
  assert.equal(legs[2].destination,"Second stop");
  assert.ok(legs.every((leg)=>!leg.url?.includes("Private")));
});

test("starter suggestions use offered services and leave component alternatives for case review", () => {
  const items = [procedure("Technician Appointment"), procedure("DAPPL Combo","vaccines"),
    procedure("Leptospirosis","vaccines"), procedure("Urgent-Care Injection","urgent_care"),
    procedure("Unticked","vaccines",false), procedure("Teleconsult")];
  assert.deepEqual(starterProcedureIds("Vaccine / technician visit",items),["Technician Appointment","DAPPL Combo","Leptospirosis"]);
  assert.deepEqual(starterProcedureIds("Sick visit",items),["Urgent-Care Injection"]);
  assert.deepEqual(starterProcedureIds("Teleconsult",items),["Teleconsult"]);
  assert.ok(serviceReviewIssue([items[1],items[2]],items,false));
  assert.ok(serviceReviewIssue([items[3],items[5]],items,true));
  assert.equal(serviceReviewIssue([items[5]],items,true),null);
  assert.equal(serviceReviewIssue([items[0],items[1]],items,false),null);
  const surgery=[procedure("Nonsurgical Sedation","urgent_care"),procedure("Procedure","surgery")];
  assert.ok(serviceReviewIssue(surgery,surgery,false));
});
