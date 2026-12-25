begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

insert into auth.users(id,email,raw_user_meta_data) values
 ('c2000000-0000-4000-8000-000000000001','signoff-vet@example.test','{"first_name":"Synthetic","last_name":"Vet"}'),
 ('c2000000-0000-4000-8000-000000000002','signoff-admin@example.test','{"first_name":"Synthetic","last_name":"Admin"}'),
 ('c2000000-0000-4000-8000-000000000003','signoff-staff@example.test','{"first_name":"Synthetic","last_name":"Staff"}'),
 ('c2000000-0000-4000-8000-000000000004','signoff-former@example.test','{"first_name":"Synthetic","last_name":"Former"}');
update public.profiles set is_active=id::text not like '%4' where id::text like 'c2000000%';
insert into public.user_roles(user_id,role) values
 ('c2000000-0000-4000-8000-000000000001','DVM'),('c2000000-0000-4000-8000-000000000002','ADMIN'),
 ('c2000000-0000-4000-8000-000000000003','STAFF'),('c2000000-0000-4000-8000-000000000004','DVM') on conflict do nothing;
create function pg_temp.sign_in(p_last text) returns void language sql as $$
 select set_config('request.jwt.claims',json_build_object('sub','c2000000-0000-4000-8000-00000000000'||p_last,'role','authenticated')::text,true)
$$;
create function pg_temp.save(p_id text,p_expected integer,p_action text,p_note text default 'Synthetic review of sample packages',p_form integer default 14)
returns jsonb language sql as $$
 select public.save_record_release_signoff(auth.uid(),('c3000000-0000-4000-8000-00000000000'||p_id)::uuid,p_expected,p_action,p_form,p_note)
$$;
create function pg_temp.state() returns text language sql as $$ select public.read_record_release_signoff(auth.uid())->>'state' $$;

-- Installing the migration signs nothing.
select is((select count(*) from public.record_release_policy),0::bigint,'No sign-off exists by default');
select is((select count(*) from public.record_release_signoffs),0::bigint,'No history exists by default');
select matches((select pg_get_constraintdef(oid) from pg_constraint where conname='record_release_policy_accepted_schema_version_check'),
 '<= '||public.record_release_form_version()||'\)','The form signed off is the newest form the server allows');

-- Nothing is reachable without the functions.
select ok(not has_table_privilege(r,t,p),r||' cannot '||p||' '||t)
 from unnest(array['anon','authenticated','service_role'])r,unnest(array['public.record_release_policy','public.record_release_signoffs','public.record_request_disclosure_policy'])t,
  unnest(array['INSERT','UPDATE','DELETE','TRUNCATE'])p;
select ok(not has_table_privilege(r,'public.record_release_signoffs','SELECT'),r||' cannot read history directly') from unnest(array['anon','authenticated','service_role'])r;
select ok((select relrowsecurity from pg_class where oid='public.record_release_signoffs'::regclass),'Row-level security is on');
select ok(not has_function_privilege(r,f,'EXECUTE'),r||' cannot call '||f) from unnest(array['anon','service_role'])r,unnest(array[
 'public.read_record_release_signoff(uuid)','public.save_record_release_signoff(uuid,uuid,integer,text,integer,text)'])f;

set local role authenticated;
-- Who may sign
select pg_temp.sign_in('3');
select is(pg_temp.state(),'never','Staff can see that nobody has signed');
select is(public.read_record_release_signoff(auth.uid())->'signers' ? 'Synthetic Vet',true,'Staff see whom to ask');
select is(public.read_record_release_signoff(auth.uid())->'signers' ? 'Synthetic Former',false,'A former veterinarian is not listed');
select is(public.read_record_release_signoff(auth.uid())->>'can_sign','false','Staff cannot sign');
select throws_ok($$select pg_temp.save('1',0,'signed')$$,'42501','Only a veterinarian can sign this off','Staff sign-off is refused');
select pg_temp.sign_in('2');
select throws_ok($$select pg_temp.save('1',0,'signed')$$,'42501','Only a veterinarian can sign this off','An administrator cannot give clinical acceptance');
select throws_ok($$select public.save_record_release_signoff('c2000000-0000-4000-8000-000000000001',gen_random_uuid(),0,'signed',14,'Synthetic')$$,
 '42501',null,'Nobody signs as someone else');
