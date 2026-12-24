begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

-- Opt-out words survive punctuation, spacing and case.
select is(public.sms_keyword(word),'STOP',format('%L opts out',word)) from unnest(array[
 'STOP.','stop!','"Stop"','  STOP , ','Stop 🙏','stopall','STOP ALL','unsubscribe.','Cancel.','cancel?','end','Quit!!',
 'REVOKE','revoke.','OPTOUT','opt out','Opt-Out','opt  out.',E'opt\nout']) word;
-- Resume and help words are unchanged: only the bare word counts.
select is(public.sms_keyword('YES'),'START','YES still resumes');
select is(public.sms_keyword(' start '),'START','START still resumes');
select is(public.sms_keyword('unstop'),'START','UNSTOP still resumes');
select is(public.sms_keyword(word),null,format('%L is an ordinary reply',word)) from unnest(array[
 'yes.','Yes!','start.','help!','Yes please','Start please','stop by at 3?','Can we cancel Tuesday?','weekend','','...']) word;
select is(public.sms_keyword('help'),'HELP','HELP is unchanged');

-- Sentences that sound like an opt-out are noticed, not acted on.
select ok(public.sms_sounds_like_opt_out(body),format('%L is noticed',body)) from unnest(array[
 'stop texting me','Please stop texting me!','Please stop','stop please','Don''t text me again','Don’t text me','do not message me',
 'Quit sending me messages','stop sending these texts','no more texts please','unsubscribe me','Please unsubscribe','take me off your list',
 'remove me from this list','I want to opt out','cancel these texts','Stop contacting me']) body;
select ok(not public.sms_sounds_like_opt_out(body),format('%L is ordinary',body)) from unnest(array[
 'Can we stop by at 3? Text me','Please cancel our appointment on Tuesday','She stopped eating','Should I stop the meds?','Text me when done',
 'Please text me the time','I got your message, thank you','STOP','YES','',null]) body;

insert into auth.users(id,email,raw_user_meta_data) values('9c200000-0000-4000-8000-000000000001','optout-staff@example.test','{}');
update public.profiles set is_active=true,full_name='Synthetic Opt Out' where id='9c200000-0000-4000-8000-000000000001';
insert into public.user_roles(user_id,role) values('9c200000-0000-4000-8000-000000000001','STAFF') on conflict do nothing;
create temp table fx(k text primary key,id uuid);
grant all on fx to authenticated;
create function pg_temp.id(key text) returns uuid language sql as $$select id from fx where k=key$$;
-- Receiving a text also files it in the household's conversation or the review queue.
create function pg_temp.receive(p_msg text,p_from text,p_body text,p_event text default 'first') returns boolean language sql as $$
 select public.ingest_cloudtalk_event('ev-'||p_event||p_msg,'message.received',now(),jsonb_build_object('id',p_msg,'channel','sms','external_number',p_from,'internal_number',jsonb_build_object('number_e164','+17207646677'),'body',p_body)) $$;
create function pg_temp.notes(key text) returns text language sql as $$
 select string_agg(m.content,'|' order by m.created_at,m.id) from public.messages m join public.conversations c on c.id=m.conversation_id
 where c.client_id=pg_temp.id(key) and m.is_internal and m.sender_type='SYSTEM' $$;
