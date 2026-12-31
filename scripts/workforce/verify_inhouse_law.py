#!/usr/bin/env python3
"""Tax year readiness: reviews, two-person sign-off, watcher findings, yearly confirmations and the gate on freezing and approving. Synthetic data only."""
import datetime
import json
import uuid
from harness import A,B,run,start,stop
from inhouse_fixture import D,E,EMPLOYER,ROLES,TAXES,W4,approve_run,call,deductions,employer_setup,frozen,liabilities,lit,pay,people_setup,service,special,stub,txt,write_stubs
checks=[]
def done(label): checks.append(label)
def count(sql): return int(run(f'select count(*)from {sql};'))
def read(year,actor=A,rules=None,error=None): return call(f"payroll_law_read({year}{','+lit(rules) if rules else ''})",actor,error=error)
def review(key,year=2026,result='UNCHANGED',version='SYN-1',actor=A,id=None,error=None,aal='aal2',**more):
    identity=id or str(uuid.uuid4());call(f"payroll_law_review_save('{identity}',{lit({'key':key,'year':year,'result':result,'tables_version':version,**more})})",actor,error=error,aal=aal);return identity
def sign(actor,year=2026,version='SYN-1',id=None,error=None,aal='aal2',keys=None):
    """keys: what the server's register says the year needs. Here 2026 has two values and other years one."""
    keys=(['us.example','co.example'] if year==2026 else ['us.example']) if keys is None else keys
    return service(f"payroll_law_signoff('{id or uuid.uuid4()}','{actor}',{year},{txt(version)},{txt(aal)},array[{','.join(txt(k) for k in keys)}]::text[])",error)
