#!/usr/bin/env python3
"""In-house payroll facts about people, filings and accounting against a disposable database. Synthetic people, addresses, identifiers
and amounts only."""
import datetime
import json
import uuid
from harness import A,B,C,cmd,run,start,stop
from inhouse_fixture import D,E,ROLES,TAXES,approve_run,call,deductions,employer_setup,frozen,liabilities,lit,people,people_setup,rpc,service,special,stub,txt,w4_setup,write_stubs,EMPLOYER
checks=[]
def done(label): checks.append(label)
def count(sql): return int(run(f'select count(*)from {sql};'))
def info(staff,data,version,actor=A,error=None,aal='aal2'): return call(f"payroll_staff_info_save('{staff}',{lit(data)},{version})",actor,error=error,aal=aal)
def decide(id,decision,actor=D,error=None): return call(f"payroll_deductions_decide('{id}','{decision}')",actor,error=error)
def in_force(staff,on='2026-06-01'): out=run(f"select workforce.deductions_on('{staff}','{on}');");return json.loads(out) if out else None
def denver(run_id,rows,month=None,actor=A,id=None,error=None): identity=id or str(uuid.uuid4());call(f"payroll_denver_pay_save('{identity}','{run_id}',{lit([{'staff_id':s,'earnings_cents':c} for s,c in rows])},{txt(month)})",actor,error=error);return identity
def calc(run_id,save=None): return {s['staffId']:s for s in service(f"payroll_calc_inputs('{A}','{run_id}','aal2')",save=save)['staff']}
ADDRESS={'deliveryAddress':'1 Synthetic St','city':'Testville','state':'CO','zip':'00000'}
PERSON={'first_name':'Synthetic','last_name':'Employee','owner_or_officer':False,'address':ADDRESS,'staff_group':'TECHNICIANS','workers_comp_class':'0000','retirement_plan_type':'401K'}
HEALTH={'kind':'HEALTH_PRETAX','label':'Health plan','cents':5000,'lowers':['FIT','SS_EE','MED_EE','ADDL_MED','CO_SIT']}
COURT={'kind':'GARNISHMENT','label':'Court order','cents':2500,'lowers':[],'payeeRef':'payee-synthetic-a','maxDisposableBasisPoints':2500}
try:
    start();people_setup();employer_setup();w4_setup(B,D)
    # Names, address, staff group and plan: missing until entered, versioned, permanent.
    assert call(f"payroll_staff_info_read('{B}')",A)[0]['version']==0
    info(B,PERSON,0);info(B,PERSON,0,error='changed; refresh');info(B,{**PERSON,'staff_group':'OTHER_GROUP'},1);info(B,PERSON,2)
    for bad,message in (({'address':{**ADDRESS,'state':'Colorado'}},'Check the address'),({'address':{**ADDRESS,'extra':1}},'Check the address'),({'first_name':'123-45-6789'},'Check the legal name'),({'staff_group':'front desk'},'Check the staff group'),
                        ({'retirement_plan_type':'IRA'},'Check the staff group'),({'ssn':'x'},'Invalid request'),({'owner_or_officer':'no'},'Invalid request')): info(B,{**PERSON,**bad},3,error=message)
    for actor,message in ((B,'Assigned manager'),(E,'Active staff access required')): info(B,PERSON,3,actor=actor,error=message)
    info(B,PERSON,3,aal='aal1',error='Two-step sign-in required')
    assert call('payroll_staff_info_read()',B)[0]['address']==ADDRESS;call(f"payroll_staff_info_read('{D}')",B,error='Assigned manager')
    assert 'Synthetic St' not in run("select string_agg(details::text,' ')from workforce.audit;")
    done('legal name, address, staff group, job class and plan type are versioned and entered by pay managers')

    # Regular deductions: never entered is not the same as none; a garnishment waits for a second person.
    assert in_force(C) is None and in_force(B)==[] and in_force(B,'2025-12-31') is None
    first,out=deductions(B,[HEALTH],'2026-02-01');assert out=={'id':first,'needs_approval':False} and in_force(B)==[HEALTH] and in_force(B,'2026-01-15')==[]
    deductions(B,[HEALTH],'2026-02-01',id=first);deductions(B,[],'2026-02-01',id=first,error='already used')
    held,out=deductions(B,[HEALTH,COURT],'2026-03-01');assert out['needs_approval'] and in_force(B)==[HEALTH] and run(f"select workforce.deductions_pending('{B}','2026-03-01'),workforce.deductions_pending('{B}','2026-02-28');")=='t|f'
    decide(held,'APPROVED',A,'Someone else must approve');decide(held,'APPROVED',B,'Assigned manager');decide(first,'APPROVED',D,'does not need approval')
    decide(held,'APPROVED');decide(held,'APPROVED');decide(held,'REJECTED',error='already decided');assert in_force(B)==[HEALTH,COURT]
    # Keeping the garnishment as it is needs nobody else. Changing or stopping it does.
    kept,out=deductions(B,[COURT],'2026-04-01');assert not out['needs_approval']
    for lines in ([{**COURT,'cents':2400}],[{**COURT,'payeeRef':'payee-synthetic-b'}],[]):
        x,out=deductions(B,lines,'2026-04-01');assert out['needs_approval'] and in_force(B)==[COURT];decide(x,'REJECTED');assert in_force(B)==[COURT]
    for bad,message in ({**COURT,'payeeRef':None},'Check the deductions'),({k:v for k,v in COURT.items() if k!='payeeRef'},'Say who each garnishment'),({**HEALTH,'cents':-1},'Check the deductions'),({**HEALTH,'kind':'LOAN'},'Check the deductions'):
        deductions(B,[bad],error=message)
    deductions(B,[],'infinity',error='write dates as YYYY-MM-DD');deductions(D,[],actor=D,error='You cannot change your own deductions');deductions(B,[],aal='aal1',error='Two-step sign-in required');deductions(B,[],actor=B,error='Assigned manager')
    mine=call('payroll_deductions_read()',B);assert {d['staff_id'] for d in mine}=={B} and [d['status'] for d in mine if d['id'] in (held,kept)]==['IN_FORCE','PAST'] and not any(d['can_decide'] for d in mine)
    done('regular deductions apply by payday, "none" is an answer, and any garnishment change needs a second person')

    # A bonus says whether it was promised in advance, and the frozen payroll carries it.
    P0=rpc('workforce_command','period',{'starts_on':'2026-03-22','ends_on':'2026-04-04'})
    b1=people('bonus',{'staff_id':B,'period_id':P0,'amount_cents':1000,'reason':'Synthetic promised','discretionary':False});b2=people('bonus',{'staff_id':B,'period_id':P0,'amount_cents':500,'reason':'Synthetic older form'})
    kinds=lambda:json.loads(run("select jsonb_object_agg(id,discretionary)from workforce.bonuses;"));assert kinds()=={b1:False,b2:None}
    kind=lambda id,value,actor=A,error=None,aal='aal2':call(f"payroll_bonus_kind_save('{id}',{value})",actor,error=error,aal=aal)
    kind(b2,'true');kind(b2,'true');assert kinds()[b2] is True;kind(b2,'null',error='promised in advance');kind(b2,'false',B,'Assigned manager');kind(b2,'false',aal='aal1',error='Two-step sign-in required')
    cmd('close_period',{},P0);built=json.loads(run(f"select workforce.payroll_build('{P0}')->'bonuses';"));assert {b['id']:b['discretionary'] for b in built}=={b1:False,b2:True}
    done('a bonus records whether it was promised in advance')

    # Denver: with the tax switched on, a run needs each person's Denver pay; the month's earlier pay and tax are counted once.
    call(f"payroll_employer_save({lit({**EMPLOYER,'denver_opt_enabled':True,'denver_opt_frequency':'MONTHLY','reason':'Synthetic Denver'})},1)",A)
    P1,R1,H1=frozen('2026-04-05','2026-04-18','2026-04-24',{B:['2026-04-06','2026-04-07'],D:['2026-04-08']})
    approve_run(R1,error='needs the pay for work done in Denver entered');assert calc(R1)[B]['denverOpt'] is None
    one=denver(R1,[(B,30000),(D,0)]);denver(R1,[(B,30000),(D,0)],id=one);denver(R1,[(B,1),(D,0)],id=one,error='already used');denver(R1,[(C,1)],error='not paid in this payroll');denver(R1,[(B,1),(B,2)],error='Invalid request');denver(R1,[(B,-1)],error='Invalid request')
    fresh={'denverEarningsThisPaycheckCents':30000,'denverEarningsEarlierThisMonthCents':0,'alreadyTakenThisMonth':False,'employeeCoveredByOtherEmployer':False,'employerAlreadyPaidThisMonth':False}
    assert calc(R1,'calc')[B]['denverOpt']==fresh
    shown=call(f"payroll_approval_read('{P1}')",D)['denver'];assert [(x['staff_id'],x['earnings_cents'],x['month']) for x in shown]==[(B,30000,'2026-04-01'),(D,0,'2026-04-01')]
    approve_run(R1);denver(R1,[(B,1)],error='Its Denver pay cannot change')
    taxes={**TAXES,'DEN_OPT_EE':575,'DEN_OPT_ER':400};s1=[stub(R1,B,'2026-04-24','2026-04-05','2026-04-18',40000,taxes,deductions=[('Court order',2500)]),stub(R1,D,'2026-04-24','2026-04-05','2026-04-18',24000,TAXES)]
    write_stubs(R1,s1,liabilities(R1,'2026-04-24',s1))
    P2,R2,H2=frozen('2026-04-19','2026-05-02','2026-05-08',{B:['2026-04-20']});denver(R2,[(B,10000)],'2026-04')
    assert calc(R2)[B]['denverOpt']=={**fresh,'denverEarningsThisPaycheckCents':10000,'denverEarningsEarlierThisMonthCents':30000,'alreadyTakenThisMonth':True,'employerAlreadyPaidThisMonth':True}
    denver(R2,[(B,10000)],'2026-06');assert calc(R2)[B]['denverOpt']=={**fresh,'denverEarningsThisPaycheckCents':10000}
    other=lambda data,actor=A,error=None:call(f"payroll_denver_other_employer_save('{uuid.uuid4()}','{B}',{lit(data)})",actor,error=error)
    other({'covered':True,'effective_from':'2026-06-01'},error='TD269');other({'covered':True,'effective_from':'2026-06-01','form_on':'2026-05-20'},actor=B,error='Assigned manager')
    other({'covered':True,'effective_from':'2026-06-01','form_on':'2026-05-20'});assert calc(R2)[B]['denverOpt']['employeeCoveredByOtherEmployer'] is True
    denver(R2,[(B,10000)],'2026-05');assert calc(R2)[B]['denverOpt']['employeeCoveredByOtherEmployer'] is False
    done('Denver pay is entered before approval, counted by month, and form TD269 is honored from its month')

    # Filing inputs.
    filing=lambda year=2026,error=None,actor=A,aal='aal2',save=None:service(f"payroll_filing_inputs('{actor}',{year},{txt(aal)})",error,save)
    got=filing();assert got['employer'] is None and len(got['stubs'])==2 and [p['staffId'] for p in got['people']]==[B] and got['staffInfo']==[{'staffId':B,'staffGroup':'TECHNICIANS','workersCompClass':'0000','retirementPlanType':'401K'}]
    legal={'legal_name':'Synthetic Clinic LLC','address':ADDRESS,'contact_name':'Synthetic Contact','contact_phone':'0000000000','contact_email':'synthetic@example.test','ssa_user_id':None}
    save_legal=lambda data,version,actor=A,error=None:call(f'payroll_employer_filing_save({lit(data)},{version})',actor,error=error)
    save_legal(legal,0);save_legal(legal,0,error='refresh before saving');save_legal({**legal,'contact_phone':'x'},1,error='Check the phone');save_legal({**legal,'address':None},1,error='Enter the legal name');save_legal(legal,1,B,'Assigned manager')
    got=filing(save='filing');assert got['employer']=={**ADDRESS,'ein':'000000000','legalName':'Synthetic Clinic LLC','contactName':'Synthetic Contact','contactPhone':'0000000000','contactEmail':'synthetic@example.test','ssaUserId':None,'coWithholdingAccount':'00000000','coUiAccount':'0000000-00-0','coFamliId':'SYNTHETIC-1'}
    assert got['settings']['denverOptEnabled'] is True and got['people'][0]=={'staffId':B,'firstName':'Synthetic','lastName':'Employee','ownerOrOfficer':False,'address':ADDRESS} and filing(2025)['stubs']==[]
    filing(aal='aal1',error='Two-step sign-in required');filing(actor=B,error='Assigned manager');filing('null','Choose a year')
    done('filing inputs hold standing paystubs, legal names and the employer record, and no Social Security number')

    # Accounting inputs.
    books=lambda run_id=None,dep=None,error=None,actor=A,aal='aal2',save=None:service(f"payroll_accounting_inputs('{actor}',{txt(run_id)},{txt(dep)},{txt(aal)})",error,save)
    assert books(R1)['mapping'] is None;books(error='Choose one payroll or one tax payment');books(R1,R1,error='Choose one');books(R2,error='Make the paystubs for this payroll first');books(R1,aal=None,error='Two-step sign-in required');books(R1,actor=B,error='Assigned manager')
    ACCOUNTS={'WAGES:ALL':{'name':'Payroll Expenses:Wages','id':None,'type':'Expense'},'BANK':{'name':'Synthetic Checking','id':'35','type':'Bank'}}
    chart=lambda data,version,actor=A,error=None:call(f'payroll_accounting_mapping_save({lit(data)},{version})',actor,error=error)
    chart(ACCOUNTS,0);chart(ACCOUNTS,0,error='refresh before saving');chart({'WAGES:ALL':{'name':'x','type':'Expense'}},1,error='Check the account list');chart({'X':{'name':'x','id':None,'type':'Income'}},1,error='Check the account list');chart(ACCOUNTS,1,B,'Assigned manager')
    got=books(R1,save='accounting_run');assert got['mapping']=={'version':'1','accounts':ACCOUNTS} and got['version']==1 and got['deposit'] is None and len(got['stubs'])==2
    posted=lambda version,run_id=None,dep=None,error=None,digest=None:call(f"payroll_accounting_posted('{uuid.uuid4()}',{txt(run_id)},{txt(dep)},{version},1{','+txt(digest) if digest else ''})",A,error=error)
    marks=lambda args,actor=A,error=None:call(f'payroll_accounting_postings_read({args})',actor,error=error);posted(1,R1,digest='short',error='Invalid request')
    posted(2,R1,error='already posted');posted(1,R1);assert books(R1)['version']==2;posted(1,R1,error='already posted')
    pay={'agency':'CO_UI','period_start':'2026-04-01','period_end':'2026-06-30','amount_cents':680,'due_on':'2026-07-31','paid_on':'2026-07-01','method':'AGENCY_SITE','confirmation':'SYNTHETIC-1'}
    dep=rpc('payroll_ledger_command','deposit',{**pay,'paid_on':'2026-06-01'});got=books(dep=dep,save='accounting_deposit')
    assert got['deposit']=={'depositId':dep,'agency':'CO_UI','period':'2026-Q2','periodStart':'2026-04-01','periodEnd':'2026-06-30','dueDate':'2026-07-31','settlementDate':'2026-06-01','method':'AGENCY_SITE','lines':[{'code':'CO_SUI_BASE','cents':600},{'code':'CO_SUI_SUPPORT','cents':80}],'cents':680,'confirmationNumber':'SYNTHETIC-1'} and got['stubs']==[]
    odd=rpc('payroll_ledger_command','deposit',{**pay,'amount_cents':700,'paid_on':'2026-06-01'});books(dep=odd,error='Say how this payment splits by tax')
    rpc('payroll_ledger_command','reverse_deposit',{'reverses_id':odd,'reason':'Synthetic'});books(dep=odd,error='was reversed')
    posted(1,dep=dep,digest='ef'*32);[one]=marks(f"null,'{dep}'");assert (one['entry_sha256'],one['agency'],one['period_end'],one['posted_by'],one['version'])==('ef'*32,'CO_UI','2026-06-30','Synthetic Admin',1)
    [run_mark]=marks(f"'{R1}'");assert run_mark['entry_sha256'] is None and run_mark['payday'] and marks('null,null,2026')==[one,run_mark] and marks('null,null,2025')==[]
    marks('',error='Choose one payroll');marks('null,null,2026',B,'Assigned manager')
    accountant=str(uuid.uuid4());soon=(datetime.date.today()+datetime.timedelta(days=30)).isoformat()+'T00:00:00Z';call(f"payroll_auditor_command('grant','{uuid.uuid4()}',{lit({'auditor_id':accountant,'expires_at':soon,'note':'Synthetic review'})})",A)
    assert call(f"auditor_read('accounting_postings',{lit({'year':2026})})",accountant)['data']==marks('null,null,2026');marks('null,null,2026',accountant,'Active staff access required')
    done('accounting inputs give one payroll or one tax payment with its split, the account list and the posting number')

    for table in ('staff_payroll_info','deduction_sets','deduction_decisions','denver_pay','denver_other_employer','employer_filing_versions','accounting_mappings','accounting_postings'):
        for role in ROLES: run(f'select * from workforce.{table};',A,role,'permission denied')
        assert run(f"select relrowsecurity from pg_class where oid='workforce.{table}'::regclass;")=='t' and count(f"pg_policies where schemaname='workforce'and tablename='{table}'")==0 and count(f'workforce.{table}')>0,table
        run(f'delete from workforce.{table};',error='Payroll records are permanent');run(f'truncate workforce.{table} cascade;',error='Payroll records are permanent')
    for role in ('anon','authenticated'): call(f"payroll_filing_inputs('{A}',2026,'aal2')",A,role,'permission denied');call(f"payroll_accounting_inputs('{A}','{R1}',null,'aal2')",A,role,'permission denied')
    done('private tables, no policies, no direct grants, nothing can be edited')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
