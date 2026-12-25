begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

insert into auth.users(id,email,raw_user_meta_data) select ('d5000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'day'||n||'@example.test',
 jsonb_build_object('first_name','Day','last_name','Person '||n) from generate_series(1,8)n;
create function pg_temp.person(n integer) returns uuid language sql immutable as $$select ('d5000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
 select set_config('request.jwt.claims',json_build_object('sub',pg_temp.person(n),'role','authenticated')::text,true)$$;
create function pg_temp.saved(n integer) returns text language sql security definer as $$
 select coalesce(string_agg(role::text,',' order by role::text),'none') from public.user_roles where user_id=pg_temp.person(n)$$;
create function pg_temp.audits(n integer) returns bigint language sql security definer as $$
 select count(*) from public.audit_logs where table_name='staff_access' and record_id=pg_temp.person(n)$$;
create temp table fx(kind text primary key,id uuid);grant all on fx to authenticated;
create temp table site as select public.contact_sms_consent_disclosure() as wording;grant select on site to authenticated;

delete from public.user_roles;
update public.profiles set is_active=false;
update public.profiles set is_active=true,role='ADMIN' where id=pg_temp.person(1);
insert into public.user_roles(user_id,role) values(pg_temp.person(1),'ADMIN');

-- 1. Staff access ------------------------------------------------------------
select is(pg_temp.saved(2),'none','A new account has no saved role');
set local role authenticated;
select pg_temp.sign_in(1);
select lives_ok($$select public.admin_set_staff_active(pg_temp.person(2),true)$$,'An invited person can be turned on');
select is(pg_temp.saved(2),'STAFF','Turning access on saves exactly the role shown');
select ok(public.is_active_staff(pg_temp.person(2)) and public.has_role(pg_temp.person(2),'STAFF'),'They can use the hub straight away');
select is(pg_temp.audits(2),1::bigint,'The change is recorded once');
select public.admin_set_staff_active(pg_temp.person(2),true);
select is(pg_temp.audits(2),1::bigint,'Turning on someone already on records nothing');
select public.admin_set_staff_active(pg_temp.person(2),false);
select ok(not public.is_active_staff(pg_temp.person(2)) and not public.has_role(pg_temp.person(2),'STAFF'),'A person turned off has nothing');
select is(pg_temp.saved(2),'STAFF','Their saved role is kept but gives nothing');
select public.admin_set_staff_active(pg_temp.person(2),true);
select is(pg_temp.saved(2),'STAFF','Turning them back on leaves one role');
select public.admin_update_staff_role(pg_temp.person(3),'DVM');
select ok(not public.has_role(pg_temp.person(3),'DVM'),'Choosing a role for someone who is off gives them nothing');
select public.admin_set_staff_active(pg_temp.person(3),true);
select is(pg_temp.saved(3),'DVM','Turning on after choosing a role saves that role');
select throws_ok($$select public.admin_set_staff_active('d5000000-0000-4000-8000-000000000099',true)$$,'23514','Choose a staff member','An unknown person is refused');
select throws_ok($$select public.admin_set_staff_active(pg_temp.person(1),false)$$,'P0001','Cannot deactivate the last active admin','The last administrator cannot be turned off');
select throws_ok($$select public.admin_update_staff_role(pg_temp.person(1),'STAFF')$$,'P0001','Cannot remove the last active admin','The last administrator cannot be changed');

reset role;
-- Off, with a saved role that is not the one shown.
update public.profiles set role='STAFF' where id=pg_temp.person(4);
insert into public.user_roles(user_id,role) values(pg_temp.person(4),'ADMIN');
-- On, with one more role than shown.
update public.profiles set role='DVM',is_active=true where id=pg_temp.person(5);
insert into public.user_roles(user_id,role) values(pg_temp.person(5),'DVM'),(pg_temp.person(5),'TECH');
-- On, with nothing saved: the state the old button left behind.
update public.profiles set role='TECH',is_active=true where id=pg_temp.person(6);
set local role authenticated;
select pg_temp.sign_in(1);
select throws_ok($$select public.admin_set_staff_active(pg_temp.person(4),true)$$,'23514','The saved role does not match the role shown. Choose their role first, then turn on access.','A disagreement is never guessed');
select ok(not public.has_role(pg_temp.person(4),'ADMIN'),'The refused person still has nothing');
select is(public.read_staff_role_mismatches(auth.uid()),jsonb_build_array(
 jsonb_build_object('id',pg_temp.person(4),'saved_roles','["ADMIN"]'::jsonb),jsonb_build_object('id',pg_temp.person(5),'saved_roles','["DVM", "TECH"]'::jsonb),
 jsonb_build_object('id',pg_temp.person(6),'saved_roles','[]'::jsonb)),'Every disagreement is listed; an account not yet turned on is not');
select public.admin_update_staff_role(pg_temp.person(6),'TECH');
select is(pg_temp.saved(6),'TECH','Choosing the role already shown repairs it');
select public.admin_update_staff_role(pg_temp.person(4),'STAFF');
select public.admin_set_staff_active(pg_temp.person(4),true);
select is(pg_temp.saved(4),'STAFF','After an administrator chooses, only that role is saved');
select pg_temp.sign_in(2);
select throws_ok($$select public.admin_set_staff_active(pg_temp.person(7),true)$$,'P0001','Only admins can change staff active status','Other staff cannot turn access on');
select throws_ok($$select public.read_staff_role_mismatches(auth.uid())$$,'42501','Administrator access required','Other staff cannot read the list');

-- 2. Website text consent ----------------------------------------------------
reset role;
insert into public.contact_submissions(id,name,email,phone,subject,message,sms_consent,sms_consent_text,sms_consent_at)
 select pg_temp.person(20+n),'Synthetic Visitor','visitor@example.test',phone,'Hello','Synthetic',agreed,case when agreed then public.contact_sms_consent_disclosure() end,case when agreed then now()-interval '1 hour' end
 from (values(1,'(303) 555-0161',true),(2,'303-555-0162',true),(3,'303-555-0163',false),(4,'303-555-0164',true),(5,'303-555-0165',true))v(n,phone,agreed);
insert into public.website_inquiry_triage(inquiry_id) select pg_temp.person(20+n) from generate_series(1,5)n on conflict do nothing;
set local role authenticated;
select pg_temp.sign_in(2);
insert into fx select 'c1',id from public.save_client(auth.uid(),null,null,'One','Household','+13035550161','one@example.test','SMS',null,null);
insert into fx select 'c2',id from public.save_client(auth.uid(),null,null,'Two','Household','+13035550199','two@example.test','SMS',null,null);
insert into fx select 'c4',id from public.save_client(auth.uid(),null,null,'Four','Household','+13035550164','four@example.test','SMS',null,null);
insert into fx select 'c5',id from public.save_client(auth.uid(),null,null,'Five','Household','+13035550165','five@example.test','SMS',null,null);
insert into fx select 'c5b',id from public.save_client(auth.uid(),null,null,'Fifth','Household','+13035550165','fifth@example.test','SMS',null,null);
create function pg_temp.reason(n integer) returns text language sql as $$select public.read_inquiry_sms_consent(auth.uid(),pg_temp.person(20+n))->>'reason'$$;
select is(pg_temp.reason(1),'not_linked','Nothing carries over before a household is reviewed');
select throws_ok($$select public.record_inquiry_sms_consent(auth.uid(),pg_temp.person(21),(select id from fx where kind='c1'))$$,'23514',null,'Saving before the household review is refused');
reset role;
update public.website_inquiry_triage t set client_id=f.id,reply_channel='EMAIL',reply_recipient='visitor@example.test',reviewed_by=pg_temp.person(2),reviewed_at=now(),status='in_progress' from (values(1,'c1'),(2,'c2'),(3,'c1'),(4,'c4'),(5,'c5'))v(n,k) join fx f on f.kind=v.k where t.inquiry_id=pg_temp.person(20+v.n);
insert into public.communication_suppressions(channel,recipient,reason) values('SMS','+13035550164','sms_stop');
set local role authenticated;
select is((select count(*) from public.sms_consent where client_id in(select id from fx)),0::bigint,'Linking alone still grants nothing');
select is(pg_temp.reason(1),null,'The same number with an answer can be used');
select is(pg_temp.reason(2),'different_phone','A different number cannot');
select is(pg_temp.reason(3),'not_given','No tick on the website means no consent');
select is(pg_temp.reason(4),'stopped','A stopped number cannot be opened again this way');
select is(pg_temp.reason(5),'shared_phone','A number two households share cannot');
select throws_ok($$select public.record_inquiry_sms_consent(auth.uid(),pg_temp.person(24),(select id from fx where kind='c4'))$$,'23514','The website answer cannot be used for this number','The server refuses a stopped number');
select ok(exists(select 1 from public.communication_suppressions where recipient='+13035550164'),'The STOP stays');
select throws_ok($$select public.record_inquiry_sms_consent(auth.uid(),pg_temp.person(21),(select id from fx where kind='c2'))$$,'23514',null,'Another household cannot be named');
select lives_ok($$select public.record_inquiry_sms_consent(auth.uid(),pg_temp.person(21),(select id from fx where kind='c1'))$$,'A matching answer is saved');
select ok((select opted_in and consent_method='WEB_FORM' and phone_number='+13035550161' and consent_details like 'Website form, %Inquiry '||pg_temp.person(21)||'. Wording %: '||left((select wording from site),60)||'%'
 from public.sms_consent where client_id=(select id from fx where kind='c1')),'The saved evidence names the date, inquiry and wording');
select is(pg_temp.reason(1),'already_recorded','It is used once');

-- 3. Visits that will get no reminder ---------------------------------------
insert into fx select 'p'||n,(public.save_patient(null,(select id from fx where kind='c'||n),null,'Pet '||n,'Dog',null,null,'unknown',null,'unknown','unknown',null,null,null)).id from (values(1),(2),(4))v(n);
reset role;
set local session_replication_role=replica;
insert into public.appointments(id,client_id,pet_id,scheduled_at,duration_minutes,appointment_type,status,visit_type,address_snapshot,updated_by,version)
 select pg_temp.person(30+n),(select id from fx where kind='c'||c),(select id from fx where kind='p'||c),now()+make_interval(days=>n),30,'Exam',status::public.appointment_status,'clinic','Synthetic',pg_temp.person(2),1
 from (values(1,1,'SCHEDULED'),(2,4,'SCHEDULED'),(3,4,'CANCELLED'),(4,4,'CONFIRMED'),(5,2,'SCHEDULED'),(6,4,'SCHEDULED'))v(n,c,status);
insert into public.appointment_reminders(appointment_id,appointment_version,remind_at,channel,status)
 select pg_temp.person(30+n),version,now()+interval '1 hour',channel,status::public.reminder_status from (values
 (1,1,'SMS','PENDING'),(2,1,'SMS','PENDING'),(3,1,'SMS','PENDING'),(4,1,'SMS','PENDING'),(4,1,'EMAIL','PENDING'),(5,1,'SMS','SKIPPED'),(6,2,'SMS','PENDING'))v(n,version,channel,status);
set local session_replication_role=origin;
set local role authenticated;
select is((select jsonb_agg(v->>'id') from jsonb_array_elements(public.read_visits_without_reminder(auth.uid())->'visits')v),jsonb_build_array(pg_temp.person(32)),
 'Only the coming visit whose text is not allowed is listed: not the allowed, cancelled, email-covered, skipped or older-version one');
select is(public.read_visits_without_reminder(auth.uid())->'visits'->0->>'channel','SMS','It says which kind of message cannot go');
select is((select count(*) from public.communication_outbox where client_id in(select id from fx)),0::bigint,'Reading the list sends nothing');

-- 4. End of day --------------------------------------------------------------
create temp table before_day as select public.read_end_of_day(auth.uid()) as x;
select is((select x->'open_shift' from before_day),'null'::jsonb,'No open shift means none listed');
reset role;
set local session_replication_role=replica;
insert into public.time_entries(staff_id,clock_in_at) values(pg_temp.person(2),now()-interval '8 hours'),(pg_temp.person(3),now()-interval '7 hours');
insert into public.billing_invoices(id,client_id,status,total_cents,created_by,issued_at) values
 (pg_temp.person(41),(select id from fx where kind='c1'),'draft',null,pg_temp.person(2),null),
 (pg_temp.person(42),(select id from fx where kind='c1'),'issued',5000,pg_temp.person(2),now()),
 (pg_temp.person(43),(select id from fx where kind='c1'),'issued',0,pg_temp.person(2),now()),
 (pg_temp.person(44),(select id from fx where kind='c1'),'void',5000,pg_temp.person(2),now());
insert into public.tickets(form_type,status,client_name,client_contact,pet_name) select enum_first(null::public.ticket_form_type),s::public.ticket_status,'One','one@example.test','Pet 1' from (values('OPEN'),('CLOSED'))v(s);
set local session_replication_role=origin;
set local role authenticated;
create function pg_temp.added(path text[]) returns integer language sql as $$select (public.read_end_of_day(auth.uid())#>>path)::integer-(select x#>>path from before_day)::integer$$;
select ok((public.read_end_of_day(auth.uid())->'open_shift'->>'clock_in_at')::timestamptz=now()-interval '8 hours','Your own open shift is listed, not someone else''s');
select is(pg_temp.added('{draft_invoices,count}'),1,'A draft invoice is counted');
select is(pg_temp.added('{unpaid_invoices,count}'),1,'Only an issued invoice with money owed is unpaid');
select is(pg_temp.added('{open_tickets}'),1,'Only open tickets are counted');
select throws_ok($$select public.read_end_of_day(pg_temp.person(3))$$,'42501',null,'Nobody can read another person''s day');
reset role;
select ok(not has_function_privilege('anon',f,'execute') and not has_function_privilege('service_role',f,'execute'),f||' is for signed-in staff only') from unnest(array[
 'public.admin_set_staff_active(uuid,boolean)','public.admin_update_staff_role(uuid,public.user_role)','public.read_staff_role_mismatches(uuid)',
 'public.read_inquiry_sms_consent(uuid,uuid)','public.record_inquiry_sms_consent(uuid,uuid,uuid)','public.read_visits_without_reminder(uuid)','public.read_end_of_day(uuid)'])f;
select ok(not has_function_privilege('authenticated',f,'execute'),f||' is internal') from unnest(array['public.staff_access_audit_internal(uuid,jsonb,jsonb)',
 'public.staff_access_snapshot_internal(uuid)','public.website_phone_internal(text)','public.inquiry_consent_state_internal(uuid)'])f;
select * from finish();
rollback;
