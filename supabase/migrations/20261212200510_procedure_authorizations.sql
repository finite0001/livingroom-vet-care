-- Each approved revision covers one catalog procedure. No clinical or legal
-- text ships active. The clinic must review and publish its own wording.
create table public.procedure_authorization_terms (
  procedure_id uuid not null references public.procedures(id),
  revision integer not null check (revision > 0),
  procedure_version integer not null check (procedure_version > 0),
  consent text not null check (length(btrim(consent)) between 1 and 12000),
  waiver text check (length(btrim(waiver)) between 1 and 12000),
  liability text check (length(btrim(liability)) between 1 and 12000),
  review_note text not null check (length(btrim(review_note)) between 1 and 500),
  reviewed_by uuid not null references auth.users(id),
  reviewed_at timestamptz not null default clock_timestamp(),
  primary key (procedure_id, revision)
);

create table public.procedure_authorization_requests (
  id uuid primary key,
  appointment_id uuid not null references public.appointments(id),
  pet_id uuid not null references public.pets(id),
  client_id uuid not null references public.clients(id),
  procedure_id uuid not null,
  revision integer not null,
  foreign key (procedure_id, revision) references public.procedure_authorization_terms(procedure_id, revision),
  actor_id uuid not null references auth.users(id),
  recipient_name text not null check (length(btrim(recipient_name)) between 1 and 200),
  relationship text not null check (relationship in ('owner','authorized_agent')),
  authority_note text not null check (length(btrim(authority_note)) between 1 and 500),
  primary_confirmed boolean not null,
  scope jsonb not null,
  scope_hash text not null check (scope_hash ~ '^[a-f0-9]{64}$'),
  origin text not null check (origin ~ '^https://[a-zA-Z0-9.-]+(:[0-9]+)?$|^http://(localhost|127[.]0[.]0[.]1)(:[0-9]+)?$'),
  key_version text not null check (key_version ~ '^[a-zA-Z0-9_-]{1,40}$'),
  issued_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > issued_at and expires_at <= issued_at + interval '30 days')
);
create index procedure_authorization_visit on public.procedure_authorization_requests(appointment_id, procedure_id, issued_at desc);

-- A signed answer and any later withdrawal are separate append-only records.
create table public.procedure_authorization_decisions (
  request_id uuid primary key references public.procedure_authorization_requests(id),
  scope_hash text not null,
  signer_name text not null,
  relationship text not null check (relationship in ('owner','authorized_agent')),
  choices jsonb not null,
  approved boolean not null,
  attestation_version integer not null default 1 check (attestation_version = 1),
  signed_at timestamptz not null default clock_timestamp()
);
create table public.procedure_authorization_closures (
  request_id uuid primary key references public.procedure_authorization_requests(id),
  state text not null check (state in ('revoked','withdrawn','wrong_recipient','superseded','changed')),
  actor_id uuid references auth.users(id),
  reason text not null check (length(btrim(reason)) between 1 and 500),
  closed_at timestamptz not null default clock_timestamp(),
  check ((state in ('revoked','superseded')) = (actor_id is not null))
);

-- Freeze the evidence (or absence of a requirement) when care is completed.
-- Future form revisions cannot retroactively change the billing prerequisite.
create table public.procedure_authorization_closeouts (
  appointment_id uuid not null references public.appointments(id),
  procedure_id uuid not null references public.procedures(id),
  required boolean not null,
  visit_hash text not null check (visit_hash ~ '^[0-9a-f]{64}$'),
  approved_request_id uuid unique references public.procedure_authorization_decisions(request_id),
  completed_at timestamptz not null default clock_timestamp(),
  primary key (appointment_id,procedure_id)
);

-- The verifier is an independently domain-separated MAC relayed by staff.
-- Neither it nor the bearer token is kept in the database.
create table public.procedure_authorization_attempts (
  request_id uuid primary key references public.procedure_authorization_requests(id),
  started_at timestamptz not null,
  failures integer not null check (failures between 0 and 5)
);

