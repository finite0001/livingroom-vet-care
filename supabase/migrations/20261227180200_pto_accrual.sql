-- PTO earned per hour worked, at a rate set for each PTO group. Same method as sick leave in 20261227180100:
-- count days from live time, compare with what was posted, and post only the signed difference.
--
-- Legal sources, read December 23, 2026.
-- * C.R.S. 8-4-101(14)(a)(III): paid vacation is wages; all earned vacation is owed at separation.
-- * 7 CCR 1103-7 Rule 2.17.1: leave usable at the employee's discretion is vacation pay whatever it is called, so PTO is.
-- * Rule 2.17.2: earned vacation can never be forfeited. A limit of "one year's worth (or more)" on earning is allowed.
--   The setup screen warns about a limit below a year of full-time earning; it does not decide the question.
-- * CDLE INFO #14 is now INFO #3E (May 29, 2024). Examples 7 and 9: earning may stop at a limit and start again after
--   use; a lower limit cannot remove hours already earned. Example 8: no limit on carrying earned hours into a new year.
-- So nothing here expires PTO. Earned hours fall only when the time record or employee type behind them is corrected,
-- and leave the balance only when used, adjusted by a manager with a reason, or paid at separation.
-- Rules: https://cdle.colorado.gov/sites/cdle/files/adopted_wage_protection_rules_7_ccr_1103-7_12.8.25.pdf
-- INFO #3E: https://cdle.colorado.gov/sites/cdle/files/info_%233e_payment_of_earned_vacation_upon_separation_of_employment_05.29.2024_accessible.pdf
begin;

-- No rate, limit or rule is seeded. The first rule's date is the switch from monthly to hourly PTO.
create table workforce.pto_rules (
 effective_from date primary key,
 -- WEEK_40: the first 40 hours worked in a workweek earn PTO, whether or not some of them are paid as overtime.
 overtime text not null check(overtime in('COUNT','EXCLUDE','WEEK_40')),
 -- Null means not decided: exempt staff earn nothing yet and the setup screen names them.
 exempt text check(exempt in('NORMAL_WEEK','CLOCKED','NONE')),
 version integer not null, created_by uuid not null, created_at timestamptz not null default now()
);
create table workforce.pto_groups (
 id uuid primary key, name text not null check(length(btrim(name))between 1 and 80),
 created_by uuid not null, created_at timestamptz not null default now()
);
create unique index pto_groups_name on workforce.pto_groups(lower(btrim(name)));
create table workforce.pto_rates (
 group_id uuid not null references workforce.pto_groups(id), effective_from date not null,
 hours_per_hour numeric not null check(hours_per_hour>0 and hours_per_hour<=1),
 cap_hours numeric check(cap_hours>0 and cap_hours<=10000),
 version integer not null default 1, updated_by uuid not null, primary key(group_id,effective_from)
);
-- A null group means a manager decided this person does not earn PTO. No row means nobody decided yet.
-- The group limit is for full-time staff. Part-time staff need their own, because "weeks" differ in hours.
create table workforce.pto_assignments (
 staff_id uuid not null references public.profiles(id), effective_from date not null,
 group_id uuid references workforce.pto_groups(id), part_time boolean not null,
 cap_hours numeric check(cap_hours>0 and cap_hours<=10000),
 version integer not null default 1, updated_by uuid not null, primary key(staff_id,effective_from)
);
-- One row per counted day with the exact hours earned. earned<rate*hours means the limit was reached that day.
create table workforce.pto_days (
 staff_id uuid not null references public.profiles(id), work_day date not null,
 hours numeric not null check(hours>=0), rate numeric not null, cap numeric not null,
 earned numeric not null check(earned>=0), primary key(staff_id,work_day)
);
create table workforce.pto_postings (
 ledger_id uuid primary key references workforce.leave_ledger(id), staff_id uuid not null references public.profiles(id),
 earned_year integer not null, first_day date not null, last_day date not null, hours_change numeric not null default 0,
 check(last_day>=first_day)
);
create index pto_postings_staff_year on workforce.pto_postings(staff_id,earned_year);
create table workforce.pto_payouts (
 ledger_id uuid primary key references workforce.leave_ledger(id),
 separation_id uuid not null references workforce.sick_separations(id), created_by uuid not null
);
create table workforce.pto_state (
 singleton boolean primary key default true check(singleton),
 active boolean not null default false, -- automatic earning; also needs the hourly sick leave job to be on
 waiting_days integer check(waiting_days between 0 and 366), -- null: not decided, and nothing is blocked
 replaced_policies jsonb not null default '[]', -- monthly PTO rows the switch replaced, in case the switch date moves
 last_through date, last_run_at timestamptz, last_error text
);
insert into workforce.pto_state(singleton)values(true);
do $$declare n text;begin foreach n in array array['pto_rules','pto_groups','pto_rates','pto_assignments','pto_days','pto_postings','pto_payouts','pto_state']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
end loop;end$$;

