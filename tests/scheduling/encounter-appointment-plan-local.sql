-- Run only in an empty disposable PostgreSQL database.
begin;
create role anon;
create role authenticated;
create role service_role;

create table public.pets (id uuid primary key, client_id uuid, archived_at timestamptz, deceased_at timestamptz);
create table public.appointments (
  id uuid primary key, pet_id uuid, client_id uuid, scheduled_at timestamptz,
  visit_type text, address_snapshot text, status text, version integer
);
create table public.clinical_encounters (id uuid primary key, pet_id uuid, status text);
create table public.appointment_clinical_links (
  appointment_id uuid, encounter_id uuid, pet_id uuid, client_id uuid, appointment_version integer, context jsonb
);
create table public.appointment_catalog_bindings (
  appointment_id uuid, appointment_version integer, snapshot jsonb
);

-- Minimal checked session and appointment context for exercising the real plan RPC.
create function public.clinical_dictation_actor(p_actor_id uuid) returns uuid language plpgsql stable as $$
begin
  if p_actor_id is distinct from nullif(current_setting('test.clinical_actor', true), '')::uuid then
    raise exception 'Matched current clinical operator required' using errcode = '42501';
  end if;
  return p_actor_id;
end
$$;

create function public.appointment_clinical_context(a public.appointments) returns jsonb language sql immutable as $$
  select jsonb_build_object('pet_id', a.pet_id, 'client_id', a.client_id, 'scheduled_at_epoch', extract(epoch from a.scheduled_at),
    'visit_type', a.visit_type, 'address_snapshot', a.address_snapshot)
$$;

\ir ../../supabase/migrations/20261211010000_encounter_appointment_plan.sql

do $tests$
declare
  actor uuid := gen_random_uuid();
  pet uuid := gen_random_uuid();
  household uuid := gen_random_uuid();
  appt uuid := gen_random_uuid();
  encounter uuid := gen_random_uuid();
  procedure uuid := gen_random_uuid();
  plan jsonb;
begin
  assert not has_function_privilege('anon', 'public.read_encounter_appointment_plan(uuid,uuid,uuid)', 'execute');
  assert not has_function_privilege('service_role', 'public.read_encounter_appointment_plan(uuid,uuid,uuid)', 'execute');
  assert has_function_privilege('authenticated', 'public.read_encounter_appointment_plan(uuid,uuid,uuid)', 'execute');
  perform set_config('test.clinical_actor', actor::text, true);
  insert into public.pets values(pet, household, null, null);
  insert into public.appointments values(appt, pet, household, '2026-12-14 15:00:00Z', 'clinic', 'Synthetic clinic', 'SCHEDULED', 3);
  insert into public.clinical_encounters values(encounter, pet, 'draft');
  assert read_encounter_appointment_plan(actor, pet, encounter) is null;
  insert into public.appointment_clinical_links
    select appt, encounter, pet, household, 3, appointment_clinical_context(a)
    from public.appointments a where id = appt;
  insert into public.appointment_catalog_bindings values
    (appt, 1, jsonb_build_object('planned_procedures', jsonb_build_array(jsonb_build_object('id', procedure, 'name', 'Earlier choice', 'version', 1)))),
    (appt, 2, jsonb_build_object('planned_procedures', jsonb_build_array(jsonb_build_object('id', procedure, 'name', 'Confirmed choice', 'version', 2))));
  plan := read_encounter_appointment_plan(actor, pet, encounter);
  assert plan->>'appointment_id' = appt::text;
  assert plan->>'appointment_version' = '3';
  assert plan#>>'{planned_procedures,0,name}' = 'Confirmed choice';
  assert plan->>'actionable' = 'true';
  assert read_encounter_appointment_plan(actor, gen_random_uuid(), encounter) is null;
  assert read_encounter_appointment_plan(actor, pet, gen_random_uuid()) is null;

  begin
    perform read_encounter_appointment_plan(gen_random_uuid(), pet, encounter);
    raise exception 'Mismatched actor was accepted';
  exception when insufficient_privilege then
    null;
  end;

  update public.clinical_encounters set status = 'signed' where id = encounter;
  assert read_encounter_appointment_plan(actor, pet, encounter)->>'actionable' = 'false';
  update public.clinical_encounters set status = 'draft' where id = encounter;
  update public.appointments set status = 'CANCELLED' where id = appt;
  assert read_encounter_appointment_plan(actor, pet, encounter)->>'actionable' = 'false';
  update public.appointments set status = 'NO_SHOW' where id = appt;
  assert read_encounter_appointment_plan(actor, pet, encounter)->>'actionable' = 'false';
  update public.appointments set status = 'COMPLETED' where id = appt;
  assert read_encounter_appointment_plan(actor, pet, encounter)->>'actionable' = 'true';
  update public.pets set archived_at = now() where id = pet;
  assert read_encounter_appointment_plan(actor, pet, encounter)->>'actionable' = 'false';
  update public.pets set archived_at = null where id = pet;
  update public.appointments set address_snapshot = 'Changed clinic' where id = appt;
  assert read_encounter_appointment_plan(actor, pet, encounter)->>'actionable' = 'false';
  update public.appointments set address_snapshot = 'Synthetic clinic', version = 4 where id = appt;
  insert into public.appointment_catalog_bindings values (appt, 4, '{"planned_procedures":[]}'::jsonb);
  plan := read_encounter_appointment_plan(actor, pet, encounter);
  assert plan#>>'{planned_procedures,0,name}' = 'Confirmed choice';
  assert plan->>'actionable' = 'false';
end
$tests$;
rollback;
select 'Encounter plan RPC preserved the confirmed snapshot and checked action eligibility';
