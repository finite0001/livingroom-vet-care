import { expect, test, type Page } from "@playwright/test";

const actor = "11111111-1111-4111-8111-111111111111";
const client = "22222222-2222-4222-8222-222222222222";
const dog = "33333333-3333-4333-8333-333333333333";
const cat = "44444444-4444-4444-8444-444444444444";
const appointment = "55555555-5555-4555-8555-555555555555";
const remote = "66666666-6666-4666-8666-666666666666";
const other = "77777777-7777-4777-8777-777777777777";
const lab = "88888888-8888-4888-8888-888888888888";
const instant = "2030-01-10T17:00:00Z";
const clinical = { provided:true,version:1,species:"both",synonyms:[],sort_order:100 };
const services = [
  {...clinical,id:remote,name:"Teleconsult",category:"wellness"},
  {...clinical,id:other,name:"Additional-Pet Exam",category:"wellness"},
  {...clinical,id:lab,name:"Complete Blood Count (CBC)",category:"diagnostics",subcategory:"laboratory"},
];
const catalog = services.slice(0,2).map((p) => {
  const definition = { name:p.name,category:"well",species:["Dog","Cat"],
    visit_types:p.id === remote ? ["teleconsult"]:["clinic","housecall"], duration_minutes:30, travel_before_minutes:0,
    travel_after_minutes:0,resource_kind:null,staffing:"dvm",allow_override:false,procedure_ids:[p.id] };
  const published = {id:p.id,entry_id:p.id,version:1,state:"published",definition,
    review_note:"Synthetic",actor_id:actor,recorded_at:instant};
  return {id:p.id,kind:"type",version:1,current:published,published};
});

