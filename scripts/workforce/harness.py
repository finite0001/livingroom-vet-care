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
name='lrv-workforce-'+uuid.uuid4().hex[:12]
MIGRATIONS=ROOT/'supabase/migrations'
def run(sql, actor=None, role=None, error=None):
    prefix="set statement_timeout='10s';set lock_timeout='5s';"
    if actor: prefix += "set request.jwt.claim.sub='"+actor+"';"
    if role: prefix += 'set role '+role+';'
    p=subprocess.run(['docker','exec','-i',name,'psql','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1'],input=prefix+sql,text=True,capture_output=True,timeout=20)
    if error:
        assert p.returncode and error in p.stderr, p.stderr
        return ''
    assert p.returncode==0,p.stderr
    return p.stdout.strip()
def cmd(action,data,id=None,actor=A,error=None):
    identity=id or str(uuid.uuid4())
    payload=json.dumps(data).replace("'","''")
    return run(f"select public.workforce_command('{action}','{identity}','{payload}'::jsonb);",actor,'authenticated',error)
def start():
    """Create the synthetic auth/profile/clock fixture and apply the workforce and payroll migrations in order."""
    subprocess.run(['docker','run','--rm','-d','--name',name,'-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:17-alpine'],check=True,capture_output=True)
    for _ in range(80):
        p=subprocess.run(['docker','exec',name,'pg_isready','-h','127.0.0.1','-U','postgres'],capture_output=True)
        if p.returncode==0: break
        time.sleep(.1)
    run('''create role anon;create role authenticated;create role service_role;create schema auth;create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);alter table storage.objects enable row level security;grant usage on schema storage to authenticated,anon;grant select,insert,update,delete on storage.objects to authenticated,anon;create policy fixture_wide_storage on storage.objects for all to authenticated,anon using(true)with check(true);
      create function auth.uid()returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated,anon;grant execute on function auth.uid()to authenticated,anon;
      create table public.profiles(id uuid primary key,full_name text,is_active boolean,is_on_duty boolean default false);
      create function public.is_active_staff(a uuid)returns boolean language sql as $$select exists(select 1 from public.profiles where id=a and is_active)$$;
      create function public.has_role(a uuid,r text)returns boolean language sql as $$select a='11111111-1111-4111-8111-111111111111'::uuid and r='ADMIN'$$;
      create table public.time_entries(id uuid primary key default gen_random_uuid(),staff_id uuid references public.profiles,clock_in_at timestamptz,clock_out_at timestamptz,note text,created_at timestamptz default now());''')
    run(f"insert into public.profiles values('{A}','Admin',true,false),('{B}','Employee',true,false),('{C}','Other',true,false);")
    for path in sorted([*MIGRATIONS.glob('20261223*.sql'),*MIGRATIONS.glob('2026122418*.sql')]): run(path.read_text())
def stop():
    subprocess.run(['docker','rm','-f',name],capture_output=True)
