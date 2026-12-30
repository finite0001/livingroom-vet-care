-- Paid sick leave earned by hours worked, dated leave statements, and separation/rehire handling.
--
-- Legal sources, read December 23, 2026. Settings below may be more generous than these, never less.
-- * C.R.S. 8-13.3-403(2)(a): 1 hour per 30 worked; no entitlement to earn or use over 48 hours a year.
-- * C.R.S. 8-13.3-403(2)(c), 7 CCR 1103-7 Rule 3.5.1(A): overtime hours count equally. Overtime-exempt staff
--   accrue on 40 hours a week, or on their normal workweek when it is shorter, not on clocked hours.
-- * C.R.S. 8-13.3-403(3)(b), Rule 3.5.1(E)(1): up to 48 unused hours carry forward. An employer need not carry
--   more, so the excess lapses here at year end. A separate limit on yearly use is permitted, not required;
--   it is not enforced here.
-- * Rule 3.5.1(E)(2): the benefit year is the calendar year unless a written policy says otherwise.
-- * C.R.S. 8-13.3-403(3)(a): leave is usable as it accrues, so posting is hourly rather than per pay period.
-- * Rule 3.5.3(A): hours may be verified, and accrued leave corrected, within a month after the work, with
--   written notice to the employee. Later reductions still post, and are flagged for a manager to review.
-- * C.R.S. 8-13.3-403(5)(b): rehire within six months reinstates unused leave that was not paid out.
-- * CDLE INFO #6B (February 27, 2026), Example 4 reads the yearly cap as including carried-over hours. INFOs are
--   not binding; the statute and Rule 3.5.1(A) cap hours accrued "during the benefit year". This follows the rule.
-- Statute: https://olls.info/crs/crs2025-title-08.htm
-- Rules: https://cdle.colorado.gov/sites/cdle/files/adopted_wage_protection_rules_7_ccr_1103-7_12.8.25.pdf
-- INFO #6B: https://cdle.colorado.gov/sites/cdle/files/info_%236b_rights_and_obligations_under_hfwa_2.27.2026.pdf
begin;

-- The first rule starts on the first of a month; every later rule starts January 1, so a year has one rule.
create table workforce.sick_rules (
 effective_from date primary key check(extract(day from effective_from)=1),
 worked_per_hour numeric not null check(worked_per_hour>0 and worked_per_hour<=30),
 yearly_cap numeric not null check(yearly_cap between 48 and 1000),
 carryover_hours numeric not null check(carryover_hours between 48 and 1000),
 version integer not null, created_by uuid not null, created_at timestamptz not null default now()
);
-- Normal workweek of overtime-exempt staff. No row means the statutory assumption of 40 hours.
create table workforce.sick_normal_hours (
 staff_id uuid not null references public.profiles(id), effective_on date not null,
 weekly_hours numeric not null check(weekly_hours>0 and weekly_hours<=40), created_by uuid not null,
 primary key(staff_id,effective_on)
);
-- Hours already counted, by day. Comparing these with live time finds corrections without rewriting the ledger.
create table workforce.sick_days (
 staff_id uuid not null references public.profiles(id), work_day date not null,
 hours numeric not null check(hours>=0), primary key(staff_id,work_day)
);
create table workforce.sick_postings (
 ledger_id uuid primary key references workforce.leave_ledger(id), staff_id uuid not null references public.profiles(id),
 benefit_year integer not null, kind text not null check(kind in('EARNED','LAPSED')),
 first_day date not null, last_day date not null, hours_change numeric not null default 0,
 late_reduction boolean not null default false, check(last_day>=first_day)
);
create index sick_postings_staff_year on workforce.sick_postings(staff_id,benefit_year);
create table workforce.sick_separations (
 id uuid primary key, staff_id uuid not null references public.profiles(id), separated_on date not null,
 unused_hours numeric not null default 0 check(unused_hours>=0), paid_hours numeric not null default 0 check(paid_hours>=0),
 rehired_on date, restored_hours numeric check(restored_hours>=0), created_by uuid not null, created_at timestamptz not null default now(),
 check(rehired_on>separated_on)
);
create unique index sick_separations_open on workforce.sick_separations(staff_id) where rehired_on is null;
create table workforce.sick_state (
 singleton boolean primary key default true check(singleton), last_through date, last_run_at timestamptz
);
insert into workforce.sick_state(singleton)values(true);
do $$declare n text;begin foreach n in array array['sick_rules','sick_normal_hours','sick_days','sick_postings','sick_separations','sick_state']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
end loop;end$$;

