-- Colorado time rules: wage standards, employment types, breaks and one server calculation of hours.
-- Sources: COMPS Order #41, 7 CCR 1103-1 (adopted 2026-11-11, effective 2027-01-01), which publishes only amended
-- rules; Rules 4.1.2-4.2 and 5 are quoted from COMPS Order #40. 2027 PAY CALC Order, 7 CCR 1103-14.
begin;

-- 1. Wage standards. Each row ends on a date: a new year without a published value fails instead of reusing the old one.
create table workforce.wage_standards(
 effective_from date primary key, effective_until date not null,
 boulder_cents integer not null check(boulder_cents between 1 and 100000), boulder_source text not null check(length(boulder_source)between 1 and 300),
 colorado_cents integer not null check(colorado_cents between 1 and 100000), colorado_source text not null check(length(colorado_source)between 1 and 300),
 exempt_weekly_cents integer check(exempt_weekly_cents between 1 and 10000000), exempt_source text check(length(exempt_source)between 1 and 300),
 version integer not null default 1, updated_by uuid, updated_at timestamptz not null default now(),
 check(effective_until>=effective_from), check((exempt_weekly_cents is null)=(exempt_source is null))
);
insert into workforce.wage_standards(effective_from,effective_until,boulder_cents,boulder_source,colorado_cents,colorado_source,exempt_weekly_cents,exempt_source)values
 ('2026-01-01','2026-12-31',1682,'City of Boulder local minimum wage, 2026',1516,'Colorado 2026 PAY CALC Order, 7 CCR 1103-14',111123,'Colorado 2026 PAY CALC Order, 7 CCR 1103-14, row E'),
 ('2027-01-01','2027-12-31',1817,'City of Boulder local minimum wage, 2027',1571,'Colorado 2027 PAY CALC Order, 7 CCR 1103-14',115123,'Colorado 2027 PAY CALC Order, 7 CCR 1103-14, row E');

create function workforce.minimum_wage_cents(p_on date)returns integer language plpgsql stable security definer set search_path=pg_catalog as $$
declare n integer;begin
 -- The clinic is inside Boulder city limits; the higher of the local and state minimum applies.
 select greatest(boulder_cents,colorado_cents)into n from workforce.wage_standards where p_on between effective_from and effective_until;
 if n is null then raise exception 'Minimum wage needs setup for %',coalesce(p_on::text,'a missing date')using errcode='22023';end if;
 return n;
end$$;
create function workforce.exempt_weekly_cents(p_on date)returns integer language plpgsql stable security definer set search_path=pg_catalog as $$
declare n integer;begin
 select exempt_weekly_cents into n from workforce.wage_standards where p_on between effective_from and effective_until;
 if n is null then raise exception 'Exempt salary minimum needs setup for %',coalesce(p_on::text,'a missing date')using errcode='22023';end if;
 return n;
end$$;

-- 2. Employment types.
create table workforce.employment_types(
 staff_id uuid not null references public.profiles(id), effective_from date not null,
 kind text not null check(kind in('HOURLY','SALARIED_NONEXEMPT','SALARIED_EXEMPT','OWNER')),
 version integer not null default 1, updated_by uuid, updated_at timestamptz not null default now(), primary key(staff_id,effective_from)
);
create function workforce.employment_type(p_staff uuid,p_on date)returns text language sql stable security definer set search_path=pg_catalog as $$
 select kind from workforce.employment_types where staff_id=p_staff and effective_from<=p_on order by effective_from desc limit 1
$$;

-- 6a. Pay floor. A salary is tested per week (52 weeks); non-exempt salaries assume a 40-hour week.
create function workforce.require_legal_rate(p_kind text,p_on date,p_basis text,p_cents integer)returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if p_kind='OWNER'or(p_kind is null and p_basis<>'HOURLY')then return;end if;
 if p_kind='SALARIED_EXEMPT'then
  -- Rule 2.5.1: the exemption needs a salary at or above the PAY CALC Order level.
  if p_basis<>'ANNUAL_SALARY'then raise exception 'Exempt staff must be paid a salary'using errcode='23514';end if;
  if p_cents/52.0<workforce.exempt_weekly_cents(p_on)then raise exception 'Salary is below the exempt minimum of $% a week on %',to_char(workforce.exempt_weekly_cents(p_on)/100.0,'FM999990.00'),p_on using errcode='23514';end if;
 elsif(case when p_basis='HOURLY'then p_cents::numeric else p_cents/2080.0 end)<workforce.minimum_wage_cents(p_on)then
  raise exception 'Pay rate is below the minimum wage of $% an hour on %',to_char(workforce.minimum_wage_cents(p_on)/100.0,'FM999990.00'),p_on using errcode='23514';
 end if;
end$$;
create function workforce.check_pay_rate()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 perform workforce.require_legal_rate(workforce.employment_type(new.staff_id,new.effective_on),new.effective_on,new.basis,new.amount_cents);
 return new;
