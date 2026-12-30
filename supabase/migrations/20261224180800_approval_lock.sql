-- In-house payroll, part 4: a second person approves a frozen payroll before anyone is paid.
-- An approval names one frozen run and its content hash, and the server rebuilds the period to confirm nothing moved since.
-- From then the period is locked the way a provider submission locks it today, by triggers, so payroll_command is untouched.
-- An approved run is never deleted. It can only be marked superseded by a recorded reversal with a reason; the next attempt
-- is a new frozen version. Once payment has started, a plain reversal is refused: the fix is a linked correction run.
-- Runs outside the regular schedule (extra pay, final pay, contractors, pay recorded from outside, corrections) are frozen by
-- payroll_special_freeze in 20261224181300 and approved here by the same rules.
-- Also here: nobody sets their own pay rate without a different approver.
-- Runs after 20261224180700 (sensitive store).
begin;
-- RunKind in supabase/functions/_shared/payroll/runs/types.ts. Only a regular run belongs to a pay period and has versions.
alter table workforce.payroll_runs alter column period_id drop not null,
 add column kind text not null default'REGULAR'check(kind in('REGULAR','SKIP','OFF_CYCLE','EXTRA_PAY','FIX_MISTAKE','FINAL_PAY','FIRST_PAY','US_CONTRACTOR','NON_US_CONTRACTOR','EXTERNAL_PAY')),
 add column corrects_run_id uuid references workforce.payroll_runs(id),
 add constraint payroll_runs_kind_period check((kind='REGULAR')=(period_id is not null)),
 -- An off-cycle run can also name the run it makes up for: pay that was short, paid as new pay.
 add constraint payroll_runs_correction check(case kind when'FIX_MISTAKE'then corrects_run_id is not null when'OFF_CYCLE'then true else corrects_run_id is null end);
create index payroll_runs_corrects on workforce.payroll_runs(corrects_run_id)where corrects_run_id is not null;
create table workforce.payroll_approvals(
 run_id uuid primary key references workforce.payroll_runs(id),period_id uuid,content_hash text not null,frozen_by uuid not null,approved_by uuid not null,
 -- The clock, not the start of a request that may have waited for another approval: approvals are told apart by their order.
 rule text not null check(rule in('SECOND_PAY_MANAGER','ADMINISTRATOR')),approved_at timestamptz not null default clock_timestamp(),
 foreign key(run_id,period_id)references workforce.payroll_runs(id,period_id),check(approved_by<>frozen_by));
create index payroll_approvals_period on workforce.payroll_approvals(period_id);
create table workforce.payroll_reversals(
 id uuid primary key,run_id uuid not null unique references workforce.payroll_approvals(run_id),
 reason text not null check(length(btrim(reason))between 1 and 1000),recorded_by uuid not null,recorded_at timestamptz not null default now());
-- A change to one's own pay rate waits here for someone else. Approved requests become pay_rates rows.
create table workforce.rate_change_requests(
 id uuid primary key,staff_id uuid not null references public.profiles(id),effective_on date not null,amount_cents integer not null check(amount_cents>0),
 basis text not null check(basis in('HOURLY','ANNUAL_SALARY')),reason text not null check(length(btrim(reason))between 1 and 1000),
 status text not null default'PENDING'check(status in('PENDING','APPROVED','DENIED','WITHDRAWN')),version integer not null default 1,
 requested_by uuid not null,requested_at timestamptz not null default now(),decided_by uuid,decided_at timestamptz,
 check((status='PENDING')=(decided_by is null)),check(status<>'APPROVED'or(decided_by<>requested_by and decided_by<>staff_id)));
do $$declare n text;begin foreach n in array array['payroll_approvals','payroll_reversals','rate_change_requests']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;
create trigger payroll_approvals_permanent before update or delete on workforce.payroll_approvals for each row execute function workforce.keep_appended();
create trigger payroll_reversals_permanent before update or delete on workforce.payroll_reversals for each row execute function workforce.keep_appended();
create trigger rate_change_requests_decided before update or delete on workforce.rate_change_requests for each row execute function workforce.keep_decided();