-- One accrual method per month. Saving the rule writes a zero-hour monthly PTO policy from the switch date.
create function workforce.guard_pto_policy()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if new.monthly_hours>0 and exists(select 1 from workforce.pto_rules)then
  raise exception 'PTO is set to be earned by hours worked; monthly PTO hours must stay at 0';
 end if;return new;
end$$;
create trigger pto_policy_guard before insert or update on workforce.leave_policies for each row when(new.kind='PTO')execute function workforce.guard_pto_policy();
create trigger pto_policy_history_guard before insert or update on workforce.leave_policy_history for each row when(new.kind='PTO')execute function workforce.guard_pto_policy();
create function workforce.guard_pto_ledger()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if substring(new.source_key from 46 for 10)::date>=(select min(effective_from)from workforce.pto_rules)then
  raise exception 'Monthly PTO cannot post while PTO is earned by hours worked';
 end if;return new;
end$$;
create trigger pto_ledger_guard before insert on workforce.leave_ledger for each row
 when(new.kind='PTO'and new.source_key like 'accrual:%')execute function workforce.guard_pto_ledger();

-- The first day PTO may be used, or null when there is no waiting period. Earning is never delayed.
create function workforce.pto_usable_from(p_staff uuid)returns date language sql stable security definer set search_path=pg_catalog as $$
 select a.enrolled_on+s.waiting_days from workforce.leave_accounts a cross join workforce.pto_state s
 where a.staff_id=p_staff and a.kind='PTO'and s.waiting_days>0
$$;
create function workforce.guard_pto_waiting()returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare d date:=workforce.pto_usable_from(new.staff_id);begin
 if new.starts_on<d then raise exception 'PTO can be used from % because of the waiting period. PTO is still earned until then',to_char(d,'FMMonth FMDD, YYYY');end if;
 return new;
end$$;
create trigger pto_waiting_guard_insert before insert on workforce.leave_requests for each row when(new.kind='PTO')execute function workforce.guard_pto_waiting();
create trigger pto_waiting_guard_approve before update on workforce.leave_requests for each row
 when(new.kind='PTO'and new.status='APPROVED'and old.status<>'APPROVED')execute function workforce.guard_pto_waiting();

-- What applies to one person on one day. basis is null when they do not earn; gap names the missing setting.
create function workforce.pto_terms(p_staff uuid,p_on date)returns table(group_id uuid,rate numeric,cap numeric,basis text,weekly numeric,gap text)
language sql stable security definer set search_path=pg_catalog as $$
 select x.group_id,x.rate,x.cap,case when x.gap is null and x.group_id is not null and x.method<>'NONE'then x.method end,x.weekly,x.gap from(
  select a.group_id,r.hours_per_hour rate,c.cap,m.method,n.weekly_hours weekly,
   case when m.method='NONE'then null when a.staff_id is null then'GROUP'when a.group_id is null then null
    when u.effective_from is null then'RULE'when m.method is null then'EXEMPT'when r.group_id is null then'RATE'
    when c.cap is null then case when a.part_time then'PART_TIME_LIMIT'else'LIMIT'end
    when m.method='NORMAL_WEEK'and n.weekly_hours is null then'NORMAL_WEEK'end gap
  from(select workforce.employment_type(p_staff,p_on)kind)k
  left join lateral(select * from workforce.pto_rules z where z.effective_from<=p_on order by z.effective_from desc limit 1)u on true
  left join lateral(select * from workforce.pto_assignments z where z.staff_id=p_staff and z.effective_from<=p_on order by z.effective_from desc limit 1)a on true
  left join lateral(select * from workforce.pto_rates z where z.group_id=a.group_id and z.effective_from<=p_on order by z.effective_from desc limit 1)r on true
  left join lateral(select * from workforce.sick_normal_hours z where z.staff_id=p_staff and z.effective_on<=p_on order by z.effective_on desc limit 1)n on true
  cross join lateral(select coalesce(a.cap_hours,case when not a.part_time then r.cap_hours end)cap)c
  -- As with sick leave, someone without an employee type is treated as hourly.
  cross join lateral(select case when k.kind='OWNER'then'NONE'when k.kind='SALARIED_EXEMPT'and not(u.exempt='CLOCKED'and u.overtime='WEEK_40')then u.exempt when u.overtime='WEEK_40'then'WEEK_40'when u.overtime='COUNT'then'ALL_HOURS'when u.overtime='EXCLUDE'then'NO_OVERTIME'end method)m
 )x
