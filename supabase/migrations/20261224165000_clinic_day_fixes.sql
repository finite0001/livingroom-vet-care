-- Fixes from the clinic-day rehearsal: staff access, website text consent, visits
-- that will get no reminder, and what is still open at the end of the day.
-- No sending check, signing rule or price rule changes here.

-- 1. Staff access. A person can use the hub only with an active profile AND a
-- saved role. New accounts have no saved role, so turning access on left them
-- locked out while Staff accounts said "Active".

create function public.staff_access_audit_internal(p_target uuid,p_before jsonb,p_after jsonb) returns void
language sql security definer set search_path=public as $$
 insert into public.audit_logs(user_id,action,table_name,record_id,old_data,new_data)
 values(auth.uid(),'UPDATE','staff_access',p_target,p_before,p_after)
$$;
create function public.staff_access_snapshot_internal(p_target uuid) returns jsonb
language sql stable security definer set search_path=public as $$
 select jsonb_build_object('is_active',p.is_active,'role',p.role,
  'saved_roles',(select coalesce(jsonb_agg(r.role order by r.role::text),'[]') from public.user_roles r where r.user_id=p.id))
 from public.profiles p where p.id=p_target
$$;

-- The one definition of saved access that agrees with the role shown: exactly that role, or an
-- administrator who is also a veterinarian, whichever of the two is shown.
create function public.staff_roles_match_internal(p_shown public.user_role,p_saved jsonb) returns boolean
language sql immutable set search_path=public as $$
 select coalesce(p_saved=jsonb_build_array(p_shown) or (p_shown in('ADMIN','DVM') and p_saved='["ADMIN","DVM"]'::jsonb),false)
$$;

create or replace function public.admin_set_staff_active(_target_user uuid,_is_active boolean) returns void
language plpgsql security definer set search_path=public as $$
declare person public.profiles;before jsonb;
begin
 if auth.uid() is null then raise exception 'Not authenticated';end if;
 if not public.has_role(auth.uid(),'ADMIN') then raise exception 'Only admins can change staff active status';end if;
 if _target_user is null or _is_active is null then raise exception 'Missing target user';end if;
 -- One access change at a time, so two administrators cannot turn each other off.
 perform pg_advisory_xact_lock(202612241650);
 if not public.has_role(auth.uid(),'ADMIN') then raise exception 'Only admins can change staff active status';end if;
 select * into person from public.profiles where id=_target_user for update;
 if not found then raise exception 'Choose a staff member' using errcode='23514';end if;
 before:=public.staff_access_snapshot_internal(_target_user);
 if not _is_active and person.is_active and exists(select 1 from public.user_roles where user_id=_target_user and role='ADMIN')
  and (select count(*) from public.user_roles ur join public.profiles p on p.id=ur.user_id where ur.role='ADMIN' and p.is_active)<=1 then
  raise exception 'Cannot deactivate the last active admin';end if;
 if _is_active then
  if before->'saved_roles'='[]'::jsonb then
   insert into public.user_roles(user_id,role) values(_target_user,person.role);
  elsif not person.is_active and not public.staff_roles_match_internal(person.role,before->'saved_roles') then
   -- Never guess which one is right, and never give more than the role on screen.
   raise exception 'The saved role does not match the role shown. Choose their role first, then turn on access.' using errcode='23514';
  end if;
 end if;
 update public.profiles set is_active=_is_active,updated_at=now() where id=_target_user and is_active is distinct from _is_active;
 if public.staff_access_snapshot_internal(_target_user) is distinct from before then
  perform public.staff_access_audit_internal(_target_user,before,public.staff_access_snapshot_internal(_target_user));end if;
end $$;

