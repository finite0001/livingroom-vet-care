-- Synthetic end-to-end checks. No provider calls, all effects rolled back.
begin;
\ir fixture.sql

-- These checks must pass at any hour; the send window has its own test.
update public.automated_send_window set start_minute=0,end_minute=1440;

update public.clients set preferred_channel='SMS' where id=pg_temp.proc_id('client');
insert into pg_temp.proc_fixture(label) values('other_pet');
insert into public.pets(id,client_id,name,species) values
  (pg_temp.proc_id('other_pet'),pg_temp.proc_id('client'),'Another synthetic patient','Cat');
update public.procedures set provided=true where name in ('Complete Blood Count (CBC)','Leptospirosis',
  'Aural Flush (Sedated Ear Cleaning)','Spay (Ovariohysterectomy)');

create function pg_temp.book_service(p_names text[], p_day integer, p_mode text default 'clinic',
  p_pet uuid default pg_temp.proc_id('pet'), p_related uuid default null,
  p_related_version integer default 1, p_empty_additional boolean default false) returns jsonb
language plpgsql as $$
declare
  actor uuid:=pg_temp.proc_id('actor');
  entry uuid:=gen_random_uuid();
  action uuid:=gen_random_uuid();
  definition jsonb;
  selected jsonb;
  items jsonb;
  booking jsonb;
  receipt jsonb;