-- One accrual method per account. Saving an hours rule writes a zero-hour monthly SICK policy from the same date,
-- which run_jobs reads as "nothing to post". These guards stop anything from turning monthly SICK accrual back on.
create function workforce.guard_sick_policy()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if new.kind='SICK'and new.monthly_hours>0 and exists(select 1 from workforce.sick_rules)then
  raise exception 'Sick leave is earned by hours worked; monthly sick hours must stay at 0';
 end if;return new;
end$$;
create trigger sick_policy_guard before insert or update on workforce.leave_policies for each row execute function workforce.guard_sick_policy();
create trigger sick_policy_history_guard before insert or update on workforce.leave_policy_history for each row execute function workforce.guard_sick_policy();
create function workforce.guard_sick_ledger()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if substring(new.source_key from 46 for 10)::date>=(select min(effective_from)from workforce.sick_rules)then
  raise exception 'Monthly sick accrual cannot post while sick leave is earned by hours worked';
 end if;return new;
end$$;
create trigger sick_ledger_guard before insert on workforce.leave_ledger for each row
 when(new.kind='SICK'and new.source_key like 'accrual:%')execute function workforce.guard_sick_ledger();

-- Applies to PTO and sick leave. Cancelling or denying your own request is unaffected.
create function workforce.guard_own_leave_approval()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if new.status='APPROVED'and new.decided_by=new.staff_id then
  raise exception 'Another manager must approve your own leave'using errcode='42501';
 end if;return new;
end$$;
create trigger leave_own_approval_guard before insert or update on workforce.leave_requests for each row execute function workforce.guard_own_leave_approval();

-- Every ledger entry with the date it belongs to. The ledger stores only when an entry was posted.
create function workforce.leave_entries(p_staff uuid,p_kind text)returns table(id uuid,happened_on date,category text,hours numeric,note text,posted_at timestamptz)
language sql stable security definer set search_path=pg_catalog as $$
 select l.id,
  case when sp.kind='LAPSED'then make_date(sp.benefit_year,12,31)
   when sp.kind='EARNED'then sp.last_day
   when l.source_key like 'accrual:%'then(substring(l.source_key from 46 for 10)::date+interval'1 month'-interval'1 day')::date
   when l.source_key like 'opening:%'then a.enrolled_on
   when r.id is not null then r.starts_on
   when l.source_key like 'sick-separation:%'then s.separated_on
   when l.source_key like 'sick-rehire:%'then s.rehired_on
   else(l.created_at at time zone'America/Denver')::date end,
  case when sp.kind is not null then sp.kind
   when l.source_key like 'accrual:%'then'EARNED'
   when l.source_key like 'opening:%'then'OPENING'
   when r.id is not null then'USED'
   when l.source_key like 'sick-separation:%'then'SEPARATION'
   when l.source_key like 'sick-rehire:%'then'REHIRE'
   else'ADJUSTED'end,
  l.hours,l.note,l.created_at
 from workforce.leave_ledger l
 left join workforce.sick_postings sp on sp.ledger_id=l.id
 left join workforce.leave_accounts a on a.staff_id=l.staff_id and a.kind=l.kind
 left join workforce.leave_requests r on l.source_key in('leave:'||r.id,'cancel:'||r.id)and r.staff_id=l.staff_id
 left join workforce.sick_separations s on l.source_key in('sick-separation:'||s.id,'sick-rehire:'||s.id)
 where l.staff_id=p_staff and l.kind=p_kind
$$;

-- Brings one person's sick ledger in line with live time. Callers hold the profile and workforce locks.
-- Posts only the difference from what was already posted, so reruns add nothing and corrections post signed changes.
create function workforce.post_sick_leave(p_staff uuid,p_through date)returns integer language plpgsql security definer set search_path=pg_catalog as $$
declare enrolled date;starts date;first_year integer;lower_day date;y integer;rule workforce.sick_rules;days date[];amounts numeric[];
 c record;worked numeric;monthly numeric;target numeric;posted numeric;closing numeric;entry uuid;seq integer;n integer:=0;
