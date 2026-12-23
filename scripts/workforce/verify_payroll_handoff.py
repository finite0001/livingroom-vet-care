#!/usr/bin/env python3
"""Payroll handoff checks against a disposable database. Expected values are worked out by hand in the comments."""
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from harness import A,B,C,cmd,run,start,stop
D='44444444-4444-4444-8444-444444444444'
HASH='a'*64
# TEST-ONLY stand-ins for the time-rules stream; each is created only when the real one is absent. Never ship in a migration.
# The classifier covers unpaid meals, missed rests, 12/day and 40/week. It does not cover 12 consecutive hours.
# worked_hours excludes missed-rest time; regular + overtime = worked + rest_premium, which is informational.
CLASSIFY='''create function workforce.classify_time(p_entries jsonb,p_breaks jsonb,p_from date,p_until date)
 returns table(staff_id uuid,work_day date,week_start date,worked_hours numeric,regular_hours numeric,overtime_hours numeric,rest_premium_hours numeric)language sql stable as $f$
 with e as(select x.staff_id,(x.clock_in_at at time zone'America/Denver')::date as d,extract(epoch from x.clock_out_at-x.clock_in_at)/3600
    -coalesce((select sum(extract(epoch from b.ends_at-b.starts_at)/3600)from jsonb_to_recordset(p_breaks)as b(entry_id uuid,kind text,starts_at timestamptz,ends_at timestamptz)where b.entry_id=x.id and b.kind='MEAL'),0)as h,
    (select count(*)from jsonb_to_recordset(p_breaks)as b(entry_id uuid,kind text)where b.entry_id=x.id and b.kind='MISSED_REST')/6.0 as rest
   from jsonb_to_recordset(p_entries)as x(id uuid,staff_id uuid,clock_in_at timestamptz,clock_out_at timestamptz)where x.clock_out_at is not null
 ),g as(select e.staff_id,e.d,e.d-extract(dow from e.d)::integer as w,sum(e.h)as h,
   case when workforce.employment_type(e.staff_id,e.d)in('SALARIED_EXEMPT','OWNER')then 0 else sum(e.rest)end as rest from e group by 1,2),
 s as(select g.*,g.h+g.rest as paid,least(g.h+g.rest,12)as capped,coalesce(sum(least(g.h+g.rest,12))over(partition by g.staff_id,g.w order by g.d rows between unbounded preceding and 1 preceding),0)as prior from g),
 r as(select s.*,case when workforce.employment_type(s.staff_id,s.d)in('SALARIED_EXEMPT','OWNER')then s.paid else least(s.capped,greatest(0,40-s.prior))end as reg from s)
 select r.staff_id,r.d,r.w,r.h,r.reg,r.paid-r.reg,r.rest from r where r.d between p_from and p_until $f$;'''
def standard(name,y2026,y2027): return f'''create function workforce.{name}(p_on date)returns integer language plpgsql stable as $f$begin
 if p_on not between'2026-01-01'and'2027-12-31'then raise exception'{name} needs setup'using errcode='22023';end if;return case when p_on>='2027-01-01'then {y2027} else {y2026} end;end$f$;'''
WAGE,EXEMPT=standard('minimum_wage_cents',1682,1817),standard('exempt_weekly_cents',111123,115123)
def install_stand_ins():
    def missing(signature): return run(f"select to_regprocedure('workforce.{signature}')is null;")=='t'
    # Employment type comes from a test table even when the real function exists, so this script needs no time-rules setup RPC.
    run('''create table workforce.test_types(staff_id uuid,kind text,starts_on date);
     create or replace function workforce.employment_type(p_staff uuid,p_on date)returns text language sql stable as $f$select kind from workforce.test_types where staff_id=p_staff and starts_on<=p_on order by starts_on desc limit 1$f$;''')
    for signature,sql in [('classify_time(jsonb,jsonb,date,date)',CLASSIFY),('minimum_wage_cents(date)',WAGE),('exempt_weekly_cents(date)',EXEMPT)]:
        if missing(signature): run(sql)
    run('alter table workforce.periods add column if not exists break_snapshot jsonb;')
    if run("select to_regclass('workforce.wage_standards')is not null;")=='t':
        # The real rules refuse illegal rates when saved. Rates saved before a floor rose still need the payroll check.
        run('alter table workforce.pay_rates disable trigger workforce_pay_rate_floor;')
        return 'real time rules'
    return 'stand-in time rules'
