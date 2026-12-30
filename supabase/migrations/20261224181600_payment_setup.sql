-- In-house payroll, part 12: how payments are set up, planned, checked and approved.
-- The clinic's bank and agency values are entered by a pay manager with their source and the date someone confirmed them; none has a
-- default. The clinic's own account number is never here: it is a server secret.
-- Someone approves the exact set of payments by its hash before any file can be recorded. A change to the payments needs a new approval.
-- The bank's file settings and each agency's details are changed by one person and take effect when a second approves them; until then
-- the version approved before stays in use.
-- A correction that lowers a tax becomes a credit. It comes off the next payment to that agency for the same return period, never below
-- zero. What is left over is flagged for an amended return.
-- Runs after 20261224181500 (people setup).
begin;
create table workforce.payment_setup_versions(
 version integer primary key check(version>0),
 max_over_average_basis_points integer check(max_over_average_basis_points between 100 and 1000000),min_history_count integer check(min_history_count between 1 and 50),agency_confirmed_on_or_after date,
 -- Banking days the bank needs a file before payday, and the service used for transfers abroad. Entered by the clinic; empty until then.
 bank_lead_days integer check(bank_lead_days between 0 and 10),transfer_service text check(length(btrim(transfer_service))between 1 and 100 and transfer_service!~'[0-9]{4}'),
 -- How long after a payment file was handed out it may still be on its way to the bank. Empty: any handed-out file needs a confirmation.
 handout_hold_minutes integer check(handout_hold_minutes between 0 and 10080),
 originator jsonb,reason text not null check(length(btrim(reason))between 1 and 500),saved_by uuid not null,saved_at timestamptz not null default now(),
 check(num_nonnulls(max_over_average_basis_points,min_history_count,agency_confirmed_on_or_after)in(0,3)));
comment on column workforce.payment_setup_versions.max_over_average_basis_points is 'Hundredths of a percent ABOVE the usual amount before a payment is flagged: 50 percent above is 5000. From 100 (1 percent) to 1,000,000 (10,000 percent).';
-- One agency's payment setup. ach and site hold the payments module's AgencyAchConfig and AgencySiteConfig, where every value
-- carries its source and the date it was confirmed.
create table workforce.agency_setups(
 agency text not null check(agency in('IRS_941','IRS_940','IRS_945','CO_DOR','CO_UI','CO_FAMLI','DENVER_OPT')),version integer not null check(version>0),
 method text not null check(method in('ACH','AGENCY_SITE','CHECK')),ach jsonb,site jsonb,saved_by uuid not null,saved_at timestamptz not null default now(),primary key(agency,version),
 check(method<>'ACH'or ach is not null),check(method<>'AGENCY_SITE'or site is not null));
-- subject: an agency, or PAYMENT_SETUP for the limits and the bank's file settings. A version nobody approved is never used.
create table workforce.payment_setup_decisions(
 subject text not null check(subject in('PAYMENT_SETUP','IRS_941','IRS_940','IRS_945','CO_DOR','CO_UI','CO_FAMLI','DENVER_OPT')),version integer not null,decision text not null check(decision in('APPROVED','REJECTED')),
 decided_by uuid not null,decided_at timestamptz not null default now(),note text not null default''check(length(note)<=500),primary key(subject,version));
-- A tax payment to make with one run. It covers what that run, and any others named, owe the agency.
create table workforce.deposit_plans(
 id uuid primary key,run_id uuid not null references workforce.payroll_runs(id),agency text not null check(agency in('IRS_941','IRS_940','IRS_945','CO_DOR','CO_UI','CO_FAMLI','DENVER_OPT')),
 tax_period_end date not null,due_on date not null,pay_on date not null,method text not null check(method in('ACH','AGENCY_SITE','CHECK')),
 saved_by uuid not null,saved_at timestamptz not null default now(),cancelled_at timestamptz,cancelled_by uuid,check(pay_on<=due_on),check((cancelled_at is null)=(cancelled_by is null)));
create unique index deposit_plans_one on workforce.deposit_plans(run_id,agency)where cancelled_at is null;
create table workforce.deposit_plan_runs(plan_id uuid not null references workforce.deposit_plans(id),run_id uuid not null references workforce.payroll_runs(id),primary key(plan_id,run_id));
create index deposit_plan_runs_run on workforce.deposit_plan_runs(run_id);
-- A correction's credit taken off a planned payment: all of it, or as much as the payment had room for.
create table workforce.deposit_plan_credits(plan_id uuid not null references workforce.deposit_plans(id),run_id uuid not null references workforce.payroll_runs(id),
 credit_cents bigint not null check(credit_cents>0),used_cents bigint not null check(used_cents between 1 and credit_cents),primary key(plan_id,run_id));
create index deposit_plan_credits_run on workforce.deposit_plan_credits(run_id);
create table workforce.payment_approvals(
 id uuid primary key,run_id uuid not null references workforce.payroll_runs(id),batch_hash text not null check(batch_hash~'^[0-9a-f]{64}$'),total_cents bigint not null check(total_cents>=0),
 -- What was approved, as one hash (workforce.payment_basis).
 basis text not null,
 -- Whose pay had been taken back by then, {staffIds, paymentIds}.
 taken_back jsonb not null,
 approved_by uuid not null,approved_at timestamptz not null default now(),seq bigint generated always as identity);
create index payment_approvals_run on workforce.payment_approvals(run_id,seq desc);
create table workforce.payment_reviews(
 id uuid primary key,run_id uuid not null references workforce.payroll_runs(id),payee_id text not null check(payee_id~'^[A-Za-z0-9._:-]{1,64}$'),
 code text not null check(code in('NEW_PAYEE','ACCOUNT_CHANGED','AMOUNT_ABOVE_AVERAGE')),
 -- Where the payee's money went when this was looked at.
 destination text,note text not null check(length(btrim(note))between 1 and 300),
 reviewed_by uuid not null,reviewed_at timestamptz not null default now());
create index payment_reviews_run on workforce.payment_reviews(run_id);
create table workforce.check_numbers(
 id uuid primary key,run_id uuid not null references workforce.payroll_runs(id),payee_id uuid not null,check_number text not null check(check_number~'^[0-9]{1,10}$'),
 saved_by uuid not null,saved_at timestamptz not null default clock_timestamp(),seq bigint generated always as identity);
create index check_numbers_number on workforce.check_numbers(check_number);
create index check_numbers_run on workforce.check_numbers(run_id,payee_id,seq desc);
-- A returned payment to send again, and when. A later row for the same payment replaces the date.
create table workforce.payment_resends(
 id uuid primary key,item_id uuid not null references workforce.payment_returns(item_id),send_on date not null,saved_by uuid not null,saved_at timestamptz not null default clock_timestamp(),seq bigint generated always as identity);
create index payment_resends_item on workforce.payment_resends(item_id,seq desc);
-- A plan changes once: it is cancelled.
create function workforce.keep_plan()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if tg_op='UPDATE'and old.cancelled_at is null and new.cancelled_at is not null and to_jsonb(new)-array['cancelled_at','cancelled_by']=to_jsonb(old)-array['cancelled_at','cancelled_by']then return new;end if;
 raise exception 'Payroll records are permanent; add a correcting record instead'using errcode='PT409';end$$;
do $$declare n text;begin foreach n in array array['payment_setup_versions','agency_setups','payment_setup_decisions','deposit_plans','deposit_plan_runs','deposit_plan_credits','payment_approvals','payment_reviews','check_numbers','payment_resends']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.%I()',n||'_permanent',n,case n when'deposit_plans'then'keep_plan'else'keep_appended'end);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

create function workforce.payment_approval(p_run uuid)returns workforce.payment_approvals language sql stable security definer set search_path=pg_catalog as $$
 select a from workforce.payment_approvals a where a.run_id=p_run and a.seq>coalesce((select max(b.after_approval)from workforce.payroll_send_backs b where b.run_id=p_run and b.kind='PAYMENTS'),0)order by a.seq desc limit 1$$;
-- The versions in use: the newest that a second person approved.
create function workforce.agency_setup_now()returns setof workforce.agency_setups language sql stable security definer set search_path=pg_catalog as $$
 select distinct on(g.agency)g.* from workforce.agency_setups g join workforce.payment_setup_decisions d on d.subject=g.agency and d.version=g.version and d.decision='APPROVED'order by g.agency,g.version desc$$;
create function workforce.payment_setup_now()returns workforce.payment_setup_versions language sql stable security definer set search_path=pg_catalog as $$
 select v from workforce.payment_setup_versions v join workforce.payment_setup_decisions d on d.subject='PAYMENT_SETUP'and d.version=v.version and d.decision='APPROVED'order by v.version desc limit 1$$;
-- Corrections that lower what is owed to an agency for a return period. used_cents: taken off a planned payment that still stands, or all
-- of it once a recorded deposit covers the correction. filed: a return for the period is on record, so a credit can only be amended.
create function workforce.tax_credits()returns table(run_id uuid,agency text,tax_period_end date,payday date,credit_cents bigint,used_cents bigint,plan_id uuid,filed boolean,deposit_id uuid)
language sql stable security definer set search_path=pg_catalog as $$
 select l.run_id,l.agency,l.return_period_end,min(l.payday),-sum(l.cents)::bigint,
  coalesce(u.used_cents,-(sum(l.cents)filter(where p.deposit_id is not null))::bigint,0),u.plan_id,
  exists(select 1 from workforce.tax_filings f where f.agency=l.agency and f.period_end=l.return_period_end and f.reverses_id is null and not exists(select 1 from workforce.tax_filings z where z.reverses_id=f.id)),
  (array_agg(p.deposit_id)filter(where p.deposit_id is not null))[1]
 from workforce.liabilities l join workforce.payroll_runs q on q.id=l.run_id
  left join lateral(select c.used_cents,c.plan_id from workforce.deposit_plan_credits c join workforce.deposit_plans d on d.id=c.plan_id and d.cancelled_at is null and d.agency=l.agency and d.tax_period_end=l.return_period_end where c.run_id=l.run_id limit 1)u on true
  -- The recorded deposit that used it: once paid, a payment the credit made smaller is not short.
  left join lateral(select x.deposit_id from workforce.deposit_runs x where x.run_id=l.run_id and workforce.deposit_covers(x.deposit_id,l)and not exists(select 1 from workforce.tax_deposits z where z.reverses_id=x.deposit_id)order by x.deposit_id limit 1)p on true
 where workforce.is_approved(l.run_id)and not coalesce((q.content->'request'->>'taxesAlreadyDeposited')::boolean,false)
 group by l.run_id,l.agency,l.return_period_end,u.used_cents,u.plan_id having sum(l.cents)<0$$;
create function workforce.credit_row(c record)returns jsonb language plpgsql immutable set search_path=pg_catalog as $$begin
 return jsonb_build_object('run_id',c.run_id,'agency',c.agency,'tax_period_end',c.tax_period_end,'credit_cents',c.credit_cents,'used_cents',c.used_cents,'left_cents',c.credit_cents-c.used_cents,'plan_id',c.plan_id,'deposit_id',c.deposit_id,
  'used_by',case when c.used_cents=0 then null when c.deposit_id is not null then'DEPOSIT'else'PLAN'end,
  'needs_amended_return',c.credit_cents>c.used_cents and(c.plan_id is not null or c.filed));end$$;
