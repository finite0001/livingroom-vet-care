#!/usr/bin/env python3
"""PTO earning by hours worked against a disposable database. Group names, rates and limits are made up; expected values worked by hand."""
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from harness import A,B,C,cmd,run,start,stop
D='44444444-4444-4444-8444-444444444444'
E='55555555-5555-4555-8555-555555555555'
F='66666666-6666-4666-8666-666666666666'
G='77777777-7777-4777-8777-777777777777'
H='88888888-8888-4888-8888-888888888888'
def new():return str(uuid.uuid4())
def pto(action,data,id=None,actor=A,error=None):
    identity=id or new();payload=json.dumps(data).replace("'","''")
    run(f"select public.workforce_pto_command('{action}','{identity}','{payload}'::jsonb);",actor,'authenticated',error);return identity
def sick(action,data,id=None):
    identity=id or new();run(f"select public.workforce_sick_command('{action}','{identity}','{json.dumps(data)}'::jsonb);",A,'authenticated');return identity
def post(day):return json.loads(run(f"select workforce.run_pto('{day}');"))['entries']
def monthly(day):run(f"select workforce.run_jobs('{day}');")
def balance(staff,kind='PTO'):return Decimal(run(f"select coalesce(sum(hours),0)from workforce.leave_ledger where staff_id='{staff}'and kind='{kind}';"))
def rows(staff):return [Decimal(x)for x in run(f"select hours from workforce.leave_ledger where staff_id='{staff}'and source_key like'pto-hours:%'order by created_at,source_key;").split()]
def shift(staff,day,hours):
    id=new();run(f"insert into public.time_entries(id,staff_id,clock_in_at,clock_out_at)values('{id}','{staff}','{day} 07:00 America/Denver','{day} 07:00 America/Denver'::timestamptz+{hours}*interval'1 hour');");return id
def change(id,hours):run(f"update public.time_entries set clock_out_at=clock_in_at+{hours}*interval'1 hour'where id='{id}';")
def enroll(staff,day,hours=0,kind='PTO'):cmd('enroll',{'staff_id':staff,'kind':kind,'hours':hours,'enrolled_on':day})
def assign(staff,group,day,part=False,cap=None,version=None,**k):return pto('assign',{'staff_id':staff,'group_id':group,'effective_from':day,'part_time':part,'cap_hours':cap,'version':version},**k)
def rate(group,day,hours,cap,version=None,**k):return pto('rate',{'group_id':group,'effective_from':day,'hours_per_hour':hours,'cap_hours':cap,'version':version},**k)
def rule(day,overtime='COUNT',exempt=None,version=0,**k):return pto('rule',{'effective_from':day,'overtime':overtime,'exempt':exempt,'version':version},**k)
def use(staff,day,hours,cancelled=None):
    """Approved PTO, optionally cancelled on a given day. Ledger times are moved to when it would have happened."""
    id=new();cmd('request_leave',{'kind':'PTO','starts_on':day,'ends_on':day,'hours':hours,'reason':'private reason'},id,staff)
    cmd('decide_leave',{'version':1,'decision':'APPROVED'},id)
    if cancelled:
        cmd('decide_leave',{'version':2,'decision':'CANCELLED'},id)
        run(f"update workforce.leave_ledger set created_at='{cancelled} 12:00 America/Denver'where source_key='cancel:{id}';")
    return id
def setup():return json.loads(run('select public.workforce_pto_setup();',A,'authenticated'),parse_float=Decimal)
def person(staff):return next(x for x in setup()['people']if x['staff_id']==staff)
def statement(staff,year,actor=None,error=None):
    out=run(f"select public.workforce_leave_statement('{staff}',{year});",actor or staff,'authenticated',error)
    return None if error else json.loads(out,parse_float=Decimal)
