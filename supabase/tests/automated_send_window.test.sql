begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

select is((select row(start_minute,end_minute)::text from public.automated_send_window),'(480,1260)','Automated reminders go out 8am to 9pm Denver');
select throws_ok($$insert into public.automated_send_window(start_minute,end_minute) values(0,1440)$$,'23505',null,'There is one window');
select ok(not has_table_privilege('authenticated','public.automated_send_window','UPDATE') and not has_table_privilege('service_role','public.automated_send_window','UPDATE'),'The window has no direct writes');

update public.communication_sms_provider_setting set provider='twilio';
insert into auth.users(id,email,raw_user_meta_data) values('9c300000-0000-4000-8000-000000000001','window-staff@example.test','{}');
update public.profiles set is_active=true where id='9c300000-0000-4000-8000-000000000001';
insert into public.user_roles(user_id,role) values('9c300000-0000-4000-8000-000000000001','STAFF'),('9c300000-0000-4000-8000-000000000001','ADMIN') on conflict do nothing;
create temp table fx(k text primary key,id uuid);
grant all on fx to authenticated,service_role;
create function pg_temp.id(key text) returns uuid language sql as $$select id from fx where k=key$$;
-- A one-minute window half a day away is always closed; the full day is always open.
create function pg_temp.window(p_open boolean) returns void language sql security definer as $$
 update public.automated_send_window set (start_minute,end_minute)=(select case when p_open then 0 else m end,case when p_open then 1440 else m+1 end
  from (select ((extract(hour from l)*60+extract(minute from l))::integer+720)%1440 m from (select clock_timestamp() at time zone 'America/Denver' l) t) x) $$;
create function pg_temp.attempt() returns text language sql as $$
 select state from public.start_communication_attempt(pg_temp.id('box'),(select lease_token from public.communication_outbox where id=pg_temp.id('box')),'{"from":"verified@example.test","reply_to":"reply@example.test"}') $$;
grant execute on all functions in schema pg_temp to authenticated,service_role;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"9c300000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into fx select 'client',id from public.save_client(auth.uid(),null,null,'Synthetic','Window','+13035550331','window-client@example.test','EMAIL',null,null);
insert into fx select 'pet',id from public.save_patient(null,pg_temp.id('client'),null,'Juniper','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx values('wording','9c310000-0000-4000-8000-000000000001'),('policy','9c320000-0000-4000-8000-000000000001');
select public.save_care_message_template(pg_temp.id('wording'),null,'Reviewed lab reminder','email',0,'{{patient_name}}: {{care_name}} due {{due_date}}',true,'Synthetic review');
select public.save_reminder_automation_policy(pg_temp.id('policy'),null,'lab','EMAIL',pg_temp.id('wording'),1,'Lab reminder',true,'Synthetic enable');
select public.save_patient_lab_order(gen_random_uuid(),pg_temp.id('pet'),null,jsonb_build_object('test_name','Synthetic lab','status','planned','reminders_enabled',true,'due_date',(now() at time zone 'America/Denver')::date),'');
reset role;
select pg_temp.window(false);
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((public.queue_due_reminders(25)->>'queued')::integer,1,'The reminder is queued');
reset role;
insert into fx select 'box',outbox_id from public.reminder_outbox_links where job_kind='care';
set local role service_role;
select is((select id from public.claim_communication()),pg_temp.id('box'),'The worker claims it');
select is(pg_temp.attempt(),'pending','A lab reminder outside the window waits');
reset role;
select is((select count(*) from public.communication_attempts where outbox_id=pg_temp.id('box')),0::bigint,'Nothing reaches the provider');
select ok((select eligible_at>clock_timestamp() from public.care_delivery_deferrals where outbox_id=pg_temp.id('box')),'It has a next send time');
set local role service_role;
select is((select id from public.claim_communication()),null::uuid,'The worker leaves it alone until then');
reset role;
select pg_temp.window(true);
update public.care_delivery_deferrals set eligible_at=clock_timestamp()-interval '1 second' where outbox_id=pg_temp.id('box');
set local role service_role;
select is((select id from public.claim_communication()),pg_temp.id('box'),'It is claimed once the window opens');
select is(pg_temp.attempt(),'claimed','It is sent inside the window');
select public.finish_communication_attempt(pg_temp.id('box'),(select lease_token from public.communication_outbox where id=pg_temp.id('box')),'uncertain',null,'Synthetic');

-- A message a person writes is never held.
reset role;
select pg_temp.window(false);
delete from fx where k='box';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"9c300000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into fx values('request',gen_random_uuid());
select public.prepare_message_request(auth.uid(),pg_temp.id('request'),'fixture:window',(select id from public.conversations where client_id=pg_temp.id('client') and status='ACTIVE'),'EMAIL','window-client@example.test','Hello','A person wrote this','{}');
insert into fx select 'box',id from public.enqueue_communication(auth.uid(),pg_temp.id('request'),(select id from public.conversations where client_id=pg_temp.id('client') and status='ACTIVE'),'EMAIL','window-client@example.test','Hello','A person wrote this');
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select id from public.claim_communication()),pg_temp.id('box'),'A staff message is claimed');
select is(pg_temp.attempt(),'claimed','A staff message goes out at any hour');
reset role;
select * from finish();
rollback;
