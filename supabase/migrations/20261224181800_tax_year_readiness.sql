-- In-house payroll, part 15: proof, for each tax year, that a person checked the system's tax tables against that year's law.
-- The list of legal values lives in code (supabase/functions/_shared/payroll/lawwatch/register.ts). This stores what people and the
-- automated watcher recorded about them, by the register's key. No legal value, deadline or address is written here.
-- Two people sign each year. Until they have, no payroll with a payday in that year can be frozen or approved. Nothing is seeded, so
-- every year starts unsigned.
-- tables_version is the label of the tables and a fingerprint of every value in them, so the same version always means the same numbers. Runs after 20261224181700 (filing and accounting).
begin;
-- One order for reviews and sign-offs together, so "later" means the same thing in both.
create sequence workforce.law_seq as bigint;
revoke all on sequence workforce.law_seq from public,anon,authenticated,service_role;
create function workforce.law_text(p_text text,p_max integer)returns boolean language sql immutable set search_path=pg_catalog as $$
 select coalesce(length(p_text)<=p_max and p_text!~'[0-9]{9}'and p_text!~'(^|[^0-9])[0-9]{3}[- ][0-9]{2}[- ][0-9]{4}([^0-9]|$)',false)$$;
-- A person compared one value with the official source. The newest row for a key and year is the one that counts.
create table workforce.law_reviews(
 id uuid primary key,key text not null check(key~'^[A-Za-z][A-Za-z0-9_.:/-]{0,119}$'),year integer not null check(year between 2000 and 2100),
 result text not null check(result in('UNCHANGED','UPDATED','PROBLEM')),note text not null default''check(workforce.law_text(note,1000)),
 tables_version text not null check(tables_version~'^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,99}$'),
 reviewed_by uuid not null,reviewed_at timestamptz not null default now(),seq bigint not null unique default nextval('workforce.law_seq'));
create index law_reviews_year on workforce.law_reviews(year,key,seq desc);
-- One person's signature on a year, with the values they signed for. Whether it still counts is worked out when it is read.
create table workforce.law_year_signoffs(
 id uuid primary key,year integer not null check(year between 2000 and 2100),tables_version text not null check(tables_version~'^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,99}$'),
 role text not null check(role in('CLINIC','OUTSIDE_ACCOUNTANT')),grant_id uuid references workforce.auditor_grants(id),
 signed_by uuid not null,signed_at timestamptz not null default now(),keys text[]not null check(cardinality(keys)between 1 and 1000),seq bigint not null unique default nextval('workforce.law_seq'),check((role='OUTSIDE_ACCOUNTANT')=(grant_id is not null)));
create index law_year_signoffs_year on workforce.law_year_signoffs(year,seq desc);
-- A second person's answer to a value reported as changed or wrong after the year was signed. CONFIRMED takes the signatures away; DISMISSED keeps them.
create table workforce.law_challenge_decisions(
 review_id uuid primary key references workforce.law_reviews(id),decision text not null check(decision in('CONFIRMED','DISMISSED')),note text not null default''check(workforce.law_text(note,1000)),
 decided_by uuid not null,decided_at timestamptz not null default now(),check(decision<>'DISMISSED'or btrim(note)<>''));
-- What the automated watcher saw on an official page. excerpt is public text from that page.
create table workforce.law_findings(
 id uuid primary key default gen_random_uuid(),key text not null check(key~'^[A-Za-z][A-Za-z0-9_.:/-]{0,119}$'),year integer not null check(year between 2000 and 2100),
 kind text not null check(kind in('NEW_YEAR_PUBLISHED','TEXT_CHANGED','CANNOT_CHECK')),seen_on date not null,excerpt text not null check(length(excerpt)<=1000),
 excerpt_sha256 text not null check(excerpt_sha256~'^[0-9a-f]{64}$'),recorded_at timestamptz not null default now(),
 status text not null default'OPEN'check(status in('OPEN','REVIEWED','DISMISSED')),reason text not null default''check(workforce.law_text(reason,500)),closed_by uuid,closed_at timestamptz,
 unique(key,year,kind,excerpt_sha256),check((status='OPEN')=(closed_by is null)and(closed_by is null)=(closed_at is null)),check(status<>'DISMISSED'or btrim(reason)<>''));
create index law_findings_year on workforce.law_findings(year,status);
-- The clinic's own answers for a year. The newest row for a kind and year counts.
create table workforce.law_confirmations(
 id uuid primary key,year integer not null check(year between 2000 and 2100),kind text not null check(kind in('FEDERAL_DEPOSIT_SCHEDULE','FAMLI_EMPLOYEE_COUNT')),
 deposit_schedule text check(deposit_schedule in('MONTHLY','SEMIWEEKLY')),employee_count integer check(employee_count between 0 and 100000),
 confirmed_by uuid not null,confirmed_at timestamptz not null default now(),seq bigint not null unique default nextval('workforce.law_seq'),
 check((kind='FEDERAL_DEPOSIT_SCHEDULE')=(deposit_schedule is not null)),check((kind='FAMLI_EMPLOYEE_COUNT')=(employee_count is not null)));
