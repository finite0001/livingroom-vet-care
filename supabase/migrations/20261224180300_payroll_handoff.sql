-- Payroll handoff: approved inputs for an outside payroll provider, which calculates tax, pays people and files.
-- The provider is replaceable: it is named in workforce.settings.payroll_provider and may be unset until export.
-- Runs after 20261223110000 (time rules). workforce.classify_time, employment_type, minimum_wage_cents and
-- exempt_weekly_cents are only looked up when a payroll is read or frozen, so this file also installs alone.
begin;
create table workforce.paydays(
 period_id uuid primary key references workforce.periods(id),payday date not null,version integer not null default 1,
 updated_by uuid not null,updated_at timestamptz not null default now());
-- How each provider knows each person. This table holds names and the provider's employee ID only; Social Security numbers
-- and bank details are stored separately and encrypted (20261224180700).
create table workforce.payroll_employees(
 provider text not null check(length(provider)between 1 and 150 and provider=lower(btrim(provider))),staff_id uuid not null references public.profiles(id),
 external_employee_id text check(length(external_employee_id)between 1 and 100 and external_employee_id!~'^\s*\d{3}[- ]?\d{2}[- ]?\d{4}\s*$'),
 first_name text not null check(length(first_name)between 1 and 100 and first_name=btrim(first_name)),
 last_name text not null check(length(last_name)between 1 and 100 and last_name=btrim(last_name)),
 version integer not null default 1,updated_by uuid not null,updated_at timestamptz not null default now(),
 primary key(provider,staff_id),unique(provider,external_employee_id));
create table workforce.pay_adjustments(
 id uuid primary key,staff_id uuid not null references public.profiles(id),
 kind text not null check(kind in('REGULAR_HOURS','OVERTIME_HOURS','SICK_HOURS','PTO_HOURS','HOLIDAY_HOURS','PAY')),
 hours numeric check(hours<>0 and abs(hours)<=400),amount_cents integer check(amount_cents<>0 and abs(amount_cents::bigint)<=100000000),
 original_period_id uuid not null references workforce.periods(id),target_period_id uuid not null references workforce.periods(id),
 reason text not null check(length(btrim(reason))between 1 and 1000),reverses_id uuid references workforce.pay_adjustments(id),
 status text not null default 'PENDING'check(status in('PENDING','APPROVED','DENIED','WITHDRAWN')),version integer not null default 1,
 created_by uuid not null,created_at timestamptz not null default now(),approved_by uuid,decided_by uuid,decided_at timestamptz,
 check((kind='PAY'and amount_cents is not null and hours is null)or(kind<>'PAY'and hours is not null and amount_cents is null)),
 check((status='APPROVED')=(approved_by is not null)),check(approved_by<>created_by and approved_by<>staff_id));
create unique index pay_adjustments_one_reversal on workforce.pay_adjustments(reverses_id)where status in('PENDING','APPROVED');
create index pay_adjustments_target on workforce.pay_adjustments(target_period_id);
create table workforce.reimbursements(
 id uuid primary key,staff_id uuid not null references public.profiles(id),period_id uuid not null references workforce.periods(id),
 amount_cents integer not null check(amount_cents<>0 and abs(amount_cents::bigint)<=100000000),
 category text not null check(category in('MILEAGE','SUPPLIES','TRAVEL','EDUCATION','OTHER')),spent_on date not null,
 reason text not null check(length(btrim(reason))between 1 and 1000),reverses_id uuid references workforce.reimbursements(id),
 status text not null default 'PENDING'check(status in('PENDING','APPROVED','DENIED','WITHDRAWN')),version integer not null default 1,
 created_by uuid not null,created_at timestamptz not null default now(),approved_by uuid,decided_by uuid,decided_at timestamptz,
 check(amount_cents>0 or reverses_id is not null),
 check((status='APPROVED')=(approved_by is not null)),check(approved_by<>created_by and approved_by<>staff_id));
create unique index reimbursements_one_reversal on workforce.reimbursements(reverses_id)where status in('PENDING','APPROVED');
create index reimbursements_period on workforce.reimbursements(period_id);
create table workforce.payroll_runs(
 id uuid primary key,period_id uuid not null references workforce.periods(id),version integer not null check(version>0),
 content jsonb not null,content_hash text not null,reason text not null default ''check(length(reason)<=1000),
 created_by uuid not null,created_at timestamptz not null default now(),unique(period_id,version),unique(id,period_id));
create table workforce.payroll_exports(
 id uuid primary key,run_id uuid not null references workforce.payroll_runs(id),provider text not null,file_sha256 text not null check(file_sha256~'^[0-9a-f]{64}$'),
 file_name text not null check(length(file_name)between 1 and 200),created_by uuid not null,created_at timestamptz not null default now());
create index payroll_exports_run on workforce.payroll_exports(run_id);
create table workforce.payroll_submissions(
 period_id uuid primary key,run_id uuid not null unique,provider text not null,provider_gross_cents bigint check(provider_gross_cents between 0 and 100000000000),
 version integer not null default 1,submitted_by uuid not null,submitted_at timestamptz not null default now(),
 foreign key(run_id,period_id)references workforce.payroll_runs(id,period_id));
do $$declare n text;begin foreach n in array array['paydays','payroll_employees','pay_adjustments','reimbursements','payroll_runs','payroll_exports','payroll_submissions']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);end loop;end$$;

create function workforce.keep_decided()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if old.status<>'PENDING'then raise exception 'Decided records cannot change; add a reversing record instead'using errcode='PT409';end if;
 if tg_op='DELETE'then return old;end if;return new;end$$;
create trigger pay_adjustments_immutable before update or delete on workforce.pay_adjustments for each row execute function workforce.keep_decided();
create trigger reimbursements_immutable before update or delete on workforce.reimbursements for each row execute function workforce.keep_decided();
create function workforce.keep_frozen()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 raise exception 'Frozen payroll records cannot change'using errcode='PT409';end$$;
create trigger payroll_runs_immutable before update or delete on workforce.payroll_runs for each row execute function workforce.keep_frozen();
create trigger payroll_exports_immutable before update or delete on workforce.payroll_exports for each row execute function workforce.keep_frozen();
-- The older bonus command only knows about the older summary. Stop a bonus landing in a payroll that has already been paid,
-- and stop anyone recording one for themselves. Retries of saved requests return before the insert, so they are unaffected.
create function workforce.check_bonus()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if new.created_by=new.staff_id then raise exception 'You cannot record a bonus for yourself. Ask another pay manager'using errcode='42501';end if;
 if exists(select 1 from workforce.payroll_submissions s where s.period_id=new.period_id)then
  raise exception 'This pay period was already submitted; record the bonus in a later period'using errcode='PT409';end if;return new;end$$;
create trigger bonuses_check before insert on workforce.bonuses for each row execute function workforce.check_bonus();

