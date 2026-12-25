begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

insert into auth.users(id,email,raw_user_meta_data) values
 ('c3000000-0000-4000-8000-000000000001','leaving@example.test','{"first_name":"Leaving","last_name":"Admin"}'),
 ('c3000000-0000-4000-8000-000000000002','staying@example.test','{"first_name":"Staying","last_name":"Admin"}'),
 ('c3000000-0000-4000-8000-000000000003','desk@example.test','{"first_name":"Front","last_name":"Desk"}');
update public.profiles set is_active=true where id::text like 'c3000000%';
insert into public.user_roles(user_id,role) values
 ('c3000000-0000-4000-8000-000000000001','ADMIN'),('c3000000-0000-4000-8000-000000000001','DVM'),
 ('c3000000-0000-4000-8000-000000000002','ADMIN'),('c3000000-0000-4000-8000-000000000003','STAFF') on conflict do nothing;
create function pg_temp.sign_in(p_user integer) returns void language sql as $$
 select set_config('request.jwt.claims',json_build_object('sub','c3000000-0000-4000-8000-'||lpad(p_user::text,12,'0'),'role','authenticated')::text,true)
$$;
create function pg_temp.departure() returns jsonb language sql as $$
 select public.read_staff_departure(auth.uid(),'c3000000-0000-4000-8000-000000000001')
$$;
create function pg_temp.status() returns text language sql as $$
 select x->>'status' from jsonb_array_elements(public.read_reminder_delivery_status(auth.uid()))x where x->>'policy_id'='c3200000-0000-4000-8000-000000000001'
$$;
create temp table fx(kind text primary key,id uuid);
grant all on fx to authenticated;

set local role authenticated;
select pg_temp.sign_in(2);
select is(pg_temp.departure()-'staff','{"reminder_approvals":[],"reminder_wording":[],"visits_assigned":{"count":0,"next":[]},"visits_last_saved":0,
 "care_reminders":0,"invoice_reminders":0,"queued_messages":0,"active_seals":0,
 "secure_links":{"documents":0,"payments":0,"estimates":0,"forms":0},"price_permission":false}'::jsonb,'Someone with nothing attached has an empty list');

-- The leaving administrator approves reminders.
select pg_temp.sign_in(1);
select public.save_care_message_template('c3100000-0000-4000-8000-000000000001',null,'Synthetic lab wording','email',0,'{{patient_name}}: {{care_name}} due {{due_date}}',true,'Synthetic wording review');
select public.save_reminder_automation_policy('c3200000-0000-4000-8000-000000000001',null,'lab','EMAIL','c3100000-0000-4000-8000-000000000001',1,'Care due',true,'Synthetic delivery review');
insert into fx select 'client',id from public.save_client(auth.uid(),null,null,'Departure','Household','+13035550188','departure-client@example.test','EMAIL',null,null);
insert into fx select 'pet',id from public.save_patient(null,(select id from fx where kind='client'),null,'Synthetic Patient','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
select is(pg_temp.status(),'on','Reminders run while the approver works here');

-- Rows that other workflows own, written directly so this test covers the list alone.
reset role;
set local session_replication_role=replica;
insert into public.appointments(id,client_id,pet_id,scheduled_at,duration_minutes,appointment_type,status,visit_type,address_snapshot,assigned_dvm_id,updated_by)
 select ('c3300000-0000-4000-8000-00000000000'||n)::uuid,(select id from fx where kind='client'),(select id from fx where kind='pet'),at,30,'Exam',status::public.appointment_status,'clinic','Synthetic',
  vet::uuid,saver::uuid from (values
  (1,now()+interval '2 days','SCHEDULED','c3000000-0000-4000-8000-000000000001','c3000000-0000-4000-8000-000000000002'),
  (2,now()+interval '1 day','CONFIRMED','c3000000-0000-4000-8000-000000000001','c3000000-0000-4000-8000-000000000001'),
  (3,now()+interval '3 days','CANCELLED','c3000000-0000-4000-8000-000000000001','c3000000-0000-4000-8000-000000000001'),
  (4,now()-interval '3 days','COMPLETED','c3000000-0000-4000-8000-000000000001','c3000000-0000-4000-8000-000000000001'))v(n,at,status,vet,saver);
insert into public.communication_outbox(id,request_id,conversation_id,client_id,message_id,created_by,channel,recipient,subject,body,provider,state)
 select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),(select id from fx where kind='client'),gen_random_uuid(),'c3000000-0000-4000-8000-000000000001','EMAIL','departure-client@example.test','Synthetic','Synthetic','resend',s
 from unnest(array['pending','claimed','accepted','failed'])s;