begin
 select enrolled_on into enrolled from workforce.leave_accounts where staff_id=p_staff and kind='SICK';
 select greatest(enrolled,min(effective_from))into starts from workforce.sick_rules;
 if enrolled is null or not exists(select 1 from workforce.sick_rules)or starts>p_through then return 0;end if;
 -- Recheck this year and last. Reach further back only for someone not counted yet or after a long pause.
 first_year:=extract(year from starts);
 if exists(select 1 from workforce.sick_days where staff_id=p_staff)then
  first_year:=greatest(first_year,extract(year from least(p_through,coalesce((select last_through from workforce.sick_state),starts)))::integer-1);
 end if;
 lower_day:=greatest(starts,make_date(first_year,1,1));
 select array_agg(f.d order by f.d),array_agg(f.hours order by f.d)into days,amounts from(
  select g.d,case g.kind when'OWNER'then 0
   when'SALARIED_EXEMPT'then case when exists(select 1 from workforce.sick_separations s where s.staff_id=p_staff and g.d>s.separated_on and(s.rehired_on is null or g.d<s.rehired_on))then 0
    else coalesce((select h.weekly_hours from workforce.sick_normal_hours h where h.staff_id=p_staff and h.effective_on<=g.d order by h.effective_on desc limit 1),40)/7 end
   -- Hourly, salaried non-exempt, and anyone not classified yet earn on actual time worked.
   else coalesce(t.hours,0)end hours
  from(select x::date d,workforce.employment_type(p_staff,x::date)kind from generate_series(lower_day::timestamp,p_through::timestamp,interval'1 day')x)g
  left join(select work_day,sum(worked_hours)hours from workforce.live_time(p_staff,lower_day,p_through)group by work_day)t on t.work_day=g.d
 )f;
 for y in first_year..extract(year from p_through)::integer loop
  select * into rule from workforce.sick_rules where effective_from<=make_date(y,12,31)order by effective_from desc limit 1;
  select min(f.d)first_day,max(f.d)last_day,sum(f.hours-coalesce(o.hours,0))change,
   coalesce(bool_or(f.hours<o.hours and f.d<(p_through-interval'1 month')::date
    and not exists(select 1 from workforce.sick_separations s where s.staff_id=p_staff and f.d>s.separated_on and(s.rehired_on is null or f.d<s.rehired_on))),false)late into c
   from unnest(days,amounts)f(d,hours)left join workforce.sick_days o on o.staff_id=p_staff and o.work_day=f.d
   where f.d between make_date(y,1,1)and make_date(y,12,31)and f.hours<>coalesce(o.hours,0);
  insert into workforce.sick_days as o(staff_id,work_day,hours)
   select p_staff,f.d,f.hours from unnest(days,amounts)f(d,hours)
   where f.d between make_date(y,1,1)and make_date(y,12,31)and(f.hours>0 or exists(select 1 from workforce.sick_days z where z.staff_id=p_staff and z.work_day=f.d))
   on conflict(staff_id,work_day)do update set hours=excluded.hours where o.hours<>excluded.hours;
  select coalesce(sum(hours),0)into worked from workforce.sick_days where staff_id=p_staff and work_day between make_date(y,1,1)and make_date(y,12,31);
  select coalesce(sum(e.hours),0)into monthly from workforce.leave_entries(p_staff,'SICK')e join workforce.leave_ledger l on l.id=e.id
   where l.source_key like 'accrual:%'and extract(year from e.happened_on)=y;
  -- The ledger moves in hundredths of an hour. The yearly total is recomputed from unrounded hours each time, so
  -- the part below a hundredth stays in the total and is posted once it adds up. round(,6) absorbs repeating decimals.
  target:=greatest(0,least(round(trunc(round(worked*100/rule.worked_per_hour,6))/100,2),rule.yearly_cap-monthly));
  select coalesce(sum(l.hours),0)into posted from workforce.sick_postings sp join workforce.leave_ledger l on l.id=sp.ledger_id
   where sp.staff_id=p_staff and sp.benefit_year=y and sp.kind='EARNED';
  select count(*)into seq from workforce.sick_postings where staff_id=p_staff;
  if target<>posted then
   seq:=seq+1;
   insert into workforce.leave_ledger(staff_id,kind,hours,source_key,note)values(p_staff,'SICK',target-posted,'sick-hours:'||p_staff||':'||y||':'||seq,
    case when coalesce(c.change,0)=0 then'Sick leave recalculated'
     when c.change>0 then'Earned on '||trim_scale(round(c.change,2))||' hours'
     else'Time correction: '||trim_scale(round(-c.change,2))||' fewer hours'end)returning id into entry;
   insert into workforce.sick_postings values(entry,p_staff,y,'EARNED',coalesce(c.first_day,least(p_through,make_date(y,12,31))),
    coalesce(c.last_day,least(p_through,make_date(y,12,31))),coalesce(c.change,0),target<posted and coalesce(c.late,false));
   n:=n+1;
  end if;
  if p_through>make_date(y,12,31)then
   select coalesce(sum(e.hours)filter(where not(e.category='LAPSED'and extract(year from e.happened_on)=y)),0),
    -coalesce(sum(e.hours)filter(where e.category='LAPSED'and extract(year from e.happened_on)=y),0)into closing,posted
    from workforce.leave_entries(p_staff,'SICK')e where e.happened_on<=make_date(y,12,31);
   target:=greatest(0,closing-rule.carryover_hours);
   if target<>posted then
    seq:=seq+1;
    insert into workforce.leave_ledger(staff_id,kind,hours,source_key,note)values(p_staff,'SICK',posted-target,'sick-lapse:'||p_staff||':'||y||':'||seq,
     'Year-end carryover limit of '||trim_scale(rule.carryover_hours)||' hours')returning id into entry;
    insert into workforce.sick_postings values(entry,p_staff,y,'LAPSED',make_date(y,12,31),make_date(y,12,31));
    n:=n+1;
   end if;
  end if;
 end loop;
 if n>0 then insert into workforce.audit(action,subject,details)values('sick_accrual',p_staff,jsonb_build_object('through',p_through,'entries',n));end if;
 return n;