async function fixture(page: Page) {
  const user = {id:actor,aud:"authenticated",role:"authenticated",email:"test@example.test",
    app_metadata:{},user_metadata:{},created_at:instant};
  const exp = Math.floor(Date.now()/1000)+3600;
  const jwt = Buffer.from(JSON.stringify({sub:actor,role:user.role,aud:user.aud,exp})).toString("base64url");
  const session = {access_token:"eyJhbGciOiJIUzI1NiJ9."+jwt+".synthetic",refresh_token:"synthetic",
    expires_in:3600,expires_at:exp,user,token_type:"bearer"};
  const household={id:client,full_name:"Synthetic Family",housecall_address:"Synthetic Street"};
  const pets=[{id:dog,name:"Juniper",species:"Dog"},{id:cat,name:"Aster",species:"Cat"}]
    .map((p)=>({...p,client_id:client,version:1,archived_at:null,deceased_at:null,allergies:null,
      dob:"2020-01-01",sex:"female",neuter_status:"spayed",birth_date_precision:"exact",weight_lbs:null}));
  const staff={id:actor,full_name:"Synthetic DVM",first_name:"Synthetic",last_name:"DVM",role:"ADMIN",is_active:true};
  const state = {
    bookings: [] as Record<string,unknown>[], privateDetails:null as Record<string,unknown>|null,
    mapping:null as Record<string,unknown>|null, order:null as Record<string,unknown>|null,
    commits:[] as string[], sharedPhone:false,
  };
  let saved: Record<string,unknown>|null=null;
  let frozen: Record<string,unknown>|null=null;
  await page.addInitScript((value)=>localStorage.setItem("sb-127-auth-token",JSON.stringify(value)),session);
  await page.route("**/*", (route) => new URL(route.request().url()).origin === test.info().project.use.baseURL
    ? route.continue() : route.abort());
  await page.route("http://127.0.0.1:54321/**", async (route)=>{
    const url=new URL(route.request().url());
    const path=url.pathname.split("/").at(-1);
    const args=route.request().postDataJSON() ?? {};
    const send=(json:unknown)=>route.fulfill({json});
    if (path?.match(/^(save|review|create|enqueue|queue|dispatch)_/)) state.commits.push(path);
    switch(path) {
      case "token": return send(session);
      case "user": return send(user);
      case "user_roles": return send([{role:"DVM"},{role:"ADMIN"}]);
      case "profiles": case "schedule_clinicians": return send([staff]);
      case "search_clients": return send([household]);
      case "clients": return send(url.searchParams.get("select")==="id,full_name,housecall_address" && url.searchParams.has("id")
        && route.request().headers().accept?.includes("object") ? household : [household]);
      case "pets": return send(url.searchParams.has("id") ? pets[0] : pets);
      case "procedures": return send(services);
      case "list_operational_tasks": case "list_operational_templates":return send({items:[],next:null});
      case "read_operational_generation_policy": case "read_lab_order_procedure_link": return send(null);
      case "list_appointment_catalog": return send({items:args.p_kind==="type" ? catalog : [],next:null});
      case "appointments": return send(saved?[saved]:[]);
      case "read_appointment_catalog_binding":return send(frozen);
      case "read_patient_treatment_alerts":return send({source_hash:"a".repeat(64),snapshot:{
        schema_version:1,pet_id:args.p_pet_id,patient_version:1,important_problems:[],
        legacy_allergies:{text:null,provenance:"Synthetic record"},
      }});
      case "save_catalog_appointment": {
        expect(args.p_actor_id).toBe(actor);
        const v=args.p_values;
        state.bookings.push(v);
        const type=catalog.find((item)=>item.id===v.type_version_id)!.published;
        const fields={client_id:client,pet_id:v.pet_id,appointment_type:type.definition.name,visit_type:v.visit_type,
          duration_minutes:30,resource_name:null,travel_before_minutes:0,travel_after_minutes:0};
        frozen={type,resource:null,fields,override_note:"",planned_procedures:[{id:type.id,version:1,name:type.definition.name}],
          ...(v.related_appointment_id ? {related_appointment_id:appointment,related_appointment_version:1,related_pet_id:dog}:{})};
        saved={...fields,id:v.pet_id===dog?appointment:cat,version:1,status:v.status,assigned_dvm_id:actor,
          address_snapshot:v.address_snapshot,notes:v.notes,reminder_offsets:v.reminder_offsets,scheduled_at:v.scheduled_at,
          profiles:staff,clients:household,pets:pets.find((p)=>p.id===v.pet_id)};
        return send({appointment:saved,binding:frozen});
      }
      case "read_teleconsult_joining_details":return send(state.privateDetails);
      case "save_teleconsult_joining_details": {
        expect(args).toMatchObject({p_actor_id:actor,p_pet_id:dog,p_appointment_id:appointment,p_appointment_version:1,p_expected_revision:0});
        state.privateDetails={appointment_id:appointment,pet_id:dog,client_id:client,appointment_version:1,revision:1,
          instructions:args.p_instructions,connection_method:args.p_connection_method,reviewed_at:instant};
        return send(state.privateDetails);
      }
      case "preview_appointment_reminders": {
        expect(args).toEqual({p_actor_id:actor,p_pet_id:dog,p_appointment_id:appointment,p_appointment_version:1});
        return send({appointment_id:appointment,appointment_version:1,pet_id:dog,offsets:[24],jobs:[
          {id:remote,remind_at:"2030-01-09T17:00:00Z",channel:"SMS",texts_stopped:false,status:"PENDING",eligibility:state.sharedPhone?"shared_phone":"eligible",
            delivery:null,subject:"",body:"Juniper · Teleconsult · 2030-01-10 10:00 America/Denver"},
        ]});
      }
      case "list_lab_test_mappings":return send(state.mapping ? [state.mapping] : []);
      case "review_lab_test_mapping": {
        expect(args).toMatchObject({p_actor_id:actor,p_attest:true,p_expected_revision:0,p_procedure_id:lab,p_procedure_version:1});
        state.mapping={id:args.p_id,procedure_id:lab,procedure_version:1,actor_id:actor,revision:1,reviewed_at:instant,...args.p_fields};
        return send(state.mapping);
      }
      case "patient_lab_orders":return send(state.order?[state.order]:[]);
      case "create_mapped_lab_order": {
        expect(args).toMatchObject({p_actor_id:actor,p_pet_id:dog,p_mapping_id:state.mapping?.id,p_plan:null});
        state.order={id:args.p_order_id,pet_id:dog,version:1,created_at:instant,updated_at:instant,created_by:actor,updated_by:actor,...args.p_values};
        return send(state.order);
      }
      default: return send([]);
    }
  });
  return state;
}