begin
  select jsonb_agg(id),jsonb_agg(jsonb_build_object('id',id,'version',version)) into items,selected
    from public.procedures where name=any(p_names) and provided;
  assert jsonb_array_length(items)=cardinality(p_names), 'All requested services must be available';
  definition:=jsonb_build_object('name',case when p_empty_additional then 'Additional-Pet Exam' else 'Synthetic visit '||entry end,'category','well',
    'species',jsonb_build_array('Dog','Cat'),'visit_types',jsonb_build_array(p_mode),
    'duration_minutes',30,'travel_before_minutes',0,'travel_after_minutes',0,
    'resource_kind',null,'staffing','dvm','allow_override',false,'procedure_ids',items);
  perform public.save_appointment_catalog(actor,gen_random_uuid(),entry,null,'type','draft',
    jsonb_build_object('definition',definition,'review_note','Synthetic draft','attest_review',false));
  receipt:=public.save_appointment_catalog(actor,gen_random_uuid(),entry,1,'type','publish',
    jsonb_build_object('definition',definition,'review_note','Synthetic published','attest_review',true));
  booking:=jsonb_build_object(
    'type_version_id',receipt#>>'{published,id}','resource_version_id',null,
    'client_id',pg_temp.proc_id('client'),'pet_id',p_pet,
    'scheduled_at',to_char(date_trunc('day',now())+make_interval(days=>p_day,hours=>17),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'duration_minutes',30,'status','SCHEDULED','assigned_dvm_id',actor,'visit_type',p_mode,
    'address_snapshot',case p_mode when 'teleconsult' then 'Teleconsult' when 'housecall' then 'PRIVATE-HOME-TEST' else 'Synthetic clinic' end,
    'travel_before_minutes',0,'travel_after_minutes',0,'notes',null,'reminder_offsets','[48,24]'::jsonb,
    'override_note','','planned_procedures',selected);
  if p_related is not null then booking:=booking||jsonb_build_object('related_appointment_id',p_related,
    'related_appointment_version',p_related_version); end if;
  if p_empty_additional then booking:=booking-'planned_procedures'; end if;
  receipt:=public.save_catalog_appointment(actor,action,null,null,booking);
  assert receipt=public.save_catalog_appointment(actor,action,null,null,booking), 'Booking replay changed';
  return receipt;
end $$;

create function pg_temp.revise_visit(appt uuid, new_status public.appointment_status,
  shift_days integer default 0, offsets integer[] default array[48,24]) returns public.appointments
language plpgsql as $$
declare a public.appointments;
begin
  select * into strict a from public.appointments where id=appt;
  return public.save_appointment(pg_temp.proc_id('actor'),a.id,a.version,a.client_id,a.pet_id,
    a.scheduled_at+make_interval(days=>shift_days),a.duration_minutes,a.appointment_type,new_status,
    a.assigned_dvm_id,a.visit_type,a.address_snapshot,a.travel_before_minutes,a.travel_after_minutes,
    a.resource_name,a.notes,offsets);
end $$;

do $services$
declare
  actor uuid:=pg_temp.proc_id('actor');
  dog uuid:=pg_temp.proc_id('pet');
  cat uuid:=pg_temp.proc_id('other_pet');
  primary_visit uuid:=pg_temp.proc_id('appointment');
  receipt jsonb;
  other_visit uuid;
  e public.clinical_encounters;
begin
  -- PostgREST interprets a primary key spanning multiple foreign keys as a
  -- join table, even if authenticated staff cannot read the table itself.
  assert not exists(
    select 1 from pg_constraint pk join pg_constraint fk on fk.conrelid=pk.conrelid
    where pk.contype='p' and fk.contype='f' and pk.connamespace='public'::regnamespace
      and fk.confrelid in ('public.appointments'::regclass,'public.clients'::regclass,'public.pets'::regclass)
      and pk.conkey @> fk.conkey
    group by pk.conrelid having count(distinct fk.confrelid)>1
  ), 'Ambiguous legacy schedule, reminder or patient embed';
  assert not has_table_privilege('authenticated','public.teleconsult_joining_details','SELECT');
  assert not has_function_privilege('anon','public.preview_appointment_reminders(uuid,uuid,uuid,integer)','EXECUTE');
  assert not has_function_privilege('authenticated','public.queue_due_reminders(integer)','EXECUTE');
  assert not has_table_privilege('authenticated','public.lab_order_test_mappings','INSERT');
  assert not has_function_privilege('service_role','public.read_teleconsult_joining_details(uuid,uuid,uuid,integer)','EXECUTE');
  begin
    perform pg_temp.book_service(array['Additional-Pet Exam'],3,'clinic',dog,primary_visit);
    raise exception 'Same pet accepted for additional exam';
  exception when check_violation then null; end;
  begin
    perform pg_temp.book_service(array['DAPPL Combo'],3,'clinic',cat);
    raise exception 'Canine-only procedure was accepted for cat';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform pg_temp.book_service(array['DAPPL Combo','Leptospirosis'],3);
    raise exception 'Combo plus duplicate component accepted';
  exception when check_violation then null; end;
  begin
    perform pg_temp.book_service(array['Nonsurgical Sedation','Aural Flush (Sedated Ear Cleaning)'],3);
    raise exception 'Included sedation accepted twice';
  exception when check_violation then null; end;
  begin
    perform pg_temp.book_service(array['Nonsurgical Sedation','Spay (Ovariohysterectomy)'],3);
    raise exception 'Mixing nonsurgical sedation and surgery was accepted';
  exception when check_violation then null; end;
  begin
    perform pg_temp.book_service(array['Teleconsult'],3,'clinic');
    raise exception 'Physical teleconsult accepted';
  exception when check_violation then null; end;
  begin
    perform pg_temp.book_service(array['Teleconsult','Urgent-Care Injection'],3,'teleconsult');
    raise exception 'In-person clinical item on remote visit accepted';
  exception when check_violation then null; end;
  begin
    perform public.save_appointment(actor,null,null,pg_temp.proc_id('client'),dog,now()+interval '3 days',30,
      'Unreviewed','SCHEDULED',actor,'teleconsult','Teleconsult',0,0,null,'',array[24]);
    raise exception 'Unreviewed remote visit accepted';
  exception when check_violation then null; end;
  begin
    perform public.preview_appointment_reminders(gen_random_uuid(),primary_visit,dog,1);
    raise exception 'Unmatched actor accepted for reminder preview';
  exception when insufficient_privilege then null; end;
  begin
    perform pg_temp.book_service(array['Additional-Pet Exam'],3,'clinic',cat,primary_visit,8);
    raise exception 'Stale household appointment version accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform pg_temp.book_service(array['Additional-Pet Exam'],3,'clinic',cat,null,1,true);
    raise exception 'Additional-pet type without service or separate appointment accepted';
  exception when check_violation then null; end;
  receipt:=pg_temp.book_service(array['Additional-Pet Exam'],3,'clinic',cat,primary_visit);
  other_visit:=(receipt#>>'{appointment,id}')::uuid;
  assert (receipt#>>'{binding,related_appointment_id}')::uuid=primary_visit;
  assert (receipt#>>'{binding,related_pet_id}')::uuid=dog;
  assert other_visit<>primary_visit;
  e:=public.prepare_appointment_dictation(actor,cat,other_visit,1,null);
  assert e.pet_id=cat and e.id<>pg_temp.proc_id('encounter');
  assert public.read_encounter_appointment_plan(actor,cat,e.id)#>>'{planned_procedures,0,name}'='Additional-Pet Exam';
  perform pg_temp.book_service(array['DAPPL Combo','Technician Appointment'],4);
  perform pg_temp.book_service(array['Nonsurgical Sedation','Urgent-Care Injection'],5);
  perform pg_temp.book_service(array['Second-Opinion Exam'],6);
end $services$;

do $remote$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  dog uuid:=pg_temp.proc_id('pet');
  claims text:=current_setting('request.jwt.claims');
  visit uuid;
  sms_template uuid:=gen_random_uuid();
  clinic_template uuid:=gen_random_uuid();
  appt public.appointments;
  preview jsonb;
  draft jsonb;
  job uuid;
  outbound public.communication_outbox;
  appointment_record public.clinical_encounters;
  due_body text;
begin
  perform public.record_sms_consent(actor,client,'+13035550100',true,'WRITTEN','Synthetic consent',null);
  perform public.save_care_message_template(clinic_template,null,'Synthetic in-person','sms',0,
    'Come to the practice for {{care_name}}',true,'Test review');
  perform public.save_reminder_automation_policy(gen_random_uuid(),null,'appointment','SMS',clinic_template,1,'',true,'Test');
  visit:=(pg_temp.book_service(array['Teleconsult'],7,'teleconsult')#>>'{appointment,id}')::uuid;
  preview:=public.preview_appointment_reminders(actor,visit,dog,1);
  assert jsonb_array_length(preview->'jobs')=2 and preview#>>'{jobs,0,channel}'='SMS';
  assert preview#>>'{jobs,0,eligibility}'='policy_off' and preview#>>'{jobs,0,body}' is null;
  draft:=public.save_teleconsult_joining_details(actor,visit,dog,1,0,'secure_video','PRIVATE-ROOM-TEST');
  assert draft=public.save_teleconsult_joining_details(actor,visit,dog,1,0,'secure_video','PRIVATE-ROOM-TEST');
  assert draft=public.read_teleconsult_joining_details(actor,visit,dog,1);
  begin
    update public.pets set archived_at=now() where id=dog;
    perform public.read_teleconsult_joining_details(actor,visit,dog,1);
    raise exception 'Private instructions returned for inactive patient';
  exception when sqlstate 'PT409' then null; end;
  begin
    update public.pets set archived_at=now() where id=dog;
    perform public.save_teleconsult_joining_details(actor,visit,dog,1,1,'phone','PRIVATE-PHONE-TEST');
    raise exception 'Private instructions changed for inactive patient';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.save_teleconsult_joining_details(actor,visit,dog,1,1,'secure_video','v1.'||repeat('x',43));
    raise exception 'Reusable private document capability was stored with teleconsult instructions';
  exception when check_violation then null; end;
  begin
    perform public.read_teleconsult_joining_details(actor,visit,pg_temp.proc_id('other_pet'),1);
    raise exception 'Cross-pet instructions returned';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.save_teleconsult_joining_details(actor,visit,dog,1,0,'phone','Changed');
    raise exception 'Stale instruction revision accepted';
  exception when sqlstate 'PT409' then null; end;
  appt:=pg_temp.revise_visit(visit,'SCHEDULED',1);
  begin
    perform public.preview_appointment_reminders(actor,visit,dog,1);
    raise exception 'Obsolete appointment version returned by preview';
  exception when sqlstate 'PT409' then null; end;
  assert (select count(*)=2 from public.appointment_reminders where appointment_id=visit and appointment_version=1 and status='SKIPPED');
  assert (select count(*)=2 from public.appointment_reminders where appointment_id=visit and appointment_version=2 and status='PENDING'
    and remind_at in (appt.scheduled_at-interval '24 hours',appt.scheduled_at-interval '48 hours'));
  assert (public.read_teleconsult_joining_details(actor,visit,dog,2)->>'appointment_version')::integer=1;
  perform public.save_teleconsult_joining_details(actor,visit,dog,2,1,'phone','PRIVATE-PHONE-TEST');
  begin
    appointment_record:=public.save_clinical_encounter(null,dog,null,now(),'clinic','Synthetic','','','','');
    perform public.prepare_appointment_dictation(actor,dog,visit,2,appointment_record.id);
    raise exception 'A physical encounter was attached to a remote visit';
  exception when check_violation then null; end;
  appointment_record:=public.prepare_appointment_dictation(actor,dog,visit,2,null);
  assert public.clinical_visit_mode(appointment_record.visit_type,appointment_record.location)='teleconsult';
  assert (select context->>'visit_type' from public.appointment_clinical_links where appointment_id=visit)='teleconsult';
  begin
    perform public.save_clinical_encounter(appointment_record.id,dog,appointment_record.version,
      appointment_record.visit_at,'clinic','Synthetic','','','','');
    raise exception 'The linked chart lost the teleconsult location';
  exception when check_violation then null; end;
  appointment_record:=public.save_clinical_encounter(appointment_record.id,dog,appointment_record.version,
    appointment_record.visit_at,'teleconsult','Teleconsult','','','Synthetic chart review','Synthetic plan');
  appointment_record:=public.sign_clinical_encounter(appointment_record.id,appointment_record.version);
  assert public.clinical_visit_mode(appointment_record.visit_type,appointment_record.location)='teleconsult';
  assert (public.list_record_release_sources(dog,0)->'encounter_ids') @>
    jsonb_build_array(jsonb_build_object('id',appointment_record.id,'label','Signed SOAP · teleconsult'));
  draft:=public.preview_record_release_v1(dog,client,'SMS','+13035550100',
    jsonb_build_object('encounter_ids',jsonb_build_array(appointment_record.id)));
  assert draft#>>'{snapshot,encounters,0,visit_type}'='teleconsult' and draft::text not like '%PRIVATE%';
  -- Advance one job to its lead time. The clinic policy must never select it.
  update public.appointment_reminders set remind_at=now()-interval '1 minute'
    where appointment_id=visit and appointment_version=2 and remind_at=appt.scheduled_at-interval '48 hours' returning id into job;
  assert not exists(select from public.reminder_scheduler_candidates_internal() where job_id=job);
  perform public.save_care_message_template(sms_template,null,'Synthetic remote','sms',0,
    '{{patient_name}} · {{care_name}}',true,'Test review');
  perform public.save_reminder_automation_policy(gen_random_uuid(),null,'teleconsult','SMS',sms_template,1,'',true,'Test');
  preview:=public.preview_appointment_reminders(actor,visit,dog,2);
  assert preview#>>'{jobs,0,eligibility}'='eligible';
  due_body:=preview#>>'{jobs,0,body}';
  assert due_body like '%Teleconsult%America/Denver%' and due_body not like '%PRIVATE%' and due_body not like '%Spruce%';
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.queue_due_reminders(25)->>'queued')::integer=1;
  assert (public.queue_due_reminders(25)->>'queued')::integer=0;
  outbound:=public.claim_communication();
  assert outbound.body=due_body and outbound.provider='cloudtalk';
  assert (select frozen_context::text not like '%PRIVATE%' from public.reminder_outbox_links where job_id=job);
  perform set_config('request.jwt.claims',claims,true);
  perform public.record_sms_consent(actor,client,'+13035550100',false,'VERBAL','Synthetic withdrawal',
    (select max(updated_at) from public.sms_consent where client_id=client));
  assert public.preview_appointment_reminders(actor,visit,dog,2)#>>'{jobs,1,eligibility}'='suppressed';
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.start_communication_attempt(outbound.id,outbound.lease_token,'{}')).state='failed';
  perform set_config('request.jwt.claims',claims,true);
  perform pg_temp.revise_visit(visit,'NO_SHOW');
  assert not exists(select from public.appointment_reminders where appointment_id=visit and status='PENDING');
  assert jsonb_array_length(public.preview_appointment_reminders(actor,visit,dog,3)->'jobs')=0;
end $remote$;

do $cancel$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  dog uuid:=pg_temp.proc_id('pet');
  claims text:=current_setting('request.jwt.claims');
  visit uuid;
  outbound public.communication_outbox;
  preview jsonb;
begin
  perform public.record_sms_consent(actor,client,'+13035550100',true,'WRITTEN','New synthetic consent',
    (select max(updated_at) from public.sms_consent where client_id=client));
  visit:=(pg_temp.book_service(array['Second-Opinion Exam'],9)#>>'{appointment,id}')::uuid;
  perform pg_temp.revise_visit(visit,'CONFIRMED',0,'{}');
  assert not exists(select from public.appointment_reminders where appointment_id=visit and status='PENDING');
  perform pg_temp.revise_visit(visit,'CONFIRMED',0,array[24]);
  preview:=public.preview_appointment_reminders(actor,visit,dog,3);
  assert jsonb_array_length(preview->'jobs')=1 and preview#>>'{jobs,0,body}' like '%practice%America/Denver%Spruce%';
  update public.appointment_reminders set remind_at=now()-interval '1 minute'
    where appointment_id=visit and appointment_version=3;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.queue_due_reminders(25)->>'queued')::integer=1;
  outbound:=public.claim_communication();
  assert outbound.body=preview#>>'{jobs,0,body}';
  perform set_config('request.jwt.claims',claims,true);
  perform pg_temp.revise_visit(visit,'CANCELLED');
  assert not exists(select from public.appointment_reminders where appointment_id=visit and status='PENDING');
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.start_communication_attempt(outbound.id,outbound.lease_token,'{}')).state='failed';
  assert (public.queue_due_reminders(25)->>'queued')::integer=0;
  perform set_config('request.jwt.claims',claims,true);
end $cancel$;

-- Clinic and teleconsult approvals are already live. Neither may cover a home
-- visit, even if someone reuses an old template or crosses policy identifiers.
do $home$
declare
  actor uuid:=pg_temp.proc_id('actor');
  dog uuid:=pg_temp.proc_id('pet');
  claims text:=current_setting('request.jwt.claims');
  visit uuid:=(pg_temp.book_service(array['Second-Opinion Exam'],11,'housecall')#>>'{appointment,id}')::uuid;
  clinic public.reminder_automation_policies;
  remote public.reminder_automation_policies;
  home public.reminder_automation_policies;
  wording uuid:=gen_random_uuid();
  email uuid:=gen_random_uuid();
  job uuid;
  preview jsonb;
  e public.clinical_encounters;
  outbound public.communication_outbox;
begin
  select * into strict clinic from public.reminder_automation_policies where source_kind='appointment' and channel='SMS';
  select * into strict remote from public.reminder_automation_policies where source_kind='teleconsult' and channel='SMS';
  update public.appointment_reminders set remind_at=now()-interval '1 minute' where appointment_id=visit
    and remind_at=(select min(remind_at) from public.appointment_reminders where appointment_id=visit) returning id into job;
  assert job is not null;
  preview:=public.preview_appointment_reminders(actor,visit,dog,1);
  assert preview#>>'{jobs,0,eligibility}'='policy_off' and preview#>>'{jobs,0,body}' is null;
  assert not exists(select from public.reminder_scheduler_candidates_internal() where job_id=job);
  assert public.reminder_delivery_context('appointment',job,clinic.id) is null;
  assert public.reminder_delivery_context('appointment',job,remote.id) is null;
  assert public.appointment_reminder_wording_ok('housecall','Welcome to our practice. {{care_name}}','');
  assert not public.appointment_reminder_wording_ok('teleconsult','{{care_name}}','Join https://private.example.test');
  begin
    perform public.save_reminder_automation_policy(gen_random_uuid(),null,'housecall','SMS',
      remote.message_template_id,1,'',true,'Test');
    raise exception 'A second enabled location reused the same template';
  exception when check_violation then null; end;
  perform public.save_care_message_template(wording,null,'Synthetic copied clinic wording','sms',0,
    'Come to the practice for {{care_name}}',true,'Synthetic review');
  begin
    perform public.save_reminder_automation_policy(gen_random_uuid(),null,'housecall','SMS',wording,1,'',true,'Test');
    raise exception 'Copied clinic travel instructions accepted for house calls';
  exception when check_violation then null; end;
  begin
    perform public.save_reminder_automation_policy(remote.id,1,'teleconsult','SMS',wording,1,'',true,'Test');
    raise exception 'Copied clinic travel instructions accepted for remote visits';
  exception when check_violation then null; end;
  perform public.save_care_message_template(email,null,'Synthetic home email','email',0,
    '{{care_name}}',true,'Synthetic review');
  begin
    perform public.save_reminder_automation_policy(gen_random_uuid(),null,'housecall','EMAIL',email,1,
      'Arrive at our clinic',true,'Test');
    raise exception 'Conflicting subject accepted for home visits';
  exception when check_violation then null; end;
  perform public.save_care_message_template(wording,1,'Synthetic home wording','sms',0,
    '{{patient_name}} · {{care_name}}',true,'Synthetic review');
  home:=public.save_reminder_automation_policy(gen_random_uuid(),null,'housecall','SMS',wording,2,'',true,'Test');
  assert (select count(*)=1 from public.reminder_scheduler_candidates_internal() where job_id=job
    and policy_id=home.id and source_kind='appointment');
  preview:=public.preview_appointment_reminders(actor,visit,dog,1);
  assert preview#>>'{jobs,0,eligibility}'='eligible';
  assert preview#>>'{jobs,0,body}' like '%House call%America/Denver%' and preview::text not like '%PRIVATE%'
    and preview::text not like '%practice%' and preview::text not like '%Spruce%';
  begin
    e:=public.save_clinical_encounter(null,dog,null,now(),'clinic','Synthetic','','','','');
    perform public.prepare_appointment_dictation(actor,dog,visit,1,e.id);
    raise exception 'Clinic draft accepted for home visit';
  exception when check_violation then null; end;
  e:=public.prepare_appointment_dictation(actor,dog,visit,1,null);
  assert e.visit_type='housecall' and e.location='PRIVATE-HOME-TEST';
  begin
    perform public.save_clinical_encounter(e.id,dog,e.version,e.visit_at,'clinic','Synthetic','','','','');
    raise exception 'Linked home visit changed to clinic';
  exception when check_violation then null; end;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.queue_due_reminders(25)->>'queued')::integer=1;
  outbound:=public.claim_communication();
  assert outbound.body=preview#>>'{jobs,0,body}';
  perform set_config('request.jwt.claims',claims,true);
  perform public.disable_reminder_automation_policy(home.id,home.version,'Synthetic hold');
  preview:=public.preview_appointment_reminders(actor,visit,dog,1);
  assert preview#>>'{jobs,0,delivery}'='blocked' and preview#>>'{jobs,0,body}' is null;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.start_communication_attempt(outbound.id,outbound.lease_token,'{}')).state='failed';
  assert not exists(select 1 from public.communication_attempts where outbox_id=outbound.id);
  perform set_config('request.jwt.claims',claims,true);
end $home$;

-- Consent was valid at booking. Another household adopts the same number
-- while an earlier job is leased. Recheck before starting any provider call.
do $shared$
declare
  actor uuid:=pg_temp.proc_id('actor');
  dog uuid:=pg_temp.proc_id('pet');
  claims text:=current_setting('request.jwt.claims');
  visit uuid:=(pg_temp.book_service(array['Teleconsult'],12,'teleconsult')#>>'{appointment,id}')::uuid;
  other uuid:=gen_random_uuid();
  outbound public.communication_outbox;
  config jsonb:='{"provider":"cloudtalk","from":"+13035550199"}';
  preview jsonb;
begin
  update public.appointment_reminders set remind_at=now()-interval '1 minute'
    where appointment_id=visit and remind_at=(select min(remind_at) from public.appointment_reminders where appointment_id=visit);
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.queue_due_reminders(25)->>'queued')::integer=1;
  outbound:=public.claim_communication();
  perform set_config('request.jwt.claims',claims,true);
  insert into public.clients(id,first_name,last_name,full_name,primary_email,primary_phone)
    values(other,'Shared','Phone','Shared Phone','shared-reminder@example.test','+1 (303) 555-0100');
  preview:=public.preview_appointment_reminders(actor,visit,dog,1);
  assert preview#>>'{jobs,0,eligibility}'='shared_phone' and preview#>>'{jobs,1,eligibility}'='shared_phone';
  assert preview::text not like '%3035550100%';
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.start_communication_attempt(outbound.id,outbound.lease_token,config)).state='failed';
  assert not exists(select 1 from public.communication_attempts where outbox_id=outbound.id);
  perform set_config('request.jwt.claims',claims,true);
  update public.clients set primary_phone='+13035550123' where id=other;
  preview:=public.preview_appointment_reminders(actor,visit,dog,1);
  assert preview#>>'{jobs,0,delivery}'='blocked' and preview#>>'{jobs,1,eligibility}'='eligible';
  update public.appointment_reminders set remind_at=now()
    where appointment_id=visit and status='PENDING';
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert (public.queue_due_reminders(25)->>'queued')::integer=1;
  outbound:=public.claim_communication();
  assert outbound.body=preview#>>'{jobs,1,body}';
  outbound:=public.start_communication_attempt(outbound.id,outbound.lease_token,config);
  assert outbound.attempt_started_at is not null and outbound.provider_config=config;
  perform public.finish_communication_attempt(outbound.id,outbound.lease_token,'uncertain',null,'synthetic');
  assert (public.queue_due_reminders(25)->>'queued')::integer=0;
  perform set_config('request.jwt.claims',claims,true);
  assert public.preview_appointment_reminders(actor,visit,dog,1)#>>'{jobs,1,delivery}'='uncertain';
end $shared$;

do $lab$
declare
  actor uuid:=pg_temp.proc_id('actor');
  dog uuid:=pg_temp.proc_id('pet');
  cat uuid:=pg_temp.proc_id('other_pet');
  lab uuid:=(select id from public.procedures where name='Complete Blood Count (CBC)');
  mapping uuid:=gen_random_uuid();
  lab_order uuid:=gen_random_uuid();
  local_order uuid:=gen_random_uuid();
  visit uuid;
  e public.clinical_encounters;
  review jsonb;
  item jsonb;
  plan jsonb;
  vals jsonb;
  saved public.patient_lab_orders;
begin
  item:=jsonb_build_object('route','antech','species','dog','active',true,'code','SYN-1',
    'test_name','Synthetic CBC','specimen_reference','Synthetic guide reference',
    'turnaround','Synthetic timing','components','Synthetic panel','billing_note','Review one line',
    'review_note','Fixture only');
  review:=public.review_lab_test_mapping(actor,mapping,lab,1,0,true,item);
  assert review=public.review_lab_test_mapping(actor,mapping,lab,1,0,true,item);
  assert public.list_lab_test_mappings(actor,dog)=jsonb_build_array(review);
  assert public.list_lab_test_mappings(actor,cat)='[]';
  visit:=(pg_temp.book_service(array['Complete Blood Count (CBC)'],10)#>>'{appointment,id}')::uuid;
  e:=public.prepare_appointment_dictation(actor,dog,visit,1,null);
  plan:=jsonb_build_object('appointment_id',visit,'encounter_id',e.id,'procedure_id',lab,'procedure_version',1);
  vals:=jsonb_build_object('test_name','Synthetic CBC','status','ordered','reminders_enabled',false);
  begin
    perform public.create_mapped_lab_order(actor,cat,lab_order,mapping,vals,null);
    raise exception 'Dog-only mapping accepted for cat';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.create_mapped_lab_order(actor,dog,lab_order,mapping,vals,
      plan||jsonb_build_object('procedure_id',pg_temp.proc_id('procedure')));
    raise exception 'Unrelated planned procedure accepted';
  exception when check_violation then null; end;
  saved:=public.create_mapped_lab_order(actor,dog,lab_order,mapping,vals,plan);
  assert saved.id=lab_order and saved.pet_id=dog and not saved.reminders_enabled;
  assert saved=public.create_mapped_lab_order(actor,dog,lab_order,mapping,vals,plan);
  assert (public.read_lab_order_procedure_link(actor,dog,lab_order)->>'encounter_id')::uuid=e.id;
  assert public.list_lab_test_mappings(actor,dog,lab_order)=jsonb_build_array(review);
  begin
    perform public.save_patient_lab_order(lab_order,dog,1,vals||'{"test_name":"Unrelated panel"}'::jsonb,'');
    raise exception 'Mapped order changed its test name without changing the reviewed code';
  exception when check_violation then null; end;
  vals:=vals||jsonb_build_object('status','collected','collected_date',current_date-1,'accession','TEST-123');
  saved:=public.save_patient_lab_order(lab_order,dog,1,vals,'');
  assert saved.accession='TEST-123';
  saved:=public.save_patient_lab_order(lab_order,dog,2,vals||jsonb_build_object('status','resulted','result_date',current_date-1),'');
  assert saved.status='resulted';
  perform public.review_lab_test_mapping(actor,gen_random_uuid(),lab,1,1,true,item||'{"active":false}'::jsonb);
  assert public.list_lab_test_mappings(actor,dog)='[]';
  assert public.list_lab_test_mappings(actor,dog,lab_order)=jsonb_build_array(review), 'History lost after retirement';
  begin
    perform public.create_mapped_lab_order(actor,dog,local_order,mapping,vals,null);
    raise exception 'Retired mapping accepted';
  exception when sqlstate 'PT409' then null; end;
  mapping:=gen_random_uuid();
  perform public.review_lab_test_mapping(actor,mapping,lab,1,0,true,item||'{"route":"in_house","code":"SYN-LOCAL"}'::jsonb);
  vals:='{"test_name":"Synthetic CBC","status":"planned"}'::jsonb;
  saved:=public.create_mapped_lab_order(actor,dog,local_order,mapping,vals,null);
  assert saved.id=local_order and public.list_lab_test_mappings(actor,dog,local_order)#>>'{0,route}'='in_house';
  saved:=public.save_patient_lab_order(local_order,dog,1,vals||'{"status":"cancelled"}'::jsonb,'');
  assert saved.status='cancelled' and not saved.reminders_enabled;
end $lab$;

set local role authenticated;
do $staff$
begin
  assert public.preview_appointment_reminders(pg_temp.proc_id('actor'),pg_temp.proc_id('appointment'),
    pg_temp.proc_id('pet'),1)->'jobs'='[]';
  assert jsonb_array_length(public.list_lab_test_mappings(pg_temp.proc_id('actor'),pg_temp.proc_id('pet')))=1;
  begin
    perform * from public.teleconsult_joining_details;
    raise exception 'Raw teleconsult instructions were accessible to the browser';
  exception when insufficient_privilege then null; end;
end $staff$;
reset role;
rollback;
