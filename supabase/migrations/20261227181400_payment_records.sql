-- In-house payroll, part 10: what was made to pay people, and when payment for a run has started.
-- The edge function builds each bank file, check list or set of agency instructions and records it here before handing it over.
-- Making a file moves no money. Payment counts as started once a person marks a file as sent, or records a tax deposit's confirmation:
-- from then the run can no longer simply be reversed, only corrected by a linked run. A file that was never sent can be voided.
-- No bank number is stored. An item names the stored account it pays; the numbers stay in the sensitive store.
-- Runs after 20261227181300 (special runs).
begin;
create table workforce.payroll_files(
 id uuid primary key,kind text not null check(kind in('BANK_FILE','AGENCY_INSTRUCTIONS','CHECKS','W2_EFW2','CO_W2','CO_UI_WAGES','CO_FAMLI_WAGES')),
 run_id uuid references workforce.payroll_runs(id),batch_hash text check(batch_hash~'^[0-9a-f]{64}$'),period text check(period~'^20[0-9]{2}(-Q[1-4])?$'),
 file_name text not null check(file_name~'^[A-Za-z0-9][A-Za-z0-9._ -]{0,149}$'),sha256 text not null check(sha256~'^[0-9a-f]{64}$'),
 -- A practice version of a year-end file, never sent. A resend holds only payments that came back. Neither replaces the first file.
 draft boolean not null default false,resend boolean not null default false,
 replaces_id uuid unique references workforce.payroll_files(id),replace_reason text check(length(btrim(replace_reason))between 1 and 300),
 created_by uuid not null,created_at timestamptz not null default now(),
 check(case when kind in('BANK_FILE','AGENCY_INSTRUCTIONS','CHECKS')then num_nonnulls(run_id,batch_hash)=2 and period is null else period is not null and num_nonnulls(run_id,batch_hash)=0 end),
 check((replaces_id is null)=(replace_reason is null)),check(not draft or(run_id is null and replaces_id is null)),check(not resend or(run_id is not null and replaces_id is null)));
create index payroll_files_run on workforce.payroll_files(run_id)where run_id is not null;
create table workforce.payment_items(
 id uuid primary key default gen_random_uuid(),file_id uuid not null references workforce.payroll_files(id),run_id uuid not null references workforce.payroll_runs(id),
 idempotency_key text not null check(idempotency_key~'^[A-Za-z0-9-]{8,80}$'),purpose text not null check(purpose in('NET_PAY','CORRECTION','REISSUE','CONTRACTOR','TAX')),payee_kind text not null check(payee_kind in('STAFF','CONTRACTOR','AGENCY')),
 payee_id text not null check(payee_id~'^[A-Za-z0-9._:-]{1,64}$'),method text not null check(method in('ACH','AGENCY_SITE','CHECK')),account_id uuid references workforce.bank_accounts(id),
 amount_cents bigint not null check(amount_cents>0),effective_date date not null,
 -- REISSUE: the returned payment this one sends again.
 reissues_id uuid references workforce.payment_items(id),
 unique(file_id,idempotency_key),check((payee_kind<>'AGENCY'and method='ACH')=(account_id is not null)),check((purpose='REISSUE')=(reissues_id is not null)));
create index payment_items_reissues on workforce.payment_items(reissues_id)where reissues_id is not null;
create index payment_items_payee on workforce.payment_items(payee_id,effective_date desc);
create index payment_items_run on workforce.payment_items(run_id);
-- A payment that did not reach the person: returned by the bank, or a check that was voided. It can then be paid again.
create table workforce.payment_returns(
 item_id uuid primary key references workforce.payment_items(id),reason text not null check(length(btrim(reason))between 1 and 300),recorded_by uuid not null,recorded_at timestamptz not null default now());
-- A check on a list that was not marked as sent, void because the pay was taken back. The others on the list are not touched. check_number: the number
-- that is void with it. It stays on record and is never used again.
create table workforce.payment_item_voids(
 item_id uuid primary key references workforce.payment_items(id),run_id uuid not null references workforce.payroll_runs(id),check_number text,voided_by uuid not null,voided_at timestamptz not null default clock_timestamp());
-- Who sent a file, and the day it was uploaded or handed over.
create table workforce.payroll_file_sends(
 file_id uuid primary key references workforce.payroll_files(id),sent_on date not null,sent_by uuid not null,sent_at timestamptz not null default clock_timestamp());
create table workforce.payroll_file_voids(
 file_id uuid primary key references workforce.payroll_files(id),reason text not null check(length(btrim(reason))between 1 and 300),voided_by uuid not null,voided_at timestamptz not null default now());
-- Every time a file was given to someone to download, and to whom. It may be on its way to the bank before anyone marks it sent.
create table workforce.payroll_file_handouts(
 id bigint generated always as identity primary key,file_id uuid not null references workforce.payroll_files(id),handed_to uuid not null,handed_at timestamptz not null default clock_timestamp());
create index payroll_file_handouts_file on workforce.payroll_file_handouts(file_id,handed_at desc);
-- A contractor payment made by card, payment app or transfer abroad: a person says it was paid, and when. The newest row for a payment counts;
-- one without a date says it was not paid after all.
create table workforce.outside_payments(
 id uuid primary key,run_id uuid not null references workforce.payroll_runs(id),payment_id text not null check(payment_id~'^[A-Za-z0-9._:-]{1,64}$'),paid_on date,
 reference text not null default''check(length(reference)<=100 and reference!~'[0-9]{9}'),recorded_by uuid not null,recorded_at timestamptz not null default clock_timestamp(),seq bigint generated always as identity,
 undo_reason text check(length(btrim(undo_reason))between 1 and 300 and undo_reason!~'[0-9]{9}'),check((paid_on is null)=(undo_reason is not null)));
create index outside_payments_run on workforce.outside_payments(run_id,payment_id,seq desc);
-- A file that holds Social Security numbers is made only after a second person approves making exactly that file: its kind, its period,
-- practice or real, for the person who asked. A request waits 7 days. An approval lasts 24 hours and covers one file.
create table workforce.export_requests(
 id uuid primary key,kind text not null check(kind in('W2_EFW2','CO_W2','CO_UI_WAGES','CO_FAMLI_WAGES')),period text not null,draft boolean not null,reason text not null check(length(btrim(reason))between 1 and 300),
 requested_by uuid not null,requested_at timestamptz not null default now(),seq bigint generated always as identity,
 check(period~case when kind in('W2_EFW2','CO_W2')then'^20[0-9]{2}$'else'^20[0-9]{2}-Q[1-4]$'end),check(not draft or kind in('W2_EFW2','CO_W2')));
