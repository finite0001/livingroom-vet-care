-- One real visit, from booking to a completed signed chart. No provider access.
begin;
\ir fixture.sql
\ir estimate-fixture.sql

do $test$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  pet uuid:=pg_temp.proc_id('pet');
  visit uuid:=pg_temp.proc_id('appointment');
  encounter uuid:=pg_temp.proc_id('encounter');
  proc uuid:=pg_temp.proc_id('procedure');
  form uuid:=gen_random_uuid();
  proposal uuid;
  skipped uuid:=gen_random_uuid();
  deferred uuid:=gen_random_uuid();
  care uuid:=gen_random_uuid();
  service uuid:=gen_random_uuid();
  view_record jsonb;
  scope jsonb;
  product public.catalog_products;
  claims text:=current_setting('request.jwt.claims');
  owner text:='Synthetic Owner';
  write_rpc text:='public.record_procedure_visit_outcome(uuid,uuid,uuid,integer,uuid,integer,uuid,uuid,uuid,integer,uuid,text,text,text,uuid,uuid,boolean)';
begin
  assert not has_function_privilege('anon',write_rpc,'execute');
  assert not has_function_privilege('service_role',write_rpc,'execute');
  assert has_function_privilege('authenticated',write_rpc,'execute');
  assert not has_table_privilege('authenticated','public.procedure_visit_outcomes','INSERT,SELECT');
  assert not has_function_privilege('authenticated','public.procedure_visit_evidence(uuid,uuid,uuid,uuid)','execute');
  view_record:=public.read_procedure_visit(actor,visit,pet,client,null);
  assert view_record->'can_record'='false' and view_record->>'encounter_id'=encounter::text;
  assert view_record#>>'{procedures,0,consent}'='unconfigured' and view_record#>'{procedures,0,history}'='[]';
  assert view_record->'prescriptions'='[]' and view_record->'reminders'='[]';
  assert public.read_procedure_visit(actor,visit,pet,client,encounter)->'can_record'='true';
  begin
    perform public.read_procedure_visit(actor,visit,pet,gen_random_uuid(),encounter);
    raise exception 'Wrong household read the visit';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.read_procedure_visit(actor,visit,pet,client,gen_random_uuid());
    raise exception 'Unrelated encounter opened the visit';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.read_procedure_visit(gen_random_uuid(),visit,pet,client,encounter);
    raise exception 'Wrong actor read the visit';
  exception when insufficient_privilege then null; end;
  perform public.publish_procedure_authorization_terms(actor,proc,1,0,'Consent under review','Test waiver',
    'Liability for review','Synthetic local approval',true);
  assert public.read_procedure_visit(actor,visit,pet,client,encounter)#>>'{procedures,0,consent}'='needed';
  begin
    perform public.record_procedure_visit_outcome(actor,care,visit,1,encounter,1,client,pet,proc,1,
      null,'performed','Test chart','chart',null,null,true);
    raise exception 'Care was confirmed before clinical authorization';
  exception when sqlstate 'PT409' then null; end;
  assert public.record_procedure_visit_outcome(actor,skipped,visit,1,encounter,1,client,pet,proc,1,
    null,'skipped','Historical review','chart',null,null,true)=skipped;
  assert public.record_procedure_visit_outcome(actor,skipped,visit,1,encounter,1,client,pet,proc,1,
    null,'skipped','Historical review','chart',null,null,true)=skipped;
  begin
    perform public.record_procedure_visit_outcome(actor,skipped,visit,1,encounter,1,client,pet,proc,1,
      null,'deferred','Other record','chart',null,null,true);
    raise exception 'An id was reused for a different outcome';
  exception when unique_violation then null; end;
  begin
    perform public.record_procedure_visit_outcome(actor,deferred,visit,1,encounter,1,client,pet,proc,1,
      null,'deferred','Stale tab','chart',null,null,true);
    raise exception 'Out-of-date chart review was accepted';
  exception when sqlstate 'PT409' then null; end;
  assert public.record_procedure_visit_outcome(actor,deferred,visit,1,encounter,1,client,pet,proc,1,
    skipped,'deferred','Review with owner','chart',null,null,true)=deferred;
  assert (select count(*) from public.procedure_visit_outcomes)=2;
  begin
    delete from public.procedure_visit_outcomes where id=deferred;
    raise exception 'Outcome history changed';
  exception when check_violation then null; end;
  scope:=public.procedure_authorization_scope(visit,proc);
  perform public.issue_procedure_authorization(actor,form,visit,pet,client,proc,scope->>'scope_hash',
    owner,'owner','Synthetic confirmation',true,true,72,'https://test.example','test_v1');
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  assert public.respond_procedure_authorization(form,'decide',true,owner,'owner',scope->>'scope_hash',owner,true,
    '{"consent":true,"waiver":true,"liability":true}')->>'status'='approved';
  perform set_config('request.jwt.claims',claims,true);
  begin
    -- Retiring a proposal restores the ability to issue a new form without
    -- restoring a prior signature whose scope predated the proposal.
    proposal:=pg_temp.linked_estimate();
    assert not public.procedure_authorization_ready(visit,proc);
    assert public.retire_procedure_estimate(actor,client,pet,visit,proc,proposal,1,'Test new scope')=proposal;
    assert not public.procedure_authorization_ready(visit,proc);
    assert public.procedure_authorization_scope(visit,proc)->'scope'=scope->'scope';
    assert public.procedure_authorization_scope(visit,proc)->>'scope_hash'<>scope->>'scope_hash';
    assert public.read_procedure_authorizations(actor,visit,pet)#>>'{history,0,status}'='changed';
    raise sqlstate 'PT901';
  exception when sqlstate 'PT901' then null; end;
  update public.clinical_encounters set visit_at=now()-interval '1 hour',
    subjective='Test',objective='Test',assessment='Test',plan='Test' where id=encounter;
  begin
    perform public.record_procedure_visit_outcome(actor,care,visit,1,encounter,1,client,pet,proc,1,
      deferred,'performed','Old encounter','chart',null,form,true);
    raise exception 'Old encounter version was accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.record_procedure_visit_outcome(actor,care,visit,1,encounter,2,client,pet,proc,1,
      deferred,'performed','Wrong event','service',service,form,true);
    raise exception 'Unrelated clinical evidence was accepted';
  exception when sqlstate 'PT409' then null; end;
  product:=public.save_catalog_product(null,null,'Synthetic Service','service','','visit',1200,true);
  perform public.record_patient_service(service,jsonb_build_object(
    'pet_id',pet,'encounter_id',encounter,'product_id',product.id,'clinician_id',actor,
    'performed_at',to_char(now(),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),'notes','Recorded chart-only event','invoice_id',null));
  begin
    perform public.record_procedure_visit_outcome(actor,care,visit,1,encounter,2,client,pet,proc,1,
      deferred,'performed','Missing decision','service',service,null,true);
    raise exception 'Approval was not bound to its signed request';
  exception when sqlstate 'PT409' then null; end;
  assert public.record_procedure_visit_outcome(actor,care,visit,1,encounter,2,client,pet,proc,1,
    deferred,'performed','Reconciled visit','service',service,form,true)=care;
  view_record:=public.read_procedure_visit(actor,visit,pet,client,encounter);
  assert view_record#>>'{procedures,0,history,0,outcome}'='performed';
  assert view_record#>>'{procedures,0,history,0,source_id}'=service::text;
  assert view_record#>>'{procedures,0,history,0,authorization_id}'=form::text;
  assert view_record#>>'{procedures,0,consent}'='approved';
  assert jsonb_array_length(view_record#>'{procedures,0,history}')=3;
  assert (select count(*) from jsonb_array_elements(view_record#>'{procedures,0,history}') h where h->>'current'='true')=1;
  update public.appointments set status='COMPLETED' where id=visit;
  perform public.sign_clinical_encounter(encounter,2);
  view_record:=public.read_procedure_visit(actor,visit,pet,client,encounter);
  assert view_record->>'status'='COMPLETED' and view_record->'can_record'='false';
  assert view_record#>>'{procedures,0,consent}'='approved';
  assert view_record#>>'{followup,kind}'='pending';
  begin
    perform public.record_procedure_visit_outcome(actor,gen_random_uuid(),visit,(view_record->>'appointment_version')::integer,
      encounter,3,client,pet,proc,1,care,'skipped','Should not save','chart',null,null,true);
    raise exception 'Signed encounter changed';
  exception when sqlstate 'PT409' then null; end;
  assert not exists(select 1 from public.billing_invoices where client_id=client);
  assert not exists(select 1 from public.communication_outbox where client_id=client);
  assert not exists(select 1 from public.patient_treatments where pet_id=pet);
  assert not exists(select 1 from public.native_prescription_drafts where pet_id=pet);
  assert not exists(select 1 from public.patient_lab_orders where pet_id=pet);
  assert not exists(select 1 from public.appointments where pet_id=pet and id<>visit);
end $test$;
set constraints all immediate;
rollback;
