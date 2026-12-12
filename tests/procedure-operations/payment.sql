-- Pure database rehearsal on a disposable schema. All records roll back.
-- No providers, workers, checkout URLs, live access tokens or real recipients.
begin;
\ir fixture.sql
\ir estimate-fixture.sql

insert into pg_temp.proc_fixture(label) select unnest(array['invoice','line','form','grant','delivery','conversation']);

do $review$
declare
  actor uuid := pg_temp.proc_id('actor');
  client uuid := pg_temp.proc_id('client');
  pet uuid := pg_temp.proc_id('pet');
  appt uuid := pg_temp.proc_id('appointment');
  encounter uuid := pg_temp.proc_id('encounter');
  proc_id uuid := pg_temp.proc_id('procedure');
  invoice uuid := pg_temp.proc_id('invoice');
  grant_id uuid := pg_temp.proc_id('grant');
  form uuid := pg_temp.proc_id('form');
  delivery uuid := pg_temp.proc_id('delivery');
  conversation uuid := pg_temp.proc_id('conversation');
  owner_name text := 'Synthetic Owner';
  phone text := '+13035550100';
  template text := 'Please review the secure payment link. {{payment_link}}';
  claims text := current_setting('request.jwt.claims');
  sender jsonb;
  expires timestamptz := now() + interval '5 days';
  root uuid := pg_temp.linked_estimate();
  pub uuid := pg_temp.publish_procedure_estimate(root,1,'accept');
  quote jsonb := public.read_procedure_billing(actor,pet,encounter)#>'{procedures,0,estimate}';
  scope jsonb;
  receipt jsonb;
  preview jsonb;
  state jsonb;
  source_hash text;
  queued public.communication_outbox;