insert into public.native_prescription_authorizations(id,pet_id,client_id,draft_id,document)
 select ('c3400000-0000-4000-8000-00000000000'||n)::uuid,(select id from fx where kind='pet'),(select id from fx where kind='client'),gen_random_uuid(),
  jsonb_build_object('artifact',jsonb_build_object('expires_on',day)) from (values(1,current_date+30),(2,current_date+30),(3,current_date-30))v(n,day);
insert into public.prescription_seal_events(id,authorization_id,authorization_hash,event_id,event_version,action,prior_seal_id,digest,actor_id,session_id)
 select v.id::uuid,v.auth::uuid,repeat('a',64),gen_random_uuid(),v.version,v.action,v.prior::uuid,v.digest,'c3000000-0000-4000-8000-000000000001',gen_random_uuid() from (values
  ('c3500000-0000-4000-8000-000000000001','c3400000-0000-4000-8000-000000000001',1,'issue',null,repeat('1',64)),
  ('c3500000-0000-4000-8000-000000000002','c3400000-0000-4000-8000-000000000002',1,'issue',null,repeat('2',64)),
  ('c3500000-0000-4000-8000-000000000003','c3400000-0000-4000-8000-000000000002',2,'revoke','c3500000-0000-4000-8000-000000000002',null),
  ('c3500000-0000-4000-8000-000000000004','c3400000-0000-4000-8000-000000000003',1,'issue',null,repeat('3',64)))v(id,auth,version,action,prior,digest);
insert into public.invoice_reminder_policies(id,version,actor_id,definition) values('c3600000-0000-4000-8000-000000000001',1000,'c3000000-0000-4000-8000-000000000001','{"enabled":true}');
insert into public.price_permission_versions(id,staff_id,version,granted,actor_id,reason) values(gen_random_uuid(),'c3000000-0000-4000-8000-000000000001',1,true,'c3000000-0000-4000-8000-000000000002','Before promotion');
-- One link that still opens in each family, beside expired, revoked, unsent, declined or finished ones.
insert into public.document_link_grants(id,family,source_id,client_id,actor_id,conversation_id,recipient,source_hash,source_bundle,message_template,origin,key_version,capability_context,expires_at,state)
 select gen_random_uuid(),'invoice',gen_random_uuid(),(select id from fx where kind='client'),'c3000000-0000-4000-8000-000000000001',gen_random_uuid(),'+13035550188',
  repeat('a',64),'{}','{{document_link}}','https://example.test','v1','synthetic',at,state
 from (values(now()+interval '1 day','reviewed'),(now()-interval '1 day','reviewed'),(now()+interval '1 day','revoked'),(now()+interval '1 day','captured'))v(at,state);
insert into public.payment_collection_grants(id,invoice_id,client_id,actor_id,source_hash,amount_cents,currency,expires_at,status_expires_at)
 select ('c3700000-0000-4000-8000-00000000000'||n)::uuid,gen_random_uuid(),(select id from fx where kind='client'),'c3000000-0000-4000-8000-000000000001',repeat('a',64),1000,'usd',at,at+interval '30 days'
 from (values(1,now()+interval '1 day'),(2,now()+interval '1 day'),(3,now()-interval '1 day'))v(n,at);