end$$;
create trigger workforce_pay_rate_floor before insert or update on workforce.pay_rates for each row execute function workforce.check_pay_rate();
-- Changing the type must not turn an already saved rate into an illegal one.
create function workforce.check_employment_type()returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare r record;stop_on date;begin
 select min(effective_from)into stop_on from workforce.employment_types where staff_id=new.staff_id and effective_from>new.effective_from;
 for r in select p.effective_on,p.basis,p.amount_cents from workforce.pay_rates p where p.staff_id=new.staff_id and p.effective_on<coalesce(stop_on,'infinity')
  and p.effective_on>=coalesce((select max(q.effective_on)from workforce.pay_rates q where q.staff_id=new.staff_id and q.effective_on<=new.effective_from),'-infinity')loop
  begin perform workforce.require_legal_rate(new.kind,greatest(r.effective_on,new.effective_from),r.basis,r.amount_cents);
  exception when check_violation then raise exception 'The saved pay rate does not meet the minimum for this employment type. Ask a pay manager to save a new rate first'using errcode='23514';end;
 end loop;
 return new;
end$$;
create trigger workforce_employment_type_floor before insert or update on workforce.employment_types for each row execute function workforce.check_employment_type();

-- 3. Breaks. A missed rest is a report at one moment; a meal is an interval, open until it ends.
create table workforce.breaks(
 id uuid primary key, staff_id uuid not null references public.profiles(id),
 entry_id uuid not null references public.time_entries(id) on delete cascade,
 kind text not null check(kind in('MEAL','MISSED_REST')), starts_at timestamptz not null, ends_at timestamptz,
 version integer not null default 1, created_by uuid, created_at timestamptz not null default now(),
 check(ends_at is null or ends_at>starts_at or(kind='MISSED_REST'and ends_at=starts_at))
);
create index breaks_entry on workforce.breaks(entry_id);
create unique index breaks_one_open_meal on workforce.breaks(staff_id)where kind='MEAL'and ends_at is null;
create function workforce.check_break()returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare e public.time_entries;tick interval:=interval'1 microsecond';begin
 if tg_op<>'INSERT'then
  -- An administrator deleting the whole entry removes its breaks; finalized copies live in the period snapshots.
  if tg_op='DELETE'and not exists(select 1 from public.time_entries where id=old.entry_id)then return old;end if;
  perform workforce.require_open_interval(old.starts_at,greatest(coalesce(old.ends_at,old.starts_at),old.starts_at+tick));
  if tg_op='DELETE'then return old;end if;
 end if;
 select * into e from public.time_entries where id=new.entry_id;
 if e.id is null or e.staff_id<>new.staff_id then raise exception 'The break must belong to this employee''s time entry'using errcode='42501';end if;
 if new.starts_at<e.clock_in_at or coalesce(new.ends_at,new.starts_at)>coalesce(e.clock_out_at,'infinity')then raise exception 'The break must be inside its time entry'using errcode='22023';end if;
 if greatest(new.starts_at,new.ends_at)>clock_timestamp()then raise exception 'A break cannot be in the future'using errcode='22023';end if;
 if new.kind='MEAL'and exists(select 1 from workforce.breaks b where b.staff_id=new.staff_id and b.id<>new.id and b.kind='MEAL'
  and tstzrange(b.starts_at,coalesce(b.ends_at,'infinity'))&&tstzrange(new.starts_at,coalesce(new.ends_at,'infinity')))then raise exception 'This meal overlaps another meal'using errcode='PT409';end if;
 perform workforce.require_open_interval(new.starts_at,greatest(coalesce(new.ends_at,new.starts_at),new.starts_at+tick));
 return new;
end$$;
create trigger workforce_break_guard before insert or update or delete on workforce.breaks for each row execute function workforce.check_break();

do $$declare n text;begin foreach n in array array['wage_standards','employment_types','breaks']loop
 execute format('alter table workforce.%I enable row level security',n);execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
end loop;end$$;

-- Approvals compare this value, so any break change cancels an approval. Without breaks the value is unchanged.
-- Breaks after the period end are left out, so a shared overnight shift cannot disturb a finalized period.
create or replace function workforce.time_fingerprint(a uuid,f date,t date) returns text language sql stable security definer set search_path=pg_catalog as $$
 with e as(select * from public.time_entries e where e.staff_id=a and e.clock_in_at<((t+1)::timestamp at time zone 'America/Denver')
  and coalesce(e.clock_out_at,'infinity')>(f::timestamp at time zone 'America/Denver'))
 select md5(coalesce((select string_agg(e.id::text||e.clock_in_at::text||coalesce(e.clock_out_at::text,'OPEN')||coalesce(e.note,''),'|' order by e.id)from e),'')
  ||coalesce((select'#breaks#'||string_agg(concat_ws(',',b.id,b.kind,extract(epoch from b.starts_at),coalesce(extract(epoch from b.ends_at)::text,'OPEN')),'|'order by b.id)
   from workforce.breaks b join e on e.id=b.entry_id where b.starts_at<((t+1)::timestamp at time zone 'America/Denver')),''))
