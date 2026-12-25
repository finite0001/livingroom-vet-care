-- Follow-ups from the failure review: marking a message problem handled, writing a
-- stopped care reminder again with current details, saving a new note only once, and
-- telling the truth about scheduled jobs that were switched off or never watched.
-- Also two owner decisions about visit reminders (parts 6 and 7).
-- No consent, suppression, sending-hours, approval or signing rule changes here.

-- 1. "Mark handled". A person's own record beside the message. The message itself is
-- never touched, so nothing here can resend, cancel or alter it.
create table public.message_problem_reviews(
 id uuid primary key,
 outbox_id uuid not null references public.communication_outbox(id) on delete restrict,
 -- The exact state that was handled. Any later change has a new revision, so the message comes back.
 outbox_revision bigint not null,
 outbox_state text not null,
 reason text not null check(reason=btrim(reason) and length(reason) between 1 and 200),
 handled_by uuid not null references public.profiles(id) on delete restrict,
 handled_at timestamptz not null default clock_timestamp(),
 unique(outbox_id,outbox_revision)
);
create index message_problem_reviews_newest on public.message_problem_reviews(handled_at desc,id desc);
alter table public.message_problem_reviews enable row level security;
revoke all on public.message_problem_reviews from public,anon,authenticated,service_role;
create trigger message_problem_reviews_immutable before update or delete on public.message_problem_reviews
 for each row execute function public.operations_run_immutable();