$$;
-- Settings may be filled in or changed only where nothing is counted yet. Commands compare this before and after.
create function workforce.pto_counted_terms(p_from date)returns text language sql stable security definer set search_path=pg_catalog as $$
 select md5(coalesce(string_agg(concat_ws('|',d.staff_id,d.work_day,trim_scale(t.rate),trim_scale(t.cap),coalesce(t.basis,'-')),','order by d.staff_id,d.work_day),''))
 from workforce.pto_days d cross join lateral workforce.pto_terms(d.staff_id,d.work_day)t where d.work_day>=p_from and d.hours>0
$$;

-- Everything except hourly earning that moves a PTO balance, on the day it affects room under the limit.
-- before_work: hours leaving the balance, and starting balances, count before that day's work. Hours added count after it,
-- and a cancellation counts from the day it was made, so neither can take back PTO that was already earned.
create function workforce.pto_events(p_staff uuid)returns table(on_day date,before_work boolean,hours numeric)
language sql stable security definer set search_path=pg_catalog as $$
 select case when l.source_key like'accrual:%'then(substring(l.source_key from 46 for 10)::date+interval'1 month'-interval'1 day')::date
   when l.source_key like'opening:%'then a.enrolled_on when r.id is null then p.posted
   when l.source_key like'leave:%'then r.starts_on else greatest(r.starts_on,p.posted)end,
  l.hours<0 or l.source_key like'accrual:%'or l.source_key like'opening:%',l.hours
 from workforce.leave_ledger l
 cross join lateral(select(l.created_at at time zone'America/Denver')::date posted)p
 left join workforce.leave_accounts a on a.staff_id=l.staff_id and a.kind='PTO'
 left join workforce.leave_requests r on l.source_key in('leave:'||r.id,'cancel:'||r.id)and r.staff_id=l.staff_id
 where l.staff_id=p_staff and l.kind='PTO'and l.source_key not like'pto-hours:%'
  -- Leave cancelled before it began never made room.
  and not(r.id is not null and exists(select 1 from workforce.leave_ledger c where c.source_key='cancel:'||r.id and(c.created_at at time zone'America/Denver')::date<r.starts_on))
$$;
-- True while an ended month before the switch still has to post. Hourly earning waits, so the limit starts from the right balance.
create function workforce.pto_monthly_due(p_staff uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.leave_accounts a join public.profiles p on p.id=a.staff_id and p.is_active
  cross join lateral generate_series(date_trunc('month',a.enrolled_on::timestamp),(select min(effective_from)from workforce.pto_rules)::timestamp-interval'1 month',interval'1 month')m
  where a.staff_id=p_staff and a.kind='PTO'and m::date>=a.enrolled_on
   and(m+interval'1 month')::date<=(now()at time zone'America/Denver')::date+1
   and coalesce((select h.monthly_hours from workforce.leave_policy_history h where h.kind='PTO'and h.effective_from<=m::date order by h.effective_from desc limit 1),0)>0
   and not exists(select 1 from workforce.leave_ledger l where l.source_key='accrual:'||p_staff||':'||m::date||':PTO')
   and not exists(select 1 from workforce.job_receipts j where j.source_key='accrual:'||p_staff||':'||m::date||':PTO'))
$$;

-- Brings one person's PTO in line with live time. Callers hold the profile and workforce locks.
create function workforce.post_pto(p_staff uuid,p_through date)returns integer language plpgsql security definer set search_path=pg_catalog as $$
declare starts date;lower_day date;c record;f record;bal numeric;total numeric;want numeric;got numeric;target numeric;posted numeric;prior numeric;
 changed date[]:='{}';changes numeric[]:='{}';limited date[]:='{}';y integer;entry uuid;seq integer;n integer:=0;
