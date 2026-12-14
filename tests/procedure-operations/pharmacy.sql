-- Synthetic pharmacy orders, handoffs and prescription report. No provider or delivery calls.
begin;
set local statement_timeout='8s';
set local lock_timeout='5s';
\ir fixture.sql

insert into proc_fixture(label) select unnest(array['staff','staff_session','other_dvm','other_dvm_session','tech','tech_session']);
insert into auth.users(id,email,raw_user_meta_data)
  select id,label||'-'||id||'@example.test','{}' from proc_fixture where label in ('staff','other_dvm','tech');
insert into auth.sessions(id,user_id,created_at,updated_at)
  select pg_temp.proc_id(label||'_session'),id,now(),now() from proc_fixture where label in ('staff','other_dvm','tech');
update public.profiles set is_active=true,full_name=case id
  when pg_temp.proc_id('other_dvm') then 'Synthetic dispenser'
  when pg_temp.proc_id('tech') then 'Synthetic technician' else 'Synthetic colleague' end
  where id in (pg_temp.proc_id('staff'),pg_temp.proc_id('other_dvm'),pg_temp.proc_id('tech'));
insert into public.user_roles(user_id,role) values
  (pg_temp.proc_id('staff'),'STAFF'),(pg_temp.proc_id('other_dvm'),'DVM'),(pg_temp.proc_id('tech'),'TECH');
update public.clients set mailing_address='Synthetic address' where id=pg_temp.proc_id('client');

create temp view pharmacy_effects as select
  (select count(*) from public.inventory_lots) lots, (select count(*) from public.inventory_movements) movements,
  (select count(*) from public.native_fill_slots) fills, (select count(*) from public.native_dispense_allocations) allocations,
  (select count(*) from public.native_dispenses) dispenses, (select count(*) from public.native_fulfillment_events) fulfillment,
  (select count(*) from public.billing_invoices) invoices, (select count(*) from public.billing_invoice_items) charges,
  (select count(*) from public.record_releases) releases, (select count(*) from public.communication_outbox) messages,
  (select count(*) from public.outbound_deliveries) deliveries;
create temp table pharmacy_before as table pharmacy_effects;

create function pg_temp.rx_user(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',pg_temp.proc_id(who),
    'session_id',pg_temp.proc_id(case when who='actor' then 'session' else who||'_session' end))::text,true);
end $$;

create function pg_temp.rx_report(
  medication text default '',household text default '',staff text default '',mode text default 'all',
  first_day date default null,last_day date default null,cutoff timestamptz default null,after_id uuid default null
) returns jsonb language sql as $$
  select public.search_prescription_report(auth.uid(),medication,household,staff,mode,first_day,last_day,cutoff,after_id)
$$;

create function pg_temp.rx_signer(who uuid,active boolean,prior integer) returns void language plpgsql as $$
begin
  perform public.configure_native_prescriber(gen_random_uuid(),jsonb_build_object(
    'user_id',who,'expected_version',prior,'attest_review',true,'fields',jsonb_build_object(
      'active',active,'license_number','SYNTHETIC-'||who,'license_state','CO',
      'license_expires_on',(now() at time zone 'America/Denver')::date+365,
      'practice_name','Synthetic practice','practice_address','Synthetic location','practice_phone',null,
      'clinical_review_note','Synthetic fixture configuration only.')));
end $$;

-- Return the authoritative signed document, including its independent authorization hash.
create function pg_temp.rx_sign(starts date,replaces uuid default null) returns jsonb language plpgsql as $$
declare
  draft uuid:=gen_random_uuid();
  pet uuid:=pg_temp.proc_id('pet');
  review jsonb;
  request jsonb;
