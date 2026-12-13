-- Synthetic reviewers, local disposable database only. No real wording or messages.
begin;
set local lrv_procedure_test.procedures='["Annual Wellness Exam","Nail Trim"]';
\ir fixture.sql
insert into proc_fixture(label) select unnest(array['consent','second','waiver','liability','unpublished','reader','reader_session']);
insert into auth.users(id,email,raw_user_meta_data)
  values(pg_temp.proc_id('reader'),'reader-'||pg_temp.proc_id('reader')||'@example.test','{}');
insert into auth.sessions(id,user_id,created_at,updated_at)
  values(pg_temp.proc_id('reader_session'),pg_temp.proc_id('reader'),now(),now());
insert into public.user_roles(user_id,role) values(pg_temp.proc_id('reader'),'STAFF');

create function pg_temp.target(label text,rev integer,v integer default 1) returns jsonb language sql as $$
  select jsonb_build_object('procedure_id',pg_temp.proc_id(label),'expected_revision',rev,'procedure_version',v)
$$;
create function pg_temp.section_ref(label text,v integer default 1) returns jsonb language sql as $$
  select jsonb_build_object('id',pg_temp.proc_id(label),'version',v)
$$;

do $permissions$
declare item text;
begin
  foreach item in array array['procedure_form_sections','procedure_form_section_versions',
      'procedure_form_section_approvals','procedure_form_bindings'] loop
    assert (select relrowsecurity from pg_class where oid=('public.'||item)::regclass);
    assert not has_table_privilege('anon','public.'||item,'SELECT,INSERT,UPDATE,DELETE');
    assert not has_table_privilege('authenticated','public.'||item,'SELECT,INSERT,UPDATE,DELETE');
    assert not has_table_privilege('service_role','public.'||item,'SELECT,INSERT,UPDATE,DELETE');
  end loop;
  foreach item in array array['read_procedure_form_library(uuid)','read_procedure_form_history(uuid,uuid)',
      'read_procedure_form_visits(uuid,date,date)',
      'save_procedure_form_section(uuid,uuid,text,text,text,integer,integer)',
      'publish_procedure_form_section(uuid,uuid,integer,jsonb,text,boolean)',
      'apply_procedure_form_sections(uuid,jsonb,jsonb,text,boolean)'] loop
    assert not has_function_privilege('anon','public.'||item,'EXECUTE');
    assert not has_function_privilege('service_role','public.'||item,'EXECUTE');
    assert has_function_privilege('authenticated','public.'||item,'EXECUTE');
  end loop;
  assert not has_function_privilege('authenticated','public.procedure_form_body(text,jsonb)','EXECUTE');
  assert not has_function_privilege('authenticated','public.procedure_form_references(uuid,integer)','EXECUTE');
end $permissions$;

set local role authenticated;
do $authoring$
declare
  actor uuid:=pg_temp.proc_id('actor');
  id1 uuid:=pg_temp.proc_id('procedure');
  id2 uuid:=pg_temp.proc_id('secondary_procedure');
  w uuid:=pg_temp.proc_id('waiver');
  c uuid:=pg_temp.proc_id('consent');
  a jsonb:=pg_temp.target('procedure',0);
  b jsonb:=pg_temp.target('secondary_procedure',0);
  targets jsonb:=jsonb_build_array(a,b);
  bad jsonb;
  section text;
  lib jsonb;
  versions jsonb;
  changes jsonb;
  note text:='Synthetic practice review';
  link text:='Private #pa1.synthetic.'||repeat('a',43);
