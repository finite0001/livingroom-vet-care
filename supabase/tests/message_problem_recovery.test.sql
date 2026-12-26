begin;create extension if not exists pgtap with schema extensions;set local search_path=public,extensions;select no_plan();
update automated_send_window set start_minute=0,end_minute=1440;
insert into auth.users(id,email,raw_user_meta_data) values('b7000000-0000-4000-8000-000000000001','problem-admin@example.test','{"first_name":"Problem","last_name":"Admin"}'),('b7000000-0000-4000-8000-000000000002','problem-staff@example.test','{"first_name":"Problem","last_name":"Staff"}');
update profiles set is_active=true where id::text like 'b7000000%';
insert into user_roles(user_id,role) values('b7000000-0000-4000-8000-000000000001','ADMIN'),('b7000000-0000-4000-8000-000000000001','DVM'),('b7000000-0000-4000-8000-000000000002','STAFF') on conflict do nothing;
create temp table fx(k text primary key,id uuid);grant all on fx to authenticated,service_role;
create function pg_temp.id(p text) returns uuid language sql as $$select id from fx where k=p$$;
create function pg_temp.be(p text) returns void language plpgsql as $$begin
 if p='service' then perform set_config('role','service_role',true),set_config('request.jwt.claims','{"role":"service_role"}',true);
 elsif p='owner' then perform set_config('role','postgres',true);
 else perform set_config('role','authenticated',true),set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub','b7000000-0000-4000-8000-00000000000'||p)::text,true);end if;end $$;
-- The dispatcher's own steps, for whichever message is next.
create function pg_temp.dispatch() returns text language plpgsql as $$declare o communication_outbox;begin
 o:=claim_communication();if o.id is null then return 'nothing';end if;
 return (start_communication_attempt(o.id,o.lease_token,'{"from":"verified@example.test","reply_to":"reply@example.test"}')).state;end $$;
create function pg_temp.rename_pet(p text,n text) returns void language sql as $$
 select save_patient(id,client_id,version,n,'Dog',null,null,'unknown',null,'unknown','unknown',null,archived_at,deceased_at) from pets where id=pg_temp.id(p)$$;
create function pg_temp.lab(k text,pet text) returns void language sql as $$
 with n as(insert into fx values(k,gen_random_uuid()) returning id)
 select save_patient_lab_order(id,pg_temp.id(pet),null,jsonb_build_object('test_name','Synthetic '||k,'status','planned','reminders_enabled',true,'due_date',(now() at time zone 'America/Denver')::date),'') from n$$;
create function pg_temp.leaf(k text) returns care_reminder_jobs language sql as $$
 select * from care_reminder_jobs j where source_id=pg_temp.id(k) and not exists(select 1 from care_reminder_jobs n where n.replaces_job_id=j.id)$$;