-- What an approval is an approval of: SHA-256 of everything frozen except the checks. Runs frozen before in-house payroll existed carry
-- an MD5 (32 characters); p_like is the stored hash, so those are still compared the way they were made.
create function workforce.content_hash(p_content jsonb,p_like text default null)returns text language sql immutable set search_path=pg_catalog as $$
 select case when length(p_like)=32 then md5((p_content-'checks')::text)else encode(sha256(convert_to((p_content-'checks')::text,'UTF8')),'hex')end$$;
do $$declare body text;p record;begin
 for p in select*from(values
  ('public.payroll_period(uuid)','latest.content_hash<>md5((built-''checks'')::text)','latest.content_hash<>workforce.content_hash(built,latest.content_hash)'),
  ('public.payroll_command(text,uuid,jsonb)','if run.content_hash=md5((built-''checks'')::text)then','if run.content_hash=workforce.content_hash(built,run.content_hash)then'),
  ('public.payroll_command(text,uuid,jsonb)','v+1,built,md5((built-''checks'')::text),','v+1,built,workforce.content_hash(built),'))v(fn,old,new)loop
  body:=pg_get_functiondef(p.fn::regprocedure);
  if(length(body)-length(replace(body,p.old,'')))<>length(p.old)then raise exception '% is not the version this migration expects',p.fn;end if;
  execute replace(body,p.old,p.new);
 end loop;end$$;

-- The run that currently locks a period: approved and not reversed.
create function workforce.approved_run(p_period uuid)returns uuid language sql stable security definer set search_path=pg_catalog as $$
 select a.run_id from workforce.payroll_approvals a where a.period_id=p_period and not exists(select 1 from workforce.payroll_reversals r where r.run_id=a.run_id)limit 1$$;
create function workforce.is_approved(p_run uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from workforce.payroll_approvals a where a.run_id=p_run)and not exists(select 1 from workforce.payroll_reversals r where r.run_id=p_run)$$;
-- Sent back to the person who saved it, with a reason. RUN: that version can no longer be approved; the period's hours, extras and payday
-- are open as before an approval, and saving it again makes the next version. PAYMENTS: every approval of the payments until then stops counting,
-- and they can be approved again only after a pay manager answers. If the pay itself is wrong, that payroll is reversed and saved again.
create table workforce.payroll_send_backs(
 id uuid primary key,run_id uuid not null references workforce.payroll_runs(id),kind text not null check(kind in('RUN','PAYMENTS')),
 reason text not null check(length(btrim(reason))between 1 and 500),sent_by uuid not null,sent_at timestamptz not null default now(),seq bigint generated always as identity,
 -- PAYMENTS: the last payment approval there was. That one and those before it no longer count.
 after_approval bigint not null default 0);
create index payroll_send_backs_run on workforce.payroll_send_backs(run_id,seq desc);
create table workforce.payroll_send_back_answers(
 send_back_id uuid primary key references workforce.payroll_send_backs(id),note text not null check(length(btrim(note))between 1 and 500),answered_by uuid not null,answered_at timestamptz not null default now());
do $$declare n text;begin foreach n in array array['payroll_send_backs','payroll_send_back_answers']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before update or delete on workforce.%I for each row execute function workforce.keep_appended()',n||'_permanent',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;
create function workforce.sent_back(p_run uuid,p_kind text)returns workforce.payroll_send_backs language sql stable security definer set search_path=pg_catalog as $$
 select b from workforce.payroll_send_backs b where b.run_id=p_run and b.kind=p_kind order by b.seq desc limit 1$$;