end$$;

create function workforce.run_sick_leave(p_through date default(current_timestamp at time zone'America/Denver')::date)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare r record;n integer:=0;t date;
begin
 perform 1 from public.profiles p order by p.id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 if p_through is null or p_through>(now()at time zone'America/Denver')::date then raise exception 'Accrual cannot run ahead of today';end if;
 if not exists(select 1 from workforce.sick_rules)then return jsonb_build_object('entries',0);end if;
 -- Never step backwards: an earlier date must not undo time that is already counted.
 select greatest(p_through,last_through)into t from workforce.sick_state;
 -- Someone inactive without a recorded last day is left alone; the setup screen asks for that date.
 for r in select a.staff_id from workforce.leave_accounts a join public.profiles p on p.id=a.staff_id where a.kind='SICK'
  and(p.is_active or exists(select 1 from workforce.sick_separations s where s.staff_id=a.staff_id and s.rehired_on is null))order by a.staff_id loop
  n:=n+workforce.post_sick_leave(r.staff_id,t);
 end loop;
 update workforce.sick_state set last_through=t,last_run_at=now();
 return jsonb_build_object('entries',n);
end$$;

create function workforce.sick_job_state()returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$declare enabled boolean;begin
 if not exists(select 1 from pg_extension where extname='pg_cron')then return null;end if;
 select active into enabled from cron.job where jobname='workforce-sick-leave'and command='select workforce.run_sick_leave();';return enabled;
end$$;
create function public.workforce_sick_toggle(p_enabled boolean)returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_manager();j bigint;begin
 if p_enabled is null then raise exception 'Choose enabled or paused';end if;
 if p_enabled and not exists(select 1 from workforce.sick_rules)then raise exception 'Save the sick leave rule before turning on automatic earning';end if;
 if not exists(select 1 from pg_extension where extname='pg_cron')then raise exception 'The scheduler needs setup on this backend';end if;
 select jobid into j from cron.job where jobname='workforce-sick-leave'and command='select workforce.run_sick_leave();';
 if j is null then raise exception 'Expected sick leave schedule not found';end if;
 perform cron.alter_job(j,active:=p_enabled);
 insert into workforce.audit(actor,action,details)values(a,'sick_schedule',jsonb_build_object('active',p_enabled));return p_enabled;
end$$;
create function public.workforce_sick_run()returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin perform workforce.require_manager();return workforce.run_sick_leave();end$$;

