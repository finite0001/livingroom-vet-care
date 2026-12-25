begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();
insert into auth.users(id,email,raw_user_meta_data) values
 ('74000000-0000-4000-8000-000000000001','recorded-staff@example.test','{}'),
 ('74000000-0000-4000-8000-000000000002','recorded-other@example.test','{}'),
 ('74000000-0000-4000-8000-000000000003','recorded-inactive@example.test','{}'),
 ('74000000-0000-4000-8000-000000000004','recorded-admin@example.test','{}'),
 ('74000000-0000-4000-8000-000000000005','recorded-former-admin@example.test','{}');
update public.profiles set is_active=(id not in ('74000000-0000-4000-8000-000000000003','74000000-0000-4000-8000-000000000005')),full_name='Synthetic Staff' where id::text like '74000000-0000-4000-8000-00000000000%';
insert into public.user_roles(user_id,role) select id,'STAFF' from public.profiles where id::text like '74000000-0000-4000-8000-00000000000%' on conflict do nothing;
insert into public.user_roles(user_id,role) select id,'ADMIN' from public.profiles where id in ('74000000-0000-4000-8000-000000000004','74000000-0000-4000-8000-000000000005') on conflict do nothing;
update public.profiles set full_name='Synthetic Admin' where id='74000000-0000-4000-8000-000000000004';
create temp table fx(k text primary key,id uuid);grant all on fx to authenticated,service_role;
insert into fx select k,gen_random_uuid() from unnest(array['cash','partial','split','open','draft','voided','give','mixed','paid','remind','lines','treated','sample','cancel','roles']) k;
create function pg_temp.f(p text) returns uuid language sql as $$select id from fx where k=p$$;
create function pg_temp.act(p integer) returns void language sql as $$select set_config('request.jwt.claims',jsonb_build_object('sub','74000000-0000-4000-8000-00000000000'||p,'role','authenticated')::text,true)$$;
create function pg_temp.state(p text) returns jsonb language sql as $$select public.read_invoice_payment_state(pg_temp.f(p),pg_temp.f('client'))$$;
create function pg_temp.bal(p text,k text) returns text language sql as $$select pg_temp.state(p)->'balance'->>k$$;
create function pg_temp.today() returns date language sql as $$select (now() at time zone 'America/Denver')::date$$;
create function pg_temp.pay(p text,cents bigint,way text default 'cash',ref text default null,note text default null,rid uuid default gen_random_uuid(),hash text default null,day date default null)
returns public.invoice_in_person_entries language sql as $$select public.record_invoice_payment(rid,pg_temp.f(p),pg_temp.f('client'),coalesce(hash,pg_temp.state(p)->>'source_hash'),way,cents,coalesce(day,pg_temp.today()),ref,note)$$;
create function pg_temp.give(p text,payment uuid,cents bigint,rid uuid default gen_random_uuid()) returns public.invoice_in_person_entries language sql as
$$select public.record_invoice_in_person_refund(rid,pg_temp.f(p),pg_temp.f('client'),pg_temp.state(p)->>'source_hash',payment,'cash',cents,pg_temp.today(),null,'Credited service')$$;
create function pg_temp.checkout(p text,cents bigint,rid uuid default gen_random_uuid()) returns public.invoice_checkout_attempts language sql as
$$select public.prepare_invoice_checkout(rid,pg_temp.f(p),pg_temp.f('client'),pg_temp.state(p)->>'source_hash',cents,'acct_test',false,'https://thelivingroom.vet/payment/return','https://thelivingroom.vet/payment/cancel')$$;
create function pg_temp.version(p text) returns integer language sql as $$select version from public.billing_invoices where id=pg_temp.f(p)$$;
create function pg_temp.new_invoice(p text) returns void language sql as $$select public.create_billing_invoice(pg_temp.f(p),pg_temp.f('client'));select public.add_invoice_service(gen_random_uuid(),pg_temp.f(p),null,pg_temp.f('product'),1);select public.issue_billing_invoice(pg_temp.f(p),pg_temp.version(p))$$;

set local role service_role;
select public.configure_payment_provider('acct_test',false,'https://thelivingroom.vet');
set local role authenticated;select pg_temp.act(1);
insert into fx select 'client',id from public.save_client(auth.uid(),null,null,'Recorded','Family','+13035555747','fixture-5747@example.test','EMAIL',null,null);
insert into fx select 'other',id from public.save_client(auth.uid(),null,null,'Different','Family','+13035555748','fixture-5748@example.test','EMAIL',null,null);
-- Only an administrator sets prices; staff do the rest.
select pg_temp.act(4);
insert into fx select 'product',id from public.save_catalog_product(null,null,'Synthetic visit','service','','visit',12500,true);
select pg_temp.act(1);
select pg_temp.new_invoice(k) from unnest(array['cash','partial','split','open','give','mixed','paid','voided','remind','cancel','roles']) k;

