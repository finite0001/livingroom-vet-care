begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

-- 1. Client records are not deleted directly, by any signed-in role.
create temp table kept(t text primary key);
insert into kept values('messages'),('message_attachments'),('call_logs'),('voicemail_messages'),('client_files'),('outbound_message_attempts'),('payment_links');
select ok(not has_table_privilege(role,'public.'||t,'DELETE') and not has_table_privilege(role,'public.'||t,'TRUNCATE'),role||' cannot delete from '||t)
 from kept cross join unnest(array['anon','authenticated','service_role']) role order by t,role;
select ok(not has_table_privilege('service_role','public.'||t,'DELETE'),'Server workers cannot delete from '||t) from unnest(array['lab_results','pet_vaccinations','consent_submissions']) t;
select ok(not has_function_privilege(role,'public.apply_retention_policies()','EXECUTE'),role||' cannot run the old age-based clean-up') from unnest(array['anon','authenticated','service_role']) role;
select is((select array_agg(conrelid::regclass::text) from pg_constraint where contype='f' and confrelid='public.pets'::regclass and confdeltype not in('a','r')),null,'Removing a pet can never remove or detach its records');
select is((select array_agg(tablename||': '||policyname) from pg_policies where schemaname='public' and tablename in(select t from kept) and cmd in('DELETE','ALL')),null,'No delete rule remains on those records');
select is((select array_agg(policyname) from pg_policies where schemaname='storage' and tablename='objects' and cmd in('DELETE','ALL') and roles && array['authenticated','anon','public']::name[] and coalesce(qual,'') ~ '(client-files|message-attachments|voicemails)'),null,'No signed-in delete rule remains on their stored files');
select ok(has_table_privilege('authenticated','public.'||t,'SELECT') and has_table_privilege('authenticated','public.'||t,'INSERT') and has_table_privilege('service_role','public.'||t,'INSERT'),t||' can still be read and added to') from unnest(array['messages','message_attachments','call_logs','voicemail_messages','client_files']) t;
select ok(has_table_privilege('authenticated','public.'||t,'DELETE'),'Staff screens can still remove '||t) from unnest(array['client_notes','surveys','message_templates']) t;

insert into auth.users(id,email,raw_user_meta_data) values('9d200000-0000-4000-8000-000000000001','alerts-admin@example.test','{}');
update public.profiles set is_active=true,full_name='Synthetic Alerts' where id='9d200000-0000-4000-8000-000000000001';
insert into public.user_roles(user_id,role) values('9d200000-0000-4000-8000-000000000001','ADMIN') on conflict do nothing;
create temp table fx(k text primary key,id uuid);
grant all on fx to authenticated;
create function pg_temp.id(key text) returns uuid language sql as $$select id from fx where k=key$$;
grant execute on all functions in schema pg_temp to authenticated,service_role;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"9d200000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into fx select k,id from (values('texting','Texting','+13035550421'),('calm','Calm','+13035550422'),('mailing','Mailing','+13035550423'),('subject','Subject','+13035550424'),('both','Both','+13035550425')) v(k,name,phone)
 cross join lateral public.save_client(auth.uid(),null,null,'Synthetic',name,phone,'alerts-'||v.k||'@example.test','SMS',null,null) c;
reset role;
insert into public.client_files(client_id,file_name,file_path,file_size) values(pg_temp.id('calm'),'synthetic.pdf','synthetic/kept.pdf',1);
set local role authenticated;
select throws_ok($$delete from public.client_files where file_path='synthetic/kept.pdf'$$,'42501',null,'An administrator cannot delete a client file record');
reset role;

-- 2. The word list. tests/public-discovery/privacy-and-support.test.ts checks the same phrases in the browser version.
-- flagged:start
select ok(public.message_mentions_self_harm(body),format('%L is noticed',body)) from unnest(array[
 'I want to kill myself','I''ve been thinking about suicide','I feel suicidal since she passed','I don''t want to live without him',
 'I don’t want to be here anymore','I just want to die','I want to die. My dog was everything','I want to die my dog was everything','I''m going to end my life','I wish I was dead',
 'i cant go on without her','I have nothing left to live for','I''ve got no reason to live','Everyone is better off without me','I''d be better off dead','I am better off dead',
 'I might start harming myself','thinking of hurting myself','thoughts of self-harm','STOP texting me. I want to end my own life']) body;
-- flagged:end
-- ordinary:start
select ok(not public.message_mentions_self_harm(body),format('%L is ordinary',body)) from unnest(array[
 '','I think my dog is dying','We need to put her to sleep','I don''t want him to die in pain','I want him to die peacefully at home',
 'He doesn''t want to live like this','My cat keeps hurting herself','I hurt myself lifting my dog, can you come to us?','Do you offer euthanasia at home?',
 'I want to end her suffering','The killer whale toy broke','She has no reason to live in pain','Can I take my life jacket off the dog?','I want to die my hair before the visit']) body;
