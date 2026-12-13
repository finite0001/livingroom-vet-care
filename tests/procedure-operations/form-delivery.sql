-- Rollback only. Use a synthetic visit and simulated outbox lease, never a provider.
begin;
\ir fixture.sql
insert into proc_fixture(label) select unnest(array['clinical_consent','risk','first_link','current_link']);

create function pg_temp.republish_risk(n integer) returns void language plpgsql as $$
declare
  actor uuid:=pg_temp.proc_id('actor');
  section uuid:=pg_temp.proc_id('risk');
  target jsonb:=jsonb_build_object('procedure_id',pg_temp.proc_id('procedure'),
    'procedure_version',1,'expected_revision',n-1);
begin
  assert public.save_procedure_form_section(actor,section,'liability','Risk','Synthetic risk '||n,n-1,n-1)=n;
  assert public.publish_procedure_form_section(actor,section,n,jsonb_build_array(target),'Reviewed change',true)=1;
end $$;

create function pg_temp.issue_form(request_id uuid) returns jsonb language plpgsql as $$
declare
  appt uuid:=pg_temp.proc_id('appointment');
  item uuid:=pg_temp.proc_id('procedure');
  scope jsonb:=public.procedure_authorization_scope(appt,item);
begin
  return public.issue_procedure_authorization(pg_temp.proc_id('actor'),request_id,appt,pg_temp.proc_id('pet'),
    pg_temp.proc_id('client'),item,scope->>'scope_hash','Synthetic Owner','owner','Verified synthetic owner',
    true,true,72,'https://test.example','test_v1');
end $$;

do $delivery$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  pet uuid:=pg_temp.proc_id('pet');
  appt uuid:=pg_temp.proc_id('appointment');
  item uuid:=pg_temp.proc_id('procedure');
  consent uuid:=pg_temp.proc_id('clinical_consent');
  risk uuid:=pg_temp.proc_id('risk');
  old_link uuid:=pg_temp.proc_id('first_link');
  new_link uuid:=pg_temp.proc_id('current_link');
  day_key date:=(select (scheduled_at at time zone 'America/Denver')::date from public.appointments where id=appt);
  receipt jsonb;
  review jsonb;
  context jsonb;
  lease public.communication_outbox;
  sender jsonb:='{"provider":"cloudtalk","from":"+13035550199"}';
  claims text:=current_setting('request.jwt.claims');
  service text:='{"role":"service_role"}';
  owner text:='Synthetic Owner';
  answers jsonb:='{"consent":true,"liability":true}';
begin
  assert public.save_procedure_form_section(actor,consent,'consent','Exam','Synthetic exam',0,0)=1;
  assert public.save_procedure_form_section(actor,risk,'liability','Risk','Synthetic risk 1',0,0)=1;
  assert public.publish_procedure_form_section(actor,consent,1,'[]','Reviewed consent',true)=0;
  assert public.publish_procedure_form_section(actor,risk,1,'[]','Reviewed risk',true)=0;
  assert public.apply_procedure_form_sections(actor,
    jsonb_build_array(jsonb_build_object('procedure_id',item,'procedure_version',1,'expected_revision',0)),
    jsonb_build_object('consent',jsonb_build_object('id',consent,'version',1),
      'liability',jsonb_build_object('id',risk,'version',1)),'Reviewed form',true)=1;
  assert not exists (select from public.communication_outbox);
  assert public.read_procedure_form_visits(actor,day_key,day_key)#>>'{visits,0,procedures,0,status}'='needed';
  receipt:=pg_temp.issue_form(old_link);
  assert public.read_procedure_form_visits(actor,day_key,day_key)#>>'{visits,0,procedures,0,status}'='pending';
  perform public.record_sms_consent(actor,client,'+13035550100',true,'WRITTEN','Synthetic permission',null);
  review:=public.review_procedure_text(actor,'authorization',old_link,client,pet);
  assert review->>'block_reason' is null;
  perform public.queue_procedure_text(actor,gen_random_uuid(),'authorization',old_link,client,pet,review->>'review_hash',null,true);
  perform set_config('request.jwt.claims',service,true);
  lease:=public.claim_communication();
  context:=public.procedure_text_delivery_context(lease.id,lease.lease_token);
  assert context#>>'{grant,scope_hash}'=receipt->>'scope_hash';
  perform set_config('request.jwt.claims',claims,true);

  -- A change after the worker checked the request must stop the actual attempt.
  perform pg_temp.republish_risk(2);
  assert public.read_procedure_form_visits(actor,day_key,day_key)#>>'{visits,0,procedures,0,status}'='changed';
  assert public.respond_procedure_authorization(old_link,'open',true,owner,'owner',null,null,false,null) is null;
  perform set_config('request.jwt.claims',service,true);
  sender:=sender||jsonb_build_object('procedure_text_review',context->'review_hash','procedure_text_grant',old_link);
  assert (public.start_communication_attempt(lease.id,lease.lease_token,sender)).state='failed';
  assert not exists(select from public.communication_attempts);
  perform set_config('request.jwt.claims',claims,true);
  receipt:=pg_temp.issue_form(new_link);
  assert public.respond_procedure_authorization(new_link,'decide',true,owner,'owner',
    receipt->>'scope_hash',owner,true,answers)->>'status'='approved';
  assert public.procedure_authorization_ready(appt,item);
  assert public.read_procedure_form_visits(actor,day_key,day_key)#>>'{visits,0,procedures,0,status}'='approved';
  assert (select q->>'open_requests'='1' from jsonb_array_elements(public.read_procedure_form_library(actor)->'procedures') q where q->>'id'=item::text);

  -- Completed care keeps its original signature. Roll back just this branch for the open-visit check.
  begin
    update public.appointments set status='CONFIRMED' where id=appt;
    update public.appointments set status='COMPLETED' where id=appt;
    perform pg_temp.republish_risk(3);
    assert public.procedure_authorization_ready(appt,item);
    assert public.read_procedure_form_visits(actor,day_key,day_key)->'visits'='[]'::jsonb;
    assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,scope,terms,liability}'='Synthetic risk 2';
    assert (select approved_request_id=new_link from public.procedure_authorization_closeouts where appointment_id=appt);
    raise exception using errcode='PT901';
  exception when sqlstate 'PT901' then null; end;

  perform pg_temp.republish_risk(3);
  assert not public.procedure_authorization_ready(appt,item);
  assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,decision,approved}'='true';
  assert public.read_procedure_authorizations(actor,appt,pet)#>>'{history,0,scope,terms,liability}'='Synthetic risk 2';
  assert public.read_procedure_authorizations(actor,appt,pet)#>>'{planned,0,scope,terms,liability}'='Synthetic risk 3';
  assert (select count(*) from public.communication_outbox)=1;
end $delivery$;

select 'operations-wire ' || jsonb_build_object(
  'actor',actor,'day',day_key,'library',public.read_procedure_form_library(actor),
  'queue',public.read_procedure_form_visits(actor,day_key,day_key),
  'history',public.read_procedure_form_history(actor,pg_temp.proc_id('risk'))
)::text from (select pg_temp.proc_id('actor') actor,(scheduled_at at time zone 'America/Denver')::date day_key
              from public.appointments where id=pg_temp.proc_id('appointment')) t;
rollback;