begin
 select greatest(a.enrolled_on,(select min(effective_from)from workforce.pto_rules))into starts from workforce.leave_accounts a
  where a.staff_id=p_staff and a.kind='PTO'and exists(select 1 from workforce.pto_rules);
 if starts is null or starts>p_through then return 0;end if;
 lower_day:=starts;
 if exists(select 1 from workforce.pto_days where staff_id=p_staff)then
  -- Recheck this year and last, as sick leave does.
  lower_day:=greatest(starts,make_date(extract(year from least(p_through,coalesce((select last_through from workforce.pto_state),starts)))::integer-1,1,1));
 elsif workforce.pto_monthly_due(p_staff)then return 0;end if;
 select coalesce(sum(earned),0)into total from workforce.pto_days where staff_id=p_staff and work_day<lower_day;
 prior:=trunc(round(total,6),2);
 select total+coalesce(sum(e.hours),0)into bal from workforce.pto_events(p_staff)e where e.on_day<lower_day;
 -- Replay the days in order. Room under the limit is what the balance leaves at the time, so work done at the limit
 -- earns nothing later, and a corrected time entry gives the same result as if it had been right from the start.
 for c in
  select g.d,o.hours old_hours,o.earned old_earned,o.rate old_rate,o.cap old_cap,t.rate,t.cap,coalesce(e.early,0)early,coalesce(e.late,0)late,
   coalesce(case t.basis when'NORMAL_WEEK'then case when exists(select 1 from workforce.sick_separations s where s.staff_id=p_staff and g.d>s.separated_on and(s.rehired_on is null or g.d<s.rehired_on))then 0 else t.weekly/7 end
    when'NO_OVERTIME'then greatest(0,least(h.worked,h.regular))when'WEEK_40'then greatest(0,least(h.worked,40-h.before))else case when t.basis is not null then h.worked end end,0)hours
  from(select x::date d from generate_series(lower_day::timestamp,p_through::timestamp,interval'1 day')x)g
  -- Read from the start of the first workweek, so a recheck that begins midweek still knows the hours worked before it.
  left join(select w.work_day,w.worked,w.regular,coalesce(sum(w.worked)over(partition by w.week_start order by w.work_day rows between unbounded preceding and 1 preceding),0)before
   from(select work_day,week_start,sum(worked_hours)worked,sum(regular_hours)regular from workforce.live_time(p_staff,lower_day-extract(dow from lower_day)::integer,p_through)group by work_day,week_start)w)h on h.work_day=g.d
  left join workforce.pto_days o on o.staff_id=p_staff and o.work_day=g.d
  left join(select v.on_day,sum(v.hours)filter(where v.before_work)early,sum(v.hours)filter(where not v.before_work)late from workforce.pto_events(p_staff)v group by v.on_day)e on e.on_day=g.d
  left join lateral workforce.pto_terms(p_staff,g.d)t on h.work_day is not null or workforce.employment_type(p_staff,g.d)='SALARIED_EXEMPT'
  order by g.d
 loop
  bal:=bal+c.early;want:=c.hours*coalesce(c.rate,0);got:=least(want,greatest(0,coalesce(c.cap,0)-bal));
  bal:=bal+got+c.late;
  if c.hours is distinct from coalesce(c.old_hours,0)or got is distinct from coalesce(c.old_earned,0)then
   insert into workforce.pto_days values(p_staff,c.d,c.hours,coalesce(c.rate,c.old_rate),coalesce(c.cap,c.old_cap),got)
    on conflict(staff_id,work_day)do update set hours=excluded.hours,rate=excluded.rate,cap=excluded.cap,earned=excluded.earned;
   changed:=changed||c.d;changes:=changes||(c.hours-coalesce(c.old_hours,0));
   if got<want then limited:=limited||c.d;end if;
  end if;
 end loop;
 select count(*)into seq from workforce.pto_postings where staff_id=p_staff;
 for y in extract(year from lower_day)::integer..extract(year from p_through)::integer loop
  -- The ledger moves in hundredths. Totals are recomputed from exact hours, so the part below a hundredth is never lost.
  select total+coalesce(sum(earned),0)into total from workforce.pto_days where staff_id=p_staff and work_day between greatest(lower_day,make_date(y,1,1))and make_date(y,12,31);
  target:=trunc(round(total,6),2)-prior;prior:=trunc(round(total,6),2);
  select coalesce(sum(l.hours),0)into posted from workforce.pto_postings p join workforce.leave_ledger l on l.id=p.ledger_id where p.staff_id=p_staff and p.earned_year=y;
  if target<>posted then
   select min(u.d)first_day,max(u.d)last_day,coalesce(sum(u.change),0)change,count(*)filter(where u.d=any(limited))>0 at_limit into f
    from unnest(changed,changes)u(d,change)where extract(year from u.d)=y;
   seq:=seq+1;
   insert into workforce.leave_ledger(staff_id,kind,hours,source_key,note)values(p_staff,'PTO',target-posted,'pto-hours:'||p_staff||':'||y||':'||seq,
    case when f.change=0 then'PTO recalculated'when f.change>0 then'Earned on '||trim_scale(round(f.change,2))||' hours'
     else'Time correction: '||trim_scale(round(-f.change,2))||' fewer hours'end||case when f.at_limit then'; PTO limit reached'else''end)returning id into entry;
   insert into workforce.pto_postings values(entry,p_staff,y,coalesce(f.first_day,least(p_through,make_date(y,12,31))),coalesce(f.last_day,least(p_through,make_date(y,12,31))),f.change);
   n:=n+1;
  end if;
 end loop;
 if n>0 then insert into workforce.audit(action,subject,details)values('pto_accrual',p_staff,jsonb_build_object('through',p_through,'entries',n));end if;
 return n;
end$$;

