-- Run only against the disposable, migrated PostgreSQL test database.
begin;
\ir fixture.sql
\ir estimate-fixture.sql

create function pg_temp.test_issue(id uuid, signer text default 'Synthetic Owner', relation text default 'owner',
  primary_contact boolean default true) returns jsonb language plpgsql as $$
declare
  appt uuid:=pg_temp.proc_id('appointment');
  item uuid:=pg_temp.proc_id('procedure');
  scope jsonb:=public.procedure_authorization_scope(appt,item);
begin
  return public.issue_procedure_authorization(pg_temp.proc_id('actor'),id,appt,pg_temp.proc_id('pet'),
    pg_temp.proc_id('client'),item,scope->>'scope_hash',signer,relation,'Synthetic staff verification',
    primary_contact,true,72,'https://test.example','test_v1');
end $$;

do $tests$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  pet uuid:=pg_temp.proc_id('pet');
  appt uuid:=pg_temp.proc_id('appointment');
  item uuid:=pg_temp.proc_id('procedure');
  req uuid:=gen_random_uuid();
  issuer jsonb;
  digest text;
  estimate_id uuid;
  pub uuid;
  life jsonb;
  claims text:=current_setting('request.jwt.claims');
  view_record jsonb;
  history jsonb;
  approved jsonb;
  accepted jsonb:='{"consent":true,"waiver":true,"liability":true}';
  rejected jsonb:='{"consent":true,"waiver":true,"liability":false}';
  owner text:='Synthetic Owner';
  private_link text:='https://test.example/document#v1.'||repeat('a',43);
  booking jsonb;
  housecall_type jsonb;
  housecall_entry uuid:=gen_random_uuid();
  published jsonb;
  response_proc text:='public.respond_procedure_authorization(uuid,text,boolean,text,text,text,text,boolean,jsonb)';
