begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

insert into auth.users(id,email,raw_user_meta_data) values
 ('c2000000-0000-4000-8000-000000000001','price-admin@example.test','{"first_name":"Price","last_name":"Admin"}'),
 ('c2000000-0000-4000-8000-000000000002','price-staff@example.test','{"first_name":"Front","last_name":"Desk"}'),
 ('c2000000-0000-4000-8000-000000000003','price-vet@example.test','{"first_name":"Sample","last_name":"Vet"}');
update public.profiles set is_active=true where id::text like 'c2000000%';
insert into public.user_roles(user_id,role) values
 ('c2000000-0000-4000-8000-000000000001','ADMIN'),('c2000000-0000-4000-8000-000000000002','STAFF'),
 ('c2000000-0000-4000-8000-000000000003','DVM') on conflict do nothing;
create temp table fx(kind text primary key,id uuid,version integer);
grant all on fx to authenticated;
create function pg_temp.sign_in(p_user integer) returns void language sql as $$
 select set_config('request.jwt.claims',json_build_object('sub','c2000000-0000-4000-8000-'||lpad(p_user::text,12,'0'),'role','authenticated')::text,true)
$$;
create function pg_temp.product(p_kind text) returns uuid language sql as $$select id from fx where kind=p_kind$$;
-- Saves a product again with chosen changes.
create function pg_temp.edit(p_kind text,p_changes jsonb) returns integer language sql as $$
 select (public.save_catalog_product(c.id,c.version,coalesce(p_changes->>'name',c.name),coalesce(p_changes->>'kind',c.kind),coalesce(p_changes->>'maker',c.manufacturer),coalesce(p_changes->>'unit',c.unit),
  coalesce((p_changes->>'price')::bigint,c.unit_price_cents),coalesce((p_changes->>'active')::boolean,c.active))).version
 from public.catalog_products c where c.id=pg_temp.product(p_kind)
$$;
create function pg_temp.permit(p_id text,p_staff integer,p_expected integer,p_granted boolean,p_reason text default 'Synthetic approval') returns jsonb language sql as $$
 select public.save_price_permission(auth.uid(),p_id::uuid,('c2000000-0000-4000-8000-'||lpad(p_staff::text,12,'0'))::uuid,p_expected,p_granted,p_reason)
$$;

-- These functions are the only way in.
select ok(not has_any_column_privilege(r,'public.catalog_products',p),r||' cannot '||p||' the catalog directly')
 from unnest(array['anon','authenticated','service_role'])r,unnest(array['INSERT','UPDATE'])p;
select set_eq($$select p.proname::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname not in('pg_catalog','information_schema','extensions','pg_temp') and n.nspname !~ '^pg_'
 and p.prosrc ~* '(insert\s+into|update|merge\s+into)\s+(only\s+)?(public\.)?catalog_products'$$,
 array['create_inventory_product','save_catalog_product'],'No other function writes a catalog price');
select ok(not has_table_privilege(r,'public.price_permission_versions',p),r||' cannot '||p||' permissions')
 from unnest(array['anon','authenticated','service_role'])r,unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'])p;

set local role authenticated;
select pg_temp.sign_in(1);
insert into fx select 'exam',id from public.save_catalog_product(null,null,'Synthetic exam','service','','visit',7500,true);
insert into fx select 'drug',id from public.create_inventory_product('c2100000-0000-4000-8000-000000000001','Synthetic tablets','medication','Maker','tablet',150);
select is(public.read_price_permissions(auth.uid())->>'can_change_prices','true','An administrator can change prices');

-- Ordinary staff and vets
select pg_temp.sign_in(3);
select throws_ok(format($$select pg_temp.edit(%L,'{"price":1}')$$,k),'42501','Only an administrator, or someone an administrator has approved, can change prices','A vet cannot change the price of the '||k) from unnest(array['exam','drug'])k;
select pg_temp.sign_in(2);
select throws_ok(format($$select pg_temp.edit(%L,'{"price":1}')$$,k),'42501','Only an administrator, or someone an administrator has approved, can change prices','Staff cannot change the price of the '||k) from unnest(array['exam','drug'])k;
select is(public.read_price_permissions(auth.uid()),'{"can_change_prices":false,"staff":null}'::jsonb,'Staff see only their own answer');
select throws_ok($$select public.save_catalog_product(null,null,'Free exam','service','','visit',0,true)$$,'42501',null,'Staff cannot add a service, even at no price');
select throws_ok($$select public.save_catalog_product(null,null,'New drug','medication','','tablet',100,true)$$,'42501',null,'Staff cannot add a priced item');
select throws_ok($$select public.create_inventory_product(gen_random_uuid(),'New drug','medication','','tablet',100)$$,'42501',null,'Staff cannot add a priced stock item');
select throws_ok($$select public.create_inventory_product(gen_random_uuid(),'New service','service','','visit',0)$$,'42501',null,'Staff cannot add a service from stock');
select throws_ok($$select public.configure_catalog_source_item(auth.uid(),(select id from public.catalog_source_items limit 1),gen_random_uuid(),'From list','medication','','tablet',100)$$,'42501',null,'Catalog setup follows the same rule');
select throws_ok($$select pg_temp.edit('exam','{"name":"Synthetic surgery"}')$$,'42501',null,'Staff cannot rename a priced service');
select throws_ok($$select pg_temp.edit('exam','{"active":false}')$$,'42501',null,'Staff cannot retire a service');
select throws_ok($$select pg_temp.edit('drug','{"unit":"bottle"}')$$,'23514','Product kind and stock unit are immutable','Staff cannot change what a price buys');
select throws_ok($$select pg_temp.edit('drug','{"kind":"service"}')$$,'23514','Product kind and stock unit are immutable','Staff cannot turn an item into a service');
select throws_ok($$select public.save_procedure_billing_review(auth.uid(),gen_random_uuid(),(select id from public.procedures where provided limit 1),1,null,'included',null,null,'Make it free')$$,'42501',null,'Staff cannot decide what a procedure bills');
select throws_ok($$select pg_temp.permit('c2200000-0000-4000-8000-000000000001',2,0,true)$$,'42501','Administrator access required','Staff cannot approve themselves');