$$;

-- 6b. Nobody approves their own time, and an unfinished meal cannot be submitted.
create function workforce.check_time_approval()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if new.approved_by=new.staff_id then raise exception 'You cannot approve your own time. Ask another manager'using errcode='42501';end if;
 if exists(select 1 from workforce.breaks b join workforce.periods p on p.id=new.period_id where b.staff_id=new.staff_id and b.kind='MEAL'and b.ends_at is null
  and b.starts_at<((p.ends_on+1)::timestamp at time zone'America/Denver'))then raise exception 'End the open meal before submitting or approving time'using errcode='PT409';end if;
 return new;
end$$;
create trigger workforce_time_approval_guard before insert or update on workforce.time_approvals for each row execute function workforce.check_time_approval();

-- 5. Freeze breaks with the time snapshot when a period closes. Same entry range as time_snapshot.
alter table workforce.periods add column break_snapshot jsonb;
create function workforce.capture_period_breaks()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if new.state='CLOSED'and old.state='OPEN'then
  new.break_snapshot:=(select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'staff_id',b.staff_id,'entry_id',b.entry_id,'kind',b.kind,'starts_at',b.starts_at,'ends_at',b.ends_at)order by b.id),'[]')
   from workforce.breaks b join public.time_entries e on e.id=b.entry_id where e.clock_in_at<((new.ends_on+1)::timestamp at time zone'America/Denver')and e.clock_out_at>((new.starts_on-7)::timestamp at time zone'America/Denver'));
 end if;return new;
end$$;
create trigger workforce_period_breaks before update on workforce.periods for each row execute function workforce.capture_period_breaks();

-- 4. The one calculation of hours.
-- Rule 4.1.1: overtime is work past 40 hours a workweek, 12 a workday, or 12 consecutive hours whatever the workday.
-- Rule 4.1.5: meals may be subtracted from the 12 consecutive hours only if they meet Rule 5.1 (at least 30 minutes,
--  duty free). So a qualifying meal is not counted but does not restart the count; a shorter meal is paid work time.
-- The Order does not say how long a clock-out must last to end a run. A clock-out of 60 minutes or less is treated as
--  a meal taken off the clock: it is unpaid, and the count carries on. Anything longer starts a new run.
-- Rule 1.12/1.13: workday is the Denver calendar day; workweek starts Sunday. Hours are elapsed time, so daylight saving
--  days have 23 or 25 hours. Each hour past a daily or consecutive limit is taken once, then the weekly limit applies to
--  the remaining hours. No type on file is treated as overtime-eligible.
-- Rules 5.2.3 and 5.2.4: a missed 10-minute rest extends the shift by 10 minutes and counts as time worked for overtime.
--  CDLE INFO #4 (2025-09-15), Example 9 and footnote 20: 12 hours with 3 missed rests owes 30 minutes, all at 1.5x.
--  So these minutes are added to the day and are already inside regular_hours or overtime_hours; rest_premium_hours only
--  shows how much. worked_hours is clock time without them. INFO #4 names the 40 and 12-a-day limits but is silent on 12
--  consecutive hours; they count there too, the reading that cannot underpay. Example 6(A): exempt staff are not owed them.
create function workforce.classify_time(p_entries jsonb,p_breaks jsonb,p_from date,p_until date)
 returns table(staff_id uuid,work_day date,week_start date,worked_hours numeric,regular_hours numeric,overtime_hours numeric,rest_premium_hours numeric)
 language plpgsql stable security definer set search_path=pg_catalog as $$
