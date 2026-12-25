begin;create extension if not exists pgtap with schema extensions;set local search_path=public,extensions;select no_plan();
insert into auth.users(id,email,raw_user_meta_data) values('c4710000-0000-4000-8000-000000000001','estimate-admin@example.test','{}'),('c4710000-0000-4000-8000-000000000002','estimate-staff@example.test','{}');
update public.profiles set is_active = true where id in ('c4710000-0000-4000-8000-000000000001','c4710000-0000-4000-8000-000000000002');
insert into public.user_roles (user_id, role) values ('c4710000-0000-4000-8000-000000000001','STAFF'),('c4710000-0000-4000-8000-000000000002','STAFF');

insert into user_roles(user_id,role) values('c4710000-0000-4000-8000-000000000001','ADMIN');
create temp table fx(k text primary key,id uuid);create temp table data(k text primary key,v jsonb);grant all on fx,data to authenticated,service_role;
set local role authenticated;select set_config('request.jwt.claims','{"sub":"c4710000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into fx select 'client',id from save_client(auth.uid(),null,null,'Estimate','Household','+13035558740','estimate@example.test','EMAIL',null,null);
insert into fx select 'client2',id from save_client(auth.uid(),null,null,'Other','Household','+13035551463','other-estimate@example.test','EMAIL',null,null);
insert into fx select 'pet',id from save_patient(null,(select id from fx where k='client'),null,'Estimate Patient','Dog',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx select 'pet2',id from save_patient(null,(select id from fx where k='client2'),null,'Other Patient','Cat',null,null,'unknown',null,'unknown','unknown',null,null,null);
insert into fx select 'product',id from save_catalog_product(null,null,'Synthetic service','service','','visit',5,true);
insert into fx select k,gen_random_uuid() from unnest(array['estimate','estimate2','save','save2','closed','stale','line','line2'])k;
create function pg_temp.estimate_line(p_id uuid,p_quantity text,p_price jsonb,p_reason jsonb default 'null') returns jsonb language sql as $$select jsonb_build_object('id',p_id,'product_id',(select id from fx where k='product'),'product_version',1,'description','Chosen description','kind','service','unit','visit','quantity',p_quantity,'pricing',p_price,'pricing_reason',p_reason)$$;
insert into data select 'fields',jsonb_build_object('title','Care proposal','notes','','terms','Draft requires explicit later approval.','accept_by','2020-02-29','lines',jsonb_build_array(pg_temp.estimate_line((select id from fx where k='line'),'0.5','{"kind":"unit","unit_price_cents":"5"}'),pg_temp.estimate_line((select id from fx where k='line2'),'3','{"kind":"allocated","amount_cents":"0"}','"Included service"')));
insert into data select 'request',jsonb_build_object('estimate_id',(select id from fx where k='estimate'),'client_id',(select id from fx where k='client'),'pet_id',(select id from fx where k='pet'),'expected_version',null,'fields',v) from data where k='fields';
insert into data select 'receipt',save_native_estimate_draft((select id from fx where k='save'),v) from data where k='request';
insert into fx select k,gen_random_uuid() from unnest(array['prep1','prep2','prep3','pub1','pub2','withdraw','closepub'])k;
create function pg_temp.prepare_request(v integer) returns jsonb language sql as $$select jsonb_build_object('target',preview#>'{context,target}','draft_version',v,'expected_source_hash',preview->'source_hash','expected_publication_head',preview#>'{context,publication_head}','replaces_publication_id',preview#>'{context,current_publication_id}') from(select preview_native_estimate_publication((select id from fx where k='estimate'),(select id from fx where k='client'),v)preview)p$$;
create function pg_temp.publish_request(p_key text) returns jsonb language sql as $$select jsonb_build_object('target',v#>'{request,target}','preparation_id',v->'id','expected_draft_version',v#>'{request,draft_version}','expected_publication_head',v#>'{request,expected_publication_head}','expected_content_hash',v->'content_hash','expected_artifact_hash',v#>'{artifact,sha256}','replaces_publication_id',v#>'{request,replaces_publication_id}','attest_document_review',true,'attest_pricing_review',true,'attest_terms_review',true) from data where data.k=p_key$$;
insert into data select 'future-request',jsonb_set(jsonb_set(v,'{expected_version}','1'),'{fields,accept_by}','"2099-12-31"') from data where k='request';
select save_native_estimate_draft(gen_random_uuid(),(select v from data where k='future-request'));
-- Before the name changed, estimates were prepared under the longer name.
reset role;
create temp table current_name as select pg_get_functiondef('public.native_estpub_practice()'::regprocedure) source;
create or replace function public.native_estpub_practice() returns jsonb language sql stable security definer set search_path=public as
 $$select '{"version":1,"name":"The Living Room Veterinary Care","address":"2619 Spruce Street, Boulder, CO","domain":"thelivingroom.vet"}'::jsonb$$;
set local role authenticated;
insert into data select 'prep1-request',pg_temp.prepare_request(2);
insert into data select 'prep1',prepare_native_estimate_publication((select id from fx where k='prep1'),v) from data where k='prep1-request';
insert into data values('html',to_jsonb('<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src ''none''; style-src ''unsafe-inline''; base-uri ''none''; form-action ''none''"></head><body><p>Synthetic captured estimate: $0.03 &lt;a href=&quot;javascript:alert(1)&quot;&gt;special&lt;/a&gt; &lt;img src=x onerror=&quot;bad&quot;&gt; url(example) @import text</p></body></html>'::text));
set local role service_role;select set_config('request.jwt.claims','{"sub":"c4710000-0000-4000-8000-000000000001","role":"service_role"}',true);
insert into data select 'artifact',capture_native_estimate_publication_artifact((select id from fx where k='prep1'),'c4710000-0000-4000-8000-000000000001',(select v->>'content_hash' from data where k='prep1'),1,replace(encode(convert_to((select v#>>'{}' from data where k='html'),'UTF8'),'base64'),E'\n',''));
set local role authenticated;select set_config('request.jwt.claims','{"sub":"c4710000-0000-4000-8000-000000000001","role":"authenticated"}',true);
update data set v=recover_native_estimate_preparation((select id from fx where k='prep1')) where k='prep1';
select set_config('request.jwt.claims','{"sub":"c4710000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select set_config('request.jwt.claims','{"sub":"c4710000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into data select 'pub1-request',pg_temp.publish_request('prep1');
insert into data select 'pub1',publish_native_estimate((select id from fx where k='pub1'),v) from data where k='pub1-request';
select is((select v#>>'{context,practice,name}' from data where k='prep1'),'The Living Room Veterinary Care','The fixture was published under the old name');

reset role;
do $$begin execute(select source from current_name);end$$;
discard plans;
set local role authenticated;
create function pg_temp.current_publication() returns jsonb language sql as $$select read_native_estimate_publication((select id from fx where k='estimate'),(select id from fx where k='client'))$$;
select is(pg_temp.current_publication()->>'current_status','open','An estimate published under the old name is still open');
select is(recover_native_estimate_preparation((select id from fx where k='prep1'))#>>'{snapshot,practice,name}','The Living Room Veterinary Care','It keeps the name it was issued with');
select is(convert_from(decode(read_native_estimate_publication_artifact((select id from fx where k='prep1'),(select id from fx where k='client'),(select v->>'sha256' from data where k='artifact'))->>'content_base64','base64'),'UTF8'),(select v#>>'{}' from data where k='html'),'Its stored document still opens and verifies');
reset role;
select isnt(public.native_estpub_lifecycle((select id from fx where k='estimate')),null,'The estimate history verifies');
set local role authenticated;
select is(preview_native_estimate_publication((select id from fx where k='estimate'),(select id from fx where k='client'),2)#>>'{context,practice,name}','The Living Room Vet','A new estimate uses the client-facing name');
select is(prepare_native_estimate_publication((select id from fx where k='prep2'),pg_temp.prepare_request(2))#>>'{snapshot,practice,name}','The Living Room Vet','and is prepared with it');
select isnt(recover_native_estimate_preparation((select id from fx where k='prep2')),null,'and verifies');

-- An administrator changes the details. New estimates follow; prepared ones do not move.
select public.save_clinic_details(auth.uid(),gen_random_uuid(),1,(select v||'{"name":"Synthetic Clinic","address":{"street":"1 Synthetic Way","city":"Boulder","state":"CO","postal_code":"80302"}}' from(select public.read_clinic_details(auth.uid())#>'{current,definition}' v)d),'Synthetic move');
select is(preview_native_estimate_publication((select id from fx where k='estimate'),(select id from fx where k='client'),2)#>'{context,practice}','{"version":1,"name":"Synthetic Clinic","address":"1 Synthetic Way, Boulder, CO","domain":"thelivingroom.vet"}'::jsonb,'A new estimate reads the saved details');
select is(prepare_native_estimate_publication((select id from fx where k='prep3'),pg_temp.prepare_request(2))#>>'{snapshot,practice,name}','Synthetic Clinic','and is prepared with them');
select is(recover_native_estimate_preparation((select id from fx where k='prep2'))#>>'{snapshot,practice,name}','The Living Room Vet','An estimate prepared before the change keeps its details and still verifies');
select is(recover_native_estimate_preparation((select id from fx where k='prep1'))#>>'{snapshot,practice,name}','The Living Room Veterinary Care','So does one from before the name change');
select is(pg_temp.current_publication()->>'current_status','open','The published estimate is still open');
reset role;
select ok(not public.native_estpub_practice_issued(v),label) from (values
 ('{"version":1,"name":"Another Clinic","address":"2619 Spruce Street, Boulder, CO","domain":"thelivingroom.vet"}'::jsonb,'Any other name is refused'),
 ('{"version":1,"name":"The Living Room Veterinary Care","address":"1 Other Street","domain":"thelivingroom.vet"}','The old name with another address is refused'),
 ('{"version":1,"name":"Synthetic Clinic","address":"2619 Spruce Street, Boulder, CO","domain":"thelivingroom.vet"}','A saved name with an address from another version is refused'),
 (null,'A missing clinic is refused'))c(v,label);
select * from finish();
rollback;
