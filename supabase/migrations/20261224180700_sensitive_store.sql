-- In-house payroll, part 3: Social Security numbers and bank accounts.
-- The database never sees a number. An edge function encrypts it and passes ciphertext, the key's id, the nonce and the last
-- four digits. Only the service role can write or fetch ciphertext, and it must name the signed-in person it checked.
-- The values written here are never copied into workforce.audit, workforce.mutation_receipts or anything a browser receives.
-- The row id is the request id, so a retry is recognised without hashing what was sent.
-- Each row's id is known to the caller before it encrypts, so it can bind the ciphertext to its row (AES-GCM additional data): p_id for
-- payroll_sensitive_write, and p_id plus the field name for the two halves of a bank account. Writes and fetches give the ids back.
-- Whoever typed an account or a split never confirms it, whoever it belongs to.
-- A new or changed bank account pays nobody until a pay manager other than its owner confirms it and its hold date arrives.
-- Until then the account confirmed before it, if any, stays in use. The person is told each time their account changes.
-- Contractors use the same store: staff_id is then the contractor's id (workforce.contractors in 20261224181500), which is why it has
-- no foreign key here. require_filer checks that the owner exists.
-- Net pay can be split between a person's accounts. A split waits and is confirmed exactly like an account, and stays in force until
-- another split replaces it: saving a new account alone does not change where a split sends the money.
-- Runs after 20261224180600 (employee tax profiles).
begin;
create table workforce.sensitive_values(
 id uuid primary key,staff_id uuid not null,
 field text not null check(field in('SSN','EIN','BANK_ROUTING','BANK_ACCOUNT')),
 -- Base64. Too long to be a number typed by mistake: AES-GCM adds a 16-byte tag to even the shortest value.
 ciphertext text check(length(ciphertext)between 28 and 4096 and ciphertext~'^[A-Za-z0-9+/]+={0,2}$'),
 nonce text check(nonce~'^[A-Za-z0-9+/]{16}$'),
 key_id text check(key_id~'^[A-Za-z0-9._:-]{1,64}$'),
 last_four text not null check(last_four~'^[0-9]{4}$'),
 written_by uuid not null,written_at timestamptz not null default now(),seq bigint generated always as identity,
 erased_at timestamptz,erased_by uuid,
 -- Complete, or erased. Nothing in between.
 check(case when erased_at is null then num_nonnulls(ciphertext,nonce,key_id)=3 and erased_by is null else num_nonnulls(ciphertext,nonce,key_id)=0 and erased_by is not null end));
create index sensitive_values_latest on workforce.sensitive_values(staff_id,field,seq desc);
-- One bank account: the routing and account values saved together, what kind it is, and a keyed fingerprint made outside the
-- database, so a changed account can be noticed without anyone seeing the number.
create table workforce.bank_accounts(
 id uuid primary key,staff_id uuid not null,
 routing_value_id uuid not null unique references workforce.sensitive_values(id),account_value_id uuid not null unique references workforce.sensitive_values(id),
 account_type text not null check(account_type in('CHECKING','SAVINGS')),holder text not null check(holder in('CONSUMER','BUSINESS')),
 last_four text not null check(last_four~'^[0-9]{4}$'),fingerprint text check(fingerprint~'^[0-9a-f]{64}$'),
 hold_until date not null,written_by uuid not null,written_at timestamptz not null default now(),seq bigint generated always as identity,erased_at timestamptz,
 check((erased_at is null)=(fingerprint is not null)));
create index bank_accounts_staff on workforce.bank_accounts(staff_id,seq desc);
create table workforce.bank_account_decisions(
 account_id uuid primary key references workforce.bank_accounts(id),staff_id uuid not null,decision text not null check(decision in('CONFIRMED','REJECTED')),
 decided_by uuid not null,decided_at timestamptz not null default now(),note text not null default''check(length(note)<=500),
 check(decision='REJECTED'or decided_by<>staff_id));
-- How one person's net pay is split. parts: [{account_id, rule}], where rule is the payments module's SplitRule: {kind: FIXED, cents},
-- {kind: PERCENT, basisPoints} or {kind: REMAINDER}, exactly one of the last. [] goes back to one account.
create table workforce.pay_splits(
 id uuid primary key,staff_id uuid not null references public.profiles(id),parts jsonb not null check(jsonb_typeof(parts)='array'and jsonb_array_length(parts)<=10),
 hold_until date not null,saved_by uuid not null,saved_at timestamptz not null default now(),seq bigint generated always as identity);
create index pay_splits_staff on workforce.pay_splits(staff_id,seq desc);
create table workforce.pay_split_decisions(
 split_id uuid primary key references workforce.pay_splits(id),staff_id uuid not null,decision text not null check(decision in('CONFIRMED','REJECTED')),
 decided_by uuid not null,decided_at timestamptz not null default now(),note text not null default''check(length(note)<=500),
 check(decision='REJECTED'or decided_by<>staff_id));
-- Things a person must be told about their own pay setup. The app shows them; reading one marks it seen.
create table workforce.staff_notices(
 id uuid primary key default gen_random_uuid(),staff_id uuid not null references public.profiles(id),
 kind text not null check(kind in('BANK_ACCOUNT_CHANGED','BANK_ACCOUNT_CONFIRMED','BANK_ACCOUNT_REJECTED','PAY_SPLIT_CHANGED','PAY_SPLIT_CONFIRMED','PAY_SPLIT_REJECTED')),
 subject_id uuid not null,details jsonb not null default'{}',created_at timestamptz not null default now(),seen_at timestamptz);