select pg_temp.sign_in('4');
select throws_ok($$select pg_temp.save('1',0,'signed')$$,'42501',null,'A former veterinarian cannot sign');

-- Signing
select pg_temp.sign_in('1');
select throws_ok($$select pg_temp.save('1',0,'signed','   ')$$,'23514',null,'The note of what was reviewed is required');
select throws_ok($$select pg_temp.save('1',0,'signed','Synthetic',13)$$,'PT409',null,'An older form cannot be signed by mistake');
select throws_ok($$select pg_temp.save('1',0,'approve')$$,'23514',null,'Only two actions exist');
select throws_ok($$select pg_temp.save('1',0,null)$$,'23514',null,'An action is required');
select throws_ok($$select pg_temp.save('1',0,'withdrawn')$$,'23514','There is no sign-off to withdraw','Nothing to withdraw yet');
select is(pg_temp.save('1',0,'signed')->>'actor_name','Synthetic Vet','The veterinarian signs as themselves');
select is(pg_temp.save('1',0,'signed')->>'version','1','A repeated save returns the first one');
select throws_ok($$select pg_temp.save('1',0,'signed','Different note')$$,'23514',null,'A save id cannot be reused for something else');
select throws_ok($$select pg_temp.save('2',0,'signed')$$,'PT409',null,'A stale screen is refused');
select throws_ok($$select pg_temp.save('2',1,'signed')$$,'23514','This form is already signed off','It is not signed twice');
select is(pg_temp.state(),'signed','The screen shows it signed');
reset role;
select is((select enabled and accepted_by='Synthetic Vet' and accepted_at<=now() and accepted_schema_version=14
 and acceptance_reference='Synthetic review of sample packages' from public.record_release_policy where id),true,'The record every release check reads is complete');
select is((select count(*) from public.record_request_disclosure_policy),0::bigint,'Third-party disclosure is not opened');
select is((select count(*) from public.audit_logs where table_name='record_release_policy' and user_id='c2000000-0000-4000-8000-000000000001'),1::bigint,'The existing audit names the signer');
select is((select count(*) from public.audit_logs where table_name='record_release_signoffs'),1::bigint,'The history is audited');
select throws_ok($$update public.record_release_signoffs set note='changed'$$,null,null,'History cannot be edited');
select throws_ok($$delete from public.record_release_signoffs$$,null,null,'History cannot be deleted');

-- A newer form waits for a new sign-off.
update public.record_release_policy set accepted_schema_version=13 where id;
set local role authenticated;
select is(pg_temp.state(),'older_form','An earlier form does not cover the newest one');
select is(pg_temp.save('3',1,'signed','Synthetic review of the newest form')->>'version','2','The newest form can then be signed');

-- Withdrawing
select pg_temp.sign_in('3');
select throws_ok($$select pg_temp.save('4',2,'withdrawn')$$,'42501',null,'Staff cannot withdraw');
select pg_temp.sign_in('2');
select is(pg_temp.save('4',2,'withdrawn','Synthetic concern')->>'action','withdrawn','An administrator can stop releases');
select is(pg_temp.state(),'withdrawn','The screen shows it withdrawn');
select is(public.read_record_release_signoff(auth.uid())->>'signed_by','Synthetic Vet','Who signed stays on the record');
select throws_ok($$select pg_temp.save('5',3,'signed')$$,'42501',null,'An administrator cannot turn it back on');
select is(jsonb_array_length(public.read_record_release_signoff(auth.uid())->'history'),3,'Every step is in the history');
reset role;
select is((select enabled from public.record_release_policy where id),false,'Release checks see the withdrawal');
set local role authenticated;
select pg_temp.sign_in('1');
select is(pg_temp.save('5',3,'signed','Synthetic second review')->>'version','4','A veterinarian can sign again');
select * from finish();
rollback;
