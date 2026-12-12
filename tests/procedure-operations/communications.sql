-- No real provider, secrets or recipients. Use the disposable PostgreSQL rehearsal only.
begin;
\ir fixture.sql
\ir estimate-fixture.sql

create function pg_temp.issue_estimate_link(id uuid, publication uuid) returns void language plpgsql as $$
declare
  actor uuid:=pg_temp.proc_id('actor');
  preview jsonb:=public.preview_native_estimate_decision_grant(publication,pg_temp.proc_id('client'));
  claims text:=current_setting('request.jwt.claims');
  ctx jsonb;
  saved jsonb;
begin
  perform public.record_native_estimate_decision_grant(id,jsonb_build_object('kind','issue','request',
    jsonb_build_object('binding',preview->'binding','expected_publication_head',preview->'publication_head',
      'expires_at',to_char(now()+interval '5 days','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'attest_recipient_authority',true,'recipient_label','Synthetic Owner','purpose','Review synthetic estimate')));
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  ctx:=public.native_estimate_decision_grant_capture_context(id,actor,'https://test.example','test_v1');
  saved:=public.capture_native_estimate_decision_grant(id,actor,'https://test.example','test_v1',ctx->>'context_hash',repeat('a',64));
  perform set_config('request.jwt.claims',claims,true);
  perform public.record_native_estimate_decision_grant(gen_random_uuid(),jsonb_build_object('kind','activate','request',
    jsonb_build_object('grant_id',id,'expected_grant_head',saved->'head','expected_publication_head',preview->'publication_head',
      'expected_context_hash',ctx->'context_hash','attest_review',true)));
end $$;

do $test$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  pet uuid:=pg_temp.proc_id('pet');
  visit uuid:=pg_temp.proc_id('appointment');
  item uuid:=pg_temp.proc_id('procedure');
  estimate uuid:=gen_random_uuid();
  form uuid:=gen_random_uuid();
  request uuid:=gen_random_uuid();
  publication uuid;
  scope jsonb;
  receipt jsonb;
  review jsonb;
  old_review jsonb;
  ctx jsonb;
  envelope jsonb;
  claims text:=current_setting('request.jwt.claims');
  service text:='{"role":"service_role"}';
  box public.communication_outbox;
  assignment text:='public.procedure_text_delivery_context(uuid,uuid)';
  sender jsonb:='{"provider":"cloudtalk","from":"+13035550199"}';
  raw text:='https://test.example/authorize/'||form||'#pa1.test_v1.'||repeat('b',43);
begin
  assert not has_function_privilege('authenticated',assignment,'execute');
  assert has_function_privilege('service_role',assignment,'execute');
  assert not has_function_privilege('anon','public.procedure_text_source(text,uuid)','execute');
  assert not has_function_privilege('service_role','public.start_communication_attempt_before_procedure_text(uuid,uuid,jsonb)','execute');
  assert not has_table_privilege('authenticated','public.procedure_text_deliveries','INSERT,SELECT');
  assert public.redact_private_capabilities('before '||raw||' after')='before [secure visit forms] after';
  assert public.redact_private_capabilities('e1.'||repeat('e',43))='[secure estimate link]';
  assert public.cloudtalk_app_send_text('{{document_link}} {{payment_link}}')='[secure document link] [secure payment link]';
  assert not exists(select 1 from public.communication_outbox);
  publication:=pg_temp.publish_procedure_estimate(pg_temp.linked_estimate(),1,null);
  perform pg_temp.issue_estimate_link(estimate,publication);
  perform public.publish_procedure_authorization_terms(actor,item,1,0,'Synthetic terms','Synthetic waiver',
    'Synthetic liability','Test approval',true);
  scope:=public.procedure_authorization_scope(visit,item);
  assert scope#>>'{scope,estimate,publication_id}'=publication::text;
  perform public.issue_procedure_authorization(actor,form,visit,pet,client,item,scope->>'scope_hash',
    'Synthetic Owner','owner','Verified in rehearsal',true,true,72,'https://test.example','test_v1');
  review:=public.review_procedure_text(actor,'authorization',form,client,pet);
  assert review->>'block_reason'='consent_missing';
  assert not review ?| array['grant','token_hash','scope','capability_context','authority_note'];
  begin
    perform public.queue_procedure_text(actor,request,'authorization',form,client,pet,review->>'review_hash',null,true);
    raise exception 'Missing SMS permission was ignored';
  exception when insufficient_privilege then null; end;
  perform public.record_sms_consent(actor,client,'+13035550100',true,'WRITTEN','Synthetic permission',null);
  begin
    perform public.review_procedure_text(actor,'authorization',form,client,gen_random_uuid());
    raise exception 'Wrong patient allowed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.review_procedure_text(gen_random_uuid(),'authorization',form,client,pet);
    raise exception 'Wrong staff allowed';
  exception when insufficient_privilege then null; end;
  insert into public.clients(id,first_name,last_name,full_name,primary_email,primary_phone) values(gen_random_uuid(),'Shared','Household','Shared synthetic household','shared@example.test','+1 (303) 555-0100');
  assert public.review_procedure_text(actor,'authorization',form,client,pet)->>'block_reason'='shared_phone';
  assert public.communication_is_suppressed('SMS','+13035550100',client);
  update public.clients set primary_phone='+13035550123' where primary_email='shared@example.test';
  review:=public.review_procedure_text(actor,'authorization',form,client,pet);
  assert review->>'block_reason' is null;
  begin
    perform public.queue_procedure_text(actor,request,'authorization',form,client,pet,review->>'review_hash',null,false);
    raise exception 'Missing recipient confirmation was ignored';
  exception when check_violation then null; end;
  receipt:=public.queue_procedure_text(actor,request,'authorization',form,client,pet,review->>'review_hash',null,true);
  assert receipt=public.queue_procedure_text(actor,request,'authorization',form,client,pet,review->>'review_hash',null,true);
  begin
    perform public.queue_procedure_text(actor,gen_random_uuid(),'authorization',form,client,pet,review->>'review_hash',null,true);
    raise exception 'Stale tab sent a second text';
  exception when sqlstate 'PT409' then null; end;
  assert (select count(*) from public.communication_outbox)=1;
  assert (select count(*) from public.messages where content like '%{{authorization_link}}%' and
     content not like '%Synthetic%' and content not like '%https://%')=1;
  begin
    insert into public.messages(conversation_id,content,type,sender_type,sender_id,is_internal)
      select conversation_id,raw,'SMS','STAFF',actor,false from public.communication_outbox limit 1;
    raise exception 'Private link persisted';
  exception when check_violation then null; end;
  perform set_config('request.jwt.claims',service,true);
  box:=public.claim_communication();
  assert box.id::text=receipt->>'outbox_id';
  begin
    perform public.procedure_text_delivery_context(box.id,gen_random_uuid());
    raise exception 'Stale lease allowed';
  exception when sqlstate 'PT409' then null; end;
  ctx:=public.procedure_text_delivery_context(box.id,box.lease_token);
  assert ctx->>'review_hash'=review->>'review_hash' and ctx#>>'{grant,scope_hash}'=scope->>'scope_hash';
  -- Old workers are unable to dispatch the placeholder.
  assert (public.start_communication_attempt(box.id,box.lease_token,sender)).state='failed';
  assert not exists(select 1 from public.communication_attempts);
  perform set_config('request.jwt.claims',claims,true);
  assert public.outbox_retry_source_internal(box.id)->>'family'='procedure_text';
  assert public.outbox_retry_preview_internal(box.id)->>'eligible'='false';
  old_review:=review;
  review:=public.review_procedure_text(actor,'authorization',form,client,pet);
  receipt:=public.queue_procedure_text(actor,gen_random_uuid(),'authorization',form,client,pet,review->>'review_hash',request,true);
  perform set_config('request.jwt.claims',service,true);
  box:=public.claim_communication();
  ctx:=public.procedure_text_delivery_context(box.id,box.lease_token);
  assert public.cloudtalk_app_send_text(box.body)=public.redact_private_capabilities(
    replace(box.body,'{{authorization_link}}',raw));
  assert public.cloudtalk_app_send_text(box.body) like '%[secure visit forms]';
  envelope:=sender||jsonb_build_object('procedure_text_review',ctx->'review_hash','procedure_text_grant',form);
  perform set_config('request.jwt.claims',claims,true);
  perform public.record_sms_consent(actor,client,'+13035550100',false,'VERBAL','Opt out',
    (select max(updated_at) from public.sms_consent where client_id=client));
  perform set_config('request.jwt.claims',service,true);
  assert (public.start_communication_attempt(box.id,box.lease_token,envelope)).state='failed';
  assert not exists(select 1 from public.communication_attempts);
  perform set_config('request.jwt.claims',claims,true);
  perform public.record_sms_consent(actor,client,'+13035550100',true,'WRITTEN','New synthetic permission',
    (select max(updated_at) from public.sms_consent where client_id=client));
  begin
    perform public.queue_procedure_text(actor,gen_random_uuid(),'authorization',form,client,pet,
      old_review->>'review_hash',(receipt->>'id')::uuid,true);
    raise exception 'Old consent reused';
  exception when insufficient_privilege then null; end;

  -- Both link families can reach a real database attempt. No provider runs.
  review:=public.review_procedure_text(actor,'estimate',estimate,client,pet);
  assert not review ?| array['grant','token_hash','capability_context'];
  receipt:=public.queue_procedure_text(actor,gen_random_uuid(),'estimate',estimate,client,pet,review->>'review_hash',null,true);
  perform set_config('request.jwt.claims',service,true);
  box:=public.claim_communication();
  ctx:=public.procedure_text_delivery_context(box.id,box.lease_token);
  assert public.cloudtalk_app_send_text(box.body)=public.redact_private_capabilities(
    replace(box.body,'{{estimate_link}}','https://test.example/estimate/'||estimate||'#e1.'||repeat('a',43)));
  assert public.cloudtalk_app_send_text(box.body) like '%[secure estimate link]';
  assert ctx#>>'{grant,binding,publication_id}'=publication::text and ctx->>'token_hash'=repeat('a',64);
  envelope:=sender||jsonb_build_object('procedure_text_review',ctx->'review_hash','procedure_text_grant',estimate);
  box:=public.start_communication_attempt(box.id,box.lease_token,envelope);
  assert box.attempt_started_at is not null and box.provider_config=sender;
  perform public.finish_communication_attempt(box.id,box.lease_token,'uncertain',null,'transport_unknown');
  perform set_config('request.jwt.claims',claims,true);
  assert public.review_procedure_text(actor,'estimate',estimate,client,pet)#>>'{latest,state}'='uncertain';
  begin
    perform public.queue_procedure_text(actor,gen_random_uuid(),'estimate',estimate,client,pet,
      review->>'review_hash',(receipt->>'id')::uuid,true);
    raise exception 'Replayed an ambiguous send';
  exception when sqlstate 'PT409' then null; end;
  review:=public.review_procedure_text(actor,'authorization',form,client,pet);
  receipt:=public.queue_procedure_text(actor,gen_random_uuid(),'authorization',form,client,pet,
    review->>'review_hash',(review#>>'{latest,id}')::uuid,true);
  perform set_config('request.jwt.claims',service,true);
  box:=public.claim_communication();
  ctx:=public.procedure_text_delivery_context(box.id,box.lease_token);
  assert public.cloudtalk_app_send_text(box.body)=public.redact_private_capabilities(
    replace(box.body,'{{authorization_link}}',raw));
  assert public.cloudtalk_app_send_text(box.body) like '%[secure visit forms]';
  envelope:=sender||jsonb_build_object('procedure_text_review',ctx->'review_hash','procedure_text_grant',form);
  box:=public.start_communication_attempt(box.id,box.lease_token,envelope);
  assert box.attempt_started_at is not null and box.provider_config=sender;
  perform public.finish_communication_attempt(box.id,box.lease_token,'accepted','synthetic-receipt',null);
  perform set_config('request.jwt.claims',claims,true);
  assert public.review_procedure_text(actor,'authorization',form,client,pet)#>>'{latest,state}'='accepted';
  assert not public.procedure_authorization_ready(visit,item);
  assert not exists(select 1 from public.native_estimate_decisions where publication_id=publication);
  assert (select count(*) from public.communication_attempts)=2;
end $test$;
set constraints all immediate;
rollback;