create function public.workforce_sick_command(p_action text,p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_manager();prior workforce.mutation_receipts;today date:=(now()at time zone'America/Denver')::date;
 f date;s uuid;v integer;enrolled date;unused numeric;paid numeric;sep workforce.sick_separations;result jsonb;
begin
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>10000 then raise exception 'Invalid request';end if;
 perform 1 from public.profiles order by id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 select * into prior from workforce.mutation_receipts where area='sick'and action=p_action and id=p_id;
 if found then
  if prior.actor<>a or prior.payload_hash<>md5(p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action',p_action);
 end if;
 case p_action
 when 'rule' then
  f:=(p_data->>'effective_from')::date;
  if f is null or extract(day from f)<>1 then raise exception 'Start the rule on the first day of a month';end if;
  if coalesce((p_data->>'worked_per_hour')::numeric,31)not between 1 and 30 then raise exception 'Colorado requires at least 1 hour for every 30 hours worked';end if;
  if coalesce((p_data->>'yearly_cap')::numeric,0)<48 or coalesce((p_data->>'carryover_hours')::numeric,0)<48 then raise exception 'Colorado requires at least 48 hours for the yearly limit and the carryover';end if;
  select coalesce(max(version),0)into v from workforce.sick_rules;
  if(p_data->>'version')::integer is distinct from v then raise exception 'Sick leave rule changed; refresh before saving'using errcode='PT409';end if;
  if exists(select 1 from workforce.sick_days where work_day>=f)then raise exception 'Hours are already counted from that date; choose January 1 of a later year';end if;
  if exists(select 1 from workforce.sick_rules where effective_from<f)and extract(month from f)<>1 then raise exception 'Rule changes start on January 1';end if;
  if exists(select 1 from workforce.leave_ledger where kind='SICK'and source_key like 'accrual:%'and substring(source_key from 46 for 10)::date>=f)then raise exception 'Monthly sick hours were already posted from that date; choose a later month';end if;
  -- Nothing is counted from this date on, so an unused rule from here forward can be replaced.
  delete from workforce.sick_rules where effective_from>=f;
  insert into workforce.sick_rules(effective_from,worked_per_hour,yearly_cap,carryover_hours,version,created_by)
   values(f,(p_data->>'worked_per_hour')::numeric,(p_data->>'yearly_cap')::numeric,(p_data->>'carryover_hours')::numeric,v+1,a);
  -- Leave decisions need a SICK policy row. Zero monthly hours keeps run_jobs from posting beside this rule.
  insert into workforce.leave_policies(kind,monthly_hours,cap_hours,allow_negative,effective_from,updated_by)
   values('SICK',0,null,coalesce((p_data->>'allow_negative')::boolean,false),f,a)
   on conflict(kind)do update set monthly_hours=0,cap_hours=null,allow_negative=excluded.allow_negative,effective_from=excluded.effective_from,updated_by=a,version=workforce.leave_policies.version+1;
  delete from workforce.leave_policy_history where kind='SICK'and effective_from>=f;
  insert into workforce.leave_policy_history select * from workforce.leave_policies where kind='SICK';
 when 'normal_hours' then
  s:=(p_data->>'staff_id')::uuid;
  insert into workforce.sick_normal_hours(staff_id,effective_on,weekly_hours,created_by)values(s,(p_data->>'effective_on')::date,(p_data->>'weekly_hours')::numeric,a)
   on conflict(staff_id,effective_on)do update set weekly_hours=excluded.weekly_hours,created_by=a;
 when 'separate' then
  s:=(p_data->>'staff_id')::uuid;f:=(p_data->>'separated_on')::date;paid:=coalesce((p_data->>'paid_hours')::numeric,0);
  select enrolled_on into enrolled from workforce.leave_accounts where staff_id=s and kind='SICK';
  if enrolled is null then raise exception 'This employee has no sick leave account';end if;
  if f is null or f<enrolled or f>today then raise exception 'The last day must fall between enrollment and today';end if;
  if exists(select 1 from workforce.sick_separations where staff_id=s and(rehired_on is null or rehired_on>f))then raise exception 'A departure is already recorded for this employee';end if;
  if exists(select 1 from workforce.leave_requests where staff_id=s and kind='SICK'and status='APPROVED'and ends_on>f)then raise exception 'Cancel approved sick leave after the last day first';end if;
  insert into workforce.sick_separations(id,staff_id,separated_on,created_by)values(p_id,s,f,a);
  perform workforce.post_sick_leave(s,today);
  -- Year-end reductions after the last day are undone by the second posting, so leave them out here.
  select greatest(0,coalesce(sum(hours)filter(where not(category='LAPSED'and happened_on>=f)),0))into unused from workforce.leave_entries(s,'SICK');
  if paid<0 or paid>unused then raise exception 'Paid-out hours cannot exceed the % unused hours',trim_scale(unused);end if;
  update workforce.sick_separations set unused_hours=unused,paid_hours=paid where id=p_id;
  if unused>0 then insert into workforce.leave_ledger(staff_id,kind,hours,source_key,note,actor)values(s,'SICK',-unused,'sick-separation:'||p_id,'Employment ended',a);end if;
  perform workforce.post_sick_leave(s,today);
  result:=jsonb_build_object('unused_hours',unused);
 when 'rehire' then
  f:=(p_data->>'rehired_on')::date;
  select * into sep from workforce.sick_separations where id=(p_data->>'separation_id')::uuid for update;
  if sep.id is null or sep.rehired_on is not null then raise exception 'Open departure record required';end if;
  if f is null or f<=sep.separated_on or f>today then raise exception 'The rehire date must fall after the last day and not in the future';end if;
  paid:=case when f<=(sep.separated_on+interval'6 months')::date then sep.unused_hours-sep.paid_hours else 0 end;
  update workforce.sick_separations set rehired_on=f,restored_hours=paid where id=sep.id;
  if paid>0 then insert into workforce.leave_ledger(staff_id,kind,hours,source_key,note,actor)values(sep.staff_id,'SICK',paid,'sick-rehire:'||sep.id,'Restored after rehire within six months',a);end if;
  perform workforce.post_sick_leave(sep.staff_id,today);
  s:=sep.staff_id;result:=jsonb_build_object('restored_hours',paid);
 else raise exception 'Unknown sick leave action';end case;
 insert into workforce.mutation_receipts values('sick',p_action,p_id,a,md5(p_data::text));
 insert into workforce.audit(actor,action,subject,details)values(a,'sick:'||p_action,coalesce(s,p_id),coalesce(result,'{}'));
 return jsonb_build_object('id',p_id,'action',p_action);
end$$;

create function public.workforce_sick_setup()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare today date:=(now()at time zone'America/Denver')::date;y date:=date_trunc('year',now()at time zone'America/Denver')::date;begin
 perform workforce.require_manager();
 return jsonb_build_object('today',today,'job_active',workforce.sick_job_state(),
  'last_run_at',(select last_run_at from workforce.sick_state),
  'allow_negative',coalesce((select allow_negative from workforce.leave_policies where kind='SICK'),false),
  'rules',(select coalesce(jsonb_agg(to_jsonb(r)-'created_by'-'created_at'order by effective_from desc),'[]')from workforce.sick_rules r),
  'people',(select coalesce(jsonb_agg(jsonb_build_object('staff_id',p.id,'name',p.full_name,'active',p.is_active,'enrolled_on',a.enrolled_on,
    'employment_type',workforce.employment_type(p.id,today),
    'weekly_hours',(select h.weekly_hours from workforce.sick_normal_hours h where h.staff_id=p.id and h.effective_on<=today order by h.effective_on desc limit 1),
    'counted_hours',(select coalesce(sum(d.hours),0)from workforce.sick_days d where d.staff_id=p.id and d.work_day>=y),
    'available',(select coalesce(sum(l.hours),0)from workforce.leave_ledger l where l.staff_id=p.id and l.kind='SICK'),
    'departure',(select jsonb_build_object('id',s.id,'separated_on',s.separated_on,'unused_hours',s.unused_hours,'paid_hours',s.paid_hours,'restore_by',(s.separated_on+interval'6 months')::date)
     from workforce.sick_separations s where s.staff_id=p.id and s.rehired_on is null))order by p.full_name),'[]')
   from public.profiles p left join workforce.leave_accounts a on a.staff_id=p.id and a.kind='SICK'where p.is_active or a.staff_id is not null),
  'late_reductions',(select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'staff_id',sp.staff_id,'first_day',sp.first_day,'last_day',sp.last_day,'hours',l.hours,'posted_at',l.created_at)order by l.created_at desc),'[]')
   from workforce.sick_postings sp join workforce.leave_ledger l on l.id=sp.ledger_id where sp.late_reduction and l.created_at>now()-interval'90 days'));