-- Saves exactly the roles an administrator chose: one role, or administrator and veterinarian
-- together. Only somebody who is already an administrator can be given the second one.
create function public.admin_set_staff_roles(_target_user uuid,_roles public.user_role[]) returns void
language plpgsql security definer set search_path=public as $$
declare before jsonb;wanted jsonb;shown public.user_role;
begin
 if auth.uid() is null then raise exception 'Not authenticated';end if;
 if not public.has_role(auth.uid(),'ADMIN') then raise exception 'Only admins can change staff roles';end if;
 if _target_user is null or _roles is null then raise exception 'Missing target user or role';end if;
 perform pg_advisory_xact_lock(202612241650);
 if not public.has_role(auth.uid(),'ADMIN') then raise exception 'Only admins can change staff roles';end if;
 select role into shown from public.profiles where id=_target_user for update;
 if not found then raise exception 'Choose a staff member' using errcode='23514';end if;
 before:=public.staff_access_snapshot_internal(_target_user);
 select coalesce(jsonb_agg(x order by x::text),'[]') into wanted from (select distinct unnest(_roles) x) q;
 if jsonb_array_length(wanted)=1 then shown:=(wanted->>0)::public.user_role;
 elsif not public.staff_roles_match_internal('ADMIN',wanted) then
  raise exception 'Choose one role, or administrator and veterinarian' using errcode='23514';
 elsif not (before->'saved_roles' @> '["ADMIN"]'::jsonb and public.staff_roles_match_internal(shown,before->'saved_roles')) then
  raise exception 'Only an administrator can also be made a veterinarian' using errcode='23514';end if;
 if not wanted @> '["ADMIN"]'::jsonb and exists(select 1 from public.user_roles ur join public.profiles p on p.id=ur.user_id where ur.user_id=_target_user and ur.role='ADMIN' and p.is_active)
  and (select count(*) from public.user_roles ur join public.profiles p on p.id=ur.user_id where ur.role='ADMIN' and p.is_active)<=1 then
  raise exception 'Cannot remove the last active admin';end if;
 if before->>'role'=shown::text and before->'saved_roles'=wanted then return;end if;
 update public.profiles set role=shown,updated_at=now() where id=_target_user;
 delete from public.user_roles where user_id=_target_user;
 insert into public.user_roles(user_id,role) select _target_user,x::public.user_role from jsonb_array_elements_text(wanted) x;
 perform public.staff_access_audit_internal(_target_user,before,public.staff_access_snapshot_internal(_target_user));
end $$;

create or replace function public.admin_update_staff_role(_target_user uuid,_new_role public.user_role) returns void
language plpgsql security definer set search_path=public as $$
declare current jsonb;
begin
 if auth.uid() is null then raise exception 'Not authenticated';end if;
 if not public.has_role(auth.uid(),'ADMIN') then raise exception 'Only admins can change staff roles';end if;
 if _target_user is null or _new_role is null then raise exception 'Missing target user or role';end if;
 perform pg_advisory_xact_lock(202612241650);
 current:=public.staff_access_snapshot_internal(_target_user);
 -- Choosing the role already shown keeps saved access that agrees with it, and repairs access that does not.
 if current->>'role'=_new_role::text and public.staff_roles_match_internal(_new_role,current->'saved_roles') then return;end if;
 perform public.admin_set_staff_roles(_target_user,array[_new_role]);
end $$;

-- People whose saved access differs from the role on screen. Nothing is changed here.
create function public.read_staff_role_mismatches(p_actor_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
 perform public.clinic_settings_actor(p_actor_id,true);
 return (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'saved_roles',public.staff_access_snapshot_internal(p.id)->'saved_roles')
   order by p.full_name,p.id),'[]')
  from public.profiles p
  where not public.staff_roles_match_internal(p.role,public.staff_access_snapshot_internal(p.id)->'saved_roles')
   -- An invited person has no saved role until their access is turned on.
   and (p.is_active or exists(select 1 from public.user_roles r where r.user_id=p.id)));
end $$;

-- People already turned on but locked out get the role their profile shows. An
-- administrator role is never handed out by a migration: those stay on the list above.
do $$
declare person record;before jsonb;
begin
 for person in select p.id,p.role from public.profiles p
  where p.is_active and p.role<>'ADMIN' and not exists(select 1 from public.user_roles r where r.user_id=p.id) order by p.id for update loop
  before:=public.staff_access_snapshot_internal(person.id);
  insert into public.user_roles(user_id,role) values(person.id,person.role);
  perform public.staff_access_audit_internal(person.id,before,public.staff_access_snapshot_internal(person.id));
 end loop;
end $$;

-- 2. Text consent given on the website. Linking an inquiry still grants nothing. A
-- staff member can save that person's own answer as evidence, only for the household
-- they reviewed and only for the same phone number.
create function public.website_phone_internal(p_phone text) returns text
language sql immutable set search_path=public as $$
 -- Visitors rarely type a country code; the form is for US numbers.
 select public.communication_recipient('SMS',case
  when btrim(p_phone) like '+%' then p_phone
  when length(regexp_replace(p_phone,'\D','','g'))=10 then '+1'||regexp_replace(p_phone,'\D','','g')
  when regexp_replace(p_phone,'\D','','g') ~ '^1[0-9]{10}$' then '+'||regexp_replace(p_phone,'\D','','g') end)
$$;

