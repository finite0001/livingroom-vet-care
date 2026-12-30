-- In-house payroll, part 11: facts about the people paid that are not tax forms.
-- Contractors; each person's legal name, address, staff group and plan type; regular deductions; pay for work done in Denver; and
-- whether a bonus was promised. Nothing has a default: what nobody entered shows as missing and stops the run that needs it.
-- Every save adds a row. The latest one that applies to a date is used, and earlier ones stay as history.
-- A deduction change that touches a garnishment waits for a second person, as a pay change does.
-- Runs after 20261227181400 (payment records).
begin;
-- Retry check shared by the commands below. True: this exact request was already saved.
create function workforce.was_saved(p_action text,p_id uuid,p_actor uuid,p_hash text)returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$
declare prior workforce.mutation_receipts;begin
 select * into prior from workforce.mutation_receipts where area='inhouse'and action=p_action and id=p_id;
 if not found then return false;end if;
 if prior.actor<>p_actor or prior.payload_hash<>p_hash then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
 return true;end$$;
-- Saves the receipt and the audit entry together. Callers never put a number, address or account in p_details.
create function workforce.note_saved(p_action text,p_id uuid,p_actor uuid,p_hash text,p_subject uuid,p_details jsonb)returns void language plpgsql security definer set search_path=pg_catalog as $$begin
 insert into workforce.mutation_receipts values('inhouse',p_action,p_id,p_actor,p_hash);
 insert into workforce.audit(actor,action,subject,details)values(p_actor,'inhouse:'||p_action,p_subject,p_details);end$$;
