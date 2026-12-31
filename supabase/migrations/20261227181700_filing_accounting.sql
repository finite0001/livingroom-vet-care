-- In-house payroll, part 13: what the year-end files, the accounting entry and the daily audit summary read.
-- The clinic's legal name, address and contact for filings, and which accounting account each amount posts to, are entered by a pay
-- manager, kept as versions, and have no defaults.
-- Runs after 20261227181600 (payment setup).
begin;
create table workforce.employer_filing_versions(
 version integer primary key check(version>0),legal_name text not null,address jsonb not null check(workforce.is_address(address)),
 contact_name text not null,contact_phone text not null check(contact_phone~'^[0-9]{10}$'),contact_email text not null check(contact_email~'^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
 ssa_user_id text check(ssa_user_id~'^[0-9A-Za-z]{1,8}$'),saved_by uuid not null,saved_at timestamptz not null default now());
create table workforce.accounting_mappings(
 version integer primary key check(version>0),accounts jsonb not null,saved_by uuid not null,saved_at timestamptz not null default now());
-- One accounting entry a person entered or imported. The next one for the same run or payment is a replacement.
create table workforce.accounting_postings(
 id uuid primary key,run_id uuid references workforce.payroll_runs(id),deposit_id uuid references workforce.tax_deposits(id),version integer not null check(version>0),
 mapping_version integer not null references workforce.accounting_mappings(version),
 entry_sha256 text check(entry_sha256~'^[0-9a-f]{64}$'),posted_by uuid not null,posted_at timestamptz not null default now(),
 check(num_nonnulls(run_id,deposit_id)=1),unique(run_id,version),unique(deposit_id,version));
do $$declare n text;begin foreach n in array array['employer_filing_versions','accounting_mappings','accounting_postings']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.keep_appended()',n||'_permanent',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

create function public.payroll_employer_filing_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare v workforce.employer_filing_versions;begin
 perform workforce.require_pay_reader();
 select * into v from workforce.employer_filing_versions order by version desc limit 1;
 return jsonb_build_object('version',coalesce(v.version,0),'employer',case when v.version is not null then to_jsonb(v)-array['version','saved_by','saved_at']end,'saved_at',v.saved_at);end$$;
-- p_data: legal_name, address {deliveryAddress, city, state, zip, locationAddress?}, contact_name, contact_phone (10 digits), contact_email, ssa_user_id (may be null).
create function public.payroll_employer_filing_save(p_data jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_version is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000 or exists(select 1 from jsonb_object_keys(p_data)k where k not in('legal_name','address','contact_name','contact_phone','contact_email','ssa_user_id'))
  then raise exception 'Invalid request'using errcode='23514';end if;
 if not workforce.is_line(p_data->'legal_name',100)or not workforce.is_address(p_data->'address')or not workforce.is_line(p_data->'contact_name',60)or not workforce.is_line(p_data->'contact_email',100)then
  raise exception 'Enter the legal name, address and contact'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if coalesce((select max(version)from workforce.employer_filing_versions),0)<>p_version then raise exception 'These details changed; refresh before saving'using errcode='PT409';end if;
 begin
  insert into workforce.employer_filing_versions(version,legal_name,address,contact_name,contact_phone,contact_email,ssa_user_id,saved_by)
   values(p_version+1,p_data->>'legal_name',p_data->'address',p_data->>'contact_name',p_data->>'contact_phone',p_data->>'contact_email',p_data->>'ssa_user_id',a);
 exception when check_violation or not_null_violation then raise exception 'Check the phone number, email and Social Security user ID'using errcode='23514';end;
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:employer_filing',a,jsonb_build_object('version',p_version+1));
 return public.payroll_employer_filing_read();end$$;
-- Service role only. Everything the wage files and year-end forms need except Social Security numbers, which are fetched and logged one by one.
-- contractorPayments: each payment with a payday in the year, in payday order, with the day it was sent and how. sentOn null: not sent. The day it was sent
-- never chooses the year.
-- Only sent ones count toward a Form 1099-NEC.
-- stubs: every paystub paid in the year that still stands, corrections included. Employer values are those in force on December 31, or today if earlier.
create function public.payroll_filing_inputs(p_actor uuid,p_year integer,p_aal text)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare v workforce.employer_filing_versions;e workforce.employer_tax_versions;people uuid[];as_of date;begin
 perform workforce.require_service_actor(p_actor);perform workforce.require_two_step(p_aal);
 if p_year is null or p_year not between 2000 and 2100 then raise exception 'Choose a year'using errcode='23514';end if;
 as_of:=greatest(least(make_date(p_year,12,31),(now()at time zone'America/Denver')::date),make_date(p_year,1,1));
 select * into v from workforce.employer_filing_versions order by version desc limit 1;
 e:=workforce.employer_version_on(as_of);
 select coalesce(array_agg(distinct s.staff_id),'{}')into people from workforce.paystubs s where s.payday_year=p_year and not workforce.superseded(s.run_id);
 return jsonb_build_object(
  'stubs',(select coalesce(jsonb_agg(s.content order by s.payday,s.staff_id,s.id),'[]')from workforce.paystubs s where s.payday_year=p_year and not workforce.superseded(s.run_id)),
  'contractorPayments',(select coalesce(jsonb_agg(jsonb_build_object('paymentId',c.payment_id,'runId',c.run_id,'contractorId',c.contractor_id,'payday',c.payday,'method',c.method,'grossCents',c.gross_cents,'reportableCents',c.reportable_cents,
    'backupWithholdingCents',c.withheld_cents,'netCents',c.net_cents,'sentOn',c.sent_on,'sentHow',c.sent_how)order by c.payday,c.payment_id,c.run_id),'[]')from workforce.contractor_payments()c where extract(year from c.payday)=p_year),
  -- unsentPay: approved payrolls with a payday in the year, and the people in them whose pay was not sent, or came back. Everyone, while the paystubs are not made.
  'unsentPay',(select coalesce(jsonb_agg(jsonb_build_object('runId',u.id,'payday',u.payday,'staffIds',u.staff)order by u.payday,u.id),'[]')from(
    select q.id,q.content->>'payday'as payday,case when exists(select 1 from workforce.paystub_batches b where b.run_id=q.id)
      then(select jsonb_agg(distinct o->'payee_id')from jsonb_array_elements(workforce.payment_outstanding(q.id))o where o->>'payee_kind'='STAFF')
      else(select jsonb_agg(s order by s)from unnest(workforce.run_staff(q.content))s)end as staff
    from workforce.payroll_runs q where q.kind not in('EXTERNAL_PAY','SKIP','US_CONTRACTOR','NON_US_CONTRACTOR')and left(q.content->>'payday',4)=p_year::text and workforce.is_approved(q.id))u where u.staff is not null),
  'staffInfo',workforce.staff_info_list(people),
  -- Someone without a legal name on file is left out, so the server can name what is missing.
  'people',(select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('staffId',i.staff_id,'firstName',i.first_name,'middleName',i.middle_name,'lastName',i.last_name,'suffix',i.suffix))
    ||jsonb_build_object('ownerOrOfficer',i.owner_or_officer,'address',i.address)order by i.staff_id),'[]')
   from unnest(people)x cross join lateral workforce.staff_info(x)i where num_nulls(i.first_name,i.last_name,i.owner_or_officer)=0),
  'employer',case when v.version is not null and e.ein is not null then(v.address-'zipExtension')||jsonb_build_object('ein',e.ein,'legalName',v.legal_name,'contactName',v.contact_name,'contactPhone',v.contact_phone,'contactEmail',v.contact_email,
    'ssaUserId',v.ssa_user_id,'coWithholdingAccount',e.co_withholding_account,'coUiAccount',e.co_ui_account,'coFamliId',e.co_famli_account)end,
  'settings',workforce.employer_tax_on(as_of)->'settings');end$$;