def account(s,kind='PTO'):return next(x for x in s['accounts']if x['kind']==kind)
def eq(got,want):assert got==(Decimal(want)if isinstance(got,Decimal)else want),f'expected {want}, got {got}'
def kind(staff,value):run(f"insert into workforce.employment_types(staff_id,effective_from,kind)values('{staff}','2024-01-01','{value}');")
try:
    start()
    run(f"insert into public.profiles values('{D}','Delta',true,false),('{E}','Echo',true,false),('{F}','Foxtrot',true,false),('{G}','Golf',true,false),('{H}','Hotel',true,false);")
    cmd('access',{'time_manager':True,'pay_manager':True},A)
    s=setup();eq([s['rules'],s['groups'],s['state']['active'],s['state']['waiting_days'],s['switch_on']],[[],[],False,None,None]) # nothing seeded or on

    # Monthly PTO first: 5 hours a month. Opening 10, then January and February make 20.
    cmd('policy',{'kind':'PTO','monthly_hours':5,'cap_hours':None,'allow_negative':False,'effective_from':'2024-01-01'})
    enroll(B,'2024-01-01',10)
    monthly('2024-02-01');eq(balance(B),'15')
    eq(post('2024-02-01'),0) # no rule yet

    # Permissions, limits, stale saves and retries.
    run('select public.workforce_pto_toggle(true);',A,'authenticated','Save the PTO rule')
    rule('2024-03-01',actor=B,error='Assigned manager');rule('2024-03-02',error='first day of a month')
    rule('2024-01-01',error='already posted');rule('2024-03-01',overtime='MAYBE',error='pto_rules_overtime_check')
    # Moving the switch puts the monthly policy back: first April, then March.
    rid=rule('2024-04-01');rule('2024-04-01',id=rid);rule('2024-05-01',id=rid,error='already used');rule('2024-04-01',error='refresh before saving')
    history=lambda:run("select string_agg(effective_from||'='||monthly_hours,','order by effective_from)from workforce.leave_policy_history where kind='PTO';")
    eq(history(),'2024-01-01=5,2024-04-01=0')
    rule('2024-03-01',version=1);eq(history(),'2024-01-01=5,2024-03-01=0');rule('2024-04-01',version=2);eq(history(),'2024-01-01=5,2024-04-01=0');rule('2024-03-01',version=3)

    alpha=pto('group',{'name':'Alpha'});bravo=pto('group',{'name':'Bravo'});pto('group',{'name':' alpha '},error='already exists')
    pto('group',{'name':'Bravo team','group_id':bravo});eq([g['name']for g in setup()['groups']],['Alpha','Bravo team'])
    rate(alpha,'2024-03-01',0.025,24);rate(alpha,'2024-03-01',0.035,24,error='refresh before saving');rate(alpha,'2024-03-01',2,24,version=1,error='hours_per_hour_check')

    # The switch: February must post monthly before hourly PTO starts, and neither method can cover the other's months.
    first=shift(B,'2024-03-01',7);shift(B,'2024-02-20',10);assign(B,alpha,'2024-01-01')
    eq(post('2024-03-01'),0);eq(balance(B),'15');eq(person(B)['monthly_due'],True)
    monthly('2024-06-30');eq(balance(B),'20') # carried over; March to June add nothing monthly
    eq(post('2024-03-01'),1);eq(balance(B),'20.17') # 7 x 0.025 = 0.175
    cmd('policy',{'kind':'PTO','monthly_hours':8,'cap_hours':None,'allow_negative':False,'effective_from':'2024-09-01'},error='must stay at 0')
    run(f"insert into workforce.leave_ledger(staff_id,kind,hours,source_key,note)values('{B}','PTO',5,'accrual:{B}:2024-03-01:PTO','x');",error='Monthly PTO cannot post')

    # Remainders, reruns and earlier dates: 20 h -> exactly 0.50.
    shift(B,'2024-03-04',13);eq(post('2024-03-04'),1);eq(balance(B),'20.5');eq(post('2024-03-04'),0);eq(post('2024-03-01'),0);eq(balance(B),'20.5')
    # Two runs at once post one entry: 32 h -> 0.80.
    s3=shift(B,'2024-03-05',12)
    with ThreadPoolExecutor(2)as pool:eq(sorted(pool.map(post,['2024-03-05']*2)),[0,1])
    eq(balance(B),'20.8')
    # Signed corrections beside the original entries: 36 h -> 0.90, then 26 h -> 0.65.
    kept=rows(B);change(s3,16);post('2024-03-06');change(s3,6);post('2024-03-06');eq(balance(B),'20.65');eq(rows(B),kept+[Decimal('0.1'),Decimal('-0.25')])

    # Sixty 20-minute shifts are exactly 20 h, so repeating decimals still reach 0.50.
    enroll(D,'2024-03-01');assign(D,alpha,'2024-03-01')
    run(f"insert into public.time_entries(staff_id,clock_in_at,clock_out_at)select'{D}',t,t+interval'20 minutes'from generate_series('2024-03-04 08:00 America/Denver'::timestamptz,'2024-03-08 19:00 America/Denver',interval'1 hour')t where extract(hour from t at time zone'America/Denver')between 8 and 19;")
    eq(run(f"select count(*)from public.time_entries where staff_id='{D}';"),'60');post('2024-03-09');eq(balance(D),'0.5')

    # The limit. From 20.65, 3.35 of room is 134 h. 20 ten-hour days from April 1: 13 days earn 3.25, day 14 earns 0.10, the rest nothing.
    run(f"insert into public.time_entries(staff_id,clock_in_at,clock_out_at)select '{B}',(d::date+time'07:00')at time zone'America/Denver',(d::date+time'17:00')at time zone'America/Denver'from generate_series(timestamp'2024-04-01',timestamp'2024-04-20',interval'1 day')d;")
    post('2024-04-20');eq(balance(B),'24');eq(run(f"select min(work_day)from workforce.pto_days where staff_id='{B}'and earned<rate*hours;"),'2024-04-14')
    p=person(B);eq([p['at_limit'],p['limit_since']],[True,'2024-04-14'])
    assert'PTO limit reached'in run(f"select note from workforce.leave_ledger where staff_id='{B}'order by created_at desc limit 1;")
    # Use 8 on April 22: earning starts again with that day's 10 h, and the hours worked at the limit stay uncredited.
    use(B,'2024-04-22',8);shift(B,'2024-04-22',10);post('2024-04-22');eq(balance(B),'16.25');eq(person(B)['at_limit'],False)
    # Cancelled before it began: never any room. Cancelled afterwards: hours come back and nothing earned is taken away.
    before=balance(B);use(B,'2024-04-26',4,'2024-04-24');shift(B,'2024-04-26',10);post('2024-04-26');eq(balance(B),before+Decimal('0.25'))
    # Fill to the limit, use 4, earn 0.25 of it back, then cancel late: 24.25 is kept, above the limit, and earning pauses.
    cmd('adjust_balance',{'staff_id':B,'kind':'PTO','hours':7.5,'reason':'Synthetic'});run("update workforce.leave_ledger set created_at='2024-04-27 12:00 America/Denver'where source_key like'adjust:%';")
    shift(B,'2024-04-28',10);post('2024-04-28');eq(balance(B),'24')
    late=use(B,'2024-04-29',4);shift(B,'2024-04-29',10);post('2024-04-29');eq(balance(B),'20.25')
    cmd('decide_leave',{'version':2,'decision':'CANCELLED'},late);run(f"update workforce.leave_ledger set created_at='2024-04-30 12:00 America/Denver'where source_key='cancel:{late}';")
    eq(post('2024-04-30'),0);eq(balance(B),'24.25');shift(B,'2024-05-01',10);eq(post('2024-05-01'),0);eq(balance(B),'24.25')
    # A lower limit from May 6 removes nothing. Use 16 -> 8.25; 10 h -> 8.50; a 9 h limit then allows 0.50 more.
    rate(alpha,'2024-04-15',0.025,9,error='already counted');rate(alpha,'2024-05-06',0.025,9)
    shift(B,'2024-05-06',10);eq(post('2024-05-06'),0);eq(balance(B),'24.25')
    use(B,'2024-05-07',16);shift(B,'2024-05-07',10);post('2024-05-07');eq(balance(B),'8.5')
    for n in range(8,12):shift(B,f'2024-05-{n:02d}',10)
    post('2024-05-11');eq(balance(B),'9')
    # Correcting an early day replays the limit: the 7 h of March 1 removed (0.175) is room that later limited work earns.
    change(first,3.5);post('2024-05-11');eq(balance(B),'9')
    # Rates, groups and rules cannot rewrite counted days.
    rate(alpha,'2024-03-01',0.05,24,version=1,error='already counted');assign(B,bravo,'2024-05-01',error='already counted')
    assign(B,alpha,'2024-05-20',version=None) # same terms, later date

    # Missing settings hold earning, name the gap, and fill in later from the start.
    enroll(C,'2024-03-01');shift(C,'2024-05-13',10)
    eq(person(C)['gap'],'GROUP');assign(C,bravo,'2024-03-01');eq(person(C)['gap'],'RATE');rate(bravo,'2024-03-01',0.05,None);eq(person(C)['gap'],'LIMIT')
    post('2024-05-13');eq(balance(C),'0');rate(bravo,'2024-03-01',0.05,30,version=1);assign(C,bravo,'2024-03-01',True,version=1);eq(person(C)['gap'],'PART_TIME_LIMIT')
    post('2024-05-13');eq(balance(C),'0');assign(C,bravo,'2024-03-01',True,15,version=2);p=person(C);eq([p['gap'],p['cap']],[None,15]);post('2024-05-13');eq(balance(C),'0.5')
    enroll(H,'2024-03-01');assign(H,alpha,'2024-06-03');shift(H,'2024-05-13',10);post('2024-05-13');eq(balance(H),'0');eq(person(H)['gap_from'],'2024-03-01')
    assign(H,None,'2024-03-01');p=person(H);eq([p['gap_from'],p['gap']],[None,None]) # decided: did not earn before June

    # Overtime: 5 x 10 h = 50 h, 10 of them overtime. Counted 50 x 0.05 = 2.50; from June 9 excluded, 40 x 0.05 = 2.00.
    for n in range(3,8):shift(C,f'2024-06-{n:02d}',10)
    post('2024-06-08');eq(balance(C),'3')
    rule('2024-06-02',overtime='EXCLUDE',version=4,error='already counted');rule('2024-06-09',overtime='EXCLUDE',version=4)
    for n in range(10,15):shift(C,f'2024-06-{n:02d}',10)
    post('2024-06-15');eq(balance(C),'5')

    # Exempt staff: held until decided and a normal week is on file; then 28/7 = 4 h a day x 0.05 = 0.20. Owners never earn.
    kind(E,'SALARIED_EXEMPT');kind(A,'OWNER');enroll(E,'2024-06-10');enroll(A,'2024-03-01');assign(E,bravo,'2024-03-01');assign(A,bravo,'2024-03-01')
    shift(E,'2024-06-11',12);shift(A,'2024-06-11',12);post('2024-06-15');eq([balance(E),balance(A)],[0,0]);eq(person(E)['gap'],'EXEMPT');eq(person(A)['gap'],None)
    rule('2024-06-09',overtime='EXCLUDE',exempt='NORMAL_WEEK',version=5);eq(person(E)['gap'],'NORMAL_WEEK')
    sick('normal_hours',{'staff_id':E,'effective_on':'2024-06-01','weekly_hours':28})
    post('2024-06-16');eq(balance(E),'1.4');eq(balance(A),'0') # June 10-16 is one week: 28 x 0.05

    # Year change: nothing expires, and each year's statement shows its own earning. Echo at 0.20 a day.
    post('2025-01-10');eq(balance(E),'30') # 1.40 + 208 days x 0.20 = 43.00, limited to 30
    eq(run(f"select max(work_day)from workforce.pto_days where staff_id='{E}'and earned=rate*hours;"),'2024-11-06') # 150 days of 0.20 = 30.00
    use(E,'2024-12-31',10);post('2025-01-10');eq(balance(E),'22.2') # 11 days from December 31 earn 2.20
    a=account(statement(E,2025));eq([a['carried_over'],a['earned']],[Decimal('20.2'),Decimal('2')]);a=account(statement(E,2024));eq([a['earned'],a['used'],a['other']],[Decimal('30.2'),10,0])

    # Waiting period: off until set, blocks use and not earning, and leaves sick leave alone.
    eq(statement(B,2025)['pto']['usable_from'],None);year=int(run("select extract(year from now()at time zone'America/Denver');"))
    today=run("select(now()at time zone'America/Denver')::date;");soon=run("select(now()at time zone'America/Denver')::date+30;")
    enroll(G,today,5);assign(G,alpha,'2024-03-01');pto('waiting',{'days':60})
    req={'kind':'PTO','starts_on':soon,'ends_on':soon,'hours':2,'reason':''};cmd('request_leave',req,actor=G,error='waiting period')
    p=statement(G,year)['pto'];eq(p['usable_from'],run("select(now()at time zone'America/Denver')::date+60;"))
    pto('waiting',{'days':0});waiting=new();cmd('request_leave',req,waiting,G);pto('waiting',{'days':60});cmd('decide_leave',{'version':1,'decision':'APPROVED'},waiting,error='waiting period')
    pto('waiting',{'days':None});cmd('decide_leave',{'version':1,'decision':'APPROVED'},waiting);a=account(statement(G,year));eq([a['scheduled'],a['available']],[2,3])

    # Separation: all unused PTO is owed. Leave booked after the last day is owed too and must be cancelled first.
    pto('payout',{'separation_id':new(),'hours':1},error='Record the last day')
    sick('rule',{'version':0,'effective_from':'2024-01-01','worked_per_hour':30,'yearly_cap':48,'carryover_hours':48,'allow_negative':False})
    enroll(E,'2024-06-10',0,'SICK');after=use(E,'2025-01-20',3)
    away=sick('separate',{'staff_id':E,'separated_on':'2025-01-06','paid_hours':0});p=person(E);eq(p['departure']['booked_after'],True)
    pto('payout',{'separation_id':away,'hours':1},error='Cancel approved PTO after');cmd('decide_leave',{'version':2,'decision':'CANCELLED'},after)
    pto('payout',{'separation_id':away,'hours':22.2},error='Unused PTO is now 21.4 hours') # seven days, December 31 to January 6: 20 + 1.40
    pid=pto('payout',{'separation_id':away,'hours':21.4});pto('payout',{'separation_id':away,'hours':21.4},pid);eq(balance(E),'0')
    pto('payout',{'separation_id':away,'hours':0},error='no unused PTO');eq(account(statement(E,2025))['entries'][0]['date']>='2025-01-06',True)

    # The hourly sick leave job carries PTO only when turned on, and a PTO failure never undoes sick leave.
    enroll(D,'2024-03-01',0,'SICK');shift(D,'2025-02-03',10);job=lambda day:run(f"select workforce.run_sick_leave('{day}');")
    job('2025-02-05');eq(balance(D),'0.5');assert balance(D,'SICK')>0
    run('select public.workforce_pto_toggle(true);',A,'authenticated')
    run("alter table workforce.pto_postings add constraint broken check(false)not valid;");shift(D,'2025-02-06',3);sick_before=balance(D,'SICK');job('2025-02-06')
    eq(balance(D),'0.5');assert balance(D,'SICK')>sick_before and'broken'in setup()['state']['last_error']
    run('alter table workforce.pto_postings drop constraint broken;');job('2025-02-06');s=setup();eq(s['state']['last_error'],None);eq(s['job_active'],None)
    eq(balance(D),'0.82') # 20 + 10 + 3 h = 33 x 0.025 = 0.825

    # Up to 40 hours a week. A 13-hour day keeps its overtime hour: 21 h. Then 5 x 10 h counts 40 of 50.
    rule('2025-03-02',overtime='WEEK_40',exempt='NORMAL_WEEK',version=6);counted=lambda a,b:Decimal(run(f"select coalesce(sum(hours),0)from workforce.pto_days where staff_id='{D}'and work_day between '{a}'and'{b}';"))
    shift(D,'2025-03-03',13);shift(D,'2025-03-04',8)
    for n in range(10,15):shift(D,f'2025-03-{n:02d}',10)
    post('2025-03-15');eq([counted('2025-03-02','2025-03-08'),counted('2025-03-09','2025-03-15')],[21,40]);eq(balance(D),'2.35') # 33 + 21 + 40 = 94 h x 0.025
    # Counting that starts midweek still knows Monday and Tuesday: 20 of 50 h come before it, so Friday is over 40.
    I='99999999-9999-4999-8999-999999999999';run(f"insert into public.profiles values('{I}','India',true,false);")
    enroll(I,'2025-03-19');assign(I,bravo,'2025-03-19',True,40)
    for n in range(17,22):shift(I,f'2025-03-{n:02d}',10)
    post('2025-03-22');eq(balance(I),'1') # Wednesday and Thursday: 20 x 0.05

    # Privacy and roles.
    statement(B,2024,actor=C,error='Assigned manager');mine=json.dumps(statement(C,2025),default=str);assert B not in mine and'private reason'not in mine
    for q in('public.workforce_pto_setup()','public.workforce_pto_run()','public.workforce_pto_toggle(true)'):
        run(f'select {q};',B,'authenticated','Assigned manager');run(f'select {q};',role='anon',error='permission denied')
    for role in('anon','authenticated','service_role'):
        for q in('select * from workforce.pto_days','select workforce.run_pto()',f"select * from workforce.pto_terms('{B}','2024-04-01')"):run(q+';',B,role,'permission denied')
    # Every statement adds up to the ledger.
    for x in(A,B,C,D,E,F,G,H):
        for acc in statement(x,year,actor=A)['accounts']:
            eq(Decimal(acc['carried_over']+acc['earned']+acc['other']-acc['used']-acc['scheduled']),acc['available']);eq(balance(x,acc['kind']),acc['available'])
    eq(run("select count(*)from workforce.leave_ledger where kind='PTO'and source_key like'accrual:%'and substring(source_key from 46 for 10)>='2024-03-01';"),'0')
    print(json.dumps({'passed':True,'checks':['nothing seeded','switch date and moving it','monthly must finish first','no double accrual','stale saves and retries','remainder carry','repeating decimals','reruns','two concurrent runs','corrections up and down','limit pause and resume','cancelled leave','lower limit keeps earned hours','counted days protected','missing settings held and filled in','part-time limit','overtime setting','40-hour week','exempt normal week','owner excluded','year change without expiry','waiting period','payout at separation','shared job and failure isolation','statement totals','privacy and role denials'],'hostedWrites':0}))
finally:
    stop()