#variable_conflict use_column
begin
 if p_from is null or p_until is null or p_until<p_from then raise exception 'Choose a valid date range'using errcode='22023';end if;
 if p_entries is null then raise exception 'Time entries are required'using errcode='22023';end if;
 return query
 with entry as(
  select e.id,e.staff_id,tstzrange(e.clock_in_at,e.clock_out_at)span from jsonb_to_recordset(p_entries)as e(id uuid,staff_id uuid,clock_in_at timestamptz,clock_out_at timestamptz)where e.clock_out_at>e.clock_in_at
 ),brk as(
  select b.* from jsonb_to_recordset(p_breaks)as b(staff_id uuid,entry_id uuid,kind text,starts_at timestamptz,ends_at timestamptz)
 ),meal as(
  select b.staff_id,range_agg(tstzrange(b.starts_at,b.ends_at))off_duty from brk b where b.kind='MEAL'and b.ends_at-b.starts_at>=interval'30 minutes'group by b.staff_id
 ),shift as( -- range_agg joins touching or overlapping entries, so no minute can be counted twice
  select q.staff_id,s.span from(select e.staff_id,range_agg(e.span)spans from entry e group by e.staff_id)q cross join lateral unnest(q.spans)as s(span)
 ),marked as(
  select s.*,case when lower(s.span)-lag(upper(s.span))over(partition by s.staff_id order by s.span)<=interval'60 minutes'then 0 else 1 end new_run from shift s
 ),run as(
  select m.*,sum(m.new_run)over(partition by m.staff_id order by m.span)run_no from marked m
 ),piece as(
  select r.staff_id,r.run_no,p.span from run r left join meal m on m.staff_id=r.staff_id cross join lateral unnest(tstzmultirange(r.span)-coalesce(m.off_duty,'{}'::tstzmultirange))as p(span)
 ),part as( -- split at Denver midnight
  select q.staff_id,q.run_no,q.first_day+n as on_day,greatest(lower(q.span),(q.first_day+n)::timestamp at time zone'America/Denver')starts,least(upper(q.span),(q.first_day+n+1)::timestamp at time zone'America/Denver')ends
  from(select p.*,(lower(p.span)at time zone'America/Denver')::date first_day,((upper(p.span)-interval'1 microsecond')at time zone'America/Denver')::date last_day from piece p)q cross join lateral generate_series(0,q.last_day-q.first_day)n
 ),timed as(
  select p.*,extract(epoch from p.ends-p.starts)clock_secs from part p
 ),rest as( -- each missed rest extends the part of its own shift it was reported in
  select b.staff_id,x.starts,count(*)*600 secs from brk b join entry e on e.id=b.entry_id and e.staff_id=b.staff_id
   cross join lateral(select p.starts from part p where p.staff_id=b.staff_id and p.starts<upper(e.span)and p.ends>lower(e.span)
    order by p.on_day=(b.starts_at at time zone'America/Denver')::date desc,p.starts<=b.starts_at desc,case when p.starts<=b.starts_at then b.starts_at-p.starts else p.starts-b.starts_at end limit 1)x
   where b.kind='MISSED_REST'group by 1,2
 ),extended as(
  select t.*,coalesce(r.secs,0)rest_secs,t.clock_secs+coalesce(r.secs,0)secs from timed t left join rest r on r.staff_id=t.staff_id and r.starts=t.starts
 ),counted as(
  select t.*,sum(t.secs)over(partition by t.staff_id,t.on_day order by t.starts)day_secs,sum(t.secs)over(partition by t.staff_id,t.run_no order by t.starts)run_secs from extended t
 ),daily as( -- both excesses are the tail of the same part, so the larger tail is their union
  select c.staff_id,c.on_day,sum(c.clock_secs)clock_secs,sum(c.rest_secs)rest_secs,sum(c.secs)secs,sum(least(c.secs,greatest(0,c.day_secs-43200,c.run_secs-43200)))extra from counted c group by c.staff_id,c.on_day
 ),weekly as(
  select d.*,coalesce(sum(d.secs-d.extra)over(partition by d.staff_id,d.on_day-extract(dow from d.on_day)::integer order by d.on_day rows between unbounded preceding and 1 preceding),0)prior from daily d
 ),merged as(
  select w.*,w.extra+greatest(0,least(w.secs-w.extra,w.prior+w.secs-w.extra-144000))over_secs from weekly w
 ),typed as( -- Rule 2.2: exempt staff and owners have no overtime or rest-period pay
  select m.*,coalesce(workforce.employment_type(m.staff_id,m.on_day)in('SALARIED_EXEMPT','OWNER'),false)exempt from merged m where m.on_day between p_from and p_until
 ),paid as(select t.staff_id,t.on_day,t.clock_secs/3600.0 worked,case when t.exempt then 0 else t.over_secs/3600.0 end extra,case when t.exempt then 0 else t.rest_secs/3600.0 end rest from typed t)
 select p.staff_id,p.on_day,p.on_day-extract(dow from p.on_day)::integer,p.worked,p.worked+p.rest-p.extra,p.extra,p.rest from paid p order by p.staff_id,p.on_day;
end$$;
create function workforce.live_time(p_staff uuid,p_from date,p_until date)
 returns table(staff_id uuid,work_day date,week_start date,worked_hours numeric,regular_hours numeric,overtime_hours numeric,rest_premium_hours numeric)
 language plpgsql stable security definer set search_path=pg_catalog as $$