create index staff_notices_staff on workforce.staff_notices(staff_id,created_at desc);
-- One row for every value handed out, written in the same transaction that returns it.
create table workforce.sensitive_access_log(
 id bigint generated always as identity primary key,value_id uuid not null references workforce.sensitive_values(id),
 staff_id uuid not null,field text not null,requested_by uuid not null,
 purpose text not null check(purpose~'^[A-Z][A-Z0-9_]{2,39}$'),run_id uuid,accessed_at timestamptz not null default now());
create index sensitive_access_log_staff on workforce.sensitive_access_log(staff_id,accessed_at);
-- The only changes ever allowed: erasing a value or a fingerprint once, marking a notice seen once, and moving a value to a new key.
create function workforce.keep_sensitive()returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare may text[]:=case tg_table_name when'sensitive_values'then array['ciphertext','nonce','key_id','erased_at','erased_by']when'bank_accounts'then array['fingerprint','erased_at']else array['seen_at']end;
 stamp text:=case when tg_table_name='staff_notices'then'seen_at'else'erased_at'end;
 turned text[]:=case tg_table_name when'sensitive_values'then array['ciphertext','nonce','key_id']when'bank_accounts'then array['fingerprint']end;begin
 -- The same value under another key, or the same account under another fingerprint secret. Only payroll_sensitive_rotation_write turns this on.
 if tg_op='UPDATE'and turned is not null and current_setting('workforce.rotating',true)='on'and to_jsonb(old)->'erased_at'='null'::jsonb and to_jsonb(new)-turned=to_jsonb(old)-turned then return new;end if;
 if tg_op='UPDATE'and to_jsonb(old)->stamp='null'::jsonb and to_jsonb(new)->stamp<>'null'::jsonb and to_jsonb(new)-may=to_jsonb(old)-may then return new;end if;
 raise exception 'Payroll records are permanent; add a correcting record instead'using errcode='PT409';end$$;
do $$declare n text;begin foreach n in array array['sensitive_values','bank_accounts','bank_account_decisions','pay_splits','pay_split_decisions','staff_notices','sensitive_access_log']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.%I()',n||'_permanent',n,
  case when n in('sensitive_values','bank_accounts','staff_notices')then'keep_sensitive'else'keep_appended'end);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

-- Checked in the functions as well as by the table, so a refused value is never echoed back in a "failing row" message.
create function workforce.check_encrypted(p_ciphertext text,p_nonce text,p_key_id text,p_last_four text)returns void language plpgsql immutable set search_path=pg_catalog as $$begin
 if num_nulls(p_ciphertext,p_nonce,p_key_id,p_last_four)>0 or length(p_ciphertext)not between 28 and 4096 or p_ciphertext!~'^[A-Za-z0-9+/]+={0,2}$'
  or p_nonce!~'^[A-Za-z0-9+/]{16}$'or p_key_id!~'^[A-Za-z0-9._:-]{1,64}$'or p_last_four!~'^[0-9]{4}$'then
  raise exception 'Send encrypted text, its nonce, the key id and the last four digits'using errcode='23514';end if;end$$;
-- A person may file their own number; anyone else's, and a contractor's, needs a pay manager. Always with a two-step sign-in.
create function workforce.require_filer(p_actor uuid,p_staff uuid,p_aal text)returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if not coalesce(public.is_active_staff(p_actor),false)or not(coalesce(p_actor=p_staff,false)or workforce.can_manage(p_actor,true))then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.require_two_step(p_aal);
 if workforce.payee_name(p_staff)is null then raise exception 'Staff member not found'using errcode='23514';end if;end$$;

