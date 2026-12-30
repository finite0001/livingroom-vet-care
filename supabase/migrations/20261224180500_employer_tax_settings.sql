-- In-house payroll, part 1: what the employer told us about its own tax accounts, and the shared helpers.
-- Nothing here has a default. A value nobody entered stays missing, shows as "Needs setup" and stops a pay run from being approved.
-- Every save adds a version with the date it takes effect; nothing is edited or removed. Identifiers leave only through
-- payroll_employer_read, for pay managers. Settings follow EmployerTaxSettings in supabase/functions/_shared/payroll/contract.ts.
-- Runs after 20261224180400 (payroll codes).
begin;

-- Shared helpers for the in-house payroll migrations.
-- Same lock order as every other workforce writer: staff rows first, then the common workforce lock.
create function workforce.inhouse_lock()returns void language plpgsql security definer set search_path=pg_catalog as $$begin
 perform 1 from public.profiles order by id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));end$$;
create function workforce.keep_appended()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 raise exception 'Payroll records are permanent; add a correcting record instead'using errcode='PT409';end$$;
-- Edge functions call with the service key and pass the signed-in person they checked. That person must be a pay manager.
create function workforce.require_service_actor(p_actor uuid)returns uuid language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if p_actor is null or not workforce.can_manage(p_actor,true)then raise exception 'Assigned manager access required'using errcode='42501';end if;
 return p_actor;end$$;
-- Who can be the second person. The one rule for approving a payroll, its payments, a garnishment, a pay rate, a bank account, a pay
-- split and the clinic's payment setup.
-- p_first: whoever made what is being approved. p_about: whoever it pays. Neither may approve it. Otherwise any active pay manager may.
-- An administrator who is not a pay manager may step in while there is only one pay manager, or when every pay manager is in those lists.
-- Null means this person may approve. Otherwise FIRST, ABOUT or NO_ACCESS, and the caller says it in words.
create function workforce.pay_managers()returns uuid[]language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(array_agg(x.staff_id),'{}')from workforce.access x where x.pay_manager and public.is_active_staff(x.staff_id)$$;
create function workforce.second_person(p_actor uuid,p_first uuid[],p_about uuid[]default'{}')returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare managers uuid[]:=workforce.pay_managers();first uuid[]:=array_remove(coalesce(p_first,'{}'),null);about uuid[]:=array_remove(coalesce(p_about,'{}'),null);begin
 if p_actor is null or not coalesce(public.is_active_staff(p_actor),false)then return'NO_ACCESS';end if;
 if not p_actor=any(managers)and not(public.has_role(p_actor,'ADMIN')and(cardinality(managers)<2 or managers<@(first||about)))then return'NO_ACCESS';end if;
 return case when p_actor=any(first)then'FIRST'when p_actor=any(about)then'ABOUT'end;end$$;