-- Why the website answer can or cannot be used. Null reason means it can.
create function public.inquiry_consent_state_internal(p_inquiry_id uuid) returns jsonb
language sql stable security definer set search_path=public as $$
 select jsonb_build_object('phone',x.phone,'client_id',x.client_id,'agreed_at',x.sms_consent_at,
  'wording',x.sms_consent_text,'wording_id',left(encode(sha256(convert_to(coalesce(x.sms_consent_text,''),'UTF8')),'hex'),12),
  'reason',case
   when not x.sms_consent or x.sms_consent_at is null or nullif(btrim(x.sms_consent_text),'') is null then 'not_given'
   when x.client_id is null then 'not_linked'
   when x.phone is null or x.phone is distinct from x.client_phone then 'different_phone'
   when exists(select 1 from public.communication_suppressions where channel='SMS' and recipient=x.phone)
    or exists(select 1 from public.communication_provider_events where provider='twilio' and event_type='inbound' and state in('pending','claimed','review')
     and metadata->>'opt_action'='STOP' and metadata->>'from'=x.phone)
    or exists(select 1 from public.sms_suppression_events where recipient=x.phone and action='suppressed' and occurred_at>=x.sms_consent_at) then 'stopped'
   when exists(select 1 from public.sms_consent where client_id=x.client_id and public.communication_recipient('SMS',phone_number)=x.phone) then 'already_recorded'
   when (select count(*) from public.clients where public.communication_recipient('SMS',primary_phone)=x.phone)<>1 then 'shared_phone'
  end)
 from (select s.*,t.client_id,public.website_phone_internal(s.phone) as site_phone,
   public.communication_recipient('SMS',c.primary_phone) as client_phone
  from public.contact_submissions s join public.website_inquiry_triage t on t.inquiry_id=s.id
  left join public.clients c on c.id=t.client_id where s.id=p_inquiry_id) x0
 cross join lateral (select x0.sms_consent,x0.sms_consent_at,x0.sms_consent_text,x0.client_id,x0.client_phone,x0.site_phone as phone) x
