-- In-house payroll, part 9: runs outside the regular schedule, and corrections.
-- Off-cycle, extra pay, first and final pay, contractors, pay recorded from outside, a skipped payday, and corrections are frozen
-- here with what the person entered, then approved, calculated and paid by the same commands as a regular run.
-- A correction is a run of its own. It holds paystubs that negate the wrong ones (REVERSAL) and usually paystubs that are right
-- (REPLACEMENT), each linked to the paystub it corrects. Nothing earlier is edited.
-- The paystubs of a correction, and of pay recorded from outside, come from the server's own plan (payroll_plan_freeze, service role only). A
-- signed-in person cannot send finished paystubs; a second person still approves exactly the ones that are stored.
-- "request" in the frozen content is what the planners in supabase/functions/_shared/payroll/runs/ read.
-- Also here: a reversed payroll can be frozen again unchanged, and nobody sets their own employment type.
-- Runs after 20261224181200 (auditor access).
begin;
-- Pay that never went out can be taken back for some of the people in a payroll, after others in it were paid. It is a FIX_MISTAKE on the same payday,
-- with request.reversesUnpaid: {staffIds: [...]} for a staff payroll, or {paymentIds: [...]} for a contractor one. The others are untouched. Those
-- people are then paid in a new payroll, on its own payday. From the approval on, nothing more can be paid to them from the first one.
-- The people, and the contractor payments, taken back from one payroll. p_but: a correction to leave out.
create function workforce.staff_taken_back(p_run uuid,p_but uuid default null)returns uuid[]language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(array_agg(distinct x::uuid),'{}')from workforce.payroll_runs q cross join lateral jsonb_array_elements_text(coalesce(q.content->'request'->'reversesUnpaid'->'staffIds','[]'))x
  where q.corrects_run_id=p_run and q.kind='FIX_MISTAKE'and q.id is distinct from p_but and workforce.is_approved(q.id)$$;
create function workforce.payments_canceled(p_run uuid,p_but uuid default null)returns text[]language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(array_agg(distinct x),'{}')from workforce.payroll_runs q cross join lateral jsonb_array_elements_text(coalesce(q.content->'request'->'reversesUnpaid'->'paymentIds','[]'))x
  where q.corrects_run_id=p_run and q.kind='FIX_MISTAKE'and q.id is distinct from p_but and workforce.is_approved(q.id)$$;
-- Whether a paystub moves no money, because its pay was taken back before it went out: the paystub itself, and the reversal of it.
create function workforce.pay_taken_back(p_stub workforce.paystubs)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select p_stub.staff_id=any(workforce.staff_taken_back(p_stub.run_id))or(p_stub.correction_role='REVERSAL'and exists(select 1 from workforce.payroll_runs q join workforce.paystubs o on o.id=p_stub.corrects_stub_id and o.run_id=q.corrects_run_id
  where q.id=p_stub.run_id and coalesce(q.content->'request'->'reversesUnpaid'->'staffIds','[]')?p_stub.staff_id::text))$$;
-- The contractor payments one correction takes back, with the tax that had been held back from each.
create function workforce.payments_taken_back(p_run workforce.payroll_runs)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('paymentId',c->'paymentId','contractorId',c->'contractorId','payday',o.content->'payday','backupWithholdingCents',coalesce(c->'backupWithholdingCents','0'))order by c->>'paymentId'),'[]')
 from workforce.payroll_runs o cross join lateral jsonb_array_elements(coalesce(o.content->'request'->'contractors','[]')||coalesce(o.content->'request'->'internationalTransfers','[]'))c
 where o.id=p_run.corrects_run_id and coalesce(p_run.content->'request'->'reversesUnpaid'->'paymentIds','[]')?(c->>'paymentId')$$;