-- The older summary is replaced by payroll_runs. Saved ones stay readable through people_command and payroll_period; new ones
-- would conflict with this handoff and would copy everyone's breaks out of the period row.
create function workforce.old_summary_closed()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 raise exception 'Use the Payroll page to prepare this pay period'using errcode='PT409';end$$;
create trigger payroll_snapshots_closed before insert or update on workforce.payroll_snapshots for each row execute function workforce.old_summary_closed();

create function workforce.usd(p_cents numeric)returns text language sql immutable set search_path=pg_catalog as $$
 select case when p_cents<0 then'-'else''end||'$'||to_char(abs(p_cents)/100,'FM999,999,999,990.00')$$;
create function workforce.payroll_provider()returns text language sql stable security definer set search_path=pg_catalog as $$
 select nullif(lower(btrim(payroll_provider)),'')from workforce.settings$$;
-- The floor for one work day: weekly salary for exempt staff, otherwise hourly. Null means that date needs setup.
create function workforce.wage_floor(p_on date,p_exempt boolean)returns integer language plpgsql stable security definer set search_path=pg_catalog as $$begin
 return case when p_exempt then workforce.exempt_weekly_cents(p_on)else workforce.minimum_wage_cents(p_on)end;
exception when invalid_parameter_value or raise_exception then return null;end$$;
create function workforce.pay_rate_on(p_staff uuid,p_on date)returns workforce.pay_rates language sql stable security definer set search_path=pg_catalog as $$
 select r from workforce.pay_rates r where r.staff_id=p_staff and r.effective_on<=p_on order by r.effective_on desc limit 1$$;
create function workforce.payroll_check(p_code text,p_blocks boolean,p_staff uuid,p_message text)returns jsonb language sql immutable set search_path=pg_catalog as $$
 select jsonb_build_array(jsonb_build_object('code',p_code,'blocks',p_blocks,'staff_id',p_staff,'message',p_message))$$;
create function workforce.require_time_rules()returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if to_regprocedure('workforce.classify_time(jsonb,jsonb,date,date)')is null or to_regprocedure('workforce.employment_type(uuid,date)')is null
  or to_regprocedure('workforce.minimum_wage_cents(date)')is null or to_regprocedure('workforce.exempt_weekly_cents(date)')is null
 then raise exception 'Time rules need setup before payroll can be prepared';end if;end$$;

-- Imported hours are paid at the rate the provider holds now. Hours earned at a different rate must be entered in dollars.
create function workforce.adjustment_problem(p_staff uuid,p_kind text,p_original uuid,p_target uuid)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare o workforce.periods;t workforce.periods;kinds text[];n integer;begin
 if p_kind='PAY'then return null;end if;
 perform workforce.require_time_rules();
 select * into o from workforce.periods where id=p_original;select * into t from workforce.periods where id=p_target;
 select array_agg(distinct workforce.employment_type(p_staff,d))into kinds from unnest(array[o.ends_on,t.starts_on,t.ends_on])d where workforce.employment_type(p_staff,d)is not null;
 if 'OWNER'=any(kinds)then return 'Owners are not paid through payroll';end if;
 if p_kind in('REGULAR_HOURS','HOLIDAY_HOURS')and kinds&&array['SALARIED_NONEXEMPT','SALARIED_EXEMPT']then return 'Salaried employees need a dollar amount, not hours';end if;
 if p_kind='OVERTIME_HOURS'and'SALARIED_EXEMPT'=any(kinds)then return 'Exempt employees do not earn overtime';end if;
 select count(distinct(r.basis,r.amount_cents))into n from unnest(array[o.starts_on,o.ends_on,t.starts_on,t.ends_on])d cross join lateral workforce.pay_rate_on(p_staff,d)r where r.id is not null;
 if n>1 then return 'The pay rate changed between these periods, so enter a dollar amount instead of hours';end if;
 return null;end$$;