-- Service role only. A Social Security number, or a contractor's EIN given instead of one. The newest of the two is the one in use. Bank numbers go through payroll_bank_account_write, which saves both parts together.
create function public.payroll_sensitive_write(p_id uuid,p_actor uuid,p_staff uuid,p_field text,p_ciphertext text,p_nonce text,p_key_id text,p_last_four text,p_aal text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare prior workforce.sensitive_values;begin
 perform workforce.inhouse_lock();
 perform workforce.require_filer(p_actor,p_staff,p_aal);
 if num_nulls(p_id,p_actor,p_staff,p_field)>0 then raise exception 'Invalid request'using errcode='23514';end if;
 if p_field in('BANK_ROUTING','BANK_ACCOUNT')then raise exception 'Save the routing and account numbers together as one bank account'using errcode='23514';end if;
 if p_field not in('SSN','EIN')then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.check_encrypted(p_ciphertext,p_nonce,p_key_id,p_last_four);
 if p_field='EIN'and exists(select 1 from public.profiles where id=p_staff)then raise exception 'Only a contractor can give an EIN instead of a Social Security number'using errcode='23514';end if;
 select * into prior from workforce.sensitive_values where id=p_id;
 if found then
  if prior.written_by<>p_actor or prior.staff_id<>p_staff or prior.field<>p_field then raise exception 'Request was already used; start a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'staff_id',p_staff,'field',p_field);end if;
 insert into workforce.sensitive_values(id,staff_id,field,ciphertext,nonce,key_id,last_four,written_by)values(p_id,p_staff,p_field,p_ciphertext,p_nonce,p_key_id,p_last_four,p_actor);
 -- That a value changed, and whose. Never the value, its last four digits or its key.
 insert into workforce.audit(actor,action,subject,details)values(p_actor,'inhouse:sensitive_write',p_staff,jsonb_build_object('field',p_field,'id',p_id));
 return jsonb_build_object('id',p_id,'staff_id',p_staff,'field',p_field);end$$;

-- Service role only. A new or changed bank account: always unconfirmed, always on hold, and the person is told.
-- p_id becomes the account id. p_fingerprint covers the routing and account numbers together.
create function public.payroll_bank_account_write(p_id uuid,p_actor uuid,p_staff uuid,p_account_type text,p_holder text,p_fingerprint text,p_key_id text,
 p_routing_ciphertext text,p_routing_nonce text,p_routing_last_four text,p_account_ciphertext text,p_account_nonce text,p_account_last_four text,p_aal text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare prior workforce.bank_accounts;hold integer;until date;r uuid:=gen_random_uuid();n uuid:=gen_random_uuid();begin
 perform workforce.inhouse_lock();
 perform workforce.require_filer(p_actor,p_staff,p_aal);
 if num_nulls(p_id,p_actor,p_staff)>0 then raise exception 'Invalid request'using errcode='23514';end if;
 if p_account_type is null or p_account_type not in('CHECKING','SAVINGS')or p_holder is null or p_holder not in('CONSUMER','BUSINESS')then
  raise exception 'Say whether this is a checking or savings account, and personal or business'using errcode='23514';end if;
 if p_fingerprint is null or p_fingerprint!~'^[0-9a-f]{64}$'then raise exception 'Send the account''s keyed fingerprint'using errcode='23514';end if;
 perform workforce.check_encrypted(p_routing_ciphertext,p_routing_nonce,p_key_id,p_routing_last_four);
 perform workforce.check_encrypted(p_account_ciphertext,p_account_nonce,p_key_id,p_account_last_four);
 select * into prior from workforce.bank_accounts where id=p_id;
 if found then
  if prior.written_by<>p_actor or prior.staff_id<>p_staff or prior.fingerprint is distinct from p_fingerprint then raise exception 'Request was already used; start a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'staff_id',p_staff,'hold_until',prior.hold_until,'account_id',p_id,'routing_value_id',prior.routing_value_id,'account_value_id',prior.account_value_id);end if;
 select s.bank_hold_days into hold from workforce.inhouse_settings s;
 if hold is null then raise exception 'Needs setup: choose how many days a new bank account waits before it can be paid'using errcode='PT409';end if;
 until:=(now()at time zone'America/Denver')::date+hold;
 insert into workforce.sensitive_values(id,staff_id,field,ciphertext,nonce,key_id,last_four,written_by)
  values(r,p_staff,'BANK_ROUTING',p_routing_ciphertext,p_routing_nonce,p_key_id,p_routing_last_four,p_actor),(n,p_staff,'BANK_ACCOUNT',p_account_ciphertext,p_account_nonce,p_key_id,p_account_last_four,p_actor);
 insert into workforce.bank_accounts(id,staff_id,routing_value_id,account_value_id,account_type,holder,last_four,fingerprint,hold_until,written_by)
  values(p_id,p_staff,r,n,p_account_type,p_holder,p_account_last_four,p_fingerprint,until,p_actor);
 -- A contractor has no sign-in, so there is nobody to show a notice to.
 insert into workforce.staff_notices(staff_id,kind,subject_id,details)select p_staff,'BANK_ACCOUNT_CHANGED',p_id,
  jsonb_build_object('last_four',p_account_last_four,'account_type',p_account_type,'hold_until',until,'by_you',p_actor=p_staff,'by',(select full_name from public.profiles where id=p_actor))
  where exists(select 1 from public.profiles where id=p_staff);
 insert into workforce.audit(actor,action,subject,details)values(p_actor,'inhouse:bank_account_write',p_staff,jsonb_build_object('account_id',p_id,'hold_until',until));
 return jsonb_build_object('id',p_id,'staff_id',p_staff,'hold_until',until,'account_id',p_id,'routing_value_id',r,'account_value_id',n);end$$;

-- The newest account that is confirmed, past its hold and not erased.
create function workforce.newest_account(p_staff uuid,p_on date)returns workforce.bank_accounts language sql stable security definer set search_path=pg_catalog as $$
 select b from workforce.bank_accounts b join workforce.bank_account_decisions d on d.account_id=b.id and d.decision='CONFIRMED'
 where b.staff_id=p_staff and b.hold_until<=p_on and b.erased_at is null order by b.seq desc limit 1$$;
-- Every account in a split can be paid on this date.
create function workforce.split_ready(p_parts jsonb,p_on date)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select not exists(select 1 from jsonb_array_elements(p_parts)x where not exists(select 1 from workforce.bank_accounts b join workforce.bank_account_decisions d on d.account_id=b.id and d.decision='CONFIRMED'
  where b.id=(x->>'account_id')::uuid and b.hold_until<=p_on and b.erased_at is null))$$;
-- The split in force on a date: the newest one that is confirmed, past its hold, and whose accounts can all be paid.
create function workforce.pay_split_on(p_staff uuid,p_on date)returns workforce.pay_splits language sql stable security definer set search_path=pg_catalog as $$
 select s from workforce.pay_splits s join workforce.pay_split_decisions d on d.split_id=s.id and d.decision='CONFIRMED'
 where s.staff_id=p_staff and s.hold_until<=p_on and workforce.split_ready(s.parts,p_on)order by s.seq desc limit 1$$;
-- Where a payee's money goes on a date: the split in force, or everything to the newest account.
create function workforce.pay_accounts_on(p_staff uuid,p_on date)returns table(account_id uuid,rule jsonb,place bigint)language sql stable security definer set search_path=pg_catalog as $$
 with split as(select(x.e->>'account_id')::uuid as id,x.e->'rule'as r,x.n from jsonb_array_elements((workforce.pay_split_on(p_staff,p_on)).parts)with ordinality x(e,n))
 select id,r,n from split union all select b.id,'{"kind":"REMAINDER"}'::jsonb,1 from workforce.newest_account(p_staff,p_on)b where b.id is not null and not exists(select 1 from split)$$;
-- The one account for anything that is not split: a correction, a payment sent again, a contractor. It is the one that takes the rest.
create function workforce.bank_account_on(p_staff uuid,p_on date)returns workforce.bank_accounts language sql stable security definer set search_path=pg_catalog as $$
 select b from workforce.pay_accounts_on(p_staff,p_on)p join workforce.bank_accounts b on b.id=p.account_id where p.rule->>'kind'='REMAINDER'limit 1$$;
-- Whether someone may confirm an account or a split. Never its owner, and never the person who typed it.
create function workforce.bank_decider(p_actor uuid,p_staff uuid,p_written_by uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select workforce.second_person(p_actor,array[p_written_by],array[p_staff])$$;
-- status: ERASED, REJECTED, UNCONFIRMED, ON_HOLD, IN_USE, or REPLACED (confirmed once, now an older account).
create function public.payroll_bank_accounts_read(p_staff uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);today date:=(now()at time zone'America/Denver')::date;begin
 if not m and p_staff is distinct from a and p_staff is not null and workforce.second_person(a,'{}',array[p_staff])is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.two_step_unless_own(a,p_staff,m);
 return(select coalesce(jsonb_agg(jsonb_build_object('account_id',b.id,'staff_id',b.staff_id,'name',s.name,'last_four',b.last_four,'account_type',b.account_type,'holder',b.holder,
   'written_at',b.written_at,'written_by',w.full_name,'hold_until',b.hold_until,'decision',d.decision,'decided_at',d.decided_at,'decided_by',c.full_name,
   'status',case when b.erased_at is not null then'ERASED'when d.decision='REJECTED'then'REJECTED'when d.decision is null then'UNCONFIRMED'when b.hold_until>today then'ON_HOLD'
    when exists(select 1 from workforce.pay_accounts_on(b.staff_id,today)p where p.account_id=b.id)then'IN_USE'else'REPLACED'end,
   'can_confirm',b.erased_at is null and d.decision is null and workforce.bank_decider(a,b.staff_id,b.written_by)is null)order by s.name,b.staff_id,b.seq desc),'[]')
  from workforce.bank_accounts b cross join lateral(select workforce.payee_name(b.staff_id)as name)s left join public.profiles w on w.id=b.written_by
  left join workforce.bank_account_decisions d on d.account_id=b.id left join public.profiles c on c.id=d.decided_by
  -- Someone stepping in for a second pay manager sees only what they can confirm.
  where(p_staff is null or b.staff_id=p_staff)and(m or b.staff_id=a or(p_staff is not null and b.erased_at is null and d.decision is null and workforce.bank_decider(a,b.staff_id,b.written_by)is null)));end$$;
-- A pay manager confirms the account with its owner and records the answer. The owner can only say "this is not mine".
create function public.payroll_bank_account_decide(p_account uuid,p_decision text,p_note text default'')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();b workforce.bank_accounts;prior workforce.bank_account_decisions;begin
 perform workforce.inhouse_lock();
 select * into b from workforce.bank_accounts where id=p_account;
 if a is distinct from b.staff_id then
  if not workforce.can_manage(a,true)and workforce.bank_decider(a,b.staff_id,b.written_by)is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 end if;
 perform workforce.require_two_step();
 if p_account is null or p_decision is null or p_decision not in('CONFIRMED','REJECTED')or length(p_note)>500 then raise exception 'Invalid request'using errcode='23514';end if;
 if b.id is null then raise exception 'Bank account not found'using errcode='23514';end if;
 if a=b.staff_id and p_decision='CONFIRMED'then raise exception 'Someone else must confirm your bank account'using errcode='42501';end if;
 if p_decision='CONFIRMED'and workforce.bank_decider(a,b.staff_id,b.written_by)='FIRST'then raise exception 'Someone other than the person who entered this account must confirm it'using errcode='42501';end if;
 select * into prior from workforce.bank_account_decisions where account_id=p_account;
 if found then
  if prior.decision<>p_decision or prior.decided_by<>a then raise exception 'This bank account was already decided; refresh'using errcode='PT409';end if;
  return jsonb_build_object('account_id',p_account,'decision',p_decision);end if;
 if b.erased_at is not null then raise exception 'This bank account was erased'using errcode='PT409';end if;
 insert into workforce.bank_account_decisions(account_id,staff_id,decision,decided_by,note)values(p_account,b.staff_id,p_decision,a,coalesce(btrim(p_note),''));
 insert into workforce.staff_notices(staff_id,kind,subject_id,details)select b.staff_id,'BANK_ACCOUNT_'||p_decision,p_account,
  jsonb_build_object('last_four',b.last_four,'account_type',b.account_type,'hold_until',b.hold_until,'by_you',a=b.staff_id,'by',(select full_name from public.profiles where id=a))
  where exists(select 1 from public.profiles where id=b.staff_id);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:bank_account_decide',b.staff_id,jsonb_build_object('account_id',p_account,'decision',p_decision));
 return jsonb_build_object('account_id',p_account,'decision',p_decision);end$$;

-- ---------- Splitting net pay ----------
create function workforce.is_split(p_parts jsonb)returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 if jsonb_typeof(p_parts)is distinct from'array'or jsonb_array_length(p_parts)>10 then return false;end if;
 if p_parts='[]'::jsonb then return true;end if;
 return coalesce(not exists(select 1 from jsonb_array_elements(p_parts)x where not coalesce(jsonb_typeof(x)='object'and x-array['account_id','rule']='{}'::jsonb and x->>'account_id'~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'and
   case x->'rule'->>'kind'when'FIXED'then(x->'rule')-array['kind','cents']='{}'::jsonb and workforce.is_cents(x->'rule'->'cents',1)and(x->'rule'->>'cents')::bigint<=100000000
    when'PERCENT'then(x->'rule')-array['kind','basisPoints']='{}'::jsonb and workforce.is_cents(x->'rule'->'basisPoints',1)and(x->'rule'->>'basisPoints')::bigint<10000 when'REMAINDER'then(x->'rule')-'kind'='{}'::jsonb else false end,false))
  and(select count(*)filter(where x->'rule'->>'kind'='REMAINDER')=1 and count(distinct x->>'account_id')=count(*)from jsonb_array_elements(p_parts)x)
  and(select coalesce(sum((x->'rule'->>'basisPoints')::bigint),0)<=10000 from jsonb_array_elements(p_parts)x where x->'rule'->>'kind'='PERCENT'),false);end$$;
-- status: REJECTED, UNCONFIRMED, ON_HOLD, WAITING_FOR_ACCOUNT (one of its accounts cannot be paid yet), IN_USE or REPLACED.
create function public.payroll_pay_split_read(p_staff uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);today date:=(now()at time zone'America/Denver')::date;begin
 if not m and p_staff is distinct from a and p_staff is not null and workforce.second_person(a,'{}',array[p_staff])is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.two_step_unless_own(a,p_staff,m);
 return(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'staff_id',s.staff_id,'name',p.full_name,
   'parts',(select coalesce(jsonb_agg(jsonb_build_object('account_id',b.id,'last_four',b.last_four,'account_type',b.account_type,'rule',x.e->'rule')order by x.n),'[]')from jsonb_array_elements(s.parts)with ordinality x(e,n)join workforce.bank_accounts b on b.id=(x.e->>'account_id')::uuid),
   'saved_at',s.saved_at,'saved_by',w.full_name,'hold_until',s.hold_until,'decision',d.decision,'decided_at',d.decided_at,'decided_by',c.full_name,
   'status',case when d.decision='REJECTED'then'REJECTED'when d.decision is null then'UNCONFIRMED'when s.hold_until>today then'ON_HOLD'when(workforce.pay_split_on(s.staff_id,today)).id=s.id then'IN_USE'
    when not workforce.split_ready(s.parts,today)then'WAITING_FOR_ACCOUNT'else'REPLACED'end,
   'can_confirm',d.decision is null and workforce.bank_decider(a,s.staff_id,s.saved_by)is null)order by p.full_name,s.staff_id,s.seq desc),'[]')
  from workforce.pay_splits s join public.profiles p on p.id=s.staff_id left join public.profiles w on w.id=s.saved_by left join workforce.pay_split_decisions d on d.split_id=s.id left join public.profiles c on c.id=d.decided_by
  where(p_staff is null or s.staff_id=p_staff)and(m or s.staff_id=a or(p_staff is not null and d.decision is null and workforce.bank_decider(a,s.staff_id,s.saved_by)is null)));end$$;