create index law_confirmations_year on workforce.law_confirmations(year,kind,seq desc);
-- A finding can be closed once. Nothing else about it changes.
create function workforce.keep_law_finding()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if tg_op='UPDATE'and old.status='OPEN'and new.status<>'OPEN'and to_jsonb(new)-'status'-'reason'-'closed_by'-'closed_at'=to_jsonb(old)-'status'-'reason'-'closed_by'-'closed_at'then return new;end if;
 raise exception 'Payroll records are permanent; add a correcting record instead'using errcode='PT409';end$$;
do $$declare n text;begin foreach n in array array['law_reviews','law_year_signoffs','law_challenge_decisions','law_findings','law_confirmations']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.%I()',n||'_permanent',n,case when n='law_findings'then'keep_law_finding'else'keep_appended'end);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

-- The tables version last named for a year, in a review or a sign-off.
create function workforce.law_version(p_year integer)returns text language sql stable security definer set search_path=pg_catalog as $$
 select v.tables_version from(select r.tables_version,r.seq from workforce.law_reviews r where r.year=p_year union all select s.tables_version,s.seq from workforce.law_year_signoffs s where s.year=p_year)v order by v.seq desc limit 1$$;
-- Why two people cannot sign the same year together, or null. As far as the database can tell they must be two independent people: not one
-- account, not the same email address (what follows a plus sign is left out), and neither ever gave the other auditor access.
create function workforce.law_not_independent(p_one uuid,p_other uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select case when p_one=p_other then'Someone else must sign too'
  when exists(select 1 from workforce.auditor_grants g where(g.auditor_id=p_one and g.granted_by=p_other)or(g.auditor_id=p_other and g.granted_by=p_one))then'The person who gave an accountant access cannot sign the same year with them. Another manager or administrator must sign'
  when(select count(*)from(select regexp_replace(lower(btrim(u.email)),'\+[^@]*@','@')as mail from auth.users u where u.id in(p_one,p_other)and btrim(u.email)<>'')m group by m.mail having count(*)>1 limit 1)>1 then'These two accounts have the same email address. A different person must sign'end$$;
-- A second person agreed that a value was changed or wrong after this signature.
create function workforce.law_confirmed_against(s workforce.law_year_signoffs)returns text language sql stable security definer set search_path=pg_catalog as $$
 select r.result from workforce.law_reviews r join workforce.law_challenge_decisions d on d.review_id=r.id and d.decision='CONFIRMED'where r.year=s.year and r.seq>s.seq order by r.seq desc limit 1$$;
-- The newest tables that two independent people signed for a year, at least one of them on the clinic's staff, and when the pair was complete.
-- No row when the year is not signed.
create function workforce.law_pair(p_year integer)returns table(tables_version text,done bigint)language sql stable security definer set search_path=pg_catalog as $$
 select a.tables_version,greatest(a.seq,b.seq)from workforce.law_year_signoffs a join workforce.law_year_signoffs b on b.year=a.year and b.tables_version=a.tables_version and b.seq>a.seq
 where a.year=p_year and(a.role='CLINIC'or b.role='CLINIC')and workforce.law_confirmed_against(a)is null and workforce.law_confirmed_against(b)is null and workforce.law_not_independent(a.signed_by,b.signed_by)is null order by 2 desc limit 1$$;
-- Why a signature no longer counts: a value was updated or found wrong after it and a second person agreed, or two people have since signed
-- other tables. Null while it counts. One person's report on its own changes nothing here: see law_challenges.
create function workforce.law_void(s workforce.law_year_signoffs)returns text language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(workforce.law_confirmed_against(s)||'_LATER',(select'NEWER_TABLES'from workforce.law_pair(s.year)p where p.tables_version<>s.tables_version and p.done>s.seq))$$;
create function workforce.law_signed_version(p_year integer)returns text language sql stable security definer set search_path=pg_catalog as $$
 select p.tables_version from workforce.law_pair(p_year)p$$;
-- Values reported as changed or wrong after a year was signed, waiting for a second person. The year stays signed until one agrees. All years when null.
create function workforce.law_challenges(p_year integer)returns setof workforce.law_reviews language sql stable security definer set search_path=pg_catalog as $$
 select r.* from(select distinct s.year from workforce.law_year_signoffs s where p_year is null or s.year=p_year)y cross join lateral workforce.law_pair(y.year)p join workforce.law_reviews r on r.year=y.year and r.seq>p.done
 where r.result in('UPDATED','PROBLEM')and not exists(select 1 from workforce.law_challenge_decisions d where d.review_id=r.id)$$;
create function workforce.law_year(p_year integer)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('year',p_year,'signed_off',v is not null,'tables_version',v,'challenged',exists(select 1 from workforce.law_challenges(p_year)))from workforce.law_signed_version(p_year)v$$;
create function workforce.not_signed(p_year integer)returns text language sql immutable set search_path=pg_catalog as $$
 select p_year||' tax tables have not been reviewed. Open Payroll setup, Ready for '||p_year||'.'$$;
-- Why pay in these years cannot be worked out with the tables the server has, or null. p_tables: {"2026": tables version}. A server that does not
-- say which tables it used, or whose tables changed since two people signed, is refused.
create function workforce.tables_problem(p_years integer[],p_tables jsonb)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare y integer;signed text;begin
 foreach y in array coalesce(p_years,'{}')loop
  signed:=workforce.law_signed_version(y);
  if signed is null then return workforce.not_signed(y);end if;
  if p_tables->>y::text is distinct from signed then return'The '||y||' tax tables changed since they were signed. Review and sign them again in Payroll setup, Ready for '||y||'.';end if;
 end loop;return null;end$$;

-- Whether any value's newest review for the year says something is wrong.
create function workforce.law_problem(p_year integer)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from(select distinct on(r.key)r.result from workforce.law_reviews r where r.year=p_year order by r.key,r.seq desc)x where x.result='PROBLEM')$$;
create function workforce.law_signature(s workforce.law_year_signoffs)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('id',s.id,'year',s.year,'signed_by',coalesce((select p.full_name from public.profiles p where p.id=s.signed_by),(select u.email from auth.users u where u.id=s.signed_by),s.signed_by::text),
  'signed_on',(s.signed_at at time zone'America/Denver')::date,'role',s.role,'tables_version',s.tables_version)$$;

