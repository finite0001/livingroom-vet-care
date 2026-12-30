#!/usr/bin/env python3
"""Shared disposable PostgreSQL harness for workforce and payroll checks; synthetic identities, no hosted access."""
import json
import pathlib
import subprocess
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
ROOT = pathlib.Path(__file__).resolve().parents[2]
A='11111111-1111-4111-8111-111111111111'
B='22222222-2222-4222-8222-222222222222'
C='33333333-3333-4333-8333-333333333333'
# The clinic's own database image, for the extension PostgREST loads for every request: an update or delete without a WHERE is refused.
IMAGE='public.ecr.aws/supabase/postgres:17.6.1.171'
PSQL=['-XqAt','-h','127.0.0.1','-U','supabase_admin','-d','clinic','-v','ON_ERROR_STOP=1']
name='lrv-workforce-'+uuid.uuid4().hex[:12]
MIGRATIONS=ROOT/'supabase/migrations'
def run(sql, actor=None, role=None, error=None, aal='aal2'):
    prefix="set statement_timeout='10s';set lock_timeout='5s';"
    if actor: prefix += "set request.jwt.claim.sub='"+actor+"';set request.jwt.claims='"+json.dumps({'sub':actor,'aal':aal})+"';"
    if role: prefix += "load 'safeupdate';set role "+role+';'
    p=subprocess.run(['docker','exec','-i',name,'psql',*PSQL],input=prefix+sql,text=True,capture_output=True,timeout=20)
    if error:
        assert p.returncode and error in p.stderr, p.stderr
        return ''
    assert p.returncode==0,p.stderr
    return p.stdout.strip()
def cmd(action,data,id=None,actor=A,error=None):
    identity=id or str(uuid.uuid4())
    payload=json.dumps(data).replace("'","''")
    return run(f"select public.workforce_command('{action}','{identity}','{payload}'::jsonb);",actor,'authenticated',error)
def sign_tax_year(*years):
    """A synthetic two-person sign-off for each tax year, so a payroll can be frozen. No real review stands behind it."""
    for y in years:
        run(f"insert into workforce.law_reviews(id,key,year,result,tables_version,reviewed_by)values(gen_random_uuid(),'synthetic.value',{y},'UNCHANGED','SYNTHETIC-1','{A}');"
            f"insert into workforce.law_year_signoffs(id,year,tables_version,keys,role,signed_by)select gen_random_uuid(),{y},'SYNTHETIC-1',array['synthetic.value'],'CLINIC',s from unnest(array['{A}','{C}']::uuid[])s;")
def between(file,first,last):
    """One part of an earlier migration, from the text `first` up to, not including, the text `last`."""
    path,=MIGRATIONS.glob(file+'_*.sql');text=path.read_text();at=text.index(first);return text[at:text.index(last,at)]
def scheduler_sql():
    """The clinic's scheduled-worker objects as the migrations before payroll leave them, cut from those migrations. Only what they lean on is a stand-in."""
    return '\n'.join((
      """create or replace function public.operations_run_immutable()returns trigger language plpgsql as $$begin raise exception 'Scheduler run evidence is append-only'using errcode='23514';end$$;
      create or replace function public.operations_require_admin()returns uuid language plpgsql stable as $$begin return null;end$$;
      create table public.operational_reconciliation_runs(run_id uuid primary key,requested_limit integer);
      create table public.operational_reconciliation_policy(version integer,enabled boolean);create table public.invoice_reminder_policies(version integer,definition jsonb);""",
      between('20260922120000','create table public.scheduler_job_runs (','-- 6. The timetable.'),
      between('20260930130000','create or replace function public.scheduler_dispatch','-- The purge functions authorize'),
      between('20261014154223','-- Transport evidence remains distinct','create function public.read_operational_reconciliation_status'),
      between('20261015235157','create function public.scheduler_dispatch_invoice_reminders','do $$declare job_id bigint'),
      between('20261224167000','alter table public.scheduler_job_results','revoke all on function public.mark_message_handled')))
def start(signed=(2025,2026,2027,2028)):
    """Create the synthetic auth/profile/clock fixture and apply the workforce and payroll migrations in order."""
    subprocess.run(['docker','run','--rm','-d','--name',name,'-e','POSTGRES_PASSWORD=synthetic','-e','PGPASSWORD=synthetic',IMAGE],check=True,capture_output=True)
    # A new, empty database in it, so only what is created below exists. The API roles are the image's own.
    for _ in range(240):
        p=subprocess.run(['docker','exec',name,'psql','-h','127.0.0.1','-U','supabase_admin','-d','postgres','-c','create database clinic template template0'],capture_output=True)
        if p.returncode==0: break
        time.sleep(.5)
    run('''create schema auth;create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);alter table storage.objects enable row level security;grant usage on schema storage to authenticated,anon;grant select,insert,update,delete on storage.objects to authenticated,anon;create policy fixture_wide_storage on storage.objects for all to authenticated,anon using(true)with check(true);
      create function auth.uid()returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function auth.jwt()returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
      grant usage on schema auth to authenticated,anon;grant execute on function auth.uid(),auth.jwt()to authenticated,anon;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz);
      create table public.profiles(id uuid primary key,full_name text,is_active boolean,is_on_duty boolean default false);
      create function public.is_active_staff(a uuid)returns boolean language sql as $$select exists(select 1 from public.profiles where id=a and is_active)$$;
      create function public.has_role(a uuid,r text)returns boolean language sql as $$select a='11111111-1111-4111-8111-111111111111'::uuid and r='ADMIN'$$;
      create table public.time_entries(id uuid primary key default gen_random_uuid(),staff_id uuid references public.profiles,clock_in_at timestamptz,clock_out_at timestamptz,note text,created_at timestamptz default now());''')
    run(f"insert into public.profiles values('{A}','Admin',true,false),('{B}','Employee',true,false),('{C}','Other',true,false);")
    run(scheduler_sql())
    for path in sorted([*MIGRATIONS.glob('20261223*.sql'),*MIGRATIONS.glob('2026122718*.sql')]): run(path.read_text())
    sign_tax_year(*signed)
def stop():
    subprocess.run(['docker','rm','-f',name],capture_output=True)
