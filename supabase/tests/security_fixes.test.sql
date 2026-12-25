begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

create temp table people(k text primary key,id uuid,role text,active boolean);
insert into people values
 ('admin','a6600000-0000-4000-8000-000000000001','ADMIN',true),
 ('dvm','a6600000-0000-4000-8000-000000000002','DVM',true),
 ('tech','a6600000-0000-4000-8000-000000000003','TECH',true),
 ('staff','a6600000-0000-4000-8000-000000000004','STAFF',true),
 ('former','a6600000-0000-4000-8000-000000000005','ADMIN',false),
 ('norole','a6600000-0000-4000-8000-000000000006',null,true);
insert into auth.users(id,email,raw_user_meta_data) select id,k||'-security@example.test','{}' from people;
update profiles set is_active=p.active,full_name='Synthetic '||p.k from people p where profiles.id=p.id;
delete from user_roles where user_id in(select id from people);
insert into user_roles(user_id,role) select id,role::user_role from people where role is not null;
grant select on people to anon,authenticated,service_role;

create temp table fx(k text primary key,id uuid);
grant select on fx to anon,authenticated,service_role;
insert into fx values('client',gen_random_uuid()),('conversation',gen_random_uuid()),('template',gen_random_uuid()),('ticket',gen_random_uuid());
insert into clients(id,first_name,last_name,full_name,primary_phone,primary_email)
 values((select id from fx where k='client'),'Synthetic','Security','Synthetic Security','+13035550141','security-client@example.test');
insert into conversations(id,client_id) values((select id from fx where k='conversation'),(select id from fx where k='client'));
insert into consent_form_templates(id,name) values((select id from fx where k='template'),'Synthetic consent');

-- Runs one statement as a signed-in person and returns how many rows it changed, or the refusal code.
create function pg_temp.act(p_person text,p_sql text) returns text language plpgsql as $$
declare changed bigint;outcome text;
begin
 perform set_config('request.jwt.claims',jsonb_build_object('sub',(select id from people where k=p_person),'role','authenticated')::text,true);
 begin
  set local role authenticated;
  execute p_sql;
  get diagnostics changed=row_count;
  outcome:=changed::text;
 exception when others then outcome:=sqlstate;
 end;
 reset role;
 return outcome;
end $$;

-- 1. Contact form: one source runs out on its own, without touching the shared limit.
select ok(has_function_privilege('service_role','public.consume_contact_source_budget(text)','EXECUTE')
 and not has_function_privilege('anon','public.consume_contact_source_budget(text)','EXECUTE')
 and not has_function_privilege('authenticated','public.consume_contact_source_budget(text)','EXECUTE'),'Only the intake service can spend a source budget');
delete from contact_intake_budgets;
set local role service_role;
select is((select array_agg(consume_contact_source_budget(repeat('a',64))) from generate_series(1,10)),array_fill(true,array[10]),'Ten requests a minute from one source are allowed');
select is(consume_contact_source_budget(repeat('a',64)),false,'The eleventh is refused');
select is(consume_contact_source_budget(repeat('b',64)),true,'Another source is unaffected');
select throws_ok($$select consume_contact_source_budget('192.0.2.10')$$,'23514',null,'A raw address is refused');
select throws_ok($$select consume_contact_source_budget(null)$$,'23514',null,'A missing source is refused');
reset role;
select is((select count(*) from contact_intake_budgets where bucket like 'global-%'),0::bigint,'Source checks never spend the shared limit');
select is((select count(*) from contact_intake_budgets where bucket !~ '^source-(minute|hour):[a-f0-9]{64}$'),0::bigint,'Only keyed hashes are stored');
delete from contact_intake_budgets;
insert into contact_intake_budgets values('source-hour:'||repeat('c',64),date_trunc('hour',now()),40);
set local role service_role;
select is(consume_contact_source_budget(repeat('c',64)),false,'The hourly source limit is enforced');
reset role;
insert into contact_intake_budgets values('source-hour:'||repeat('d',64),now()-interval '3 hours',1),('email:'||repeat('d',64),now()-interval '3 hours',1);
set local role service_role;
select consume_contact_source_budget(repeat('b',64));
reset role;
select is((select array_agg(bucket) from contact_intake_budgets where window_start<now()-interval '2 hours'),array['email:'||repeat('d',64)],'Old source hashes are cleared; other limits are kept');

-- 2. Messages: staff add private notes only, under their own name.
create function pg_temp.message(p_sender text,p_type text,p_internal boolean,p_author text,p_provider text default null) returns text language sql as $$
 select format('insert into messages(conversation_id,content,type,sender_type,sender_id,is_internal,provider,provider_message_id) values(%L,%L,%L,%L,%L,%L,%L,%L)',
  (select id from fx where k='conversation'),'Synthetic text',p_type,p_sender,(select id from people where k=p_author),p_internal,p_provider,p_provider)