-- What still stops an open period from closing. The existing close_period command remains the authority.
create function workforce.close_checks(p_id uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare p workforce.periods;f timestamptz;t timestamptz;result jsonb:='[]';r record;begin
 select * into p from workforce.periods where id=p_id;
 f:=p.starts_on::timestamp at time zone'America/Denver';t:=(p.ends_on+1)::timestamp at time zone'America/Denver';
 if p.ends_on>=(now()at time zone'America/Denver')::date then result:=result||workforce.payroll_check('PERIOD_NOT_ENDED',true,null,'This pay period ends '||to_char(p.ends_on,'FMMonth FMDD')||'. It can close the day after.');end if;
 for r in select s.id,s.full_name,bool_or(e.clock_out_at is null)as running,max(a.submitted_at)as submitted,
  bool_or(a.approved_at is not null and a.fingerprint=workforce.time_fingerprint(s.id,p.starts_on,p.ends_on))as approved,
  bool_or(a.fingerprint is distinct from workforce.time_fingerprint(s.id,p.starts_on,p.ends_on))as changed
  from public.time_entries e join public.profiles s on s.id=e.staff_id left join workforce.time_approvals a on a.period_id=p_id and a.staff_id=s.id
  where e.clock_in_at<t and coalesce(e.clock_out_at,'infinity')>f group by s.id,s.full_name order by s.full_name loop
  if r.running then result:=result||workforce.payroll_check('SHIFT_OPEN',true,r.id,r.full_name||' has a shift with no clock-out.');
  elsif r.submitted is null then result:=result||workforce.payroll_check('TIME_NOT_SUBMITTED',true,r.id,r.full_name||' has not submitted time.');
  elsif r.changed then result:=result||workforce.payroll_check('TIME_RESUBMIT',true,r.id,r.full_name||'''s time changed and must be submitted again.');
  elsif r.approved is not true then result:=result||workforce.payroll_check('TIME_NOT_APPROVED',true,r.id,r.full_name||'''s time needs approval.');end if;
 end loop;
 for r in select distinct s.id,s.full_name from workforce.clock_flags x join public.time_entries e on e.id=x.entry_id join public.profiles s on s.id=e.staff_id where x.reviewed_at is null and e.clock_in_at<t and e.clock_out_at>f order by s.full_name loop
  result:=result||workforce.payroll_check('CLOCK_FLAG',true,r.id,r.full_name||' has an estimated clock-out to review.');end loop;
 for r in select distinct s.id,s.full_name from workforce.corrections x join public.profiles s on s.id=x.staff_id where x.status='PENDING'and x.starts_at<t and x.ends_at>f order by s.full_name loop
  result:=result||workforce.payroll_check('CORRECTION_PENDING',true,r.id,r.full_name||' has a time correction to review.');end loop;
 for r in select distinct s.id,s.full_name,x.status from workforce.leave_requests x join public.profiles s on s.id=x.staff_id where x.starts_on<=p.ends_on and x.ends_on>=p.starts_on
  and(x.status='PENDING'or(x.status='APPROVED'and not(x.starts_on>=p.starts_on and x.ends_on<=p.ends_on)))order by s.full_name loop
  result:=result||case when r.status='PENDING'then workforce.payroll_check('LEAVE_PENDING',true,r.id,r.full_name||' has a leave request to decide.')
   else workforce.payroll_check('LEAVE_CROSSES',true,r.id,r.full_name||'''s leave crosses into another pay period and must be split.')end;end loop;
 return result;end$$;

-- Builds one closed period from its saved snapshots. Never reads live clock entries for hours.
--  entries, breaks: the source clock records for this period, for providers that take timecards.
--  days: person x day x rate.  lines: person x workweek x rate, for review.  rows: lines with extras merged in, for files.
--  Nothing here depends on a provider, so a period can be reviewed and frozen before one is chosen.
-- Missed rest breaks are already inside regular_hours and overtime_hours (Colorado INFO #4). lines.rest_premium_hours only
-- shows how much of that total came from them, on the rate of the day it happened. Never add it to pay or to rows.
create function workforce.payroll_build(p_id uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare p workforce.periods;due date;breaks jsonb;entries jsonb;days jsonb;day_lines jsonb;first_dow integer;last_week date;lines jsonb;out_rows jsonb;checks jsonb:='[]';
 bonuses jsonb;adjustments jsonb;reimbursements jsonb;r record;x record;idx integer;total numeric;gross numeric;len integer;
begin
 select * into p from workforce.periods where id=p_id;
 if p.id is null or p.state<>'CLOSED'or p.time_snapshot is null then raise exception 'Close this pay period before preparing payroll';end if;
 perform workforce.require_time_rules();
 len:=p.ends_on-p.starts_on+1;
 select payday into due from workforce.paydays where period_id=p_id;
 breaks:=to_jsonb(p)->'break_snapshot';
 if breaks='null'::jsonb then checks:=checks||workforce.payroll_check('BREAKS_NOT_SAVED',false,null,'Breaks were not recorded when this period closed. Check unpaid meals and missed rest breaks by hand.');end if;
 if breaks is null or breaks='null'::jsonb then breaks:='[]';end if;
 select coalesce(jsonb_agg(to_jsonb(c)order by c.staff_id,c.work_day),'[]')into days from workforce.classify_time(p.time_snapshot,breaks,p.starts_on,p.ends_on)c
  where c.worked_hours<>0 or c.regular_hours<>0 or c.overtime_hours<>0 or c.rest_premium_hours<>0;
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'staff_id',e.staff_id,'clock_in_at',e.clock_in_at,'clock_out_at',e.clock_out_at)order by e.staff_id,e.clock_in_at,e.id),'[]')into entries
  from jsonb_to_recordset(p.time_snapshot)as e(id uuid,staff_id uuid,clock_in_at timestamptz,clock_out_at timestamptz)
  where e.clock_in_at<((p.ends_on+1)::timestamp at time zone'America/Denver')and e.clock_out_at>(p.starts_on::timestamp at time zone'America/Denver');
 -- Only the breaks inside those shifts, and only the fields a timecard needs.
 select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'staff_id',b.staff_id,'entry_id',b.entry_id,'kind',b.kind,'starts_at',b.starts_at,'ends_at',b.ends_at)order by b.staff_id,b.starts_at,b.id),'[]')into breaks
  from jsonb_to_recordset(breaks)as b(id uuid,staff_id uuid,entry_id uuid,kind text,starts_at timestamptz,ends_at timestamptz)
  where exists(select 1 from jsonb_array_elements(entries)e where e->>'id'=b.entry_id::text);
 first_dow:=coalesce((select extract(dow from(d->>'week_start')::date)::integer from jsonb_array_elements(days)d limit 1),(p.policy_snapshot->>'workweek_start')::integer,0);
 last_week:=p.ends_on-((extract(dow from p.ends_on)::integer-first_dow+7)%7);

 with worked as(
  select staff_id,work_day as on_day,worked_hours,regular_hours,overtime_hours,rest_premium_hours,0::numeric as sick_hours,0::numeric as pto_hours,0::numeric as holiday_hours,0 as salary_days
  from jsonb_to_recordset(days)as c(staff_id uuid,work_day date,worked_hours numeric,regular_hours numeric,overtime_hours numeric,rest_premium_hours numeric)
 ),items as(
  select * from worked
  union all select l.staff_id,l.starts_on,0,0,0,0,case when l.kind='SICK'then l.hours else 0 end,case when l.kind='PTO'then l.hours else 0 end,0,0
   from workforce.leave_requests l where l.status='APPROVED'and l.starts_on>=p.starts_on and l.ends_on<=p.ends_on
  -- Paid holidays: only days the owner gave paid hours, hourly staff only (a salary already covers them). Not worked time.
  union all select s.id,h.day,0,0,0,0,0,0,h.paid_hours,0 from workforce.holidays h cross join public.profiles s
   where h.day between p.starts_on and p.ends_on and h.paid_hours>0 and workforce.employment_type(s.id,h.day)='HOURLY'
   and(s.is_active or exists(select 1 from worked w where w.staff_id=s.id and w.on_day>=h.day))
  union all select s.id,d::date,0,0,0,0,0,0,0,1 from public.profiles s cross join generate_series(p.starts_on::timestamp,p.ends_on::timestamp,interval'1 day')d
   where workforce.employment_type(s.id,d::date)in('SALARIED_NONEXEMPT','SALARIED_EXEMPT')and(s.is_active or exists(select 1 from worked w where w.staff_id=s.id))
 ),priced as(
  select i.*,i.on_day-((extract(dow from i.on_day)::integer-first_dow+7)%7)as week_start,workforce.employment_type(i.staff_id,i.on_day)as employment_type,
   q.id as rate_id,q.amount_cents,q.basis,q.effective_on from items i left join lateral workforce.pay_rate_on(i.staff_id,i.on_day)q on true
 ),daily as(
  select staff_id,on_day,week_start,employment_type,rate_id,amount_cents,basis,effective_on,
   trim_scale(sum(worked_hours))as worked_hours,trim_scale(sum(regular_hours))as regular_hours,trim_scale(sum(overtime_hours))as overtime_hours,trim_scale(sum(rest_premium_hours))as rest_premium_hours,
   trim_scale(sum(sick_hours))as sick_hours,trim_scale(sum(pto_hours))as pto_hours,trim_scale(sum(holiday_hours))as holiday_hours,sum(salary_days)as salary_days
  from priced group by staff_id,on_day,week_start,employment_type,rate_id,amount_cents,basis,effective_on
 )select coalesce(jsonb_agg(to_jsonb(d)order by d.staff_id,d.on_day),'[]')into day_lines from daily d;
 with grouped as(
  select staff_id,week_start,employment_type,rate_id,amount_cents,basis,effective_on,min(on_day)as first_day,
   trim_scale(sum(worked_hours))as worked_hours,trim_scale(sum(regular_hours))as regular_hours,trim_scale(sum(overtime_hours))as overtime_hours,trim_scale(sum(rest_premium_hours))as rest_premium_hours,
   trim_scale(sum(sick_hours))as sick_hours,trim_scale(sum(pto_hours))as pto_hours,trim_scale(sum(holiday_hours))as holiday_hours,sum(salary_days)as salary_days
  from jsonb_to_recordset(day_lines)as d(staff_id uuid,on_day date,week_start date,employment_type text,rate_id uuid,amount_cents integer,basis text,effective_on date,worked_hours numeric,regular_hours numeric,
   overtime_hours numeric,rest_premium_hours numeric,sick_hours numeric,pto_hours numeric,holiday_hours numeric,salary_days integer)
  group by staff_id,week_start,employment_type,rate_id,amount_cents,basis,effective_on
 )select coalesce(jsonb_agg(to_jsonb(g)||jsonb_build_object('name',s.full_name,'week_from',greatest(g.week_start,p.starts_on),'week_until',least(g.week_start+6,p.ends_on))
   order by s.full_name,g.staff_id,g.week_start,g.effective_on,g.first_day),'[]')into lines from grouped g join public.profiles s on s.id=g.staff_id;

 select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'staff_id',b.staff_id,'name',s.full_name,'amount_cents',b.amount_cents,'reason',b.reason,'recorded_by',w.full_name)order by s.full_name,b.id),'[]')
  into bonuses from workforce.bonuses b join public.profiles s on s.id=b.staff_id left join public.profiles w on w.id=b.created_by where b.period_id=p_id;
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'staff_id',a.staff_id,'name',s.full_name,'kind',a.kind,'hours',a.hours,'amount_cents',a.amount_cents,'reason',a.reason,
   'original_from',o.starts_on,'original_until',o.ends_on)order by s.full_name,a.created_at,a.id),'[]')
  into adjustments from workforce.pay_adjustments a join public.profiles s on s.id=a.staff_id join workforce.periods o on o.id=a.original_period_id where a.target_period_id=p_id and a.status='APPROVED';
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'staff_id',a.staff_id,'name',s.full_name,'category',a.category,'spent_on',a.spent_on,'amount_cents',a.amount_cents,'reason',a.reason)order by s.full_name,a.created_at,a.id),'[]')
  into reimbursements from workforce.reimbursements a join public.profiles s on s.id=a.staff_id where a.period_id=p_id and a.status='APPROVED';

 -- File rows. The provider already holds each salary: sending clocked regular hours for salaried staff could change it.
 select coalesce(jsonb_agg(jsonb_build_object('staff_id',l->'staff_id','name',l->'name','week_from',l->'week_from','week_until',l->'week_until','employment_type',l->'employment_type',
   'basis',l->'basis','rate_cents',l->'amount_cents','regular_hours',case when l->>'employment_type'in('SALARIED_NONEXEMPT','SALARIED_EXEMPT')then to_jsonb(0)else l->'regular_hours'end,
   'overtime_hours',l->'overtime_hours','sick_hours',l->'sick_hours','pto_hours',l->'pto_hours','holiday_hours',l->'holiday_hours',
   'bonus_cents',0,'adjustment_cents',0,'reimbursement_cents',0)order by n),'[]')into out_rows
  from jsonb_array_elements(lines)with ordinality as z(l,n)where l->>'employment_type'is distinct from'OWNER';
 -- Extras join the person's latest week. Adjusted hours join the week with the most hours of that kind, so a deduction has room.
 for x in select(e->>'staff_id')::uuid as staff_id,e->>'name'as name,c,v from(
   select e,case when e->>'kind'='PAY'then'adjustment_cents'else lower(e->>'kind')end as c,coalesce((e->>'hours')::numeric,(e->>'amount_cents')::numeric)as v from jsonb_array_elements(adjustments)e
   union all select e,'bonus_cents',(e->>'amount_cents')::numeric from jsonb_array_elements(bonuses)e
   union all select e,'reimbursement_cents',(e->>'amount_cents')::numeric from jsonb_array_elements(reimbursements)e)q loop
  if workforce.employment_type(x.staff_id,p.ends_on)='OWNER'then
   checks:=checks||workforce.payroll_check('OWNER_NOT_PAID',false,x.staff_id,x.name||' is an owner, so a bonus, adjustment or reimbursement in this period is not in the file.');continue;end if;
  select n-1 into idx from jsonb_array_elements(out_rows)with ordinality z(l,n)where l->>'staff_id'=x.staff_id::text
   order by case when x.c like'%\_hours'then(l->>x.c)::numeric else 0 end desc,n desc limit 1;
  if idx is null then
   idx:=jsonb_array_length(out_rows);
   out_rows:=out_rows||jsonb_build_array(jsonb_build_object('staff_id',x.staff_id,'name',x.name,'week_from',greatest(last_week,p.starts_on),'week_until',p.ends_on,
    'employment_type',workforce.employment_type(x.staff_id,p.ends_on),'basis',(workforce.pay_rate_on(x.staff_id,p.ends_on)).basis,'rate_cents',(workforce.pay_rate_on(x.staff_id,p.ends_on)).amount_cents,
    'regular_hours',0,'overtime_hours',0,'sick_hours',0,'pto_hours',0,'holiday_hours',0,'bonus_cents',0,'adjustment_cents',0,'reimbursement_cents',0));
  end if;
  out_rows:=jsonb_set(out_rows,array[idx::text,x.c],to_jsonb(trim_scale((out_rows->idx->>x.c)::numeric+x.v)));
 end loop;
 -- Rows with nothing to import (a salary with no extras) stay in review but not in the file.
 select coalesce(jsonb_agg(l||jsonb_build_object('several_rates',(select count(distinct(q->>'basis',q->>'amount_cents'))>1 from jsonb_array_elements(lines)q where q->'staff_id'=l->'staff_id'))order by l->>'name',l->>'staff_id',l->>'week_from',n),'[]')into out_rows
  from jsonb_array_elements(out_rows)with ordinality z(l,n)
  where exists(select 1 from unnest(array['regular_hours','overtime_hours','sick_hours','pto_hours','holiday_hours','bonus_cents','adjustment_cents','reimbursement_cents'])k where(l->>k)::numeric<>0);

 -- Payday
 if due is null then checks:=checks||workforce.payroll_check('PAYDAY_MISSING',true,null,'Choose a payday.');
 elsif due>p.ends_on+10 then checks:=checks||workforce.payroll_check('PAYDAY_LATE',true,null,'Payday is '||(due-p.ends_on)||' days after the period ends. Colorado allows 10. Choose '||to_char(p.ends_on+10,'FMMonth FMDD')||' or earlier.');end if;
 if jsonb_array_length(lines)=0 and jsonb_array_length(out_rows)=0 then checks:=checks||workforce.payroll_check('NOTHING_TO_PAY',true,null,'There are no hours, salaries or other pay in this period.');end if;
 -- Approvals
 for r in select a.staff_id,s.full_name,'adjustment'as what,'ADJUSTMENT_PENDING'as code from workforce.pay_adjustments a join public.profiles s on s.id=a.staff_id where a.target_period_id=p_id and a.status='PENDING'
  union all select a.staff_id,s.full_name,'reimbursement','REIMBURSEMENT_PENDING'from workforce.reimbursements a join public.profiles s on s.id=a.staff_id where a.period_id=p_id and a.status='PENDING'order by 2 loop
  checks:=checks||workforce.payroll_check(r.code,true,r.staff_id,r.full_name||' has a pay '||r.what||' waiting for approval.');end loop;
 for r in select a.staff_id,s.full_name,workforce.adjustment_problem(a.staff_id,a.kind,a.original_period_id,a.target_period_id)as problem from workforce.pay_adjustments a join public.profiles s on s.id=a.staff_id
  where a.target_period_id=p_id and a.status='APPROVED'and a.kind<>'PAY'and not exists(select 1 from workforce.pay_adjustments z where z.target_period_id=p_id and z.status='APPROVED'and(z.reverses_id=a.id or z.id=a.reverses_id))loop
  if r.problem is not null then checks:=checks||workforce.payroll_check('ADJUSTMENT_PROBLEM',true,r.staff_id,r.full_name||': '||r.problem||'. Reverse the hours adjustment.');end if;end loop;
 -- People
 for r in select s.id,s.full_name,s.is_active,exists(select 1 from workforce.pay_rates q where q.staff_id=s.id)as has_rate,
   workforce.employment_type(s.id,p.ends_on)as etype,
   exists(select 1 from jsonb_array_elements(lines||out_rows)l where l->>'staff_id'=s.id::text and l->>'employment_type'is null)as untyped
  from public.profiles s order by s.full_name,s.id loop
  if r.untyped or(r.is_active and r.etype is null and r.has_rate)then checks:=checks||workforce.payroll_check('TYPE_MISSING',true,r.id,r.full_name||' needs an employment type.');
  elsif r.is_active and r.etype is null then checks:=checks||workforce.payroll_check('TYPE_UNSET',false,r.id,r.full_name||' has no employment type and is not in this payroll.');end if;
 end loop;
 -- Rates, day by day, because a wage floor or a raise can start inside the period.
 for r in with judged as(
   select d.staff_id,d.on_day,d.employment_type as etype,d.basis,d.amount_cents,s.full_name,workforce.wage_floor(d.on_day,d.employment_type='SALARIED_EXEMPT')as floor_cents
   from jsonb_to_recordset(day_lines)as d(staff_id uuid,on_day date,employment_type text,basis text,amount_cents integer)join public.profiles s on s.id=d.staff_id
   where d.employment_type is distinct from'OWNER'
  ),found as(select *,case
    when amount_cents is null then'RATE_MISSING'
    when etype='HOURLY'and basis<>'HOURLY'or etype in('SALARIED_NONEXEMPT','SALARIED_EXEMPT')and basis<>'ANNUAL_SALARY'then'RATE_MISMATCH'
    when etype is null then null
    when floor_cents is null then'WAGE_RULES_MISSING'
    when etype='HOURLY'and amount_cents<floor_cents then'RATE_BELOW_MINIMUM'
    when etype='SALARIED_NONEXEMPT'and amount_cents<floor_cents::bigint*2080 then'RATE_BELOW_MINIMUM'
    when etype='SALARIED_EXEMPT'and amount_cents<floor_cents::bigint*52 then'SALARY_BELOW_THRESHOLD'end as code from judged)
  select distinct on(full_name,staff_id,code)* from found where code is not null order by full_name,staff_id,code,on_day loop
  checks:=checks||workforce.payroll_check(r.code,true,r.staff_id,case r.code
   when'RATE_MISSING'then r.full_name||' has no pay rate on '||to_char(r.on_day,'FMMonth FMDD')||'.'
   when'RATE_MISMATCH'then r.full_name||'''s pay rate and employment type do not match.'
   when'WAGE_RULES_MISSING'then'The '||case when r.etype='SALARIED_EXEMPT'then'exempt salary minimum'else'minimum wage'end||' needs setup for '||to_char(r.on_day,'FMMonth FMDD, YYYY')||' to check '||r.full_name||'''s pay.'
   when'RATE_BELOW_MINIMUM'then r.full_name||' is paid '||case when r.basis='HOURLY'then workforce.usd(r.amount_cents)else workforce.usd(round(r.amount_cents/2080.0))end||' an hour on '||to_char(r.on_day,'FMMonth FMDD, YYYY')||'. The minimum is '||workforce.usd(r.floor_cents)||'.'
   else r.full_name||'''s salary is '||workforce.usd(round(r.amount_cents/52.0))||' a week on '||to_char(r.on_day,'FMMonth FMDD, YYYY')||'. Exempt staff need at least '||workforce.usd(r.floor_cents)||'.'end);
 end loop;
 -- Results that cannot be imported, and things a person should check with the provider
 for r in select l->>'staff_id'as staff_id,l->>'name'as name,k from jsonb_array_elements(out_rows)l cross join unnest(array['regular_hours','overtime_hours','sick_hours','pto_hours','holiday_hours'])k where(l->>k)::numeric<0 loop
  checks:=checks||workforce.payroll_check('HOURS_BELOW_ZERO',true,r.staff_id::uuid,'An adjustment takes '||r.name||'''s '||replace(replace(r.k,'_hours',''),'_',' ')||' hours below zero. Reverse it and use a dollar amount.');end loop;
 for r in select(l->>'staff_id')::uuid as staff_id,l->>'name'as name,bool_or((l->>'several_rates')::boolean)as several,sum((l->>'overtime_hours')::numeric)as ot,
   sum((l->>'bonus_cents')::numeric)as bonus,sum((l->>'adjustment_cents')::numeric)as adj,sum((l->>'reimbursement_cents')::numeric)as reimb from jsonb_array_elements(out_rows)l group by 1,2 order by 2 loop
  if r.several then checks:=checks||workforce.payroll_check('RATE_CHANGED',false,r.staff_id,r.name||'''s pay rate changed in this period. Check both rates with your payroll provider before submitting.');end if;
  if r.ot<>0 and(r.bonus<>0 or r.adj<>0)then checks:=checks||workforce.payroll_check('EXTRA_WITH_OVERTIME',false,r.staff_id,r.name||' has overtime and extra pay. Check which workweek the extra pay belongs to with your payroll provider.');end if;
  if r.adj<0 or r.reimb<0 then checks:=checks||workforce.payroll_check('NEGATIVE_PAY',false,r.staff_id,r.name||' has a negative amount. Your payroll provider may need it entered by hand.');end if;
 end loop;
 -- A salary hides regular hours from the file, including any missed-rest time inside them.
 for r in select(l->>'staff_id')::uuid as id,l->>'name'as name from jsonb_array_elements(lines)l where l->>'employment_type'='SALARIED_NONEXEMPT'group by 1,2 having sum((l->>'rest_premium_hours')::numeric)>0 order by 2 loop
  checks:=checks||workforce.payroll_check('SALARIED_MISSED_REST',false,r.id,r.name||' is salaried and missed rest breaks. Regular hours are not in the file, so check whether extra pay is owed.');end loop;
 for r in select s.id,s.full_name from workforce.time_approvals a join public.profiles s on s.id=a.staff_id where a.period_id=p_id and a.fingerprint<>workforce.time_fingerprint(a.staff_id,p.starts_on,p.ends_on)order by 2 loop
  checks:=checks||workforce.payroll_check('TIME_CHANGED',false,r.id,r.full_name||'''s time changed after this period closed. Those changes are not included; add an adjustment in an open period.');end loop;
 if exists(select 1 from workforce.payroll_snapshots where period_id=p_id)then checks:=checks||workforce.payroll_check('OLD_SUMMARY',false,null,'An earlier payroll summary exists for this period. Make sure it was not already paid.');end if;

 -- Estimated gross wages before tax, without reimbursements. Uses the same rounded hours as the file. Salaries: yearly / 364 per day.
 select sum(case when l->>'basis'='HOURLY'then
   round((l->>'rate_cents')::numeric*(round((l->>'regular_hours')::numeric,2)+round((l->>'sick_hours')::numeric,2)+round((l->>'pto_hours')::numeric,2)+round((l->>'holiday_hours')::numeric,2)+1.5*round((l->>'overtime_hours')::numeric,2)))
   when l->>'basis'='ANNUAL_SALARY'then round((l->>'rate_cents')::numeric/2080*1.5*round((l->>'overtime_hours')::numeric,2))else 0 end
   +(l->>'bonus_cents')::numeric+(l->>'adjustment_cents')::numeric)into total from jsonb_array_elements(out_rows)l;
 gross:=coalesce(total,0);
 select sum((l->>'amount_cents')::numeric*(l->>'salary_days')::integer/364)into total from jsonb_array_elements(lines)l where(l->>'salary_days')::integer>0 and l->>'basis'='ANNUAL_SALARY';
 if total is not null then gross:=case when len%7=0 then gross+round(total)end;end if;
 return jsonb_build_object('period',jsonb_build_object('id',p.id,'starts_on',p.starts_on,'ends_on',p.ends_on),'payday',due,'entries',entries,'breaks',breaks,'days',day_lines,'lines',lines,'rows',out_rows,
  'bonuses',bonuses,'adjustments',adjustments,'reimbursements',reimbursements,'estimated_gross_cents',gross,'checks',checks);
end$$;

-- Only a file needs a provider. Freezing and review do not.
create function workforce.export_checks(p_content jsonb)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare who text:=workforce.payroll_provider();result jsonb:='[]';r record;begin
 if who is null then return workforce.payroll_check('PROVIDER_MISSING',true,null,'Payroll provider needs setup.');end if;
 for r in select distinct(l->>'staff_id')::uuid as id,l->>'name'as name from jsonb_array_elements((p_content->'lines')||(p_content->'rows'))l where l->>'employment_type'is distinct from'OWNER'
  and not exists(select 1 from workforce.payroll_employees m where m.provider=who and m.staff_id=(l->>'staff_id')::uuid)order by 2 loop
  result:=result||workforce.payroll_check('MAPPING_MISSING',true,r.id,r.name||' is not matched to an employee at your payroll provider.');end loop;
 return result;end$$;

create function public.payroll_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);begin
 return jsonb_build_object('me',a,'can_pay',m,'can_close',workforce.can_manage(a),'can_submit',m and public.has_role(a,'ADMIN'),
 'staff',case when m then(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',full_name,'active',is_active)order by full_name),'[]')from public.profiles)else'[]'::jsonb end,
 'provider',case when m then(select nullif(btrim(payroll_provider),'')from workforce.settings)end,
 'matches',case when m then(select coalesce(jsonb_agg(to_jsonb(g)-'updated_by'-'updated_at'-'provider'),'[]')from workforce.payroll_employees g where g.provider=workforce.payroll_provider())else'[]'::jsonb end,
 'periods',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'starts_on',p.starts_on,'ends_on',p.ends_on,'state',p.state)
   ||case when m then jsonb_build_object('payday',d.payday,'payday_version',coalesce(d.version,0),'run_version',coalesce((select max(version)from workforce.payroll_runs q where q.period_id=p.id),0),
    'submitted',exists(select 1 from workforce.payroll_submissions q where q.period_id=p.id))else'{}'::jsonb end order by p.starts_on desc),'[]')from workforce.periods p left join workforce.paydays d on d.period_id=p.id),
 'adjustments',case when m then(select coalesce(jsonb_agg(to_jsonb(x)order by x.created_at desc,x.id),'[]')from workforce.pay_adjustments x)else'[]'::jsonb end,
 'reimbursements',(select coalesce(jsonb_agg(to_jsonb(x)order by x.created_at desc,x.id),'[]')from workforce.reimbursements x where m or x.staff_id=a));end$$;

create function public.payroll_period(p_id uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare p workforce.periods;built jsonb;latest workforce.payroll_runs;begin
 perform workforce.require_manager(true);
 select * into p from workforce.periods where id=p_id;if p.id is null then raise exception 'Pay period not found';end if;
 if p.state='CLOSED'then built:=workforce.payroll_build(p_id);end if;
 select * into latest from workforce.payroll_runs where period_id=p_id order by version desc limit 1;
 return jsonb_build_object('id',p.id,'state',p.state,'close_checks',case when p.state='OPEN'then workforce.close_checks(p_id)else'[]'::jsonb end,'preview',built,
 'export_checks',case when latest.id is not null then workforce.export_checks(latest.content)else'[]'::jsonb end,
 'changed',latest.id is not null and latest.content_hash<>md5((built-'checks')::text),
 'runs',(select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'version',q.version,'reason',q.reason,'created_at',q.created_at,'created_by',s.full_name,'content',q.content,
   'exports',(select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'provider',e.provider,'file_name',e.file_name,'file_sha256',e.file_sha256,'created_at',e.created_at,'created_by',w.full_name)order by e.created_at desc,e.id),'[]')from workforce.payroll_exports e left join public.profiles w on w.id=e.created_by where e.run_id=q.id))order by q.version desc),'[]')
  from workforce.payroll_runs q left join public.profiles s on s.id=q.created_by where q.period_id=p_id),
 'submission',(select jsonb_build_object('run_id',q.run_id,'provider',q.provider,'provider_gross_cents',q.provider_gross_cents,'version',q.version,'submitted_at',q.submitted_at,'submitted_by',s.full_name)from workforce.payroll_submissions q left join public.profiles s on s.id=q.submitted_by where q.period_id=p_id),
 'old_summary',(select q.snapshot from workforce.payroll_snapshots q where q.period_id=p_id));end$$;

create function public.payroll_command(p_action text,p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();prior workforce.mutation_receipts;creates boolean:=p_action=any(array['adjustment','reimbursement','freeze','export']);
 per workforce.periods;src workforce.pay_adjustments;exp workforce.reimbursements;run workforce.payroll_runs;v integer;built jsonb;blockers text;d date;problem text;note jsonb:='{}';decision text;who text;
begin
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>10000 then raise exception 'Invalid request';end if;
 perform workforce.require_manager(true);
 perform 1 from public.profiles order by id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 if creates then
  select * into prior from workforce.mutation_receipts where area='payroll'and action=p_action and id=p_id;
  if found then
   if prior.actor<>a or prior.payload_hash<>md5(p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
   return jsonb_build_object('id',p_id,'action',p_action);end if;
 end if;
 case p_action
 when'payday'then
  select * into per from workforce.periods where id=p_id;d:=(p_data->>'payday')::date;
  if per.id is null or d is null then raise exception 'Choose a pay period and payday';end if;
  if d<per.ends_on then raise exception 'Payday cannot be before the pay period ends';end if;
  if exists(select 1 from workforce.payroll_submissions where period_id=p_id)then raise exception 'This payroll was already submitted'using errcode='PT409';end if;
  if(p_data->>'version')::integer=0 then insert into workforce.paydays(period_id,payday,updated_by)values(p_id,d,a)on conflict do nothing;
  else update workforce.paydays set payday=d,version=version+1,updated_by=a,updated_at=now()where period_id=p_id and version=(p_data->>'version')::integer;end if;
  if not found then raise exception 'Payday changed; refresh before saving'using errcode='PT409';end if;note:=jsonb_build_object('payday',d);
 when'match'then
  who:=workforce.payroll_provider();
  if who is null then raise exception 'Payroll provider needs setup';end if;
  if who is distinct from lower(btrim(p_data->>'provider'))then raise exception 'Payroll provider changed; refresh before saving'using errcode='PT409';end if;
  if btrim(p_data->>'external_employee_id')~'^\d{3}[- ]?\d{2}[- ]?\d{4}$'then raise exception 'That looks like a Social Security number. Enter the provider''s employee ID or leave it blank';end if;
  if exists(select 1 from workforce.payroll_employees g where g.provider=who and g.staff_id<>p_id and lower(g.first_name)=lower(btrim(p_data->>'first_name'))and lower(g.last_name)=lower(btrim(p_data->>'last_name'))
   and(g.external_employee_id is null or nullif(btrim(p_data->>'external_employee_id'),'')is null))then raise exception 'Two people share this name; add the provider''s employee ID for both';end if;
  if(p_data->>'version')::integer=0 then insert into workforce.payroll_employees(provider,staff_id,external_employee_id,first_name,last_name,updated_by)
   values(who,p_id,nullif(btrim(p_data->>'external_employee_id'),''),btrim(p_data->>'first_name'),btrim(p_data->>'last_name'),a)on conflict(provider,staff_id)do nothing;
  else update workforce.payroll_employees set external_employee_id=nullif(btrim(p_data->>'external_employee_id'),''),first_name=btrim(p_data->>'first_name'),last_name=btrim(p_data->>'last_name'),version=version+1,updated_by=a,updated_at=now()
   where provider=who and staff_id=p_id and version=(p_data->>'version')::integer;end if;
  if not found then raise exception 'Employee match changed; refresh before saving'using errcode='PT409';end if;note:=jsonb_build_object('provider',who);
 when'adjustment'then
  select * into per from workforce.periods where id=(p_data->>'target_period_id')::uuid;
  if p_data->>'reverses_id'is not null then
   select * into src from workforce.pay_adjustments where id=(p_data->>'reverses_id')::uuid;
   if src.id is null or src.status<>'APPROVED'then raise exception 'Only an approved adjustment can be reversed';end if;
   -- A mistake found after closing can be undone in its own period until that payroll is submitted.
   if per.id is null or(per.state<>'OPEN'and per.id<>src.target_period_id)or exists(select 1 from workforce.payroll_submissions where period_id=per.id)then raise exception 'Choose an open pay period';end if;
   if exists(select 1 from workforce.pay_adjustments where reverses_id=src.id and status in('PENDING','APPROVED'))then raise exception 'This adjustment already has a reversal';end if;
   insert into workforce.pay_adjustments(id,staff_id,kind,hours,amount_cents,original_period_id,target_period_id,reason,reverses_id,created_by)
    values(p_id,src.staff_id,src.kind,-src.hours,-src.amount_cents,src.original_period_id,per.id,p_data->>'reason',src.id,a);
  else
   if per.id is null or per.state<>'OPEN'then raise exception 'Choose an open pay period';end if;
   if not exists(select 1 from workforce.periods where id=(p_data->>'original_period_id')::uuid and state='CLOSED')then raise exception 'Adjustments fix a closed pay period. Correct open time directly';end if;
   problem:=workforce.adjustment_problem((p_data->>'staff_id')::uuid,p_data->>'kind',(p_data->>'original_period_id')::uuid,per.id);
   if problem is not null then raise exception '%',problem;end if;
   insert into workforce.pay_adjustments(id,staff_id,kind,hours,amount_cents,original_period_id,target_period_id,reason,created_by)
    values(p_id,(p_data->>'staff_id')::uuid,p_data->>'kind',(p_data->>'hours')::numeric,(p_data->>'amount_cents')::integer,(p_data->>'original_period_id')::uuid,per.id,p_data->>'reason',a);
  end if;
 when'reimbursement'then
  select * into per from workforce.periods where id=(p_data->>'period_id')::uuid;
  if p_data->>'reverses_id'is not null then
   select * into exp from workforce.reimbursements where id=(p_data->>'reverses_id')::uuid;
   if exp.id is null or exp.status<>'APPROVED'then raise exception 'Only an approved reimbursement can be reversed';end if;
   if per.id is null or(per.state<>'OPEN'and per.id<>exp.period_id)or exists(select 1 from workforce.payroll_submissions where period_id=per.id)then raise exception 'Choose an open pay period';end if;
   if exists(select 1 from workforce.reimbursements where reverses_id=exp.id and status in('PENDING','APPROVED'))then raise exception 'This reimbursement already has a reversal';end if;
   insert into workforce.reimbursements(id,staff_id,period_id,amount_cents,category,spent_on,reason,reverses_id,created_by)values(p_id,exp.staff_id,per.id,-exp.amount_cents,exp.category,exp.spent_on,p_data->>'reason',exp.id,a);
  else
   if per.id is null or per.state<>'OPEN'then raise exception 'Choose an open pay period';end if;
   if(p_data->>'spent_on')::date>(now()at time zone'America/Denver')::date then raise exception 'The expense date cannot be in the future';end if;
   insert into workforce.reimbursements(id,staff_id,period_id,amount_cents,category,spent_on,reason,created_by)
    values(p_id,(p_data->>'staff_id')::uuid,per.id,(p_data->>'amount_cents')::integer,p_data->>'category',(p_data->>'spent_on')::date,p_data->>'reason',a);
  end if;
 when'decide_adjustment','decide_reimbursement'then
  decision:=p_data->>'decision';
  if decision is null or decision not in('APPROVED','DENIED','WITHDRAWN')then raise exception 'Invalid decision';end if;
  if p_action='decide_adjustment'then select * into src from workforce.pay_adjustments where id=p_id for update;
  else select * into exp from workforce.reimbursements where id=p_id for update;src.id:=exp.id;src.created_by:=exp.created_by;src.staff_id:=exp.staff_id;src.status:=exp.status;src.version:=exp.version;end if;
  if src.id is null then raise exception 'Record not found';end if;
  if src.status<>'PENDING'or src.version is distinct from(p_data->>'version')::integer then raise exception 'This was already decided or changed; refresh'using errcode='PT409';end if;
  if decision='WITHDRAWN'then if a<>src.created_by then raise exception 'Only the person who entered this can withdraw it'using errcode='42501';end if;
  elsif a=src.created_by then raise exception 'Someone else must approve what you entered'using errcode='42501';
  elsif a=src.staff_id then raise exception 'You cannot approve your own pay'using errcode='42501';end if;
  if p_action='decide_adjustment'then update workforce.pay_adjustments set status=decision,version=version+1,decided_by=a,decided_at=now(),approved_by=case when decision='APPROVED'then a end where id=p_id;
  else update workforce.reimbursements set status=decision,version=version+1,decided_by=a,decided_at=now(),approved_by=case when decision='APPROVED'then a end where id=p_id;end if;
  note:=jsonb_build_object('decision',decision);
 when'freeze'then
  select * into per from workforce.periods where id=(p_data->>'period_id')::uuid;
  if per.id is null then raise exception 'Pay period not found';end if;
  if exists(select 1 from workforce.payroll_submissions where period_id=per.id)then raise exception 'This payroll was already submitted. Add an adjustment in an open period'using errcode='PT409';end if;
  select * into run from workforce.payroll_runs where period_id=per.id order by version desc limit 1;v:=coalesce(run.version,0);
  if v is distinct from(p_data->>'version')::integer then raise exception 'Payroll was frozen by someone else; refresh'using errcode='PT409';end if;
  if v>0 and coalesce(btrim(p_data->>'reason'),'')=''then raise exception 'Say why this payroll needs a new version';end if;
  built:=workforce.payroll_build(per.id);
  select string_agg(c->>'message',' ')into blockers from jsonb_array_elements(built->'checks')c where(c->>'blocks')::boolean;
  if blockers is not null then raise exception 'Fix these first: %',blockers;end if;
  if run.content_hash=md5((built-'checks')::text)then raise exception 'Nothing has changed since version %',v;end if;
  insert into workforce.payroll_runs(id,period_id,version,content,content_hash,reason,created_by)values(p_id,per.id,v+1,built,md5((built-'checks')::text),coalesce(btrim(p_data->>'reason'),''),a);
  note:=jsonb_build_object('period_id',per.id,'version',v+1);
 when'export'then
  select * into run from workforce.payroll_runs where id=(p_data->>'run_id')::uuid;
  if run.id is null then raise exception 'Freeze payroll before downloading';end if;
  if exists(select 1 from workforce.payroll_runs where period_id=run.period_id and version>run.version)then raise exception 'A newer version of this payroll exists; refresh'using errcode='PT409';end if;
  select string_agg(c->>'message',' ')into blockers from jsonb_array_elements(workforce.export_checks(run.content))c;
  if blockers is not null then raise exception '%',blockers;end if;
  who:=workforce.payroll_provider();
  if who is distinct from lower(btrim(p_data->>'provider'))then raise exception 'Payroll provider changed; refresh before downloading'using errcode='PT409';end if;
  insert into workforce.payroll_exports(id,run_id,provider,file_sha256,file_name,created_by)values(p_id,run.id,who,p_data->>'file_sha256',p_data->>'file_name',a);
  note:=jsonb_build_object('run_id',run.id,'provider',who,'version',run.version,'file_sha256',p_data->>'file_sha256');
 when'submit','gross'then
  if not public.has_role(a,'ADMIN')then raise exception 'Only an owner can record the submission'using errcode='42501';end if;
  select * into run from workforce.payroll_runs where id=p_id;if run.id is null then raise exception 'Payroll run not found';end if;
  if p_action='submit'then
   if exists(select 1 from workforce.payroll_runs where period_id=run.period_id and version>run.version)then raise exception 'A newer version of this payroll exists; refresh'using errcode='PT409';end if;
   select provider into who from workforce.payroll_exports where run_id=run.id order by created_at desc,id limit 1;
   if who is null then raise exception 'Download this version first';end if;
   insert into workforce.payroll_submissions(period_id,run_id,provider,provider_gross_cents,submitted_by)values(run.period_id,run.id,who,(p_data->>'provider_gross_cents')::bigint,a)on conflict(period_id)do nothing;
   if not found then raise exception 'This payroll was already marked as submitted'using errcode='PT409';end if;
  else
   update workforce.payroll_submissions set provider_gross_cents=(p_data->>'provider_gross_cents')::bigint,version=version+1 where run_id=run.id and version=(p_data->>'version')::integer;
   if not found then raise exception 'Provider total changed; refresh before saving'using errcode='PT409';end if;
  end if;
  note:=jsonb_build_object('provider_gross_cents',p_data->'provider_gross_cents');
 else raise exception 'Unknown payroll action';end case;
 if creates then insert into workforce.mutation_receipts values('payroll',p_action,p_id,a,md5(p_data::text));end if;
 insert into workforce.audit(actor,action,subject,details)values(a,'payroll:'||p_action,p_id,note);
 return jsonb_build_object('id',p_id,'action',p_action);
end$$;

revoke all on function workforce.keep_decided(),workforce.keep_frozen(),workforce.check_bonus(),workforce.usd(numeric),workforce.old_summary_closed(),workforce.payroll_provider(),workforce.wage_floor(date,boolean),workforce.export_checks(jsonb),workforce.pay_rate_on(uuid,date),
 workforce.payroll_check(text,boolean,uuid,text),workforce.require_time_rules(),workforce.adjustment_problem(uuid,text,uuid,uuid),workforce.close_checks(uuid),workforce.payroll_build(uuid)
 from public,anon,authenticated,service_role;
revoke all on function public.payroll_read(),public.payroll_period(uuid),public.payroll_command(text,uuid,jsonb)from public,anon,authenticated,service_role;
grant execute on function public.payroll_read(),public.payroll_period(uuid),public.payroll_command(text,uuid,jsonb)to authenticated;
commit;
