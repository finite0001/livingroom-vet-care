-- In-house payroll, part 6: what was paid to each tax agency and which returns were filed.
-- A person makes each payment and files each return, then records it here with the agency's confirmation.
-- Rows are permanent. A mistake is corrected by a reversing row with a reason, then a new row.
-- A deposit is linked to the payroll runs whose taxes it pays. From then a plain reversal of those runs is refused.
-- Every record can be proved later: a deposit keeps a hash of its figures, and a filing a hash of the file that was sent or of the figures.
-- Runs after 20261227180900 (paystubs and liabilities).
begin;
-- Canonical JSON, exactly as canonicalJson in supabase/functions/_shared/payroll/evidence/canonical.ts writes it: object keys sorted, no
-- spaces, strings as JSON.stringify writes them. Null when the value cannot be written the same way on both sides: a key with anything but
-- plain ASCII, or a number with more than 15 digits or 6 decimals.
create function workforce.canonical_json(p jsonb)returns text language plpgsql immutable set search_path=pg_catalog as $$
declare t text;n numeric;begin
 case jsonb_typeof(p)
 when'object'then
  if exists(select 1 from jsonb_object_keys(p)k where k!~'^[ -~]*$')then return null;end if;
  select case when count(*)=count(v)then'{'||coalesce(string_agg(to_json(k)::text||':'||v,','order by k collate"C"),'')||'}'end into t from(select e.key as k,workforce.canonical_json(e.value)as v from jsonb_each(p)e)x;return t;
 when'array'then
  select case when count(*)=count(v)then'['||coalesce(string_agg(v,','order by i),'')||']'end into t from(select e.i,workforce.canonical_json(e.value)as v from jsonb_array_elements(p)with ordinality e(value,i))x;return t;
 when'number'then
  n:=trim_scale((p#>>'{}')::numeric);
  return case when abs(n)<=9007199254740991 and scale(n)<=6 and length(replace(ltrim(n::text,'-0.'),'.',''))<=15 then n::text end;
 when'string'then return to_json(p#>>'{}')::text;
 else return p::text;end case;end$$;
create function workforce.canonical_sha256(p jsonb)returns text language sql immutable set search_path=pg_catalog as $$
 select encode(sha256(convert_to(workforce.canonical_json(p),'UTF8')),'hex')$$;
create table workforce.tax_deposits(
 id uuid primary key,agency text not null check(agency in('IRS_941','IRS_940','IRS_945','CO_DOR','CO_UI','CO_FAMLI','DENVER_OPT')),
 period_start date not null,period_end date not null,amount_cents bigint not null check(amount_cents<>0 and abs(amount_cents)<=100000000000),
 due_on date not null,paid_on date not null,
 -- TaxAmount[] when the person entered a split by tax code. They add up to the amount.
 lines jsonb,
 method text not null check(method in('ACH','AGENCY_SITE','CHECK')),
 confirmation text not null check(length(confirmation)between 1 and 100 and confirmation=btrim(confirmation)and confirmation!~'[[:cntrl:]]'),
 -- Hash of the deposit's figures: see payroll_ledger_command.
 figures_sha256 text not null check(figures_sha256~'^[0-9a-f]{64}$'),
 reverses_id uuid unique references workforce.tax_deposits(id),reason text check(length(btrim(reason))between 1 and 1000),
 recorded_by uuid not null,recorded_at timestamptz not null default now(),
 check(period_end>=period_start and period_end-period_start<=366),
 check((reverses_id is null and amount_cents>0 and reason is null)or(reverses_id is not null and amount_cents<0 and reason is not null)));
create index tax_deposits_agency_period on workforce.tax_deposits(agency,period_end);
create table workforce.deposit_runs(
 deposit_id uuid not null references workforce.tax_deposits(id),run_id uuid not null references workforce.payroll_runs(id),primary key(deposit_id,run_id));
create index deposit_runs_run on workforce.deposit_runs(run_id);
create table workforce.tax_filings(
 id uuid primary key,agency text not null check(agency in('IRS_941','IRS_940','IRS_945','CO_DOR','CO_UI','CO_FAMLI','DENVER_OPT','SSA')),
 form text not null check(form~'^[A-Z0-9][A-Z0-9 -]{0,39}$'),
 period_start date not null,period_end date not null,filed_on date not null,
 -- The last return of a business that stopped paying wages. Only that one may be filed before its period ends.
 final_return boolean not null default false,check(final_return or filed_on>=period_end),
 confirmation text not null check(length(confirmation)between 1 and 100 and confirmation=btrim(confirmation)and confirmation!~'[[:cntrl:]]'),
 -- The file that was sent, or the figures when there was no file. hash_of says which.
 file_sha256 text not null check(file_sha256~'^[0-9a-f]{64}$'),hash_of text not null check(hash_of in('FILE','FIGURES')),
 figures jsonb,figures_sha256 text check(figures_sha256~'^[0-9a-f]{64}$'),
 reverses_id uuid unique references workforce.tax_filings(id),reason text check(length(btrim(reason))between 1 and 1000),
 recorded_by uuid not null,recorded_at timestamptz not null default now(),
 check(period_end>=period_start and period_end-period_start<=366),check((reverses_id is null)=(reason is null)),
 check((figures is null)=(figures_sha256 is null)),check(hash_of='FILE'or coalesce(file_sha256=figures_sha256,false)));
create index tax_filings_agency_period on workforce.tax_filings(agency,period_end);
do $$declare n text;begin foreach n in array array['tax_deposits','deposit_runs','tax_filings']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.keep_appended()',n||'_permanent',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

-- Whether a recorded deposit pays (or, for a correction that lowered a tax, used up) one amount owed: its payroll is linked, and its payday
-- is in the deposit's period. A credit may come from an earlier payday of the same return period.
create function workforce.deposit_covers(p_deposit uuid,l workforce.liabilities)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.tax_deposits d join workforce.deposit_runs r on r.deposit_id=d.id and r.run_id=l.run_id where d.id=p_deposit and d.agency=l.agency and(l.payday between d.period_start and d.period_end
  or(l.cents<0 and exists(select 1 from workforce.deposit_runs x join workforce.liabilities m on m.run_id=x.run_id and m.agency=d.agency where x.deposit_id=d.id and m.cents>0 and m.payday between d.period_start and d.period_end and m.return_period_end=l.return_period_end))))$$;
-- The approved runs that owe this agency for paydays in a period, leaving out pay whose taxes were sent in elsewhere.
create function workforce.runs_owing(p_agency text,p_from date,p_until date)returns uuid[]language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(array_agg(distinct l.run_id),'{}')from workforce.liabilities l join workforce.payroll_runs q on q.id=l.run_id
 where l.agency=p_agency and l.payday between p_from and p_until and not workforce.superseded(l.run_id)and not coalesce((q.content->'request'->>'taxesAlreadyDeposited')::boolean,false)$$;
create function public.payroll_ledger_read(p_year integer)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_pay_reader();
 if p_year is null then raise exception 'Choose a year'using errcode='23514';end if;
 -- For each deposit: what the payrolls it covers owed, and how much of that a correction's credit paid. The amount and the credit together are
 -- what was owed, so a payment a credit made smaller is not short. liability_ids name what it paid whatever the deposit schedule is now.
 return jsonb_build_object('year',p_year,'tax_credits',(select coalesce(jsonb_agg(workforce.credit_row(c)order by c.tax_period_end desc,c.agency,c.payday,c.run_id),'[]')from workforce.tax_credits()c where extract(year from c.tax_period_end)=p_year),
  'deposits',(select coalesce(jsonb_agg((to_jsonb(d)-'recorded_by')||jsonb_build_object('recorded_by',s.full_name,'reversed',exists(select 1 from workforce.tax_deposits r where r.reverses_id=d.id),
    'run_ids',(select coalesce(jsonb_agg(x.run_id order by x.run_id),'[]')from workforce.deposit_runs x where x.deposit_id=d.id),
    'liability_ids',(select coalesce(jsonb_agg(l.id order by l.id),'[]')from workforce.liabilities l where workforce.deposit_covers(d.id,l)),
    'owed_cents',(select coalesce(sum(l.cents),0)from workforce.liabilities l where l.cents>0 and workforce.deposit_covers(d.id,l)),
    'credit_used_cents',(select coalesce(sum(c.used_cents),0)from workforce.tax_credits()c where c.deposit_id=d.id))
    order by d.period_end desc,d.agency,d.recorded_at,d.id),'[]')from workforce.tax_deposits d left join public.profiles s on s.id=d.recorded_by where extract(year from d.period_end)=p_year),
  'filings',(select coalesce(jsonb_agg((to_jsonb(f)-'recorded_by')||jsonb_build_object('recorded_by',s.full_name,'reversed',exists(select 1 from workforce.tax_filings r where r.reverses_id=f.id))
    order by f.period_end desc,f.agency,f.form,f.recorded_at,f.id),'[]')from workforce.tax_filings f left join public.profiles s on s.id=f.recorded_by where extract(year from f.period_end)=p_year));end$$;

-- Actions: deposit, filing, reverse_deposit, reverse_filing. A reversal copies the row it cancels and needs a reason.
-- filing: file_sha256 is the hash of the file that was sent. When there was no file, leave it out and send figures instead: any JSON object
-- with what was on the return. figures may also be sent with a file, and is kept. Never a Social Security number.
-- final_return: true only for the last return of a business that stopped paying wages. Left out or null, it is false.
-- Hashes of figures are SHA-256, in lower-case hex, of the UTF-8 bytes of canonicalJson(x) from evidence/canonical.ts, where x is
--   for a filing: the figures object exactly as sent, and nothing else;
--   for a deposit: {agency, amount_cents, confirmation, due_on, lines, method, paid_on, period_end, period_start} as saved, with dates as
--   YYYY-MM-DD, amount_cents a number, and lines the TaxAmount[] as sent, or null when there was none.
-- So canonicalJson({b:1,a:"x"}) is {"a":"x","b":1}. A reversal keeps the hash of the row it cancels.
-- A deposit may carry lines (TaxAmount[]) and run_ids. With no run_ids it is linked to every run that owes that agency in the period.
create function public.payroll_ledger_command(p_action text,p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();prior workforce.mutation_receipts;dep workforce.tax_deposits;fil workforce.tax_filings;starts date;ends date;runs uuid[];owing uuid[];today date:=(now()at time zone'America/Denver')::date;note jsonb;figs jsonb;print text;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>(case when p_action='filing'then 200000 else 5000 end)or p_action is null or p_action not in('deposit','filing','reverse_deposit','reverse_filing')then
  raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into prior from workforce.mutation_receipts where area='inhouse'and action=p_action and id=p_id;
 if found then
  if prior.actor<>a or prior.payload_hash<>md5(p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action',p_action);end if;
 begin
  if p_action='deposit'then
   starts:=workforce.day(p_data->>'period_start');ends:=workforce.day(p_data->>'period_end');
   if workforce.day(p_data->>'paid_on')>today then raise exception 'The payment date cannot be in the future'using errcode='23514';end if;
   if p_data->'lines'is not null and p_data->'lines'<>'null'::jsonb and(jsonb_typeof(p_data->'lines')<>'array'or jsonb_array_length(p_data->'lines')not between 1 and 20
     or exists(select 1 from jsonb_array_elements(p_data->'lines')t where jsonb_typeof(t)<>'object'or workforce.key_count(t)<>2 or workforce.tax_agency(t->>'code')is distinct from p_data->>'agency'or not workforce.is_cents(t->'cents'))
     or(select sum((t->>'cents')::bigint)from jsonb_array_elements(p_data->'lines')t)is distinct from(p_data->>'amount_cents')::bigint)then
    raise exception 'The tax lines do not match this agency and amount'using errcode='23514';end if;
   owing:=workforce.runs_owing(p_data->>'agency',starts,ends);runs:=owing;
   if jsonb_typeof(p_data->'run_ids')='array'then
    select coalesce(array_agg(distinct x::uuid),'{}')into runs from jsonb_array_elements_text(p_data->'run_ids')x;
    if not runs<@owing then raise exception 'One of these payrolls owes this agency nothing for that period'using errcode='23514';end if;
   end if;
   -- A correction whose credit lowered this payment belongs to it too.
   select runs||coalesce(array_agg(distinct c.run_id),'{}')into runs from workforce.deposit_plan_credits c join workforce.deposit_plans d on d.id=c.plan_id and d.cancelled_at is null and d.agency=p_data->>'agency'
    where not c.run_id=any(runs)and exists(select 1 from workforce.deposit_plan_runs x where x.plan_id=d.id and x.run_id=any(runs));
   insert into workforce.tax_deposits(id,agency,period_start,period_end,amount_cents,due_on,paid_on,method,confirmation,lines,figures_sha256,recorded_by)
    values(p_id,p_data->>'agency',starts,ends,(p_data->>'amount_cents')::bigint,workforce.day(p_data->>'due_on'),workforce.day(p_data->>'paid_on'),p_data->>'method',p_data->>'confirmation',nullif(p_data->'lines','null'),
     workforce.canonical_sha256(jsonb_build_object('agency',p_data->>'agency','amount_cents',(p_data->>'amount_cents')::bigint,'confirmation',p_data->>'confirmation','due_on',workforce.day(p_data->>'due_on'),'lines',p_data->'lines',
      'method',p_data->>'method','paid_on',workforce.day(p_data->>'paid_on'),'period_end',ends,'period_start',starts)),a);
   insert into workforce.deposit_runs(deposit_id,run_id)select p_id,x from unnest(runs)x;
   note:=jsonb_build_object('agency',p_data->'agency','period_end',p_data->'period_end','amount_cents',p_data->'amount_cents','runs',cardinality(runs));
  elsif p_action='filing'then
   if workforce.day(p_data->>'filed_on')>today then raise exception 'The filing date cannot be in the future'using errcode='23514';end if;
   if coalesce(p_data->'final_return','null')not in('null','true','false')then raise exception 'Invalid request'using errcode='23514';end if;
   ends:=workforce.day(p_data->>'period_end');
   if workforce.day(p_data->>'filed_on')<ends and not coalesce((p_data->>'final_return')::boolean,false)then
    raise exception 'This return covers pay through %. It cannot be filed before then, unless it is the final return of a business that has stopped paying wages',to_char(ends,'FMMonth FMDD, YYYY')using errcode='23514';end if;
   figs:=nullif(p_data->'figures','null');
   if figs is not null then
    if jsonb_typeof(figs)<>'object'or figs='{}'::jsonb then raise exception 'Send the figures on the return'using errcode='23514';end if;
    if figs::text~'(^|[^0-9])[0-9]{3}-[0-9]{2}-[0-9]{4}([^0-9]|$)'then raise exception 'Leave Social Security numbers out of the figures'using errcode='23514';end if;
    print:=workforce.canonical_sha256(figs);
    if print is null then raise exception 'These figures cannot be recorded. Send plain names and numbers'using errcode='23514';end if;end if;
   if p_data->>'file_sha256'is null and print is null then raise exception 'Send the hash of the file, or the figures on the return'using errcode='23514';end if;
   insert into workforce.tax_filings(id,agency,form,period_start,period_end,filed_on,final_return,confirmation,file_sha256,hash_of,figures,figures_sha256,recorded_by)
    values(p_id,p_data->>'agency',p_data->>'form',workforce.day(p_data->>'period_start'),workforce.day(p_data->>'period_end'),workforce.day(p_data->>'filed_on'),coalesce((p_data->>'final_return')::boolean,false),p_data->>'confirmation',coalesce(p_data->>'file_sha256',print),case when p_data->>'file_sha256'is null then'FIGURES'else'FILE'end,figs,print,a);
   note:=jsonb_build_object('agency',p_data->'agency','form',p_data->'form','period_end',p_data->'period_end','final_return',coalesce((p_data->>'final_return')::boolean,false),'file_sha256',coalesce(p_data->>'file_sha256',print),'figures_sha256',print);
  elsif p_action='reverse_deposit'then
   select * into dep from workforce.tax_deposits where id=(p_data->>'reverses_id')::uuid;
   if dep.id is null or dep.reverses_id is not null then raise exception 'Choose a recorded payment to reverse'using errcode='23514';end if;
   if exists(select 1 from workforce.tax_deposits where reverses_id=dep.id)then raise exception 'This payment was already reversed'using errcode='PT409';end if;
   insert into workforce.tax_deposits(id,agency,period_start,period_end,amount_cents,due_on,paid_on,method,confirmation,figures_sha256,reverses_id,reason,recorded_by)
    values(p_id,dep.agency,dep.period_start,dep.period_end,-dep.amount_cents,dep.due_on,dep.paid_on,dep.method,dep.confirmation,dep.figures_sha256,dep.id,p_data->>'reason',a);
   note:=jsonb_build_object('reverses_id',dep.id,'reason',p_data->'reason');
  else
   select * into fil from workforce.tax_filings where id=(p_data->>'reverses_id')::uuid;
   if fil.id is null or fil.reverses_id is not null then raise exception 'Choose a recorded filing to reverse'using errcode='23514';end if;
   if exists(select 1 from workforce.tax_filings where reverses_id=fil.id)then raise exception 'This filing was already reversed'using errcode='PT409';end if;
   insert into workforce.tax_filings(id,agency,form,period_start,period_end,filed_on,final_return,confirmation,file_sha256,hash_of,figures,figures_sha256,reverses_id,reason,recorded_by)
    values(p_id,fil.agency,fil.form,fil.period_start,fil.period_end,fil.filed_on,fil.final_return,fil.confirmation,fil.file_sha256,fil.hash_of,fil.figures,fil.figures_sha256,fil.id,p_data->>'reason',a);
   note:=jsonb_build_object('reverses_id',fil.id,'reason',p_data->'reason');
  end if;
 exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range or not_null_violation then
  raise exception 'Invalid request'using errcode='23514';end;
 insert into workforce.mutation_receipts values('inhouse',p_action,p_id,a,md5(p_data::text));
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:'||p_action,p_id,note);
 return jsonb_build_object('id',p_id,'action',p_action);end$$;

revoke all on function workforce.canonical_json(jsonb),workforce.canonical_sha256(jsonb),workforce.deposit_covers(uuid,workforce.liabilities),workforce.runs_owing(text,date,date)from public,anon,authenticated,service_role;
revoke all on function public.payroll_ledger_read(integer),public.payroll_ledger_command(text,uuid,jsonb)from public,anon,authenticated,service_role;
grant execute on function public.payroll_ledger_read(integer),public.payroll_ledger_command(text,uuid,jsonb)to authenticated;
commit;
