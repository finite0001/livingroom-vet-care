#!/usr/bin/env python3
"""The reads and commands from before in-house payroll ask for a two-step sign-in when they are about someone else's pay. Synthetic, disposable PostgreSQL."""
import json
import uuid
from harness import A,B,C,cmd,run,start,stop
from inhouse_fixture import D,call,employer_setup,frozen,lit,pay,people,people_setup,w4_setup
checks=[];done=checks.append;STEP='Two-step sign-in required'
def own_only(answer,me,*lists): return all(row['staff_id']==me for name in lists for row in answer[name])
try:
    start();people_setup();employer_setup();w4_setup(B,D)
    P,R,_=frozen('2026-04-05','2026-04-18','2026-04-24',{B:['2026-04-06'],D:['2026-04-06']})
    Q=str(uuid.uuid4());cmd('period',{'starts_on':'2026-12-20','ends_on':'2027-01-02'},Q)
    for who in (B,D):
        people('bonus',{'staff_id':who,'period_id':Q,'amount_cents':5000,'reason':'Synthetic','discretionary':True})
        pay('reimbursement',{'staff_id':who,'period_id':Q,'amount_cents':1200,'category':'SUPPLIES','reason':'Synthetic','spent_on':'2026-12-21'})
        people('benefit',{'staff_id':who,'title':'Synthetic','provider':'Synthetic','form_version':'1','form_url':'https://example.com/form','due_on':'2026-12-31'})
    people('review_cycle',{'target_id':D,'title':'Synthetic','ends_at':'2030-01-01T00:00:00Z','min_responses':3,'reviewers':[A,B,C]})
    see=lambda fn,who,aal='aal1':call(fn+'()',who,aal=aal)

    # An employee's answers are the same either way, and hold nobody else's rows.
    for fn in ('people_read','payroll_read'):
        for who in (B,C): assert see(fn,who)==see(fn,who,'aal2') and see(fn,who)['two_step_needed'] is False and see(fn,who)['can_pay'] is False
    mine=see('people_read',B);assert own_only(mine,B,'rates','bonuses','benefits') and mine['rates'] and mine['bonuses'] and mine['benefits'] and own_only(see('payroll_read',B),B,'reimbursements')
    done('an employee sees the same own rows with or without a second step')

    # A pay manager with only a password sees their own rows and is told that the rest was left out.
    for who in (A,D):
        low,high=see('people_read',who),see('people_read',who,'aal2')
        assert (low['can_pay'],low['two_step_needed'],high['two_step_needed'])==(True,True,False) and own_only(low,who,'rates','bonuses','benefits') and low['results']==[] and set(low)==set(high),low
        assert {r['staff_id'] for r in high['rates']}=={B,D} and len(high['bonuses'])==2 and low['staff']==high['staff'] and len(high['cycles'])==1 and len(low['cycles'])==(who==A)
        low,high=see('payroll_read',who),see('payroll_read',who,'aal2')
        assert (low['can_pay'],low['two_step_needed'],high['two_step_needed'])==(True,True,False) and (low['staff'],low['matches'],low['adjustments'],low['provider'])==([],[],[],None) and own_only(low,who,'reimbursements') and set(low)==set(high)
        assert all(set(p)=={'id','starts_on','ends_on','state'} for p in low['periods']) and high['staff'] and len(high['reimbursements'])==2 and high['periods'][-1]['payday']=='2026-04-24' and (low['me'],low['can_close'],low['can_submit'])==(high['me'],high['can_close'],high['can_submit'])
    assert [r['staff_id'] for r in see('people_read',D)['rates']]==[D]
    done('a pay manager with only a password sees only their own rows, and is told so')

    # What is always about other people is refused. Nothing is written.
    before=run("select count(*)from workforce.audit;")
    call(f"payroll_period('{P}')",A,error=STEP,aal='aal1');assert call(f"payroll_period('{P}')",A)['runs'][0]['id']==R;call(f"payroll_period('{P}')",B,error='Assigned manager',aal='aal1')
    hint=run(f"do $$declare h text;begin perform public.payroll_period('{P}');exception when insufficient_privilege then get stacked diagnostics h=pg_exception_hint;if h<>'TWO_STEP_REQUIRED'then raise exception 'hint %',h;end if;raise notice 'ok';end$$;",A,'authenticated',aal='aal1');assert hint in('','DO')
    order=lambda fn,action,data,who=A,error=STEP:call(f"{fn}('{action}','{uuid.uuid4()}',{lit(data)})",who,error=error,aal='aal1')
    for action in ('payday','match','adjustment','reimbursement','freeze','export','decide_adjustment','submit'): order('payroll_command',action,{})
    for action in ('rate','bonus','payroll'): order('people_command',action,{});order('people_command',action,{},B,'Assigned manager')
    order('workforce_time_rules_command','employment_type',{'staff_id':B});order('workforce_sick_command','separate',{'staff_id':B});order('workforce_pto_command','payout',{})
    call("payroll_codes_save('synthetic','{}'::jsonb,0)",A,error=STEP,aal='aal1');call("payroll_codes_save('synthetic','{}'::jsonb,0)",B,error='Assigned manager',aal='aal1')
    assert run("select count(*)from workforce.audit;")==before
    done('saved payrolls, pay rates, bonuses, employment types and leave payouts need the second step')

    # Who may manage time and pay: given or taken away only with the second step. Nothing but the administrator role is needed to start.
    held=lambda:run("select coalesce(string_agg(staff_id||':'||time_manager||pay_manager,','order by staff_id),'')from workforce.access;")
    was=held()
    for who,time,pays in ((C,True,False),(C,False,True),(D,False,False),(A,False,False)): call(f"workforce_command('access','{who}',{lit({'time_manager':time,'pay_manager':pays})})",A,error=STEP,aal='aal1')
    call(f"workforce_command('access','{C}',{lit({'time_manager':True,'pay_manager':True})})",B,error='Administrator required',aal='aal1');assert held()==was
    hint=run(f"do $$declare h text;begin perform public.workforce_command('access','{C}','{{}}');exception when insufficient_privilege then get stacked diagnostics h=pg_exception_hint;if h<>'TWO_STEP_REQUIRED'then raise exception 'hint %',h;end if;raise exception 'as expected';end$$;",A,'authenticated',aal='aal1',error='as expected')
    first=run("begin;delete from workforce.access where true;select set_config('request.jwt.claims','"+json.dumps({'sub':A,'aal':'aal2'})+"',true);"+f"set local role authenticated;select public.workforce_command('access','{A}','{json.dumps({'time_manager':True,'pay_manager':True})}');select public.payroll_read()->>'can_pay';rollback;",A);assert first.splitlines()[-1]=='true' and held()==was
    done('access to time and pay is given and taken away only with the second step, and the first administrator can start from nothing')

    # Everyday work about hours, leave and people still needs only a password.
    order('workforce_pto_command','waiting',{'days':30},error=None);order('people_command','benefit',{'staff_id':C,'title':'Synthetic','provider':'Synthetic','form_version':'1','form_url':'https://example.com/form','due_on':'2026-12-31'},error=None)
    for fn in ("workforce_read('2026-04-01','2026-04-30')","workforce_hours_read('2026-04-01','2026-04-30')",'workforce_time_rules_read()','workforce_sick_setup()','workforce_pto_setup()',f"workforce_leave_statement('{B}')",'payroll_codes_read()'):
        assert 'cents' not in json.dumps({k:v for k,v in call(fn,A,aal='aal1').items() if k!='standards'}),fn
    done('time, leave and scheduling work as before and hold no amounts')

    # One switch for everything.
    run("insert into workforce.inhouse_settings(only_row,require_two_step)values(true,false)on conflict(only_row)do update set require_two_step=false;")
    for fn in ('people_read','payroll_read'): assert see(fn,A)==see(fn,A,'aal2') and see(fn,A)['two_step_needed'] is False
    assert call(f"payroll_period('{P}')",A,aal='aal1')['id']==P
    done('the existing setting turns it off everywhere at once')
    for fn in ('people_read()','payroll_read()',f"payroll_period('{P}')"):
        for role in ('anon','service_role'): call(fn,A,role,'permission denied')
    done('nobody new may call these')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