-- May open the screens where a second person decides.
create function workforce.require_decider(p_actor uuid)returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if workforce.second_person(p_actor,'{}')is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;end$$;
-- Anyone who can ever be the second person for something: a pay manager, or an administrator, who may step in for one record and not another.
-- Asked before anything else, so that nobody else learns more than that they have no access. The rule for the record itself comes after.
create function workforce.require_approver(p_actor uuid)returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if not coalesce(workforce.can_manage(p_actor,true)or public.has_role(p_actor,'ADMIN'),false)then raise exception 'Assigned manager access required'using errcode='42501';end if;end$$;
-- A whole number of cents, written as a JSON number.
create function workforce.is_cents(p_value jsonb,p_low bigint default 0)returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_value is null or jsonb_typeof(p_value)<>'number'or(p_value#>>'{}')!~'^-?[0-9]{1,12}$'then return false;end if;
 return(p_value#>>'{}')::bigint>=p_low;end$$;
-- A real calendar date written YYYY-MM-DD. Postgres would also accept words such as yesterday, infinity and epoch; these do not.
create function workforce.is_day(p_text text)returns boolean language plpgsql immutable set search_path=pg_catalog as $$
declare y integer;m integer;begin
 if p_text is null or p_text!~'^(19|2[0-9])[0-9]{2}-[0-9]{2}-[0-9]{2}$'then return false;end if;
 y:=left(p_text,4)::integer;m:=substr(p_text,6,2)::integer;
 if m not between 1 and 12 then return false;end if;
 return right(p_text,2)::integer between 1 and extract(day from make_date(y,m,1)+interval'1 month'-interval'1 day');end$$;
-- Reads one date argument. Null stays null; anything that is not a plain date is refused.
create function workforce.day(p_text text)returns date language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_text is null then return null;end if;
 if not workforce.is_day(p_text)then raise exception 'Invalid request: write dates as YYYY-MM-DD'using errcode='23514';end if;
 return make_date(left(p_text,4)::integer,substr(p_text,6,2)::integer,right(p_text,2)::integer);end$$;
-- Reads one moment: a plain date and time with its offset.
create function workforce.moment(p_text text)returns timestamptz language plpgsql stable set search_path=pg_catalog as $$begin
 if p_text is null then return null;end if;
 if not workforce.is_day(left(p_text,10))or substr(p_text,11)!~'^[T ]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?(Z|[+-][01][0-9](:?[0-5][0-9])?)$'then
  raise exception 'Invalid request: write times as YYYY-MM-DDTHH:MM:SSZ'using errcode='23514';end if;
 return p_text::timestamptz;end$$;

-- Safety settings for in-house payroll: one row, made the first time a pay manager saves them.
--  bank_hold_days: how long a new or changed bank account waits before it can be paid.
--  sensitive_retention_days: how long after someone's last payday their numbers are kept. Neither has a default.
--  A change to either is a proposal (safety_versions) until a second person approves it; only then is this row written. An account
--  keeps the hold date it was given, so approving a shorter wait never shortens a hold already running.
--  require_two_step: whether these commands need a two-step sign-in. With no row, or unless someone with direct database access
--  sets it to false for one environment, it is required. No command can change it.
create table workforce.inhouse_settings(
 only_row boolean primary key default true check(only_row),require_two_step boolean not null default true,
 bank_hold_days integer check(bank_hold_days between 1 and 60),sensitive_retention_days integer check(sensitive_retention_days between 1 and 7300),
 version integer not null default 0,updated_by uuid,updated_at timestamptz not null default now());
alter table workforce.inhouse_settings enable row level security;
revoke all on workforce.inhouse_settings from public,anon,authenticated,service_role;
create table workforce.safety_versions(
 version integer primary key check(version>0),bank_hold_days integer check(bank_hold_days between 1 and 60),sensitive_retention_days integer check(sensitive_retention_days between 1 and 7300),
 saved_by uuid not null,saved_at timestamptz not null default now());
create table workforce.safety_decisions(
 version integer primary key references workforce.safety_versions(version),decision text not null check(decision in('APPROVED','REJECTED')),decided_by uuid not null,decided_at timestamptz not null default now());
create trigger inhouse_settings_no_truncate before truncate on workforce.inhouse_settings for each statement execute function workforce.keep_appended();

-- The one two-step check. Supabase puts the session's assurance level in the "aal" claim: aal1 after a password, aal2 after a
-- second factor. Commands a person calls read it from their own token. Commands an edge function calls with the service key pass
-- the level from the token the edge function verified, because the service key's own token has none.
create function workforce.require_two_step()returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if coalesce((select s.require_two_step from workforce.inhouse_settings s),true)and(auth.jwt()->>'aal')is distinct from'aal2'then
  raise exception 'Two-step sign-in required'using errcode='42501',hint='TWO_STEP_REQUIRED';end if;end$$;
create function workforce.require_two_step(p_aal text)returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if coalesce((select s.require_two_step from workforce.inhouse_settings s),true)and p_aal is distinct from'aal2'then
  raise exception 'Two-step sign-in required'using errcode='42501',hint='TWO_STEP_REQUIRED';end if;end$$;

-- For reading more than one's own rows: a pay manager who used a two-step sign-in.
create function workforce.require_pay_reader()returns uuid language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_manager(true);begin perform workforce.require_two_step();return a;end$$;
-- For a read that shows a person their own rows and a pay manager everyone's. A person's own rows need no second step. Anyone else's do,
-- and so does a pay manager's read of everybody (p_staff left out).
create function workforce.two_step_unless_own(p_actor uuid,p_staff uuid,p_manager boolean)returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if p_staff is distinct from p_actor and(p_staff is not null or coalesce(p_manager,false))then perform workforce.require_two_step();end if;end$$;

create function workforce.valid_lookback(p_value jsonb)returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_value is null then return true;end if;
 if jsonb_typeof(p_value)<>'object'then return false;end if;
 return not exists(select 1 from jsonb_each(p_value)e where e.key!~'^20[0-9]{2}$'or not workforce.is_cents(e.value));end$$;
create table workforce.employer_tax_versions(
 version integer primary key check(version>0),effective_from date not null check(isfinite(effective_from)),
 federal_deposit_schedule text check(federal_deposit_schedule in('MONTHLY','SEMIWEEKLY')),
 pay_periods_per_year integer check(pay_periods_per_year in(12,24,26,52)),
 famli_employer_share_paid boolean,
 co_withholding_frequency text check(co_withholding_frequency in('QUARTERLY','MONTHLY','WEEKLY')),
 denver_opt_enabled boolean,
 denver_opt_frequency text check(denver_opt_frequency in('MONTHLY','QUARTERLY')),
 ein text check(ein~'^[0-9]{9}$'),
 co_withholding_account text check(co_withholding_account~'^[0-9A-Za-z-]{1,30}$'),
 co_ui_account text check(co_ui_account~'^[0-9A-Za-z-]{1,30}$'),
 co_famli_account text check(co_famli_account~'^[0-9A-Za-z-]{1,30}$'),
 -- The total tax on the clinic's Form 945 for the lookback year, in cents, by the tax year it decides the deposit schedule for:
 -- {"2027": 0}. 0 means none was filed. A year that is not there was not entered yet; it is never assumed.
 form_945_lookback jsonb check(workforce.valid_lookback(form_945_lookback)),
 reason text not null check(length(btrim(reason))between 1 and 500),
 saved_by uuid not null,saved_at timestamptz not null default now(),
 check(denver_opt_frequency is null or denver_opt_enabled is true));
-- The three parts of the unemployment premium rate on the state's notice, in millionths (1.53% is 15300), for the dates each
-- covers. A date outside every row needs setup: last year's rate is never carried forward. A correction is a later row covering
-- the same dates; the latest one wins.
create table workforce.co_sui_rates(
 id uuid primary key default gen_random_uuid(),request_id uuid not null,component text not null check(component in('BASE','SUPPORT','SOLVENCY')),
 effective_from date not null,effective_to date not null,
 rate_per_million integer not null check(rate_per_million between 0 and 200000),
 source text not null check(length(btrim(source))between 1 and 300),
 saved_by uuid not null,saved_at timestamptz not null default now(),seq bigint generated always as identity,
 unique(request_id,component),check(effective_to>=effective_from and effective_to-effective_from<=366));
do $$declare n text;begin foreach n in array array['employer_tax_versions','co_sui_rates','safety_versions','safety_decisions']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.keep_appended()',n||'_permanent',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

-- One part of the rate on one payday, as the contract's CoSuiRate. Null when no notice covers that date.
create function workforce.co_sui_rate_on(p_component text,p_on date)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('ratePerMillion',r.rate_per_million,'effectiveFrom',r.effective_from,'effectiveTo',r.effective_to)
 from workforce.co_sui_rates r where r.component=p_component and p_on between r.effective_from and r.effective_to order by r.seq desc limit 1$$;
-- The version in force on a date: the latest start date that has arrived, and the latest save for that start date.
create function workforce.employer_version_on(p_on date)returns workforce.employer_tax_versions language sql stable security definer set search_path=pg_catalog as $$
 select v from workforce.employer_tax_versions v where v.effective_from<=p_on order by v.effective_from desc,v.version desc limit 1$$;
-- What the tax calculation needs for one payday, and what is still missing. "settings" is null until nothing is missing.
create function workforce.employer_tax_on(p_on date)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare v workforce.employer_tax_versions:=workforce.employer_version_on(p_on);missing text[]:='{}';
 base jsonb:=workforce.co_sui_rate_on('BASE',p_on);support jsonb:=workforce.co_sui_rate_on('SUPPORT',p_on);solvency jsonb:=workforce.co_sui_rate_on('SOLVENCY',p_on);begin
 if v.federal_deposit_schedule is null then missing:=missing||'FEDERAL_DEPOSIT_SCHEDULE'::text;end if;
 if v.pay_periods_per_year is null then missing:=missing||'PAY_PERIODS_PER_YEAR'::text;end if;
 if v.famli_employer_share_paid is null then missing:=missing||'FAMLI_EMPLOYER_SHARE'::text;end if;
 if v.co_withholding_frequency is null then missing:=missing||'CO_WITHHOLDING_FREQUENCY'::text;end if;
 if v.denver_opt_enabled is null then missing:=missing||'DENVER_OPT'::text;
 elsif v.denver_opt_enabled and v.denver_opt_frequency is null then missing:=missing||'DENVER_OPT_FREQUENCY'::text;end if;
 if v.ein is null then missing:=missing||'EIN'::text;end if;
 if v.co_withholding_account is null then missing:=missing||'CO_WITHHOLDING_ACCOUNT'::text;end if;
 if v.co_ui_account is null then missing:=missing||'CO_UI_ACCOUNT'::text;end if;
 if v.co_famli_account is null then missing:=missing||'CO_FAMLI_ACCOUNT'::text;end if;
 if base is null then missing:=missing||'CO_SUI_BASE_RATE'::text;end if;
 if support is null then missing:=missing||'CO_SUI_SUPPORT_RATE'::text;end if;
 if solvency is null then missing:=missing||'CO_SUI_SOLVENCY_RATE'::text;end if;
 return jsonb_build_object('version',coalesce(v.version,0),'missing',to_jsonb(missing),'denver_opt_frequency',v.denver_opt_frequency,
  'settings',case when cardinality(missing)=0 then jsonb_build_object('payPeriodsPerYear',v.pay_periods_per_year,'coSuiRates',jsonb_build_object('base',base,'support',support,'solvency',solvency),
   'famliEmployerSharePaid',v.famli_employer_share_paid,'federalDepositSchedule',v.federal_deposit_schedule,'coloradoWithholdingFrequency',v.co_withholding_frequency,
   'denverOptEnabled',v.denver_opt_enabled)end);end$$;

create function public.payroll_employer_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare today date:=(now()at time zone'America/Denver')::date;v workforce.employer_tax_versions;live workforce.employer_tax_versions;begin
 perform workforce.require_pay_reader();
 select * into v from workforce.employer_tax_versions order by version desc limit 1;
 live:=workforce.employer_version_on(today);
 return jsonb_build_object('version',coalesce(v.version,0),'today',today,'needs_setup',workforce.employer_tax_on(today)->'missing',
  -- "settings" is the latest save, for editing. "in_force_version" is the one that applies today.
  'settings',case when v.version is not null then to_jsonb(v)-'version'-'reason'-'saved_by'-'saved_at'end,'in_force_version',live.version,
  'history',(select coalesce(jsonb_agg(jsonb_build_object('version',h.version,'effective_from',h.effective_from,'reason',h.reason,'saved_at',h.saved_at,'saved_by',s.full_name)order by h.version desc),'[]')
   from workforce.employer_tax_versions h left join public.profiles s on s.id=h.saved_by),
  'co_sui_today',jsonb_build_object('base',workforce.co_sui_rate_on('BASE',today),'support',workforce.co_sui_rate_on('SUPPORT',today),'solvency',workforce.co_sui_rate_on('SOLVENCY',today)),
  'co_sui_rates',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'component',r.component,'effective_from',r.effective_from,'effective_to',r.effective_to,'rate_per_million',r.rate_per_million,
    'source',r.source,'saved_at',r.saved_at,'saved_by',s.full_name)order by r.effective_from desc,r.seq desc),'[]')from workforce.co_sui_rates r left join public.profiles s on s.id=r.saved_by));end$$;