-- Daily work continues. Receiving stock never writes a price; it only runs on a
-- signed-in API connection, so it cannot be called from this file.
select is(pg_temp.edit('drug','{"name":"Synthetic tablets 5 mg","maker":"New maker"}'),2,'Staff can describe a stock item while its price stays');
select is((select unit_price_cents from public.catalog_products where id=pg_temp.product('drug')),150::bigint,'The price is untouched');
select lives_ok($$insert into fx select 'unpriced',id from public.create_inventory_product('c2100000-0000-4000-8000-000000000002','Synthetic new arrival','medication','','vial',0)$$,'Staff can add an arriving item without a price');
select throws_ok($$select public.create_inventory_product('c2100000-0000-4000-8000-000000000002','Synthetic new arrival','medication','','vial',900)$$,'23514',null,'A repeated add cannot slip in a price');
insert into fx select 'client',id from public.save_client(auth.uid(),null,null,'Price','Household','+13035550177','price-client@example.test','EMAIL',null,null);
insert into fx select 'invoice',id from public.create_billing_invoice('c2400000-0000-4000-8000-000000000001',pg_temp.product('client'));
select is((public.add_invoice_service(gen_random_uuid(),pg_temp.product('invoice'),null,pg_temp.product('exam'),1)).unit_price_cents,7500::bigint,'Staff can put a priced service on an invoice');
select lives_ok($$select public.issue_billing_invoice(id,version) from public.billing_invoices where id=pg_temp.product('invoice')$$,'Staff can issue the invoice');
select throws_ok($$select public.credit_billing_invoice(gen_random_uuid(),pg_temp.product('invoice'),500,'Synthetic goodwill')$$,'42501',null,'A credit still needs an administrator');

select ok((select prosrc from pg_proc where oid='public.receive_inventory(uuid,uuid,uuid,text,date,text,numeric,text)'::regprocedure) !~* 'price','Receiving stock does not touch prices');

-- Approval
select pg_temp.sign_in(1);
select is(pg_temp.permit('c2200000-0000-4000-8000-000000000002',2,0,true)->>'version','1','An administrator approves one person');
select is(pg_temp.permit('c2200000-0000-4000-8000-000000000002',2,0,true)->>'version','1','Repeating the approval changes nothing');
select throws_ok($$select pg_temp.permit('c2200000-0000-4000-8000-000000000002',2,0,false)$$,'23514',null,'A used id cannot carry another answer');
select throws_ok($$select pg_temp.permit('c2200000-0000-4000-8000-000000000003',2,0,false)$$,'PT409',null,'A stale change is refused');
select throws_ok($$select pg_temp.permit('c2200000-0000-4000-8000-000000000003',2,1,true)$$,'23514',null,'The same answer twice is refused');
select throws_ok($$select pg_temp.permit('c2200000-0000-4000-8000-000000000003',1,0,true)$$,'23514',null,'Administrators need no approval');
select throws_ok($$select pg_temp.permit('c2200000-0000-4000-8000-000000000003',9,0,true)$$,'23514',null,'An unknown person cannot be approved');
select throws_ok($$select pg_temp.permit('c2200000-0000-4000-8000-000000000003',3,0,true,'')$$,'23514',null,'An approval needs a reason');
select is((select x->>'granted' from jsonb_array_elements(public.read_price_permissions(auth.uid())->'staff')x where x->>'id'='c2000000-0000-4000-8000-000000000002'),'true','The administrator sees who is approved');
select pg_temp.sign_in(2);
select is(public.read_price_permissions(auth.uid())->>'can_change_prices','true','The approved person sees it');
select is(pg_temp.edit('exam','{"price":8000}'),2,'The approved person can change a price');
select is(pg_temp.edit('unpriced','{"price":900}'),2,'and can price a new arrival');
select throws_ok($$select pg_temp.permit('c2200000-0000-4000-8000-000000000004',3,0,true)$$,'42501',null,'but cannot approve others');
select lives_ok($$select public.create_inventory_product('c2100000-0000-4000-8000-000000000003','Synthetic priced','medication','','vial',100)$$,'The approved person can add a priced item');
select pg_temp.sign_in(1);
select is(pg_temp.permit('c2200000-0000-4000-8000-000000000005',2,1,false,'Moved role')->>'granted','false','The approval can be withdrawn');
select pg_temp.sign_in(2);
select throws_ok($$select pg_temp.edit('exam','{"price":1}')$$,'42501',null,'Withdrawing takes effect at once');
select lives_ok($$select public.create_inventory_product('c2100000-0000-4000-8000-000000000003','Synthetic priced','medication','','vial',100)$$,'A finished save can still be confirmed after a lost reply');
reset role;
select is((select array_agg(granted order by version) from public.price_permission_versions where staff_id='c2000000-0000-4000-8000-000000000002'),array[true,false],'Both decisions stay in history');
select is((select count(*) from public.audit_logs where table_name='price_permission_versions' and user_id='c2000000-0000-4000-8000-000000000001'),2::bigint,'Both decisions are in the audit log');
select throws_ok($$delete from public.price_permission_versions$$,'23514',null,'Permission history cannot be deleted');
select throws_ok($$update public.price_permission_versions set granted=true$$,'23514',null,'Permission history cannot be edited');
select * from finish();
rollback;
