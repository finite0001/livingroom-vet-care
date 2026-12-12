-- Rehearse both directions of matching one administration on a two-vaccine visit.
begin;
set local statement_timeout='8s';
set local lock_timeout='5s';
set local lrv_procedure_test.reminders='[24]';
set local lrv_procedure_test.procedures='["DAPPL Combo","Rabies Vaccine (Canine)"]';
\ir fixture.sql

do $test$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  pet uuid:=pg_temp.proc_id('pet');
  appt uuid:=pg_temp.proc_id('appointment');
  encounter uuid:=pg_temp.proc_id('encounter');
  first_item uuid:=pg_temp.proc_id('procedure');
  second_item uuid:=pg_temp.proc_id('secondary_procedure');
  first_review uuid:=gen_random_uuid();
  second_review uuid:=gen_random_uuid();
  first_care uuid:=gen_random_uuid();
  invoice uuid:=gen_random_uuid();
  lot uuid:=gen_random_uuid();
  treatment uuid:=gen_random_uuid();
  product public.catalog_products;
  source jsonb:=jsonb_build_object('appointment_id',appt,'appointment_version',1,
    'encounter_id',encounter,'procedure_id',first_item,'procedure_version',1,'review_id',first_review);
  alternative jsonb:=source||jsonb_build_object('procedure_id',second_item,'review_id',second_review);
  template uuid:=gen_random_uuid();
  day date:=(now() at time zone 'America/Denver')::date;
  summary jsonb;
begin
  assert not has_function_privilege('authenticated','public.procedure_treatment_billing_eligible(uuid,uuid,uuid)','execute');
  assert not has_function_privilege('anon','public.procedure_treatment_category_eligible(uuid,uuid,uuid)','execute');
  perform public.save_procedure_billing_review(actor,first_review,first_item,1,null,'treatment',null,null,'Synthetic appointment');
  perform public.save_procedure_billing_review(actor,second_review,second_item,1,null,'treatment',null,null,'Synthetic appointment');
  product:=public.save_catalog_product(null,null,'Synthetic combo','vaccine','Synthetic','unit',875,true);
  -- The protected inventory writer runs under real Auth in the clinical profile.
  -- Supply an already recorded administration and its charge for this isolated
  -- matching test. This scenario may neither dispense nor decrement inventory.
  insert into public.inventory_lots(id,product_id,lot_number,expires_on,location,created_by)
    values(lot,product.id,'Synthetic lot',day+180,'Test site',actor);
  perform public.create_billing_invoice(invoice,client);
  insert into public.patient_treatments(id,pet_id,product_id,lot_id,invoice_id,kind,historical,
    product_name,manufacturer,lot_number,expires_on,quantity,dose,route,site,veterinarian,veterinarian_license,
    administered_at,source,request,created_by)
    values(treatment,pet,product.id,lot,invoice,product.kind,false,product.name,product.manufacturer,
      'Synthetic lot',day+180,1,'Synthetic','Synthetic','Test','Synthetic source','TEST',now(),'Test','{}',actor);
  insert into public.billing_invoice_items(id,invoice_id,pet_id,product_id,description,quantity,unit_price_cents,created_by)
    values(treatment,invoice,pet,product.id,product.name,1,product.unit_price_cents,actor);
  update public.billing_invoices set version=version+1 where id=invoice;
  perform public.set_treatment_appointment(actor,gen_random_uuid(),pet,treatment,appt,1,0,'Synthetic visit link');
  perform public.save_vaccine_due_template(template,null,'synthetic-group','Synthetic group',array[product.id],30,true,'Test only');
  perform public.save_patient_vaccine_due_plan(gen_random_uuid(),pet,null,template,1,product.id,treatment,day,
    'Synthetic administration',30,day+30,'current',true,'','Synthetic review');
  summary:=public.read_procedure_visit(actor,appt,pet,client,encounter);
  assert summary#>>'{vaccines,0,product}'=product.name and summary#>>'{vaccines,0,due}'=(day+30)::text;
  assert summary#>'{vaccines,0,reminders}'='true';
  assert public.procedure_visit_evidence(appt,encounter,pet,first_item)@>jsonb_build_array(jsonb_build_object('id',treatment));
  assert public.procedure_visit_evidence(appt,encounter,pet,second_item)@>jsonb_build_array(jsonb_build_object('id',treatment));
  begin
    assert public.record_procedure_visit_outcome(actor,first_care,appt,1,encounter,1,client,pet,first_item,1,
      null,'performed','Review first vaccine','treatment',treatment,null,true)=first_care;
    assert public.procedure_visit_evidence(appt,encounter,pet,second_item)='[]';
    assert not public.procedure_treatment_billing_eligible(appt,second_item,treatment);
    assert public.read_procedure_billing(actor,pet,encounter)#>'{treatments,0,procedure_ids}'=jsonb_build_array(first_item);
    begin
      perform public.link_procedure_treatment_charge(actor,client,pet,alternative,treatment,1,invoice,2);
      raise exception 'Billed a treatment already confirmed against another procedure';
    exception when sqlstate 'PT409' then null; end;
    assert public.link_procedure_treatment_charge(actor,client,pet,source,treatment,1,invoice,2)->>'treatment_id'=treatment::text;
    raise exception using errcode='PT299', message='Roll back the first ordering';
  exception when sqlstate 'PT299' then null; end;
  assert not exists(select 1 from public.procedure_visit_outcomes where source_id=treatment);
  assert public.link_procedure_treatment_charge(actor,client,pet,source,treatment,1,invoice,2)->>'treatment_id'=treatment::text;
  assert public.procedure_visit_evidence(appt,encounter,pet,second_item)='[]';
  begin
    perform public.record_procedure_visit_outcome(actor,gen_random_uuid(),appt,1,encounter,1,client,pet,second_item,1,
      null,'performed','Review second vaccine','treatment',treatment,null,true);
    raise exception 'Confirmed another procedure with the billed treatment';
  exception when sqlstate 'PT409' then null; end;
  assert public.record_procedure_visit_outcome(actor,first_care,appt,1,encounter,1,client,pet,first_item,1,
    null,'performed','Review first vaccine','treatment',treatment,null,true)=first_care;
  assert (public.issue_reviewed_procedure_invoice(actor,invoice,3,array[treatment])).status='issued';
  assert public.procedure_visit_evidence(appt,encounter,pet,second_item)='[]';
  assert (select count(*) from public.billing_invoice_items where invoice_id=invoice)=1;
  assert not exists(select 1 from public.inventory_movements where lot_id=lot);
  assert not exists(select 1 from public.communication_outbox where client_id=client);
end $test$;
set constraints all immediate;
rollback;