create function public.mark_message_handled(p_actor_id uuid,p_request_id uuid,p_outbox_id uuid,p_expected_revision bigint,p_reason text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.clinic_settings_actor(p_actor_id);r public.message_problem_reviews;o public.communication_outbox;words text:=btrim(coalesce(p_reason,''));
begin
 if p_request_id is null then raise exception 'A request id is required' using errcode='23514';end if;
 if length(words) not between 1 and 200 then raise exception 'Give a short reason, up to 200 characters' using errcode='23514';end if;
 -- Shared: waits for a send that is being recorded, then reads the result. Changes nothing.
 select * into o from public.communication_outbox where id=p_outbox_id for share;
 perform pg_advisory_xact_lock(hashtextextended(p_outbox_id::text,1670001));
 select * into r from public.message_problem_reviews where id=p_request_id;
 if found then
  if row(r.outbox_id,r.outbox_revision,r.reason,r.handled_by) is distinct from row(p_outbox_id,p_expected_revision,words,actor) then
   raise exception 'This request id was already used' using errcode='23505';end if;
  return jsonb_build_object('id',r.id,'outbox_id',r.outbox_id,'handled_at',r.handled_at);
 end if;
 if o.id is null or o.revision is distinct from p_expected_revision or o.state in('accepted','delivered') then
  raise exception 'This message changed. Check it again before you mark it handled.' using errcode='PT409';end if;
 if exists(select 1 from public.message_problem_reviews where outbox_id=o.id and outbox_revision=o.revision) then
  raise exception 'Someone already marked this message handled.' using errcode='PT409';end if;
 insert into public.message_problem_reviews(id,outbox_id,outbox_revision,outbox_state,reason,handled_by)
 values(p_request_id,o.id,o.revision,o.state,words,actor) returning * into r;
 return jsonb_build_object('id',r.id,'outbox_id',r.outbox_id,'handled_at',r.handled_at);
end $$;

-- Newest first. "unchanged" is false once the message moved on after it was handled.
create function public.read_handled_messages(p_actor_id uuid,p_before_at timestamptz default null,p_before_id uuid default null,p_limit integer default 20) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare items jsonb;more boolean;
begin
 perform public.clinic_settings_actor(p_actor_id);
 if p_limit is null or p_limit not between 1 and 100 or (p_before_at is null)<>(p_before_id is null) then raise exception 'A valid page is required' using errcode='23514';end if;
 with rows as(
  select r.id,r.outbox_id,r.reason,r.handled_at,p.full_name handled_by,o.revision=r.outbox_revision unchanged
  from public.message_problem_reviews r join public.communication_outbox o on o.id=r.outbox_id join public.profiles p on p.id=r.handled_by
  where p_before_at is null or (r.handled_at,r.id)<(p_before_at,p_before_id)
  order by r.handled_at desc,r.id desc limit p_limit+1
 ),page as(select * from rows order by handled_at desc,id desc limit p_limit)
 select coalesce((select jsonb_agg(to_jsonb(g) order by handled_at desc,id desc) from page g),'[]'),(select count(*)>p_limit from rows) into items,more;
 return jsonb_build_object('items',items,'has_more',more);
end $$;

-- 2. Care reminders after a pet is renamed or changes household. The stopped reminder
-- stays as history. Its replacement is a new row that names it, and the key below allows
-- one original and one replacement per stopped reminder, however often this runs.
alter table public.care_reminder_jobs
 -- Why the pet's change stopped it. Null on older rows: nobody recorded what changed, so a person decides.
 add column patient_change text check(patient_change in('renamed','household','inactive')),
 add column replaces_job_id uuid unique references public.care_reminder_jobs(id),
 add constraint care_reminder_jobs_patient_change_stopped check(patient_change is null or status='invalidated'),
 drop constraint care_reminder_jobs_source_kind_source_id_source_version_mes_key,
 add constraint care_reminder_jobs_one_per_source unique nulls not distinct
  (source_kind,source_id,source_version,message_template_id,message_template_version,replaces_job_id);

create or replace function public.care_invalidate_jobs() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if tg_table_name='patient_vaccine_due_plans' then update public.care_reminder_jobs set status='invalidated',invalidated_at=now(),invalidation_reason='Vaccine plan revised or retired' where source_kind='vaccine' and source_id=new.id and status='pending';
 elsif tg_table_name='patient_lab_orders' then update public.care_reminder_jobs set status='invalidated',invalidated_at=now(),invalidation_reason='Lab order revised or cancelled' where source_kind='lab' and source_id=new.id and status='pending';
 elsif tg_table_name='care_message_templates' then update public.care_reminder_jobs set status='invalidated',invalidated_at=now(),invalidation_reason='Approved message template revised or retired' where message_template_id=new.id and status='pending';
 elsif tg_table_name='pets' and row(new.archived_at,new.deceased_at,new.client_id,new.name) is distinct from row(old.archived_at,old.deceased_at,old.client_id,old.name) then
  update public.care_reminder_jobs set status='invalidated',invalidated_at=now(),invalidation_reason='Patient status, household or name changed',
   patient_change=case when new.archived_at is not null or new.deceased_at is not null or old.archived_at is not null or old.deceased_at is not null then 'inactive'
    when new.client_id is distinct from old.client_id then 'household' else 'renamed' end
  where pet_id=new.id and status='pending';
  -- A pet that dies or is archived before its reminder was written again gets nothing, even if restored later.
  if new.archived_at is not null or new.deceased_at is not null then
   update public.care_reminder_jobs j set patient_change='inactive' where pet_id=new.id and patient_change in('renamed','household')
    and not exists(select 1 from public.care_reminder_jobs n where n.replaces_job_id=j.id);
  end if;
 end if;return new;
end $$;

-- The one stopped reminder that may be written again: the pet was renamed or moved, is
-- still active, and nothing was ever handed to a provider or stopped for any other reason.
create function public.care_reminder_to_replace_internal(p_source_kind text,p_source_id uuid,p_template_id uuid) returns uuid
language sql stable security definer set search_path=public as $$
 select j.id from public.care_reminder_jobs j join public.pets p on p.id=j.pet_id
 where j.source_kind=p_source_kind and j.source_id=p_source_id and j.message_template_id=p_template_id
  and j.status='invalidated' and j.patient_change in('renamed','household') and p.archived_at is null and p.deceased_at is null
  and not exists(select 1 from public.care_reminder_jobs n where n.replaces_job_id=j.id)
  and not exists(select 1 from public.reminder_outbox_links l left join public.communication_outbox o on o.id=l.outbox_id
   where l.job_kind='care' and l.job_id=j.id and (l.state='queued' and o.state='failed' and o.last_error='reminder_source_or_recipient_ineligible'
    and o.first_attempt_at is null and o.attempt_started_at is null and o.provider_message_id is null) is not true)
 order by j.created_at desc,j.source_version desc,j.id limit 1
$$;
revoke all on function public.care_reminder_to_replace_internal(text,uuid,uuid) from public,anon,authenticated,service_role;

-- Same checks as before. A replacement is built from the pet, household and care item as they are now.
CREATE OR REPLACE FUNCTION public.enqueue_care_reminder(p_id uuid, p_source_kind text, p_source_id uuid, p_expected_source_version integer, p_message_template_id uuid, p_expected_template_version integer)
 RETURNS care_reminder_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare _lrv_care_gate boolean:=public.care_eligibility_lock(); r public.care_reminder_jobs;t public.care_message_templates;p public.pets;v public.patient_vaccine_due_plans;l public.patient_lab_orders;cp public.patient_care_plans;patient_id uuid;due date;care_name text;snapshot jsonb;body text;part record;replaced uuid;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Service enqueue only' using errcode='42501';end if;
 if p_id is null then raise exception 'Stable job ID required' using errcode='23514';end if;
 if p_source_kind='vaccine' then select pet_id into patient_id from public.patient_vaccine_due_plans where id=p_source_id;
 elsif p_source_kind='lab' then select pet_id into patient_id from public.patient_lab_orders where id=p_source_id;
 elsif p_source_kind='care_plan' then select pet_id into patient_id from public.patient_care_plans where id=p_source_id;
 else raise exception 'Unsupported reminder source' using errcode='23514';end if;
 select * into p from public.pets where id=patient_id and archived_at is null and deceased_at is null for share;if not found then raise exception 'Reminder requires an active patient' using errcode='23514';end if;
 if p_source_kind='vaccine' then
  select * into v from public.patient_vaccine_due_plans where id=p_source_id for share;
  if v.version is distinct from p_expected_source_version or v.status<>'current' or not v.reminders_enabled or exists(select 1 from public.patient_treatment_corrections where treatment_id=v.treatment_id) then raise exception 'Vaccine due source is not current or enabled' using errcode='PT409';end if;
  due=v.current_due_on;care_name=v.template_snapshot->>'name';snapshot=to_jsonb(v);
 elsif p_source_kind='care_plan' then
  select * into cp from public.patient_care_plans where id=p_source_id for share;
  if cp.id is null or cp.version is distinct from p_expected_source_version or not cp.reminders_enabled or not public.care_plan_source_is_current(cp.id) then raise exception 'Reviewed recurring care source is not current or enabled' using errcode='PT409';end if;
  due=cp.due_on;care_name=cp.name;snapshot=to_jsonb(cp);
 else
  select * into l from public.patient_lab_orders where id=p_source_id for share;
  if l.version is distinct from p_expected_source_version or l.status not in ('planned','ordered') or not l.reminders_enabled or l.due_date is null then raise exception 'Lab due source is not current or enabled' using errcode='PT409';end if;
  due=l.due_date;care_name=l.test_name;snapshot=to_jsonb(l);
 end if;
 select * into t from public.care_message_templates where id=p_message_template_id for share;
 if t.id is null or not t.active or t.version is distinct from p_expected_template_version then raise exception 'Message template changed or retired' using errcode='PT409';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,16));
 select * into r from public.care_reminder_jobs where id=p_id;
 if found then if row(r.source_kind,r.source_id,r.source_version,r.message_template_id,r.message_template_version) is distinct from row(p_source_kind,p_source_id,p_expected_source_version,p_message_template_id,p_expected_template_version) then raise exception 'Job ID reused with changed request' using errcode='42501';end if;return r;end if;
 -- A separate stable request ID for the same source/template version still returns the one canonical job.
 perform pg_advisory_xact_lock(hashtextextended(p_source_kind||p_source_id::text||p_expected_source_version::text||p_message_template_id::text||p_expected_template_version::text,17));
 replaced:=public.care_reminder_to_replace_internal(p_source_kind,p_source_id,p_message_template_id);
 -- A recurring plan's next occurrence is new care, not the stopped reminder written again.
 if p_source_kind='care_plan' and not exists(select 1 from public.care_reminder_jobs where id=replaced and source_snapshot->>'occurrence_id'=cp.occurrence_id::text) then replaced:=null;end if;
 select * into r from public.care_reminder_jobs j where source_kind=p_source_kind and source_id=p_source_id and source_version=p_expected_source_version and message_template_id=p_message_template_id and message_template_version=p_expected_template_version
  and not exists(select 1 from public.care_reminder_jobs n where n.replaces_job_id=j.id);
 if found and r.id is distinct from replaced then return r;end if;
 body='';for part in select m[1] as token from regexp_matches(t.body,'(\{\{patient_name\}\}|\{\{care_name\}\}|\{\{due_date\}\}|[^{}]+)','g') m loop body=body||case part.token when '{{patient_name}}' then p.name when '{{care_name}}' then care_name when '{{due_date}}' then due::text else part.token end;end loop;
 insert into public.care_reminder_jobs(id,source_kind,source_id,source_version,pet_id,client_id,message_template_id,message_template_version,channel,scheduled_on,due_on,rendered_body,source_snapshot,template_snapshot,replaces_job_id) values(p_id,p_source_kind,p_source_id,p_expected_source_version,p.id,p.client_id,t.id,t.version,t.channel,due-t.days_before,due,body,snapshot,to_jsonb(t),replaced) returning * into r;return r;
end $function$;