-- Why it waits for the person who prepared it, or null.
create function workforce.sent_back_problem(p_run uuid,p_kind text)returns text language sql stable security definer set search_path=pg_catalog as $$
 select case p_kind when'RUN'then'This payroll was sent back: '||b.reason||'. Correct it and save it again'else'These payments were sent back: '||b.reason||'. A pay manager must answer first'end
 from workforce.sent_back(p_run,p_kind)b where b.id is not null and not exists(select 1 from workforce.payroll_send_back_answers x where x.send_back_id=b.id)$$;
create function workforce.sent_back_row(p_run uuid,p_kind text)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('id',b.id,'kind',b.kind,'reason',b.reason,'sent_by',s.full_name,'sent_at',b.sent_at,'answer',x.note,'answered_by',w.full_name,'answered_at',x.answered_at)
 from workforce.sent_back(p_run,p_kind)b left join public.profiles s on s.id=b.sent_by left join workforce.payroll_send_back_answers x on x.send_back_id=b.id left join public.profiles w on w.id=x.answered_by where b.id is not null$$;
create function workforce.keep_approved_period()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if workforce.approved_run((to_jsonb(new)->>tg_argv[0])::uuid)is not null then
  raise exception 'This payroll was approved, so it cannot change. Reverse it with a reason first'using errcode='PT409';end if;
 return new;end$$;
create trigger payroll_runs_approved before insert on workforce.payroll_runs for each row execute function workforce.keep_approved_period('period_id');
create trigger paydays_approved before insert or update on workforce.paydays for each row execute function workforce.keep_approved_period('period_id');
create trigger bonuses_approved before insert on workforce.bonuses for each row execute function workforce.keep_approved_period('period_id');
create trigger reimbursements_approved before insert or update on workforce.reimbursements for each row execute function workforce.keep_approved_period('period_id');
create trigger pay_adjustments_approved before insert or update on workforce.pay_adjustments for each row execute function workforce.keep_approved_period('target_period_id');
-- One period is paid one way: in-house approval and a provider submission exclude each other.
create trigger payroll_submissions_approved before insert on workforce.payroll_submissions for each row execute function workforce.keep_approved_period('period_id');

-- Everyone a frozen run pays. Owners appear in a run for review only.
create function workforce.run_staff(p_content jsonb)returns uuid[]language sql immutable set search_path=pg_catalog as $$
 select coalesce(array_agg(distinct(l->>'staff_id')::uuid),'{}')from jsonb_array_elements(coalesce(p_content->'lines','[]')||coalesce(p_content->'rows','[]'))l
 where l->>'employment_type'is distinct from'OWNER'$$;
-- Who may approve. Never the person who froze the run.
--  Two or more pay managers: a pay manager. One whose own pay is in the run must leave it to a pay manager who is not paid in
--  it, when such a person exists and did not freeze it.
--  One pay manager or none: an administrator.
create function workforce.approval_rule(p_run uuid,p_actor uuid,out rule text,out problem text)language plpgsql stable security definer set search_path=pg_catalog as $$
declare run workforce.payroll_runs;managers uuid[]:=workforce.pay_managers();paid uuid[];begin
 select * into run from workforce.payroll_runs where id=p_run;
 if run.id is null then problem:='Payroll run not found';return;end if;
 rule:=case when p_actor=any(managers)or cardinality(managers)>1 then'SECOND_PAY_MANAGER'else'ADMINISTRATOR'end;
 -- Being paid in it matters only while a pay manager who is not could approve instead.
 paid:=workforce.run_staff(run.content);
 if not exists(select 1 from unnest(managers)m where m<>run.created_by and not m=any(paid))then paid:='{}';end if;
 problem:=case workforce.second_person(p_actor,array[run.created_by],paid)when'FIRST'then'Someone other than the person who saved this payroll must approve it'
  when'ABOUT'then'Your own pay is in this payroll. Ask a pay manager who is not paid in it to approve'
  when'NO_ACCESS'then case when cardinality(managers)<2 then'Only one pay manager is assigned, so an administrator who did not save this payroll must approve it'else'Assigned manager access required'end end;end$$;
