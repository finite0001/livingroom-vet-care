-- Follow-ups from the failure review: marking a message problem handled, writing a
-- stopped care reminder again with current details, saving a new note only once, and
-- telling the truth about scheduled jobs that were switched off or never watched.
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
   'written_again',exists(select 1 from public.reminder_outbox_links l join public.care_reminder_jobs n on n.replaces_job_id=l.job_id where l.job_kind='care' and l.outbox_id=o.id)) order by o.id)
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