-- A renamed pet's recurring care plan already gets a new version, so only vaccine and lab
-- reminders need to be offered to the queue again.
CREATE OR REPLACE FUNCTION public.reminder_scheduler_candidates_internal()
 RETURNS TABLE(job_kind text, job_id uuid, policy_id uuid, source_id uuid, source_kind text, source_version integer, template_id uuid, template_version integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
select x.* from (
  select 'care'::text job_kind,case when j.status='pending' then j.id end job_id,p.id policy_id,v.id source_id,'vaccine'::text source_kind,v.version source_version,t.id template_id,t.version template_version
  from public.reminder_automation_policies p join public.care_message_templates t on t.id=p.message_template_id and t.version=p.message_template_version and t.active
  join public.patient_vaccine_due_plans v on p.source_kind='vaccine' and v.status='current' and v.reminders_enabled and v.current_due_on<=(now() at time zone 'America/Denver')::date+t.days_before
  left join public.care_reminder_jobs j on j.source_kind='vaccine' and j.source_id=v.id and j.source_version=v.version and j.message_template_id=t.id and j.message_template_version=t.version
   and not exists(select 1 from public.care_reminder_jobs n where n.replaces_job_id=j.id)
  where p.enabled and exists(select 1 from public.pets patient where patient.id=v.pet_id and patient.archived_at is null and patient.deceased_at is null)
   and (j.id is null or j.status='pending' and not exists(select 1 from public.reminder_outbox_links h where h.job_kind='care' and h.job_id=j.id)
    or j.id=public.care_reminder_to_replace_internal('vaccine',v.id,t.id))
  union all
  select 'care',case when j.status='pending' then j.id end,p.id,l.id,'lab',l.version,t.id,t.version
  from public.reminder_automation_policies p join public.care_message_templates t on t.id=p.message_template_id and t.version=p.message_template_version and t.active
  join public.patient_lab_orders l on p.source_kind='lab' and l.status in ('planned','ordered') and l.reminders_enabled and l.due_date<=(now() at time zone 'America/Denver')::date+t.days_before
  left join public.care_reminder_jobs j on j.source_kind='lab' and j.source_id=l.id and j.source_version=l.version and j.message_template_id=t.id and j.message_template_version=t.version
   and not exists(select 1 from public.care_reminder_jobs n where n.replaces_job_id=j.id)
  where p.enabled and exists(select 1 from public.pets patient where patient.id=l.pet_id and patient.archived_at is null and patient.deceased_at is null)
   and (j.id is null or j.status='pending' and not exists(select 1 from public.reminder_outbox_links h where h.job_kind='care' and h.job_id=j.id)
    or j.id=public.care_reminder_to_replace_internal('lab',l.id,t.id))
  union all
  select 'appointment',ar.id,p.id,a.id,'appointment',a.version,t.id,t.version
  from public.reminder_automation_policies p join public.care_message_templates t on t.id=p.message_template_id and t.version=p.message_template_version and t.active
  join public.appointment_reminders ar on p.source_kind in ('appointment','housecall','teleconsult') and ar.channel=p.channel and ar.status='PENDING' and ar.remind_at<=now()
  join public.appointments a on a.id=ar.appointment_id and a.version=ar.appointment_version and p.source_kind=public.appointment_reminder_policy_source(a.visit_type)
      and public.appointment_reminder_wording_ok(p.source_kind,t.body,p.subject) and a.status in ('SCHEDULED','CONFIRMED') and a.scheduled_at>now()
  where p.enabled and not exists(select 1 from public.reminder_outbox_links h where h.job_kind='appointment' and h.job_id=ar.id)
  union all
  select 'care',j.id,policy.id,cp.id,'care_plan',cp.version,t.id,t.version
  from public.reminder_automation_policies policy join public.care_plan_delivery_windows w on w.policy_id=policy.id
  join public.care_message_templates t on t.id=policy.message_template_id and t.version=policy.message_template_version and t.active
  join public.patient_care_plans cp on policy.source_kind='care_plan' and cp.status='current' and cp.reminders_enabled
   and cp.due_on<=(clock_timestamp() at time zone 'America/Denver')::date+t.days_before
  join public.pets patient on patient.id=cp.pet_id and patient.archived_at is null and patient.deceased_at is null
  join public.clients client on client.id=patient.client_id and public.appointment_reminder_channel(client.id)=policy.channel
  left join public.care_reminder_jobs j on j.source_kind='care_plan' and j.source_id=cp.id and j.source_version=cp.version and j.message_template_id=t.id and j.message_template_version=t.version
  where policy.enabled and public.care_plan_source_is_current(cp.id) and (j.id is null or j.status='pending')
   and not public.care_occurrence_has_handoff(cp.occurrence_id)
   and public.care_window_next_open(w.start_minute,w.end_minute,statement_timestamp())<=statement_timestamp()
   and not exists(select 1 from public.reminder_outbox_links h where h.job_kind='care' and h.job_id=j.id)
 ) x order by x.job_kind,x.source_kind,x.source_id
$function$;

-- What only the server knows about a message on the problem list. "handled" counts only
-- while the message is exactly as it was when someone marked it.
create function public.read_message_problem_facts(p_actor_id uuid,p_outbox_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
 perform public.clinic_settings_actor(p_actor_id);
 if p_outbox_ids is null or cardinality(p_outbox_ids)>100 then raise exception 'Up to 100 messages at a time' using errcode='23514';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'revision',o.revision,
   'handled',exists(select 1 from public.message_problem_reviews r where r.outbox_id=o.id and r.outbox_revision=o.revision),
   'written_again',exists(select 1 from public.reminder_outbox_links l join public.care_reminder_jobs n on n.replaces_job_id=l.job_id where l.job_kind='care' and l.outbox_id=o.id)
    or exists(select 1 from public.reminder_outbox_links l join public.appointment_reminders n on n.replaces_reminder_id=l.job_id where l.job_kind='appointment' and l.outbox_id=o.id)) order by o.id)
  from public.communication_outbox o where o.id=any(p_outbox_ids)),'[]');
end $$;

-- 3. A new visit note or addendum is saved once, even when the reply is lost and the same
-- save is sent again while the first is still on its way. The rules for who may write,
-- edit and sign are the existing functions'; these only remember the request.
create table public.clinical_save_requests(
 id uuid primary key,
 actor_id uuid not null references public.profiles(id) on delete restrict,
 -- A fingerprint, never the text. Null once the request was closed without saving.
 request_hash text,
 encounter_id uuid references public.clinical_encounters(id) on delete restrict,
 addendum_id uuid references public.clinical_addenda(id) on delete restrict,
 created_at timestamptz not null default clock_timestamp(),
 check(num_nonnulls(encounter_id,addendum_id)=case when request_hash is null then 0 else 1 end)
);
alter table public.clinical_save_requests enable row level security;
revoke all on public.clinical_save_requests from public,anon,authenticated,service_role;
create trigger clinical_save_requests_immutable before update or delete on public.clinical_save_requests
 for each row execute function public.operations_run_immutable();

create function public.clinical_save_request_internal(p_id uuid,p_actor uuid,p_hash text) returns public.clinical_save_requests
language plpgsql security definer set search_path=public as $$
declare r public.clinical_save_requests;
begin
 if p_id is null then raise exception 'A request id is required' using errcode='23514';end if;
 -- A second copy waits here until the first has finished, then finds what it saved.
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,1670003));
 select * into r from public.clinical_save_requests where id=p_id;
 if found and r.actor_id<>p_actor then raise exception 'This request id was already used' using errcode='23505';end if;
 if found and p_hash is not null then
  if r.request_hash is null then raise exception 'This save was replaced by a newer one. Check the saved history.' using errcode='PT409';end if;
  if r.request_hash<>p_hash then raise exception 'This request id was already used' using errcode='23505';end if;
 end if;
 return r;