$$;
select is(pg_temp.act(k,pg_temp.message('STAFF','NOTE',true,k)),'1',k||' can save a private note') from people where k in('admin','dvm','tech','staff') order by k;
select is(pg_temp.act(k,pg_temp.message('STAFF','NOTE',true,k)),'42501',k||' cannot save a note') from people where k='former';
select is(pg_temp.act(k,pg_temp.message('CLIENT','SMS',false,null)),'42501',k||' cannot write a message as the client') from people order by k;
select is(pg_temp.act('staff',pg_temp.message('CLIENT','NOTE',true,'staff')),'42501','A note cannot carry the client as sender');
select is(pg_temp.act('staff',pg_temp.message('SYSTEM','NOTE',true,'staff')),'42501','A note cannot carry the system as sender');
select is(pg_temp.act('staff',pg_temp.message('STAFF','SMS',false,'staff')),'42501','A text cannot be recorded without being queued');
select is(pg_temp.act('staff',pg_temp.message('STAFF','NOTE',false,'staff')),'42501','A note must be private');
select is(pg_temp.act('staff',pg_temp.message('STAFF','NOTE',true,'dvm')),'42501','A note cannot carry another person''s name');
select is(pg_temp.act('staff',pg_temp.message('STAFF','NOTE',true,'staff','twilio')),'42501','A note cannot claim a provider message');
set local role anon;
select throws_ok(pg_temp.message('CLIENT','SMS',false,null),'42501',null,'Anonymous visitors cannot write messages');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select lives_ok($$select record_inbound_sms('+13035550141','+13035550100','Synthetic reply','SM-security-fixture')$$,'A real incoming text is still accepted');
reset role;
select is((select sender_type::text from messages where provider_message_id='SM-security-fixture'),'CLIENT','The incoming text is recorded as the client');

-- 3. Signed consents are fixed; unsigned ones can still be prepared, and a correction is a new row.
create function pg_temp.consent(p_key text,p_signed timestamptz,p_signature text,p_status text) returns void language sql as $$
 with row as (insert into consent_submissions(template_id,client_id,signed_at,signature_data,status,form_data)
  values((select id from fx where k='template'),(select id from fx where k='client'),p_signed,p_signature,p_status,'{"answer":"original"}') returning id)
 insert into fx select p_key,id from row
$$;
select pg_temp.consent('signed',now(),'Synthetic signature','SIGNED');
select pg_temp.consent('dated',now(),null,'PENDING');
select pg_temp.consent('drawn',null,'Synthetic signature','PENDING');
select pg_temp.consent('marked',null,null,'signed');
select pg_temp.consent('unsigned',null,null,'PENDING');
select is(pg_temp.act(p.k,format('update consent_submissions set form_data=''{"answer":"changed"}'',signed_at=null,signature_data=null,status=''PENDING'' where id=%L',f.id)),'0',p.k||' cannot edit the '||f.k||' consent')
 from people p cross join fx f where f.k in('signed','dated','drawn','marked') order by p.k,f.k;
select is(pg_temp.act(p.k,format('delete from consent_submissions where id=%L',f.id)),'0',p.k||' cannot delete the '||f.k||' consent')
 from people p cross join fx f where f.k in('signed','dated','drawn','marked') order by p.k,f.k;
select is((select count(*) from consent_submissions c join fx f on f.id=c.id where f.k in('signed','dated','drawn','marked') and c.form_data='{"answer":"original"}'),4::bigint,'Signed consents are unchanged');
select is(pg_temp.act(k,format('update consent_submissions set form_data=''{"answer":"prepared"}'' where id=%L',(select id from fx where k='unsigned'))),'1',k||' can edit an unsigned consent') from people where k in('admin','dvm','tech','staff') order by k;
select is(pg_temp.act(k,format('update consent_submissions set form_data=''{}'' where id=%L',(select id from fx where k='unsigned'))),'0',k||' cannot edit an unsigned consent') from people where k='former';
select is(pg_temp.act('staff',format('insert into consent_submissions(template_id,client_id) values(%L,%L)',(select id from fx where k='template'),(select id from fx where k='client'))),'1','A corrected consent is a new row');
select is(pg_temp.act('staff',format('delete from consent_submissions where id=%L',(select id from fx where k='unsigned'))),'0','Staff cannot delete an unsigned consent');
select is(pg_temp.act('admin',format('delete from consent_submissions where id=%L',(select id from fx where k='unsigned'))),'1','An administrator can delete an unsigned consent');

-- 4. Original files: only administrators delete, as on the record. Uploads are limited by size and type.
insert into storage.objects(bucket_id,name) select 'client-files','synthetic/'||k||'.pdf' from people;
-- The storage service sets this while it removes a file; the access rules still decide.
select set_config('storage.allow_delete_query','true',true);
select is(pg_temp.act(k,format('delete from storage.objects where bucket_id=''client-files'' and name=%L','synthetic/'||k||'.pdf')),case when k='admin' then '1' else '0' end,case when k='admin' then 'admin can' else k||' cannot' end||' delete an original client file') from people order by k;
select is((select count(*) from storage.objects where bucket_id='client-files' and name like 'synthetic/%'),5::bigint,'Refused deletes leave the originals in place');
select is((select array_agg(distinct file_size_limit) from storage.buckets where id='client-files'),array[20971520::bigint],'Client files are limited to 20 MB');
select is((select array_agg(id order by id) from storage.buckets where id in('client-files','voicemails','message-attachments') and (file_size_limit is null or allowed_mime_types is null or public)),null,'All three buckets are private with size and type limits');
select ok((select bool_and(allowed_mime_types @> array['application/pdf','image/jpeg','image/png']) from storage.buckets where id in('client-files','message-attachments')),'Accepted documents and pictures still fit');
select ok((select bool_and(not allowed_mime_types && array['text/html','image/svg+xml','application/octet-stream','*/*']) from storage.buckets where id in('client-files','voicemails','message-attachments')),'Web pages and unknown files are refused');
select ok((select allowed_mime_types @> array['audio/mpeg','audio/wav','audio/x-wav'] from storage.buckets where id='voicemails'),'Recordings from the phone providers still fit');

select * from finish();
rollback;
