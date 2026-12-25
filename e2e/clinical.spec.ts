import { test, expect, type Page } from '@playwright/test';
import { sourceLabels } from '../src/hub/features/record-releases/selection';

const backend = 'http://127.0.0.1:54321';
const staffId = '11111111-1111-4111-8111-111111111111';
const petId = '22222222-2222-4222-8222-222222222222';
const clientId = '33333333-3333-4333-8333-333333333333';
const user = { id: staffId, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.test', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const profile = { id: staffId, first_name: 'Synthetic', last_name: 'Staff', full_name: 'Synthetic Staff', role: 'STAFF', is_active: true };
const patient = { id: petId, client_id: clientId, name: 'Synthetic Juniper', species: 'Dog', breed: null, dob: '2020-09-12', birth_date_precision: 'exact', color: 'Black', microchip_id: null, sex: 'female', neuter_status: 'neutered', archived_at: null, deceased_at: null, weight_lbs: null, allergies: null, version: 1 };
const problem = { id: 'problem-1', pet_id: petId, title: 'Historical vaccine reaction', notes: 'Synthetic test history', onset_date: '2025-01-01', status: 'resolved', importance: 'high', created_by: staffId, updated_by: staffId, created_at: '2026-09-12T15:00:00Z', updated_at: '2026-09-12T15:00:00Z', version: 1 };
interface Encounter { id: string; pet_id: string; visit_at: string; visit_type: string; location: string; subjective: string; objective: string; assessment: string; plan: string; status: string; version: number; created_by: string; updated_by: string; signed_by: string | null; signed_at: string | null; created_at: string; updated_at: string }

async function fixture(page: Page, inactive = false, roles = ['DVM'], profileRole = 'STAFF') {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(JSON.stringify({ sub: staffId, exp: expires, role: 'authenticated', aud: 'authenticated' })).toString('base64url');
  const session = { access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.synthetic`, refresh_token: 'synthetic', token_type: 'bearer', expires_in: 3600, expires_at: expires, user };
  await page.addInitScript(value => localStorage.setItem('sb-127-auth-token', JSON.stringify(value)), session);
  const state: { row: Encounter | null; conflict: boolean; loseReply: boolean; saves: number; sourceReads: number; requests: Map<string | null, 'note' | 'addendum'>; sent: string[]; addenda: { id: string; encounter_id: string; content: string; created_by: string; created_at: string }[] } = { row: null, conflict: false, loseReply: false, saves: 0, sourceReads: 0, requests: new Map(), sent: [], addenda: [] };
  const appOrigin = new URL(test.info().project.use.baseURL!).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === appOrigin ? route.continue() : route.abort());
  await page.route(`${backend}/**`, async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/auth/v1/token') return route.fulfill({ json: session });
    if (path === '/auth/v1/user') return route.fulfill({ json: user });
    if (path === '/rest/v1/profiles') return route.fulfill({ json: [{ ...profile, role: profileRole }] });
    if (path === '/rest/v1/user_roles') return route.fulfill({ json: roles.map(role => ({ role })) });
    if (path === '/rest/v1/pets') return route.fulfill({ json: [{ ...patient, archived_at: inactive ? '2026-09-01T00:00:00Z' : null }] });
    if (path === '/rest/v1/clients') return route.fulfill({ json: { id: clientId, full_name: 'Synthetic Household', housecall_address: 'Synthetic address' } });
    if (path === '/rest/v1/patient_problems') return route.fulfill({ json: [problem] });
    if (path === '/rest/v1/clinical_addenda') return route.fulfill({ json: state.addenda });
    if (path === '/rest/v1/clinical_encounters') return route.fulfill({ json: url.searchParams.has('id') ? state.row : state.row ? [state.row] : [] });
    if (path === '/rest/v1/rpc/list_record_release_sources_v13') {
      state.sourceReads++;
      return route.fulfill({ json: {
        pet_id: petId, client_id: clientId, client_name: 'Synthetic Household',
        email: 'synthetic@example.test', phone: null, policy_accepted: true, policy_v13_accepted: true,
        has_more: Object.fromEntries(Object.keys(sourceLabels).map(kind => [kind, false])),
        ...Object.fromEntries(Object.keys(sourceLabels).map(kind => [kind, []])),
        encounter_ids: state.row?.status === 'signed' ? [{ id: state.row.id, label: 'Newly signed encounter', recorded_at: state.row.visit_at, version: state.row.version }] : [],
      } });
    }
    if (path === '/rest/v1/rpc/save_patient_problem') return route.fulfill({ json: { ...problem, ...Object.fromEntries(Object.entries(route.request().postDataJSON()).map(([key, value]) => [key.replace(/^p_/, ''), value])), id: problem.id, version: problem.version + 1 } });
    if (path === '/rest/v1/rpc/read_clinical_audio_provenance') return route.fulfill({ json: null });
    if (path === '/rest/v1/rpc/read_clinical_audio') return route.fulfill({ json: {actor_id:staffId,pet_id:petId,encounter_id:state.row!.id,policy:{version:1,status:'draft',consent_text:'Synthetic draft',audio_retention:'not_stored',transcript_retention:'Clinical source history',transcription_model:'gpt-transcribe',soap_model:'gpt-6-luna',reviewed_by:null,reviewed_at:null,created_at:'2026-10-16T00:00:00Z'},jobs:[]} });
    if (path === '/rest/v1/rpc/read_clinical_dictation') return route.fulfill({ json: { actor_id: staffId, pet_id: petId, encounter_id: state.row!.id, items: [], has_more: false } });
    if (path === '/rest/v1/rpc/settle_clinical_save') {
      const saved = state.requests.get(route.request().postDataJSON().p_request_id);
      return route.fulfill({ json: { encounter_id: saved === 'note' ? state.row!.id : null, addendum_id: saved === 'addendum' ? 'addendum-1' : null } });
    }
    const requestId = path.includes('/save_new_clinical_') ? route.request().postDataJSON().p_request_id : null;
    if (requestId) state.sent.push(requestId);
    if (state.requests.has(requestId)) return route.fulfill({ json: path.endsWith('addendum') ? state.addenda[0] : state.row });
    if (path === '/rest/v1/rpc/save_clinical_encounter' || path === '/rest/v1/rpc/save_new_clinical_encounter') {
      state.saves++;
      if (state.conflict) { state.conflict = false; return route.fulfill({ status: 409, json: { code: 'PT409', message: 'Encounter version conflict' } }); }
      const body = route.request().postDataJSON();
      state.row = { id: body.p_id ?? '44444444-4444-4444-8444-444444444444', pet_id: petId, visit_at: body.p_visit_at, visit_type: body.p_visit_type, location: body.p_location, subjective: body.p_subjective, objective: body.p_objective, assessment: body.p_assessment, plan: body.p_plan, status: 'draft', version: (state.row?.version ?? 0) + 1, created_by: staffId, updated_by: staffId, signed_by: null, signed_at: null, created_at: '2026-09-12T15:00:00Z', updated_at: '2026-09-12T15:00:00Z' };
      if (requestId) state.requests.set(requestId, 'note');
      if (state.loseReply) { state.loseReply = false; return route.abort('connectionreset'); }
      return route.fulfill({ json: state.row });
    }
    if (path === '/rest/v1/rpc/sign_clinical_encounter') {
      expect(route.request().postDataJSON().p_expected_version).toBe(state.row!.version);
      state.row = { ...state.row!, status: 'signed', signed_by: staffId, signed_at: '2026-09-12T16:00:00Z', version: state.row!.version + 1 };
      return route.fulfill({ json: state.row });
    }
    if (path === '/rest/v1/rpc/save_new_clinical_addendum') {
      state.requests.set(requestId, 'addendum');
      const row = { id: 'addendum-1', encounter_id: state.row!.id, content: route.request().postDataJSON().p_content, created_by: staffId, created_at: '2026-09-12T17:00:00Z' };
      state.addenda.push(row); if (state.loseReply) { state.loseReply = false; return route.abort('connectionreset'); } return route.fulfill({ json: row });
    }
    return route.fulfill({ json: [] });
  });
  return state;
}

test('patient important history, SOAP conflict retention, signature and append-only addendum', async ({ page }, testInfo) => {
  const state = await fixture(page);
  await page.goto(`/hub/patient/${petId}?tab=medical`);
  await expect(page.getByRole('heading', { name: 'Synthetic Juniper' })).toBeVisible();
  await expect(page.getByLabel('Important patient history')).toContainText('Historical vaccine reaction (resolved)');
  await page.getByRole('button', { name: 'New visit note', exact: true }).click();
  await expect(page.getByLabel('Visit location')).toHaveValue('2619 Spruce Street, Boulder, CO');
  await page.getByLabel('Visit date and time').fill('2026-09-12T09:30');
  await page.getByLabel('Subjective', { exact: true }).fill('First saved note');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  expect(state.row?.visit_at).toBe('2026-09-12T15:30:00.000Z');
  state.conflict = true;
  await page.getByLabel('Subjective', { exact: true }).fill('Local conflicting draft');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Your draft is preserved' })).toBeVisible();
  await expect(page.getByLabel('Subjective', { exact: true })).toHaveValue('Local conflicting draft');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reload latest saved record' }).click();
  await expect(page.getByLabel('Subjective', { exact: true })).toHaveValue('First saved note');
  await page.getByLabel('Subjective', { exact: true }).fill('Reviewed note');
  await page.getByLabel('Assessment', { exact: true }).fill('Synthetic assessment for this test.');
  await page.getByLabel('Plan', { exact: true }).fill('Synthetic documented plan.');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await page.getByRole('button', { name: 'Review and sign' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('locked and attributed');
  await page.getByRole('button', { name: 'Sign saved encounter' }).click();
  await expect(page.getByText(/Signed by Synthetic Staff/)).toBeVisible();
  await expect(page.getByLabel('Subjective', { exact: true })).toHaveAttribute('readonly', '');
  await expect(page.getByLabel('Subjective', { exact: true })).toBeEnabled();
  await page.getByLabel('Append a correction or additional information').fill('Additional observation, original note retained.');
  await page.getByRole('button', { name: 'Save addendum' }).click();
  await expect(page.getByText('Additional observation, original note retained.', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Append a correction or additional information')).toHaveValue('');
  expect(state.saves).toBe(3);
  await page.screenshot({ path: testInfo.outputPath('signed-clinical-record.png'), fullPage: true, animations: 'disabled' });
});

test('unsaved SOAP text blocks route navigation until staff explicitly discards it', async ({ page }) => {
  await fixture(page);
  await page.goto(`/hub/patient/${petId}?tab=medical`);
  await page.getByRole('button', { name: 'New visit note', exact: true }).click();
  await page.getByLabel('Subjective', { exact: true }).fill('Do not lose this note');
  await page.getByRole('link', { name: 'Synthetic Household', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Leave with unsaved changes?');
  await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page.getByLabel('Subjective', { exact: true })).toHaveValue('Do not lose this note');
  await page.getByRole('link', { name: 'Synthetic Household', exact: true }).click();
  await page.getByRole('button', { name: 'Discard and leave' }).click();
  await expect(page).toHaveURL(`/hub/client/${clientId}`);
});

test('saved clinical changes refresh the already-mounted record release sources', async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/hub/patient/${petId}?tab=documents`);
  await expect(page.getByRole('heading', { name: 'Synthetic Juniper' })).toBeVisible({ timeout: 20000 });
  await expect.poll(() => state.sourceReads).toBe(1);
  await page.getByRole('tab', { name: 'Medical', exact: true }).click();
  await page.getByRole('button', { name: 'New visit note', exact: true }).click();
  await page.getByLabel('Visit date and time').fill('2026-09-12T09:30');
  await page.getByLabel('Subjective', { exact: true }).fill('Clinical release refresh regression');
  let before = state.sourceReads;
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  await expect.poll(() => state.sourceReads).toBeGreaterThan(before);
  // The database refuses a note without these two, so the page says so first.
  await page.getByRole('button', { name: 'Review and sign' }).click();
  await expect(page.getByText("This note can't be signed yet. Fill in Assessment and Plan, choose Save draft, then sign.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign saved encounter' })).toHaveCount(0);
  await page.getByLabel('Assessment', { exact: true }).fill('Synthetic assessment');
  await page.getByLabel('Plan', { exact: true }).fill('Synthetic plan');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled();
  before = state.sourceReads;
  await page.getByRole('button', { name: 'Review and sign' }).click();
  await page.getByRole('button', { name: 'Sign saved encounter' }).click();
  await expect(page.getByText(/Signed by Synthetic Staff/)).toBeVisible();
  await expect.poll(() => state.sourceReads).toBeGreaterThan(before);
  await page.getByRole('tab', { name: 'Documents', exact: true }).click();
  await expect(page.getByText(/^Newly signed encounter ·/)).toBeVisible();
  await page.getByRole('tab', { name: 'Medical', exact: true }).click();
  before = state.sourceReads;
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reload latest saved record' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Latest saved encounter loaded' })).toBeVisible();
  expect(state.sourceReads).toBe(before);
  before = state.sourceReads;
  await page.getByLabel('Append a correction or additional information').fill('New addendum retained in release sources.');
  await page.getByRole('button', { name: 'Save addendum' }).click();
  await expect(page.getByText('New addendum retained in release sources.', { exact: true })).toBeVisible();
  await expect.poll(() => state.sourceReads).toBeGreaterThan(before);
  before = state.sourceReads;
  await page.getByRole('button', { name: 'Add problem', exact: true }).click();
  await page.getByLabel('Problem or diagnosis', { exact: true }).fill('New documented problem');
  await page.getByRole('button', { name: 'Save problem', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Problem saved' })).toBeVisible();
  await expect.poll(() => state.sourceReads).toBeGreaterThan(before);
});

test('a new note and an addendum are never saved twice when the reply is lost', async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/hub/patient/${petId}?tab=medical`);
  await page.getByRole('button', { name: 'New visit note', exact: true }).click();
  await page.getByLabel('Visit date and time').fill('2026-09-12T09:30');
  await page.getByLabel('Subjective', { exact: true }).fill('Saved once');
  await page.getByLabel('Assessment', { exact: true }).fill('Synthetic assessment');
  await page.getByLabel('Plan', { exact: true }).fill('Synthetic plan');
  const save = page.getByRole('button', { name: 'Save draft', exact: true });
  state.loseReply = true;
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'The connection was interrupted' })).toBeVisible();
  await expect(page.getByLabel('Subjective', { exact: true })).toHaveValue('Saved once');
  await save.click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  expect(state.saves).toBe(1);
  expect(new Set(state.sent).size).toBe(1);
  await page.getByRole('button', { name: 'Review and sign' }).click();
  await page.getByRole('button', { name: 'Sign saved encounter' }).click();
  await expect(page.getByText(/Signed by Synthetic Staff/)).toBeVisible();
  await page.getByLabel('Append a correction or additional information').fill('One addendum');
  state.loseReply = true;
  await page.getByRole('button', { name: 'Save addendum' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The connection was interrupted' })).toBeVisible();
  await page.getByRole('button', { name: 'Save addendum' }).click();
  await expect(page.getByLabel('Append a correction or additional information')).toHaveValue('');
  expect(state.addenda).toHaveLength(1);
});

test('edits made after a lost reply update the saved note instead of adding another', async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/hub/patient/${petId}?tab=medical`);
  await page.getByRole('button', { name: 'New visit note', exact: true }).click();
  await page.getByLabel('Visit date and time').fill('2026-09-12T09:30');
  await page.getByLabel('Subjective', { exact: true }).fill('First text');
  state.loseReply = true;
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The connection was interrupted' })).toBeVisible();
  await page.getByLabel('Subjective', { exact: true }).fill('First text, then more');
  const update = page.waitForRequest(request => request.url().endsWith('/save_clinical_encounter'));
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  expect((await update).postDataJSON()).toMatchObject({ p_id: '44444444-4444-4444-8444-444444444444', p_expected_version: 1, p_subjective: 'First text, then more' });
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
});

for (const width of [390, 1280]) test(`a section from an older version of the app asks for a reload and keeps the typed note at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  await fixture(page);
  await page.route('**/imaging/PatientImaging*', route => route.abort());
  await page.goto(`/hub/patient/${petId}?tab=medical`);
  await page.getByRole('button', { name: 'New visit note', exact: true }).click();
  await page.getByLabel('Subjective', { exact: true }).fill('Still here');
  const problem = page.getByRole('alert').filter({ hasText: 'The app was updated. Reload.' });
  await problem.scrollIntoViewIfNeeded();
  await expect(problem).toContainText('Save anything open on this page first.');
  await expect(problem).not.toContainText('module');
  await expect(page.getByLabel('Subjective', { exact: true })).toHaveValue('Still here');
  await page.screenshot({ path: testInfo.outputPath(`app-updated-${width}.png`) });
});

test('a note edited after a save that never arrived is sent once, with a new id', async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/hub/patient/${petId}?tab=medical`);
  await page.getByRole('button', { name: 'New visit note', exact: true }).click();
  await page.getByLabel('Visit date and time').fill('2026-09-12T09:30');
  await page.getByLabel('Subjective', { exact: true }).fill('First text');
  const ids: string[] = [];
  await page.route('**/rest/v1/rpc/save_new_clinical_encounter', route => { ids.push(route.request().postDataJSON().p_request_id); return ids.length === 1 ? route.abort('connectionreset') : route.fallback(); });
  const save = page.getByRole('button', { name: 'Save draft', exact: true });
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'The connection was interrupted' })).toBeVisible();
  await page.getByLabel('Subjective', { exact: true }).fill('Second text');
  await save.click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
  expect(state.saves).toBe(1);
  expect(state.row!.subjective).toBe('Second text');
});

for (const { who, roles, profileRole, signs } of [
  { who: 'front desk', roles: ['STAFF'], profileRole: 'STAFF', signs: false },
  { who: 'a technician', roles: ['TECH'], profileRole: 'TECH', signs: false },
  { who: 'an administrator', roles: ['ADMIN'], profileRole: 'ADMIN', signs: false },
  { who: 'someone whose profile alone says veterinarian', roles: ['STAFF'], profileRole: 'DVM', signs: false },
  { who: 'an administrator who is a veterinarian', roles: ['ADMIN', 'DVM'], profileRole: 'ADMIN', signs: true },
]) for (const width of [1280, 390]) test(`${who} saves a visit note and ${signs ? 'signs it' : 'sees that a veterinarian signs it'} at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const state = await fixture(page, false, roles, profileRole);
  await page.goto(`/hub/patient/${petId}?tab=medical`);
  await page.getByRole('button', { name: 'New visit note', exact: true }).click();
  await page.getByLabel('Visit date and time').fill('2026-09-12T09:30');
  await page.getByLabel('Assessment', { exact: true }).fill('Synthetic assessment');
  await page.getByLabel('Plan', { exact: true }).fill('Synthetic plan');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved' })).toBeVisible();
  const notice = page.getByText('A veterinarian needs to sign this note', { exact: true });
  if (signs) {
    await expect(notice).toHaveCount(0);
    await page.getByRole('button', { name: 'Review and sign' }).click();
    await page.getByRole('button', { name: 'Sign saved encounter' }).click();
    await expect(page.getByText(/Signed by Synthetic Staff/)).toBeVisible();
    return;
  }
  await expect(notice).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review and sign' })).toHaveCount(0);
  expect(state.row?.status).toBe('draft');
  await notice.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath(`note-needs-veterinarian-${width}.png`) });
});