end $$;

create function public.save_new_clinical_encounter(p_request_id uuid,p_pet_id uuid,p_visit_at timestamptz,p_visit_type text,p_location text,p_subjective text,p_objective text,p_assessment text,p_plan text) returns public.clinical_encounters
language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.clinical_require_staff();r public.clinical_save_requests;result public.clinical_encounters;
 hash text:=md5(jsonb_build_array('encounter',p_pet_id,extract(epoch from p_visit_at),p_visit_type,p_location,p_subjective,p_objective,p_assessment,p_plan)::text);
begin
 r:=public.clinical_save_request_internal(p_request_id,actor,hash);
 if r.id is not null then select * into strict result from public.clinical_encounters where id=r.encounter_id;return result;end if;
 result:=public.save_clinical_encounter(null,p_pet_id,null,p_visit_at,p_visit_type,p_location,p_subjective,p_objective,p_assessment,p_plan);
 insert into public.clinical_save_requests(id,actor_id,request_hash,encounter_id) values(p_request_id,actor,hash,result.id);
 return result;
end $$;

create function public.save_new_clinical_addendum(p_request_id uuid,p_encounter_id uuid,p_content text) returns public.clinical_addenda
language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.clinical_require_staff();r public.clinical_save_requests;result public.clinical_addenda;
 hash text:=md5(jsonb_build_array('addendum',p_encounter_id,p_content)::text);
begin
 r:=public.clinical_save_request_internal(p_request_id,actor,hash);
 if r.id is not null then select * into strict result from public.clinical_addenda where id=r.addendum_id;return result;end if;
 result:=public.add_clinical_addendum(p_encounter_id,p_content);
 insert into public.clinical_save_requests(id,actor_id,request_hash,addendum_id) values(p_request_id,actor,hash,result.id);
 return result;
end $$;

-- For text edited after a lost reply: says what the first save created, or closes that
-- request so a late copy of it is refused.
create function public.settle_clinical_save(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.clinical_require_staff();r public.clinical_save_requests;
begin
 r:=public.clinical_save_request_internal(p_request_id,actor,null);
 if r.id is null then insert into public.clinical_save_requests(id,actor_id) values(p_request_id,actor);end if;
 return jsonb_build_object('encounter_id',r.encounter_id,'addendum_id',r.addendum_id);
end $$;
revoke all on function public.clinical_save_request_internal(uuid,uuid,text) from public,anon,authenticated,service_role;

-- 4. A worker whose own switch is off answers 203 (supabase/functions/_shared/switched-off.ts).
-- That is now stored as "disabled". Earlier rows keep "ok" with 203 and stay readable.
alter table public.scheduler_job_results
 drop constraint scheduler_job_results_outcome_check,
 drop constraint scheduler_job_results_check,
 add constraint scheduler_job_results_outcome_check check(outcome in('ok','failed','configuration_missing','disabled')),
 add constraint scheduler_job_results_check check(
  (outcome='ok' and status_code between 200 and 299 and error_message is null)
  or outcome='failed'
  or (outcome='configuration_missing' and status_code is null and error_message is not null)
  or (outcome='disabled' and status_code=203 and error_message is null));
-- 5. Invoice reminders use the same request receipts as the other workers.
alter table public.scheduler_job_runs
 drop constraint scheduler_job_runs_job_check,
 add constraint scheduler_job_runs_job_check check(job in('dispatch-outbox','process-inbound','process-stripe-events','queue-reminders','cleanup-abandoned-attachment','reconcile-operational-tasks','queue-invoice-reminders'));

create or replace function public.scheduler_reconcile() returns integer
language plpgsql security definer set search_path=public,extensions as $$
declare _resolved integer;
begin
  with unresolved as (
    select r.id, r.request_id
      from public.scheduler_job_runs r
     where r.request_id is not null
       and not exists (select 1 from public.scheduler_job_results s where s.run_id = r.id)
  ), answered as (
    select u.id, resp.status_code, resp.error_msg, resp.timed_out
      from unresolved u
      join net._http_response resp on resp.id = u.request_id
  )
  insert into public.scheduler_job_results(run_id, outcome, status_code, error_message)
  select a.id,
         case when a.error_msg is not null or a.timed_out then 'failed'
              when a.status_code = 203 then 'disabled'
              when a.status_code between 200 and 299 then 'ok' else 'failed' end,
         a.status_code,
         coalesce(a.error_msg, case when a.timed_out then 'request timed out' end)
    from answered a;
  get diagnostics _resolved = row_count;
  return _resolved;
end $$;

-- The hours invoice reminders are looked for. The dispatcher and the overdue check share it.
create function public.invoice_reminder_hour_internal(p_at timestamptz) returns boolean
language sql stable set search_path=public as $$ select extract(hour from p_at at time zone 'America/Denver') between 9 and 16 $$;
revoke all on function public.invoice_reminder_hour_internal(timestamptz) from public,anon,authenticated,service_role;

create or replace function public.scheduler_dispatch_invoice_reminders() returns void language plpgsql security definer set search_path=public,extensions as $$
declare project_url text;worker_key text;missing text;request_id bigint;transport_id uuid;begin
 if (select (definition->>'enabled')::boolean from invoice_reminder_policies order by version desc limit 1) is distinct from true then return;end if;
 -- Daily email jobs are discovered during Denver business hours only. Outbox
 -- transport and global live/test mode remain the existing dispatcher's job.
 if not public.invoice_reminder_hour_internal(clock_timestamp()) then return;end if;
 select decrypted_secret into project_url from vault.decrypted_secrets where name='project_url' limit 1;
 select decrypted_secret into worker_key from vault.decrypted_secrets where name='scheduler_worker_key' limit 1;
 missing:=nullif(concat_ws(', ',case when project_url is null then 'project_url' end,case when worker_key is null then 'scheduler_worker_key' end),'');
 if missing is not null then
  insert into scheduler_job_runs(job,url_path) values('queue-invoice-reminders','/functions/v1/queue-invoice-reminders') returning id into transport_id;
  insert into scheduler_job_results(run_id,outcome,error_message) values(transport_id,'configuration_missing','Missing Vault secret(s): '||missing);
  return;
 end if;
 if project_url !~ '^https://(mgadheotkdnrsatfivjy|kothoqicubowyhwfsrte)\.supabase\.co$' then raise exception 'Known practice scheduler backend required' using errcode='23514';end if;
 request_id:=net.http_post(url:=project_url||'/functions/v1/queue-invoice-reminders',headers:=jsonb_build_object('apikey',worker_key,'Content-Type','application/json'),body:=jsonb_build_object('run_id',gen_random_uuid(),'limit',25),timeout_milliseconds:=30000);
 insert into scheduler_job_runs(job,url_path,request_id) values('queue-invoice-reminders','/functions/v1/queue-invoice-reminders',request_id);
end $$;

-- Jobs that run inside the database have no request receipt. pg_cron already records
-- each run, so that record is read rather than copied. Empty where pg_cron is absent.
create function public.scheduler_database_jobs_internal() returns table(job text,active boolean,requested_at timestamptz,outcome text,error_message text)
language plpgsql stable security definer set search_path=public as $$
begin
 if to_regclass('cron.job') is null or to_regclass('cron.job_run_details') is null then return;end if;
 return query execute $q$
  select j.jobname::text,j.active,d.start_time,
   case d.status when 'succeeded' then 'ok' when 'failed' then 'failed' else 'dispatched' end,
   case when d.status='failed' then coalesce(nullif(left(split_part(d.return_message,E'\n',1),200),''),'No reason was recorded') end
  from cron.job j left join lateral(select * from cron.job_run_details x where x.jobid=j.jobid and x.start_time is not null order by x.runid desc limit 1) d on true
  where j.jobname in('scheduler-reconcile','purge-expired-email-payloads','workforce-hourly')$q$;
end $$;
revoke all on function public.scheduler_database_jobs_internal() from public,anon,authenticated,service_role;

create or replace function public.operations_scheduler_jobs() returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare _items jsonb;
begin
  perform public.operations_require_admin();
  with latest as (
    select r.job, r.requested_at, r.id as run_id, r.reconciliation_run_id,
           row_number() over (partition by r.job order by r.requested_at desc, r.id desc) as rn
      from public.scheduler_job_runs r
  ), known as (
    select l.job, l.requested_at, l.reconciliation_run_id, coalesce(s.outcome,'dispatched') outcome, s.status_code, s.error_message
      from latest l left join public.scheduler_job_results s on s.run_id = l.run_id
     where l.rn = 1
    union all
    select d.job, d.requested_at, null, d.outcome, null, d.error_message from public.scheduler_database_jobs_internal() d where d.requested_at is not null
  ), switched_off as (
    -- Only the jobs the practice turns on for itself. Any other job that stops is overdue.
    select 'reconcile-operational-tasks' job where not coalesce((select enabled from public.operational_reconciliation_policy order by version desc limit 1),false)
    union all select 'queue-invoice-reminders' where (select (definition->>'enabled')::boolean from public.invoice_reminder_policies order by version desc limit 1) is distinct from true
    union all select d.job from public.scheduler_database_jobs_internal() d where d.job='workforce-hourly' and not d.active
  ), shaped as (
    select coalesce(k.job,o.job) job, k.requested_at, k.reconciliation_run_id,
           case when o.job is null then k.outcome else 'disabled' end outcome,
           case when o.job is null then k.status_code end status_code,
           case when o.job is null then k.error_message end error_message,
           o.job is not null off,
           case coalesce(k.job,o.job) when 'queue-reminders' then interval '15 minutes'
                      when 'cleanup-abandoned-attachment' then interval '30 minutes' when 'reconcile-operational-tasks' then interval '5 minutes'
                      when 'queue-invoice-reminders' then interval '1 hour' when 'workforce-hourly' then interval '1 hour'
                      when 'purge-expired-email-payloads' then interval '1 day'
                      else interval '1 minute' end as cadence
      from known k full join switched_off o on o.job=k.job
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'job', job,
           'requested_at', requested_at,
           'outcome', outcome,
           'status_code', status_code, 'cadence_seconds', extract(epoch from cadence)::integer, 'reconciliation_run_id', reconciliation_run_id,
           'error_message', error_message,
           -- Overdue after three missed runs. Invoice reminders are due only in their own hours.
           'stale', not off and requested_at < case when job='queue-invoice-reminders' then
              (select s from generate_series(date_trunc('hour',now())-interval '3 days',date_trunc('hour',now()),interval '1 hour') s
               where public.invoice_reminder_hour_internal(s) order by s desc offset 2 limit 1)
             else now() - (cadence * 3) end
         ) order by job), '[]'::jsonb)
    into _items
    from shaped;
  return jsonb_build_object('observed_at', statement_timestamp(), 'jobs', _items);