-- What a planned payment pays, as the contract's Liability[]. Lowered taxes come off the same tax first, then off the largest others, so no
-- line is ever below zero and the lines add up to the payment.
create function workforce.plan_liabilities(p_plan uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare owed jsonb;rows integer[];codes text[];amounts bigint[];r record;k integer;need bigint;take bigint;begin
 select coalesce(jsonb_agg(l.content order by x.credit,l.payday,l.run_id),'[]')into owed from workforce.deposit_plans d
  join(select plan_id,run_id,false as credit from workforce.deposit_plan_runs union all select plan_id,run_id,true from workforce.deposit_plan_credits)x on x.plan_id=d.id
  join workforce.liabilities l on l.run_id=x.run_id and l.agency=d.agency and(not x.credit or l.return_period_end=d.tax_period_end)where d.id=p_plan and not workforce.superseded(l.run_id);
 if not exists(select 1 from jsonb_array_elements(owed)l cross join lateral jsonb_array_elements(l->'lines')t where(t->>'cents')::bigint<0)then return owed;end if;
 select array_agg(l.n::integer order by l.n,t->>'code'),array_agg(t->>'code'order by l.n,t->>'code'),array_agg((t->>'cents')::bigint order by l.n,t->>'code')into rows,codes,amounts
  from jsonb_array_elements(owed)with ordinality l(e,n)cross join lateral jsonb_array_elements(l.e->'lines')t where(t->>'cents')::bigint>0;
 need:=0;
 for r in select t->>'code'as code,-sum((t->>'cents')::bigint)as cents from jsonb_array_elements(owed)l cross join lateral jsonb_array_elements(l->'lines')t where(t->>'cents')::bigint<0 group by 1 order by 1 loop
  for k in 1..coalesce(cardinality(rows),0)loop
   if codes[k]=r.code and r.cents>0 then take:=least(amounts[k],r.cents);amounts[k]:=amounts[k]-take;r.cents:=r.cents-take;end if;end loop;
  need:=need+r.cents;end loop;
 while need>0 loop
  select x.i into k from unnest(amounts)with ordinality x(v,i)where x.v>0 order by x.v desc,x.i limit 1;
  exit when not found;
  take:=least(amounts[k],need);amounts[k]:=amounts[k]-take;need:=need-take;end loop;
 return(select jsonb_agg(l.e||jsonb_build_object('lines',coalesce(z.lines,'[]'),'cents',coalesce(z.cents,0))order by l.n)from jsonb_array_elements(owed)with ordinality l(e,n)
  left join lateral(select jsonb_agg(jsonb_build_object('code',codes[i],'cents',amounts[i])order by i)as lines,sum(amounts[i])as cents from generate_subscripts(rows,1)i where rows[i]=l.n and amounts[i]>0)z on true);end$$;
create function workforce.plan_cents(p_plan uuid)returns bigint language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(sum((l->>'cents')::bigint),0)::bigint from jsonb_array_elements(workforce.plan_liabilities(p_plan))l$$;
create function workforce.plan_adjustments(p_plan uuid)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('run_id',c.run_id,'cents',-c.used_cents)order by c.run_id),'[]')from workforce.deposit_plan_credits c where c.plan_id=p_plan$$;
-- Where a payee's money goes today: every account and its share. Null for an agency or someone paid by check. A change ends a review.
create function workforce.payee_destination(p_payee text)returns text language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if p_payee!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'then return null;end if;
 return(select string_agg(g.account_id::text||g.rule::text,'|'order by g.place)from workforce.pay_accounts_on(p_payee::uuid,(now()at time zone'America/Denver')::date)g);end$$;
-- Everyone this run pays into a bank account.
create function workforce.run_payees(p_run uuid)returns uuid[]language plpgsql stable security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;begin
 select * into run from workforce.payroll_runs where id=p_run;
 return(select coalesce(array_agg(x),'{}')from(select s from unnest(case when run.kind='EXTERNAL_PAY'then'{}'::uuid[]else workforce.run_staff(run.content)end)s where s<>all(workforce.staff_taken_back(p_run))and(workforce.pay_method(s,run.content->'request'->'paymentSpeed'->>'method')).method='ACH'
  union select(c->>'contractorId')::uuid from jsonb_array_elements(coalesce(run.content->'request'->'contractors','[]'))c where c->>'method'='ACH'and c->>'paymentId'<>all(workforce.payments_canceled(p_run)))p(x));end$$;
-- Where one payee's money goes now and who typed it in: each account, and the split if there is one. paid: money already reached it.
create function workforce.destination_parts(p_payee uuid)returns table(subject_id uuid,writer uuid,decider uuid,paid boolean)language sql stable security definer set search_path=pg_catalog as $$
 with today as(select(now()at time zone'America/Denver')::date as d)
 select b.id,b.written_by,x.decided_by,exists(select 1 from workforce.payment_items i where i.account_id=b.id and workforce.file_sent(i.file_id)and not exists(select 1 from workforce.payment_returns r where r.item_id=i.id))
  from today t cross join lateral workforce.pay_accounts_on(p_payee,t.d)g join workforce.bank_accounts b on b.id=g.account_id join workforce.bank_account_decisions x on x.account_id=b.id
 union all select s.id,s.saved_by,x.decided_by,exists(select 1 from workforce.payment_items i join workforce.payroll_files f on f.id=i.file_id where i.payee_id=p_payee::text and f.created_at>=x.decided_at and workforce.file_sent(f.id))
  from today t cross join lateral workforce.pay_split_on(p_payee,t.d)s join workforce.pay_split_decisions x on x.split_id=s.id$$;
-- Whether this person typed in where a payee's money goes. For an agency, whether they entered its payment setup.
create function workforce.wrote_destination(p_actor uuid,p_payee text)returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if p_payee!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'then return exists(select 1 from workforce.agency_setup_now()g where g.agency=p_payee and g.saved_by=p_actor);end if;
 return exists(select 1 from workforce.destination_parts(p_payee::uuid)d where d.writer=p_actor);end$$;
-- Whether this person may be the one who approves this run's payments at all. Freezing the run, approving it and approving its payments take at
-- least two people.
create function workforce.payments_access(p_run uuid,p_actor uuid)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;begin
 select * into run from workforce.payroll_runs where id=p_run;
 if workforce.second_person(p_actor,'{}')is not null then return'Assigned manager access required';end if;
 if(select count(distinct x)from unnest(array[run.created_by,(select p.approved_by from workforce.payroll_approvals p where p.run_id=p_run),p_actor])x)<2 then return'Someone other than the person who saved and approved this payroll must approve its payments';end if;
 return null;end$$;