test("remote visit has private details and reviewed reminders, then books a separate household pet",async({page})=>{
  const state=await fixture(page);
  await page.setViewportSize({width:390,height:850});
  await page.goto(`/hub/schedule?date=2030-01-10&book=1&client=${client}&pet=${dog}`);
  const dialog=page.getByRole("dialog");
  await dialog.getByLabel("Location",{exact:true}).selectOption("teleconsult");
  await expect(dialog.getByLabel("Visit address")).toHaveCount(0);
  const save=dialog.getByRole("button",{name:"Save appointment",exact:true});
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Visit type").selectOption(remote);
  await dialog.getByLabel("Planned procedures",{exact:true}).selectOption(remote);
  await dialog.getByLabel("Assigned staff",{exact:true}).selectOption(actor);
  await dialog.getByLabel("Date and time (America/Denver)",{exact:true}).fill("2030-01-10T10:00");
  await dialog.getByRole("button",{name:"More options"}).click();
  await dialog.getByRole("button",{name:"24 hours only"}).click();
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(state.bookings[0]).toMatchObject({visit_type:"teleconsult",pet_id:dog,address_snapshot:"Teleconsult",
    resource_version_id:null,travel_before_minutes:0,travel_after_minutes:0,reminder_offsets:[24],
    planned_procedures:[{id:remote,version:1}]});
  await expect(page.getByRole("link",{name:"Get directions"})).toHaveCount(0);
  await page.getByRole("button",{name:"More for Juniper",exact:true}).click();
  await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
  await dialog.getByRole("button",{name:"Private joining instructions"}).click();
  await dialog.getByRole("button",{name:"Edit instructions"}).click();
  await dialog.getByLabel("Connection method").selectOption("secure_video");
  await dialog.getByLabel("Joining instructions for staff").fill("PRIVATE-TEST");
  await expect(save).toBeDisabled();
  await dialog.getByRole("button",{name:"Save private instructions"}).click();
  await expect(dialog.getByText("PRIVATE-TEST",{exact:true})).toBeVisible();
  await dialog.getByRole("button",{name:"Hide private details"}).click();
  await dialog.getByRole("button",{name:"Preview saved reminders"}).click();
  const preview=dialog.getByRole("region",{name:"Saved appointment reminders"});
  await expect(preview).toContainText("Juniper · Teleconsult");
  await expect(preview).not.toContainText("PRIVATE");
  state.sharedPhone=true;
  await preview.getByRole("button",{name:"Refresh reminders"}).click();
  await expect(preview).toContainText("Text blocked. This number belongs to more than one household.");
  await expect(preview).not.toContainText("PRIVATE");
  await dialog.getByRole("button",{name:"Book another pet in this household"}).click();
  await expect(dialog.getByLabel("Patient",{exact:true}).getByRole("option",{name:"Juniper"})).toHaveCount(0);
  await dialog.getByLabel("Patient",{exact:true}).selectOption(cat);
  await expect(dialog.getByLabel("Location",{exact:true})).toHaveValue("");
  await expect(dialog.getByLabel("Visit type")).toBeDisabled();
  await expect(dialog.getByText(/Other pet’s visit · Teleconsult/)).toBeVisible();
  await dialog.getByLabel("Location",{exact:true}).selectOption("housecall");
  await expect(dialog.getByLabel("Visit address")).toHaveValue("Synthetic Street");
  await dialog.getByLabel("Visit type").selectOption(other);
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Planned procedures",{exact:true}).selectOption(other);
  await dialog.getByLabel("Assigned staff",{exact:true}).selectOption(actor);
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(state.bookings[1]).toMatchObject({pet_id:cat,visit_type:"housecall",address_snapshot:"Synthetic Street",
    related_appointment_id:appointment,related_appointment_version:1,planned_procedures:[{id:other,version:1}]});
  expect(state.commits).toEqual(["save_catalog_appointment","save_teleconsult_joining_details","save_catalog_appointment"]);
});