end $$;

revoke all on function public.mark_message_handled(uuid,uuid,uuid,bigint,text),public.read_handled_messages(uuid,timestamptz,uuid,integer),
 public.read_message_problem_facts(uuid,uuid[]),public.save_new_clinical_encounter(uuid,uuid,timestamptz,text,text,text,text,text,text),
 public.save_new_clinical_addendum(uuid,uuid,text),public.settle_clinical_save(uuid) from public,anon,authenticated,service_role;
grant execute on function public.mark_message_handled(uuid,uuid,uuid,bigint,text),public.read_handled_messages(uuid,timestamptz,uuid,integer),
 public.read_message_problem_facts(uuid,uuid[]),public.save_new_clinical_encounter(uuid,uuid,timestamptz,text,text,text,text,text,text),
 public.save_new_clinical_addendum(uuid,uuid,text),public.settle_clinical_save(uuid) to authenticated;

-- 6 and 7. Owner decisions on visit reminders.
-- 6. A visit's reminder no longer stops because the person who last saved the visit, or
-- wrote the wording, has left. The approver must still be active.
-- 7. After a client stops texts, a visit's reminder goes by email when email is allowed and
-- approved email wording exists. If they start texts again, unsent reminders go by text.
-- Each reminder still has one message at most: a changed channel is a new row that names the
-- stopped one, and nothing that was ever handed to a provider is written again.
alter table public.appointment_reminders
 add column texts_stopped boolean not null default false,
 add column replaces_reminder_id uuid unique references public.appointment_reminders(id),
 add constraint appointment_reminders_texts_stopped_email check(not texts_stopped or channel='EMAIL');
comment on column public.appointment_reminders.texts_stopped is 'By email only because the client stopped texts.';
alter table public.appointment_reminders drop constraint appointment_reminders_revision_unique;
alter table public.appointment_reminders add constraint appointment_reminders_revision_unique
 unique nulls not distinct(appointment_id,appointment_version,remind_at,channel,replaces_reminder_id);

-- True once the client said stop. Never having agreed to texts is a different case.
create function public.client_texts_stopped_internal(p_client_id uuid) returns boolean
language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.clients c cross join lateral(select public.communication_recipient('SMS',c.primary_phone) as phone)r
 where c.id=p_client_id and r.phone is not null and (
  exists(select 1 from public.communication_suppressions s where s.channel='SMS' and s.recipient=r.phone)
  or exists(select 1 from public.communication_provider_events e where e.provider='twilio' and e.event_type='inbound' and e.state in('pending','claimed','review')
   and e.metadata->>'opt_action'='STOP' and e.metadata->>'from'=r.phone)
  or exists(select 1 from public.sms_consent s where s.client_id=c.id and public.communication_recipient('SMS',s.phone_number)=r.phone and not s.opted_in and s.opted_out_at is not null)))
$$;

