-- In-house payroll, part 16: two changes to what was there before it.
-- 1. Older reads and commands ask for a two-step sign-in too, whenever they show or change someone else's pay. Which sign-in is needed is still
-- decided in one place: workforce.require_two_step and its setting. 2. The daily audit summary gets its scheduled job, switched off (at the end).
-- With only a password, a pay manager sees in people_read and payroll_read what any employee sees, their own rows, and two_step_needed says that
-- the rest was left out. can_pay still says what they are, so a screen can ask for the second step. An employee's answers do not change.
-- Each function gains only the lines below. The migration stops if one is not the version it expects. Runs after 20261224181800 (tax years).
begin;
do $$declare body text;p record;begin
 for p in select*from(values
  -- Every pay rate, bonus, benefit and review result.
  ('public.people_read()','m boolean:=workforce.can_manage(a,true);
begin return jsonb_build_object(''can_pay'',m,','pays boolean:=workforce.can_manage(a,true);m boolean:=pays and workforce.used_two_step(auth.jwt()->>''aal'');
begin return jsonb_build_object(''can_pay'',pays,''two_step_needed'',pays and not m,'),
  -- The staff list, provider matches, paydays, adjustments and everyone''s reimbursements.
  ('public.payroll_read()','m boolean:=workforce.can_manage(a,true);begin
 return jsonb_build_object(''me'',a,''can_pay'',m,''can_close'',workforce.can_manage(a),''can_submit'',m and','pays boolean:=workforce.can_manage(a,true);m boolean:=pays and workforce.used_two_step(auth.jwt()->>''aal'');begin
 return jsonb_build_object(''me'',a,''can_pay'',pays,''two_step_needed'',pays and not m,''can_close'',workforce.can_manage(a),''can_submit'',pays and'),
  -- Saved payrolls and the preview, always about everyone.
  ('public.payroll_period(uuid)','begin
 perform workforce.require_manager(true);
','begin
 perform workforce.require_manager(true);perform workforce.require_two_step();
'),
  -- Paydays, matches, adjustments, reimbursements, saving, provider files and submitting.
  ('public.payroll_command(text,uuid,jsonb)',' if p_id is null or p_data is null or jsonb_typeof(p_data)<>''object''or length(p_data::text)>10000 then raise exception ''Invalid request'';end if;
 perform workforce.require_manager(true);
 perform 1 from public.profiles order by id for update;',' perform workforce.require_manager(true);perform workforce.require_two_step();
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>''object''or length(p_data::text)>10000 then raise exception ''Invalid request'';end if;
 perform 1 from public.profiles order by id for update;'),
  -- The names the payroll provider uses for each kind of pay.
  ('public.payroll_codes_save(text,jsonb,integer)',' perform workforce.require_manager(true);
',' perform workforce.require_manager(true);perform workforce.require_two_step();
'),
  -- Who may approve time and who may manage pay, given or taken away. An administrator needs no access of their own for it, so the first one can
  -- set up their authenticator, sign in with it and start here. Everything else this function does is as before.
  ('public.workforce_command(text,uuid,jsonb)',' if p_id is null or jsonb_typeof(p_data)<>''object'' or',' if p_action=''access''then
  if not public.has_role(a,''ADMIN'')then raise exception ''Administrator required''using errcode=''42501'';end if;
  perform workforce.require_two_step();end if;
 if p_id is null or jsonb_typeof(p_data)<>''object'' or'),
  -- Pay rates, bonuses, and the older pay summary of a whole period.
  ('public.people_command(text,uuid,jsonb)',' if p_id is null or jsonb_typeof(p_data)<>''object''',' if p_action in(''rate'',''bonus'',''payroll'')then perform workforce.require_manager(true);perform workforce.require_two_step();end if;
 if p_id is null or jsonb_typeof(p_data)<>''object'''),
  -- Hourly, salaried or owner: decides overtime and salary.
  ('public.workforce_time_rules_command(text,uuid,jsonb)',' perform 1 from public.profiles order by id for update;',' if p_action=''employment_type''then perform workforce.require_two_step();end if;
 perform 1 from public.profiles order by id for update;'),
  -- Leave that was paid out when someone left.
  ('public.workforce_sick_command(text,uuid,jsonb)',' perform 1 from public.profiles order by id for update;',' if p_action=''separate''then perform workforce.require_two_step();end if;
 perform 1 from public.profiles order by id for update;'),
  ('public.workforce_pto_command(text,uuid,jsonb)',' perform 1 from public.profiles order by id for update;',' if p_action=''payout''then perform workforce.require_two_step();end if;
 perform 1 from public.profiles order by id for update;'),
  -- The API refuses every update or delete without a WHERE. These change a table's only row, or empty the PTO rules before the first is saved.
  ('workforce.run_sick_leave(date)','update workforce.sick_state set last_through=t,last_run_at=now();','update workforce.sick_state set last_through=t,last_run_at=now()where singleton;'),
  ('workforce.run_sick_leave(date)','update workforce.pto_state set last_error=left(sqlerrm,500);','update workforce.pto_state set last_error=left(sqlerrm,500)where singleton;'),
  ('workforce.run_pto(date)','update workforce.pto_state set last_through=t,last_run_at=now(),last_error=null;','update workforce.pto_state set last_through=t,last_run_at=now(),last_error=null where singleton;'),
  ('public.workforce_pto_toggle(boolean)','update workforce.pto_state set active=p_enabled;','update workforce.pto_state set active=p_enabled where singleton;'),
  ('public.workforce_pto_command(text,uuid,jsonb)','delete from workforce.pto_rules;','delete from workforce.pto_rules where true;'),
  ('public.workforce_pto_command(text,uuid,jsonb)','update workforce.pto_state set replaced_policies=old;','update workforce.pto_state set replaced_policies=old where singleton;'),
  ('public.workforce_pto_command(text,uuid,jsonb)','update workforce.pto_state set waiting_days=(p_data->>''days'')::integer;','update workforce.pto_state set waiting_days=(p_data->>''days'')::integer where singleton;'))v(fn,old,new)loop
  body:=pg_get_functiondef(p.fn::regprocedure);
  if(length(body)-length(replace(body,p.old,'')))<>length(p.old)then raise exception '% is not the version this migration expects',p.fn;end if;
  execute replace(body,p.old,p.new);
 end loop;end$$;
-- ---------- The daily summary of the audit log ----------
-- payroll-audit-anchor emails the count and last hash of the audit log and has the database keep them. It is called like the other scheduled
-- workers. The other jobs keep their behaviour: the dispatcher and the list of allowed names gain one name, the operations list one cadence.
do $$declare body text;was text;begin
 body:=pg_get_functiondef('public.scheduler_dispatch(text)'::regprocedure);
 was:='p_job not in (''dispatch-outbox'',''process-inbound'',''process-stripe-events'',''queue-reminders'',''cleanup-abandoned-attachment'')';
 if(length(body)-length(replace(body,was,'')))<>length(was)then raise exception 'scheduler_dispatch is not the version this migration expects';end if;
 execute replace(body,was,'p_job not in (''dispatch-outbox'',''process-inbound'',''process-stripe-events'',''queue-reminders'',''cleanup-abandoned-attachment'',''payroll-audit-anchor'')');
 body:=pg_get_functiondef('public.operations_scheduler_jobs()'::regprocedure);
 was:='when ''purge-expired-email-payloads'' then interval ''1 day''';
 if(length(body)-length(replace(body,was,'')))<>length(was)or position('payroll-audit-anchor'in body)>0 then raise exception 'operations_scheduler_jobs is not the version this migration expects';end if;
 execute replace(body,was,was||' when ''payroll-audit-anchor'' then interval ''1 day''');
 select pg_get_constraintdef(c.oid)into body from pg_constraint c where c.conrelid='public.scheduler_job_runs'::regclass and c.conname='scheduler_job_runs_job_check';
 if body is distinct from'CHECK ((job = ANY (ARRAY[''dispatch-outbox''::text, ''process-inbound''::text, ''process-stripe-events''::text, ''queue-reminders''::text, ''cleanup-abandoned-attachment''::text, ''reconcile-operational-tasks''::text, ''queue-invoice-reminders''::text])))'then
  raise exception 'scheduler_job_runs is not the version this migration expects';end if;end$$;
alter table public.scheduler_job_runs drop constraint scheduler_job_runs_job_check,
 add constraint scheduler_job_runs_job_check check(job in('dispatch-outbox','process-inbound','process-stripe-events','queue-reminders','cleanup-abandoned-attachment','reconcile-operational-tasks','queue-invoice-reminders','payroll-audit-anchor'));
-- Installed paused: 13:15 UTC, early morning in Denver all year. Someone turns it on when payroll goes live.
do $$begin if exists(select 1 from pg_extension where extname='pg_cron')then
 perform cron.alter_job(cron.schedule('payroll-audit-anchor','15 13 * * *','select public.scheduler_dispatch(''payroll-audit-anchor'')'),active:=false);end if;end$$;
commit;