def answer(id,decision,note='',actor=D,error=None,aal='aal2'): return call(f"payroll_law_challenge_decide('{id}','{decision}',{txt(note)})",actor,error=error,aal=aal)
def denied(answer,message): assert answer['code']=='42501' and message in answer['message'] and 'reviews' not in answer,answer
def audit_read(actor,year=2026,rules=None,error=None,aal='aal2'): return service(f"payroll_law_audit_read('{actor}',{year},{lit(rules) if rules else 'null'},{txt(aal)})",error)
def confirm(data,actor=A,id=None,error=None): identity=id or str(uuid.uuid4());call(f"payroll_law_confirm_save('{identity}',{lit(data)})",actor,error=error);return identity
def watch(findings,error=None): return service(f"payroll_law_findings_write({lit(findings)})",error)
def close(id,status,reason='',actor=A,error=None): return call(f"payroll_law_finding_close('{id}','{status}',{txt(reason)})",actor,error=error)
GATE='2026 tax tables have not been reviewed. Open Payroll setup, Ready for 2026.'
try:
    start(signed=());people_setup();employer_setup()
    for s in (B,D): call(f"payroll_tax_profile_save('{uuid.uuid4()}','{s}',{lit({'effective_on':'2026-01-01','w4':W4})})",A);deductions(s)
    for table in ('law_reviews','law_year_signoffs','law_challenge_decisions','law_findings','law_confirmations'): assert count(f'workforce.{table}')==0

    # Nothing is seeded, so nothing in an unsigned year can be frozen, by either path.
    seen=read(2026);assert seen['signed_off'] is False and seen['tables_version'] is None and seen['latest_tables_version'] is None and seen['can_sign'] is False and seen['reviews']==seen['signoffs']==seen['findings']==seen['years_with_approved_paystubs']==[]
    try: frozen('2026-04-05','2026-04-18','2026-04-24',{B:['2026-04-06'],D:['2026-04-07']});raise SystemExit('an unsigned year was frozen')
    except AssertionError as refused: assert GATE in str(refused),refused
    P1=run("select id from workforce.periods where starts_on='2026-04-05';");off={'payday':'2026-04-28','period':{'starts_on':'2026-04-05','ends_on':'2026-04-18'},'request':{'people':[{'staffId':B,'earnings':[{'kind':'REGULAR','hours':1,'cents':2500}]}]}}
    special('OFF_CYCLE',off,error=GATE);assert count('workforce.payroll_runs')==0
    contractor=str(uuid.uuid4());call(f"payroll_contractor_save('{contractor}',{lit({'name':'Synthetic Contractor','outside_us':False,'active':True,'entity_type':'C_CORPORATION','tax_form':'W-9','tax_form_on':'2026-01-05','tin_status':'OK','gave_ssn':False,'new_hire_reported':False})},0)",A)
    special('US_CONTRACTOR',{**off,'request':{'contractors':[{'paymentId':'synthetic-1','contractorId':contractor,'displayName':'Synthetic Contractor','paidOn':'2026-04-28','grossCents':1000,'reportableCents':1000,'backupWithholdingCents':0,'netCents':1000,'method':'CHECK'}]}},error=GATE)
    # A skipped payroll figures no tax, so it passes.
    approve_run(special('SKIP',{**off,'request':{}}));assert count('workforce.payroll_approvals')==1
    done('no payroll can be frozen for a payday in a year nobody signed, and the refusal says where to go')

    today=run("select(now()at time zone'America/Denver')::date;")
    # Reviews: a pay manager or an administrator, two-step, append-only, the newest counts.
    sign(A,error='2 value(s) must still be checked against these 2026 tax tables');sign(A,keys=[],error='Send the list of values');service(f"payroll_law_signoff('{uuid.uuid4()}','{A}',2026,'SYN-1','aal2')",'Send the list of values')
    for bad in ({'key':'9bad'},{'key':'a b'},{'result':'MAYBE'},{'version':''},{'version':'a b'},{'extra':1}): review(**{'key':'us.example','error':'Invalid request',**bad})
    review('us.example',note='Notice 123456789',error='Keep the note short');review('us.example',year=1999,error='Choose a year');review('us.example',year='2026',error='Choose a year');review('us.example',actor=B,error='Assigned manager');review('us.example',actor=E,error='Active staff access required');review('us.example',aal='aal1',error='Two-step sign-in required')
    key=review('us.example',result='PROBLEM',note='Synthetic page');review('us.example',result='PROBLEM',note='Synthetic page',id=key);review('us.example',id=key,error='already used')
    assert read(2026)['can_sign'] is False;sign(A,error='A problem is recorded for 2026');review('us.example',actor=D,note='Synthetic publication, page 3');review('co.example');seen=read(2026)
    assert [(r['key'],r['result'],r['note'],r['reviewed_by'],r['tables_version']) for r in seen['reviews']]==[('us.example','PROBLEM','Synthetic page','Synthetic Admin','SYN-1'),('us.example','UNCHANGED','Synthetic publication, page 3','Synthetic Second','SYN-1'),('co.example','UNCHANGED','','Synthetic Admin','SYN-1')] and read(2027)['reviews']==seen['reviews'] and read(2025)['reviews']==[] and seen['reviews'][0]['reviewed_on']==today
    assert seen['latest_tables_version']=='SYN-1' and seen['can_sign'];read(2026,B,error='Assigned manager');read(1,error='Choose a year')
    done('each review names the value, the year, the result, the tables version and who; none is edited')

    # Two different people, one of whom may be the accountant with a current grant.
    sign(B,error='Assigned manager');sign(E,error='Auditor access required');sign(A,aal='aal1',error='Two-step sign-in required');sign(A,version='SYN-2',error='2 value(s) must still be checked');sign(A,keys=['us.example','co.example','us.other'],error='1 value(s) must still be checked against these 2026 tax tables before signing, starting with us.other')
    one=str(uuid.uuid4());first=sign(D,id=one);assert first['signed_off'] is False and sign(D,id=one)==first;sign(D,error='You already signed for 2026');sign(D,version='SYN-9',id=one,error='already used');assert read(2026,D)['can_sign'] is False and read(2026)['can_sign']
    special('OFF_CYCLE',off,error=GATE)
    soon=(datetime.date.today()+datetime.timedelta(days=30)).isoformat()+'T00:00:00Z'
    def grant(who): g=str(uuid.uuid4());call(f"payroll_auditor_command('grant','{g}',{lit({'auditor_id':who,'expires_at':soon,'note':'Synthetic review'})})",A);return g
    run(f"insert into auth.users values('{E}','accountant@example.test',now(),null);");G=grant(E);sign(E,aal='aal1',error='Two-step sign-in required')
    facts=lambda params,error=None:call(f"auditor_read('law_readiness',{lit(params)})",E,error=error)
    assert facts({'year':2026})['data']['can_sign'] and facts({'year':2026})['data']['reviews']==seen['reviews'];facts({},'Choose a year')
    # The server reads the same facts for the accountant, and each read is logged.
    logged=lambda:count(f"workforce.auditor_access_log where auditor_id='{E}'and grant_id='{G}'and resource='law_readiness'");before=logged();got=audit_read(E);assert got==facts({'year':2026})['data'] and got['can_sign'] and got['watcher_last_delivered_on'] is None and logged()==before+2
    audit_read(E,1,error='Choose a year');denied(audit_read(E,aal='aal1'),'Two-step sign-in required');audit_read(A,error='separate from staff access');audit_read(uuid.uuid4(),error='Auditor access required');assert logged()==before+3
    signed=sign(E);assert signed['signed_off'] and signed['tables_version']=='SYN-1' and signed['year']==2026
    assert [{k:s[k] for k in('year','role','signed_by','signed_on','tables_version')} for s in read(2026)['signoffs']]==[{'year':2026,'role':'CLINIC','signed_by':'Synthetic Second','signed_on':today,'tables_version':'SYN-1'},{'year':2026,'role':'OUTSIDE_ACCOUNTANT','signed_by':'accountant@example.test','signed_on':today,'tables_version':'SYN-1'}] and facts({'year':2026})['data']['can_sign'] is False
    assert json.loads(run(f"select details from workforce.audit where action='inhouse:law_signoff'and actor='{E}';"))=={'year':2026,'tables_version':'SYN-1','keys':2,'role':'OUTSIDE_ACCOUNTANT','grant_id':G}
    # Signing is the only thing the accountant can write, and two accountants are not enough.
    call(f"payroll_law_review_save('{uuid.uuid4()}',{lit({'key':'x','year':2026,'result':'UNCHANGED','tables_version':'SYN-1'})})",E,error='Active staff access required');confirm({'year':2026,'kind':'FAMLI_EMPLOYEE_COUNT','count':3},E,error='Active staff access required');read(2026,E,error='Active staff access required')
    F=str(uuid.uuid4());grant(F);review('us.example',2029,version='SYN-3');sign(E,2029,'SYN-3');assert sign(F,2029,'SYN-3')['signed_off'] is False and sign(D,2029,'SYN-3')['signed_off']
    call(f"payroll_auditor_command('revoke','{G}',{{}})".replace('{}',"'{}'::jsonb"),A);sign(E,2030,error='Auditor access required');denied(audit_read(E),'Auditor access required');assert read(2026)['signed_off']
    done('a year needs two different people with two-step sign-in, at least one on staff; the accountant can sign and write nothing else')

    # Signed: the same payroll goes through, and the server is told which tables were signed.
    R1=pay('freeze',{'period_id':P1,'version':0,'reason':''});approve_run(R1);law=service(f"payroll_calc_inputs('{A}','{R1}','aal2')")['law_year'];assert law=={'year':2026,'signed_off':True,'tables_version':'SYN-1','challenged':False}
    rows=[stub(R1,B,'2026-04-24','2026-04-05','2026-04-18',20000,TAXES),stub(R1,D,'2026-04-24','2026-04-05','2026-04-18',24000,TAXES)];owed=liabilities(R1,'2026-04-24',rows)
    # The server says which tables it worked with, and only the signed ones will do.
    for other in (None,{},{'2026':'SYN-2'},{'2027':'SYN-1'}): write_stubs(R1,rows,owed,tables=other,error='The 2026 tax tables changed since they were signed')
    write_stubs(R1,rows,owed,tables={'2026':'SYN-1'});assert read(2031)['years_with_approved_paystubs']==[2026]
    R2=special('OFF_CYCLE',off);special('OFF_CYCLE',{**off,'payday':'2027-01-08'},error='2027 tax tables have not been reviewed. Open Payroll setup, Ready for 2027.')
    # One person's report after the sign-off stops nothing by itself. A second person confirms it, and only then is the year blocked.
    lone=review('us.example',result='UPDATED');seen=read(2026);assert seen['signed_off'] and seen['challenged'] and seen['voided_signoffs']==[] and [(c['id'],c['key'],c['result'],c['reviewed_by'],c['can_decide']) for c in seen['challenges']]==[(lone,'us.example','UPDATED','Synthetic Admin',False)]
    assert read(2026,D)['challenges'][0]['can_decide'] and [w['id'] for w in call('payroll_waiting_for_me()',D) if w['kind']=='LAW_CHALLENGE']==[lone] and not [w for w in call('payroll_waiting_for_me()',A) if w['kind']=='LAW_CHALLENGE']
    answer(lone,'CONFIRMED',actor=A,error='Someone other than the person who reported this');answer(lone,'CONFIRMED',actor=B,error='Assigned manager');answer(lone,'CONFIRMED',aal='aal1',error='Two-step sign-in required');answer(lone,'MAYBE',error='Invalid request');answer(str(uuid.uuid4()),'CONFIRMED',error='Record not found')
    assert answer(lone,'CONFIRMED')['signed_off'] is False;answer(lone,'CONFIRMED');answer(lone,'DISMISSED','Synthetic',error='already decided')
    seen=read(2026);assert not seen['signed_off'] and not seen['challenged'] and seen['signoffs']==[] and [s['void_reason'] for s in seen['voided_signoffs']]==['UPDATED_LATER']*2
    approve_run(R2,error=GATE);assert service(f"payroll_calc_inputs('{A}','{R2}','aal2')")['law_year']=={'year':2026,'signed_off':False,'tables_version':None,'challenged':False}
    sign(A,error='1 value(s) must still be checked');review('us.example');sign(A);special('OFF_CYCLE',off,error=GATE);sign(D);approve_run(R2)
    # Dismissed, with the reason: the signatures stay.
    wrong=review('co.example',result='PROBLEM',actor=D);answer(wrong,'DISMISSED',actor=A,error='Say why');answer(wrong,'DISMISSED','Synthetic: read the wrong page',actor=A);seen=read(2026);assert seen['signed_off'] and not seen['challenged'];review('co.example')
    # New tables count once two people signed them. Until then a server with other tables is refused, and one person's review voids nothing.
    review('co.example',version='SYN-2');assert read(2026)['tables_version']=='SYN-1' and run("select workforce.tables_problem(array[2026],'{\"2026\":\"SYN-2\"}');").startswith('The 2026 tax tables changed')
    sign(A,version='SYN-2',error='starting with us.example');review('us.example',version='SYN-2');assert sign(A,version='SYN-2')['tables_version']=='SYN-1' and sign(D,version='SYN-2')['tables_version']=='SYN-2'
    assert [s['void_reason'] for s in read(2026)['voided_signoffs']]==['UPDATED_LATER']*2+['NEWER_TABLES']*2;special('OFF_CYCLE',off)
    # A confirmed problem must be fixed and reviewed again before anyone can sign.
    bad_=review('co.example',result='PROBLEM',version='SYN-2');answer(bad_,'CONFIRMED');seen=read(2026);assert not seen['signed_off'] and [s['void_reason'] for s in seen['voided_signoffs']][-2:]==['PROBLEM_LATER']*2;special('OFF_CYCLE',off,error=GATE);sign(A,version='SYN-2',error='A problem is recorded for 2026');review('co.example',version='SYN-2');sign(A,version='SYN-2');sign(D,version='SYN-2');special('OFF_CYCLE',off)
    # Two signatures must come from two independent people: not an accountant with whoever let them in, not one email address twice.
    G9=grant(E);review('us.example',2030);sign(A,2030);sign(E,2030,error='The person who gave an accountant access cannot sign');assert read(2030)['signed_off'] is False
    run(f"insert into auth.users values('{D}','Same.Person+work@example.test',now(),null),('{A}',' same.person@example.test',now(),null);");sign(D,2030,error='same email address');run(f"update auth.users set email='other@example.test'where id='{D}';");assert sign(D,2030)['signed_off']
    call(f"payroll_auditor_command('revoke','{G9}','{{}}'::jsonb)",A)
    done('a sign-off holds until a second person confirms a report against it or two people sign other tables; the server must use the signed ones; signers are independent')

    # What the watcher saw.
    spot={'key':'us.example','year':2027,'kind':'NEW_YEAR_PUBLISHED','seenOn':'2026-11-02','excerpt':'Synthetic public text'}
    delivered=lambda:read(2027)['watcher_last_delivered_on'];stamps=lambda:count("workforce.audit where action='inhouse:law_findings'")
    assert delivered() is None;watch([7],'not in the agreed form');assert delivered() is None and watch([])=={'received':0,'written':0} and delivered()==today and stamps()==1
    assert watch([{**spot,'seenOn':'2026-11-09'},spot,{**spot,'kind':'TEXT_CHANGED','excerpt':''}])=={'received':3,'written':2} and watch([spot])=={'received':1,'written':0} and watch([])=={'received':0,'written':0}
    for bad in ({**spot,'kind':'OTHER'},{**spot,'excerpt':None},{**spot,'excerpt':'x'*1001},{**spot,'seenOn':'today'},{**spot,'year':'2027'},{**spot,'more':1},7): watch([{**spot,'excerpt':'Another'},bad],'not in the agreed form')
    watch([{**spot,'excerpt':'Later','seenOn':'2099-01-01'}],'dated in the future');watch({'a':1},'Invalid request');assert count('workforce.law_findings')==2 and stamps()==4
    for role in ('anon','authenticated'): call(f"payroll_law_findings_write({lit([spot])})",A,role,'permission denied')
    new,changed=sorted(read(2027)['findings'],key=lambda f:f['kind']);assert {k:v for k,v in new.items() if k!='id'}=={'key':'us.example','year':2027,'kind':'NEW_YEAR_PUBLISHED','seen_on':'2026-11-02','excerpt':'Synthetic public text'} and read(2026)['findings']==[] and len(read(2028)['findings'])==2
    close(new['id'],'DISMISSED',error='Say why');close(new['id'],'OPEN',error='Invalid request');close(new['id'],'REVIEWED',actor=B,error='Assigned manager');close(new['id'],'DISMISSED','Synthetic: same text');close(new['id'],'DISMISSED','Synthetic: same text');close(new['id'],'REVIEWED',error='already closed');close(changed['id'],'REVIEWED',actor=D)
    assert {(f['status'],f['reason'],f['closed_by']) for f in read(2027)['closed_findings']}=={('DISMISSED','Synthetic: same text','Synthetic Admin'),('REVIEWED','','Synthetic Second')} and read(2027)['findings']==[] and watch([spot])['written']==0;run("update workforce.law_findings set status='OPEN',closed_by=null,closed_at=null;",error='Payroll records are permanent')
    done('the watcher records each finding once, only through the service key, and a pay manager closes it')

    # The clinic's own yearly facts, in the module's words. The deposit rules below are made up; nothing like them is stored.
    clinic=lambda year,rules=None:read(year,rules=rules)['clinic'];part=lambda n:{'rate_per_million':n,'effective_from':'2026-01-01','effective_to':'2026-12-31'}
    assert set(clinic(2026))=={'co_sui_rates','exempt_w4s','federal_deposit_schedule','lookback_tax_cents','next_day_rule_tripped','famli_headcount','famli_employer_share_paid'} and clinic(2026)['co_sui_rates']=={'base':part(15300),'support':part(1700),'solvency':part(0)}
    first=clinic(2027);assert first=={'co_sui_rates':None,'exempt_w4s':[],'federal_deposit_schedule':'MONTHLY','lookback_tax_cents':None,'next_day_rule_tripped':None,'famli_headcount':None,'famli_employer_share_paid':False}
    call(f"payroll_employer_rate_save('{uuid.uuid4()}',{lit({'effective_from':'2027-01-01','effective_to':'2027-12-31','source':'Synthetic notice','base':100})})",A);assert clinic(2027)['co_sui_rates'] is None
    call(f"payroll_employer_rate_save('{uuid.uuid4()}',{lit({'effective_from':'2027-01-01','effective_to':'2027-12-31','source':'Synthetic notice','support':200,'solvency':0})})",A);assert clinic(2027)['co_sui_rates']['support']=={'rate_per_million':200,'effective_from':'2027-01-01','effective_to':'2027-12-31'}
    # Two paychecks of 5060 each in April 2026.
    rules={'lookbackStart':'2026-04-01','lookbackEnd':'2026-04-24','nextDayTriggerCents':10120,'source':'Synthetic'};got=clinic(2027,rules);assert (got['lookback_tax_cents'],got['next_day_rule_tripped'])==(10120,True)
    got=clinic(2027,{**rules,'lookbackEnd':'2026-04-23','nextDayTriggerCents':10121});assert (got['lookback_tax_cents'],got['next_day_rule_tripped'])==(None,False);assert clinic(2028,rules)['next_day_rule_tripped'] is False
    for bad in ({'lookbackStart':'2026-04-01'},{**rules,'lookbackEnd':'soon'},{**rules,'nextDayTriggerCents':0},[1]): read(2027,rules=bad,error='Send that year')
    confirm({'year':2027,'kind':'FEDERAL_DEPOSIT_SCHEDULE','schedule':'SEMIWEEKLY'},error='has a different federal deposit schedule for 2027');confirm({'year':2027,'kind':'FAMLI_EMPLOYEE_COUNT'},error='Enter how many');confirm({'year':2027,'kind':'FAMLI_EMPLOYEE_COUNT','count':1.5},error='Enter how many');confirm({'year':2027,'kind':'OTHER'},error='Invalid request');confirm({'year':2027,'kind':'FAMLI_EMPLOYEE_COUNT','count':4},B,error='Assigned manager')
    assert read(2027)['deposit_schedule_confirmed'] is None;key=confirm({'year':2027,'kind':'FEDERAL_DEPOSIT_SCHEDULE','schedule':'MONTHLY'});confirm({'year':2027,'kind':'FEDERAL_DEPOSIT_SCHEDULE','schedule':'MONTHLY'},id=key);confirm({'year':2027,'kind':'FAMLI_EMPLOYEE_COUNT','count':4});confirm({'year':2027,'kind':'FAMLI_EMPLOYEE_COUNT','count':5},D)
    got=read(2027);assert (got['deposit_schedule_confirmed']['confirmed'],got['deposit_schedule_confirmed']['confirmed_by'])==(True,'Synthetic Admin') and got['clinic']['famli_headcount']=={'year':2027,'employees':5,'recorded_on':today,'recorded_by':'Synthetic Second'} and clinic(2026)['famli_headcount'] is None
    call(f"payroll_employer_save({lit({**EMPLOYER,'effective_from':'2027-01-01','federal_deposit_schedule':'SEMIWEEKLY','famli_employer_share_paid':True})},{call('payroll_employer_read()',A)['version']})",A);got=read(2027);assert got['deposit_schedule_confirmed']['confirmed'] is False and (got['clinic']['federal_deposit_schedule'],got['clinic']['famli_employer_share_paid'],clinic(2026)['federal_deposit_schedule'])==('SEMIWEEKLY',True,'MONTHLY')
    # Exempt claims on file.
    form=lambda staff,data:call(f"payroll_tax_profile_save('{uuid.uuid4()}','{staff}',{lit(data)})",A)
    form(B,{'effective_on':'2026-01-10','w4':{**W4,'exempt':True,'signedOn':'2025-12-20'}});form(D,{'effective_on':'2026-01-12','exempt_from':['FIT']});assert clinic(2027)['exempt_w4s']==[{'staff_id':B,'name':'Synthetic Employee','signed_on':'2025-12-20'},{'staff_id':D,'name':'Synthetic Second','signed_on':'2026-01-12'}] and clinic(2025)['exempt_w4s']==[]
    form(B,{'effective_on':'2026-02-10','w4':{**W4,'signedOn':'2026-02-09'}});assert [x['staff_id'] for x in clinic(2027)['exempt_w4s']]==[D]
    denied(facts({'year':2027}),'Auditor access required')
    if __import__('os').environ.get('LAW_OUT'): open(__import__('os').environ['LAW_OUT'],'w').write(json.dumps({'plain':read(2027),'rules':read(2027,rules=rules),'signed':read(2026,rules=rules)}))
    done('the yearly facts come from the stored rates, tax forms, taxes owed and employer setup, and a changed setting needs confirming again')

    for table in ('law_reviews','law_year_signoffs','law_challenge_decisions','law_findings','law_confirmations'):
        for role in ROLES: run(f'select * from workforce.{table};',A,role,'permission denied')
        assert run(f"select relrowsecurity from pg_class where oid='workforce.{table}'::regclass;")=='t' and count(f"pg_policies where schemaname='workforce'and tablename='{table}'")==0
        run(f'delete from workforce.{table};',error='Payroll records are permanent');run(f'truncate workforce.{table} cascade;',error='Payroll records are permanent')
    for role in ROLES: run("select nextval('workforce.law_seq');",A,role,'permission denied')
    for role in ('anon','service_role'): call('payroll_law_read(2026)',A,role,'permission denied')
    for role in ('anon','authenticated'):
        for fn in (f"payroll_law_signoff('{uuid.uuid4()}','{A}',2026,'SYN-2','aal2',array['x'])",f"payroll_law_audit_read('{E}',2026,null,'aal2')"): call(fn,A,role,'permission denied')
    assert count("pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='workforce'and(has_function_privilege('anon',p.oid,'execute')or has_function_privilege('authenticated',p.oid,'execute')or has_function_privilege('service_role',p.oid,'execute'))")==0
    assert count("pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'and p.proname like'payroll_law%'and(not p.prosecdef or not coalesce(p.proconfig::text,'')like'%search_path=pg_catalog%')")==0
    assert json.loads(run('select workforce.audit_verify();'))['ok']
    done('private tables, no policies, no direct grants, nothing can be edited')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