-- Saves a person's whole split, by them or a pay manager. It waits as long as a new bank account does, and the person is told.
create function public.payroll_pay_split_save(p_id uuid,p_staff uuid,p_parts jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(p_staff::text||p_parts::text);hold integer;until date;begin
 perform workforce.inhouse_lock();
 perform workforce.require_filer(a,p_staff,coalesce(auth.jwt()->>'aal',''));
 if num_nulls(p_id,p_staff,p_parts)>0 or length(p_parts::text)>5000 then raise exception 'Invalid request'using errcode='23514';end if;
 if not workforce.is_split(p_parts)then raise exception 'Use each account once, and choose exactly one account to take the rest of the pay'using errcode='23514';end if;
 if workforce.was_saved('pay_split',p_id,a,h)then return(select jsonb_build_object('id',p_id,'staff_id',p_staff,'hold_until',s.hold_until)from workforce.pay_splits s where s.id=p_id);end if;
 if not exists(select 1 from public.profiles where id=p_staff)then raise exception 'Staff member not found'using errcode='23514';end if;
 if exists(select 1 from jsonb_array_elements(p_parts)x where not exists(select 1 from workforce.bank_accounts b where b.id=(x->>'account_id')::uuid and b.staff_id=p_staff and b.erased_at is null
   and not exists(select 1 from workforce.bank_account_decisions d where d.account_id=b.id and d.decision='REJECTED')))then raise exception 'Bank account not found'using errcode='23514';end if;
 select s.bank_hold_days into hold from workforce.inhouse_settings s;
 if hold is null then raise exception 'Needs setup: choose how many days a new bank account waits before it can be paid'using errcode='PT409';end if;
 until:=(now()at time zone'America/Denver')::date+hold;
 insert into workforce.pay_splits(id,staff_id,parts,hold_until,saved_by)values(p_id,p_staff,p_parts,until,a);
 insert into workforce.staff_notices(staff_id,kind,subject_id,details)values(p_staff,'PAY_SPLIT_CHANGED',p_id,jsonb_build_object('accounts',jsonb_array_length(p_parts),'hold_until',until,'by_you',a=p_staff,'by',(select full_name from public.profiles where id=a)));
 perform workforce.note_saved('pay_split',p_id,a,h,p_staff,jsonb_build_object('id',p_id,'accounts',jsonb_array_length(p_parts),'hold_until',until));
 return jsonb_build_object('id',p_id,'staff_id',p_staff,'hold_until',until);end$$;
-- The same people who may confirm a bank account confirm a split. The owner can only say "this is not mine".
create function public.payroll_pay_split_decide(p_id uuid,p_decision text,p_note text default'')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();s workforce.pay_splits;prior workforce.pay_split_decisions;begin
 perform workforce.inhouse_lock();
 select * into s from workforce.pay_splits where id=p_id;
 if a is distinct from s.staff_id then
  if not workforce.can_manage(a,true)and workforce.bank_decider(a,s.staff_id,s.saved_by)is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 end if;
 perform workforce.require_two_step();
 if p_id is null or p_decision is null or p_decision not in('CONFIRMED','REJECTED')or length(p_note)>500 then raise exception 'Invalid request'using errcode='23514';end if;
 if s.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if a=s.staff_id and p_decision='CONFIRMED'then raise exception 'Someone else must confirm how your pay is split'using errcode='42501';end if;
 if p_decision='CONFIRMED'and workforce.bank_decider(a,s.staff_id,s.saved_by)='FIRST'then raise exception 'Someone other than the person who entered this split must confirm it'using errcode='42501';end if;
 select * into prior from workforce.pay_split_decisions where split_id=p_id;
 if found then
  if prior.decision<>p_decision or prior.decided_by<>a then raise exception 'This was already decided; refresh'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'decision',p_decision);end if;
 insert into workforce.pay_split_decisions(split_id,staff_id,decision,decided_by,note)values(p_id,s.staff_id,p_decision,a,coalesce(btrim(p_note),''));
 insert into workforce.staff_notices(staff_id,kind,subject_id,details)values(s.staff_id,'PAY_SPLIT_'||p_decision,p_id,jsonb_build_object('accounts',jsonb_array_length(s.parts),'hold_until',s.hold_until,'by_you',a=s.staff_id,'by',(select full_name from public.profiles where id=a)));
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:pay_split_decide',s.staff_id,jsonb_build_object('id',p_id,'decision',p_decision));
 return jsonb_build_object('id',p_id,'decision',p_decision);end$$;

