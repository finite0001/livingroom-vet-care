-- In-house payroll, part 8: read-only access for an outside auditor, such as the accountant.
-- An auditor is a signed-in account with a dated grant. It is not a staff role: every staff command starts with
-- workforce.actor(), which refuses anyone who is not active staff, and an active staff account cannot hold or use a grant.
-- So an auditor can read through auditor_read and can write nothing. Every read is logged.
-- Social Security and bank numbers appear as their last four digits only. The employer's own federal and state account numbers
-- appear only when the administrator switched that on for the grant. Every read needs a two-step sign-in.
-- A read refused to someone who has, or had, a grant is logged too: ended access, no second step, or something their grant leaves out. The refusal is
-- then an answer ({code, message, hint} with status 403) and not a raised error, because an error would undo the log entry.
-- Nobody is granted access by this migration. Runs after 20261224181100 (audit chain).
begin;
create table workforce.auditor_grants(
 id uuid primary key,auditor_id uuid not null,note text not null default''check(length(note)<=300),
 show_account_numbers boolean not null default false,
 expires_at timestamptz not null,granted_by uuid not null,granted_at timestamptz not null default now(),revoked_by uuid,revoked_at timestamptz,
 check(expires_at>granted_at and expires_at<=granted_at+interval'400 days'),check((revoked_by is null)=(revoked_at is null)),check(auditor_id<>granted_by));
create index auditor_grants_auditor on workforce.auditor_grants(auditor_id,expires_at);
create table workforce.auditor_access_log(
 id bigint generated always as identity primary key,auditor_id uuid not null,grant_id uuid not null references workforce.auditor_grants(id),
 resource text not null,params jsonb not null default'{}',outcome text not null default'READ'check(outcome in('READ','REFUSED_EXPIRED','REFUSED_REVOKED','REFUSED_TWO_STEP','REFUSED_NOT_INCLUDED')),accessed_at timestamptz not null default now());
create index auditor_access_log_time on workforce.auditor_access_log(accessed_at);
do $$declare n text;begin foreach n in array array['auditor_grants','auditor_access_log']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_appended()',n||'_no_truncate',n);
end loop;end$$;
-- A grant can be revoked once. Nothing else about it changes.
create function workforce.keep_auditor_grant()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if tg_op='UPDATE'and old.revoked_at is null and new.revoked_at is not null and to_jsonb(new)-'revoked_at'-'revoked_by'=to_jsonb(old)-'revoked_at'-'revoked_by'then return new;end if;
 raise exception 'Payroll records are permanent; add a correcting record instead'using errcode='PT409';end$$;
create trigger auditor_grants_permanent before update or delete on workforce.auditor_grants for each row execute function workforce.keep_auditor_grant();
create trigger auditor_access_log_permanent before update or delete on workforce.auditor_access_log for each row execute function workforce.keep_appended();

-- The caller's current grant, or a refusal.
create function workforce.auditor()returns uuid language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=auth.uid();g uuid;begin
 if a is null then raise exception 'Auditor access required'using errcode='42501';end if;
 if public.is_active_staff(a)then raise exception 'Auditor access is separate from staff access'using errcode='42501';end if;
 select x.id into g from workforce.auditor_grants x where x.auditor_id=a and x.revoked_at is null and now()<x.expires_at order by x.expires_at desc limit 1;
 if g is null then raise exception 'Auditor access required'using errcode='42501';end if;
 perform workforce.require_two_step();
 return g;end$$;

-- Logs a refused read and gives the answer to send back. Null for someone who never had a grant: they are refused by workforce.auditor(), unlogged.
create function workforce.refuse_auditor(p_auditor uuid,p_two_step boolean,p_resource text,p_params jsonb,p_included boolean default true)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare g workforce.auditor_grants;why text;begin
 if p_auditor is null or public.is_active_staff(p_auditor)then return null;end if;
 select * into g from workforce.auditor_grants x where x.auditor_id=p_auditor order by(x.revoked_at is null and now()<x.expires_at)desc,(x.revoked_at is null)desc,x.granted_at desc limit 1;
 if g.id is null then return null;end if;
 why:=case when g.revoked_at is not null then'REFUSED_REVOKED'when now()>=g.expires_at then'REFUSED_EXPIRED'when not p_two_step then'REFUSED_TWO_STEP'when not p_included then'REFUSED_NOT_INCLUDED'end;
 if why is null then return null;end if;
 insert into workforce.auditor_access_log(auditor_id,grant_id,resource,params,outcome)values(p_auditor,g.id,left(coalesce(p_resource,'unknown'),40),case when length(p_params::text)<=2000 then p_params else'{}'::jsonb end,why);
 perform set_config('response.status','403',true);
 return jsonb_build_object('code','42501','message',case why when'REFUSED_TWO_STEP'then'Two-step sign-in required'when'REFUSED_NOT_INCLUDED'then'Your access does not include the employer''s account numbers'else'Auditor access required'end,
  'details',null,'hint',case why when'REFUSED_TWO_STEP'then'TWO_STEP_REQUIRED'end);end$$;
