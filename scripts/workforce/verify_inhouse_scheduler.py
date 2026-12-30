#!/usr/bin/env python3
"""The daily audit summary is called like the other scheduled workers and is installed switched off. Disposable Supabase PostgreSQL with
its real pg_cron, pg_net and Vault; the only address called is this container itself, where nothing listens."""
import json
import subprocess
import time
import uuid
from harness import between,scheduler_sql
name='lrv-scheduler-'+uuid.uuid4().hex[:12];IMAGE='public.ecr.aws/supabase/postgres:17.6.1.171'
JOB='payroll-audit-anchor';OTHERS=('dispatch-outbox','process-inbound','process-stripe-events','queue-reminders','cleanup-abandoned-attachment');checks=[];done=checks.append
def run(sql,error=None):
    p=subprocess.run(['docker','exec','-i',name,'psql','-XqAt','-U','supabase_admin','-d','postgres','-h','127.0.0.1','-v','ON_ERROR_STOP=1'],input=sql,text=True,capture_output=True,timeout=60)
    if error: assert p.returncode and error in p.stderr,p.stderr;return ''
    assert p.returncode==0,p.stderr;return p.stdout.strip()
ask=lambda job:json.loads(run(f"select public.scheduler_dispatch('{job}');"))
receipts=lambda job:int(run(f"select count(*)from public.scheduler_job_runs where job='{job}';"))
try:
    subprocess.run(['docker','run','--rm','-d','--name',name,'-e','POSTGRES_PASSWORD=synthetic','-e','PGPASSWORD=synthetic',IMAGE],check=True,capture_output=True)
    for _ in range(120):
        if subprocess.run(['docker','exec',name,'psql','-U','supabase_admin','-d','postgres','-h','127.0.0.1','-c','select 1'],capture_output=True).returncode==0: break
        time.sleep(.5)
    run("create extension if not exists pg_cron;create extension if not exists pg_net;create extension if not exists supabase_vault;");run(scheduler_sql())
    for job in OTHERS: run(f"select cron.schedule('{job}','0 0 1 1 *','select 1');")
    cron="select string_agg(to_jsonb(j)::text,'|'order by jobid)from cron.job j where jobname<>'payroll-audit-anchor';"
    unset={job:{k:v for k,v in ask(job).items() if k!='run_id'} for job in OTHERS};before=run(cron)
    run(f"select public.scheduler_dispatch('{JOB}');",'Unknown scheduler job')
    part='begin;\n'+between('20261224181900','-- ---------- The daily summary of the audit log','\ncommit;')+'\ncommit;';run(part)

    assert run(cron)==before and json.loads(run(f"select jsonb_build_array(schedule,command,active)from cron.job where jobname='{JOB}';"))==['15 13 * * *',f"select public.scheduler_dispatch('{JOB}')",False]
    run(part,'is not the version this migration expects');done('the job is on the timetable once a day, switched off, and no other job changed')
    assert {job:{k:v for k,v in ask(job).items() if k!='run_id'} for job in OTHERS}==unset and ask(JOB)['outcome']=='configuration_missing' and ask('reconcile-operational-tasks')['outcome']=='disabled'
    run("select public.scheduler_dispatch('something-else');",'Unknown scheduler job');run("insert into public.scheduler_job_runs(job,url_path)values('something-else','/');",'scheduler_job_runs_job_check');done('without its settings each worker says so, and unknown names are still refused')

    run("select vault.create_secret('http://127.0.0.1:9','project_url');select vault.create_secret('synthetic-worker-key','scheduler_worker_key');")
    for job in (*OTHERS,JOB):
        had=receipts(job);got=ask(job);assert got['outcome']=='dispatched' and got['request_id'] and receipts(job)==had+1 and run(f"select url_path from public.scheduler_job_runs where id='{got['run_id']}';")=='/functions/v1/'+job
    listed={j['job']:j['cadence_seconds'] for j in json.loads(run('select public.operations_scheduler_jobs();'))['jobs']}
    assert listed[JOB]==86400 and [listed[j] for j in OTHERS]==[60,60,60,900,1800],listed
    for role in ('anon','authenticated','service_role'): run(f"set role {role};select public.scheduler_dispatch('{JOB}');",'permission denied')
    done('every worker is still called at its own address, and the summary is listed as daily')

    # Both are due every second here. The other worker runs; the summary, still switched off, does not.
    run(f"select cron.alter_job(jobid,schedule:='1 second',command:='select public.scheduler_dispatch('''||jobname||''')')from cron.job where jobname in('{JOB}','process-inbound');");had,other=receipts(JOB),receipts('process-inbound')
    for _ in range(60):
        if receipts('process-inbound')>=other+3: break
        time.sleep(.5)
    assert receipts('process-inbound')>=other+3 and receipts(JOB)==had and run(f"select count(*)from cron.job_run_details d join cron.job j using(jobid)where j.jobname='{JOB}';")=='0'
    run(f"select cron.alter_job(jobid,active:=true)from cron.job where jobname='{JOB}';")
    for _ in range(60):
        if receipts(JOB)>had: break
        time.sleep(.5)
    assert receipts(JOB)>had;done('the summary does not run until someone switches it on')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    subprocess.run(['docker','rm','-f',name],capture_output=True)