create index export_requests_asked on workforce.export_requests(requested_by,kind,period,seq desc);
create table workforce.export_decisions(
 request_id uuid primary key references workforce.export_requests(id),decision text not null check(decision in('APPROVED','REJECTED')),decided_by uuid not null,decided_at timestamptz not null default now(),note text not null default''check(length(note)<=300));
create table workforce.export_uses(request_id uuid primary key references workforce.export_requests(id),file_id uuid not null unique references workforce.payroll_files(id),used_at timestamptz not null default now());
do $$declare n text;begin foreach n in array array['export_requests','export_decisions','export_uses','payroll_files','payment_items','payment_returns','payment_item_voids','payroll_file_sends','payroll_file_voids','payroll_file_handouts','outside_payments']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.keep_appended()',n||'_permanent',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;

create function workforce.file_sent(p_file uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.payroll_file_sends s where s.file_id=p_file)$$;
create function workforce.item_void(p_item uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.payment_item_voids v where v.item_id=p_item)$$;
-- Not replaced and not voided.
create function workforce.file_live(p_file uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select not exists(select 1 from workforce.payroll_files n where n.replaces_id=p_file)and not exists(select 1 from workforce.payroll_file_voids v where v.file_id=p_file)$$;
create function workforce.file_status(p_file uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select case when exists(select 1 from workforce.payroll_files n where n.replaces_id=p_file)then'REPLACED'when exists(select 1 from workforce.payroll_file_voids v where v.file_id=p_file)then'VOIDED'when workforce.file_sent(p_file)then'SENT'else'MADE'end$$;
-- The file that stands in this one's place now, or null: the same kind, for the same run or period, not replaced and not voided.
create function workforce.current_file(p_file uuid)returns workforce.payroll_files language sql stable security definer set search_path=pg_catalog as $$
 select n from workforce.payroll_files f join workforce.payroll_files n on n.kind=f.kind and n.run_id is not distinct from f.run_id and n.period is not distinct from f.period and n.resend=f.resend and n.draft=f.draft
 where f.id=p_file and workforce.file_live(n.id)order by n.created_at desc,n.id limit 1$$;
-- Why this file may still be on its way to the bank, or null. The clinic sets how long that is (payment setup, handout_hold_minutes). Until it
-- does, any file that was handed out needs the person to say it was not sent.
create function workforce.handed_out(p_file uuid)returns text language plpgsql stable security definer set search_path=pg_catalog as $$
declare h record;wait integer:=(workforce.payment_setup_now()).handout_hold_minutes;begin
 select x.handed_at,coalesce(p.full_name,'someone')as who into h from workforce.payroll_file_handouts x left join public.profiles p on p.id=x.handed_to where x.file_id=p_file order by x.handed_at desc limit 1;
 if h.handed_at is null or h.handed_at<now()-make_interval(mins=>wait)then return null;end if;
 return'This file was given to '||h.who||' on '||to_char(h.handed_at at time zone'America/Denver','FMMonth FMDD "at" FMHH12:MI AM')||'. Check that it was not sent to the bank, then confirm';end$$;
-- The day a payment counts as made, or null: its file was marked sent. For checks that is their check list, marked once
-- they were written and handed over. A check number alone says only that a number was chosen. A void check is never paid.
create function workforce.item_paid_on(p_item uuid)returns date language plpgsql stable security definer set search_path=pg_catalog as $$
declare i workforce.payment_items;f workforce.payroll_files;day date;begin
 select * into i from workforce.payment_items where id=p_item;select * into f from workforce.payroll_files where id=i.file_id;
 if i.id is null or not workforce.file_live(f.id)or exists(select 1 from workforce.payment_returns r where r.item_id=i.id)or workforce.item_void(i.id)then return null;end if;
 select s.sent_on into day from workforce.payroll_file_sends s where s.file_id=f.id;
 return day;end$$;
-- Payment has started when someone marked one of the run's payment files as sent, recorded a payment made another way as paid, when a tax payment that covers the run was in a sent
-- file of another run, or when a tax deposit that covers it was recorded and not reversed.
create function workforce.payment_started(p_run uuid)returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$begin
 return exists(select 1 from workforce.payroll_files f where f.run_id=p_run and workforce.file_sent(f.id))
  or exists(select 1 from(select distinct on(o.payment_id)o.paid_on from workforce.outside_payments o where o.run_id=p_run order by o.payment_id,o.seq desc)x where x.paid_on is not null)
  or exists(select 1 from workforce.deposit_runs d where d.run_id=p_run and not exists(select 1 from workforce.tax_deposits r where r.reverses_id=d.deposit_id))
  or exists(select 1 from workforce.deposit_plans d join workforce.payroll_files f on f.run_id=d.run_id and f.created_at>=d.saved_at and workforce.file_sent(f.id)
   join workforce.payment_items i on i.file_id=f.id and i.purpose='TAX'and i.payee_id=d.agency where d.cancelled_at is null and p_run in(select x.run_id from workforce.deposit_plan_runs x where x.plan_id=d.id union all select c.run_id from workforce.deposit_plan_credits c where c.plan_id=d.id));end$$;
create function workforce.in_tax_plan(p_run uuid)returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$begin
 return exists(select 1 from workforce.deposit_plans d where d.cancelled_at is null and(d.run_id=p_run or exists(select 1 from workforce.deposit_plan_runs x where x.plan_id=d.id and x.run_id=p_run)
  or exists(select 1 from workforce.deposit_plan_credits c where c.plan_id=d.id and c.run_id=p_run)));end$$;
-- What a run has already set aside for one payee: items in files that were not replaced or voided, less returned ones.
create function workforce.paid_from_run(p_run uuid,p_payee text)returns bigint language sql stable security definer set search_path=pg_catalog as $$
 select coalesce(sum(i.amount_cents),0)::bigint from workforce.payment_items i where i.run_id=p_run and i.payee_id=p_payee and i.purpose<>'TAX'
  and workforce.file_live(i.file_id)and not exists(select 1 from workforce.payment_returns r where r.item_id=i.id)and not workforce.item_void(i.id)$$;
-- Approving a correction that takes back unpaid pay (request.reversesUnpaid) makes those checks void on a list that is not marked as sent, in the same
-- transaction and under the same lock as the approval. The rest of the list stays as it was approved. A list with nothing else on it is closed.
create function workforce.void_checks()returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare q workforce.payroll_runs;hit uuid[];begin
 select * into q from workforce.payroll_runs where id=new.run_id;
 if q.kind<>'FIX_MISTAKE'or not coalesce(q.content->'request','{}')?'reversesUnpaid'then return new;end if;
 with open as(select i.* from workforce.payment_items i join workforce.payroll_files f on f.id=i.file_id where i.run_id=q.corrects_run_id and f.kind='CHECKS'and i.purpose<>'TAX'
   and workforce.file_live(f.id)and not workforce.file_sent(f.id)and not workforce.item_void(i.id)),
  -- Two payments of one amount to one contractor look the same on a list. Only as many are void as are more than what is still owed.
  owed as(select c->>'contractorId'as payee,(c->>'netCents')::bigint as cents,count(*)filter(where c->>'paymentId'<>all(workforce.payments_canceled(q.corrects_run_id)))as left_over,bool_or(coalesce(q.content->'request'->'reversesUnpaid'->'paymentIds','[]')?(c->>'paymentId'))as named
   from workforce.payroll_runs o cross join lateral jsonb_array_elements(coalesce(o.content->'request'->'contractors','[]'))c where o.id=q.corrects_run_id and c->>'method'in('ACH','CHECK')group by 1,2),
  ranked as(select n.id,w.left_over-(select count(*)from workforce.payment_items p where p.run_id=q.corrects_run_id and p.payee_id=n.payee_id and p.amount_cents=n.amount_cents and workforce.item_paid_on(p.id)is not null)as room,
    row_number()over(partition by n.payee_id,n.amount_cents order by n.id)as k from open n join owed w on w.payee=n.payee_id and w.cents=n.amount_cents and w.named where n.payee_kind='CONTRACTOR')
 select array_agg(x.id)into hit from(select n.id from open n where n.payee_kind='STAFF'and coalesce(q.content->'request'->'reversesUnpaid'->'staffIds','[]')?n.payee_id union all select r.id from ranked r where r.k>r.room)x;
 if hit is null then return new;end if;
 insert into workforce.payment_item_voids(item_id,run_id,check_number,voided_by)
  select i.id,q.id,case when workforce.payee_taken_back(i.run_id,i.payee_id::uuid)then workforce.check_number(i.run_id,i.payee_id::uuid)end,new.approved_by from workforce.payment_items i where i.id=any(hit);
 insert into workforce.payroll_file_voids(file_id,reason,voided_by)
  select distinct i.file_id,'Every check on this list was taken back',new.approved_by from workforce.payment_items i where i.id=any(hit)
   and not exists(select 1 from workforce.payment_items z where z.file_id=i.file_id and not workforce.item_void(z.id));
 insert into workforce.audit(actor,action,subject,details)values(new.approved_by,'inhouse:checks_void',q.id,jsonb_build_object('run_id',q.corrects_run_id,'items',to_jsonb(hit),
  'closed',(select coalesce(jsonb_agg(distinct i.file_id),'[]')from workforce.payment_items i where i.id=any(hit)and not workforce.file_live(i.file_id))));
 return new;end$$;
create trigger payroll_approvals_void_checks after insert on workforce.payroll_approvals for each row execute function workforce.void_checks();

-- Service role only. Records one file, in the same moment it is handed over.
-- A second file of the same kind for the same run (or filing period) needs p_replace_reason, and then replaces the first.
-- p_items: the payments module's PaymentItem[] that are in this file. Required for BANK_FILE and CHECKS. Names and memos are not kept.
-- The stored purpose is worked out here: CORRECTION in a correction run, REISSUE for a payment that came back and is being sent again.
-- A bank file or check list that was sent is never made again whole: only what came back is. Agency instructions may be, with a reason.
-- A voided file does not count, so the next one needs no reason.
-- Each call that gives a file out is kept, with who got it. A payment file handed out lately is replaced only with p_confirm_replace: they checked it was not sent.
-- A practice file (p_draft, or a name starting DRAFT-DO-NOT-SEND-) never counts as the first file, so the real one needs no reason.
create function public.payroll_file_record(p_id uuid,p_actor uuid,p_kind text,p_run uuid,p_period text,p_batch_hash text,p_file_name text,p_sha256 text,p_replace_reason text default null,p_items jsonb default null,p_aal text default null,p_draft boolean default null,p_confirm_replace boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare prior workforce.payroll_files;last workforce.payroll_files;run workforce.payroll_runs;items jsonb:=coalesce(p_items,'[]');today date:=(now()at time zone'America/Denver')::date;r record;owed bigint;pays boolean;resend boolean;draft boolean;bad text;allowed uuid;begin
 perform workforce.inhouse_lock();
 perform workforce.require_service_actor(p_actor);perform workforce.require_two_step(p_aal);
 if num_nulls(p_id,p_actor,p_kind,p_file_name,p_sha256)>0 or p_sha256!~'^[0-9a-f]{64}$'or jsonb_typeof(items)<>'array'or jsonb_array_length(items)>2000 or length(p_replace_reason)>300
  or p_replace_reason~'[0-9]{4}|[0-9]{3}[- ][0-9]{2}[- ][0-9]{4}'then raise exception 'Invalid request'using errcode='23514';end if;
 pays:=p_kind in('BANK_FILE','CHECKS','AGENCY_INSTRUCTIONS');draft:=coalesce(p_draft,p_file_name like'DRAFT-DO-NOT-SEND-%');
 if draft and pays then raise exception 'A payment file cannot be a practice version'using errcode='23514';end if;
 select * into prior from workforce.payroll_files where id=p_id;
 if found then
  if prior.created_by<>p_actor or prior.sha256<>p_sha256 or prior.kind<>p_kind then raise exception 'Request was already used; start a new request'using errcode='PT409';end if;
  if not workforce.file_live(p_id)then raise exception 'This file was canceled or replaced. Make a new one'using errcode='PT409';end if;
  insert into workforce.payroll_file_handouts(file_id,handed_to)values(p_id,p_actor);
  return jsonb_build_object('id',p_id,'sha256',p_sha256);end if;
 select f.* into last from workforce.payroll_files f where f.kind=p_kind and f.run_id is not distinct from p_run and f.period is not distinct from p_period
  and not f.draft and not f.resend and workforce.file_live(f.id);
 resend:=pays and exists(select 1 from workforce.open_resends(p_run));
 if resend or draft then last:=null;
 elsif last.id is not null and exists(select 1 from workforce.payment_items i join workforce.payment_returns x on x.item_id=i.id where i.file_id=last.id)then
  raise exception 'A payment in this file came back. Send only that payment again'using errcode='PT409';
 elsif p_kind in('BANK_FILE','CHECKS')and workforce.file_sent(last.id)then raise exception 'This file was already sent. If a payment comes back, send only that payment again'using errcode='PT409';end if;
 if last.id is not null and coalesce(btrim(p_replace_reason),'')=''then raise exception 'This file was already made. Say why it is being made again'using errcode='PT409';end if;
 if pays and last.id is not null and not coalesce(p_confirm_replace,false)and workforce.handed_out(last.id)is not null then raise exception '%',workforce.handed_out(last.id)using errcode='PT409',hint='FILE_HANDED_OUT';end if;
 if pays then
  select * into run from workforce.payroll_runs where id=p_run;
  if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
  if not workforce.is_approved(p_run)then raise exception 'Approve this payroll before paying it'using errcode='PT409';end if;
  if not exists(select 1 from workforce.paystub_batches where run_id=p_run)then raise exception 'Make the paystubs for this payroll before paying it'using errcode='PT409';end if;
  if run.kind='EXTERNAL_PAY'and exists(select 1 from jsonb_array_elements(items)i where i->>'purpose'<>'TAX')then raise exception 'This pay was already made outside payroll'using errcode='PT409';end if;
  if p_kind<>'AGENCY_INSTRUCTIONS'and jsonb_array_length(items)=0 then raise exception 'List the payments in this file'using errcode='23514';end if;
 elsif jsonb_array_length(items)>0 then raise exception 'Invalid request'using errcode='23514';
 else
  allowed:=workforce.export_ready(p_actor,p_kind,p_period,draft);
  if allowed is null then raise exception 'Ask a second person to approve making this file first. An approval lasts one day and covers one file'using errcode='PT409',hint='EXPORT_NOT_APPROVED';end if;end if;
 if exists(select 1 from jsonb_array_elements(items)i where jsonb_typeof(i)<>'object'or i->>'runId'is distinct from p_run::text or not workforce.is_cents(i->'amountCents',1)or not workforce.is_day(i->>'effectiveDate')
   or i->>'method'is distinct from(case p_kind when'BANK_FILE'then'ACH'when'CHECKS'then'CHECK'else'AGENCY_SITE'end)
   or coalesce((i->>'purpose',i->>'payeeKind')not in(('NET_PAY','STAFF'),('CORRECTION','STAFF'),('REISSUE','STAFF'),('REISSUE','CONTRACTOR'),('CONTRACTOR','CONTRACTOR'),('TAX','AGENCY')),true)
   or(i->>'payeeKind'<>'AGENCY'and coalesce(i->>'payeeId','')!~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))then raise exception 'A payment is not in the agreed form'using errcode='23514';end if;
  -- The payments in the file are the ones a pay manager approved, by hash.
 if pays and(select a.batch_hash from workforce.payment_approval(p_run)a)is distinct from p_batch_hash then raise exception 'These are not the payments that were approved. Refresh, check them and approve again'using errcode='PT409';end if;
 -- Checked again here: an account can finish its wait after the payments were approved.
 if p_kind='BANK_FILE'then bad:=workforce.destinations_problem(p_run,(select a.approved_by from workforce.payment_approval(p_run)a));
  if bad is not null then raise exception '%',bad using errcode='PT409';end if;end if;
 -- A tax payment is one that was planned for this payroll, for exactly what the plan covers.
 if exists(select 1 from jsonb_array_elements(items)i where i->>'payeeKind'='AGENCY'and not exists(select 1 from workforce.deposit_plans d where d.run_id=p_run and d.agency=i->>'payeeId'and d.cancelled_at is null
   and d.method=i->>'method'and workforce.plan_cents(d.id)=(i->>'amountCents')::bigint))then raise exception 'A tax payment in this file does not match its plan'using errcode='PT409';end if;
 if exists(select 1 from jsonb_array_elements(items)i where i->>'payeeKind'='AGENCY'and i->>'method'='ACH'and not exists(select 1 from workforce.agency_setup_now()g where g.agency=i->>'payeeId'and g.ach is not null))then
  raise exception 'This agency''s bank details are not approved. Nothing was recorded'using errcode='PT409';end if;
 -- When a payment came back, only what came back is sent, once, for the same amount.
 if resend and(exists(select 1 from jsonb_array_elements(items)i where not exists(select 1 from workforce.open_resends(p_run)o where o.payee_id=i->>'payeeId'and o.amount_cents=(i->>'amountCents')::bigint))
   or(select count(*)<>count(distinct i->>'payeeId')from jsonb_array_elements(items)i))then raise exception 'This file must hold only the payments being sent again'using errcode='PT409';end if;
 -- Each bank payment goes to an account that person can be paid into today, and it is the account that was approved.
 for r in select i->>'accountId'as account,i->>'accountFingerprint'as print,b.id,b.fingerprint from jsonb_array_elements(items)i left join lateral(select q.id,q.fingerprint from workforce.pay_accounts_on((i->>'payeeId')::uuid,today)g join workforce.bank_accounts q on q.id=g.account_id where q.id::text=i->>'accountId')b on true
  where i->>'payeeKind'<>'AGENCY'and i->>'method'='ACH'loop
  if r.id is null or r.account is distinct from r.id::text or r.print is distinct from r.fingerprint then
   raise exception 'A bank account in this file is not confirmed, is still on hold, or changed. Nothing was recorded'using errcode='PT409';end if;end loop;
 if pays then
  insert into workforce.payroll_files(id,kind,run_id,batch_hash,file_name,sha256,resend,replaces_id,replace_reason,created_by)
   values(p_id,p_kind,p_run,p_batch_hash,p_file_name,p_sha256,resend,last.id,case when last.id is not null then btrim(p_replace_reason)end,p_actor);
  insert into workforce.payment_items(file_id,run_id,idempotency_key,purpose,payee_kind,payee_id,method,account_id,amount_cents,effective_date,reissues_id)
   select p_id,p_run,i->>'idempotencyKey',case when resend then'REISSUE'when run.kind='FIX_MISTAKE'and i->>'payeeKind'='STAFF'then'CORRECTION'when i->>'payeeKind'='STAFF'then'NET_PAY'when i->>'payeeKind'='CONTRACTOR'then'CONTRACTOR'else'TAX'end,i->>'payeeKind',i->>'payeeId',i->>'method',case when i->>'payeeKind'<>'AGENCY'and i->>'method'='ACH'then(i->>'accountId')::uuid end,(i->>'amountCents')::bigint,workforce.day(i->>'effectiveDate'),
    case when resend then(select o.item_id from workforce.open_resends(p_run)o where o.payee_id=i->>'payeeId'limit 1)end
   from jsonb_array_elements(items)i;
  -- Nobody is sent more than this run owes them, counting every file made for it.
  for r in select distinct i->>'payeeId'as payee,i->>'payeeKind'as kind from jsonb_array_elements(items)i where i->>'payeeKind'<>'AGENCY'loop
   owed:=case when r.kind='STAFF'then(select coalesce(sum(s.net_cents),0)from workforce.paystubs s where s.run_id=p_run and s.staff_id=r.payee::uuid and not workforce.pay_taken_back(s))
    else(select coalesce(sum((c->>'netCents')::bigint),0)from jsonb_array_elements(coalesce(run.content->'request'->'contractors','[]'))c where c->>'contractorId'=r.payee and c->>'paymentId'<>all(workforce.payments_canceled(p_run)))end;
   if workforce.paid_from_run(p_run,r.payee)>owed then raise exception 'These payments are more than this payroll owes someone. Nothing was recorded'using errcode='PT409';end if;end loop;
 else
  insert into workforce.payroll_files(id,kind,period,file_name,sha256,draft,replaces_id,replace_reason,created_by)
   values(p_id,p_kind,p_period,p_file_name,p_sha256,draft,last.id,case when last.id is not null then btrim(p_replace_reason)end,p_actor);
  insert into workforce.export_uses(request_id,file_id)values(allowed,p_id);
 end if;
 insert into workforce.payroll_file_handouts(file_id,handed_to)values(p_id,p_actor);
 insert into workforce.audit(actor,action,subject,details)values(p_actor,'inhouse:file_record',p_id,
  jsonb_build_object('kind',p_kind,'run_id',p_run,'period',p_period,'batch_hash',p_batch_hash,'sha256',p_sha256,'payments',jsonb_array_length(items),'draft',draft,'resend',resend,'replaces_id',last.id,'replace_reason',case when last.id is not null then btrim(p_replace_reason)end));
 return jsonb_build_object('id',p_id,'sha256',p_sha256);end$$;

-- WAITING, APPROVED, REJECTED, EXPIRED or USED.
create function workforce.export_status(p_request uuid)returns text language sql stable security definer set search_path=pg_catalog as $$
 select case when exists(select 1 from workforce.export_uses u where u.request_id=q.id)then'USED'when d.decision='REJECTED'then'REJECTED'
   when coalesce(d.decided_at+interval'24 hours',q.requested_at+interval'7 days')<=now()then'EXPIRED'when d.decision='APPROVED'then'APPROVED'else'WAITING'end
  from workforce.export_requests q left join workforce.export_decisions d on d.request_id=q.id where q.id=p_request$$;
-- The approval that lets this person make this file now, or null.
create function workforce.export_ready(p_actor uuid,p_kind text,p_period text,p_draft boolean)returns uuid language sql stable security definer set search_path=pg_catalog as $$
 select q.id from workforce.export_requests q where q.requested_by=p_actor and q.kind=p_kind and q.period=p_period and q.draft=coalesce(p_draft,false)and workforce.export_status(q.id)='APPROVED'order by q.seq desc limit 1$$;
create function public.payroll_export_request(p_id uuid,p_kind text,p_period text,p_draft boolean,p_reason text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_kind,p_period,p_draft,p_reason));begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if num_nulls(p_id,p_kind,p_period,p_draft)>0 or p_kind not in('W2_EFW2','CO_W2','CO_UI_WAGES','CO_FAMLI_WAGES')or p_period!~(case when p_kind in('W2_EFW2','CO_W2')then'^20[0-9]{2}$'else'^20[0-9]{2}-Q[1-4]$'end)
  or(p_draft and p_kind not in('W2_EFW2','CO_W2'))then raise exception 'Choose the file and the period'using errcode='23514';end if;
 if coalesce(btrim(p_reason),'')=''or length(p_reason)>300 or p_reason~'[0-9]{5}|[0-9]{3}[- ][0-9]{2}[- ][0-9]{4}'then raise exception 'Say in a few words what this file is for, without any numbers from it'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('export_request',p_id,a,h)then return jsonb_build_object('id',p_id,'status',workforce.export_status(p_id));end if;
 if exists(select 1 from workforce.export_requests q where q.requested_by=a and q.kind=p_kind and q.period=p_period and q.draft=p_draft and workforce.export_status(q.id)in('WAITING','APPROVED'))then
  raise exception 'You already asked for this file. It is waiting or approved'using errcode='PT409';end if;
 insert into workforce.export_requests(id,kind,period,draft,reason,requested_by)values(p_id,p_kind,p_period,p_draft,btrim(p_reason),a);
 perform workforce.note_saved('export_request',p_id,a,h,p_id,jsonb_build_object('kind',p_kind,'period',p_period,'draft',p_draft));
 return jsonb_build_object('id',p_id,'status','WAITING');end$$;
-- By a second person. Whoever asked can only reject, which withdraws it.
create function public.payroll_export_decide(p_id uuid,p_decision text,p_note text default'')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();q workforce.export_requests;prior workforce.export_decisions;why text;begin
 perform workforce.require_approver(a);perform workforce.require_two_step();
 if p_id is null or p_decision is null or p_decision not in('APPROVED','REJECTED')or length(p_note)>300 or p_note~'[0-9]{5}|[0-9]{3}[- ][0-9]{2}[- ][0-9]{4}'then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into q from workforce.export_requests where id=p_id;
 why:=workforce.second_person(a,array[q.requested_by]);
 if why='NO_ACCESS'then raise exception 'Assigned manager access required'using errcode='42501';end if;
 if q.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if why is not null and p_decision='APPROVED'then raise exception 'Someone other than the person who asked for this file must approve it'using errcode='42501';end if;
 select * into prior from workforce.export_decisions where request_id=p_id;
 if found and prior.decision=p_decision and prior.decided_by=a then return jsonb_build_object('id',p_id,'status',workforce.export_status(p_id));end if;
 if workforce.export_status(p_id)<>'WAITING'then raise exception 'This request was already decided or is too old. Ask again'using errcode='PT409';end if;
 insert into workforce.export_decisions(request_id,decision,decided_by,note)values(p_id,p_decision,a,coalesce(btrim(p_note),''));
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:export_decide',p_id,jsonb_build_object('decision',p_decision,'kind',q.kind,'period',q.period,'draft',q.draft));
 return jsonb_build_object('id',p_id,'status',workforce.export_status(p_id));end$$;
create function public.payroll_export_requests_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 perform workforce.require_decider(a);perform workforce.require_two_step();
 return(select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'kind',q.kind,'period',q.period,'draft',q.draft,'reason',q.reason,'requested_by',s.full_name,'requested_at',q.requested_at,'status',workforce.export_status(q.id),
   'decided_by',w.full_name,'decided_at',d.decided_at,'note',d.note,'expires_at',coalesce(d.decided_at+interval'24 hours',q.requested_at+interval'7 days'),'file_id',u.file_id,'mine',q.requested_by=a,
   'can_decide',workforce.export_status(q.id)='WAITING'and workforce.second_person(a,array[q.requested_by])is null)order by q.seq desc),'[]')
  from(select*from workforce.export_requests order by seq desc limit 100)q left join workforce.export_decisions d on d.request_id=q.id left join workforce.export_uses u on u.request_id=q.id
   left join public.profiles s on s.id=q.requested_by left join public.profiles w on w.id=d.decided_by);end$$;