-- Saves the whole set as the next version. A value left out or null is stored as missing, never guessed. One exception: form_945_lookback
-- left out keeps the amounts on file, so a form that does not show them cannot erase them. When sent, it is the whole list of years.
create function public.payroll_employer_save(p_data jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();v workforce.employer_tax_versions;starts date;changed text[];
 allowed text[]:=array['effective_from','federal_deposit_schedule','pay_periods_per_year','famli_employer_share_paid','co_withholding_frequency','denver_opt_enabled','denver_opt_frequency',
  'ein','co_withholding_account','co_ui_account','co_famli_account','form_945_lookback','reason'];begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_data is null or p_version is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000 or exists(select 1 from jsonb_object_keys(p_data)k where k<>all(allowed))
  or exists(select 1 from jsonb_each(p_data)e where e.key<>'form_945_lookback'and jsonb_typeof(e.value)not in('string','number','boolean','null'))then raise exception 'Invalid request'using errcode='23514';end if;
 if not workforce.valid_lookback(nullif(p_data->'form_945_lookback','null'))then raise exception 'Enter the Form 945 total for each tax year in whole cents, or 0 if none was filed'using errcode='23514';end if;
 starts:=workforce.day(p_data->>'effective_from');
 if starts is null then raise exception 'Choose the date these settings take effect'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into v from workforce.employer_tax_versions order by version desc limit 1;
 if coalesce(v.version,0)<>p_version then raise exception 'Employer tax setup changed; refresh before saving'using errcode='PT409';end if;
 if not p_data?'form_945_lookback'then p_data:=p_data||jsonb_build_object('form_945_lookback',v.form_945_lookback);end if;
 select coalesce(array_agg(k order by k),'{}')into changed from unnest(allowed)k where k<>'reason'and(p_data->k is distinct from to_jsonb(v)->k)
  and not(coalesce(p_data->k,'null')='null'and coalesce(to_jsonb(v)->k,'null')='null');
 if cardinality(changed)=0 then raise exception 'Nothing has changed'using errcode='23514';end if;
 begin
  insert into workforce.employer_tax_versions(version,effective_from,federal_deposit_schedule,pay_periods_per_year,famli_employer_share_paid,co_withholding_frequency,denver_opt_enabled,denver_opt_frequency,
    ein,co_withholding_account,co_ui_account,co_famli_account,form_945_lookback,reason,saved_by)
   values(p_version+1,starts,p_data->>'federal_deposit_schedule',(p_data->>'pay_periods_per_year')::integer,(p_data->>'famli_employer_share_paid')::boolean,p_data->>'co_withholding_frequency',
    (p_data->>'denver_opt_enabled')::boolean,p_data->>'denver_opt_frequency',p_data->>'ein',p_data->>'co_withholding_account',p_data->>'co_ui_account',p_data->>'co_famli_account',nullif(p_data->'form_945_lookback','null'),p_data->>'reason',a);
 -- Said in our own words: the database's own message would repeat the whole row, with the EIN and the state account numbers in it.
 exception when invalid_text_representation or numeric_value_out_of_range or check_violation or not_null_violation then raise exception 'Check the employer tax entries'using errcode='23514';end;
 -- The audit entry names what changed. It never holds an identifier.
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:employer_tax',a,jsonb_build_object('version',p_version+1,'effective_from',starts,'changed',to_jsonb(changed)));
 return public.payroll_employer_read();end$$;

-- One rate notice. p_data: effective_from, effective_to (left out: December 31 of the same year, because the state sets rates one
-- calendar year at a time), source, and any of base, support, solvency in millionths. A part left out stays as it was.
create function public.payroll_employer_rate_save(p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();prior workforce.mutation_receipts;starts date;ends date;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>2000
  or exists(select 1 from jsonb_object_keys(p_data)k where k not in('effective_from','effective_to','source','base','support','solvency'))then raise exception 'Invalid request'using errcode='23514';end if;
 starts:=workforce.day(p_data->>'effective_from');ends:=coalesce(workforce.day(p_data->>'effective_to'),make_date(extract(year from starts)::integer,12,31));
 if starts is null then raise exception 'Choose the first payday this notice covers'using errcode='23514';end if;
 if num_nonnulls(p_data->>'base',p_data->>'support',p_data->>'solvency')=0
  or exists(select 1 from unnest(array['base','support','solvency'])k where p_data->>k is not null and not workforce.is_cents(p_data->k))then
  raise exception 'Enter the rates from the notice in millionths'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into prior from workforce.mutation_receipts where area='inhouse'and action='co_sui_rate'and id=p_id;
 if found then
  if prior.actor<>a or prior.payload_hash<>md5(p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action','co_sui_rate');end if;
 begin
  insert into workforce.co_sui_rates(request_id,component,effective_from,effective_to,rate_per_million,source,saved_by)
   select p_id,upper(k),starts,ends,(p_data->>k)::integer,p_data->>'source',a from unnest(array['base','support','solvency'])k where p_data->>k is not null;
 exception when numeric_value_out_of_range or not_null_violation or check_violation then raise exception 'Check the rates, dates and source from the notice'using errcode='23514';end;
 insert into workforce.mutation_receipts values('inhouse','co_sui_rate',p_id,a,md5(p_data::text));
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:co_sui_rate',p_id,
  jsonb_build_object('effective_from',starts,'effective_to',ends,'base',p_data->'base','support',p_data->'support','solvency',p_data->'solvency'));
 return jsonb_build_object('id',p_id,'action','co_sui_rate');end$$;

-- The values in force, and "pending": a change still waiting for a second person. "version" is the newest one saved, for saving again.
create function public.payroll_safety_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();s workforce.inhouse_settings;v workforce.safety_versions;begin
 perform workforce.require_decider(a);perform workforce.require_two_step();
 select * into s from workforce.inhouse_settings;select * into v from workforce.safety_versions order by version desc limit 1;
 return jsonb_build_object('version',coalesce(v.version,0),'bank_hold_days',s.bank_hold_days,'sensitive_retention_days',s.sensitive_retention_days,'two_step_required',coalesce(s.require_two_step,true),
  'needs_setup',to_jsonb(array_remove(array[case when s.bank_hold_days is null then'BANK_HOLD_DAYS'end,case when s.sensitive_retention_days is null then'SENSITIVE_RETENTION_DAYS'end],null)),
  'pending',case when v.version is not null and not exists(select 1 from workforce.safety_decisions d where d.version=v.version)then
   jsonb_build_object('version',v.version,'bank_hold_days',v.bank_hold_days,'sensitive_retention_days',v.sensitive_retention_days,'saved_by',(select full_name from public.profiles where id=v.saved_by),'saved_at',v.saved_at,
    'can_decide',workforce.second_person(a,array[v.saved_by])is null)end);end$$;
-- p_data: bank_hold_days, sensitive_retention_days. A value left out or null is stored as missing. Nothing changes until someone else approves it.
create function public.payroll_safety_save(p_data jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();hold integer;keep integer;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_data is null or p_version is null or jsonb_typeof(p_data)<>'object'or exists(select 1 from jsonb_each(p_data)e where e.key not in('bank_hold_days','sensitive_retention_days')
  or not(e.value='null'::jsonb or workforce.is_cents(e.value)))then raise exception 'Invalid request'using errcode='23514';end if;
 hold:=case when(p_data->>'bank_hold_days')::bigint>7300 then 7301 else(p_data->>'bank_hold_days')::integer end;keep:=case when(p_data->>'sensitive_retention_days')::bigint>7300 then 7301 else(p_data->>'sensitive_retention_days')::integer end;
 if hold not between 1 and 60 then raise exception 'Choose a bank account wait of 1 to 60 days'using errcode='23514';end if;
 if keep not between 1 and 7300 then raise exception 'Choose how long to keep numbers, from 1 to 7,300 days'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if coalesce((select max(version)from workforce.safety_versions),0)<>p_version then raise exception 'These settings changed; refresh before saving'using errcode='PT409';end if;
 insert into workforce.safety_versions(version,bank_hold_days,sensitive_retention_days,saved_by)values(p_version+1,hold,keep,a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:safety_settings',a,jsonb_build_object('version',p_version+1,'bank_hold_days',hold,'sensitive_retention_days',keep));
 return public.payroll_safety_read();end$$;
-- A second person approves or rejects the newest change.
create function public.payroll_safety_decide(p_version integer,p_decision text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();v workforce.safety_versions;s workforce.inhouse_settings;prior workforce.safety_decisions;problem text;begin
 perform workforce.require_approver(a);perform workforce.require_two_step();
 if p_version is null or p_decision is null or p_decision not in('APPROVED','REJECTED')then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 perform workforce.require_decider(a);
 select * into v from workforce.safety_versions where version=p_version;
 if v.version is null then raise exception 'Record not found'using errcode='23514';end if;
 problem:=workforce.second_person(a,array[v.saved_by]);
 if p_decision='APPROVED'and problem is not null then raise exception 'Someone other than the person who made this change must approve it'using errcode='42501';end if;
 select * into prior from workforce.safety_decisions where version=p_version;
 if found then
  if prior.decision<>p_decision or prior.decided_by<>a then raise exception 'This change was already decided; refresh'using errcode='PT409';end if;
  return public.payroll_safety_read();end if;
 if exists(select 1 from workforce.safety_versions where version>p_version)then raise exception 'These settings changed; refresh before deciding'using errcode='PT409';end if;
 select * into s from workforce.inhouse_settings;
 insert into workforce.safety_decisions(version,decision,decided_by)values(p_version,p_decision,a);
 if p_decision='APPROVED'then
  insert into workforce.inhouse_settings(bank_hold_days,sensitive_retention_days,version,updated_by)values(v.bank_hold_days,v.sensitive_retention_days,p_version,a)
   on conflict(only_row)do update set bank_hold_days=excluded.bank_hold_days,sensitive_retention_days=excluded.sensitive_retention_days,version=p_version,updated_by=a,updated_at=now();end if;
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:safety_decide',a,jsonb_build_object('version',p_version,'decision',p_decision,'bank_hold_days',v.bank_hold_days,'sensitive_retention_days',v.sensitive_retention_days,
  'was_bank_hold_days',s.bank_hold_days,'was_sensitive_retention_days',s.sensitive_retention_days));
 return public.payroll_safety_read();end$$;

revoke all on function workforce.valid_lookback(jsonb),workforce.inhouse_lock(),workforce.keep_appended(),workforce.require_service_actor(uuid),workforce.pay_managers(),workforce.second_person(uuid,uuid[],uuid[]),workforce.require_decider(uuid),workforce.is_cents(jsonb,bigint),workforce.is_day(text),workforce.day(text),workforce.moment(text),
 workforce.require_two_step(),workforce.require_two_step(text),workforce.require_approver(uuid),workforce.require_pay_reader(),workforce.two_step_unless_own(uuid,uuid,boolean),workforce.co_sui_rate_on(text,date),workforce.employer_version_on(date),workforce.employer_tax_on(date)from public,anon,authenticated,service_role;
revoke all on function public.payroll_employer_read(),public.payroll_employer_save(jsonb,integer),public.payroll_employer_rate_save(uuid,jsonb),public.payroll_safety_read(),public.payroll_safety_save(jsonb,integer),public.payroll_safety_decide(integer,text)
 from public,anon,authenticated,service_role;
grant execute on function public.payroll_employer_read(),public.payroll_employer_save(jsonb,integer),public.payroll_employer_rate_save(uuid,jsonb),public.payroll_safety_read(),public.payroll_safety_save(jsonb,integer),public.payroll_safety_decide(integer,text)
 to authenticated;
commit;