begin
  perform public.save_native_prescription_draft(gen_random_uuid(),jsonb_build_object('draft_id',draft,'pet_id',pet,
    'client_id',pg_temp.proc_id('client'),'expected_version',null,'fields',jsonb_build_object(
      'encounter_id',pg_temp.proc_id('encounter'),'product_id',null,'fulfillment_mode','external_pharmacy',
      'medication',jsonb_build_object('name','Synthetic medication','strength','Synthetic strength',
        'form','Synthetic form','directions','Fixture only','route','Synthetic route'),
      'quantity_per_fill','1','unit','synthetic units','refills_authorized',0,'starts_on',starts,'expires_on',starts+30)));
  request:=jsonb_build_object('draft_id',draft,'pet_id',pet,'expected_version',1,'attest_review',true);
  if replaces is null then
    review:=public.preview_native_prescription_sign(draft,1);
    return public.sign_native_prescription(gen_random_uuid(),request||jsonb_build_object(
      'expected_context_hash',review->'context_hash','signature_name',review#>'{context,prescriber,name}'))->'result';
  end if;
  review:=public.preview_native_prescription_replacement(replaces,pet,draft,1);
  return public.replace_native_prescription(gen_random_uuid(),request||jsonb_build_object(
    'authorization_id',replaces,'expected_event_id',review#>'{context,prior,head,id}',
    'expected_context_hash',review->'context_hash','signature_name',review#>'{context,new_sign,prescriber,name}',
    'reason','Synthetic replacement','reconciliation',jsonb_build_object('native_use_note','No stock used',
      'external_use_status','reconciled','external_use_note','Synthetic use review',
      'remaining_allowance_note','No refills','attest_review',true)))#>'{result,authorization}';
end $$;

create function pg_temp.rx_route(doc jsonb) returns jsonb language sql as $$
  select public.read_external_pharmacy_route(auth.uid(),(doc->>'id')::uuid,pg_temp.proc_id('pet'),pg_temp.proc_id('client'))
$$;
create function pg_temp.rx_request(doc jsonb,head jsonb,stage text,dest jsonb default null,note text default null)
returns jsonb language sql as $$
  select jsonb_build_object('authorization_id',doc->'id','pet_id',doc->'pet_id','client_id',doc->'client_id',
    'authorization_hash',doc->'authorization_hash','expected_event_id',head->'id','stage',stage,
    'destination',dest,'note',note,'attest_review',true,'attest_noncontrolled',stage='in_progress')
$$;

-- Each event keeps the destination reviewed at preparation and can be replayed exactly.
create function pg_temp.rx_step(doc jsonb,head jsonb,stage text,dest jsonb default null,note text default null)
returns jsonb language plpgsql as $$
declare
  key uuid:=gen_random_uuid();
  request jsonb:=pg_temp.rx_request(doc,head,stage,dest,note);
  result jsonb:=public.record_external_pharmacy_event(auth.uid(),key,request);
begin
  assert result @> jsonb_build_object('id',key,'actor_id',auth.uid(),'authorization_id',doc->'id',
    'authorization_hash',doc->'authorization_hash','prior_event_id',head->'id',
    'stage',stage,'note',note,'event_version',coalesce((head->>'event_version')::integer,0)+1);
  assert result->>'created_at' is not null and result->'destination'=coalesce(dest,head->'destination');
  assert not (result ?| array['session_id','request']);
  assert public.read_external_pharmacy_event(auth.uid(),key)=result;
  assert public.record_external_pharmacy_event(auth.uid(),key,request)=result;
  return result;
end $$;

create function pg_temp.rx_refuse(request jsonb,expected text,key uuid default gen_random_uuid(),actor uuid default auth.uid())
returns void language plpgsql as $$
begin
  begin
    perform public.record_external_pharmacy_event(actor,key,request);
  exception when check_violation or unique_violation or insufficient_privilege or sqlstate 'PT409' then
    if sqlstate<>expected then raise; end if;
    return;
  end;
  raise exception 'Unexpectedly accepted pharmacy stage % (expected %)',request->>'stage',expected;
end $$;

create function pg_temp.portal(provider text,revision integer) returns jsonb language sql as $$
  select jsonb_build_object('provider',provider,'method','portal','portal_revision',revision,
    'name',null,'address',null,'phone',null,'fax',null,'service',null)
$$;
create function pg_temp.switch_portal(provider text,enabled boolean,prior integer,key uuid default gen_random_uuid())
returns void language plpgsql as $$
declare rev integer:=public.set_external_pharmacy_portal(auth.uid(),key,provider,enabled,prior);
begin
  assert rev=prior+1;
  assert public.set_external_pharmacy_portal(auth.uid(),key,provider,enabled,prior)=rev;
end $$;
create function pg_temp.refuse_switch(provider text,enabled boolean,prior integer,expected text,key uuid default gen_random_uuid())
returns void language plpgsql as $$
begin
  begin
    perform public.set_external_pharmacy_portal(auth.uid(),key,provider,enabled,prior);
  exception when check_violation or unique_violation or insufficient_privilege or sqlstate 'PT409' then
    if sqlstate<>expected then raise; end if;
    return;
  end;
  raise exception 'Unexpectedly accepted a change to % (expected %)',provider,expected;
end $$;

-- An old selection cannot authorize new work after the portal is disabled or re-enabled.
-- Keep the original destination for documenting the outcome of a handoff already started.
create function pg_temp.exercise_portals(today date,retail jsonb) returns void language plpgsql as $$
declare
  source1 jsonb:=pg_temp.portal('vetsource',1);
  cove1 jsonb:=pg_temp.portal('vetcove',1);
  prior_doc jsonb:=pg_temp.rx_sign(today);
  pending_doc jsonb:=pg_temp.rx_sign(today);
  started_doc jsonb:=pg_temp.rx_sign(today);
  other_doc jsonb:=pg_temp.rx_sign(today);
  prior_event jsonb;
  pending jsonb;
  started jsonb;
  other_event jsonb;
  direct jsonb;
  settings jsonb;
  queue jsonb;
begin
  prior_event:=pg_temp.rx_step(prior_doc,null,'prepared',source1);
  prior_event:=pg_temp.rx_step(prior_doc,prior_event,'in_progress');
  perform pg_temp.rx_step(prior_doc,prior_event,'submitted',null,'Synthetic portal receipt');
  assert pg_temp.rx_route(pending_doc)->'previous_destination'=source1;
  pending:=pg_temp.rx_step(pending_doc,null,'prepared',source1);
  direct:=pg_temp.rx_request(pending_doc,pending,'submitted',null,'Previous reference')||'{"attest_noncontrolled":true}';
  started:=pg_temp.rx_step(started_doc,null,'prepared',source1);
  started:=pg_temp.rx_step(started_doc,started,'in_progress');

  perform pg_temp.switch_portal('vetcove',true,0);
  perform pg_temp.switch_portal('vetsource',false,1);
  settings:=public.read_external_pharmacy_portals(auth.uid())->'portals';
  assert settings='{"vetsource":{"enabled":false,"revision":2},"vetcove":{"enabled":true,"revision":1}}'::jsonb;
  queue:=public.list_external_pharmacy_work(auth.uid(),'follow_up','',null)->'items';
  assert queue @> jsonb_build_array(
    jsonb_build_object('authorization_id',pending_doc->'id','stage','prepared','recheck_destination',true,'follow_up',true),
    jsonb_build_object('authorization_id',started_doc->'id','stage','in_progress','recheck_destination',true,'follow_up',true),
    jsonb_build_object('authorization_id',prior_doc->'id','stage','submitted','recheck_destination',false));
  assert pg_temp.rx_route(pending_doc)->'previous_destination'='null';
  perform pg_temp.rx_refuse(pg_temp.rx_request(pending_doc,pending,'in_progress'),'PT409');
  perform pg_temp.rx_refuse(direct,'PT409');
  perform pg_temp.rx_refuse(pg_temp.rx_request(other_doc,null,'prepared',pg_temp.portal('vetsource',2)),'PT409');
  started:=pg_temp.rx_step(started_doc,started,'submitted',null,'Submitted before the portal was disabled');
  perform pg_temp.rx_user('staff');
  assert pg_temp.rx_route(started_doc)->'portals'=settings;
  perform pg_temp.rx_step(started_doc,started,'received',null,'Synthetic confirmation after disable');
  other_event:=pg_temp.rx_step(other_doc,null,'prepared',cove1);
  perform pg_temp.rx_user('actor');
  other_event:=pg_temp.rx_step(other_doc,other_event,'in_progress');

  perform pg_temp.switch_portal('vetsource',true,2);
  assert pg_temp.rx_route(pending_doc)->'previous_destination'='null';
  queue:=public.list_external_pharmacy_work(auth.uid(),'follow_up','',null)->'items';
  assert queue @> jsonb_build_array(jsonb_build_object('authorization_id',pending_doc->'id','recheck_destination',true));
  perform pg_temp.rx_refuse(pg_temp.rx_request(pending_doc,pending,'in_progress'),'PT409');
  perform pg_temp.rx_refuse(direct,'PT409');
  perform pg_temp.rx_refuse(pg_temp.rx_request(pending_doc,pending,'prepared',source1),'PT409');
  pending:=pg_temp.rx_step(pending_doc,pending,'prepared',pg_temp.portal('vetsource',3));
  queue:=public.list_external_pharmacy_work(auth.uid(),'open','',null)->'items';
  assert queue @> jsonb_build_array(jsonb_build_object('authorization_id',pending_doc->'id',
    'stage','prepared','recheck_destination',false,'follow_up',false));
  perform pg_temp.switch_portal('vetcove',false,1);
  other_event:=pg_temp.rx_step(other_doc,other_event,'not_sent',null,'Confirmed no delivery');
  perform pg_temp.rx_refuse(pg_temp.rx_request(other_doc,other_event,'prepared',cove1),'PT409');
  perform pg_temp.rx_step(other_doc,other_event,'prepared',retail);
  perform pg_temp.rx_step(pending_doc,pending,'in_progress');
  assert pg_temp.rx_route(pending_doc)#>'{events,2,destination}'=source1;
end $$;

do $access$
declare item text; relation text;
begin
  foreach relation in array array['public.external_pharmacy_events','public.external_pharmacy_portal_changes'] loop
    assert (select relrowsecurity from pg_class where oid=relation::regclass);
    foreach item in array array['anon','authenticated','service_role'] loop
      assert not has_table_privilege(item,relation,'SELECT,INSERT,UPDATE,DELETE');
    end loop;
  end loop;
  foreach item in array array['public.read_external_pharmacy_route(uuid,uuid,uuid,uuid)',
    'public.search_prescription_report(uuid,text,text,text,text,date,date,timestamptz,uuid)',
    'public.read_external_pharmacy_event(uuid,uuid)',
    'public.read_external_pharmacy_portals(uuid)','public.set_external_pharmacy_portal(uuid,uuid,text,boolean,integer)',
    'public.list_external_pharmacy_work(uuid,text,text,uuid)','public.record_external_pharmacy_event(uuid,uuid,jsonb)'] loop
    assert has_function_privilege('authenticated',item,'EXECUTE');
    assert not has_function_privilege('anon',item,'EXECUTE') and not has_function_privilege('service_role',item,'EXECUTE');
  end loop;
  assert not has_function_privilege('authenticated','public.external_pharmacy_portals()','EXECUTE');
end $access$;

set local role authenticated;
do $routing$
declare
  signer uuid:=pg_temp.proc_id('actor');
  staff uuid:=pg_temp.proc_id('staff');
  pet uuid:=pg_temp.proc_id('pet');
  client uuid:=pg_temp.proc_id('client');
  today date:=(now() at time zone 'America/Denver')::date;
  disabled jsonb:='{"vetsource":{"enabled":false,"revision":0},"vetcove":{"enabled":false,"revision":0}}';
  change_id uuid:=gen_random_uuid();
  source1 jsonb:=pg_temp.portal('vetsource',1);
  reserved text;
  field text;
  cvs jsonb:='{"provider":"cvs","method":"fax","name":null,"address":"Synthetic store","phone":"3035550100","fax":"3035550101","service":null}';
  walgreens jsonb:=cvs||'{"provider":"walgreens","method":"phone","fax":null}';
  paper jsonb:='{"provider":"owner","method":"paper","name":null,"address":null,"phone":null,"fax":null,"service":null}';
  local_store jsonb:=walgreens||'{"provider":"other","name":"Synthetic pharmacy","method":"external_erx","service":"Synthetic service"}';
  doc jsonb;
  future_doc jsonb;
  next_doc jsonb;
  replacement jsonb;
  rx uuid;
  first_event jsonb;
  head jsonb;
  request jsonb;
  bad jsonb;
  route jsonb;
  queue jsonb;
  received_report jsonb;
  review jsonb;
begin
  perform pg_temp.rx_signer(signer,true,null);
  perform pg_temp.rx_signer(pg_temp.proc_id('other_dvm'),true,null);
  doc:=pg_temp.rx_sign(today);
  rx:=(doc->>'id')::uuid;
  future_doc:=pg_temp.rx_sign(today+2);
  route:=pg_temp.rx_route(doc);
  assert route @> '{"state":"active","signer_eligible":true,"blocked_by":null,"previous_destination":null,"events":[]}';
  assert route->'authorization_hash'=doc->'authorization_hash' and route->'artifact'=doc->'artifact';
  assert route->'portals'=disabled;
  assert public.read_external_pharmacy_portals(signer)=jsonb_build_object('version',1,'actor_id',signer,'portals',disabled);
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,null,'prepared',source1),'PT409');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,null,'prepared',pg_temp.portal('vetcove',1)),'PT409');
  perform pg_temp.refuse_switch('chewy',true,0,'23514');
  perform pg_temp.refuse_switch('vetsource',false,0,'23514');
  perform pg_temp.rx_user('other_dvm');
  perform pg_temp.refuse_switch('vetsource',true,0,'42501');
  perform pg_temp.rx_user('actor');
  perform pg_temp.switch_portal('vetsource',true,0,change_id);
  perform pg_temp.refuse_switch('vetcove',true,0,'23505',change_id);
  perform pg_temp.refuse_switch('vetsource',false,0,'PT409');
  perform pg_temp.refuse_switch('vetsource',true,1,'23514');
  assert pg_temp.rx_route(future_doc)->>'state'='future';
  perform pg_temp.rx_refuse(pg_temp.rx_request(future_doc,null,'prepared',source1),'PT409');
  queue:=public.list_external_pharmacy_work(signer,'open','Synthetic',null);
  assert queue->>'actor_id'=signer::text and queue ?& array['version','next_after'];
  assert queue->'items' @> jsonb_build_array(jsonb_build_object('authorization_id',rx,'state','active','stage',null));
  assert queue->'items' @> jsonb_build_array(jsonb_build_object('authorization_id',future_doc->'id','state','future'));
  queue:=public.list_external_pharmacy_work(signer,'all','Synthetic',(future_doc->>'id')::uuid);
  assert queue#>>'{items,0,authorization_id}'=rx::text;
  assert public.list_external_pharmacy_work(signer,'all','NoMatchingPharmacyFixture',null)->'items'='[]';

  perform pg_temp.rx_user('staff');
  assert pg_temp.rx_route(doc)->'portals'='{"vetsource":{"enabled":true,"revision":1},"vetcove":{"enabled":false,"revision":0}}'::jsonb;
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,null,'prepared',pg_temp.portal('vetcove',1)),'PT409');
  perform pg_temp.refuse_switch('vetcove',true,0,'42501');
  begin
    perform public.read_external_pharmacy_portals(staff);
    raise exception 'Non-admin accessed portal settings';
  exception when insufficient_privilege then null; end;
  begin
    perform public.read_external_pharmacy_route(signer,rx,pet,client);
    raise exception 'Read as the prescriber';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_external_pharmacy_work(signer,'all','',null);
    raise exception 'Listed work as another actor';
  exception when insufficient_privilege then null; end;
  request:=pg_temp.rx_request(doc,null,'prepared',source1);
  perform pg_temp.rx_refuse(request,'42501',gen_random_uuid(),signer);
  -- The actor is correct, but this session belongs to the prescriber.
  perform set_config('request.jwt.claims',(auth.jwt()||jsonb_build_object('session_id',pg_temp.proc_id('session')))::text,true);
  perform pg_temp.rx_refuse(request,'42501');
  perform pg_temp.rx_user('staff');
  perform pg_temp.rx_refuse(request||jsonb_build_object('authorization_hash',repeat('0',64)),'PT409');
  perform pg_temp.rx_refuse(request||jsonb_build_object('client_id',gen_random_uuid()),'23514');
  perform pg_temp.rx_refuse(request||jsonb_build_object('pet_id',gen_random_uuid()),'23514');
  perform pg_temp.rx_refuse(request||'{"attest_review":false}','23514');
  perform pg_temp.rx_refuse(request||'{"attest_noncontrolled":true}','23514');
  perform pg_temp.rx_refuse(request||'{"send":true}','23514');
  foreach bad in array array[
    (source1-'portal_revision')||'{"provider":"chewy","method":"practicehub"}',source1||'{"provider":"chewy"}',
    source1-'name',source1-'portal_revision',source1||'{"portal_revision":null}',source1||'{"portal_revision":0}',
    source1||'{"portal_revision":"1"}',source1||'{"portal_revision":1.5}',source1||'{"portal_revision":2147483648}',
    source1||'{"method":"fax"}',source1||'{"phone":"3035550100"}',cvs||'{"portal_revision":1}',
    cvs||'{"fax":null}',cvs||'{"phone":"555"}',walgreens||'{"fax":"3035550101"}',
    local_store||'{"name":null}',local_store||'{"service":null}',local_store||'{"service":"store@example.test"}'] loop
    perform pg_temp.rx_refuse(pg_temp.rx_request(doc,null,'prepared',bad),'23514');
  end loop;
  foreach reserved in array array['Chewy','PracticeHub','vet-source','Vet Cove'] loop
    foreach field in array array['name','address','service'] loop
      bad:=local_store||jsonb_build_object(field,reserved);
      perform pg_temp.rx_refuse(pg_temp.rx_request(doc,null,'prepared',bad),'23514');
    end loop;
  end loop;
  first_event:=pg_temp.rx_step(doc,null,'prepared',source1);
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,null,'prepared',cvs),'23505',(first_event->>'id')::uuid);
  perform pg_temp.rx_refuse(request,'PT409');
  head:=pg_temp.rx_step(doc,first_event,'prepared',cvs);
  assert public.record_external_pharmacy_event(staff,(first_event->>'id')::uuid,request)=first_event;
  request:=pg_temp.rx_request(doc,head,'in_progress');
  perform pg_temp.rx_refuse(request,'42501');
  perform pg_temp.rx_user('other_dvm');
  assert public.read_external_pharmacy_event(auth.uid(),(first_event->>'id')::uuid) is null;
  assert pg_temp.rx_route(doc)->'signer_eligible'='false';
  perform pg_temp.rx_refuse(request,'42501');
  perform pg_temp.rx_user('actor');
  perform pg_temp.rx_refuse(request||'{"attest_noncontrolled":false}','23514');
  perform pg_temp.rx_refuse(request||jsonb_build_object('destination',source1),'23514');
  head:=pg_temp.rx_step(doc,head,'in_progress');
  perform pg_temp.rx_refuse(request,'PT409');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'prepared',source1),'PT409');
  head:=pg_temp.rx_step(doc,head,'not_sent',null,'Confirmed no delivery');

  -- A failed attempt can be re-prepared. Submitted work cannot be sent a second time.
  perform pg_temp.rx_user('staff');
  head:=pg_temp.rx_step(doc,head,'prepared',walgreens);
  perform pg_temp.rx_user('actor');
  head:=pg_temp.rx_step(doc,head,'in_progress');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'submitted'),'23514');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'submitted',null,'store@example.test'),'23514');
  perform pg_temp.rx_user('other_dvm');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'submitted',null,'Wrong signer'),'42501');
  perform pg_temp.rx_user('actor');
  head:=pg_temp.rx_step(doc,head,'submitted',null,'Synthetic phone handoff');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'submitted',null,'Duplicate'),'PT409');
  perform pg_temp.rx_user('staff');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'prepared',cvs),'PT409');
  head:=pg_temp.rx_step(doc,head,'declined',null,'Synthetic store declined');
  perform pg_temp.rx_user('tech');
  head:=pg_temp.rx_step(doc,head,'prepared',local_store);
  perform pg_temp.rx_user('actor');
  head:=pg_temp.rx_step(doc,head,'in_progress');
  head:=pg_temp.rx_step(doc,head,'submitted',null,'Synthetic external receipt');
  perform pg_temp.rx_user('staff');
  head:=pg_temp.rx_step(doc,head,'received',null,'Synthetic confirmation');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'prepared',source1),'PT409');
  route:=pg_temp.rx_route(doc);
  assert jsonb_array_length(route->'events')=12 and route#>'{events,0}'=head and route#>'{events,11}'=first_event;
  assert route#>'{events,0,destination}'=local_store and route#>'{events,9,destination}'=cvs;
  assert public.read_native_prescription_status(rx,pet)#>>'{usage,external_fulfillment}'='unknown';
  received_report:=pg_temp.rx_report('MEDIC','PATIENT','colleague','external_pharmacy');
  assert received_report->'items' @> jsonb_build_array(jsonb_build_object(
    'authorization_id',rx,'state','active','pharmacy_stage','received','pharmacy_provider','other',
    'pharmacy_by','Synthetic colleague','dispense_count',0,'pickup_count',0));
  assert not (public.list_external_pharmacy_work(staff,'open','',null)->'items'
    @> jsonb_build_array(jsonb_build_object('authorization_id',rx)));

  -- Consume this actual queue, receipt and history in the staff app parsers.
  perform set_config('lrv_procedure_test.pharmacy', jsonb_build_object(
    'actor',staff,'id',rx,'pet',pet,'client',doc->'client_id','route',route,
    'queue',public.list_external_pharmacy_work(staff,'all','',null),
    'receipt',public.read_external_pharmacy_event(staff,(head->>'id')::uuid))::text,true);

  -- Cancellation does not withdraw an earlier handoff. Require documented DVM follow-up.
  perform pg_temp.rx_user('actor');
  next_doc:=pg_temp.rx_sign(today);
  assert pg_temp.rx_route(next_doc)->'previous_destination'=local_store;
  assert pg_temp.rx_route(next_doc)->'events'='[]';
  review:=public.preview_native_prescription_cancel(rx,pet);
  perform public.cancel_native_prescription(gen_random_uuid(),jsonb_build_object(
    'authorization_id',rx,'pet_id',pet,'expected_event_id',review#>'{context,head,id}',
    'expected_context_hash',review->'context_hash','reason','Synthetic cancellation','attest_review',true));
  assert pg_temp.rx_route(doc)->>'state'='cancelled';
  assert pg_temp.rx_route(next_doc)->'previous_destination'='null';
  perform pg_temp.rx_user('staff');
  queue:=public.list_external_pharmacy_work(staff,'follow_up','',null);
  assert queue->'items' @> jsonb_build_array(jsonb_build_object('authorization_id',rx,'state','cancelled','stage','received'));
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'resolved',null,'Staff follow-up'),'42501');
  perform pg_temp.rx_user('actor');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'resolved'),'23514');
  head:=pg_temp.rx_step(doc,head,'resolved',null,'Synthetic pharmacy acknowledged cancellation');
  perform pg_temp.rx_user('staff');
  -- A phone call referencing a paper order must also find withdrawn orders.
  queue:=public.list_external_pharmacy_work(staff,'all',upper(rx::text),null);
  assert jsonb_array_length(queue->'items')=1 and queue#>>'{items,0,state}'='cancelled';
  assert public.list_external_pharmacy_work(staff,'all',left(rx::text,8),null)->'items'
    @> jsonb_build_array(jsonb_build_object('authorization_id',rx,'state','cancelled'));
  assert pg_temp.rx_report('MEDIC','PATIENT','colleague','external_pharmacy',
    cutoff=>(received_report->>'as_of')::timestamptz)=received_report;
  -- A veterinarian's resolution must not erase prior staff from an audit.
  assert pg_temp.rx_report(staff=>'colleague')->'items' @> jsonb_build_array(jsonb_build_object(
    'authorization_id',rx,'state','cancelled','pharmacy_by','Synthetic reviewer',
    'handoff_by',jsonb_build_array('Synthetic colleague','Synthetic reviewer','Synthetic technician'),
    'status_by',jsonb_build_array('Synthetic reviewer')));
  assert pg_temp.rx_report(staff=>'technician')->'items' @> jsonb_build_array(jsonb_build_object('authorization_id',rx));
  perform pg_temp.rx_user('actor');
  assert not (public.list_external_pharmacy_work(signer,'follow_up','',null)->'items'
    @> jsonb_build_array(jsonb_build_object('authorization_id',rx)));
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'prepared',cvs),'PT409');

  -- An order already submitted outside this workflow must not be sent again.
  -- Both the prescriber's verification and the original reference are needed.
  replacement:=pg_temp.rx_sign(today);
  head:=pg_temp.rx_step(replacement,null,'prepared',walgreens);
  request:=pg_temp.rx_request(replacement,head,'submitted',null,'Existing outside reference');
  perform pg_temp.rx_refuse(request,'23514');
  request:=request||'{"attest_noncontrolled":true}';
  perform pg_temp.rx_user('other_dvm');
  perform pg_temp.rx_refuse(request,'42501');
  perform pg_temp.rx_user('actor');
  head:=public.record_external_pharmacy_event(signer,gen_random_uuid(),request);
  head:=pg_temp.rx_step(replacement,head,'received',null,'Synthetic confirmation');
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,head,'prepared',cvs),'PT409');
  head:=pg_temp.rx_step(replacement,head,'declined',null,'Confirmed no fill and no future fill');
  head:=pg_temp.rx_step(replacement,head,'prepared',cvs||'{"method":"paper","fax":null}');
  -- The owner may choose a store later. A paper handoff never accepts a
  -- contact override, portal or network. A signed original is not a fill.
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,head,'prepared',paper||'{"name":"Unreviewed"}'),'23514');
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,head,'prepared',paper||'{"method":"portal"}'),'23514');
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,head,'prepared',paper||'{"portal_revision":1}'),'23514');
  head:=pg_temp.rx_step(replacement,head,'prepared',paper);
  perform pg_temp.rx_user('staff');
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,head,'in_progress'),'42501');
  perform pg_temp.rx_user('actor');
  head:=pg_temp.rx_step(replacement,head,'in_progress');
  head:=pg_temp.rx_step(replacement,head,'submitted',null,'Original signed and handed to test owner');
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,head,'prepared',paper),'PT409');
  assert pg_temp.rx_report()->'items' @> jsonb_build_array(jsonb_build_object('authorization_id',replacement->>'id',
      'pharmacy_provider','owner','pharmacy_stage','submitted','dispense_count',0,'pickup_count',0));

  -- Replacement is independently signed but blocked until the old order is reconciled.
  doc:=next_doc;
  rx:=(doc->>'id')::uuid;
  head:=pg_temp.rx_step(doc,null,'prepared',source1);
  head:=pg_temp.rx_step(doc,head,'in_progress');
  head:=pg_temp.rx_step(doc,head,'submitted',null,'Synthetic portal confirmation');
  replacement:=pg_temp.rx_sign(today,rx);
  assert pg_temp.rx_route(doc)->>'state'='replaced';
  assert pg_temp.rx_route(replacement)->>'blocked_by'=rx::text;
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,null,'prepared',cvs),'PT409');
  replacement:=pg_temp.rx_sign(today,(replacement->>'id')::uuid);
  assert pg_temp.rx_route(replacement)->>'blocked_by'=rx::text;
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,null,'prepared',cvs),'PT409');
  perform pg_temp.exercise_portals(today,cvs);
  assert public.set_external_pharmacy_portal(signer,change_id,'vetsource',true,0)=1;
  assert public.read_external_pharmacy_portals(signer)#>'{portals,vetsource,revision}'='3';
  -- A covering DVM can document a stop if the original signer is no longer eligible.
  perform pg_temp.rx_signer(signer,false,1);
  assert pg_temp.rx_route(doc)->'can_resolve'='false';
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'resolved',null,'Signer deactivated'),'42501');
  perform pg_temp.rx_user('other_dvm');
  assert pg_temp.rx_route(doc) @> '{"signer_eligible":false,"can_resolve":true}';
  perform pg_temp.rx_step(doc,head,'resolved',null,'Synthetic prior order closed');
  perform pg_temp.rx_user('actor');
  assert pg_temp.rx_route(replacement)->'blocked_by'='null';
  head:=pg_temp.rx_step(replacement,null,'prepared',cvs);
  assert pg_temp.rx_route(replacement)->'signer_eligible'='false';
  perform pg_temp.rx_refuse(pg_temp.rx_request(replacement,head,'in_progress'),'42501');