begin
  assert not exists (select 1 from public.payment_provider_profiles);
  assert not has_function_privilege('authenticated',
    'public.capture_payment_collection(uuid,uuid,text,text,text,text)','execute');
  assert not has_function_privilege('authenticated',
    'public.apply_checkout_evidence(text,uuid,text,boolean,text,text,text,bigint,text,text)','execute');
  assert not has_function_privilege('anon',
    'public.enqueue_payment_delivery(uuid,text,text,boolean)','execute');
  perform public.publish_procedure_authorization_terms(actor,proc_id,1,0,'Synthetic consent',
    'Synthetic waiver','Synthetic liability','Synthetic review',true);
  scope := public.procedure_authorization_scope(appt,proc_id);
  assert scope#>>'{scope,estimate,publication_id}' = pub::text;
  perform public.issue_procedure_authorization(actor,form,appt,pet,client,proc_id,
    scope->>'scope_hash',owner_name,'owner','Synthetic staff verification',true,true,72,'https://test.example','test_v1');
  perform public.add_procedure_invoice_service(actor,pg_temp.proc_id('line'),invoice,null,client,pet,
    (quote->'source')-'line_id',(quote#>>'{service,id}')::uuid,1,1,root,1,pub);
  begin
    perform public.issue_reviewed_procedure_invoice(actor,invoice,2,array[pg_temp.proc_id('line')]);
    raise exception 'Financial acceptance substituted for clinical approval';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.prepare_payment_collection(grant_id,invoice,client,repeat('a',64),1234,expires);
    raise exception 'A draft invoice authorized collection';
  exception when insufficient_privilege then null; end;
  receipt := public.respond_procedure_authorization(form,'decide',true,owner_name,'owner',
    scope->>'scope_hash',owner_name,true,'{"consent":true,"waiver":true,"liability":true}');
  assert receipt->>'status' = 'approved';
  perform public.issue_reviewed_procedure_invoice(actor,invoice,2,array[pg_temp.proc_id('line')]);
  assert not exists (select 1 from public.communication_outbox);
  assert not exists (select 1 from public.payment_collection_grants);
  assert not exists (select 1 from public.invoice_checkout_attempts);
  state := public.read_invoice_payment_state(invoice,client);
  source_hash := state->>'source_hash';
  assert state#>>'{balance,outstanding_cents}' = '1234';
  -- The preview uses the statement clock and the existing staff-scoped balance.
  -- It cannot create a grant, even when requested more than once.
  assert has_function_privilege('authenticated','public.preview_payment_collection(uuid,uuid,integer)','execute');
  assert not has_function_privilege('anon','public.preview_payment_collection(uuid,uuid,integer)','execute');
  assert not has_function_privilege('service_role','public.preview_payment_collection(uuid,uuid,integer)','execute');
  for days in 1..7 loop
    preview := public.preview_payment_collection(invoice,client,days);
    assert preview->'state'=state;
    assert (preview->>'as_of')::timestamptz=date_trunc('milliseconds',statement_timestamp());
    expires := (preview->>'expires_at')::timestamptz;
    assert expires=(preview->>'as_of')::timestamptz+days*interval '24 hours';
  end loop;
  assert not exists (select 1 from public.payment_collection_grants);
  begin
    perform public.preview_payment_collection(invoice,gen_random_uuid(),7);
    raise exception 'Preview crossed households';
  exception when insufficient_privilege then null; end;
  begin
    perform public.preview_payment_collection(invoice,client,8);
    raise exception 'Preview exceeded the maximum access window';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.preview_payment_collection(invoice,client,null);
    raise exception 'Preview accepted a missing duration';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.prepare_payment_collection(grant_id,invoice,client,source_hash,1234,clock_timestamp()+interval '8 days');
    raise exception 'Database accepted an overlong payment grant';
  exception when check_violation then null; end;
  begin
    perform public.prepare_payment_collection(grant_id,invoice,gen_random_uuid(),source_hash,1234,expires);
    raise exception 'Wrong household obtained payment access';
  exception when insufficient_privilege then null; end;
  begin
    perform public.prepare_payment_collection(grant_id,invoice,client,source_hash,999,expires);
    raise exception 'Stale amount authorized collection';
  exception when sqlstate 'PT409' then null; end;

  -- All credentials are nonfunctional test digests. These transitions mimic
  -- the separate staff and trusted capture callers without running a worker.
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  perform public.configure_payment_provider('acct_ProcedureTest',false,'https://test.example');
  perform set_config('request.jwt.claims',claims,true);
  perform public.prepare_payment_collection(grant_id,invoice,client,source_hash,1234,expires);
  assert (select expires_at=expires from public.payment_collection_grants where id=grant_id);
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  receipt := public.capture_payment_collection(grant_id,actor,'https://test.example','test_v1',repeat('a',64),repeat('b',64));
  perform set_config('request.jwt.claims',claims,true);
  begin
    perform public.attest_payment_collection(grant_id,receipt#>>'{capture,context_hash}',false);
    raise exception 'Missing staff review authorized collection';
  exception when insufficient_privilege or check_violation then null; end;
  perform public.attest_payment_collection(grant_id,receipt#>>'{capture,context_hash}',true);
  insert into public.conversations(id,client_id) values(conversation,client);
  begin
    perform public.prepare_payment_delivery(delivery,grant_id,conversation,'SMS',phone,'',template);
    raise exception 'Missing SMS consent allowed a payment request';
  exception when insufficient_privilege then null; end;
  perform public.record_sms_consent(actor,client,phone,true,'WRITTEN','Synthetic consent',null);
  begin
    perform public.prepare_payment_delivery(delivery,grant_id,conversation,'SMS','+13035550109','',template);
    raise exception 'Another phone received access';
  exception when insufficient_privilege then null; end;
  perform public.prepare_payment_delivery(delivery,grant_id,conversation,'SMS',phone,'',template);
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  sender := case when public.communication_sms_provider()='cloudtalk'
    then jsonb_build_object('from','+13035550101','provider','cloudtalk')
    else jsonb_build_object('from','+13035550101','account_sid','AC'||repeat('T',32)) end;
  perform public.capture_payment_delivery(delivery,actor,sender,repeat('c',64),repeat('d',64));
  perform set_config('request.jwt.claims',claims,true);
  begin
    perform public.enqueue_payment_delivery(delivery,repeat('c',64),repeat('0',64),true);
    raise exception 'Message with changed payload passed staff review';
  exception when insufficient_privilege then null; end;
  assert not exists (select 1 from public.communication_outbox);
  queued := public.enqueue_payment_delivery(delivery,repeat('c',64),repeat('d',64),true);
  assert public.enqueue_payment_delivery(delivery,repeat('c',64),repeat('d',64),true) = queued;
  assert queued.client_id=client and queued.recipient=phone and queued.channel='SMS' and queued.state='pending';
  assert (select count(*) from public.communication_outbox where request_id=delivery)=1;
  assert (select count(*) from public.payment_delivery_outbox_links where request_id=delivery)=1;
  state := public.read_procedure_visit(actor,appt,pet,client,encounter)#>'{procedures,0}';
  assert state->>'invoice'='issued' and state->>'payment_text'='pending' and state->>'consent'='approved';
  assert state->>'outstanding_cents'='1234' and state->>'reconciliation'='false';
  assert not exists (select 1 from public.invoice_checkout_attempts);

  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  begin
    perform public.activate_payment_collection(grant_id,repeat('0',64),'https://test.example','test_v1',true);
    raise exception 'Invalid synthetic grant permitted checkout';
  exception when insufficient_privilege then null; end;
  begin
    perform public.activate_payment_collection(grant_id,repeat('a',64),'https://test.example','test_v1',false);
    raise exception 'Disabled checkout created an attempt';
  exception when insufficient_privilege then null; end;
  receipt := public.activate_payment_collection(grant_id,repeat('a',64),'https://test.example','test_v1',true);
  assert receipt->>'state'='prepared';
  perform public.activate_payment_collection(grant_id,repeat('a',64),'https://test.example','test_v1',true);
  assert (select count(*) from public.invoice_checkout_attempts where invoice_id=invoice and not livemode)=1;
  perform set_config('request.jwt.claims',claims,true);
end
$review$;

savepoint before_provider_evidence;
do $quarantine$
declare
  invoice uuid := pg_temp.proc_id('invoice');
  attempt public.invoice_checkout_attempts;
  evidence public.invoice_payment_evidence;
  claims text := current_setting('request.jwt.claims');
begin
  select * into strict attempt from public.invoice_checkout_attempts where invoice_id=invoice;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  evidence := public.apply_checkout_evidence('evt_ProcedureMismatch',attempt.id,attempt.account_id,false,
    'payment_succeeded','cs_test_Procedure','pi_Procedure',999,'usd',attempt.source_hash);
  assert evidence.disposition='quarantined' and evidence.reason='provider_context_mismatch';
  assert not exists(select 1 from public.invoice_payments where invoice_id=invoice);
  assert public.procedure_invoice_summary(pg_temp.proc_id('line'))->>'reconciliation'='true';
  begin
    perform public.payment_delivery_current(pg_temp.proc_id('delivery'));
    raise exception 'Payment link remained collectible during reconciliation';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',claims,true);
end
$quarantine$;

rollback to before_provider_evidence;
do $settlement$
declare
  invoice uuid := pg_temp.proc_id('invoice');
  attempt public.invoice_checkout_attempts;
  evidence public.invoice_payment_evidence;
  state jsonb;
  claims text := current_setting('request.jwt.claims');
begin
  select * into strict attempt from public.invoice_checkout_attempts where invoice_id=invoice;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  evidence := public.apply_checkout_evidence('evt_ProcedurePaid',attempt.id,attempt.account_id,false,
    'payment_succeeded','cs_test_Procedure','pi_Procedure',1234,'usd',attempt.source_hash);
  assert evidence.disposition='accepted';
  assert public.apply_checkout_evidence('evt_ProcedurePaid',attempt.id,attempt.account_id,false,
    'payment_succeeded','cs_test_Procedure','pi_Procedure',1234,'usd',attempt.source_hash)=evidence;
  assert (select count(*) from public.invoice_payments where invoice_id=invoice)=1;
  begin
    perform public.payment_delivery_current(pg_temp.proc_id('delivery'));
    raise exception 'Settled payment link still eligible for dispatch';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',claims,true);
  state := public.read_procedure_visit(pg_temp.proc_id('actor'),pg_temp.proc_id('appointment'),
    pg_temp.proc_id('pet'),pg_temp.proc_id('client'),pg_temp.proc_id('encounter'))#>'{procedures,0}';
  assert state->>'outstanding_cents'='0' and state->>'reconciliation'='false';
  assert state->>'consent'='approved' and state->>'estimate'='accepted';
end
$settlement$;

set constraints all immediate;
rollback;