create function public.payroll_accounting_mapping_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare m workforce.accounting_mappings;begin
 perform workforce.require_pay_reader();
 select * into m from workforce.accounting_mappings order by version desc limit 1;
 return jsonb_build_object('version',coalesce(m.version,0),'accounts',m.accounts,'saved_at',m.saved_at,'saved_by',(select full_name from public.profiles where id=m.saved_by));end$$;
-- p_accounts: the whole mapping, {role: {name, id or null, type}}, as in accounting/types.ts.
create function public.payroll_accounting_mapping_save(p_accounts jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_version is null or p_accounts is null or jsonb_typeof(p_accounts)<>'object'or length(p_accounts::text)>50000 or workforce.key_count(p_accounts)not between 1 and 200
  or exists(select 1 from jsonb_each(p_accounts)e where e.key!~'^[A-Z][A-Z0-9_]*(:[A-Za-z0-9_.-]+)*$'or length(e.key)>100 or jsonb_typeof(e.value)<>'object'or workforce.key_count(e.value)<>3 or not workforce.is_line(e.value->'name',200)
   or not e.value?'id'or(e.value->'id'<>'null'::jsonb and not workforce.is_line(e.value->'id',40))or coalesce(e.value->>'type','')not in('Expense','Other Current Liability','Bank'))then
  raise exception 'Check the account list'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if coalesce((select max(version)from workforce.accounting_mappings),0)<>p_version then raise exception 'The account list changed; refresh before saving'using errcode='PT409';end if;
 insert into workforce.accounting_mappings(version,accounts,saved_by)values(p_version+1,p_accounts,a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:accounting_mapping',a,jsonb_build_object('version',p_version+1,'accounts',workforce.key_count(p_accounts)));
 return public.payroll_accounting_mapping_read();end$$;
-- A person says the entry was put in the books. p_version is the one payroll_accounting_inputs gave.
-- p_entry_sha256: SHA-256 in lower-case hex of canonicalJson(entry) from evidence/canonical.ts, where entry is the JournalEntry shown. Null when not sent.
create function public.payroll_accounting_posted(p_id uuid,p_run uuid,p_deposit uuid,p_version integer,p_mapping_version integer,p_entry_sha256 text default null)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_run,p_deposit,p_version,p_mapping_version,p_entry_sha256));begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or num_nonnulls(p_run,p_deposit)<>1 or num_nulls(p_version,p_mapping_version)>0 or p_entry_sha256!~'^[0-9a-f]{64}$'then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('accounting_posted',p_id,a,h)then return jsonb_build_object('id',p_id,'action','accounting_posted');end if;
 if not exists(select 1 from workforce.accounting_mappings where version=p_mapping_version)or not(exists(select 1 from workforce.paystub_batches where run_id=p_run)or exists(select 1 from workforce.tax_deposits where id=p_deposit and reverses_id is null))then
  raise exception 'Record not found'using errcode='23514';end if;
 if p_version<>(select count(*)+1 from workforce.accounting_postings where run_id is not distinct from p_run and deposit_id is not distinct from p_deposit)then raise exception 'This entry was already posted; refresh'using errcode='PT409';end if;
 insert into workforce.accounting_postings(id,run_id,deposit_id,version,mapping_version,entry_sha256,posted_by)values(p_id,p_run,p_deposit,p_version,p_mapping_version,p_entry_sha256,a);
 perform workforce.note_saved('accounting_posted',p_id,a,h,coalesce(p_run,p_deposit),jsonb_build_object('version',p_version,'mapping_version',p_mapping_version,'entry_sha256',p_entry_sha256));
 return jsonb_build_object('id',p_id,'action','accounting_posted');end$$;