test("reviewed Antech guide selection carries into a manual order without sending",async({page})=>{
  const state=await fixture(page);
  await page.goto("/hub/procedures");
  await page.getByText("Laboratory test guide · Antech and in-house",{exact:true}).click();
  await page.getByLabel("Laboratory procedure",{exact:true}).selectOption(lab);
  await expect(page.getByRole("link",{name:"Open Antech U.S. Test Guide"})).toHaveAttribute("href",/test-search=CBC/);
  await page.getByRole("button",{name:"Review test mapping"}).click();
  const form=page.getByRole("group",{name:/Review Complete Blood Count/});
  for(const [label,text] of [["Test code","SYN-1"],["Exact test or panel name","Reviewed synthetic CBC"],
    ["Specimen and handling reference","Synthetic guide"],["Expected turnaround","Synthetic timing"],
    ["Included tests or components","One panel"],["Billing scope and exclusions","Review before invoicing"],
    ["Review note","Synthetic review"]]) await form.getByLabel(label,{exact:true}).fill(text);
  const save=form.getByRole("button",{name:"Save reviewed test"});
  await expect(save).toBeDisabled();
  await form.getByRole("checkbox",{name:/I reviewed/}).check();
  await save.click();
  await expect(form).toHaveCount(0);
  await page.goto(`/hub/patient/${dog}?tab=medical&section=labs`);
  await page.getByRole("button",{name:"New lab order",exact:true}).click();
  await page.getByLabel("Reviewed test mapping (optional)").selectOption(String(state.mapping?.id));
  await expect(page.getByLabel("Test name",{exact:true})).toHaveValue("Reviewed synthetic CBC");
  await expect(page.getByLabel("Enable due reminders for this lab order")).not.toBeChecked();
  await page.getByRole("button",{name:"Save lab work",exact:true}).click();
  await expect(page.getByText("Lab work saved.",{exact:true})).toBeVisible();
  await expect(page.getByText(/This order keeps the reviewed test name/)).toBeVisible();
  await expect(page.getByLabel("Test name",{exact:true})).toHaveAttribute("readonly","");
  expect(state.order).toMatchObject({test_name:"Reviewed synthetic CBC",reminders_enabled:false});
  expect(state.commits).toEqual(["review_lab_test_mapping","create_mapped_lab_order"]);
});