end $routing$;
reset role;
set constraints all immediate;
do $effects$
begin
  assert (select to_jsonb(a)=to_jsonb(b) from pharmacy_before a cross join pharmacy_effects b);
end $effects$;

-- Sign a stock order without dispensing. Authenticated pickup and return
-- profiles test the report against actual stock operations in separate runs.
set constraints all deferred;
set local role authenticated;
do $report$
declare
  signer uuid:=pg_temp.proc_id('actor');
  pet uuid:=pg_temp.proc_id('pet');
  client uuid:=pg_temp.proc_id('client');
  today date:=(now() at time zone 'America/Denver')::date;
  draft uuid:=gen_random_uuid();
  rx uuid:=gen_random_uuid();
  product public.catalog_products;
  sample jsonb:=current_setting('lrv_procedure_test.pharmacy')::jsonb;
  review jsonb;
  initial_count integer;
  report jsonb;
  item jsonb;
  cutoff timestamptz;
  name_part text;
begin
  perform pg_temp.rx_signer(signer,true,2);
  product:=public.save_catalog_product(null,null,'Synthetic stock 5%_trial','medication','','tablet',100,true);
  perform pg_temp.rx_user('staff');
  perform public.save_native_prescription_draft(gen_random_uuid(),jsonb_build_object(
    'draft_id',draft,'pet_id',pet,'client_id',client,'expected_version',null,'fields',jsonb_build_object(
      'encounter_id',null,'product_id',product.id,'fulfillment_mode','practice_stock',
      'medication',jsonb_build_object('name',product.name,'strength','Synthetic strength',
        'form','Synthetic form','directions','Fixture only','route','Synthetic route'),
      'quantity_per_fill','2','unit',product.unit,'refills_authorized',1,'starts_on',today,'expires_on',today+30)));
  assert pg_temp.rx_report(mode=>'practice_stock')->'items'='[]', 'Draft excluded';
  perform pg_temp.rx_user('actor');
  review:=public.preview_native_prescription_sign(draft,1);
  perform public.sign_native_prescription(rx,jsonb_build_object(
    'draft_id',draft,'pet_id',pet,'expected_version',1,'attest_review',true,
    'expected_context_hash',review->'context_hash','signature_name',review#>'{context,prescriber,name}'));
  assert pg_temp.rx_report(mode=>'practice_stock')#>'{items,0}' @> '{"dispense_count":0,"pickup_count":0}';

  perform pg_temp.rx_user('staff');
  report:=pg_temp.rx_report();
  cutoff:=(report->>'as_of')::timestamptz;
  initial_count:=jsonb_array_length(report->'items');
  assert report @> jsonb_build_object('version',1,'actor_id',auth.uid(),'next_after',null);
  assert report->'items' @> jsonb_build_array(
    jsonb_build_object('authorization_id',sample->'id','state','cancelled','pharmacy_stage','resolved',
      'pharmacy_provider','other','pharmacy_by','Synthetic reviewer','dispense_count',0,'pickup_count',0),
    jsonb_build_object('state','replaced'),jsonb_build_object('state','future'));
  item:=report#>'{items,0}';
  assert item @> jsonb_build_object('authorization_id',rx,'pet_id',pet,'client_id',client,'medication',product.name,
    'state','active','fulfillment_mode','practice_stock','quantity_per_fill','2.000','refills_authorized',1);
  assert item @> '{"signer":"Synthetic reviewer","prepared_by":"Synthetic colleague",
    "dispense_count":0,"pickup_count":0,"correction_count":0,"return_count":0,
    "dispensed_by":[],"pickup_by":[],"corrected_by":[],"return_by":[],"handoff_by":[],"status_by":[],
    "last_dispensed_at":null,"last_pickup_at":null,"pharmacy_stage":null,"pharmacy_provider":null,"pharmacy_by":null}';
  foreach name_part in array array['REVIEW','league'] loop
    assert pg_temp.rx_report('5%_tr','OwNeR',name_part,'practice_stock',today,today)->'items'=jsonb_build_array(item);
  end loop;
  assert pg_temp.rx_report('%_')->'items'=jsonb_build_array(item);
  assert pg_temp.rx_report('stock','unknown')->'items'='[]';
  assert pg_temp.rx_report('stock','patient','technician')->'items'='[]', 'Other orders excluded';
  assert pg_temp.rx_report('stock',mode=>'external_pharmacy')->'items'='[]';
  assert pg_temp.rx_report(first_day=>today+1)->'items'='[]' and pg_temp.rx_report(last_day=>today-1)->'items'='[]';
  perform set_config('lrv_procedure_test.pharmacy',(sample||jsonb_build_object('report',report))::text,true);

  begin
    perform public.search_prescription_report(signer,'','','','all',null,null,null,null);
    assert false,'Another staff identity accepted';
  exception when insufficient_privilege then null; end;
  begin perform pg_temp.rx_report(repeat('x',201)); assert false; exception when check_violation then null; end;
  begin perform pg_temp.rx_report(mode=>'draft'); assert false; exception when check_violation then null; end;
  begin perform pg_temp.rx_report(first_day=>today,last_day=>today-1); assert false; exception when check_violation then null; end;
  begin perform pg_temp.rx_report(cutoff=>'infinity'); assert false; exception when check_violation then null; end;
  begin perform pg_temp.rx_report(after_id=>rx); assert false; exception when check_violation then null; end;
  begin perform pg_temp.rx_report(cutoff=>cutoff,after_id=>draft); assert false; exception when check_violation then null; end;
  begin perform pg_temp.rx_report(mode=>'external_pharmacy',cutoff=>cutoff,after_id=>rx);
    assert false,'Cursor from another filter accepted';
  exception when check_violation then null; end;

  -- Cross the actual page boundary, then replay and export the earlier cutoff.
  perform pg_temp.rx_user('actor');
  for i in 1..101 loop perform pg_temp.rx_sign(today); end loop;
  perform pg_temp.rx_user('staff');
  assert pg_temp.rx_report(cutoff=>cutoff)=report;
  report:=pg_temp.rx_report();
  assert jsonb_array_length(report->'items')=100 and report->'next_after'=report#>'{items,99,authorization_id}';
  review:=pg_temp.rx_report(cutoff=>(report->>'as_of')::timestamptz,after_id=>(report->>'next_after')::uuid);
  assert review->'as_of'=report->'as_of' and review->'next_after'='null';
  assert review#>'{items,1}'=item and jsonb_array_length(review->'items')=initial_count+1;
  assert not exists(select from jsonb_array_elements(report->'items') a join jsonb_array_elements(review->'items') b
    on a.value->'authorization_id'=b.value->'authorization_id');
end $report$;
reset role;
set constraints all immediate;

-- A short order reference is safe to quote. A full original credential
-- cannot be persisted, even when a webhook quotes it inside a longer message.
create temp table seal_echo(body text);
create trigger reject_echo before insert on seal_echo for each row execute function public.reject_persisted_document_capability();
do $seal_access$
declare
  token text:='rx1.'||repeat('a',48);
  link text:='https://example.test/rx#'||token;
  item text;
  caller text;
begin
  assert public.redact_private_capabilities('scan '||link||' or '||token||' now')=
    'scan [secure prescription link] or [secure prescription link] now';
  assert public.redact_private_capabilities('Reference abcdef12 rx1.abcdef12')='Reference abcdef12 rx1.abcdef12';
  insert into seal_echo values('Reference abcdef12 rx1.abcdef12');
  begin insert into seal_echo values(token); assert false; exception when check_violation then null; end;
  begin insert into seal_echo values(link); assert false; exception when check_violation then null; end;
  foreach item in array array['public.prescription_seal_events','public.prescription_seal_checks'] loop
    assert (select relrowsecurity from pg_class where oid=item::regclass);
    foreach caller in array array['anon','authenticated','service_role'] loop
      assert not has_table_privilege(caller,item,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE');
    end loop;
  end loop;
  foreach caller in array array['anon','authenticated','service_role'] loop
    foreach item in array array['public.read_prescription_seal(uuid,uuid,uuid,uuid)',
      'public.issue_prescription_seal(uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,text)',
      'public.revoke_prescription_seal(uuid,uuid,uuid,uuid,uuid)'] loop
      assert has_function_privilege(caller,item,'EXECUTE')=(caller='authenticated');
    end loop;
    assert has_function_privilege(caller,'public.verify_prescription_seal(text)','EXECUTE')=(caller='service_role');
    assert not has_function_privilege(caller,'public.prescription_seal_signer(uuid,jsonb)','EXECUTE');
    assert not has_function_privilege(caller,'public.prescription_seal_status(uuid,uuid)','EXECUTE');
    assert not has_function_privilege(caller,'public.guard_prescription_seal_handoff()','EXECUTE');
  end loop;
end $seal_access$;

-- Only this disposable transaction can switch the session to the handler role.
create function pg_temp.seal_check(digest text,method text default 'POST') returns jsonb language plpgsql as $$
declare
  claims text:=current_setting('request.jwt.claims');
  result jsonb;
begin
  set local role service_role;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  perform set_config('request.method',method,true);
  result:=public.verify_prescription_seal(digest);
  set local role authenticated;
  perform set_config('request.method','POST',true);
  perform set_config('request.jwt.claims',claims,true);
  return result;
end $$;

create function pg_temp.seal_signer(prior integer,state text,active boolean default true) returns void language plpgsql as $$
begin
  perform public.configure_native_prescriber(gen_random_uuid(),jsonb_build_object(
    'user_id',auth.uid(),'expected_version',prior,'attest_review',true,'fields',jsonb_build_object(
      'active',active,'license_number','SYNTHETIC-PAPER','license_state',state,
      'license_expires_on',(now() at time zone 'America/Denver')::date+365,
      'practice_name','Synthetic practice','practice_address','Synthetic location','practice_phone','303-555-0186',
      'clinical_review_note','Synthetic paper original only.')));
end $$;

create function pg_temp.seal_issue(doc jsonb,entry jsonb,id uuid,digest text,prior uuid default null)
returns jsonb language sql as $$
  select public.issue_prescription_seal(auth.uid(),(doc->>'id')::uuid,pg_temp.proc_id('pet'),pg_temp.proc_id('client'),
    doc->>'authorization_hash',(entry->>'id')::uuid,prior,id,digest)
$$;

create function pg_temp.seal_submit(doc jsonb,entry jsonb,id uuid)
returns jsonb language plpgsql as $$
declare
  key uuid:=gen_random_uuid();
  request jsonb:=pg_temp.rx_request(doc,entry,'submitted',null,'Synthetic paper original handed over')
    ||jsonb_build_object('paper_seal_id',id);
  result jsonb:=public.record_external_pharmacy_event(auth.uid(),key,request);
begin
  assert result->>'stage'='submitted' and result->'prior_event_id'=entry->'id';
  assert public.record_external_pharmacy_event(auth.uid(),key,request)=result;
  return result;
end $$;

set local role authenticated;
do $paper$
declare
  pet uuid:=pg_temp.proc_id('pet');
  client uuid:=pg_temp.proc_id('client');
  signer uuid:=pg_temp.proc_id('actor');
  today date:=(now() at time zone 'America/Denver')::date;
  paper jsonb:='{"provider":"owner","method":"paper","name":null,"address":null,"phone":null,"fax":null,"service":null}';
  store jsonb:='{"provider":"cvs","method":"paper","name":null,"address":"Synthetic store","phone":"3035550100","fax":null,"service":null}';
  sample jsonb:=current_setting('lrv_procedure_test.pharmacy')::jsonb;
  rx uuid;
  doc jsonb;
  head jsonb;
  start_event jsonb;
  status jsonb;
  checked jsonb;
  first_id uuid:=gen_random_uuid();
  second_id uuid:=gen_random_uuid();
  first_digest text:=repeat('a',64);
  second_digest text:=repeat('b',64);
begin
  perform pg_temp.rx_user('actor');
  -- Previously documented owner handoffs have no public verification by default.
  select (r->>'authorization_id')::uuid into strict rx from jsonb_array_elements(sample#>'{report,items}') r
    where r->>'pharmacy_provider'='owner' and r->>'pharmacy_stage'='submitted';
  assert public.read_prescription_seal(signer,rx,pet,client)->'seal'='null';
  begin perform public.verify_prescription_seal(first_digest); assert false; exception when insufficient_privilege then null; end;

  -- Missing practice phone, then a non-Colorado license.
  for i in 1..2 loop
    doc:=pg_temp.rx_sign(today);
    head:=pg_temp.rx_step(doc,null,'prepared',paper);
    head:=pg_temp.rx_step(doc,head,'in_progress');
    begin perform pg_temp.seal_issue(doc,head,first_id,first_digest); assert false;
    exception when insufficient_privilege then null; end;
    perform pg_temp.seal_signer(i+2,case when i=1 then 'WY' else 'CO' end);
  end loop;
  doc:=pg_temp.rx_sign(today);
  head:=pg_temp.rx_step(doc,null,'prepared',store||'{"method":"phone"}');
  head:=pg_temp.rx_step(doc,head,'in_progress');
  begin perform pg_temp.seal_issue(doc,head,first_id,first_digest); assert false; exception when sqlstate 'PT409' then null; end;
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'submitted',null,'No paper for a call')
    ||jsonb_build_object('paper_seal_id',first_id),'PT409');

  doc:=pg_temp.rx_sign(today);
  rx:=(doc->>'id')::uuid;
  head:=pg_temp.rx_step(doc,null,'prepared',paper);
  begin perform pg_temp.seal_issue(doc,head,first_id,first_digest); assert false; exception when sqlstate 'PT409' then null; end;
  start_event:=pg_temp.rx_step(doc,head,'in_progress');
  perform pg_temp.rx_user('other_dvm');
  begin perform pg_temp.seal_issue(doc,start_event,first_id,first_digest); assert false; exception when insufficient_privilege then null; end;
  begin perform public.read_prescription_seal(signer,rx,pet,client); assert false; exception when insufficient_privilege then null; end;
  perform pg_temp.rx_user('actor');
  begin perform public.read_prescription_seal(signer,rx,pet,gen_random_uuid()); assert false; exception when check_violation then null; end;
  begin perform pg_temp.seal_issue(doc,start_event,first_id,'invalid'); assert false; exception when check_violation then null; end;
  begin perform pg_temp.seal_issue(doc||jsonb_build_object('authorization_hash',repeat('0',64)),start_event,first_id,first_digest);
    assert false; exception when sqlstate 'PT409' then null; end;
  begin perform pg_temp.seal_issue(doc,head,first_id,first_digest); assert false; exception when sqlstate 'PT409' then null; end;
  status:=pg_temp.seal_issue(doc,start_event,first_id,first_digest);
  assert status#>>'{seal,id}'=first_id::text and status#>'{seal,event_id}'=start_event->'id';
  assert pg_temp.seal_issue(doc,start_event,first_id,first_digest)=status;
  begin perform pg_temp.seal_issue(doc,start_event,second_id,second_digest); assert false; exception when sqlstate 'PT409' then null; end;
  begin perform pg_temp.seal_issue(doc,start_event,second_id,first_digest,first_id); assert false; exception when unique_violation then null; end;
  status:=pg_temp.seal_issue(doc,start_event,second_id,second_digest,first_id);
  assert status#>>'{seal,id}'=second_id::text;
  assert pg_temp.seal_check(second_digest) is null, 'Printed but not handed over';
  begin perform public.revoke_prescription_seal(signer,rx,pet,client,first_id); assert false; exception when sqlstate 'PT409' then null; end;
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,start_event,'submitted',null,'Missing original'),'PT409');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,start_event,'submitted',null,'Stale original')
    ||jsonb_build_object('paper_seal_id',first_id),'PT409');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,start_event,'submitted',null,'Invalid original')
    ||'{"paper_seal_id":false}','23514');
  perform pg_temp.rx_refuse(pg_temp.rx_request(doc,start_event,'not_sent',null,'Wrong action')
    ||jsonb_build_object('paper_seal_id',second_id),'23514');
  head:=pg_temp.seal_submit(doc,start_event,second_id);
  begin perform pg_temp.seal_issue(doc,start_event,gen_random_uuid(),repeat('c',64),second_id); assert false;
  exception when sqlstate 'PT409' then null; end;
  assert pg_temp.seal_check(first_digest) is null, 'Superseded original';
  assert pg_temp.seal_check(second_digest,'GET') is null and pg_temp.seal_check(second_digest,'HEAD') is null;
  assert pg_temp.seal_check(null) is null and pg_temp.seal_check('invalid') is null and pg_temp.seal_check(repeat('0',64)) is null;

  checked:=pg_temp.seal_check(second_digest);
  assert checked=jsonb_build_object('version',1,'checked_at',checked->'checked_at','prior_checks',0,
    'reference',left(rx::text,8),'seal_reference',left(second_id::text,8),
    'issued_at',status#>'{seal,issued_at}','signed_at',doc->'signed_at',
    'starts_on',today,'expires_on',today+30,'patient_name','Synthetic Patient','species','Dog',
    'owner_name','Synthetic Owner','prescriber_name','Synthetic reviewer','license_state','CO',
    'license_number','SYNTHETIC-PAPER','practice_name','Synthetic practice','practice_phone','303-555-0186',
    'medication','Synthetic medication','strength','Synthetic strength','form','Synthetic form','route','Synthetic route',
    'directions','Fixture only','quantity_per_fill','1.000','unit','synthetic units','refills_authorized',0);
  perform pg_temp.rx_user('staff');
  status:=public.read_prescription_seal(auth.uid(),rx,pet,client);
  assert status=jsonb_build_object('version',1,'actor_id',auth.uid(),'authorization_id',rx,
    'seal',jsonb_build_object('id',second_id,'event_id',start_event->'id','issued_at',checked->'issued_at',
      'revoked_at',null,'check_count',1,'last_checked_at',checked->'checked_at'));
  perform set_config('lrv_procedure_test.pharmacy',
    (sample||jsonb_build_object('verification',checked,'sealStatus',status))::text,true);
  begin perform public.revoke_prescription_seal(auth.uid(),rx,pet,client,second_id); assert false;
  exception when insufficient_privilege then null; end;
  head:=pg_temp.rx_step(doc,head,'received',null,'Synthetic confirmation');
  assert pg_temp.seal_check(second_digest)->>'prior_checks'='1';
  perform pg_temp.rx_user('actor');
  status:=public.revoke_prescription_seal(signer,rx,pet,client,second_id);
  assert status#>>'{seal,revoked_at}' is not null and status#>>'{seal,check_count}'='2';
  assert public.revoke_prescription_seal(signer,rx,pet,client,second_id)=status;
  assert pg_temp.seal_check(second_digest) is null and pg_temp.seal_check(first_digest) is null;