#variable_conflict use_column
declare entries jsonb;breaks jsonb;
begin
 if p_from is null or p_until is null or p_until<p_from then raise exception 'Choose a valid date range'using errcode='22023';end if;
 -- Start two days before the workweek so a run that began before it is counted from its true start.
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'staff_id',e.staff_id,'clock_in_at',e.clock_in_at,'clock_out_at',e.clock_out_at)),'[]')into entries from public.time_entries e
  where(p_staff is null or e.staff_id=p_staff)and e.clock_in_at<((p_until+1)::timestamp at time zone'America/Denver')and e.clock_out_at>((p_from-extract(dow from p_from)::integer-2)::timestamp at time zone'America/Denver');
 select coalesce(jsonb_agg(to_jsonb(b)),'[]')into breaks from workforce.breaks b where b.entry_id in(select(x->>'id')::uuid from jsonb_array_elements(entries)x);
 return query select * from workforce.classify_time(entries,breaks,p_from,p_until);
end$$;

-- 7. Public RPCs.
-- Rule 5.2: one paid 10-minute rest for each 4 hours or major fraction.
create function workforce.rest_breaks_due(p_hours numeric)returns integer language sql immutable security definer set search_path=pg_catalog as $$
 select case when p_hours<=2 then 0 else least(6,ceil((p_hours-2)/4))::integer end
$$;
create function workforce.entry_hours(p_entry uuid)returns numeric language sql stable security definer set search_path=pg_catalog as $$
 select greatest(0,extract(epoch from coalesce(e.clock_out_at,clock_timestamp())-e.clock_in_at)-coalesce((select sum(extract(epoch from b.ends_at-b.starts_at))from workforce.breaks b where b.entry_id=e.id and b.kind='MEAL'and b.ends_at-b.starts_at>=interval'30 minutes'),0))/3600
 from public.time_entries e where e.id=p_entry
$$;
-- The caller's own current shift, or one that ended in the last 36 hours, for the time clock.
create function public.workforce_break_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();e public.time_entries;
begin
 select t.* into e from public.time_entries t where t.staff_id=a and(t.clock_out_at is null or t.clock_out_at>now()-interval'36 hours'
  or exists(select 1 from workforce.breaks b where b.entry_id=t.id and b.kind='MEAL'and b.ends_at is null))
  order by exists(select 1 from workforce.breaks b where b.entry_id=t.id and b.kind='MEAL'and b.ends_at is null)desc,t.clock_out_at is null desc,t.clock_in_at desc limit 1;
 if e.id is null then return jsonb_build_object('entry',null,'breaks','[]'::jsonb,'rest_due',0);end if;
 return jsonb_build_object('entry',jsonb_build_object('id',e.id,'clock_in_at',e.clock_in_at,'clock_out_at',e.clock_out_at),
  'breaks',(select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'staff_id',b.staff_id,'entry_id',b.entry_id,'kind',b.kind,'starts_at',b.starts_at,'ends_at',b.ends_at,'version',b.version)order by b.starts_at),'[]')from workforce.breaks b where b.entry_id=e.id),
  'rest_due',workforce.rest_breaks_due(workforce.entry_hours(e.id)));
end$$;
-- Hours and breaks for a date range: managers see everyone, staff see only themselves.
create function public.workforce_hours_read(p_from date,p_until date)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a);f timestamptz;t timestamptz;
begin
 if p_from is null or p_until is null or p_until<p_from or p_until-p_from>366 then raise exception 'Use a date range of at most one year'using errcode='22023';end if;
 f:=p_from::timestamp at time zone'America/Denver';t:=(p_until+1)::timestamp at time zone'America/Denver';
 return jsonb_build_object(
  'hours',(select coalesce(jsonb_agg(to_jsonb(h)order by h.staff_id,h.work_day),'[]')from workforce.live_time(case when m then null else a end,p_from,p_until)h),
  'open',(select coalesce(jsonb_agg(distinct e.staff_id),'[]')from public.time_entries e where(m or e.staff_id=a)and e.clock_out_at is null and e.clock_in_at<t),
  'needs_type',(select coalesce(jsonb_agg(distinct e.staff_id),'[]')from public.time_entries e where(m or e.staff_id=a)and e.clock_in_at<t and coalesce(e.clock_out_at,'infinity')>f and workforce.employment_type(e.staff_id,least(p_until,(now()at time zone'America/Denver')::date))is null),
  'breaks',(select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'staff_id',b.staff_id,'entry_id',b.entry_id,'kind',b.kind,'starts_at',b.starts_at,'ends_at',b.ends_at,'version',b.version,
   'outside_entry',b.starts_at<e.clock_in_at or coalesce(b.ends_at,b.starts_at)>coalesce(e.clock_out_at,'infinity'))order by b.starts_at desc),'[]')
   from workforce.breaks b join public.time_entries e on e.id=b.entry_id where(m or b.staff_id=a)and b.starts_at<t and coalesce(b.ends_at,b.starts_at)>=f));