begin
  lib:=public.read_procedure_form_library(actor);
  assert lib->>'can_manage'='true' and lib->>'actor_id'=actor::text and lib->'sections'='[]'::jsonb;
  assert public.read_procedure_form_visits(actor,current_date,current_date+2)->'visits'='[]'::jsonb;
  assert (select count(*) from jsonb_array_elements(lib->'procedures') p
    where p->>'id' in (id1::text,id2::text) and p @> '{"provided":true,"revision":0,"consent":null,"open_requests":0}')=2;
  begin
    perform public.read_procedure_form_library(pg_temp.proc_id('reader'));
    raise exception 'Read as another actor';
  exception when insufficient_privilege then null; end;
  begin
    perform public.publish_procedure_authorization_terms(actor,id1,1,0,'Bypass',null,null,note,true);
    raise exception 'Old writer still exposed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_procedure_form_section(actor,c,'consent','Example',link,0,0);
    raise exception 'Private capability stored in a draft';
  exception when check_violation then null; end;
  begin
    perform public.save_procedure_form_section(actor,c,'consent','Example',E'\t \n',0,0);
    raise exception 'Blank draft saved';
  exception when check_violation then null; end;
  begin
    perform public.save_procedure_form_section(actor,c,'consent','Example',repeat('t',12001),0,0);
    raise exception 'Long section saved';
  exception when check_violation then null; end;
  assert public.save_procedure_form_section(actor,c,'consent','  First  ',E'  Synthetic A\n',0,0)=1;
  lib:=public.read_procedure_form_library(actor);
  assert lib#>>'{sections,0,draft,body}'='Synthetic A' and lib#>>'{sections,0,draft,title}'='First';
  assert lib#>>'{sections,0,draft,edited_by}'=actor::text and lib#>'{sections,0,approved}'='null'::jsonb;
  assert public.read_procedure_form_history(actor,c)='[]'::jsonb;
  changes:=jsonb_build_object('consent',pg_temp.section_ref('consent'));
  begin
    perform public.apply_procedure_form_sections(actor,targets,changes,note,true);
    raise exception 'Draft assigned to procedures';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.publish_procedure_form_section(actor,c,1,'[]',note,false);
    raise exception 'Unconfirmed publication';
  exception when insufficient_privilege then null; end;
  begin
    perform public.publish_procedure_form_section(actor,c,1,'[]',link,true);
    raise exception 'Private capability in an approval note';
  exception when check_violation then null; end;
  begin
    perform public.publish_procedure_form_section(actor,c,1,targets,note,true);
    raise exception 'Publication added unexpected assignments';
  exception when sqlstate 'PT409' then null; end;
  assert public.publish_procedure_form_section(actor,c,1,'[]',note,true)=0;
  begin
    perform public.save_procedure_form_section(actor,c,'consent','First','Overwritten',1,0);
    raise exception 'Missed intervening review';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.save_procedure_form_section(actor,c,'waiver','First','Wrong kind',1,1);
    raise exception 'Changed an existing section kind';
  exception when check_violation then null; end;
  foreach section in array array['second','waiver','liability'] loop
    assert public.save_procedure_form_section(actor,pg_temp.proc_id(section),
      case when section='second' then 'consent' else section end,section,'Synthetic '||section,0,0)=1;
    assert public.publish_procedure_form_section(actor,pg_temp.proc_id(section),1,'[]',note,true)=0;
  end loop;
  assert public.read_procedure_authorization_terms(actor,id1)='[]'::jsonb;
  foreach bad in array array['[]'::jsonb,'{}'::jsonb,jsonb_build_array(a,a),jsonb_build_array(a-'procedure_version'),
      jsonb_build_array(a||'{"expected_revision":"0"}'),jsonb_build_array(a||'{"altered":true}'),jsonb_build_array(null)] loop
    begin
      perform public.apply_procedure_form_sections(actor,bad,changes,note,true);
      raise exception 'Malformed assignment accepted';
    exception when check_violation then null; end;
  end loop;
  begin
    perform public.apply_procedure_form_sections(actor,targets,changes||'{"publish":true}',note,true);
    raise exception 'Unknown assignment field';
  exception when check_violation then null; end;
  begin
    perform public.apply_procedure_form_sections(actor,targets,jsonb_build_object('waiver',pg_temp.section_ref('waiver')),note,true);
    raise exception 'Waiver without consent';
  exception when check_violation then null; end;
  begin
    perform public.apply_procedure_form_sections(actor,targets,jsonb_build_object('consent',pg_temp.section_ref('waiver')),note,true);
    raise exception 'Wrong kind accepted';
  exception when sqlstate 'PT409' then null; end;
  assert public.apply_procedure_form_sections(actor,jsonb_build_array(a),changes,note,true)=1;
  lib:=public.read_procedure_form_visits(actor,current_date,current_date+2);
  assert lib->>'actor_id'=actor::text and jsonb_array_length(lib->'visits')=1;
  assert jsonb_array_length(lib#>'{visits,0,procedures}')=1;
  assert lib#>>'{visits,0,procedures,0,status}'='needed' and lib#>>'{visits,0,procedures,0,id}'=id1::text;
  assert public.apply_procedure_form_sections(actor,jsonb_build_array(b),
    jsonb_build_object('consent',pg_temp.section_ref('second')),note,true)=1;
  a:=pg_temp.target('procedure',1);
  b:=pg_temp.target('secondary_procedure',1);
  changes:=jsonb_build_object('waiver',pg_temp.section_ref('waiver'),'liability',pg_temp.section_ref('liability'));
  assert public.apply_procedure_form_sections(actor,jsonb_build_array(b,a),changes,note,true)=2;
  a:=pg_temp.target('procedure',2);
  b:=pg_temp.target('secondary_procedure',2);
  targets:=jsonb_build_array(a,b);
  begin
    perform public.apply_procedure_form_sections(actor,targets,changes,note,true);
    raise exception 'Redundant assignment invalidates signatures';
  exception when check_violation then null; end;
  begin
    perform public.apply_procedure_form_sections(actor,targets,'{"consent":null}',note,true);
    raise exception 'Consent removed';
  exception when check_violation then null; end;
  assert public.save_procedure_form_section(actor,w,'waiver','Shared','Unreviewed candidate',1,1)=2;
  begin
    perform public.save_procedure_form_section(actor,w,'waiver','New','Lost update',1,1);
    raise exception 'Stale editor saved';
  exception when sqlstate 'PT409' then null; end;
  assert public.save_procedure_form_section(actor,w,'waiver','Shared','Revised waiver',2,1)=3;
  begin
    perform public.publish_procedure_form_section(actor,w,2,targets,note,true);
    raise exception 'Ancient draft approved';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.publish_procedure_form_section(actor,w,3,jsonb_build_array(a),note,true);
    raise exception 'Omitted a linked procedure';
  exception when sqlstate 'PT409' then null; end;
  -- Fail on the second procedure in canonical lock order after writing the
  -- first. The approval and the first materialized form must also roll back.
  bad:=case when id1<id2 then jsonb_build_array(a,b||'{"expected_revision":1}')
    else jsonb_build_array(b,a||'{"expected_revision":1}') end;
  begin
    perform public.publish_procedure_form_section(actor,w,3,bad,note,true);
    raise exception 'Stale form in a batch';
  exception when sqlstate 'PT409' then null; end;
  assert public.read_procedure_form_history(actor,w)#>>'{0,version}'='1';
  assert public.read_procedure_authorization_terms(actor,id1)#>>'{0,revision}'='2';
  assert public.read_procedure_authorization_terms(actor,id2)#>>'{0,revision}'='2';
  assert public.publish_procedure_form_section(actor,w,3,targets,note,true)=2;
  versions:=public.read_procedure_form_history(actor,w);
  assert jsonb_array_length(versions)=2 and versions#>>'{0,version}'='3' and versions#>>'{1,version}'='1';
  assert versions#>>'{0,reviewed_by}'=actor::text and versions#>>'{0,review_note}'=note;
  versions:=public.read_procedure_authorization_terms(actor,id1);
  assert versions#>>'{0,consent}'='Synthetic A' and versions#>>'{0,waiver}'='Revised waiver';
  assert versions#>>'{1,waiver}'='Synthetic waiver' and versions#>>'{0,liability}'='Synthetic liability';
  assert public.read_procedure_authorization_terms(actor,id2)#>>'{0,consent}'='Synthetic second';
  assert public.read_procedure_authorization_terms(actor,id2)#>>'{0,waiver}'='Revised waiver';
  a:=pg_temp.target('procedure',3);
  b:=pg_temp.target('secondary_procedure',3);
  targets:=jsonb_build_array(a,b);
  begin
    perform public.apply_procedure_form_sections(actor,targets,changes,note,true);
    raise exception 'Old approved reference used';
  exception when sqlstate 'PT409' then null; end;
  assert public.apply_procedure_form_sections(actor,jsonb_build_array(b),'{"waiver":null}',note,true)=1;
  assert public.read_procedure_authorization_terms(actor,id2)#>'{0,waiver}'='null'::jsonb;
  assert public.save_procedure_form_section(actor,w,'waiver','Shared','Next waiver',3,3)=4;
  begin
    perform public.publish_procedure_form_section(actor,w,4,targets,note,true);
    raise exception 'Formerly linked procedure included';
  exception when sqlstate 'PT409' then null; end;
  assert public.publish_procedure_form_section(actor,w,4,jsonb_build_array(a),note,true)=1;
  assert public.read_procedure_authorization_terms(actor,id2)#>>'{0,revision}'='4';
  assert public.read_procedure_authorization_terms(actor,id1)#>>'{0,waiver}'='Next waiver';
end $authoring$;
reset role;

do $catalog$
declare
  actor uuid:=pg_temp.proc_id('actor');
  item uuid:=pg_temp.proc_id('procedure');
  section uuid:=pg_temp.proc_id('liability');
  consent uuid:=pg_temp.proc_id('consent');
  one jsonb:=pg_temp.target('procedure',4);
  two jsonb:=pg_temp.target('secondary_procedure',4);
  note text:='Synthetic review';
  lib jsonb;
begin
  assert public.save_procedure_form_section(actor,section,'liability','Risk','Updated obligation',1,1)=2;
  perform public.set_procedure_provided(item,false,1);
  begin
    perform public.publish_procedure_form_section(actor,section,2,jsonb_build_array(one,two),note,true);
    raise exception 'Inactive procedure included';
  exception when sqlstate 'PT409' then null; end;
  assert public.publish_procedure_form_section(actor,section,2,jsonb_build_array(two),note,true)=1;
  assert public.read_procedure_authorization_terms(actor,item)#>>'{0,revision}'='4';
  perform public.set_procedure_provided(item,true,2);
  one:=pg_temp.target('procedure',4,3);
  select j into strict lib from jsonb_array_elements(public.read_procedure_form_library(actor)->'procedures') j
    where j->>'id'=item::text;
  assert lib->>'version'='3' and lib->>'procedure_version'='1' and lib#>>'{liability,version}'='1';
  assert public.save_procedure_form_section(actor,consent,'consent','First','Updated consent',1,1)=2;
  begin
    perform public.publish_procedure_form_section(actor,consent,2,jsonb_build_array(one),note,true);
    raise exception 'Stale retained section was silently replaced';
  exception when sqlstate 'PT409' then null; end;
  assert public.apply_procedure_form_sections(actor,jsonb_build_array(one),
    jsonb_build_object('liability',pg_temp.section_ref('liability',2)),note,true)=1;
  assert public.publish_procedure_form_section(actor,consent,2,jsonb_build_array(pg_temp.target('procedure',5,3)),note,true)=1;
  assert public.read_procedure_authorization_terms(actor,item)#>>'{0,liability}'='Updated obligation';
  assert public.save_procedure_form_section(actor,consent,'consent','Renamed','Updated consent',2,2)=3;
  begin
    perform public.publish_procedure_form_section(actor,consent,3,jsonb_build_array(pg_temp.target('procedure',6,3)),note,true);
    raise exception 'Title-only change invalidated signatures';
  exception when check_violation then null; end;
  assert public.save_procedure_form_section(actor,consent,'consent','Edited','Private draft',3,2)=4;
  assert public.save_procedure_form_section(actor,pg_temp.proc_id('unpublished'),'waiver','Hidden','Internal draft',0,0)=1;
  begin
    update public.procedure_form_section_versions set body='Changed' where section_id=consent;
    raise exception 'Edited immutable draft';
  exception when check_violation then null; end;
  begin
    delete from public.procedure_form_bindings where procedure_id=item;
    raise exception 'Deleted assignment history';
  exception when check_violation then null; end;
  begin
    delete from public.procedure_form_section_approvals where section_id=consent;
    raise exception 'Deleted approval history';
  exception when check_violation then null; end;
  assert not exists(select from public.communication_outbox);
  assert not exists(select from public.procedure_authorization_requests);
end $catalog$;

do $dates$
declare
  actor uuid:=pg_temp.proc_id('actor');
  appt uuid:=pg_temp.proc_id('appointment');
  day_key date:=current_date+1;
  queue jsonb;
begin
  begin
    perform public.read_procedure_form_visits(pg_temp.proc_id('reader'),day_key,day_key);
    raise exception 'Queue actor impersonated';
  exception when insufficient_privilege then null; end;
  begin
    perform public.read_procedure_form_visits(actor,day_key,day_key+31);
    raise exception 'More than 31 inclusive days allowed';
  exception when check_violation then null; end;
  begin
    perform public.read_procedure_form_visits(actor,day_key,day_key-1);
    raise exception 'Reversed date range allowed';
  exception when check_violation then null; end;
  begin
    perform public.read_procedure_form_visits(actor,null,day_key);
    raise exception 'Unbounded queue allowed';
  exception when check_violation then null; end;
  update public.appointments set scheduled_at=day_key::timestamp at time zone 'America/Denver' where id=appt;
  assert public.read_procedure_form_visits(actor,day_key-1,day_key-1)->'visits'='[]'::jsonb;
  assert jsonb_array_length(public.read_procedure_form_visits(actor,day_key,day_key+30)->'visits')=1;
  update public.appointments set scheduled_at=((day_key+1)::timestamp at time zone 'America/Denver')-interval '1 second' where id=appt;
  queue:=public.read_procedure_form_visits(actor,day_key,day_key);
  assert queue#>>'{visits,0,appointment_id}'=appt::text and jsonb_array_length(queue#>'{visits,0,procedures}')=2;
  assert ((queue#>'{visits,0}')-array['appointment_id','pet_id','client_id','scheduled_at',
      'patient_name','owner_name','procedures'])='{}'::jsonb;
  assert not exists(select from jsonb_array_elements(queue#>'{visits,0,procedures}') s
    where s-array['id','name','revision','status']<>'{}'::jsonb);
  assert queue#>>'{visits,0,procedures,0,status}'='blocked'; -- original plan uses procedure v1, now v3
  assert queue#>>'{visits,0,procedures,1,status}'='needed';
  assert public.read_procedure_form_visits(actor,day_key+1,day_key+1)->'visits'='[]'::jsonb;
  update public.appointments set status='CANCELLED' where id=appt;
  assert public.read_procedure_form_visits(actor,day_key,day_key)->'visits'='[]'::jsonb;
end $dates$;

select set_config('lrv_procedure_test.reviewer',current_setting('request.jwt.claims'),true);
select set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',pg_temp.proc_id('reader'),
  'session_id',pg_temp.proc_id('reader_session'))::text,true);
