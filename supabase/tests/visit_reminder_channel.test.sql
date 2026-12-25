begin;create extension if not exists pgtap with schema extensions;set local search_path=public,extensions;select no_plan();
-- Visit reminders after staff leave, and after a client texts STOP or START.
update automated_send_window set start_minute=0,end_minute=1440;
insert into auth.users(id,email,raw_user_meta_data) select ('b8000000-0000-4000-8000-00000000000'||n)::uuid,'visit-reminder-'||n||'@example.test',jsonb_build_object('first_name','Visit','last_name','Staff '||n) from generate_series(1,4)n;
update profiles set is_active=true where id::text like 'b8000000%';
insert into user_roles(user_id,role) select ('b8000000-0000-4000-8000-00000000000'||n)::uuid,r::user_role from (values(1,'ADMIN'),(2,'STAFF'),(3,'ADMIN'),(4,'ADMIN'),(1,'DVM'))v(n,r) on conflict do nothing;
insert into auth.sessions(id,user_id,created_at,updated_at) select id,id,now(),now() from auth.users where id::text like 'b8000000%';
create temp table fx(k text primary key,id uuid);grant all on fx to authenticated,service_role;
create function pg_temp.id(p text) returns uuid language sql as $$select id from fx where k=p$$;
create function pg_temp.be(p text) returns void language plpgsql as $$begin
 if p='service' then perform set_config('role','service_role',true),set_config('request.jwt.claims','{"role":"service_role"}',true);
 elsif p='owner' then perform set_config('role','postgres',true),set_config('request.jwt.claims','',true);
 else perform set_config('role','authenticated',true),set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub','b8000000-0000-4000-8000-00000000000'||p,'session_id','b8000000-0000-4000-8000-00000000000'||p)::text,true);end if;end $$;
create function pg_temp.start_next() returns communication_outbox language plpgsql as $$declare o communication_outbox;begin
 o:=claim_communication();if o.id is null then return null;end if;
 return start_communication_attempt(o.id,o.lease_token,case o.provider when 'resend' then '{"from":"verified@example.test","reply_to":"reply@example.test"}'::jsonb else '{"from":"+13035550199","provider":"cloudtalk"}' end);end $$;
create function pg_temp.queued() returns int language plpgsql as $$declare n int;begin
 perform pg_temp.be('service');n:=(queue_due_reminders(100)->>'queued')::int;perform pg_temp.be('owner');return n;end $$;
create function pg_temp.stop(k text) returns void language sql as $$
 select sms_record_opt_out_internal(communication_recipient('SMS',primary_phone),'provider_sms_stop','sms_keyword',clock_timestamp(),id,'twilio','stop-'||gen_random_uuid(),null) from clients where id=pg_temp.id(k);
 update sms_consent set opted_in=false,opted_out_at=clock_timestamp() where client_id=pg_temp.id(k)$$;
create function pg_temp.start(k text) returns boolean language sql as $$
 select sms_apply_start_keyword_internal(communication_recipient('SMS',primary_phone),clock_timestamp(),'twilio','start-'||gen_random_uuid()) from clients where id=pg_temp.id(k)$$;
-- Every message ever made for one visit, oldest first.
create function pg_temp.sent(k text) returns text language sql as $$
 select string_agg(o.channel||' '||o.state,', ' order by ar.replaces_reminder_id is not null,o.created_at,o.state) from appointment_reminders ar join reminder_outbox_links l on l.job_kind='appointment' and l.job_id=ar.id
 join communication_outbox o on o.id=l.outbox_id where ar.appointment_id=pg_temp.id('visit-'||k)$$;
create function pg_temp.due(k text) returns void language sql as $$
 update appointment_reminders set remind_at=now()-interval '1 minute' where appointment_id=pg_temp.id('visit-'||k) and status='PENDING'$$;
