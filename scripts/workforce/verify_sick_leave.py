#!/usr/bin/env python3
"""Sick leave earning, rollover, statement and rehire checks against a disposable database. Expected values worked by hand."""
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from harness import A,B,C,cmd,run,start,stop
D='44444444-4444-4444-8444-444444444444'
E='55555555-5555-4555-8555-555555555555'
F='66666666-6666-4666-8666-666666666666'
def sick(action,data,id=None,actor=A,error=None):
    identity=id or str(uuid.uuid4());payload=json.dumps(data).replace("'","''")
    return run(f"select public.workforce_sick_command('{action}','{identity}','{payload}'::jsonb);",actor,'authenticated',error)
def post(day):return json.loads(run(f"select workforce.run_sick_leave('{day}');"))['entries']
def balance(staff,kind='SICK'):return Decimal(run(f"select coalesce(sum(hours),0)from workforce.leave_ledger where staff_id='{staff}'and kind='{kind}';"))
def rows(staff):return run(f"select hours from workforce.leave_ledger where staff_id='{staff}'and kind='SICK'order by created_at,source_key;").split()
def shift(staff,day,hours):
    id=str(uuid.uuid4())
    run(f"insert into public.time_entries(id,staff_id,clock_in_at,clock_out_at)values('{id}','{staff}','{day} 07:00 America/Denver','{day} 07:00 America/Denver'::timestamptz+{hours}*interval'1 hour');")
    return id
def change(id,hours):run(f"update public.time_entries set clock_out_at=clock_in_at+{hours}*interval'1 hour'where id='{id}';")
def statement(staff,year,actor=None,error=None):
    out=run(f"select public.workforce_leave_statement('{staff}',{year});",actor or staff,'authenticated',error)
    return None if error else json.loads(out,parse_float=Decimal)
