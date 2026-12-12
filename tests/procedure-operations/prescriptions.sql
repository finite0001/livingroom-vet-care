-- Isolated local rehearsal only. Synthetic identities, no transport, rolled back.
begin;
\ir fixture.sql

create function pg_temp.external_rx_effects() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'visits',(select jsonb_agg(to_jsonb(a) order by a.id) from public.appointments a),
    'lots',(select count(*) from public.inventory_lots),
    'stock',(select count(*) from public.inventory_movements),
    'fill_slots',(select count(*) from public.native_fill_slots),
    'allocations',(select count(*) from public.native_dispense_allocations),
    'dispenses',(select count(*) from public.native_dispenses),
    'fulfillment',(select count(*) from public.native_fulfillment_events),
    'treatments',(select count(*) from public.patient_treatments),
    'charges',(select count(*) from public.billing_invoice_items),
    'messages',(select count(*) from public.communication_outbox)
  )
$$;

do $prescription$
declare
  actor uuid:=pg_temp.proc_id('actor');
  client uuid:=pg_temp.proc_id('client');
  pet uuid:=pg_temp.proc_id('pet');
  appointment uuid:=pg_temp.proc_id('appointment');
  encounter uuid:=pg_temp.proc_id('encounter');
  draft uuid:=gen_random_uuid();
  signed uuid:=gen_random_uuid();
  released uuid:=gen_random_uuid();
  email text:=(select primary_email from public.clients where id=client);
  review jsonb;
  selection jsonb;
  request jsonb;
  receipt jsonb;
  visit jsonb;
  baseline jsonb:=pg_temp.external_rx_effects();
begin
  update public.clients set mailing_address='Synthetic mailing address',housecall_address='Synthetic location' where id=client;
  -- Configure only this synthetic reviewer for the disposable transaction.
  perform public.configure_native_prescriber(gen_random_uuid(),jsonb_build_object(
    'user_id',actor,'expected_version',null,'attest_review',true,'fields',jsonb_build_object(
      'active',true,'license_number','SYNTHETIC-ONLY','license_state','CO','license_expires_on',current_date+365,
      'practice_name','Synthetic practice','practice_address','Synthetic location','practice_phone',null,
      'clinical_review_note','Synthetic fixture configuration only.')));
  visit:=public.read_procedure_visit(actor,appointment,pet,client,encounter);
  assert visit->'prescriptions'='[]'::jsonb;
  request:=jsonb_build_object('draft_id',draft,'pet_id',pet,'client_id',client,'expected_version',null,
    'fields',jsonb_build_object('encounter_id',encounter,'product_id',null,'fulfillment_mode','external_pharmacy',
      'medication',jsonb_build_object('name','Synthetic medication','strength','Synthetic strength',
        'form','Synthetic form','directions','Synthetic fixture only','route','Synthetic route'),
      'quantity_per_fill','1','unit','synthetic units','refills_authorized',0,
      'starts_on',current_date,'expires_on',current_date+30));
  receipt:=public.save_native_prescription_draft(gen_random_uuid(),request);
  assert receipt#>>'{result,id}'=draft::text;
  -- An unrelated external draft on the same patient must stay out of this visit.
  perform public.save_native_prescription_draft(gen_random_uuid(),jsonb_set(
    jsonb_set(request,'{draft_id}',to_jsonb(gen_random_uuid())),'{fields,encounter_id}','null'));
  assert jsonb_array_length(public.read_procedure_visit(actor,appointment,pet,client,null)->'prescriptions')=1;
  visit:=public.read_procedure_visit(actor,appointment,pet,client,encounter);
  assert visit#>>'{prescriptions,0,id}'=draft::text and visit#>>'{prescriptions,0,status}'='draft';
  assert visit#>>'{prescriptions,0,medication}'='Synthetic medication';
  assert visit#>>'{prescriptions,0,authorization_id}' is null and visit#>>'{prescriptions,0,release}' is null;
  assert pg_temp.external_rx_effects()=baseline;

  review:=public.preview_native_prescription_sign(draft,1);
  request:=jsonb_build_object('draft_id',draft,'pet_id',pet,'expected_version',1,
    'expected_context_hash',review->'context_hash','signature_name',review#>'{context,prescriber,name}',
    'attest_review',true);
  receipt:=public.sign_native_prescription(signed,request);
  assert receipt#>>'{result,id}'=signed::text;
  assert public.sign_native_prescription(signed,request)=receipt;
  visit:=public.read_procedure_visit(actor,appointment,pet,client,encounter);
  assert visit#>>'{prescriptions,0,authorization_id}'=signed::text and visit#>>'{prescriptions,0,status}'='signed';
  assert visit#>>'{prescriptions,0,release}' is null;
  assert pg_temp.external_rx_effects()=baseline;

  -- Explicit release review is independent of signing and of actual delivery.
  insert into public.record_release_policy(id,enabled,accepted_by,accepted_at,acceptance_reference,accepted_schema_version)
    values(true,true,'Synthetic local reviewer',now(),'Disposable local release rehearsal',13);
  selection:=jsonb_build_object('native_prescription_ids',jsonb_build_array(signed),'native_dispense_ids','[]'::jsonb);
  review:=public.preview_record_release_v13(pet,client,'EMAIL',email,selection);
  assert jsonb_array_length(review#>'{snapshot,native_prescriptions}')=1;
  assert review#>'{snapshot,native_dispenses}'='[]'::jsonb;
  receipt:=to_jsonb(public.confirm_record_release(released,pet,client,'EMAIL',email,selection,
    review->'snapshot',review->>'source_hash',true));
  assert receipt->>'id'=released::text;
  assert public.read_record_release(released)->>'eligible'='true';
  assert exists(select from public.record_release_sources where release_id=released and source_kind='native_prescription' and source_id=signed);
  visit:=public.read_procedure_visit(actor,appointment,pet,client,encounter);
  assert visit#>>'{prescriptions,0,release,id}'=released::text;
  assert visit#>>'{prescriptions,0,release,state}'='released';
  assert visit#>>'{prescriptions,0,release,delivery}' is null;
  assert pg_temp.external_rx_effects()=baseline;

  review:=public.preview_native_prescription_cancel(signed,pet);
  receipt:=public.cancel_native_prescription(gen_random_uuid(),jsonb_build_object(
    'authorization_id',signed,'pet_id',pet,'expected_event_id',review#>'{context,head,id}',
    'expected_context_hash',review->'context_hash','reason','Synthetic cancellation','attest_review',true));
  assert receipt#>>'{result,authorization_id}'=signed::text;
  visit:=public.read_procedure_visit(actor,appointment,pet,client,encounter);
  assert jsonb_array_length(visit->'prescriptions')=1;
  assert visit#>>'{prescriptions,0,status}'='cancelled';
  assert visit#>>'{prescriptions,0,release,state}'='source_changed';
  assert public.read_record_release(released)->>'eligible'='false';
  assert pg_temp.external_rx_effects()=baseline;
  set constraints all immediate;
end $prescription$;

rollback;