-- One line of plain text of a sensible length. Refuses anything that looks like a Social Security number.
create function workforce.is_line(p_value jsonb,p_max integer)returns boolean language sql immutable set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(p_value)='string'and length(p_value#>>'{}')between 1 and p_max and(p_value#>>'{}')=btrim(p_value#>>'{}')and(p_value#>>'{}')!~'[[:cntrl:]]'
  and(p_value#>>'{}')!~'(^|[^0-9])[0-9]{3}-[0-9]{2}-[0-9]{4}([^0-9]|$)',false)$$;
-- {deliveryAddress, city, state, zip, locationAddress?, zipExtension?}, as the wage files need it.
create function workforce.is_address(p_value jsonb)returns boolean language sql immutable set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(p_value)='object'and workforce.is_line(p_value->'deliveryAddress',60)and workforce.is_line(p_value->'city',40)and p_value->>'state'~'^[A-Z]{2}$'and p_value->>'zip'~'^[0-9]{5}$'
  and(not p_value?'locationAddress'or workforce.is_line(p_value->'locationAddress',60))and(not p_value?'zipExtension'or p_value->>'zipExtension'~'^[0-9]{4}$')
  and p_value-array['deliveryAddress','city','state','zip','locationAddress','zipExtension']='{}'::jsonb,false)$$;

create table workforce.contractors(
 contractor_id uuid not null,version integer not null check(version>0),name text not null check(length(name)between 1 and 200),
 outside_us boolean not null,active boolean not null,
 entity_type text not null check(entity_type in('INDIVIDUAL','C_CORPORATION','S_CORPORATION','PARTNERSHIP','TRUST_OR_ESTATE','LLC_C','LLC_S','LLC_PARTNERSHIP','FOREIGN_COMPANY','OTHER')),
 tax_form text check(tax_form in('W-9','W-8BEN','W-8BEN-E')),tax_form_on date,
 tin_status text not null check(tin_status in('OK','MISSING','IRS_SAYS_WRONG','IRS_SAYS_WITHHOLD','NOT_NEEDED')),gave_ssn boolean not null,
 backup_withholding boolean not null,services_outside_us_confirmed_on date,first_work_date date,new_hire_reported boolean not null,address jsonb check(address is null or workforce.is_address(address)),
 saved_by uuid not null,saved_at timestamptz not null default clock_timestamp(),primary key(contractor_id,version),
 check((tax_form is null)=(tax_form_on is null)),check(tax_form is null or(tax_form='W-9')=(not outside_us)),
 -- Withholding follows from the form and the taxpayer number; the flag cannot say otherwise.
 check(case when outside_us then not backup_withholding and tin_status='NOT_NEEDED'and not gave_ssn else tin_status<>'NOT_NEEDED'and backup_withholding=(tax_form is null or tin_status<>'OK')and services_outside_us_confirmed_on is null end));
create table workforce.staff_payroll_info(
 staff_id uuid not null references public.profiles(id),version integer not null check(version>0),
 first_name text,middle_name text,last_name text,suffix text,owner_or_officer boolean,address jsonb check(address is null or workforce.is_address(address)),
 staff_group text check(staff_group~'^[A-Z][A-Z0-9_]{0,39}$'),workers_comp_class text check(workers_comp_class~'^[0-9A-Za-z-]{1,10}$'),
 retirement_plan_type text check(retirement_plan_type in('401K','403B','SIMPLE_IRA')),
 saved_by uuid not null,saved_at timestamptz not null default now(),primary key(staff_id,version));
-- The contract's Deduction[] as a pay manager enters it. A garnishment also carries maxDisposableBasisPoints: the largest share of disposable
-- earnings the order lets the clinic take, in hundredths of a percent, copied from the order; or noPercentageLimit: true, when a pay manager read
-- the order and it states none. One or the other, never both and never neither: a garnishment without an answer is not saved, so it cannot be
-- approved. A paystub holds neither.
create function workforce.states_limit(d jsonb)returns boolean language sql immutable set search_path=pg_catalog as $$
 select case when coalesce(d->'noPercentageLimit','null')='true'::jsonb then coalesce(d->'maxDisposableBasisPoints','null')='null'::jsonb
  else not d?'noPercentageLimit'and coalesce(workforce.is_cents(d->'maxDisposableBasisPoints',1)and(d->>'maxDisposableBasisPoints')::bigint<=10000,false)end$$;
create function workforce.valid_deduction_lines(p_lines jsonb)returns boolean language plpgsql immutable set search_path=pg_catalog as $$begin
 if p_lines is null or jsonb_typeof(p_lines)<>'array'or exists(select 1 from jsonb_array_elements(p_lines)d where jsonb_typeof(d)<>'object')then return false;end if;
 return workforce.valid_deductions((select coalesce(jsonb_agg(d-'maxDisposableBasisPoints'-'noPercentageLimit'),'[]')from jsonb_array_elements(p_lines)d))
  and not exists(select 1 from jsonb_array_elements(p_lines)d where case when d->>'kind'='GARNISHMENT'then not workforce.states_limit(d)else d?|array['maxDisposableBasisPoints','noPercentageLimit']end);end$$;
-- One person's whole set of regular deductions from a payday on. An empty set means "none", which is not the same as never entered.
create table workforce.deduction_sets(
 id uuid primary key,staff_id uuid not null references public.profiles(id),effective_from date not null,lines jsonb not null check(workforce.valid_deduction_lines(lines)),
 needs_approval boolean not null,reason text not null check(length(btrim(reason))between 1 and 500),
 saved_by uuid not null,saved_at timestamptz not null default now(),seq bigint generated always as identity,check(saved_by<>staff_id));
create index deduction_sets_staff on workforce.deduction_sets(staff_id,effective_from desc,seq desc);
create table workforce.deduction_decisions(
 set_id uuid primary key references workforce.deduction_sets(id),decision text not null check(decision in('APPROVED','REJECTED')),decided_by uuid not null,decided_at timestamptz not null default now(),
 note text not null default''check(length(note)<=500));
-- What one person earned in one run for work done in Denver, and the calendar month it counts toward.
create table workforce.denver_pay(
 id uuid not null,run_id uuid not null references workforce.payroll_runs(id),staff_id uuid not null references public.profiles(id),month date not null check(extract(day from month)=1),
 earnings_cents bigint not null check(earnings_cents between 0 and 100000000000),saved_by uuid not null,saved_at timestamptz not null default now(),seq bigint generated always as identity,primary key(id,staff_id));
create index denver_pay_run on workforce.denver_pay(run_id,staff_id,seq desc);
create index denver_pay_month on workforce.denver_pay(staff_id,month);
-- Denver form TD269: another employer already withholds this person's Denver tax.
create table workforce.denver_other_employer(
 id uuid primary key,staff_id uuid not null references public.profiles(id),effective_from date not null,covered boolean not null,form_on date,
 saved_by uuid not null,saved_at timestamptz not null default now(),seq bigint generated always as identity,check(covered=(form_on is not null)));
create index denver_other_employer_staff on workforce.denver_other_employer(staff_id,effective_from desc,seq desc);
-- A sign-up with an agency that is finished. item: the id in the setup checklist (schedule/setupChecklist.ts). The newest row counts; one
-- without a date says it is not done after all. Never a number, code or PIN.
create table workforce.setup_registrations(
 id uuid primary key,item text not null check(item~'^[a-z0-9][a-z0-9-]{1,39}$'),done_on date,note text not null default''check(length(note)<=300 and note!~'[0-9]([ -]?[0-9]){3}'),
 recorded_by uuid not null,recorded_at timestamptz not null default now(),seq bigint generated always as identity);
create index setup_registrations_item on workforce.setup_registrations(item,seq desc);
do $$declare n text;begin foreach n in array array['contractors','staff_payroll_info','deduction_sets','deduction_decisions','denver_pay','denver_other_employer','setup_registrations']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.keep_appended()',n||'_permanent',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

-- ---------- Contractors ----------
create function workforce.contractor(p_id uuid)returns workforce.contractors language sql stable security definer set search_path=pg_catalog as $$
 select c from workforce.contractors c where c.contractor_id=p_id order by c.version desc limit 1$$;
-- The name of anyone who can be paid, staff or contractor. Null when there is no such person.
create function workforce.payee_name(p_id uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select coalesce((select coalesce(p.full_name,'Staff')from public.profiles p where p.id=p_id),(workforce.contractor(p_id)).name)$$;
-- What stops these contractors from being paid as entered. Null when nothing does.
-- Backup withholding follows runs/contractors.ts (26 CFR 31.3406(b)(3)-1). Without a good Form W-9 and taxpayer number, tax is held back from the
-- payment that brings the year's reportable pay to the yearly amount and from every later one, or from the first when the clinic had to file a
-- Form 1099 or hold tax back for them the year before. The yearly amount is a legal value kept in the code, so the request carries it:
--   request.form1099NecThresholdCents, for the payday's year; request.contractors[].reportedOrWithheldLastYear, true or false.
-- p_decided: the run is already approved. What was paid since then no longer changes whether tax is held back from it.
create function workforce.contractor_problem(p_kind text,p_request jsonb,p_decided boolean default false)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare x jsonb;c workforce.contractors;counted jsonb:='{}';total bigint;needed boolean;late date;begin
 for x in select e from jsonb_array_elements(coalesce(p_request->'contractors','[]')||coalesce(p_request->'internationalTransfers','[]'))e loop
  c:=workforce.contractor((x->>'contractorId')::uuid);
  if c.contractor_id is null then return'Add this contractor before paying them';end if;
  if not c.active then return c.name||' is marked as no longer working with the clinic';end if;
  if coalesce(x->>'displayName',x->>'payeeName')<>c.name then return'A contractor''s name changed. Choose them again';end if;
  if c.outside_us<>(p_kind='NON_US_CONTRACTOR')then return c.name||case when c.outside_us then' is outside the United States. Use the payment for non-US contractors'else' is a US contractor. Use the payment for US contractors'end;end if;
  if c.outside_us then
   if c.tax_form is null then return c.name||' needs a Form W-8 on file';end if;
   if c.services_outside_us_confirmed_on is null then return'Confirm that '||c.name||' does all their work outside the United States';end if;
  elsif x->>'method'='CARD_OR_PAYMENT_APP'then
   if(x->>'backupWithholdingCents')::bigint>0 then return c.name||' is paid by card or payment app, so no tax is held back. The card company reports that payment';end if;
  elsif not p_decided then
   needed:=false;
   if c.backup_withholding and(x->>'reportableCents')::bigint>0 then
    if not workforce.is_cents(p_request->'form1099NecThresholdCents',1)then return'The yearly Form 1099 amount was not sent with this payment. Refresh and try again';end if;
    -- Everything for this year up to and with this payment: sent, approved for this payday or an earlier one but not sent yet, and others to them in this run.
    total:=coalesce((counted->>c.contractor_id::text)::bigint,(select t.paid_cents+t.pending_cents from workforce.contractor_year(c.contractor_id,left(x->>'paidOn',4)::integer,null,workforce.day(x->>'paidOn'))t))+(x->>'reportableCents')::bigint;
    counted:=counted||jsonb_build_object(c.contractor_id,total);
    needed:=total>=(p_request->>'form1099NecThresholdCents')::bigint;
    if not needed then
     if jsonb_typeof(x->'reportedOrWithheldLastYear')is distinct from'boolean'then
      return'Say whether '||c.name||' needed a Form 1099 for '||(left(x->>'paidOn',4)::integer-1)||', or had tax held back that year';end if;
     needed:=(x->>'reportedOrWithheldLastYear')::boolean;end if;end if;
   if needed<>((x->>'backupWithholdingCents')::bigint>0)then
    return c.name||case when needed then' needs backup withholding: their Form W-9 or taxpayer number is missing or wrong'
     when c.backup_withholding then' does not need backup withholding on this payment'else' does not need backup withholding'end;end if;end if;
 end loop;
-- A payment for a later payday may be approved already, with nothing held back. If this one brings that one to the yearly amount, that one is wrong.
 for x in select jsonb_build_object('id',k.key,'total',k.value,'due',(select min(e->>'paidOn')from jsonb_array_elements(p_request->'contractors')e))from jsonb_each(counted)k loop
  select min(l.payday)into late from(select q.payday,q.withheld_cents,(select v.backup_withholding from workforce.contractors v where v.contractor_id=q.contractor_id and v.saved_at<=a.approved_at order by v.version desc limit 1)as subject,
    sum(q.reportable_cents)over(order by q.payday,a.approved_at,q.payment_id)as upto from workforce.contractor_payments()q join workforce.payroll_approvals a on a.run_id=q.run_id
    where q.contractor_id=(x->>'id')::uuid and q.method<>'CARD_OR_PAYMENT_APP'and q.reportable_cents>0 and q.sent_on is null and q.payday>workforce.day(x->>'due')and extract(year from q.payday)=left(x->>'due',4)::integer)l
   where l.subject and l.withheld_cents=0 and(x->>'total')::bigint+l.upto>=(p_request->>'form1099NecThresholdCents')::bigint;
  if late is not null then return'With this payment, the one to '||(workforce.contractor((x->>'id')::uuid)).name||' already approved for '||to_char(late,'FMMonth FMDD, YYYY')||' needs tax held back. Reverse that payroll and save it again first';end if;end loop;
 return null;end$$;
-- Every contractor payment in approved runs, and the day it was really sent: its file or check list marked sent, or the payment recorded as
-- made another way. sent_on is null until then, and recorded_at is when that was noted. A deposit of the run's taxes says nothing about the contractor. All runs when p_run is null.
-- A payment taken back before it went out is not here.
create function workforce.contractor_payments(p_run uuid default null)returns table(run_id uuid,payment_id text,contractor_id uuid,payday date,method text,gross_cents bigint,reportable_cents bigint,withheld_cents bigint,net_cents bigint,sent_on date,sent_how text,recorded_at timestamptz)
language plpgsql stable security definer set search_path=pg_catalog as $$begin
 return query with pay as(select q.id as run,c,(c->>'netCents')::bigint as net,row_number()over(partition by q.id,c->>'contractorId',c->>'netCents'order by n)as k,workforce.day(q.content->>'payday')as due
   from workforce.payroll_runs q cross join lateral jsonb_array_elements(coalesce(q.content->'request'->'contractors','[]'))with ordinality z(c,n)where q.kind in('US_CONTRACTOR','NON_US_CONTRACTOR')and(p_run is null or q.id=p_run)and workforce.is_approved(q.id)and c->>'paymentId'<>all(workforce.payments_canceled(q.id))),
  -- The same person paid the same amount twice in one run: first payment, first item.
  done as(select x.*,row_number()over(partition by x.run,x.payee_id,x.amount_cents order by x.day,x.id)as k from(select i.id,i.run_id as run,i.payee_id,i.amount_cents,i.method,workforce.item_paid_on(i.id)as day,(select s.sent_at from workforce.payroll_file_sends s where s.file_id=i.file_id)as noted from workforce.payment_items i where i.payee_kind='CONTRACTOR'and(p_run is null or i.run_id=p_run))x where x.day is not null),
  other as(select distinct on(o.run_id,o.payment_id)o.* from workforce.outside_payments o where p_run is null or o.run_id=p_run order by o.run_id,o.payment_id,o.seq desc)
 select p.run,p.c->>'paymentId',(p.c->>'contractorId')::uuid,p.due,p.c->>'method',(p.c->>'grossCents')::bigint,(p.c->>'reportableCents')::bigint,(p.c->>'backupWithholdingCents')::bigint,p.net,coalesce(d.day,o.paid_on),
  case when d.day is not null then case d.method when'CHECK'then'CHECK'else'BANK_FILE'end when o.paid_on is not null then'OUTSIDE'end,case when d.day is not null then d.noted when o.paid_on is not null then o.recorded_at end
 from pay p left join done d on d.run=p.run and d.payee_id=p.c->>'contractorId'and d.amount_cents=p.net and d.k=p.k left join other o on o.run_id=p.run and o.payment_id=p.c->>'paymentId'and p.c->>'method'in('CARD_OR_PAYMENT_APP','INTERNATIONAL_TRANSFER');end$$;
-- What was sent to a contractor for paydays in a year and counts toward Form 1099-NEC, its yearly amount and backup withholding. The day it
-- was sent says that it was paid, never in which year. The same payments as
-- the return (filings/nec1099.ts): one by card or payment app is left out, because the card company reports it.
create function workforce.contractor_paid(p_contractor uuid,p_year integer)returns bigint language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(sum(c.reportable_cents),0)::bigint from workforce.contractor_payments()c where c.contractor_id=p_contractor and c.method<>'CARD_OR_PAYMENT_APP'and c.sent_on is not null and extract(year from c.payday)=p_year$$;
-- The same payments for paydays in that year, by where they stand: sent, and approved but not sent yet. A payment is in one or the
-- other, never both, and a reversed payroll is in neither. Whether tax is held back counts both, so that two payrolls waiting to be paid cannot
-- pass the yearly amount unseen. Form 1099-NEC counts only what was sent (contractor_paid).
-- p_run, p_due: a payroll to leave out, and its payday. Payments stand in the order of their payday, then of their approval; one that is not
-- approved yet counts as approved now. Then only what comes before it is pending. Once it is approved, sent holds only what was sent before the
-- approval, or comes before it in that order. Without p_due, everything counts.
create function workforce.contractor_year(p_contractor uuid,p_year integer,p_run uuid default null,p_due date default null)returns table(paid_cents bigint,pending_cents bigint)language sql stable security definer set search_path=pg_catalog as $$
 with me as materialized(select(select a.approved_at from workforce.payroll_approvals a where a.run_id=p_run and workforce.is_approved(p_run))as at),
 z as(select c.*,p_due is null or(c.payday,a.approved_at)<(p_due,coalesce(me.at,'infinity'::timestamptz))as earlier,me.at from workforce.contractor_payments()c join workforce.payroll_approvals a on a.run_id=c.run_id cross join me
  where c.contractor_id=p_contractor and c.method<>'CARD_OR_PAYMENT_APP'and c.run_id is distinct from p_run)
 select coalesce(sum(z.reportable_cents)filter(where z.sent_on is not null and extract(year from z.payday)=p_year and(z.earlier or z.at is null or z.recorded_at<z.at)),0)::bigint,
  coalesce(sum(z.reportable_cents)filter(where z.sent_on is null and extract(year from z.payday)=p_year and z.earlier),0)::bigint from z$$;
-- Everyone paid in a US contractor run, for the payday's year, without that run. [] for every other kind.
create function workforce.contractor_totals(p_run uuid)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('contractorId',w.id,'year',extract(year from w.due)::integer,'paidCents',t.paid_cents,'pendingCents',t.pending_cents,
   'backupWithholding',(select v.backup_withholding from workforce.contractors v where v.contractor_id=w.id and(w.at is null or v.saved_at<=w.at)order by v.version desc limit 1))order by w.id),'[]')
  from(select distinct(x->>'contractorId')::uuid as id,workforce.day(q.content->>'payday')as due,(select a.approved_at from workforce.payroll_approvals a where a.run_id=q.id and workforce.is_approved(q.id))as at
   from workforce.payroll_runs q cross join lateral jsonb_array_elements(coalesce(q.content->'request'->'contractors','[]'))x where q.id=p_run and q.kind='US_CONTRACTOR')w
  cross join lateral workforce.contractor_year(w.id,extract(year from w.due)::integer,p_run,w.due)t$$;