-- What must be entered before this run can be paid in-house.
create function workforce.inhouse_setup_checks(p_content jsonb,p_run uuid)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare due date:=workforce.day(p_content->>'payday');result jsonb:='[]';r record;begin
 -- A negative reimbursement is only ever the reversal of an earlier one: money the clinic paid back by mistake. It is netted against the
 -- person's other reimbursements in the same payroll. A total below zero would be taking money out of wages, so it stops the approval.
 for r in select s.id,s.full_name from jsonb_array_elements(coalesce(p_content->'reimbursements','[]'))x join public.profiles s on s.id::text=x->>'staff_id'group by s.id,s.full_name having sum((x->>'amount_cents')::bigint)<0 order by s.full_name,s.id loop
  result:=result||workforce.payroll_check('REIMBURSEMENT_BELOW_ZERO',true,r.id,r.full_name||'''s reimbursements come to less than zero in this payroll, because an earlier one was reversed here. Reverse it in a payroll that pays back at least that much.');end loop;
 -- Paid without a good Form W-9. It never stops the payment, and is said every time, with the yearly amount that was used.
 for r in select distinct c.name from jsonb_array_elements(coalesce(p_content->'request'->'contractors','[]'))x cross join lateral workforce.contractor((x->>'contractorId')::uuid)c where p_content->>'kind'='US_CONTRACTOR'and c.backup_withholding order by c.name loop
  result:=result||workforce.payroll_check('CONTRACTOR_W9_NEEDED',false,null,r.name||' still needs to give a signed Form W-9 with a correct taxpayer number.'||coalesce(case when workforce.is_cents(p_content->'request'->'form1099NecThresholdCents',1)then' Tax is held back once the year''s pay reaches $'||to_char((p_content->'request'->>'form1099NecThresholdCents')::numeric/100,'FM999,999,990.00')||', or from the first payment if they had a Form 1099 or tax held back last year.'end,''));end loop;
 -- A skipped payroll pays nobody. A contractor payment uses no wage setup. Outside pay is recorded as it happened.
 if p_content->>'kind'in('SKIP','US_CONTRACTOR','NON_US_CONTRACTOR','EXTERNAL_PAY')then return result;end if;
 if due is null then return workforce.payroll_check('PAYDAY_MISSING',true,null,'Choose a payday.');end if;
 for r in select m from jsonb_array_elements_text(workforce.employer_tax_on(due)->'missing')m loop
  result:=result||workforce.payroll_check('EMPLOYER_'||r.m,true,null,'Employer tax setup needs '||lower(replace(r.m,'_',' '))||' for '||to_char(due,'FMMonth FMDD, YYYY')||'.');end loop;
 for r in select s.id,s.full_name from unnest(workforce.run_staff(p_content))x join public.profiles s on s.id=x where workforce.tax_profile_on(s.id,due)is null order by s.full_name,s.id loop
  result:=result||workforce.payroll_check('TAX_PROFILE_MISSING',true,r.id,r.full_name||' needs a Form W-4 on file.');end loop;
 -- A correction holds finished paystubs, so nothing is worked out from these.
 if p_content->>'kind'='FIX_MISTAKE'then return result;end if;
 for r in select s.id,s.full_name,workforce.deductions_on(s.id,due)is null as missing,workforce.deductions_pending(s.id,due)as pending from unnest(workforce.run_staff(p_content))x join public.profiles s on s.id=x order by s.full_name,s.id loop
  if r.pending then result:=result||workforce.payroll_check('DEDUCTIONS_PENDING',true,r.id,r.full_name||' has a deduction change waiting for approval.');
  elsif r.missing then result:=result||workforce.payroll_check('DEDUCTIONS_MISSING',true,r.id,r.full_name||' needs regular deductions entered, even if there are none.');end if;end loop;
 if(workforce.employer_version_on(due)).denver_opt_enabled then
  for r in select s.id,s.full_name from unnest(workforce.run_staff(p_content))x join public.profiles s on s.id=x where workforce.denver_pay_on(p_run,s.id)is null order by s.full_name,s.id loop
   result:=result||workforce.payroll_check('DENVER_PAY_MISSING',true,r.id,r.full_name||' needs the pay for work done in Denver entered, even if it is zero.');end loop;
 end if;
 return result;end$$;

-- For the approval screen: a pay period's latest version, or one run of any kind. A pay manager, or the administrator who has to
-- approve because only one pay manager exists.
create function public.payroll_approval_read(p_period uuid default null,p_run uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();run workforce.payroll_runs;appr workforce.payroll_approvals;undone workforce.payroll_reversals;judged record;built jsonb;per uuid:=p_period;late text;begin
 perform workforce.require_decider(a);perform workforce.require_two_step();
 if num_nonnulls(p_period,p_run)<>1 then raise exception 'Invalid request'using errcode='23514';end if;
 if p_run is not null then
  select * into run from workforce.payroll_runs where id=p_run;
  if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
  per:=run.period_id;
 else select * into run from workforce.payroll_runs where period_id=p_period order by version desc limit 1;end if;
 if run.id is null then return jsonb_build_object('period_id',per,'run',null,'approval',null,'locked',false,'can_approve',false,'problem','Save these hours first','setup_checks','[]'::jsonb,
  'reversals','[]'::jsonb);end if;
 select * into appr from workforce.payroll_approvals where run_id=run.id;select * into undone from workforce.payroll_reversals where run_id=run.id;
 select * into judged from workforce.approval_rule(run.id,a);
 -- An administrator who steps in sees a payroll only while they can approve it, or once they did.
 if not workforce.can_manage(a,true)and not(judged.problem is null and not workforce.superseded(run.id)and(appr.run_id is null or appr.approved_by=a))then raise exception 'Assigned manager access required'using errcode='42501';end if;
 if run.kind='REGULAR'then begin built:=workforce.payroll_build(per);exception when others then built:=null;end;end if;
 if appr.run_id is null then late:=coalesce(workforce.sent_back_problem(run.id,'RUN'),workforce.order_problem(run));end if;
 return jsonb_build_object('period_id',per,
  'run',jsonb_build_object('id',run.id,'kind',run.kind,'corrects_run_id',run.corrects_run_id,'version',run.version,'content_hash',run.content_hash,'reason',run.reason,'created_at',run.created_at,'frozen_by',run.created_by,
   'frozen_by_name',(select full_name from public.profiles where id=run.created_by),'content',run.content),
  'changed',case when run.kind='REGULAR'then built is null or workforce.content_hash(built,run.content_hash)<>run.content_hash else workforce.special_problem(run.id)is not null end,
  'change_problem',case when run.kind<>'REGULAR'then workforce.special_problem(run.id)end,
  'sent_back',workforce.sent_back_row(run.id,'RUN'),
  'approval',case when appr.run_id is not null then jsonb_build_object('run_id',appr.run_id,'approved_by',appr.approved_by,'approved_by_name',(select full_name from public.profiles where id=appr.approved_by),
   'approved_at',appr.approved_at,'rule',appr.rule,'content_hash',appr.content_hash,
   -- An approval that was reversed is history, not permission to pay.
   'current',undone.id is null,'reversed_by',(select full_name from public.profiles where id=undone.recorded_by),'reversed_at',undone.recorded_at)end,
  'locked',case when run.kind='REGULAR'then workforce.approved_run(per)is not null else workforce.is_approved(run.id)end,
  'payment_started',workforce.payment_started(run.id),'corrected',workforce.has_correction(run.id),
  'rule',judged.rule,'problem',case when appr.run_id is not null then case when undone.id is null then'This payroll version was already approved'else'This payroll was approved and then reversed'end else coalesce(judged.problem,late)end,
  'can_approve',appr.run_id is null and judged.problem is null and late is null,
  'setup_checks',workforce.inhouse_setup_checks(run.content,run.id),'denver',workforce.denver_pay_list(run.id),
  'reversals',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'run_id',r.run_id,'version',q.version,'reason',r.reason,'recorded_at',r.recorded_at,'recorded_by',s.full_name)order by r.recorded_at desc),'[]')
   from workforce.payroll_reversals r join workforce.payroll_runs q on q.id=r.run_id left join public.profiles s on s.id=r.recorded_by where q.period_id=per or q.id=run.id));end$$;

create function public.payroll_approve(p_run uuid,p_content_hash text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();run workforce.payroll_runs;prior workforce.payroll_approvals;judged record;built jsonb;blockers text;begin
 perform workforce.require_approver(a);perform workforce.require_two_step();
 if p_run is null or p_content_hash is null then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into run from workforce.payroll_runs where id=p_run;
 if run.id is null then raise exception 'Payroll run not found'using errcode='23514';end if;
 select * into judged from workforce.approval_rule(p_run,a);
 if judged.problem is not null then raise exception '%',judged.problem using errcode='42501';end if;
 blockers:=workforce.sent_back_problem(p_run,'RUN');
 if blockers is not null then raise exception '%',blockers using errcode='PT409',hint='SENT_BACK';end if;
 select * into prior from workforce.payroll_approvals where run_id=p_run;
 if found then
  if prior.approved_by<>a or prior.content_hash<>p_content_hash or exists(select 1 from workforce.payroll_reversals where run_id=p_run)then
   raise exception 'This payroll version was already approved or reversed; refresh'using errcode='PT409';end if;
  return jsonb_build_object('run_id',p_run,'action','approve');end if;
 if run.content_hash<>p_content_hash then raise exception 'This is not the payroll you reviewed; refresh'using errcode='PT409';end if;
 if exists(select 1 from workforce.payroll_runs where period_id=run.period_id and version>run.version)then raise exception 'A newer version of this payroll exists; refresh'using errcode='PT409';end if;
 if exists(select 1 from workforce.payroll_submissions where period_id=run.period_id)then raise exception 'This payroll was already submitted to a payroll provider'using errcode='PT409';end if;
 if run.kind='REGULAR'then
  -- The same build that froze it, run again now.
  built:=workforce.payroll_build(run.period_id);
  if workforce.content_hash(built,run.content_hash)<>run.content_hash then raise exception 'Payroll changed after it was saved. Save these hours again, then approve the newer version'using errcode='PT409';end if;
 else
  -- What this run relied on when it was frozen must still be true. Null means it is.
  blockers:=workforce.special_problem(p_run);
  if blockers is not null then raise exception '%',blockers using errcode='PT409';end if;
  built:=jsonb_build_object('checks','[]'::jsonb);
 end if;
 select string_agg(c->>'message',' ')into blockers from jsonb_array_elements((built->'checks')||workforce.inhouse_setup_checks(run.content,run.id))c where(c->>'blocks')::boolean;
 if blockers is not null then raise exception 'Needs setup: %',blockers using errcode='PT409';end if;
 insert into workforce.payroll_approvals(run_id,period_id,content_hash,frozen_by,approved_by,rule)values(p_run,run.period_id,run.content_hash,run.created_by,a,judged.rule);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:approve',p_run,jsonb_build_object('period_id',run.period_id,'kind',run.kind,'version',run.version,'content_hash',run.content_hash,'rule',judged.rule));
 return jsonb_build_object('run_id',p_run,'action','approve');end$$;

-- Marks an approved run superseded, while nothing has been paid for it. After that, or once a correction points at it, the way
-- to fix it is a linked correction run (payroll_special_freeze, kind FIX_MISTAKE). Nothing is deleted; paystubs already written for it stay, flagged and out of year-to-date totals.
create function public.payroll_reverse(p_id uuid,p_run uuid,p_reason text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();prior workforce.payroll_reversals;problem text;begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_run is null or coalesce(btrim(p_reason),'')=''or length(p_reason)>1000 then raise exception 'Say why this payroll is being reversed'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into prior from workforce.payroll_reversals where id=p_id;
 if found then
  if prior.recorded_by<>a or prior.run_id<>p_run then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action','reverse');end if;
 if not exists(select 1 from workforce.payroll_approvals where run_id=p_run)then raise exception 'Only an approved payroll can be reversed'using errcode='PT409';end if;
 if exists(select 1 from workforce.payroll_reversals where run_id=p_run)then raise exception 'This payroll was already reversed'using errcode='PT409';end if;
 if workforce.payment_started(p_run)then raise exception 'Payment has started for this payroll, so it cannot simply be reversed. Use "Fix a payroll mistake" to record a linked correction'using errcode='PT409';end if;
 if exists(select 1 from workforce.payroll_files f where f.run_id=p_run and workforce.file_live(f.id))then raise exception 'A payment file was made for this payroll. If it was never sent, cancel it first'using errcode='PT409';end if;
 if workforce.in_tax_plan(p_run)then raise exception 'This payroll is part of a planned tax payment. Cancel that plan first'using errcode='PT409';end if;
 if workforce.has_correction(p_run)then raise exception 'A correction already covers this payroll. Reverse the correction first'using errcode='PT409';end if;
 -- It took back pay that had not gone out. Taking that back again would owe it twice once they were paid in a new payroll.
 if exists(select 1 from workforce.payroll_runs q join workforce.paystub_batches b on b.run_id=q.id where q.id=p_run and q.content->'request'?'reversesUnpaid')then
  raise exception 'This reversal is finished and cannot be undone. Pay these people in a new payroll'using errcode='PT409';end if;
 problem:=workforce.relied_on(p_run);
 if problem is not null then raise exception '%',problem using errcode='PT409';end if;
 insert into workforce.payroll_reversals(id,run_id,reason,recorded_by)values(p_id,p_run,btrim(p_reason),a);
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:reverse',p_run,jsonb_build_object('reversal_id',p_id,'reason',btrim(p_reason)));
 return jsonb_build_object('id',p_id,'action','reverse');end$$;

-- Pay rates: the older command still saves a rate for someone else. It can no longer save one for the person using it.
create function workforce.check_own_rate()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if new.created_by=new.staff_id then raise exception 'You cannot set your own pay rate. Ask another pay manager to approve the change'using errcode='42501';end if;
 return new;end$$;
create trigger pay_rates_not_own before insert or update on workforce.pay_rates for each row execute function workforce.check_own_rate();
-- Who may decide a request: a pay manager who neither asked nor is paid by it; an administrator when no such pay manager exists.
create function workforce.can_decide_rate(p_actor uuid,p_requester uuid,p_staff uuid)returns boolean language sql stable security definer set search_path=pg_catalog as $$
 select workforce.second_person(p_actor,array[p_requester],array[p_staff])is null$$;
create function public.payroll_rate_requests_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();m boolean:=workforce.can_manage(a,true);begin
 -- Someone who manages nobody and asks about nobody else sees only their own.
 if m or workforce.second_person(a,'{}')is null or exists(select 1 from workforce.rate_change_requests r where r.requested_by=a and r.staff_id<>a)then perform workforce.require_two_step();end if;
 return(select coalesce(jsonb_agg((to_jsonb(r)||jsonb_build_object('name',s.full_name,'can_decide',r.status='PENDING'and workforce.can_decide_rate(a,r.requested_by,r.staff_id)))order by r.requested_at desc,r.id),'[]')
  from workforce.rate_change_requests r join public.profiles s on s.id=r.staff_id
  where m or r.staff_id=a or r.requested_by=a or(r.status='PENDING'and workforce.can_decide_rate(a,r.requested_by,r.staff_id)));end$$;
create function public.payroll_rate_request(p_action text,p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();prior workforce.mutation_receipts;req workforce.rate_change_requests;decision text;starts date;begin
 perform workforce.require_approver(a);perform workforce.require_two_step();
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000 then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 if p_action='request'then
  perform workforce.require_manager(true);
  select * into prior from workforce.mutation_receipts where area='inhouse'and action='rate_request'and id=p_id;
  if found then
   if prior.actor<>a or prior.payload_hash<>md5(p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
   return jsonb_build_object('id',p_id,'action',p_action);end if;
  starts:=workforce.day(p_data->>'effective_on');
  if exists(select 1 from workforce.pay_rates where staff_id=(p_data->>'staff_id')::uuid and effective_on=starts)then raise exception 'A pay rate already starts on that date'using errcode='PT409';end if;
  insert into workforce.rate_change_requests(id,staff_id,effective_on,amount_cents,basis,reason,requested_by)
   values(p_id,(p_data->>'staff_id')::uuid,starts,(p_data->>'amount_cents')::integer,p_data->>'basis',p_data->>'reason',a);
  insert into workforce.mutation_receipts values('inhouse','rate_request',p_id,a,md5(p_data::text));
  insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:rate_request',p_id,jsonb_build_object('staff_id',p_data->'staff_id','effective_on',p_data->'effective_on'));
 elsif p_action='decide'then
  decision:=p_data->>'decision';
  if decision is null or decision not in('APPROVED','DENIED','WITHDRAWN')then raise exception 'Invalid decision'using errcode='23514';end if;
  select * into req from workforce.rate_change_requests where id=p_id for update;
  if req.id is null then raise exception 'Record not found'using errcode='23514';end if;
  if req.status<>'PENDING'or req.version is distinct from(p_data->>'version')::integer then raise exception 'This was already decided or changed; refresh'using errcode='PT409';end if;
  if decision='WITHDRAWN'then
   if a<>req.requested_by then raise exception 'Only the person who entered this can withdraw it'using errcode='42501';end if;
  elsif a=req.requested_by then raise exception 'Someone else must approve what you entered'using errcode='42501';
  elsif a=req.staff_id then raise exception 'You cannot approve your own pay'using errcode='42501';
  elsif not workforce.can_decide_rate(a,req.requested_by,req.staff_id)then raise exception 'Assigned manager access required'using errcode='42501';end if;
  if decision='APPROVED'then
   if exists(select 1 from workforce.pay_rates where staff_id=req.staff_id and effective_on=req.effective_on)then raise exception 'A pay rate already starts on that date'using errcode='PT409';end if;
   insert into workforce.pay_rates(id,staff_id,effective_on,amount_cents,basis,reason,created_by)values(req.id,req.staff_id,req.effective_on,req.amount_cents,req.basis,req.reason,a);
  end if;
  update workforce.rate_change_requests set status=decision,version=version+1,decided_by=a,decided_at=now()where id=p_id;
  insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:rate_decide',p_id,jsonb_build_object('staff_id',req.staff_id,'decision',decision));
 else raise exception 'Unknown action'using errcode='23514';end if;
 return jsonb_build_object('id',p_id,'action',p_action);end$$;

revoke all on function workforce.content_hash(jsonb,text),workforce.approved_run(uuid),workforce.is_approved(uuid),workforce.keep_approved_period(),workforce.run_staff(jsonb),workforce.approval_rule(uuid,uuid),workforce.inhouse_setup_checks(jsonb,uuid),
 workforce.check_own_rate(),workforce.can_decide_rate(uuid,uuid,uuid)from public,anon,authenticated,service_role;
revoke all on function workforce.sent_back(uuid,text),workforce.sent_back_problem(uuid,text),workforce.sent_back_row(uuid,text)from public,anon,authenticated,service_role;
revoke all on function public.payroll_approval_read(uuid,uuid),public.payroll_approve(uuid,text),public.payroll_reverse(uuid,uuid,text),public.payroll_rate_requests_read(),public.payroll_rate_request(text,uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.payroll_approval_read(uuid,uuid),public.payroll_approve(uuid,text),public.payroll_reverse(uuid,uuid,text),public.payroll_rate_requests_read(),public.payroll_rate_request(text,uuid,jsonb)to authenticated;
commit;
