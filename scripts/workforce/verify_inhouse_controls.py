#!/usr/bin/env python3
"""In-house payroll: who the second person can be, splitting net pay, and corrections that lower a tax, against a disposable database.
Synthetic people, accounts and amounts only."""
import copy
import datetime
import json
import uuid
import zoneinfo
from harness import A,B,C,cmd,run,start,stop
from inhouse_fixture import CIPHER,D,NONCE,ROLES,TAXES,W4,age_account,allow_export,approve_run,bank,call,confirm,deductions,employer_setup,frozen,liabilities,lit,people,people_setup,rpc,safety_setup,service,special,stub,txt,w4_setup,write_stubs
checks=[]
def done(label): checks.append(label)
def count(sql): return int(run(f'select count(*)from {sql};'))
def later(days): return (datetime.datetime.now(zoneinfo.ZoneInfo('America/Denver')).date()+datetime.timedelta(days=days)).isoformat()
def access(staff,pay_manager): cmd('access',{'time_manager':staff==A,'pay_manager':pay_manager},staff,actor=A)
def inputs(run_id,save=None,actor=A,error=None): return service(f"payroll_payment_inputs('{actor}','{run_id}','aal2')",error,save)
def paid(run_id,actor=A,error=None): return call(f"payroll_payments_read('{run_id}')",actor,error=error)
def ok(run_id,digest,total,actor=A,error=None): return call(f"payroll_payments_approve('{uuid.uuid4()}','{run_id}','{digest}',{total})",actor,error=error)
def item(run_id,payee,cents,account=None,kind='STAFF',method=None):
    return {'runId':run_id,'idempotencyKey':uuid.uuid4().hex,'purpose':'TAX' if kind=='AGENCY' else 'NET_PAY','payeeKind':kind,'payeeId':payee,'method':method or('ACH'if account else'CHECK'),'accountId':account and account[0],'accountFingerprint':account and account[1]*64,'amountCents':cents,'effectiveDate':'2026-04-24'}
def file(kind,run_id,digest,items,error=None):
    identity=str(uuid.uuid4());service(f"payroll_file_record('{identity}','{A}','{kind}','{run_id}',null,'{digest}','synthetic.txt','{'ab'*32}',null,{lit(items)},'aal2')",error);return identity
def sent(file_id): call(f"payroll_file_sent('{file_id}')",A)
def split(staff,parts,actor=None,id=None,error=None,aal='aal2'): identity=id or str(uuid.uuid4());call(f"payroll_pay_split_save('{identity}','{staff}',{lit(parts)})",actor or staff,error=error,aal=aal);return identity
def settle(split_id,actor=D,decision='CONFIRMED',error=None): return call(f"payroll_pay_split_decide('{split_id}','{decision}')",actor,error=error)
def splits(staff,actor=A,error=None): return call(f"payroll_pay_split_read('{staff}')",actor,error=error)
def age_split(split_id): run(f"set session_replication_role=replica;update workforce.pay_splits set hold_until=hold_until-30 where id='{split_id}';")
def plan(run_id,data,error=None):
    identity=str(uuid.uuid4());return identity,call(f"payroll_deposit_plan_save('{identity}','{run_id}',{lit({'agency':'IRS_941','due_on':later(30),'pay_on':later(10),**data})})",A,error=error)
def cancel(plan_id,error=None): call(f"payroll_deposit_plan_cancel('{plan_id}')",A,error=error)
def lower(s,run_id,taxes):
    """The negating paystub and a replacement with the same pay but other taxes."""
    undo=copy.deepcopy(s);undo.update(stubId=str(uuid.uuid4()),runId=run_id,grossCents=-s['grossCents'],netCents=-s['netCents'],reimbursementCents=-s['reimbursementCents'],warnings=[])
    undo['earnings']=[{**e,'hours':-e['hours'],'cents':-e['cents']} for e in s['earnings']]
    for side in ('employeeTaxes','employerTaxes'): undo[side]=[{**t,'cents':-t['cents'],'taxableWagesCents':-t['taxableWagesCents']} for t in s[side]]
    return [{'role':'REVERSAL','stub':undo,'originalStubId':s['stubId']},{'role':'REPLACEMENT','stub':stub(run_id,s['staffId'],s['payday'],s['periodStart'],s['periodEnd'],s['grossCents'],taxes),'originalStubId':s['stubId']}]
