-- In-house payroll, part 5: the paychecks and tax amounts of an approved run, written once and never changed.
-- The stored JSON is the Paystub and Liability shape in supabase/functions/_shared/payroll/contract.ts. The database does not
-- calculate tax. It refuses a batch unless the run is approved, every paycheck adds up, and the amounts owed to each agency
-- equal the tax lines on the paychecks. Years are payday years.
-- A correction never edits a paystub. It adds a REVERSAL, the exact negative of the stub it corrects, and usually a REPLACEMENT,
-- so totals over all three are what the right paycheck would have given.
-- Runs after 20261224180800 (approval lock).
begin;
-- How many keys an object has; -1 for anything that is not an object.
create function workforce.key_count(p_value jsonb)returns integer language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_value is null or jsonb_typeof(p_value)<>'object'then return -1;end if;
 return(select count(*)from jsonb_object_keys(p_value));end$$;
-- One line for each listed code, in the contract's order. taxableWagesCents is always present.
create function workforce.valid_tax_lines(p_lines jsonb,p_codes text[])returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_lines is null or jsonb_typeof(p_lines)<>'array'then return false;end if;
 if exists(select 1 from jsonb_array_elements(p_lines)t where jsonb_typeof(t)<>'object'or workforce.key_count(t)<>3 or jsonb_typeof(t->'code')is distinct from'string'
  or not(t->>'code')=any(p_codes)or not workforce.is_cents(t->'taxableWagesCents')or not workforce.is_cents(t->'cents'))then return false;end if;
 return(select array_agg(t->>'code'order by n)from jsonb_array_elements(p_lines)with ordinality z(t,n))is not distinct from p_codes;end$$;
-- EarningLine[]: one of EARNING_KINDS, hours or null, cents, and optionally rateCents, the rate the line was paid at (one line per kind and rate).
create function workforce.valid_earnings(p_lines jsonb)returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_lines is null or jsonb_typeof(p_lines)<>'array'then return false;end if;
 return not exists(select 1 from jsonb_array_elements(p_lines)e where jsonb_typeof(e)<>'object'or workforce.key_count(e-'rateCents')<>3 or not e?'hours'or(e?'rateCents'and not workforce.is_cents(e->'rateCents'))
  or coalesce(e->>'kind','')not in('REGULAR','OVERTIME_BASE','OVERTIME_PREMIUM_FLSA','OVERTIME_PREMIUM_CO','SALARY','SICK','PTO','HOLIDAY','BONUS','COMMISSION','ADJUSTMENT')
  or jsonb_typeof(e->'hours')not in('number','null')or not workforce.is_cents(e->'cents',-100000000000));end$$;
-- Deduction[]. payeeRef is optional: a reference to a stored payee, never a name or a number shaped like an account.
create function workforce.valid_deductions(p_lines jsonb)returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_lines is null or jsonb_typeof(p_lines)<>'array'then return false;end if;
 return not exists(select 1 from jsonb_array_elements(p_lines)d where jsonb_typeof(d)<>'object'or workforce.key_count(d-'payeeRef')<>4
  or coalesce(d->>'kind','')not in('RETIREMENT_PRETAX','HEALTH_PRETAX','GARNISHMENT','OTHER_POSTTAX')or jsonb_typeof(d->'label')is distinct from'string'
  or length(d->>'label')not between 1 and 100 or(d->>'label')~'[0-9]{3}[- ]?[0-9]{2}[- ]?[0-9]{4}'or not workforce.is_cents(d->'cents')or not workforce.valid_tax_form('EXEMPT_FROM',d->'lowers')
  or(d?'payeeRef'and(jsonb_typeof(d->'payeeRef')<>'string'or(d->>'payeeRef')!~'^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$'or(d->>'payeeRef')~'^[0-9-]{5,}$')));end$$;