create function workforce.run_pto(p_through date default(current_timestamp at time zone'America/Denver')::date)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare r record;n integer:=0;t date;
begin
 perform 1 from public.profiles p order by p.id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 if p_through is null or p_through>(now()at time zone'America/Denver')::date then raise exception 'Accrual cannot run ahead of today';end if;
 if not exists(select 1 from workforce.pto_rules where effective_from<=p_through)then return jsonb_build_object('entries',0);end if;
 select greatest(p_through,last_through)into t from workforce.pto_state;
 for r in select a.staff_id from workforce.leave_accounts a join public.profiles p on p.id=a.staff_id where a.kind='PTO'
  and(p.is_active or exists(select 1 from workforce.sick_separations s where s.staff_id=a.staff_id and s.rehired_on is null))order by a.staff_id loop
  n:=n+workforce.post_pto(r.staff_id,t);
 end loop;
 update workforce.pto_state set last_through=t,last_run_at=now(),last_error=null;
 return jsonb_build_object('entries',n);
end$$;

-- Copied from 20261227180100. The changes: PTO runs afterwards when a manager has turned it on, even without a sick leave
-- rule, and a PTO failure is recorded for the setup screen instead of undoing the sick leave the law requires.
create or replace function workforce.run_sick_leave(p_through date default(current_timestamp at time zone'America/Denver')::date)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare r record;n integer:=0;t date;
begin
 perform 1 from public.profiles p order by p.id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 if p_through is null or p_through>(now()at time zone'America/Denver')::date then raise exception 'Accrual cannot run ahead of today';end if;
 if exists(select 1 from workforce.sick_rules)then
  -- Never step backwards: an earlier date must not undo time that is already counted.
  select greatest(p_through,last_through)into t from workforce.sick_state;
  -- Someone inactive without a recorded last day is left alone; the setup screen asks for that date.
  for r in select a.staff_id from workforce.leave_accounts a join public.profiles p on p.id=a.staff_id where a.kind='SICK'
   and(p.is_active or exists(select 1 from workforce.sick_separations s where s.staff_id=a.staff_id and s.rehired_on is null))order by a.staff_id loop
   n:=n+workforce.post_sick_leave(r.staff_id,t);
  end loop;
  update workforce.sick_state set last_through=t,last_run_at=now();
 end if;
 if(select active from workforce.pto_state)then
  begin perform workforce.run_pto(p_through);
  exception when others then
   update workforce.pto_state set last_error=left(sqlerrm,500);
   raise warning 'PTO earning failed: %',sqlerrm;
  end;
 end if;
 return jsonb_build_object('entries',n);
end$$;

create function public.workforce_pto_toggle(p_enabled boolean)returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_manager();begin
 if p_enabled is null then raise exception 'Choose on or off';end if;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 if p_enabled and not exists(select 1 from workforce.pto_rules)then raise exception 'Save the PTO rule before turning on automatic earning';end if;
 update workforce.pto_state set active=p_enabled;
 insert into workforce.audit(actor,action,details)values(a,'pto_schedule',jsonb_build_object('active',p_enabled));return p_enabled;
end$$;
create function public.workforce_pto_run()returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin perform workforce.require_manager();return workforce.run_pto();end$$;