create function public.visit_reminder_wording_ready_internal(p_visit_type text,p_channel text) returns boolean
language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.reminder_automation_policies p join public.care_message_templates t on t.id=p.message_template_id
  where p.source_kind=public.appointment_reminder_policy_source(p_visit_type) and p.channel=p_channel and p.enabled and public.is_active_staff(p.approved_by)
   and t.active and t.version=p.message_template_version and upper(t.channel)=p.channel and public.appointment_reminder_wording_ok(p.source_kind,t.body,p.subject))
$$;

-- Null when this visit's reminder may go by email, else the first thing in the way.
create function public.visit_email_blocker_internal(p_client_id uuid,p_visit_type text) returns text
language sql stable security definer set search_path=public as $$
 select case when r.email is null then 'no_email' when public.communication_is_suppressed('EMAIL',r.email,c.id) then 'not_allowed'
  when not public.visit_reminder_wording_ready_internal(p_visit_type,'EMAIL') then 'no_wording' end
 from public.clients c cross join lateral(select public.communication_recipient('EMAIL',c.primary_email) as email)r where c.id=p_client_id
$$;

-- The one rule for which channel a reminder uses now. A reminder that was sent, may have
-- been sent, was handled by a person or was stopped for another reason keeps its channel.
create function public.visit_reminder_channel_internal(p_reminder public.appointment_reminders) returns text
language plpgsql stable security definer set search_path=public as $$
declare a public.appointments;l public.reminder_outbox_links;o public.communication_outbox;stopped boolean;begin
 if p_reminder.channel='EMAIL' and not p_reminder.texts_stopped then return 'EMAIL';end if;
 select * into l from public.reminder_outbox_links where job_kind='appointment' and job_id=p_reminder.id;
 if l.job_id is null and p_reminder.status<>'PENDING' or p_reminder.status not in('PENDING','SKIPPED') or p_reminder.error_message is not distinct from 'Patient inactive' then return p_reminder.channel;end if;
 if l.state='queued' then
  select * into o from public.communication_outbox where id=l.outbox_id;
  if o.first_attempt_at is not null or o.attempt_started_at is not null or o.attempt_count<>0 or o.provider_message_id is not null
   or (o.state in('pending','claimed') or o.state='failed' and o.last_error in('reminder_source_or_recipient_ineligible','recipient_or_actor_ineligible','recipient_suppressed','reminder_channel_changed')) is not true
   or exists(select 1 from public.message_problem_reviews where outbox_id=o.id) then return p_reminder.channel;end if;
 end if;
 select * into a from public.appointments where id=p_reminder.appointment_id;
 stopped:=public.client_texts_stopped_internal(a.client_id);
 if p_reminder.channel='SMS' then
  return case when stopped and public.visit_email_blocker_internal(a.client_id,a.visit_type) is null then 'EMAIL' else 'SMS' end;
 end if;
 return case when not stopped and public.visit_reminder_wording_ready_internal(a.visit_type,'SMS')
  and exists(select 1 from public.clients c cross join lateral(select public.communication_recipient('SMS',c.primary_phone) as phone)r
   where c.id=a.client_id and r.phone is not null and not public.communication_is_suppressed('SMS',r.phone,c.id)) then 'SMS' else 'EMAIL' end;
end $$;

-- A visit booked after a STOP already gets an email row. Remember why, so a START can undo it.
create function public.appointment_reminder_texts_stopped() returns trigger language plpgsql security definer set search_path=public as $$
begin
 new.texts_stopped:=new.channel='EMAIL' and (new.texts_stopped or exists(select 1 from public.appointments a join public.clients c on c.id=a.client_id
  where a.id=new.appointment_id and coalesce(c.preferred_channel::text,'SMS')<>'EMAIL' and public.client_texts_stopped_internal(c.id)));
 return new;
end $$;
create trigger appointment_reminder_texts_stopped before insert on public.appointment_reminders
 for each row execute function public.appointment_reminder_texts_stopped();

-- Runs before each queueing pass. Safe to repeat: one replacement per stopped row, and a
-- message a worker holds or has tried is left alone.
create function public.move_visit_reminders_internal() returns void language plpgsql security definer set search_path=public as $$
declare _lrv_care_gate boolean:=public.care_eligibility_lock();r record;ar public.appointment_reminders;l public.reminder_outbox_links;o public.communication_outbox;target text;begin
 for r in select x.id from public.appointment_reminders x join public.appointments a on a.id=x.appointment_id and a.version=x.appointment_version
   join public.pets p on p.id=a.pet_id and p.client_id=a.client_id and p.archived_at is null and p.deceased_at is null
  where a.status in('SCHEDULED','CONFIRMED') and a.scheduled_at>now() and x.status in('PENDING','SKIPPED')
   and not exists(select 1 from public.appointment_reminders n where n.replaces_reminder_id=x.id)
   and public.visit_reminder_channel_internal(x)<>x.channel order by x.id
 loop
  select * into l from public.reminder_outbox_links where job_kind='appointment' and job_id=r.id for update;
  o:=null;
  if l.state='queued' then
   select * into o from public.communication_outbox where id=l.outbox_id and state in('pending','failed') for update skip locked;
   if o.id is null then continue;end if;
  end if;
  select * into ar from public.appointment_reminders where id=r.id for update;
  target:=public.visit_reminder_channel_internal(ar);
  if target=ar.channel then continue;end if;
  if l.job_id is null then
   update public.appointment_reminders set channel=target,texts_stopped=target='EMAIL' where id=ar.id;
   continue;
  end if;
  if o.state='pending' then
   update public.communication_outbox set state='failed',last_error='reminder_channel_changed',updated_at=clock_timestamp() where id=o.id;
  end if;
  if l.state='queued' then
   update public.reminder_outbox_links set invalidated_at=coalesce(invalidated_at,clock_timestamp()),reason=coalesce(reason,'reminder_channel_changed') where job_kind='appointment' and job_id=ar.id;
  end if;
  perform public.block_reminder_job('appointment',ar.id,'Reminder channel changed');
  insert into public.appointment_reminders(appointment_id,appointment_version,remind_at,channel,texts_stopped,status,replaces_reminder_id)
   values(ar.appointment_id,ar.appointment_version,ar.remind_at,target,target='EMAIL','PENDING',ar.id);
 end loop;
