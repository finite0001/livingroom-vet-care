-- Supplemental opening services requested by the practice. Preserve all prior
-- checklist choices. A provided service has no fee, drug or calendar side effect.
insert into public.procedures (category, name, synonyms, species, provided, sort_order) values
  ('wellness', 'Second-Opinion Exam', array['Second opinion', 'Outside records review'], 'both', true, 102),
  ('wellness', 'Additional-Pet Exam', array['Additional pet', 'Second pet exam'], 'both', true, 103),
  ('wellness', 'Teleconsult', array['Remote visit', 'Telemedicine'], 'both', true, 104),
  ('vaccines', 'DAPPL Combo', array['DAPPL', 'DAPP with leptospirosis'], 'dog', true, 105),
  ('urgent_care', 'Urgent-Care Injection', array['Antiemetic injection', 'Pain injection'], 'both', true, 106),
  ('urgent_care', 'Nonsurgical Sedation', array['Anxious pet sedation', 'Procedural sedation'], 'both', true, 107),
  ('wellness', 'Technician Appointment', array['Technician visit', 'Tech appointment'], 'both', true, 108)
on conflict (category, name) do nothing;

alter table public.appointments drop constraint appointments_visit_type_check;
alter table public.appointments add constraint appointments_visit_type_check
  check (visit_type in ('clinic', 'housecall', 'teleconsult'));
alter table public.appointments add constraint appointments_teleconsult_location_check
  check (visit_type <> 'teleconsult' or (address_snapshot is not distinct from 'Teleconsult'
    and travel_before_minutes = 0 and travel_after_minutes = 0 and resource_name is null));