$$;
create function public.read_inquiry_sms_consent(p_actor_id uuid,p_inquiry_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
 perform public.clinic_settings_actor(p_actor_id);
 return public.inquiry_consent_state_internal(p_inquiry_id);
end $$;
create function public.record_inquiry_sms_consent(p_actor_id uuid,p_inquiry_id uuid,p_client_id uuid) returns public.sms_consent
language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.clinic_settings_actor(p_actor_id);state jsonb;result public.sms_consent;
begin
 perform 1 from public.website_inquiry_triage where inquiry_id=p_inquiry_id for share;
 state:=public.inquiry_consent_state_internal(p_inquiry_id);
 if state is null or state->>'client_id' is distinct from p_client_id::text then
  raise exception 'Review the household for this inquiry first' using errcode='23514';end if;
 -- The same lock a STOP reply and every other consent change take.
 perform pg_advisory_xact_lock(hashtextextended('SMS:'||coalesce(state->>'phone',''),936));
 state:=public.inquiry_consent_state_internal(p_inquiry_id);
 if state->>'reason' is not null then
  raise exception 'The website answer cannot be used for this number' using errcode='23514',detail=state->>'reason';end if;
 -- The normal consent save keeps every rule it already has.
 result:=public.record_sms_consent(actor,p_client_id,state->>'phone',true,'WEB_FORM',
  left('Website form, '||to_char((state->>'agreed_at')::timestamptz at time zone 'America/Denver','Mon FMDD, YYYY FMHH12:MI AM')
   ||' Boulder time. Inquiry '||p_inquiry_id||'. Wording '||(state->>'wording_id')||': '||(state->>'wording'),1000),null);
 return result;
end $$;

-- 3. Coming visits whose reminder cannot go out because the client's number or
-- email may not be used. This reports the existing sending rule; it switches nothing.
create function public.read_visits_without_reminder(p_actor_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
 perform public.clinic_settings_actor(p_actor_id);
 return (with reminders as (
   select a.id,a.scheduled_at,a.client_id,a.pet_id,ar.channel,ar.status,l.job_id is not null as tried,
    r.recipient is null or public.communication_is_suppressed(ar.channel,r.recipient,a.client_id) as not_allowed,
    ar.status='SENT' or coalesce(l.state='queued' and o.state in('accepted','delivered','uncertain'),false) as sent,
    case when l.job_id is null then ar.status='PENDING' else l.state='queued' and o.state in('pending','claimed') end as waiting
   from public.appointments a join public.clients c on c.id=a.client_id
   join public.appointment_reminders ar on ar.appointment_id=a.id and ar.appointment_version=a.version
   left join public.reminder_outbox_links l on l.job_kind='appointment' and l.job_id=ar.id
   left join public.communication_outbox o on o.id=l.outbox_id
   cross join lateral (select public.communication_recipient(ar.channel,case when ar.channel='EMAIL' then c.primary_email else c.primary_phone end) as recipient) r
   where a.status in('SCHEDULED','CONFIRMED') and a.scheduled_at>now()
  ), visits as (
   select id,scheduled_at,client_id,pet_id,(array_agg(channel order by channel) filter(where not_allowed))[1] as channel
   from reminders group by id,scheduled_at,client_id,pet_id
   having bool_or(not_allowed and (waiting or tried)) and not bool_or(sent) and not bool_or(waiting and not not_allowed)
  )
  select jsonb_build_object('count',(select count(*) from visits),'visits',(select coalesce(jsonb_agg(jsonb_build_object(
    'id',v.id,'scheduled_at',v.scheduled_at,'client_id',v.client_id,'client_name',c.full_name,'phone',c.primary_phone,'pet_name',p.name,'channel',v.channel)
    order by v.scheduled_at,v.id),'[]')
   from (select * from visits order by scheduled_at,id limit 200) v join public.clients c on c.id=v.client_id left join public.pets p on p.id=v.pet_id)));
end $$;

-- 4. What is still open when the day ends: the person's own shift, then the practice's.
create function public.read_end_of_day(p_actor_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare actor uuid:=public.clinic_settings_actor(p_actor_id);
begin
 return (with paid as (
   select invoice_id,sum(amount_cents) as amount from (
    select invoice_id,amount_cents from public.invoice_payments
    union all select invoice_id,amount_cents from public.billing_credits
    union all select invoice_id,amount_cents from public.invoice_in_person_entries where kind='payment') x group by invoice_id
  ), unpaid as (
   select i.id,i.client_id,i.issued_at,(public.payment_balance_internal(i.id)->>'outstanding_cents')::bigint as amount
   from public.billing_invoices i left join paid on paid.invoice_id=i.id
   -- A cheap first look, so the exact balance is worked out only where it can matter.
   where i.status='issued' and (i.total_cents>coalesce(paid.amount,0)
    or exists(select 1 from public.invoice_refunds f where f.invoice_id=i.id)
    or exists(select 1 from public.invoice_in_person_entries e where e.invoice_id=i.id and (e.kind='refund'
     or exists(select 1 from public.invoice_in_person_reversals u where u.entry_id=e.id))))
  ), owed as (select * from unpaid where amount>0)
  select jsonb_build_object(
   'open_shift',(select jsonb_build_object('id',id,'clock_in_at',clock_in_at) from public.time_entries where staff_id=actor and clock_out_at is null),
   'draft_invoices',jsonb_build_object('count',(select count(*) from public.billing_invoices where status='draft'),
    'oldest',(select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'client_id',d.client_id,'client_name',c.full_name) order by d.created_at,d.id),'[]')
     from (select * from public.billing_invoices where status='draft' order by created_at,id limit 3) d join public.clients c on c.id=d.client_id)),
   'unpaid_invoices',jsonb_build_object('count',(select count(*) from owed),
    'oldest',(select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'client_id',o.client_id,'client_name',c.full_name,'amount_cents',o.amount::text) order by o.issued_at,o.id),'[]')
     from (select * from owed order by issued_at,id limit 3) o join public.clients c on c.id=o.client_id)),
   'open_tickets',(select count(*) from public.tickets where status<>'CLOSED'),
   'unsigned_notes',jsonb_build_object('count',(select count(*) from public.clinical_encounters where status='draft'),
    'oldest_pet_id',(select pet_id from public.clinical_encounters where status='draft' order by visit_at,id limit 1)),
   'records_requests',(select count(*) from public.record_requests where status not in('fulfilled','cancelled'))));
end $$;

revoke all on function public.staff_access_audit_internal(uuid,jsonb,jsonb),public.staff_access_snapshot_internal(uuid),
 public.staff_roles_match_internal(public.user_role,jsonb),public.admin_set_staff_roles(uuid,public.user_role[]),
 public.admin_set_staff_active(uuid,boolean),public.admin_update_staff_role(uuid,public.user_role),
 public.read_staff_role_mismatches(uuid),public.website_phone_internal(text),public.inquiry_consent_state_internal(uuid),
 public.read_inquiry_sms_consent(uuid,uuid),public.record_inquiry_sms_consent(uuid,uuid,uuid),
 public.read_visits_without_reminder(uuid),public.read_end_of_day(uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.admin_set_staff_active(uuid,boolean),public.admin_set_staff_roles(uuid,public.user_role[]),public.admin_update_staff_role(uuid,public.user_role),
 public.read_staff_role_mismatches(uuid),public.read_inquiry_sms_consent(uuid,uuid),public.record_inquiry_sms_consent(uuid,uuid,uuid),
 public.read_visits_without_reminder(uuid),public.read_end_of_day(uuid) to authenticated;