def fix(run_id,s,taxes,payday):
    """Freeze, approve and write a correction that changes only taxes. Returns its run id."""
    identity=str(uuid.uuid4());rec=lower(s,identity,taxes)
    special('FIX_MISTAKE',{'payday':payday,'period':{'starts_on':s['periodStart'],'ends_on':s['periodEnd']},'request':{'records':rec},'corrects_run_id':run_id,'reason':'Synthetic: tax was too high'},id=identity);approve_run(identity)
    both=[r['stub'] for r in rec];write_stubs(identity,both,liabilities(identity,s['payday'],both));return identity
H1_,H2_='1'*64,'2'*64
REST={'kind':'REMAINDER'}
try:
    start();people_setup();employer_setup();w4_setup(B,D);safety_setup()

    # Splitting net pay: the same wait and confirmation as a bank account.
    one,two=bank(B,'0001','a',actor=B),bank(B,'0002','b',actor=B);confirm(one,D);age_account(one)
    parts=[{'account_id':two,'rule':{'kind':'FIXED','cents':5000}},{'account_id':one,'rule':REST}]
    for bad,message in (([parts[0]],'exactly one account'),([parts[1],{**parts[1]}],'exactly one account'),([parts[0],{'account_id':two,'rule':REST}],'Use each account once'),([{'account_id':two,'rule':{'kind':'FIXED','cents':0}},parts[1]],'Use each account once'),([{'account_id':two,'rule':{'kind':'PERCENT','basisPoints':10000}},parts[1]],'Use each account once'),
                        ([{'account_id':str(uuid.uuid4()),'rule':REST}],'Bank account not found'),({'a':1},'Use each account once')): split(B,bad,error=message)
    split(B,parts,actor=C,error='Assigned manager');split(B,parts,aal='aal1',error='Two-step sign-in required');S1=split(B,parts);split(B,parts,id=S1);split(B,[],id=S1,error='already used')
    settle(S1,B,error='Someone else must confirm');settle(S1,C,error='Assigned manager');settle(S1);settle(S1);settle(S1,decision='REJECTED',error='already decided');assert splits(B)[0]['status']=='ON_HOLD'
    # A person's own W-4 and DR 0004: never for a payday already frozen, and only income tax exemptions.
    selfsave=lambda data,actor=C,staff=C,id=None,error=None,aal='aal2':call(f"payroll_tax_profile_save('{id or uuid.uuid4()}','{staff}',{lit(data)})",actor,error=error,aal=aal)
    today=run("select(now()at time zone'America/Denver')::date;");key=str(uuid.uuid4());mine={'w4':{**W4,'exempt':True,'signedOn':'2026-01-05'},'dr0004':{'formYear':2027,'annualAllowanceCents':None,'extraCents':0},'exempt_from':['CO_SIT']}
    selfsave(mine,aal='aal1',error='Two-step sign-in required');selfsave(mine,staff=B,error='Assigned manager');selfsave({**mine,'exempt_from':['SS_EE']},error='only from federal and Colorado income tax');selfsave({**mine,'effective_on':'nope'},error='Choose the date')
    call(f"payroll_tax_profile_save('{uuid.uuid4()}','{C}',{lit({'effective_on':'2026-01-01','exempt_from':['FUTA','FIT']})})",A)
    saved=selfsave({**mine,'effective_on':'2026-01-01'},id=key);assert saved['effective_on']==today and selfsave({**mine,'effective_on':'2026-01-01'},id=key)==saved;now=call('payroll_tax_profile_read()',C)['profile'];assert now['w4']['exempt'] and sorted(now['exemptFrom'])==['CO_SIT','FUTA'] and now['dr0004']['line2Blank']
    assert run(f"select details->>'own'from workforce.audit where action='inhouse:tax_profile'and actor='{C}';")=='true'
    P1,R1,H1=frozen('2026-04-05','2026-04-18','2026-04-24',{B:['2026-04-06','2026-04-07'],D:['2026-04-08']})
    go=lambda:[(d['account']['accountId'],d['rule']) for s in inputs(R1)['staff'] if s['staffId']==B for d in s['destinations']]
    age_split(S1);assert splits(B)[0]['status']=='WAITING_FOR_ACCOUNT' and go()==[(one,REST)]
    confirm(two,D);age_account(two);assert splits(B)[0]['status']=='IN_USE' and go()==[(two,{'kind':'FIXED','cents':5000}),(one,REST)]
    assert {b['account_id']:b['status'] for b in call(f"payroll_bank_accounts_read('{B}')",A)}=={one:'IN_USE',two:'IN_USE'}
    third=bank(B,'0003','c',actor=B);confirm(third,D);age_account(third);assert len(go())==2;kinds=[n['kind'] for n in call('payroll_notices_read()',B)];assert kinds.count('PAY_SPLIT_CHANGED')==1 and kinds.count('PAY_SPLIT_CONFIRMED')==1
    values=service(f"payroll_sensitive_fetch('{A}','BANK_FILE',array['BANK_ROUTING','BANK_ACCOUNT'],array['{B}']::uuid[],null,'aal2')");assert sorted((v['account_id'],v['field']) for v in values)==sorted((x,y) for x in (one,two) for y in ('BANK_ACCOUNT','BANK_ROUTING'))
    splits(B,C,error='Assigned manager');assert splits(B,B)[0]['parts'][0]=={'account_id':two,'last_four':'0002','account_type':'CHECKING','rule':{'kind':'FIXED','cents':5000}}
    # The payments follow the split, and a review ends when the split changes.
    approve_run(R1);s1=[stub(R1,B,'2026-04-24','2026-04-05','2026-04-18',40000,TAXES),stub(R1,D,'2026-04-24','2026-04-05','2026-04-18',24000,TAXES)];write_stubs(R1,s1,liabilities(R1,'2026-04-24',s1));inputs(R1,'payments_split')
    call(f"payroll_payment_review('{uuid.uuid4()}','{R1}','{B}','NEW_PAYEE','Synthetic: called them')",A);assert [v['payeeId'] for v in inputs(R1)['reviews']]==[B]
    half=[item(R1,B,5000,(two,'b')),item(R1,B,30580,(one,'a'))];ok(R1,H1_,35580);file('BANK_FILE',R1,H1_,[half[0],item(R1,B,30580,(third,'c'))],'not confirmed, is still on hold, or changed');file('BANK_FILE',R1,H1_,[half[0],item(R1,B,30581,(one,'a'))],'more than this payroll owes')
    F1=file('BANK_FILE',R1,H1_,half);sent(F1);[call(f"payroll_payment_return('{i['id']}','Synthetic')",A) for f in paid(R1)['files'] for i in f['items']];rows=paid(R1)['files'][0]['items']
    for i in rows: call(f"payroll_payment_resend('{uuid.uuid4()}','{i['id']}','{later(4)}')",A)
    again=inputs(R1)['reissues'];assert len(again)==1 and again[0]['account']['accountId']==one
    ok(R1,H2_,again[0]['amountCents']);file('BANK_FILE',R1,H2_,[item(R1,B,again[0]['amountCents'],(one,'a'))]);left=inputs(R1)['reissues'];assert len(left)==1 and {left[0]['amountCents'],again[0]['amountCents']}=={5000,30580}
    S2=split(B,[],actor=A);settle(S2,D);age_split(S2);assert go()==[(third,REST)] and inputs(R1)['reviews']==[] and [x['status'] for x in splits(B)]==['IN_USE','REPLACED']
    settle(split(B,parts),B,'REJECTED');assert splits(B)[0]['status']=='REJECTED'
    done('net pay is split between accounts after the same wait and confirmation as a bank account, and a returned part is sent again alone')

    # A correction that lowers a tax comes off the next payment for the same return period.
    P2,R2,H2=frozen('2026-04-19','2026-05-02','2026-05-08',{B:['2026-04-20']});approve_run(R2);s2=[stub(R2,B,'2026-05-08','2026-04-19','2026-05-02',20000,TAXES)];write_stubs(R2,s2,liabilities(R2,'2026-05-08',s2))
    FX=fix(R1,s1[0],{**TAXES,'FIT':500,'SS_ER':1000},'2026-05-08');owed=sum(TAXES[c] for c in ('FIT','SS_EE','SS_ER','MED_EE','MED_ER'))
    credit=[c for c in call('payroll_ledger_read(2026)',A)['tax_credits']];assert credit==[{'run_id':FX,'agency':'IRS_941','tax_period_end':'2026-06-30','credit_cents':1740,'used_cents':0,'left_cents':1740,'plan_id':None,'needs_amended_return':False,'deposit_id':None,'used_by':None}]
    plan(FX,{'method':'AGENCY_SITE'},error='comes off the next payment');T,made=plan(R2,{'method':'AGENCY_SITE'});assert made=={'id':T,'action':'deposit_plan','cents':owed-1740,'adjustments':[{'run_id':FX,'cents':-1740}]}
    tax=inputs(R2,'payments_tax_credit')['taxDeposits'][0];lines={}
    for l in tax['liabilities']:
        assert l['cents']==sum(t['cents'] for t in l['lines'])>=0
        for t in l['lines']: assert t['cents']>0;lines[t['code']]=lines.get(t['code'],0)+t['cents']
    assert lines=={'FIT':500,'SS_EE':1240,'SS_ER':1000,'MED_EE':290,'MED_ER':290} and tax['adjustments']==[{'run_id':FX,'cents':-1740}]
    seen=paid(R2);assert seen['deposit_plans'][0]['adjustments']==[{'run_id':FX,'cents':-1740}] and [(c['left_cents'],c['plan_id'],c['needs_amended_return']) for c in seen['tax_credits']]==[(0,T,False)]
    call(f"payroll_reverse('{uuid.uuid4()}','{FX}','Synthetic')",A,error='Cancel that plan first')
    # The recorded deposit covers the correction too, so its split by tax adds up. Then it is undone, and the credit is free again.
    dep=rpc('payroll_ledger_command','deposit',{'agency':'IRS_941','period_start':'2026-05-01','period_end':'2026-05-31','amount_cents':owed-1740,'due_on':'2026-06-15','paid_on':'2026-06-01','method':'AGENCY_SITE','confirmation':'SYNTHETIC-9','run_ids':[R2]})
    books=service(f"payroll_accounting_inputs('{A}',null,'{dep}','aal2')")['deposit'];assert {t['code']:t['cents'] for t in books['lines']}==lines and books['cents']==owed-1740
    rpc('payroll_ledger_command','reverse_deposit',{'reverses_id':dep,'reason':'Synthetic'});cancel(T);assert call('payroll_ledger_read(2026)',A)['tax_credits'][0]['used_cents']==0
    # One tax lowered by more than the next payment holds for it: the rest comes off the other taxes, never below zero.
    P3,R3,H3=frozen('2026-05-03','2026-05-16','2026-05-22',{B:['2026-05-04']});approve_run(R3);s3=[stub(R3,B,'2026-05-22','2026-05-03','2026-05-16',10000,{'FIT':100,'SS_EE':620,'SS_ER':620})];write_stubs(R3,s3,liabilities(R3,'2026-05-22',s3))
    T3,made=plan(R3,{'method':'AGENCY_SITE'});assert made['cents']==0 and made['adjustments']==[{'run_id':FX,'cents':-1340}];tax=inputs(R3,'payments_tax_zero')['taxDeposits'][0];assert [l['cents'] for l in tax['liabilities']]==[0,0]
    assert [(c['used_cents'],c['left_cents'],c['needs_amended_return']) for c in paid(R3)['tax_credits']]==[(1340,400,True)];T,made=plan(R2,{'method':'AGENCY_SITE'});assert made['adjustments']==[] and made['cents']==owed;cancel(T);cancel(T3)
    P4,R4,H4=frozen('2026-05-17','2026-05-30','2026-06-05',{B:['2026-05-18']});approve_run(R4);s4=[stub(R4,B,'2026-06-05','2026-05-17','2026-05-30',30000,{'FIT':100,'SS_EE':1860,'SS_ER':1860})];write_stubs(R4,s4,liabilities(R4,'2026-06-05',s4))
    T4,made=plan(R4,{'method':'AGENCY_SITE'});got={t['code']:t['cents'] for l in inputs(R4,'payments_tax_spill')['taxDeposits'][0]['liabilities'] for t in l['lines']};assert made['cents']==2080 and got=={'SS_EE':460,'SS_ER':1620};cancel(T4)
    # Once the return is filed, the credit can only be amended.
    filed=rpc('payroll_ledger_command','filing',{'agency':'IRS_941','form':'941','period_start':'2026-04-01','period_end':'2026-06-30','filed_on':'2026-07-15','confirmation':'SYNTHETIC-2','file_sha256':'ab'*32})
    assert [(c['left_cents'],c['needs_amended_return']) for c in paid(R4)['tax_credits']]==[(1740,True)];T4,made=plan(R4,{'method':'AGENCY_SITE'});assert made['adjustments']==[] and made['cents']==3820
    done('a correction that lowers a tax comes off the next payment for that return period, never below zero, and what is left is flagged for an amended return')

    # A tax payment made in another payroll's file starts payment for every payroll it covers.
    T,_=plan(R3,{'method':'AGENCY_SITE','run_ids':[R2,R3]});total=owed+1340;ok(R3,H1_,total,error="Two people other than");[call(f"payroll_notice_seen('{n['id']}')",B) for n in call('payroll_notices_read()',B)];ok(R3,H1_,total);G=file('AGENCY_INSTRUCTIONS',R3,H1_,[item(R3,'IRS_941',total,kind='AGENCY',method='AGENCY_SITE')]);assert paid(R2)['payment_started'] is False
    call(f"payroll_reverse('{uuid.uuid4()}','{R2}','Synthetic')",A,error='Cancel that plan first');sent(G);assert paid(R2)['payment_started'] and paid(R3)['payment_started'];call(f"payroll_reverse('{uuid.uuid4()}','{R2}','Synthetic')",A,error='Payment has started')
    done('payment starts for every payroll a sent tax payment covers')

    # Nobody approves the first payment to an account until two people other than whoever entered it have looked.
    P5,R5,H5=frozen('2026-05-31','2026-06-13','2026-06-19',{B:['2026-06-01'],D:['2026-06-02']});approve_run(R5);s5=[stub(R5,B,'2026-06-19','2026-05-31','2026-06-13',20000,TAXES)];s5+=[stub(R5,D,'2026-06-19','2026-05-31','2026-06-13',24000,TAXES)];write_stubs(R5,s5,liabilities(R5,'2026-06-19',s5))
    own=bank(B,'0007','d',actor=A);confirm(own,A,error='Someone other than the person who entered this account');confirm(own,D);age_account(own)
    for who in (A,D): seen=paid(R5,who);assert seen['can_approve'] is False and seen['approve_problem'].startswith("Two people other than the one who entered it must check where Synthetic Employee's pay goes");ok(R5,H1_,1,who,error='Two people other than')
    call(f"payroll_payment_review('{uuid.uuid4()}','{R5}','{B}','ACCOUNT_CHANGED','Synthetic')",A,error='You entered where this payment goes')
    note=next(n['id'] for n in call('payroll_notices_read()',B) if n['subject_id']==own and n['kind']=='BANK_ACCOUNT_CHANGED');call(f"payroll_notice_seen('{note}')",B,aal='aal1',error='Two-step sign-in required');call(f"payroll_notice_seen('{note}')",B)
    assert paid(R5)['can_approve'] and paid(R5,D)['can_approve'];ok(R5,H1_,15580)
    F5=file('BANK_FILE',R5,H1_,[item(R5,B,15580,(own,'d'))]);sent(F5);assert paid(R5)['can_approve']
    # A payday frozen in the future is already decided, so a new form starts the day after it.
    F_=str(uuid.uuid4());special('OFF_CYCLE',{'payday':later(20),'period':{'starts_on':'2026-06-14','ends_on':'2026-06-27'},'request':{'people':[{'staffId':B,'earnings':[{'kind':'REGULAR','hours':1,'cents':2500}]}]}},id=F_)
    assert selfsave({'w4':{**W4,'signedOn':'2026-06-01'}},actor=B,staff=B)['effective_on']==later(21)
    # Sign-ups that take a long time, and the Denver answer.
    sign=lambda item,on,note='',actor=A,error=None:call(f"payroll_setup_registration_save('{uuid.uuid4()}','{item}',{txt(on)},{txt(note)})",actor,error=error)
    sign('ssa-bso','2026-02-01','Synthetic: letter came');sign('eftps','2026-02-02');sign('eftps',None);sign('eftps','2026-02-02','PIN 1234',error='Leave out account numbers');sign('eftps','2026-02-02','12-34',error='Leave out account numbers');sign('eftps',later(2),error='Choose the day');sign('eftps','2026-02-02',actor=B,error='Assigned manager')
    assert [(r['item'],r['done_on'],r['note'],r['recorded_by']) for r in call('payroll_setup_registrations_read()',A)]==[('ssa-bso','2026-02-01','Synthetic: letter came','Synthetic Admin')];call('payroll_setup_registrations_read()',B,error='Assigned manager')
    denver=lambda actor,staff=None,error=None:call(f"payroll_denver_other_employer_read({txt(staff)})",actor,error=error)
    assert denver(B)[0]['covered'] is None;call(f"payroll_denver_other_employer_save('{uuid.uuid4()}','{B}',{lit({'covered':True,'effective_from':'2026-01-01','form_on':'2025-12-20'})})",A);call(f"payroll_denver_other_employer_save('{uuid.uuid4()}','{B}',{lit({'covered':False,'effective_from':later(60),'form_on':None})})",A)
    row=denver(B)[0];assert (row['covered'],row['effective_from'],row['form_on'],row['upcoming']['covered'],row['upcoming']['effective_from'])==(True,'2026-01-01','2025-12-20',False,later(60)) and len(denver(A))==4 and denver(A,B)==[row];denver(C,B,'Assigned manager')
    # A contractor's EIN in place of a Social Security number.
    K1='66666666-6666-4666-8666-666666666666';call(f"payroll_contractor_save('{K1}',{lit({'name':'Synthetic Contractor','outside_us':False,'active':True,'entity_type':'C_CORPORATION','tax_form':'W-9','tax_form_on':'2026-01-05','tin_status':'OK','gave_ssn':False,'new_hire_reported':False})},0)",A)
    secret=lambda who,field,last,error=None:service(f"payroll_sensitive_write('{uuid.uuid4()}','{A}','{who}','{field}','{CIPHER}','{NONCE}','synthetic-key-1','{last}','aal2')",error)
    assert call('payroll_contractors_read()',A)[0]['tax_id'] is None;secret(B,'EIN','0009','Only a contractor');secret(K1,'SSN','0008');secret(K1,'EIN','0009');tin=call('payroll_contractors_read()',A)[0]['tax_id'];assert (tin['kind'],tin['last_four'])==('EIN','0009')
    okay=allow_export('CO_W2','2026');pull=lambda fields,ask='null':[(v['field'],v['last_four']) for v in service(f"payroll_sensitive_fetch('{A}','CO_W2',array[{fields}],array['{K1}']::uuid[],null,'aal2',{ask})")];assert pull("'SSN','EIN'",txt(okay))==pull("'EIN'")==[('EIN','0009')] and pull("'SSN'",txt(okay))==[]
    done('staff file their own W-4 and DR 0004 for the next payroll; sign-ups, the Denver answer and a contractor EIN are recorded')

    # One pay manager (D). An administrator (A) steps in for each kind of approval, and only then.
    P6,R6,H6=frozen('2026-06-14','2026-06-27','2026-07-02',{B:['2026-06-15']},by=D)
    garnish=[{'kind':'GARNISHMENT','label':'Synthetic order','cents':1000,'lowers':[],'payeeRef':'SYNTHETIC','maxDisposableBasisPoints':2500}];held,_=deductions(B,garnish,starts='2027-01-01',actor=D)
    call(f"payroll_payment_setup_save({lit({'limits':None,'originator':None,'reason':'Synthetic'})},0)",D)
    decide=lambda who,error=None:call(f"payroll_payment_setup_decide('PAYMENT_SETUP',1,'APPROVED')",who,error=error)
    let=lambda who,error=None:call(f"payroll_deductions_decide('{held}','APPROVED')",who,error=error)
    seconds=lambda args='',actor=D,error=None:call(f'payroll_second_people_read({args})',actor,error=error);assert seconds()==[{'staff_id':A,'name':'Synthetic Admin','acts_as':'PAY_MANAGER'}] and seconds(actor=B,error='Assigned manager') is None
    # Each person's own list of what waits for them, without knowing a run id.
    waits=lambda who,error=None:call('payroll_waiting_for_me()',who,error=error);mine=lambda who:{(w['kind'],w['id']) for w in waits(who)};bank6=bank(B,'0008','e',actor=B);split6=split(B,[{'account_id':bank6,'rule':REST}]);agency=lambda:call(f"payroll_agency_setup_save('CO_UI',{lit({'method':'CHECK','ach':None,'site':None})},0)",D);agency()
    asked={('RUN',R6),('PAYMENT_SETUP','PAYMENT_SETUP'),('AGENCY_SETUP','CO_UI'),('BANK_ACCOUNT',bank6),('PAY_SPLIT',split6),('DEDUCTIONS',held)};assert mine(A)>=asked and not mine(D)&(asked-{('BANK_ACCOUNT',bank6),('PAY_SPLIT',split6)}) and mine(D)>={('BANK_ACCOUNT',bank6),('PAY_SPLIT',split6)} and waits(B)==[]==waits(C)
    access(A,False);assert mine(A)>=asked and ('RUN',R6) not in mine(D);row={w['kind']:w for w in waits(A) if (w['kind'],w['id']) in asked};assert (row['RUN']['asked_by'],row['RUN']['payday'],row['RUN']['run_kind'],row['DEDUCTIONS']['staff_id'],row['DEDUCTIONS']['name'],row['BANK_ACCOUNT']['asked_by'],row['PAYMENT_SETUP']['version'])==('Synthetic Second','2026-07-02','REGULAR',B,'Synthetic Employee','Synthetic Employee',1)
    assert row['RUN']['total_cents']==json.loads(run(f"select content->'estimated_gross_cents'from workforce.payroll_runs where id='{R6}';")) and all(set(w)=={'kind','id','version','run_kind','payday','staff_id','name','asked_by','asked_at','total_cents'} and (w['total_cents'] is None or w['kind'] in('RUN','PAYMENTS')) for w in waits(A));assert all(w['id']!=R5 for w in waits(A))
    waits(None,'Active staff access required')
    for role in ('anon','service_role'): call('payroll_waiting_for_me()',A,role,'permission denied')
    call(f"payroll_pay_split_decide('{split6}','REJECTED')",A);call(f"payroll_bank_account_decide('{bank6}','REJECTED')",A);call("payroll_payment_setup_decide('CO_UI',1,'REJECTED')",A);assert not mine(A)&{('AGENCY_SETUP','CO_UI'),('BANK_ACCOUNT',bank6),('PAY_SPLIT',split6)}
    assert seconds()==[{'staff_id':A,'name':'Synthetic Admin','acts_as':'ADMINISTRATOR'}]==seconds(f"null,null,'{R6}'") and seconds(f"'{A}'")[0]['staff_id']==D
    assert run(f"select workforce.second_person('{A}',array['{D}']::uuid[])is null and workforce.second_person('{D}',array['{D}']::uuid[])='FIRST'and workforce.second_person('{B}',array['{D}']::uuid[])='NO_ACCESS'and workforce.second_person('{A}',array['{A}']::uuid[])='FIRST';")=='t'
    approve_run(R6,D,'Someone other than the person who saved');decide(D,'Someone else must approve this change');let(D,'Someone else must approve');decide(B,'Assigned manager');let(B,'Assigned manager')
    status=lambda run_id,error=None:call(f"payroll_approval_read(null,'{run_id}')",A,error=error);assert status(R6)['can_approve'];status(R5,'Assigned manager');paid(R5,A,'Assigned manager');inputs(R5,actor=A,error='Assigned manager')
    assert {d['id'] for d in call('payroll_deductions_read()',A) if d['staff_id']!=A}=={held}=={d['id'] for d in call(f"payroll_deductions_read('{B}')",A)} and call('payroll_payment_setup_read()',D)['can_decide'] is False
    assert call('payroll_payment_setup_read()',A)['can_decide'] and [d['can_decide'] for d in call('payroll_deductions_read()',A) if d['id']==held]==[True]
    decide(A);let(A);seen=call('payroll_payment_setup_read()',A);assert (seen['version'],seen['agencies'],seen['in_use'])==(0,[],None);approve_run(R6,A);assert status(R6)['approval'];s6=[stub(R6,B,'2026-07-02','2026-06-14','2026-06-27',20000,TAXES)];write_stubs(R6,s6,liabilities(R6,'2026-07-02',s6),actor=D);assert [(w['asked_by'],w['total_cents']) for w in waits(A) if (w['kind'],w['id'])==('PAYMENTS',R6)]==[('Synthetic Second',15580)] and not mine(A)&{('RUN',R6),('DEDUCTIONS',held),('PAYMENT_SETUP','PAYMENT_SETUP')};assert paid(R6,A)['can_approve'] and inputs(R6,actor=A)['approved'];ok(R6,H2_,15580,A);assert ('PAYMENTS',R6) not in mine(A);ok(R6,H2_,15580,D);paid(R6,B,error='Assigned manager')
    service(f"payroll_file_record('{uuid.uuid4()}','{A}','CHECKS','{R6}',null,'{H2_}','synthetic.txt','{'ab'*32}',null,{lit([item(R6,B,15580)])},'aal2')",'Assigned manager')
    access(C,True);paid(R6,A,error='Assigned manager')
    done('one rule decides who the second person is; an administrator steps in only while there is one pay manager, and still cannot make files')

    for table in ('pay_splits','pay_split_decisions','deposit_plan_credits','payment_setup_decisions','payroll_file_sends','payroll_file_voids','setup_registrations'):
        for role in ROLES: run(f'select * from workforce.{table};',A,role,'permission denied')
        assert run(f"select relrowsecurity from pg_class where oid='workforce.{table}'::regclass;")=='t'
        if count(f'workforce.{table}'): run(f'delete from workforce.{table};',error='Payroll records are permanent')
    assert count("pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='workforce'and(has_function_privilege('anon',p.oid,'execute')or has_function_privilege('authenticated',p.oid,'execute')or has_function_privilege('service_role',p.oid,'execute'))")==0
    assert json.loads(run('select workforce.audit_verify();'))['ok']
    done('the new tables are private and permanent')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