-- Whether the caller used a second step, without raising.
create function workforce.used_two_step(p_aal text)returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_two_step(p_aal);return true;exception when insufficient_privilege then return false;end$$;

-- The account that signs in with an email address. Only a confirmed address counts, so nobody can wait under someone else's. Null for none.
create function workforce.account_by_email(p_email text)returns uuid language plpgsql stable security definer set search_path=pg_catalog as $$
declare found uuid[];begin
 select array_agg(u.id)into found from auth.users u where lower(u.email)=lower(btrim(p_email))and u.email_confirmed_at is not null and u.deleted_at is null;
 return case when cardinality(found)=1 then found[1]end;end$$;

-- Administrators give and end auditor access. Actions: grant (auditor_email or auditor_id, expires_at, note, show_account_numbers), revoke.
-- A grant cannot be changed: to switch the account numbers on or off, revoke it and make another.
create function public.payroll_auditor_command(p_action text,p_id uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();g workforce.auditor_grants;who uuid;ends timestamptz;shows boolean;begin
 if not public.has_role(a,'ADMIN')then raise exception 'Administrator required'using errcode='42501';end if;
 perform workforce.require_two_step();
 if p_id is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>2000 then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into g from workforce.auditor_grants where id=p_id;
 if p_action='grant'then
  if num_nonnulls(p_data->>'auditor_email',p_data->>'auditor_id')>1 then raise exception 'Invalid request'using errcode='23514';end if;
  if p_data->>'auditor_email'is not null then
   who:=workforce.account_by_email(p_data->>'auditor_email');
   if who is null then raise exception 'No account with that email. Ask them to create one first.'using errcode='23514';end if;
  else begin who:=(p_data->>'auditor_id')::uuid;exception when others then who:=null;end;end if;
  ends:=workforce.moment(p_data->>'expires_at');
  if p_data?'show_account_numbers'and jsonb_typeof(p_data->'show_account_numbers')<>'boolean'then raise exception 'Invalid request'using errcode='23514';end if;
  shows:=coalesce((p_data->>'show_account_numbers')::boolean,false);
  if who is null or ends is null then raise exception 'Choose the auditor''s account and an end date'using errcode='23514';end if;
  if g.id is not null then
   if g.granted_by<>a or g.auditor_id<>who or g.expires_at<>ends or g.show_account_numbers<>shows then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
   return jsonb_build_object('id',p_id,'action',p_action);end if;
  if who=a or public.is_active_staff(who)then raise exception 'Staff accounts cannot be auditors'using errcode='23514';end if;
  if ends<=now()or ends>now()+interval'400 days'then raise exception 'Choose an end date within the next 400 days'using errcode='23514';end if;
  insert into workforce.auditor_grants(id,auditor_id,note,show_account_numbers,expires_at,granted_by)values(p_id,who,coalesce(p_data->>'note',''),shows,ends,a);
  insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:auditor_grant',who,jsonb_build_object('grant_id',p_id,'expires_at',ends,'show_account_numbers',shows));
 elsif p_action='revoke'then
  if g.id is null then raise exception 'Record not found'using errcode='23514';end if;
  if g.revoked_at is null then
   update workforce.auditor_grants set revoked_at=now(),revoked_by=a where id=p_id;
   insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:auditor_revoke',g.auditor_id,jsonb_build_object('grant_id',p_id));
  end if;
 else raise exception 'Unknown action'using errcode='23514';end if;
 return jsonb_build_object('id',p_id,'action',p_action);end$$;
-- Administrators and pay managers see who has access and what was read.
create function public.payroll_auditor_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();begin
 if not public.has_role(a,'ADMIN')and not workforce.can_manage(a,true)then raise exception 'Assigned manager access required'using errcode='42501';end if;
 perform workforce.require_two_step();
 return jsonb_build_object(
  'grants',(select coalesce(jsonb_agg((to_jsonb(g)-'granted_by'-'revoked_by')||jsonb_build_object('granted_by',s.full_name,'auditor_email',(select u.email from auth.users u where u.id=g.auditor_id),'active',g.revoked_at is null and now()<g.expires_at)order by g.granted_at desc,g.id),'[]')
   from workforce.auditor_grants g left join public.profiles s on s.id=g.granted_by),
  'reads',(select coalesce(jsonb_agg(to_jsonb(l)order by l.id desc),'[]')from(select * from workforce.auditor_access_log order by id desc limit 500)l));end$$;

-- The auditor's only door. p_resource: runs, approvals, stubs, liabilities, deposits, filings, payment_files, accounting_postings (each needs params.year, a payday
-- or period year). filings and deposits carry the recorded figures or their hash. payment_files says who made each file, its hash, and whether it
-- was sent, replaced or voided, never what is in it. Also audit (params.filters, before, limit), audit_verify, or employer_accounts when the grant allows it.
create function public.auditor_read(p_resource text,p_params jsonb default'{}')returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare g uuid;a uuid:=auth.uid();y integer;result jsonb;begin
 result:=workforce.refuse_auditor(a,workforce.used_two_step(auth.jwt()->>'aal'),p_resource,p_params,
  p_resource is distinct from'employer_accounts'or exists(select 1 from workforce.auditor_grants x where x.auditor_id=a and x.revoked_at is null and now()<x.expires_at and x.show_account_numbers));
 if result is not null then return result;end if;
 g:=workforce.auditor();
 if p_resource is null or p_params is null or jsonb_typeof(p_params)<>'object'or length(p_params::text)>2000
  or p_resource not in('runs','approvals','stubs','liabilities','deposits','filings','payment_files','accounting_postings','audit','audit_verify','employer_accounts')then raise exception 'Invalid request'using errcode='23514';end if;
 if p_resource not in('audit','audit_verify','employer_accounts')then
  begin y:=(p_params->>'year')::integer;exception when others then y:=null;end;
  if y is null then raise exception 'Choose a year'using errcode='23514';end if;
 end if;
 -- The grant that shows account numbers may not be the one that ends last.
 if p_resource='employer_accounts'then select x.id into g from workforce.auditor_grants x where x.auditor_id=a and x.revoked_at is null and now()<x.expires_at and x.show_account_numbers order by x.expires_at desc limit 1;end if;
 insert into workforce.auditor_access_log(auditor_id,grant_id,resource,params)values(a,g,p_resource,p_params);
 case p_resource
 when'runs'then
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'kind',q.kind,'corrects_run_id',q.corrects_run_id,'payment_started',workforce.payment_started(q.id),'period_id',q.period_id,'version',q.version,'content_hash',q.content_hash,'reason',q.reason,'frozen_at',q.created_at,'frozen_by',s.full_name,
    'approved',exists(select 1 from workforce.payroll_approvals x where x.run_id=q.id),'superseded',workforce.superseded(q.id),'content',q.content)order by q.content->>'payday'desc,q.period_id,q.version desc),'[]')
   into result from workforce.payroll_runs q left join public.profiles s on s.id=q.created_by where left(q.content->>'payday',4)=y::text;
 when'approvals'then
  select coalesce(jsonb_agg(jsonb_build_object('run_id',x.run_id,'kind',q.kind,'period_id',x.period_id,'version',q.version,'payday',q.content->'payday','content_hash',x.content_hash,'rule',x.rule,'approved_at',x.approved_at,
    'frozen_by',f.full_name,'approved_by',p.full_name,
    'reversal',(select jsonb_build_object('id',r.id,'reason',r.reason,'recorded_at',r.recorded_at,'recorded_by',w.full_name)from workforce.payroll_reversals r left join public.profiles w on w.id=r.recorded_by where r.run_id=x.run_id),
    'current',rv.id is null,'reversed_by',rw.full_name,'reversed_at',rv.recorded_at)
    order by x.approved_at desc,x.run_id),'[]')
   into result from workforce.payroll_approvals x join workforce.payroll_runs q on q.id=x.run_id left join public.profiles f on f.id=x.frozen_by left join public.profiles p on p.id=x.approved_by
   left join workforce.payroll_reversals rv on rv.run_id=x.run_id left join public.profiles rw on rw.id=rv.recorded_by
   where left(q.content->>'payday',4)=y::text;
 when'stubs'then
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'run_id',t.run_id,'staff_id',t.staff_id,'name',s.full_name,'payday',t.payday,'superseded',workforce.superseded(t.run_id),'correction_role',t.correction_role,'corrects_stub_id',t.corrects_stub_id,'content_sha256',t.content_sha256,
    'ssn_last_four',(select v.last_four from workforce.sensitive_values v where v.staff_id=t.staff_id and v.field='SSN'order by v.seq desc limit 1),
    'bank_last_four',(select v.last_four from workforce.sensitive_values v where v.staff_id=t.staff_id and v.field='BANK_ACCOUNT'order by v.seq desc limit 1),
    'content',t.content)order by t.payday desc,s.full_name,t.id),'[]')
   into result from workforce.paystubs t join public.profiles s on s.id=t.staff_id where t.payday_year=y;
 when'liabilities'then
  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'run_id',l.run_id,'agency',l.agency,'payday',l.payday,'return_period_end',l.return_period_end,'cents',l.cents,'superseded',workforce.superseded(l.run_id),'content',l.content)order by l.payday desc,l.agency),'[]')
   into result from workforce.liabilities l where l.payday_year=y;
 when'deposits'then
  select coalesce(jsonb_agg((to_jsonb(d)-'recorded_by')||jsonb_build_object('recorded_by',s.full_name,'reversed',exists(select 1 from workforce.tax_deposits r where r.reverses_id=d.id))order by d.period_end desc,d.agency,d.recorded_at,d.id),'[]')
   into result from workforce.tax_deposits d left join public.profiles s on s.id=d.recorded_by where extract(year from d.period_end)=y;
 when'filings'then
  select coalesce(jsonb_agg((to_jsonb(f)-'recorded_by')||jsonb_build_object('recorded_by',s.full_name,'reversed',exists(select 1 from workforce.tax_filings r where r.reverses_id=f.id))order by f.period_end desc,f.agency,f.form,f.recorded_at,f.id),'[]')
   into result from workforce.tax_filings f left join public.profiles s on s.id=f.recorded_by where extract(year from f.period_end)=y;
 when'payment_files'then
  select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'kind',f.kind,'run_id',f.run_id,'payday',q.content->'payday','period',f.period,'file_name',f.file_name,'sha256',f.sha256,'batch_hash',f.batch_hash,'draft',f.draft,'resend',f.resend,
    'replaces_id',f.replaces_id,'replace_reason',f.replace_reason,'made_by',m.full_name,'made_at',f.created_at,'status',workforce.file_status(f.id),'sent_on',t.sent_on,'sent_by',b.full_name,'sent_at',t.sent_at,'void_reason',v.reason,'voided_by',w.full_name,'voided_at',v.voided_at)
    order by f.created_at desc,f.id),'[]')
   into result from workforce.payroll_files f left join workforce.payroll_runs q on q.id=f.run_id left join workforce.payroll_file_sends t on t.file_id=f.id left join workforce.payroll_file_voids v on v.file_id=f.id
    left join public.profiles m on m.id=f.created_by left join public.profiles b on b.id=t.sent_by left join public.profiles w on w.id=v.voided_by where left(coalesce(q.content->>'payday',f.period),4)=y::text;
 when'accounting_postings'then result:=workforce.posting_rows(null,null,y);
 when'employer_accounts'then
  select coalesce(jsonb_agg(jsonb_build_object('version',v.version,'effective_from',v.effective_from,'ein',v.ein,'co_withholding_account',v.co_withholding_account,'co_ui_account',v.co_ui_account,
    'co_famli_account',v.co_famli_account)order by v.version desc),'[]')into result from workforce.employer_tax_versions v;
 when'audit'then
  begin result:=workforce.audit_page(p_params->'filters',(p_params->>'before')::bigint,(p_params->>'limit')::integer);
  exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'Invalid request'using errcode='23514';end;
 else result:=workforce.audit_verify();end case;
 return jsonb_build_object('resource',p_resource,'data',result);end$$;

revoke all on function workforce.keep_auditor_grant(),workforce.auditor(),workforce.refuse_auditor(uuid,boolean,text,jsonb,boolean),workforce.used_two_step(text),workforce.account_by_email(text)from public,anon,authenticated,service_role;
revoke all on function public.payroll_auditor_command(text,uuid,jsonb),public.payroll_auditor_read(),public.auditor_read(text,jsonb)from public,anon,authenticated,service_role;
grant execute on function public.payroll_auditor_command(text,uuid,jsonb),public.payroll_auditor_read(),public.auditor_read(text,jsonb)to authenticated;
commit;