-- Why this pay cannot be taken back, or null. Checked when it is saved, approved and written, always under workforce.inhouse_lock, which marking a
-- file as sent and recording a payment hold too. So one of the two is first, and the other is refused.
create function workforce.unpaid_problem(p_run uuid,p_fixes uuid,p_content jsonb)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare u jsonb:=p_content->'request'->'reversesUnpaid';rec jsonb:=coalesce(p_content->'request'->'records','[]');o workforce.payroll_runs;contract boolean;ids jsonb;x text;c jsonb;who uuid;cents bigint;gone text;begin
 if u is null then return null;end if;
 select * into o from workforce.payroll_runs where id=p_fixes;
 contract:=o.kind in('US_CONTRACTOR','NON_US_CONTRACTOR');ids:=case when jsonb_typeof(u)='object'then u->(case when contract then'paymentIds'else'staffIds'end)end;
 if o.kind in('FIX_MISTAKE','EXTERNAL_PAY','SKIP')then return'Only pay from a payroll that pays people for the first time can be taken back this way';end if;
 if ids is null or jsonb_typeof(ids)<>'array'or(select count(*)from jsonb_object_keys(u))<>1 or jsonb_array_length(ids)not between 1 and 200
  or exists(select 1 from jsonb_array_elements(ids)e where jsonb_typeof(e)<>'string')or(select count(*)<>count(distinct e)from jsonb_array_elements_text(ids)e)then return'Choose whose pay did not go out';end if;
 if p_content->'payday'is distinct from o.content->'payday'then return'Use the payday of the payroll this pay comes from';end if;
 if contract and(rec<>'[]'::jsonb or coalesce(p_content->'request'->'recalculatedStubIds','[]')<>'[]'::jsonb)then return'Contractors have no paystubs to correct';end if;
 -- Only these people's paychecks from that payroll, each undone and not replaced.
 if not contract and(exists(select 1 from jsonb_array_elements(rec)r join workforce.paystubs s on s.id::text=r->>'originalStubId'where s.run_id=p_fixes and(r->>'role'<>'REVERSAL'or not ids?s.staff_id::text))
  or exists(select 1 from jsonb_array_elements_text(ids)e where not exists(select 1 from jsonb_array_elements(rec)r join workforce.paystubs s on s.id::text=r->>'originalStubId'where s.run_id=p_fixes and s.staff_id::text=e)))then
  return'The paystubs do not match the people whose pay did not go out';end if;
 for x in select e from jsonb_array_elements_text(ids)e order by e loop
  if contract then
   select e into c from jsonb_array_elements(coalesce(o.content->'request'->'contractors','[]')||coalesce(o.content->'request'->'internationalTransfers','[]'))e where e->>'paymentId'=x;
   if c is null then return'A payment listed is not in that payroll';end if;
   who:=(c->>'contractorId')::uuid;cents:=(c->>'netCents')::bigint;
   if x=any(workforce.payments_canceled(p_fixes,p_run))then return'A payment to '||workforce.payee_name(who)||' was already taken back';end if;
   if(select p.paid_on from workforce.outside_payments p where p.run_id=p_fixes and p.payment_id=x order by p.seq desc limit 1)is not null then return workforce.payee_name(who)||' was already paid, so this payment cannot be taken back';end if;
  else
   who:=x::uuid;cents:=null;
   if who=any(workforce.staff_taken_back(p_fixes,p_run))then return workforce.payee_name(who)||'''s pay was already taken back';end if;
  end if;
  -- A payment that came back did go out. It is sent again, from the same payroll.
  if exists(select 1 from workforce.payment_items i join workforce.payment_returns r on r.item_id=i.id where i.run_id=p_fixes and i.payee_id=who::text and(cents is null or i.amount_cents=cents)
    and not exists(select 1 from workforce.payment_items n where n.reissues_id=i.id and workforce.item_paid_on(n.id)is not null))then return'The payment to '||workforce.payee_name(who)||' was sent and came back. Send it again instead';end if;
  -- Two payments of one amount to one contractor look the same in a file: as many can be taken back as were not sent.
  gone:=null;
  if contract and c->>'method'in('ACH','CHECK')then
   if(select count(*)from workforce.payment_items i where i.run_id=p_fixes and i.payee_id=who::text and i.amount_cents=cents and workforce.item_paid_on(i.id)is not null)
     +(select count(*)from jsonb_array_elements(o.content->'request'->'contractors')e where e->>'contractorId'=who::text and(e->>'netCents')::bigint=cents and e->>'method'in('ACH','CHECK')and(ids?(e->>'paymentId')or e->>'paymentId'=any(workforce.payments_canceled(p_fixes,p_run))))
     >(select count(*)from jsonb_array_elements(o.content->'request'->'contractors')e where e->>'contractorId'=who::text and(e->>'netCents')::bigint=cents and e->>'method'in('ACH','CHECK'))then gone:='sent';end if;
  elsif not contract and exists(select 1 from workforce.payment_items i where i.run_id=p_fixes and i.payee_id=who::text and workforce.file_sent(i.file_id)and not workforce.item_void(i.id))then gone:='sent';end if;
  if gone is not null then
   return workforce.payee_name(who)||' was already paid, so this payment cannot be taken back';end if;
  -- A check on a list that is not marked as sent is made void by the approval (workforce.void_checks). A bank file cannot be changed, so it is
  -- canceled first. After the approval no new file can hold the payment (payroll_file_record).
  if not workforce.is_approved(p_run)then
   select f.file_name into gone from workforce.payment_items i join workforce.payroll_files f on f.id=i.file_id where i.run_id=p_fixes and i.payee_id=who::text and f.kind<>'CHECKS'and(cents is null or i.amount_cents=cents)and workforce.file_live(f.id)and not workforce.file_sent(f.id)limit 1;
   if gone is not null then return'The payment to '||workforce.payee_name(who)||' is in '||gone||', which is not marked as sent. If it was not sent, cancel that file first';end if;end if;
 end loop;
 return null;end$$;
-- A paystub's place in a correction, checked against what is stored now. Null when it is sound.
create function workforce.correction_problem(p_run uuid,p_content jsonb)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare rec jsonb:=p_content->'request'->'records';x jsonb;s jsonb;o workforce.paystubs;q workforce.payroll_runs;undone jsonb;changed text[];begin
 if rec is null or jsonb_typeof(rec)<>'array'or jsonb_array_length(rec)not between 1 and 500 then return'A correction needs the paystubs it reverses and replaces';end if;
 if(select count(*)<>count(distinct r->'stub'->>'stubId')or count(*)<>count(distinct(r->>'originalStubId',r->>'role'))from jsonb_array_elements(rec)r)then return'A paystub is listed twice in this correction';end if;
 for x in select r from jsonb_array_elements(rec)r loop
  s:=x->'stub';
  if jsonb_typeof(x)<>'object'or coalesce(x->>'role','')not in('REVERSAL','REPLACEMENT')or s is null or coalesce(x->>'originalStubId','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   or not coalesce(workforce.valid_paystub(case when x->>'role'='REVERSAL'then workforce.negate_stub(s)else s end),false)then return'A paystub in this correction is not in the agreed form';end if;
  if s->>'runId'<>p_run::text then return'Paystubs do not belong to this payroll';end if;
  select * into o from workforce.paystubs where id=(x->>'originalStubId')::uuid;
  if o.id is null or o.correction_role='REVERSAL'then return'The paystub being corrected was not found';end if;
  select * into q from workforce.payroll_runs where id=o.run_id;
  if workforce.superseded(o.run_id)then return'The payroll being corrected was reversed';end if;
  if x->>'originalRunId'is not null and x->>'originalRunId'<>o.run_id::text then return'The paystub being corrected belongs to a different payroll';end if;
  if exists(select 1 from workforce.paystubs c where c.corrects_stub_id=o.id and c.run_id<>p_run and not workforce.superseded(c.run_id))then return'This paystub was already corrected. Correct the replacement instead';end if;
  if s->>'staffId'<>o.staff_id::text or s->>'periodStart'<>o.content->>'periodStart'or s->>'periodEnd'<>o.content->>'periodEnd'then return'A correction must be for the same person and pay period';end if;
  if s->>'payday'not in(o.content->>'payday',p_content->>'payday')or left(s->>'payday',4)<>o.payday_year::text then
   return'A correction must use the original payday or this run''s payday, in the same year';end if;
  if x->>'role'='REVERSAL'then
   undone:=workforce.negate_stub(o.content);changed:=array['stubId','runId','payday','warnings'];
   if s-changed<>undone-changed then return'A reversal must be the exact opposite of the paystub it corrects';end if;
  else
   if not exists(select 1 from jsonb_array_elements(rec)r where r->>'role'='REVERSAL'and r->>'originalStubId'=x->>'originalStubId'and r->'stub'->'payday'=s->'payday')then return'A replacement needs the reversal of the same paystub';end if;
   if not workforce.stub_adds_up(s)then return'A replacement paystub does not add up';end if;
  end if;
 end loop;
 return null;end$$;
-- What would stop a run other than a regular one from being approved or written now. Null when nothing does.
create function workforce.special_problem(p_run uuid)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;bad text;begin
 select * into run from workforce.payroll_runs where id=p_run;
 if run.kind='FIX_MISTAKE'then
  if not workforce.is_approved(run.corrects_run_id)then return'The payroll being corrected is no longer approved';end if;
  bad:=workforce.unpaid_problem(p_run,run.corrects_run_id,run.content);
  if bad is not null or coalesce(run.content->'request'->'reversesUnpaid','{}')?'paymentIds'then return bad;end if;
  return workforce.correction_problem(p_run,run.content);end if;
 if run.corrects_run_id is not null and not workforce.is_approved(run.corrects_run_id)then return'The payroll this makes up for is no longer approved';end if;
 if run.kind in('US_CONTRACTOR','NON_US_CONTRACTOR')then return workforce.contractor_problem(run.kind,run.content->'request',workforce.is_approved(run.id));end if;
 if exists(select 1 from unnest(workforce.run_staff(run.content))x where workforce.employment_type(x,workforce.day(run.content->>'payday'))='OWNER')then return'Owners are not paid through payroll';end if;
 return null;end$$;

-- Freezes one run that is not a regular one.
-- p_data: payday; period {starts_on, ends_on}; request (what the planner for this kind reads); reason; corrects_run_id for FIX_MISTAKE, and with
-- corrects_stub_ids for an OFF_CYCLE run whose request.reason is FIX_MISTAKE: the payroll and paychecks that were short.
-- request.paymentSpeed.method is how the person asked to pay. The answer's "methods" says how each person will be paid and why, if that differs.
-- A FIX_MISTAKE also names in request.recalculatedStubIds every paystub of those people from then to the end of that year (workforce.later_stubs), worked out again
-- whether it changed or not. EXTERNAL_PAY and FINAL_PAY name the same when other pay is already worked out for that date or later.
--  OFF_CYCLE, EXTRA_PAY: request.people[], each with staffId. FINAL_PAY, FIRST_PAY: request.staffId.
--  EXTERNAL_PAY: request.records[{stub}] and request.taxesAlreadyDeposited. FIX_MISTAKE: request.records[{role, stub, originalStubId}], and
--  request.reversesUnpaid to take back pay that did not go out (workforce.unpaid_problem). For contractors records is empty.
--  US_CONTRACTOR, NON_US_CONTRACTOR: request.contractors[] (the contract's ContractorPayment with displayName, and reportedOrWithheldLastYear)
--  and request.form1099NecThresholdCents, which workforce.contractor_problem explains; NON_US_CONTRACTOR may
--  use request.internationalTransfers[] instead. SKIP: nothing.
create function workforce.special_freeze(p_id uuid,a uuid,p_kind text,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare links uuid[]:='{}';prior workforce.mutation_receipts;req jsonb;due date;starts date;ends date;ids jsonb:='[]';staff uuid[];pays jsonb:='[]';paid jsonb;content jsonb;fixes uuid;bad text;begin
 if p_id is null or p_kind is null or p_kind not in('SKIP','OFF_CYCLE','EXTRA_PAY','FIX_MISTAKE','FINAL_PAY','FIRST_PAY','US_CONTRACTOR','NON_US_CONTRACTOR','EXTERNAL_PAY')
  or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000000
  or exists(select 1 from jsonb_object_keys(p_data)k where k not in('payday','period','request','reason','corrects_run_id','corrects_stub_ids'))or length(p_data->>'reason')>1000 then raise exception 'Invalid request'using errcode='23514';end if;
 req:=coalesce(p_data->'request','{}');
 if jsonb_typeof(req)<>'object'then raise exception 'Invalid request'using errcode='23514';end if;
 due:=workforce.day(p_data->>'payday');
 starts:=workforce.day(coalesce(p_data->'period'->>'starts_on',req->'workPeriod'->>'periodStart'));ends:=workforce.day(coalesce(p_data->'period'->>'ends_on',req->'workPeriod'->>'periodEnd'));
 if due is null then raise exception 'Choose a payday'using errcode='23514';end if;
 if starts is null or ends is null or ends<starts or ends-starts>366 then raise exception 'Choose the dates this pay covers'using errcode='23514';end if;
 if req?'workPeriod'and(req->'workPeriod'->>'periodStart'is distinct from to_char(starts,'YYYY-MM-DD')or req->'workPeriod'->>'periodEnd'is distinct from to_char(ends,'YYYY-MM-DD'))then
  raise exception 'The dates this pay covers do not match'using errcode='23514';end if;
 if(p_kind='FIX_MISTAKE'or(p_kind='OFF_CYCLE'and coalesce(req->>'reason'='FIX_MISTAKE',false)))<>(p_data->>'corrects_run_id'is not null)then raise exception 'Choose the payroll this fixes'using errcode='23514';end if;
 if(p_kind='OFF_CYCLE'and p_data->>'corrects_run_id'is not null)<>(coalesce(p_data->'corrects_stub_ids','null')<>'null'::jsonb)then raise exception 'Choose the paychecks this fixes'using errcode='23514';end if;
 if coalesce(req->'paymentSpeed'->>'method','ACH')not in('ACH','CHECK')then raise exception 'Choose bank payment or check'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into prior from workforce.mutation_receipts where area='inhouse'and action='special_freeze'and id=p_id;
 if found then
  if prior.actor<>a or prior.payload_hash<>md5(p_kind||p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action','special_freeze','methods',workforce.pay_methods(p_id));end if;
 -- Who is paid.
 if p_kind in('OFF_CYCLE','EXTRA_PAY')then
  if jsonb_typeof(req->'people')is distinct from'array'or jsonb_array_length(req->'people')not between 1 and 500 then raise exception 'Choose who to pay'using errcode='23514';end if;
  select jsonb_agg(x->'staffId'),coalesce(jsonb_agg(jsonb_build_object('staff_id',x->'staffId','amount_cents',x->'reimbursementCents'))filter(where coalesce(x->>'reimbursementCents','0')<>'0'),'[]')into ids,pays from jsonb_array_elements(req->'people')x;
  if p_kind='OFF_CYCLE'and exists(select 1 from jsonb_array_elements(req->'people')x where not workforce.valid_earnings(x->'earnings'))then raise exception 'Check the pay lines'using errcode='23514';end if;
 elsif p_kind in('FINAL_PAY','FIRST_PAY')then
  ids:=jsonb_build_array(req->'staffId');
  if coalesce(req->>'reimbursementCents','0')<>'0'then pays:=jsonb_build_array(jsonb_build_object('staff_id',req->'staffId','amount_cents',req->'reimbursementCents'));end if;
 elsif p_kind in('EXTERNAL_PAY','FIX_MISTAKE')then
  if jsonb_typeof(req->'records')is distinct from'array'or jsonb_array_length(req->'records')not between(case when p_kind='FIX_MISTAKE'and coalesce(req->'reversesUnpaid','{}')?'paymentIds'then 0 else 1 end)and 500 or(p_kind<>'FIX_MISTAKE'and req?'reversesUnpaid')then raise exception 'Add the paystubs for this run'using errcode='23514';end if;
  select coalesce(jsonb_agg(distinct x->'stub'->'staffId'),'[]')into ids from jsonb_array_elements(req->'records')x;
 end if;
 if exists(select 1 from jsonb_array_elements(ids)x where jsonb_typeof(x)is distinct from'string'or(x#>>'{}')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  or exists(select 1 from jsonb_array_elements(pays)x where not workforce.is_cents(x->'amount_cents',1))then raise exception 'Invalid request'using errcode='23514';end if;
 select coalesce(array_agg((x#>>'{}')::uuid),'{}')into staff from jsonb_array_elements(ids)x;
 if cardinality(staff)<>(select count(distinct x)from unnest(staff)x)then raise exception 'Someone is listed twice in this run'using errcode='23514';end if;
 if(select count(*)from public.profiles where id=any(staff))<>cardinality(staff)then raise exception 'Staff member not found'using errcode='23514';end if;
 if exists(select 1 from unnest(staff)x where workforce.employment_type(x,due)='OWNER')then raise exception 'Owners are not paid through payroll'using errcode='23514';end if;
 if p_kind='EXTERNAL_PAY'then
  if jsonb_typeof(req->'taxesAlreadyDeposited')is distinct from'boolean'then raise exception 'Say whether the taxes on this pay were already sent in'using errcode='23514';end if;
  if due>(now()at time zone'America/Denver')::date then raise exception 'Pay made outside payroll must already have been paid'using errcode='23514';end if;
  if exists(select 1 from jsonb_array_elements(req->'records')x where not coalesce(workforce.valid_paystub(x->'stub'),false)or not workforce.stub_adds_up(x->'stub')or x->'stub'->>'runId'<>p_id::text
   or x->'stub'->>'payday'<>to_char(due,'YYYY-MM-DD')or x->'stub'->>'periodStart'<>to_char(starts,'YYYY-MM-DD')or x->'stub'->>'periodEnd'<>to_char(ends,'YYYY-MM-DD'))
   or jsonb_array_length(req->'records')<>cardinality(staff)then raise exception 'A paystub is not in the agreed form, or is not for this run'using errcode='23514';end if;
 end if;
 if p_kind in('US_CONTRACTOR','NON_US_CONTRACTOR')then
  if coalesce(jsonb_typeof(req->'contractors'),'array')<>'array'or coalesce(jsonb_typeof(req->'internationalTransfers'),'array')<>'array'or(p_kind='US_CONTRACTOR'and req?'internationalTransfers')
   or jsonb_array_length(coalesce(req->'contractors','[]')||coalesce(req->'internationalTransfers','[]'))not between 1 and 200 then raise exception 'Choose who to pay'using errcode='23514';end if;
  if exists(select 1 from jsonb_array_elements(coalesce(req->'contractors','[]'))x where jsonb_typeof(x)<>'object'or coalesce(x->>'paymentId','')!~'^[A-Za-z0-9._:-]{1,64}$'or coalesce(x->>'contractorId','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or length(coalesce(x->>'displayName',''))not between 1 and 200 or length(x->>'memo')>300 or(x->>'displayName')||coalesce(x->>'memo','')~'[0-9]{3}[- ]?[0-9]{2}[- ]?[0-9]{4}'
    or x->>'paidOn'is distinct from to_char(due,'YYYY-MM-DD')or not workforce.is_cents(x->'grossCents',1)or not workforce.is_cents(x->'reportableCents')or not workforce.is_cents(x->'backupWithholdingCents')
    or not workforce.is_cents(x->'netCents')or coalesce(x->>'method','')not in('ACH','CHECK','CARD_OR_PAYMENT_APP','INTERNATIONAL_TRANSFER'))
   or(select count(*)<>count(distinct x->>'paymentId')from jsonb_array_elements(coalesce(req->'contractors','[]')||coalesce(req->'internationalTransfers','[]'))x)then raise exception 'Check the contractor payments'using errcode='23514';end if;
  if exists(select 1 from jsonb_array_elements(coalesce(req->'contractors','[]'))x where(x->>'netCents')::bigint<>(x->>'grossCents')::bigint-(x->>'backupWithholdingCents')::bigint or(x->>'reportableCents')::bigint>(x->>'grossCents')::bigint
   or(p_kind='NON_US_CONTRACTOR'and(x->>'backupWithholdingCents')::bigint<>0))then raise exception 'A contractor payment does not add up'using errcode='23514';end if;
  -- The fingerprint never leaves the server side, so it is neither asked for nor kept here.
  if req->'contractors'is not null then select jsonb_set(req,'{contractors}',coalesce(jsonb_agg(case when jsonb_typeof(x->'account')='object'then x||jsonb_build_object('account',(x->'account')-'fingerprint')else x end order by n),'[]'))into req from jsonb_array_elements(req->'contractors')with ordinality z(x,n);end if;
  -- An account must be one stored for that contractor. Whether it is confirmed and past its wait is checked when it is paid.
  if exists(select 1 from jsonb_array_elements(coalesce(req->'contractors','[]'))x where case when x->>'method'='ACH'then not exists(select 1 from workforce.bank_accounts b where b.id::text=x->'account'->>'accountId'
    and b.staff_id::text=x->>'contractorId'and b.last_four=x->'account'->>'last4'and b.erased_at is null)else coalesce(x->'account','null')<>'null'::jsonb end)then
   raise exception 'Choose the contractor''s stored bank account'using errcode='23514';end if;
  if exists(select 1 from jsonb_array_elements(coalesce(req->'internationalTransfers','[]'))x where jsonb_typeof(x)<>'object'or coalesce(x->>'paymentId','')!~'^[A-Za-z0-9._:-]{1,64}$'or coalesce(x->>'contractorId','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   or length(coalesce(x->>'payeeName',''))not between 1 and 200 or not workforce.is_cents(x->'amountMinorUnits',1)or coalesce(x->>'currency','')!~'^[A-Z]{3}$'or not workforce.is_day(x->>'sendOn')
   or coalesce(x->>'feePayer','')not in('CLINIC','CONTRACTOR','SHARED')or(x->>'payeeName')||coalesce(x->>'memo','')~'[0-9]{3}[- ]?[0-9]{2}[- ]?[0-9]{4}')then raise exception 'Check the international payments'using errcode='23514';end if;
  bad:=workforce.contractor_problem(p_kind,req);
  if bad is not null then raise exception '%',bad using errcode='23514';end if;
 end if;
 -- Rows in the same shape a regular run has, so every reader shows people the same way.
 select coalesce(jsonb_agg(jsonb_build_object('staff_id',s.id,'name',coalesce(s.full_name,'Staff'),'week_from',starts,'week_until',ends,'employment_type',workforce.employment_type(s.id,due),'basis',(workforce.pay_rate_on(s.id,due)).basis,
   'rate_cents',(workforce.pay_rate_on(s.id,due)).amount_cents,'regular_hours',0,'overtime_hours',0,'sick_hours',0,'pto_hours',0,'holiday_hours',0,'bonus_cents',0,'adjustment_cents',0,
   'reimbursement_cents',coalesce((select sum((x->>'amount_cents')::bigint)from jsonb_array_elements(pays)x where x->>'staff_id'=s.id::text),0))order by s.full_name,s.id),'[]')into paid from public.profiles s where s.id=any(staff);
 content:=jsonb_build_object('kind',p_kind,'payday',due,'period',jsonb_build_object('starts_on',starts,'ends_on',ends),'lines','[]'::jsonb,'rows',paid,'adjustments','[]'::jsonb,'bonuses','[]'::jsonb,'reimbursements',pays,
  'estimated_gross_cents',null,'request',req,'checks','[]'::jsonb);
 if p_kind='FIX_MISTAKE'then
  begin fixes:=(p_data->>'corrects_run_id')::uuid;exception when invalid_text_representation then fixes:=null;end;
  if fixes is null or not workforce.is_approved(fixes)or not exists(select 1 from workforce.paystub_batches where run_id=fixes)then raise exception 'Choose an approved payroll with paystubs to fix'using errcode='23514';end if;
  bad:=workforce.unpaid_problem(p_id,fixes,content);
  if bad is null and jsonb_array_length(req->'records')>0 then bad:=workforce.correction_problem(p_id,content);end if;
  if bad is not null then raise exception '%',bad using errcode='23514';end if;
  if jsonb_array_length(req->'records')>0 and not exists(select 1 from jsonb_array_elements(req->'records')x join workforce.paystubs o on o.id=(x->>'originalStubId')::uuid where o.run_id=fixes)then raise exception 'This correction does not touch the payroll it fixes'using errcode='23514';end if;
 end if;
 if p_kind='OFF_CYCLE'and p_data->>'corrects_run_id'is not null then
  begin fixes:=(p_data->>'corrects_run_id')::uuid;select array_agg(distinct x::uuid)into links from jsonb_array_elements_text(p_data->'corrects_stub_ids')x;exception when others then fixes:=null;end;
  if fixes is null or not workforce.is_approved(fixes)or coalesce(cardinality(links),0)=0 or(select count(*)from workforce.paystubs o where o.id=any(links)and o.run_id=fixes and o.staff_id=any(staff)and o.correction_role is distinct from'REVERSAL')<>cardinality(links)
   or exists(select 1 from unnest(staff)x where not exists(select 1 from workforce.paystubs o where o.id=any(links)and o.staff_id=x))then raise exception 'Choose the paycheck that was short for each person'using errcode='23514';end if;
  content:=content||jsonb_build_object('corrects_stub_ids',to_jsonb(links));
 end if;
 insert into workforce.payroll_runs(id,period_id,kind,corrects_run_id,version,content,content_hash,reason,created_by)
  values(p_id,null,p_kind,fixes,1,content,workforce.content_hash(content),coalesce(btrim(p_data->>'reason'),''),a);
 insert into workforce.mutation_receipts values('inhouse','special_freeze',p_id,a,md5(p_kind||p_data::text));
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:special_freeze',p_id,jsonb_build_object('kind',p_kind,'payday',due,'people',cardinality(staff),'corrects_run_id',fixes,'method',req->'paymentSpeed'->'method','reverses_unpaid',req->'reversesUnpaid'));
 return jsonb_build_object('id',p_id,'action','special_freeze','methods',workforce.pay_methods(p_id));end$$;
create function public.payroll_special_freeze(p_id uuid,p_kind text,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_kind in('FIX_MISTAKE','EXTERNAL_PAY')then raise exception 'Finished paystubs are saved by the payroll server from its own plan'using errcode='42501',hint='SERVER_ONLY';end if;
 return workforce.special_freeze(p_id,a,p_kind,p_data);end$$;
-- Service role only: a correction, or pay made outside payroll, as the server planned it. p_data as above, with the finished paystubs in request.records.
create function public.payroll_plan_freeze(p_id uuid,p_actor uuid,p_kind text,p_data jsonb,p_aal text default null)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$begin
 perform workforce.require_service_actor(p_actor);perform workforce.require_two_step(p_aal);
 if p_kind is null or p_kind not in('FIX_MISTAKE','EXTERNAL_PAY')then raise exception 'Invalid request'using errcode='23514';end if;
 return workforce.special_freeze(p_id,p_actor,p_kind,p_data);end$$;

-- Runs that are not regular ones, for one payday year, newest first. Pay managers only.
create function public.payroll_special_read(p_year integer)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_pay_reader();
 if p_year is null then raise exception 'Choose a year'using errcode='23514';end if;
 return(select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'kind',q.kind,'corrects_run_id',q.corrects_run_id,'corrects_stub_ids',coalesce(q.content->'corrects_stub_ids','[]'),'reverses_unpaid',q.content->'request'->'reversesUnpaid','payday',q.content->'payday','period',q.content->'period','reason',q.reason,'content_hash',q.content_hash,
   'people',cardinality(workforce.run_staff(q.content)),'created_at',q.created_at,'frozen_by',s.full_name,'approved',workforce.is_approved(q.id),'superseded',workforce.superseded(q.id),'sent_back',workforce.sent_back_row(q.id,'RUN'),
   'written',exists(select 1 from workforce.paystub_batches b where b.run_id=q.id),'payment_started',workforce.payment_started(q.id),'corrected',workforce.has_correction(q.id))order by q.content->>'payday'desc,q.created_at desc,q.id),'[]')
  from workforce.payroll_runs q left join public.profiles s on s.id=q.created_by where q.kind<>'REGULAR'and left(q.content->>'payday',4)=p_year::text);end$$;

-- A provider file is only ever made from a regular run.
create function workforce.check_export_kind()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if(select q.kind from workforce.payroll_runs q where q.id=new.run_id)<>'REGULAR'then raise exception 'Only a regular payroll can be exported to a payroll provider'using errcode='PT409';end if;
 return new;end$$;
create trigger payroll_exports_regular before insert on workforce.payroll_exports for each row execute function workforce.check_export_kind();

-- After a recorded reversal, or once it was sent back, the same payroll can be frozen again as the next version, even when nothing in it changed.
do $$declare body text;was text:='if run.content_hash=workforce.content_hash(built,run.content_hash)then';begin
 body:=pg_get_functiondef('public.payroll_command(text,uuid,jsonb)'::regprocedure);
 if position(was in body)=0 then raise exception 'payroll_command is not the version this migration expects';end if;
 execute replace(body,was,'if run.content_hash=workforce.content_hash(built,run.content_hash)and not workforce.superseded(run.id)and workforce.sent_back_problem(run.id,''RUN'')is null then');end$$;

-- Employment type decides overtime and salary, so it is part of a person's own pay terms. The older command lets a time manager
-- change anyone's, including their own. Marking oneself an owner stays allowed: owners are not paid through payroll.
create function workforce.check_own_employment_type()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if new.updated_by=new.staff_id and new.kind<>'OWNER'then raise exception 'You cannot set your own employment type. Ask another manager'using errcode='42501';end if;
 return new;end$$;
create trigger employment_types_not_own before insert or update on workforce.employment_types for each row execute function workforce.check_own_employment_type();
-- Older commands read dates with a plain cast, which accepts the word infinity. These two decide what and when people are paid.
alter table workforce.paydays add constraint paydays_real_date check(isfinite(payday))not valid;
alter table workforce.pay_rates add constraint pay_rates_real_date check(isfinite(effective_on))not valid;

revoke all on function workforce.staff_taken_back(uuid,uuid),workforce.payments_canceled(uuid,uuid),workforce.pay_taken_back(workforce.paystubs),workforce.payments_taken_back(workforce.payroll_runs),workforce.unpaid_problem(uuid,uuid,jsonb),workforce.correction_problem(uuid,jsonb),workforce.special_problem(uuid),workforce.special_freeze(uuid,uuid,text,jsonb),workforce.check_export_kind(),workforce.check_own_employment_type()from public,anon,authenticated,service_role;
revoke all on function public.payroll_special_freeze(uuid,text,jsonb),public.payroll_plan_freeze(uuid,uuid,text,jsonb,text),public.payroll_special_read(integer)from public,anon,authenticated,service_role;
grant execute on function public.payroll_special_freeze(uuid,text,jsonb),public.payroll_special_read(integer)to authenticated;
grant execute on function public.payroll_plan_freeze(uuid,uuid,text,jsonb,text)to service_role;
commit;
