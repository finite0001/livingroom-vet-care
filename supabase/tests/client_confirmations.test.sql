begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

insert into auth.users(id,email,raw_user_meta_data) values
('9c100000-0000-4000-8000-000000000001','confirm-staff@example.test','{}'),
('9c100000-0000-4000-8000-000000000002','confirm-inactive@example.test','{}');
update public.profiles set is_active=true,full_name='Synthetic Front Desk' where id='9c100000-0000-4000-8000-000000000001';
update public.profiles set is_active=false where id='9c100000-0000-4000-8000-000000000002';
insert into public.user_roles(user_id,role) values('9c100000-0000-4000-8000-000000000001','STAFF') on conflict do nothing;

create temp table fx(k text primary key,id uuid);
grant all on fx to authenticated;
create function pg_temp.id(key text) returns uuid language sql as $$select id from fx where k=key$$;
create function pg_temp.save(p_version integer,p_at timestamptz,p_status public.appointment_status,p_notes text default null) returns public.appointments language sql as $$
 select public.save_appointment(auth.uid(),pg_temp.id('visit'),p_version,pg_temp.id('client'),pg_temp.id('pet'),p_at,30,'Exam',p_status,auth.uid(),'clinic','2619 Spruce Street, Boulder, CO',0,0,null,p_notes,array[48,24]) $$;
create function pg_temp.latest() returns public.appointment_client_confirmations language sql as $$
 select c from public.appointment_client_confirmations c where appointment_id=pg_temp.id('visit') order by version desc limit 1 $$;
grant execute on all functions in schema pg_temp to authenticated;

select ok(not has_table_privilege('authenticated','public.appointment_client_confirmations','INSERT')
 and not has_table_privilege('authenticated','public.appointment_client_confirmations','UPDATE')
 and not has_table_privilege('authenticated','public.appointment_client_confirmations','DELETE')
 and not has_table_privilege('service_role','public.appointment_client_confirmations','INSERT')
 and not has_table_privilege('anon','public.appointment_client_confirmations','SELECT'),'Client confirmations have no direct table writes');
select ok(has_function_privilege('authenticated','public.record_client_confirmation(uuid,uuid,integer,integer,boolean,text)','EXECUTE')
 and not has_function_privilege('anon','public.record_client_confirmation(uuid,uuid,integer,integer,boolean,text)','EXECUTE')
 and not has_function_privilege('service_role','public.record_client_confirmation(uuid,uuid,integer,integer,boolean,text)','EXECUTE'),'Only signed-in callers reach the write path');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"9c100000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into fx select 'client',id from public.save_client(auth.uid(),null,null,'Synthetic','Confirm','+13035550311','confirm-client@example.test','EMAIL',null,null);
insert into fx select 'pet',id from public.save_patient(null,pg_temp.id('client'),null,'Juniper','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx select 'visit',id from public.save_appointment(auth.uid(),null,null,pg_temp.id('client'),pg_temp.id('pet'),now()+interval '10 days',30,'Exam','SCHEDULED',auth.uid(),'clinic','2619 Spruce Street, Boulder, CO',0,0,null,null,array[48,24]);

select throws_ok($$select public.record_client_confirmation('9c100000-0000-4000-8000-000000000002',pg_temp.id('visit'),1,0,true,'phone')$$,'42501',null,'A caller cannot record as someone else');
select throws_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),2,0,true,'phone')$$,'PT409',null,'A stale visit version is refused');
select throws_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),1,1,true,'phone')$$,'PT409',null,'A stale confirmation version is refused');
select throws_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),1,0,true,'telepathy')$$,'23514',null,'How the client confirmed must be a known way');
select throws_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),1,0,true,null)$$,'23514',null,'How the client confirmed is required');
select throws_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),1,0,false)$$,'23514',null,'Nothing to undo before a confirmation');

select lives_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),1,0,true,'phone')$$,'Staff record that the client confirmed');
select is((pg_temp.latest()).confirmed,true,'The visit is client-confirmed');
select is((pg_temp.latest()).method,'phone','How is kept');
select is((pg_temp.latest()).recorded_by,'9c100000-0000-4000-8000-000000000001'::uuid,'Who is kept');
select ok((pg_temp.latest()).recorded_at is not null,'When is kept');
select is((select status::text||'/'||version from public.appointments where id=pg_temp.id('visit')),'SCHEDULED/1','Client confirmation never checks the visit in or revises it');
select is((select count(*) from public.appointment_reminders where appointment_id=pg_temp.id('visit') and status='PENDING'),2::bigint,'Reminders are untouched');
select throws_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),1,1,true,'text')$$,'23514',null,'An already confirmed visit is not confirmed twice');

select lives_ok($$select pg_temp.save(1,(select scheduled_at from public.appointments where id=pg_temp.id('visit')),'SCHEDULED','Gate code changed')$$,'Editing notes');
select is((pg_temp.latest()).confirmed,true,'An edit that keeps the time keeps the confirmation');

select lives_ok($$select pg_temp.save(2,now()+interval '11 days','SCHEDULED')$$,'Moving the visit');
select is((pg_temp.latest()).confirmed,false,'A new time clears the confirmation');
select is((pg_temp.latest()).cleared_reason,'visit_changed','The record says why it was cleared');
select is((pg_temp.latest()).version,2,'The earlier confirmation stays in the history');
select lives_ok($$select pg_temp.save(3,now()+interval '10 days','SCHEDULED')$$,'Moving it back');
select is((pg_temp.latest()).confirmed,false,'Moving back does not revive the old confirmation');

select lives_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),4,2,true,'text')$$,'The client confirms the new time');
select lives_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),4,3,false)$$,'Staff undo a mistake');
select is((pg_temp.latest()).cleared_reason,'undone','Undo is recorded, not erased');
select is((select count(*) from public.appointment_client_confirmations where appointment_id=pg_temp.id('visit')),4::bigint,'Every step is kept');
select lives_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),4,4,true,'in_person')$$,'Confirmed again');

select lives_ok($$select pg_temp.save(4,(select scheduled_at from public.appointments where id=pg_temp.id('visit')),'CONFIRMED')$$,'Check in');
select is((pg_temp.latest()).confirmed,true,'Check-in keeps the client confirmation');
select throws_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),5,5,false)$$,'23514',null,'Only a booked visit can change its client confirmation');
select throws_ok($$delete from public.appointment_client_confirmations$$,'42501',null,'Staff cannot delete history');

reset role;
select throws_ok($$update public.appointment_client_confirmations set method='email'$$,'23514',null,'History is append-only even for the owner');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"9c100000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select is((select count(*) from public.appointment_client_confirmations),0::bigint,'Inactive staff cannot read confirmations');
select throws_ok($$select public.record_client_confirmation(auth.uid(),pg_temp.id('visit'),5,5,true,'phone')$$,'42501',null,'Inactive staff cannot record one');
reset role;
select * from finish();
rollback;