end $$;
revoke all on function public.client_texts_stopped_internal(uuid),public.visit_reminder_wording_ready_internal(text,text),public.visit_email_blocker_internal(uuid,text),
 public.visit_reminder_channel_internal(public.appointment_reminders),public.appointment_reminder_texts_stopped(),public.move_visit_reminders_internal() from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.queue_due_reminders(p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare _lrv_care_gate boolean:=public.care_eligibility_lock(); candidate record;job public.care_reminder_jobs;link public.reminder_outbox_links;queued integer=0;blocked integer=0;skipped integer=0;
begin perform public.communication_require_service();if p_limit is null or p_limit not between 1 and 100 then raise exception 'Queue limit must be 1 to 100' using errcode='23514';end if;
 perform public.move_visit_reminders_internal();
 for candidate in
 select * from public.reminder_scheduler_candidates_internal() order by job_kind,source_kind,source_id limit p_limit
 loop
  begin
   if candidate.job_kind='care' then job=public.enqueue_care_reminder(coalesce(candidate.job_id,gen_random_uuid()),candidate.source_kind,candidate.source_id,candidate.source_version,candidate.template_id,candidate.template_version);candidate.job_id=job.id;end if;
   link=public.queue_reminder_outbox(candidate.job_kind,candidate.job_id,candidate.policy_id);
   if link.state='queued' then queued=queued+1;else blocked=blocked+1;end if;
  exception when sqlstate 'PT409' or sqlstate '23514' or sqlstate '42501' then skipped=skipped+1;end;
 end loop;return jsonb_build_object('queued',queued,'blocked',blocked,'skipped',skipped,'dispatched',false);
end $function$;

CREATE OR REPLACE FUNCTION public.reminder_delivery_context(p_job_kind text, p_job_id uuid, p_policy_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare _lrv_care_gate boolean:=public.care_eligibility_lock(); policy public.reminder_automation_policies;t public.care_message_templates;j public.care_reminder_jobs;ar public.appointment_reminders;a public.appointments;v public.patient_vaccine_due_plans;l public.patient_lab_orders;p public.pets;c public.clients;actor uuid;source jsonb;body text;care_name text;due date;part record;recipient text;cp public.patient_care_plans;w public.care_plan_delivery_windows;result jsonb;own_outbox uuid;
begin
 select * into policy from public.reminder_automation_policies where id=p_policy_id for share;
 if policy.id is null or not policy.enabled or not public.is_active_staff(policy.approved_by) then return null;end if;
 select * into t from public.care_message_templates where id=policy.message_template_id for share;
 if t.id is null or not t.active or t.version<>policy.message_template_version or upper(t.channel)<>policy.channel or (p_job_kind is distinct from 'appointment' and not public.is_active_staff(t.updated_by)) then return null;end if;
 if p_job_kind='care' then
  select * into j from public.care_reminder_jobs where id=p_job_id for update;
  if j.id is null or j.status<>'pending' or j.source_kind<>policy.source_kind or upper(j.channel)<>policy.channel or j.message_template_id<>t.id or j.message_template_version<>t.version or j.scheduled_on>(clock_timestamp() at time zone 'America/Denver')::date then return null;end if;
  if j.source_kind='vaccine' then select * into v from public.patient_vaccine_due_plans where id=j.source_id for share;
   if v.id is null or v.version<>j.source_version or v.status<>'current' or not v.reminders_enabled or v.pet_id<>j.pet_id or v.current_due_on<>j.due_on or exists(select 1 from public.patient_treatment_corrections where treatment_id=v.treatment_id) then return null;end if;
   source=to_jsonb(v);actor=v.updated_by;
  elsif j.source_kind='care_plan' then
   select * into cp from public.patient_care_plans where id=j.source_id for share;
   if cp.id is null or cp.version<>j.source_version or not cp.reminders_enabled or cp.pet_id<>j.pet_id or cp.due_on<>j.due_on or not public.care_plan_source_is_current(cp.id) then return null;end if;
   select outbox_id into own_outbox from public.reminder_outbox_links where job_kind='care' and job_id=j.id;
   if public.care_occurrence_has_handoff(cp.occurrence_id,own_outbox) then return null;end if;
   source=to_jsonb(cp);actor=cp.updated_by;
  else select * into l from public.patient_lab_orders where id=j.source_id for share;
   if l.id is null or l.version<>j.source_version or l.status not in ('planned','ordered') or not l.reminders_enabled or l.pet_id<>j.pet_id or l.due_date is distinct from j.due_on then return null;end if;
   source=to_jsonb(l);actor=l.updated_by;
  end if;
  if source is distinct from j.source_snapshot or actor is distinct from (j.source_snapshot->>'updated_by')::uuid then return null;end if;
  select * into p from public.pets where id=j.pet_id for share;
  if p.client_id is distinct from j.client_id then return null;end if;body=j.rendered_body;due=j.due_on;
 elsif p_job_kind='appointment' then
  select * into ar from public.appointment_reminders where id=p_job_id for update;
  if ar.id is null or ar.status<>'PENDING' or ar.remind_at>clock_timestamp() or ar.channel<>policy.channel or policy.source_kind not in ('appointment','housecall','teleconsult') then return null;end if;
  select * into a from public.appointments where id=ar.appointment_id for share;
  if a.id is null or a.version<>ar.appointment_version or a.status not in ('SCHEDULED','CONFIRMED') or a.scheduled_at<=clock_timestamp() or a.pet_id is null then return null;end if;
  -- Sent in the name of whoever approved the rules, not whoever last saved the visit. A queued message keeps its sender.
  actor=coalesce((select approving_actor_id from public.reminder_outbox_links where job_kind='appointment' and job_id=ar.id),policy.approved_by);source=to_jsonb(a);select * into p from public.pets where id=a.pet_id for share;
  if p.client_id is distinct from a.client_id then return null;end if;
  if public.visit_reminder_channel_internal(ar) is distinct from ar.channel then return null;end if;
  due=(a.scheduled_at at time zone 'America/Denver')::date;
  if policy.source_kind is distinct from public.appointment_reminder_policy_source(a.visit_type)
    or public.appointment_reminder_wording_ok(policy.source_kind,t.body,policy.subject) is not true
    then return null; end if;
  body := public.render_appointment_reminder(a, p.name, t.body);
  if body is null then return null; end if;
 else return null;end if;
 if p.id is null or p.archived_at is not null or p.deceased_at is not null or actor is null or not public.is_active_staff(actor) then return null;end if;
 select * into c from public.clients where id=p.client_id for share;
 recipient=public.communication_recipient(policy.channel,case when policy.channel='EMAIL' then c.primary_email else c.primary_phone end);
 if recipient is null or public.communication_is_suppressed(policy.channel,recipient,c.id) or length(body)<1 or (policy.channel='SMS' and length(body)>1600) then return null;end if;
 if policy.source_kind='care_plan' then
  select * into w from public.care_plan_delivery_windows where policy_id=policy.id for share;
  if w.policy_id is null or public.appointment_reminder_channel(c.id) is distinct from policy.channel then return null;end if;
 end if;
 result:=jsonb_build_object('job_kind',p_job_kind,'job_id',p_job_id,'policy',to_jsonb(policy),'template',to_jsonb(t),'source',source,'actor_id',actor,'pet_id',p.id,'patient_name',p.name,'client_id',c.id,'recipient',recipient,'channel',policy.channel,'subject',policy.subject,'body',body,'due_on',due);
 if policy.source_kind='care_plan' then result:=result||jsonb_build_object('send_window',to_jsonb(w));end if;
 return result;
end $function$;

CREATE OR REPLACE FUNCTION public.preview_appointment_reminders(p_actor_id uuid, p_appointment_id uuid, p_pet_id uuid, p_appointment_version integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    'id', ar.id, 'remind_at', ar.remind_at, 'channel', now_by.channel, 'texts_stopped', now_by.channel='EMAIL' and ar.status<>'SKIPPED' and public.client_texts_stopped_internal(client.id), 'status', ar.status,
    'delivery', case when review.blocked then 'blocked' else outbound.state end,
    'subject', case when not review.blocked then coalesce(outbound.subject, policy.subject) end,
    'body', case when not review.blocked then coalesce(outbound.body, rendered.body) end,
    'eligibility', case
      when review.blocked then 'blocked'
      when ar.status = 'SKIPPED' or a.status not in ('SCHEDULED','CONFIRMED') or a.scheduled_at <= now() then 'inactive'
      when pet.archived_at is not null or pet.deceased_at is not null then 'inactive'
      when now_by.channel='SMS' and exists(select 1 from public.clients other where other.id <> client.id
        and public.communication_recipient('SMS',other.primary_phone)=recipient.value) then 'shared_phone'
      when recipient.value is null or public.communication_is_suppressed(now_by.channel,recipient.value,client.id) then 'suppressed'
      when policy.id is null or not policy.enabled then 'policy_off'
      when t.id is null or not public.is_active_staff(policy.approved_by)
        or nullif(rendered.body,'') is null or (now_by.channel='SMS' and length(rendered.body)>1600) then 'wording'
      else 'eligible' end
    ) order by ar.remind_at), '[]') into jobs
  from public.appointment_reminders ar
  cross join lateral (select public.visit_reminder_channel_internal(ar) as channel) now_by
  left join public.reminder_automation_policies policy on policy.channel=now_by.channel
    and policy.source_kind=public.appointment_reminder_policy_source(a.visit_type)
  left join public.care_message_templates t on t.id=policy.message_template_id
    and t.version=policy.message_template_version and t.active and upper(t.channel)=now_by.channel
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
  cross join lateral (select public.communication_recipient(now_by.channel,
    case when now_by.channel='EMAIL' then client.primary_email else client.primary_phone end) as value) recipient
  where ar.appointment_id=a.id and ar.appointment_version=a.version
    and not exists(select 1 from public.appointment_reminders n where n.replaces_reminder_id=ar.id);
  return jsonb_build_object('appointment_id',a.id,'appointment_version',a.version,'pet_id',pet.id,
    'offsets',a.reminder_offsets,'jobs', jobs);