-- Toward backup withholding, use paid plus pending for the payday's year:
--   payroll_calc_inputs and payroll_payment_inputs: contractor_totals, [{contractorId, year, backupWithholding, paidCents, pendingCents}], in the
--     order above and without the run itself. backupWithholding: as it was when this run was approved, or as it is now while it is not.
--     payroll_payment_inputs also gives form1099NecThresholdCents, the yearly amount saved in the run's request, or null.
--   payroll_contractors_read, each contractor: paid_this_year_cents (sent; Form 1099-NEC), pending_this_year_cents (approved, not sent), and
--     year_totals, [{year, paid_cents, pending_cents, pending: [{payday, reportableCents}]}] for last year, this year and next. For a payday that
--     is being planned, count the pending ones on that day or before it.
-- Approval works it out again under workforce.inhouse_lock, which only one payroll change holds at a time, for any contractor and year.
create function public.payroll_contractors_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare today date:=(now()at time zone'America/Denver')::date;begin
 perform workforce.require_pay_reader();
 return(select coalesce(jsonb_agg((to_jsonb(c)-'saved_by')||jsonb_build_object('saved_by',s.full_name,'paid_this_year_cents',workforce.contractor_paid(c.contractor_id,extract(year from today)::integer),
   'pending_this_year_cents',(select t.pending_cents from workforce.contractor_year(c.contractor_id,extract(year from today)::integer)t),
   'year_totals',(select jsonb_agg(jsonb_build_object('year',y,'paid_cents',t.paid_cents,'pending_cents',t.pending_cents,
     'pending',(select coalesce(jsonb_agg(jsonb_build_object('payday',p.payday,'reportableCents',p.reportable_cents)order by p.payday,p.run_id,p.payment_id),'[]')from workforce.contractor_payments()p
      where p.contractor_id=c.contractor_id and p.method<>'CARD_OR_PAYMENT_APP'and p.sent_on is null and extract(year from p.payday)=y))order by y)from generate_series(extract(year from today)::integer-1,extract(year from today)::integer+1)y cross join lateral workforce.contractor_year(c.contractor_id,y)t),
   'account',(select jsonb_build_object('accountId',b.id,'last4',b.last_four)from workforce.bank_account_on(c.contractor_id,today)b where b.id is not null),
   'tax_id',(select jsonb_build_object('kind',v.field,'last_four',v.last_four,'written_at',v.written_at)from(select x.* from workforce.sensitive_values x where x.staff_id=c.contractor_id and x.field in('SSN','EIN')order by x.seq desc limit 1)v where v.erased_at is null))order by c.active desc,c.name,c.contractor_id),'[]')
  from(select distinct on(x.contractor_id)x.* from workforce.contractors x order by x.contractor_id,x.version desc)c left join public.profiles s on s.id=c.saved_by);end$$;