end $paper$;

-- Each check must still resolve to this attempt, under the current patient,
-- prescriber and order status. A later submission alone cannot revive it.
do $seal_fates$
declare
  today date:=(now() at time zone 'America/Denver')::date;
  pet uuid:=pg_temp.proc_id('pet');
  client uuid:=pg_temp.proc_id('client');
  store jsonb:='{"provider":"cvs","method":"paper","name":null,"address":"Synthetic store","phone":"3035550100","fax":null,"service":null}';
  scenario text;
  doc jsonb;
  rx uuid;
  head jsonb;
  review jsonb;
  digest text;
  id uuid;
begin
  foreach scenario in array array['not_sent','declined','cancelled','replaced','deactivated','budget'] loop
    doc:=pg_temp.rx_sign(today);
    rx:=(doc->>'id')::uuid;
    id:=gen_random_uuid();
    digest:=encode(sha256(convert_to(scenario,'UTF8')),'hex');
    head:=pg_temp.rx_step(doc,null,'prepared',store);
    head:=pg_temp.rx_step(doc,head,'in_progress');
    perform pg_temp.seal_issue(doc,head,id,digest);
    if scenario='not_sent' then
      head:=pg_temp.rx_step(doc,head,'not_sent',null,'Original destroyed without handoff');
      assert pg_temp.seal_check(digest) is null;
      head:=pg_temp.rx_step(doc,head,'prepared',store);
      perform pg_temp.rx_refuse(pg_temp.rx_request(doc,head,'submitted',null,'Prior separate manual submission')
        ||jsonb_build_object('attest_noncontrolled',true,'paper_seal_id',id),'PT409');
      perform public.record_external_pharmacy_event(auth.uid(),gen_random_uuid(),
        pg_temp.rx_request(doc,head,'submitted',null,'Prior separate manual submission')||'{"attest_noncontrolled":true}');
      assert pg_temp.seal_check(digest) is null;
      assert public.read_prescription_seal(auth.uid(),rx,pet,client)#>>'{seal,check_count}'='0';
      continue;
    end if;
    head:=pg_temp.seal_submit(doc,head,id);
    assert pg_temp.seal_check(digest)->>'prior_checks'='0';
    case scenario
      when 'declined' then
        perform pg_temp.rx_step(doc,head,'declined',null,'No fill and no future fill');
      when 'cancelled' then
        review:=public.preview_native_prescription_cancel(rx,pet);
        perform public.cancel_native_prescription(gen_random_uuid(),jsonb_build_object(
          'authorization_id',rx,'pet_id',pet,'expected_event_id',review#>'{context,head,id}',
          'expected_context_hash',review->'context_hash','reason','Synthetic cancellation','attest_review',true));
      when 'replaced' then perform pg_temp.rx_sign(today,rx);
      when 'deactivated' then perform pg_temp.seal_signer(5,'CO',false);
      when 'budget' then
        for n in 1..9 loop assert (pg_temp.seal_check(digest)->>'prior_checks')::integer=n; end loop;
    end case;
    assert pg_temp.seal_check(digest) is null,scenario;
    assert (public.read_prescription_seal(auth.uid(),rx,pet,client)#>>'{seal,check_count}')::integer=
      case when scenario='budget' then 10 else 1 end;
    if scenario='deactivated' then perform pg_temp.seal_signer(6,'CO'); end if;
  end loop;
end $seal_fates$;
reset role;
set constraints all immediate;
do $seal_effects$
begin
  assert (select to_jsonb(a)=to_jsonb(b) from pharmacy_before a cross join pharmacy_effects b);
end $seal_effects$;
select 'operations-wire '||current_setting('lrv_procedure_test.pharmacy');
rollback;