end $function$;

-- The status and the departure list no longer name wording or saved visits as a reason visit reminders stop.
CREATE OR REPLACE FUNCTION public.read_reminder_delivery_status(p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    when p.source_kind not in('appointment','housecall','teleconsult') and not public.is_active_staff(t.updated_by) then 'stopped_wording_editor_inactive'
    else 'on' end as status
   from reminder_automation_policies p left join care_message_templates t on t.id=p.message_template_id
   union all
   select i.id,'invoice',null,i.actor_id,case
    when (i.definition->>'enabled')::boolean is distinct from true then 'off'
    when not public.is_active_staff(i.actor_id) or not public.has_role(i.actor_id,'ADMIN') then 'stopped_approver_inactive'
    else 'on' end
   from (select * from invoice_reminder_policies order by version desc limit 1) i
  ) s);
end $function$;

CREATE OR REPLACE FUNCTION public.read_staff_departure(p_actor_id uuid, p_staff_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
     'in_use',exists(select 1 from reminder_automation_policies p where p.enabled and p.message_template_id=t.id
       and p.source_kind not in('appointment','housecall','teleconsult'))) order by t.name,t.id),'[]')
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
end $function$;

-- Same list as before, read through the rule above, plus the visits whose reminder goes by
-- email because the client stopped texts.
create or replace function public.read_visits_without_reminder(p_actor_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
 perform public.clinic_settings_actor(p_actor_id);
 return (with reminders as (
  select a.id,a.scheduled_at,a.client_id,a.pet_id,n.channel,ar.status,l.job_id is not null as tried,e.stopped,e.blocker,
   r.recipient is null or public.communication_is_suppressed(n.channel,r.recipient,a.client_id) or (n.channel='EMAIL' and e.stopped and e.blocker is not null) as not_allowed,
   ar.status='SENT' or coalesce(l.state='queued' and o.state in('accepted','delivered','uncertain'),false) as sent,
   case when l.job_id is null then ar.status='PENDING' else n.channel<>ar.channel or l.state='queued' and o.state in('pending','claimed') end as waiting
  from public.appointments a join public.clients c on c.id=a.client_id
  join public.appointment_reminders ar on ar.appointment_id=a.id and ar.appointment_version=a.version
   and not exists(select 1 from public.appointment_reminders later where later.replaces_reminder_id=ar.id)
  left join public.reminder_outbox_links l on l.job_kind='appointment' and l.job_id=ar.id
  left join public.communication_outbox o on o.id=l.outbox_id
  cross join lateral (select public.visit_reminder_channel_internal(ar) as channel) n
  cross join lateral (select n.channel='SMS' or ar.texts_stopped or n.channel<>ar.channel as usually_text) u
  cross join lateral (select u.usually_text and public.client_texts_stopped_internal(c.id) as stopped,public.visit_email_blocker_internal(c.id,a.visit_type) as blocker) e
  cross join lateral (select public.communication_recipient(n.channel,case when n.channel='EMAIL' then c.primary_email else c.primary_phone end) as recipient) r
  where a.status in('SCHEDULED','CONFIRMED') and a.scheduled_at>now()
 ), visits as (
  select id,scheduled_at,client_id,pet_id,(array_agg(channel order by channel) filter(where not_allowed))[1] as channel,
   bool_or(stopped) as stopped,max(blocker) filter(where stopped) as blocker
  from reminders group by id,scheduled_at,client_id,pet_id
  having bool_or(not_allowed and (waiting or tried)) and not bool_or(sent) and not bool_or(waiting and not not_allowed)
 ), by_email as (
  select id,scheduled_at,client_id,pet_id from reminders where stopped and channel='EMAIL' and waiting and not not_allowed
  group by id,scheduled_at,client_id,pet_id
 )
 select jsonb_build_object('count',(select count(*) from visits),'visits',(select coalesce(jsonb_agg(jsonb_build_object(
   'id',v.id,'scheduled_at',v.scheduled_at,'client_id',v.client_id,'client_name',c.full_name,'phone',c.primary_phone,'pet_name',p.name,'channel',v.channel,
   'email_blocker',case when v.stopped then v.blocker end)
   order by v.scheduled_at,v.id),'[]')
  from (select * from visits order by scheduled_at,id limit 200) v join public.clients c on c.id=v.client_id left join public.pets p on p.id=v.pet_id),
  'by_email',jsonb_build_object('count',(select count(*) from by_email),'visits',(select coalesce(jsonb_agg(jsonb_build_object(
   'id',v.id,'scheduled_at',v.scheduled_at,'client_id',v.client_id,'client_name',c.full_name,'email',c.primary_email)
   order by v.scheduled_at,v.id),'[]')
  from (select * from by_email order by scheduled_at,id limit 200) v join public.clients c on c.id=v.client_id))));
end $$;