-- Service role only, asked before any number is opened. Null: nobody approved this file for this person, or the approval was used or is too old.
create function public.payroll_export_approval_read(p_actor uuid,p_kind text,p_period text,p_draft boolean default false,p_aal text default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_service_actor(p_actor);perform workforce.require_two_step(p_aal);
 return(select jsonb_build_object('id',d.request_id,'approved_by',d.decided_by,'approved_at',d.decided_at,'expires_at',d.decided_at+interval'24 hours')from workforce.export_decisions d where d.request_id=workforce.export_ready(p_actor,p_kind,p_period,p_draft));end$$;

-- Files and payments for one run. Pay managers, and the administrator who steps in for a second one.
-- A file's status: MADE, SENT, REPLACED (sent or not) or VOIDED.
create function public.payroll_payments_read(p_run uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 perform workforce.require_payments_reader(p_run,a);perform workforce.require_two_step();
 return jsonb_build_object('run_id',p_run,'payment_started',workforce.payment_started(p_run),
  'files',(select coalesce(jsonb_agg((to_jsonb(f)-'created_by')||jsonb_build_object('created_by',s.full_name,'replaced',exists(select 1 from workforce.payroll_files n where n.replaces_id=f.id),
    'status',workforce.file_status(f.id),
    'payday',(select q.content->'payday'from workforce.payroll_runs q where q.id=f.run_id),'sent_on',t.sent_on,'sent_by',(select full_name from public.profiles where id=t.sent_by),'sent_at',t.sent_at,'void_reason',v.reason,'voided_by',(select full_name from public.profiles where id=v.voided_by),'voided_at',v.voided_at,
    'handouts',(select coalesce(jsonb_agg(jsonb_build_object('handed_to',(select full_name from public.profiles where id=h.handed_to),'handed_at',h.handed_at)order by h.id),'[]')from workforce.payroll_file_handouts h where h.file_id=f.id),
    'handed_out',case when workforce.file_status(f.id)='MADE'then workforce.handed_out(f.id)end,
    'items',(select coalesce(jsonb_agg((to_jsonb(i)-'file_id'-'run_id')||jsonb_build_object('account_last_four',b.last_four,'paid_on',workforce.item_paid_on(i.id),'void',z.item_id is not null,
      'check_number',case when z.item_id is not null then z.check_number when i.method='CHECK'and i.payee_kind<>'AGENCY'then workforce.check_number(p_run,i.payee_id::uuid)end,
      'returned',(select jsonb_build_object('reason',r.reason,'recorded_at',r.recorded_at)from workforce.payment_returns r where r.item_id=i.id))order by i.payee_kind,i.payee_id,i.id),'[]')
     from workforce.payment_items i left join workforce.bank_accounts b on b.id=i.account_id left join workforce.payment_item_voids z on z.item_id=i.id where i.file_id=f.id))order by f.created_at desc,f.id),'[]')
   from workforce.payroll_files f left join public.profiles s on s.id=f.created_by left join workforce.payroll_file_sends t on t.file_id=f.id left join workforce.payroll_file_voids v on v.file_id=f.id where f.run_id=p_run),
  -- Payments recorded as made outside payroll, newest first. A later record of the same payment ends an earlier one: undone, with a reason, or replaced by
  -- another date, with undone_reason null. Money sent in another currency has currency and amount_minor_units instead of amount_cents.
  'outside_payments',(select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'payment_id',o.payment_id,'payee_name',workforce.payee_name(coalesce(c.contractor_id::text,t.x->>'contractorId')::uuid),'amount_cents',c.net_cents,
    'currency',t.x->>'currency','amount_minor_units',t.x->'amountMinorUnits','payday',(select q.content->'payday'from workforce.payroll_runs q where q.id=o.run_id),'paid_on',o.paid_on,'reference',o.reference,'recorded_by',(select full_name from public.profiles where id=o.recorded_by),'recorded_at',o.recorded_at,
    'undone_by',(select full_name from public.profiles where id=n.recorded_by),'undone_at',n.recorded_at,'undone_reason',n.undo_reason)order by o.seq desc),'[]')
   from workforce.outside_payments o left join lateral(select z.* from workforce.outside_payments z where z.run_id=o.run_id and z.payment_id=o.payment_id and z.seq>o.seq order by z.seq limit 1)n on true
    left join workforce.contractor_payments(p_run)c on c.payment_id=o.payment_id
    left join lateral(select e.x from workforce.payroll_runs q cross join lateral jsonb_array_elements(coalesce(q.content->'request'->'internationalTransfers','[]'))e(x)where q.id=p_run and e.x->>'paymentId'=o.payment_id limit 1)t on true
   where o.run_id=p_run and o.paid_on is not null))||workforce.payment_state(p_run,a);end$$;