create function public.payroll_notices_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 return(select coalesce(jsonb_agg(to_jsonb(n)-'staff_id'order by n.created_at desc,n.id),'[]')from workforce.staff_notices n where n.staff_id=a);end$$;
-- Only by the person it is for, with a two-step sign-in: a seen notice counts as them knowing their pay goes somewhere new.
create function public.payroll_notice_seen(p_id uuid)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 perform workforce.require_two_step();
 update workforce.staff_notices set seen_at=now()where id=p_id and staff_id=a and seen_at is null;
 if not found and not exists(select 1 from workforce.staff_notices where id=p_id and staff_id=a)then raise exception 'Record not found'using errcode='23514';end if;
 return jsonb_build_object('id',p_id,'action','notice_seen');end$$;

-- Last four digits only. Pay managers see everyone; anyone else sees their own.
create function public.payroll_sensitive_read(p_staff uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);begin
 if not m and p_staff is distinct from a and p_staff is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.two_step_unless_own(a,p_staff,m);
 return(select coalesce(jsonb_agg(jsonb_build_object('staff_id',v.staff_id,'field',v.field,'last_four',v.last_four,'written_at',v.written_at,'erased',v.erased_at is not null)order by v.staff_id,v.field),'[]')
  from(select distinct on(x.staff_id,x.field)x.* from workforce.sensitive_values x
   where case when m then p_staff is null or x.staff_id=p_staff else x.staff_id=a end order by x.staff_id,x.field,x.seq desc)v);end$$;

