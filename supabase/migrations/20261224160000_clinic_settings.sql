-- Clinic details, the staff-departure checklist and who may change prices.
-- Nothing here sends, cancels or re-approves a message, and no sending check changes.

-- 1. Clinic details: one versioned record. Saving adds a version; nothing is
-- edited, so a reprinted document can always show the details of its own date.
create table public.clinic_details_versions(
 id uuid primary key,
 version integer not null unique check(version>0),
 definition jsonb not null,
 actor_id uuid references auth.users(id),
 reason text not null check(length(trim(reason)) between 1 and 500),
 created_at timestamptz not null default clock_timestamp(),
 -- Only the starting version below was not saved by a person.
 check(actor_id is not null or version=1)
);
alter table public.clinic_details_versions enable row level security;
revoke all on public.clinic_details_versions from public,anon,authenticated,service_role;
create trigger clinic_details_immutable before update or delete on public.clinic_details_versions
 for each row execute function public.guard_inquiry_history();
create trigger clinic_details_no_truncate before truncate on public.clinic_details_versions
 for each statement execute function public.guard_inquiry_history();
create trigger clinic_details_audit after insert on public.clinic_details_versions
 for each row execute function public.appointment_catalog_audit();

create function public.clinic_settings_actor(p_actor uuid,p_admin boolean default false) returns uuid
language plpgsql stable security definer set search_path=public as $$
declare actor uuid:=public.clinical_require_staff();begin
 if actor is distinct from p_actor or (p_admin and not public.has_role(actor,'ADMIN')) then
  raise exception 'Administrator access required' using errcode='42501';end if;
 return actor;
end $$;

create function public.clinic_details_text(v jsonb,p_label text,p_min integer,p_max integer) returns text
language plpgsql immutable set search_path=public as $$
declare t text:=v#>>'{}';begin
 if jsonb_typeof(v) is distinct from 'string' or t<>btrim(t) or length(t) not between p_min and p_max or t ~ '[[:cntrl:]]' then
  raise exception 'Check the %',p_label using errcode='23514';end if;
 return t;
end $$;