end$$;

-- Your own statement, or anyone's for a time manager. Leave request reasons are never included.
create function public.workforce_leave_statement(p_staff uuid default null,p_year integer default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a);s uuid:=coalesce(p_staff,a);today date:=(now()at time zone'America/Denver')::date;
 this_year integer:=extract(year from today);y integer:=coalesce(p_year,this_year);opens date;closes date;
begin
 if s<>a then perform workforce.require_manager();end if;
 if y not between 2000 and this_year then raise exception 'Choose this year or an earlier one';end if;
 -- The current year also includes leave already approved for next year, because it reduces what is available.
 opens:=make_date(y,1,1);closes:=case when y=this_year then'infinity'::date else make_date(y,12,31)end;
 return jsonb_build_object('staff_id',s,'name',(select full_name from public.profiles where id=s),'year',y,'this_year',this_year,'today',today,'can_manage',m,
  'staff',case when m then(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name)order by p.full_name),'[]')from public.profiles p
   where p.is_active or exists(select 1 from workforce.leave_accounts x where x.staff_id=p.id))else'[]'::jsonb end,
  'sick',(select jsonb_build_object('worked_per_hour',r.worked_per_hour,'yearly_cap',r.yearly_cap,'carryover_hours',r.carryover_hours,
    'counted_hours',(select coalesce(sum(d.hours),0)from workforce.sick_days d where d.staff_id=s and d.work_day between opens and make_date(y,12,31)))
   from workforce.sick_rules r where r.effective_from<=make_date(y,12,31)order by r.effective_from desc limit 1),
  'accounts',(select coalesce(jsonb_agg(jsonb_build_object('kind',x.kind,'enrolled_on',x.enrolled_on)||q.totals order by x.kind),'[]')
   from workforce.leave_accounts x cross join lateral(select jsonb_build_object(
     'carried_over',coalesce(sum(e.hours)filter(where e.happened_on<opens),0),
     'earned',coalesce(sum(e.hours)filter(where e.happened_on>=opens and e.category='EARNED'),0),
     'used',-coalesce(sum(e.hours)filter(where e.happened_on>=opens and e.category='USED'and e.happened_on<=today),0),
     'scheduled',-coalesce(sum(e.hours)filter(where e.happened_on>=opens and e.category='USED'and e.happened_on>today),0),
     'other',coalesce(sum(e.hours)filter(where e.happened_on>=opens and e.category not in('EARNED','USED')),0),
     'available',coalesce(sum(e.hours),0),
     'entries',coalesce(jsonb_agg(jsonb_build_object('id',e.id,'date',e.happened_on,'category',e.category,'hours',e.hours,'note',e.note)order by e.happened_on desc,e.posted_at desc,e.id)filter(where e.happened_on>=opens),'[]'))totals
    from workforce.leave_entries(s,x.kind)e where e.happened_on<=closes)q where x.staff_id=s));
end$$;

revoke all on function workforce.guard_sick_policy(),workforce.guard_sick_ledger(),workforce.guard_own_leave_approval(),workforce.leave_entries(uuid,text),
 workforce.post_sick_leave(uuid,date),workforce.run_sick_leave(date),workforce.sick_job_state()from public,anon,authenticated,service_role;
revoke all on function public.workforce_sick_toggle(boolean),public.workforce_sick_run(),public.workforce_sick_command(text,uuid,jsonb),
 public.workforce_sick_setup(),public.workforce_leave_statement(uuid,integer)from public,anon,service_role;
grant execute on function public.workforce_sick_toggle(boolean),public.workforce_sick_run(),public.workforce_sick_command(text,uuid,jsonb),
 public.workforce_sick_setup(),public.workforce_leave_statement(uuid,integer)to authenticated;
-- Installed paused. A manager turns it on after saving a rule.
do $$begin if exists(select 1 from pg_extension where extname='pg_cron')then
 perform cron.alter_job(cron.schedule('workforce-sick-leave','22 * * * *','select workforce.run_sick_leave();'),active:=false);end if;end$$;
commit;