def rpc(name,action,data,id=None,actor=A,error=None):
    identity=id or str(uuid.uuid4());payload=json.dumps(data).replace("'","''")
    run(f"select public.{name}('{action}','{identity}','{payload}'::jsonb);",actor,'authenticated',error);return identity
def pay(*a,**k): return rpc('payroll_command',*a,**k)
def people(*a,**k): return rpc('people_command',*a,**k)
def detail(period,actor=A): return json.loads(run(f"select public.payroll_period('{period}');",actor,'authenticated'))
def overview(actor): return json.loads(run('select public.payroll_read();',actor,'authenticated'))
def codes(period,blocks=True,staff=None): return {c['code'] for c in detail(period)['preview']['checks'] if c['blocks']==blocks and staff in (None,c['staff_id'])}
def shift(staff,day,hours,start='15:00'):
    return run(f"insert into public.time_entries(staff_id,clock_in_at,clock_out_at)values('{staff}','{day}T{start}Z','{day}T{start}Z'::timestamptz+interval'{hours} hours')returning id;")
def period(starts,ends): return rpc('workforce_command','period',{'starts_on':starts,'ends_on':ends})
def close(p,staff):
    for s in staff: cmd('submit_time',{},p,s);cmd('approve_time',{'staff_id':s},p)
    cmd('close_period',{},p)
def save_breaks(p,rows):
    data=json.dumps([{'id':str(uuid.uuid4()),'staff_id':s,'entry_id':e,'kind':k,'starts_at':f,'ends_at':t} for s,e,k,f,t in rows])
    run(f"update workforce.periods set break_snapshot='{data}'where id='{p}';")
