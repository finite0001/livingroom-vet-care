#!/usr/bin/env python3
"""Known-answer checks for Colorado hours, breaks, employment types and wage floors. Expected values are worked by hand."""
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from harness import A,B,C,cmd,run,start,stop
D='44444444-4444-4444-8444-444444444444'
MST='-07:00';MDT='-06:00'
def uid():return str(uuid.uuid4())
def sql(value):return json.dumps(value).replace("'","''")
def rpc(name,action,data,id=None,actor=A,error=None):
    return run(f"select public.{name}('{action}','{id or uid()}','{sql(data)}'::jsonb);",actor,'authenticated',error)
def brk(*a,**k):return rpc('workforce_break_command',*a,**k)
def rules(*a,**k):return rpc('workforce_time_rules_command',*a,**k)
def people(*a,**k):return rpc('people_command',*a,**k)
def read(call,actor):return json.loads(run(f'select public.{call};',actor,'authenticated'))
def entry(start,end,staff=B):return {'id':uid(),'staff_id':staff,'clock_in_at':start,'clock_out_at':end}
def meal(e,start,end):return {'id':uid(),'staff_id':e['staff_id'],'entry_id':e['id'],'kind':'MEAL','starts_at':start,'ends_at':end}
def missed(e,at):return {'id':uid(),'staff_id':e['staff_id'],'entry_id':e['id'],'kind':'MISSED_REST','starts_at':at,'ends_at':at}
def classify(entries,breaks,first,last):
    return json.loads(run(f"select coalesce(jsonb_agg(to_jsonb(c)),'[]')from workforce.classify_time('{sql(entries)}','{sql(breaks)}','{first}','{last}')c;"))
checks=[]
def known(label,entries,breaks,first,last,expected):
    """expected: {day: (worked, regular, overtime, missed rest)} in hours."""
    rows=classify(entries,breaks,first,last)
    got={r['work_day']:(r['worked_hours'],r['regular_hours'],r['overtime_hours'],r['rest_premium_hours'])for r in rows}
    assert got.keys()==expected.keys(),(label,got)
    for day,want in expected.items():
        assert all(abs(g-w)<1e-9 for g,w in zip(got[day],want)),(label,day,got[day],want)
        assert abs(sum(got[day][1:3])-got[day][0]-got[day][3])<1e-9,(label,'split')
    checks.append(label);return rows
def j(day,time):return f'2027-01-{day:02}T{time}{MST}' # January 10, 2027 is a Sunday
def shift(day,hours,start=7):
    minutes=round(start*60+hours*60);return entry(j(day,f'{start:02}:00'),j(day,f'{minutes//60:02}:{minutes%60:02}'))