-- p_contractor: a new id for a new contractor. p_version: the version last read, 0 for a new one. Taxpayer and bank numbers go
-- through payroll_sensitive_write and payroll_bank_account_write with this id as the person.
create function public.payroll_contractor_save(p_contractor uuid,p_data jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();was workforce.contractors;today date:=(now()at time zone'America/Denver')::date;outside boolean;flags text[]:=array['outside_us','active','gave_ssn','new_hire_reported'];begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_contractor is null or p_version is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000
  or exists(select 1 from jsonb_object_keys(p_data)k where k<>all(flags||array['name','entity_type','tax_form','tax_form_on','tin_status','services_outside_us_confirmed_on','first_work_date','address']))
  or exists(select 1 from unnest(flags)k where jsonb_typeof(p_data->k)is distinct from'boolean')then raise exception 'Invalid request'using errcode='23514';end if;
 if not workforce.is_line(p_data->'name',200)then raise exception 'Enter the contractor''s name'using errcode='23514';end if;
 if coalesce(p_data->'address','null')<>'null'::jsonb and not workforce.is_address(p_data->'address')then raise exception 'Check the address'using errcode='23514';end if;
 if greatest(workforce.day(p_data->>'tax_form_on'),workforce.day(p_data->>'services_outside_us_confirmed_on'))>today then raise exception 'A form or confirmation cannot be dated in the future'using errcode='23514';end if;
 outside:=(p_data->>'outside_us')::boolean;
 if(p_data->>'tax_form'='W-9')=outside then raise exception 'US contractors give a Form W-9. Contractors outside the United States give a Form W-8'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if exists(select 1 from public.profiles where id=p_contractor)then raise exception 'A staff member cannot also be a contractor under the same record'using errcode='23514';end if;
 was:=workforce.contractor(p_contractor);
 if coalesce(was.version,0)<>p_version then raise exception 'This contractor changed; refresh before saving'using errcode='PT409';end if;
 begin
  insert into workforce.contractors(contractor_id,version,name,outside_us,active,entity_type,tax_form,tax_form_on,tin_status,gave_ssn,backup_withholding,services_outside_us_confirmed_on,first_work_date,new_hire_reported,address,saved_by)
   values(p_contractor,p_version+1,p_data->>'name',outside,(p_data->>'active')::boolean,p_data->>'entity_type',p_data->>'tax_form',workforce.day(p_data->>'tax_form_on'),p_data->>'tin_status',(p_data->>'gave_ssn')::boolean,
    not outside and(p_data->>'tax_form'is null or p_data->>'tin_status'is distinct from'OK'),workforce.day(p_data->>'services_outside_us_confirmed_on'),workforce.day(p_data->>'first_work_date'),(p_data->>'new_hire_reported')::boolean,nullif(p_data->'address','null'),a);
 exception when check_violation or not_null_violation then raise exception 'Check the contractor''s entity type, form, form date and taxpayer number'using errcode='23514';end;
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:contractor',p_contractor,jsonb_build_object('version',p_version+1,'outside_us',outside,'active',p_data->'active','tax_form',p_data->'tax_form','tin_status',p_data->'tin_status'));
 return jsonb_build_object('contractor_id',p_contractor,'version',p_version+1);end$$;

-- ---------- Legal name, address, staff group and plan ----------
create function workforce.staff_info(p_staff uuid)returns workforce.staff_payroll_info language sql stable security definer set search_path=pg_catalog as $$
 select i from workforce.staff_payroll_info i where i.staff_id=p_staff order by i.version desc limit 1$$;
-- The contract's StaffPayrollInfo[] for people whose staff group is set.
create function workforce.staff_info_list(p_staff uuid[])returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('staffId',i.staff_id,'staffGroup',i.staff_group,'workersCompClass',i.workers_comp_class,'retirementPlanType',i.retirement_plan_type)order by i.staff_id),'[]')
 from(select distinct x from unnest(p_staff)x)p cross join lateral workforce.staff_info(p.x)i where i.staff_group is not null$$;