create function public.workforce_pto_command(p_action text,p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_manager();prior workforce.mutation_receipts;today date:=(now()at time zone'America/Denver')::date;
 f date;s uuid;g uuid;v integer;switch date;counted boolean;before text;negative boolean;old jsonb;sep workforce.sick_separations;h numeric;result jsonb;entry uuid;
begin
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>10000 then raise exception 'Invalid request';end if;
 perform 1 from public.profiles order by id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 select * into prior from workforce.mutation_receipts where area='pto'and action=p_action and id=p_id;
 if found then
  if prior.actor<>a or prior.payload_hash<>md5(p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action',p_action);
 end if;
 f:=(p_data->>'effective_from')::date;
 if p_action in('rule','rate','assign')then
  if f is null then raise exception 'Choose a start date';end if;
  before:=workforce.pto_counted_terms(f);
 end if;
 case p_action
 when 'rule' then
  select coalesce(max(version),0),min(effective_from)into v,switch from workforce.pto_rules;
  if(p_data->>'version')::integer is distinct from v then raise exception 'The PTO rule changed; refresh before saving'using errcode='PT409';end if;
  counted:=exists(select 1 from workforce.pto_days);
  negative:=coalesce((p_data->>'allow_negative')::boolean,(select allow_negative from workforce.leave_policies where kind='PTO'),false);
  if not counted then
   -- Nothing is counted, so this sets the switch date, or moves it.
   if extract(day from f)<>1 then raise exception 'Switch on the first day of a month, so each month uses one method';end if;
   if exists(select 1 from workforce.leave_ledger where kind='PTO'and source_key like'accrual:%'and substring(source_key from 46 for 10)::date>=f)then raise exception 'Monthly PTO was already posted from that date; choose a later month';end if;
   delete from workforce.pto_rules;
   if switch is not null then
    -- Put back the monthly policy the earlier switch date replaced, and let months it skipped post again.
    delete from workforce.leave_policy_history where kind='PTO'and effective_from>=switch;
    insert into workforce.leave_policy_history select x.* from workforce.pto_state p cross join lateral jsonb_populate_recordset(null::workforce.leave_policy_history,p.replaced_policies)x;
    delete from workforce.job_receipts where source_key like'accrual:%:PTO'and substring(source_key from 46 for 10)::date>=switch;
   end if;
   select coalesce(jsonb_agg(to_jsonb(x)),'[]')into old from workforce.leave_policy_history x where x.kind='PTO'and x.effective_from>=f;
   update workforce.pto_state set replaced_policies=old;
   delete from workforce.leave_policy_history where kind='PTO'and effective_from>=f;
  elsif f<(select max(effective_from)from workforce.pto_rules)then raise exception 'Choose the current rule''s start date or a later one';end if;
  insert into workforce.pto_rules(effective_from,overtime,exempt,version,created_by)values(f,p_data->>'overtime',p_data->>'exempt',v+1,a)
   on conflict(effective_from)do update set overtime=excluded.overtime,exempt=excluded.exempt,version=excluded.version,created_by=a,created_at=now();
  -- Leave decisions need a PTO policy row. Zero monthly hours keeps run_jobs from posting beside this rule.
  insert into workforce.leave_policies(kind,monthly_hours,cap_hours,allow_negative,effective_from,updated_by)values('PTO',0,null,negative,f,a)
   on conflict(kind)do update set monthly_hours=0,cap_hours=null,allow_negative=excluded.allow_negative,effective_from=excluded.effective_from,updated_by=a,version=workforce.leave_policies.version+1;
  delete from workforce.leave_policy_history where kind='PTO'and effective_from>=f;
  insert into workforce.leave_policy_history select * from workforce.leave_policies where kind='PTO';
 when 'waiting' then
  update workforce.pto_state set waiting_days=(p_data->>'days')::integer;
 when 'group' then
  g:=coalesce((p_data->>'group_id')::uuid,p_id);
  if exists(select 1 from workforce.pto_groups where lower(btrim(name))=lower(btrim(p_data->>'name'))and id<>g)then raise exception 'A group with that name already exists';end if;
  if p_data->>'group_id'is null then insert into workforce.pto_groups(id,name,created_by)values(g,btrim(p_data->>'name'),a);
  else update workforce.pto_groups set name=btrim(p_data->>'name')where id=g;if not found then raise exception 'PTO group not found';end if;end if;
 when 'rate' then
  g:=(p_data->>'group_id')::uuid;
  select version into v from workforce.pto_rates where group_id=g and effective_from=f;
  if(p_data->>'version')::integer is distinct from v then raise exception 'This rate changed; refresh before saving'using errcode='PT409';end if;
  insert into workforce.pto_rates(group_id,effective_from,hours_per_hour,cap_hours,updated_by)values(g,f,(p_data->>'hours_per_hour')::numeric,(p_data->>'cap_hours')::numeric,a)
   on conflict(group_id,effective_from)do update set hours_per_hour=excluded.hours_per_hour,cap_hours=excluded.cap_hours,version=workforce.pto_rates.version+1,updated_by=a;
 when 'assign' then
  s:=(p_data->>'staff_id')::uuid;
  select version into v from workforce.pto_assignments where staff_id=s and effective_from=f;
  if(p_data->>'version')::integer is distinct from v then raise exception 'This assignment changed; refresh before saving'using errcode='PT409';end if;
  insert into workforce.pto_assignments(staff_id,effective_from,group_id,part_time,cap_hours,updated_by)values(s,f,(p_data->>'group_id')::uuid,(p_data->>'part_time')::boolean,(p_data->>'cap_hours')::numeric,a)
   on conflict(staff_id,effective_from)do update set group_id=excluded.group_id,part_time=excluded.part_time,cap_hours=excluded.cap_hours,version=workforce.pto_assignments.version+1,updated_by=a;
 when 'payout' then
  select * into sep from workforce.sick_separations where id=(p_data->>'separation_id')::uuid and rehired_on is null;
  if sep.id is null then raise exception 'Record the last day under Sick leave first';end if;
  s:=sep.staff_id;
  if s=a then raise exception 'Another manager must record your own payout'using errcode='42501';end if;
  if exists(select 1 from workforce.leave_requests where staff_id=s and kind='PTO'and status='APPROVED'and ends_on>sep.separated_on)then raise exception 'Cancel approved PTO after the last day first; those hours are owed too';end if;
  if workforce.pto_monthly_due(s)then raise exception 'Post the monthly PTO for earlier months first';end if;
  perform workforce.post_pto(s,today);
  select coalesce(sum(hours),0)into h from workforce.leave_ledger where staff_id=s and kind='PTO';
  if h<=0 then raise exception 'There is no unused PTO to pay';end if;
  if(p_data->>'hours')::numeric is distinct from h then raise exception 'Unused PTO is now % hours. Check the amount paid, then record it again',trim_scale(h)using errcode='PT409';end if;
  insert into workforce.leave_ledger(staff_id,kind,hours,source_key,note,actor)values(s,'PTO',-h,'pto-payout:'||p_id,'Unused PTO paid at separation',a)returning id into entry;
  insert into workforce.pto_payouts values(entry,sep.id,a);
  result:=jsonb_build_object('hours',h);
 else raise exception 'Unknown PTO action';end case;
 if before is distinct from workforce.pto_counted_terms(f)and p_action in('rule','rate','assign')then
  raise exception 'PTO is already counted from that date. Choose a later date, or use a balance adjustment to add hours';
 end if;
 insert into workforce.mutation_receipts values('pto',p_action,p_id,a,md5(p_data::text));
 insert into workforce.audit(actor,action,subject,details)values(a,'pto:'||p_action,coalesce(s,g,p_id),coalesce(result,p_data));
 return jsonb_build_object('id',p_id,'action',p_action);
end$$;

-- Where someone stands against their limit today. Leave approved for later does not make room until it is taken.
create function workforce.pto_limit(p_staff uuid,p_cap numeric)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('at_limit',coalesce(b.hours>p_cap-0.01,false),
  'limit_since',case when b.hours>p_cap-0.01 then(select min(d.work_day)from workforce.pto_days d where d.staff_id=p_staff and d.earned<d.rate*d.hours
   and d.work_day>coalesce((select max(x.work_day)from workforce.pto_days x where x.staff_id=p_staff and x.hours>0 and x.earned=x.rate*x.hours),'-infinity'))end)
 from(select coalesce(sum(l.hours),0)hours from workforce.leave_ledger l left join workforce.leave_requests r on l.source_key in('leave:'||r.id,'cancel:'||r.id)
  where l.staff_id=p_staff and l.kind='PTO'and(r.id is null or r.starts_on<=(now()at time zone'America/Denver')::date))b
$$;
create function public.workforce_pto_setup()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare today date:=(now()at time zone'America/Denver')::date;switch date;begin
 perform workforce.require_manager();
 select min(effective_from)into switch from workforce.pto_rules;
 return jsonb_build_object('today',today,'switch_on',switch,'job_active',workforce.sick_job_state(),
  'state',(select jsonb_build_object('active',p.active,'waiting_days',p.waiting_days,'last_run_at',p.last_run_at,'last_error',p.last_error)from workforce.pto_state p),
  'allow_negative',coalesce((select allow_negative from workforce.leave_policies where kind='PTO'),false),
  'rules',(select coalesce(jsonb_agg(to_jsonb(r)-'created_by'-'created_at'order by r.effective_from desc),'[]')from workforce.pto_rules r),
  'groups',(select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'rates',
    (select coalesce(jsonb_agg(to_jsonb(r)-'group_id'-'updated_by'order by r.effective_from desc),'[]')from workforce.pto_rates r where r.group_id=g.id))order by lower(g.name)),'[]')from workforce.pto_groups g),
  'people',(select coalesce(jsonb_agg(jsonb_build_object('staff_id',p.id,'name',p.full_name,'active',p.is_active,'enrolled_on',a.enrolled_on,
    'employment_type',workforce.employment_type(p.id,today),
    'assignments',(select coalesce(jsonb_agg(to_jsonb(x)-'staff_id'-'updated_by'order by x.effective_from desc),'[]')from workforce.pto_assignments x where x.staff_id=p.id),
    'rate',t.rate,'cap',t.cap,'gap',t.gap,
    -- An earlier day that is still not covered, for example when a group starts after the switch.
    'gap_from',(select d.on_day from(select greatest(switch,a.enrolled_on)on_day)d cross join lateral workforce.pto_terms(p.id,d.on_day)e where d.on_day<today and e.gap is not null and t.gap is null),
    'monthly_due',switch<=today and a.staff_id is not null and not exists(select 1 from workforce.pto_days d where d.staff_id=p.id)and workforce.pto_monthly_due(p.id),
    'available',(select coalesce(sum(l.hours),0)from workforce.leave_ledger l where l.staff_id=p.id and l.kind='PTO'),
    'departure',(select jsonb_build_object('id',s.id,'separated_on',s.separated_on,'booked_after',exists(select 1 from workforce.leave_requests r where r.staff_id=p.id and r.kind='PTO'and r.status='APPROVED'and r.ends_on>s.separated_on))
     from workforce.sick_separations s where s.staff_id=p.id and s.rehired_on is null))||workforce.pto_limit(p.id,t.cap)order by p.full_name),'[]')
   from public.profiles p left join workforce.leave_accounts a on a.staff_id=p.id and a.kind='PTO'
   cross join lateral workforce.pto_terms(p.id,greatest(today,switch))t where p.is_active or a.staff_id is not null));
