#!/usr/bin/env python3
"""Time, leave, pay and benefits checks against a disposable database."""
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from harness import A,B,C,cmd,run,start,stop
try:
    start()
    cmd('access',{'time_manager':True,'pay_manager':True},A)
    cmd('settings',{'version':1,'workweek_start':1,'weekly_hours':40,'daily_hours':None,'auto_close_hours':None,'late_grace_minutes':5,'payroll_provider':None})
    cmd('settings',{'version':1},error='Settings changed')
    cmd('access',{'time_manager':True,'pay_manager':True},C,actor=B,error='Administrator required')
    cmd('holiday',{'day':'2026-12-25','label':'Holiday','closed':True,'paid_hours':0},actor=B,error='Assigned manager')
    for role in ['anon','authenticated']:
        run('select * from workforce.leave_ledger;',B,role,'permission denied')
    run("select public.workforce_read('2026-01-01','2026-12-31');",role='anon',error='permission denied')
    cmd('policy',{'kind':'PTO','monthly_hours':8,'cap_hours':100,'allow_negative':False,'effective_from':'2026-01-01'})
    cmd('enroll',{'staff_id':B,'kind':'PTO','hours':16,'enrolled_on':'2026-01-01'})
    adjustment=str(uuid.uuid4());adjustment_data={'staff_id':B,'kind':'PTO','hours':1,'reason':'Retry check'}
    cmd('adjust_balance',adjustment_data,adjustment);cmd('adjust_balance',adjustment_data,adjustment)
    assert run(f"select sum(hours)from workforce.leave_ledger where staff_id='{B}'and kind='PTO';")=='17'
    cmd('adjust_balance',{**adjustment_data,'hours':2},adjustment,error='already used')
    cmd('adjust_balance',{'staff_id':B,'kind':'PTO','hours':-1,'reason':'Restore synthetic opening balance'})
    rid=str(uuid.uuid4())
    cmd('request_leave',{'kind':'PTO','starts_on':'2026-12-01','ends_on':'2026-12-01','hours':8,'reason':'private note'},rid,B)
    cmd('decide_leave',{'version':1,'decision':'APPROVED'},rid,actor=C,error='Assigned manager')
    cmd('decide_leave',{'version':1,'decision':'APPROVED'},rid)
    assert run(f"select sum(hours)from workforce.leave_ledger where staff_id='{B}';")=='8'
    cmd('decide_leave',{'version':1,'decision':'APPROVED'},rid,error='Request changed')
    peer=json.loads(run("select public.workforce_read('2026-12-01','2026-12-31');",C,'authenticated'))
    assert len(peer['off'])==1 and peer['requests']==[] and peer['balances']==[]
    assert 'private note' not in json.dumps(peer)
    cmd('decide_leave',{'version':2,'decision':'CANCELLED'},rid,B)
    assert run(f"select sum(hours)from workforce.leave_ledger where staff_id='{B}';")=='16'
    # Two approvals competing for the same balance serialize and only one succeeds.
    rids=[str(uuid.uuid4()),str(uuid.uuid4())]
    for n,r in enumerate(rids):cmd('request_leave',{'kind':'PTO','starts_on':f'2026-12-0{n+3}','ends_on':f'2026-12-0{n+3}','hours':12,'reason':''},r,B)
    def approve(r):
        try:cmd('decide_leave',{'version':1,'decision':'APPROVED'},r);return True
        except AssertionError as e:assert 'Insufficient leave' in str(e);return False
    with ThreadPoolExecutor(2)as pool: assert sum(pool.map(approve,rids))==1
    run("select workforce.run_jobs('2026-03-01');")
    before=run('select count(*)from workforce.leave_ledger;')
    run("select workforce.run_jobs('2026-03-01');")
    assert run('select count(*)from workforce.leave_ledger;')==before
    # A cap receipt must not later backfill the same capped month after a debit.
    cmd('policy',{'kind':'SICK','monthly_hours':8,'cap_hours':8,'allow_negative':False,'effective_from':'2026-01-01'})
    cmd('enroll',{'staff_id':B,'kind':'SICK','hours':8,'enrolled_on':'2026-01-01'})
    run("select workforce.run_jobs('2026-02-01');")
    cmd('adjust_balance',{'staff_id':B,'kind':'SICK','hours':-4,'reason':'Used earlier leave'})
    run("select workforce.run_jobs('2026-02-01');")
    assert run("select sum(hours)from workforce.leave_ledger where kind='SICK';")=='4'
    # Closing a period prevents all existing write routes from mutating frozen entries.
    eid=str(uuid.uuid4());pid=str(uuid.uuid4())
    run(f"insert into public.time_entries(id,staff_id,clock_in_at,clock_out_at)values('{eid}','{B}','2026-04-01T15:00Z','2026-04-01T23:00Z');")
    cmd('period',{'starts_on':'2026-04-01','ends_on':'2026-04-15'},pid)
    cmd('submit_time',{},pid,B);cmd('approve_time',{'staff_id':B},pid);cmd('close_period',{},pid)
    run(f"update public.time_entries set note='legacy correction',clock_out_at=clock_out_at+interval'1 hour'where id='{eid}';")
    frozen=json.loads(run(f"select time_snapshot from workforce.periods where id='{pid}';"))
    assert frozen[0]['clock_out_at'].startswith('2026-04-01T23:00:00')
    def people(action,data,id=None,actor=A,error=None):
        identity=id or str(uuid.uuid4());payload=json.dumps(data).replace("'","''")
        return run(f"select public.people_command('{action}','{identity}','{payload}'::jsonb);",actor,'authenticated',error)
    people('payroll',{},pid,error='Add effective pay rates')
    people('rate',{'staff_id':B,'effective_on':'2026-01-01','amount_cents':2500,'basis':'HOURLY','reason':'Opening rate'})
    bonus_id=str(uuid.uuid4());bonus_data={'staff_id':B,'period_id':pid,'amount_cents':10000,'reason':'Approved bonus'}
    people('bonus',bonus_data,bonus_id);people('bonus',bonus_data,bonus_id)
    assert run(f"select count(*)from workforce.bonuses where id='{bonus_id}';")=='1'

    export=json.loads(people('payroll',{},pid))['snapshot']
    assert export['time'][0]['hours']==8 and export['time'][0]['regular_hours']==8
    people('rate',{'staff_id':B,'effective_on':'2026-04-01','amount_cents':2800,'basis':'HOURLY','reason':'Raise'})
    assert json.loads(people('payroll',{},pid))['snapshot']==export
    people('bonus',{'staff_id':B,'period_id':pid,'amount_cents':10000,'reason':'Late bonus'},error='frozen')
    private=json.loads(run('select public.people_read();',C,'authenticated'))
    assert private['rates']==[] and private['bonuses']==[]
    benefit=str(uuid.uuid4())
    people('benefit',{'staff_id':B,'title':'SIMPLE IRA','provider':'Synthetic provider','form_version':'2026','form_url':'https://example.test/form.pdf','due_on':'2026-12-01'},benefit)
    path=B+'/'+benefit+'.pdf'
    assert run(f"select public.workforce_document_access('{path}');",C,'authenticated')=='f'
    run(f"insert into storage.objects(bucket_id,name)values('staff-benefits','{path}');",C,'authenticated','row-level security')
    run(f"insert into storage.objects(bucket_id,name)values('staff-benefits','{path}');",B,'authenticated')
    people('complete_benefit',{},benefit,B)
    assert run(f"select count(*)from storage.objects where name='{path}';",C,'authenticated')=='0'
    assert run(f"select count(*)from storage.objects where name='{path}';",role='anon')=='0'
    run(f"update storage.objects set name='modified'where name='{path}';",B,'authenticated')
    assert run(f"select count(*)from storage.objects where name='{path}';",B,'authenticated')=='1'
    assert run(f"select public.workforce_document_access('{path}',true);",B,'authenticated')=='f'
    target='44444444-4444-4444-8444-444444444444'
    run(f"insert into public.profiles values('{target}','Review subject',true,false);")
    cycle=str(uuid.uuid4())
    people('review_cycle',{'target_id':target,'title':'Team feedback','ends_at':'2099-01-01T00:00Z','min_responses':3,'reviewers':[A,B,C]},cycle)
    for actor in [A,B,C]:people('submit_review',{'score':4,'comment':'Helpful teamwork'},cycle,actor)
    people('submit_review',{'score':4,'comment':'retry'},cycle,B,error='Already submitted')
    assert json.loads(run('select public.people_read();',A,'authenticated'))['results']==[]
    run(f"update workforce.review_cycles set ends_at=now()-interval'1 day'where id='{cycle}';")
    people('close_review',{},cycle)
    result=json.loads(run('select public.people_read();',A,'authenticated'))['results'][0]
    assert result['count']==3 and result['average']==4
    assert run("select count(*)from information_schema.columns where table_schema='workforce'and table_name='review_responses'and column_name in('staff_id','author','created_at');")=='0'
    print(json.dumps({'passed':True,'checks':['private access','role denials','stale settings','leave privacy','approval cancellation','concurrent balance protection','accrual retry','cap receipt','frozen approved time unaffected by legacy corrections','idempotent adjustment and bonus retries','payroll snapshot stability','private compensation','benefit Storage RLS','anonymous review aggregation'],'hostedWrites':0}))
finally:
    stop()