-- Service role only: ciphertext for building a payment or tax file. Every value returned is logged with who asked and why.
-- A Social Security number leaves only for a file a second person approved: p_approval is that request's id, p_purpose its kind, p_actor who asked.
-- It must still be unused (see export_status in 20261224181400). Bank numbers come only from the accounts each person can be paid into today: one, or each account in their split. Someone without one is simply not in the answer.
create function public.payroll_sensitive_fetch(p_actor uuid,p_purpose text,p_fields text[],p_staff uuid[],p_run uuid default null,p_aal text default null,p_approval uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;n integer;today date:=(now()at time zone'America/Denver')::date;begin
 perform workforce.inhouse_lock();
 perform workforce.require_service_actor(p_actor);perform workforce.require_two_step(p_aal);
 if p_purpose is null or p_purpose!~'^[A-Z][A-Z0-9_]{2,39}$'or p_fields is null or cardinality(p_fields)not between 1 and 4 or not p_fields<@array['SSN','EIN','BANK_ROUTING','BANK_ACCOUNT']
  or p_staff is null or cardinality(p_staff)not between 1 and 500 or(p_approval is not null and not'SSN'=any(p_fields))then raise exception 'Invalid request'using errcode='23514';end if;
 if'SSN'=any(p_fields)and not exists(select 1 from workforce.export_requests q where q.id=p_approval and q.requested_by=p_actor and q.kind=p_purpose and workforce.export_status(q.id)='APPROVED')then
  raise exception 'Ask a second person to approve making this file first. An approval lasts one day and covers one file'using errcode='PT409',hint='EXPORT_NOT_APPROVED';end if;
 with people as(select distinct x as staff_id from unnest(p_staff)x),
 wanted as(
  select v.id,null::uuid as account_id from people p cross join lateral(select x.* from workforce.sensitive_values x where x.staff_id=p.staff_id and x.field in('SSN','EIN')order by x.seq desc limit 1)v
   where v.field=any(p_fields)and v.erased_at is null
  union all select y.id,b.id from people p cross join lateral workforce.pay_accounts_on(p.staff_id,today)g join workforce.bank_accounts b on b.id=g.account_id
   cross join lateral(values(b.routing_value_id,'BANK_ROUTING'),(b.account_value_id,'BANK_ACCOUNT'))y(id,field)where y.field=any(p_fields)),
 latest as(select v.*,w.account_id,b.account_type,b.holder,b.fingerprint from wanted w join workforce.sensitive_values v on v.id=w.id left join workforce.bank_accounts b on b.id=w.account_id),
 logged as(insert into workforce.sensitive_access_log(value_id,staff_id,field,requested_by,purpose,run_id)select l.id,l.staff_id,l.field,p_actor,p_purpose,p_run from latest l order by l.staff_id,l.field returning value_id)
 select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'staff_id',l.staff_id,'field',l.field,'ciphertext',l.ciphertext,'nonce',l.nonce,'key_id',l.key_id,'last_four',l.last_four,
   'account_id',l.account_id,'account_type',l.account_type,'holder',l.holder,'fingerprint',l.fingerprint)order by l.staff_id,l.account_id,l.field),'[]'),
  (select count(*)from logged)into result,n from latest l;
 insert into workforce.audit(actor,action,subject,details)values(p_actor,'inhouse:sensitive_fetch',p_run,jsonb_build_object('purpose',p_purpose,'fields',to_jsonb(p_fields),'values',n)||case when p_approval is null then'{}'::jsonb else jsonb_build_object('approval',p_approval)end);
 return result;end$$;