-- Pay managers and administrators record reviews and sign.
create function workforce.is_law_person(p_actor uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(public.is_active_staff(p_actor)and(workforce.can_manage(p_actor,true)or public.has_role(p_actor,'ADMIN')),false)$$;
-- Whether this person may answer a report someone else made about a signed year.
create function workforce.may_decide_challenge(p_actor uuid,p_reviewer uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select workforce.is_law_person(p_actor)and p_actor<>p_reviewer$$;
create function workforce.require_law_role()returns uuid language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 if not workforce.is_law_person(a)then raise exception 'Assigned manager access required'using errcode='42501';end if;return a;end$$;
create function workforce.check_law_year(p_year integer)returns void language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_year is null or p_year not between 2000 and 2100 then raise exception 'Choose a year'using errcode='23514';end if;end$$;
create function workforce.law_int(p_value jsonb)returns integer language sql immutable set search_path=pg_catalog as $$
 select case when workforce.is_cents(p_value)and(p_value#>>'{}')::bigint<=100000 then(p_value#>>'{}')::integer end$$;

-- Everything the readiness logic needs for one year. reviews, signoffs, findings and clinic are the fields of ReadinessInput in
-- lawwatch/readiness.ts with the keys in snake case; some rows carry a few keys more. Reviews and findings of earlier years come too.
-- p_deposit_rules: that year's depositRulesFor(year).federal from schedule/rules.ts, of which lookbackStart, lookbackEnd and nextDayTriggerCents
-- are read. Those are law, so they are never kept here. Without it, lookback_tax_cents and next_day_rule_tripped are null: not worked out.
-- Two known simplifications, both on the careful side:
--   next_day_rule_tripped adds up tax over a calendar month. A semiweekly depositor's deposit periods are shorter, so it can say yes too soon.
--   A federal exemption entered without a W-4 has no signing date, so exempt_w4s gives the day it took effect as signed_on.
create function workforce.law_facts(p_year integer,p_deposit_rules jsonb,p_viewer uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare latest text:=workforce.law_version(p_year);setup workforce.employer_tax_versions;today date:=(now()at time zone'America/Denver')::date;since date;upto date;big bigint;on_file date;begin
 perform workforce.check_law_year(p_year);
 if p_deposit_rules is not null then
  if jsonb_typeof(p_deposit_rules)<>'object'or length(p_deposit_rules::text)>5000 or not workforce.is_day(p_deposit_rules->>'lookbackStart')or not workforce.is_day(p_deposit_rules->>'lookbackEnd')
   or not workforce.is_cents(p_deposit_rules->'nextDayTriggerCents',1)then raise exception 'Send that year''s federal deposit rules'using errcode='23514';end if;
  since:=workforce.day(p_deposit_rules->>'lookbackStart');upto:=workforce.day(p_deposit_rules->>'lookbackEnd');big:=(p_deposit_rules->>'nextDayTriggerCents')::bigint;
 end if;
 -- The year's own settings, and the W-4 on file today or on the nearest day of that year.
 setup:=workforce.employer_version_on(make_date(p_year,12,31));on_file:=least(greatest(today,make_date(p_year,1,1)),make_date(p_year,12,31));
 return workforce.law_year(p_year)||jsonb_build_object('latest_tables_version',latest,
  -- The Denver day the watcher last reported, even if it found nothing. Null if it never has.
  'watcher_last_delivered_on',(select(x.created_at at time zone'America/Denver')::date from workforce.audit x where x.action='inhouse:law_findings'order by x.chain_seq desc limit 1),
  'can_sign',latest is not null and not workforce.law_problem(p_year)and not exists(select 1 from workforce.law_year_signoffs s where s.year=p_year and s.signed_by=p_viewer and s.tables_version=latest and workforce.law_void(s)is null),
  -- Reported as changed or wrong after the year was signed. Payroll goes on until a second person agrees.
  'challenges',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'key',c.key,'result',c.result,'note',c.note,'reviewed_by',coalesce(p.full_name,c.reviewed_by::text),'reviewed_on',(c.reviewed_at at time zone'America/Denver')::date,
     'can_decide',workforce.may_decide_challenge(p_viewer,c.reviewed_by))order by c.seq),'[]')from workforce.law_challenges(p_year)c left join public.profiles p on p.id=c.reviewed_by),
  -- Oldest first: the logic takes the later of two made on one day.
  'reviews',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'key',r.key,'year',r.year,'result',r.result,'note',r.note,'tables_version',r.tables_version,'reviewed_by',coalesce(p.full_name,r.reviewed_by::text),
     'reviewed_on',(r.reviewed_at at time zone'America/Denver')::date)order by r.seq),'[]')from workforce.law_reviews r left join public.profiles p on p.id=r.reviewed_by where r.year<=p_year),
  -- Only signatures that still count. The others, with the reason, are in voided_signoffs.
  'signoffs',(select coalesce(jsonb_agg(workforce.law_signature(s)order by s.seq),'[]')from workforce.law_year_signoffs s where s.year=p_year and workforce.law_void(s)is null),
  'voided_signoffs',(select coalesce(jsonb_agg(workforce.law_signature(s)||jsonb_build_object('void_reason',workforce.law_void(s))order by s.seq),'[]')from workforce.law_year_signoffs s where s.year=p_year and workforce.law_void(s)is not null),
  -- Only findings nobody closed. The logic also treats one as handled once its value was reviewed on or after the day it was seen.
  'findings',(select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'key',f.key,'year',f.year,'kind',f.kind,'seen_on',f.seen_on,'excerpt',f.excerpt)order by f.seen_on,f.key,f.id),'[]')from workforce.law_findings f where f.year<=p_year and f.status='OPEN'),
  'closed_findings',(select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'key',f.key,'year',f.year,'kind',f.kind,'seen_on',f.seen_on,'excerpt',f.excerpt,'status',f.status,'reason',f.reason,'closed_by',p.full_name,'closed_at',f.closed_at)order by f.closed_at desc,f.id),'[]')
   from workforce.law_findings f left join public.profiles p on p.id=f.closed_by where f.year=p_year and f.status<>'OPEN'),
  'clinic',jsonb_build_object(
   -- Per part, the newest rate on file that reaches into the year. Null unless all three are there.
   'co_sui_rates',(select case when count(r.id)=3 then jsonb_object_agg(lower(c.name),jsonb_build_object('rate_per_million',r.rate_per_million,'effective_from',r.effective_from,'effective_to',r.effective_to))end
    from unnest(array['BASE','SUPPORT','SOLVENCY'])c(name)left join lateral(select x.* from workforce.co_sui_rates x where x.component=c.name and x.effective_from<=make_date(p_year,12,31)and x.effective_to>=make_date(p_year,1,1)
     order by x.effective_from desc,x.seq desc limit 1)r on true),
   -- Active staff who claim exempt from federal tax, on the W-4 or as an exemption entered without one. The second has no signing date, so the day it took effect stands in.
   'exempt_w4s',(select coalesce(jsonb_agg(jsonb_build_object('staff_id',p.id,'name',p.full_name,'signed_on',f.signed_on)order by p.full_name,p.id),'[]')from public.profiles p cross join lateral(
      select case when w.content->'exempt'='true'::jsonb then w.signed_on else e.effective_on end as signed_on from workforce.tax_form_row(p.id,'W4',on_file)w cross join workforce.tax_form_row(p.id,'EXEMPT_FROM',on_file)e
      where w.content->'exempt'='true'::jsonb or coalesce(e.content?'FIT',false))f where p.is_active),
   'federal_deposit_schedule',setup.federal_deposit_schedule,
   'lookback_tax_cents',(select sum(l.cents)::bigint from workforce.liabilities l where l.agency='IRS_941'and l.payday between since and upto and not workforce.superseded(l.run_id)),
   -- Tax built up over one calendar month, this year or the year before.
   'next_day_rule_tripped',case when big is not null then exists(select 1 from workforce.liabilities l where l.agency='IRS_941'and l.payday_year in(p_year-1,p_year)and not workforce.superseded(l.run_id)
     group by date_trunc('month',l.payday::timestamp)having sum(l.cents)>=big)end,
   'famli_headcount',(select jsonb_build_object('year',c.year,'employees',c.employee_count,'recorded_on',(c.confirmed_at at time zone'America/Denver')::date,'recorded_by',p.full_name)from workforce.law_confirmations c left join public.profiles p on p.id=c.confirmed_by
     where c.year=p_year and c.kind='FAMLI_EMPLOYEE_COUNT'order by c.seq desc limit 1),
   'famli_employer_share_paid',coalesce(setup.famli_employer_share_paid,false)),
  'deposit_schedule_confirmed',(select jsonb_build_object('confirmed',c.deposit_schedule is not distinct from setup.federal_deposit_schedule,'schedule',c.deposit_schedule,'confirmed_by',p.full_name,'confirmed_at',c.confirmed_at)
    from workforce.law_confirmations c left join public.profiles p on p.id=c.confirmed_by where c.year=p_year and c.kind='FEDERAL_DEPOSIT_SCHEDULE'order by c.seq desc limit 1),
  'years_with_approved_paystubs',(select coalesce(jsonb_agg(y order by y),'[]')from(select distinct s.payday_year from workforce.paystubs s where workforce.is_approved(s.run_id))z(y)));end$$;