do $disabled$
begin
  begin
    perform public.read_procedure_form_visits(pg_temp.proc_id('reader'),current_date,current_date);
    raise exception 'Inactive reader saw visits';
  exception when insufficient_privilege then null; end;
  begin
    perform public.read_procedure_form_library(pg_temp.proc_id('reader'));
    raise exception 'Inactive reader accepted';
  exception when insufficient_privilege then null; end;
end $disabled$;
-- Only the original administrator can activate the new reader.
select set_config('request.jwt.claims',current_setting('lrv_procedure_test.reviewer'),true);
update public.profiles set is_active=true where id=pg_temp.proc_id('reader');
select set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',pg_temp.proc_id('reader'),
  'session_id',pg_temp.proc_id('reader_session'))::text,true);
set local role authenticated;
do $reader$
declare
  viewer uuid:=pg_temp.proc_id('reader');
  c uuid:=pg_temp.proc_id('consent');
  lib jsonb:=public.read_procedure_form_library(viewer);
begin
  assert lib->>'can_manage'='false' and jsonb_array_length(lib->'sections')=4;
  assert lib::text not like '%Private draft%' and lib::text not like '%Internal draft%';
  assert not exists(select from jsonb_array_elements(lib->'sections') s where s->'draft'<>'null'::jsonb);
  assert public.read_procedure_form_history(viewer,c)#>>'{0,body}'='Updated consent';
  assert public.read_procedure_form_history(viewer,pg_temp.proc_id('unpublished'))='[]'::jsonb;
  begin
    perform public.save_procedure_form_section(viewer,c,'consent','first','Overwrite',4,2);
    raise exception 'Reader saved draft';
  exception when insufficient_privilege then null; end;
  begin
    perform public.publish_procedure_form_section(viewer,c,4,'[]','Untrusted',true);
    raise exception 'Reader published draft';
  exception when insufficient_privilege then null; end;
  begin
    perform public.apply_procedure_form_sections(viewer,'[]','{}','Untrusted',true);
    raise exception 'Reader assigned section';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_procedure_form_section(pg_temp.proc_id('actor'),c,'consent','first','Spoofed',4,2);
    raise exception 'Reader impersonated editor';
  exception when insufficient_privilege then null; end;
end $reader$;
reset role;
set constraints all immediate;
rollback;