create function pg_temp.household(k text,n int,by_staff text default '2',agreed boolean default true) returns void language plpgsql as $$begin
 perform pg_temp.be('1');
 insert into fx select k,id from save_client(auth.uid(),null,null,'Synthetic',initcap(k),'+130355502'||n,k||'@example.test','SMS',null,null);
 if agreed then perform record_sms_consent(auth.uid(),pg_temp.id(k),'+130355502'||n,true,'WRITTEN','Synthetic written consent',null);end if;
 insert into fx select 'pet-'||k,id from save_patient(null,pg_temp.id(k),null,'Pet '||k,'Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
 perform pg_temp.visit(k,n,by_staff);end $$;
create function pg_temp.visit(k text,n int,by_staff text) returns void language plpgsql as $$begin
 perform pg_temp.be(by_staff);
 insert into fx select 'visit-'||k,id from save_appointment(auth.uid(),null,null,pg_temp.id(k),pg_temp.id('pet-'||k),now()+interval '3 days'+n*interval '2 hours',30,'Exam','SCHEDULED','b8000000-0000-4000-8000-000000000001','clinic','2619 Spruce Street, Boulder, CO',0,0,null,'',array[24]);
 perform pg_temp.be('owner');end $$;
create function pg_temp.note(k text) returns jsonb language plpgsql as $$declare r jsonb;x jsonb;begin
 perform pg_temp.be('2');r:=read_visits_without_reminder(auth.uid());perform pg_temp.be('owner');
 select coalesce((select jsonb_build_object('none',v->>'channel','why',v->>'email_blocker') from jsonb_array_elements(r->'visits')v where v->>'id'=pg_temp.id('visit-'||k)::text),
  (select jsonb_build_object('email',v->>'email') from jsonb_array_elements(r#>'{by_email,visits}')v where v->>'id'=pg_temp.id('visit-'||k)::text),'{}') into x;return x;end $$;
create function pg_temp.preview(k text) returns jsonb language plpgsql as $$declare r jsonb;begin
 perform pg_temp.be('2');select preview_appointment_reminders(auth.uid(),a.id,a.pet_id,a.version)#>'{jobs,0}' into r from appointments a where a.id=pg_temp.id('visit-'||k);perform pg_temp.be('owner');return r;end $$;

-- Staff 4 writes the wording, administrator 1 approves the rules.
insert into fx values('text-words',gen_random_uuid()),('email-words',gen_random_uuid()),('text-rule',gen_random_uuid()),('email-rule',gen_random_uuid());
select pg_temp.be('4');
select save_care_message_template(pg_temp.id('text-words'),null,'Visit text','sms',0,'{{patient_name}}: {{care_name}}',true,'Synthetic review');
select save_care_message_template(pg_temp.id('email-words'),null,'Visit email','email',0,'{{patient_name}}: {{care_name}}',true,'Synthetic review');
select pg_temp.be('1');
select save_reminder_automation_policy(pg_temp.id('text-rule'),null,'appointment','SMS',pg_temp.id('text-words'),1,'',true,'Synthetic review');
select pg_temp.be('owner');

-- A. People who left ---------------------------------------------------------
select pg_temp.household('ann',10);select pg_temp.household('bo',11);
select pg_temp.due('ann');select is(pg_temp.queued(),1,'A due text is queued');
select is((select o.created_by from communication_outbox o where client_id=pg_temp.id('ann')),'b8000000-0000-4000-8000-000000000001'::uuid,'It is sent in the name of the person who approved the rules');
update profiles set is_active=false where id in('b8000000-0000-4000-8000-000000000002','b8000000-0000-4000-8000-000000000004');
select pg_temp.be('service');select is((pg_temp.start_next()).state,'claimed','Queued before they left: it still goes out');select pg_temp.be('owner');
select ok((select first_attempt_at is not null from communication_outbox where client_id=pg_temp.id('ann')),'And was handed over');
select pg_temp.due('bo');select is(pg_temp.queued(),1,'Due after they left: it is still queued');
select pg_temp.be('service');select ok((pg_temp.start_next()).attempt_started_at is not null,'And goes out');select pg_temp.be('owner');
select pg_temp.be('1');
select is((select x->>'status' from jsonb_array_elements(read_reminder_delivery_status(auth.uid()))x where x->>'policy_id'=pg_temp.id('text-rule')::text),'on','Clinic settings does not call it stopped');
select is(read_staff_departure(auth.uid(),'b8000000-0000-4000-8000-000000000004')#>>'{reminder_wording,0,in_use}','false','Their visit wording is not on the list of things that stop');
select pg_temp.be('owner');update profiles set is_active=true where id='b8000000-0000-4000-8000-000000000002';
select pg_temp.household('cy',12);update profiles set is_active=false where id='b8000000-0000-4000-8000-000000000001';
select pg_temp.due('cy');select is(pg_temp.queued(),0,'When the approver leaves, reminders stop');
select is((select status::text from appointment_reminders where appointment_id=pg_temp.id('visit-cy')),'SKIPPED','And say so');
update profiles set is_active=true where id='b8000000-0000-4000-8000-000000000001';

-- B. STOP with no approved email wording --------------------------------------
select pg_temp.household('dee',13);
select is(pg_temp.note('dee'),'{}','A normal text reminder needs no note');
select is((pg_temp.preview('dee')->>'channel')||' '||(pg_temp.preview('dee')->>'eligibility'),'SMS eligible','The visit shows a text');
select pg_temp.stop('dee');
select is(pg_temp.note('dee'),'{"none":"SMS","why":"no_wording"}','Without approved email wording nothing goes out, and the note says why');
select pg_temp.be('1');
select save_reminder_automation_policy(pg_temp.id('email-rule'),null,'appointment','EMAIL',pg_temp.id('email-words'),1,'Your visit',true,'Synthetic review');
select pg_temp.be('owner');
-- STOP before the reminder is due.
select is(pg_temp.note('dee'),'{"email":"dee@example.test"}','With wording, the note says it goes by email');
select is(pg_temp.preview('dee')->>'channel','EMAIL','The visit shows email');
select is(pg_temp.preview('dee')->'texts_stopped','true'::jsonb,'And why');
select is(pg_temp.preview('dee')->>'eligibility','eligible','It is ready to send');
select pg_temp.due('dee');select is(pg_temp.queued(),1,'One reminder is queued');
select is(pg_temp.sent('dee'),'EMAIL pending','By email only');
select is(pg_temp.queued(),0,'Never twice');
select pg_temp.be('service');select is((pg_temp.start_next()).channel,'EMAIL','The email goes out');select pg_temp.be('owner');
select pg_temp.start('dee');select is(pg_temp.queued(),0,'START after it went out sends no text too');

-- STOP while the text is waiting in the queue.
select pg_temp.household('eve',14);select pg_temp.due('eve');select pg_temp.queued();
select is(pg_temp.sent('eve'),'SMS pending','A text waits');
select pg_temp.stop('eve');
select is(pg_temp.note('eve'),'{"email":"eve@example.test"}','The note already says email');
select is(pg_temp.queued(),1,'It is written again as an email');
select is(pg_temp.sent('eve'),'SMS failed, EMAIL pending','The text can no longer go');
insert into fx select 'eve-text',id from communication_outbox where client_id=pg_temp.id('eve') and channel='SMS';
select pg_temp.be('2');select is(read_message_problem_facts(auth.uid(),array[pg_temp.id('eve-text')])#>>'{0,written_again}','true','The stopped text is not a problem to check');
select throws_ok($$select retry_communication(auth.uid(),pg_temp.id('eve-text'))$$,'42501',null,'And cannot be sent again');
select pg_temp.be('owner');
-- START while the email waits: back to a text.
select ok(pg_temp.start('eve'),'START is accepted');
select is(pg_temp.queued(),1,'The unsent email becomes a text');
select is((select count(*) from communication_outbox where client_id=pg_temp.id('eve') and state='pending'),1::bigint,'Only one message can go');
select is((select channel from communication_outbox where client_id=pg_temp.id('eve') and state='pending'),'SMS','And it is the text');
select pg_temp.be('service');select is((pg_temp.start_next()).channel,'SMS','The text goes out');select pg_temp.be('owner');
select pg_temp.stop('eve');select is(pg_temp.queued(),0,'STOP after it went out sends no email too');

-- STOP between claiming the text and sending it.
select pg_temp.household('fay',15);select pg_temp.due('fay');select pg_temp.queued();
select pg_temp.be('service');create temp table held as select * from claim_communication();select pg_temp.be('owner');
select pg_temp.stop('fay');
select is(pg_temp.queued(),0,'A text a worker holds is left alone');
select pg_temp.be('service');select is((select (start_communication_attempt(id,lease_token,'{"from":"+13035550199","provider":"cloudtalk"}')).state from held),'failed','The last check stops the text');select pg_temp.be('owner');
select is(pg_temp.queued(),1,'Then the email is written');select is(pg_temp.sent('fay'),'SMS failed, EMAIL pending','Exactly one');
-- START between queueing the email and sending it.
select pg_temp.start('fay');
select pg_temp.be('service');select is((pg_temp.start_next()).state,'failed','The email is stopped too');select pg_temp.be('owner');
select is(pg_temp.queued(),1,'And goes as a text');
select pg_temp.be('service');select ok((pg_temp.start_next()).attempt_started_at is not null,'Which is sent');select pg_temp.be('owner');

-- STOP after the text may have gone.
select pg_temp.household('gus',16);select pg_temp.due('gus');select pg_temp.queued();
select pg_temp.be('service');select pg_temp.start_next();select pg_temp.be('owner');
update communication_outbox set state='uncertain',last_error='worker_lease_expired',lease_token=null,lease_expires_at=null where client_id=pg_temp.id('gus');
select pg_temp.stop('gus');
select is(pg_temp.queued(),0,'A text that may have been received is never followed by an email');
select is(pg_temp.sent('gus'),'SMS uncertain','It stays for a person to check');
select is(pg_temp.note('gus'),'{}','And the visit does not claim nothing went out');
select pg_temp.be('2');select is(read_message_problem_facts(auth.uid(),(select array_agg(id) from communication_outbox where client_id=pg_temp.id('gus')))#>>'{0,written_again}','false','It is still on the problem list');select pg_temp.be('owner');

-- Email not possible.
select pg_temp.household('hal',17);select pg_temp.stop('hal');
insert into communication_suppressions(channel,recipient,reason) values('EMAIL','hal@example.test','bounced');
select is(pg_temp.note('hal'),'{"none":"SMS","why":"not_allowed"}','A bounced or unsubscribed email is not used');
select pg_temp.due('hal');select is(pg_temp.queued(),0,'Nothing goes out');
select is(pg_temp.note('hal'),'{"none":"SMS","why":"not_allowed"}','The note stays after the time passed');
delete from communication_suppressions where recipient='hal@example.test';
select is(pg_temp.queued(),1,'If email becomes possible before the visit, it goes then');

-- Never agreed to texts is not a STOP.
select pg_temp.household('ivy',18,'2',false);
select is((select channel||texts_stopped from appointment_reminders where appointment_id=pg_temp.id('visit-ivy')),'EMAILfalse','Booking already uses email for them');
select is(pg_temp.note('ivy'),'{}','And no STOP is claimed');

-- Booked after a STOP: email, and START brings texts back.
select pg_temp.household('jo',19);select pg_temp.stop('jo');
update fx set k='first-'||k where k='visit-jo';select pg_temp.visit('jo',30,'2');
select is((select channel||texts_stopped from appointment_reminders where appointment_id=pg_temp.id('visit-jo')),'EMAILtrue','A visit booked after a STOP remembers why it is an email');
select is(pg_temp.note('jo'),'{"email":"jo@example.test"}','And says so');
select pg_temp.start('jo');select is(pg_temp.preview('jo')->>'channel','SMS','START brings the text back');
select pg_temp.due('jo');select is(pg_temp.queued(),1,'Once');select is(pg_temp.sent('jo'),'SMS pending','By text');

-- Handled by a person, cancelled, or no longer an active pet: nothing more is written.
select pg_temp.household('kit',20);select pg_temp.household('lou',21);select pg_temp.household('max',22);
select pg_temp.due(k) from unnest(array['kit','lou','max'])k;select is(pg_temp.queued(),3,'Three texts wait');
select pg_temp.stop(k) from unnest(array['kit','lou','max'])k;
update communication_outbox set state='failed',last_error='recipient_suppressed' where client_id=pg_temp.id('kit');
select pg_temp.be('2');select mark_message_handled(auth.uid(),gen_random_uuid(),o.id,o.revision,'Called the client') from (select (f->>'id')::uuid id,(f->>'revision')::bigint revision from jsonb_array_elements(read_message_problem_facts(auth.uid(),(select array_agg(id) from communication_outbox where client_id=pg_temp.id('kit'))))f)o;
select save_appointment(auth.uid(),a.id,a.version,a.client_id,a.pet_id,a.scheduled_at,30,'Exam','CANCELLED','b8000000-0000-4000-8000-000000000001','clinic',a.address_snapshot,0,0,null,'',array[24]) from appointments a where id=pg_temp.id('visit-lou');
select pg_temp.be('owner');update pets set deceased_at=now() where id=pg_temp.id('pet-max');
select is(pg_temp.queued(),0,'Handled, cancelled and deceased all get nothing');
select is(pg_temp.sent('kit'),'SMS failed','A reminder a person dealt with is not sent as well');
select is((select count(*) from reminder_outbox_links l join appointment_reminders ar on ar.id=l.job_id join communication_outbox o on o.id=l.outbox_id where o.state<>'failed' and l.job_kind='appointment'
 group by ar.appointment_id,ar.remind_at having count(*)>1),null,'No reminder ever has two messages that went or could go');
select ok(not exists(select 1 from pg_proc where proname in('client_texts_stopped_internal','visit_reminder_wording_ready_internal','visit_email_blocker_internal','visit_reminder_channel_internal','move_visit_reminders_internal','appointment_reminder_texts_stopped')
 and (has_function_privilege('authenticated',oid,'EXECUTE') or has_function_privilege('service_role',oid,'EXECUTE') or has_function_privilege('anon',oid,'EXECUTE'))),'The new rules are internal');
select * from finish();rollback;