-- The controlled-count module binds the two clinical_encounters categories.
-- Preserve that schema. A remote encounter uses the non-travel category plus
-- a fixed, non-sensitive location. The appointment and its immutable clinical
-- link retain the explicit teleconsult mode. Resolve the pair on every chart,
-- timeline and record release so nobody sees a physical clinic visit.
create function public.clinical_visit_mode(p_category text, p_location text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select case when p_category='clinic' and p_location='Teleconsult' then 'teleconsult' else p_category end
$$;
revoke all on function public.clinical_visit_mode(text,text) from public,anon,authenticated,service_role;

do $migration$
declare
  source text;
  anchor text;
begin
  source := pg_get_functiondef('public.save_clinical_encounter(uuid,uuid,integer,timestamptz,text,text,text,text,text,text)'::regprocedure);
  anchor := 'actor := public.clinical_require_staff();';
  if strpos(source, anchor) = 0 then raise exception 'Unexpected encounter writer'; end if;
  execute replace(source, anchor, anchor || $patch$
 if p_visit_type='teleconsult' then
   if p_location is distinct from 'Teleconsult' then
     raise exception 'Keep private joining details with the appointment' using errcode='23514';
   end if;
   p_visit_type:='clinic';
 end if;
 if p_id is not null and exists(select 1 from public.appointment_clinical_links l
   join public.clinical_encounters e on e.id=l.encounter_id
   where l.encounter_id=p_id and l.pet_id=p_pet_id
     and l.context->>'visit_type' is distinct from public.clinical_visit_mode(p_visit_type,p_location)
     and public.clinical_visit_mode(e.visit_type,e.location) is distinct from public.clinical_visit_mode(p_visit_type,p_location)) then
   raise exception 'The encounter must match the linked appointment mode' using errcode='23514';
 end if;
$patch$);

  source := pg_get_functiondef('public.prepare_appointment_dictation(uuid,uuid,uuid,integer,uuid)'::regprocedure);
  anchor := 'sid:=public.next_visit_review_session();';
  if strpos(source, anchor) = 0 then raise exception 'Unexpected encounter linkage'; end if;
  execute replace(source, anchor, $patch$
  if a.visit_type is distinct from public.clinical_visit_mode(e.visit_type,e.location) then
    raise exception 'Select a matching encounter for the appointment mode' using errcode='23514';
  end if;
  $patch$ || anchor);

  source := pg_get_functiondef('public.patient_360_timeline_internal(uuid,uuid,text[],timestamptz,text,integer)'::regprocedure);
  if strpos(source, 'trim(e.visit_type)') = 0 then raise exception 'Unexpected encounter timeline'; end if;
  execute replace(source, 'trim(e.visit_type)', 'trim(public.clinical_visit_mode(e.visit_type,e.location))');
  source := pg_get_functiondef('public.preview_record_release_v1(uuid,uuid,text,text,jsonb)'::regprocedure);
  anchor := $find$'visit_type',e.visit_type,$find$;
  if strpos(source, anchor) = 0 then raise exception 'Unexpected clinical release fields'; end if;
  execute replace(source, anchor, $patch$'visit_type',public.clinical_visit_mode(e.visit_type,e.location),$patch$);
  source := pg_get_functiondef('public.list_record_release_sources(uuid,integer)'::regprocedure);
  anchor := '||visit_type as label from public.clinical_encounters';
  if strpos(source, anchor) = 0 then raise exception 'Unexpected clinical release labels'; end if;
  execute replace(source, anchor, '||public.clinical_visit_mode(visit_type,location) as label from public.clinical_encounters');
end
$migration$;

-- Validate after the existing species/version/whitelist snapshot, inside the
-- same booking transaction. A sibling has its own distinct appointment and plan.
create function public.review_appointment_services(
  p_snapshot jsonb, p_request jsonb, p_target uuid
) returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  names text[];
  surgical boolean;
  remote boolean := p_snapshot#>>'{fields,visit_type}' = 'teleconsult';
  related public.appointments;
begin
  select coalesce(array_agg(p.name), '{}'), coalesce(bool_or(p.category = 'surgery'), false)
  into names, surgical
  from jsonb_array_elements(coalesce(p_snapshot->'planned_procedures', '[]')) item
  join public.procedures p on p.id = (item->>'id')::uuid;
  if (remote and names <> array['Teleconsult']) or (not remote and 'Teleconsult' = any(names)) then
    raise exception 'A teleconsult needs its own remote booking and service' using errcode = '23514';
  end if;
  if 'DAPPL Combo' = any(names) and names && array['Leptospirosis', 'DHPP / DAPP (Distemper-Adenovirus-Parvo-Parainfluenza)'] then
    raise exception 'Review DAPPL separately from its component services' using errcode = '23514';
  end if;
  if 'Nonsurgical Sedation' = any(names) and (surgical or 'Aural Flush (Sedated Ear Cleaning)' = any(names)) then
    raise exception 'Review surgery or an included sedation separately' using errcode = '23514';
  end if;
  if lower(btrim(p_snapshot#>>'{fields,appointment_type}')) = 'additional-pet exam'
    and not ('Additional-Pet Exam' = any(names)) then
    raise exception 'Add the additional-pet service and review the other appointment' using errcode='23514';
  end if;
  if 'Additional-Pet Exam' = any(names) then
    select * into related from public.appointments
    where id = public.native_rx_uuid(p_request->'related_appointment_id')
      and id <> p_target and pet_id <> (p_snapshot#>>'{fields,pet_id}')::uuid
      and client_id = (p_snapshot#>>'{fields,client_id}')::uuid
      and status in ('SCHEDULED', 'CONFIRMED', 'COMPLETED')
    for share;
    if not found then
      raise exception 'Select a separate appointment for another pet in this household' using errcode = '23514';
    end if;
    if related.version is distinct from public.appointment_catalog_integer(p_request->'related_appointment_version',1,2147483647) then
      raise exception 'The other appointment changed. Review both visits again.' using errcode = 'PT409';
    end if;
    p_snapshot := p_snapshot || jsonb_build_object('related_appointment_id', related.id,
      'related_pet_id', related.pet_id, 'related_appointment_version', related.version);
  elsif p_request ?| array['related_appointment_id','related_appointment_version'] then
    raise exception 'Related booking requires an additional-pet exam' using errcode = '23514';
  end if;
  return p_snapshot;
end $$;
revoke all on function public.review_appointment_services(jsonb,jsonb,uuid)
  from public, anon, authenticated, service_role;

-- Preserve the existing booking locks, replay receipts and grants. Only a
-- reviewed type can open a remote visit. The standard status/revision RPC
-- continues to work with that existing frozen binding.
do $migration$
declare
  source text;
  anchor text;
begin
  source := pg_get_functiondef('public.save_appointment_before_catalog(uuid,uuid,integer,uuid,uuid,timestamptz,integer,text,public.appointment_status,uuid,text,text,integer,integer,text,text,integer[])'::regprocedure);
  anchor := $find$p_visit_type not in ('clinic','housecall')$find$;
  if strpos(source, anchor) = 0 or strpos(source, 'public.appointment_reminder_channel(') = 0 then
    raise exception 'Unexpected appointment writer or reminder pipeline';
  end if;
  execute replace(source, anchor, $patch$p_visit_type not in ('clinic','housecall','teleconsult')$patch$);

  source := pg_get_functiondef('public.validate_appointment_catalog_definition(text,jsonb)'::regprocedure);
  anchor := $find$x not in('clinic','housecall')$find$;
  if strpos(source, anchor) = 0 or strpos(source, 'end $function$') = 0 then
    raise exception 'Unexpected appointment type validator';
  end if;
  source := replace(source, anchor, $patch$x not in('clinic','housecall','teleconsult')$patch$);
  execute replace(source, 'end $function$', $patch$
 if 'teleconsult' = any(a) and (
   k <> 'type' or cardinality(a) <> 1 or v->>'resource_kind' is not null
   or (v->>'travel_before_minutes')::integer <> 0 or (v->>'travel_after_minutes')::integer <> 0
 ) then
   raise exception 'Use a dedicated remote visit type without travel or room requirements' using errcode = '23514';
 end if;
end $function$$patch$);

  source := pg_get_functiondef('public.save_appointment_catalog(uuid,uuid,uuid,integer,text,text,jsonb)'::regprocedure);
  anchor := $find$if p_action='publish' and p_kind='resource' then$find$;
  if strpos(source, anchor) = 0 or strpos(source, 'perform public.validate_appointment_catalog_definition') = 0 then
    raise exception 'Unexpected appointment catalog publication';
  end if;
  execute replace(source, anchor, $patch$
 if p_action='publish' and p_kind='type' then
   if lower(btrim(p_values#>>'{definition,name}'))='additional-pet exam' and not exists(
     select 1 from public.procedures p where p.name='Additional-Pet Exam' and p.category='wellness'
       and p.provided and p_values#>'{definition,procedure_ids}' ? p.id::text) then
     raise exception 'Include the additional-pet service in the reviewed type' using errcode='23514';
   end if;
   if lower(btrim(p_values#>>'{definition,name}'))='teleconsult'
     and not (p_values#>'{definition,visit_types}' ? 'teleconsult') then
     raise exception 'Use the remote visit mode for Teleconsult' using errcode='23514';
   end if;
   if p_values#>'{definition,visit_types}' ? 'teleconsult' then
     perform 1 from public.procedures p where p.category='wellness' and p.name='Teleconsult'
       and p.provided and p_values#>'{definition,procedure_ids}' = jsonb_build_array(p.id) for share;
     if not found then
       raise exception 'Review the offered Teleconsult service for this remote type' using errcode='23514';
     end if;
   elsif exists(select 1 from public.procedures p where p.category='wellness' and p.name='Teleconsult'
     and p_values#>'{definition,procedure_ids}' ? p.id::text) then
     raise exception 'Use the remote visit mode for Teleconsult' using errcode='23514';
   end if;
 end if;
 $patch$ || anchor);

  source := pg_get_functiondef('public.save_catalog_appointment(uuid,uuid,uuid,integer,jsonb)'::regprocedure);
  anchor := 'insert into appointment_catalog_bindings(appointment_id,appointment_version,type_version_id,resource_version_id,snapshot,actor_id)';
  if strpos(source, anchor) = 0 or strpos(source, $find$p_values - 'planned_procedures'$find$) = 0 then
    raise exception 'Unexpected planned procedure booking';
  end if;
  source := replace(source, $find$p_values - 'planned_procedures'$find$,
    $patch$p_values - 'planned_procedures' - 'related_appointment_id' - 'related_appointment_version'$patch$);
  execute replace(source, anchor, $patch$
 snapshot := public.review_appointment_services(snapshot, p_values, target);
 $patch$ || anchor);

  source := pg_get_functiondef('public.guard_appointment_catalog(public.appointments,public.appointments)'::regprocedure);
  anchor := 'if found then';
  if strpos(source, anchor) = 0 or strpos(source, 'appointment_catalog_bindings') = 0 then
    raise exception 'Unexpected catalog booking guard';
  end if;
  execute replace(source, anchor, $patch$
 if p_new.visit_type = 'teleconsult' and b.appointment_id is null then
   raise exception 'Choose a reviewed teleconsult type' using errcode = '23514';
 end if;
 if b.appointment_id is null and (p_old.id is null or p_old.appointment_type is distinct from p_new.appointment_type)
   and lower(btrim(p_new.appointment_type)) in ('teleconsult','additional-pet exam') then
   raise exception 'Use the reviewed visit type and service for this booking' using errcode='23514';
 end if;
 if found then$patch$);
end
$migration$;

-- Keep joining details out of schedule projections, appointment receipts,
-- message contexts, appointment notes and shared client documents.
-- Keep identity separate from revision uniqueness. A composite primary key
-- across these foreign keys makes PostgREST infer many-to-many paths and
-- breaks schedule and patient lookups in already deployed clients.
create table public.teleconsult_joining_details (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null references public.appointments(id) on delete restrict,
  client_id uuid not null references public.clients(id) on delete restrict,
  pet_id uuid not null references public.pets(id) on delete restrict,
  revision integer not null check (revision > 0),
  appointment_version integer not null check (appointment_version > 0),
  connection_method text not null check (connection_method in ('phone','secure_video')),
  instructions text not null check (length(btrim(instructions)) between 1 and 2000),
  actor_id uuid not null references public.profiles(id) on delete restrict,
  reviewed_at timestamptz not null default now(),
  unique (appointment_id, pet_id, client_id, revision)
);
alter table public.teleconsult_joining_details enable row level security;
revoke all on public.teleconsult_joining_details from public, anon, authenticated, service_role;
create trigger teleconsult_details_immutable before update or delete on public.teleconsult_joining_details
  for each row execute function public.guard_inquiry_history();
create trigger reject_document_capability before insert on public.teleconsult_joining_details
  for each row execute function public.reject_persisted_document_capability();

create function public.read_teleconsult_joining_details(
  p_actor_id uuid, p_appointment_id uuid, p_pet_id uuid, p_appointment_version integer
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  visit public.appointments;
  details public.teleconsult_joining_details;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  select a.* into visit from public.appointments a join public.pets p on p.id=a.pet_id and p.client_id=a.client_id
    where a.id = p_appointment_id and a.pet_id = p_pet_id and p.archived_at is null and p.deceased_at is null
    and a.visit_type = 'teleconsult' and a.version = p_appointment_version and a.status in ('SCHEDULED','CONFIRMED');
  if not found then raise exception 'Reopen this teleconsult' using errcode = 'PT409'; end if;
  select * into details from public.teleconsult_joining_details
  where appointment_id = visit.id and pet_id = visit.pet_id and client_id = visit.client_id
  order by revision desc limit 1;
  if not found then return null; end if;
  return to_jsonb(details) - 'actor_id' - 'id';
end $$;

create function public.save_teleconsult_joining_details(
  p_actor_id uuid, p_appointment_id uuid, p_pet_id uuid, p_appointment_version integer,
  p_expected_revision integer, p_connection_method text, p_instructions text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  visit public.appointments;
  details public.teleconsult_joining_details;
begin
  perform pg_advisory_xact_lock(73260123);
  perform public.care_eligibility_lock();
  select a.* into visit from public.appointments a join public.pets p on p.id=a.pet_id and p.client_id=a.client_id
    where a.id = p_appointment_id and a.pet_id = p_pet_id and p.archived_at is null and p.deceased_at is null
    and a.visit_type = 'teleconsult' and a.version = p_appointment_version and a.status in ('SCHEDULED','CONFIRMED')
    for update of a;
  if not found then raise exception 'Reopen this teleconsult' using errcode = 'PT409'; end if;
  select * into details from public.teleconsult_joining_details
  where appointment_id = visit.id and pet_id = visit.pet_id and client_id = visit.client_id
  order by revision desc limit 1;
  if details.revision = p_expected_revision + 1 and details.actor_id = actor
    and details.appointment_version = visit.version and details.connection_method = p_connection_method
    and details.instructions = btrim(p_instructions) then
    return to_jsonb(details) - 'actor_id' - 'id';
  end if;
  if coalesce(details.revision, 0) is distinct from p_expected_revision then
    raise exception 'Joining instructions changed. Refresh before editing.' using errcode = 'PT409';
  end if;
  insert into public.teleconsult_joining_details
    (appointment_id, client_id, pet_id, revision, appointment_version, connection_method, instructions, actor_id)
  values (visit.id, visit.client_id, visit.pet_id, p_expected_revision + 1, visit.version, p_connection_method,
    public.native_rx_text(to_jsonb(btrim(p_instructions)), 2000), actor)
  returning * into details;
  return to_jsonb(details) - 'actor_id' - 'id';
end $$;
revoke all on function public.read_teleconsult_joining_details(uuid,uuid,uuid,integer),
  public.save_teleconsult_joining_details(uuid,uuid,uuid,integer,integer,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.read_teleconsult_joining_details(uuid,uuid,uuid,integer),
  public.save_teleconsult_joining_details(uuid,uuid,uuid,integer,integer,text,text) to authenticated;

-- Existing appointment policies continue to cover clinic visits only. Home
-- and virtual delivery start off independently for both channels. Preserve the
-- appointment job kind, eligibility checks, dispatch and CloudTalk gates.
alter table public.reminder_automation_policies drop constraint reminder_automation_policies_source_kind_check;
alter table public.reminder_automation_policies add constraint reminder_automation_policies_source_kind_check
  check(source_kind in ('appointment','housecall','teleconsult','vaccine','lab','care_plan'));

create function public.appointment_reminder_policy_source(p_visit_type text)
returns text language sql immutable strict set search_path = public, pg_temp as $$
  select case p_visit_type when 'clinic' then 'appointment'
    when 'housecall' then 'housecall' when 'teleconsult' then 'teleconsult' end
$$;
revoke all on function public.appointment_reminder_policy_source(text)
  from public, anon, authenticated, service_role;

-- Location-specific wording also needs a human review. Catch common copied
-- arrival instructions and meeting links in either the subject or the body.
create function public.appointment_reminder_wording_ok(p_source text, p_body text, p_subject text)
returns boolean language sql immutable strict set search_path = public, pg_temp as $$
  select strpos(p_body, '{{care_name}}') > 0
    and (p_source = 'appointment' or (p_body || ' ' || p_subject) !~*
      '(https?://|www[.]|\mcome[[:space:]]+(to|in)\M|\mvisit[[:space:]]+us\M|\mat[[:space:]]+(the|our)[[:space:]]+(clinic|office|practice)\M|\min[- ](clinic|office|person)\M|spruce[[:space:]]+st)')
    and (p_source = 'teleconsult' or (p_body || ' ' || p_subject) !~* '(teleconsult|video[- ]visit|virtual[- ]visit)')
    and (p_source = 'housecall' or (p_body || ' ' || p_subject) !~* '(house[- ]?call|home[- ]visit)')
$$;
revoke all on function public.appointment_reminder_wording_ok(text,text,text)
  from public, anon, authenticated, service_role;

create function public.render_appointment_reminder(
  p_visit public.appointments, p_patient_name text, p_wording text
) returns text language plpgsql stable strict set search_path = public, pg_temp as $$
declare
  local_visit timestamp := p_visit.scheduled_at at time zone 'America/Denver';
  label text;
  result text := '';
  part record;
begin
  if p_visit.visit_type in ('teleconsult','housecall') then
    -- No freeform visit reason, home address, or private joining details.
    label := case when p_visit.visit_type = 'teleconsult' then 'Teleconsult' else 'House call' end
      || ' · ' || to_char(local_visit, 'YYYY-MM-DD HH24:MI') || ' America/Denver';
  elsif p_visit.visit_type = 'clinic' then
    label := p_visit.appointment_type || ' · ' || to_char(local_visit, 'YYYY-MM-DD HH24:MI')
      || ' America/Denver · ' || p_visit.address_snapshot;
  else
    return null;
  end if;
  for part in select m[1] token from regexp_matches(p_wording,
    '(\{\{patient_name\}\}|\{\{care_name\}\}|\{\{due_date\}\}|[^{}]+)', 'g') m
  loop
    result := result || case part.token when '{{patient_name}}' then p_patient_name
      when '{{care_name}}' then label when '{{due_date}}' then local_visit::date::text else part.token end;
  end loop;
  return result;
end $$;
revoke all on function public.render_appointment_reminder(public.appointments,text,text)
  from public, anon, authenticated, service_role;

do $reminders$
declare
  source text;
  start_render integer;
  end_render integer;
begin
  source := pg_get_functiondef('public.reminder_scheduler_candidates_internal()'::regprocedure);
  if strpos(source, $find$p.source_kind='appointment' and ar.channel=p.channel$find$) = 0
    or strpos(source, 'a.version=ar.appointment_version') = 0 then
    raise exception 'Unexpected appointment reminder queue';
  end if;
  source := replace(source, $find$p.source_kind='appointment' and ar.channel=p.channel$find$,
    $patch$p.source_kind in ('appointment','housecall','teleconsult') and ar.channel=p.channel$patch$);
  execute replace(source, 'a.version=ar.appointment_version',
    $patch$a.version=ar.appointment_version and p.source_kind=public.appointment_reminder_policy_source(a.visit_type)
      and public.appointment_reminder_wording_ok(p.source_kind,t.body,p.subject)$patch$);

  source := pg_get_functiondef('public.reminder_delivery_context(text,uuid,uuid)'::regprocedure);
  start_render := strpos(source, 'care_name=a.appointment_type');
  end_render := strpos(source, 'else return null;end if;' || chr(10) || ' if p.id is null');
  if start_render = 0 or end_render <= start_render
    or strpos(source, $find$policy.source_kind<>'appointment'$find$) = 0
    or strpos(source, 'public.communication_is_suppressed(') = 0
    or strpos(source, 'public.care_eligibility_lock()') = 0 then
    raise exception 'Unexpected guarded appointment reminder context';
  end if;
  source := left(source, start_render-1) || $patch$
  if policy.source_kind is distinct from public.appointment_reminder_policy_source(a.visit_type)
    or public.appointment_reminder_wording_ok(policy.source_kind,t.body,policy.subject) is not true
    then return null; end if;
  body := public.render_appointment_reminder(a, p.name, t.body);
  if body is null then return null; end if;
 $patch$ || substr(source, end_render);
  execute replace(source, $find$policy.source_kind<>'appointment'$find$,
    $patch$policy.source_kind not in ('appointment','housecall','teleconsult')$patch$);

  source := pg_get_functiondef('public.save_reminder_automation_policy(uuid,integer,text,text,uuid,integer,text,boolean,text)'::regprocedure);
  if strpos(source, 'if r.id is null then insert into public.reminder_automation_policies') = 0 then
    raise exception 'Unexpected reminder policy writer';
  end if;
  execute replace(source, 'if r.id is null then insert into public.reminder_automation_policies', $patch$
 if p_source_kind in ('appointment','housecall','teleconsult') and p_enabled then
   if public.appointment_reminder_wording_ok(p_source_kind,t.body,coalesce(p_subject,'')) is not true then
     raise exception 'Include {{care_name}} and review the wording and subject for this visit location' using errcode='23514';
   end if;
   if exists(select 1 from public.reminder_automation_policies other
     where other.source_kind in ('appointment','housecall','teleconsult') and other.source_kind<>p_source_kind
       and other.message_template_id=t.id and other.enabled) then
     raise exception 'Choose separate reviewed wording for each visit location' using errcode='23514';
   end if;
 end if;
 if r.id is null then insert into public.reminder_automation_policies$patch$);
end
$reminders$;

-- This read-only projection works before a job's lead time, without creating
-- any queue entry. It deliberately omits the recipient and staff-only fields.
create function public.preview_appointment_reminders(
  p_actor_id uuid, p_appointment_id uuid, p_pet_id uuid, p_appointment_version integer
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  a public.appointments;
  pet public.pets;
  client public.clients;
  jobs jsonb;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  select * into a from public.appointments
    where id = p_appointment_id and pet_id = p_pet_id and version = p_appointment_version;
  if not found then raise exception 'Reopen the current appointment' using errcode = 'PT409'; end if;
  select * into pet from public.pets where id = a.pet_id and client_id = a.client_id;
  if not found then raise exception 'Review this household and patient' using errcode = 'PT409'; end if;
  select * into strict client from public.clients where id = a.client_id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', ar.id, 'remind_at', ar.remind_at, 'channel', ar.channel, 'status', ar.status,
    'delivery', case when review.blocked then 'blocked' else outbound.state end,
    'subject', case when not review.blocked then coalesce(outbound.subject, policy.subject) end,
    'body', case when not review.blocked then coalesce(outbound.body, rendered.body) end,
    'eligibility', case
      when review.blocked then 'blocked'
      when ar.status = 'SKIPPED' or a.status not in ('SCHEDULED','CONFIRMED') or a.scheduled_at <= now() then 'inactive'
      when pet.archived_at is not null or pet.deceased_at is not null or not public.is_active_staff(a.updated_by) then 'inactive'
      when ar.channel='SMS' and exists(select 1 from public.clients other where other.id <> client.id
        and public.communication_recipient('SMS',other.primary_phone)=recipient.value) then 'shared_phone'
      when recipient.value is null or public.communication_is_suppressed(ar.channel,recipient.value,client.id) then 'suppressed'
      when policy.id is null or not policy.enabled then 'policy_off'
      when t.id is null or not public.is_active_staff(policy.approved_by) or not public.is_active_staff(t.updated_by)
        or nullif(rendered.body,'') is null or (ar.channel='SMS' and length(rendered.body)>1600) then 'wording'
      else 'eligible' end
    ) order by ar.remind_at), '[]') into jobs
  from public.appointment_reminders ar
  left join public.reminder_automation_policies policy on policy.channel=ar.channel
    and policy.source_kind=public.appointment_reminder_policy_source(a.visit_type)
  left join public.care_message_templates t on t.id=policy.message_template_id
    and t.version=policy.message_template_version and t.active and upper(t.channel)=ar.channel
    and public.appointment_reminder_wording_ok(policy.source_kind,t.body,policy.subject)
  left join public.reminder_outbox_links link on link.job_kind='appointment' and link.job_id=ar.id
  left join public.communication_outbox outbound on outbound.id=link.outbox_id
  -- An old outbox item might predate the dedicated house-call policy.
  -- Never present superseded wording as the pending message for this visit.
  cross join lateral (select link.job_id is not null and (
    link.invalidated_at is not null or link.state='blocked'
    or (outbound.state in ('pending','claimed') and outbound.attempt_started_at is null
      and (policy.id is distinct from link.policy_id or policy.version is distinct from link.policy_version
        or policy.enabled is not true or t.id is null))
  ) as blocked) review
  cross join lateral (select public.render_appointment_reminder(a,pet.name,t.body) as body) rendered
  cross join lateral (select public.communication_recipient(ar.channel,
    case when ar.channel='EMAIL' then client.primary_email else client.primary_phone end) as value) recipient
  where ar.appointment_id=a.id and ar.appointment_version=a.version;
  return jsonb_build_object('appointment_id',a.id,'appointment_version',a.version,'pet_id',pet.id,
    'offsets',a.reminder_offsets,'jobs', jobs);
end $$;
revoke all on function public.preview_appointment_reminders(uuid,uuid,uuid,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.preview_appointment_reminders(uuid,uuid,uuid,integer) to authenticated;

-- Manual test guide decisions are independent of the provider-account and
-- result-source reviews. Each link on an order points at one immutable review.
create table public.lab_test_mapping_versions (
  id uuid primary key,
  procedure_id uuid not null references public.procedures(id) on delete restrict,
  procedure_version integer not null check (procedure_version > 0),
  route text not null check (route in ('antech', 'in_house')),
  species text not null check (species in ('dog','cat','both')),
  revision integer not null check (revision > 0),
  active boolean not null,
  code text not null check (length(btrim(code)) between 1 and 80),
  test_name text not null check (test_name=btrim(test_name) and length(test_name) between 1 and 160),
  specimen_reference text not null check (length(btrim(specimen_reference)) between 1 and 500),
  turnaround text not null check (length(btrim(turnaround)) between 1 and 200),
  components text not null check (length(btrim(components)) between 1 and 1000),
  billing_note text not null check (length(btrim(billing_note)) between 1 and 500),
  review_note text not null check (length(btrim(review_note)) between 1 and 500),
  actor_id uuid not null references public.profiles(id) on delete restrict,
  reviewed_at timestamptz not null default now(),
  unique (procedure_id, route, species, revision)
);
create table public.lab_order_test_mappings (
  lab_order_id uuid primary key references public.patient_lab_orders(id) on delete restrict,
  mapping_id uuid not null references public.lab_test_mapping_versions(id) on delete restrict,
  actor_id uuid not null references public.profiles(id) on delete restrict,
  request_hash bytea not null check (octet_length(request_hash) = 32),
  recorded_at timestamptz not null default now()
);
alter table public.lab_test_mapping_versions enable row level security;
alter table public.lab_order_test_mappings enable row level security;
revoke all on public.lab_test_mapping_versions, public.lab_order_test_mappings
  from public, anon, authenticated, service_role;
create trigger lab_test_mapping_immutable before update or delete on public.lab_test_mapping_versions
  for each row execute function public.guard_inquiry_history();
create trigger reject_document_capability before insert on public.lab_test_mapping_versions
  for each row execute function public.reject_persisted_document_capability();
create trigger lab_order_mapping_immutable before update or delete on public.lab_order_test_mappings
  for each row execute function public.guard_inquiry_history();

-- A mapped order remains tied to the original reviewed code and specimen
-- throughout collection, corrections and result entry, even after retirement.
create function public.guard_mapped_lab_order_name()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists(select 1 from public.lab_order_test_mappings where lab_order_id=old.id) then
    raise exception 'This order uses a reviewed test. Create a separate order for a different test.' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function public.guard_mapped_lab_order_name() from public, anon, authenticated, service_role;
create trigger preserve_mapped_lab_order_name before update of test_name on public.patient_lab_orders
  for each row when (old.test_name is distinct from new.test_name)
  execute function public.guard_mapped_lab_order_name();

create function public.review_lab_test_mapping(
  p_actor_id uuid, p_id uuid, p_procedure_id uuid, p_procedure_version integer,
  p_expected_revision integer, p_attest boolean, p_fields jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor uuid := public.appointment_catalog_reviewer();
  prior public.lab_test_mapping_versions;
  item public.procedures;
  fields public.lab_test_mapping_versions;
begin
  if actor is distinct from p_actor_id then raise exception 'Matched reviewer required' using errcode = '42501'; end if;
  perform public.native_rx_keys(p_fields, array['route','species','active','code','test_name',
    'specimen_reference','turnaround','components','billing_note','review_note']);
  if p_id is null or p_attest is distinct from true or p_expected_revision is null or p_expected_revision < 0
    or jsonb_typeof(p_fields->'active') is distinct from 'boolean'
    or exists(select 1 from jsonb_each(p_fields - 'active') where jsonb_typeof(value) <> 'string') then
    raise exception 'Review the test guide and mapping before saving' using errcode = '23514';
  end if;
  fields := jsonb_populate_record(null::public.lab_test_mapping_versions, p_fields);
  select * into item from public.procedures where id = p_procedure_id
    and category = 'diagnostics' and subcategory = 'laboratory' for update;
  if not found or item.version is distinct from p_procedure_version
    or (fields.active and not item.provided) or item.species not in ('both', fields.species) then
    raise exception 'Review this laboratory procedure and species again' using errcode = 'PT409';
  end if;
  select * into prior from public.lab_test_mapping_versions
    where procedure_id = item.id and route = fields.route and species = fields.species
    order by revision desc limit 1;
  if prior.id = p_id and prior.actor_id = actor and prior.revision = p_expected_revision + 1
    and prior.procedure_version = p_procedure_version and to_jsonb(prior) @> p_fields then
    return to_jsonb(prior);
  end if;
  if coalesce(prior.revision,0) <> p_expected_revision or (not fields.active and prior.id is null) then
    raise exception 'Test mapping changed. Refresh before reviewing.' using errcode = 'PT409';
  end if;
  insert into public.lab_test_mapping_versions
    (id, procedure_id, procedure_version, route, species, revision, active, code, test_name,
      specimen_reference, turnaround, components, billing_note, review_note, actor_id)
  values (p_id, item.id, item.version, fields.route, fields.species, p_expected_revision + 1,
    fields.active, fields.code, fields.test_name, fields.specimen_reference,
    fields.turnaround, fields.components, fields.billing_note, fields.review_note, actor)
  returning * into prior;
  return to_jsonb(prior);
end $$;

create function public.list_lab_test_mappings(
  p_actor_id uuid, p_pet_id uuid default null, p_order_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  species_name text;
  result jsonb;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  if p_order_id is not null then
    if not exists(select 1 from public.patient_lab_orders where id = p_order_id and pet_id = p_pet_id)
      then raise exception 'Order unavailable for this patient' using errcode = '42501'; end if;
    select jsonb_agg(to_jsonb(m)) into result from public.lab_order_test_mappings link
      join public.lab_test_mapping_versions m on m.id = link.mapping_id
      where link.lab_order_id = p_order_id;
    return coalesce(result, '[]');
  end if;
  if p_pet_id is not null then
    select lower(btrim(species)) into species_name from public.pets
      where id = p_pet_id and archived_at is null and deceased_at is null;
    if not found or species_name is null or species_name not in ('dog','cat') then return '[]'; end if;
  end if;
  select coalesce(jsonb_agg(to_jsonb(m) order by m.test_name, m.route, m.species), '[]') into result
  from (
    select distinct on (procedure_id,route,species) v.* from public.lab_test_mapping_versions v
    order by procedure_id,route,species,revision desc
  ) m join public.procedures p on p.id = m.procedure_id
  where p_pet_id is null or (m.active and p.provided and p.version = m.procedure_version
    and m.species in ('both', species_name));
  return result;
end $$;

create function public.create_mapped_lab_order(
  p_actor_id uuid, p_pet_id uuid, p_order_id uuid, p_mapping_id uuid, p_values jsonb, p_plan jsonb
) returns public.patient_lab_orders language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  mapping public.lab_test_mapping_versions;
  link public.lab_order_test_mappings;
  saved public.patient_lab_orders;
  fingerprint bytea := sha256(convert_to(jsonb_build_array(p_pet_id,p_mapping_id,p_values,p_plan)::text, 'UTF8'));
begin
  if p_order_id is null or p_pet_id is null or p_mapping_id is null or jsonb_typeof(p_values) is distinct from 'object' then
    raise exception 'Select a patient and reviewed test' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(73260123);
  perform public.care_eligibility_lock();
  perform pg_advisory_xact_lock(hashtextextended(p_order_id::text, 11));
  select * into link from public.lab_order_test_mappings where lab_order_id = p_order_id;
  if found then
    select * into saved from public.patient_lab_orders where id = p_order_id and pet_id = p_pet_id and version = 1;
    if not found or link.actor_id <> actor or link.request_hash <> fingerprint then
      raise exception 'Mapped order changed. Open the saved order.' using errcode = 'PT409';
    end if;
    return saved;
  end if;
  if exists(select 1 from public.patient_lab_orders where id = p_order_id) then
    raise exception 'This lab order already exists' using errcode = 'PT409';
  end if;
  select m.* into mapping from public.lab_test_mapping_versions m
    join public.procedures p on p.id=m.procedure_id and p.provided and p.version=m.procedure_version
    join public.pets pet on pet.id=p_pet_id and pet.archived_at is null and pet.deceased_at is null
      and lower(btrim(pet.species)) in ('dog','cat') and m.species in ('both',lower(btrim(pet.species)))
    where m.id=p_mapping_id and m.active for share of p;
  if not found or exists(select 1 from public.lab_test_mapping_versions next
    where next.procedure_id = mapping.procedure_id and next.route = mapping.route and next.species = mapping.species
      and next.revision > mapping.revision) then
    raise exception 'Refresh eligible tests and review the current mapping' using errcode = 'PT409';
  end if;
  if mapping.test_name is distinct from p_values->>'test_name' then
    raise exception 'Use the reviewed test name for this mapping' using errcode = '23514';
  end if;
  if p_plan is null then
    saved := public.save_patient_lab_order(p_order_id, p_pet_id, null, p_values, '');
  else
    perform public.native_rx_keys(p_plan,array['appointment_id','encounter_id','procedure_id','procedure_version']);
    if public.native_rx_uuid(p_plan->'procedure_id') <> mapping.procedure_id
      or public.appointment_catalog_integer(p_plan->'procedure_version',1,2147483647) <> mapping.procedure_version then
      raise exception 'The planned procedure must match the reviewed test' using errcode = '23514';
    end if;
    saved := public.create_lab_order_from_procedure(actor, p_pet_id, p_order_id,
      public.native_rx_uuid(p_plan->'encounter_id'), public.native_rx_uuid(p_plan->'appointment_id'),
      mapping.procedure_id, mapping.procedure_version, p_values);
  end if;
  insert into public.lab_order_test_mappings(lab_order_id,mapping_id,actor_id,request_hash)
    values(saved.id,mapping.id,actor,fingerprint);
  return saved;
end $$;

revoke all on function public.review_lab_test_mapping(uuid,uuid,uuid,integer,integer,boolean,jsonb),
  public.list_lab_test_mappings(uuid,uuid,uuid), public.create_mapped_lab_order(uuid,uuid,uuid,uuid,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.review_lab_test_mapping(uuid,uuid,uuid,integer,integer,boolean,jsonb),
  public.list_lab_test_mappings(uuid,uuid,uuid), public.create_mapped_lab_order(uuid,uuid,uuid,uuid,jsonb,jsonb)
  to authenticated;
