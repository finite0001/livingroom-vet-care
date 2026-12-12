-- Include inside a rollback-only disposable test. Exercises real booking,
-- staff-session, procedure snapshot and appointment/encounter link constraints.
set local timezone = 'UTC';
create temp table proc_fixture (label text primary key, id uuid not null default gen_random_uuid());
insert into proc_fixture(label) select unnest(array['actor','session','client','pet','encounter','type','publication']);
insert into proc_fixture(label,id)
select case n when 1 then 'procedure' when 2 then 'secondary_procedure' end,p.id
from jsonb_array_elements_text(coalesce(nullif(current_setting('lrv_procedure_test.procedures',true),'')::jsonb,
  '["Annual Wellness Exam"]'::jsonb)) with ordinality options(label,n)
left join public.procedures p on p.name=options.label;
create function pg_temp.proc_id(k text) returns uuid language sql stable security definer set search_path=pg_temp as $$
  select id from pg_temp.proc_fixture where label=k
$$;

insert into auth.users(id,email,raw_user_meta_data)
  values(pg_temp.proc_id('actor'),'synthetic-'||pg_temp.proc_id('actor')||'@example.test','{"full_name":"Synthetic reviewer"}');
update public.profiles set is_active=true,full_name='Synthetic reviewer' where id=pg_temp.proc_id('actor');
insert into public.user_roles(user_id,role) values(pg_temp.proc_id('actor'),'DVM'),(pg_temp.proc_id('actor'),'ADMIN') on conflict do nothing;
insert into auth.sessions(id,user_id,created_at,updated_at)
  values(pg_temp.proc_id('session'),pg_temp.proc_id('actor'),clock_timestamp(),clock_timestamp());
select set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',pg_temp.proc_id('actor'),
  'session_id',pg_temp.proc_id('session'))::text,true);
insert into public.clients(id,first_name,last_name,full_name,primary_phone,primary_email)
  values(pg_temp.proc_id('client'),'Synthetic','Owner','Synthetic Owner','+13035550100','synthetic@example.test');
insert into public.pets(id,client_id,name,species)
  values(pg_temp.proc_id('pet'),pg_temp.proc_id('client'),'Synthetic Patient','Dog');
update public.procedures set provided=true
  where id in (pg_temp.proc_id('procedure'),pg_temp.proc_id('secondary_procedure')) and not provided;

do $fixture$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  pet uuid:=pg_temp.proc_id('pet');
  encounter uuid:=pg_temp.proc_id('encounter');
  items jsonb;
  plan jsonb;
  entry uuid:=pg_temp.proc_id('type');
  publication uuid:=pg_temp.proc_id('publication');
  definition jsonb;
  fields jsonb;
  receipt jsonb;
  appt uuid;
begin
  select jsonb_agg(id order by id),jsonb_agg(jsonb_build_object('id',id,'version',version) order by id)
    into items,plan from public.procedures where id in (pg_temp.proc_id('procedure'),pg_temp.proc_id('secondary_procedure'));
  definition:=jsonb_build_object(
    'name','Synthetic Wellness','category','well','species',jsonb_build_array('Dog'),
    'visit_types',jsonb_build_array('clinic'),'duration_minutes',30,'travel_before_minutes',0,
    'travel_after_minutes',0,'resource_kind',null,'staffing','staff','allow_override',false,
    'procedure_ids',items);
  perform public.validate_appointment_catalog_definition('type',definition);
  insert into public.appointment_catalog_entries(id,kind,version,current_version_id,published_version_id,created_by)
    values(entry,'type',1,publication,publication,actor);
  insert into public.appointment_catalog_versions(id,entry_id,version,state,definition,review_note,actor_id)
    values(publication,entry,1,'published',definition,'Synthetic approval',actor);
  fields:=jsonb_build_object(
    'type_version_id',publication,'resource_version_id',null,'client_id',client,'pet_id',pet,
    'scheduled_at',to_char(date_trunc('day',now())+interval '1 day 16 hours','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'duration_minutes',30,'status','SCHEDULED','assigned_dvm_id',actor,
    'visit_type','clinic','address_snapshot','2619 Spruce Street','travel_before_minutes',0,'travel_after_minutes',0,
    'notes',null,'reminder_offsets',coalesce(nullif(current_setting('lrv_procedure_test.reminders',true),'')::jsonb,
      '[]'::jsonb),'override_note','',
    'planned_procedures',plan);
  receipt:=public.save_catalog_appointment(actor,gen_random_uuid(),null,null,fields);
  appt:=(receipt#>>'{appointment,id}')::uuid;
  insert into pg_temp.proc_fixture(label,id) values('appointment',appt);
  insert into public.clinical_encounters(id,pet_id,visit_at,visit_type,created_by,updated_by)
    select encounter,pet,scheduled_at,'clinic',actor,actor from public.appointments where id=appt;
  insert into public.appointment_clinical_links
    (appointment_id,encounter_id,pet_id,client_id,appointment_version,context,actor_id,session_id)
    select appt,encounter,pet,client,a.version,public.appointment_clinical_context(a),actor,pg_temp.proc_id('session')
    from public.appointments a where a.id=appt;
  assert (public.read_encounter_appointment_plan(actor,pet,encounter)->>'actionable')::boolean;
end $fixture$;