-- Posting marks, newest first. The year is the payday's, or a deposit's period end.
create function workforce.posting_rows(p_run uuid,p_deposit uuid,p_year integer)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'run_id',p.run_id,'deposit_id',p.deposit_id,'version',p.version,'mapping_version',p.mapping_version,'entry_sha256',p.entry_sha256,'posted_by',s.full_name,'posted_at',p.posted_at,
   'payday',q.content->'payday','agency',d.agency,'period_end',d.period_end)order by p.posted_at desc,p.version desc,p.id),'[]')
 from workforce.accounting_postings p left join workforce.payroll_runs q on q.id=p.run_id left join workforce.tax_deposits d on d.id=p.deposit_id left join public.profiles s on s.id=p.posted_by
 where p.run_id=p_run or p.deposit_id=p_deposit or coalesce(left(q.content->>'payday',4),extract(year from d.period_end)::text)=p_year::text$$;
create function public.payroll_accounting_postings_read(p_run uuid default null,p_deposit uuid default null,p_year integer default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_pay_reader();
 if num_nonnulls(p_run,p_deposit,p_year)<>1 then raise exception 'Choose one payroll, one tax payment or one year'using errcode='23514';end if;
 return workforce.posting_rows(p_run,p_deposit,p_year);end$$;
-- Service role only. Exactly one of p_run and p_deposit. version: 1 for the first posting, 2 and up for a replacement.
create function public.payroll_accounting_inputs(p_actor uuid,p_run uuid,p_deposit uuid,p_aal text)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare d workforce.tax_deposits;parts jsonb;m workforce.accounting_mappings;people uuid[]:='{}';begin
 perform workforce.require_service_actor(p_actor);perform workforce.require_two_step(p_aal);
 if num_nonnulls(p_run,p_deposit)<>1 then raise exception 'Choose one payroll or one tax payment'using errcode='23514';end if;
 if p_run is not null then
  if not exists(select 1 from workforce.payroll_runs where id=p_run)then raise exception 'Payroll run not found'using errcode='23514';end if;
  if workforce.superseded(p_run)then raise exception 'This payroll was reversed'using errcode='PT409';end if;
  if not exists(select 1 from workforce.paystub_batches where run_id=p_run)then raise exception 'Make the paystubs for this payroll first'using errcode='PT409';end if;
  select coalesce(array_agg(distinct s.staff_id),'{}')into people from workforce.paystubs s where s.run_id=p_run;
 else
  select * into d from workforce.tax_deposits where id=p_deposit;
  if d.id is null or d.reverses_id is not null then raise exception 'Record not found'using errcode='23514';end if;
  if exists(select 1 from workforce.tax_deposits where reverses_id=d.id)then raise exception 'This payment was reversed'using errcode='PT409';end if;
  -- The split a person entered, or what the linked payrolls owe when that is exactly what was paid.
  parts:=d.lines;
  if parts is null then
   select coalesce(jsonb_agg(jsonb_build_object('code',x.code,'cents',x.cents)order by x.code)filter(where x.cents<>0),'[]')into parts from(select t->>'code'as code,sum((t->>'cents')::bigint)as cents
    from workforce.deposit_runs r join workforce.liabilities l on l.run_id=r.run_id and l.agency=d.agency cross join lateral jsonb_array_elements(l.content->'lines')t where r.deposit_id=d.id and workforce.deposit_covers(d.id,l)group by 1)x;
   if(select coalesce(sum((t->>'cents')::bigint),0)from jsonb_array_elements(parts)t)<>d.amount_cents then
    raise exception 'Say how this payment splits by tax. Reverse it and record it again with the split'using errcode='PT409';end if;
  end if;
 end if;
 select * into m from workforce.accounting_mappings order by version desc limit 1;
 return jsonb_build_object('stubs',(select coalesce(jsonb_agg(s.content order by s.staff_id,s.id),'[]')from workforce.paystubs s where s.run_id=p_run),
  'deposit',case when d.id is not null then jsonb_build_object('depositId',d.id,'agency',d.agency,
    'period',case when date_trunc('month',d.period_start::timestamp)=date_trunc('month',d.period_end::timestamp)then to_char(d.period_end,'YYYY-MM')
     when date_trunc('quarter',d.period_start::timestamp)=date_trunc('quarter',d.period_end::timestamp)then to_char(d.period_end,'YYYY-"Q"Q')else to_char(d.period_end,'YYYY')end,
    'periodStart',d.period_start,'periodEnd',d.period_end,'dueDate',d.due_on,'settlementDate',d.paid_on,'method',d.method,'lines',parts,'cents',d.amount_cents,'confirmationNumber',d.confirmation)end,
  'mapping',case when m.version is not null then jsonb_build_object('version',m.version::text,'accounts',m.accounts)end,'staffInfo',workforce.staff_info_list(people),
  'version',(select count(*)+1 from workforce.accounting_postings p where p.run_id is not distinct from p_run and p.deposit_id is not distinct from p_deposit));end$$;

-- Service role only, with nobody signed in: the positions and hashes written on one Denver day that has ended, for the daily summary.
-- No action, person or detail leaves here. A row written around midnight counts toward the day the log had reached.
create function public.payroll_audit_day(p_day text)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare d date:=workforce.day(p_day);begin
 if d is null then raise exception 'Choose a day'using errcode='23514';end if;
 if d>=(now()at time zone'America/Denver')::date then raise exception 'Choose a day that has ended'using errcode='PT409';end if;
 return(with dated as(select a.chain_seq,a.created_at,a.prev_hash,a.row_hash,max((a.created_at at time zone'America/Denver')::date)over(order by a.chain_seq)as day from workforce.audit a),
   upto as(select * from dated where day<=d)
  select jsonb_build_object('date',d,'rows',(select coalesce(jsonb_agg(jsonb_build_object('seq',u.chain_seq,'created_at',u.created_at,'denver_date',u.day,'prev_hash',u.prev_hash,'row_hash',u.row_hash)order by u.chain_seq),'[]')from upto u where u.day=d),
   'total_count',(select count(*)from upto),'count',(select count(*)from upto),'last_hash',coalesce((select u.row_hash from upto u order by u.chain_seq desc limit 1),repeat('0',64)),'last',(select jsonb_build_object('seq',u.chain_seq,'hash',u.row_hash)from upto u order by u.chain_seq desc limit 1),'verify',workforce.audit_verify()));end$$;

revoke all on function workforce.posting_rows(uuid,uuid,integer)from public,anon,authenticated,service_role;
revoke all on function public.payroll_employer_filing_read(),public.payroll_employer_filing_save(jsonb,integer),public.payroll_filing_inputs(uuid,integer,text),public.payroll_accounting_mapping_read(),
 public.payroll_accounting_mapping_save(jsonb,integer),public.payroll_accounting_posted(uuid,uuid,uuid,integer,integer,text),public.payroll_accounting_postings_read(uuid,uuid,integer),public.payroll_accounting_inputs(uuid,uuid,uuid,text),public.payroll_audit_day(text)
 from public,anon,authenticated,service_role;
grant execute on function public.payroll_employer_filing_read(),public.payroll_employer_filing_save(jsonb,integer),public.payroll_accounting_mapping_read(),public.payroll_accounting_mapping_save(jsonb,integer),
 public.payroll_accounting_posted(uuid,uuid,uuid,integer,integer,text),public.payroll_accounting_postings_read(uuid,uuid,integer)to authenticated;
grant execute on function public.payroll_filing_inputs(uuid,integer,text),public.payroll_accounting_inputs(uuid,uuid,uuid,text),public.payroll_audit_day(text)to service_role;
commit;
