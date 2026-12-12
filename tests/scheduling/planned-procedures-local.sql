begin;
do $test$
declare
  actor uuid := public.clinical_require_staff();
  client uuid := gen_random_uuid();
  pet uuid := gen_random_uuid();
  entry uuid := gen_random_uuid();
  publication uuid := gen_random_uuid();
  action uuid := gen_random_uuid();
  valid uuid := (select id from procedures where name = 'Annual Wellness Exam');
  feline uuid := (select id from procedures where name = 'Kitten Exam');
  outside_scope uuid := (select id from procedures where name = 'Puppy Exam');
  definition jsonb;
  fields jsonb;
  receipt jsonb;
  rescheduled jsonb;
  cleared jsonb;
begin
  insert into auth.users values(actor);
  insert into pets values(pet, client, 'Dog');
  update procedures set provided = true where id in (valid,feline,outside_scope);
  definition := jsonb_build_object(
    'name','Wellness','category','well','species',jsonb_build_array('Dog'),
    'visit_types',jsonb_build_array('clinic'),'duration_minutes',30,'travel_before_minutes',0,
    'travel_after_minutes',0,'resource_kind',null,'staffing','staff','allow_override',false,
    'procedure_ids',jsonb_build_array(valid,feline)
  );
  perform validate_appointment_catalog_definition('type', definition);
  insert into appointment_catalog_entries(id,kind,version,current_version_id,published_version_id,created_by)
    values(entry,'type',1,publication,publication,actor);
  insert into appointment_catalog_versions(id,entry_id,version,state,definition,review_note,actor_id)
    values(publication,entry,1,'published',definition,'Synthetic approval',actor);
  fields := jsonb_build_object(
    'type_version_id',publication,'resource_version_id',null,'client_id',client,'pet_id',pet,
    'scheduled_at','2030-12-11T16:00:00Z','duration_minutes',30,'status','SCHEDULED','assigned_dvm_id',actor,
    'visit_type','clinic','address_snapshot','2619 Spruce Street','travel_before_minutes',0,'travel_after_minutes',0,
    'notes',null,'reminder_offsets','[]'::jsonb,'override_note','',
    'planned_procedures',jsonb_build_array(jsonb_build_object('id',valid,'version',1))
  );
  receipt := save_catalog_appointment(actor,action,null,null,fields);
  assert receipt#>>'{binding,planned_procedures,0,name}' = 'Annual Wellness Exam';
  assert recover_catalog_appointment(actor,action,null,null,fields)=receipt;
  begin
    perform save_catalog_appointment(actor,gen_random_uuid(),null,null,jsonb_set(fields,'{planned_procedures,0,id}',to_jsonb(feline)));
    raise exception 'Feline choice was accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform save_catalog_appointment(actor,gen_random_uuid(),null,null,jsonb_set(fields,'{planned_procedures,0,id}',to_jsonb(outside_scope)));
    raise exception 'Out-of-template choice was accepted';
  exception when check_violation then null; end;
  begin
    perform save_catalog_appointment(actor,gen_random_uuid(),null,null,
      jsonb_set(fields,'{planned_procedures}',(fields->'planned_procedures') || (fields->'planned_procedures')));
    raise exception 'Duplicate choice was accepted';
  exception when check_violation then null; end;
  update procedures set provided=false,version=2 where id=valid;
  assert save_catalog_appointment(actor,action,null,null,fields)=receipt;
  begin
    perform save_catalog_appointment(actor,gen_random_uuid(),null,null,fields);
    raise exception 'Unavailable procedure was accepted';
  exception when sqlstate 'PT409' then null; end;
  rescheduled := save_catalog_appointment(actor,gen_random_uuid(),(receipt#>>'{appointment,id}')::uuid,1,fields-'planned_procedures');
  assert rescheduled#>'{binding,planned_procedures}' = receipt#>'{binding,planned_procedures}';
  assert read_appointment_catalog_binding((receipt#>>'{appointment,id}')::uuid)=rescheduled->'binding';
  cleared := save_catalog_appointment(actor,gen_random_uuid(),(receipt#>>'{appointment,id}')::uuid,2,
    jsonb_set(fields,'{planned_procedures}','[]'));
  assert cleared#>'{binding,planned_procedures}' = '[]'::jsonb;
  assert recover_catalog_appointment(actor,action,null,null,fields)=receipt;
  assert not has_function_privilege('authenticated','snapshot_appointment_procedures(jsonb,jsonb,text)','execute');
end
$test$;
rollback;
select 'Booking snapshot, scope, stale selection, replay, rescheduling and private helper verified';