create function public.validate_clinic_details(d jsonb) returns void
language plpgsql immutable set search_path=public as $$
declare stage text;x jsonb;begin
 perform public.native_rx_keys(d,array['name','legal_name','phone','email','address','emergency_instructions','opening']);
 perform public.clinic_details_text(d->'name','clinic name',1,120);
 perform public.clinic_details_text(d->'legal_name','legal name',0,200);
 if public.clinic_details_text(d->'phone','phone number',1,20) !~ '^\([2-9][0-9]{2}\) [2-9][0-9]{2}-[0-9]{4}$' then
  raise exception 'Enter the phone number like (303) 555-0100' using errcode='23514';end if;
 if public.clinic_details_text(d->'email','email address',3,254) !~ '^[^[:space:]@<>]+@[^[:space:]@<>.]+([.][^[:space:]@<>.]+)+$' then
  raise exception 'Check the email address' using errcode='23514';end if;
 perform public.native_rx_keys(d->'address',array['street','city','state','postal_code']);
 perform public.clinic_details_text(d#>'{address,street}','street address',1,200);
 perform public.clinic_details_text(d#>'{address,city}','city',1,100);
 if public.clinic_details_text(d#>'{address,state}','state',2,2) !~ '^[A-Z]{2}$' then
  raise exception 'Use the two-letter state' using errcode='23514';end if;
 if public.clinic_details_text(d#>'{address,postal_code}','ZIP code',5,10) !~ '^[0-9]{5}(-[0-9]{4})?$' then
  raise exception 'Check the ZIP code' using errcode='23514';end if;
 perform public.clinic_details_text(d->'emergency_instructions','emergency instructions',1,1000);
 perform public.native_rx_keys(d->'opening',array['housecall','clinic']);
 foreach stage in array array['housecall','clinic'] loop
  x:=d->'opening'->stage;
  perform public.native_rx_keys(x,array['status','target']);
  if jsonb_typeof(x->'status') is distinct from 'string' or x->>'status' not in('planned','open') then
   raise exception 'Choose planned or open' using errcode='23514';end if;
  -- A planned opening needs a target; an open one may leave it blank.
  perform public.clinic_details_text(x->'target','opening target',case x->>'status' when 'planned' then 1 else 0 end,60);
 end loop;
end $$;

create function public.clinic_details_row(r public.clinic_details_versions) returns jsonb
language sql stable set search_path=public as $$
 select jsonb_build_object('id',r.id,'version',r.version,'definition',r.definition,'actor_id',r.actor_id,
  'actor_name',case when r.actor_id is null then 'Starting details'
   else coalesce((select nullif(trim(full_name),'') from profiles where id=r.actor_id),'Staff') end,
  'reason',r.reason,'created_at',r.created_at)
$$;

create function public.read_clinic_details(p_actor_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
 perform public.clinic_settings_actor(p_actor_id);
 return jsonb_build_object(
  'current',(select public.clinic_details_row(v) from clinic_details_versions v order by version desc limit 1),
  'history',(select coalesce(jsonb_agg(public.clinic_details_row(v) order by v.version desc),'[]')
   from (select * from clinic_details_versions order by version desc limit 20) v));
end $$;

create function public.save_clinic_details(p_actor_id uuid,p_id uuid,p_expected_version integer,p_definition jsonb,p_reason text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare actor uuid;saved clinic_details_versions;latest integer;begin
 perform public.clinic_settings_actor(p_actor_id,true);
 perform pg_advisory_xact_lock(202612241600);
 -- Access is checked again in case it changed while waiting for the lock.
 actor:=public.clinic_settings_actor(p_actor_id,true);
 select * into saved from clinic_details_versions where id=p_id;
 if found then
  -- A repeated save after a lost reply returns the version it already made.
  if saved.actor_id=actor and saved.definition=p_definition and saved.reason=trim(p_reason) and saved.version=p_expected_version+1 then
   return public.clinic_details_row(saved);end if;
  raise exception 'This save was already used for different details' using errcode='23514';
 end if;
 select coalesce(max(version),0) into latest from clinic_details_versions;
 if p_expected_version is distinct from latest then
  raise exception 'Clinic details changed. Review the newer version.' using errcode='PT409';end if;
 if p_id is null or p_reason is null or length(trim(p_reason)) not between 1 and 500 then
  raise exception 'Say why the details are changing' using errcode='23514';end if;
 perform public.validate_clinic_details(p_definition);
 insert into clinic_details_versions(id,version,definition,actor_id,reason)
  values(p_id,latest+1,p_definition,actor,trim(p_reason)) returning * into saved;
 return public.clinic_details_row(saved);
end $$;

-- The details in force at a moment, for reprinting an issued document. Documents
-- older than the record use the first version. Without a time, the current one.
-- Public fields only: no people, reasons or times.
create function public.clinic_details_at(p_at timestamptz) returns jsonb
language sql stable security definer set search_path=public as $$
 select jsonb_build_object('version',version,'name',definition->'name','legal_name',definition->'legal_name',
  'phone',definition->'phone','email',definition->'email','address',definition->'address',
  'emergency_instructions',definition->'emergency_instructions','opening',definition->'opening')
 from clinic_details_versions
 where p_at is null or created_at<=p_at or version=1
 order by version desc limit 1
$$;
create function public.public_clinic_details() returns jsonb
language sql stable security definer set search_path=public as $$ select public.clinic_details_at(null) $$;

-- Copied once from src/config/practice.ts; tests/clinic-settings compares them.
-- The legal name waits for an administrator.
do $$
declare d jsonb:='{
 "name":"The Living Room Vet",
 "legal_name":"",
 "phone":"(720) 764-6677",
 "email":"admin@thelivingroom.vet",
 "address":{"street":"2619 Spruce Street","city":"Boulder","state":"CO","postal_code":"80302"},
 "emergency_instructions":"If your pet may be having an emergency now, or at any time we are closed, go to a 24-hour emergency veterinary hospital. Don''t wait for a reply from us.",
 "opening":{"clinic":{"status":"planned","target":"Early May 2027"},"housecall":{"status":"planned","target":"Late 2027"}}
}';
begin
 perform public.validate_clinic_details(d);
 insert into public.clinic_details_versions(id,version,definition,reason)
  values('c1100000-0000-4000-8000-000000000001',1,d,'Copied from the public website');
end $$;

-- 2. Who may change prices: administrators, plus people an administrator approves.
create table public.price_permission_versions(
 id uuid primary key,
 staff_id uuid not null references auth.users(id),
 version integer not null check(version>0),
 granted boolean not null,
 actor_id uuid not null references auth.users(id),
 reason text not null check(length(trim(reason)) between 1 and 500),
 created_at timestamptz not null default clock_timestamp(),
 unique(staff_id,version)
);
alter table public.price_permission_versions enable row level security;
revoke all on public.price_permission_versions from public,anon,authenticated,service_role;
create trigger price_permission_immutable before update or delete on public.price_permission_versions
 for each row execute function public.guard_inquiry_history();
create trigger price_permission_no_truncate before truncate on public.price_permission_versions
 for each statement execute function public.guard_inquiry_history();
create trigger price_permission_audit after insert on public.price_permission_versions
 for each row execute function public.appointment_catalog_audit();

create function public.has_price_grant(p_staff uuid) returns boolean
language sql stable security definer set search_path=public as $$
 select coalesce((select granted from price_permission_versions where staff_id=p_staff order by version desc limit 1),false)
$$;
create function public.can_change_prices(p_staff uuid) returns boolean
language sql stable security definer set search_path=public as $$
 select public.is_active_staff(p_staff) and (public.has_role(p_staff,'ADMIN') or public.has_price_grant(p_staff))
$$;
create function public.require_price_permission(p_actor uuid) returns void
language plpgsql stable security definer set search_path=public as $$
begin
 if not coalesce(public.can_change_prices(p_actor),false) then
  raise exception 'Only an administrator, or someone an administrator has approved, can change prices' using errcode='42501';end if;
end $$;

-- Everyone sees their own answer; only an administrator sees the staff list.
create function public.read_price_permissions(p_actor_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare actor uuid:=public.clinic_settings_actor(p_actor_id);begin
 return jsonb_build_object('can_change_prices',public.can_change_prices(actor),
  'staff',case when public.has_role(actor,'ADMIN') then (
   select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',coalesce(nullif(trim(p.full_name),''),'Staff'),
     'active',p.is_active,'admin',exists(select 1 from user_roles where user_id=p.id and role='ADMIN'),
     'granted',coalesce(g.granted,false),'version',coalesce(g.version,0),'reason',g.reason,'changed_at',g.created_at,
     'changed_by',(select coalesce(nullif(trim(full_name),''),'Staff') from profiles where id=g.actor_id)) order by p.full_name,p.id),'[]')
   from profiles p
   left join lateral (select * from price_permission_versions v where v.staff_id=p.id order by v.version desc limit 1) g on true
   where g.id is not null or public.is_active_staff(p.id)) end);
end $$;

create function public.save_price_permission(p_actor_id uuid,p_id uuid,p_staff_id uuid,p_expected_version integer,p_granted boolean,p_reason text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare actor uuid;saved price_permission_versions;latest price_permission_versions;begin
 perform public.clinic_settings_actor(p_actor_id,true);
 perform pg_advisory_xact_lock(202612241601);
 actor:=public.clinic_settings_actor(p_actor_id,true);
 select * into saved from price_permission_versions where id=p_id;
 if found then
  if (saved.actor_id=actor and saved.staff_id=p_staff_id and saved.granted=p_granted and saved.reason=trim(p_reason) and saved.version=p_expected_version+1) is not true then
   raise exception 'This save was already used for a different change' using errcode='23514';end if;
 else
  select * into latest from price_permission_versions where staff_id=p_staff_id order by version desc limit 1;
  if p_expected_version is distinct from coalesce(latest.version,0) then
   raise exception 'This permission changed. Review it again.' using errcode='PT409';end if;
  if p_id is null or p_staff_id is null or p_granted is null or p_reason is null or length(trim(p_reason)) not between 1 and 500 then
   raise exception 'Choose a person and say why' using errcode='23514';end if;
  if p_granted=coalesce(latest.granted,false) then
   raise exception 'That is already the setting' using errcode='23514';end if;
  if p_granted and (not public.is_active_staff(p_staff_id) or public.has_role(p_staff_id,'ADMIN')) then
   raise exception 'Choose an active staff member who is not an administrator' using errcode='23514';end if;
  insert into price_permission_versions(id,staff_id,version,granted,actor_id,reason)
   values(p_id,p_staff_id,p_expected_version+1,p_granted,actor,trim(p_reason)) returning * into saved;
 end if;
 return jsonb_build_object('id',saved.id,'staff_id',saved.staff_id,'version',saved.version,'granted',saved.granted,
  'reason',saved.reason,'changed_at',saved.created_at);
end $$;

-- These two functions are the only writers of a catalog price; no role has direct
-- table access. The rule lives here and not in a trigger because the controlled-drug
-- engine refuses to work when the triggers on catalog_products change.
create or replace function public.create_inventory_product(p_id uuid,p_name text,p_kind text,p_manufacturer text,p_unit text,p_unit_price_cents bigint)
returns public.catalog_products language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.clinical_require_staff(); result public.catalog_products;
begin
 -- Staff can still add a stock item with no price while receiving a delivery.
 -- Repeating a finished save needs no permission because it changes nothing.
 if (p_kind='service' or p_unit_price_cents is distinct from 0) and not exists(select 1 from public.catalog_products where id=p_id) then
  perform public.require_price_permission(actor);end if;
 insert into public.catalog_products(id,name,kind,manufacturer,unit,unit_price_cents,created_by) values(p_id,trim(p_name),p_kind,coalesce(p_manufacturer,''),p_unit,p_unit_price_cents,actor) on conflict(id) do nothing;
 select * into result from public.catalog_products where id=p_id;
 if result.created_by<>actor or row(result.name,result.kind,result.manufacturer,result.unit,result.unit_price_cents) is distinct from row(trim(p_name),p_kind,coalesce(p_manufacturer,''),p_unit,p_unit_price_cents) then raise exception 'Product identifier already used with different metadata' using errcode='23514'; end if;
 return result;
end $$;

create or replace function public.save_catalog_product(p_id uuid,p_expected_version integer,p_name text,p_kind text,p_manufacturer text,p_unit text,p_unit_price_cents bigint,p_active boolean)
returns public.catalog_products language plpgsql security definer set search_path=public as $$
declare result public.catalog_products; prior public.catalog_products; actor uuid:=public.clinical_require_staff();
begin
 if p_id is null then
  if p_kind='service' or p_unit_price_cents is distinct from 0 then perform public.require_price_permission(actor);end if;
  insert into public.catalog_products(name,kind,manufacturer,unit,unit_price_cents,active,created_by) values(trim(p_name),p_kind,coalesce(p_manufacturer,''),p_unit,p_unit_price_cents,p_active,actor) returning * into result;
 else
  select * into prior from public.catalog_products where id=p_id and version=p_expected_version for update;
  if not found then raise exception 'Product changed; reload before saving' using errcode='PT409'; end if;
  -- A service is its price, so any edit to one needs permission. Stock items
  -- can be renamed, described or retired by staff while the price stays.
  if prior.kind='service' or p_unit_price_cents is distinct from prior.unit_price_cents then perform public.require_price_permission(actor);end if;
  update public.catalog_products set name=trim(p_name),kind=p_kind,manufacturer=coalesce(p_manufacturer,''),unit=p_unit,unit_price_cents=p_unit_price_cents,active=p_active where id=p_id returning * into result;
 end if;
 return result;
end $$;

-- Which service and price a procedure bills is a price decision. The rest of the
-- function is unchanged; a repeated save still returns before this check.
do $$
declare
 source text:=pg_get_functiondef('public.save_procedure_billing_review(uuid,uuid,uuid,integer,integer,text,uuid,integer,text)'::regprocedure);
 anchor constant text:='  select max(version) into latest from public.procedure_billing_reviews';
begin
 if (length(source)-length(replace(source,anchor,'')))/length(anchor)<>1 then raise exception 'Billing review source changed';end if;
 execute replace(source,anchor,'  perform public.require_price_permission(actor);'||chr(10)||anchor);
end $$;

-- 3. Is each automatic reminder running, and if not, why. This reports the checks
-- that reminder_delivery_context and invoice_reminder_context already make.
create function public.read_reminder_delivery_status(p_actor_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
 perform public.clinic_settings_actor(p_actor_id);
 return (select coalesce(jsonb_agg(jsonb_build_object('policy_id',s.id,'source_kind',s.source_kind,'channel',s.channel,'status',s.status,
   'approved_by',s.approved_by,'approved_by_name',(select coalesce(nullif(trim(full_name),''),'Staff') from profiles where id=s.approved_by))
   order by s.source_kind,s.channel),'[]')
  from (
   select p.id,p.source_kind,p.channel,p.approved_by,case
    when not p.enabled then 'off'
    when not public.is_active_staff(p.approved_by) then 'stopped_approver_inactive'
    when t.id is null or not t.active or t.version<>p.message_template_version or upper(t.channel)<>p.channel then 'stopped_wording_changed'
    when not public.is_active_staff(t.updated_by) then 'stopped_wording_editor_inactive'
    else 'on' end as status
   from reminder_automation_policies p left join care_message_templates t on t.id=p.message_template_id
   union all
   select i.id,'invoice',null,i.actor_id,case
    when (i.definition->>'enabled')::boolean is distinct from true then 'off'
    when not public.is_active_staff(i.actor_id) or not public.has_role(i.actor_id,'ADMIN') then 'stopped_approver_inactive'
    else 'on' end
   from (select * from invoice_reminder_policies order by version desc limit 1) i
  ) s);
end $$;

-- 4. What stops or needs a new owner if this person's access ends. Read only:
-- it transfers nothing and approves nothing.
create function public.read_staff_departure(p_actor_id uuid,p_staff_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare person profiles;today date:=(clock_timestamp() at time zone 'America/Denver')::date;begin
 perform public.clinic_settings_actor(p_actor_id,true);
 select * into person from profiles where id=p_staff_id;
 if not found then raise exception 'Choose a staff member' using errcode='23514';end if;
 return jsonb_build_object(
  'staff',jsonb_build_object('id',person.id,'name',coalesce(nullif(trim(person.full_name),''),'Staff'),'active',person.is_active),
  'reminder_approvals',(select coalesce(jsonb_agg(jsonb_build_object('policy_id',s.id,'source_kind',s.source_kind,'channel',s.channel) order by s.source_kind,s.channel),'[]')
   from (select id,source_kind,channel from reminder_automation_policies where enabled and approved_by=p_staff_id
    union all select i.id,'invoice',null from (select * from invoice_reminder_policies order by version desc limit 1) i
     where i.actor_id=p_staff_id and (i.definition->>'enabled')::boolean) s),
  'reminder_wording',(select coalesce(jsonb_agg(jsonb_build_object('template_id',t.id,'name',t.name,'channel',upper(t.channel),
     'in_use',exists(select 1 from reminder_automation_policies p where p.enabled and p.message_template_id=t.id)) order by t.name,t.id),'[]')
   from care_message_templates t where t.active and t.updated_by=p_staff_id),
  'visits_assigned',(select jsonb_build_object('count',count(*),'next',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',n.id,'scheduled_at',n.scheduled_at,'visit_type',n.visit_type) order by n.scheduled_at,n.id),'[]')
     from (select * from appointments where assigned_dvm_id=p_staff_id and status in('SCHEDULED','CONFIRMED') and scheduled_at>now()
      order by scheduled_at,id limit 20) n))
   from appointments where assigned_dvm_id=p_staff_id and status in('SCHEDULED','CONFIRMED') and scheduled_at>now()),
  'visits_last_saved',(select count(*) from appointments where updated_by=p_staff_id and status in('SCHEDULED','CONFIRMED') and scheduled_at>now()),
  'care_reminders',(select count(*) from care_reminder_jobs where status='pending' and source_snapshot->>'updated_by'=p_staff_id::text),
  'invoice_reminders',(select count(*) from invoice_reminder_terms t join billing_invoices i on i.id=t.invoice_id
   where t.actor_id=p_staff_id and t.enabled and i.status='issued'
    and not exists(select 1 from invoice_reminder_terms n where n.invoice_id=t.invoice_id and n.version>t.version)),
  'queued_messages',(select count(*) from communication_outbox where created_by=p_staff_id and state in('pending','claimed')),
  'active_seals',(select count(*) from prescription_seal_events s join native_prescription_authorizations a on a.id=s.authorization_id
   where s.actor_id=p_staff_id and s.action='issue'
    and not exists(select 1 from prescription_seal_events n where n.authorization_id=s.authorization_id and n.event_version>s.event_version)
    and not exists(select 1 from native_prescription_authorization_events e where e.authorization_id=s.authorization_id)
    and coalesce((a.document#>>'{artifact,expires_on}')::date>=today,true)),
  -- Client links open only while the person who sent them is active. A signed form
  -- for a visit that is not finished stops counting too, so it is listed here.
  'secure_links',jsonb_build_object(
   'documents',(select count(*) from document_link_grants where actor_id=p_staff_id and state='reviewed' and expires_at>now()),
   'payments',(select count(*) from payment_collection_grants g where g.actor_id=p_staff_id and g.expires_at>now()
    and public.payment_collection_state_internal(g.id)='reviewed'),
   'estimates',(select count(*) from native_estimate_decision_grants g where g.actor_id=p_staff_id and g.expires_at>now()
    and exists(select 1 from native_estimate_decision_grant_events e join native_estimate_decision_operations o on o.id=e.id
     where e.grant_id=g.id and o.mutation->>'kind'='activate')
    and not exists(select 1 from native_estimate_decision_grant_events e join native_estimate_decision_operations o on o.id=e.id
     where e.grant_id=g.id and o.mutation->>'kind'='revoke')),
   'forms',(select count(*) from procedure_authorization_requests r where r.actor_id=p_staff_id and r.expires_at>now()
    and not exists(select 1 from procedure_authorization_closures c where c.request_id=r.id)
    and not exists(select 1 from procedure_authorization_closeouts c where c.approved_request_id=r.id)
    and not exists(select 1 from procedure_authorization_decisions d where d.request_id=r.id and not d.approved))),
  'price_permission',public.has_price_grant(p_staff_id));
end $$;

-- 5. New estimates carry the saved details. An estimate already prepared keeps what
-- it was prepared with, because its hash covers it. It is checked against every set
-- of details ever saved, plus the one name used before this record existed.
create function public.native_estpub_practice_from(d jsonb) returns jsonb
language sql immutable set search_path=public as $$
 select jsonb_build_object('version',1,'name',d->>'name','domain','thelivingroom.vet',
  'address',concat_ws(', ',d#>>'{address,street}',d#>>'{address,city}',d#>>'{address,state}'))
$$;
create or replace function public.native_estpub_practice() returns jsonb
language sql stable security definer set search_path=public as $$
 select public.native_estpub_practice_from(definition) from clinic_details_versions order by version desc limit 1
$$;
create function public.native_estpub_practice_issued(p_practice jsonb) returns boolean
language sql stable security definer set search_path=public as $$
 select coalesce(p_practice='{"version":1,"name":"The Living Room Veterinary Care","address":"2619 Spruce Street, Boulder, CO","domain":"thelivingroom.vet"}'::jsonb
  or exists(select 1 from clinic_details_versions where public.native_estpub_practice_from(definition)=p_practice),false)
$$;
do $$
declare
 source text:=pg_get_functiondef('public.native_estpub_preparation(uuid)'::regprocedure);
 anchor constant text:='c -> ''practice'' is distinct from public.native_estpub_practice ()';
begin
 if (length(source)-length(replace(source,anchor,'')))/length(anchor)<>1 then raise exception 'Estimate preparation source changed';end if;
 execute replace(source,anchor,'not public.native_estpub_practice_issued (c -> ''practice'')');
end $$;

revoke all on function public.clinic_settings_actor(uuid,boolean),public.clinic_details_text(jsonb,text,integer,integer),
 public.validate_clinic_details(jsonb),public.clinic_details_row(public.clinic_details_versions),public.read_clinic_details(uuid),
 public.save_clinic_details(uuid,uuid,integer,jsonb,text),public.clinic_details_at(timestamptz),public.public_clinic_details(),
 public.has_price_grant(uuid),public.can_change_prices(uuid),public.require_price_permission(uuid),public.read_price_permissions(uuid),
 public.save_price_permission(uuid,uuid,uuid,integer,boolean,text),public.read_reminder_delivery_status(uuid),
 public.read_staff_departure(uuid,uuid),public.native_estpub_practice_issued(jsonb),
 public.native_estpub_practice_from(jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.read_clinic_details(uuid),public.save_clinic_details(uuid,uuid,integer,jsonb,text),
 public.read_price_permissions(uuid),public.save_price_permission(uuid,uuid,uuid,integer,boolean,text),
 public.read_reminder_delivery_status(uuid),public.read_staff_departure(uuid,uuid) to authenticated;
grant execute on function public.clinic_details_at(timestamptz) to authenticated,service_role;
grant execute on function public.public_clinic_details() to anon,authenticated,service_role;
