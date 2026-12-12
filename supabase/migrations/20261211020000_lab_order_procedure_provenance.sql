-- Keep the original appointment plan on the order without changing legacy lab RPCs.
create table public.lab_order_procedure_links (
  lab_order_id uuid primary key references public.patient_lab_orders(id) on delete restrict,
  pet_id uuid not null references public.pets(id) on delete restrict,
  encounter_id uuid not null references public.clinical_encounters(id) on delete restrict,
  appointment_id uuid not null references public.appointments(id) on delete restrict,
  appointment_version integer not null check (appointment_version > 0),
  scheduled_at timestamptz not null,
  procedure_id uuid not null references public.procedures(id) on delete restrict,
  procedure_version integer not null check (procedure_version > 0),
  procedure_name text not null check (length(trim(procedure_name)) between 1 and 200),
  actor_id uuid not null references public.profiles(id) on delete restrict,
  request_hash bytea not null check (octet_length(request_hash) = 32),
  linked_at timestamptz not null default now(),
  unique (encounter_id, procedure_id)
);

alter table public.lab_order_procedure_links enable row level security;
revoke all on public.lab_order_procedure_links from public, anon, authenticated, service_role;
create trigger lab_order_procedure_link_immutable before update or delete on public.lab_order_procedure_links
  for each row execute function public.guard_inquiry_history();

create function public.read_lab_order_procedure_link(
  p_actor_id uuid, p_pet_id uuid, p_order_id uuid default null,
  p_encounter_id uuid default null, p_procedure_id uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  evidence public.lab_order_procedure_links;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  if p_pet_id is null or
    not ((p_order_id is not null and p_encounter_id is null and p_procedure_id is null)
      or (p_order_id is null and p_encounter_id is not null and p_procedure_id is not null)) then
    raise exception 'Choose one lab order or planned lab' using errcode = '23514';
  end if;
  if p_order_id is not null then
    select * into evidence from public.lab_order_procedure_links
    where pet_id = p_pet_id and lab_order_id = p_order_id;
  else
    select * into evidence from public.lab_order_procedure_links
    where pet_id = p_pet_id and encounter_id = p_encounter_id and procedure_id = p_procedure_id;
  end if;
  if not found then return null; end if;
  return to_jsonb(evidence) - 'request_hash';
end
$$;

create function public.create_lab_order_from_procedure(
  p_actor_id uuid, p_pet_id uuid, p_order_id uuid, p_encounter_id uuid,
  p_appointment_id uuid, p_procedure_id uuid, p_procedure_version integer, p_values jsonb
) returns public.patient_lab_orders
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  plan jsonb;
  item jsonb;
  evidence public.lab_order_procedure_links;
  order_row public.patient_lab_orders;
  visit_at timestamptz;
  request_hash bytea;
begin
  if p_pet_id is null or p_order_id is null or p_encounter_id is null or p_appointment_id is null
    or p_procedure_id is null or p_procedure_version is null or p_procedure_version < 1
    or jsonb_typeof(p_values) is distinct from 'object' then
    raise exception 'A reviewed planned lab and order are required' using errcode = '23514';
  end if;

  -- Match the order used by the existing appointment and patient eligibility gates.
  perform pg_advisory_xact_lock(73260123);
  perform public.care_eligibility_lock();
  perform pg_advisory_xact_lock(hashtextextended(p_order_id::text, 11));
  request_hash := sha256(convert_to(p_values::text, 'UTF8'));

  select * into evidence from public.lab_order_procedure_links where lab_order_id = p_order_id;
  if found then
    if row(evidence.actor_id, evidence.pet_id, evidence.encounter_id, evidence.appointment_id,
           evidence.procedure_id, evidence.procedure_version, evidence.request_hash)
      is distinct from row(actor, p_pet_id, p_encounter_id, p_appointment_id,
                           p_procedure_id, p_procedure_version, request_hash) then
      raise exception 'This lab order request differs from saved work' using errcode = 'PT409';
    end if;
    select * into order_row from public.patient_lab_orders
    where id = p_order_id and pet_id = p_pet_id for share;
    if not found or order_row.version <> 1 then
      raise exception 'The lab order has changed. Reopen the saved order.' using errcode = 'PT409';
    end if;
    return order_row;
  end if;
  if exists (select 1 from public.patient_lab_orders where id = p_order_id)
    or exists (select 1 from public.lab_order_procedure_links
               where encounter_id = p_encounter_id and procedure_id = p_procedure_id) then
    raise exception 'Open the existing lab order for this procedure' using errcode = 'PT409';
  end if;

  -- Signing the encounter must serialize with creating a new linked order.
  perform 1 from public.clinical_encounters
  where id = p_encounter_id and pet_id = p_pet_id for share;
  if not found then
    raise exception 'The planned lab does not belong to this patient' using errcode = 'PT409';
  end if;
  plan := public.read_encounter_appointment_plan(actor, p_pet_id, p_encounter_id);
  if plan is null or plan->>'actionable' is distinct from 'true'
    or (plan->>'appointment_id')::uuid is distinct from p_appointment_id then
    raise exception 'The appointment plan changed. Reopen the encounter and review it.' using errcode = 'PT409';
  end if;

  select entry into item from jsonb_array_elements(plan->'planned_procedures') as entries(entry)
    where (entry->>'id')::uuid = p_procedure_id and (entry->>'version')::integer = p_procedure_version;
  if not found or not exists (select 1 from public.procedures where id = p_procedure_id
    and category = 'diagnostics' and subcategory = 'laboratory') then
    raise exception 'The procedure is not a laboratory item on this appointment plan' using errcode = 'PT409';
  end if;

  select scheduled_at into strict visit_at from public.appointments where id = p_appointment_id;
  order_row := public.save_patient_lab_order(p_order_id, p_pet_id, null, p_values, '');
  insert into public.lab_order_procedure_links (
    lab_order_id, pet_id, encounter_id, appointment_id, appointment_version, scheduled_at,
    procedure_id, procedure_version, procedure_name, actor_id, request_hash
  ) values (
    order_row.id, p_pet_id, p_encounter_id, p_appointment_id, (plan->>'appointment_version')::integer, visit_at,
    p_procedure_id, p_procedure_version, item->>'name', actor, request_hash
  );
  return order_row;
end
$$;

revoke all on function public.read_lab_order_procedure_link(uuid, uuid, uuid, uuid, uuid),
  public.create_lab_order_from_procedure(uuid, uuid, uuid, uuid, uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.read_lab_order_procedure_link(uuid, uuid, uuid, uuid, uuid),
  public.create_lab_order_from_procedure(uuid, uuid, uuid, uuid, uuid, uuid, integer, jsonb) to authenticated;