create function pg_temp.priority(key text) returns text language sql as $$select priority::text from public.conversations where client_id=pg_temp.id(key) and status='ACTIVE'$$;
grant execute on all functions in schema pg_temp to authenticated,service_role;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"9c200000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into fx select 'visiting',id from public.save_client(auth.uid(),null,null,'Synthetic','Visiting','+13035550321','optout-visiting@example.test','SMS',null,null);
insert into fx select 'idle',id from public.save_client(auth.uid(),null,null,'Synthetic','Idle','+13035550322','optout-idle@example.test','SMS',null,null);
insert into fx select 'asking',id from public.save_client(auth.uid(),null,null,'Synthetic','Asking','+13035550323','optout-asking@example.test','SMS',null,null);
insert into fx select 'shared1',id from public.save_client(auth.uid(),null,null,'Synthetic','Shared One','+13035550324','optout-shared1@example.test','SMS',null,null);
insert into fx select 'shared2',id from public.save_client(auth.uid(),null,null,'Synthetic','Shared Two','+13035550324','optout-shared2@example.test','SMS',null,null);
insert into fx select 'pet',id from public.save_patient(null,pg_temp.id('visiting'),null,'Juniper','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx select 'sharedpet',id from public.save_patient(null,pg_temp.id('shared1'),null,'Poppy','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
select public.record_sms_consent(auth.uid(),pg_temp.id('visiting'),'+13035550321',true,'WRITTEN','Synthetic signed form',null);
select public.record_sms_consent(auth.uid(),pg_temp.id('asking'),'+13035550323',true,'WRITTEN','Synthetic signed form',null);
select public.save_appointment(auth.uid(),null,null,pg_temp.id('visiting'),pg_temp.id('pet'),'2099-01-10T16:00:00Z',30,'Exam','SCHEDULED',auth.uid(),'clinic','2619 Spruce Street, Boulder, CO',0,0,null,null,array[48]);
select public.save_appointment(auth.uid(),null,null,pg_temp.id('shared1'),pg_temp.id('sharedpet'),'2099-01-10T18:00:00Z',30,'Exam','SCHEDULED',auth.uid(),'clinic','2619 Spruce Street, Boulder, CO',0,0,null,null,array[48]);
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select lives_ok($$select pg_temp.receive('oo-cancel','+13035550321','Cancel.')$$,'CANCEL arrives');
select lives_ok($$select pg_temp.receive('oo-idle','+13035550322','CANCEL')$$,'CANCEL without a visit arrives');
select lives_ok($$select pg_temp.receive('oo-ask','+13035550323','Please stop texting me')$$,'A sentence arrives');
select lives_ok($$select pg_temp.receive('oo-shared','+13035550324','cancel')$$,'CANCEL from a shared number arrives');
select lives_ok($$select pg_temp.receive('oo-unknown','+13035550399','stop texting me')$$,'A sentence from an unknown number arrives');
reset role;

select ok(public.communication_is_suppressed('SMS','+13035550321',pg_temp.id('visiting')),'CANCEL stays an opt-out');
select is(pg_temp.priority('visiting'),'URGENT','CANCEL with an upcoming visit is raised to staff');
select is(pg_temp.notes('visiting'),'This client texted CANCEL, which stops our texts to them. They have a visit on Sat, Jan 10 at 9:00 AM. Call to ask if they also want to cancel it.','The alert says what happened and what to do');
select is((select status::text from public.appointments where client_id=pg_temp.id('visiting')),'SCHEDULED','The visit itself is not cancelled');
select ok(public.communication_is_suppressed('SMS','+13035550322',pg_temp.id('idle')),'CANCEL without a visit still opts out');
select is(pg_temp.priority('idle'),'NORMAL','No visit, no alert');
select is(pg_temp.notes('idle'),null,'No visit, no note');
select ok(not public.communication_is_suppressed('SMS','+13035550323',pg_temp.id('asking')),'A sentence is never auto-suppressed');
select is(pg_temp.priority('asking'),'URGENT','A sentence that sounds like an opt-out is raised to staff');
select is(pg_temp.notes('asking'),'This client may be asking us to stop texting. Read their message. If so, turn off texts under SMS consent on their page.','Staff are told what to check');
select is((select review_reason from public.communication_inbound where resource_id='message:oo-shared'),'Unknown or shared sender. Texted CANCEL and has an upcoming visit','A shared number is flagged in review');
select is((select review_reason from public.communication_inbound where resource_id='message:oo-unknown'),'Unknown or shared sender. May be asking us to stop texting','An unknown number is flagged in review');

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select pg_temp.receive('oo-cancel','+13035550321','Cancel.','again');
-- The retained Twilio path uses the same words.
select is((select consent_action from public.record_inbound_sms('+13035550323','+17207646677','Opt-out.','SM-oo-twilio')),'OPTED_OUT','Twilio path shares the opt-out words');
reset role;
select is((select count(*) from public.messages m join public.conversations c on c.id=m.conversation_id where c.client_id=pg_temp.id('visiting') and m.sender_type='SYSTEM'),1::bigint,'A replay adds no second alert');
select ok(not has_function_privilege(role,'public.sms_sounds_like_opt_out(text)','EXECUTE'),role||' cannot call the classifier') from unnest(array['anon','authenticated','service_role']) role;
select * from finish();
rollback;