-- ordinary:end
select ok(not public.message_mentions_self_harm(null),'No text is ordinary');
select ok(not has_function_privilege(role,f,'EXECUTE'),role||' cannot call '||f) from unnest(array['anon','authenticated','service_role']) role
 cross join unnest(array['public.message_mentions_self_harm(text)','public.raise_self_harm_for_staff(uuid,timestamptz)']) f;

-- 3. Texts.
create function pg_temp.text_in(p_msg text,p_from text,p_body text,p_event text default 'first') returns boolean language sql as $$
 select public.ingest_cloudtalk_event('ev-'||p_event||p_msg,'message.received',now(),jsonb_build_object('id',p_msg,'channel','sms','external_number',p_from,'internal_number',jsonb_build_object('number_e164','+17207646677'),'body',p_body)) $$;
create function pg_temp.notes(key text) returns text language sql as $$
 select string_agg(m.content,'|' order by m.created_at,m.id) from public.messages m join public.conversations c on c.id=m.conversation_id
 where c.client_id=pg_temp.id(key) and m.is_internal and m.sender_type='SYSTEM' $$;
create function pg_temp.marks(key text) returns text language sql as $$select priority::text||' '||case when is_read then 'read' else 'unread' end from public.conversations where client_id=pg_temp.id(key) and status='ACTIVE'$$;
create function pg_temp.note() returns text language sql as $$select 'This person may be thinking about harming themselves. Read their message and call them now. They can call or text 988 at any time. If they are in immediate danger, call 911.'::text$$;
create temp table before_queue as select (select count(*) from public.communication_outbox) outbox,(select count(*) from public.outbound_deliveries) deliveries;
grant execute on all functions in schema pg_temp to authenticated,service_role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select pg_temp.text_in('sh-text','+13035550421','I do not want to live without him');
select pg_temp.text_in('sh-calm','+13035550422','We think it is time to put her to sleep');
select pg_temp.text_in('sh-both','+13035550425','Stop texting me. I want to die');
select pg_temp.text_in('sh-unknown','+13035550499','I want to kill myself');
select pg_temp.text_in('sh-text','+13035550421','I do not want to live without him','again');
reset role;
select is(pg_temp.marks('texting'),'URGENT unread','The text is raised as urgent and unread');
select is(pg_temp.notes('texting'),pg_temp.note(),'One note says what to do, and a repeat adds none');
select is(pg_temp.marks('calm'),'NORMAL unread','A message about a pet is not raised');
select is(pg_temp.notes('calm'),null,'and adds no note');
select is(pg_temp.marks('both'),'URGENT unread','Both concerns raise one conversation');
select ok(pg_temp.notes('both') like 'This client may be asking us to stop texting.%|'||pg_temp.note(),'The self-harm note comes last, so the inbox previews it');
select is((select review_reason from public.communication_inbound where resource_id='message:sh-unknown'),'Unknown or shared sender. Urgent: this person may be thinking about harming themselves','An unknown number is marked in the review list');

-- 4. Emails, through the steps the mail worker uses.
create function pg_temp.email_in(p_key text,p_from text,p_subject text,p_body text) returns void language plpgsql as $$
declare e uuid;token uuid:=gen_random_uuid();
begin
 insert into public.communication_provider_events(provider,event_id,event_type,resource_id,payload_hash,metadata,state,lease_token,lease_expires_at)
 values('agentmail','ev-'||p_key,'inbound',p_key,repeat('a',64),'{}','claimed',token,now()+interval '5 minutes') returning id into e;
 perform public.complete_inbound_communication(e,token,p_from,'practice@example.test',p_subject,p_body,null,null,array[]::text[],'[]'::jsonb,now());
end $$;
select pg_temp.email_in('sh-mail','alerts-mailing@example.test','Juniper','I have nothing left to live for');
select pg_temp.email_in('sh-subject','alerts-subject@example.test','I want to die','Please call');
select pg_temp.email_in('sh-mail-unknown','nobody@example.test','I feel suicidal','Please call');
select pg_temp.email_in('sh-mail-ordinary','nobody2@example.test','Booking','Can you visit on Tuesday?');
select is(pg_temp.marks('mailing')||pg_temp.notes('mailing'),'URGENT unread'||pg_temp.note(),'An email is raised the same way');
select is(pg_temp.marks('subject')||pg_temp.notes('subject'),'URGENT unread'||pg_temp.note(),'So is one that says it only in the subject');
select is((select review_reason from public.communication_inbound where resource_id='sh-mail-unknown'),'Unknown or shared sender. Urgent: this person may be thinking about harming themselves','An unknown email address is marked in the review list');
select is((select review_reason from public.communication_inbound where resource_id='sh-mail-ordinary'),'Unknown or shared sender','An ordinary one is not');

-- 5. Nothing goes to the client, and staff see it without opening the conversation.
select is((select row(count(*),(select count(*) from public.outbound_deliveries))::text from public.communication_outbox),(select row(outbox,deliveries)::text from before_queue),'No reply or notification is queued');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"9d200000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is((select count(*) from public.list_inbox_workspace(p_priority=>'URGENT',p_read=>'unread') where client_id in(select id from fx)),4::bigint,'The inbox lists each under urgent and unread');
reset role;
select * from finish();
rollback;