-- A payment counts in the year of its payday. The day it was sent is only a record, and must be in the same year. Null, or the problem.
create function workforce.payday_year_problem(p_run uuid,p_day date)returns text language sql stable security definer set search_path=pg_catalog as $$
 select'The payday of this payment is in '||left(q.content->>'payday',4)||', so it cannot be recorded as paid in '||extract(year from p_day)||'. Reverse this payment and enter it again with a payday in '||extract(year from p_day)
  from workforce.payroll_runs q where q.id=p_run and extract(year from p_day)<>left(q.content->>'payday',4)::integer$$;
-- "I uploaded this file", or handed over these checks. Only a person says so. For a bank file p_sent_on may be left out for today, and its year
-- does not matter. For checks it is the day they were handed over, and is needed: not before the payroll was approved, and in the payday's year.
-- Checks for payments that came back may go out in a later year, because that payroll can no longer be reversed. They still count in the payday's year.
create function public.payroll_file_sent(p_file uuid,p_sent_on text default null)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();f workforce.payroll_files;n workforce.payroll_files;prior workforce.payroll_file_sends;today date:=(now()at time zone'America/Denver')::date;day date:=workforce.day(p_sent_on);first date;due text;bad text;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 perform workforce.inhouse_lock();
 select * into f from workforce.payroll_files where id=p_file;
 if f.id is null or f.run_id is null then raise exception 'Choose a payment file'using errcode='23514';end if;
 select q.content->>'payday'into due from workforce.payroll_runs q where q.id=f.run_id;
 if f.kind='CHECKS'then
  if day is null then raise exception 'Enter the day these checks were handed over'using errcode='23514';end if;
  if day>today then raise exception 'The day these checks were handed over cannot be in the future'using errcode='23514';end if;
  first:=(case when f.resend then f.created_at else(select p.approved_at from workforce.payroll_approvals p where p.run_id=f.run_id)end at time zone'America/Denver')::date;
  if day<first then raise exception 'These checks cannot have been handed over before %, when %',to_char(first,'FMMonth FMDD, YYYY'),case when f.resend then'this list was made'else'this payroll was approved'end using errcode='23514';end if;
  bad:=case when not f.resend then workforce.payday_year_problem(f.run_id,day)end;
  if bad is not null then raise exception '%',bad using errcode='23514';end if;
 elsif day is null and p_sent_on is not null or day>today or day<(f.created_at at time zone'America/Denver')::date then raise exception 'Choose the day this file was sent'using errcode='23514';end if;
 select * into prior from workforce.payroll_file_sends where file_id=p_file;
 if found then
  if prior.sent_by<>a or prior.sent_on<>coalesce(day,prior.sent_on)then raise exception 'This file was already marked as sent'using errcode='PT409';end if;
  return jsonb_build_object('id',p_file,'action','file_sent','sent_on',prior.sent_on,'payday',due);end if;
 if not workforce.file_live(p_file)then
  n:=workforce.current_file(p_file);
  if n.id is null then raise exception 'This file was canceled and there is no newer one. Make a new file. If this one did reach the bank, tell the bank now'using errcode='PT409',hint='FILE_NOT_CURRENT';end if;
  raise exception 'This file was % and % is the current one. If this one did reach the bank, tell the bank now',lower(workforce.file_status(p_file)),n.file_name using errcode='PT409',hint='FILE_NOT_CURRENT',
   detail=jsonb_build_object('current_file_id',n.id,'file_name',n.file_name,'status',workforce.file_status(n.id))::text;end if;
 insert into workforce.payroll_file_sends(file_id,sent_on,sent_by)values(p_file,coalesce(day,today),a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:file_sent',p_file,jsonb_build_object('run_id',f.run_id,'kind',f.kind,'sent_on',coalesce(day,today)));
 return jsonb_build_object('id',p_file,'action','file_sent','sent_on',coalesce(day,today),'payday',due);end$$;
-- For a payment file that was made but never sent. p_confirm: the person checked that a file handed out lately was not sent.
create function public.payroll_file_void(p_file uuid,p_reason text,p_confirm boolean default false)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();f workforce.payroll_files;prior workforce.payroll_file_voids;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_file is null or coalesce(btrim(p_reason),'')=''or length(p_reason)>300 then raise exception 'Say why this file will not be sent'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into f from workforce.payroll_files where id=p_file;
 if f.id is null or f.run_id is null then raise exception 'Choose a payment file'using errcode='23514';end if;
 select * into prior from workforce.payroll_file_voids where file_id=p_file;
 if found then
  if prior.voided_by<>a or prior.reason<>btrim(p_reason)then raise exception 'This file was already canceled'using errcode='PT409';end if;
  return jsonb_build_object('id',p_file,'action','file_void');end if;
 if workforce.file_sent(p_file)then raise exception 'This file was already sent, so it cannot be canceled'using errcode='PT409';end if;
 if not workforce.file_live(p_file)then raise exception 'This file was already replaced'using errcode='PT409';end if;
 if exists(select 1 from workforce.payment_items i join workforce.tax_deposits d on d.agency=i.payee_id join workforce.deposit_runs x on x.deposit_id=d.id and x.run_id=i.run_id where i.file_id=p_file and i.purpose='TAX'
   and d.recorded_at>=f.created_at and not exists(select 1 from workforce.tax_deposits r where r.reverses_id=d.id))then raise exception 'A tax payment in this file was already recorded as paid'using errcode='PT409';end if;
 if not coalesce(p_confirm,false)and workforce.handed_out(p_file)is not null then raise exception '%',workforce.handed_out(p_file)using errcode='PT409',hint='FILE_HANDED_OUT';end if;
 insert into workforce.payroll_file_voids(file_id,reason,voided_by)values(p_file,btrim(p_reason),a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:file_void',p_file,jsonb_build_object('run_id',f.run_id,'kind',f.kind,'reason',btrim(p_reason)));
 return jsonb_build_object('id',p_file,'action','file_void');end$$;
create function public.payroll_payment_return(p_item uuid,p_reason text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();item workforce.payment_items;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_item is null or coalesce(btrim(p_reason),'')=''or length(p_reason)>300 then raise exception 'Say why this payment did not reach them'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into item from workforce.payment_items where id=p_item;
 if item.id is null then raise exception 'Record not found'using errcode='23514';end if;
 if exists(select 1 from workforce.payment_returns where item_id=p_item)then
  if exists(select 1 from workforce.payment_returns where item_id=p_item and recorded_by=a and reason=btrim(p_reason))then return jsonb_build_object('id',p_item,'action','payment_return');end if;
  raise exception 'This payment was already marked returned'using errcode='PT409';end if;
 if workforce.item_void(p_item)then raise exception 'This check is void, because the pay was taken back. It was never paid'using errcode='PT409';end if;
 if not workforce.file_sent(item.file_id)then raise exception 'Mark the file with this payment as sent first'using errcode='PT409';end if;
 insert into workforce.payment_returns(item_id,reason,recorded_by)values(p_item,btrim(p_reason),a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:payment_return',p_item,jsonb_build_object('run_id',item.run_id,'amount_cents',item.amount_cents,'reason',btrim(p_reason)));
 return jsonb_build_object('id',p_item,'action','payment_return');end$$;
-- A contractor payment made by card, payment app or transfer abroad. p_payment: its paymentId in the run. p_paid_on null undoes the
-- last record of it, with p_reason. The first record stays, and the payment is owed again and counts for no year. The date must be in the payday's year.
create function public.payroll_outside_payment_save(p_id uuid,p_run uuid,p_payment text,p_paid_on text,p_reference text default'',p_reason text default null)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();h text:=md5(concat_ws('|',p_run,p_payment,coalesce(p_paid_on,'-'),p_reference,p_reason));day date:=workforce.day(p_paid_on);run workforce.payroll_runs;bad text;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if num_nulls(p_id,p_run,p_payment)>0 or p_payment!~'^[A-Za-z0-9._:-]{1,64}$'or length(p_reference)>100 or p_reference~'[0-9]{9}'
  or length(p_reason)>300 or p_reason~'[0-9]{9}'or(day is not null and p_reason is not null)or(day is null and p_paid_on is not null)then raise exception 'Invalid request'using errcode='23514';end if;
 if day is null and coalesce(btrim(p_reason),'')=''then raise exception 'Say why this record is wrong'using errcode='23514';end if;
 if day>(now()at time zone'America/Denver')::date then raise exception 'The payment date cannot be in the future'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if workforce.was_saved('outside_payment',p_id,a,h)then return jsonb_build_object('id',p_id,'action','outside_payment');end if;
 run:=workforce.payable_run(p_run);
 if not exists(select 1 from jsonb_array_elements(coalesce(run.content->'request'->'contractors','[]'))c where c->>'paymentId'=p_payment and c->>'method'in('CARD_OR_PAYMENT_APP','INTERNATIONAL_TRANSFER'))
  and not exists(select 1 from jsonb_array_elements(coalesce(run.content->'request'->'internationalTransfers','[]'))c where c->>'paymentId'=p_payment)then
  raise exception 'Choose a payment made by card, payment app or transfer abroad'using errcode='23514';end if;
 if day is null and(select o.paid_on from workforce.outside_payments o where o.run_id=p_run and o.payment_id=p_payment order by o.seq desc limit 1)is null then
  raise exception 'This payment is not recorded as paid. Refresh and check it'using errcode='PT409';end if;
 if day is not null and p_payment=any(workforce.payments_canceled(p_run))then raise exception 'This payment was taken back. Pay it in a new payroll'using errcode='PT409';end if;
 bad:=workforce.payday_year_problem(p_run,day);
 if bad is not null then raise exception '%',bad using errcode='23514';end if;
 insert into workforce.outside_payments(id,run_id,payment_id,paid_on,reference,recorded_by,undo_reason)values(p_id,p_run,p_payment,day,coalesce(btrim(p_reference),''),a,btrim(p_reason));
 perform workforce.note_saved('outside_payment',p_id,a,h,p_run,jsonb_strip_nulls(jsonb_build_object('payment_id',p_payment,'paid_on',day,'undone',case when day is null then true end,'reason',btrim(p_reason))));
 return jsonb_build_object('id',p_id,'action','outside_payment');end$$;

revoke all on function workforce.item_void(uuid),workforce.void_checks(),workforce.payday_year_problem(uuid,date),workforce.export_status(uuid),workforce.export_ready(uuid,text,text,boolean),workforce.current_file(uuid),workforce.handed_out(uuid),workforce.item_paid_on(uuid),workforce.file_sent(uuid),workforce.file_status(uuid),workforce.file_live(uuid),workforce.in_tax_plan(uuid),workforce.payment_started(uuid),workforce.paid_from_run(uuid,text)from public,anon,authenticated,service_role;
revoke all on function public.payroll_file_record(uuid,uuid,text,uuid,text,text,text,text,text,jsonb,text,boolean,boolean),public.payroll_payments_read(uuid),public.payroll_payment_return(uuid,text),public.payroll_file_sent(uuid,text),public.payroll_file_void(uuid,text,boolean),public.payroll_outside_payment_save(uuid,uuid,text,text,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.payroll_file_record(uuid,uuid,text,uuid,text,text,text,text,text,jsonb,text,boolean,boolean)to service_role;
grant execute on function public.payroll_payments_read(uuid),public.payroll_payment_return(uuid,text),public.payroll_file_sent(uuid,text),public.payroll_file_void(uuid,text,boolean),public.payroll_outside_payment_save(uuid,uuid,text,text,text,text)to authenticated;
revoke all on function public.payroll_export_request(uuid,text,text,boolean,text),public.payroll_export_decide(uuid,text,text),public.payroll_export_requests_read(),public.payroll_export_approval_read(uuid,text,text,boolean,text)from public,anon,authenticated,service_role;
grant execute on function public.payroll_export_request(uuid,text,text,boolean,text),public.payroll_export_decide(uuid,text,text),public.payroll_export_requests_read()to authenticated;
grant execute on function public.payroll_export_approval_read(uuid,text,text,boolean,text)to service_role;
commit;
