begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

insert into auth.users(id,email,raw_user_meta_data) values
 ('c1000000-0000-4000-8000-000000000001','details-admin@example.test','{"first_name":"Details","last_name":"Admin"}'),
 ('c1000000-0000-4000-8000-000000000002','details-staff@example.test','{"first_name":"Details","last_name":"Staff"}'),
 ('c1000000-0000-4000-8000-000000000003','details-second@example.test','{"first_name":"Second","last_name":"Admin"}');
update public.profiles set is_active=true where id::text like 'c1000000%';
insert into public.user_roles(user_id,role) values
 ('c1000000-0000-4000-8000-000000000001','ADMIN'),('c1000000-0000-4000-8000-000000000002','STAFF'),
 ('c1000000-0000-4000-8000-000000000003','ADMIN') on conflict do nothing;

create temp table fx(kind text primary key,value jsonb);
grant all on fx to authenticated,anon;
insert into fx select 'start',definition from public.clinic_details_versions where version=1;
create function pg_temp.sign_in(p_user text) returns void language sql as $$
 select set_config('request.jwt.claims',json_build_object('sub',p_user,'role','authenticated')::text,true)
$$;
create function pg_temp.save(p_id text,p_expected integer,p_path text[] default null,p_value jsonb default null,p_reason text default 'Synthetic change')
returns jsonb language sql as $$
 select public.save_clinic_details(auth.uid(),p_id::uuid,p_expected,
  case when p_path is null then value else jsonb_set(value,p_path,p_value,true) end,p_reason) from fx where kind='start'
$$;

-- Starting details
select is((select count(*) from public.clinic_details_versions),1::bigint,'One starting version');
select is((select value->>'legal_name' from fx),'','The legal name waits for an administrator');
select is((select actor_id from public.clinic_details_versions where version=1),null,'No person is credited with the starting version');
select throws_ok($$insert into public.clinic_details_versions(id,version,definition,reason) values(gen_random_uuid(),2,'{}','No person')$$,'23514',null,'Every later version names a person');

-- Nothing is reachable without the functions.
select ok(not has_table_privilege(r,'public.clinic_details_versions',p),r||' cannot '||p||' versions')
 from unnest(array['anon','authenticated','service_role'])r,unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'])p;
select ok((select relrowsecurity from pg_class where oid='public.clinic_details_versions'::regclass),'Row-level security is on');
select ok(not has_function_privilege('anon',f,'EXECUTE'),'Anonymous cannot call '||f) from unnest(array[
 'public.read_clinic_details(uuid)','public.save_clinic_details(uuid,uuid,integer,jsonb,text)','public.clinic_details_at(timestamptz)',
 'public.validate_clinic_details(jsonb)','public.read_price_permissions(uuid)','public.save_price_permission(uuid,uuid,uuid,integer,boolean,text)',
 'public.read_reminder_delivery_status(uuid)','public.read_staff_departure(uuid,uuid)','public.can_change_prices(uuid)','public.has_price_grant(uuid)'])f;
select ok(not has_function_privilege('authenticated',f,'EXECUTE'),'Private: '||f) from unnest(array[
 'public.validate_clinic_details(jsonb)','public.clinic_settings_actor(uuid,boolean)','public.can_change_prices(uuid)',
 'public.has_price_grant(uuid)','public.require_price_permission(uuid)','public.native_estpub_practice_issued(jsonb)'])f;

-- The website sees the public facts and nothing else.
set local role anon;
select is(array(select jsonb_object_keys(public.public_clinic_details()) order by 1),
 array['address','email','emergency_instructions','legal_name','name','opening','phone','version'],'Only public facts reach the website');
select is(public.public_clinic_details()->>'name','The Living Room Vet','The website reads the client-facing name');
select throws_ok($$select * from public.clinic_details_versions$$,'42501',null,'Anonymous table read is refused');
select throws_ok($$select public.read_clinic_details('c1000000-0000-4000-8000-000000000001')$$,'42501',null,'Anonymous staff read is refused');