def set_type(staff,kind): run(f"delete from workforce.test_types where staff_id='{staff}';insert into workforce.test_types values('{staff}','{kind}','2026-01-01');")
def match(staff,first,last,external=None,version=0,provider='Gusto',**k): return pay('match',{'provider':provider,'external_employee_id':external,'first_name':first,'last_name':last,'version':version},staff,**k)
def freeze(p,version,reason='',**k): return pay('freeze',{'period_id':p,'version':version,'reason':reason},**k)
def nums(row,*keys): return [round(float(row[k]),4) for k in keys]
HOURS=('regular_hours','overtime_hours','sick_hours','pto_hours','holiday_hours')
checks=[]
def done(label): checks.append(label)
try:
    start()
    run("select public.payroll_read();",A,'authenticated')
    done('installs and reads without time rules')
    rules=install_stand_ins()
    run(f"insert into public.profiles values('{D}','Dana Second',true,false);update public.profiles set full_name='Bea Employee'where id='{B}';update public.profiles set full_name='Cy Exempt'where id='{C}';")
    cmd('access',{'time_manager':True,'pay_manager':True},A);cmd('access',{'time_manager':False,'pay_manager':True},D)
    cmd('settings',{'version':1,'workweek_start':0,'weekly_hours':40,'daily_hours':12,'auto_close_hours':None,'late_grace_minutes':None,'payroll_provider':None})
    P1,P2,P3,P4=period('2026-04-05','2026-04-18'),period('2026-04-19','2026-05-02'),period('2026-05-03','2026-05-16'),period('2026-05-17','2026-05-30')
    # Week of Apr 5: five 9-hour days = 45. Week of Apr 12: 8.5 less a half-hour meal, 8 with one missed rest, 8.
    for day in range(6,11): shift(B,f'2026-04-{day:02}',9)
    meal=shift(B,'2026-04-13',8.5);rest=shift(B,'2026-04-14',8);shift(B,'2026-04-15',8)
    assert {c['code'] for c in detail(P1)['close_checks']}=={'TIME_NOT_SUBMITTED'}
    cmd('submit_time',{},P1,B);assert {c['code'] for c in detail(P1)['close_checks']}=={'TIME_NOT_APPROVED'}
    run(f"update public.time_entries set note='x'where id='{rest}';");assert {c['code'] for c in detail(P1)['close_checks']}=={'TIME_RESUBMIT'}
    open_shift=run(f"insert into public.time_entries(staff_id,clock_in_at)values('{B}','2026-04-17T15:00Z')returning id;")
    run(f"insert into workforce.clock_flags(entry_id,estimated_at)values('{rest}',now());insert into workforce.corrections(id,staff_id,starts_at,ends_at,reason)values('{uuid.uuid4()}','{B}','2026-04-16T15:00Z','2026-04-16T16:00Z','x');insert into workforce.leave_requests(id,staff_id,kind,starts_on,ends_on,hours)values('{uuid.uuid4()}','{C}','PTO','2026-04-09','2026-04-09',8),('{uuid.uuid4()}','{C}','PTO','2026-04-18','2026-04-19',8);update workforce.leave_requests set status='APPROVED'where ends_on='2026-04-19';")
    assert {c['code'] for c in detail(P1)['close_checks']}=={'SHIFT_OPEN','CLOCK_FLAG','CORRECTION_PENDING','LEAVE_PENDING','LEAVE_CROSSES'}
    run(f"delete from workforce.clock_flags;delete from workforce.corrections;delete from workforce.leave_requests;delete from public.time_entries where id='{open_shift}';")
    freeze(P1,0,error='Close this pay period')
    done('every close blocker is listed')
    run(f"insert into workforce.leave_requests(id,staff_id,kind,starts_on,ends_on,hours,status)values('{uuid.uuid4()}','{B}','SICK','2026-04-16','2026-04-16',4,'APPROVED');")
    cmd('holiday',{'day':'2026-04-17','label':'Paid day','closed':True,'paid_hours':8});cmd('holiday',{'day':'2026-04-10','label':'Unpaid day','closed':False,'paid_hours':0})
    close(P1,[B])
    save_breaks(P1,[(B,meal,'MEAL','2026-04-13T18:00:00Z','2026-04-13T18:30:00Z'),(B,rest,'MISSED_REST','2026-04-14T18:00:00Z','2026-04-14T18:10:00Z')])

    # Blockers, one at a time.
    assert codes(P1)=={'PAYDAY_MISSING','TYPE_MISSING','RATE_MISSING'},codes(P1)
    assert 'TYPE_UNSET' in codes(P1,False,C)
    freeze(P1,0,error='Fix these first: Choose a payday.')
    set_type(A,'OWNER');set_type(B,'HOURLY');assert 'TYPE_MISSING' not in codes(P1)
    people('rate',{'staff_id':B,'effective_on':'2026-01-01','amount_cents':1681,'basis':'HOURLY','reason':'Opening'})
    assert codes(P1,staff=B)=={'RATE_BELOW_MINIMUM'}
    run(f"update workforce.pay_rates set amount_cents=1682 where staff_id='{B}';");assert 'RATE_BELOW_MINIMUM' not in codes(P1)
    run(f"update workforce.pay_rates set basis='ANNUAL_SALARY'where staff_id='{B}';");assert 'RATE_MISMATCH' in codes(P1,staff=B)
    run(f"update workforce.pay_rates set amount_cents=2500,basis='HOURLY'where staff_id='{B}';")
    people('rate',{'staff_id':C,'effective_on':'2026-01-01','amount_cents':5200000,'basis':'ANNUAL_SALARY','reason':'Opening'})
    assert codes(P1,staff=C)=={'TYPE_MISSING'}
    set_type(C,'SALARIED_EXEMPT');assert codes(P1,staff=C)=={'SALARY_BELOW_THRESHOLD'}
    run(f"update workforce.pay_rates set amount_cents=10400000 where staff_id='{C}';")
    set_type(D,'SALARIED_NONEXEMPT');assert 'RATE_MISSING' in codes(P1,staff=D)
    people('rate',{'staff_id':D,'effective_on':'2026-01-01','amount_cents':3400000,'basis':'ANNUAL_SALARY','reason':'Opening'})
    assert 'RATE_BELOW_MINIMUM' in codes(P1,staff=D) # 34000/2080 = 16.35
    run(f"update workforce.pay_rates set amount_cents=6240000 where staff_id='{D}';")
    pay('payday',{'payday':'2026-04-17','version':0},P1,error='before the pay period ends')
    pay('payday',{'payday':'2026-04-29','version':0},P1);assert codes(P1)=={'PAYDAY_LATE'}
    pay('payday',{'payday':'2026-04-28','version':0},P1,error='Payday changed')
    pay('payday',{'payday':'2026-04-28','version':1},P1)
    assert codes(P1)==set()
    done('missing or low rate, salary threshold, type and payday blockers')

    # A raise on Wednesday Apr 15 splits that week into two lines; nothing is averaged.
    people('rate',{'staff_id':B,'effective_on':'2026-04-15','amount_cents':2800,'basis':'HOURLY','reason':'Raise'})
    thanks={'staff_id':B,'period_id':P1,'amount_cents':10000,'reason':'Thanks'};key=people('bonus',thanks);people('bonus',thanks,key)
    # Neither pay manager can record a bonus for themselves; a refused request leaves no bonus and no receipt.
    for who in (A,D):
        key=str(uuid.uuid4());people('bonus',{**thanks,'staff_id':who},key,actor=who,error='You cannot record a bonus for yourself')
        assert run(f"select(select count(*)from workforce.bonuses where id='{key}')+(select count(*)from workforce.mutation_receipts where id='{key}');")=='0'
    # A self-bonus saved before this rule still answers its own retry, without a second row.
    run('alter table workforce.bonuses disable trigger bonuses_check;');early={**thanks,'staff_id':D,'period_id':P2};key=people('bonus',early,actor=D);run('alter table workforce.bonuses enable trigger bonuses_check;')
    people('bonus',early,key,actor=D);assert run(f"select count(*)from workforce.bonuses where id='{key}';")=='1'
    run(f"delete from workforce.bonuses where id='{key}';")
    v=detail(P1)['preview'];rows=v['rows'];assert [(b['name'],b['recorded_by']) for b in v['bonuses']]==[('Bea Employee','Admin')]
    assert [(r['name'],r['week_from'],r['week_until'],r['rate_cents']) for r in rows]==[('Bea Employee','2026-04-05','2026-04-11',2500),('Bea Employee','2026-04-12','2026-04-18',2500),('Bea Employee','2026-04-12','2026-04-18',2800)],rows
    assert nums(rows[0],*HOURS)==[40,5,0,0,0]
    # The missed rest on Tuesday is inside regular hours, at Tuesday's rate and not Wednesday's.
    assert nums(rows[1],*HOURS)==[16.1667,0,0,0,0]
    assert nums(rows[2],*HOURS)==[8,0,4,0,8]
    assert [round(float(l['rest_premium_hours']),4) for l in v['lines'] if l['staff_id']==B]==[0,.1667,0]
    assert not any('rest_premium_hours' in r for r in rows)
    assert [r['bonus_cents'] for r in rows]==[0,0,10000] and all(r['several_rates'] for r in rows)
    # Worked = 45+16+8 = 69. The 8 paid holiday hours, 4 sick hours and missed rest are not worked time.
    assert sum(float(l['worked_hours']) for l in v['lines'] if l['staff_id']==B)==69
    assert not [l for l in v['lines'] if l['staff_id']==A] and len([l for l in v['lines'] if l['staff_id']==C])==2
    # B: 25x(40+7.5)=1187.50, 25x16.17=404.25, 28x20=560.00, bonus 100. C: 104000/26=4000. D: 62400/26=2400. Total 8651.75.
    assert v['estimated_gross_cents']==865175,v['estimated_gross_cents']
    # The snapshot also keeps the day, rate and clock records a timecard-based provider needs. No clock notes.
    days={d['on_day']:d for d in v['days'] if d['staff_id']==B}
    assert (days['2026-04-14']['amount_cents'],days['2026-04-15']['amount_cents'])==(2500,2800)
    assert nums(days['2026-04-14'],'worked_hours','regular_hours','rest_premium_hours')==[8,8.1667,.1667]
    assert nums(days['2026-04-10'],'regular_hours','overtime_hours')==[4,5] and nums(days['2026-04-17'],'holiday_hours','worked_hours')==[8,0]
    assert len(v['entries'])==8 and set(v['entries'][0])=={'id','staff_id','clock_in_at','clock_out_at'} and {b['kind'] for b in v['breaks']}=={'MEAL','MISSED_REST'}
    assert {'RATE_CHANGED','EXTRA_WITH_OVERTIME'}<=codes(P1,False,B)
    done('no self-recorded bonus, and saved bonus retries')
    done('midperiod raise, overtime by workweek, meal and missed rest, sick, holiday and salary')

    # Two people freeze at once: one wins, the other is told to refresh.
    def attempt(actor):
        try: return freeze(P1,0,actor=actor)
        except AssertionError as e: assert 'frozen by someone else' in str(e),e;return None
    with ThreadPoolExecutor(2) as pool: wins=[x for x in pool.map(attempt,[A,D]) if x]
    assert len(wins)==1 and run(f"select count(*)from workforce.payroll_runs where period_id='{P1}';")=='1'
    R1=wins[0];frozen=detail(P1)['runs'][0]['content'];assert detail(P1)['changed'] is False
    freeze(P1,1,error='Say why');freeze(P1,1,'again',error='Nothing has changed since version 1')
    done('concurrent freezes')
    # Later edits to every source leave the frozen run alone.
    run(f"update public.time_entries set clock_out_at=clock_out_at+interval'1 hour'where id='{rest}';update public.profiles set full_name='Bea Renamed'where id='{B}';update workforce.holidays set paid_hours=4 where day='2026-04-17';")
    now=detail(P1);assert now['runs'][0]['content']==frozen and now['changed'] is True and 'TIME_CHANGED' in codes(P1,False,B)
    assert nums(now['preview']['rows'][1],*HOURS)==[16.1667,0,0,0,0],'live time leaked into payroll'
    run(f"update workforce.payroll_runs set version=9 where id='{R1}';",error='Frozen payroll records cannot change')
    run(f"delete from workforce.payroll_runs where id='{R1}';",error='Frozen payroll records cannot change')
    pay('submit',{'provider_gross_cents':None},R1,error='Download this version')
    # Everything above worked with no provider. Only the file needs one.
    export={'run_id':R1,'provider':'Gusto','file_sha256':HASH,'file_name':'payroll.csv'};pay('export',export,error='Payroll provider needs setup')
    assert [c['code'] for c in detail(P1)['export_checks']]==['PROVIDER_MISSING'] and overview(A)['provider'] is None
    match(B,'Bea','Employee',error='needs setup')
    def provider(name): run(f"update workforce.settings set payroll_provider='{name}';")
    provider(' Gusto ');assert [c['code'] for c in detail(P1)['export_checks']]==['MAPPING_MISSING']*3
    pay('export',export,error='is not matched')
    match(B,'Bea','Employee','123-45-6789',error='Social Security');match(B,'Bea','Employee')
    match(B,'Bea','Employee',error='match changed');match(B,'Bea','Employee',version=1);match(B,'Bea','Employee',provider='Other',version=2,error='provider changed')
    match(C,'BEA','employee',error='share this name');match(C,'Cy','Exempt','c-1')
    match(D,'Dana','Second','c-1',error='duplicate key');match(D,'Dana','Second')
    assert detail(P1)['export_checks']==[] and detail(P1)['runs'][0]['content']==frozen and len(overview(A)['matches'])==3
    # Another provider starts with no matches, and switching back keeps the first ones.
    provider('Other');assert overview(A)['matches']==[] and len(detail(P1)['export_checks'])==3
    pay('export',export,error='is not matched');provider('Gusto')
    key=pay('export',export);pay('export',export,key)
    pay('export',{**export,'file_name':'other.csv'},key,error='already used');pay('export',{**export,'file_sha256':'short'},error='check constraint')
    # Correction: holiday pay drops from 8 to 4 hours, so 4 x 28 = 112.00 less.
    R2=freeze(P1,1,'Holiday hours corrected',actor=D);now=detail(P1)
    assert [r['version'] for r in now['runs']]==[2,1] and now['runs'][1]['content']==frozen
    assert now['runs'][0]['content']['estimated_gross_cents']==865175-11200 and len(now['runs'][1]['exports'])==1
    assert now['runs'][1]['exports'][0]['file_sha256']==HASH and now['runs'][1]['exports'][0]['created_by']=='Admin' and now['runs'][1]['exports'][0]['provider']=='gusto'
    pay('export',export,error='newer version');pay('submit',{'provider_gross_cents':None},R1,error='newer version')
    done('frozen run stability, versioned correction, provider setup and export log')
    pay('export',{**export,'run_id':R2});pay('submit',{'provider_gross_cents':None},R2,actor=D,error='Only an owner')
    pay('submit',{'provider_gross_cents':854000},R2);pay('submit',{'provider_gross_cents':854000},R2,error='already marked')
    pay('gross',{'provider_gross_cents':853975,'version':1},R2);pay('gross',{'provider_gross_cents':1,'version':1},R2,error='Provider total changed')
    assert detail(P1)['submission']['provider_gross_cents']==853975
    freeze(P1,2,'late',error='already submitted');pay('payday',{'payday':'2026-04-27','version':2},P1,error='already submitted')
    people('bonus',{'staff_id':B,'period_id':P1,'amount_cents':1,'reason':'Late'},error='already submitted')
    done('owner submission and provider total')

    # Approval rules, for adjustments and reimbursements alike.
    base={'staff_id':B,'kind':'PAY','amount_cents':-5000,'original_period_id':P1,'target_period_id':P2,'reason':'Overpaid'}
    pay('adjustment',{**base,'target_period_id':P1},error='Choose an open pay period')
    pay('adjustment',{**base,'original_period_id':P2},error='fix a closed pay period')
    pay('adjustment',{**base,'kind':'REGULAR_HOURS','amount_cents':None,'hours':-2},error='pay rate changed')
    pay('adjustment',{**base,'kind':'REGULAR_HOURS','amount_cents':None,'hours':-2,'staff_id':C},error='Salaried employees')
    pay('adjustment',base,actor=B,error='Assigned manager')
    adj=pay('adjustment',base);pay('adjustment',base,adj)
    expense={'staff_id':B,'period_id':P2,'amount_cents':4210,'category':'MILEAGE','spent_on':'2026-04-20','reason':'Supply run'}
    reimb=pay('reimbursement',expense);mine=pay('reimbursement',{**expense,'staff_id':D,'amount_cents':999})
    to_d=pay('adjustment',{**base,'staff_id':D,'amount_cents':700})
    pay('reimbursement',{**expense,'amount_cents':-5},error='check constraint')
    ok={'version':1,'decision':'APPROVED'}
    for action,own,pays_d in [('decide_adjustment',adj,to_d),('decide_reimbursement',reimb,mine)]:
        pay(action,ok,own,error='Someone else must approve');pay(action,ok,pays_d,actor=D,error='cannot approve your own pay')
        pay(action,ok,own,actor=B,error='Assigned manager');pay(action,{'version':1,'decision':'WITHDRAWN'},own,actor=D,error='Only the person who entered')
    # The table itself refuses it too.
    run(f"update workforce.pay_adjustments set status='APPROVED',approved_by='{A}'where id='{adj}';",error='check constraint')
    shift(B,'2026-04-20',10);close(P2,[B]);pay('payday',{'payday':'2026-05-08','version':0},P2)
    assert codes(P2)=={'ADJUSTMENT_PENDING','REIMBURSEMENT_PENDING'}
    freeze(P2,0,error='waiting for approval')
    pay('decide_adjustment',{'version':1,'decision':'WITHDRAWN'},to_d);pay('decide_reimbursement',{'version':1,'decision':'WITHDRAWN'},mine)
    pay('decide_adjustment',ok,adj,actor=D);pay('decide_reimbursement',ok,reimb,actor=D)
    pay('decide_adjustment',{'version':2,'decision':'DENIED'},adj,actor=D,error='already decided')
    for table,row in [('pay_adjustments',adj),('reimbursements',reimb)]:
        run(f"update workforce.{table} set amount_cents=1 where id='{row}';",error='Decided records cannot change')
        run(f"delete from workforce.{table} where id='{row}';",error='Decided records cannot change')
    assert codes(P2)==set() and 'NEGATIVE_PAY' in codes(P2,False,B)
    v=detail(P2)['preview'];assert len(v['rows'])==1
    row=v['rows'][0];assert nums(row,*HOURS)==[10,0,0,0,0] and (row['adjustment_cents'],row['reimbursement_cents'])==(-5000,4210)
    # 10 x 28 = 280, less 50, plus salaries 6400 = 6630.00. The 42.10 reimbursement is not wages.
    assert v['estimated_gross_cents']==663000
    freeze(P2,0)
    done('both approval rules, immutable approvals, negative dollars and separate reimbursements')

    # Hours adjustments at an unchanged rate. P3 has one 8-hour day.
    def hours(n): return pay('adjustment',{'staff_id':B,'kind':'REGULAR_HOURS','hours':n,'original_period_id':P2,'target_period_id':P3,'reason':'Clock error'})
    two,twenty=hours(-2),hours(-20)
    for x in (two,twenty): pay('decide_adjustment',ok,x,actor=D)
    shift(B,'2026-05-04',8);close(P3,[B]);pay('payday',{'payday':'2026-05-20','version':0},P3)
    assert codes(P3)=={'HOURS_BELOW_ZERO'}
    undo={'reverses_id':twenty,'target_period_id':P3,'reason':'Entered twice'}
    back=pay('adjustment',undo);pay('adjustment',undo,error='already has a reversal')
    pay('decide_adjustment',ok,back,error='Someone else must approve');pay('decide_adjustment',ok,back,actor=D)
    assert codes(P3)==set() and nums(detail(P3)['preview']['rows'][0],*HOURS)==[6,0,0,0,0]
    people('rate',{'staff_id':B,'effective_on':'2026-05-03','amount_cents':3000,'basis':'HOURLY','reason':'Raise'})
    assert codes(P3)=={'ADJUSTMENT_PROBLEM'}
    done('negative hours, reversal in the same period and rate mismatch')

    # A 12-hour day with 3 missed rests: 12 regular + 0.5 overtime, once. 30x12 + 45x0.5 = 382.50, plus salaries 6400.
    long=shift(B,'2026-05-18',12);salaried=shift(D,'2026-05-18',8);close(P4,[B,D]);pay('payday',{'payday':'2026-06-05','version':0},P4)
    missed=[(f'2026-05-18T{h}:00:00Z',f'2026-05-18T{h}:10:00Z') for h in (17,20,23)]
    save_breaks(P4,[(B,long,'MISSED_REST',f,t) for f,t in missed]+[(D,salaried,'MISSED_REST',*missed[0])])
    v=detail(P4)['preview'];assert len(v['rows'])==1 and nums(v['rows'][0],*HOURS)==[12,.5,0,0,0],v['rows']
    line=[l for l in v['lines'] if l['staff_id']==B][0];assert nums(line,'worked_hours','rest_premium_hours')==[12,.5]
    assert v['estimated_gross_cents']==38250+640000,v['estimated_gross_cents']
    assert codes(P4)==set() and codes(P4,False,D)=={'SALARIED_MISSED_REST'}
    done('missed rest breaks paid exactly once')

    # A period across January 1. $17.00 is legal in 2026 ($16.82) and too low in 2027 ($18.17). $58,500 is $1,125 a week:
    # above the 2026 exempt level ($1,111.23) and below 2027's $1,151.23. Closed directly because it ends in the future.
    def new_year(starts,ends,days):
        q=period(starts,ends)
        for day in days: shift(B,day,8)
        run(f"update workforce.periods set state='CLOSED'where id='{q}';insert into workforce.paydays values('{q}','{ends}',1,'{A}');");return q
    P5=new_year('2026-12-27','2027-01-09',['2026-12-30','2027-01-05'])
    run(f"insert into workforce.pay_rates values('{uuid.uuid4()}','{B}','2026-12-27',1700,'HOURLY','Synthetic','{A}',now()),('{uuid.uuid4()}','{C}','2026-12-27',5850000,'ANNUAL_SALARY','Synthetic','{A}',now());")
    found=[c for c in detail(P5)['preview']['checks'] if c['blocks']]
    assert [(c['code'],c['staff_id']) for c in found]==[('RATE_BELOW_MINIMUM',B),('SALARY_BELOW_THRESHOLD',C)],found
    assert 'January 5, 2027' in found[0]['message'] and '$18.17' in found[0]['message'] and 'January 1, 2027' in found[1]['message']
    freeze(P5,0,error='The minimum is $18.17')
    # Raising both from January 1 clears it, and December keeps its own legal rate.
    run(f"insert into workforce.pay_rates values('{uuid.uuid4()}','{B}','2027-01-01',1817,'HOURLY','Synthetic','{A}',now()),('{uuid.uuid4()}','{C}','2027-01-01',5986396,'ANNUAL_SALARY','Synthetic','{A}',now());")
    assert codes(P5)==set() and [r['rate_cents'] for r in detail(P5)['preview']['rows']]==[1700,1817]
    # No published values for 2028: a plain setup blocker, not a crash.
    P6=new_year('2027-12-26','2028-01-08',['2027-12-29','2028-01-04']);found=[c for c in detail(P6)['preview']['checks'] if c['blocks']]
    assert {c['code'] for c in found}=={'WAGE_RULES_MISSING'} and any('minimum wage needs setup for January 4, 2028' in c['message'] for c in found) and any('exempt salary minimum needs setup for January 1, 2028' in c['message'] for c in found),found
    freeze(P6,0,error='needs setup for')
    done('pay floors on each work day across January 1, and missing standards')

    # Privacy
    for actor in (B,C):
        run(f"select public.payroll_period('{P1}');",actor,'authenticated','Assigned manager');freeze(P3,0,actor=actor,error='Assigned manager')
        o=overview(actor);assert not o['can_pay'] and o['provider'] is None and o['staff']==o['matches']==o['adjustments']==[] and not any('payday' in p for p in o['periods'])
    assert [r['id'] for r in overview(B)['reimbursements']]==[reimb] and overview(C)['reimbursements']==[]
    for table in ['paydays','payroll_employees','pay_adjustments','reimbursements','payroll_runs','payroll_exports','payroll_submissions']:
        for role in ['anon','authenticated','service_role']: run(f'select * from workforce.{table};',A,role,'permission denied')
        assert run(f"select relrowsecurity from pg_class where oid='workforce.{table}'::regclass;")=='t'
    run('select public.payroll_read();',role='anon',error='permission denied');run(f"select workforce.payroll_build('{P1}');",A,'authenticated','permission denied')
    # The older summary stays readable beside the new run.
    assert detail(P2)['old_summary'] is None
    people('payroll',{},P2,error='Use the Payroll page');assert run('select count(*)from workforce.payroll_snapshots;')=='0'
    # One saved before this release: written directly, as the old command would have.
    run(f"alter table workforce.payroll_snapshots disable trigger payroll_snapshots_closed;insert into workforce.payroll_snapshots(period_id,snapshot,created_by)select id,workforce.payroll_detail(id)#-'{{period,break_snapshot}}','{A}'from workforce.periods where id='{P2}';alter table workforce.payroll_snapshots enable trigger payroll_snapshots_closed;")
    people('payroll',{},P2);assert detail(P2)['old_summary']['time'] and 'OLD_SUMMARY' in codes(P2,False)
    done('pay privacy, table grants and old summaries')
    print(json.dumps({'passed':True,'rules':rules,'checks':checks,'hostedWrites':0}))
finally:
    stop()