test("an ordinary booking cannot use the additional-pet type without a second pet’s reviewed visit", async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/hub/schedule?date=2030-01-10&book=1&client=${client}&pet=${dog}`);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Visit type").selectOption(other);
  await dialog.getByLabel("Assigned staff",{exact:true}).selectOption(actor);
  const submit = dialog.getByRole("button", { name: "Save appointment", exact: true });
  await expect(submit).toBeDisabled();
  await expect(dialog.getByText(/Add the Additional-Pet Exam/)).toBeVisible();
  await dialog.getByLabel("Planned procedures",{exact:true}).selectOption(other);
  await expect(dialog.getByText(/No matching visit available/)).toBeVisible();
  await expect(submit).toBeDisabled();
  expect(state.commits).toEqual([]);
});

test("follow-up review distinguishes visit locations and asks where to book the next visit", async ({ page }) => {
  const state = await fixture(page);
  const visit = { id:appointment, version:1, client_id:client, pet_id:dog, status:"COMPLETED",
    scheduled_at:instant, duration_minutes:30, appointment_type:"Review", assigned_dvm_id:actor, visit_type:"housecall" };
  const context = {
    occurrence: { id:lab, appointment_id:appointment, appointment_version:1, client_id:client, pet_id:dog,
      snapshot:visit, binding:null, actor_id:actor, recorded_at:instant },
    version:0, decision:null, current:true, source_status:"COMPLETED", patient_name:"Juniper", client_name:"Synthetic Family",
  };
  await page.route("**/rpc/list_pending_next_visits", (route) => route.fulfill({json:{items:[context],next:null}}));
  await page.route("**/rpc/read_next_visit_context", (route) => route.fulfill({json:context}));
  await page.route("**/rpc/list_next_visit_due_care", (route) => route.fulfill({json:{items:[],next:null}}));
  await page.route("**/rpc/list_next_visit_future_appointments", (route) => route.fulfill({json:{
    as_of:instant,next:null,items:[
      {...visit,id:remote,status:"SCHEDULED",scheduled_at:"2030-01-12T16:00:00Z",visit_type:"teleconsult"},
      {...visit,id:other,status:"SCHEDULED",scheduled_at:"2030-01-14T16:00:00Z"},
    ],
  }}));
  await page.goto("/hub/schedule?date=2030-01-10");
  await page.getByRole("button",{name:"Review next visit",exact:true}).click();
  const alternatives = page.getByRole("region",{name:"Existing future appointments"});
  await expect(alternatives).toContainText("Review · Teleconsult");
  await expect(alternatives).toContainText("Review · House call");
  await page.getByRole("button",{name:"Schedule next visit",exact:true}).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Completed visit · House call/)).toBeVisible();
  await expect(dialog.getByLabel("Location",{exact:true})).toHaveValue("");
  await expect(dialog.getByRole("button",{name:"Book and record next visit"})).toBeDisabled();
  await dialog.getByLabel("Location",{exact:true}).selectOption("teleconsult");
  await dialog.getByLabel("Visit type").selectOption(remote);
  await expect(dialog.getByLabel("Visit address")).toHaveCount(0);
  expect(state.commits).toEqual([]);
});

test("the reminder queue links the current visit and protects virtual wording", async ({ page }) => {
  const state = await fixture(page);
  const reminder = {
    id: remote, appointment_id: appointment, appointment_version: 4, remind_at: "2030-01-09T17:00:00Z",
    channel: "SMS", status: "PENDING",
    appointments: { version: 4, scheduled_at: instant, visit_type: "teleconsult", pets: { name: "Juniper" } },
  };
  const template = {
    id: other, name: "Synthetic wording", channel: "sms", version: 1,
    active: true, days_before: 0, body: "See you on {{due_date}}.", review_note: "Synthetic review",
  };
  await page.route("**/rest/v1/appointment_reminders?*", (route) => route.fulfill({
    json: [reminder, { ...reminder, id: lab, appointment_version: 2 }],
  }));
  await page.route("**/rest/v1/care_message_templates?*", (route) => route.fulfill({ json: [template] }));
  await page.goto("/hub/tools/care-reminders");
  const link = page.getByRole("link", { name: /Juniper · Teleconsult/ });
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute("href", `/hub/schedule?date=2030-01-10#appointment-${appointment}`);
  await page.getByText("Reminder setup", { exact: true }).click();
  await page.getByRole("button", { name: "Review teleconsults sms policy" }).click();
  await page.getByLabel("Reviewed message wording").selectOption(other);
  await page.getByLabel("Enable this reviewed delivery policy").check();
  await page.getByLabel("Policy review reason").fill("Synthetic");
  await page.getByRole("button", { name: "Save reviewed delivery policy" }).click();
  await expect(page.getByText(/Include \{\{care_name\}\} to show the teleconsult/)).toBeVisible();
  expect(state.commits).toEqual([]);
});