begin
  assert not has_function_privilege('anon',response_proc,'execute');
  assert not has_function_privilege('authenticated',response_proc,'execute');
  assert has_function_privilege('service_role',response_proc,'execute');
  assert not has_function_privilege('authenticated','public.procedure_authorization_delivery_context(uuid)','execute');
  assert not has_function_privilege('service_role','public.procedure_authorization_delivery_context(uuid)','execute');
  assert not has_table_privilege('authenticated','public.procedure_authorization_decisions','INSERT');
  assert not has_table_privilege('anon','public.procedure_authorization_requests','SELECT');
  assert not has_table_privilege('service_role','public.procedure_authorization_requests','UPDATE');
  assert public.procedure_authorization_ready(appt,item);
  begin
    perform public.publish_procedure_authorization_terms(actor,item,1,0,'Synthetic clinical text',null,null,'Synthetic review',false);
    raise exception 'Unconfirmed template was accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.read_procedure_authorizations(gen_random_uuid(),appt,pet);
    raise exception 'Wrong staff identity was accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.read_procedure_authorizations(actor,appt,gen_random_uuid());
    raise exception 'Wrong patient was accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.publish_procedure_authorization_terms(actor,item,1,0,'Synthetic consent',private_link,null,'Synthetic review',true);
    raise exception 'A private link was accepted in published terms';
  exception when check_violation then null; end;
  if to_regclass('public.procedure_text_deliveries') is not null then
    -- The communications migration extends the common trigger to these formats.
    begin
      perform public.publish_procedure_authorization_terms(actor,item,1,0,'Synthetic consent',null,null,
        'Private form #pa1.synthetic.'||repeat('a',43),true);
      raise exception 'A private form link was accepted in a reviewer note';
    exception when check_violation then null; end;
    begin
      perform public.publish_procedure_authorization_terms(actor,item,1,0,'Estimate #e1.'||repeat('b',43),null,null,'Synthetic review',true);
      raise exception 'A private estimate link was accepted in consent text';
    exception when check_violation then null; end;
  end if;
  assert public.publish_procedure_authorization_terms(actor,item,1,0,'Synthetic consent','Synthetic waiver',
    'Synthetic liability','First synthetic approval',true)=1;
  assert not public.procedure_authorization_ready(appt,item);
  begin
    perform public.publish_procedure_authorization_terms(actor,item,1,0,'Synthetic stale editor',null,null,'Synthetic review',true);
    raise exception 'Stale publication was accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform pg_temp.test_issue(req,'Another signer');
    raise exception 'Unexpected owner was accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform pg_temp.test_issue(req,private_link,'authorized_agent');
    raise exception 'A request persisted a private link';
  exception when check_violation then null; end;

  -- No encounter is needed for issuance. The appointment and its planned
  -- procedure snapshot already exist at booking time.
  issuer:=pg_temp.test_issue(req);
  digest:=issuer->>'scope_hash';
  assert public.read_procedure_authorizations(actor,appt,pet)#>>'{planned,0,scope,visit_type}'='clinic';
  begin
    insert into public.procedure_authorization_decisions(request_id,scope_hash,signer_name,relationship,choices,approved)
      values(req,digest,private_link,'owner',accepted,true);
    raise exception 'A decision persisted a private link';
  exception when check_violation then null; end;
  begin
    perform public.revoke_procedure_authorization(actor,req,private_link);
    raise exception 'A closure persisted a private link';
  exception when check_violation then null; end;
  assert public.procedure_authorization_delivery_context(req)=issuer;
  assert public.procedure_authorization_context(req)=issuer;
  assert public.recover_procedure_authorization(actor,req)=issuer;
  assert not (issuer ?| array['token','code','primary_phone','authority_note']);
  begin
    perform pg_temp.test_issue(gen_random_uuid());
    raise exception 'Duplicate active authorization was accepted';
  exception when sqlstate 'PT409' then null; end;
  assert public.respond_procedure_authorization(req,'open',false,owner,'owner',null,null,false,null) is null;
  assert public.respond_procedure_authorization(req,'open',true,owner,'authorized_agent',null,null,false,null) is null;
  assert public.respond_procedure_authorization(req,'open',true,'Unexpected','owner',null,null,false,null) is null;
  view_record:=public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null);
  assert view_record->>'status'='pending' and view_record#>>'{scope,procedure_id}'=item::text;
  assert view_record#>>'{scope,terms,waiver}'='Synthetic waiver';
  assert view_record#>>'{scope,visit_type}'='clinic';
  assert not(view_record->'scope' ?| array['address_snapshot','address','location','credentials','token','code']);
  assert not(view_record ?| array['primary_phone','authority_note','actor_id','key_version']);
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',digest,'Someone Else',true,accepted) is null;
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',digest,owner,false,accepted) is null;
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner','wrongscope',owner,true,accepted) is null;
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',digest,owner,true,'{"consent":true}') is null;
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',digest,owner,true,
    '{"consent":true,"waiver":true,"liability":"true"}') is null;
  approved:=public.respond_procedure_authorization(req,'decide',true,owner,'owner',digest,owner,true,accepted);
  assert approved->>'status'='approved' and approved#>>'{decision,signer_name}'=owner;
  assert approved#>'{decision,choices}'=accepted and approved->>'can_withdraw'='true';
  assert public.procedure_authorization_ready(appt,item);
  begin
    select request->'values' into strict booking from public.appointment_booking_actions
      where receipt#>>'{appointment,id}'=appt::text;
    select definition||'{"name":"Synthetic home visit","visit_types":["housecall"]}'::jsonb into strict housecall_type
      from public.appointment_catalog_versions where id=(booking->>'type_version_id')::uuid;
    perform public.save_appointment_catalog(actor,gen_random_uuid(),housecall_entry,null,'type','draft',
      jsonb_build_object('definition',housecall_type,'review_note','Synthetic draft','attest_review',false));
    published:=public.save_appointment_catalog(actor,gen_random_uuid(),housecall_entry,1,'type','publish',
      jsonb_build_object('definition',housecall_type,'review_note','Synthetic review','attest_review',true));
    perform public.save_catalog_appointment(actor,gen_random_uuid(),appt,1,booking||
      jsonb_build_object('type_version_id',published#>>'{published,id}','visit_type','housecall'));
    view_record:=public.procedure_authorization_scope(appt,item);
    assert view_record#>>'{scope,visit_type}'='housecall' and view_record->>'scope_hash'<>digest;
    assert not public.procedure_authorization_ready(appt,item);
    assert public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null) is null;
    perform public.save_catalog_appointment(actor,gen_random_uuid(),appt,2,booking);
    assert not public.procedure_authorization_ready(appt,item);
    history:=public.read_procedure_authorizations(actor,appt,pet)#>'{history,0}';
    assert history->>'status'='changed' and history#>>'{scope,visit_type}'='clinic';
    raise sqlstate 'PT901';
  exception when sqlstate 'PT901' then null; end;
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',digest,owner,true,accepted)=approved;
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',digest,owner,true,rejected) is null;
  assert (select count(*)=1 from public.procedure_authorization_decisions where request_id=req);
  begin
    update public.procedure_authorization_decisions set approved=false where request_id=req;
    raise exception 'Signed record was mutable';
  exception when check_violation then null; end;
  begin
    perform public.procedure_authorization_delivery_context(req);
    raise exception 'Signed request was still sendable';
  exception when sqlstate 'PT409' then null; end;
  assert public.respond_procedure_authorization(req,'withdraw',true,owner,'owner',digest,owner,true,null)->>'status'='withdrawn';
  assert not public.procedure_authorization_ready(appt,item);
  assert public.procedure_authorization_context(req) is null;
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',digest,owner,true,accepted) is null;
  history:=public.read_procedure_authorizations(actor,appt,pet)->'history';
  assert history#>>'{0,closure,state}'='withdrawn' and history#>>'{0,decision,approved}'='true';

  req:=gen_random_uuid();
  issuer:=pg_temp.test_issue(req,'Synthetic Agent','authorized_agent',false);
  begin
    perform public.procedure_authorization_delivery_context(req);
    raise exception 'Unconfirmed agent phone was sendable';
  exception when sqlstate 'PT409' then null; end;
  assert public.respond_procedure_authorization(req,'decide',true,'Synthetic Agent','authorized_agent',
    issuer->>'scope_hash','Synthetic Agent',true,rejected)->>'status'='declined';
  assert not public.procedure_authorization_ready(appt,item);

  req:=gen_random_uuid();
  issuer:=pg_temp.test_issue(req);
  assert public.respond_procedure_authorization(req,'wrong_recipient',false,null,null,null,null,false,null)='{"closed":true}'::jsonb;
  assert public.procedure_authorization_context(req) is null;
  req:=gen_random_uuid();
  issuer:=pg_temp.test_issue(req);
  for i in 1..5 loop
    assert public.respond_procedure_authorization(req,'open',false,owner,'owner',null,null,false,null) is null;
  end loop;
  assert public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null) is null;
  assert public.revoke_procedure_authorization(actor,req,'Reverify identity')=req;
  assert public.procedure_authorization_context(req) is null;

  req:=gen_random_uuid();
  issuer:=pg_temp.test_issue(req);
  assert public.publish_procedure_authorization_terms(actor,item,1,1,'New synthetic consent',null,null,'New review',true)=2;
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',issuer->>'scope_hash',owner,true,accepted) is null;
  assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,status}'='changed';
  assert public.read_procedure_authorization_terms(actor,item)#>>'{1,consent}'='Synthetic consent';
  req:=gen_random_uuid();
  issuer:=pg_temp.test_issue(req);
  assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,1,status}'='superseded';
  update public.clients set primary_phone='+13035550101' where id=client;
  update public.clients set primary_phone='+13035550100' where id=client;
  assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,status}'='changed';
  assert public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null) is null;
  begin
    perform public.procedure_authorization_delivery_context(req);
    raise exception 'Changed contact was sendable';
  exception when sqlstate 'PT409' then null; end;
  req:=gen_random_uuid();
  issuer:=pg_temp.test_issue(req);
  assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',
    issuer->>'scope_hash',owner,true,'{"consent":true}')->>'status'='approved';
  assert public.procedure_authorization_ready(appt,item);
  begin
    -- First draft invalidates an unpriced approval. A current publication can
    -- be reviewed independently of the financial decision, then withdrawn.
    estimate_id:=pg_temp.linked_estimate();
    assert not public.procedure_authorization_ready(appt,item);
    assert public.procedure_authorization_scope(appt,item) is null;
    pub:=pg_temp.publish_procedure_estimate(estimate_id,1,null);
    req:=gen_random_uuid();
    issuer:=pg_temp.test_issue(req);
    perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    view_record:=public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null);
    assert view_record#>>'{scope,estimate,publication_id}'=pub::text;
    assert view_record#>>'{scope,estimate,total_cents}'='1234';
    assert public.respond_procedure_authorization(req,'decide',true,owner,'owner',
      issuer->>'scope_hash',owner,true,'{"consent":true}')->>'status'='approved';
    assert public.procedure_authorization_ready(appt,item);
    perform set_config('request.jwt.claims',claims,true);
    life:=public.native_estpub_lifecycle(estimate_id);
    perform public.withdraw_native_estimate(gen_random_uuid(),jsonb_build_object(
      'target',life#>'{current,target}','publication_id',pub,'expected_publication_head',life->'head',
      'reason','Synthetic scope revision','attest_review',true));
    assert not public.procedure_authorization_ready(appt,item);
    assert public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null) is null;
    raise sqlstate 'PT901';
  exception when sqlstate 'PT901' then null; end;
  req:=(public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,id}')::uuid;
  begin
    update public.appointments set status='CONFIRMED' where id=appt;
    assert public.procedure_authorization_ready(appt,item);
    update public.appointments set status='COMPLETED' where id=appt;
    assert public.procedure_authorization_ready(appt,item);
    assert (select approved_request_id=req from public.procedure_authorization_closeouts where appointment_id=appt);
    assert public.respond_procedure_authorization(req,'withdraw',true,owner,'owner',issuer->>'scope_hash',owner,true,null) is null;
    assert public.publish_procedure_authorization_terms(actor,item,1,2,'Future synthetic wording',null,null,'New review',true)=3;
    update public.clients set primary_phone='+13035550122' where id=client;
    assert public.procedure_authorization_ready(appt,item);
    assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,completed_at}' is not null;
    begin
      perform public.revoke_procedure_authorization(actor,req,'After completion');
      raise exception 'Historical approval was revoked';
    exception when sqlstate 'PT409' then null; end;
    update public.appointments set scheduled_at=scheduled_at+interval '1 hour' where id=appt;
    assert not public.procedure_authorization_ready(appt,item);
    assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,status}'='changed';
    raise sqlstate 'PT901';
  exception when sqlstate 'PT901' then null; end;
  begin
    update public.appointments set status='CANCELLED' where id=appt;
    assert exists(select 1 from public.procedure_authorization_closures where request_id=req and state='changed');
    assert not public.procedure_authorization_ready(appt,item);
    assert public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null) is null;
    raise sqlstate 'PT901';
  exception when sqlstate 'PT901' then null; end;
  update public.appointments set scheduled_at=scheduled_at+interval '1 hour' where id=appt;
  update public.appointments set scheduled_at=scheduled_at-interval '1 hour' where id=appt;
  assert not public.procedure_authorization_ready(appt,item);
  assert public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null) is null;
  assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,status}'='changed';
  -- Simulate an expired pending request without mutating any immutable row.
  req:=gen_random_uuid();
  insert into public.procedure_authorization_requests
    (id,appointment_id,pet_id,client_id,procedure_id,revision,actor_id,recipient_name,relationship,authority_note,
      primary_confirmed,scope,scope_hash,origin,key_version,issued_at,expires_at)
    select req,appointment_id,pet_id,client_id,procedure_id,revision,actor_id,recipient_name,relationship,authority_note,
      primary_confirmed,scope,scope_hash,origin,key_version,now()-interval '2 days',now()-interval '1 day'
      from public.procedure_authorization_requests order by issued_at desc limit 1;
  assert public.procedure_authorization_context(req) is null;
  assert public.respond_procedure_authorization(req,'open',true,owner,'owner',null,null,false,null) is null;
  assert (select public.procedure_authorization_status(r)='expired' from public.procedure_authorization_requests r where id=req);
  set constraints all immediate;
end $tests$;
rollback;
