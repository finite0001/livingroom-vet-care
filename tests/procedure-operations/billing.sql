-- Local synthetic coverage only. No external gateway, delivery or payment.
begin;
savepoint before_billing_fixture;
\ir fixture.sql
\ir estimate-fixture.sql

savepoint visit_start;
do $billing$
declare
  actor uuid := pg_temp.proc_id('actor');
  client uuid := pg_temp.proc_id('client');
  pet uuid := pg_temp.proc_id('pet');
  appt uuid := pg_temp.proc_id('appointment');
  encounter uuid := pg_temp.proc_id('encounter');
  proc_id uuid := pg_temp.proc_id('procedure');
  root uuid;
  op uuid;
  src jsonb;
  req jsonb;
  receipt jsonb;
  pub uuid;
  product uuid;
  inv uuid := gen_random_uuid();
  item uuid := gen_random_uuid();
  state jsonb;
  prior jsonb;
  line jsonb;
  target text;
begin
  foreach target in array array['procedure_billing_reviews','procedure_estimate_links','procedure_estimate_retirements',
                                'procedure_invoice_links','procedure_invoice_closures'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.' || target)::regclass);
    assert not has_table_privilege('authenticated','public.'||target,'select,insert,update,delete');
    assert not has_table_privilege('anon','public.'||target,'select,insert,update,delete');
  end loop;
  assert not has_function_privilege('authenticated',
    'public.current_procedure_estimate(uuid,uuid,uuid,uuid,uuid)','execute');
  assert not has_function_privilege('anon','public.procedure_estimate_draft(uuid,text,uuid,jsonb,jsonb)','execute');
  assert has_function_privilege('authenticated','public.procedure_estimate_draft(uuid,text,uuid,jsonb,jsonb)','execute');
  assert not exists(select 1 from public.billing_invoices where client_id = client);
  assert not exists(select 1 from public.native_estimate_drafts where client_id = client);
  begin
    perform public.read_procedure_billing(gen_random_uuid(), pet, encounter);
    raise exception 'Accepted a spoofed actor';
  exception when insufficient_privilege then null; end;

  root := pg_temp.linked_estimate();
  select id, request into op, req from public.native_estimate_draft_operations where estimate_id = root;
  state := public.read_procedure_billing(actor, pet, encounter)#>'{procedures,0}';
  assert state#>>'{estimate,status}' = 'draft';
  src := state#>'{estimate,source}';
  product := (state#>>'{pricing,service,id}')::uuid;
  assert public.current_procedure_estimate(appt, encounter, proc_id, pet, client) is null;
  receipt := public.procedure_estimate_draft(actor, 'recover', op, req, src);
  assert receipt = public.procedure_estimate_draft(actor, 'save', op, req, src);
  assert public.procedure_estimate_draft(actor,'close',op,req,src)#>>'{result,status}' = 'recorded';
  begin
    perform public.procedure_estimate_draft(actor,'recover',op,req,src || jsonb_build_object('line_id',gen_random_uuid()));
    raise exception 'Accepted another estimate source on retry';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.procedure_estimate_draft(actor,'save',gen_random_uuid(),
      req || jsonb_build_object('estimate_id',gen_random_uuid()),src);
    raise exception 'Created a second draft for the same procedure';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.procedure_estimate_draft(actor,'save',gen_random_uuid(),
      req || jsonb_build_object('client_id',gen_random_uuid()),src);
    raise exception 'Accepted another household';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.procedure_estimate_draft(actor,'save',gen_random_uuid(),req,
      src || jsonb_build_object('appointment_version',2));
    raise exception 'Accepted another appointment revision';
  exception when sqlstate 'PT409' then null; end;

  -- A declined or superseded publication is never eligible for authorization.
  pub := pg_temp.publish_procedure_estimate(root,1,'decline');
  assert public.current_procedure_estimate(appt,null,proc_id,pet,client) is null;
  req := req || jsonb_build_object('expected_version',1);
  begin
    perform public.save_native_estimate_draft(gen_random_uuid(), req);
    set constraints require_procedure_estimate_link immediate;
    raise exception 'Generic save discarded the procedure link';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.procedure_estimate_draft(actor,'save',gen_random_uuid(),
      jsonb_set(req,'{fields,lines,0,pricing,unit_price_cents}','"99"'),src);
    raise exception 'Accepted an unreviewed price';
  exception when check_violation then null; end;
  line := req#>'{fields,lines,0}';
  begin
    perform public.procedure_estimate_draft(actor,'save',gen_random_uuid(),
      jsonb_set(req,'{fields,lines}',jsonb_build_array(line,line || jsonb_build_object('id',gen_random_uuid()))),src);
    raise exception 'Accepted duplicate estimate lines';
  exception when check_violation then null; end;
  op := gen_random_uuid();
  assert public.procedure_estimate_draft(actor,'close',op,req,src)#>>'{result,status}' = 'closed_unrecorded';
  begin
    perform public.procedure_estimate_draft(actor,'save',op,req,src);
    raise exception 'Reopened a closed operation';
  exception when check_violation then null; end;
  perform public.procedure_estimate_draft(actor,'save',gen_random_uuid(),req,src);
  assert public.current_procedure_estimate(appt,null,proc_id,pet,client) is null;
  pub := pg_temp.publish_procedure_estimate(root,2,null);
  assert public.current_procedure_estimate(appt,null,proc_id,pet,client)->>'publication_id' = pub::text;
  assert public.current_procedure_estimate(appt,null,proc_id,gen_random_uuid(),client) is null;
  begin
    perform public.add_procedure_invoice_service(actor,item,inv,null,client,pet,src-'line_id',product,1,1,root,2,pub);
    raise exception 'Copied a pending estimate';
  exception when sqlstate 'PT409' then null; end;
  prior := public.read_native_estimate_publication(root,client);
  perform public.withdraw_native_estimate(gen_random_uuid(),jsonb_build_object('target',prior->'target',
    'publication_id',pub,'expected_publication_head',prior->'head','reason','Synthetic withdrawal','attest_review',true));
  assert public.current_procedure_estimate(appt,null,proc_id,pet,client) is null;
  assert public.read_procedure_billing(actor,pet,encounter)#>>'{procedures,0,estimate,status}' = 'withdrawn';
  req := req || jsonb_build_object('expected_version',2);
  perform public.procedure_estimate_draft(actor,'save',gen_random_uuid(),req,src);
  pub := pg_temp.publish_procedure_estimate(root,3,'accept');
  state := public.current_procedure_estimate(appt,null,proc_id,pet,client);
  assert state->>'decision' = 'accept' and state->>'draft_version' = '3' and state->>'publication_id' = pub::text;
  assert not exists(select 1 from public.billing_invoices where client_id = client);
  begin
    perform public.add_procedure_invoice_service(actor,item,inv,null,client,pet,src-'line_id',product,1,2,root,3,pub);
    raise exception 'Copied an unapproved quantity';
  exception when sqlstate 'PT409' then null; end;

  receipt := public.add_procedure_invoice_service(actor,item,inv,null,client,pet,src-'line_id',product,1,1,root,3,pub);
  assert receipt->>'status' = 'draft' and receipt->>'invoice_version' = '2' and receipt->>'amount_cents' = '1234';
  assert receipt = public.add_procedure_invoice_service(actor,item,inv,null,client,pet,src-'line_id',product,1,1,root,3,pub);
  begin
    perform public.add_procedure_invoice_service(actor,item,inv,null,client,pet,src-'line_id',product,1,2,root,3,pub);
    raise exception 'Replayed a different charge';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.add_procedure_invoice_service(actor,gen_random_uuid(),gen_random_uuid(),null,client,pet,
      src-'line_id',product,1,1,root,3,pub);
    raise exception 'Created a second linked charge';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.add_invoice_service(gen_random_uuid(),inv,pet,product,1);
    raise exception 'Created a duplicate manual charge';
  exception when sqlstate 'PT409' then null; end;
  assert not exists (select 1 from public.billing_invoice_items where invoice_id = inv);
  assert public.read_invoice_document(inv,client)->>'total_cents' = '1234';
  assert public.read_invoice_document(inv,client)#>>'{items,0,id}' = item::text;
  state := public.read_procedure_billing_origins(actor,client,array[root],array[inv]);
  assert state#>>'{estimates,0,id}' = root::text and state#>>'{invoices,0,id}' = inv::text;
  begin
    perform public.issue_billing_invoice(inv,2);
    raise exception 'An older editor issued an unreviewed procedure charge';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.issue_reviewed_procedure_invoice(actor,inv,2,array[gen_random_uuid()]);
    raise exception 'Issued a different set of procedure charges';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.retire_procedure_estimate(actor,client,pet,appt,proc_id,root,3,'Synthetic test');
    raise exception 'Retired an accepted estimate';
  exception when sqlstate 'PT409' then null; end;
  assert public.retire_procedure_invoice_draft(actor,client,inv,2,'Synthetic change',item)->>'status' = 'retired';
  assert public.retire_procedure_invoice_draft(actor,client,inv,2,'Synthetic change',item)->>'status' = 'retired';
  assert public.read_invoice_document(inv,client)->>'total_cents' = '0';
  begin
    perform public.issue_billing_invoice(inv,2);
    raise exception 'Issued a retired draft';
  exception when sqlstate 'PT409' then null; end;
  inv := gen_random_uuid();
  item := gen_random_uuid();
  perform public.create_billing_invoice(inv,client);
  begin
    perform public.add_procedure_invoice_service(actor,item,inv,2,client,pet,src-'line_id',product,1,1,root,3,pub);
    raise exception 'Accepted an obsolete invoice version';
  exception when sqlstate 'PT409' then null; end;
  perform public.add_procedure_invoice_service(actor,item,inv,1,client,pet,src-'line_id',product,1,1,root,3,pub);
  perform public.issue_reviewed_procedure_invoice(actor,inv,2,array[item]);
  assert (select count(*) from public.billing_invoice_items where invoice_id = inv) = 1;
  assert public.read_invoice_document(inv,client)->>'total_cents' = '1234';
  assert jsonb_array_length(public.read_invoice_document(inv,client)->'items') = 1;
  state := public.read_procedure_billing(actor,pet,encounter)#>'{procedures,0,invoice}';
  assert state->>'invoice_id' = inv::text and state->>'status' = 'issued' and state->>'outstanding_cents' = '1234';
  perform public.credit_billing_invoice(gen_random_uuid(),inv,234,'Synthetic credit');
  assert public.procedure_invoice_summary(item)->>'outstanding_cents' = '1000';
  assert not exists (select 1 from public.invoice_checkout_attempts where invoice_id = inv);
  assert exists (select 1 from public.audit_logs where table_name='procedure_invoice_links' and record_id=item);
end
$billing$;
set constraints all immediate;
rollback to visit_start;

-- A manually recorded service is clinical evidence, never a second fee.
do $performed$
declare
  actor uuid := pg_temp.proc_id('actor');
  client uuid := pg_temp.proc_id('client');
  pet uuid := pg_temp.proc_id('pet');
  appt uuid := pg_temp.proc_id('appointment');
  encounter uuid := pg_temp.proc_id('encounter');
  proc_id uuid := pg_temp.proc_id('procedure');
  product public.catalog_products;
  review uuid := gen_random_uuid();
  invoice uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  item uuid := gen_random_uuid();
  source jsonb := jsonb_build_object('appointment_id', appt,'appointment_version',1,
    'encounter_id',encounter,'procedure_id',proc_id,'procedure_version',1,'review_id',review);
  event jsonb;
  state jsonb;
begin
  product := public.save_catalog_product(null,null,'Test service','service','','unit',1234,false);
  begin
    perform public.save_procedure_billing_review(actor,review,proc_id,1,null,
      'service',product.id,1,'Synthetic inactive');
    raise exception 'Accepted inactive product';
  exception when sqlstate 'PT409' then null; end;
  product := public.save_catalog_product(product.id,product.version,product.name,'service','','unit',1234,true);
  state := public.save_procedure_billing_review(actor,review,proc_id,1,null,
    'service',product.id,product.version,'Synthetic review');
  assert state = public.save_procedure_billing_review(actor,review,proc_id,1,null,
    'service',product.id,product.version,'Synthetic review');
  product := public.save_catalog_product(product.id,product.version,product.name,'service','','unit',2345,true);
  assert public.read_procedure_billing(actor,pet,encounter)#>>'{procedures,0,pricing,current}' = 'false';
  begin
    perform public.add_procedure_invoice_service(actor,item,invoice,null,client,pet,source,
      product.id,product.version,1,null,null,null);
    raise exception 'Charged against a stale price review';
  exception when sqlstate 'PT409' then null; end;
  review := gen_random_uuid();
  source := source || jsonb_build_object('review_id',review);
  perform public.save_procedure_billing_review(actor,review,proc_id,1,1,'included',null,null,'Synthetic bundle');
  begin
    perform public.add_procedure_invoice_service(actor,item,invoice,null,client,pet,source,
      product.id,product.version,1,null,null,null);
    raise exception 'Charged separately for an included service';
  exception when sqlstate 'PT409' then null; end;
  review := gen_random_uuid();
  source := source || jsonb_build_object('review_id',review);
  perform public.save_procedure_billing_review(actor,review,proc_id,1,2,'case_specific',null,null,'Synthetic case');
  update public.clinical_encounters set visit_at = now() - interval '1 hour',
    subjective='Test', objective='Test', assessment='Test', plan='Test' where id=encounter;
  perform public.create_billing_invoice(invoice,client);
  perform public.create_billing_invoice(other,client);
  event := jsonb_build_object('pet_id',pet,'encounter_id',encounter,'product_id',product.id,
    'clinician_id',actor,'performed_at',to_char(now(),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'notes','Synthetic performed service','invoice_id',invoice);
  perform public.record_patient_service(gen_random_uuid(),event);
  assert not exists(select 1 from public.billing_invoice_items where invoice_id=invoice);
  begin
    perform public.add_procedure_invoice_service(actor,item,other,1,client,pet,source,product.id,
      product.version,1,null,null,null);
    raise exception 'Posted a performed service to a conflicting draft';
  exception when sqlstate 'PT409' then null; end;
  perform public.publish_procedure_authorization_terms(actor,proc_id,1,0,'Synthetic consent',null,null,'Synthetic review',true);
  update public.appointments set status='COMPLETED' where id=appt;
  assert public.read_procedure_billing(actor,pet,encounter)->>'actionable' = 'true';
  perform public.sign_clinical_encounter(encounter,2);
  assert public.read_encounter_appointment_plan(actor,pet,encounter)->>'actionable' = 'false';
  assert public.read_procedure_billing(actor,pet,encounter)->>'actionable' = 'true';
  state := public.add_procedure_invoice_service(actor,item,invoice,1,client,pet,source,product.id,
    product.version,1,null,null,null);
  assert state->>'amount_cents' = '2345';
  begin
    perform public.record_patient_service(gen_random_uuid(),event || jsonb_build_object('invoice_id',other));
    raise exception 'Referenced another invoice after linking a procedure charge';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.issue_reviewed_procedure_invoice(actor,invoice,2,array[item]);
    raise exception 'Issued without configured consent';
  exception when sqlstate 'PT409' then null; end;
  assert not exists (select 1 from public.billing_invoice_items where invoice_id=invoice);
  -- A separate existing service remains collectible when consent blocks a
  -- staged proposal. Its retirement never closes the native draft.
  product := public.save_catalog_product(null,null,'Synthetic other service','service','','unit',345,true);
  perform public.add_invoice_service(gen_random_uuid(),invoice,pet,product.id,1);
  assert public.read_invoice_document(invoice,client)->>'total_cents' = '2690';
  assert public.retire_procedure_invoice_draft(actor,client,invoice,3,'Visit terms changed',item)->>'status' = 'retired';
  assert public.read_invoice_document(invoice,client)->>'total_cents' = '345';
  assert (public.issue_billing_invoice(invoice,4)).total_cents = 345;
  assert public.procedure_invoice_summary(item)->>'status' = 'retired';
  assert (select status='signed' and version=3 from public.clinical_encounters where id=encounter);

  -- This payment request covers only the remaining ordinary service.
  -- The removed proposal must not acquire its balance or text status.
  declare
    collection uuid := gen_random_uuid();
    delivery uuid := gen_random_uuid();
    conversation uuid := gen_random_uuid();
    claims text := current_setting('request.jwt.claims');
    trusted text := '{"role":"service_role"}';
    phone text := '+13035550100';
    sender jsonb;
  begin
    state := public.read_invoice_payment_state(invoice,client);
    perform set_config('request.jwt.claims',trusted,true);
    perform public.configure_payment_provider('acct_ProcedureTest',false,'https://test.example');
    perform set_config('request.jwt.claims',claims,true);
    perform public.prepare_payment_collection(collection,invoice,client,state->>'source_hash',345,now()+interval '5 days');
    perform set_config('request.jwt.claims',trusted,true);
    state := public.capture_payment_collection(collection,actor,'https://test.example','test_v1',repeat('a',64),repeat('b',64));
    perform set_config('request.jwt.claims',claims,true);
    perform public.attest_payment_collection(collection,state#>>'{capture,context_hash}',true);
    insert into public.conversations(id,client_id) values(conversation,client);
    perform public.record_sms_consent(actor,client,phone,true,'WRITTEN','Synthetic consent',null);
    perform public.prepare_payment_delivery(delivery,collection,conversation,'SMS',phone,'','Review {{payment_link}}');
    perform set_config('request.jwt.claims',trusted,true);
    sender := case when public.communication_sms_provider()='cloudtalk'
      then jsonb_build_object('from','+13035550101','provider','cloudtalk')
      else jsonb_build_object('from','+13035550101','account_sid','AC'||repeat('T',32)) end;
    perform public.capture_payment_delivery(delivery,actor,sender,repeat('c',64),repeat('d',64));
    perform set_config('request.jwt.claims',claims,true);
    assert (public.enqueue_payment_delivery(delivery,repeat('c',64),repeat('d',64),true)).state='pending';
    state := public.read_procedure_visit(actor,appt,pet,client,encounter)#>'{procedures,0}';
    assert state->>'invoice'='retired' and state->>'payment_text' is null and state->>'outstanding_cents' is null;
  end;
end
$performed$;
set constraints all immediate;
rollback to visit_start;

-- An unpublished or explicitly withdrawn proposal can be retired when the
-- clinic changes fee coverage. It never becomes publishable again.
do $proposal$
declare
  actor uuid := pg_temp.proc_id('actor');
  client uuid := pg_temp.proc_id('client');
  pet uuid := pg_temp.proc_id('pet');
  appt uuid := pg_temp.proc_id('appointment');
  encounter uuid := pg_temp.proc_id('encounter');
  proc_id uuid := pg_temp.proc_id('procedure');
  root uuid := pg_temp.linked_estimate();
  publication uuid;
  prior jsonb;
  original jsonb;
  src jsonb;
  next_root uuid := gen_random_uuid();
begin
  select request into original from public.native_estimate_draft_operations where estimate_id = root;
  src := public.read_procedure_billing(actor,pet,encounter)#>'{procedures,0,estimate,source}';
  assert public.has_current_procedure_estimate(appt,proc_id);
  assert public.retire_procedure_estimate(actor,client,pet,appt,proc_id,root,1,'Incorrect fee') = root;
  assert public.retire_procedure_estimate(actor,client,pet,appt,proc_id,root,1,'Incorrect fee') = root;
  assert not public.has_current_procedure_estimate(appt,proc_id);
  begin
    perform pg_temp.publish_procedure_estimate(root,1,null);
    raise exception 'Revived a retired proposal';
  exception when sqlstate 'PT409' then null; end;
  perform public.procedure_estimate_draft(actor,'save',gen_random_uuid(),
    original || jsonb_build_object('estimate_id',next_root),src);
  assert public.has_current_procedure_estimate(appt,proc_id);
  publication := pg_temp.publish_procedure_estimate(next_root,1,null);
  begin
    perform public.retire_procedure_estimate(actor,client,pet,appt,proc_id,next_root,1,'Fee change');
    raise exception 'Retired a live publication';
  exception when sqlstate 'PT409' then null; end;
  prior := public.read_native_estimate_publication(next_root,client);
  perform public.withdraw_native_estimate(gen_random_uuid(),jsonb_build_object('target',prior->'target',
    'publication_id',publication,'expected_publication_head',prior->'head','reason','Synthetic withdrawal','attest_review',true));
  perform public.save_procedure_billing_review(actor,gen_random_uuid(),proc_id,1,1,'included',null,null,'Fee now included');
  assert public.retire_procedure_estimate(actor,client,pet,appt,proc_id,next_root,1,'Fee now included') = next_root;
  assert not public.has_current_procedure_estimate(appt,proc_id);
  assert public.procedure_estimate_state(appt,encounter,proc_id,pet,client) is null;
  assert public.read_procedure_billing_origins(actor,client,array[next_root],'{}')#>>'{estimates,0,retired}' = 'true';
end $proposal$;
set constraints all immediate;
rollback to before_billing_fixture;
set local lrv_procedure_test.procedures='["Urgent-Care Injection","DAPPL Combo"]';
\ir fixture.sql

-- Model a pre-existing treatment charge in the rollback fixture. The owner
-- connection with a temporary schema is not the inventory writer's PostgREST
-- session. Linking never invokes that writer or performs a stock movement.
do $treatment$
declare
  actor uuid := pg_temp.proc_id('actor');
  client uuid := pg_temp.proc_id('client');
  pet uuid := pg_temp.proc_id('pet');
  appt uuid := pg_temp.proc_id('appointment');
  encounter uuid := pg_temp.proc_id('encounter');
  proc_id uuid := pg_temp.proc_id('procedure');
  product public.catalog_products;
  review uuid := gen_random_uuid();
  invoice uuid := gen_random_uuid();
  lot uuid := gen_random_uuid();
  treatment uuid := gen_random_uuid();
  source jsonb := jsonb_build_object('appointment_id',appt,'appointment_version',1,
    'encounter_id',encounter,'procedure_id',proc_id,'procedure_version',1,'review_id',review);
  state jsonb;
begin
  perform public.save_procedure_billing_review(actor,review,proc_id,1,null,'treatment',null,null,'Synthetic treatment billing');
  product := public.save_catalog_product(null,null,'Synthetic product','medication','Synthetic','unit',875,true);
  insert into public.inventory_lots(id,product_id,lot_number,expires_on,location,created_by)
    values(lot,product.id,'Test lot',current_date+180,'Test site',actor);
  perform public.create_billing_invoice(invoice,client);
  insert into public.patient_treatments(id,pet_id,product_id,lot_id,invoice_id,kind,historical,
    product_name,manufacturer,lot_number,expires_on,quantity,dose,route,site,veterinarian,veterinarian_license,
    administered_at,source,request,created_by)
    values(treatment,pet,product.id,lot,invoice,product.kind,false,product.name,product.manufacturer,
      'Test lot',current_date+180,1,'Synthetic','Synthetic','','Synthetic','',now(),'Test','{}',actor);
  insert into public.billing_invoice_items(id,invoice_id,pet_id,product_id,description,quantity,unit_price_cents,created_by)
    values(treatment,invoice,pet,product.id,product.name,1,product.unit_price_cents,actor);
  update public.billing_invoices set version=version+1 where id=invoice;
  begin
    perform public.link_procedure_treatment_charge(actor,client,pet,source,treatment,1,invoice,2);
    raise exception 'Linked treatment from another appointment';
  exception when sqlstate 'PT409' then null; end;
  perform public.set_treatment_appointment(actor,gen_random_uuid(),pet,treatment,appt,1,0,'Synthetic visit link');
  state := public.read_procedure_billing(actor,pet,encounter);
  assert state#>>'{treatments,0,id}' = treatment::text;
  assert state#>'{treatments,0,procedure_ids}' = jsonb_build_array(proc_id);
  assert not has_function_privilege('authenticated','public.procedure_treatment_billing_eligible(uuid,uuid,uuid)','execute');
  begin
    review := gen_random_uuid();
    perform public.save_procedure_billing_review(actor,review,pg_temp.proc_id('secondary_procedure'),1,null,
      'treatment',null,null,'Synthetic vaccine charge');
    perform public.link_procedure_treatment_charge(actor,client,pet,
      source || jsonb_build_object('procedure_id',pg_temp.proc_id('secondary_procedure'),'review_id',review),
      treatment,1,invoice,2);
    raise exception 'Linked a medication to a vaccine!';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.publish_procedure_authorization_terms(actor,proc_id,1,0,'Synthetic consent',null,null,'Test approval',true);
    begin
      perform public.issue_billing_invoice(invoice,2);
      raise exception 'Issued a treatment before linking it to the required clinical review';
    exception when sqlstate 'PT409' then null; end;
    perform public.link_procedure_treatment_charge(actor,client,pet,source,treatment,1,invoice,2);
    begin
      perform public.retire_procedure_invoice_draft(actor,client,invoice,3,'Missing required consent',treatment);
      raise exception 'Removed treatment binding despite unresolved required approval';
    exception when sqlstate 'PT409' then null; end;
    begin
      perform public.issue_reviewed_procedure_invoice(actor,invoice,3,array[treatment]);
      raise exception 'Issued linked treatment without required consent';
    exception when sqlstate 'PT409' then null; end;
    raise exception 'End isolated authorization test' using errcode='PT418';
  exception when sqlstate 'PT418' then null; end;
  state := public.link_procedure_treatment_charge(actor,client,pet,source,treatment,1,invoice,2);
  assert state->>'amount_cents' = '875' and state->>'treatment_id' = treatment::text;
  assert state = public.link_procedure_treatment_charge(actor,client,pet,source,treatment,1,invoice,2);
  assert (select count(*) from public.billing_invoice_items where invoice_id=invoice) = 1;
  assert not exists (select 1 from public.inventory_movements where lot_id=lot);
  begin
    perform public.retire_procedure_invoice_draft(actor,client,invoice,2,'Synthetic',treatment);
    raise exception 'Retired a stale treatment association';
  exception when sqlstate 'PT409' then null; end;
  assert exists(select 1 from public.current_procedure_treatment_links() where treatment_id=treatment);
  perform public.retire_procedure_invoice_draft(actor,client,invoice,3,'Correct link',treatment);
  assert not exists(select 1 from public.current_procedure_treatment_links() where treatment_id=treatment);
  assert public.read_invoice_document(invoice,client)->>'total_cents' = '875';
  begin
    perform public.issue_billing_invoice(invoice,4);
    raise exception 'Issued a previously associated treatment without reviewing it';
  exception when sqlstate 'PT409' then null; end;
  state := public.link_procedure_treatment_charge(actor,client,pet,source,treatment,1,invoice,4);
  assert state->>'invoice_version' = '5';
  assert public.link_procedure_treatment_charge(actor,client,pet,source,treatment,1,invoice,2)->>'status' = 'retired';
  assert exists(select 1 from public.current_procedure_treatment_links() where treatment_id=treatment);
  perform public.issue_reviewed_procedure_invoice(actor,invoice,5,array[treatment]);
  assert (select count(*) from public.billing_invoice_items where invoice_id=invoice) = 1;
  assert public.procedure_invoice_summary(treatment)->>'status' = 'issued';
end
$treatment$;
set constraints all immediate;
rollback;