-- Exactly the contract's Paystub keys, so nothing else can ride along. No text that looks like a Social Security number.
create function workforce.valid_paystub(s jsonb)returns boolean language plpgsql immutable set search_path=pg_catalog as $$
declare uuid_shape text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';begin
 if s is null or jsonb_typeof(s)<>'object'or workforce.key_count(s)<>15
  or not s?&array['stubId','runId','staffId','payday','periodStart','periodEnd','earnings','grossCents','deductions','employeeTaxes','employerTaxes','reimbursementCents','netCents','tablesVersion','warnings']then return false;end if;
 if exists(select 1 from unnest(array['stubId','runId','staffId','payday','periodStart','periodEnd','tablesVersion'])k where jsonb_typeof(s->k)<>'string')then return false;end if;
 if(s->>'stubId')!~uuid_shape or(s->>'runId')!~uuid_shape or(s->>'staffId')!~uuid_shape or not workforce.is_day(s->>'payday')or not workforce.is_day(s->>'periodStart')or not workforce.is_day(s->>'periodEnd')
  or length(s->>'tablesVersion')not between 1 and 100 then return false;end if;
 if not workforce.is_cents(s->'grossCents')or not workforce.is_cents(s->'netCents')or not workforce.is_cents(s->'reimbursementCents')then return false;end if;
 if jsonb_typeof(s->'warnings')<>'array'then return false;end if;
 if not workforce.valid_earnings(s->'earnings')or not workforce.valid_deductions(s->'deductions')then return false;end if;
 if exists(select 1 from jsonb_array_elements(s->'warnings')w where jsonb_typeof(w)<>'string'or length(w#>>'{}')>500 or(w#>>'{}')~'[0-9]{3}[- ]?[0-9]{2}[- ]?[0-9]{4}')then return false;end if;
 return workforce.valid_tax_lines(s->'employeeTaxes',array['FIT','SS_EE','MED_EE','ADDL_MED','CO_SIT','CO_FAMLI_EE','DEN_OPT_EE'])
  and workforce.valid_tax_lines(s->'employerTaxes',array['SS_ER','MED_ER','FUTA','CO_SUI_BASE','CO_SUI_SUPPORT','CO_SUI_SOLVENCY','CO_FAMLI_ER','DEN_OPT_ER']);end$$;
-- The same paystub with every amount and hour negated, the way negateStub in runs/util.ts does it. Null for anything malformed.
create function workforce.negate_stub(s jsonb)returns jsonb language plpgsql immutable set search_path=pg_catalog as $$
declare taxes jsonb:='{}';k text;begin
 foreach k in array array['employeeTaxes','employerTaxes']loop
  taxes:=taxes||jsonb_build_object(k,(select coalesce(jsonb_agg(t||jsonb_build_object('taxableWagesCents',-(t->>'taxableWagesCents')::numeric,'cents',-(t->>'cents')::numeric)order by n),'[]')from jsonb_array_elements(s->k)with ordinality z(t,n)));end loop;
 return s||taxes||jsonb_build_object('grossCents',-(s->>'grossCents')::numeric,'netCents',-(s->>'netCents')::numeric,'reimbursementCents',-(s->>'reimbursementCents')::numeric,
  'earnings',(select coalesce(jsonb_agg(e||jsonb_build_object('hours',-(e->>'hours')::numeric,'cents',-(e->>'cents')::numeric)order by n),'[]')from jsonb_array_elements(s->'earnings')with ordinality z(e,n)),
  'deductions',(select coalesce(jsonb_agg(d||jsonb_build_object('cents',-(d->>'cents')::numeric)order by n),'[]')from jsonb_array_elements(s->'deductions')with ordinality z(d,n)));
exception when others then return null;end$$;
-- Whether a paystub adds up: gross is its earnings; net is gross less employee taxes and deductions, plus reimbursements.
create function workforce.stub_adds_up(s jsonb)returns boolean language sql immutable set search_path=pg_catalog as $$
 select(s->>'grossCents')::bigint=(select coalesce(sum((e->>'cents')::bigint),0)from jsonb_array_elements(s->'earnings')e)
  and(s->>'netCents')::bigint=(s->>'grossCents')::bigint-(select coalesce(sum((t->>'cents')::bigint),0)from jsonb_array_elements(s->'employeeTaxes')t)
   -(select coalesce(sum((d->>'cents')::bigint),0)from jsonb_array_elements(s->'deductions')d)+(s->>'reimbursementCents')::bigint$$;
-- The contract's Liability. Only a correction may owe less than zero: it takes back what the wrong paycheck owed.
create function workforce.valid_liability(l jsonb,p_low bigint default 0)returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 if l is null or jsonb_typeof(l)<>'object'or workforce.key_count(l)<>6 or not l?&array['runId','payday','agency','returnPeriodEnd','lines','cents']then return false;end if;
 if jsonb_typeof(l->'runId')<>'string'or not workforce.is_day(l->>'payday')or jsonb_typeof(l->'returnPeriodEnd')<>'string'or not workforce.is_day(l->>'returnPeriodEnd')
  or coalesce(l->>'agency','')not in('IRS_941','IRS_940','IRS_945','CO_DOR','CO_UI','CO_FAMLI','DENVER_OPT')or not workforce.is_cents(l->'cents',p_low)or jsonb_typeof(l->'lines')<>'array'then return false;end if;
 if exists(select 1 from jsonb_array_elements(l->'lines')t where jsonb_typeof(t)<>'object'or workforce.key_count(t)<>2
  or workforce.tax_agency(t->>'code')is distinct from l->>'agency'or not workforce.is_cents(t->'cents',p_low))then return false;end if;
 -- The return period ends on or after the payday and never in a later year.
 if l->>'returnPeriodEnd'<l->>'payday'or left(l->>'returnPeriodEnd',4)<>left(l->>'payday',4)then return false;end if;
 return(select count(*)=count(distinct t->>'code')from jsonb_array_elements(l->'lines')t);end$$;

-- One row per run that has been written: the receipt for the whole batch.
create table workforce.paystub_batches(
 run_id uuid primary key references workforce.payroll_approvals(run_id),content_sha256 text not null check(content_sha256~'^[0-9a-f]{64}$'),
 stub_count integer not null check(stub_count>=0),written_by uuid not null,written_at timestamptz not null default clock_timestamp());
create table workforce.paystubs(
 id uuid primary key,run_id uuid not null references workforce.paystub_batches(run_id),staff_id uuid not null references public.profiles(id),
 payday date not null,payday_year integer not null,period_start date not null,period_end date not null,
 gross_cents bigint not null,net_cents bigint not null,
 correction_role text check(correction_role in('REVERSAL','REPLACEMENT')),corrects_stub_id uuid references workforce.paystubs(id),
 content jsonb not null check(coalesce(workforce.valid_paystub(case when correction_role='REVERSAL'then workforce.negate_stub(content)else content end),false)),content_sha256 text not null check(content_sha256~'^[0-9a-f]{64}$'),
 unique(run_id,corrects_stub_id,correction_role),check(payday_year=extract(year from payday)::integer),
 check((correction_role is null)=(corrects_stub_id is null)),
 check(case when correction_role='REVERSAL'then gross_cents<=0 and net_cents<=0 else gross_cents>=0 and net_cents>=0 end),
 check(content->>'stubId'=id::text and content->>'runId'=run_id::text and content->>'staffId'=staff_id::text and content->>'payday'=to_char(payday,'YYYY-MM-DD')));
-- One paystub a person in a run, except in a correction run.
create unique index paystubs_one_each on workforce.paystubs(run_id,staff_id)where correction_role is null;
create index paystubs_corrects on workforce.paystubs(corrects_stub_id)where corrects_stub_id is not null;
create index paystubs_staff_year on workforce.paystubs(staff_id,payday_year,payday);
create index paystubs_payday on workforce.paystubs(payday);
create table workforce.liabilities(
 id uuid primary key default gen_random_uuid(),run_id uuid not null references workforce.paystub_batches(run_id),
 agency text not null check(agency in('IRS_941','IRS_940','IRS_945','CO_DOR','CO_UI','CO_FAMLI','DENVER_OPT')),payday date not null,payday_year integer not null,return_period_end date not null,
 cents bigint not null,content jsonb not null check(workforce.valid_liability(content,-100000000000)),
 unique(run_id,agency,payday),check(payday_year=extract(year from payday)::integer),
 check(content->>'runId'=run_id::text and content->>'agency'=agency and content->>'payday'=to_char(payday,'YYYY-MM-DD')and content->>'returnPeriodEnd'=to_char(return_period_end,'YYYY-MM-DD')and(content->>'cents')::bigint=cents));
create index liabilities_agency_payday on workforce.liabilities(agency,payday);
create index liabilities_year on workforce.liabilities(payday_year);
do $$declare n text;begin foreach n in array array['paystub_batches','paystubs','liabilities']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.keep_appended()',n||'_permanent',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

-- What a run's paystubs must contain, by the kind of run. Each answer is a problem in plain words, or null.
create function workforce.stubs_problem(p_run workforce.payroll_runs,p_stubs jsonb)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare c jsonb:=p_run.content;n integer;staff uuid[];bad text;begin
 if p_run.kind='SKIP'then return'This payroll was skipped, so it has no paystubs';end if;
 if p_run.kind in('US_CONTRACTOR','NON_US_CONTRACTOR')then return case when jsonb_array_length(p_stubs)>0 then'Contractors do not get paystubs'end;end if;
 if jsonb_array_length(p_stubs)=0 and not(p_run.kind='FIX_MISTAKE'and coalesce(c->'request'->'reversesUnpaid','{}')?'paymentIds')then return'Write one paystub for each person in this payroll, and nobody else';end if;
 if exists(select 1 from jsonb_array_elements(p_stubs)s where s->>'runId'<>p_run.id::text)then return'Paystubs do not belong to this payroll';end if;
 -- Outside pay and corrections were approved as finished paystubs. Exactly those are written.
 if p_run.kind in('EXTERNAL_PAY','FIX_MISTAKE')then
  return case when(select jsonb_agg(s order by s->>'stubId')from jsonb_array_elements(p_stubs)s)is distinct from
   (select jsonb_agg(x->'stub'order by x->'stub'->>'stubId')from jsonb_array_elements(c->'request'->'records')x)then'These are not the paystubs that were approved'end;end if;
 -- Bound to this run: its payday, its period and exactly the people it pays.
 if exists(select 1 from jsonb_array_elements(p_stubs)s where s->>'payday'is distinct from c->>'payday'or s->>'periodStart'is distinct from c->'period'->>'starts_on'
  or s->>'periodEnd'is distinct from c->'period'->>'ends_on')then return'Paystubs do not belong to this payroll';end if;
 select count(*),array_agg((s->>'staffId')::uuid)into n,staff from jsonb_array_elements(p_stubs)s;
 if n<>(select count(distinct s->>'staffId')from jsonb_array_elements(p_stubs)s)or n<>(select count(distinct s->>'stubId')from jsonb_array_elements(p_stubs)s)
  or not(staff<@workforce.run_staff(c)and staff@>workforce.run_staff(c))then return'Write one paystub for each person in this payroll, and nobody else';end if;
 select s->>'staffId'into bad from jsonb_array_elements(p_stubs)s where not workforce.stub_adds_up(s)limit 1;
 if bad is not null then return'A paystub does not add up (staff '||bad||')';end if;
 select s->>'staffId'into bad from jsonb_array_elements(p_stubs)s where(s->>'reimbursementCents')::bigint<>
  (select coalesce(sum((x->>'amount_cents')::bigint),0)from jsonb_array_elements(coalesce(c->'reimbursements','[]'))x where x->>'staff_id'=s->>'staffId')limit 1;
 if bad is not null then return'A paystub''s reimbursements differ from the approved payroll (staff '||bad||')';end if;
 -- An off-cycle run was approved with each person's pay lines written out. They may not change afterwards.
 if p_run.kind='OFF_CYCLE'then
  select s->>'staffId'into bad from jsonb_array_elements(p_stubs)s join jsonb_array_elements(c->'request'->'people')x on x->>'staffId'=s->>'staffId'
   where s->'earnings'<>x->'earnings'limit 1;
  if bad is not null then return'A paystub''s pay lines differ from the approved payroll (staff '||bad||')';end if;
 end if;
 return null;end$$;

-- Pay is worked out from the year so far, read by payday when it is calculated. So pay may not be added before pay that was already worked
-- out for the same person in the same year: that later check would never know about it.
-- Looks at every other run that has paystubs, was not reversed, and pays any of the same people that year. Null when this run comes last.
-- Two kinds may be dated before pay already worked out: final pay, which the law can require at once, and pay already made outside, on its true
-- date. A correction is too. These are worked out counting the later paychecks, and request.recalculatedStubIds must name exactly those: see
-- later_stubs. The list is compared when the paystubs are written, under the lock, so a payroll worked out in between is noticed. A correction's
-- list is compared when it is saved and approved as well.
-- Pay on the same day counts as earlier for whichever is worked out second. p_same_day refuses it, for a caller that cannot show it was counted.
-- Whether p_listed names exactly the later_stubs that still stand: not a reversal, and not corrected since. A correction in between changes
-- that set, so it is noticed. The paystubs a correction itself undoes are in its records, so listing them or not is the same.
create function workforce.recalculated_problem(p_run workforce.payroll_runs,p_listed jsonb)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare fix boolean:=p_run.kind='FIX_MISTAKE';own text[];listed text[];miss record;begin
 if coalesce(jsonb_typeof(p_listed),'null')not in('null','array')then return'The list of later paychecks is not in the agreed form';end if;
 select coalesce(array_agg(x->>'originalStubId')filter(where x->>'originalStubId'is not null),'{}')into own from jsonb_array_elements(case when fix then coalesce(p_run.content->'request'->'records','[]')else'[]'end)x;
 select coalesce(array_agg(x),'{}')into listed from jsonb_array_elements_text(case when jsonb_typeof(p_listed)='array'then p_listed else'[]'end)x;
 select s.payday,p.full_name into miss from workforce.later_stubs(p_run)s left join public.profiles p on p.id=s.staff_id where s.correction_role is distinct from'REVERSAL'and not workforce.stub_corrected(s.id) and not s.id::text=any(own||listed)order by s.payday desc,p.full_name limit 1;
 if found then return coalesce(miss.full_name,'Someone')||case when fix then' was already paid on 'else'''s pay for 'end||to_char(miss.payday,'FMMonth FMDD, YYYY')||case when fix then', which this correction does not count. Work out the correction again so it includes that paycheck'
  else' was already worked out, and these paystubs do not count it. Work them out again so they do'end;end if;
 if exists(select 1 from unnest(listed)x where not x=any(own)and not exists(select 1 from workforce.later_stubs(p_run)s where s.id::text=x and s.correction_role is distinct from'REVERSAL'and not workforce.stub_corrected(s.id)))then
  return'The later paychecks this counted have changed since it was worked out. Work it out again';end if;
 return null;end$$;
create function workforce.order_problem(p_run workforce.payroll_runs,p_same_day boolean default false)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare c jsonb:=p_run.content;later record;d text;who text;begin
 if p_run.kind in('SKIP','US_CONTRACTOR','NON_US_CONTRACTOR','FINAL_PAY','EXTERNAL_PAY')or workforce.day(c->>'payday')is null then return null;end if;
 if p_run.kind='FIX_MISTAKE'then
  d:=workforce.recalculated_problem(p_run,c->'request'->'recalculatedStubIds');
  if d is not null then return d;end if;
 else
  select s.payday,p.full_name,s.payday=workforce.day(c->>'payday')as same into later from workforce.later_stubs(p_run)s join public.profiles p on p.id=s.staff_id
   where s.correction_role is distinct from'REVERSAL'and not workforce.stub_corrected(s.id)and(p_same_day or s.payday>workforce.day(c->>'payday'))order by s.payday desc,p.full_name limit 1;
  if not found then return null;end if;
  d:=to_char(later.payday,'FMMonth FMDD, YYYY');
  return coalesce(later.full_name,'Someone')||'''s pay for '||d||' was already worked out. Date this pay '||case when later.same then'after 'else'on or after 'end||d||', or use Fix a payroll mistake';
 end if;
 -- A correction is worked out before it is stored. Anything calculated for the same people since then was not counted in it.
 if p_run.kind='FIX_MISTAKE'then
  select p.full_name into who from jsonb_array_elements(coalesce(c->'request'->'records','[]'))x join workforce.paystubs s on s.staff_id=(x->'stub'->>'staffId')::uuid and s.payday_year=left(x->'stub'->>'payday',4)::integer
   join workforce.paystub_batches b on b.run_id=s.run_id join public.profiles p on p.id=s.staff_id where s.run_id<>p_run.id and b.written_at>p_run.created_at and not workforce.superseded(s.run_id)limit 1;
  if found then return coalesce(who,'Someone')||' was paid again after this correction was worked out. Work out the correction again';end if;
 end if;
 return null;end$$;
create function workforce.check_run_order()returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;bad text;begin
 if tg_table_name='payroll_runs'then run:=new;else select * into run from workforce.payroll_runs where id=new.run_id;end if;
 bad:=workforce.order_problem(run);
 if bad is not null then raise exception '%',bad using errcode='PT409',hint='PAY_OUT_OF_ORDER';end if;
 return new;end$$;
create trigger payroll_runs_order before insert on workforce.payroll_runs for each row execute function workforce.check_run_order();
create trigger payroll_approvals_order before insert on workforce.payroll_approvals for each row execute function workforce.check_run_order();
-- Who may work out one run: a pay manager, or for that run only the administrator who steps in as its second person. Before the approval
-- they may look at the figures while they could approve it. After their own approval, while it stands, they may also make the paystubs.
create function workforce.require_run_actor(p_actor uuid,p_run uuid,p_write boolean)returns void language plpgsql stable security definer set search_path=pg_catalog as $$begin
 if coalesce(workforce.can_manage(p_actor,true),false)then return;end if;
 if p_actor is not null and coalesce(public.is_active_staff(p_actor),false)and public.has_role(p_actor,'ADMIN')then
  if workforce.is_approved(p_run)then
   if exists(select 1 from workforce.payroll_approvals a where a.run_id=p_run and a.approved_by=p_actor)then return;end if;
  elsif not p_write and not workforce.superseded(p_run)and workforce.sent_back_problem(p_run,'RUN')is null and(select r.problem from workforce.approval_rule(p_run,p_actor)r)is null
   and not exists(select 1 from workforce.payroll_runs q join workforce.payroll_runs n on n.period_id=q.period_id and n.version>q.version where q.id=p_run)then return;end if;end if;
 raise exception 'Assigned manager access required'using errcode='42501';end$$;
-- Service role only, one transaction: every paycheck and every agency amount for one approved run, or nothing.
-- p_basis: the "basis" payroll_calc_inputs gave with the year-to-date figures these were worked out from. Without it, pay on the same day as
-- another run's is refused. p_tables: {"2026": fingerprint}, the fingerprint of the server's own tax tables for the year of every payday here.
-- p_recalculated_stub_ids: final pay only, the ids of the standing "later_stubs" of payroll_calc_inputs these were worked out with. Left out, the list in the
-- run's own request.recalculatedStubIds is used, as it always is for a correction or outside pay.
create function public.payroll_stubs_write(p_actor uuid,p_run uuid,p_stubs jsonb,p_liabilities jsonb,p_aal text default null,p_basis text default null,p_tables jsonb default null,p_recalculated_stub_ids jsonb default null)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;prior workforce.paystub_batches;digest text;n integer;bad text;fix boolean;low bigint;begin
 perform workforce.inhouse_lock();
 perform workforce.require_run_actor(p_actor,p_run,true);perform workforce.require_two_step(p_aal);
 if p_run is null or p_stubs is null or p_liabilities is null or jsonb_typeof(p_stubs)<>'array'or jsonb_typeof(p_liabilities)<>'array'
  or jsonb_array_length(p_stubs)>500 or length(p_stubs::text)>5000000 or length(p_liabilities::text)>100000 then raise exception 'Invalid request'using errcode='23514';end if;
 select * into run from workforce.payroll_runs where id=p_run;
 if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
 if not workforce.is_approved(p_run)then raise exception 'Approve this payroll before making paystubs'using errcode='PT409';end if;
 digest:=encode(sha256(convert_to(p_stubs::text||p_liabilities::text,'UTF8')),'hex');
 select * into prior from workforce.paystub_batches where run_id=p_run;
 if found then
  if prior.content_sha256<>digest then raise exception 'Paystubs for this payroll were already written and cannot change'using errcode='PT409';end if;
  return jsonb_build_object('run_id',p_run,'stubs',prior.stub_count,'sha256',digest);end if;
 -- The tables these were worked out with must be the ones two people signed, for the year of each payday.
 bad:=workforce.tables_problem((select array_agg(distinct left(d,4)::integer)from(select run.content->>'payday'as d union all select s->>'payday'from jsonb_array_elements(p_stubs)s)x where workforce.is_day(d)),p_tables);
 if bad is not null then raise exception '%',bad using errcode='PT409',hint='TAX_YEAR_NOT_SIGNED';end if;
 if p_recalculated_stub_ids is not null and run.kind<>'FINAL_PAY'then raise exception 'Invalid request'using errcode='23514';end if;
 bad:=case when run.kind in('FINAL_PAY','EXTERNAL_PAY')then workforce.recalculated_problem(run,coalesce(p_recalculated_stub_ids,run.content->'request'->'recalculatedStubIds'))else workforce.order_problem(run,p_basis is null)end;
 if bad is not null then raise exception '%',bad using errcode='PT409',hint='PAY_OUT_OF_ORDER';end if;
 if run.kind not in('FIX_MISTAKE','EXTERNAL_PAY')and p_basis is not null and p_basis<>workforce.ytd_basis(p_run)then raise exception 'Someone in this payroll was paid again after these paystubs were worked out. Make them again'using errcode='PT409',hint='PAY_OUT_OF_ORDER';end if;
 fix:=run.kind='FIX_MISTAKE';low:=case when fix then -100000000000 else 0 end;n:=jsonb_array_length(p_stubs);
 -- Corrections were checked, line by line, when they were frozen; they are checked again here.
 if fix then bad:=workforce.special_problem(p_run);if bad is not null then raise exception '%',bad using errcode='PT409';end if;
 elsif exists(select 1 from jsonb_array_elements(p_stubs)s where not workforce.valid_paystub(s))then raise exception 'A paystub is not in the agreed form'using errcode='23514';end if;
 if exists(select 1 from jsonb_array_elements(p_liabilities)l where not workforce.valid_liability(l,low))then raise exception 'A liability is not in the agreed form'using errcode='23514';end if;
 bad:=workforce.stubs_problem(run,p_stubs);
 if bad is not null then raise exception '%',bad using errcode='23514';end if;
 if exists(select 1 from jsonb_array_elements(p_liabilities)l where l->>'runId'<>p_run::text or not(l->>'payday'=run.content->>'payday'
   or(fix and exists(select 1 from jsonb_array_elements(p_stubs)s where s->>'payday'=l->>'payday'))))then raise exception 'Paystubs do not belong to this payroll'using errcode='23514';end if;
 -- What is owed equals the tax lines on the paychecks and the backup withholding on contractor payments, payday by payday and
 -- code by code, and each agency total equals its lines.
 if(select count(*)<>count(distinct(l->>'agency',l->>'payday'))from jsonb_array_elements(p_liabilities)l)
  or exists(select 1 from jsonb_array_elements(p_liabilities)l where(l->>'cents')::bigint<>(select coalesce(sum((t->>'cents')::bigint),0)from jsonb_array_elements(l->'lines')t))
  or exists(with paid as(select x.day,x.code,sum(x.cents)as cents from(
     select s->>'payday'as day,t->>'code'as code,(t->>'cents')::bigint as cents from jsonb_array_elements(p_stubs)s cross join lateral jsonb_array_elements((s->'employeeTaxes')||(s->'employerTaxes'))t
     union all select run.content->>'payday','BACKUP_WH',(x->>'backupWithholdingCents')::bigint from jsonb_array_elements(coalesce(run.content->'request'->'contractors','[]'))x
     union all select run.content->>'payday','BACKUP_WH',-(x->>'backupWithholdingCents')::bigint from jsonb_array_elements(workforce.payments_taken_back(run))x)x group by 1,2),
    owed as(select l->>'payday'as day,t->>'code'as code,sum((t->>'cents')::bigint)as cents from jsonb_array_elements(p_liabilities)l cross join lateral jsonb_array_elements(l->'lines')t group by 1,2)
   select 1 from paid full join owed using(day,code)where coalesce(paid.cents,0)<>coalesce(owed.cents,0))then
  raise exception 'Liabilities do not equal the tax lines on the paystubs'using errcode='23514';end if;
 insert into workforce.paystub_batches(run_id,content_sha256,stub_count,written_by)values(p_run,digest,n,p_actor);
 insert into workforce.paystubs(id,run_id,staff_id,payday,payday_year,period_start,period_end,gross_cents,net_cents,correction_role,corrects_stub_id,content,content_sha256)
  select(s->>'stubId')::uuid,p_run,(s->>'staffId')::uuid,workforce.day(s->>'payday'),left(s->>'payday',4)::integer,workforce.day(s->>'periodStart'),workforce.day(s->>'periodEnd'),
   (s->>'grossCents')::bigint,(s->>'netCents')::bigint,x->>'role',(x->>'originalStubId')::uuid,s,encode(sha256(convert_to(s::text,'UTF8')),'hex')
  from jsonb_array_elements(p_stubs)s left join jsonb_array_elements(case when fix then run.content->'request'->'records'else'[]'::jsonb end)x on x->'stub'->>'stubId'=s->>'stubId';
 insert into workforce.liabilities(run_id,agency,payday,payday_year,return_period_end,cents,content)
  select p_run,l->>'agency',workforce.day(l->>'payday'),left(l->>'payday',4)::integer,workforce.day(l->>'returnPeriodEnd'),(l->>'cents')::bigint,l from jsonb_array_elements(p_liabilities)l;
 -- Counts and a hash. No amounts and no paystub content.
 insert into workforce.audit(actor,action,subject,details)values(p_actor,'inhouse:stubs_write',p_run,jsonb_build_object('stubs',n,'liabilities',jsonb_array_length(p_liabilities),'sha256',digest));
 return jsonb_build_object('run_id',p_run,'stubs',n,'sha256',digest);end$$;

create function workforce.superseded(p_run uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.payroll_reversals r where r.run_id=p_run)$$;
-- Every paystub of other runs, not reversed, for the same people in the same year, paid on this run's date for them or later. Paychecks that were
-- corrected and the reversals of them are here too, so the amounts add up. A correction's date for a person is the earliest payday among
-- its paystubs for them and the paystubs those correct.
create function workforce.later_stubs(p_run workforce.payroll_runs)returns setof workforce.paystubs language sql stable security definer set search_path=pg_catalog as $$
 with rec as(select x from jsonb_array_elements(case when p_run.kind in('FIX_MISTAKE','EXTERNAL_PAY')then coalesce(p_run.content->'request'->'records','[]')else'[]'end)x),
 days as(select x as staff_id,workforce.day(p_run.content->>'payday')as day from unnest(workforce.run_staff(p_run.content))x where p_run.kind not in('FIX_MISTAKE','EXTERNAL_PAY')
   union all select(x->'stub'->>'staffId')::uuid,workforce.day(x->'stub'->>'payday')from rec
   union all select o.staff_id,o.payday from rec join workforce.paystubs o on o.id::text=x->>'originalStubId'),
 mine as(select staff_id,extract(year from day)::integer as year,min(day)as day from days group by 1,2)
 select s from mine m join workforce.paystubs s on s.staff_id=m.staff_id and s.payday_year=m.year and s.payday>=m.day where s.run_id<>p_run.id and not workforce.superseded(s.run_id)$$;
-- A run some of whose paystubs were corrected by a run that still stands.
create function workforce.has_correction(p_run uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.paystubs c join workforce.paystubs o on o.id=c.corrects_stub_id where o.run_id=p_run and c.run_id<>p_run and not workforce.superseded(c.run_id))
  -- Or an approved off-cycle run that pays what this one left short, or one that takes back pay that had not gone out.
  or exists(select 1 from workforce.payroll_runs q where q.corrects_run_id=p_run and(q.kind='OFF_CYCLE'or q.content->'request'?'reversesUnpaid')and workforce.is_approved(q.id))$$;
create function workforce.stub_corrected(p_stub uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.paystubs c where c.corrects_stub_id=p_stub and c.correction_role='REVERSAL'and not workforce.superseded(c.run_id))$$;
-- Whether pay worked out after this run counted it, whatever the payday: final pay counts later paychecks too. Then a plain reversal would leave that later pay wrong.
create function workforce.relied_on(p_run uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(p.full_name,'Someone')||'''s pay for '||to_char(s.payday,'FMMonth FMDD, YYYY')||' was worked out counting this payroll, so this cannot simply be reversed. Use "Fix a payroll mistake", or reverse the later payroll first'
 from workforce.paystubs o join workforce.paystub_batches ob on ob.run_id=o.run_id join workforce.paystubs s on s.staff_id=o.staff_id and s.payday_year=o.payday_year and s.run_id<>o.run_id join workforce.paystub_batches sb on sb.run_id=s.run_id
  left join public.profiles p on p.id=s.staff_id
 where o.run_id=p_run and sb.written_at>ob.written_at and s.correction_role is distinct from'REVERSAL'and not workforce.superseded(s.run_id)and not workforce.stub_corrected(s.id)
 order by s.payday desc,p.full_name limit 1$$;
-- The paychecks a run's year-to-date figures are read from, as one hash. payroll_calc_inputs gives it and payroll_stubs_write compares it, so
-- paystubs worked out before someone was paid again, or on the same day, are refused instead of stored with an old year to date.
create function workforce.ytd_basis(p_run uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select encode(sha256(convert_to(coalesce(string_agg(s.id::text,','order by s.id),''),'UTF8')),'hex')from workforce.payroll_runs q join workforce.paystubs s on s.staff_id=any(workforce.run_staff(q.content))
  and s.payday_year=extract(year from workforce.day(q.content->>'payday'))::integer and s.payday<=workforce.day(q.content->>'payday')and s.run_id<>q.id and not workforce.superseded(s.run_id)where q.id=p_run$$;
create function workforce.stub_wages(p_content jsonb,p_side text,p_code text)returns bigint language sql immutable set search_path=pg_catalog as $$
 select coalesce(sum((t->>'taxableWagesCents')::bigint),0)::bigint from jsonb_array_elements(p_content->p_side)t where t->>'code'=p_code$$;
-- The contract's YearToDate: approved paychecks that were not superseded, in one payday year. With a date, only those paid before
-- it; with a run as well, also those from other runs paid that same day. Every tax code is given, so the engine never has to guess.
create function workforce.ytd(p_staff uuid,p_year integer,p_before date default null,p_run uuid default null)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 with mine as(select s.gross_cents,s.content from workforce.paystubs s where s.staff_id=p_staff and s.payday_year=p_year
   and(p_before is null or s.payday<p_before or(p_run is not null and s.payday=p_before and s.run_id<>p_run))and not workforce.superseded(s.run_id)),
 taxed as(select t->>'code'as code,sum((t->>'cents')::bigint)as cents from mine m cross join lateral jsonb_array_elements((m.content->'employeeTaxes')||(m.content->'employerTaxes'))t group by 1)
 select jsonb_build_object('grossCents',coalesce(sum(s.gross_cents),0),
  'socialSecurityWagesCents',coalesce(sum(workforce.stub_wages(s.content,'employeeTaxes','SS_EE')),0),
  'medicareWagesCents',coalesce(sum(workforce.stub_wages(s.content,'employeeTaxes','MED_EE')),0),
  'futaWagesCents',coalesce(sum(workforce.stub_wages(s.content,'employerTaxes','FUTA')),0),
  'coSuiWagesCents',coalesce(sum(workforce.stub_wages(s.content,'employerTaxes','CO_SUI_BASE')),0),
  'coFamliWagesCents',coalesce(sum(workforce.stub_wages(s.content,'employeeTaxes','CO_FAMLI_EE')),0),
  'supplementalWagesCents',(select coalesce(sum((e->>'cents')::bigint),0)from mine m cross join lateral jsonb_array_elements(m.content->'earnings')e where e->>'kind'in('BONUS','COMMISSION')),
  'taxCents',(select jsonb_object_agg(k,coalesce((select x.cents from taxed x where x.code=k),0))from unnest(array['FIT','SS_EE','SS_ER','MED_EE','MED_ER','ADDL_MED','FUTA','CO_SIT','CO_SUI_BASE',
    'CO_SUI_SUPPORT','CO_SUI_SOLVENCY','CO_FAMLI_EE','CO_FAMLI_ER','DEN_OPT_EE','DEN_OPT_ER'])k))
 from mine s$$;

-- Staff read their own paystubs. Pay managers read everyone's.
create function public.payroll_stubs_read(p_year integer,p_staff uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);begin
 if not m and p_staff is distinct from a and p_staff is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.two_step_unless_own(a,p_staff,m);
 if p_year is null then raise exception 'Choose a year'using errcode='23514';end if;
 return(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'run_id',s.run_id,'staff_id',s.staff_id,'payday',s.payday,'superseded',workforce.superseded(s.run_id),
   'run_kind',q.kind,'correction_role',s.correction_role,'corrects_stub_id',s.corrects_stub_id,'corrected',workforce.stub_corrected(s.id),'content_sha256',s.content_sha256,'content',s.content)order by s.payday desc,s.staff_id,s.correction_role nulls first,s.id),'[]')
  from workforce.paystubs s join workforce.payroll_runs q on q.id=s.run_id where s.payday_year=p_year and case when m then p_staff is null or s.staff_id=p_staff else s.staff_id=a end);end$$;
create function public.payroll_ytd(p_year integer,p_staff uuid default null,p_before text default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();who uuid:=coalesce(p_staff,a);begin
 if who<>a then perform workforce.require_pay_reader();end if;
 if p_year is null then raise exception 'Choose a year'using errcode='23514';end if;
 return workforce.ytd(who,p_year,workforce.day(p_before));end$$;
create function public.payroll_liabilities_read(p_year integer)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_pay_reader();
 if p_year is null then raise exception 'Choose a year'using errcode='23514';end if;
 return(select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'run_id',l.run_id,'agency',l.agency,'payday',l.payday,'return_period_end',l.return_period_end,'cents',l.cents,'superseded',workforce.superseded(l.run_id),
   'run_kind',q.kind,'paid_outside',coalesce((q.content->'request'->>'taxesAlreadyDeposited')::boolean,false),'content',l.content,
   -- What pays it. This row's id is the same whatever the deposit schedule is, so a paid amount stays paid when the schedule changes.
   'deposit_id',(select d.deposit_id from workforce.deposit_runs d where d.run_id=l.run_id and workforce.deposit_covers(d.deposit_id,l)and not exists(select 1 from workforce.tax_deposits z where z.reverses_id=d.deposit_id or(z.id=d.deposit_id and z.reverses_id is not null))order by d.deposit_id limit 1),
   'plan_id',(select d.id from workforce.deposit_plans d where d.agency=l.agency and d.tax_period_end=l.return_period_end and d.cancelled_at is null and(exists(select 1 from workforce.deposit_plan_runs x where x.plan_id=d.id and x.run_id=l.run_id)
     or exists(select 1 from workforce.deposit_plan_credits x where x.plan_id=d.id and x.run_id=l.run_id))order by d.id limit 1))
  order by l.payday desc,l.agency,l.id),'[]')from workforce.liabilities l join workforce.payroll_runs q on q.id=l.run_id where l.payday_year=p_year);end$$;
-- The person's last regular paycheck before a payday, as the contract's PriorRegularPay. Null when there is none, when it also
-- held a bonus or commission (the income tax cannot be split), or when it was corrected.
create function workforce.last_regular_pay(p_staff uuid,p_on date)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select case when not exists(select 1 from jsonb_array_elements(x.content->'earnings')e where e->>'kind'in('BONUS','COMMISSION'))and not workforce.stub_corrected(x.id)then
  (select jsonb_build_object('fitTaxableWagesCents',t->'taxableWagesCents','fitWithheldCents',t->'cents')from jsonb_array_elements(x.content->'employeeTaxes')t where t->>'code'='FIT')end
 from(select s.id,s.content from workforce.paystubs s join workforce.payroll_runs q on q.id=s.run_id where s.staff_id=p_staff and q.kind in('REGULAR','FIRST_PAY')and s.payday<=p_on
  and not workforce.superseded(s.run_id)order by s.payday desc,s.id limit 1)x$$;
-- Service role only: everything the tax calculation needs for one frozen run, in the contract's shapes. No identifiers.
-- Earnings come from the frozen content. regularDeductions is null when nobody entered any, and empty when someone entered none.
-- denverOpt is null until the Denver pay for this run was entered.
create function public.payroll_calc_inputs(p_actor uuid,p_run uuid,p_aal text default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;due date;setup jsonb;begin
 perform workforce.require_run_actor(p_actor,p_run,false);perform workforce.require_two_step(p_aal);
 select * into run from workforce.payroll_runs where id=p_run;
 if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
 due:=workforce.day(run.content->>'payday');setup:=workforce.employer_tax_on(due);
 return jsonb_build_object('run',jsonb_build_object('id',run.id,'kind',run.kind,'corrects_run_id',run.corrects_run_id,'period_id',run.period_id,'version',run.version,'content_hash',run.content_hash,
   'content',case when run.content?'request'then run.content||jsonb_build_object('request',workforce.with_fingerprints(run.content->'request'))else run.content end),
  'approved',workforce.is_approved(run.id),'written',exists(select 1 from workforce.paystub_batches b where b.run_id=run.id),
  'basis',workforce.ytd_basis(run.id),'order_problem',case when not exists(select 1 from workforce.paystub_batches b where b.run_id=run.id)then workforce.order_problem(run)end,
  -- What final pay dated before other pay must count. The ones marked standing are the ones to name in request.recalculatedStubIds. inYearToDate: paid the same day, so already in yearToDate.
  'later_stubs',(select coalesce(jsonb_agg(jsonb_build_object('stubId',s.id,'runId',s.run_id,'staffId',s.staff_id,'payday',s.payday,'inYearToDate',s.payday=due,'role',s.correction_role,'corrected',workforce.stub_corrected(s.id),'standing',s.correction_role is distinct from'REVERSAL'and not workforce.stub_corrected(s.id),
    'grossCents',s.gross_cents,'earnings',s.content->'earnings','employeeTaxes',s.content->'employeeTaxes','employerTaxes',s.content->'employerTaxes')order by s.payday,s.id),'[]')from workforce.later_stubs(run)s),
  -- What each contractor in this run was already paid, or is waiting to be paid, that year (workforce.contractor_totals).
  'contractor_totals',workforce.contractor_totals(run.id),
  -- What a reversal of contractor payments that had not gone out takes back: [{paymentId, contractorId, payday, backupWithholdingCents}].
  'canceled_payments',workforce.payments_taken_back(run),
  'setup_checks',workforce.inhouse_setup_checks(run.content,run.id),'employer',setup->'settings','denver_opt_frequency',setup->'denver_opt_frequency',
  'staff',(select coalesce(jsonb_agg(jsonb_build_object('staffId',x,'payday',due,'periodStart',run.content->'period'->'starts_on','periodEnd',run.content->'period'->'ends_on',
    'profile',workforce.tax_profile_on(x,due),'yearToDate',workforce.ytd(x,extract(year from due)::integer,due,p_run),
    'reimbursementCents',(select greatest(coalesce(sum((m->>'amount_cents')::bigint),0),0)from jsonb_array_elements(coalesce(run.content->'reimbursements','[]'))m where m->>'staff_id'=x::text),
    'regularDeductions',workforce.deductions_on(x,due),'denverOpt',workforce.denver_input(p_run,x),
    'lastRegularPay',workforce.last_regular_pay(x,due),
    'incomeTaxWithheldFromRegularWages',exists(select 1 from workforce.paystubs s where s.staff_id=x and s.payday<=due and s.payday_year>=extract(year from due)::integer-1 and s.correction_role is null
      and s.run_id<>p_run and not workforce.superseded(s.run_id)and exists(select 1 from jsonb_array_elements(s.content->'earnings')e where e->>'kind'not in('BONUS','COMMISSION')and(e->>'cents')::bigint>0)
      and exists(select 1 from jsonb_array_elements(s.content->'employeeTaxes')t where t->>'code'='FIT'and(t->>'cents')::bigint>0)))order by x),'[]')
   from unnest(workforce.run_staff(run.content))x));end$$;

revoke all on function workforce.key_count(jsonb),workforce.valid_tax_lines(jsonb,text[]),workforce.valid_earnings(jsonb),workforce.valid_deductions(jsonb),workforce.valid_paystub(jsonb),workforce.negate_stub(jsonb),
 workforce.stub_adds_up(jsonb),workforce.valid_liability(jsonb,bigint),workforce.stubs_problem(workforce.payroll_runs,jsonb),workforce.superseded(uuid),workforce.has_correction(uuid),workforce.require_run_actor(uuid,uuid,boolean),workforce.stub_corrected(uuid),
 workforce.stub_wages(jsonb,text,text),workforce.ytd(uuid,integer,date,uuid),workforce.last_regular_pay(uuid,date),workforce.order_problem(workforce.payroll_runs,boolean),workforce.later_stubs(workforce.payroll_runs),workforce.recalculated_problem(workforce.payroll_runs,jsonb),workforce.check_run_order(),workforce.relied_on(uuid),workforce.ytd_basis(uuid)from public,anon,authenticated,service_role;
revoke all on function public.payroll_stubs_write(uuid,uuid,jsonb,jsonb,text,text,jsonb,jsonb),public.payroll_stubs_read(integer,uuid),public.payroll_ytd(integer,uuid,text),public.payroll_liabilities_read(integer),
 public.payroll_calc_inputs(uuid,uuid,text)from public,anon,authenticated,service_role;
grant execute on function public.payroll_stubs_write(uuid,uuid,jsonb,jsonb,text,text,jsonb,jsonb),public.payroll_calc_inputs(uuid,uuid,text)to service_role;
grant execute on function public.payroll_stubs_read(integer,uuid),public.payroll_ytd(integer,uuid,text),public.payroll_liabilities_read(integer)to authenticated;
commit;
