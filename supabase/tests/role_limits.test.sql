-- Who may sign a visit note, and who may void, credit or refund. The saved roles decide,
-- never the one role shown on a profile: person 5 is an administrator and a veterinarian.
begin;create extension if not exists pgtap with schema extensions;set local search_path=public,extensions;select no_plan();
insert into auth.users(id,email,raw_user_meta_data)
 select ('75000000-0000-4000-8000-00000000000'||n)::uuid,'role-limits-'||n||'@example.test','{}' from generate_series(1,7) n;
create temp table people(n integer primary key,who text,roles public.user_role[],signs boolean,money boolean);
insert into people values
 (1,'Front desk','{STAFF}',false,false),(2,'A technician','{TECH}',false,false),(3,'An administrator','{ADMIN}',false,true),
 (4,'A veterinarian','{DVM}',true,false),(5,'An administrator who is a veterinarian','{ADMIN,DVM}',true,true),
 (6,'Someone switched off','{ADMIN,DVM}',false,false),(7,'Someone whose profile alone says veterinarian','{STAFF}',false,false);
create function pg_temp.person(p integer) returns uuid language sql as $$select ('75000000-0000-4000-8000-00000000000'||p)::uuid$$;
update public.profiles p set is_active=x.n<>6,full_name='Synthetic prescriber',role=case x.n when 7 then 'DVM' when 5 then 'ADMIN' else x.roles[1] end::public.user_role from people x where p.id=pg_temp.person(x.n);
insert into public.user_roles(user_id,role) select pg_temp.person(n),unnest(roles) from people;
create temp table fx(k text primary key,id uuid);create temp table data(k text primary key,v jsonb);grant all on fx,data,people to authenticated,service_role;
create function pg_temp.act(p integer) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.person(p),'role','authenticated')::text,true)$$;
create function pg_temp.f(p text) returns uuid language sql as $$select id from fx where k=p$$;
create function pg_temp.version(p text) returns integer language sql as $$select version from public.billing_invoices where id=pg_temp.f(p)$$;
create function pg_temp.new_invoice(p text) returns void language sql as $$insert into fx values(p,gen_random_uuid());select public.create_billing_invoice(pg_temp.f(p),pg_temp.f('client'));select public.add_invoice_service(gen_random_uuid(),pg_temp.f(p),null,pg_temp.f('service'),1);select public.issue_billing_invoice(pg_temp.f(p),pg_temp.version(p))$$;
set local role authenticated;select pg_temp.act(5);
insert into fx select 'client',id from public.save_client(auth.uid(),null,null,'Role','Household','+13035550123','role-limits@example.test','EMAIL','1 Synthetic Street',null);
insert into fx select 'pet',id from public.save_patient(null,pg_temp.f('client'),null,'Role Patient','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx select 'service',id from public.save_catalog_product(null,null,'Synthetic visit','service','','visit',10000,true);

-- Drafts and signing
select pg_temp.act(1);
insert into fx select 'signed-before',id from public.save_clinical_encounter(null,pg_temp.f('pet'),null,now(),'clinic','','S','O','A','P');
select pg_temp.act(4);select public.sign_clinical_encounter(pg_temp.f('signed-before'),1);
create function pg_temp.try_note(p integer) returns text language plpgsql as $$
declare e public.clinical_encounters;
begin
 perform pg_temp.act(p);
 e:=public.save_clinical_encounter(null,pg_temp.f('pet'),null,now(),'clinic','','S','O','A','P');
 e:=public.save_clinical_encounter(e.id,pg_temp.f('pet'),e.version,now(),'clinic','','S','O','A','P2');
 begin e:=public.sign_clinical_encounter(e.id,e.version);
 exception when insufficient_privilege then return e.status||': '||sqlerrm;end;
 return e.status||case when e.signed_by=auth.uid() then '' else ' by another person' end;
end $$;
select is(pg_temp.try_note(n),case when signs then 'signed' else 'draft: A veterinarian needs to sign this note' end,
 who||case when signs then ' signs a visit note' else ' writes and saves a draft but cannot sign it' end) from people where n<>6 order by n;
select throws_ok($$select pg_temp.try_note(6)$$,'42501','Active staff access required','Someone switched off can do neither');
-- However a note was written (dictation, a template, a call), its row is what gets signed.
insert into fx select 'other-path',id from (select pg_temp.act(3)) a,lateral public.save_clinical_encounter(null,pg_temp.f('pet'),null,now(),'clinic','','S','O','A','P');
reset role;
select throws_ok($$update public.clinical_encounters set status='signed' where id=pg_temp.f('other-path')$$,'42501','A veterinarian needs to sign this note','No other function can sign for an administrator');
select throws_ok($$insert into public.clinical_encounters(pet_id,visit_at,visit_type,assessment,plan,status,created_by,updated_by) values(pg_temp.f('pet'),now(),'clinic','A','P','signed',pg_temp.person(3),pg_temp.person(3))$$,'42501','A veterinarian needs to sign this note','Nor save a note already signed');
select pg_temp.act(4);
select lives_ok($$update public.clinical_encounters set status='signed' where id=pg_temp.f('other-path')$$,'The same step works for a veterinarian');
-- The same rule as prescriptions, and earlier signatures stay.
select ok((select prosrc from pg_proc where oid='public.native_rx_require_dvm()'::regprocedure) like '%user_roles%role=''DVM''%','Prescriptions read the same saved role');
delete from public.user_roles where user_id=pg_temp.person(4);insert into public.user_roles(user_id,role) values(pg_temp.person(4),'STAFF');
select is((select status||' '||signed_by from public.clinical_encounters where id=pg_temp.f('signed-before')),'signed '||pg_temp.person(4),'A note signed earlier stays signed when that role changes');
set local role authenticated;
select is(pg_temp.try_note(4),'draft: A veterinarian needs to sign this note','Losing the role stops new signatures at once');
reset role;delete from public.user_roles where user_id=pg_temp.person(4);insert into public.user_roles(user_id,role) values(pg_temp.person(4),'DVM');set local role authenticated;
create function pg_temp.addendum(p integer) returns uuid language sql as $$select pg_temp.act(p);select created_by from public.add_clinical_addendum(pg_temp.f('signed-before'),'Synthetic clarification')$$;
select is(pg_temp.addendum(n),pg_temp.person(n),who||' can still add an addendum') from people where n<>6 order by n;

-- Void, credit and refund
create function pg_temp.attempt(p integer,p_what text) returns text language plpgsql as $$
begin
 perform pg_temp.act(p);
 if p_what='credit' then perform public.credit_billing_invoice(gen_random_uuid(),pg_temp.f('credited'),100,'Synthetic credit');
 elsif p_what='void' then perform public.void_billing_invoice(pg_temp.f('void-'||p),pg_temp.version('void-'||p),'Synthetic duplicate');
 else perform public.prepare_invoice_refund(pg_temp.f('refund-'||p),pg_temp.f('paid'),(select id from public.invoice_payments where invoice_id=pg_temp.f('paid')),100,'Synthetic refund');end if;
 return 'done';
exception when insufficient_privilege then return 'refused';end $$;
select pg_temp.act(1);
select pg_temp.new_invoice(k) from unnest(array['credited','paid','void-1','void-2','void-3','void-4','void-5','void-6','void-7']) k;
insert into fx select 'refund-'||n,gen_random_uuid() from people;insert into fx values('checkout',gen_random_uuid());
set local role service_role;select public.configure_payment_provider('acct_roles',false,'https://thelivingroom.vet');set local role authenticated;
insert into data select 'before',public.read_invoice_payment_state(pg_temp.f('paid'),pg_temp.f('client'));
select public.prepare_invoice_checkout(pg_temp.f('checkout'),pg_temp.f('paid'),pg_temp.f('client'),(select v->>'source_hash' from data where k='before'),10000,'acct_roles',false,'https://thelivingroom.vet/payment/return','https://thelivingroom.vet/payment/cancel');
set local role service_role;
select public.apply_checkout_evidence('evt_roles_paid',pg_temp.f('checkout'),'acct_roles',false,'payment_succeeded','cs_roles','pi_roles',10000,'usd',(select v->>'source_hash' from data where k='before'));
set local role authenticated;select pg_temp.act(3);select public.credit_billing_invoice(gen_random_uuid(),pg_temp.f('paid'),1000,'Synthetic credit');
select is(pg_temp.attempt(n,what),case when money then 'done' else 'refused' end,who||case when money then ' can ' else ' cannot ' end||what||case what when 'refund' then ' a card' else ' an invoice' end)
 from people,unnest(array['void','credit','refund']) what order by what,n;
select is((select count(*) from public.billing_credits where invoice_id=pg_temp.f('credited')),2::bigint,'Refused credits left nothing behind');
select is((select count(*) from public.billing_invoices where id in(select id from fx where k like 'void-%') and status='void'),2::bigint,'Refused voids left the invoices issued');
-- What the invoice-refund edge function asks before it contacts Stripe
reset role;select is((select count(*) from public.invoice_refund_requests where invoice_id=pg_temp.f('paid')),2::bigint,'Refused refunds left nothing behind');
set local role service_role;
select is(public.refund_payment_context(pg_temp.f('refund-3'),pg_temp.person(3))->>'state','pending','The administrator who prepared a refund can send it');
select throws_ok($$select public.refund_payment_context(pg_temp.f('refund-3'),pg_temp.person(5))$$,'42501','Refund unavailable','Another administrator still cannot send it');
reset role;delete from public.user_roles where user_id=pg_temp.person(3);insert into public.user_roles(user_id,role) values(pg_temp.person(3),'STAFF');set local role service_role;
select throws_ok($$select public.refund_payment_context(pg_temp.f('refund-3'),pg_temp.person(3))$$,'42501','Refund unavailable','A refund prepared earlier cannot be sent after the administrator role is gone');
reset role;delete from public.user_roles where user_id=pg_temp.person(3);insert into public.user_roles(user_id,role) values(pg_temp.person(3),'ADMIN');
-- Fixing a draft stays with every staff member
set local role authenticated;select pg_temp.act(1);
insert into fx values('draft',gen_random_uuid()),('line',gen_random_uuid());
select public.create_billing_invoice(pg_temp.f('draft'),pg_temp.f('client'));select public.add_invoice_service(pg_temp.f('line'),pg_temp.f('draft'),null,pg_temp.f('service'),1);
select lives_ok($$select public.remove_invoice_line(pg_temp.f('line'),pg_temp.f('draft'),pg_temp.version('draft'))$$,'Front desk can remove a draft line');
select lives_ok($$select public.discard_invoice_draft(pg_temp.f('draft'),pg_temp.version('draft'))$$,'Front desk can discard a draft');

-- Dispensed medication. Stock cannot move inside this file, so this reads the functions: the
-- pharmacy credit and refund go through the two functions proved above, and nothing that
-- records a return, a discrepancy or a correction creates a credit by itself.
select ok(prosrc like '%public.credit_billing_invoice(%' and prosrc like '%public.prepare_invoice_refund(%' and prosrc not like '%insert into public.billing_credits%','A pharmacy credit follows the same rule')
 from pg_proc where oid='public.record_native_dispense_finance(uuid,jsonb)'::regprocedure;
select is((select array_agg(proname::text order by proname) from pg_proc where prosrc ~* 'insert +into +(public\.)?billing_credits'),array['credit_billing_invoice'],'One function creates credits');
select is((select array_agg(proname::text order by proname) from pg_proc where prosrc ~* 'insert +into +(public\.)?invoice_refund_requests'),array['prepare_invoice_refund'],'One function creates card refunds');
select is((select array_agg(proname::text order by proname) from pg_proc where pronamespace='public'::regnamespace and prosrc ~* '(credit_billing_invoice|prepare_invoice_refund|void_billing_invoice) *\('),array['record_native_dispense_finance'],'Only the pharmacy credit review calls them');
select * from finish();
rollback;
