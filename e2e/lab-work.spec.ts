import { test, expect, type Page } from "@playwright/test";

const backend = "http://127.0.0.1:54321";
const staffId = "11111111-1111-4111-8111-111111111111";
const petId = "22222222-2222-4222-8222-222222222222";
const clientId = "33333333-3333-4333-8333-333333333333";
const user = {
  id: staffId,
  aud: "authenticated",
  role: "authenticated",
  email: "synthetic@example.test",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: {},
  created_at: "2026-01-01T00:00:00Z",
};
const profile = {
  id: staffId,
  first_name: "Synthetic",
  last_name: "Staff",
  full_name: "Synthetic Staff",
  role: "STAFF",
  is_active: true,
};
const patient = {
  id: petId,
  client_id: clientId,
  name: "Synthetic Juniper",
  species: "Dog",
  breed: null,
  dob: "2020-09-12",
  birth_date_precision: "exact",
  color: "Black",
  microchip_id: null,
  sex: "female",
  neuter_status: "neutered",
  archived_at: null,
  deceased_at: null,
  weight_lbs: null,
  allergies: null,
  version: 1,
};
async function fixture(page: Page) {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(
    JSON.stringify({
      sub: staffId,
      exp: expires,
      role: "authenticated",
      aud: "authenticated",
    }),
  ).toString("base64url");
  const session = {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`,
    refresh_token: "synthetic",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expires,
    user,
  };
  await page.addInitScript(
    (value) => localStorage.setItem("sb-127-auth-token", JSON.stringify(value)),
    session,
  );
 const state = { row: null as Record<string,unknown>|null, source: null as Record<string,unknown>|null, revisions: [] as Record<string,unknown>[], failNext: false, saves: [] as string[], plannedSaves: [] as Record<string,unknown>[], losePlannedResponse: false };
 await page.route('**/*',route=>new URL(route.request().url()).origin===test.info().project.use.baseURL!?route.continue():route.abort());
 await page.route(`${backend}/**`,async route=>{
  const url=new URL(route.request().url());const path=url.pathname;
  if(path==='/auth/v1/token')return route.fulfill({json:session});
  if(path==='/auth/v1/user')return route.fulfill({json:user});
  if(path==='/rest/v1/profiles')return route.fulfill({json:[profile]});
  if(path==='/rest/v1/user_roles')return route.fulfill({json:[{role:'STAFF'}]});
  if(path==='/rest/v1/pets')return route.fulfill({json:[patient]});
  if(path==='/rest/v1/clients')return route.fulfill({json:{id:clientId,full_name:'Synthetic Household'}});
  if(path==='/rest/v1/patient_lab_orders')return route.fulfill({json:url.searchParams.has('id')?state.row:state.row?[state.row]:[]});
  if(path==='/rest/v1/lab_work_revisions')return route.fulfill({json:state.revisions});
  if(path==='/rest/v1/lab_due_templates')return route.fulfill({json:[{id:'44444444-4444-4444-8444-444444444444',name:'Clinician reviewed synthetic interval',interval_days:30,version:1,active:true}]});
  if(path==='/rest/v1/patient_documents') {
   if(url.searchParams.get('select')!=='id,file_name')return route.fulfill({json:[]});
   expect(url.searchParams.get('pet_id')).toBe(`eq.${petId}`);expect(url.searchParams.get('status')).toBe('eq.ready');
   return route.fulfill({json:[{id:'55555555-5555-4555-8555-555555555555',file_name:'Private synthetic lab.pdf'}]});
  }
  if(path==='/rest/v1/rpc/read_lab_order_procedure_link') {
   const body=route.request().postDataJSON();
   expect(body).toMatchObject({p_actor_id:staffId,p_pet_id:petId});
   return route.fulfill({json: state.source && (body.p_order_id === state.source.lab_order_id || (body.p_encounter_id === state.source.encounter_id && body.p_procedure_id === state.source.procedure_id)) ? state.source : null});
  }
  if(path==='/rest/v1/rpc/save_patient_lab_order' || path==='/rest/v1/rpc/create_lab_order_from_procedure') {
   const body=route.request().postDataJSON();const id=body.p_order_id ?? body.p_id;
   state.saves.push(id);expect(body.p_pet_id).toBe(petId);
   if(path.endsWith('create_lab_order_from_procedure')) {
    state.plannedSaves.push(body);
    if(state.source) return route.fulfill({json:state.row});
    state.source={lab_order_id:id,pet_id:petId,encounter_id:body.p_encounter_id,appointment_id:body.p_appointment_id,appointment_version:2,scheduled_at:'2026-01-02T17:00:00Z',procedure_id:body.p_procedure_id,procedure_version:body.p_procedure_version,procedure_name:'Booked chemistry panel'};
   }
   if(state.failNext){state.failNext=false;return route.fulfill({status:409,json:{code:'PT409',message:'Lab order version conflict'}});}
   state.row={...body.p_values,id,pet_id:petId,version:Number(state.row?.version||0)+1,created_by:staffId,updated_by:staffId,created_at:'2026-01-02T17:00:00Z',updated_at:'2026-01-02T17:00:00Z'};
   state.revisions.push({id:state.revisions.length+1,entity:'order',entity_id:id,version:state.row.version,snapshot:{...state.row},reason:body.p_correction_reason,actor_id:staffId,recorded_at:'2026-01-02T17:00:00Z'});
   if(state.losePlannedResponse && path.endsWith('create_lab_order_from_procedure')) {
    state.losePlannedResponse=false;
    return route.abort('failed');
   }
   return route.fulfill({json:state.row});
  }
  return route.fulfill({json:[]});
 });return state;
}
test('lab results reopen with private document link, failed edits retained, and explicit correction history',async({page})=>{
 const state=await fixture(page);await page.goto(`/hub/patient/${petId}?tab=medical`);
 await expect(page.getByText(/Antech selected · connection not configured/)).toBeVisible();
 await page.getByRole('button',{name:'New lab order',exact:true}).click();
 await page.getByLabel('Test name',{exact:true}).fill('Synthetic chemistry');
 await page.getByLabel('Lab status',{exact:true}).selectOption('resulted');
 await page.getByLabel('Collection date',{exact:true}).fill('2026-01-01');
 await page.getByLabel('Result date',{exact:true}).fill('2026-01-02');
 await page.getByLabel('Ready private result document (optional)').selectOption('55555555-5555-4555-8555-555555555555');
 await page.getByLabel('Lab observations / notes').fill('Original source observation');
 await page.getByRole('button',{name:'Save lab work',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Lab work saved.'})).toBeVisible();
 await page.reload();await page.getByRole('button',{name:'Open lab order',exact:true}).click();
 await expect(page.getByLabel('Lab observations / notes')).toHaveValue('Original source observation');
 await page.getByLabel('Lab observations / notes').fill('Corrected source observation');
 await expect(page.getByRole('button',{name:'Save lab work',exact:true})).toBeDisabled();
 await page.getByLabel('Lab correction reason').fill('Reviewed original report');state.failNext=true;
 await page.getByRole('button',{name:'Save lab work',exact:true}).click();
 await expect(page.getByRole('alert').filter({hasText:'Your draft is retained'})).toBeVisible();
 await expect(page.getByLabel('Lab observations / notes')).toHaveValue('Corrected source observation');
 await page.getByRole('button',{name:'Save lab work',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Lab work saved.'})).toBeVisible();
 await page.getByText('Lab version history',{exact:true}).click();
 await expect(page.getByText('Reviewed original report',{exact:true})).toBeVisible();
 await expect(page.locator('pre').filter({hasText:'Original source observation'})).toBeVisible();
 expect(new Set(state.saves).size).toBe(1);expect(state.revisions).toHaveLength(2);
});
test('mobile lab due plan uses reviewed template with explicit patient override',async({page})=>{
 await page.setViewportSize({width:390,height:844});const state=await fixture(page);await page.goto(`/hub/patient/${petId}?tab=medical`);
 await page.getByRole('button',{name:'New lab order',exact:true}).click();
 await expect(page.getByLabel('Lab due date',{exact:true})).toHaveValue('');
 await page.getByLabel('Test name',{exact:true}).fill('Reviewed follow-up');
 await page.getByLabel('Reviewed interval template (optional)').selectOption('44444444-4444-4444-8444-444444444444');
 await page.getByLabel('Patient interval in days').fill('14');await page.getByLabel('Interval anchor date').fill('2026-03-07');
 await page.getByLabel('Patient interval override reason').fill('Clinician selected patient-specific follow-up');
 await page.getByRole('button',{name:'Calculate reviewed due date',exact:true}).click();await expect(page.getByLabel('Lab due date',{exact:true})).toHaveValue('2026-03-21');
 await page.getByRole('button',{name:'Save lab work',exact:true}).click();await expect(page.getByRole('status').filter({hasText:'Lab work saved.'})).toBeVisible();
 expect(state.row?.template_version).toBe(1);expect(state.row?.interval_days).toBe(14);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await expect(page.getByText('Reviewed standard lab intervals',{exact:true})).toHaveCount(0);
});
test('unsaved lab plan participates in the shared patient navigation guard',async({page})=>{
 await fixture(page);await page.goto(`/hub/patient/${petId}?tab=medical`);
 await page.getByRole('button',{name:'New lab order',exact:true}).click();
 await page.getByLabel('Test name',{exact:true}).fill('Unsaved synthetic plan');
 await page.getByRole('link',{name:'Synthetic Household',exact:true}).click();
 const dialog=page.getByRole('alertdialog');await expect(dialog).toBeVisible();
 await dialog.getByRole('button',{name:/keep editing|stay/i}).click();
 await expect(page.getByLabel('Test name',{exact:true})).toHaveValue('Unsaved synthetic plan');
});
test('lab reminders are an explicit per-order opt-in for open orders with a due date',async({page})=>{
 const state=await fixture(page);await page.goto(`/hub/patient/${petId}?tab=medical`);
 await page.getByRole('button',{name:'New lab order',exact:true}).click();
 const reminders=page.getByLabel('Enable due reminders for this lab order');
 await expect(reminders).not.toBeChecked();await expect(reminders).toBeDisabled();
 await page.getByLabel('Test name',{exact:true}).fill('Synthetic recheck panel');
 await page.getByLabel('Lab due date',{exact:true}).fill('2026-10-15');
 await expect(reminders).toBeEnabled();await reminders.check();
 await page.getByRole('button',{name:'Save lab work',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'Lab work saved.'})).toBeVisible();
 expect(state.row?.reminders_enabled).toBe(true);
 await expect(page.getByText(/Reminders on/)).toBeVisible();
 await page.getByLabel('Lab status',{exact:true}).selectOption('cancelled');
 await expect(reminders).not.toBeChecked();await expect(reminders).toBeDisabled();
});

const plannedAppointment = "66666666-6666-4666-8666-666666666661";
const plannedEncounter = "66666666-6666-4666-8666-666666666662";
const plannedProcedure = "66666666-6666-4666-8666-666666666663";
const planHref = `/hub/patient/${petId}?tab=medical&section=labs&planned_appointment=${plannedAppointment}&planned_encounter=${plannedEncounter}&planned_procedure=${plannedProcedure}`;

async function mockPlannedLab(page: Page, returnedPetId = petId) {
  await page.route(`${backend}/rest/v1/rpc/read_encounter_appointment_plan`, (route) => {
    expect(route.request().postDataJSON()).toEqual({
      p_actor_id: staffId, p_pet_id: petId, p_encounter_id: plannedEncounter,
    });
    return route.fulfill({ json: {
      actor_id: staffId, pet_id: returnedPetId, encounter_id: plannedEncounter,
      appointment_id: plannedAppointment, appointment_version: 2, actionable: true,
      planned_procedures: [{ id: plannedProcedure, version: 1, name: "Booked chemistry panel" }],
    } });
  });
  await page.route(`${backend}/rest/v1/procedures?*`, (route) => route.fulfill({
    json: [{ id: plannedProcedure, name: "Renamed chemistry panel", category: "diagnostics", subcategory: "laboratory" }],
  }));
}

test("planned lab opens an editable, unsaved draft from the booked snapshot", async ({ page }) => {
  const state = await fixture(page);
  await mockPlannedLab(page);
  await page.goto(planHref);

  const start = page.getByRole("button", { name: "Start lab draft for Booked chemistry panel" });
  await expect(start).toBeVisible();
  const name = page.getByLabel("Test name", { exact: true });
  await expect(name).toHaveCount(0);
  await start.click();
  await expect(name).toHaveValue("Booked chemistry panel");
  await expect(name).toBeFocused();
  await expect(page.getByRole("button", { name: "Planned lab draft started" })).toBeDisabled();
  await expect(page.getByLabel("Lab status")).toHaveValue("planned");
  await expect(page.getByLabel("Lab due date")).toHaveValue("");
  await expect(page.getByLabel("Enable due reminders for this lab order")).not.toBeChecked();
  expect(state.saves).toHaveLength(0);

  await page.getByRole("link", { name: "Synthetic Household", exact: true }).click();
  const alert = page.getByRole("alertdialog");
  await alert.getByRole("button", { name: /keep editing|stay/i }).click();
  await expect(alert).toBeHidden();
  await name.fill("Reviewed chemistry panel");
  await expect(name).toHaveValue("Reviewed chemistry panel");
  state.losePlannedResponse = true;
  await page.getByRole("button", { name: "Save lab work" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Your draft is retained" })).toBeVisible();
  await page.getByRole("button", { name: "Save lab work" }).click();
  await expect(page.getByText("Lab work saved.", { exact: true })).toBeVisible();
  expect(state.saves).toHaveLength(2);
  expect(state.plannedSaves[0]).toEqual(state.plannedSaves[1]);
  expect(state.plannedSaves[0]).toMatchObject({ p_pet_id: petId, p_appointment_id: plannedAppointment, p_encounter_id: plannedEncounter, p_procedure_id: plannedProcedure, p_procedure_version: 1 });
  expect(state.revisions).toHaveLength(1);
  expect(state.row).toMatchObject({ test_name: "Reviewed chemistry panel", status: "planned", reminders_enabled: false });
  await page.reload();
  await page.getByRole("button", { name: "Open linked lab order" }).click();
  await expect(page.getByRole("button", { name: /Start lab draft/ })).toHaveCount(0);
  await expect(page.getByText("Planned procedure source", { exact: true })).toBeVisible();
  await expect(page.getByText("Booked chemistry panel", { exact: true })).toBeVisible();
  await expect(name).toHaveValue("Reviewed chemistry panel");
});

test("a planned lab from a different patient cannot prefill the order", async ({ page }) => {
  const state = await fixture(page);
  await mockPlannedLab(page, "22222222-2222-4222-8222-222222222229");
  await page.goto(planHref);
  await expect(page.getByText("The linked planned lab is unavailable for this patient.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Start lab draft/ })).toHaveCount(0);
  await page.getByRole("button", { name: "New lab order" }).click();
  await expect(page.getByLabel("Test name", { exact: true })).toHaveValue("");
  expect(state.saves).toHaveLength(0);
});