insert into public.payment_collection_events(id,grant_id,actor_id,kind,context_hash,reason) select gen_random_uuid(),grant_id::uuid,'c3000000-0000-4000-8000-000000000001',kind,
  case when kind='reviewed' then repeat('a',64) end,case when kind='revoked' then 'Synthetic' end
 from (values('c3700000-0000-4000-8000-000000000001','reviewed'),('c3700000-0000-4000-8000-000000000002','reviewed'),
  ('c3700000-0000-4000-8000-000000000002','revoked'),('c3700000-0000-4000-8000-000000000003','reviewed'))v(grant_id,kind);
insert into public.native_estimate_decision_grants(id,actor_id,estimate_id,publication_id,request,request_hash,expires_at,created_at)
 select ('c3800000-0000-4000-8000-00000000000'||n)::uuid,'c3000000-0000-4000-8000-000000000001',gen_random_uuid(),gen_random_uuid(),'{}',repeat('a',64),now()+interval '1 day',now() from generate_series(1,3)n;
insert into public.native_estimate_decision_grant_events(id,grant_id,estimate_id,sequence,grant_version,document,created_at)
 select id::uuid,grant_id::uuid,gen_random_uuid(),version,version,'{}',now() from (values
  ('c3810000-0000-4000-8000-000000000001','c3800000-0000-4000-8000-000000000001',2),('c3810000-0000-4000-8000-000000000002','c3800000-0000-4000-8000-000000000002',2),
  ('c3810000-0000-4000-8000-000000000003','c3800000-0000-4000-8000-000000000002',3))v(id,grant_id,version);
insert into public.native_estimate_decision_operations(id,family,principal,mutation,request_hash,receipt,created_at)
 select ('c3810000-0000-4000-8000-00000000000'||n)::uuid,'grant','{}',jsonb_build_object('kind',kind),repeat('a',64),'{}',now() from (values(1,'activate'),(2,'activate'),(3,'revoke'))v(n,kind);
insert into public.procedure_authorization_requests(id,appointment_id,pet_id,client_id,procedure_id,revision,actor_id,recipient_name,relationship,authority_note,primary_confirmed,scope,scope_hash,origin,key_version,issued_at,expires_at)
 select ('c3900000-0000-4000-8000-00000000000'||n)::uuid,gen_random_uuid(),(select id from fx where kind='pet'),(select id from fx where kind='client'),gen_random_uuid(),1,
  'c3000000-0000-4000-8000-000000000001','Synthetic Owner','owner','Synthetic',true,'{}',repeat('a',64),'https://example.test','v1',now(),now()+interval '1 day' from generate_series(1,4)n;
insert into public.procedure_authorization_decisions(request_id,scope_hash,signer_name,relationship,choices,approved,attestation_version)
 select ('c3900000-0000-4000-8000-00000000000'||n)::uuid,repeat('a',64),'Synthetic Owner','owner','{}',approved,1 from (values(2,true),(3,false))v(n,approved);
insert into public.procedure_authorization_closures(request_id,state,actor_id,reason) values('c3900000-0000-4000-8000-000000000004','revoked','c3000000-0000-4000-8000-000000000001','Synthetic');
set local session_replication_role=origin;