set local role authenticated;
select pg_temp.sign_in('c1000000-0000-4000-8000-000000000002');
select is(public.read_clinic_details(auth.uid())#>>'{current,actor_name}','Starting details','Staff can read the details');
select throws_ok($$select pg_temp.save('c1200000-0000-4000-8000-000000000001',1)$$,'42501','Administrator access required','Staff cannot save');
select throws_ok($$select public.read_clinic_details('c1000000-0000-4000-8000-000000000001')$$,'42501',null,'The named person must be the signed-in person');

select pg_temp.sign_in('c1000000-0000-4000-8000-000000000001');
select is(pg_temp.save('c1200000-0000-4000-8000-000000000001',1,'{phone}','"(303) 555-0100"')->>'version','2','An administrator saves version 2');
select is(pg_temp.save('c1200000-0000-4000-8000-000000000001',1,'{phone}','"(303) 555-0100"')->>'version','2','Repeating the same save returns version 2');
select is(jsonb_array_length(public.read_clinic_details(auth.uid())->'history'),2,'A repeated save adds no version');
select throws_ok($$select pg_temp.save('c1200000-0000-4000-8000-000000000001',1,'{phone}','"(303) 555-0101"')$$,'23514',null,'A used id cannot carry other details');
select throws_ok($$select pg_temp.save('c1200000-0000-4000-8000-000000000001',1,'{phone}','"(303) 555-0100"','Other reason')$$,'23514',null,'A used id cannot carry another reason');
select pg_temp.sign_in('c1000000-0000-4000-8000-000000000003');
select throws_ok($$select pg_temp.save('c1200000-0000-4000-8000-000000000001',1,'{phone}','"(303) 555-0100"')$$,'23514',null,'Another administrator cannot replay the save');
select throws_ok($$select pg_temp.save('c1200000-0000-4000-8000-000000000002',1,'{name}','"Other"')$$,'PT409',null,'A stale save is refused');
select throws_ok($$select pg_temp.save('c1200000-0000-4000-8000-000000000002',null)$$,'PT409',null,'A missing expected version is refused');
select throws_ok($$select pg_temp.save('c1200000-0000-4000-8000-000000000002',2,null,null,' ')$$,'23514',null,'A reason is required');
select throws_ok($$select pg_temp.save(null,2)$$,'23514',null,'An id is required');
select is(public.public_clinic_details()->>'phone','(303) 555-0100','One save reaches the website read');
select is(public.read_clinic_details(auth.uid())#>>'{history,1,definition,phone}',(select value->>'phone' from fx),'History keeps the earlier phone');

select throws_ok(format($$select pg_temp.save('c1200000-0000-4000-8000-000000000003',2,%L,%L)$$,c.path,c.value),'23514',null,c.label)
from (values
 ('{surprise}','1','Unknown field'),('{address,country}','"US"','Unknown address field'),('{opening,boarding}','{}','Unknown opening'),
 ('{name}','""','Empty name'),('{name}','" Padded"','Padded name'),('{name}','null','Missing name'),('{name}','"Two\nlines"','Name on two lines'),
 ('{legal_name}','null','Legal name not text'),
 ('{phone}','"3035550100"','Unformatted phone'),('{phone}','"(103) 555-0100"','Impossible area code'),
 ('{email}','"clinic at example"','Not an email'),('{email}','"a@b"','Email without a full domain'),
 ('{address,state}','"Colorado"','Long state'),('{address,postal_code}','"8030"','Short ZIP'),('{address,street}','""','Empty street'),
 ('{emergency_instructions}','""','Empty emergency instructions'),
 ('{opening,clinic,status}','"closed"','Unknown opening status'),('{opening,clinic,target}','""','Planned opening without a target'),
 ('{opening,clinic}','{"status":"open"}','Opening without a target field')) c(path,value,label);
select is(pg_temp.save('c1200000-0000-4000-8000-000000000003',2,'{opening,clinic}','{"status":"open","target":""}')->>'version','3','An open stage needs no target');

-- Reprints use the details of the document's own date.
select is(public.clinic_details_at('2020-01-01')->>'version','1','Older documents use the first version');
select is(public.clinic_details_at((public.read_clinic_details(auth.uid())#>>'{history,1,created_at}')::timestamptz)->>'phone','(303) 555-0100','A document keeps the details of its date');
select is(public.clinic_details_at(null),public.public_clinic_details(),'Without a date, the current details');

reset role;
select throws_ok($$update public.clinic_details_versions set reason='Rewritten'$$,'23514',null,'History cannot be edited');
select throws_ok($$delete from public.clinic_details_versions$$,'23514',null,'History cannot be deleted');
select throws_ok($$truncate public.clinic_details_versions$$,'23514',null,'History cannot be emptied');
select is((select count(*) from public.audit_logs where table_name='clinic_details_versions' and user_id='c1000000-0000-4000-8000-000000000001'),1::bigint,'The save is in the audit log');

update public.profiles set is_active=false where id='c1000000-0000-4000-8000-000000000003';
set local role authenticated;
select throws_ok($$select pg_temp.save('c1200000-0000-4000-8000-000000000004',3)$$,'42501',null,'A deactivated administrator cannot save');
select throws_ok($$select public.read_clinic_details(auth.uid())$$,'42501',null,'A deactivated administrator cannot read');
reset role;
select * from finish();
rollback;