def account(s,kind='SICK'):return next(x for x in s['accounts']if x['kind']==kind)
def eq(got,want):assert got==(Decimal(want)if isinstance(got,Decimal)else want),f'expected {want}, got {got}'
RULE={'version':0,'effective_from':'2024-01-01','worked_per_hour':30,'yearly_cap':48,'carryover_hours':48,'allow_negative':False}
try:
    start()
    run(f"insert into public.profiles values('{D}','Late starter',true,false),('{E}','Returning',true,false),('{F}','Long gone',true,false);")
    cmd('access',{'time_manager':True,'pay_manager':True},A)

    # A clinic that began on monthly sick accrual: 4 hours for each of October-December 2023.
    cmd('policy',{'kind':'SICK','monthly_hours':4,'cap_hours':None,'allow_negative':False,'effective_from':'2023-10-01'})
    cmd('enroll',{'staff_id':E,'kind':'SICK','hours':0,'enrolled_on':'2023-10-01'})
    run("select workforce.run_jobs('2023-12-31');");eq(balance(E),'12')
    eq(post('2023-12-31'),0) # nothing happens before a rule exists
    run('select public.workforce_sick_toggle(true);',A,'authenticated','Save the sick leave rule')

    # Rule validation, permissions, stale versions and retries.
    sick('rule',RULE,actor=B,error='Assigned manager')
    sick('rule',{**RULE,'worked_per_hour':40},error='1 hour for every 30')
    sick('rule',{**RULE,'yearly_cap':40},error='at least 48')
    sick('rule',{**RULE,'effective_from':'2024-01-02'},error='first day of a month')
    sick('rule',{**RULE,'effective_from':'2023-12-01'},error='already posted')
    rid=str(uuid.uuid4());sick('rule',RULE,rid);sick('rule',RULE,rid)
    sick('rule',{**RULE,'yearly_cap':60},rid,error='already used')
    sick('rule',RULE,error='refresh before saving')
    run('select public.workforce_sick_toggle(true);',A,'authenticated','scheduler needs setup')

    # Never both methods: monthly SICK posting stops, cannot return, and PTO keeps its monthly accrual.
    cmd('policy',{'kind':'PTO','monthly_hours':5,'cap_hours':None,'allow_negative':False,'effective_from':'2024-01-01'})
    cmd('enroll',{'staff_id':E,'kind':'PTO','hours':0,'enrolled_on':'2024-01-01'})
    run("select workforce.run_jobs('2024-03-31');");eq(balance(E),'12');eq(balance(E,'PTO'),'15')
    cmd('policy',{'kind':'SICK','monthly_hours':8,'cap_hours':None,'allow_negative':False,'effective_from':'2024-06-01'},error='must stay at 0')
    run(f"insert into workforce.leave_ledger(staff_id,kind,hours,source_key,note)values('{E}','SICK',4,'accrual:{E}:2024-02-01:SICK','x');",error='Monthly sick accrual cannot post')

    # Earning with remainder: 10 h -> 0.33, 20 h -> 0.66, 30 h -> exactly 1.00.
    cmd('enroll',{'staff_id':B,'kind':'SICK','hours':10,'enrolled_on':'2024-01-01'})
    s1=shift(B,'2024-01-02',10);post('2024-01-02');eq(balance(B),'10.33')
    shift(B,'2024-01-03',10);post('2024-01-03');eq(balance(B),'10.66')
    shift(B,'2024-01-04',10);post('2024-01-04');eq(balance(B),'11')
    eq(post('2024-01-04'),0);eq(post('2024-01-02'),0);eq(balance(B),'11') # rerun, and an earlier date, add nothing

    # Two runs at once post one entry: 45 h -> 1.50.
    s4=shift(B,'2024-01-05',15);before=len(rows(B))
    with ThreadPoolExecutor(2)as pool:eq(sorted(pool.map(post,['2024-01-05']*2)),[0,1])
    eq(len(rows(B)),before+1);eq(balance(B),'11.5')

    # Corrections post signed differences beside the original entries: 48 h -> 1.60, 42 h -> 1.40.
    kept=rows(B)
    change(s4,18);post('2024-01-06');eq(balance(B),'11.6')
    change(s4,12);post('2024-01-06');eq(balance(B),'11.4')
    eq(rows(B)[:len(kept)],kept);eq([Decimal(x)for x in rows(B)[len(kept):]],[Decimal('0.1'),Decimal('-0.2')])
    eq(run('select count(*)from workforce.sick_postings where late_reduction;'),'0')
    change(s1,7);post('2024-03-10');eq(balance(B),'11.3') # 39 h -> 1.30, over a month after the work
    eq(run('select count(*)from workforce.sick_postings where late_reduction;'),'1')

    # Thirty-one 20-minute shifts and one 19 h 40 min shift past midnight total exactly 30 h, so repeating decimals still reach 1.00.
    cmd('enroll',{'staff_id':D,'kind':'SICK','hours':0,'enrolled_on':'2024-05-15'})
    shift(D,'2024-05-14',12) # before enrollment: never counted
    for n in range(31):shift(D,f"2024-{'05'if n<16 else'06'}-{(n+15 if n<16 else n-15):02d}",'(1/3.0)')
    shift(D,'2024-06-16','(59/3.0)');post('2024-06-17');eq(balance(D),'1')

    # Overtime-exempt from mid-July: 40 h a week however long they clock, then a 28 h normal week.
    run(f"insert into workforce.employment_types(staff_id,effective_from,kind)values('{C}','2024-01-01','SALARIED_EXEMPT'),('{A}','2024-01-01','OWNER');")
    cmd('enroll',{'staff_id':C,'kind':'SICK','hours':0,'enrolled_on':'2024-07-16'})
    cmd('enroll',{'staff_id':A,'kind':'SICK','hours':0,'enrolled_on':'2024-01-01'})
    shift(C,'2024-07-17',14);shift(A,'2024-07-17',14)
    post('2024-07-22');eq(balance(C),'1.33') # 40/30
    sick('normal_hours',{'staff_id':C,'effective_on':'2024-07-23','weekly_hours':28})
    post('2024-07-29');eq(balance(C),'2.26') # 68/30
    eq(balance(A),'0') # an owner is not an employee
    run(f"update public.profiles set is_active=false where id='{C}';")
    post('2024-08-05');eq(balance(C),'2.26');run(f"update public.profiles set is_active=true where id='{C}';")

    # Yearly cap: 39 + 142 x 10 = 1,459 h would be 48.63; only 48 is earned. Opening 10 makes 58.
    bulk=run(f"with x as(insert into public.time_entries(staff_id,clock_in_at,clock_out_at)select '{B}',(d::date+time'07:00')at time zone'America/Denver',(d::date+time'17:00')at time zone'America/Denver'from generate_series(timestamp'2024-04-01',timestamp'2024-08-20',interval'1 day')d returning id)select id from x;").split()
    eq(len(bulk),142);post('2024-12-01');eq(balance(B),'58')
    # Use 8 in December, then roll over: 50 left, 2 lapse, 48 carry. January earns 12/30 = 0.40.
    leave=str(uuid.uuid4())
    cmd('request_leave',{'kind':'SICK','starts_on':'2024-12-10','ends_on':'2024-12-10','hours':8,'reason':'private symptom'},leave,B)
    cmd('decide_leave',{'version':1,'decision':'APPROVED'},leave);eq(balance(B),'50')
    post('2024-12-31');eq(balance(B),'50') # not lapsed until the year is over
    shift(B,'2025-01-02',12);post('2025-01-03');eq(balance(B),'48.4')
    s=statement(B,2024);b=account(s)
    eq([b[k]for k in('carried_over','earned','used','scheduled','other','available')],[0,48,8,0,8,48]) # other = 10 opening - 2 lapsed
    eq(s['sick']['counted_hours'],1459)
    b=account(statement(B,2025));eq(b['carried_over'],48);eq(b['earned'],'0.4');eq(b['available'],'48.4')
    # Cancelling last year's leave returns 8 to last year, where they are above the carryover.
    cmd('decide_leave',{'version':2,'decision':'CANCELLED'},leave,B);post('2025-01-03');eq(balance(B),'48.4')
    # Removing 30 h from last year: 1,429 h -> 47.63. Earned falls 0.37, and 0.37 less lapses.
    run("delete from public.time_entries where id in('"+"','".join(bulk[:3])+"');")
    eq(post('2025-01-03'),2);eq(balance(B),'48.4');eq(account(statement(B,2024))['earned'],'47.63')
    # The yearly cap starts again in the new year even with 48 carried over.
    eq(post('2025-01-03'),0)
    run(f"insert into public.time_entries(staff_id,clock_in_at,clock_out_at)select '{B}',(d::date+time'07:00')at time zone'America/Denver',(d::date+time'17:00')at time zone'America/Denver'from generate_series(timestamp'2025-02-01',timestamp'2025-07-10',interval'1 day')d;")
    post('2025-08-01');eq(balance(B),'96')
    sick('rule',{**RULE,'version':1,'effective_from':'2025-01-01'},error='already counted')
    sick('rule',{**RULE,'version':1,'effective_from':'2025-09-01'},error='January 1')

    # Privacy.
    statement(B,2024,actor=C,error='Assigned manager')
    mine=json.dumps(statement(C,2024),default=str);assert B not in mine and'Employee'not in mine
    managed=statement(B,2024,actor=A);assert len(managed['staff'])==6 and'private symptom'not in json.dumps(managed,default=str)
    run('select public.workforce_sick_setup();',B,'authenticated','Assigned manager')
    run('select public.workforce_sick_run();',B,'authenticated','Assigned manager')
    for q in('public.workforce_leave_statement()','public.workforce_sick_setup()','public.workforce_sick_run()','public.workforce_sick_toggle(false)'):
        run(f'select {q};',role='anon',error='permission denied')
    for role in('anon','authenticated','service_role'):
        run('select * from workforce.sick_days;',B,role,'permission denied')
        run("select workforce.run_sick_leave();",B,role,'permission denied')
    setup=json.loads(run('select public.workforce_sick_setup();',A,'authenticated'))
    eq(setup['job_active'],None);eq(len(setup['late_reductions']),2);eq(len(setup['people']),6)

    # Nobody approves their own leave, for either kind; cancelling and denying your own still work.
    cmd('enroll',{'staff_id':A,'kind':'PTO','hours':20,'enrolled_on':'2025-01-01'})
    own=[str(uuid.uuid4())for _ in range(3)]
    for n,id in enumerate(own):cmd('request_leave',{'kind':'PTO','starts_on':f'2025-03-0{n+3}','ends_on':f'2025-03-0{n+3}','hours':4,'reason':''},id,A)
    cmd('decide_leave',{'version':1,'decision':'APPROVED'},own[0],error='Another manager');eq(balance(A,'PTO'),'20')
    cmd('decide_leave',{'version':1,'decision':'CANCELLED'},own[0]);cmd('decide_leave',{'version':1,'decision':'DENIED'},own[1])
    cmd('access',{'time_manager':True,'pay_manager':False},C)
    cmd('decide_leave',{'version':1,'decision':'APPROVED'},own[2],actor=C);eq(balance(A,'PTO'),'16')
    cmd('decide_leave',{'version':2,'decision':'CANCELLED'},own[2]);eq(balance(A,'PTO'),'20')

    # Rehire exactly six months later restores 12 unused less 2 paid out; the balance is 0 in between.
    away=str(uuid.uuid4())
    sick('separate',{'staff_id':E,'separated_on':'2024-05-10','paid_hours':13},error='cannot exceed')
    sick('separate',{'staff_id':E,'separated_on':'2024-05-10','paid_hours':2},away);eq(balance(E),'0')
    sick('separate',{'staff_id':E,'separated_on':'2024-05-11','paid_hours':0},error='already recorded')
    back=str(uuid.uuid4());data={'separation_id':away,'rehired_on':'2024-11-10'}
    sick('rehire',data,back);sick('rehire',data,back);eq(balance(E),'10')
    # Departure recorded after rollover: 60 unused on the last day, the 12 already lapsed is undone, nothing remains.
    cmd('enroll',{'staff_id':F,'kind':'SICK','hours':60,'enrolled_on':'2024-01-01'});post('2025-08-01');eq(balance(F),'48')
    away=str(uuid.uuid4());sick('separate',{'staff_id':F,'separated_on':'2024-12-20','paid_hours':0},away);eq(balance(F),'0')
    eq(run(f"select unused_hours from workforce.sick_separations where id='{away}';"),'60')
    sick('rehire',{'separation_id':away,'rehired_on':'2025-06-21'});eq(balance(F),'0') # one day past six months
    # An exempt employee earns nothing while away.
    counted=f"select count(*)from workforce.sick_days where staff_id='{C}'and hours>0 and work_day between'2025-02-11'and'2025-03-09';"
    assert run(counted)=='27'
    away=str(uuid.uuid4());sick('separate',{'staff_id':C,'separated_on':'2025-02-10','paid_hours':0},away);eq(balance(C),'0');eq(run(counted),'0')
    eq(run('select count(*)from workforce.sick_postings where late_reduction;'),'2') # days away are not a cut to worked time
    sick('rehire',{'separation_id':away,'rehired_on':'2025-03-10'});eq(run(counted),'0');assert balance(C)>0

    # Statement for the current year always adds up, including leave approved for later.
    year=int(run("select extract(year from now()at time zone'America/Denver');"))
    run(f"insert into workforce.leave_requests values('{uuid.uuid4()}','{E}','PTO',current_date+5,current_date+5,3,'','PENDING');")
    later=run("select id from workforce.leave_requests where status='PENDING'and kind='PTO'and staff_id='"+E+"';")
    cmd('decide_leave',{'version':1,'decision':'APPROVED'},later)
    for person in(A,B,C,E,F):
        for x in statement(person,year)['accounts']:
            eq(Decimal(x['carried_over']+x['earned']+x['other']-x['used']-x['scheduled']),x['available']);eq(balance(person,x['kind']),x['available'])
    eq(account(statement(E,year),'PTO')['scheduled'],3)
    statement(E,year+1,error='this year or an earlier one')
    print(json.dumps({'passed':True,'checks':['monthly to hourly switch','no double accrual','rule limits and stale saves','remainder carry','repeating decimals','reruns','two concurrent runs','corrections up and down','late reduction flag','midyear enrollment','exempt normal week','owner excluded','yearly cap','year rollover and lapse','prior-year correction','statement totals','privacy and role denials','own approval','rehire at and past six months'],'hostedWrites':0}))
finally:
    stop()