try:
    start()
    run(f"insert into public.profiles values('{D}','Fourth',true,false);")
    cmd('access',{'time_manager':True,'pay_manager':True},A);cmd('access',{'time_manager':True,'pay_manager':False},C)
    W=('2027-01-10','2027-01-16')
    # --- each overtime rule on its own
    night=entry(j(11,'18:00'),j(12,'08:00'))
    known('12 consecutive hours over midnight',[night],[],*W,{'2027-01-11':(6,6,0,0),'2027-01-12':(8,6,2,0)})
    known('12 hours in a day',[shift(11,13)],[],*W,{'2027-01-11':(13,12,1,0)})
    rows=known('40 hours in a week',[shift(d,9)for d in range(11,16)],[],*W,{**{f'2027-01-{d}':(9,9,0,0)for d in range(11,15)},'2027-01-15':(9,4,5,0)})
    assert {r['week_start']for r in rows}=={'2027-01-10'}
    # --- combinations: no hour twice
    known('41-hour week with a 13-hour day owes 1 hour',[shift(11,13)]+[shift(d,7)for d in range(12,16)],[],*W,{'2027-01-11':(13,12,1,0),**{f'2027-01-{d}':(7,7,0,0)for d in range(12,16)}})
    known('daily then weekly',[shift(d,13)for d in(11,12,13)]+[shift(14,6)],[],*W,{**{f'2027-01-{d}':(13,12,1,0)for d in(11,12,13)},'2027-01-14':(6,4,2,0)})
    known('consecutive then weekly',[shift(d,10)for d in(11,12,13)]+[entry(j(14,'18:00'),j(15,'08:00'))],[],*W,{**{f'2027-01-{d}':(10,10,0,0)for d in(11,12,13)},'2027-01-14':(6,6,0,0),'2027-01-15':(8,4,4,0)})
    known('daily and consecutive excess on different hours',[night,entry(j(12,'14:00'),j(12,'20:00'))],[],*W,{'2027-01-11':(6,6,0,0),'2027-01-12':(14,10,4,0)})
    known('overlapping entries are counted once',[shift(11,8),shift(11,8)],[],*W,{'2027-01-11':(8,8,0,0)})
    # --- meals
    e=entry(j(11,'18:00'),j(12,'08:30'))
    known('30-minute meal is unpaid and does not restart the count',[e],[meal(e,j(12,'00:00'),j(12,'00:30'))],*W,{'2027-01-11':(6,6,0,0),'2027-01-12':(8,6,2,0)})
    e=entry(j(11,'18:00'),j(12,'06:20'))
    known('short meal is paid work',[e],[meal(e,j(12,'00:00'),j(12,'00:20'))],*W,{'2027-01-11':(6,6,0,0),'2027-01-12':(19/3,6,1/3,0)})
    known('clocking out for a meal gives the same answer',[entry(j(11,'18:00'),j(12,'00:00')),entry(j(12,'00:30'),j(12,'08:30'))],[],*W,{'2027-01-11':(6,6,0,0),'2027-01-12':(8,6,2,0)})
    known('two hours off starts a new run',[entry(j(11,'18:00'),j(12,'00:00')),entry(j(12,'02:00'),j(12,'10:00'))],[],*W,{'2027-01-11':(6,6,0,0),'2027-01-12':(8,8,0,0)})
    e=shift(11,13)
    known('meal brings a 13-hour day to 12.5',[e],[meal(e,j(11,'12:00'),j(11,'12:30'))],*W,{'2027-01-11':(12.5,12,.5,0)})
    # --- missed paid rests (COMPS 5.2.3-5.2.4, INFO #4 Example 9 and footnote 20)
    e=shift(11,12)
    known('12-hour day with 3 missed rests owes 30 minutes at overtime',[e],[missed(e,j(11,t))for t in('09:00','13:00','17:00')],*W,{'2027-01-11':(12,12,.5,.5)})
    week=[shift(d,10)for d in(11,12,13,14)]
    known('missed rest crosses 40 hours',week,[missed(week[3],j(14,'10:00'))],*W,{**{f'2027-01-{d}':(10,10,0,0)for d in(11,12,13)},'2027-01-14':(10,10,1/6,1/6)})
    known('INFO 4 Example 9: 80 minutes of overtime',week,[missed(x,j(d,t))for x,d in zip(week,(11,12,13,14))for t in('09:00','14:00')],*W,{**{f'2027-01-{d}':(10,31/3,0,1/3)for d in(11,12,13)},'2027-01-14':(10,9,4/3,1/3)})
    e=shift(11,11+55/60)
    known('missed rest straddles 12 hours',[e],[missed(e,j(11,'09:00'))],*W,{'2027-01-11':(11+55/60,12,1/12,1/6)})
    e=shift(11,8)
    known('missed rest without overtime',[e],[missed(e,j(11,'09:00'))],*W,{'2027-01-11':(8,49/6,0,1/6)})
    e=entry(j(11,'18:00'),j(12,'06:00'))
    known('missed rest extends 12 consecutive hours',[e],[missed(e,j(12,'03:00'))],*W,{'2027-01-11':(6,6,0,0),'2027-01-12':(6,6,1/6,1/6)})
    # --- daylight saving: clocks lose an hour March 14, 2027 and gain one November 7, 2027
    rows=known('spring night across the workweek edge',[entry('2027-03-13T18:00'+MST,'2027-03-14T08:00'+MDT)],[],'2027-03-13','2027-03-14',{'2027-03-13':(6,6,0,0),'2027-03-14':(7,6,1,0)})
    assert [r['week_start']for r in rows]==['2027-03-07','2027-03-14']
    known('spring day is 23 hours',[entry('2027-03-14T00:00'+MST,'2027-03-15T00:00'+MDT)],[],'2027-03-14','2027-03-20',{'2027-03-14':(23,12,11,0)})
    known('fall night has 15 hours',[entry('2027-11-06T18:00'+MDT,'2027-11-07T08:00'+MST)],[],'2027-11-06','2027-11-07',{'2027-11-06':(6,6,0,0),'2027-11-07':(9,6,3,0)})
    known('fall day is 25 hours',[entry('2027-11-07T00:00'+MDT,'2027-11-08T00:00'+MST)],[],'2027-11-07','2027-11-13',{'2027-11-07':(25,12,13,0)})
    # --- midweek periods: the whole workweek counts, only days inside are returned
    week=[shift(d,10)for d in(10,11,12,13)]+[shift(14,5)]
    known('first part of a split week',week,[],'2027-01-10','2027-01-13',{f'2027-01-{d}':(10,10,0,0)for d in(10,11,12,13)})
    known('second part of a split week',week,[],'2027-01-14','2027-01-27',{'2027-01-14':(5,0,5,0)})
    known('second half of a night in a new period',[night],[],'2027-01-12','2027-01-25',{'2027-01-12':(8,6,2,0)})
    e=entry(j(11,'07:00'),None);known('open entry is left out',[e],[missed(e,j(11,'10:00'))],*W,{})
    run("select*from workforce.classify_time('[]','[]','2027-01-02','2027-01-01');",error='valid date range')
    # --- exempt staff and owners
    for kind in('SALARIED_EXEMPT','OWNER'):
        run(f"insert into workforce.employment_types(staff_id,effective_from,kind)values('{D}','2027-01-10','{kind}')on conflict(staff_id,effective_from)do update set kind=excluded.kind;")
        e=entry(j(11,'07:00'),j(11,'20:00'),D)
        known(kind+' has no overtime or rest pay',[e],[missed(e,j(11,'10:00'))],*W,{'2027-01-11':(13,13,0,0)})
    run(f"delete from workforce.employment_types where staff_id='{D}';")
    # --- wage standards and floors either side of January 1, 2027
    def value(q):return run(f'select {q};')
    assert value("workforce.minimum_wage_cents('2026-12-31')")=='1682'and value("workforce.minimum_wage_cents('2027-01-01')")=='1817'
    assert value("workforce.exempt_weekly_cents('2026-12-31')")=='111123'and value("workforce.exempt_weekly_cents('2027-01-01')")=='115123'
    for day in('2025-12-31','2028-01-01'):run(f"select workforce.minimum_wage_cents('{day}');",error='Minimum wage needs setup')
    # 2026: $1,111.23 x 52 = $57,783.96
    run("select workforce.require_legal_rate('SALARIED_EXEMPT','2026-12-31','ANNUAL_SALARY',5778396);")
    run("select workforce.require_legal_rate('SALARIED_EXEMPT','2026-12-31','ANNUAL_SALARY',5778395);",error='below the exempt minimum of $1111.23')
    def rate(staff,day,cents,basis='HOURLY',error=None):people('rate',{'staff_id':staff,'effective_on':day,'amount_cents':cents,'basis':basis,'reason':'Check'},error=error)
    def kind(staff,day,value,version=None,actor=A,error=None):rules('employment_type',{'staff_id':staff,'effective_from':day,'kind':value,'version':version},actor=actor,error=error)
    rate(B,'2026-12-31',1681,error='below the minimum wage of $16.82');rate(B,'2026-12-31',1682)
    rate(B,'2027-01-01',1816,error='below the minimum wage of $18.17');rate(B,'2027-01-01',1817)
    rate(D,'2026-12-30',1000000,'ANNUAL_SALARY')
    kind(D,'2026-12-01','HOURLY',error='does not meet the minimum');kind(D,'2026-12-01','OWNER')
    assert value(f"workforce.employment_type('{D}','2026-11-30')is null")=='t'and value(f"workforce.employment_type('{D}','2027-05-05')")=='OWNER'
    rate(D,'2027-01-01',1,'HOURLY')
    kind(D,'2027-02-02','SALARIED_EXEMPT',error='must start on a Sunday');kind(D,'2027-02-07','SALARIED_EXEMPT',error='does not meet the minimum')
    rate(D,'2027-02-07',5986396,'ANNUAL_SALARY');kind(D,'2027-02-07','SALARIED_EXEMPT')
    rate(D,'2027-02-08',5986395,'ANNUAL_SALARY',error='below the exempt minimum of $1151.23');rate(D,'2027-02-08',9000,error='must be paid a salary')
    kind(C,'2027-01-03','SALARIED_NONEXEMPT')
    rate(C,'2027-01-03',3779359,'ANNUAL_SALARY',error='below the minimum wage');rate(C,'2027-01-03',3779360,'ANNUAL_SALARY')
    kind(D,'2027-02-07','HOURLY',error='refresh before saving');kind(B,'2027-01-03','HOURLY',actor=B,error='Assigned manager')
    standard={'effective_from':'2028-01-01','effective_until':'2028-12-31','boulder_cents':1900,'boulder_source':'Synthetic','colorado_cents':1950,'colorado_source':'Synthetic','exempt_weekly_cents':None,'exempt_source':None,'version':None}
    rules('wage_standard',{**standard,'effective_from':'2027-12-01'},error='overlap');rules('wage_standard',standard,actor=B,error='Assigned manager')
    key=uid();rules('wage_standard',standard,key);rules('wage_standard',standard,key);rules('wage_standard',standard,error='Wage standards changed')
    assert value("workforce.minimum_wage_cents('2028-06-01')")=='1950'
    run("select workforce.exempt_weekly_cents('2028-06-01');",error='Exempt salary minimum needs setup') # a year saved without one
    run('select public.workforce_time_rules_read();',B,'authenticated','Assigned manager')
    assert len(read('workforce_time_rules_read()',A)['standards'])==3
    checks.append('wage floors, types and standards')
    # --- breaks on a live shift
    def add(staff,start,end='null',id=None):
        id=id or uid();run(f"insert into public.time_entries(id,staff_id,clock_in_at,clock_out_at)values('{id}','{staff}',{start},{end});");return id
    live=add(B,"now()-interval'5 hours'")
    assert read('workforce_break_read()',B)['rest_due']==1 and read('workforce_break_read()',C)['entry']is None
    brk('start_meal',{'entry_id':live},actor=C,error='your own time entry');brk('start_meal',{'entry_id':live},actor=A,error='your own time entry')
    m=uid();brk('start_meal',{'entry_id':live},m,B);brk('start_meal',{'entry_id':live},m,B);brk('start_meal',{'entry_id':live},actor=B,error='already in progress')
    brk('end_meal',{},m,C,error='your own time entry');brk('end_meal',{},m,B);brk('end_meal',{},m,B)
    def tap(_):
        try:brk('report_missed_rest',{'entry_id':live},actor=B);return True
        except AssertionError as x:assert'No more paid rest breaks'in str(x),x;return False
    with ThreadPoolExecutor(4)as pool:assert sum(pool.map(tap,range(4)))==1
    brk('correct',{'entry_id':live,'kind':'MEAL','starts_at':'2026-12-01T10:00-07:00','ends_at':'2026-12-01T10:30-07:00','version':None,'reason':'x'},actor=B,error='Assigned manager')
    # Clocking out during a meal: submission waits, then the meal ends with the shift.
    m=uid();brk('start_meal',{'entry_id':live},m,B);run(f"update public.time_entries set clock_out_at=clock_timestamp()where id='{live}';")
    today=run("select(now()at time zone'America/Denver')::date;");current=uid()
    cmd('period',{'starts_on':today,'ends_on':today},current);cmd('submit_time',{},current,B,error='End the open meal')
    run(f"delete from workforce.periods where id='{current}';")
    brk('end_meal',{},m,B);assert run(f"select b.ends_at=e.clock_out_at from workforce.breaks b join public.time_entries e on e.id=b.entry_id where b.id='{m}'")=='t'
    run(f"delete from public.time_entries where id='{live}';");assert run(f"select count(*)from workforce.breaks where entry_id='{live}'")=='0'
    checks.append('staff break actions')
    # --- approval, corrections, closing (Tuesday December 8, 2026, 7:00 am to 7:30 pm)
    t=add(B,"'2026-12-08T07:00-07:00'","'2026-12-08T19:30-07:00'");other=add(C,"'2026-12-08T08:00-07:00'","'2026-12-08T16:00-07:00'")
    pid=uid();cmd('period',{'starts_on':'2026-12-06','ends_on':'2026-12-19'},pid)
    def approved():return run(f"select approved_at is not null and fingerprint=workforce.time_fingerprint(staff_id,'2026-12-06','2026-12-19')from workforce.time_approvals where period_id='{pid}'and staff_id='{B}'")=='t'
    def settle():cmd('submit_time',{},pid,B);cmd('approve_time',{'staff_id':B},pid);assert approved()
    settle()
    fix={'entry_id':t,'kind':'MEAL','starts_at':'2026-12-08T12:00-07:00','ends_at':'2026-12-08T12:30-07:00','version':None,'reason':'Forgot to tap'}
    for bad,why in(({'starts_at':'2026-12-08T06:00-07:00'},'inside its time entry'),({'ends_at':'2026-12-08T20:00-07:00'},'inside its time entry'),({'reason':' '},'Give a reason')):brk('correct',{**fix,**bad},error=why)
    x=uid();brk('correct',fix,x);assert not approved()
    brk('correct',{**fix,'starts_at':'2026-12-08T12:15-07:00','ends_at':'2026-12-08T13:00-07:00'},error='overlaps another meal')
    settle();brk('correct',{**fix,'ends_at':'2026-12-08T12:45-07:00','version':1},x);assert not approved()
    brk('correct',{**fix,'version':1},x,error='This break changed');brk('correct',{**fix,'version':2},x)
    settle();gone=uid();brk('correct',{**fix,'kind':'MISSED_REST','ends_at':None,'starts_at':'2026-12-08T09:00-07:00'},gone);assert not approved()
    settle();brk('remove',{'version':1,'reason':'Entered twice'},gone);assert not approved()
    brk('correct',{**fix,'kind':'MISSED_REST','ends_at':None,'starts_at':'2026-12-08T09:00-07:00'},gone)
    assert run(f"select count(*)from workforce.breaks where id='{gone}'")=='0' # a late retry cannot bring it back
    brk('correct',{**fix,'kind':'MISSED_REST','ends_at':None,'starts_at':'2026-12-08T09:00-07:00'})
    assert run("select count(*)from workforce.audit where action='break:remove'and details->'before'->>'kind'='MISSED_REST'")=='1'
    checks.append('break changes cancel approval')
    cmd('submit_time',{},pid,C);cmd('approve_time',{'staff_id':C},pid,C,error='cannot approve your own time');cmd('approve_time',{'staff_id':C},pid)
    cmd('close_period',{},pid,error='current and approved');settle()
    checks.append('self-approval')
    # With no types and no wage standards at all, live hours still come back; an open shift does not.
    late=uid();rows=run(f"begin;delete from workforce.employment_types;delete from workforce.pay_rates;delete from workforce.wage_standards;insert into public.time_entries(id,staff_id,clock_in_at)values('{late}','{D}','2026-12-09T08:00-07:00');select jsonb_agg(jsonb_build_array(staff_id,work_day,worked_hours)order by staff_id)from workforce.live_time(null,'2026-12-06','2026-12-19');rollback;")
    assert json.loads(rows)==[[B,'2026-12-08',12],[C,'2026-12-08',8]],rows
    checks.append('live hours without setup')
    # Privacy: staff see only their own hours and breaks; managers see everyone.
    span="workforce_hours_read('2026-12-06','2026-12-19')"
    mine=read(span,B);assert len(mine['breaks'])==2 and {h['staff_id']for h in mine['hours']}=={B}
    assert mine['hours'][0]['worked_hours']==12 and abs(mine['hours'][0]['overtime_hours']-1/6)<1e-9
    assert {h['staff_id']for h in read(span,A)['hours']}=={B,C}
    hidden=read(span,D);assert hidden=={'hours':[],'open':[],'needs_type':[],'breaks':[]}
    for role in('anon','authenticated'):
        for table in('breaks','wage_standards','employment_types'):run(f'select*from workforce.{table};',B,role,'permission denied')
        run("select*from workforce.live_time(null,'2026-12-06','2026-12-19');",B,role,'permission denied')
    for call in("workforce_break_read()",span,'workforce_time_rules_read()'):run(f'select public.{call};',role='anon',error='permission denied')
    # Closing freezes breaks, and workforce_read never returns either snapshot.
    before=json.loads(run("select jsonb_agg(to_jsonb(l))from workforce.live_time(null,'2026-12-06','2026-12-19')l;"))
    cmd('close_period',{},pid)
    snap=json.loads(run(f"select break_snapshot from workforce.periods where id='{pid}';"))
    assert len(snap)==2 and set(snap[0])=={'id','staff_id','entry_id','kind','starts_at','ends_at'}
    assert json.loads(run(f"select jsonb_agg(to_jsonb(l))from workforce.periods p cross join lateral workforce.classify_time(p.time_snapshot,p.break_snapshot,p.starts_on,p.ends_on)l where p.id='{pid}';"))==before
    for actor in(D,B,A,C):
        period=next(p for p in read("workforce_read('2026-12-01','2026-12-31')",actor)['periods']if p['id']==pid)
        assert period['state']=='CLOSED'and not{'break_snapshot','time_snapshot'}&set(period),actor
    brk('correct',{**fix,'version':3},x,error='Finalized time');brk('remove',{'version':3,'reason':'x'},x,error='Finalized time')
    kind(B,'2026-12-13','HOURLY',error='Time is finalized through 2026-12-19')
    # An administrator deleting the live entry still works and leaves the frozen copy alone.
    run(f"delete from public.time_entries where id='{t}';")
    assert json.loads(run(f"select break_snapshot from workforce.periods where id='{pid}';"))==snap
    checks.append('privacy, frozen breaks and closed periods')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