create function workforce.address_lines(p_address jsonb)returns jsonb language sql immutable set search_path=pg_catalog as $$
 select case when p_address is null then'[]'::jsonb else jsonb_strip_nulls(jsonb_build_array(p_address->'deliveryAddress'))||case when p_address?'locationAddress'then jsonb_build_array(p_address->'locationAddress')else'[]'::jsonb end
  ||jsonb_build_array((p_address->>'city')||', '||(p_address->>'state')||' '||(p_address->>'zip')||coalesce('-'||(p_address->>'zipExtension'),''))end$$;
-- Pay managers see everyone; anyone else sees their own.
-- A person's own mailing address, and nothing else on their record: every other field is carried over as it was.
create function public.payroll_my_address_save(p_address jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();was workforce.staff_payroll_info;begin
 perform workforce.require_two_step();
 if not coalesce(public.is_active_staff(a),false)then raise exception 'Active staff access required'using errcode='42501';end if;
 if p_version is null or not workforce.is_address(p_address)then raise exception 'Check the address'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 was:=workforce.staff_info(a);
 if coalesce(was.version,0)<>p_version then raise exception 'This record changed; refresh before saving'using errcode='PT409';end if;
 insert into workforce.staff_payroll_info(staff_id,version,first_name,middle_name,last_name,suffix,owner_or_officer,address,staff_group,workers_comp_class,retirement_plan_type,saved_by)
  values(a,p_version+1,was.first_name,was.middle_name,was.last_name,was.suffix,was.owner_or_officer,p_address,was.staff_group,was.workers_comp_class,was.retirement_plan_type,a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:own_address',a,jsonb_build_object('version',p_version+1));
 return jsonb_build_object('staff_id',a,'version',p_version+1);end$$;
create function public.payroll_staff_info_read(p_staff uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);begin
 if not m and p_staff is distinct from a and p_staff is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.two_step_unless_own(a,p_staff,m);
 return(select coalesce(jsonb_agg(jsonb_build_object('staff_id',p.id,'name',p.full_name,'version',coalesce(i.version,0),'first_name',i.first_name,'middle_name',i.middle_name,'last_name',i.last_name,'suffix',i.suffix,
   'owner_or_officer',i.owner_or_officer,'address',i.address,'staff_group',i.staff_group,'workers_comp_class',i.workers_comp_class,'retirement_plan_type',i.retirement_plan_type)order by p.full_name,p.id),'[]')
  from public.profiles p left join lateral workforce.staff_info(p.id)i on true where case when p_staff is not null then p.id=p_staff when m then public.is_active_staff(p.id)or i.version is not null else p.id=a end);end$$;
-- Saves the whole record as the next version. A value left out or null is stored as missing.
create function public.payroll_staff_info_save(p_staff uuid,p_data jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();was workforce.staff_payroll_info;names text[]:=array['first_name','middle_name','last_name','suffix'];others text[]:=array['owner_or_officer','address','staff_group','workers_comp_class','retirement_plan_type'];begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_staff is null or p_version is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000 or exists(select 1 from jsonb_object_keys(p_data)k where k<>all(names||others))
  or coalesce(jsonb_typeof(p_data->'owner_or_officer'),'null')not in('null','boolean')then raise exception 'Invalid request'using errcode='23514';end if;
 if exists(select 1 from unnest(names)k where coalesce(p_data->k,'null')<>'null'::jsonb and not workforce.is_line(p_data->k,60))then raise exception 'Check the legal name'using errcode='23514';end if;
 if coalesce(p_data->'address','null')<>'null'::jsonb and not workforce.is_address(p_data->'address')then raise exception 'Check the address'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if not exists(select 1 from public.profiles where id=p_staff)then raise exception 'Staff member not found'using errcode='23514';end if;
 was:=workforce.staff_info(p_staff);
 if coalesce(was.version,0)<>p_version then raise exception 'This record changed; refresh before saving'using errcode='PT409';end if;
 begin
  insert into workforce.staff_payroll_info(staff_id,version,first_name,middle_name,last_name,suffix,owner_or_officer,address,staff_group,workers_comp_class,retirement_plan_type,saved_by)
   values(p_staff,p_version+1,p_data->>'first_name',p_data->>'middle_name',p_data->>'last_name',p_data->>'suffix',(p_data->>'owner_or_officer')::boolean,nullif(p_data->'address','null'),p_data->>'staff_group',p_data->>'workers_comp_class',p_data->>'retirement_plan_type',a);
 exception when check_violation then raise exception 'Check the staff group, job class and plan type'using errcode='23514';end;
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:staff_info',p_staff,jsonb_build_object('version',p_version+1,'staff_group',p_data->'staff_group','workers_comp_class',p_data->'workers_comp_class','retirement_plan_type',p_data->'retirement_plan_type'));
 return jsonb_build_object('staff_id',p_staff,'version',p_version+1);end$$;

-- ---------- Regular deductions ----------
create function workforce.deduction_set_on(p_staff uuid,p_on date)returns workforce.deduction_sets language sql stable security definer set search_path=pg_catalog as $$
 select d from workforce.deduction_sets d left join workforce.deduction_decisions x on x.set_id=d.id where d.staff_id=p_staff and d.effective_from<=p_on
  and case when d.needs_approval then coalesce(x.decision='APPROVED',false)else true end order by d.effective_from desc,d.seq desc limit 1$$;
-- The contract's Deduction[] for a payday. Null when nobody has entered any.
create function workforce.deductions_on(p_staff uuid,p_on date)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select(workforce.deduction_set_on(p_staff,p_on)).lines$$;
-- A change that would apply on this payday is waiting for a second person.
create function workforce.deductions_pending(p_staff uuid,p_on date)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.deduction_sets d where d.staff_id=p_staff and d.effective_from<=p_on and d.needs_approval and not exists(select 1 from workforce.deduction_decisions x where x.set_id=d.id))$$;
create function public.payroll_deductions_read(p_staff uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);today date:=(now()at time zone'America/Denver')::date;begin
 if not m and p_staff is distinct from a and p_staff is not null and workforce.second_person(a,'{}',array[p_staff])is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.two_step_unless_own(a,p_staff,m);
 return(select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'staff_id',d.staff_id,'name',s.full_name,'effective_from',d.effective_from,'lines',d.lines,'reason',d.reason,'saved_by',w.full_name,'saved_at',d.saved_at,
   'status',case when d.needs_approval and x.decision is null then'WAITING'when x.decision='REJECTED'then'REJECTED'when(workforce.deduction_set_on(d.staff_id,today)).id=d.id then'IN_FORCE'when d.effective_from>today then'UPCOMING'else'PAST'end,
   'decided_by',z.full_name,'decided_at',x.decided_at,'note',x.note,'can_decide',d.needs_approval and x.decision is null and workforce.second_person(a,array[d.saved_by],array[d.staff_id])is null)order by s.full_name,d.staff_id,d.effective_from desc,d.seq desc),'[]')
  from workforce.deduction_sets d join public.profiles s on s.id=d.staff_id left join public.profiles w on w.id=d.saved_by left join workforce.deduction_decisions x on x.set_id=d.id left join public.profiles z on z.id=x.decided_by
  where(p_staff is null or d.staff_id=p_staff)and(m or d.staff_id=a or(d.needs_approval and x.decision is null and workforce.second_person(a,array[d.saved_by],array[d.staff_id])is null)));end$$;