-- When a person's numbers may be erased: the setting's days after their last payday or payment, or after the last number was saved if later.
create function workforce.erase_after(p_staff uuid)returns date language plpgsql stable security definer set search_path=pg_catalog as $$
declare keep integer;begin
 select s.sensitive_retention_days into keep from workforce.inhouse_settings s;
 return greatest((select max(p.payday)from workforce.paystubs p where p.staff_id=p_staff),(select max(i.effective_date)from workforce.payment_items i where i.payee_id=p_staff::text),(select max((v.written_at at time zone'America/Denver')::date)from workforce.sensitive_values v where v.staff_id=p_staff))+keep;end$$;
-- Erases the ciphertext, nonces, key ids and fingerprints of someone who has left. The last four digits and the history stay.
-- Copies in database backups last as long as the backups do.
create function public.payroll_sensitive_erase(p_staff uuid)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();due date;n integer;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 perform workforce.inhouse_lock();
 if p_staff is null or workforce.payee_name(p_staff)is null then raise exception 'Staff member not found'using errcode='23514';end if;
 if public.is_active_staff(p_staff)or coalesce((workforce.contractor(p_staff)).active,false)then raise exception 'This person still works here. Their numbers are needed for payroll'using errcode='PT409';end if;
 if not exists(select 1 from workforce.inhouse_settings where sensitive_retention_days is not null)then raise exception 'Needs setup: choose how long numbers are kept after someone leaves'using errcode='PT409';end if;
 due:=workforce.erase_after(p_staff);
 if due>(now()at time zone'America/Denver')::date then raise exception 'These numbers must be kept until %',to_char(due,'FMMonth FMDD, YYYY')using errcode='PT409';end if;
 update workforce.sensitive_values set ciphertext=null,nonce=null,key_id=null,erased_at=now(),erased_by=a where staff_id=p_staff and erased_at is null;
 get diagnostics n=row_count;
 update workforce.bank_accounts set fingerprint=null,erased_at=now()where staff_id=p_staff and erased_at is null;
 if n>0 then insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:sensitive_erase',p_staff,jsonb_build_object('values',n,'kept_until',due));end if;
 return jsonb_build_object('staff_id',p_staff,'erased',n);end$$;

-- Changing the encryption key or the fingerprint secret, in parts, by the clinic's own scheduled job. Service role only, with nobody
-- signed in. What leaves is what is already stored: encrypted text, never a number. The log gets counts only.
--  KEYS: the values not yet under p_key_id, in order of id, after p_after. left: how many such values there are in all.
--  FINGERPRINTS: both halves of whole accounts, in order of account, after p_after. left: how many accounts are still to come.
create function public.payroll_sensitive_rotation_read(p_what text,p_key_id text,p_after uuid default null,p_limit integer default 100)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;begin
 if p_what is null or p_what not in('KEYS','FINGERPRINTS')or p_key_id is null or p_key_id!~'^[A-Za-z0-9._:-]{1,64}$'or p_limit is null or p_limit not between 1 and 500 then raise exception 'Invalid request'using errcode='23514';end if;
 with pool as(select v.id from workforce.sensitive_values v where p_what='KEYS'and v.erased_at is null and v.key_id<>p_key_id
   union all select b.id from workforce.bank_accounts b where p_what='FINGERPRINTS'and b.erased_at is null),
  part as(select p.id from pool p where p_after is null or p.id>p_after order by p.id limit case p_what when'KEYS'then p_limit else greatest(1,p_limit/2)end)
 select jsonb_build_object('left',(select count(*)from pool p where p_what='KEYS'or p_after is null or p.id>p_after),
  'rows',(select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'staff_id',v.staff_id,'field',v.field,'ciphertext',v.ciphertext,'nonce',v.nonce,'key_id',v.key_id,'last_four',v.last_four,'account_id',b.id,'fingerprint',b.fingerprint)
     order by case p_what when'KEYS'then v.id else b.id end,v.field),'[]')
    from workforce.sensitive_values v left join workforce.bank_accounts b on v.id in(b.routing_value_id,b.account_value_id)where case p_what when'KEYS'then v.id else b.id end in(select id from part)))into result;
 if jsonb_array_length(result->'rows')>0 then insert into workforce.audit(actor,action,subject,details)values(null,'inhouse:rotation_read',null,jsonb_build_object('what',p_what,'values',jsonb_array_length(result->'rows')));end if;
 return result;end$$;