create function public.payroll_law_read(p_year integer,p_deposit_rules jsonb default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_law_role();begin perform workforce.require_two_step();return workforce.law_facts(p_year,p_deposit_rules,a);end$$;

-- p_data: key, year, result, tables_version, and optionally note (where it was checked).
create function public.payroll_law_review_save(p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_law_role();h text:=md5(p_data::text);y integer:=workforce.law_int(p_data->'year');begin
 perform workforce.require_two_step();
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000 or exists(select 1 from jsonb_object_keys(p_data)k where k not in('key','year','result','tables_version','note'))
  or coalesce(jsonb_typeof(p_data->'note'),'string')<>'string'or coalesce(p_data->>'key','')!~'^[A-Za-z][A-Za-z0-9_.:/-]{0,119}$'or coalesce(p_data->>'result','')not in('UNCHANGED','UPDATED','PROBLEM')
  or coalesce(p_data->>'tables_version','')!~'^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,99}$'then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.check_law_year(y);
 if not workforce.law_text(coalesce(p_data->>'note',''),1000)then raise exception 'Keep the note short, with no account or Social Security numbers'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('law_review',p_id,a,h)then return jsonb_build_object('id',p_id,'action','law_review');end if;
 insert into workforce.law_reviews(id,key,year,result,note,tables_version,reviewed_by)values(p_id,p_data->>'key',y,p_data->>'result',coalesce(btrim(p_data->>'note'),''),p_data->>'tables_version',a);
 perform workforce.note_saved('law_review',p_id,a,h,p_id,jsonb_build_object('key',p_data->'key','year',y,'result',p_data->'result','tables_version',p_data->'tables_version'));
 return jsonb_build_object('id',p_id,'action','law_review');end$$;

-- The second person's answer to a report about a signed year. p_id: the review's id. DISMISSED needs a note.
create function public.payroll_law_challenge_decide(p_id uuid,p_decision text,p_note text default'')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_law_role();r workforce.law_reviews;d workforce.law_challenge_decisions;why text:=coalesce(btrim(p_note),'');begin
 perform workforce.require_two_step();
 if p_id is null or p_decision is null or p_decision not in('CONFIRMED','DISMISSED')then raise exception 'Invalid request'using errcode='23514';end if;
 if p_decision='DISMISSED'and why=''then raise exception 'Say why the tables are right'using errcode='23514';end if;
 if not workforce.law_text(why,1000)then raise exception 'Keep the note short, with no account or Social Security numbers'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into r from workforce.law_reviews where id=p_id;
 if r.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if not workforce.may_decide_challenge(a,r.reviewed_by)then raise exception 'Someone other than the person who reported this must check it'using errcode='42501';end if;
 select * into d from workforce.law_challenge_decisions where review_id=p_id;
 if found then
  if d.decision<>p_decision or d.decided_by<>a or d.note<>why then raise exception 'This was already decided; refresh'using errcode='PT409';end if;
 else
  if not exists(select 1 from workforce.law_challenges(r.year)c where c.id=p_id)then raise exception 'This report is no longer waiting; refresh'using errcode='PT409';end if;
  insert into workforce.law_challenge_decisions(review_id,decision,note,decided_by)values(p_id,p_decision,why,a);
  insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:law_challenge',p_id,jsonb_build_object('key',r.key,'year',r.year,'decision',p_decision));
 end if;
 return jsonb_build_object('id',p_id,'decision',p_decision)||workforce.law_year(r.year);end$$;

-- p_actor and p_aal come from the server, which checked the sign-in. This is workforce.auditor() for a caller without a token of their own.
create function workforce.law_auditor(p_actor uuid,p_aal text)returns uuid language plpgsql stable security definer set search_path=pg_catalog as $$
declare g uuid;begin
 if public.is_active_staff(p_actor)then raise exception 'Auditor access is separate from staff access'using errcode='42501';end if;
 select x.id into g from workforce.auditor_grants x where x.auditor_id=p_actor and x.revoked_at is null and now()<x.expires_at order by x.expires_at desc limit 1;
 if g is null then raise exception 'Auditor access required'using errcode='42501';end if;
 perform workforce.require_two_step(p_aal);return g;end$$;
-- Who may sign: a pay manager or administrator (null), or an outside accountant with a current auditor grant (its id). Anyone else is refused.
create function workforce.law_signer(p_actor uuid,p_aal text)returns uuid language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if not coalesce(public.is_active_staff(p_actor),false)then return workforce.law_auditor(p_actor,p_aal);end if;
 if not workforce.is_law_person(p_actor)then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.require_two_step(p_aal);return null;end$$;
-- Service role only: one signature on a year. p_keys: every value in the server's register that this year needs. Each one's newest review for the
-- year must say UNCHANGED for exactly these tables. A year needs two independent people, at least one of them on staff. It is the only thing an auditor can write.
create function public.payroll_law_signoff(p_id uuid,p_actor uuid,p_year integer,p_tables_version text,p_aal text,p_keys text[]default null)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare g uuid:=workforce.law_signer(p_actor,p_aal);h text:=md5(concat_ws('|',p_year,p_tables_version,(select string_agg(k,','order by k)from(select distinct unnest(p_keys)k)x)));todo integer;first_todo text;clash text;begin
 if p_id is null or p_tables_version is null then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.check_law_year(p_year);
 if coalesce(cardinality(p_keys),0)not between 1 and 1000 or exists(select 1 from unnest(p_keys)k where k is null or k!~'^[A-Za-z][A-Za-z0-9_.:/-]{0,119}$')then raise exception 'Send the list of values this year needs'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if not workforce.was_saved('law_signoff',p_id,p_actor,h)then
  -- Checked again under the lock: access may have ended while waiting.
  g:=workforce.law_signer(p_actor,p_aal);
  if workforce.law_problem(p_year)then raise exception 'A problem is recorded for %. Fix it and review that value again before signing',p_year using errcode='PT409';end if;
  if exists(select 1 from workforce.law_year_signoffs s where s.year=p_year and s.signed_by=p_actor and s.tables_version=p_tables_version and workforce.law_void(s)is null)then raise exception 'You already signed for %. Someone else must sign too',p_year using errcode='PT409';end if;
  select count(*),min(k)into todo,first_todo from(select distinct unnest(p_keys)k)x where not exists(select 1 from(select r.* from workforce.law_reviews r where r.year=p_year and r.key=x.k order by r.seq desc limit 1)n
   where n.result='UNCHANGED'and n.tables_version=p_tables_version);
  if todo>0 then raise exception '% value(s) must still be checked against these % tax tables before signing, starting with %',todo,p_year,first_todo using errcode='PT409',hint='REVIEWS_MISSING';end if;
  -- Refused only when every other signature on these tables is from someone this person cannot sign with.
  select min(workforce.law_not_independent(p_actor,s.signed_by))into clash from workforce.law_year_signoffs s where s.year=p_year and s.tables_version=p_tables_version and workforce.law_void(s)is null
   having count(*)=count(workforce.law_not_independent(p_actor,s.signed_by));
  if clash is not null then raise exception '%',clash using errcode='PT409',hint='NOT_INDEPENDENT';end if;
  insert into workforce.law_year_signoffs(id,year,tables_version,keys,role,grant_id,signed_by)values(p_id,p_year,p_tables_version,(select array_agg(distinct k order by k)from unnest(p_keys)k),case when g is null then'CLINIC'else'OUTSIDE_ACCOUNTANT'end,g,p_actor);
  perform workforce.note_saved('law_signoff',p_id,p_actor,h,p_id,jsonb_build_object('year',p_year,'tables_version',p_tables_version,'keys',cardinality(p_keys),'role',case when g is null then'CLINIC'else'OUTSIDE_ACCOUNTANT'end,'grant_id',g));
 end if;
 return jsonb_build_object('id',p_id,'action','law_signoff')||workforce.law_year(p_year);end$$;
-- Service role only: what payroll_law_read returns, for an outside accountant with a current grant. Each read is in the auditor access log.
create function public.payroll_law_audit_read(p_actor uuid,p_year integer,p_deposit_rules jsonb,p_aal text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare g uuid;no jsonb;begin
 no:=workforce.refuse_auditor(p_actor,workforce.used_two_step(p_aal),'law_readiness',jsonb_build_object('year',p_year));
 if no is not null then return no;end if;
 g:=workforce.law_auditor(p_actor,p_aal);
 if length(p_deposit_rules::text)>2000 then raise exception 'Invalid request'using errcode='23514';end if;
 insert into workforce.auditor_access_log(auditor_id,grant_id,resource,params)values(p_actor,g,'law_readiness',jsonb_strip_nulls(jsonb_build_object('year',p_year,'deposit_rules',p_deposit_rules)));
 return workforce.law_facts(p_year,p_deposit_rules,p_actor);end$$;

-- Service role only: the watcher. p_findings: LawFinding[] as scripts/tax-watch/to-findings.mjs writes it: {key, year, kind, seenOn, excerpt}. Something already
-- recorded, open or closed, is not added again and keeps the day it was first seen.
create function public.payroll_law_findings_write(p_findings jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare n integer;today date:=(now()at time zone'America/Denver')::date;begin
 if p_findings is null or jsonb_typeof(p_findings)<>'array'or jsonb_array_length(p_findings)>500 then raise exception 'Invalid request'using errcode='23514';end if;
 if exists(select 1 from jsonb_array_elements(p_findings)f where jsonb_typeof(f)<>'object'or workforce.key_count(f)<>5 or coalesce(f->>'key','')!~'^[A-Za-z][A-Za-z0-9_.:/-]{0,119}$'
  or coalesce(workforce.law_int(f->'year'),0)not between 2000 and 2100 or coalesce(f->>'kind','')not in('NEW_YEAR_PUBLISHED','TEXT_CHANGED','CANNOT_CHECK')or not workforce.is_day(f->>'seenOn')
  or jsonb_typeof(f->'excerpt')is distinct from'string'or length(f->>'excerpt')>1000)then raise exception 'A finding is not in the agreed form'using errcode='23514';end if;
 if exists(select 1 from jsonb_array_elements(p_findings)f where workforce.day(f->>'seenOn')>today+1)then raise exception 'A finding is dated in the future'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 insert into workforce.law_findings(key,year,kind,seen_on,excerpt,excerpt_sha256)
  select f->>'key',workforce.law_int(f->'year'),f->>'kind',workforce.day(f->>'seenOn'),f->>'excerpt',encode(sha256(convert_to(f->>'excerpt','UTF8')),'hex')from jsonb_array_elements(p_findings)f order by 4
  on conflict(key,year,kind,excerpt_sha256)do nothing;
 get diagnostics n=row_count;
 -- Written even when nothing was found: it is how the page knows the watcher still reports.
 insert into workforce.audit(action,details)values('inhouse:law_findings',jsonb_build_object('received',jsonb_array_length(p_findings),'written',n));
 return jsonb_build_object('received',jsonb_array_length(p_findings),'written',n);end$$;
create function public.payroll_law_finding_close(p_id uuid,p_status text,p_reason text default'')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_manager(true);f workforce.law_findings;why text:=coalesce(btrim(p_reason),'');begin
 perform workforce.require_two_step();
 if p_id is null or p_status is null or p_status not in('REVIEWED','DISMISSED')then raise exception 'Invalid request'using errcode='23514';end if;
 if p_status='DISMISSED'and why=''then raise exception 'Say why this can be dismissed'using errcode='23514';end if;
 if not workforce.law_text(why,500)then raise exception 'Keep the reason short, with no account or Social Security numbers'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into f from workforce.law_findings where id=p_id;
 if f.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if f.status<>'OPEN'then
  if f.status<>p_status or f.reason<>why or f.closed_by<>a then raise exception 'This was already closed; refresh'using errcode='PT409';end if;
 else
  update workforce.law_findings set status=p_status,reason=why,closed_by=a,closed_at=now()where id=p_id;
  insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:law_finding_close',p_id,jsonb_build_object('key',f.key,'year',f.year,'status',p_status));
 end if;
 return jsonb_build_object('id',p_id,'status',p_status);end$$;

-- p_data: year, kind, and schedule (FEDERAL_DEPOSIT_SCHEDULE, the one in the employer setup) or count (FAMLI_EMPLOYEE_COUNT).
create function public.payroll_law_confirm_save(p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_manager(true);h text:=md5(p_data::text);y integer:=workforce.law_int(p_data->'year');n integer:=workforce.law_int(p_data->'count');kind_ text:=p_data->>'kind';setup text;begin
 perform workforce.require_two_step();
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>1000 or kind_ is null or kind_ not in('FEDERAL_DEPOSIT_SCHEDULE','FAMLI_EMPLOYEE_COUNT')
  or exists(select 1 from jsonb_object_keys(p_data)k where k not in('year','kind',case kind_ when'FAMLI_EMPLOYEE_COUNT'then'count'else'schedule'end))then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.check_law_year(y);
 if kind_='FAMLI_EMPLOYEE_COUNT'and n is null then raise exception 'Enter how many employees the clinic had'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('law_confirm',p_id,a,h)then return jsonb_build_object('id',p_id,'action','law_confirm');end if;
 if kind_='FEDERAL_DEPOSIT_SCHEDULE'then
  setup:=(workforce.employer_version_on(make_date(y,12,31))).federal_deposit_schedule;
  if setup is null then raise exception 'Enter the federal deposit schedule in Payroll setup first'using errcode='23514';end if;
  if setup is distinct from p_data->>'schedule'then raise exception 'Payroll setup has a different federal deposit schedule for %. Change it there first',y using errcode='PT409';end if;
 end if;
 insert into workforce.law_confirmations(id,year,kind,deposit_schedule,employee_count,confirmed_by)values(p_id,y,kind_,setup,case when kind_='FAMLI_EMPLOYEE_COUNT'then n end,a);
 perform workforce.note_saved('law_confirm',p_id,a,h,p_id,p_data);
 return jsonb_build_object('id',p_id,'action','law_confirm');end$$;

-- The gate. Every way to freeze or approve a payroll ends in one of these two inserts, so the check cannot be passed by.
-- A skipped payroll figures no tax, so it is let through. A run without a payday cannot be approved anyway, and has no tax year to check.
create function workforce.check_law_signed()returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare y integer;c jsonb;begin
 if tg_table_name='payroll_runs'then
  if new.kind='SKIP'then return new;end if;c:=new.content;
 else select q.content into c from workforce.payroll_runs q where q.id=new.run_id and q.kind<>'SKIP';end if;
 -- A correction, or pay made outside, can carry paychecks from another year than its own payday.
 for y in select distinct extract(year from workforce.day(d))::integer from(select c->>'payday'as d union all select x->'stub'->>'payday'from jsonb_array_elements(coalesce(c->'request'->'records','[]'))x)z where workforce.day(d)is not null order by 1 loop
  if workforce.law_signed_version(y)is null then raise exception '%',workforce.not_signed(y)using errcode='PT409',hint='TAX_YEAR_NOT_SIGNED';end if;end loop;
 return new;end$$;
create trigger payroll_runs_law_signed before insert on workforce.payroll_runs for each row execute function workforce.check_law_signed();
create trigger payroll_approvals_law_signed before insert on workforce.payroll_approvals for each row execute function workforce.check_law_signed();

-- Two functions gain one line each. The migration stops if either is not the version it expects.
do $$declare body text;was text;p record;begin
 for p in select * from(values
  -- law_year: {year, signed_off, tables_version, challenged}, so the server can refuse when its own tables are not the ones that were signed.
  ('public.payroll_calc_inputs(uuid,uuid,text)','''approved'',workforce.is_approved(run.id),''written'',','''law_year'',workforce.law_year(extract(year from due)::integer),''approved'',workforce.is_approved(run.id),''written'','),
  -- law_readiness needs params.year; params.deposit_rules is optional.
  ('public.auditor_read(text,jsonb)','''accounting_postings'',''audit'',''audit_verify'',''employer_accounts'')then raise','''accounting_postings'',''law_readiness'',''audit'',''audit_verify'',''employer_accounts'')then raise'),
  ('public.auditor_read(text,jsonb)',' when''accounting_postings''then result:=workforce.posting_rows(null,null,y);',' when''accounting_postings''then result:=workforce.posting_rows(null,null,y);
 when''law_readiness''then result:=workforce.law_facts(y,nullif(p_params->''deposit_rules'',''null''),a);'))v(fn,old,new)loop
  body:=pg_get_functiondef(p.fn::regprocedure);
  if(length(body)-length(replace(body,p.old,'')))<>length(p.old)then raise exception '% is not the version this migration expects',p.fn;end if;
  execute replace(body,p.old,p.new);
 end loop;end$$;

revoke all on function workforce.law_text(text,integer),workforce.keep_law_finding(),workforce.law_version(integer),workforce.law_not_independent(uuid,uuid),workforce.law_confirmed_against(workforce.law_year_signoffs),workforce.law_pair(integer),workforce.law_challenges(integer),workforce.not_signed(integer),workforce.tables_problem(integer[],jsonb),workforce.may_decide_challenge(uuid,uuid),
 workforce.law_void(workforce.law_year_signoffs),workforce.law_signed_version(integer),workforce.law_year(integer),
 workforce.is_law_person(uuid),workforce.law_auditor(uuid,text),workforce.law_signer(uuid,text),workforce.require_law_role(),workforce.check_law_year(integer),workforce.law_int(jsonb),workforce.law_facts(integer,jsonb,uuid),workforce.law_problem(integer),workforce.law_signature(workforce.law_year_signoffs),workforce.check_law_signed()from public,anon,authenticated,service_role;
revoke all on function public.payroll_law_read(integer,jsonb),public.payroll_law_review_save(uuid,jsonb),public.payroll_law_challenge_decide(uuid,text,text),public.payroll_law_signoff(uuid,uuid,integer,text,text,text[]),public.payroll_law_audit_read(uuid,integer,jsonb,text),public.payroll_law_findings_write(jsonb),
 public.payroll_law_finding_close(uuid,text,text),public.payroll_law_confirm_save(uuid,jsonb)from public,anon,authenticated,service_role;
grant execute on function public.payroll_law_read(integer,jsonb),public.payroll_law_review_save(uuid,jsonb),public.payroll_law_challenge_decide(uuid,text,text),public.payroll_law_finding_close(uuid,text,text),
 public.payroll_law_confirm_save(uuid,jsonb)to authenticated;
grant execute on function public.payroll_law_findings_write(jsonb),public.payroll_law_signoff(uuid,uuid,integer,text,text,text[]),public.payroll_law_audit_read(uuid,integer,jsonb,text)to service_role;
commit;