end$$;
create function public.workforce_break_command(p_action text,p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();s uuid;e public.time_entries;b workforce.breaks;n timestamptz;prior workforce.mutation_receipts;creates boolean;
begin
 if p_action is null or p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000 then raise exception 'Invalid request';end if;
 if p_action in('correct','remove')then perform workforce.require_manager();
 elsif p_action not in('start_meal','end_meal','report_missed_rest')then raise exception 'Unknown break action';end if;
 creates:=p_action in('start_meal','report_missed_rest')or(p_action='correct'and p_data->>'version'is null);
 -- Lock the employee before the shared time lock, as the clock and workforce commands do.
 if creates then select staff_id into s from public.time_entries where id=(p_data->>'entry_id')::uuid;
 else select staff_id into s from workforce.breaks where id=p_id;end if;
 perform 1 from public.profiles where id=coalesce(s,a)for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 if creates then
  select * into prior from workforce.mutation_receipts where area='breaks'and action=p_action and id=p_id;
  if found then
   if prior.actor<>a or prior.payload_hash<>md5(p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
   return jsonb_build_object('id',p_id,'action',p_action);
  end if;
  select * into e from public.time_entries where id=(p_data->>'entry_id')::uuid;
 else
  select * into b from workforce.breaks where id=p_id for update;
  select * into e from public.time_entries where id=b.entry_id;
 end if;
 if p_action in('start_meal','end_meal','report_missed_rest')and e.staff_id is distinct from a then raise exception 'You can only change breaks on your own time entry'using errcode='42501';end if;
 if e.id is null then raise exception 'Time entry or break not found';end if;
 n:=clock_timestamp();
 case p_action
 when 'start_meal' then
  if e.clock_out_at is not null then raise exception 'Clock in before starting a meal'using errcode='PT409';end if;
  if exists(select 1 from workforce.breaks where staff_id=a and kind='MEAL'and ends_at is null)then raise exception 'A meal is already in progress'using errcode='PT409';end if;
  insert into workforce.breaks(id,staff_id,entry_id,kind,starts_at,created_by)values(p_id,a,e.id,'MEAL',n,a);
 when 'end_meal' then
  if b.kind<>'MEAL'then raise exception 'Meal not found';end if;
  -- A repeated tap is harmless. A meal left open at clock-out ends with the shift.
  if b.ends_at is not null then return jsonb_build_object('id',p_id,'action',p_action);end if;
  if e.clock_out_at<=b.starts_at then raise exception 'The shift ended before this meal. Ask a manager to correct it'using errcode='PT409';end if;
  update workforce.breaks set ends_at=least(n,coalesce(e.clock_out_at,n)),version=version+1 where id=p_id;
 when 'report_missed_rest' then
  if(select count(*)from workforce.breaks where entry_id=e.id and kind='MISSED_REST')>=workforce.rest_breaks_due(workforce.entry_hours(e.id))then raise exception 'No more paid rest breaks are due for this shift yet'using errcode='PT409';end if;
  n:=greatest(e.clock_in_at,least(n,e.clock_out_at-interval'1 microsecond'));
  insert into workforce.breaks(id,staff_id,entry_id,kind,starts_at,ends_at,created_by)values(p_id,a,e.id,'MISSED_REST',n,n,a);
 when 'correct' then
  if length(coalesce(trim(p_data->>'reason'),''))not between 1 and 1000 then raise exception 'Give a reason for this change';end if;
  if p_data->>'kind'='MEAL'and p_data->>'ends_at'is null then raise exception 'Enter when the meal ended';end if;
  if creates then
   insert into workforce.breaks(id,staff_id,entry_id,kind,starts_at,ends_at,created_by)values(p_id,e.staff_id,e.id,p_data->>'kind',(p_data->>'starts_at')::timestamptz,
    case when p_data->>'kind'='MEAL'then(p_data->>'ends_at')::timestamptz else(p_data->>'starts_at')::timestamptz end,a);
  else
   update workforce.breaks set kind=p_data->>'kind',starts_at=(p_data->>'starts_at')::timestamptz,ends_at=case when p_data->>'kind'='MEAL'then(p_data->>'ends_at')::timestamptz else(p_data->>'starts_at')::timestamptz end,version=version+1
    where id=p_id and version=(p_data->>'version')::integer;
   if not found then raise exception 'This break changed; refresh before saving'using errcode='PT409';end if;
  end if;
 when 'remove' then
  if length(coalesce(trim(p_data->>'reason'),''))not between 1 and 1000 then raise exception 'Give a reason for this change';end if;
  delete from workforce.breaks where id=p_id and version=(p_data->>'version')::integer;
  if not found then raise exception 'This break changed; refresh before saving'using errcode='PT409';end if;
 end case;
 if creates then insert into workforce.mutation_receipts values('breaks',p_action,p_id,a,md5(p_data::text));end if;
 insert into workforce.audit(actor,action,subject,details)values(a,'break:'||p_action,p_id,jsonb_strip_nulls(jsonb_build_object('staff_id',e.staff_id,'reason',p_data->>'reason','before',case when b.id is not null then to_jsonb(b)end,'after',(select to_jsonb(x)from workforce.breaks x where x.id=p_id))));
 return jsonb_build_object('id',p_id,'action',p_action);
end$$;
create function public.workforce_time_rules_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();
begin
 if not workforce.can_manage(a)then perform workforce.require_manager(true);end if;
 return jsonb_build_object('today',(now()at time zone'America/Denver')::date,
  'standards',(select coalesce(jsonb_agg(to_jsonb(w)-'updated_by'-'updated_at'order by w.effective_from desc),'[]')from workforce.wage_standards w),
  'types',(select coalesce(jsonb_agg(to_jsonb(t)-'updated_by'-'updated_at'order by t.staff_id,t.effective_from desc),'[]')from workforce.employment_types t),
  'staff',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',coalesce(p.full_name,'Staff'),'current',workforce.employment_type(p.id,(now()at time zone'America/Denver')::date))order by p.full_name),'[]')from public.profiles p where p.is_active));
end$$;
create function public.workforce_time_rules_command(p_action text,p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_manager();s uuid;f date;t date;v integer;last_closed date;was jsonb;prior workforce.mutation_receipts;
begin
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000 then raise exception 'Invalid request';end if;
 perform 1 from public.profiles order by id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 select * into prior from workforce.mutation_receipts where area='time_rules'and action=p_action and id=p_id;
 if found then
  if prior.actor<>a or prior.payload_hash<>md5(p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action',p_action);
 end if;
 f:=(p_data->>'effective_from')::date;v:=(p_data->>'version')::integer;
 if f is null then raise exception 'Choose a start date';end if;
 case p_action
 when 'wage_standard' then
  t:=(p_data->>'effective_until')::date;
  select to_jsonb(w)into was from workforce.wage_standards w where effective_from=f;
  if(was->>'version')::integer is distinct from v then raise exception 'Wage standards changed; refresh before saving'using errcode='PT409';end if;
  if exists(select 1 from workforce.wage_standards where effective_from<>f and effective_from<=t and effective_until>=f)then raise exception 'These dates overlap another wage standard'using errcode='22023';end if;
  insert into workforce.wage_standards(effective_from,effective_until,boulder_cents,boulder_source,colorado_cents,colorado_source,exempt_weekly_cents,exempt_source,updated_by)
   values(f,t,(p_data->>'boulder_cents')::integer,p_data->>'boulder_source',(p_data->>'colorado_cents')::integer,p_data->>'colorado_source',(p_data->>'exempt_weekly_cents')::integer,nullif(p_data->>'exempt_source',''),a)
   on conflict(effective_from)do update set effective_until=excluded.effective_until,boulder_cents=excluded.boulder_cents,boulder_source=excluded.boulder_source,colorado_cents=excluded.colorado_cents,colorado_source=excluded.colorado_source,
    exempt_weekly_cents=excluded.exempt_weekly_cents,exempt_source=excluded.exempt_source,version=workforce.wage_standards.version+1,updated_by=a,updated_at=now();
 when 'employment_type' then
  s:=(p_data->>'staff_id')::uuid;
  select to_jsonb(x)into was from workforce.employment_types x where staff_id=s and effective_from=f;
  if(was->>'version')::integer is distinct from v then raise exception 'Employment type changed; refresh before saving'using errcode='PT409';end if;
  -- Overtime is settled by workweek, so a later change starts on a Sunday. The first type may start on any date.
  if exists(select 1 from(select d,min(d)over()first_day from(select effective_from d from workforce.employment_types where staff_id=s union select f)u)q where d>first_day and extract(dow from d)<>0)then raise exception 'A change of employment type must start on a Sunday'using errcode='22023';end if;
  select max(ends_on)into last_closed from workforce.periods where state='CLOSED'and ends_on>=f;
  if last_closed is not null then raise exception 'Time is finalized through %. Choose a later start date',last_closed using errcode='PT409';end if;
  insert into workforce.employment_types(staff_id,effective_from,kind,updated_by)values(s,f,p_data->>'kind',a)
   on conflict(staff_id,effective_from)do update set kind=excluded.kind,version=workforce.employment_types.version+1,updated_by=a,updated_at=now();
 else raise exception 'Unknown time rules action';end case;
 insert into workforce.mutation_receipts values('time_rules',p_action,p_id,a,md5(p_data::text));
 insert into workforce.audit(actor,action,subject,details)values(a,'time_rules:'||p_action,coalesce(s,p_id),jsonb_strip_nulls(jsonb_build_object('before',was,'after',p_data)));
 return jsonb_build_object('id',p_id,'action',p_action);
end$$;

-- Copied from 20261223100000. The only change hides break_snapshot, which holds everyone's breaks.
create or replace function public.workforce_read(p_from date,p_until date) returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor(); m boolean:=workforce.can_manage(a); result jsonb;
begin
 if p_from is null or p_until is null or p_until<p_from or p_until-p_from>366 then raise exception 'Use a date range of at most one year';end if;
 select jsonb_build_object(
 'can_manage',m,'job_active',workforce.job_state(),'can_pay',workforce.can_manage(a,true),'can_assign',public.has_role(a,'ADMIN'),
 'settings',(select to_jsonb(s)-'updated_by' from workforce.settings s),
 'staff',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name) order by p.full_name),'[]') from public.profiles p where p.is_active),
 'access',case when public.has_role(a,'ADMIN') then(select coalesce(jsonb_agg(to_jsonb(x)),'[]')from workforce.access x)else '[]'::jsonb end,
 'policies',(select coalesce(jsonb_agg(to_jsonb(p)),'[]')from workforce.leave_policies p),
 'balances',(select coalesce(jsonb_agg(to_jsonb(b)),'[]')from(select x.staff_id,x.kind,coalesce(sum(l.hours),0) hours from workforce.leave_accounts x left join workforce.leave_ledger l on l.staff_id=x.staff_id and l.kind=x.kind where m or x.staff_id=a group by x.staff_id,x.kind)b),
 'requests',(select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc),'[]')from workforce.leave_requests r where (m or r.staff_id=a) and r.starts_on<=p_until and r.ends_on>=p_from),
 'off',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'staff_id',r.staff_id,'starts_on',r.starts_on,'ends_on',r.ends_on)),'[]')from workforce.leave_requests r where r.status='APPROVED' and r.starts_on<=p_until and r.ends_on>=p_from),
 'shifts',(select coalesce(jsonb_agg(to_jsonb(s) order by s.starts_at),'[]')from workforce.shifts s where s.starts_at<((p_until+1)::timestamp at time zone 'America/Denver') and s.ends_at>(p_from::timestamp at time zone 'America/Denver')),
 'holidays',(select coalesce(jsonb_agg(to_jsonb(h) order by h.day),'[]')from workforce.holidays h where h.day between p_from and p_until),
 'periods',(select coalesce(jsonb_agg((to_jsonb(p)-'time_snapshot'-'break_snapshot')||jsonb_build_object('time_changed',p.state='CLOSED'and exists(select 1 from workforce.time_approvals ta where ta.period_id=p.id and ta.fingerprint<>workforce.time_fingerprint(ta.staff_id,p.starts_on,p.ends_on))) order by p.starts_on desc),'[]')from workforce.periods p where p.starts_on<=p_until and p.ends_on>=p_from),
 'approvals',(select coalesce(jsonb_agg(to_jsonb(t)),'[]')from workforce.time_approvals t join workforce.periods p on p.id=t.period_id where (m or t.staff_id=a)and p.starts_on<=p_until and p.ends_on>=p_from),
 'corrections',(select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at desc),'[]')from workforce.corrections c where (m or c.staff_id=a)and c.starts_at<((p_until+1)::timestamp at time zone 'America/Denver')and c.ends_at>(p_from::timestamp at time zone 'America/Denver')),
 'flags',(select coalesce(jsonb_agg(to_jsonb(f)),'[]')from workforce.clock_flags f join public.time_entries e on e.id=f.entry_id where (m or e.staff_id=a)and e.clock_in_at<((p_until+1)::timestamp at time zone 'America/Denver')and e.clock_out_at>(p_from::timestamp at time zone 'America/Denver')),
 'entries',(select coalesce(jsonb_agg(to_jsonb(e) order by e.clock_in_at),'[]')from public.time_entries e where(m or e.staff_id=a)and e.clock_in_at<((p_until+1)::timestamp at time zone 'America/Denver')and coalesce(e.clock_out_at,'infinity')>(p_from::timestamp at time zone 'America/Denver'))
 )into result;return result;
end$$;
revoke all on function workforce.minimum_wage_cents(date),workforce.exempt_weekly_cents(date),workforce.employment_type(uuid,date),workforce.require_legal_rate(text,date,text,integer),
 workforce.check_pay_rate(),workforce.check_employment_type(),workforce.check_break(),workforce.time_fingerprint(uuid,date,date),workforce.check_time_approval(),workforce.capture_period_breaks(),
 workforce.classify_time(jsonb,jsonb,date,date),workforce.live_time(uuid,date,date),workforce.rest_breaks_due(numeric),workforce.entry_hours(uuid)from public,anon,authenticated,service_role;
revoke all on function public.workforce_break_read(),public.workforce_hours_read(date,date),public.workforce_break_command(text,uuid,jsonb),public.workforce_time_rules_read(),public.workforce_time_rules_command(text,uuid,jsonb)from public,anon,authenticated,service_role;
grant execute on function public.workforce_break_read(),public.workforce_hours_read(date,date),public.workforce_break_command(text,uuid,jsonb),public.workforce_time_rules_read(),public.workforce_time_rules_command(text,uuid,jsonb)to authenticated;
commit;