end$$;

-- Copied from 20261227180100. The changes date and label hourly PTO postings and PTO payouts.
create or replace function workforce.leave_entries(p_staff uuid,p_kind text)returns table(id uuid,happened_on date,category text,hours numeric,note text,posted_at timestamptz)
language sql stable security definer set search_path=pg_catalog as $$
 select l.id,
  case when sp.kind='LAPSED'then make_date(sp.benefit_year,12,31)
   when sp.kind='EARNED'then sp.last_day
   when pp.ledger_id is not null then pp.last_day
   when l.source_key like 'accrual:%'then(substring(l.source_key from 46 for 10)::date+interval'1 month'-interval'1 day')::date
   when l.source_key like 'opening:%'then a.enrolled_on
   when r.id is not null then r.starts_on
   when l.source_key like 'sick-separation:%'then s.separated_on
   when ps.id is not null then ps.separated_on
   when l.source_key like 'sick-rehire:%'then s.rehired_on
   else(l.created_at at time zone'America/Denver')::date end,
  case when sp.kind is not null then sp.kind
   when pp.ledger_id is not null or l.source_key like 'accrual:%'then'EARNED'
   when l.source_key like 'opening:%'then'OPENING'
   when r.id is not null then'USED'
   when ps.id is not null or l.source_key like 'sick-separation:%'then'SEPARATION'
   when l.source_key like 'sick-rehire:%'then'REHIRE'
   else'ADJUSTED'end,
  l.hours,l.note,l.created_at
 from workforce.leave_ledger l
 left join workforce.sick_postings sp on sp.ledger_id=l.id
 left join workforce.pto_postings pp on pp.ledger_id=l.id
 left join workforce.pto_payouts po on po.ledger_id=l.id left join workforce.sick_separations ps on ps.id=po.separation_id
 left join workforce.leave_accounts a on a.staff_id=l.staff_id and a.kind=l.kind
 left join workforce.leave_requests r on l.source_key in('leave:'||r.id,'cancel:'||r.id)and r.staff_id=l.staff_id
 left join workforce.sick_separations s on l.source_key in('sick-separation:'||s.id,'sick-rehire:'||s.id)
 where l.staff_id=p_staff and l.kind=p_kind