create function public.guard_procedure_authorization_record()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'Procedure authorization history is immutable' using errcode='23514';
end $$;
revoke all on function public.guard_procedure_authorization_record() from public, anon, authenticated, service_role;

do $$
declare t text;
begin
  foreach t in array array['procedure_authorization_terms','procedure_authorization_requests',
    'procedure_authorization_decisions','procedure_authorization_closures','procedure_authorization_closeouts','procedure_authorization_attempts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    if t <> 'procedure_authorization_attempts' then
      execute format('create trigger immutable_record before update or delete on public.%I
        for each row execute function public.guard_procedure_authorization_record()', t);
    end if;
    if t in ('procedure_authorization_terms','procedure_authorization_requests',
             'procedure_authorization_decisions','procedure_authorization_closures') then
      execute format('create trigger reject_document_capability before insert on public.%I
        for each row execute function public.reject_persisted_document_capability()', t);
    end if;
  end loop;
end $$;

create function public.read_procedure_authorization_terms(p_actor_id uuid, p_procedure_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.clinical_dictation_actor(p_actor_id);
  return (select coalesce(jsonb_agg(to_jsonb(t) || jsonb_build_object('reviewer',p.full_name)
    order by t.revision desc), '[]'::jsonb)
    from public.procedure_authorization_terms t left join public.profiles p on p.id=t.reviewed_by
    where t.procedure_id=p_procedure_id);
end $$;

create function public.publish_procedure_authorization_terms(
  p_actor_id uuid, p_procedure_id uuid, p_procedure_version integer, p_expected_revision integer,
  p_consent text, p_waiver text, p_liability text, p_review_note text, p_confirmed boolean
) returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  current_revision integer;
begin
  if not (public.has_role(actor,'ADMIN') or public.has_role(actor,'DVM')) or p_confirmed is not true then
    raise exception 'Clinic review by an administrator or veterinarian required' using errcode='42501';
  end if;
  if coalesce(p_consent,'') !~ '[^[:space:]]' or coalesce(p_review_note,'') !~ '[^[:space:]]'
    or (p_waiver is not null and p_waiver !~ '[^[:space:]]')
    or (p_liability is not null and p_liability !~ '[^[:space:]]') then
    raise exception 'Review the wording and change note' using errcode='23514';
  end if;
  perform 1 from public.procedures where id=p_procedure_id and version=p_procedure_version and provided for update;
  if not found then raise exception 'Review the current offered procedure' using errcode='PT409'; end if;
  select coalesce(max(revision),0) into current_revision from public.procedure_authorization_terms where procedure_id=p_procedure_id;
  if current_revision is distinct from p_expected_revision then
    raise exception 'Review the newest version first' using errcode='PT409';
  end if;
  insert into public.procedure_authorization_terms
    (procedure_id,procedure_version,revision,consent,waiver,liability,review_note,reviewed_by)
    values (p_procedure_id,p_procedure_version,current_revision+1,btrim(p_consent),btrim(p_waiver),
      btrim(p_liability),btrim(p_review_note),actor);
  return current_revision+1;
end $$;

-- Derive the exact reviewed content on the server both before and after issue.
-- Keep the household/contact fingerprint private. Check-in alone preserves scope.
create function public.procedure_authorization_scope(p_appointment_id uuid, p_procedure_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp set timezone = 'UTC' as $$
declare
  a public.appointments;
  p public.pets;
  c public.clients;
  item public.procedures;
  terms public.procedure_authorization_terms;
  plan jsonb;
  estimate jsonb;
  review jsonb;
  fingerprint jsonb;
begin
  select * into a from public.appointments where id=p_appointment_id for share;
  if not found or a.status not in ('SCHEDULED','CONFIRMED','COMPLETED') then return null; end if;
  select * into p from public.pets where id=a.pet_id and client_id=a.client_id
    and archived_at is null and deceased_at is null for share;
  if not found then return null; end if;
  select * into c from public.clients where id=a.client_id for share;
  if not found then return null; end if;
  select * into item from public.procedures where id=p_procedure_id and provided
    and species in ('both',lower(btrim(p.species))) for share;
  if not found then return null; end if;
  select b.snapshot->'planned_procedures' into plan
    from public.appointment_catalog_bindings b where b.appointment_id=a.id and b.appointment_version<=a.version
    order by b.appointment_version desc limit 1;
  if (plan @> jsonb_build_array(jsonb_build_object('id',item.id,'version',item.version,'name',item.name))) is not true then
    return null;
  end if;
  select * into terms from public.procedure_authorization_terms
    where procedure_id=item.id order by revision desc limit 1;
  if not found or terms.procedure_version<>item.version then return null; end if;
  if public.has_current_procedure_estimate(a.id,item.id) then
    begin
      estimate := public.current_procedure_estimate(a.id,null,item.id,p.id,c.id);
    exception when sqlstate 'PT409' then
      -- A mismatched financial revision blocks use but leaves history readable.
      return null;
    end;
    if estimate->>'publication_id' is null then return null; end if;
    -- Approval of the estimate is separate from clinical consent.
    estimate := estimate - 'decision';
  end if;
  review := jsonb_build_object(
    'appointment_id',a.id,'scheduled_at',a.scheduled_at,'visit_type',a.visit_type,
    'pet_id',p.id,'patient_name',p.name,'species',p.species,
    'procedure_id',item.id,'procedure_name',item.name,'procedure_version',item.version,'revision',terms.revision,
    'terms',jsonb_strip_nulls(jsonb_build_object('consent',terms.consent,'waiver',terms.waiver,'liability',terms.liability)),
    'estimate',estimate);
  -- Staff edits advance the existing clinical row versions. A phone or name
  -- changed and later changed back cannot revive a prior signature or link.
  -- A retired draft can remove the estimate from view. Keep its immutable
  -- revision in the fingerprint so this cannot revive a pre-draft signature.
  fingerprint := jsonb_build_array(review,public.appointment_clinical_context(a),plan,c.version,p.version,
    (select count(*) from public.procedure_estimate_links l
      where l.appointment_id=a.id and l.procedure_id=item.id));
  return jsonb_build_object('scope',review,'scope_hash',encode(sha256(convert_to(fingerprint::text,'UTF8')),'hex'));
end $$;

-- Changing a completed booking cannot transfer its approval to a different
-- visit context. The preserved evidence still belongs to the original patient.
create function public.procedure_authorization_visit_hash(a public.appointments)
returns text language sql stable set search_path = public, pg_temp as $$
  select encode(sha256(convert_to(jsonb_build_array(public.appointment_clinical_context(a),
    (select b.snapshot->'planned_procedures' from public.appointment_catalog_bindings b
      where b.appointment_id=a.id and b.appointment_version<=a.version order by b.appointment_version desc limit 1)
  )::text,'UTF8')),'hex')
$$;

create function public.procedure_authorization_status(r public.procedure_authorization_requests)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  closed text;
  accepted boolean;
  visit public.appointments;
  current_scope jsonb;
begin
  select state into closed from public.procedure_authorization_closures where request_id=r.id;
  if found then return closed; end if;
  select approved into accepted from public.procedure_authorization_decisions where request_id=r.id;
  select * into visit from public.appointments
    where id=r.appointment_id and client_id=r.client_id and pet_id=r.pet_id for share;
  if not found or (visit.status='COMPLETED' and accepted is null) then return 'changed'; end if;
  if visit.status='COMPLETED' and accepted is true and exists(
    select 1 from public.procedure_authorization_closeouts where approved_request_id=r.id
  ) then
    if exists(select 1 from public.procedure_authorization_closeouts
      where approved_request_id=r.id and visit_hash=public.procedure_authorization_visit_hash(visit)) then
      return 'approved';
    end if;
    return 'changed';
  end if;
  if r.expires_at<=clock_timestamp() then return 'expired'; end if;
  if not public.is_active_staff(r.actor_id) then return 'changed'; end if;
  current_scope := public.procedure_authorization_scope(r.appointment_id,r.procedure_id);
  if current_scope->>'scope_hash' is distinct from r.scope_hash or current_scope->'scope' is distinct from r.scope then
    return 'changed';
  end if;
  if accepted is false then return 'declined'; end if;
  if accepted then return 'approved'; end if;
  return 'pending';
end $$;

-- Internal invoice guard. A procedure with no published requirement remains
-- independent. A signed waiver by itself can never authorize care.
create function public.procedure_authorization_ready(p_appointment_id uuid,p_procedure_id uuid)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.procedure_authorization_requests;
  a public.appointments;
  frozen public.procedure_authorization_closeouts;
begin
  select * into a from public.appointments where id=p_appointment_id for share;
  if not found or a.status not in ('SCHEDULED','CONFIRMED','COMPLETED') then return false; end if;
  if a.status='COMPLETED' then
    select * into frozen from public.procedure_authorization_closeouts
      where appointment_id=a.id and procedure_id=p_procedure_id;
    if found then
      return frozen.visit_hash=public.procedure_authorization_visit_hash(a)
        and (not frozen.required or frozen.approved_request_id is not null);
    end if;
    -- Visits completed before the clinic first configured this procedure.
    return not exists(select from public.procedure_authorization_terms
      where procedure_id=p_procedure_id and reviewed_at<=a.updated_at);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('procedure-authorization:'||p_appointment_id::text,0));
  perform 1 from public.procedures where id=p_procedure_id for share;
  if not found then return false; end if;
  if not exists(select 1 from public.procedure_authorization_terms where procedure_id=p_procedure_id) then return true; end if;
  select * into r from public.procedure_authorization_requests where appointment_id=p_appointment_id and procedure_id=p_procedure_id
    order by issued_at desc limit 1;
  return found and public.procedure_authorization_status(r)='approved';
end $$;

-- Preserve completed evidence. Material changes permanently invalidate an open
-- request, even if a phone number, scheduled time or plan is later changed back.
create function public.procedure_authorization_visit_changed()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  plan jsonb;
  prior_plan jsonb;
  proc_id uuid;
  required_form boolean;
  approval uuid;
  r public.procedure_authorization_requests;
begin
  if old.status in ('COMPLETED','CANCELLED','NO_SHOW') then return new; end if;
  if new.status<>'COMPLETED' and not exists(
    select from public.procedure_authorization_requests where appointment_id=new.id
  ) then return new; end if;
  select b.snapshot->'planned_procedures' into plan from public.appointment_catalog_bindings b
    where b.appointment_id=new.id and b.appointment_version<=new.version order by b.appointment_version desc limit 1;
  select b.snapshot->'planned_procedures' into prior_plan from public.appointment_catalog_bindings b
    where b.appointment_id=old.id and b.appointment_version<=old.version order by b.appointment_version desc limit 1;
  if new.status='COMPLETED' then
    for proc_id in select (value->>'id')::uuid from jsonb_array_elements(plan) order by value->>'id' loop
      perform 1 from public.procedures where id=proc_id for share;
      required_form:=exists(select from public.procedure_authorization_terms where procedure_id=proc_id);
      approval:=null;
      if required_form then
        select * into r from public.procedure_authorization_requests
          where appointment_id=new.id and procedure_id=proc_id order by issued_at desc limit 1;
        if found and public.procedure_authorization_status(r)='approved' then approval:=r.id; end if;
      end if;
      insert into public.procedure_authorization_closeouts(appointment_id,procedure_id,required,visit_hash,approved_request_id)
        values(new.id,proc_id,required_form,public.procedure_authorization_visit_hash(new),approval);
    end loop;
    return new;
  end if;
  if new.status not in ('CANCELLED','NO_SHOW')
      and public.appointment_clinical_context(old)=public.appointment_clinical_context(new)
      and prior_plan is not distinct from plan then return new; end if;
  insert into public.procedure_authorization_closures(request_id,state,reason)
    select q.id,'changed','Visit details or planned procedures changed'
    from public.procedure_authorization_requests q
    where q.appointment_id=new.id
      and q.expires_at>clock_timestamp()
      and not exists(select from public.procedure_authorization_decisions d where d.request_id=q.id and not d.approved)
    on conflict(request_id) do nothing;
  return new;
end $$;
revoke all on function public.procedure_authorization_visit_changed() from public,anon,authenticated,service_role;

create trigger procedure_authorization_appointment after update on public.appointments
  for each row execute function public.procedure_authorization_visit_changed();

-- Minimal immutable identifiers needed to reproduce the capability. Only the
-- reviewed SMS path and the authenticated dispenser get the full binding.
create function public.procedure_authorization_identity(r public.procedure_authorization_requests)
returns jsonb language sql stable set search_path = public, pg_temp set timezone='UTC' as $$
  select jsonb_build_object('id',r.id,'actor_id',r.actor_id,'appointment_id',r.appointment_id,'pet_id',r.pet_id,
    'client_id',r.client_id,'recipient_name',r.recipient_name,'relationship',r.relationship,
    'scope_hash',r.scope_hash,'origin',r.origin,'key_version',r.key_version,'expires_at',r.expires_at)
$$;

create function public.procedure_authorization_delivery_context(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.procedure_authorization_requests;
begin
  select * into strict r from public.procedure_authorization_requests where id=p_request_id;
  perform 1 from public.appointments where id=r.appointment_id for share;
  perform pg_advisory_xact_lock(hashtextextended('procedure-authorization:'||r.appointment_id::text,0));
  if not r.primary_confirmed or public.procedure_authorization_status(r)<>'pending' then
    raise exception 'Review the current signer and authorization' using errcode='PT409';
  end if;
  -- Delivery still requires the communication service's consent, suppression,
  -- dispatch and exact contact checks. A confirmed destination is insufficient.
  return public.procedure_authorization_identity(r);
end $$;

create function public.procedure_authorization_receipt(r public.procedure_authorization_requests, p_state text)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id',r.id,'recipient_name',r.recipient_name,'relationship',r.relationship,
    'scope',r.scope,'scope_hash',r.scope_hash,'issued_at',r.issued_at,'expires_at',r.expires_at,'status',p_state,
    'decision',(select to_jsonb(d) from public.procedure_authorization_decisions d where d.request_id=r.id))
$$;

create function public.read_procedure_authorizations(p_actor_id uuid, p_appointment_id uuid, p_pet_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a public.appointments;
  c public.clients;
  p public.pets;
  plan jsonb;
  item jsonb;
  proc_id uuid;
  planned jsonb := '[]'::jsonb;
  history jsonb := '[]'::jsonb;
  r public.procedure_authorization_requests;
  result text;
  required_form boolean;
  scope jsonb;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  select * into a from public.appointments where id=p_appointment_id and pet_id=p_pet_id for share;
  if not found then raise exception 'Review the visit and patient' using errcode='PT409'; end if;
  select * into strict c from public.clients where id=a.client_id;
  select * into strict p from public.pets where id=a.pet_id and client_id=c.id;
  select b.snapshot->'planned_procedures' into plan from public.appointment_catalog_bindings b
    where b.appointment_id=a.id and b.appointment_version<=a.version order by b.appointment_version desc limit 1;
  for item in select value from jsonb_array_elements(coalesce(plan,'[]'::jsonb)) order by value->>'id' loop
    proc_id:=(item->>'id')::uuid;
    if a.status='COMPLETED' then
      required_form:=coalesce((select f.required from public.procedure_authorization_closeouts f
        where f.appointment_id=a.id and f.procedure_id=proc_id),false);
      scope:=null;
    else
      required_form:=exists(select 1 from public.procedure_authorization_terms where procedure_id=proc_id);
      scope:=public.procedure_authorization_scope(a.id,proc_id);
    end if;
    planned:=planned || jsonb_build_array(item || jsonb_build_object(
      'required',required_form,
      'scope',scope->'scope','scope_hash',scope->'scope_hash'));
  end loop;
  for r in select * from public.procedure_authorization_requests
    where appointment_id=a.id and pet_id=p.id and client_id=c.id order by issued_at desc loop
    result:=public.procedure_authorization_status(r);
    history:=history || jsonb_build_array(public.procedure_authorization_receipt(r,result) || jsonb_build_object(
      'actor_id',r.actor_id,'issuer',(select full_name from public.profiles where id=r.actor_id),
      'primary_confirmed',r.primary_confirmed,'authority_note',r.authority_note,
      'completed_at',(select completed_at from public.procedure_authorization_closeouts where approved_request_id=r.id),
      'closure',(select to_jsonb(x) from public.procedure_authorization_closures x where request_id=r.id)));
  end loop;
  return jsonb_build_object('actor_id',p_actor_id,'appointment_id',a.id,'pet_id',p.id,'patient_name',p.name,
    'client_id',c.id,'owner_name',c.full_name,'has_primary',coalesce(btrim(c.primary_phone),'')<>'',
    'can_issue',a.status in ('SCHEDULED','CONFIRMED') and p.archived_at is null and p.deceased_at is null,
    'planned',planned,'history',history);
end $$;

create function public.issue_procedure_authorization(
  p_actor_id uuid, p_request_id uuid, p_appointment_id uuid, p_pet_id uuid, p_client_id uuid,
  p_procedure_id uuid, p_scope_hash text, p_recipient_name text, p_relationship text,
  p_authority_note text, p_primary_confirmed boolean, p_confirmed boolean, p_hours integer,
  p_origin text, p_key_version text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  a public.appointments;
  c public.clients;
  r public.procedure_authorization_requests;
  state text;
  snapshot jsonb;
  issued timestamptz;
begin
  if p_confirmed is not true or p_hours is null or p_hours not in (24,72,168,720) or
    coalesce(p_recipient_name,'') !~ '[^[:space:]]' or coalesce(p_authority_note,'') !~ '[^[:space:]]' or
    p_recipient_name ~ '[[:cntrl:]]' or p_relationship not in ('owner','authorized_agent') then
    raise exception 'Confirm signer authority and request details' using errcode='23514';
  end if;
  select * into a from public.appointments where id=p_appointment_id and pet_id=p_pet_id and client_id=p_client_id
    and status in ('SCHEDULED','CONFIRMED') for share;
  if not found then raise exception 'Review the current appointment' using errcode='PT409'; end if;
  perform pg_advisory_xact_lock(hashtextextended('procedure-authorization:'||a.id::text,0));
  snapshot:=public.procedure_authorization_scope(a.id,p_procedure_id);
  if snapshot is null or snapshot->>'scope_hash' is distinct from p_scope_hash then
    raise exception 'Review the current plan, estimate and terms' using errcode='PT409';
  end if;
  select * into strict c from public.clients where id=a.client_id;
  if (p_relationship='owner' and lower(btrim(p_recipient_name))<>lower(btrim(c.full_name))) or
    (p_primary_confirmed and coalesce(btrim(c.primary_phone),'')='') then
    raise exception 'Review the household and signer' using errcode='PT409';
  end if;
  select * into r from public.procedure_authorization_requests where appointment_id=a.id and procedure_id=p_procedure_id
    order by issued_at desc limit 1;
  if found then
    state:=public.procedure_authorization_status(r);
    if state in ('pending','approved') then
      raise exception 'Review or revoke the existing authorization first' using errcode='PT409';
    end if;
    if state='changed' then
      insert into public.procedure_authorization_closures(request_id,state,actor_id,reason)
        values(r.id,'superseded',actor,'Reissued for a changed visit, signer, estimate or document') on conflict(request_id) do nothing;
    end if;
  end if;
  issued:=clock_timestamp();
  if issued+make_interval(hours=>p_hours)<=a.scheduled_at then
    raise exception 'Select a validity period that covers the visit' using errcode='PT409';
  end if;
  insert into public.procedure_authorization_requests
    (id,appointment_id,pet_id,client_id,procedure_id,revision,actor_id,recipient_name,relationship,
      authority_note,primary_confirmed,scope,scope_hash,origin,key_version,issued_at,expires_at)
  values(p_request_id,a.id,a.pet_id,a.client_id,p_procedure_id,(snapshot#>>'{scope,revision}')::integer,
    actor,btrim(p_recipient_name),p_relationship,btrim(p_authority_note),p_primary_confirmed,snapshot->'scope',
    p_scope_hash,p_origin,p_key_version,issued,issued+make_interval(hours=>p_hours))
  returning * into r;
  return public.procedure_authorization_identity(r);
end $$;

create function public.recover_procedure_authorization(p_actor_id uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.procedure_authorization_requests;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  select * into strict r from public.procedure_authorization_requests where id=p_request_id;
  if r.actor_id is distinct from p_actor_id or public.procedure_authorization_status(r)<>'pending' then
    raise exception 'Review the current authorization' using errcode='PT409';
  end if;
  return public.procedure_authorization_identity(r);
end $$;

create function public.revoke_procedure_authorization(p_actor_id uuid, p_request_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  r public.procedure_authorization_requests;
begin
  select * into strict r from public.procedure_authorization_requests where id=p_request_id;
  perform 1 from public.appointments where id=r.appointment_id for share;
  perform pg_advisory_xact_lock(hashtextextended('procedure-authorization:'||r.appointment_id::text,0));
  if coalesce(p_reason,'') !~ '[^[:space:]]' or public.procedure_authorization_status(r) not in ('pending','approved','changed')
      or exists(select from public.procedure_authorization_closeouts where approved_request_id=r.id)
      or exists(select from public.procedure_authorization_closures where request_id=r.id) then
    raise exception 'Review the authorization and reason' using errcode='PT409';
  end if;
  insert into public.procedure_authorization_closures(request_id,state,actor_id,reason)
    values(r.id,'revoked',actor,btrim(p_reason));
  return r.id;
end $$;

-- Only the Edge Function's service connection may look up a context. It verifies
-- the link MAC before invoking the second RPC. Grants are never returned through
-- an anonymous/public SQL interface.
create function public.procedure_authorization_context(p_request_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select public.procedure_authorization_identity(r)
  from public.procedure_authorization_requests r
  where r.id=p_request_id and r.expires_at>clock_timestamp()
    and not exists(select from public.procedure_authorization_closures x where x.request_id=r.id)
$$;

create function public.respond_procedure_authorization(
  p_request_id uuid, p_action text, p_verifier_ok boolean, p_name text, p_relationship text,
  p_scope_hash text, p_signature text, p_attested boolean, p_choices jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.procedure_authorization_requests;
  state text;
  attempts public.procedure_authorization_attempts;
  visit_status public.appointment_status;
  all_accepted boolean;
begin
  select * into r from public.procedure_authorization_requests where id=p_request_id;
  if not found or p_action is null or p_action not in ('open','decide','withdraw','wrong_recipient') then return null; end if;
  select status into visit_status from public.appointments where id=r.appointment_id for share;
  perform pg_advisory_xact_lock(hashtextextended('procedure-authorization:'||r.appointment_id::text,0));
  state:=public.procedure_authorization_status(r);
  if state not in ('pending','approved','declined') or r.expires_at<=clock_timestamp() or visit_status='COMPLETED' then return null; end if;
  -- A misdirected link can be disabled without showing any clinical information
  -- or changing an existing signed decision. Staff must verify before reissue.
  if p_action='wrong_recipient' then
    if state='pending' then
      insert into public.procedure_authorization_closures(request_id,state,reason)
        values(r.id,'wrong_recipient','Recipient reported misdirected link');
    end if;
    return jsonb_build_object('closed',true);
  end if;
  select * into attempts from public.procedure_authorization_attempts where request_id=r.id;
  if not found or attempts.started_at<=clock_timestamp()-interval '15 minutes' then
    attempts.started_at:=clock_timestamp();
    attempts.failures:=0;
  end if;
  if attempts.failures>=5 then return null; end if;
  if p_verifier_ok is not true or lower(btrim(p_name)) is distinct from lower(r.recipient_name)
      or p_relationship is distinct from r.relationship then
    insert into public.procedure_authorization_attempts(request_id,started_at,failures)
      values(r.id,attempts.started_at,attempts.failures+1)
      on conflict(request_id) do update set started_at=excluded.started_at,failures=excluded.failures;
    -- Return rather than raise, so failed attempts persist.
    return null;
  end if;
  if p_action='open' then
    return public.procedure_authorization_receipt(r,state) || jsonb_build_object('can_withdraw',state='approved' and visit_status<>'COMPLETED');
  end if;
  if p_scope_hash is distinct from r.scope_hash or p_attested is not true
    or lower(btrim(p_signature)) is distinct from lower(r.recipient_name) or length(p_signature)>200
    or p_signature ~ '[[:cntrl:]]' or visit_status='COMPLETED' then return null; end if;
  if p_action='withdraw' then
    if state<>'approved' then return null; end if;
    insert into public.procedure_authorization_closures(request_id,state,reason)
      values(r.id,'withdrawn','Verified signer withdrew approval');
    return public.procedure_authorization_receipt(r,'withdrawn') || jsonb_build_object(
      'can_withdraw',false,'withdrawn_at',(select closed_at from public.procedure_authorization_closures where request_id=r.id));
  end if;
  if jsonb_typeof(p_choices) is distinct from 'object' or
    (select array_agg(k order by k) from jsonb_object_keys(p_choices) k) is distinct from
    (select array_agg(k order by k) from jsonb_object_keys(r.scope->'terms') k)
    or exists(select 1 from jsonb_each(p_choices) x where jsonb_typeof(x.value)<>'boolean') then
    return null;
  end if;
  select bool_and(value::boolean) into all_accepted from jsonb_each(p_choices);
  if state='pending' then
    insert into public.procedure_authorization_decisions(request_id,scope_hash,signer_name,relationship,choices,approved)
      values(r.id,r.scope_hash,btrim(p_signature),r.relationship,p_choices,all_accepted);
    state:=case when all_accepted then 'approved' else 'declined' end;
  elsif not exists(select from public.procedure_authorization_decisions d where d.request_id=r.id
    and d.signer_name=btrim(p_signature) and d.choices=p_choices) then
    -- A lost response may be recovered by replaying the exact same signature.
    -- A conflicting replay must never appear to have succeeded.
    return null;
  end if;
  return public.procedure_authorization_receipt(r,state) || jsonb_build_object('can_withdraw',state='approved');
end $$;

revoke all on function
  public.procedure_authorization_scope(uuid,uuid),
  public.procedure_authorization_status(public.procedure_authorization_requests),
  public.procedure_authorization_visit_hash(public.appointments),
  public.procedure_authorization_ready(uuid,uuid),
  public.procedure_authorization_identity(public.procedure_authorization_requests),
  public.procedure_authorization_receipt(public.procedure_authorization_requests,text),
  public.procedure_authorization_delivery_context(uuid),
  public.procedure_authorization_context(uuid),
  public.respond_procedure_authorization(uuid,text,boolean,text,text,text,text,boolean,jsonb),
  public.read_procedure_authorization_terms(uuid,uuid),
  public.publish_procedure_authorization_terms(uuid,uuid,integer,integer,text,text,text,text,boolean),
  public.read_procedure_authorizations(uuid,uuid,uuid),
  public.issue_procedure_authorization(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,boolean,boolean,integer,text,text),
  public.recover_procedure_authorization(uuid,uuid),
  public.revoke_procedure_authorization(uuid,uuid,text)
  from public, anon, authenticated, service_role;

grant execute on function
  public.read_procedure_authorization_terms(uuid,uuid),
  public.publish_procedure_authorization_terms(uuid,uuid,integer,integer,text,text,text,text,boolean),
  public.read_procedure_authorizations(uuid,uuid,uuid),
  public.issue_procedure_authorization(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,boolean,boolean,integer,text,text),
  public.recover_procedure_authorization(uuid,uuid),
  public.revoke_procedure_authorization(uuid,uuid,text)
  to authenticated;

grant execute on function
  public.procedure_authorization_context(uuid),
  public.respond_procedure_authorization(uuid,text,boolean,text,text,text,text,boolean,jsonb)
  to service_role;
