begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();
-- FIXTURE_BEGIN: synthetic vet (DVM) and an inactive user.
insert into auth.users(id,email,raw_user_meta_data) values('a9290000-0000-4000-8000-000000000001','procedures-vet@example.test','{}');
update public.profiles set is_active=true where id in ('a9290000-0000-4000-8000-000000000001');
insert into public.user_roles(user_id,role) values('a9290000-0000-4000-8000-000000000001','DVM') on conflict do nothing;

-- Seeded reference catalog: 101 rows, all defaults off, valid species.
select is((select count(*)::integer from public.procedures),101,'Reference catalog is fully seeded');
select is((select count(*)::integer from public.procedures where provided),0,'No procedure is provided by default');
select is((select count(*)::integer from public.procedures where species not in ('dog','cat','both')),0,'Species values are constrained');
select is((select count(*)::integer from public.procedures where category not in ('wellness','vaccines','diagnostics','urgent_care','surgery','dental','laser','euthanasia')),0,'Categories are constrained');

-- Direct writes are not available to any role; only select plus the RPC.
select throws_ok($$insert into public.procedures(category,name,species) values('surgery','Synthetic procedure','both')$$,'42501',null,'Direct insert denied');
select throws_ok($$update public.procedures set provided=true$$,'42501',null,'Direct update denied');
select throws_ok($$delete from public.procedures$$,'42501',null,'Direct delete denied');

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"a9290000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is((select count(*)::integer from public.procedures),101,'Active staff can read the catalog');

-- Staff toggle the provided flag; version increments; optimistic concurrency.
select is((select version from public.procedures order by sort_order limit 1),1,'Seeded version starts at 1');
select is((to_jsonb(public.set_procedure_provided((select id from public.procedures order by sort_order limit 1),true,1))->>'provided'),'true','Staff can mark a procedure provided');
select is((to_jsonb(public.set_procedure_provided((select id from public.procedures order by sort_order limit 1),true,2))->>'version')::integer,3,'Toggle bumps version each save');
select throws_ok($$select public.set_procedure_provided((select id from public.procedures order by sort_order limit 1),false,1)$$,'40001',null,'Stale version conflicts');
select throws_ok($$select public.set_procedure_provided(null,true,1)$$,'23514',null,'Null procedure id rejected');
select throws_ok($$select public.set_procedure_provided((select id from public.procedures order by sort_order limit 1),true,0)$$,'23514',null,'Zero version rejected');
select lives_ok($$select public.set_procedure_provided((select id from public.procedures order by sort_order limit 1),false,3)$$,'Untoggle returns to unprovided');

-- Non-staff and anonymous callers are denied.
set local role anon;
select throws_ok($$select * from public.procedures$$,'42501','permission denied for table procedures','Anonymous read denied');
select throws_ok($$select public.set_procedure_provided((select id from public.procedures order by sort_order limit 1),true,1)$$,'42501','permission denied for function set_procedure_provided','Anonymous RPC denied');
reset role;
select * from finish();
rollback;