-- p_data: effective_from, lines (the contract's Deduction[], [] for none), reason. Replaces the person's whole set from that date.
create function public.payroll_deductions_save(p_id uuid,p_staff uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();starts date;was jsonb;waits boolean;h text:=md5(p_staff::text||p_data::text);begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_staff is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>20000 or exists(select 1 from jsonb_object_keys(p_data)k where k not in('effective_from','lines','reason'))then
  raise exception 'Invalid request'using errcode='23514';end if;
 starts:=workforce.day(p_data->>'effective_from');
 if starts is null then raise exception 'Choose the first payday these deductions apply to'using errcode='23514';end if;
 if jsonb_typeof(p_data->'lines')='array'and exists(select 1 from jsonb_array_elements(p_data->'lines')d where jsonb_typeof(d)='object'and d->>'kind'='GARNISHMENT'and not workforce.states_limit(d))then
  raise exception 'Enter the percentage limit written on the garnishment order, or choose "the order states no percentage limit"'using errcode='23514';end if;
 if not workforce.valid_deduction_lines(p_data->'lines')or jsonb_array_length(p_data->'lines')>30 then raise exception 'Check the deductions'using errcode='23514';end if;
 if exists(select 1 from jsonb_array_elements(p_data->'lines')d where d->>'kind'='GARNISHMENT'and d->>'payeeRef'is null)then raise exception 'Say who each garnishment is sent to'using errcode='23514';end if;
 if coalesce(btrim(p_data->>'reason'),'')=''or length(p_data->>'reason')>500 then raise exception 'Say why these deductions are changing'using errcode='23514';end if;
 if a=p_staff then raise exception 'You cannot change your own deductions. Ask another pay manager'using errcode='42501';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('deductions',p_id,a,h)then return(select jsonb_build_object('id',d.id,'needs_approval',d.needs_approval)from workforce.deduction_sets d where d.id=p_id);end if;
 if not exists(select 1 from public.profiles where id=p_staff)then raise exception 'Staff member not found'using errcode='23514';end if;
 -- Adding, changing or removing a garnishment, compared with the set in force on that date.
 was:=workforce.deductions_on(p_staff,starts);
 select coalesce(jsonb_agg(d order by d::text),'[]')into was from jsonb_array_elements(coalesce(was,'[]'))d where d->>'kind'='GARNISHMENT';
 waits:=was<>(select coalesce(jsonb_agg(d order by d::text),'[]')from jsonb_array_elements(p_data->'lines')d where d->>'kind'='GARNISHMENT');
 insert into workforce.deduction_sets(id,staff_id,effective_from,lines,needs_approval,reason,saved_by)values(p_id,p_staff,starts,p_data->'lines',waits,btrim(p_data->>'reason'),a);
 perform workforce.note_saved('deductions',p_id,a,h,p_staff,jsonb_build_object('id',p_id,'effective_from',starts,'kinds',(select coalesce(jsonb_agg(d->'kind'),'[]')from jsonb_array_elements(p_data->'lines')d),'needs_approval',waits));
 return jsonb_build_object('id',p_id,'needs_approval',waits);end$$;
create function public.payroll_deductions_decide(p_id uuid,p_decision text,p_note text default'')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();d workforce.deduction_sets;prior workforce.deduction_decisions;begin
 perform workforce.require_approver(a);perform workforce.require_two_step();
 if p_id is null or p_decision is null or p_decision not in('APPROVED','REJECTED')or length(p_note)>500 then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into d from workforce.deduction_sets where id=p_id;
 if not workforce.can_manage(a,true)and workforce.second_person(a,array[d.saved_by],array[d.staff_id])is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 if d.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if p_decision='APPROVED'and workforce.second_person(a,array[d.saved_by],array[d.staff_id])is not null then raise exception 'Someone else must approve this deduction change'using errcode='42501';end if;
 if not d.needs_approval then raise exception 'This change does not need approval'using errcode='PT409';end if;
 select * into prior from workforce.deduction_decisions where set_id=p_id;
 if found then
  if prior.decision<>p_decision or prior.decided_by<>a then raise exception 'This change was already decided; refresh'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'decision',p_decision);end if;
 insert into workforce.deduction_decisions(set_id,decision,decided_by,note)values(p_id,p_decision,a,coalesce(btrim(p_note),''));
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:deductions_decide',d.staff_id,jsonb_build_object('id',p_id,'decision',p_decision));
 return jsonb_build_object('id',p_id,'decision',p_decision);end$$;

-- ---------- Denver ----------
create function workforce.denver_pay_on(p_run uuid,p_staff uuid)returns workforce.denver_pay language sql stable security definer set search_path=pg_catalog as $$
 select d from workforce.denver_pay d where d.run_id=p_run and d.staff_id=p_staff order by d.seq desc limit 1$$;
create function workforce.denver_covered(p_staff uuid,p_month date)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select coalesce((select o.covered from workforce.denver_other_employer o where o.staff_id=p_staff and o.effective_from<(p_month+interval'1 month')::date order by o.effective_from desc,o.seq desc limit 1),false)$$;
-- The contract's DenverOptInput. Null until someone entered this run's Denver pay. Other runs count once their paystubs are written.
create function workforce.denver_input(p_run uuid,p_staff uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare d workforce.denver_pay:=workforce.denver_pay_on(p_run,p_staff);earlier bigint;took bigint;paid bigint;begin
 if d.run_id is null then return null;end if;
 with runs as(select distinct x.run_id from workforce.denver_pay x where x.staff_id=p_staff and x.month=d.month and x.run_id<>p_run and not workforce.superseded(x.run_id)
   and exists(select 1 from workforce.paystub_batches b where b.run_id=x.run_id)),
  counted as(select r.run_id,workforce.denver_pay_on(r.run_id,p_staff)as p from runs r),
  -- A correction's paystubs follow the paystub they correct.
  stubs as(select s.content from workforce.paystubs s left join workforce.paystubs o on o.id=s.corrects_stub_id
   where s.staff_id=p_staff and s.run_id<>p_run and not workforce.superseded(s.run_id)and coalesce(o.run_id,s.run_id)in(select c.run_id from counted c where(c.p).month=d.month))
 select(select coalesce(sum((c.p).earnings_cents),0)from counted c where(c.p).month=d.month),
  (select coalesce(sum((t->>'cents')::bigint),0)from stubs s cross join lateral jsonb_array_elements(s.content->'employeeTaxes')t where t->>'code'='DEN_OPT_EE'),
  (select coalesce(sum((t->>'cents')::bigint),0)from stubs s cross join lateral jsonb_array_elements(s.content->'employerTaxes')t where t->>'code'='DEN_OPT_ER')into earlier,took,paid;
 return jsonb_build_object('denverEarningsThisPaycheckCents',d.earnings_cents,'denverEarningsEarlierThisMonthCents',earlier,'alreadyTakenThisMonth',took>0,
  'employeeCoveredByOtherEmployer',workforce.denver_covered(p_staff,d.month),'employerAlreadyPaidThisMonth',paid>0);end$$;
create function workforce.denver_pay_list(p_run uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 return(select coalesce(jsonb_agg(jsonb_build_object('staff_id',s.id,'name',s.full_name,'earnings_cents',d.earnings_cents,'month',m.month,'covered_by_other_employer',workforce.denver_covered(s.id,m.month))order by s.full_name,s.id),'[]')
  from workforce.payroll_runs q cross join lateral unnest(workforce.run_staff(q.content))x join public.profiles s on s.id=x left join lateral workforce.denver_pay_on(q.id,x)d on true
  cross join lateral(select coalesce(d.month,date_trunc('month',workforce.day(q.content->>'payday')::timestamp)::date)as month)m where q.id=p_run);end$$;
-- p_people: [{staff_id, earnings_cents}]. p_month: "YYYY-MM", the payday's month when left out. Before approval only.
create function public.payroll_denver_pay_save(p_id uuid,p_run uuid,p_people jsonb,p_month text default null)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();run workforce.payroll_runs;h text:=md5(p_run::text||p_people::text||coalesce(p_month,''));counts date;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_run is null or p_people is null or jsonb_typeof(p_people)<>'array'or jsonb_array_length(p_people)not between 1 and 500
  or exists(select 1 from jsonb_array_elements(p_people)x where jsonb_typeof(x)<>'object'or workforce.key_count(x)<>2 or coalesce(x->>'staff_id','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'or not workforce.is_cents(x->'earnings_cents')or(x->>'earnings_cents')::bigint>100000000000)
  or(select count(*)<>count(distinct x->>'staff_id')from jsonb_array_elements(p_people)x)then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('denver_pay',p_id,a,h)then return jsonb_build_object('id',p_id,'action','denver_pay');end if;
 select * into run from workforce.payroll_runs where id=p_run;
 if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
 if workforce.is_approved(p_run)then raise exception 'This payroll is approved. Its Denver pay cannot change'using errcode='PT409';end if;
 counts:=coalesce(workforce.day(p_month||'-01'),date_trunc('month',workforce.day(run.content->>'payday')::timestamp)::date);
 if counts is null then raise exception 'Choose a payday first'using errcode='PT409';end if;
 if exists(select 1 from jsonb_array_elements(p_people)x where(x->>'staff_id')::uuid<>all(workforce.run_staff(run.content)))then raise exception 'Someone listed is not paid in this payroll'using errcode='23514';end if;
 insert into workforce.denver_pay(id,run_id,staff_id,month,earnings_cents,saved_by)select p_id,p_run,(x->>'staff_id')::uuid,counts,(x->>'earnings_cents')::bigint,a from jsonb_array_elements(p_people)x;
 perform workforce.note_saved('denver_pay',p_id,a,h,p_run,jsonb_build_object('people',jsonb_array_length(p_people),'month',counts));
 return jsonb_build_object('id',p_id,'action','denver_pay');end$$;
-- p_data: covered, effective_from, form_on (the date on the TD269; only when covered).
create function public.payroll_denver_other_employer_save(p_id uuid,p_staff uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(p_staff::text||p_data::text);begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_staff is null or p_data is null or jsonb_typeof(p_data)<>'object'or exists(select 1 from jsonb_object_keys(p_data)k where k not in('covered','effective_from','form_on'))or jsonb_typeof(p_data->'covered')is distinct from'boolean'
  or workforce.day(p_data->>'effective_from')is null then raise exception 'Invalid request'using errcode='23514';end if;
 if(p_data->>'covered')::boolean<>(workforce.day(p_data->>'form_on')is not null)then raise exception 'Enter the date on Denver form TD269'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('denver_other_employer',p_id,a,h)then return jsonb_build_object('id',p_id,'action','denver_other_employer');end if;
 if not exists(select 1 from public.profiles where id=p_staff)then raise exception 'Staff member not found'using errcode='23514';end if;
 insert into workforce.denver_other_employer(id,staff_id,effective_from,covered,form_on,saved_by)values(p_id,p_staff,workforce.day(p_data->>'effective_from'),(p_data->>'covered')::boolean,workforce.day(p_data->>'form_on'),a);
 perform workforce.note_saved('denver_other_employer',p_id,a,h,p_staff,p_data);
 return jsonb_build_object('id',p_id,'action','denver_other_employer');end$$;

-- ---------- Bonuses: promised in advance or not ----------
-- A bonus promised in advance (nondiscretionary) raises overtime; one that was a surprise does not. Null: nobody has said.
alter table workforce.bonuses add column discretionary boolean;
do $$declare body text;was text;begin
 was:='insert into workforce.bonuses(id,staff_id,period_id,amount_cents,reason,created_by)values(p_id,(p_data->>''staff_id'')::uuid,(p_data->>''period_id'')::uuid,(p_data->>''amount_cents'')::integer,p_data->>''reason'',a);';
 body:=pg_get_functiondef('public.people_command(text,uuid,jsonb)'::regprocedure);
 if position(was in body)=0 then raise exception 'people_command is not the version this migration expects';end if;
 execute replace(body,was,'insert into workforce.bonuses(id,staff_id,period_id,amount_cents,reason,created_by,discretionary)values(p_id,(p_data->>''staff_id'')::uuid,(p_data->>''period_id'')::uuid,(p_data->>''amount_cents'')::integer,p_data->>''reason'',a,(p_data->>''discretionary'')::boolean);');
 -- The frozen payroll carries the flag, so the run that is approved says which kind each bonus was.
 was:='''amount_cents'',b.amount_cents,''reason'',b.reason,';
 body:=pg_get_functiondef('workforce.payroll_build(uuid)'::regprocedure);
 if position(was in body)=0 then raise exception 'payroll_build is not the version this migration expects';end if;
 execute replace(body,was,'''amount_cents'',b.amount_cents,''discretionary'',b.discretionary,''reason'',b.reason,');end$$;
-- Says which kind a recorded bonus is, until its pay period is approved or submitted.
create function public.payroll_bonus_kind_save(p_bonus uuid,p_discretionary boolean)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();b workforce.bonuses;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_bonus is null or p_discretionary is null then raise exception 'Say whether this bonus was promised in advance'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into b from workforce.bonuses where id=p_bonus;
 if b.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if a=b.staff_id then raise exception 'You cannot change your own bonus. Ask another pay manager'using errcode='42501';end if;
 if b.discretionary is distinct from p_discretionary then
  if exists(select 1 from workforce.payroll_submissions where period_id=b.period_id)or exists(select 1 from workforce.payroll_runs q where q.period_id=b.period_id and workforce.is_approved(q.id))then
   raise exception 'This payroll is approved, so it cannot change'using errcode='PT409';end if;
  update workforce.bonuses set discretionary=p_discretionary where id=p_bonus;
  insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:bonus_kind',p_bonus,jsonb_build_object('discretionary',p_discretionary,'was',b.discretionary));end if;
 return jsonb_build_object('id',p_bonus,'discretionary',p_discretionary);end$$;

-- Whether another employer already takes the Denver tax out for someone this month. covered is null when nobody has answered.
-- upcoming: a different answer saved for a later month. Pay managers see everyone; anyone else sees their own.
create function public.payroll_denver_other_employer_read(p_staff uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);month_end date:=(date_trunc('month',now()at time zone'America/Denver')+interval'1 month')::date;begin
 if not m and p_staff is distinct from a and p_staff is not null then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.two_step_unless_own(a,p_staff,m);
 return(select coalesce(jsonb_agg(jsonb_build_object('staff_id',s.id,'name',s.full_name,'covered',o.covered,'effective_from',o.effective_from,'form_on',o.form_on,'saved_by',(select full_name from public.profiles where id=o.saved_by),'saved_at',o.saved_at,
   'upcoming',(select jsonb_build_object('covered',n.covered,'effective_from',n.effective_from,'form_on',n.form_on)from workforce.denver_other_employer n where n.staff_id=s.id and n.effective_from>=month_end order by n.effective_from,n.seq desc limit 1))order by s.full_name,s.id),'[]')
  from public.profiles s left join lateral(select x.* from workforce.denver_other_employer x where x.staff_id=s.id and x.effective_from<month_end order by x.effective_from desc,x.seq desc limit 1)o on true
  where(p_staff is null or s.id=p_staff)and(m or s.id=a));end$$;

-- ---------- Sign-ups that take a long time ----------
create function public.payroll_setup_registrations_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_pay_reader();
 return(select coalesce(jsonb_agg(jsonb_build_object('item',r.item,'done_on',r.done_on,'note',r.note,'recorded_by',s.full_name,'recorded_at',r.recorded_at)order by r.item),'[]')
  from(select distinct on(x.item)x.* from workforce.setup_registrations x order by x.item,x.seq desc)r left join public.profiles s on s.id=r.recorded_by where r.done_on is not null);end$$;
-- p_done_on is null to say it is not done after all.
create function public.payroll_setup_registration_save(p_id uuid,p_item text,p_done_on text,p_note text default'')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_item,coalesce(p_done_on,'-'),coalesce(p_note,'')));day date:=workforce.day(p_done_on);begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_item is null or p_item!~'^[a-z0-9][a-z0-9-]{1,39}$'or length(p_note)>300 then raise exception 'Invalid request'using errcode='23514';end if;
 if day is null and p_done_on is not null or day>(now()at time zone'America/Denver')::date then raise exception 'Choose the day this was finished'using errcode='23514';end if;
 if p_note~'[0-9]([ -]?[0-9]){3}'then raise exception 'Leave out account numbers, codes and PINs'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if not workforce.was_saved('setup_registration',p_id,a,h)then
  insert into workforce.setup_registrations(id,item,done_on,note,recorded_by)values(p_id,p_item,day,coalesce(btrim(p_note),''),a);
  perform workforce.note_saved('setup_registration',p_id,a,h,p_id,jsonb_build_object('item',p_item,'done_on',day));end if;
 return jsonb_build_object('id',p_id,'action','setup_registration');end$$;

-- ---------- Who can be the second person ----------
-- p_first: who made what needs approval, the caller when left out. p_about: whose pay or account it is. Or p_run alone, for approving a payroll.
create function public.payroll_second_people_read(p_first uuid default null,p_about uuid default null,p_run uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.require_pay_reader();begin
 if p_run is not null and num_nonnulls(p_first,p_about)>0 then raise exception 'Invalid request'using errcode='23514';end if;
 if p_run is not null and not exists(select 1 from workforce.payroll_runs where id=p_run)then raise exception 'Payroll run not found'using errcode='23514';end if;
 return(select coalesce(jsonb_agg(jsonb_build_object('staff_id',s.id,'name',s.full_name,'acts_as',case when workforce.can_manage(s.id,true)then'PAY_MANAGER'else'ADMINISTRATOR'end)order by s.full_name,s.id),'[]')
  from public.profiles s where s.is_active and case when p_run is not null then(select r.problem from workforce.approval_rule(p_run,s.id)r)is null else workforce.second_person(s.id,array[coalesce(p_first,a)],array[p_about])is null end);end$$;

revoke all on function workforce.was_saved(text,uuid,uuid,text),workforce.note_saved(text,uuid,uuid,text,uuid,jsonb),workforce.is_line(jsonb,integer),workforce.is_address(jsonb),workforce.contractor(uuid),workforce.payee_name(uuid),
 workforce.contractor_problem(text,jsonb,boolean),workforce.contractor_payments(uuid),workforce.valid_deduction_lines(jsonb),workforce.states_limit(jsonb),workforce.contractor_paid(uuid,integer),workforce.contractor_year(uuid,integer,uuid,date),workforce.contractor_totals(uuid),workforce.staff_info(uuid),workforce.staff_info_list(uuid[]),workforce.address_lines(jsonb),workforce.deduction_set_on(uuid,date),workforce.deductions_on(uuid,date),
 workforce.deductions_pending(uuid,date),workforce.denver_pay_on(uuid,uuid),workforce.denver_covered(uuid,date),workforce.denver_input(uuid,uuid),workforce.denver_pay_list(uuid)from public,anon,authenticated,service_role;
revoke all on function public.payroll_contractors_read(),public.payroll_contractor_save(uuid,jsonb,integer),public.payroll_staff_info_read(uuid),public.payroll_staff_info_save(uuid,jsonb,integer),public.payroll_deductions_read(uuid),
 public.payroll_deductions_save(uuid,uuid,jsonb),public.payroll_deductions_decide(uuid,text,text),public.payroll_denver_pay_save(uuid,uuid,jsonb,text),public.payroll_denver_other_employer_save(uuid,uuid,jsonb),public.payroll_denver_other_employer_read(uuid),public.payroll_setup_registrations_read(),
 public.payroll_setup_registration_save(uuid,text,text,text),public.payroll_second_people_read(uuid,uuid,uuid),
 public.payroll_bonus_kind_save(uuid,boolean)from public,anon,authenticated,service_role;
grant execute on function public.payroll_contractors_read(),public.payroll_contractor_save(uuid,jsonb,integer),public.payroll_staff_info_read(uuid),public.payroll_staff_info_save(uuid,jsonb,integer),public.payroll_deductions_read(uuid),
 public.payroll_deductions_save(uuid,uuid,jsonb),public.payroll_deductions_decide(uuid,text,text),public.payroll_denver_pay_save(uuid,uuid,jsonb,text),public.payroll_denver_other_employer_save(uuid,uuid,jsonb),public.payroll_denver_other_employer_read(uuid),public.payroll_setup_registrations_read(),
 public.payroll_setup_registration_save(uuid,text,text,text),public.payroll_second_people_read(uuid,uuid,uuid),
 public.payroll_bonus_kind_save(uuid,boolean)to authenticated;
revoke all on function public.payroll_my_address_save(jsonb,integer)from public,anon,authenticated,service_role;
grant execute on function public.payroll_my_address_save(jsonb,integer)to authenticated;
commit;