-- Whether enough people looked at where this run's money goes, if this person approves it. Null when they did.
-- Before the first payment to an account, or by a split, two different people other than whoever typed it must have looked: whoever confirmed it,
-- whoever reviewed this payee for this run, its owner by marking the change notice seen, and the person approving now.
create function workforce.destinations_problem(p_run uuid,p_actor uuid)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare who uuid;begin
 select p into who from unnest(workforce.run_payees(p_run))p cross join lateral workforce.destination_parts(p)d where not d.paid and
  (select count(distinct e)from(select d.decider union all select p_actor
    union all select v.reviewed_by from workforce.payment_reviews v where v.run_id=p_run and v.payee_id=p::text and v.code in('NEW_PAYEE','ACCOUNT_CHANGED')and v.destination is not distinct from workforce.payee_destination(p::text)
    union all select n.staff_id from workforce.staff_notices n where n.staff_id=p and n.subject_id=d.subject_id and n.kind in('BANK_ACCOUNT_CHANGED','PAY_SPLIT_CHANGED')and n.seen_at is not null)z(e)where e<>d.writer)<2 limit 1;
 if who is not null then return'Two people other than the one who entered it must check where '||coalesce(workforce.payee_name(who),'someone')||'''s pay goes before the first payment. '
  ||case when exists(select 1 from public.profiles where id=who)then'Ask them to mark the change as seen in their own pay details, or ask another manager to review it'else'Ask another manager to review it, or pay by check'end;end if;
 return null;end$$;
-- Why this person may not approve this run's payments now, or null.
create function workforce.payments_problem(p_run uuid,p_actor uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(workforce.payments_access(p_run,p_actor),workforce.sent_back_problem(p_run,'PAYMENTS'),workforce.destinations_problem(p_run,p_actor))$$;
-- Returned payments of one run that someone chose to send again and that no file holds yet, one for each payee at a time.
create function workforce.open_resends(p_run uuid)returns table(item_id uuid,payee_id text,payee_kind text,amount_cents bigint,send_on date,chosen_at timestamptz,attempt bigint)
language sql stable security definer set search_path=pg_catalog as $$
 select distinct on(i.payee_id)i.id,i.payee_id,i.payee_kind,i.amount_cents,r.send_on,r.saved_at,
  (select count(*)from workforce.payment_items n where n.run_id=p_run and n.payee_id=i.payee_id and n.purpose='REISSUE')+1
 from workforce.payment_items i cross join lateral(select s.* from workforce.payment_resends s where s.item_id=i.id order by s.seq desc limit 1)r
 where i.run_id=p_run and not exists(select 1 from workforce.payment_items n where n.reissues_id=i.id and workforce.file_live(n.file_id))order by i.payee_id,r.seq$$;
-- The number to print. After a payment came back, only a number entered since then.
create function workforce.check_number(p_run uuid,p_payee uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select c.check_number from workforce.check_numbers c where c.run_id=p_run and c.payee_id=p_payee
  and not exists(select 1 from workforce.payment_item_voids v where v.check_number=c.check_number)
  and c.saved_at>coalesce((select max(o.chosen_at)from workforce.open_resends(p_run)o where o.payee_id=p_payee::text),'-infinity')order by c.seq desc limit 1$$;
-- How one person is paid now, and the plain reason when that is not what was asked for. p_requested: ACH, CHECK or null (nobody was asked).
create function workforce.pay_method(p_staff uuid,p_requested text,out method text,out reason text)language plpgsql stable security definer set search_path=pg_catalog as $$
declare today date:=(now()at time zone'America/Denver')::date;b workforce.bank_accounts;answer text;begin
 method:=case when p_requested='CHECK'or not exists(select 1 from workforce.pay_accounts_on(p_staff,today))then'CHECK'else'ACH'end;
 if method=coalesce(p_requested,'ACH')then return;end if;
 select x.* into b from workforce.bank_accounts x where x.staff_id=p_staff and x.erased_at is null order by x.seq desc limit 1;
 select d.decision into answer from workforce.bank_account_decisions d where d.account_id=b.id;
 reason:='Paid by check: '||case when b.id is null then'no bank account is on file'when answer='REJECTED'then'the bank account ending '||b.last_four||' was rejected'when answer is null then'the bank account ending '||b.last_four||' is not confirmed'
  else'the bank account ending '||b.last_four||' is on hold until '||to_char(b.hold_until,'FMMonth FMDD, YYYY')end;end$$;
create function workforce.pay_methods(p_run uuid)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('staff_id',s.id,'name',s.full_name,'requested',q.content->'request'->'paymentSpeed'->>'method','method',m.method,'reason',m.reason)order by s.full_name,s.id),'[]')
 from workforce.payroll_runs q join public.profiles s on s.id=any(workforce.run_staff(q.content))cross join lateral workforce.pay_method(s.id,q.content->'request'->'paymentSpeed'->>'method')m where q.id=p_run and q.kind<>'EXTERNAL_PAY'and s.id<>all(workforce.staff_taken_back(p_run))$$;
-- What of one run is still to be paid: everyone whose payments that were sent or written come to less than they are owed, and planned tax
-- payments neither sent nor recorded. problem: NOT_IN_A_FILE, NOT_SENT, RETURNED or NOT_RECORDED. A tax deposit pays nobody but the agency.
create function workforce.payment_outstanding(p_run uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;begin
 select * into run from workforce.payroll_runs where id=p_run;
 return(with owed as(
   select s.staff_id::text as payee,'STAFF'as kind,null::text as payment,sum(s.net_cents)::bigint-coalesce((select sum(i.amount_cents)from workforce.payment_items i where i.run_id=p_run and i.payee_id=s.staff_id::text and workforce.item_paid_on(i.id)is not null),0)::bigint as cents,false as other
    from workforce.paystubs s where s.run_id=p_run and run.kind<>'EXTERNAL_PAY'and not workforce.pay_taken_back(s)group by s.staff_id
   union all select c.contractor_id::text,'CONTRACTOR',c.payment_id,c.net_cents,c.method in('CARD_OR_PAYMENT_APP','INTERNATIONAL_TRANSFER')from workforce.contractor_payments(p_run)c where c.sent_on is null
   union all select t->>'contractorId','CONTRACTOR',t->>'paymentId',null,true from jsonb_array_elements(coalesce(run.content->'request'->'internationalTransfers','[]'))t
    where t->>'paymentId'<>all(workforce.payments_canceled(p_run))and(select o.paid_on from workforce.outside_payments o where o.run_id=p_run and o.payment_id=t->>'paymentId'order by o.seq desc limit 1)is null
   union all select d.agency,'AGENCY',d.id::text,workforce.plan_cents(d.id),d.method='AGENCY_SITE'from workforce.deposit_plans d where d.run_id=p_run and d.cancelled_at is null
    and not exists(select 1 from workforce.payment_items i join workforce.payroll_files f on f.id=i.file_id where i.run_id=p_run and i.purpose='TAX'and i.payee_id=d.agency and f.created_at>=d.saved_at and workforce.item_paid_on(i.id)is not null)
    and not exists(select 1 from workforce.deposit_plan_runs x join workforce.deposit_runs y on y.run_id=x.run_id join workforce.tax_deposits z on z.id=y.deposit_id and z.agency=d.agency and z.reverses_id is null where x.plan_id=d.id and not exists(select 1 from workforce.tax_deposits r where r.reverses_id=z.id))),
  why as(select o.*,case when o.other then'NOT_RECORDED'when exists(select 1 from workforce.open_resends(p_run)r where r.payee_id=o.payee)or(exists(select 1 from workforce.payment_items i join workforce.payment_returns r on r.item_id=i.id where i.run_id=p_run and i.payee_id=o.payee)
     and not exists(select 1 from workforce.payment_items i where i.run_id=p_run and i.payee_id=o.payee and workforce.file_live(i.file_id)and not workforce.item_void(i.id)and not exists(select 1 from workforce.payment_returns r where r.item_id=i.id)))then'RETURNED'
    when exists(select 1 from workforce.payment_items i where i.run_id=p_run and i.payee_id=o.payee and workforce.file_live(i.file_id)and not workforce.item_void(i.id)and workforce.item_paid_on(i.id)is null)then'NOT_SENT'else'NOT_IN_A_FILE'end as problem from owed o where o.cents is null or o.cents>0)
  select coalesce(jsonb_agg(jsonb_build_object('payee_id',w.payee,'payee_kind',w.kind,'name',case when w.kind<>'AGENCY'then workforce.payee_name(w.payee::uuid)end,'payment_id',w.payment,'amount_cents',w.cents,'problem',w.problem,
    'reason',case w.problem when'NOT_RECORDED'then'Not recorded as paid'when'RETURNED'then'The payment came back'when'NOT_SENT'then'In a file or check list that is not marked as sent'else'Not in a payment file or check list yet'end)order by w.kind desc,w.payee,w.payment),'[]')from why w);end$$;
-- Calculated, and nothing left to send.
create function workforce.payment_complete(p_run uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select workforce.is_approved(p_run)and((select q.kind='SKIP'from workforce.payroll_runs q where q.id=p_run)or exists(select 1 from workforce.paystub_batches b where b.run_id=p_run))and workforce.payment_outstanding(p_run)='[]'::jsonb$$;
-- Whose pay was taken back from this payroll before it went out, and which of them the payment approval now in use still counted.
create function workforce.taken_back(p_run uuid)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 with x as(select workforce.staff_taken_back(p_run)as staff,workforce.payments_canceled(p_run)as bills,(workforce.payment_approval(p_run)).taken_back as known)
 select jsonb_build_object('staffIds',(select coalesce(jsonb_agg(s order by s),'[]')from unnest(staff)s),'paymentIds',(select coalesce(jsonb_agg(b order by b),'[]')from unnest(bills)b),
  'afterApproval',jsonb_build_object('staffIds',(select coalesce(jsonb_agg(s order by s),'[]')from unnest(staff)s where known is not null and not known->'staffIds'?s::text),
   'paymentIds',(select coalesce(jsonb_agg(b order by b),'[]')from unnest(bills)b where known is not null and not known->'paymentIds'?b)))from x$$;
-- What a payment approval is for, as one hash: who is paid, how, to which accounts, and the planned tax payments. p_less: whose pay is left out.
create function workforce.payment_basis(p_run uuid,p_less jsonb)returns text language sql stable security definer set search_path=pg_catalog as $$
 select encode(sha256(convert_to(jsonb_build_object(
  'stubs',(select jsonb_agg(s.id order by s.id)from workforce.paystubs s where s.run_id=p_run and not p_less->'staffIds'?s.staff_id::text),
  'staff',case when q.kind<>'EXTERNAL_PAY'then(select jsonb_agg(jsonb_build_array(x,m.method,case when m.method='ACH'then workforce.payee_destination(x::text)end)order by x)
    from unnest(workforce.run_staff(q.content))x cross join lateral workforce.pay_method(x,q.content->'request'->'paymentSpeed'->>'method')m where not p_less->'staffIds'?x::text)end,
  'contractors',(select jsonb_agg(c->>'paymentId'order by c->>'paymentId')from jsonb_array_elements(coalesce(q.content->'request'->'contractors','[]')||coalesce(q.content->'request'->'internationalTransfers','[]'))c where not p_less->'paymentIds'?(c->>'paymentId')),
  'again',(select jsonb_agg(jsonb_build_array(o.item_id,o.send_on,workforce.payee_destination(o.payee_id))order by o.item_id)from workforce.open_resends(p_run)o),
  'taxes',(select jsonb_agg(jsonb_build_array(d.id,d.pay_on,d.method,workforce.plan_cents(d.id))order by d.id)from workforce.deposit_plans d where d.run_id=p_run and d.cancelled_at is null))::text,'UTF8')),'hex')
 from workforce.payroll_runs q where q.id=p_run$$;
-- Whether someone must approve this run's payments, or approve them again: they are not what was approved, and some must still go into a new file.
-- Pay taken back since then is no change: the approval stands for the others. It also stands while files that were already made hold everyone who is left.
create function workforce.approval_needed(p_run uuid)returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$
declare ok workforce.payment_approvals:=workforce.payment_approval(p_run);begin
 if not workforce.is_approved(p_run)or not exists(select 1 from workforce.paystub_batches b where b.run_id=p_run)or(ok.id is not null and ok.basis=workforce.payment_basis(p_run,ok.taken_back))then return false;end if;
 return exists(select 1 from jsonb_array_elements(workforce.payment_outstanding(p_run))o where o->>'problem'='NOT_IN_A_FILE'
   or(o->>'payee_kind'='AGENCY'and not exists(select 1 from workforce.payment_items i join workforce.payroll_files f on f.id=i.file_id join workforce.deposit_plans d on d.id::text=o->>'payment_id'
     where i.run_id=p_run and i.purpose='TAX'and i.payee_id=d.agency and workforce.file_live(f.id)and f.created_at>=d.saved_at)))
  or exists(select 1 from workforce.open_resends(p_run));end$$;
-- Whether everything this payroll owed this payee was taken back. A check number saved for them is then void: it stays on record and is never used again.
create function workforce.payee_taken_back(p_run uuid,p_payee uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select p_payee=any(workforce.staff_taken_back(p_run))or coalesce((select bool_and(c->>'paymentId'=any(workforce.payments_canceled(p_run)))from workforce.payroll_runs q cross join lateral jsonb_array_elements(coalesce(q.content->'request'->'contractors','[]'))c
  where q.id=p_run and c->>'contractorId'=p_payee::text and c->>'method'in('ACH','CHECK')),false)$$;
-- What payroll_payments_read adds for one run.
create function workforce.payment_state(p_run uuid,p_actor uuid)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('sent_back',workforce.sent_back_row(p_run,'PAYMENTS'),'payment_complete',workforce.payment_complete(p_run),'outstanding',workforce.payment_outstanding(p_run),'methods',workforce.pay_methods(p_run),'can_approve',workforce.payments_problem(p_run,p_actor)is null,'approve_problem',workforce.payments_problem(p_run,p_actor),'approval_needed',workforce.approval_needed(p_run),
  'approval',(select jsonb_build_object('batch_hash',a.batch_hash,'total_cents',a.total_cents,'approved_by',s.full_name,'approved_at',a.approved_at,
    'current',r.id is null,'reversed_by',w.full_name,'reversed_at',r.recorded_at)from workforce.payment_approval(p_run)a left join public.profiles s on s.id=a.approved_by
    left join workforce.payroll_reversals r on r.run_id=p_run left join public.profiles w on w.id=r.recorded_by where a.id is not null),
  'reviews',(select coalesce(jsonb_agg(jsonb_build_object('payee_id',v.payee_id,'code',v.code,'note',v.note,'reviewed_by',s.full_name,'reviewed_at',v.reviewed_at)order by v.reviewed_at,v.id),'[]')from workforce.payment_reviews v left join public.profiles s on s.id=v.reviewed_by where v.run_id=p_run),
  'deposit_plans',(select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'agency',d.agency,'tax_period_end',d.tax_period_end,'due_on',d.due_on,'pay_on',d.pay_on,'method',d.method,'cents',workforce.plan_cents(d.id),'adjustments',workforce.plan_adjustments(d.id),
    'run_ids',(select jsonb_agg(x.run_id order by x.run_id)from workforce.deposit_plan_runs x where x.plan_id=d.id),'cancelled_at',d.cancelled_at)order by d.agency,d.saved_at,d.id),'[]')from workforce.deposit_plans d where d.run_id=p_run),
  'tax_credits',(select coalesce(jsonb_agg(workforce.credit_row(c)order by c.agency,c.payday,c.run_id),'[]')from workforce.tax_credits()c where exists(select 1 from workforce.liabilities l where l.run_id=p_run and l.agency=c.agency and l.return_period_end=c.tax_period_end)),
  'check_numbers',(select coalesce(jsonb_agg(jsonb_build_object('payee_id',c.payee_id,'check_number',c.check_number,'saved_at',c.saved_at,'void',workforce.payee_taken_back(p_run,c.payee_id)or exists(select 1 from workforce.payment_item_voids v where v.check_number=c.check_number))order by c.seq),'[]')from workforce.check_numbers c where c.run_id=p_run),
  -- Pay taken back before it went out, and the correction that did it.
  'reversed_unpaid',(select coalesce(jsonb_agg(jsonb_build_object('payee_id',x.payee,'name',workforce.payee_name(x.payee::uuid),'payment_id',x.payment,'run_id',x.id)order by x.id,x.payee,x.payment),'[]')from(
    select q.id,e as payee,null::text as payment from workforce.payroll_runs q cross join lateral jsonb_array_elements_text(coalesce(q.content->'request'->'reversesUnpaid'->'staffIds','[]'))e where q.corrects_run_id=p_run and workforce.is_approved(q.id)
    union all select q.id,e->>'contractorId',e->>'paymentId'from workforce.payroll_runs q cross join lateral jsonb_array_elements(workforce.payments_taken_back(q))e where q.corrects_run_id=p_run and workforce.is_approved(q.id))x),
  'sending_again',(select coalesce(jsonb_agg(jsonb_build_object('item_id',o.item_id,'payee_id',o.payee_id,'amount_cents',o.amount_cents,'send_on',o.send_on)order by o.payee_id),'[]')from workforce.open_resends(p_run)o))$$;

-- Pay managers, or an administrator who can approve this run's payments and only until money moves.
create function workforce.require_payments_reader(p_run uuid,p_actor uuid)returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if not coalesce(workforce.can_manage(p_actor,true),false)and(workforce.payments_access(p_run,p_actor)is not null or not workforce.is_approved(p_run)or workforce.payment_started(p_run))then raise exception 'Assigned manager access required'using errcode='42501';end if;end$$;

-- ---------- Setup ----------
-- {value, source, confirmedOn}: a value from the agency or bank, where it came from, and when someone confirmed it (null: nobody has).
create function workforce.is_confirmed(p_value jsonb,p_type text,p_pattern text default'.')returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 return coalesce(jsonb_typeof(p_value)='object'and p_value-array['value','source','confirmedOn']='{}'::jsonb and workforce.is_line(p_value->'source',300)and jsonb_typeof(p_value->'value')=p_type
  and(p_type<>'string'or(length(p_value->>'value')<=300 and p_value->>'value'~p_pattern))and p_value?'confirmedOn'and(p_value->'confirmedOn'='null'::jsonb or workforce.is_day(p_value->>'confirmedOn')),false);end$$;
create function workforce.originator_problem(o jsonb)returns boolean language sql immutable set search_path=pg_catalog as $$
 select not coalesce(jsonb_typeof(o)='object'and o-array['immediateDestination','immediateDestinationName','immediateOrigin','immediateOriginName','companyName','companyId','companyDiscretionaryData','odfiRouting','balanced','lineEnding','contractorEntryDescription','referenceCode']='{}'::jsonb
  and o->>'immediateDestination'~'^[0-9]{9}$'and o->>'odfiRouting'~'^[0-9]{9}$'and o->>'immediateOrigin'~'^[0-9A-Za-z ]{9,10}$'and workforce.is_line(o->'immediateDestinationName',23)and workforce.is_line(o->'immediateOriginName',23)
  and workforce.is_line(o->'companyName',60)and workforce.is_line(o->'companyId',10)and workforce.is_line(o->'contractorEntryDescription',10)and jsonb_typeof(o->'balanced')='boolean'and o->>'lineEnding'in('LF','CRLF')
  and jsonb_typeof(o->'companyDiscretionaryData')='string'and length(o->>'companyDiscretionaryData')<=20 and jsonb_typeof(o->'referenceCode')='string'and length(o->>'referenceCode')<=8,false)$$;
create function workforce.setup_status(p_subject text,p_version integer)returns text language sql stable security definer set search_path=pg_catalog as $$
 select case d.decision when'APPROVED'then'IN_USE'when'REJECTED'then'REJECTED'else'WAITING'end from(select 1)one left join workforce.payment_setup_decisions d on d.subject=p_subject and d.version=p_version$$;
create function workforce.setup_limits(v workforce.payment_setup_versions)returns jsonb language sql immutable set search_path=pg_catalog as $$
 select case when v.max_over_average_basis_points is not null then jsonb_build_object('maxOverAverageBasisPoints',v.max_over_average_basis_points,'minHistoryCount',v.min_history_count,'agencyConfirmedOnOrAfter',v.agency_confirmed_on_or_after)end$$;
-- An agency's bank details as a person may see them: the routing and account numbers cut to their last four. The whole numbers leave only
-- through payroll_payment_inputs, for the server. Saving a cut number back unchanged keeps the one on file.
create function workforce.masked(p_value text)returns text language sql immutable set search_path=pg_catalog as $$select'••••'||right(p_value,4)$$;
create function workforce.masked_ach(h jsonb)returns jsonb language plpgsql immutable set search_path=pg_catalog as $$
declare k text;begin
 foreach k in array array['routingNumber','accountNumber']loop if h->k->>'value'is not null then h:=jsonb_set(h,array[k,'value'],to_jsonb(workforce.masked(h->k->>'value')));end if;end loop;return h;end$$;
-- The newest version of each thing as saved, its status (WAITING, IN_USE or REJECTED), and in_use: the version payments use now.
create function public.payroll_payment_setup_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();v workforce.payment_setup_versions;u workforce.payment_setup_versions:=workforce.payment_setup_now();m boolean:=workforce.can_manage(a,true);begin
 perform workforce.require_decider(a);perform workforce.require_two_step();
 select * into v from workforce.payment_setup_versions order by version desc limit 1;
 -- An administrator who steps in sees only a change that is waiting for them.
 if not m and(workforce.setup_status('PAYMENT_SETUP',v.version)<>'WAITING'or workforce.second_person(a,array[v.saved_by])is not null)then v:=null;u:=null;end if;
 return jsonb_build_object('version',coalesce(v.version,0),'limits',workforce.setup_limits(v),'originator',v.originator,'bank_lead_days',v.bank_lead_days,'transfer_service',v.transfer_service,'handout_hold_minutes',v.handout_hold_minutes,
  'status',case when v.version is not null then workforce.setup_status('PAYMENT_SETUP',v.version)end,'reason',v.reason,'saved_by',(select full_name from public.profiles where id=v.saved_by),'saved_at',v.saved_at,
  'can_decide',v.version is not null and workforce.setup_status('PAYMENT_SETUP',v.version)='WAITING'and workforce.second_person(a,array[v.saved_by])is null,
  'in_use',case when u.version is not null then jsonb_build_object('version',u.version,'limits',workforce.setup_limits(u),'originator',u.originator,'bank_lead_days',u.bank_lead_days,'transfer_service',u.transfer_service,'handout_hold_minutes',u.handout_hold_minutes)end,
  'needs_setup',case when m then to_jsonb(array_remove(array[case when u.max_over_average_basis_points is null then'PAYMENT_LIMITS'end,case when u.originator is null then'BANK_FILE_SETTINGS'end],null))else'[]'::jsonb end,
  'agencies',(select coalesce(jsonb_agg(jsonb_build_object('agency',g.agency,'version',g.version,'method',g.method,'ach',workforce.masked_ach(g.ach),'site',g.site,'saved_by',s.full_name,'saved_at',g.saved_at,'status',workforce.setup_status(g.agency,g.version),
    'can_decide',workforce.setup_status(g.agency,g.version)='WAITING'and workforce.second_person(a,array[g.saved_by])is null,
    'in_use',(select jsonb_build_object('version',n.version,'method',n.method,'ach',workforce.masked_ach(n.ach),'site',n.site)from workforce.agency_setup_now()n where n.agency=g.agency))order by g.agency),'[]')
   from(select distinct on(x.agency)x.* from workforce.agency_setups x order by x.agency,x.version desc)g left join public.profiles s on s.id=g.saved_by
   where m or(workforce.setup_status(g.agency,g.version)='WAITING'and workforce.second_person(a,array[g.saved_by])is null)));end$$;
-- A second person approves or rejects the newest version. Whoever saved it can only take it back (REJECTED).
create function public.payroll_payment_setup_decide(p_subject text,p_version integer,p_decision text,p_note text default'')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();newest integer;saver uuid;why text;prior workforce.payment_setup_decisions;begin
 perform workforce.require_approver(a);
 perform workforce.require_two_step();
 if p_subject is null or p_version is null or p_decision is null or p_decision not in('APPROVED','REJECTED')or length(p_note)>500 then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if p_subject='PAYMENT_SETUP'then select v.version,v.saved_by into newest,saver from workforce.payment_setup_versions v order by v.version desc limit 1;
 else select g.version,g.saved_by into newest,saver from workforce.agency_setups g where g.agency=p_subject order by g.version desc limit 1;end if;
 why:=workforce.second_person(a,array[saver]);
 if why='NO_ACCESS'then raise exception 'Assigned manager access required'using errcode='42501';end if;
 if newest is null then raise exception 'Record not found'using errcode='23514';end if;
 if newest<>p_version then raise exception 'Payment setup changed; refresh before deciding'using errcode='PT409';end if;
 if why is not null and p_decision='APPROVED'then raise exception 'Someone else must approve this change'using errcode='42501';end if;
 select * into prior from workforce.payment_setup_decisions where subject=p_subject and version=p_version;
 if found then
  if prior.decision<>p_decision or prior.decided_by<>a then raise exception 'This change was already decided; refresh'using errcode='PT409';end if;
  return jsonb_build_object('subject',p_subject,'version',p_version,'decision',p_decision);end if;
 insert into workforce.payment_setup_decisions(subject,version,decision,decided_by,note)values(p_subject,p_version,p_decision,a,coalesce(btrim(p_note),''));
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:payment_setup_decide',a,jsonb_build_object('subject',p_subject,'version',p_version,'decision',p_decision));
 return jsonb_build_object('subject',p_subject,'version',p_version,'decision',p_decision);end$$;
-- p_data: limits {maxOverAverageBasisPoints (hundredths of a percent above usual, 100 to 1000000), minHistoryCount, agencyConfirmedOnOrAfter} or null; originator (NachaOriginator without offsetAccount) or null; reason.
-- Optional: bank_lead_days (0 to 10, banking days), transfer_service (a name) and handout_hold_minutes (0 to 10080), each or null. One left out keeps its value from the newest version nobody rejected.
create function public.payroll_payment_setup_save(p_data jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();l jsonb;o jsonb;before workforce.payment_setup_versions;days integer;hold integer;service text;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_version is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000 or exists(select 1 from jsonb_object_keys(p_data)k where k not in('limits','originator','reason','bank_lead_days','transfer_service','handout_hold_minutes'))
  or not workforce.is_line(p_data->'reason',500)then raise exception 'Invalid request'using errcode='23514';end if;
 l:=nullif(p_data->'limits','null');o:=nullif(p_data->'originator','null');
 if l is not null and jsonb_typeof(l)='object'and l?'maxOverAverageBasisPoints'and(not workforce.is_cents(l->'maxOverAverageBasisPoints',100)or(l->>'maxOverAverageBasisPoints')::bigint>1000000)then
  raise exception 'Enter how far above the usual amount a payment may be, from 1 to 10,000 percent'using errcode='23514';end if;
 if l is not null and(jsonb_typeof(l)<>'object'or workforce.key_count(l)<>3 or not l?'maxOverAverageBasisPoints'or not workforce.is_cents(l->'minHistoryCount',1)
  or(l->>'minHistoryCount')::bigint>50 or not workforce.is_day(l->>'agencyConfirmedOnOrAfter'))then raise exception 'Check the payment safety limits'using errcode='23514';end if;
 if o is not null and workforce.originator_problem(o)then raise exception 'Check the bank''s file settings'using errcode='23514';end if;
 if coalesce(p_data->'bank_lead_days','null')<>'null'then
  if not workforce.is_cents(p_data->'bank_lead_days')or(p_data->>'bank_lead_days')::bigint>10 then raise exception 'Enter the bank''s lead time as 0 to 10 banking days'using errcode='23514';end if;
  days:=(p_data->>'bank_lead_days')::integer;end if;
 if coalesce(p_data->'handout_hold_minutes','null')<>'null'then
  if not workforce.is_cents(p_data->'handout_hold_minutes')or(p_data->>'handout_hold_minutes')::bigint>10080 then raise exception 'Enter the wait after a file is handed out as 0 to 10,080 minutes'using errcode='23514';end if;
  hold:=(p_data->>'handout_hold_minutes')::integer;end if;
 if coalesce(p_data->'transfer_service','null')<>'null'then
  if not workforce.is_line(p_data->'transfer_service',100)or p_data->>'transfer_service'~'[0-9]{4}'then raise exception 'Enter only the name of the transfer service'using errcode='23514';end if;
  service:=btrim(p_data->>'transfer_service');end if;
 perform workforce.inhouse_lock();
 if coalesce((select max(version)from workforce.payment_setup_versions),0)<>p_version then raise exception 'Payment setup changed; refresh before saving'using errcode='PT409';end if;
 select * into before from workforce.payment_setup_versions v where workforce.setup_status('PAYMENT_SETUP',v.version)<>'REJECTED'order by version desc limit 1;
 if not p_data?'bank_lead_days'then days:=before.bank_lead_days;end if;
 if not p_data?'handout_hold_minutes'then hold:=before.handout_hold_minutes;end if;
 if not p_data?'transfer_service'then service:=before.transfer_service;end if;
 insert into workforce.payment_setup_versions(version,max_over_average_basis_points,min_history_count,agency_confirmed_on_or_after,bank_lead_days,transfer_service,handout_hold_minutes,originator,reason,saved_by)
  values(p_version+1,(l->>'maxOverAverageBasisPoints')::integer,(l->>'minHistoryCount')::integer,workforce.day(l->>'agencyConfirmedOnOrAfter'),days,service,hold,o,p_data->>'reason',a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:payment_setup',a,jsonb_build_object('version',p_version+1,'limits',l,'originator_set',o is not null,'bank_lead_days',days,'transfer_service',service,'handout_hold_minutes',hold));
 return public.payroll_payment_setup_read();end$$;
-- p_data: method; ach (AgencyAchConfig) or null; site (AgencySiteConfig) or null.
create function public.payroll_agency_setup_save(p_agency text,p_data jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h jsonb;s jsonb;was jsonb;part text;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_agency is null or p_agency not in('IRS_941','IRS_940','IRS_945','CO_DOR','CO_UI','CO_FAMLI','DENVER_OPT')or p_version is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>30000
  or exists(select 1 from jsonb_object_keys(p_data)k where k not in('method','ach','site'))or coalesce(p_data->>'method','')not in('ACH','AGENCY_SITE','CHECK')then raise exception 'Invalid request'using errcode='23514';end if;
 h:=nullif(p_data->'ach','null');s:=nullif(p_data->'site','null');
 select g.ach into was from workforce.agency_setups g where g.agency=p_agency and g.version=p_version;
 foreach part in array array['routingNumber','accountNumber']loop
  if jsonb_typeof(h->part)='object'and h->part->>'value'=workforce.masked(was->part->>'value')then h:=jsonb_set(h,array[part,'value'],was->part->'value');end if;end loop;
 if h is not null and not coalesce(h->>'agency'=p_agency and h-array['agency','routingNumber','accountNumber','accountType','receivingName','companyEntryDescription','taxTypeCode','txpLayout','identificationKey']='{}'::jsonb
   and workforce.is_confirmed(h->'routingNumber','string','^[0-9]{9}$')and workforce.is_confirmed(h->'accountNumber','string','^[0-9A-Za-z-]{1,17}$')and workforce.is_confirmed(h->'accountType','string','^(CHECKING|SAVINGS)$')
   and workforce.is_confirmed(h->'receivingName','string','^.{1,22}$')and workforce.is_confirmed(h->'companyEntryDescription','string','^.{1,10}$')and workforce.is_confirmed(h->'taxTypeCode','string')
   and workforce.is_confirmed(h->'txpLayout','object')and workforce.is_confirmed(h->'identificationKey','string'),false)then raise exception 'Check the agency''s bank details. Each needs its source'using errcode='23514';end if;
 if s is not null and not coalesce(s->>'agency'=p_agency and s-array['agency','siteName','siteUrl','taxTypeLabel','periodLabelStyle','steps','extraFieldsToRecord']='{}'::jsonb
   and workforce.is_confirmed(s->'siteName','string')and workforce.is_confirmed(s->'siteUrl','string','^https://')and workforce.is_confirmed(s->'taxTypeLabel','string')
   and workforce.is_confirmed(s->'periodLabelStyle','string','^(QUARTER|MONTH|YEAR|PERIOD_END_DATE)$')and workforce.is_confirmed(s->'steps','array')and jsonb_typeof(s->'extraFieldsToRecord')='array',false)then
  raise exception 'Check the agency''s site details. Each needs its source'using errcode='23514';end if;
 if(p_data->>'method'='ACH'and h is null)or(p_data->>'method'='AGENCY_SITE'and s is null)then raise exception 'Enter the details for this way of paying'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if coalesce((select max(version)from workforce.agency_setups where agency=p_agency),0)<>p_version then raise exception 'This agency''s setup changed; refresh before saving'using errcode='PT409';end if;
 insert into workforce.agency_setups(agency,version,method,ach,site,saved_by)values(p_agency,p_version+1,p_data->>'method',h,s,a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:agency_setup',a,jsonb_build_object('agency',p_agency,'version',p_version+1,'method',p_data->'method',
  'bank_details_changed',h is distinct from(select g.ach from workforce.agency_setups g where g.agency=p_agency and g.version=p_version)));
 return jsonb_build_object('agency',p_agency,'version',p_version+1);end$$;

-- ---------- One run's payments ----------
create function workforce.payable_run(p_run uuid)returns workforce.payroll_runs language plpgsql stable security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;begin
 select * into run from workforce.payroll_runs where id=p_run;
 if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
 if not workforce.is_approved(p_run)then raise exception 'Approve this payroll before paying it'using errcode='PT409';end if;
 if not exists(select 1 from workforce.paystub_batches where run_id=p_run)then raise exception 'Make the paystubs for this payroll before paying it'using errcode='PT409';end if;
 return run;end$$;
-- p_data: agency, due_on, pay_on, method (left out: the agency's setup), run_ids (left out: this run only).
create function public.payroll_deposit_plan_save(p_id uuid,p_run uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(p_run::text||p_data::text);who text:=p_data->>'agency';runs uuid[];ends date;how text;due date;pay date;room bigint;c record;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_run is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>20000 or exists(select 1 from jsonb_object_keys(p_data)k where k not in('agency','due_on','pay_on','method','run_ids'))
  or coalesce(jsonb_typeof(p_data->'run_ids'),'array')<>'array'then raise exception 'Invalid request'using errcode='23514';end if;
 due:=workforce.day(p_data->>'due_on');pay:=workforce.day(p_data->>'pay_on');
 if due is null or pay is null or pay>due then raise exception 'Choose a payment date on or before the due date'using errcode='23514';end if;
 begin select coalesce(array_agg(distinct x::uuid),array[p_run])into runs from jsonb_array_elements_text(coalesce(p_data->'run_ids','[]'))x;
 exception when invalid_text_representation then raise exception 'Invalid request'using errcode='23514';end;
 perform workforce.inhouse_lock();
 if workforce.was_saved('deposit_plan',p_id,a,h)then return jsonb_build_object('id',p_id,'action','deposit_plan','cents',workforce.plan_cents(p_id),'adjustments',workforce.plan_adjustments(p_id));end if;
 if pay<(now()at time zone'America/Denver')::date then raise exception 'The payment date has passed'using errcode='23514';end if;
 perform workforce.payable_run(p_run);
 if exists(select 1 from unnest(runs)x where not workforce.is_approved(x)or coalesce((select(q.content->'request'->>'taxesAlreadyDeposited')::boolean from workforce.payroll_runs q where q.id=x),false)
   or not exists(select 1 from workforce.liabilities l where l.run_id=x and l.agency=who))then raise exception 'One of these payrolls owes this agency nothing'using errcode='23514';end if;
 if(select count(distinct l.return_period_end)from workforce.liabilities l where l.run_id=any(runs)and l.agency=who)>1 then raise exception 'These payrolls belong to different return periods. Plan a payment for each'using errcode='23514';end if;
 if exists(select 1 from workforce.liabilities l where l.run_id=any(runs)and l.agency=who group by l.run_id having sum(l.cents)<0)then
  raise exception 'That correction lowers this tax. It comes off the next payment for the same return period by itself'using errcode='PT409';end if;
 if exists(select 1 from workforce.deposit_plan_runs x join workforce.deposit_plans d on d.id=x.plan_id where x.run_id=any(runs)and d.agency=who and d.cancelled_at is null)
  or exists(select 1 from workforce.deposit_runs x join workforce.tax_deposits d on d.id=x.deposit_id where x.run_id=any(runs)and d.agency=who and not exists(select 1 from workforce.tax_deposits z where z.reverses_id=d.id))then
  raise exception 'This tax was already paid or planned'using errcode='PT409';end if;
 select coalesce(p_data->>'method',g.method)into how from(select 1)one left join workforce.agency_setup_now()g on g.agency=who;
 if how is null then raise exception 'Needs setup: choose how this agency is paid'using errcode='PT409';end if;
 if how not in('ACH','AGENCY_SITE','CHECK')then raise exception 'Invalid request'using errcode='23514';end if;
 if how<>'AGENCY_SITE'and exists(select 1 from workforce.payroll_files f where f.run_id=p_run and f.kind=case how when'ACH'then'BANK_FILE'else'CHECKS'end and workforce.file_sent(f.id)and not f.resend)then
  raise exception 'The payments for this payroll were already sent. Pay this agency on its site, or plan it with the next payroll'using errcode='PT409';end if;
 select max(l.return_period_end)into ends from workforce.liabilities l where l.run_id=any(runs)and l.agency=who;
 insert into workforce.deposit_plans(id,run_id,agency,tax_period_end,due_on,pay_on,method,saved_by)values(p_id,p_run,who,ends,due,pay,how,a);
 insert into workforce.deposit_plan_runs(plan_id,run_id)select p_id,x from unnest(runs)x;
 -- Credits from corrections, oldest first, until the payment reaches zero. Each is taken off one payment only.
 select sum(l.cents)into room from workforce.liabilities l where l.run_id=any(runs)and l.agency=who;
 for c in select * from workforce.tax_credits()k where k.agency=who and k.tax_period_end=ends and k.plan_id is null and k.used_cents=0 and not k.filed order by k.payday,k.run_id loop
  exit when room<=0;
  insert into workforce.deposit_plan_credits(plan_id,run_id,credit_cents,used_cents)values(p_id,c.run_id,c.credit_cents,least(c.credit_cents,room));room:=room-least(c.credit_cents,room);end loop;
 perform workforce.note_saved('deposit_plan',p_id,a,h,p_run,jsonb_build_object('id',p_id,'agency',who,'due_on',due,'pay_on',pay,'method',how,'runs',cardinality(runs),'cents',workforce.plan_cents(p_id),'adjustments',workforce.plan_adjustments(p_id)));
 return jsonb_build_object('id',p_id,'action','deposit_plan','cents',workforce.plan_cents(p_id),'adjustments',workforce.plan_adjustments(p_id));end$$;
create function public.payroll_deposit_plan_cancel(p_id uuid)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();d workforce.deposit_plans;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 perform workforce.inhouse_lock();
 select * into d from workforce.deposit_plans where id=p_id;
 if d.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if d.cancelled_at is null then
  if exists(select 1 from workforce.payment_items i join workforce.payroll_files f on f.id=i.file_id where i.run_id=d.run_id and i.payee_id=d.agency and i.purpose='TAX'and f.created_at>=d.saved_at
    and(workforce.file_live(f.id)or workforce.file_sent(f.id))and not exists(select 1 from workforce.payment_returns r where r.item_id=i.id))then raise exception 'This tax payment is already in a payment file. If the file was never sent, cancel it first'using errcode='PT409';end if;
  update workforce.deposit_plans set cancelled_at=now(),cancelled_by=a where id=p_id;
  insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:deposit_plan_cancel',d.run_id,jsonb_build_object('id',p_id,'agency',d.agency));end if;
 return jsonb_build_object('id',p_id,'action','deposit_plan_cancel');end$$;
-- Approves one exact set of payments: the hash and total the server showed. The latest approval is the one that counts.
create function public.payroll_payments_approve(p_id uuid,p_run uuid,p_batch_hash text,p_total_cents bigint)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_run,p_batch_hash,p_total_cents));why text;begin
 perform workforce.require_decider(a);perform workforce.require_two_step();
 if num_nulls(p_id,p_run,p_batch_hash,p_total_cents)>0 or p_batch_hash!~'^[0-9a-f]{64}$'or p_total_cents not between 0 and 100000000000 then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('payments_approve',p_id,a,h)then return jsonb_build_object('id',p_id,'action','payments_approve');end if;
 perform workforce.payable_run(p_run);
 why:=workforce.payments_problem(p_run,a);
 if why is not null then raise exception '%',why using errcode='42501';end if;
 insert into workforce.payment_approvals(id,run_id,batch_hash,total_cents,basis,taken_back,approved_by)
  select p_id,p_run,p_batch_hash,p_total_cents,workforce.payment_basis(p_run,t),t,a from(select workforce.taken_back(p_run)-'afterApproval')x(t);
 perform workforce.note_saved('payments_approve',p_id,a,h,p_run,jsonb_build_object('batch_hash',p_batch_hash,'total_cents',p_total_cents));
 return jsonb_build_object('id',p_id,'action','payments_approve');end$$;
-- "I looked at this": a new payee, a changed account or an unusually large amount. Nobody reviews a payment to themselves, and whoever typed in
-- where the money goes does not review that.
create function public.payroll_payment_review(p_id uuid,p_run uuid,p_payee text,p_code text,p_note text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_run,p_payee,p_code,p_note));begin
 perform workforce.require_decider(a);perform workforce.require_two_step();
 if num_nulls(p_id,p_run,p_payee,p_code)>0 or p_payee!~'^[A-Za-z0-9._:-]{1,64}$'or p_code not in('NEW_PAYEE','ACCOUNT_CHANGED','AMOUNT_ABOVE_AVERAGE')then raise exception 'Invalid request'using errcode='23514';end if;
 if not workforce.is_line(to_jsonb(btrim(p_note)),300)then raise exception 'Say what you checked'using errcode='23514';end if;
 if not workforce.can_manage(a,true)then perform workforce.require_payments_reader(p_run,a);end if;
 if workforce.second_person(a,'{}',case when p_payee=a::text then array[a]end)='ABOUT'then raise exception 'Someone else must review a payment to you'using errcode='42501';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('payment_review',p_id,a,h)then return jsonb_build_object('id',p_id,'action','payment_review');end if;
 perform workforce.payable_run(p_run);
 if p_code<>'AMOUNT_ABOVE_AVERAGE'and workforce.wrote_destination(a,p_payee)then raise exception 'You entered where this payment goes. Someone else must check it'using errcode='42501';end if;
 insert into workforce.payment_reviews(id,run_id,payee_id,code,destination,note,reviewed_by)values(p_id,p_run,p_payee,p_code,workforce.payee_destination(p_payee),btrim(p_note),a);
 perform workforce.note_saved('payment_review',p_id,a,h,p_run,jsonb_build_object('payee_id',p_payee,'code',p_code,'note',btrim(p_note)));
 return jsonb_build_object('id',p_id,'action','payment_review');end$$;
create function public.payroll_check_number_save(p_id uuid,p_run uuid,p_payee uuid,p_check_number text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_run,p_payee,p_check_number));run workforce.payroll_runs;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if num_nulls(p_id,p_run,p_payee,p_check_number)>0 or p_check_number!~'^[0-9]{1,10}$'then raise exception 'Enter the check number'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('check_number',p_id,a,h)then return jsonb_build_object('id',p_id,'action','check_number');end if;
 run:=workforce.payable_run(p_run);
 if p_payee<>all(workforce.run_staff(run.content))and not exists(select 1 from jsonb_array_elements(coalesce(run.content->'request'->'contractors','[]'))c where c->>'contractorId'=p_payee::text)then
  raise exception 'That person is not paid in this payroll'using errcode='23514';end if;
 if workforce.payee_taken_back(p_run,p_payee)then raise exception 'Their pay was taken back from this payroll. Pay them in a new one, with a new check number'using errcode='PT409';end if;
 -- A number is used once. The same payee may save it again, except for a check that came back or is void.
 if exists(select 1 from workforce.payment_item_voids v where v.check_number=p_check_number)or exists(select 1 from workforce.check_numbers c where c.check_number=p_check_number and((c.run_id,c.payee_id)<>(p_run,p_payee)or exists(select 1 from workforce.open_resends(p_run)o where o.payee_id=p_payee::text)))then
  raise exception 'This check number was already used'using errcode='PT409';end if;
 insert into workforce.check_numbers(id,run_id,payee_id,check_number,saved_by)values(p_id,p_run,p_payee,p_check_number,a);
 perform workforce.note_saved('check_number',p_id,a,h,p_run,jsonb_build_object('payee_id',p_payee,'check_number',p_check_number));
 return jsonb_build_object('id',p_id,'action','check_number');end$$;
-- Sends a returned payment again, on a date, to wherever the person can be paid now. The amount is the same. Also changes the date.
create function public.payroll_payment_resend(p_id uuid,p_item uuid,p_send_on text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_item,p_send_on));i workforce.payment_items;pay date:=workforce.day(p_send_on);begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_item is null or pay is null then raise exception 'Choose the date to send this payment again'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('payment_resend',p_id,a,h)then return jsonb_build_object('id',p_id,'action','payment_resend');end if;
 if pay<(now()at time zone'America/Denver')::date then raise exception 'The payment date has passed'using errcode='23514';end if;
 select * into i from workforce.payment_items where id=p_item;
 if i.id is null or not exists(select 1 from workforce.payment_returns where item_id=p_item)then raise exception 'Mark this payment as returned first'using errcode='23514';end if;
 if i.payee_kind='AGENCY'then raise exception 'Cancel this tax payment''s plan and plan it again'using errcode='PT409';end if;
 if exists(select 1 from workforce.payment_items n where n.reissues_id=p_item and workforce.file_live(n.file_id))then raise exception 'This payment was already sent again'using errcode='PT409';end if;
 if exists(select 1 from workforce.payroll_files where replaces_id=i.file_id)then raise exception 'The file with this payment was replaced'using errcode='PT409';end if;
 insert into workforce.payment_resends(id,item_id,send_on,saved_by)values(p_id,p_item,pay,a);
 perform workforce.note_saved('payment_resend',p_id,a,h,p_item,jsonb_build_object('run_id',i.run_id,'send_on',pay,'amount_cents',i.amount_cents));
 return jsonb_build_object('id',p_id,'action','payment_resend');end$$;

-- A request with each contractor's account fingerprint put back, for the server. It is not kept with the run, where people read it. An erased
-- account has none, so it is all zeros and matches nothing.
create function workforce.with_fingerprints(p_request jsonb)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select case when jsonb_typeof(p_request->'contractors')='array'then jsonb_set(p_request,'{contractors}',(select coalesce(jsonb_agg(case when jsonb_typeof(c->'account')='object'then
   jsonb_set(c,'{account,fingerprint}',to_jsonb(coalesce((select b.fingerprint from workforce.bank_accounts b where b.id::text=c->'account'->>'accountId'),repeat('0',64))))else c end order by n),'[]')from jsonb_array_elements(p_request->'contractors')with ordinality z(c,n)))else p_request end$$;
-- Service role only: everything the payments module needs for one run. No account numbers, and nothing guessed: what nobody entered
-- comes back null or empty. While a returned payment is waiting to be sent again, only that payment is listed.
-- staff[].requestedMethod is what was asked for when the run was frozen; method is what will be used, with methodReason when it differs.
create function public.payroll_payment_inputs(p_actor uuid,p_run uuid,p_aal text default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;today date:=(now()at time zone'America/Denver')::date;payees uuid[];who uuid[];again boolean;setup workforce.payment_setup_versions;ok jsonb;asked text;paid jsonb;begin
 perform workforce.require_payments_reader(p_run,p_actor);perform workforce.require_two_step(p_aal);
 select * into run from workforce.payroll_runs where id=p_run;
 if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
 asked:=run.content->'request'->'paymentSpeed'->>'method';paid:=coalesce(workforce.with_fingerprints(run.content->'request')->'contractors','[]');
 payees:=case when run.kind='EXTERNAL_PAY'then'{}'else workforce.run_staff(run.content)end;
 select payees||coalesce(array_agg(distinct(c->>'contractorId')::uuid),'{}')into who from jsonb_array_elements(coalesce(run.content->'request'->'contractors','[]'))c;
 again:=exists(select 1 from workforce.open_resends(p_run));
 setup:=workforce.payment_setup_now();
 select jsonb_build_object('batchHash',a.batch_hash,'totalCents',a.total_cents)into ok from workforce.payment_approval(p_run)a where a.id is not null and workforce.is_approved(p_run);
 return jsonb_build_object('runId',run.id,'kind',run.kind,'payday',run.content->'payday','approved',workforce.is_approved(run.id),'written',exists(select 1 from workforce.paystub_batches b where b.run_id=run.id),
  'payment_started',workforce.payment_started(run.id),'sending_again',again,'contractor_totals',workforce.contractor_totals(run.id),'form1099NecThresholdCents',run.content->'request'->'form1099NecThresholdCents','stubs',(select coalesce(jsonb_agg(s.content order by s.staff_id,s.id),'[]')from workforce.paystubs s where s.run_id=run.id and not again and not(s.correction_role is not distinct from'REVERSAL'and workforce.pay_taken_back(s))),
  'staff',(select coalesce(jsonb_agg(jsonb_build_object('staffId',s.id,'displayName',coalesce(s.full_name,'Staff'),'method',w.method,'requestedMethod',asked,'methodReason',w.reason,'destinations',case when w.method='ACH'then coalesce(b.parts,'[]')else'[]'end)
    order by s.full_name,s.id),'[]')from public.profiles s left join lateral(select jsonb_agg(jsonb_build_object('account',jsonb_build_object('accountId',q.id,'last4',q.last_four,'fingerprint',q.fingerprint),'rule',g.rule)order by g.place)as parts
     from workforce.pay_accounts_on(s.id,today)g join workforce.bank_accounts q on q.id=g.account_id)b on true cross join lateral workforce.pay_method(s.id,asked)w where s.id=any(payees)),
  'accounts',(select coalesce(jsonb_agg(jsonb_build_object('accountId',b.id,'last4',b.last_four,'fingerprint',b.fingerprint,'ownerId',b.staff_id,'ownerName',workforce.payee_name(b.staff_id),'accountType',b.account_type,'holder',b.holder,
    'confirmedAt',d.decided_at,'holdUntil',b.hold_until::timestamp at time zone'America/Denver')order by b.staff_id,b.seq desc),'[]')
   from workforce.bank_accounts b left join workforce.bank_account_decisions d on d.account_id=b.id where b.staff_id=any(who)and b.erased_at is null and d.decision is distinct from'REJECTED'),
  -- A contractor payment that came back goes to the account they can be paid into now, or by check.
  'contractorPayments',case when not again then paid else(select coalesce(jsonb_agg(c||jsonb_build_object('paidOn',o.send_on,'method',case when b.id is null then'CHECK'else'ACH'end,
     'account',case when b.id is not null then jsonb_build_object('accountId',b.id,'last4',b.last_four,'fingerprint',b.fingerprint)end)),'[]')
    from workforce.open_resends(p_run)o cross join lateral(select e from jsonb_array_elements(coalesce(run.content->'request'->'contractors','[]'))e where e->>'contractorId'=o.payee_id and(e->>'netCents')::bigint=o.amount_cents limit 1)x(c)
    left join lateral workforce.bank_account_on(o.payee_id::uuid,today)b on true where o.payee_kind='CONTRACTOR')end,
  'internationalTransfers',case when again then'[]'::jsonb else coalesce(run.content->'request'->'internationalTransfers','[]')end,
  -- Whose pay was taken back before it went out. They are still listed here, so that the approved payments can be worked out again, and must never be
  -- paid (payroll_file_record refuses them). afterApproval: the ones the payment approval now in use still counted.
  'taken_back',workforce.taken_back(p_run),
  -- Payments from other runs that were sent. A payee with none is a new payee; an account not in the list is a changed account.
  'history',(select coalesce(jsonb_agg(jsonb_build_object('payeeId',x.payee_id,
    'paidAccountFingerprints',(select coalesce(jsonb_agg(distinct b.fingerprint),'[]')from workforce.payment_items i join workforce.bank_accounts b on b.id=i.account_id
      where i.payee_id=x.payee_id and i.run_id<>p_run and b.fingerprint is not null and workforce.file_sent(i.file_id)and not exists(select 1 from workforce.payment_returns r where r.item_id=i.id)),
    'recentAmountsCents',(select jsonb_agg(y.amount_cents order by y.effective_date desc,y.id)from(select i.id,i.amount_cents,i.effective_date from workforce.payment_items i where i.payee_id=x.payee_id and i.run_id<>p_run and i.purpose<>'TAX'
      and workforce.file_sent(i.file_id)and not workforce.item_void(i.id)and not exists(select 1 from workforce.payment_returns r where r.item_id=i.id)order by i.effective_date desc,i.id limit 12)y))order by x.payee_id),'[]')
   from(select distinct i.payee_id from workforce.payment_items i where i.run_id<>p_run and i.purpose<>'TAX'and workforce.file_sent(i.file_id)and not workforce.item_void(i.id)
     and not exists(select 1 from workforce.payment_returns r where r.item_id=i.id)
     and(i.payee_id=any(select z::text from unnest(payees)z)or i.payee_id in(select z::text from unnest(who)z)))x),
  'ein',(workforce.employer_version_on(workforce.day(run.content->>'payday'))).ein,
  'bankFilesToday',(select count(*)from workforce.payroll_files f where f.kind='BANK_FILE'and(f.created_at at time zone'America/Denver')::date=today),
  'taxDeposits',(select coalesce(jsonb_agg(jsonb_build_object('depositId',d.id,'agency',d.agency,'taxPeriodEnd',d.tax_period_end,'dueDate',d.due_on,'effectiveDate',d.pay_on,'method',d.method,'liabilities',workforce.plan_liabilities(d.id),'adjustments',workforce.plan_adjustments(d.id))order by d.agency,d.id),'[]')
   from workforce.deposit_plans d where d.run_id=p_run and d.cancelled_at is null and not again),
  -- A correction run pays each person only the difference, and only when it is in their favor.
  'staffCorrections',(select coalesce(jsonb_agg(jsonb_build_object('correctionId',p_run::text||':'||x.staff_id,'staffId',x.staff_id,'amountCents',x.cents,'effectiveDate',run.content->'payday','sourceIds',x.ids,'memo','Correction to earlier pay')order by x.staff_id),'[]')
   from(select s.staff_id,sum(s.net_cents)as cents,jsonb_agg(s.id order by s.id)as ids from workforce.paystubs s where s.run_id=p_run and run.kind='FIX_MISTAKE'and not again and not workforce.pay_taken_back(s)group by s.staff_id having sum(s.net_cents)>0)x),
  'reissues',(select coalesce(jsonb_agg(jsonb_build_object('staffId',o.payee_id,'stubId',s.id,'amountCents',o.amount_cents,'method',case when b.id is null then'CHECK'else'ACH'end,
     'account',case when b.id is not null then jsonb_build_object('accountId',b.id,'last4',b.last_four,'fingerprint',b.fingerprint)end,'effectiveDate',o.send_on,'keyPart',s.id::text||':reissue-'||o.attempt,'memo','Pay sent again')order by o.payee_id),'[]')
   from workforce.open_resends(p_run)o cross join lateral(select p.id from workforce.paystubs p where p.run_id=p_run and p.staff_id::text=o.payee_id and p.correction_role is distinct from'REVERSAL'order by p.net_cents desc,p.id limit 1)s
   left join lateral workforce.bank_account_on(o.payee_id::uuid,today)b on true where o.payee_kind='STAFF'),
  'approval',ok,'approvalNeeded',workforce.approval_needed(p_run),
  -- A review counts only while the payee's money goes where it went when someone looked.
  'reviews',(select coalesce(jsonb_agg(jsonb_build_object('payeeId',v.payee_id,'code',v.code,'reviewedBy',v.reviewed_by)order by v.payee_id,v.code),'[]')
   from(select distinct on(q.payee_id,q.code)q.* from workforce.payment_reviews q where q.run_id=p_run order by q.payee_id,q.code,q.reviewed_at desc,q.id)v where v.destination is not distinct from workforce.payee_destination(v.payee_id)),
  'limits',workforce.setup_limits(setup),
  'originator',setup.originator,'bankLeadDays',setup.bank_lead_days,'transferService',setup.transfer_service,
  'agencies',(select coalesce(jsonb_object_agg(g.agency,g.ach),'{}')from workforce.agency_setup_now()g where g.ach is not null),
  'agencySites',(select coalesce(jsonb_object_agg(g.agency,g.site),'{}')from workforce.agency_setup_now()g where g.site is not null),
  'checks',(select coalesce(jsonb_agg(jsonb_build_object('payeeId',w,'checkNumber',workforce.check_number(p_run,w),'addressLines',workforce.address_lines(coalesce((workforce.staff_info(w)).address,(workforce.contractor(w)).address)))order by w),'[]')from(select distinct w from unnest(who)w)z));end$$;

-- What the signed-in person can decide now as the second person, by the same rules as the decisions themselves. Empty for everyone else.
-- kind: RUN, PAYMENTS, PAYMENT_SETUP, AGENCY_SETUP, SAFETY, BANK_ACCOUNT, PAY_SPLIT, DEDUCTIONS or LAW_CHALLENGE. id is what that decision takes: the run, the
-- account, the split, the deduction change, the review, an agency, PAYMENT_SETUP or SAFETY. total_cents: a regular run's estimated gross, or the net pay on a run's paystubs.
create function public.payroll_waiting_for_me()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=coalesce(workforce.can_manage(a,true),false);begin
 if m or public.has_role(a,'ADMIN')then perform workforce.require_two_step();else return'[]'::jsonb;end if;
 return(select coalesce(jsonb_agg(jsonb_build_object('kind',w.kind,'id',w.id,'version',w.version,'run_kind',w.run_kind,'payday',w.payday,'staff_id',w.staff_id,'name',case when w.staff_id is not null then workforce.payee_name(w.staff_id)end,
   'asked_by',s.full_name,'asked_at',w.at,'total_cents',w.total)order by w.at,w.kind,w.id),'[]')from(
  select'RUN'as kind,q.id::text as id,q.version,q.kind as run_kind,q.content->>'payday'as payday,null::uuid as staff_id,q.created_by as who,q.created_at as at,(q.content->>'estimated_gross_cents')::bigint as total
   from workforce.payroll_runs q where not exists(select 1 from workforce.payroll_approvals p where p.run_id=q.id)and not workforce.superseded(q.id)
    and not exists(select 1 from workforce.payroll_runs n where n.period_id=q.period_id and n.version>q.version)and not exists(select 1 from workforce.payroll_submissions z where z.period_id=q.period_id)
    and workforce.sent_back_problem(q.id,'RUN')is null and(select r.problem from workforce.approval_rule(q.id,a)r)is null
  union all
  -- Until a payment approval is saved. Again when a returned payment is to be sent again, or when the payments are no longer the approved ones and some
  -- must still go into a file (pay managers only: others no longer see that run).
  select'PAYMENTS',q.id::text,q.version,q.kind,q.content->>'payday',null,b.written_by,b.written_at,(select sum(x.net_cents)::bigint from workforce.paystubs x where x.run_id=q.id and not workforce.pay_taken_back(x))
   from workforce.payroll_runs q join workforce.paystub_batches b on b.run_id=q.id left join lateral workforce.payment_approval(q.id)p on true
   where workforce.is_approved(q.id)and workforce.sent_back_problem(q.id,'PAYMENTS')is null and q.kind<>'SKIP'and(q.kind<>'EXTERNAL_PAY'or exists(select 1 from workforce.deposit_plans d where d.run_id=q.id and d.cancelled_at is null))
    and not(q.content->'request'?'reversesUnpaid'and workforce.payment_complete(q.id))and((p.id is null and not workforce.payment_started(q.id))or(m and(workforce.approval_needed(q.id)or exists(select 1 from workforce.open_resends(q.id)o where o.chosen_at>p.approved_at))))and workforce.payments_access(q.id,a)is null
  union all
  select'PAYMENT_SETUP','PAYMENT_SETUP',v.version,null,null,null,v.saved_by,v.saved_at,null from(select*from workforce.payment_setup_versions order by version desc limit 1)v
   where workforce.setup_status('PAYMENT_SETUP',v.version)='WAITING'and workforce.second_person(a,array[v.saved_by])is null
  union all
  select'SAFETY','SAFETY',v.version,null,null,null,v.saved_by,v.saved_at,null from(select*from workforce.safety_versions order by version desc limit 1)v
   where not exists(select 1 from workforce.safety_decisions d where d.version=v.version)and workforce.second_person(a,array[v.saved_by])is null
  union all
  select'EXPORT',q.id::text,null,null,null,null,q.requested_by,q.requested_at,null from workforce.export_requests q where workforce.export_status(q.id)='WAITING'and workforce.second_person(a,array[q.requested_by])is null
  union all
  select'LAW_CHALLENGE',c.id::text,null,null,null,null,c.reviewed_by,c.reviewed_at,null from workforce.law_challenges(null)c where workforce.may_decide_challenge(a,c.reviewed_by)
  union all
  select'AGENCY_SETUP',g.agency,g.version,null,null,null,g.saved_by,g.saved_at,null from(select distinct on(x.agency)x.* from workforce.agency_setups x order by x.agency,x.version desc)g
   where workforce.setup_status(g.agency,g.version)='WAITING'and workforce.second_person(a,array[g.saved_by])is null
  union all
  select'BANK_ACCOUNT',b.id::text,null,null,null,b.staff_id,b.written_by,b.written_at,null from workforce.bank_accounts b
   where b.erased_at is null and not exists(select 1 from workforce.bank_account_decisions d where d.account_id=b.id)and workforce.bank_decider(a,b.staff_id,b.written_by)is null
  union all
  select'PAY_SPLIT',c.id::text,null,null,null,c.staff_id,c.saved_by,c.saved_at,null from workforce.pay_splits c
   where not exists(select 1 from workforce.pay_split_decisions d where d.split_id=c.id)and workforce.bank_decider(a,c.staff_id,c.saved_by)is null
  union all
  select'DEDUCTIONS',e.id::text,null,null,null,e.staff_id,e.saved_by,e.saved_at,null from workforce.deduction_sets e
   where e.needs_approval and not exists(select 1 from workforce.deduction_decisions d where d.set_id=e.id)and workforce.second_person(a,array[e.saved_by],array[e.staff_id])is null
  )w left join public.profiles s on s.id=w.who);end$$;

revoke all on function workforce.keep_plan(),workforce.payment_approval(uuid),workforce.agency_setup_now(),workforce.plan_liabilities(uuid),workforce.plan_cents(uuid),workforce.plan_adjustments(uuid),workforce.payment_setup_now(),workforce.tax_credits(),workforce.credit_row(record),workforce.payee_destination(text),workforce.run_payees(uuid),workforce.destination_parts(uuid),workforce.wrote_destination(uuid,text),workforce.payments_access(uuid,uuid),workforce.pay_method(uuid,text),workforce.pay_methods(uuid),workforce.payment_outstanding(uuid),workforce.payment_complete(uuid),
 workforce.masked(text),workforce.masked_ach(jsonb),workforce.with_fingerprints(jsonb),workforce.destinations_problem(uuid,uuid),workforce.payments_problem(uuid,uuid),workforce.require_payments_reader(uuid,uuid),
 workforce.setup_status(text,integer),workforce.setup_limits(workforce.payment_setup_versions),workforce.open_resends(uuid),
 workforce.check_number(uuid,uuid),workforce.payment_state(uuid,uuid),workforce.payee_taken_back(uuid,uuid),workforce.taken_back(uuid),workforce.payment_basis(uuid,jsonb),workforce.approval_needed(uuid),workforce.is_confirmed(jsonb,text,text),workforce.originator_problem(jsonb),workforce.payable_run(uuid)from public,anon,authenticated,service_role;
revoke all on function public.payroll_payment_setup_read(),public.payroll_payment_setup_save(jsonb,integer),public.payroll_payment_setup_decide(text,integer,text,text),public.payroll_agency_setup_save(text,jsonb,integer),public.payroll_deposit_plan_save(uuid,uuid,jsonb),
 public.payroll_deposit_plan_cancel(uuid),public.payroll_payments_approve(uuid,uuid,text,bigint),public.payroll_payment_review(uuid,uuid,text,text,text),public.payroll_check_number_save(uuid,uuid,uuid,text),
 public.payroll_payment_resend(uuid,uuid,text),public.payroll_payment_inputs(uuid,uuid,text)from public,anon,authenticated,service_role;
grant execute on function public.payroll_payment_setup_read(),public.payroll_payment_setup_save(jsonb,integer),public.payroll_payment_setup_decide(text,integer,text,text),public.payroll_agency_setup_save(text,jsonb,integer),public.payroll_deposit_plan_save(uuid,uuid,jsonb),
 public.payroll_deposit_plan_cancel(uuid),public.payroll_payments_approve(uuid,uuid,text,bigint),public.payroll_payment_review(uuid,uuid,text,text,text),public.payroll_check_number_save(uuid,uuid,uuid,text),
 public.payroll_payment_resend(uuid,uuid,text)to authenticated;
grant execute on function public.payroll_payment_inputs(uuid,uuid,text)to service_role;
-- Whoever could approve a payroll, or its payments, can return it to the person who prepared it instead. The reason shows wherever the
-- payroll does. p_kind: RUN before the payroll is approved, PAYMENTS after its paystubs are made and before anything is paid.
create function public.payroll_send_back(p_id uuid,p_run uuid,p_kind text,p_reason text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_run,p_kind,p_reason));run workforce.payroll_runs;why text;begin
 perform workforce.require_decider(a);perform workforce.require_two_step();
 if num_nulls(p_id,p_run,p_kind)>0 or p_kind not in('RUN','PAYMENTS')then raise exception 'Invalid request'using errcode='23514';end if;
 if coalesce(btrim(p_reason),'')=''or length(p_reason)>500 or p_reason~'[0-9]{9}|[0-9]{3}[- ][0-9]{2}[- ][0-9]{4}'then raise exception 'Say what to correct, without any account or Social Security numbers'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('send_back',p_id,a,h)then return jsonb_build_object('id',p_id,'action','send_back');end if;
 select * into run from workforce.payroll_runs where id=p_run;
 if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
 if p_kind='RUN'then
  why:=(select r.problem from workforce.approval_rule(p_run,a)r);
  if why is not null then raise exception '%',why using errcode='42501';end if;
  if exists(select 1 from workforce.payroll_approvals where run_id=p_run)or exists(select 1 from workforce.payroll_runs where period_id=run.period_id and version>run.version)then
   raise exception 'This payroll was already approved or saved again; refresh'using errcode='PT409';end if;
 else
  perform workforce.payable_run(p_run);
  why:=workforce.payments_access(p_run,a);
  if why is not null then raise exception '%',why using errcode='42501';end if;
  if workforce.payment_started(p_run)then raise exception 'Payment has started for this payroll, so it cannot be sent back'using errcode='PT409';end if;
  if exists(select 1 from workforce.payroll_files f where f.run_id=p_run and workforce.file_live(f.id))then raise exception 'A payment file was made for this payroll. If it was never sent, cancel it first'using errcode='PT409';end if;
 end if;
 if workforce.sent_back_problem(p_run,p_kind)is not null then raise exception 'This was already sent back'using errcode='PT409';end if;
 insert into workforce.payroll_send_backs(id,run_id,kind,reason,sent_by,after_approval)values(p_id,p_run,p_kind,btrim(p_reason),a,case p_kind when'PAYMENTS'then coalesce((select max(x.seq)from workforce.payment_approvals x where x.run_id=p_run),0)else 0 end);
 perform workforce.note_saved('send_back',p_id,a,h,p_run,jsonb_build_object('id',p_id,'kind',p_kind,'reason',btrim(p_reason)));
 return jsonb_build_object('id',p_id,'action','send_back');end$$;
-- The payments were corrected, or were right after all: they can be approved again. A payroll sent back is answered by saving it again.
create function public.payroll_send_back_answer(p_id uuid,p_note text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();b workforce.payroll_send_backs;prior workforce.payroll_send_back_answers;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or coalesce(btrim(p_note),'')=''or length(p_note)>500 or p_note~'[0-9]{9}|[0-9]{3}[- ][0-9]{2}[- ][0-9]{4}'then raise exception 'Say what was corrected, without any account or Social Security numbers'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into b from workforce.payroll_send_backs where id=p_id;
 if b.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if b.kind='RUN'then raise exception 'Correct this payroll and save it again'using errcode='PT409';end if;
 select * into prior from workforce.payroll_send_back_answers where send_back_id=p_id;
 if found then
  if prior.answered_by<>a or prior.note<>btrim(p_note)then raise exception 'This was already answered; refresh'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action','send_back_answer');end if;
 insert into workforce.payroll_send_back_answers(send_back_id,note,answered_by)values(p_id,btrim(p_note),a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:send_back_answer',b.run_id,jsonb_build_object('id',p_id,'note',btrim(p_note)));
 return jsonb_build_object('id',p_id,'action','send_back_answer');end$$;
revoke all on function public.payroll_send_back(uuid,uuid,text,text),public.payroll_send_back_answer(uuid,text)from public,anon,authenticated,service_role;
grant execute on function public.payroll_send_back(uuid,uuid,text,text),public.payroll_send_back_answer(uuid,text)to authenticated;
revoke all on function public.payroll_waiting_for_me()from public,anon,authenticated,service_role;
grant execute on function public.payroll_waiting_for_me()to authenticated;
commit;
