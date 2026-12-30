#!/usr/bin/env python3
"""In-house payroll approval, paystubs and liabilities against a disposable database. Synthetic people and amounts only.
The amounts on the test paystubs are made up to exercise the arithmetic checks; they are not a tax calculation."""
import copy
import json
import uuid
from harness import A,B,C,cmd,run,start,stop
from inhouse_fixture import D,E,EE,ER,ROLES,TAXES,call,frozen,liabilities,lit,pay,people,employer_setup,people_setup,rpc,stub,txt,w4_setup,write_stubs
checks=[]
def done(label): checks.append(label)
def count(sql): return int(run(f'select count(*)from {sql};'))
def approve(run_id,digest,actor,error=None): return call(f"payroll_approve('{run_id}','{digest}')",actor,error=error)
def status(period,actor=A,error=None): return call(f"payroll_approval_read('{period}')",actor,error=error)
def reverse(run_id,reason,actor=A,id=None,error=None):
    identity=id or str(uuid.uuid4());call(f"payroll_reverse('{identity}','{run_id}',{txt(reason)})",actor,error=error);return identity
def stubs_read(year,staff=None,actor=A,error=None): return call(f"payroll_stubs_read({year},{txt(staff)})",actor,error=error)
def ytd(year,staff=None,before=None,actor=A,error=None): return call(f"payroll_ytd({year},{txt(staff)},{txt(before)})",actor,error=error)
def rate_request(action,data,id=None,actor=A,error=None): return rpc('payroll_rate_request',action,data,id,actor,error)
def access(staff,pay_manager): cmd('access',{'time_manager':staff==A,'pay_manager':pay_manager},staff)
LOCKED='was approved, so it cannot change'
try:
    start();people_setup()
    # P1: B works two 8-hour days at $25.00 (gross $400.00); D works one at $30.00 (gross $240.00). A is the owner and is not paid.
    P1,R1,H1=frozen('2026-04-05','2026-04-18','2026-04-24',{B:['2026-04-06','2026-04-07'],D:['2026-04-08']})
    P2,R2,H2=frozen('2026-04-19','2026-05-02','2026-05-08',{B:['2026-04-20']},by=D)

    # Setup comes first: nothing is assumed about the employer or anyone's withholding.
    seen=status(P1,D);assert seen['run']['id']==R1 and seen['run']['content_hash']==H1 and seen['approval'] is None and not seen['locked'] and seen['can_approve'] and not seen['changed']
    assert [c['code'] for c in seen['setup_checks']]==['EMPLOYER_FEDERAL_DEPOSIT_SCHEDULE','EMPLOYER_PAY_PERIODS_PER_YEAR','EMPLOYER_FAMLI_EMPLOYER_SHARE','EMPLOYER_CO_WITHHOLDING_FREQUENCY','EMPLOYER_DENVER_OPT','EMPLOYER_EIN','EMPLOYER_CO_WITHHOLDING_ACCOUNT',
        'EMPLOYER_CO_UI_ACCOUNT','EMPLOYER_CO_FAMLI_ACCOUNT','EMPLOYER_CO_SUI_BASE_RATE','EMPLOYER_CO_SUI_SUPPORT_RATE','EMPLOYER_CO_SUI_SOLVENCY_RATE','TAX_PROFILE_MISSING','TAX_PROFILE_MISSING','DEDUCTIONS_MISSING','DEDUCTIONS_MISSING'] and all(c['blocks'] for c in seen['setup_checks'])
    approve(R1,H1,D,'Needs setup: Employer tax setup needs federal deposit schedule for April 24, 2026.')
    employer_setup();approve(R1,H1,D,'Needs setup: Synthetic Employee needs a Form W-4 on file. Synthetic Second needs a Form W-4 on file.')
    w4_setup(B);approve(R1,H1,D,'Needs setup: Synthetic Second needs a Form W-4 on file.')
    w4_setup(D);assert status(P1,D)['setup_checks']==[] and count('workforce.payroll_approvals')==0
    done('missing employer setup or a missing W-4 blocks approval')

    # Who may approve, with two pay managers (A froze; D is paid in the run and is the only other pay manager).
    approve(R1,H1,A,'Someone other than the person who saved this payroll');assert not status(P1,A)['can_approve']
    for actor in (B,C): approve(R1,H1,actor,'Assigned manager access required');status(P1,actor,'Assigned manager')
    approve(R1,H1,E,'Active staff access required');status(P1,E,'Active staff access required')
    for role in ('anon','service_role'): call(f"payroll_approve('{R1}','{H1}')",D,role,'permission denied');call(f"payroll_approval_read('{P1}')",D,role,'permission denied')
    approve(R1,'0'*32,D,'not the payroll you reviewed');approve(str(uuid.uuid4()),H1,D,'Payroll run not found')
    # The server rebuilds the period. A change after the freeze means a new version must be frozen first.
    run(f"update public.profiles set full_name='Synthetic Renamed'where id='{B}';")
    assert status(P1,D)['changed'];approve(R1,H1,D,'Payroll changed after it was saved')
    run(f"update public.profiles set full_name='Synthetic Employee'where id='{B}';")
    assert count('workforce.payroll_approvals')==0
    approve(R1,H1,D);approve(R1,H1,D)
    seen=status(P1);assert seen['locked'] and seen['approval']['approved_by']==D and seen['approval']['rule']=='SECOND_PAY_MANAGER' and seen['approval']['content_hash']==H1 and not seen['can_approve']
    assert json.loads(run("select details from workforce.audit where action='inhouse:approve';"))=={'period_id':P1,'kind':'REGULAR','version':1,'content_hash':H1,'rule':'SECOND_PAY_MANAGER'}
    done('a second person approves a run bound to its content hash, and the server rechecks a fresh build')

    # Approved means locked, as a provider submission locks a period today.
    pay('freeze',{'period_id':P1,'version':1,'reason':'Synthetic change'},error='Nothing has changed since version 1')
    run(f"update public.profiles set full_name='Synthetic Renamed'where id='{B}';");pay('freeze',{'period_id':P1,'version':1,'reason':'Synthetic change'},error=LOCKED)
    run(f"update public.profiles set full_name='Synthetic Employee'where id='{B}';");pay('payday',{'payday':'2026-04-23','version':1},P1,error=LOCKED)
    people('bonus',{'staff_id':B,'period_id':P1,'amount_cents':100,'reason':'Synthetic'},error=LOCKED)
    run(f"insert into workforce.payroll_submissions(period_id,run_id,provider,submitted_by)values('{P1}','{R1}','synthetic','{A}');",error=LOCKED)
    run(f"insert into workforce.reimbursements(id,staff_id,period_id,amount_cents,category,spent_on,reason,created_by)values('{uuid.uuid4()}','{B}','{P1}',100,'OTHER','2026-04-06','Synthetic','{A}');",error=LOCKED)
    run(f"insert into workforce.pay_adjustments(id,staff_id,kind,amount_cents,original_period_id,target_period_id,reason,created_by)values('{uuid.uuid4()}','{B}','PAY',100,'{P1}','{P1}','Synthetic','{A}');",error=LOCKED)
    for table in ('payroll_approvals','payroll_reversals'):
        run(f"truncate workforce.{table} cascade;",error='Payroll records are permanent')
    run("update workforce.payroll_approvals set approved_at=now();",error='Payroll records are permanent');run("delete from workforce.payroll_approvals;",error='Payroll records are permanent')
    run(f"insert into workforce.payroll_approvals(run_id,period_id,content_hash,frozen_by,approved_by,rule)values('{R2}','{P2}','{H2}','{D}','{D}','SECOND_PAY_MANAGER');",error='check constraint')
    # The other period is untouched, and a period already sent to a provider cannot also be approved in-house.
    pay('payday',{'payday':'2026-05-07','version':1},P2);pay('payday',{'payday':'2026-05-08','version':2},P2);assert not status(P2)['changed']
    run(f"insert into workforce.payroll_submissions(period_id,run_id,provider,submitted_by)values('{P2}','{R2}','synthetic','{A}');")
    approve(R2,H2,A,'already submitted to a payroll provider');run(f"delete from workforce.payroll_submissions where period_id='{P2}';")
    done('an approved period is locked against new versions, payday changes, extra pay and provider submission')

    # Paystubs and liabilities. $400.00 less 44.20 employee tax = 355.80 net; $240.00 less 44.20 = 195.80.
    s1=[stub(R1,B,'2026-04-24','2026-04-05','2026-04-18',40000,TAXES),stub(R1,D,'2026-04-24','2026-04-05','2026-04-18',24000,TAXES)]
    assert [s['netCents'] for s in s1]==[35580,19580]
    owed=liabilities(R1,'2026-04-24',s1);assert {l['agency']:l['cents'] for l in owed}=={'IRS_941':10120,'IRS_940':240,'CO_DOR':1600,'CO_UI':680,'CO_FAMLI':180}
    def change(path,value,source=None):
        doc=copy.deepcopy(source or s1);node=doc
        for key in path[:-1]: node=node[key]
        if value is KeyError: del node[path[-1]]
        else: node[path[-1]]=value
        return doc
    # Not approved, or not allowed to write.
    u2=[stub(R2,B,'2026-05-08','2026-04-19','2026-05-02',20000,TAXES)];write_stubs(R2,u2,liabilities(R2,'2026-05-08',u2),error='Approve this payroll before making paystubs')
    for role in ('anon','authenticated'): write_stubs(R1,s1,owed,role=role,error='permission denied')
    for actor in (B,C,E): write_stubs(R1,s1,owed,actor=actor,error='Assigned manager access required')
    write_stubs(str(uuid.uuid4()),s1,owed,error='Payroll run not found')
    # Each paycheck must add up.
    write_stubs(R1,change([0,'netCents'],35581),owed,error='does not add up');write_stubs(R1,change([0,'grossCents'],40001),owed,error='does not add up')
    write_stubs(R1,change([1,'deductions'],[{'kind':'GARNISHMENT','label':'Synthetic order','cents':500,'lowers':[]}]),owed,error='does not add up')
    write_stubs(R1,change([0,'reimbursementCents'],100),owed,error='does not add up')
    extra=change([0,'reimbursementCents'],100);extra[0]['netCents']+=100;write_stubs(R1,extra,owed,error='reimbursements differ from the approved payroll')
    # Liabilities must equal the tax lines on the paychecks, code by code.
    short=copy.deepcopy(owed);short[0]['lines'][0]['cents']-=1;short[0]['cents']-=1;write_stubs(R1,s1,short,error='Liabilities do not equal')
    total=copy.deepcopy(owed);total[0]['cents']+=1;write_stubs(R1,s1,total,error='Liabilities do not equal')
    write_stubs(R1,s1,owed[1:],error='Liabilities do not equal');write_stubs(R1,s1,owed+[owed[0]],error='Liabilities do not equal')
    moved=copy.deepcopy(owed);moved[0]['agency']='IRS_940';write_stubs(R1,s1,moved,error='A liability is not in the agreed form')
    # One paycheck for each person in the run, tied to this run, its payday and its period.
    write_stubs(R1,s1[:1],liabilities(R1,'2026-04-24',s1[:1]),error='one paystub for each person')
    third=s1+[stub(R1,C,'2026-04-24','2026-04-05','2026-04-18',10000,TAXES)];write_stubs(R1,third,liabilities(R1,'2026-04-24',third),error='one paystub for each person')
    twice=[s1[0],{**s1[0],'stubId':str(uuid.uuid4())}];write_stubs(R1,twice,liabilities(R1,'2026-04-24',twice),error='one paystub for each person')
    write_stubs(R1,change([0,'payday'],'2026-04-25'),owed,error='do not belong to this payroll');write_stubs(R1,change([0,'periodEnd'],'2026-04-19'),owed,error='do not belong to this payroll')
    write_stubs(R1,change([0,'runId'],R2),owed,error='do not belong to this payroll')
    # Only the agreed shape: nothing extra, nothing missing, whole cents, known codes, and no text shaped like a Social Security number.
    for bad in (change([0,'ssn'],'000-00-0000'),change([0,'warnings'],KeyError),change([0,'netCents'],35580.5),change([0,'employeeTaxes',0,'code'],'SS_ER'),change([0,'employerTaxes',0,'code'],'OTHER'),
                change([0,'earnings',0,'kind'],'TIPS'),change([0,'earnings',0,'rateCents'],-1),change([0,'earnings',0,'rateCents'],25.5),change([0,'earnings',0,'rateCents'],None),change([0,'earnings',0,'rateCents'],'2500'),change([0,'earnings',0,'rate'],2500),change([0,'warnings'],['See 000-00-0000']),change([0,'tablesVersion'],''),change([0,'employeeTaxes',0,'extra'],1),change([0,'employeeTaxes',0,'taxableWagesCents'],KeyError),change([0,'employeeTaxes'],s1[0]['employeeTaxes'][:6]),change([0,'employerTaxes'],s1[0]['employerTaxes'][::-1]),
                change([0,'employerTaxes',3,'code'],'CO_SUI'),change([0,'earnings',0,'kind'],'OVERTIME_PREMIUM'),change([0,'payday'],'infinity'),change([0,'periodEnd'],'yesterday'),
                change([0,'deductions'],[{'kind':'GARNISHMENT','label':'Synthetic','cents':0,'lowers':[],'payeeRef':'000000000'}]),change([0,'netCents'],'35580'),
                change([0,'deductions'],[{'kind':'OTHER_POSTTAX','label':'000000000','cents':0,'lowers':[]}]),change([0,'stubId'],'not-a-uuid'),[]):
        write_stubs(R1,bad,owed,error='one paystub for each person' if bad==[] else 'A paystub is not in the agreed form')
    assert count('workforce.paystubs')==0 and count('workforce.liabilities')==0 and count('workforce.paystub_batches')==0
    done('the write is refused unless the run is approved, every paycheck adds up and liabilities equal the tax lines')
    # One line per kind and rate: the rate is optional, and the paystub is stored and read back whole.
    s1[0]['earnings']=[{'kind':'REGULAR','hours':8,'cents':20000,'rateCents':2500},{'kind':'REGULAR','hours':10,'cents':20000,'rateCents':2000}]
    wrote=write_stubs(R1,s1,owed,actor=D);assert wrote['stubs']==2 and write_stubs(R1,s1,owed)==wrote
    write_stubs(R1,change([0,'tablesVersion'],'SYNTHETIC-2'),owed,error='already written and cannot change')
    assert count('workforce.paystubs')==2 and count('workforce.liabilities')==5 and count('workforce.paystub_batches')==1
    assert json.loads(run(f"select jsonb_agg(jsonb_build_array(staff_id,payday,payday_year,gross_cents,net_cents)order by gross_cents)from workforce.paystubs;"))==[[D,'2026-04-24',2026,24000,19580],[B,'2026-04-24',2026,40000,35580]]
    assert json.loads(run("select details from workforce.audit where action='inhouse:stubs_write';"))=={'stubs':2,'liabilities':5,'sha256':wrote['sha256']}
    for table in ('paystubs','liabilities','paystub_batches'):
        run(f"update workforce.{table} set run_id=run_id;",error='Payroll records are permanent');run(f"delete from workforce.{table};",error='Payroll records are permanent')
        run(f"truncate workforce.{table} cascade;",error='Payroll records are permanent')
    run(f"insert into workforce.paystubs(id,run_id,staff_id,payday,payday_year,period_start,period_end,gross_cents,net_cents,content,content_sha256)select gen_random_uuid(),run_id,staff_id,payday,payday_year,period_start,period_end,gross_cents,net_cents,content,content_sha256 from workforce.paystubs limit 1;",error='violates')
    done('one atomic, repeatable write; paystubs and liabilities are permanent')

    # Reading: staff see their own paystubs, pay managers see all.
    mine=stubs_read(2026,actor=B);assert [s['content'] for s in mine]==[s1[0]] and mine==stubs_read(2026,B,B) and not mine[0]['superseded']
    assert len(stubs_read(2026))==2 and [s['staff_id'] for s in stubs_read(2026,D,D)]==[D] and stubs_read(2026,actor=C)==[] and stubs_read(2025)==[]
    stubs_read(2026,D,B,'Assigned manager');stubs_read(2026,actor=E,error='Active staff access required');ytd(2026,D,actor=B,error='Assigned manager')
    call('payroll_liabilities_read(2026)',B,error='Assigned manager');assert {l['agency']:l['cents'] for l in call('payroll_liabilities_read(2026)',D)}=={l['agency']:l['cents'] for l in owed}
    for role in ('anon','service_role'):
        for fn in ('payroll_stubs_read(2026)','payroll_ytd(2026)','payroll_liabilities_read(2026)'): call(fn,A,role,'permission denied')
    for role in ('anon','authenticated'): call(f"payroll_calc_inputs('{A}','{R1}','aal2')",A,role,'permission denied')
    call(f"payroll_calc_inputs('{B}','{R1}','aal2')",None,'service_role','Assigned manager')
    full={'grossCents':40000,'socialSecurityWagesCents':40000,'medicareWagesCents':40000,'futaWagesCents':40000,'coSuiWagesCents':40000,'coFamliWagesCents':40000,
        'supplementalWagesCents':0,'taxCents':{c:TAXES.get(c,0) for c in EE+ER}}
    zero={**{k:0 for k in full},'taxCents':{c:0 for c in EE+ER}}
    assert ytd(2026,actor=B)==full==ytd(2026,B) and ytd(2027,B)==zero and ytd(2026,B,'2026-04-24')==zero and ytd(2026,B,'2026-04-25')==full and ytd(2026,C)==zero
    for word in ('yesterday','infinity','epoch','now','2026-02-30','2026-4-1','04/25/2026'): ytd(2026,B,word,error='Invalid request')
    done('staff read their own paystubs and year-to-date; pay managers read all')

    # Void by reversal: the approved run is marked superseded, never deleted.
    reverse(R1,'Synthetic reason',actor=B,error='Assigned manager');reverse(R1,' ',error='Say why');reverse(R2,'Synthetic reason',error='Only an approved payroll')
    key=reverse(R1,'Synthetic: wrong payday');reverse(R1,'Synthetic: wrong payday',id=key);reverse(R1,'Synthetic again',error='already reversed');reverse(R2,'Synthetic',id=key,error='already used')
    assert count('workforce.payroll_approvals')==1 and count('workforce.paystubs')==2 and stubs_read(2026,actor=B)[0]['superseded'] and ytd(2026,B)==zero
    assert all(l['superseded'] for l in call('payroll_liabilities_read(2026)',A)) and not status(P1)['locked'] and status(P1)['reversals'][0]['reason']=='Synthetic: wrong payday'
    approve(R1,H1,D,'already approved or reversed');write_stubs(R1,s1,owed,error='Approve this payroll before making paystubs')
    run("update workforce.payroll_reversals set reason='x';",error='Payroll records are permanent');run("delete from workforce.payroll_reversals;",error='Payroll records are permanent')
    # The period opens again. A corrected version is frozen, approved and written; year-to-date counts only that one.
    pay('payday',{'payday':'2026-04-27','version':1},P1);R1b=pay('freeze',{'period_id':P1,'version':1,'reason':'Synthetic: payday corrected'},actor=D)
    H1b=run(f"select content_hash from workforce.payroll_runs where id='{R1b}';")
    approve(R1b,H1b,D,'Someone other than the person who saved');approve(R1,H1,D,'already approved or reversed');approve(R1b,H1b,A)
    assert status(P1)['approval']['approved_by']==A and status(P1)['locked']
    s1b=[stub(R1b,B,'2026-04-27','2026-04-05','2026-04-18',40000,TAXES),stub(R1b,D,'2026-04-27','2026-04-05','2026-04-18',24000,TAXES)]
    write_stubs(R1b,s1,owed,error='do not belong to this payroll');write_stubs(R1b,s1b,liabilities(R1b,'2026-04-27',s1b))
    assert ytd(2026,B)==full and [s['superseded'] for s in stubs_read(2026,B)]==[False,True] and count('workforce.paystubs')==4
    inputs=call(f"payroll_calc_inputs('{A}','{R2}','aal2')",None,'service_role')
    assert inputs['employer']=={'payPeriodsPerYear':26,'coSuiRates':{k:{'ratePerMillion':v,'effectiveFrom':'2026-01-01','effectiveTo':'2026-12-31'} for k,v in (('base',15300),('support',1700),('solvency',0))},
        'famliEmployerSharePaid':False,'federalDepositSchedule':'MONTHLY','coloradoWithholdingFrequency':'QUARTERLY','denverOptEnabled':False} and inputs['approved'] is False and inputs['setup_checks']==[]
    assert [(s['staffId'],s['profile']['w4']['version'],s['yearToDate']) for s in inputs['staff']]==[(B,'2020_OR_LATER',full)]
    one=inputs['staff'][0];assert one['regularDeductions']==[] and one['denverOpt'] is None and one['reimbursementCents']==0 and one['lastRegularPay']=={'fitTaxableWagesCents':40000,'fitWithheldCents':2000}
    assert one['incomeTaxWithheldFromRegularWages'] is True and one['profile']['w4']['signedOn']=='2025-12-15' and inputs['run']['kind']=='REGULAR'
    done('an approved run is superseded only by a recorded reversal, and totals follow the replacement')
    # A run approved and then reversed before anything was written cannot be written.
    approve(R2,H2,A);reverse(R2,'Synthetic: approved by mistake');write_stubs(R2,u2,liabilities(R2,'2026-05-08',u2),error='Approve this payroll before making paystubs')

    # Approval rules with three pay managers: D is paid in the run, C is not, so C must approve.
    P3,R3,H3=frozen('2026-05-03','2026-05-16','2026-05-22',{D:['2026-05-04']})
    access(C,True);approve(R3,H3,D,'Your own pay is in this payroll');assert status(P3,D)['problem'].startswith('Your own pay') and status(P3,C)['can_approve']
    approve(R3,H3,C);assert status(P3)['approval']['rule']=='SECOND_PAY_MANAGER'
    # One pay manager (D): an administrator who did not freeze it approves, and nobody else.
    P4,R4,H4=frozen('2026-05-17','2026-05-30','2026-06-05',{B:['2026-05-18']},by=D)
    access(C,False);access(A,False)
    approve(R4,H4,D,'Someone other than the person who saved');approve(R4,H4,B,'Assigned manager');status(P4,B,'Assigned manager')
    seen=status(P4,A);assert seen['can_approve'] and seen['rule']=='ADMINISTRATOR' and seen['run']['content']['rows']
    approve(R4,H4,A);assert status(P4,D)['approval']['rule']=='ADMINISTRATOR'
    # One pay manager who is also the only administrator and froze the run: it waits for a second person.
    access(A,True);P5,R5,H5=frozen('2026-05-31','2026-06-13','2026-06-19',{B:['2026-06-01']});access(D,False)
    approve(R5,H5,A,'Someone other than the person who saved');approve(R5,H5,D,'Assigned manager');assert count(f"workforce.payroll_approvals where run_id='{R5}'")==0
    access(D,True);approve(R5,H5,D)
    done('approver rules: never the freezer, own pay goes to an unpaid pay manager when one exists, an administrator when only one pay manager exists')

    # Nobody sets their own pay rate without a different approver.
    raise_d={'staff_id':D,'effective_on':'2026-07-01','amount_cents':3200,'basis':'HOURLY','reason':'Synthetic raise'}
    key=str(uuid.uuid4());people('rate',raise_d,key,actor=D,error='You cannot set your own pay rate')
    assert count(f"workforce.pay_rates where id='{key}'")+count(f"workforce.mutation_receipts where id='{key}'")==0
    people('rate',{**raise_d,'staff_id':A},actor=A,error='You cannot set your own pay rate')
    people('rate',{'staff_id':B,'effective_on':'2026-07-01','amount_cents':2600,'basis':'HOURLY','reason':'Synthetic raise'},actor=D)
    req=rate_request('request',raise_d,actor=D);rate_request('request',raise_d,req,actor=D);rate_request('request',{**raise_d,'amount_cents':9999},req,actor=D,error='already used')
    rate_request('request',raise_d,actor=B,error='Assigned manager');rate_request('request',raise_d,actor=E,error='Active staff access required')
    ok={'decision':'APPROVED','version':1}
    rate_request('decide',ok,req,actor=D,error='Someone else must approve');rate_request('decide',ok,req,actor=B,error='Assigned manager');rate_request('decide',ok,req,actor=E,error='Active staff')
    rate_request('decide',{'decision':'WITHDRAWN','version':1},req,actor=A,error='Only the person who entered');rate_request('decide',{'decision':'MAYBE','version':1},req,error='Invalid decision')
    assert [(r['id'],r['can_decide']) for r in call('payroll_rate_requests_read()',A)]==[(req,True)] and not call('payroll_rate_requests_read()',D)[0]['can_decide'] and call('payroll_rate_requests_read()',B)==[]
    rate_request('decide',ok,req,actor=A);rate_request('decide',ok,req,actor=A,error='already decided')
    assert json.loads(run(f"select jsonb_build_array(staff_id,amount_cents,created_by)from workforce.pay_rates where id='{req}';"))==[D,3200,A]
    run(f"update workforce.rate_change_requests set amount_cents=1 where id='{req}';",error='Decided records cannot change')
    # A request made for someone else still needs a second person, and the person paid cannot approve it.
    other=rate_request('request',{**raise_d,'effective_on':'2026-08-01'},actor=A)
    rate_request('decide',ok,other,actor=A,error='Someone else must approve');rate_request('decide',ok,other,actor=D,error='You cannot approve your own pay')
    access(C,True);rate_request('decide',{'decision':'DENIED','version':1},other,actor=C);assert count(f"workforce.pay_rates where id='{other}'")==0;access(C,False)
    # With one pay manager, an administrator who is not a pay manager decides. An illegal rate is still refused.
    access(A,False);mine=rate_request('request',{**raise_d,'effective_on':'2026-09-01','amount_cents':100},actor=D)
    assert call('payroll_rate_requests_read()',A)[0]['can_decide'];rate_request('decide',ok,mine,actor=A,error='below the minimum wage')
    rate_request('decide',{'decision':'WITHDRAWN','version':1},mine,actor=D);access(A,True)
    for role in ('anon','service_role'): call('payroll_rate_requests_read()',A,role,'permission denied');call(f"payroll_rate_request('request','{uuid.uuid4()}',{lit(raise_d)})",A,role,'permission denied')
    done('a pay rate change for oneself needs a different approver')

    for table in ('payroll_approvals','payroll_reversals','rate_change_requests','paystub_batches','paystubs','liabilities'):
        for role in ROLES: run(f'select * from workforce.{table};',A,role,'permission denied')
        assert run(f"select relrowsecurity from pg_class where oid='workforce.{table}'::regclass;")=='t' and count(f"pg_policies where schemaname='workforce'and tablename='{table}'")==0
    done('private tables, no policies, no direct grants')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