-- One list of methods
select is((select jsonb_agg(m->>'code') from jsonb_array_elements(pg_temp.state('cash')->'payment_methods') m),'["cash","check","card_terminal","other"]'::jsonb,'Staff are offered every in-person method and not the online one');
select throws_ok($$update public.payment_methods set label='x'$$,'42501',null,'Staff cannot change the method list directly');

-- Whole amount
select is(pg_temp.bal('cash','outstanding_cents'),'12500','Starts unpaid');
select throws_ok($$select pg_temp.pay('cash',12501)$$,'23514','This is more than the amount due','Overpayment refused');
select throws_ok($$select pg_temp.pay('cash',0)$$,'23514',null,'Zero refused');
select throws_ok($$select pg_temp.pay('cash',-5)$$,'23514',null,'Negative refused');
select throws_ok($$select pg_temp.pay('cash',100,day=>pg_temp.today()+1)$$,'23514','The date cannot be in the future','Future date refused');
select throws_ok($$select pg_temp.pay('cash',100,'card_online')$$,'23514','Choose how it was paid','Online card payments come only from Stripe');
select throws_ok($$select pg_temp.pay('cash',100,'barter')$$,'23514',null,'Unknown method refused');
select throws_ok($$select pg_temp.pay('cash',100,'other')$$,'23514','Add a short note','Other needs a note');
select throws_ok($$select pg_temp.pay('cash',100,'card_terminal','4242 4242 4242 4242')$$,'23514','Do not enter a full card number. Use only the last 4 digits.','Spaced card number refused');
select throws_ok($$select pg_temp.pay('cash',100,'card_terminal','3782-822463-10005')$$,'23514',null,'Fifteen digit card number refused');
select throws_ok($$select pg_temp.pay('cash',100,note=>'card 4242424242424242')$$,'23514',null,'Card number in the note refused');
select throws_ok($$select pg_temp.pay('cash',100,hash=>repeat('a',64))$$,'PT409',null,'Stale balance refused');
select throws_ok($$select public.record_invoice_payment(gen_random_uuid(),pg_temp.f('cash'),pg_temp.f('other'),pg_temp.state('cash')->>'source_hash','cash',100,pg_temp.today(),null,null)$$,'23514',null,'Another household refused');
insert into fx values('r1',gen_random_uuid());
create temp table keep as select pg_temp.state('cash')->>'source_hash' h;
select lives_ok($$select pg_temp.pay('cash',12500,'check',' 1042 ',rid=>pg_temp.f('r1'),hash=>(select h from keep))$$,'Whole amount recorded by check');
select lives_ok($$select pg_temp.pay('cash',12500,'check','1042',rid=>pg_temp.f('r1'),hash=>(select h from keep))$$,'The same request again returns the same payment');
select is((select count(*) from public.invoice_in_person_entries where invoice_id=pg_temp.f('cash')),1::bigint,'Only one payment exists');
select throws_ok($$select pg_temp.pay('cash',12400,'check','1042',rid=>pg_temp.f('r1'),hash=>(select h from keep))$$,'23514','This payment was already recorded with different details','Same request with a new amount refused');
select throws_ok($$select pg_temp.pay('cash',12500,'cash','1042',rid=>pg_temp.f('r1'),hash=>(select h from keep))$$,'23514',null,'Same request with a new method refused');
select pg_temp.act(2);
select throws_ok($$select pg_temp.pay('cash',12500,'check','1042',rid=>pg_temp.f('r1'),hash=>(select h from keep))$$,'23514',null,'Another person cannot reuse the request');
select pg_temp.act(1);
select is(pg_temp.bal('cash','outstanding_cents'),'0','Paid in full');
select is(pg_temp.bal('cash','paid_cents'),'12500','Payment counted once');
select is(pg_temp.bal('cash','refundable_cents'),'0','Nothing for Stripe to refund');
select is(pg_temp.state('cash')#>'{in_person,0}'->>'method_label','Check','History carries the shared label');
select is(pg_temp.state('cash')#>'{in_person,0}'->>'reference','1042','Reference is trimmed and kept');
select is(pg_temp.state('cash')#>'{in_person,0}'->>'recorded_by','Synthetic Staff','History says who recorded it');
select throws_ok($$select pg_temp.pay('cash',1)$$,'23514','This is more than the amount due','A paid invoice takes no more');
select throws_ok($$select pg_temp.checkout('cash',12500)$$,'PT409',null,'No card payment can be prepared on a paid invoice');
select pg_temp.act(4);
select throws_ok($$select public.void_billing_invoice(pg_temp.f('cash'),pg_temp.version('cash'),'Duplicate')$$,'23514',null,'An invoice with a recorded payment cannot be voided');
select throws_ok($$select pg_temp.give('cash',pg_temp.f('r1'),100)$$,'23514','This is more than the family overpaid. Record an invoice credit first.','No money back without an overpayment');
select pg_temp.act(1);

-- The balance agrees everywhere
reset role;
select is((select jsonb_object_agg(key,value) from jsonb_each(public.payment_balance_internal(pg_temp.f('cash')))),pg_temp.state('cash')->'balance','Screen and internal balance agree');
select is(array(select jsonb_object_keys(public.payment_balance_internal(pg_temp.f('partial'))) order by 1),array['net_cash_cents','obligation_cents','outstanding_cents','paid_cents','pending_refund_cents','refundable_cents','refunded_cents'],'Balance keys are unchanged, so saved hashes stay valid');
select is((select sum((public.payment_balance_internal(id)->>'outstanding_cents')::bigint)::text from public.billing_invoices where client_id=pg_temp.f('client') and status='issued'),public.patient_360_header_internal(pg_temp.f('client'))#>>'{balance,outstanding_cents}','Client summary agrees');
select ok(not exists(select 1 from jsonb_array_elements(public.patient_360_signals_before_care_plans(pg_temp.f('client'),null)->'invoices_unpaid') x where x->>'id'=pg_temp.f('cash')::text),'A paid invoice leaves the unpaid list');
set local role authenticated;select pg_temp.act(1);

-- Partial, then the rest online
select lives_ok($$select pg_temp.pay('partial',5000)$$,'Part payment recorded');
select is(pg_temp.bal('partial','outstanding_cents'),'7500','Part payment leaves the rest due');
select throws_ok($$select pg_temp.checkout('partial',12500)$$,'PT409',null,'Card payment for the original total refused');
select lives_ok($$select pg_temp.checkout('partial',7500)$$,'Card payment for exactly the rest allowed');
select throws_like($$select pg_temp.pay('partial',7500)$$,'An online card payment is still open%','No second payment while a card payment is open');
select pg_temp.act(4);
select throws_like($$select public.undo_invoice_in_person_entry(gen_random_uuid(),(select id from public.invoice_in_person_entries where invoice_id=pg_temp.f('partial')),'Mistake')$$,'An online card payment is still open%','No undo under an open card payment');
select pg_temp.act(1);

-- Split across methods
select pg_temp.pay('split',2500);select pg_temp.pay('split',5000,'check','77');select pg_temp.pay('split',4000,'card_terminal','4242');select pg_temp.pay('split',1000,'other',note=>'Paid by insurer');
select is(pg_temp.bal('split','outstanding_cents'),'0','Four methods settle one invoice');
select is(jsonb_array_length(pg_temp.state('split')->'in_person'),4,'Each part is listed');

-- A card payment already open, and one that lands after its page was cancelled
insert into fx values('late',gen_random_uuid());
select pg_temp.checkout('open',12500,pg_temp.f('late'));
select throws_like($$select pg_temp.pay('open',12500)$$,'An online card payment is still open%','Open card payment blocks recording');
create temp table late as select source_hash h from public.invoice_checkout_attempts where id=pg_temp.f('late');grant select on late to service_role;
set local role service_role;
select public.apply_checkout_evidence('evt_open_1',pg_temp.f('late'),'acct_test',false,'session_open','cs_test_late',null,12500,'usd',(select h from late));
select public.apply_checkout_evidence('evt_expired_1',pg_temp.f('late'),'acct_test',false,'session_expired','cs_test_late',null,12500,'usd',(select h from late));
set local role authenticated;select pg_temp.act(1);
select lives_ok($$select pg_temp.pay('open',12500)$$,'Recording works once the page is cancelled');
set local role service_role;
select is((public.apply_checkout_evidence('evt_paid_late',pg_temp.f('late'),'acct_test',false,'payment_succeeded','cs_test_late','pi_late',12500,'usd',(select h from late))).disposition,'quarantined','A late card payment is held for review, never counted twice');
set local role authenticated;select pg_temp.act(1);
select is(pg_temp.bal('open','paid_cents'),'12500','Late card money does not change the balance by itself');

-- Draft and void
select public.create_billing_invoice(pg_temp.f('draft'),pg_temp.f('client'));
select throws_ok($$select pg_temp.pay('draft',100)$$,'23514','Payments can only be recorded on an issued invoice','Draft refused');
insert into fx select 'mistake',(pg_temp.pay('voided',2500)).id;
select pg_temp.act(4);
select throws_like($$select public.undo_invoice_in_person_entry(gen_random_uuid(),pg_temp.f('mistake'),' ')$$,'Say why%','Undo needs a reason');
select pg_temp.act(1);
insert into fx values('u1',gen_random_uuid());
select pg_temp.act(4);
select lives_ok($$select public.undo_invoice_in_person_entry(pg_temp.f('u1'),pg_temp.f('mistake'),'Wrong family')$$,'Mistake undone');
select lives_ok($$select public.undo_invoice_in_person_entry(pg_temp.f('u1'),pg_temp.f('mistake'),'Wrong family')$$,'Undo retry returns the same undo');
select throws_ok($$select public.undo_invoice_in_person_entry(pg_temp.f('u1'),pg_temp.f('mistake'),'Another reason')$$,'23514',null,'Undo retry with new details refused');
select throws_ok($$select public.undo_invoice_in_person_entry(gen_random_uuid(),pg_temp.f('mistake'),'Again')$$,'23514','This entry was already undone','One undo per entry');
select pg_temp.act(1);
select is(pg_temp.bal('voided','outstanding_cents'),'12500','Undo restores the amount due');
select is(pg_temp.state('voided')#>>'{in_person,0,undone,reason}','Wrong family','The undone payment stays in history');
select pg_temp.act(4);
select lives_ok($$select public.void_billing_invoice(pg_temp.f('voided'),pg_temp.version('voided'),'Duplicate')$$,'Void allowed once the mistake is undone');
select pg_temp.act(1);
select throws_ok($$select pg_temp.pay('voided',100)$$,'23514',null,'Void refused');

-- Credit after an in-person payment
insert into fx select 'gp',(pg_temp.pay('give',12500)).id;
select pg_temp.act(4);
select public.credit_billing_invoice(gen_random_uuid(),pg_temp.f('give'),2500,'Courtesy');
select pg_temp.act(1);
select is(pg_temp.bal('give','refundable_cents'),'0','Stripe may refund nothing it did not collect');
select is(pg_temp.state('give')#>>'{in_person,0,refundable_cents}','2500','The overpayment can be handed back');
select pg_temp.act(4);
select throws_ok($$select pg_temp.give('give',pg_temp.f('gp'),2501)$$,'23514',null,'No more than the overpayment');
insert into fx select 'gr',(pg_temp.give('give',pg_temp.f('gp'),2500)).id;
select pg_temp.act(1);
select is(pg_temp.bal('give','net_cash_cents'),'10000','Money given back leaves the right total');
select is(pg_temp.bal('give','outstanding_cents'),'0','Giving back an overpayment reopens nothing');
select pg_temp.act(4);
select throws_ok($$select pg_temp.give('give',pg_temp.f('gp'),1)$$,'23514',null,'Cannot be given back twice');
select throws_ok($$select public.undo_invoice_in_person_entry(gen_random_uuid(),pg_temp.f('gp'),'Mistake')$$,'23514','Undo the money given back from this payment first','Payment cannot be undone under its refund');
select lives_ok($$select public.undo_invoice_in_person_entry(gen_random_uuid(),pg_temp.f('gr'),'Not handed over')$$,'Refund entry can be undone');
select pg_temp.act(1);
select is((select e->>'refundable_cents' from jsonb_array_elements(pg_temp.state('give')->'in_person') e where e->>'id'=pg_temp.f('gp')::text),'2500','Undone refund can be given back again');

-- Cash and card on one invoice: each side returns only its own money
insert into fx select 'mp',(pg_temp.pay('mixed',8500)).id;
insert into fx values('mc',gen_random_uuid()),('mr',gen_random_uuid());select pg_temp.checkout('mixed',4000,pg_temp.f('mc'));
create temp table mh as select source_hash h from public.invoice_checkout_attempts where id=pg_temp.f('mc');grant select on mh to service_role;
set local role service_role;select public.apply_checkout_evidence('evt_mixed',pg_temp.f('mc'),'acct_test',false,'payment_succeeded','cs_test_mixed','pi_mixed',4000,'usd',(select h from mh));
set local role authenticated;select pg_temp.act(1);
select is(pg_temp.bal('mixed','outstanding_cents'),'0','Cash and card settle together');
select pg_temp.act(4);
select public.credit_billing_invoice(gen_random_uuid(),pg_temp.f('mixed'),6000,'Courtesy');
select is(pg_temp.bal('mixed','refundable_cents'),'4000','Stripe refund stops at the card money');
select is(pg_temp.state('mixed')#>>'{in_person,0,refundable_cents}','6000','Cash side may cover the overpayment');
select throws_ok($$select public.prepare_invoice_refund(gen_random_uuid(),pg_temp.f('mixed'),(select id from public.invoice_payments where invoice_id=pg_temp.f('mixed')),4001,'Too much')$$,'23514',null,'Stripe refund above the card money refused');
select pg_temp.give('mixed',pg_temp.f('mp'),3000);
select is(pg_temp.bal('mixed','refundable_cents'),'3000','Cash given back lowers what Stripe may refund');
select lives_ok($$select public.prepare_invoice_refund(pg_temp.f('mr'),pg_temp.f('mixed'),(select id from public.invoice_payments where invoice_id=pg_temp.f('mixed')),3000,'Rest')$$,'The rest goes back to the card');
select throws_like($$select pg_temp.give('mixed',pg_temp.f('mp'),1)$$,'A card refund is still in progress%','No cash back while a card refund is pending');
select pg_temp.act(1);

-- Reminders and private links stop
reset role;
insert into auth.sessions(id,user_id,created_at,updated_at) values('74000000-0000-4000-8000-000000000091','74000000-0000-4000-8000-000000000001',now(),now());
insert into public.invoice_reminder_policies(id,version,actor_id,definition) values(gen_random_uuid(),1,'74000000-0000-4000-8000-000000000004','{"enabled":true,"default_due_days":0,"offset_days":[7,14,30],"email_subject":"Invoice {{invoice_reference}}","email_body":"Unpaid ${{amount_due}} due {{due_date}}.","sms_body":"Unpaid ${{amount_due}}.","practice_contact":"front-desk@example.test"}');
insert into public.invoice_reminder_terms(id,invoice_id,client_id,version,actor_id,due_on,enabled,channel,hold_kind,hold_reason) values(gen_random_uuid(),pg_temp.f('remind'),pg_temp.f('client'),1,'74000000-0000-4000-8000-000000000001',pg_temp.today()-8,true,'EMAIL','none','');
select is(public.invoice_reminder_context(pg_temp.f('remind'))->>'reason',null,'Unpaid invoice would be reminded');
set local role authenticated;select pg_temp.act(1);select pg_temp.pay('remind',2500);reset role;
select is(public.invoice_reminder_context(pg_temp.f('remind'))->>'amount_cents','10000','A reminder after part payment asks only for the rest');
set local role authenticated;select pg_temp.act(1);
insert into fx values('grant',gen_random_uuid());
select public.prepare_payment_collection(pg_temp.f('grant'),pg_temp.f('remind'),pg_temp.f('client'),pg_temp.state('remind')->>'source_hash',10000,now()+interval '1 day');
select pg_temp.pay('remind',10000);reset role;
select is(public.invoice_reminder_context(pg_temp.f('remind'))->>'reason','paid_or_credited','Reminders stop when paid in person');
select isnt((select source_hash from public.payment_collection_grants where id=pg_temp.f('grant')),public.payment_source_hash_internal(pg_temp.f('remind'),pg_temp.f('client')),'A payment link prepared earlier no longer matches, so it cannot collect again');

-- Timeline
select is((select jsonb_agg(distinct e->>'detail' order by e->>'detail') from jsonb_array_elements(public.patient_360_timeline_internal(pg_temp.f('client'),null,array['payment'],null,null,100)->'entries') e),'["Card online","Card terminal","Cash","Check","Other"]'::jsonb,'Timeline uses the shared labels');
select is((select e->>'status' from jsonb_array_elements(public.patient_360_timeline_internal(pg_temp.f('client'),null,array['payment'],null,null,100)->'entries') e where e->>'id'=pg_temp.f('mistake')::text),'undone','Timeline marks an undone payment');

-- Draft lines
insert into public.pets(id,client_id,name,species) values(pg_temp.f('sample'),pg_temp.f('client'),'Synthetic Pet','dog');
set local role authenticated;select pg_temp.act(1);
select public.create_billing_invoice(pg_temp.f('lines'),pg_temp.f('client'));
insert into fx select 'l1',(public.add_invoice_service(gen_random_uuid(),pg_temp.f('lines'),pg_temp.f('sample'),pg_temp.f('product'),1)).id;
insert into fx select 'l2',(public.add_invoice_service(gen_random_uuid(),pg_temp.f('lines'),null,pg_temp.f('product'),2)).id;
select throws_ok($$select public.remove_invoice_line(pg_temp.f('l1'),pg_temp.f('lines'),1)$$,'PT409',null,'Stale draft refused');
select lives_ok($$select public.remove_invoice_line(pg_temp.f('l1'),pg_temp.f('lines'),pg_temp.version('lines'))$$,'Manual line removed');
select lives_ok($$select public.remove_invoice_line(pg_temp.f('l1'),pg_temp.f('lines'),1)$$,'Retry after removal is safe');
select is(public.read_invoice_document(pg_temp.f('lines'),pg_temp.f('client'))->>'total_cents','25000','Document leaves out the removed line');
select is(jsonb_array_length(public.read_invoice_document(pg_temp.f('lines'),pg_temp.f('client'))->'items'),1,'Document lists only current lines');
select is((select total_cents from public.issue_billing_invoice(pg_temp.f('lines'),pg_temp.version('lines'))),25000::bigint,'Issued total leaves out the removed line');
select throws_ok($$select public.remove_invoice_line(pg_temp.f('l2'),pg_temp.f('lines'),pg_temp.version('lines'))$$,'PT409',null,'Issued lines cannot be removed');
select throws_ok($$select public.discard_invoice_draft(pg_temp.f('lines'),pg_temp.version('lines'))$$,'PT409',null,'Issued invoice cannot be discarded');
reset role;
select is(jsonb_array_length(public.patient_360_timeline_internal(pg_temp.f('client'),pg_temp.f('sample'),array['invoice'],null,null,100)->'entries'),0,'A removed line no longer ties the invoice to that patient');
select ok(exists(select 1 from public.audit_logs where table_name='billing_invoice_item_removals' and record_id=pg_temp.f('l1') and user_id='74000000-0000-4000-8000-000000000001'),'Removal is audited');
set local role authenticated;select pg_temp.act(1);
insert into fx select 'l3',(public.add_invoice_service(gen_random_uuid(),pg_temp.f('draft'),null,pg_temp.f('product'),1)).id;
select public.remove_invoice_line(pg_temp.f('l3'),pg_temp.f('draft'),pg_temp.version('draft'));
select throws_ok($$select public.issue_billing_invoice(pg_temp.f('draft'),pg_temp.version('draft'))$$,'23514','Invoice requires at least one item','A draft with only removed lines cannot be issued');
select is((public.discard_invoice_draft(pg_temp.f('draft'),pg_temp.version('draft'))).status,'void','Draft discarded');
select lives_ok($$select public.discard_invoice_draft(pg_temp.f('draft'),1)$$,'Discard retry is safe');
select is((select void_reason||':'||(issued_at=voided_at) from public.billing_invoices where id=pg_temp.f('draft')),'Draft discarded:true','Discard is recorded as never issued');
select throws_ok($$select public.add_invoice_service(gen_random_uuid(),pg_temp.f('draft'),null,pg_temp.f('product'),1)$$,'23514',null,'Nothing can be added to a discarded draft');
select public.create_billing_invoice(pg_temp.f('treated'),pg_temp.f('client'));
reset role;
set local session_replication_role=replica;
insert into public.billing_invoice_items(id,invoice_id,pet_id,product_id,description,quantity,unit_price_cents,created_by) values(pg_temp.f('treated'),pg_temp.f('treated'),pg_temp.f('sample'),pg_temp.f('product'),'Synthetic treatment',1,500,'74000000-0000-4000-8000-000000000001');
insert into public.patient_treatments select (jsonb_populate_record(null::public.patient_treatments,jsonb_build_object('id',pg_temp.f('treated'),'pet_id',pg_temp.f('sample'),'invoice_id',pg_temp.f('treated'),'product_id',pg_temp.f('product'),'product_name','Synthetic treatment','kind','medication','administered_at',now(),'historical',false,'created_by','74000000-0000-4000-8000-000000000001','created_at',now(),'quantity',1,'dose','1','route','oral','notes','','lot_number','','manufacturer','','site','','veterinarian','Synthetic DVM','lot_id',gen_random_uuid(),'veterinarian_license','','source','','request','{}'::jsonb))).*;
set local session_replication_role=origin;
set local role authenticated;select pg_temp.act(1);
select throws_ok($$select public.remove_invoice_line(pg_temp.f('treated'),pg_temp.f('treated'),pg_temp.version('treated'))$$,'23514','Only a service added by hand can be removed here','Treatment charge keeps its own rules');
select throws_like($$select public.discard_invoice_draft(pg_temp.f('treated'),pg_temp.version('treated'))$$,'This draft has charges for treatment%','Draft with a treatment charge cannot be discarded');

-- Undoing and giving money back need an administrator; recording does not
insert into fx select 'staffpay',(pg_temp.pay('roles',12500)).id;
select pg_temp.act(4);select public.credit_billing_invoice(gen_random_uuid(),pg_temp.f('roles'),2500,'Courtesy');select pg_temp.act(1);
select throws_ok($$select public.undo_invoice_in_person_entry(gen_random_uuid(),pg_temp.f('staffpay'),'Mistake')$$,'42501',null,'Staff cannot undo, even their own entry');
select throws_ok($$select pg_temp.give('roles',pg_temp.f('staffpay'),2500)$$,'42501',null,'Staff cannot give money back');
select throws_ok($$select public.undo_invoice_in_person_entry(pg_temp.f('u1'),pg_temp.f('mistake'),'Wrong family')$$,'42501',null,'Staff cannot replay an administrator''s undo');
select is((select count(*) from public.invoice_in_person_entries where invoice_id=pg_temp.f('roles')),1::bigint,'Refused attempts leave nothing behind');
select pg_temp.act(5);
select throws_ok($$select public.undo_invoice_in_person_entry(gen_random_uuid(),pg_temp.f('staffpay'),'Mistake')$$,'42501',null,'A former administrator cannot undo');
select throws_ok($$select public.record_invoice_in_person_refund(gen_random_uuid(),pg_temp.f('roles'),pg_temp.f('client'),repeat('a',64),pg_temp.f('staffpay'),'cash',2500,pg_temp.today(),null,'Credited')$$,'42501',null,'A former administrator cannot give money back');
select pg_temp.act(4);
select lives_ok($$select pg_temp.give('roles',pg_temp.f('staffpay'),2500)$$,'An administrator can give back a payment someone else recorded');
select is((select e->>'recorded_by' from jsonb_array_elements(pg_temp.state('roles')->'in_person') e where e->>'kind'='refund'),'Synthetic Admin','History names the administrator');

-- Cancelling an online payment page: its creator or any administrator
select pg_temp.act(1);
insert into fx values('page',gen_random_uuid());
select pg_temp.checkout('cancel',12500,pg_temp.f('page'));
create temp table page as select source_hash h from public.invoice_checkout_attempts where id=pg_temp.f('page');grant select on page to service_role;
select throws_ok($$select public.cancel_checkout_context(pg_temp.f('page'),auth.uid())$$,'42501',null,'Staff cannot call the cancel step directly');
select throws_ok($$insert into public.invoice_checkout_cancel_requests(request_id,actor_id) values(pg_temp.f('page'),auth.uid())$$,'42501',null,'Staff cannot write a cancel record');
select pg_temp.act(4);
select throws_ok($$select public.cancel_checkout_context(pg_temp.f('page'),auth.uid())$$,'42501',null,'Nor can an administrator, only the payment service');
set local role service_role;
select is(public.cancel_checkout_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000004')->>'state','prepared','A page Stripe never confirmed is not treated as open');
select public.apply_checkout_evidence('evt_cancel_open',pg_temp.f('page'),'acct_test',false,'session_open','cs_test_cancel',null,12500,'usd',(select h from page));
select throws_ok($$select public.cancel_checkout_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000002')$$,'42501',null,'Other staff cannot cancel');
select throws_ok($$select public.cancel_checkout_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000003')$$,'42501',null,'Inactive staff cannot cancel');
select throws_ok($$select public.cancel_checkout_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000005')$$,'42501',null,'A former administrator cannot cancel');
select throws_ok($$select public.cancel_checkout_context(pg_temp.f('page'),null)$$,'42501',null,'Cancelling needs a person');
select throws_ok($$select public.cancel_checkout_context(gen_random_uuid(),'74000000-0000-4000-8000-000000000004')$$,'42501',null,'Unknown page refused');
select throws_ok($$select public.checkout_payment_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000004')$$,'42501',null,'An administrator still cannot open or resume another person''s page');
select throws_ok($$select public.refund_payment_context((select id from public.invoice_refund_requests where actor_id='74000000-0000-4000-8000-000000000001' limit 1),'74000000-0000-4000-8000-000000000004')$$,'42501',null,'Card refunds stay with the person who set them up');
reset role;
select is((select count(*) from public.invoice_checkout_cancel_requests),0::bigint,'Nothing recorded for refused or unopened pages');
set local role service_role;
select is(public.cancel_checkout_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000004')-array['session_id','cancel_actor_id'],public.provider_checkout_context(pg_temp.f('page'))-'session_id','The page itself is unchanged by asking');
select is(public.cancel_checkout_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000004')->>'cancel_actor_id','74000000-0000-4000-8000-000000000004','An administrator can cancel');
select is(public.cancel_checkout_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000001')->>'cancel_actor_id','74000000-0000-4000-8000-000000000001','The person who set it up can still cancel');
set local role authenticated;select pg_temp.act(1);
select is((select count(*) from public.invoice_checkout_cancel_requests where request_id=pg_temp.f('page')),2::bigint,'Each person is recorded once');
select is(pg_temp.state('cancel')#>>'{attempts,0,state}','open','Asking does not close the page');
select ok(pg_temp.state('cancel')#>>'{attempts,0,cancel_requested_by}' in ('Synthetic Admin','Synthetic Staff'),'The screen can say who asked');
select throws_like($$select pg_temp.pay('cancel',12500)$$,'An online card payment is still open%','No cash until Stripe confirms the page closed');
set local role service_role;
select is((public.apply_checkout_evidence('evt_cancel_paid',pg_temp.f('page'),'acct_test',false,'payment_succeeded','cs_test_cancel','pi_cancel',12500,'usd',(select h from page))).disposition,'accepted','A payment that finishes during cancelling counts');
select is(public.cancel_checkout_context(pg_temp.f('page'),'74000000-0000-4000-8000-000000000004')->>'state','paid','Cancelling after that reports it paid');
set local role authenticated;select pg_temp.act(1);
select is(pg_temp.bal('cancel','outstanding_cents'),'0','The invoice is paid');

-- Permissions and immutability
select throws_ok($$insert into public.invoice_in_person_reversals(id,entry_id,invoice_id,actor_id,reason) values(gen_random_uuid(),pg_temp.f('r1'),pg_temp.f('cash'),auth.uid(),'x')$$,'42501',null,'Staff cannot write the ledger directly');
select throws_ok($$select public.record_in_person_entry_internal(null)$$,'42501',null,'Internal writer is not callable');
select pg_temp.act(3);
select is((select count(*) from public.invoice_in_person_entries),0::bigint,'Inactive staff read nothing');
select throws_ok($$select public.record_invoice_payment(gen_random_uuid(),pg_temp.f('paid'),pg_temp.f('client'),repeat('a',64),'cash',100,pg_temp.today(),null,null)$$,'42501',null,'Inactive staff cannot record');
select throws_ok($$select public.undo_invoice_in_person_entry(gen_random_uuid(),pg_temp.f('r1'),'x')$$,'42501',null,'Inactive staff cannot undo');
select throws_ok($$select public.remove_invoice_line(pg_temp.f('l2'),pg_temp.f('lines'),1)$$,'42501',null,'Inactive staff cannot remove a line');
select throws_ok($$select public.discard_invoice_draft(pg_temp.f('treated'),1)$$,'42501',null,'Inactive staff cannot discard');
set local role anon;
select throws_ok($$select * from public.invoice_in_person_entries$$,'42501',null,'Public cannot read');
select throws_ok($$select public.record_invoice_payment(null,null,null,null,null,null,null,null,null)$$,'42501',null,'Public cannot record');
reset role;
select throws_ok($$update public.invoice_in_person_entries set amount_cents=1$$,'23514','Financial history is append-only','Payments cannot be edited');
select throws_ok($$delete from public.invoice_in_person_reversals$$,'23514','Financial history is append-only','Undo history cannot be erased');
select is((select count(*) from public.audit_logs l join public.invoice_checkout_cancel_requests c on c.id=l.record_id where l.table_name='invoice_checkout_cancel_requests' and l.new_data->>'actor_id'=c.actor_id::text),2::bigint,'The audit log keeps who asked, too');
select throws_ok($$delete from public.invoice_checkout_cancel_requests$$,'23514','Financial history is append-only','Cancel records cannot be erased');
select throws_ok($$truncate public.billing_invoice_item_removals$$,'23514','Financial history is append-only','Removals cannot be erased');
select lives_ok($$set local quote_all_identifiers=off;select controlled_count_entry_v1.require_bound_module()$$,'Controlled drug module still recognises the billing objects it is bound to');
select * from finish();
rollback;