$$;

-- Copied from 20261227180100. The change adds the pto section.
create or replace function public.workforce_leave_statement(p_staff uuid default null,p_year integer default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a);s uuid:=coalesce(p_staff,a);today date:=(now()at time zone'America/Denver')::date;
 this_year integer:=extract(year from today);y integer:=coalesce(p_year,this_year);opens date;closes date;switch date:=(select min(effective_from)from workforce.pto_rules);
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
  -- Rate and limit on the last day shown. Before the switch date, what will apply on that date.
  'pto',(select jsonb_build_object('switch_on',switch,'group',g.name,'rate',t.rate,'cap',t.cap,'earns',t.basis is not null,'needs_setup',t.gap is not null,
    'normal_week',coalesce(t.basis='NORMAL_WEEK',false),'overtime_counts',coalesce(t.basis<>'NO_OVERTIME',false),'week_40',coalesce((select r.overtime='WEEK_40'from workforce.pto_rules r where r.effective_from<=greatest(today,switch)order by r.effective_from desc limit 1),false),'usable_from',case when workforce.pto_usable_from(s)>today then workforce.pto_usable_from(s)end,
    'counted_hours',(select coalesce(sum(d.hours),0)from workforce.pto_days d where d.staff_id=s and d.work_day between opens and make_date(y,12,31)))||workforce.pto_limit(s,t.cap)
   from workforce.pto_terms(s,greatest(switch,least(today,make_date(y,12,31))))t left join workforce.pto_groups g on g.id=t.group_id
   where switch<=make_date(y,12,31)or(y=this_year and switch is not null)),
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

revoke all on function workforce.guard_pto_policy(),workforce.guard_pto_ledger(),workforce.pto_usable_from(uuid),workforce.guard_pto_waiting(),workforce.pto_terms(uuid,date),
 workforce.pto_counted_terms(date),workforce.pto_events(uuid),workforce.pto_monthly_due(uuid),workforce.post_pto(uuid,date),workforce.run_pto(date),workforce.pto_limit(uuid,numeric)
 from public,anon,authenticated,service_role;
revoke all on function public.workforce_pto_toggle(boolean),public.workforce_pto_run(),public.workforce_pto_command(text,uuid,jsonb),public.workforce_pto_setup()from public,anon,authenticated,service_role;
grant execute on function public.workforce_pto_toggle(boolean),public.workforce_pto_run(),public.workforce_pto_command(text,uuid,jsonb),public.workforce_pto_setup()to authenticated;
commit;