-- KEYS rows: {id, was_key_id, was_ciphertext, ciphertext, nonce, key_id}. FINGERPRINTS rows: {account_id, was_fingerprint, fingerprint}.
-- A row is changed only if it still holds exactly the text that was read. No copy of the old text is kept, and the database cannot read either one,
-- so the server decrypts the new text and compares it before it sends it. written: how many were changed. The rest changed or were erased meanwhile.
create function public.payroll_sensitive_rotation_write(p_what text,p_rows jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare n integer;keys text[]:=case p_what when'KEYS'then array['id','was_key_id','was_ciphertext','ciphertext','nonce','key_id']else array['account_id','was_fingerprint','fingerprint']end;begin
 if p_what is null or p_what not in('KEYS','FINGERPRINTS')or p_rows is null or jsonb_typeof(p_rows)<>'array'or jsonb_array_length(p_rows)not between 1 and 500
  or exists(select 1 from jsonb_array_elements(p_rows)r where jsonb_typeof(r)<>'object'or not r?&keys or r-keys<>'{}'::jsonb
   or coalesce(r->>keys[1],'')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  or(select count(*)<>count(distinct r->>keys[1])from jsonb_array_elements(p_rows)r)then raise exception 'Invalid request'using errcode='23514';end if;
 if p_what='KEYS'then perform workforce.check_encrypted(r->>'ciphertext',r->>'nonce',r->>'key_id','0000')from jsonb_array_elements(p_rows)r;
 elsif exists(select 1 from jsonb_array_elements(p_rows)r where coalesce(r->>'fingerprint','')!~'^[0-9a-f]{64}$')then raise exception 'Send the account''s keyed fingerprint'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 perform set_config('workforce.rotating','on',true);
 if p_what='KEYS'then
  update workforce.sensitive_values v set ciphertext=r->>'ciphertext',nonce=r->>'nonce',key_id=r->>'key_id'from jsonb_array_elements(p_rows)r
   where v.id=(r->>'id')::uuid and v.erased_at is null and v.key_id=r->>'was_key_id'and v.key_id<>r->>'key_id'and v.ciphertext=r->>'was_ciphertext';
 else
  update workforce.bank_accounts b set fingerprint=r->>'fingerprint'from jsonb_array_elements(p_rows)r where b.id=(r->>'account_id')::uuid and b.erased_at is null and b.fingerprint=r->>'was_fingerprint';
 end if;
 get diagnostics n=row_count;
 perform set_config('workforce.rotating','off',true);
 insert into workforce.audit(actor,action,subject,details)values(null,'inhouse:rotation_write',null,jsonb_build_object('what',p_what,'asked',jsonb_array_length(p_rows),'written',n));
 return jsonb_build_object('written',n);end$$;

revoke all on function public.payroll_sensitive_rotation_read(text,text,uuid,integer),public.payroll_sensitive_rotation_write(text,jsonb)from public,anon,authenticated,service_role;
grant execute on function public.payroll_sensitive_rotation_read(text,text,uuid,integer),public.payroll_sensitive_rotation_write(text,jsonb)to service_role;
revoke all on function workforce.keep_sensitive(),workforce.check_encrypted(text,text,text,text),workforce.require_filer(uuid,uuid,text),workforce.newest_account(uuid,date),workforce.split_ready(jsonb,date),workforce.pay_split_on(uuid,date),workforce.pay_accounts_on(uuid,date),
 workforce.bank_account_on(uuid,date),workforce.bank_decider(uuid,uuid,uuid),workforce.is_split(jsonb),
 workforce.erase_after(uuid)from public,anon,authenticated,service_role;
revoke all on function public.payroll_sensitive_write(uuid,uuid,uuid,text,text,text,text,text,text),public.payroll_bank_account_write(uuid,uuid,uuid,text,text,text,text,text,text,text,text,text,text,text),
 public.payroll_sensitive_read(uuid),public.payroll_sensitive_fetch(uuid,text,text[],uuid[],uuid,text,uuid),public.payroll_bank_accounts_read(uuid),public.payroll_bank_account_decide(uuid,text,text),
 public.payroll_pay_split_read(uuid),public.payroll_pay_split_save(uuid,uuid,jsonb),public.payroll_pay_split_decide(uuid,text,text),public.payroll_notices_read(),public.payroll_notice_seen(uuid),public.payroll_sensitive_erase(uuid)from public,anon,authenticated,service_role;
grant execute on function public.payroll_sensitive_write(uuid,uuid,uuid,text,text,text,text,text,text),public.payroll_bank_account_write(uuid,uuid,uuid,text,text,text,text,text,text,text,text,text,text,text),
 public.payroll_sensitive_fetch(uuid,text,text[],uuid[],uuid,text,uuid)to service_role;
grant execute on function public.payroll_sensitive_read(uuid),public.payroll_bank_accounts_read(uuid),public.payroll_bank_account_decide(uuid,text,text),public.payroll_pay_split_read(uuid),public.payroll_pay_split_save(uuid,uuid,jsonb),public.payroll_pay_split_decide(uuid,text,text),public.payroll_notices_read(),
 public.payroll_notice_seen(uuid),public.payroll_sensitive_erase(uuid)to authenticated;
commit;