select pg_temp.be('1');
insert into fx select 'client',id from save_client(auth.uid(),null,null,'Synthetic','First Household','+13035550141','first-household@example.test','EMAIL',null,null);
insert into fx select 'other-client',id from save_client(auth.uid(),null,null,'Synthetic','Second Household','+13035550142','second-household@example.test','EMAIL',null,null);
insert into fx select 'pet',id from save_patient(null,pg_temp.id('client'),null,'Juniper','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx select 'pet2',id from save_patient(null,pg_temp.id('client'),null,'Clover','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx values('wording',gen_random_uuid()),('policy',gen_random_uuid());
select save_care_message_template(pg_temp.id('wording'),null,'Reviewed lab wording','email',0,'{{patient_name}}: {{care_name}} due {{due_date}}',true,'Synthetic review');
select save_reminder_automation_policy(pg_temp.id('policy'),null,'lab','EMAIL',pg_temp.id('wording'),1,'Reviewed care reminder',true,'Synthetic review');

-- Renamed before the send: written again once, with the new name.
select pg_temp.lab('lab-a','pet');
select pg_temp.be('service');
select is((queue_due_reminders()->>'queued')::int,1,'A due reminder is queued');
select pg_temp.be('1');select pg_temp.rename_pet('pet','Maple');
select pg_temp.be('service');
select is((queue_due_reminders()->>'queued')::int,0,'Nothing is written again while the old message could still be claimed');
select is(pg_temp.dispatch(),'failed','The old message is refused at the last check');
select is((queue_due_reminders()->>'queued')::int,1,'The reminder is written again');
select is((queue_due_reminders()->>'queued')::int,0,'Only once');
select pg_temp.be('owner');
select is((select o.body from pg_temp.leaf('lab-a') j join communication_outbox o on o.request_id=j.id),'Maple: Synthetic lab-a due '||(now() at time zone 'America/Denver')::date,'With the current name');
select is((select count(*) from care_reminder_jobs where source_id=pg_temp.id('lab-a')),2::bigint,'The stopped reminder stays as history');
insert into fx select 'old-a',outbox_id from reminder_outbox_links l join care_reminder_jobs j on j.id=l.job_id where j.source_id=pg_temp.id('lab-a') and j.replaces_job_id is null;
select throws_ok($$insert into care_reminder_jobs select (jsonb_populate_record(j,jsonb_build_object('id',gen_random_uuid()))).* from care_reminder_jobs j where j.source_id=pg_temp.id('lab-a') and j.replaces_job_id is not null$$,'23505',null,'The database itself refuses a second replacement');
select pg_temp.be('2');
select is(read_message_problem_facts(auth.uid(),array[pg_temp.id('old-a')])->0->>'written_again','true','The old message is known to be written again');
select pg_temp.be('service');
select is(pg_temp.dispatch(),'claimed','The new message passes every sending check');
select pg_temp.be('owner');insert into fx select 'sent-a',id from communication_outbox where state='claimed';
select pg_temp.be('service');
select finish_communication_attempt(pg_temp.id('sent-a'),(select lease_token from communication_outbox where id=pg_temp.id('sent-a')),'uncertain',null,'Synthetic unknown');
select pg_temp.be('1');select pg_temp.rename_pet('pet','Willow');
select pg_temp.be('service');
select is((queue_due_reminders()->>'queued')::int,0,'A reminder that may have been sent is never written again');
select throws_ok($$select enqueue_care_reminder(gen_random_uuid(),'lab',pg_temp.id('lab-a'),99,pg_temp.id('wording'),1)$$,'PT409',null,'A changed care item is still refused');

-- A pet that died or was archived gets nothing, before or after the rename.
select pg_temp.be('1');select pg_temp.lab('lab-b','pet');
select pg_temp.be('service');select queue_due_reminders();
select pg_temp.be('1');select pg_temp.rename_pet('pet','Hazel');
select pg_temp.be('service');select pg_temp.dispatch();
select pg_temp.be('owner');update pets set archived_at=now() where id=pg_temp.id('pet');
select pg_temp.be('service');select is((queue_due_reminders()->>'queued')::int,0,'An archived pet gets nothing');
select pg_temp.be('owner');update pets set archived_at=null where id=pg_temp.id('pet');
select pg_temp.be('service');select is((queue_due_reminders()->>'queued')::int,0,'Restoring it does not send the old reminder');
select pg_temp.be('owner');select is((pg_temp.leaf('lab-b')).patient_change,'inactive','And the reason is recorded');

-- A reminder stopped before anyone recorded what changed is left for a person.
select pg_temp.be('1');select pg_temp.lab('lab-c','pet');
select pg_temp.be('service');select queue_due_reminders();
select pg_temp.be('1');select pg_temp.rename_pet('pet','Aspen');
select pg_temp.be('service');select pg_temp.dispatch();
select pg_temp.be('owner');update care_reminder_jobs set patient_change=null where source_id=pg_temp.id('lab-c');
select pg_temp.be('service');select is((queue_due_reminders()->>'queued')::int,0,'An unclear older case is not written again');
select pg_temp.be('2');
insert into fx select 'old-c',l.outbox_id from reminder_outbox_links l join care_reminder_jobs j on j.id=l.job_id where j.source_id=pg_temp.id('lab-c');
select is(read_message_problem_facts(auth.uid(),array[pg_temp.id('old-c')])->0->>'written_again','false','So it stays on the problem list');

-- A new household. Transfers are refused today, so the guard is lifted here only to prove the rule.
select pg_temp.be('1');select pg_temp.lab('lab-d','pet2');
select pg_temp.be('service');select queue_due_reminders();
select pg_temp.be('owner');alter table pets disable trigger pets_version;
update pets set client_id=pg_temp.id('other-client') where id=pg_temp.id('pet2');alter table pets enable trigger pets_version;
select pg_temp.be('service');
select is(pg_temp.dispatch(),'failed','The previous household is never sent the old message');
select is((queue_due_reminders()->>'queued')::int,1,'The reminder is written again');
select pg_temp.be('owner');
select is((select array_agg(o.recipient) from pg_temp.leaf('lab-d') j join communication_outbox o on o.request_id=j.id),array['second-household@example.test'],'Only to the current household');
select is((select count(*) from communication_outbox where client_id=pg_temp.id('client') and body like 'Clover%' and state<>'failed'),0::bigint,'Nothing is waiting for the previous household');
-- The new household's own refusal still counts.
select pg_temp.be('1');select pg_temp.rename_pet('pet2','Clover Two');select pg_temp.be('service');select pg_temp.dispatch();
select pg_temp.be('1');select suppress_communication(auth.uid(),'EMAIL','second-household@example.test','Synthetic');
select pg_temp.be('service');
select is(queue_due_reminders()->>'blocked','1','A suppressed address blocks the new reminder too');

-- A recurring plan: a rename writes it again. A new household waits for a veterinarian first.
select pg_temp.be('1');
insert into fx select 'pet3',id from save_patient(null,pg_temp.id('client'),null,'Fern','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx select k,gen_random_uuid() from unnest(array['default','plan','plan-wording','plan-policy']) k;
select save_recurring_care_template(gen_random_uuid(),pg_temp.id('default'),null,'{"care_key":"synthetic-recovery","name":"Synthetic care","care_kind":"custom","interval_amount":1,"interval_unit":"days","anchor_mode":"completed_care","month_end":"clamp","active":true,"review_note":"Synthetic"}');
select save_patient_care_plan(gen_random_uuid(),pg_temp.id('plan'),pg_temp.id('pet3'),null,jsonb_build_object('template_id',pg_temp.id('default'),'template_version',1,'name','Synthetic care','interval_amount',1,'interval_unit','days','anchor_mode','completed_care','month_end','clamp',
 'anchor_on',(clock_timestamp() at time zone 'America/Denver')::date-1,'due_on',(clock_timestamp() at time zone 'America/Denver')::date,'status','current','reminders_enabled',true,'override_reason','','review_note','Synthetic','replace_anchor_evidence',false));
select save_care_message_template(pg_temp.id('plan-wording'),null,'Synthetic plan wording','email',0,'{{patient_name}}: {{care_name}} due {{due_date}}',true,'Synthetic review');
select save_care_plan_delivery_policy(gen_random_uuid(),pg_temp.id('plan-policy'),null,jsonb_build_object('channel','EMAIL','message_template_id',pg_temp.id('plan-wording'),'message_template_version',1,'subject','Synthetic care','enabled',true,'review_note','Synthetic','start_minute',0,'end_minute',1440));
select pg_temp.be('service');select is((queue_due_reminders()->>'queued')::int,1,'A recurring reminder is queued');
select pg_temp.be('1');select pg_temp.rename_pet('pet3','Ivy');
select pg_temp.be('service');select pg_temp.dispatch();
select is((queue_due_reminders()->>'queued')::int,1,'A rename writes it again once');
select is((queue_due_reminders()->>'queued')::int,0,'And not twice');
select pg_temp.be('owner');
select ok((select j.replaces_job_id is not null and j.rendered_body like 'Ivy:%' and j.source_version=2 from pg_temp.leaf('plan') j),'Tied to the stopped one, with the current name');
alter table pets disable trigger pets_version;update pets set client_id=pg_temp.id('other-client') where id=pg_temp.id('pet3');alter table pets enable trigger pets_version;
select pg_temp.be('service');select pg_temp.dispatch();
select is((queue_due_reminders()->>'queued')::int,0,'A new household gets nothing until the plan is reviewed');

-- Mark handled.
select pg_temp.be('2');
insert into fx values('mark',gen_random_uuid());
create function pg_temp.mark(p_request uuid,p_box text,p_revision bigint,p_reason text) returns jsonb language sql as $$select mark_message_handled(auth.uid(),p_request,pg_temp.id(p_box),p_revision,p_reason)$$;
create function pg_temp.rev(p text) returns bigint language sql as $$select revision from communication_outbox where id=pg_temp.id(p)$$;
create temp table before as select * from communication_outbox;
select throws_ok($$select pg_temp.mark(gen_random_uuid(),'sent-a',pg_temp.rev('sent-a'),'   ')$$,'23514',null,'A reason is required');
select throws_ok($$select pg_temp.mark(gen_random_uuid(),'sent-a',pg_temp.rev('sent-a')-1,'Called')$$,'PT409',null,'A message that changed must be checked again');
select throws_ok($$select mark_message_handled('b7000000-0000-4000-8000-000000000001',gen_random_uuid(),pg_temp.id('sent-a'),pg_temp.rev('sent-a'),'Called')$$,'42501',null,'Nobody can mark for someone else');
select lives_ok($$select pg_temp.mark(pg_temp.id('mark'),'sent-a',pg_temp.rev('sent-a'),' Called the client ')$$,'Any active staff member can mark an uncertain message');
select lives_ok($$select pg_temp.mark(pg_temp.id('mark'),'sent-a',pg_temp.rev('sent-a'),'Called the client')$$,'The same request is safe to repeat');
select throws_ok($$select pg_temp.mark(pg_temp.id('mark'),'sent-a',pg_temp.rev('sent-a'),'Other words')$$,'23505',null,'But not with different words');
select throws_ok($$select pg_temp.mark(gen_random_uuid(),'sent-a',pg_temp.rev('sent-a'),'Me too')$$,'PT409',null,'Only one person marks each state');
select ok(not exists((select * from communication_outbox except select * from before) union all (select * from before except select * from communication_outbox)),'Marking changes no message');
select is(read_message_problem_facts(auth.uid(),array[pg_temp.id('sent-a')])->0->>'handled','true','It counts as handled');
select is((read_handled_messages(auth.uid())#>'{items,0}')-'handled_at'::text,jsonb_build_object('id',pg_temp.id('mark'),'outbox_id',pg_temp.id('sent-a'),'reason','Called the client','handled_by','Problem Staff','unchanged',true),'Who and why are kept');
select throws_ok('select * from message_problem_reviews','42501',null,'The record is read only through its own list');
select pg_temp.be('owner');
select throws_ok('update message_problem_reviews set reason=$$x$$','23514',null,'It cannot be rewritten');
select throws_ok('delete from message_problem_reviews','23514',null,'Or removed');
update communication_outbox set state='failed' where id=pg_temp.id('sent-a');
update communication_outbox set state='uncertain' where id=pg_temp.id('sent-a');
select pg_temp.be('2');
select is(read_message_problem_facts(auth.uid(),array[pg_temp.id('sent-a')])->0->>'handled','false','A later change brings the message back, even to the same state');
select is(read_handled_messages(auth.uid())#>>'{items,0,unchanged}','false','And the handled list says it moved on');
select lives_ok($$select pg_temp.mark(gen_random_uuid(),'sent-a',pg_temp.rev('sent-a'),'Called again')$$,'It can be handled again');
select is(jsonb_array_length(read_handled_messages(auth.uid(),null,null,1)->'items'),1,'The list is paged');
select is(read_handled_messages(auth.uid(),null,null,1)->>'has_more','true','And says when there is more');

-- New notes and addenda.
insert into fx values('note-request',gen_random_uuid()),('closed-request',gen_random_uuid()),('addendum-request',gen_random_uuid());
create function pg_temp.note(p_request text,p_text text) returns uuid language sql as $$
 select id from save_new_clinical_encounter(pg_temp.id(p_request),pg_temp.id('pet2'),'2026-12-01T17:00:00Z','clinic','',p_text,'','Synthetic assessment','Synthetic plan')$$;
insert into fx select 'note',pg_temp.note('note-request','Seen today');
select is(pg_temp.note('note-request','Seen today'),pg_temp.id('note'),'Sending the same save again returns the same note');
select is((select count(*) from clinical_encounters where pet_id=pg_temp.id('pet2')),1::bigint,'There is one note');
select throws_ok($$select pg_temp.note('note-request','Different')$$,'23505',null,'One request cannot save two texts');
select is(settle_clinical_save(pg_temp.id('note-request'))->>'encounter_id',pg_temp.id('note')::text,'A lost reply can be looked up');
select is(settle_clinical_save(pg_temp.id('closed-request'))->>'encounter_id',null,'A save that never arrived is closed');
select throws_ok($$select pg_temp.note('closed-request','Late copy')$$,'PT409',null,'So its late copy is refused');
select throws_ok($$select save_new_clinical_addendum(pg_temp.id('addendum-request'),pg_temp.id('note'),'Too early')$$,'23514',null,'An addendum still needs a signed note');
select pg_temp.be('1');
select throws_ok($$select pg_temp.note('note-request','Seen today')$$,'23505',null,'Another person cannot reuse the request');
select sign_clinical_encounter(pg_temp.id('note'),1);
insert into fx select 'addendum',id from save_new_clinical_addendum(pg_temp.id('addendum-request'),pg_temp.id('note'),'Correction');
select is((select id from save_new_clinical_addendum(pg_temp.id('addendum-request'),pg_temp.id('note'),'Correction')),pg_temp.id('addendum'),'An addendum is saved once');
select is((select count(*) from clinical_addenda where encounter_id=pg_temp.id('note')),1::bigint,'There is one addendum');
select throws_ok($$select pg_temp.note('note-request','Seen today')$$,'23505',null,'Signing changes nothing about who owns the request');
select pg_temp.be('owner');
select ok(not exists(select 1 from clinical_save_requests r where to_jsonb(r)::text ~ 'Seen|Correction'),'No clinical text is kept with the request');
update profiles set is_active=false where id='b7000000-0000-4000-8000-000000000002';
select pg_temp.be('2');
select throws_ok($$select pg_temp.note('note-request','Seen today')$$,'42501',null,'Former staff cannot save');
select throws_ok('select read_handled_messages(auth.uid())','42501',null,'Or read the handled list');

-- Scheduled jobs.
select pg_temp.be('owner');
create function pg_temp.job(p text) returns jsonb language plpgsql as $$declare j jsonb;begin perform pg_temp.be('1');
 select x into j from jsonb_array_elements(operations_scheduler_jobs()->'jobs') x where x->>'job'=p;perform pg_temp.be('owner');return j;end $$;
delete from net._http_response where id in(-7001,-7002,-7003);
insert into scheduler_job_runs(id,job,url_path,request_id,requested_at) values
 ('b7000000-0000-4000-8000-0000000000a1','queue-reminders','/x',-7001,now()+interval '1 minute'),('b7000000-0000-4000-8000-0000000000a2','process-inbound','/x',-7002,now()+interval '1 minute'),('b7000000-0000-4000-8000-0000000000a3','queue-invoice-reminders','/x',-7003,now()+interval '1 minute');
insert into net._http_response(id,status_code,content_type,headers,content,timed_out,error_msg) values(-7001,203,null,null,null,false,null),(-7002,200,null,null,null,false,null),(-7003,500,null,null,null,false,null);
select scheduler_reconcile();
select is((select string_agg(outcome,',' order by run_id) from scheduler_job_results where run_id::text like 'b7000000%'),'disabled,ok,failed','Switched off is stored as its own outcome');
select lives_ok($$with r as(insert into scheduler_job_runs(job,url_path,requested_at) values('dispatch-outbox','/x',now()+interval '1 minute') returning id) insert into scheduler_job_results(run_id,outcome,status_code) select id,'ok',203 from r$$,'Earlier rows remain valid');
select is(pg_temp.job('queue-reminders')->>'outcome','disabled','Operations shows it');
select is(pg_temp.job('dispatch-outbox')->>'outcome','ok','Earlier rows are read back unchanged');
select is(pg_temp.job('queue-invoice-reminders')->>'outcome','disabled','Invoice reminders are off until the practice turns them on');
insert into invoice_reminder_policies select (jsonb_populate_record(null::invoice_reminder_policies,jsonb_build_object('id',gen_random_uuid(),'version',1000,'actor_id','b7000000-0000-4000-8000-000000000001','definition','{"enabled":true}'::jsonb,'created_at',now()))).*;
select is(pg_temp.job('queue-invoice-reminders')->>'outcome','failed','Once on, their failures show');
select is(pg_temp.job('reconcile-operational-tasks')->>'outcome','disabled','Task checks are off until turned on');
select is(pg_temp.job('workforce-hourly')-'requested_at'::text,'{"job":"workforce-hourly","outcome":"disabled","status_code":null,"cadence_seconds":3600,"reconciliation_run_id":null,"error_message":null,"stale":false}'::jsonb,'A paused workforce job is off, not late');
select cron.alter_job(jobid,active:=true) from cron.job where jobname='workforce-hourly';
delete from cron.job_run_details where jobid in(select jobid from cron.job where jobname in('workforce-hourly','purge-expired-email-payloads'));
select is(pg_temp.job('workforce-hourly'),null,'Turned on and never run is reported as missing');
insert into cron.job_run_details(jobid,runid,database,username,command,status,return_message,start_time,end_time)
 select jobid,900000000+jobid,'postgres','postgres',command,case jobname when 'workforce-hourly' then 'failed' else 'succeeded' end,E'ERROR:  synthetic\nDETAIL: hidden',now()-case jobname when 'workforce-hourly' then interval '1 hour' else interval '4 days' end,now() from cron.job where jobname in('workforce-hourly','purge-expired-email-payloads');
select is(pg_temp.job('workforce-hourly')->>'outcome','failed','A failed database job shows');
select is(pg_temp.job('workforce-hourly')->>'error_message','ERROR:  synthetic','With its first line only');
select is(pg_temp.job('purge-expired-email-payloads')->>'stale','true','Email cleanup is overdue after three missed days');
select ok(pg_temp.job('scheduler-reconcile') is null or pg_temp.job('scheduler-reconcile')->>'cadence_seconds'='60','The result recorder is watched too');
select is(invoice_reminder_hour_internal('2026-12-01T16:00:00Z'),true,'9 am in Denver counts');
select is(invoice_reminder_hour_internal('2026-12-02T00:00:00Z'),false,'5 pm does not');
select pg_temp.be('2');
select throws_ok('select operations_scheduler_jobs()','42501',null,'Only administrators read the jobs');
select * from finish();rollback;