set local role authenticated;
select pg_temp.sign_in(2);
select is(pg_temp.departure()#>>'{staff,name}','Leaving Admin','The list names the person');
select is(pg_temp.departure()->'reminder_approvals','[{"policy_id":"c3600000-0000-4000-8000-000000000001","source_kind":"invoice","channel":null},
 {"policy_id":"c3200000-0000-4000-8000-000000000001","source_kind":"lab","channel":"EMAIL"}]'::jsonb,'Reminder approvals are listed');
select is(pg_temp.departure()->'reminder_wording','[{"template_id":"c3100000-0000-4000-8000-000000000001","name":"Synthetic lab wording","channel":"EMAIL","in_use":true}]'::jsonb,'Wording they last edited is listed');
select is(pg_temp.departure()#>>'{visits_assigned,count}','2','Only future, active visits count');
select is(pg_temp.departure()#>>'{visits_assigned,next,0,id}','c3300000-0000-4000-8000-000000000002','The soonest visit is first');
select is(pg_temp.departure()->>'visits_last_saved','1','Visits they last saved');
select is(pg_temp.departure()->>'queued_messages','2','Messages not sent yet');
select is(pg_temp.departure()->>'active_seals','1','Seals that a pharmacy can still check');
select is(pg_temp.departure()->'secure_links','{"documents":1,"payments":1,"estimates":1,"forms":2}'::jsonb,'Links that will stop, with a waiting and a signed form');
select is(pg_temp.departure()->>'price_permission','true','Price permission');
select ok(pg_temp.departure()::text !~ 'departure-client|Synthetic Patient|Household','The list carries no client or patient details');

select pg_temp.sign_in(3);
select throws_ok($$select pg_temp.departure()$$,'42501','Administrator access required','Only an administrator sees the list');
select pg_temp.sign_in(2);
select throws_ok($$select public.read_staff_departure(auth.uid(),gen_random_uuid())$$,'23514',null,'An unknown person is refused');
select throws_ok($$select public.read_staff_departure('c3000000-0000-4000-8000-000000000001','c3000000-0000-4000-8000-000000000001')$$,'42501',null,'The reader must be the signed-in person');

-- Deactivating changes no approval; the status says why reminders stopped.
select public.admin_set_staff_active('c3000000-0000-4000-8000-000000000001',false);
select is(pg_temp.status(),'stopped_approver_inactive','Reminders are reported as stopped');
select is((select x->>'status' from jsonb_array_elements(public.read_reminder_delivery_status(auth.uid()))x where x->>'source_kind'='invoice'),'stopped_approver_inactive','Invoice reminders are reported as stopped');
select is((select approved_by from public.reminder_automation_policies where id='c3200000-0000-4000-8000-000000000001'),'c3000000-0000-4000-8000-000000000001'::uuid,'The approval was not transferred');
select is(pg_temp.departure()#>>'{staff,active}','false','The list still works after deactivation');
reset role;
select is(public.reminder_delivery_context('care',gen_random_uuid(),'c3200000-0000-4000-8000-000000000001'),null,'The sending check still refuses');
set local role authenticated;

-- Another administrator approves again: first the policy, then the wording.
select lives_ok($$select public.save_reminder_automation_policy('c3200000-0000-4000-8000-000000000001',1,'lab','EMAIL','c3100000-0000-4000-8000-000000000001',1,'Care due',true,'Approved after a departure')$$,'Another administrator approves the reminders');
select is(pg_temp.status(),'stopped_wording_editor_inactive','The wording still needs review');
select public.save_care_message_template('c3100000-0000-4000-8000-000000000001',1,'Synthetic lab wording','email',0,'{{patient_name}}: {{care_name}} due {{due_date}}',true,'Reviewed after a departure');
select is(pg_temp.status(),'stopped_wording_changed','A new wording version needs its own approval');
select public.save_reminder_automation_policy('c3200000-0000-4000-8000-000000000001',2,'lab','EMAIL','c3100000-0000-4000-8000-000000000001',2,'Care due',true,'Approved the reviewed wording');
select is(pg_temp.status(),'on','Reminders run again');
select is(pg_temp.departure()->'reminder_approvals'->0->>'source_kind','invoice','Only the invoice approval is left on the list');
select public.disable_reminder_automation_policy('c3200000-0000-4000-8000-000000000001',3,'Synthetic pause');
select is(pg_temp.status(),'off','A switched-off reminder reads off');
reset role;
select * from finish();
rollback;
