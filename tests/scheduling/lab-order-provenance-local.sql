-- Run in an empty, isolated PostgreSQL database.
begin;
create role anon;
create role authenticated;
create role service_role;

create table public.profiles (id uuid primary key);
create table public.pets (id uuid primary key);
create table public.clinical_encounters (id uuid primary key, pet_id uuid not null, status text not null);
create table public.appointments (id uuid primary key, scheduled_at timestamptz not null);
create table public.procedures (id uuid primary key, category text not null, subcategory text);
create table public.patient_lab_orders (id uuid primary key, pet_id uuid not null, version integer default 1, test_name text not null);
create function public.guard_inquiry_history() returns trigger language plpgsql as $$
begin raise exception 'History is immutable' using errcode = '23514'; end
$$;
create function public.care_eligibility_lock() returns void language sql as $$
  select pg_advisory_xact_lock(73260124)
$$;
create function public.clinical_dictation_actor(p_actor_id uuid) returns uuid language plpgsql as $$
begin
  if p_actor_id is distinct from nullif(current_setting('test.lab_actor', true), '')::uuid then
    raise exception 'Actor mismatch' using errcode = '42501';
  end if;
  return p_actor_id;
end
$$;
create function public.read_encounter_appointment_plan(p_actor_id uuid, p_pet_id uuid, p_encounter_id uuid) returns jsonb language sql as $$
  select jsonb_set(current_setting('test.lab_plan', true)::jsonb, '{actionable}', to_jsonb(status = 'draft'))
  from public.clinical_encounters where id = p_encounter_id and pet_id = p_pet_id
$$;
create function public.save_patient_lab_order(p_id uuid,p_pet_id uuid,p_expected_version integer,p_values jsonb,p_correction_reason text)
returns public.patient_lab_orders language sql as $$
  insert into public.patient_lab_orders(id,pet_id,test_name) values(p_id,p_pet_id,p_values->>'test_name') returning *
$$;

\ir ../../supabase/migrations/20261211020000_lab_order_procedure_provenance.sql

do $test$
declare
  actor uuid := gen_random_uuid();
  pet uuid := gen_random_uuid();
  other_pet uuid := gen_random_uuid();
  encounter uuid := gen_random_uuid();
  appointment uuid := gen_random_uuid();
  item uuid := gen_random_uuid();
  other_item uuid := gen_random_uuid();
  rollback_item uuid := gen_random_uuid();
  order_id uuid := gen_random_uuid();
  rollback_order uuid := gen_random_uuid();
  request jsonb := '{"test_name":"Staff edited chemistry panel"}';
  result public.patient_lab_orders;
  evidence jsonb;
begin
  assert not has_table_privilege('authenticated','public.lab_order_procedure_links','SELECT');
  assert not has_table_privilege('service_role','public.lab_order_procedure_links','INSERT');
  assert not has_function_privilege('anon','public.create_lab_order_from_procedure(uuid,uuid,uuid,uuid,uuid,uuid,integer,jsonb)','EXECUTE');
  perform set_config('test.lab_actor', actor::text, true);
  perform set_config('test.lab_plan', jsonb_build_object('appointment_id', appointment, 'appointment_version', 4,
    'planned_procedures', jsonb_build_array(
      jsonb_build_object('id', item, 'version', 2, 'name', 'Original chemistry panel'),
      jsonb_build_object('id', other_item, 'version', 1, 'name', 'Vaccine'),
      jsonb_build_object('id', rollback_item, 'version', 1, 'name', repeat('X', 201))
    ))::text, true);
  insert into public.profiles values(actor);
  insert into public.pets values(pet), (other_pet);
  insert into public.clinical_encounters values(encounter, pet, 'draft');
  insert into public.appointments values(appointment, '2026-12-14 15:00:00Z');
  insert into public.procedures values(item, 'diagnostics','laboratory'), (other_item,'vaccines',null), (rollback_item,'diagnostics','laboratory');

  begin
    perform public.create_lab_order_from_procedure(gen_random_uuid(), pet, order_id, encounter, appointment, item, 2, request);
    raise exception 'Actor mismatch accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.create_lab_order_from_procedure(actor, other_pet, order_id, encounter, appointment, item, 2, request);
    raise exception 'Wrong patient accepted';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform public.create_lab_order_from_procedure(actor, pet, order_id, encounter, appointment, other_item, 1, request);
    raise exception 'Non-lab procedure accepted';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform public.create_lab_order_from_procedure(actor, pet, order_id, encounter, appointment, item, 1, request);
    raise exception 'Stale plan version accepted';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform public.create_lab_order_from_procedure(actor, pet, rollback_order, encounter, appointment, rollback_item, 1, request);
    raise exception 'Invalid snapshot accepted';
  exception when check_violation then null;
  end;
  assert not exists (select 1 from public.patient_lab_orders where id = rollback_order);

  result := public.create_lab_order_from_procedure(actor, pet, order_id, encounter, appointment, item, 2, request);
  assert result.id = order_id and result.version = 1 and result.test_name = 'Staff edited chemistry panel';
  evidence := public.read_lab_order_procedure_link(actor, pet, order_id);
  assert evidence->>'procedure_name' = 'Original chemistry panel';
  assert evidence->>'appointment_version' = '4';
  assert evidence->>'appointment_id' = appointment::text;
  assert not evidence ? 'request_hash';
  assert evidence = public.read_lab_order_procedure_link(actor, pet, null, encounter, item);
  assert public.read_lab_order_procedure_link(actor, other_pet, order_id) is null;
  begin
    perform public.create_lab_order_from_procedure(actor, pet, gen_random_uuid(), encounter, appointment, item, 2, request);
    raise exception 'Duplicate lab order accepted';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform public.create_lab_order_from_procedure(actor, pet, order_id, encounter, appointment, item, 2, '{"test_name":"Different payload"}');
    raise exception 'Different replay accepted';
  exception when sqlstate 'PT409' then null;
  end;

  update public.clinical_encounters set status = 'signed' where id = encounter;
  assert (public.create_lab_order_from_procedure(actor, pet, order_id, encounter, appointment, item, 2, request)).id = order_id;
  begin
    perform public.create_lab_order_from_procedure(actor, pet, gen_random_uuid(), encounter, appointment, rollback_item, 1, request);
    raise exception 'Signed encounter accepted new order';
  exception when sqlstate 'PT409' then null;
  end;
  update public.patient_lab_orders set version = 2, test_name = 'Corrected label' where id = order_id;
  assert public.read_lab_order_procedure_link(actor, pet, order_id) = evidence;
  begin
    perform public.create_lab_order_from_procedure(actor, pet, order_id, encounter, appointment, item, 2, request);
    raise exception 'Outdated replay returned a changed order';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    delete from public.lab_order_procedure_links where lab_order_id = order_id;
    raise exception 'Booking evidence was editable';
  exception when check_violation then null;
  end;
  assert (select count(*) from public.patient_lab_orders) = 1;
end
$test$;
rollback;
select 'Lab provenance verified for exact retry, historical visibility, scope and atomic rollback';
