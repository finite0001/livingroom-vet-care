-- Names this account uses at its payroll provider, such as column headings and the pay group. Copied by a person from the
-- provider; nothing here has a default. A provider with no saved codes stays "Needs setup" and its file cannot be made.
-- Do not enter Social Security numbers, bank details or passwords here. Runs after 20261224180300 (payroll handoff).
begin;
create table workforce.payroll_codes(
 provider text primary key check(length(provider)between 1 and 150 and provider=lower(btrim(provider))),
 codes jsonb not null check(jsonb_typeof(codes)='object'),
 version integer not null default 1,updated_by uuid not null,updated_at timestamptz not null default now());
alter table workforce.payroll_codes enable row level security;
revoke all on workforce.payroll_codes from public,anon,authenticated,service_role;

create function public.payroll_codes_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare who text;begin
 perform workforce.require_manager(true);
 who:=workforce.payroll_provider();
 return jsonb_build_object('provider',who,'codes',coalesce((select c.codes from workforce.payroll_codes c where c.provider=who),'{}'::jsonb),
  'version',coalesce((select c.version from workforce.payroll_codes c where c.provider=who),0));end$$;

-- Saves the whole set. The version makes a repeated or stale save fail instead of overwriting someone else's change.
create function public.payroll_codes_save(p_provider text,p_codes jsonb,p_version integer)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();who text;begin
 perform workforce.require_manager(true);
 perform 1 from public.profiles order by id for update;
 perform pg_advisory_xact_lock(hashtextextended('workforce-time',0));
 who:=workforce.payroll_provider();
 if who is null then raise exception 'Payroll provider needs setup';end if;
 if who is distinct from lower(btrim(p_provider))then raise exception 'Payroll provider changed; refresh before saving'using errcode='PT409';end if;
 if p_codes is null or p_version is null or jsonb_typeof(p_codes)<>'object'or length(p_codes::text)>5000 then raise exception 'Invalid request';end if;
 if exists(select 1 from jsonb_each(p_codes)e where e.key!~'^[a-z][a-z_]{0,39}$'or jsonb_typeof(e.value)<>'string'
  or length(e.value#>>'{}')not between 1 and 100 or e.value#>>'{}'<>btrim(e.value#>>'{}')or e.value#>>'{}'~'[[:cntrl:]]')then raise exception 'Use names of 1 to 100 characters';end if;
 if exists(select 1 from jsonb_each_text(p_codes)e where e.value~'^\d{3}[- ]?\d{2}[- ]?\d{4}$')then raise exception 'That looks like a Social Security number. Enter the name your payroll provider shows';end if;
 if p_version=0 then insert into workforce.payroll_codes(provider,codes,updated_by)values(who,p_codes,a)on conflict(provider)do nothing;
 else update workforce.payroll_codes set codes=p_codes,version=version+1,updated_by=a,updated_at=now()where provider=who and version=p_version;end if;
 if not found then raise exception 'Provider setup changed; refresh before saving'using errcode='PT409';end if;
 insert into workforce.audit(actor,action,subject,details)values(a,'payroll:codes',a,jsonb_build_object('provider',who,'codes',p_codes));
 return public.payroll_codes_read();end$$;

revoke all on function public.payroll_codes_read(),public.payroll_codes_save(text,jsonb,integer)from public,anon,authenticated,service_role;
grant execute on function public.payroll_codes_read(),public.payroll_codes_save(text,jsonb,integer)to authenticated;
commit;
