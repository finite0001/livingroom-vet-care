#!/usr/bin/env python3
"""In-house payroll special runs, corrections, contractors and payments against a disposable database. Synthetic people, accounts and
amounts only: the "encrypted" values decrypt to nothing, and no payment file is ever built."""
import copy
import datetime
import json
import uuid
import zoneinfo
from harness import A,B,C,cmd,run,start,stop
from inhouse_fixture import D,E,ROLES,TAXES,age_account,allow_export,approve_run,bank,call,confirm,employer_setup,frozen,liabilities,lit,pay,people_setup,rpc,safety_setup,service,special,stub,txt,w4_setup,write_stubs,backdate
checks=[]
def done(label): checks.append(label)
def count(sql): return int(run(f'select count(*)from {sql};'))
def later(days): return (datetime.datetime.now(zoneinfo.ZoneInfo('America/Denver')).date()+datetime.timedelta(days=days)).isoformat()
def reverse(run_id,error=None): call(f"payroll_reverse('{uuid.uuid4()}','{run_id}','Synthetic reversal')",A,error=error)
def inputs(run_id,save=None,error=None,actor=A): return service(f"payroll_payment_inputs('{actor}','{run_id}','aal2')",error,save)
def ok(run_id,digest,total,actor=A,id=None,error=None,aal='aal2'): identity=id or str(uuid.uuid4());call(f"payroll_payments_approve('{identity}','{run_id}','{digest}',{total})",actor,error=error,aal=aal);return identity
def item(run_id,payee,cents,account=None,kind='STAFF',method=None,purpose=None,key=None):
    return {'runId':run_id,'idempotencyKey':key or uuid.uuid4().hex,'purpose':purpose or {'STAFF':'NET_PAY','CONTRACTOR':'CONTRACTOR','AGENCY':'TAX'}[kind],'payeeKind':kind,'payeeId':payee,'method':method or('ACH'if account else'CHECK'),
            'accountId':account and account[0],'accountFingerprint':account and account[1]*64,'amountCents':cents,'effectiveDate':'2026-04-24'}
def file(kind,run_id,digest,items,reason=None,id=None,sha='ab',actor=A,error=None,aal='aal2',period=None,name='synthetic.txt',sure=True):
    identity=id or str(uuid.uuid4())
    service(f"payroll_file_record('{identity}','{actor}','{kind}',{txt(run_id)},{txt(period)},{txt(digest)},'{name}','{sha*32}',{txt(reason)},{lit(items) if items is not None else 'null'},{txt(aal)},null,{'true' if sure else 'false'})",error);return identity
def paid(run_id): return call(f"payroll_payments_read('{run_id}')",A)
def back(item_id,error=None): call(f"payroll_payment_return('{item_id}','Synthetic: account closed')",A,error=error)
def sent(file_id,on=None,actor=A,error=None): return call(f"payroll_file_sent('{file_id}',{txt(on)})",actor,error=error)
def void(file_id,reason='Synthetic: not needed',actor=A,error=None,sure=True): return call(f"payroll_file_void('{file_id}',{txt(reason)},{'true' if sure else 'false'})",actor,error=error)
def decide(subject,version,decision='APPROVED',actor=D,error=None): return call(f"payroll_payment_setup_decide('{subject}',{version},'{decision}')",actor,error=error)
def resend(item_id,on,error=None): call(f"payroll_payment_resend('{uuid.uuid4()}','{item_id}','{on}')",A,error=error)
def review(run_id,payee,code,actor=A,error=None): call(f"payroll_payment_review('{uuid.uuid4()}','{run_id}','{payee}','{code}','Synthetic: called them')",actor,error=error)
def plan(run_id,data,id=None,error=None): identity=id or str(uuid.uuid4());call(f"payroll_deposit_plan_save('{identity}','{run_id}',{lit(data)})",A,error=error);return identity
def cheque(run_id,payee,number,error=None): call(f"payroll_check_number_save('{uuid.uuid4()}','{run_id}','{payee}','{number}')",A,error=error)
def contractor(id,data,version,actor=A,error=None): return call(f"payroll_contractor_save('{id}',{lit(data)},{version})",actor,error=error)
def replace(s,run_id,**change):
    """The negating paystub and the right one for a wrong paystub, in the contract's shape."""
    undo=copy.deepcopy(s);undo.update(stubId=str(uuid.uuid4()),runId=run_id,grossCents=-s['grossCents'],netCents=-s['netCents'],reimbursementCents=-s['reimbursementCents'],warnings=[])
    undo['earnings']=[{**e,'hours':None if e['hours'] is None else -e['hours'],'cents':-e['cents']} for e in s['earnings']];undo['deductions']=[{**d,'cents':-d['cents']} for d in s['deductions']]
    for side in ('employeeTaxes','employerTaxes'): undo[side]=[{**t,'cents':-t['cents'],'taxableWagesCents':-t['taxableWagesCents']} for t in s[side]]
    right=stub(run_id,s['staffId'],s['payday'],s['periodStart'],s['periodEnd'],change['gross'],TAXES)
    return [{'role':'REVERSAL','stub':undo,'originalStubId':s['stubId']},{'role':'REPLACEMENT','stub':right,'originalStubId':s['stubId']}]
H1_,H2_,H3_='1'*64,'2'*64,'3'*64
SPAN={'starts_on':'2026-04-05','ends_on':'2026-04-18'}
try:
    start();people_setup();employer_setup();w4_setup(B,D);safety_setup()
    P1,R1,H1=frozen('2026-04-05','2026-04-18','2026-04-24',{B:['2026-04-06','2026-04-07'],D:['2026-04-08']})

    # Runs outside the schedule.
    skip=special('SKIP',{'payday':'2026-05-08','period':{'starts_on':'2026-04-19','ends_on':'2026-05-02'},'reason':'Synthetic closure'})
    line=[{'kind':'REGULAR','hours':4,'cents':10000}]
    off={'payday':'2026-04-28','period':SPAN,'request':{'people':[{'staffId':B,'earnings':line,'reimbursementCents':500}]}}
    OFF=special('OFF_CYCLE',off);special('OFF_CYCLE',off,id=OFF);special('OFF_CYCLE',{**off,'payday':'2026-04-29'},id=OFF,error='already used')
    special('EXTRA_PAY',{'payday':'2026-04-28','period':SPAN,'request':{'people':[{'staffId':B,'bonusCents':1000}]}})
    for kind in ('FINAL_PAY','FIRST_PAY'): special(kind,{'payday':'2026-04-28','period':SPAN,'request':{'staffId':B}})
    for bad,message in (({'payday':'infinity'},'write dates as YYYY-MM-DD'),({'payday':None},'Choose a payday'),({'period':None},'Choose the dates'),({'request':{'people':[]}},'Choose who to pay'),({'request':{'people':[{'staffId':A,'earnings':line}]}},'Owners are not paid'),
                        ({'request':{'people':[{'staffId':B,'earnings':line},{'staffId':B,'earnings':line}]}},'listed twice'),({'request':{'people':[{'staffId':B,'earnings':[{'kind':'TIP','hours':1,'cents':1}]}]}},'Check the pay lines'),
                        ({'corrects_run_id':R1},'Choose the payroll this fixes'),({'other':1},'Invalid request')): special('OFF_CYCLE',{**off,**bad},error=message)
    special('OFF_CYCLE',off,actor=B,error='Assigned manager');special('OFF_CYCLE',off,aal='aal1',error='Two-step sign-in required');special('REGULAR',off,error='Invalid request')
    listed=call('payroll_special_read(2026)',A);assert sorted(r['kind'] for r in listed)==['EXTRA_PAY','FINAL_PAY','FIRST_PAY','OFF_CYCLE','SKIP'];call('payroll_special_read(2026)',B,error='Assigned manager')
    approve_run(OFF,A,'Someone other than the person who saved');approve_run(OFF)
    ext=str(uuid.uuid4());so=stub(ext,B,'2026-04-27','2026-04-05','2026-04-18',5000,{'SS_EE':310,'SS_ER':310});outside={'payday':'2026-04-27','period':SPAN,'request':{'taxesAlreadyDeposited':True,'records':[{'stub':so}]}}
    special('EXTERNAL_PAY',{**outside,'request':{'records':[{'stub':so}]}},id=ext,error='taxes on this pay');special('EXTERNAL_PAY',outside,id=ext)
    done('off-cycle, extra, final, first, outside and skipped pay are frozen, checked and approved like a regular run')

    # Payment: nothing before calculation; every file is bound to an approval of exact payments.
    acct=bank(B,'0002','a',actor=B);inputs(R1,actor=B,error='Assigned manager');ok(R1,H1_,1,error='Approve this payroll before paying');approve_run(R1);ok(R1,H1_,1,error='Make the paystubs for this payroll before paying')
    s1=[stub(R1,B,'2026-04-24','2026-04-05','2026-04-18',40000,TAXES),stub(R1,D,'2026-04-24','2026-04-05','2026-04-18',24000,TAXES)];owed=liabilities(R1,'2026-04-24',s1);write_stubs(R1,s1,owed)
    approve_run(ext);write_stubs(ext,[so],liabilities(ext,'2026-04-27',[so]));assert inputs(ext)['staff']==[];so=[stub(OFF,B,'2026-04-28','2026-04-05','2026-04-18',10000,{'SS_EE':620,'SS_ER':620},reimbursement=500)];write_stubs(OFF,so,liabilities(OFF,'2026-04-28',so))
    got=inputs(R1);assert {s['staffId']:s['method'] for s in got['staff']}=={B:'CHECK',D:'CHECK'} and got['approval'] is None and got['limits'] is None and got['originator'] is None and got['agencies']=={} and got['checks']==[{'payeeId':B,'checkNumber':None,'addressLines':[]},{'payeeId':D,'checkNumber':None,'addressLines':[]}]
    confirm(acct,D);assert [s['method'] for s in inputs(R1)['staff'] if s['staffId']==B]==['CHECK'];age_account(acct)
    got=inputs(R1);assert [s for s in got['staff'] if s['staffId']==B][0]['destinations']==[{'account':{'accountId':acct,'last4':'0002','fingerprint':'a'*64},'rule':{'kind':'REMAINDER'}}] and got['accounts'][0]['confirmedAt'] and 'not_held' not in got
    # Limits, bank file settings and agency setup: no defaults, every agency value with its source and date.
    setup=call('payroll_payment_setup_read()',A);assert setup['needs_setup']==['PAYMENT_LIMITS','BANK_FILE_SETTINGS'] and setup['version']==0 and setup['agencies']==[]
    LIMITS={'maxOverAverageBasisPoints':2500,'minHistoryCount':3,'agencyConfirmedOnOrAfter':'2026-01-01'}
    BANK={'immediateDestination':'000000000','immediateDestinationName':'SYNTHETIC BANK','immediateOrigin':'0000000000','immediateOriginName':'SYNTHETIC CLINIC','companyName':'SYNTHETIC CLINIC','companyId':'0000000000','companyDiscretionaryData':'','odfiRouting':'000000000','balanced':False,'lineEnding':'LF','contractorEntryDescription':'VENDOR PAY','referenceCode':''}
    keep=lambda data,version,actor=A,error=None,aal='aal2':call(f"payroll_payment_setup_save({lit({**data,'reason':'Synthetic setup'})},{version})",actor,error=error,aal=aal)
    assert setup['bank_lead_days'] is None and setup['transfer_service'] is None and inputs(R1)['bankLeadDays'] is None and inputs(R1)['transferService'] is None
    for bad in (-1,11,1.5,'2'): keep({'limits':None,'originator':None,'bank_lead_days':bad},0,error='0 to 10 banking days')
    for bad in ('','Synthetic 12345678',7): keep({'limits':None,'originator':None,'transfer_service':bad},0,error='only the name of the transfer service')
    # How far above usual is in hundredths of a percent, from 1 to 10,000 percent, in the save and in the table.
    for bad in (-5000,0,99,1000001,150.5,'5000',None): keep({'limits':{**LIMITS,'maxOverAverageBasisPoints':bad},'originator':None},0,error='from 1 to 10,000 percent')
    for fine in (100,5000,1000000):
        got=json.loads(run(f"begin;select public.payroll_payment_setup_save({lit({'limits':{**LIMITS,'maxOverAverageBasisPoints':fine},'originator':None,'reason':'Synthetic'})},0);rollback;",A,'authenticated'));assert got['limits']['maxOverAverageBasisPoints']==fine
    for bad in (99,1000001): run(f"insert into workforce.payment_setup_versions(version,max_over_average_basis_points,min_history_count,agency_confirmed_on_or_after,reason,saved_by)values(1,{bad},3,'2026-01-01','Synthetic','{A}');",error='violates check constraint')
    waiting=keep({'limits':LIMITS,'originator':BANK,'bank_lead_days':2,'transfer_service':'Synthetic Transfer'},0);assert (waiting['bank_lead_days'],waiting['transfer_service'])==(2,'Synthetic Transfer') and inputs(R1)['bankLeadDays'] is None
    assert waiting['status']=='WAITING' and waiting['in_use'] is None and waiting['limits']==LIMITS and waiting['needs_setup']==['PAYMENT_LIMITS','BANK_FILE_SETTINGS'] and waiting['can_decide'] is False and inputs(R1)['originator'] is None
    decide('PAYMENT_SETUP',1,actor=A,error='Someone else must approve this change');decide('PAYMENT_SETUP',1,actor=B,error='Assigned manager');assert call('payroll_payment_setup_read()',D)['can_decide'];decide('PAYMENT_SETUP',1);decide('PAYMENT_SETUP',1);decide('PAYMENT_SETUP',1,'REJECTED',error='already decided')
    seen=call('payroll_payment_setup_read()',A);assert seen['status']=='IN_USE' and seen['in_use']['originator']==BANK and seen['needs_setup']==[]
    keep({'limits':LIMITS,'originator':BANK},0,error='refresh before saving');keep({'limits':{**LIMITS,'minHistoryCount':0},'originator':None},1,error='Check the payment safety limits')
    keep({'limits':None,'originator':{**BANK,'offsetAccount':{'accountNumber':'0'}}},1,error='Check the bank');keep({'limits':None,'originator':{**BANK,'odfiRouting':'1'}},1,error='Check the bank');keep({},1,B,'Assigned manager');keep({},1,aal='aal1',error='Two-step sign-in required')
    said=lambda value,on='2026-01-15':{'value':value,'source':'Synthetic agency letter','confirmedOn':on}
    ACH={'agency':'IRS_941','routingNumber':said('000000000'),'accountNumber':said('0000'),'accountType':said('CHECKING'),'receivingName':said('SYNTHETIC AGENCY'),'companyEntryDescription':said('TAXPAY'),'taxTypeCode':said('00000'),'txpLayout':said({'fields':[],'subcategories':[],'maxSubcategories':3},None),'identificationKey':said('EIN')}
    SITE={'agency':'CO_DOR','siteName':said('Synthetic site'),'siteUrl':said('https://example.test'),'taxTypeLabel':said('Wage withholding'),'periodLabelStyle':said('QUARTER'),'steps':said(['Open {site}.']),'extraFieldsToRecord':[]}
    agency=lambda name,data,version,actor=A,error=None:call(f"payroll_agency_setup_save('{name}',{lit(data)},{version})",actor,error=error)
    agency('IRS_941',{'method':'ACH','ach':ACH},0);agency('CO_DOR',{'method':'AGENCY_SITE','site':SITE},0);agency('IRS_941',{'method':'ACH','ach':ACH},0,error='refresh before saving');agency('IRS_941',{'method':'ACH'},1,error='Enter the details');agency('CO_DOR',{'method':'ACH','ach':ACH},1,error='bank details')
    agency('IRS_941',{'method':'ACH','ach':{**ACH,'accountNumber':{'value':'0000','confirmedOn':None}}},1,error='Each needs its source');agency('IRS_941',{'method':'ACH','ach':ACH},1,B,'Assigned manager')
    assert inputs(R1)['agencies']=={};plan(R1,{'agency':'IRS_941','due_on':later(30),'pay_on':later(10)},error='choose how this agency is paid');decide('IRS_941',1,actor=A,error='Someone else must approve this change');decide('IRS_941',1);decide('CO_DOR',1);decide('CO_DOR',2,error='refresh before deciding');decide('CO_UI',1,error='Record not found')
    # A changed setup waits; the approved one stays in use, and a rejected change never is.
    changed={**ACH,'accountNumber':said('1111')};agency('IRS_941',{'method':'ACH','ach':changed},1);row=[g for g in call('payroll_payment_setup_read()',D)['agencies'] if g['agency']=='IRS_941'][0]
    assert (row['version'],row['status'],row['can_decide'],row['in_use']['version'],row['ach']['accountNumber']['value'],row['in_use']['ach'])==(2,'WAITING',True,1,'••••1111',{**ACH,'routingNumber':said('••••0000'),'accountNumber':said('••••0000')});decide('IRS_941',2,'REJECTED',A)
    # Left out keeps the value; null clears it. Neither takes effect before approval.
    left=keep({'limits':LIMITS,'originator':{**BANK,'odfiRouting':'111111111'},'transfer_service':None},1);assert (left['bank_lead_days'],left['transfer_service'],left['in_use']['bank_lead_days'],left['in_use']['transfer_service'])==(2,None,2,'Synthetic Transfer');got=inputs(R1);assert (got['bankLeadDays'],got['transferService'])==(2,'Synthetic Transfer')
    assert inputs(R1)['originator']==BANK
    got=inputs(R1);assert got['limits']==LIMITS and got['originator']==BANK and got['agencies']=={'IRS_941':ACH} and got['agencySites']=={'CO_DOR':SITE}
    done('payment limits, bank file settings and agency details start empty, carry a source and date, and are used only after a second person approves each change')

    # Planned tax payments.
    taxes={'agency':'IRS_941','due_on':later(30),'pay_on':later(10)};T1=plan(R1,taxes);plan(R1,taxes,id=T1);plan(R1,{**taxes,'pay_on':later(11)},error='already paid or planned');plan(R1,{**taxes,'agency':'CO_UI'},error='choose how this agency is paid')
    plan(R1,{**taxes,'agency':'DENVER_OPT'},error='owes this agency nothing');plan(R1,{**taxes,'agency':'CO_DOR','pay_on':later(31)},error='on or before the due date');plan(R1,{**taxes,'agency':'CO_DOR','pay_on':'2026-01-02','due_on':'2026-01-03'},error='has passed')
    plan(ext,{**taxes},error='owes this agency nothing')
    T2=plan(R1,{**taxes,'agency':'CO_DOR'});got=inputs(R1);assert [(d['depositId'],d['agency'],d['method'],d['taxPeriodEnd'],sum(l['cents'] for l in d['liabilities'])) for d in got['taxDeposits']]==[(T2,'CO_DOR','AGENCY_SITE','2026-06-30',1600),(T1,'IRS_941','ACH','2026-06-30',10120)]
    call(f"payroll_deposit_plan_cancel('{T2}')",A);call(f"payroll_deposit_plan_cancel('{T2}')",A);assert [d['depositId'] for d in inputs(R1)['taxDeposits']]==[T1]
    # Reviews: nobody reviews a payment to themselves, and a review ends when the account changes.
    review(R1,B,'NEW_PAYEE');review(R1,D,'NEW_PAYEE',D,'Someone else must review');review(R1,D,'NEW_PAYEE');review(R1,B,'LOOKS_FINE',error='Invalid request');assert sorted((v['payeeId'],v['code'],v['reviewedBy']) for v in inputs(R1)['reviews'])==[(B,'NEW_PAYEE',A),(D,'NEW_PAYEE',A)]
    cheque(R1,D,'1001');cheque(R1,D,'1001');cheque(OFF,B,'1001',error='already used');cheque(R1,C,'1002',error='not paid in this payroll');cheque(R1,D,'x',error='Enter the check number')
    done('tax payments are planned once for what a payroll owes; reviews and check numbers are recorded')

    # Files.
    ach=[item(R1,B,35580,(acct,'a')),item(R1,'IRS_941',10120,kind='AGENCY',method='ACH')]
    file('BANK_FILE',R1,H1_,ach,error='not the payments that were approved');mark=ok(R1,H1_,65280);ok(R1,H1_,65280,id=mark);ok(R1,H1_,1,id=mark,error='already used');ok(R1,H1_,65280,B,error='Assigned manager');ok(R1,H1_,65280,aal='aal1',error='Two-step sign-in required')
    assert inputs(R1,'payments_regular')['approval']=={'batchHash':H1_,'totalCents':65280}
    for bad,message in (([item(R1,B,35580,(acct,'b'))],'not confirmed, is still on hold, or changed'),([item(R1,B,35581,(acct,'a'))],'more than this payroll owes'),([item(R1,'IRS_941',10121,kind='AGENCY',method='ACH')],'does not match its plan'),([item(R1,'CO_DOR',1600,kind='AGENCY',method='ACH')],'does not match its plan'),
                        ([item(OFF,B,35580,(acct,'a'))],'not in the agreed form'),([item(R1,D,19580)],'not in the agreed form'),([],'List the payments')): file('BANK_FILE',R1,H1_,bad,error=message)
    file('BANK_FILE',R1,H2_,ach,error='not the payments that were approved');file('BANK_FILE',R1,H1_,ach,aal=None,error='Two-step sign-in required');file('BANK_FILE',R1,H1_,ach,actor=B,error='Assigned manager')
    file('BANK_FILE',R1,H1_,ach,name='DRAFT-DO-NOT-SEND-x.txt',error='cannot be a practice version');assert count('workforce.payroll_files')==0 and paid(R1)['payment_started'] is False
    F1=file('BANK_FILE',R1,H1_,ach);file('BANK_FILE',R1,H1_,ach,id=F1);file('BANK_FILE',R1,H1_,ach,id=F1,sha='cd',error='already used');file('BANK_FILE',R1,H1_,ach,error='Say why it is being made again');file('BANK_FILE',R1,H1_,ach,'Synthetic: file was lost',sure=False,error='This file was given to Synthetic Admin on')
    F2=file('BANK_FILE',R1,H1_,ach,'Synthetic: file was lost');FC=file('CHECKS',R1,H1_,[item(R1,D,19580)]);seen=paid(R1);assert seen['payment_started'] is False and [(f['id'],f['replaced'],f['status']) for f in seen['files'] if f['kind']=='BANK_FILE']==[(F2,False,'MADE'),(F1,True,'REPLACED')] and seen['approval']['total_cents']==65280
    # Making a file is not payment. A file never sent can be voided; a person marks the real one as sent.
    reverse(R1,'cancel it first');void(F1,error='already replaced');void(F2,None,error='Say why');void(F2,actor=B,error='Assigned manager');void(F2,sure=False,error='Check that it was not sent to the bank');void(F2);void(F2);sent(F2,error='canceled and there is no newer one');file('BANK_FILE',R1,H1_,ach,id=F2,error='canceled or replaced')
    F2=file('BANK_FILE',R1,H1_,ach);back([i for f in paid(R1)['files'] if f['id']==F2 for i in f['items'] if i['payee_id']==B][0]['id'],'as sent first')
    sent(F2,'2026-01-01',error='Choose the day');sent(F2,later(1),error='Choose the day');sent(F2,actor=B,error='Assigned manager');sent(F2);sent(F2);sent(F2,actor=D,error='already marked as sent');void(F2,error='cannot be canceled');backdate(R1,'2026-04-22',files=False);sent(FC,'2026-04-24')
    seen=paid(R1);assert seen['payment_started'] and [(f['status'],f['sent_by'],bool(f['sent_at'])) for f in seen['files'] if f['id']==F2]==[('SENT','Synthetic Admin',True)] and [f['void_reason'] for f in seen['files'] if f['status']=='VOIDED']==['Synthetic: not needed']
    file('BANK_FILE',R1,H1_,ach,'Synthetic again',error='already sent');reverse(R1,'Payment has started');call(f"payroll_deposit_plan_cancel('{T1}')",A,error='already in a payment file')
    done('a payment file must match the approval, the plan, the confirmed account and what is owed, and then a plain reversal is refused')

    # A payment comes back. Only that payment is sent again, for the same amount, to the account in use now.
    items={i['payee_id']:i for f in seen['files'] if f['status']=='SENT' for i in f['items']};resend(items[B]['id'],later(5),'Mark this payment as returned first');back(items[B]['id']);back(items[B]['id'])
    file('BANK_FILE',R1,H1_,ach,'Synthetic again',error='A payment in this file came back');assert inputs(R1)['sending_again'] is False
    second=bank(B,'0009','c',actor=B);confirm(second,D);age_account(second);assert [v['payeeId'] for v in inputs(R1)['reviews']]==[D]
    resend(items[B]['id'],'2026-01-01','has passed');resend(items[B]['id'],later(4));resend(items[B]['id'],later(5))
    got=inputs(R1,'payments_reissue');sid=s1[0]['stubId'];assert got['stubs']==[] and got['taxDeposits']==[] and got['reissues']==[{'staffId':B,'stubId':sid,'amountCents':35580,'method':'ACH','account':{'accountId':second,'last4':'0009','fingerprint':'c'*64},'effectiveDate':later(5),'keyPart':f'{sid}:reissue-1','memo':'Pay sent again'}]
    ok(R1,H2_,35580)
    file('BANK_FILE',R1,H2_,[item(R1,B,35580,(acct,'a'))],error='not confirmed, is still on hold, or changed');file('CHECKS',R1,H2_,[item(R1,D,19580)],error='only the payments being sent again')
    F3=file('BANK_FILE',R1,H2_,[item(R1,B,35580,(second,'c'))]);seen=paid(R1);redo=[f for f in seen['files'] if f['id']==F3][0];assert redo['resend'] and redo['replaces_id'] is None and [(i['purpose'],i['reissues_id'],i['amount_cents']) for i in redo['items']]==[('REISSUE',items[B]['id'],35580)]
    assert inputs(R1)['reissues']==[] and seen['sending_again']==[];resend(items[B]['id'],later(6),'already sent again')
    void(F3);assert len(inputs(R1)['reissues'])==1;F3=file('BANK_FILE',R1,H2_,[item(R1,B,35580,(second,'c'))]);redo=[f for f in paid(R1)['files'] if f['id']==F3][0];sent(F3)
    # The reissue itself comes back, then goes by check with a new number.
    run(f"set session_replication_role=replica;update workforce.bank_accounts set hold_until=hold_until+400 where staff_id='{B}';");back(redo['items'][0]['id']);resend(redo['items'][0]['id'],later(8));cheque(R1,B,'1003')
    got=inputs(R1);assert [(r['method'],r['account'],r['keyPart']) for r in got['reissues']]==[('CHECK',None,f'{sid}:reissue-3')] and [c['checkNumber'] for c in got['checks'] if c['payeeId']==B]==['1003']
    run(f"set session_replication_role=replica;update workforce.bank_accounts set hold_until=hold_until-400 where staff_id='{B}';")
    back(items[D]['id']);resend(items[D]['id'],later(8));assert [c['checkNumber'] for c in inputs(R1)['checks'] if c['payeeId']==D]==[None];cheque(R1,D,'1001',error='already used');cheque(R1,D,'1004')
    done('a returned payment is sent again once, alone, for the same amount, to the account or check in use now')

    # Corrections: a linked run that undoes and replaces, never an edit.
    FIX=str(uuid.uuid4());rec=replace(s1[0],FIX,gross=42000);fix={'payday':'2026-05-01','period':SPAN,'request':{'records':rec},'corrects_run_id':R1,'reason':'Synthetic: hours missed'}
    wrong=copy.deepcopy(rec);wrong[0]['stub']['netCents']+=1
    for records,message in (([rec[1]],'needs the reversal'),(wrong,'exact opposite'),([rec[0],rec[0]],'listed twice'),([{**rec[0],'originalStubId':str(uuid.uuid4())}],'was not found'),([{**r,'stub':{**r['stub'],'payday':'2026-05-02'}} for r in rec],"original payday or this run's payday"),([],'Add the paystubs')):
        special('FIX_MISTAKE',{**fix,'request':{'records':records}},id=FIX,error=message)
    special('FIX_MISTAKE',{**fix,'corrects_run_id':OFF},id=FIX,error='does not touch the payroll it fixes');special('FIX_MISTAKE',fix,id=FIX);approve_run(FIX)
    fs=[r['stub'] for r in rec];write_stubs(FIX,fs,[l for l in liabilities(FIX,'2026-04-24',fs) if l['cents']])
    got=inputs(FIX,'payments_correction');assert [(c['staffId'],c['amountCents'],sorted(c['sourceIds'])) for c in got['staffCorrections']]==[(B,2000,sorted(s['stubId'] for s in fs))]
    year=[y for y in call(f"payroll_ytd(2026,'{B}',null)",A)];assert year
    again=str(uuid.uuid4());special('FIX_MISTAKE',{**fix,'request':{'records':replace(s1[0],again,gross=43000)}},id=again,error='already corrected')
    ok(FIX,H3_,2000);file('BANK_FILE',FIX,H3_,[item(FIX,B,2001,(second,'c'))],error='more than this payroll owes');FF=file('BANK_FILE',FIX,H3_,[item(FIX,B,2000,(second,'c'))]);assert paid(FIX)['files'][0]['items'][0]['purpose']=='CORRECTION'
    done('a mistake is fixed by a linked run that exactly undoes and replaces a paystub, and pays only the difference')

    # A recorded deposit also counts as payment started.
    rpc('payroll_ledger_command','deposit',{'agency':'IRS_941','period_start':'2026-04-28','period_end':'2026-04-28','amount_cents':1240,'due_on':'2026-05-15','paid_on':'2026-05-01','method':'AGENCY_SITE','confirmation':'SYNTHETIC-1'});reverse(OFF,'Payment has started')
    # After a reversal the same content can be frozen again and approved.
    P2,R2,H2=frozen('2026-04-19','2026-05-02','2026-05-08',{B:['2026-04-20']});approve_run(R2);pay('freeze',{'period_id':P2,'version':1,'reason':'Synthetic'},error='Nothing has changed since version 1');reverse(R2)
    R2b=pay('freeze',{'period_id':P2,'version':1,'reason':'Synthetic: same again'});assert run(f"select content_hash from workforce.payroll_runs where id='{R2b}';")==H2;approve_run(R2b)
    done('a deposit counts as payment started, and a payroll reversed before payment can be frozen again unchanged')

    # Contractors.
    K1,K2='66666666-6666-4666-8666-666666666666','77777777-7777-4777-8777-777777777777'
    US={'name':'Synthetic Contractor','outside_us':False,'active':True,'entity_type':'INDIVIDUAL','tax_form':'W-9','tax_form_on':'2026-01-05','tin_status':'OK','gave_ssn':True,'new_hire_reported':False,'first_work_date':'2026-01-10','address':{'deliveryAddress':'2 Synthetic St','city':'Testville','state':'CO','zip':'00000'}}
    contractor(K1,US,0);contractor(K1,US,0,error='refresh before saving');contractor(B,US,0,error='cannot also be a contractor');contractor(K2,{**US,'tin_status':'MAYBE'},0,error="Check the contractor's");contractor(K2,{**US,'tax_form':'W-8BEN'},0,error='US contractors give a Form W-9')
    contractor(K2,{**US,'tax_form_on':'2999-01-01'},0,error='cannot be dated in the future');contractor(K2,US,0,B,'Assigned manager')
    ABROAD={'name':'Synthetic Abroad','outside_us':True,'active':True,'entity_type':'INDIVIDUAL','tax_form':'W-8BEN','tax_form_on':'2026-01-05','tin_status':'NOT_NEEDED','gave_ssn':False,'new_hire_reported':False}
    contractor(K2,ABROAD,0)
    # Same store, same wait. The person who typed a contractor's account does not confirm it.
    ka=bank(K1,'0004','e',holder='BUSINESS');confirm(ka,A,error='Someone other than the person who entered this account');confirm(ka,D);bank(str(uuid.uuid4()),'0004','e',error='Staff member not found')
    service(f"payroll_sensitive_write('{uuid.uuid4()}','{A}','{K1}','SSN','{'U1lOVEhFVElDLUNJUEhFUlRFWFQtMDAwMQ=='}','AAAAAAAAAAAAAAAA','synthetic-key-1','0005','aal2')")
    ref={'accountId':ka,'last4':'0004','fingerprint':'e'*64}
    bill={'paymentId':'bill-1','contractorId':K1,'displayName':'Synthetic Contractor','paidOn':'2026-05-05','grossCents':50000,'reportableCents':50000,'backupWithholdingCents':0,'netCents':50000,'method':'ACH','account':ref,'memo':'Contractor payment'}
    con=lambda bills,kind='US_CONTRACTOR',error=None,key='contractors':special(kind,{'payday':'2026-05-05','period':{'starts_on':'2026-05-01','ends_on':'2026-05-05'},'request':{key:bills,**({'form1099NecThresholdCents':90000} if kind=='US_CONTRACTOR' else {})}},error=error)
    for bad,message in (({'netCents':1},'does not add up'),({'backupWithholdingCents':12000,'netCents':38000},'does not need backup withholding'),({'displayName':'Someone Else'},'name changed'),({'contractorId':str(uuid.uuid4()),'method':'CHECK','account':None},'Add this contractor'),({'account':{**ref,'last4':'0005'}},'stored bank account'),({'account':None},'stored bank account')): con([{**bill,**bad}],error=message)
    K=con([bill]);approve_run(K);write_stubs(K,[],[]);got=inputs(K,'payments_contractor');assert got['contractorPayments']==[bill] and [(a['ownerId'],a['ownerName'],a['holder']) for a in got['accounts']]==[(K1,'Synthetic Contractor','BUSINESS')] and got['checks'][0]['addressLines']==['2 Synthetic St','Testville, CO 00000']
    # A manager typed the account and another confirmed it, so a third person must look before the first payment. Approving while the account waits does not get around it.
    ok(K,H1_,50000,D);pays=[item(K,K1,50000,(ka,'e'),'CONTRACTOR')];file('BANK_FILE',K,H1_,pays,error='not confirmed, is still on hold, or changed');age_account(ka);file('BANK_FILE',K,H1_,pays,error='Two people other than')
    for who in (A,D): ok(K,H1_,50000,who,error='Two people other than the one who entered it must check where Synthetic Contractor')
    cmd('access',{'time_manager':False,'pay_manager':True},C);review(K,K1,'NEW_PAYEE',A,'You entered where this payment goes');review(K,K1,'NEW_PAYEE',C);ok(K,H1_,50000);cmd('access',{'time_manager':False,'pay_manager':False},C);file('BANK_FILE',K,H1_,[item(K,K1,50001,(ka,'e'),'CONTRACTOR')],error='more than this payroll owes');sent(file('BANK_FILE',K,H1_,pays))
    row=call('payroll_contractors_read()',A)[1];assert row['paid_this_year_cents']==50000 and row['account']=={'accountId':ka,'last4':'0004'} and row['backup_withholding'] is False;call('payroll_contractors_read()',B,error='Assigned manager')
    ki=paid(K)['files'][0]['items'][0]['id'];back(ki);resend(ki,later(3));got=inputs(K);assert [(c['paidOn'],c['method'],c['netCents']) for c in got['contractorPayments']]==[(later(3),'ACH',50000)]
    # No W-9: backup withholding is required, and is owed to the IRS on its own form.
    contractor(K1,{**US,'tax_form':None,'tax_form_on':None,'tin_status':'MISSING','gave_ssn':False},1);con([{**bill,'paymentId':'bill-2','reportedOrWithheldLastYear':True}],error='needs backup withholding')
    held={**bill,'paymentId':'bill-2','reportedOrWithheldLastYear':True,'backupWithholdingCents':12000,'netCents':38000};W=con([held]);approve_run(W);bw=[{'runId':W,'payday':'2026-05-05','agency':'IRS_945','returnPeriodEnd':'2026-12-31','lines':[{'code':'BACKUP_WH','cents':12000}],'cents':12000}];write_stubs(W,[],[],error='Liabilities do not equal');write_stubs(W,[],bw)
    # Outside the United States: a form and a confirmation that no work was done here.
    wire={'paymentId':'wire-1','contractorId':K2,'payeeName':'Synthetic Abroad','amountMinorUnits':10000,'currency':'CAD','feePayer':'CLINIC','service':'Synthetic service','sendOn':'2026-05-05','memo':''}
    con([wire],'NON_US_CONTRACTOR',error='does all their work outside',key='internationalTransfers');contractor(K2,{**ABROAD,'services_outside_us_confirmed_on':'2026-04-30'},1)
    N=con([wire],'NON_US_CONTRACTOR',key='internationalTransfers');contractor(K2,{**ABROAD,'active':False},2);approve_run(N,error='no longer working with the clinic');contractor(K2,{**ABROAD,'services_outside_us_confirmed_on':'2026-04-30'},3);approve_run(N);write_stubs(N,[],[]);assert inputs(N,'payments_abroad')['internationalTransfers']==[wire]
    # Money sent abroad is not in any file: a person records that it was paid.
    wired=lambda on,ref='',pay_='wire-1',error=None,why=None:call(f"payroll_outside_payment_save('{uuid.uuid4()}','{N}','{pay_}',{txt(on)},{txt(ref)},{txt(why)})",A,error=error)
    assert [(o['payment_id'],o['problem']) for o in paid(N)['outstanding']]==[('wire-1','NOT_RECORDED')] and not paid(N)['payment_complete'];wired(later(1),error='cannot be in the future');wired('2026-05-05','123456789',error='Invalid request');wired('2026-05-05',pay_='bill-1',error='Choose a payment made by card')
    wired('2025-12-31',error='payday of this payment is in 2026, so it cannot be recorded as paid in 2025');wired('2026-05-05','Synthetic ref');seen=paid(N);assert seen['payment_complete'] and seen['outstanding']==[] and seen['payment_started'];one=seen['outside_payments'][0];assert (one['payment_id'],one['payee_name'],one['amount_cents'],one['currency'],one['amount_minor_units'],one['paid_on'],one['reference'],one['recorded_by'],one['undone_by'],one['undone_at'],one['undone_reason'])==('wire-1','Synthetic Abroad',None,'CAD',10000,'2026-05-05','Synthetic ref','Synthetic Admin',None,None,None),one
    wired(None,error='Say why this record is wrong');wired(None,why='  ',error='Say why this record is wrong');wired(None,why='Account 123456789',error='Invalid request');wired('2026-05-05',why='Synthetic',error='Invalid request');wired(None,why='Synthetic: not sent yet');wired(None,why='Synthetic',error='not recorded as paid')
    seen=paid(N);assert not seen['payment_complete'] and not seen['payment_started'] and [(o['payment_id'],o['problem']) for o in seen['outstanding']]==[('wire-1','NOT_RECORDED')] and len(seen['outside_payments'])==1 and {**seen['outside_payments'][0],'undone_by':None,'undone_at':None,'undone_reason':None}==one and (seen['outside_payments'][0]['undone_by'],seen['outside_payments'][0]['undone_reason'])==('Synthetic Admin','Synthetic: not sent yet') and seen['outside_payments'][0]['undone_at']
    wired('2026-05-05');wired('2026-05-04');seen=paid(N)['outside_payments'];assert [(x['paid_on'],x['undone_at'] is None,x['undone_reason']) for x in seen]==[('2026-05-04',True,None),('2026-05-05',False,None),('2026-05-05',False,'Synthetic: not sent yet')]
    run("update workforce.outside_payments set paid_on='2026-05-01';",error='permanent')
    con([{**bill,'contractorId':K2,'displayName':'Synthetic Abroad','method':'CHECK','account':None}],error='outside the United States')
    done('contractors need the right form, backup withholding when required, a confirmed account, and proof of work abroad')

    # Year-end files: a practice version never counts as the first one.
    def w2(**k): allow_export('W2_EFW2','2026',k.get('name','').startswith('DRAFT'));return file('W2_EFW2',None,None,None,period='2026',**k)
    d1=w2(name='DRAFT-DO-NOT-SEND-w2-2026.txt');w2(name='DRAFT-DO-NOT-SEND-w2-2026.txt',sha='cd');real=w2(sha='ef');w2(sha='01',error='Say why it is being made again');w2(sha='01',reason='Synthetic: corrected address')
    assert json.loads(run("select jsonb_agg(jsonb_build_array(draft,replaces_id)order by created_at,id)from workforce.payroll_files where kind='W2_EFW2'and(draft or replaces_id is null);")).count([True,None])==2 and run(f"select draft from workforce.payroll_files where id='{real}';")=='f'
    done('a practice year-end file never forces a reason on the real one')

    # Own pay terms, and words that Postgres reads as dates.
    run(f"insert into workforce.employment_types(staff_id,effective_from,kind,updated_by)values('{D}','2026-06-01','SALARIED','{D}');",error='You cannot set your own employment type')
    P9=rpc('workforce_command','period',{'starts_on':'2026-08-01','ends_on':'2026-08-14'})
    run(f"insert into workforce.paydays(period_id,payday,updated_by)values('{P9}','infinity','{A}');",error='violates');call(f"payroll_file_record('{uuid.uuid4()}','{A}','CHECKS',null,null,null,'x','{'ab'*32}')",A,error='permission denied')
    # The accountant sees who made, sent and voided each file and its hash, never what is in it.
    accountant=str(uuid.uuid4());soon=(datetime.date.today()+datetime.timedelta(days=30)).isoformat()+'T00:00:00Z';call(f"payroll_auditor_command('grant','{uuid.uuid4()}',{lit({'auditor_id':accountant,'expires_at':soon,'note':'Synthetic review'})})",A)
    look=lambda year,error=None:call(f"auditor_read('payment_files',{lit({'year':year})})",accountant,error=error)['data'];files=look(2026);made={f['id']:f for f in files}
    assert len(files)==count("workforce.payroll_files f left join workforce.payroll_runs r on r.id=f.run_id where left(coalesce(r.content->>'payday',f.period),4)='2026'")>0 and look(2020)==[]
    assert {f['status'] for f in files}>={'SENT','VOIDED'} and all(set(f)=={'id','kind','run_id','payday','period','file_name','sha256','batch_hash','draft','resend','replaces_id','replace_reason','made_by','made_at','status','sent_on','sent_by','sent_at','void_reason','voided_by','voided_at'} for f in files)
    assert all(bool(f['voided_by'])==(f['void_reason'] is not None) for f in files) and all(f['sent_by'] and f['sent_on'] for f in files if f['status']=='SENT')
    TABLES=('payroll_files','payment_items','payment_returns','payment_setup_versions','agency_setups','payment_setup_decisions','payroll_file_sends','payroll_file_voids','payroll_file_handouts','outside_payments','deposit_plans','deposit_plan_runs','payment_approvals','payment_reviews','check_numbers','payment_resends','contractors')
    for table in TABLES:
        for role in ROLES: run(f'select * from workforce.{table};',A,role,'permission denied')
        assert run(f"select relrowsecurity from pg_class where oid='workforce.{table}'::regclass;")=='t' and count(f"pg_policies where schemaname='workforce'and tablename='{table}'")==0 and count(f'workforce.{table}')>0,table
        run(f'delete from workforce.{table};',error='Payroll records are permanent');run(f'truncate workforce.{table} cascade;',error='Payroll records are permanent')
    for role in ('anon','authenticated'): call(f"payroll_payment_inputs('{A}','{R1}','aal2')",A,role,'permission denied')
    # Every public payroll function is closed to anyone it was not granted to, and pins its search path.
    assert count("pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'and(p.proname like'payroll%'or p.proname='auditor_read')and(has_function_privilege('anon',p.oid,'execute')or not p.prosecdef or not coalesce(p.proconfig::text,'')like'%search_path=pg_catalog%'or(has_function_privilege('service_role',p.oid,'execute')and has_function_privilege('authenticated',p.oid,'execute')))")==0
    assert count("pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='workforce'and(has_function_privilege('anon',p.oid,'execute')or has_function_privilege('authenticated',p.oid,'execute')or has_function_privilege('service_role',p.oid,'execute'))")==0
    log=run("select string_agg(details::text,' ')from workforce.audit;")
    for value in ('synthetic-key-1','a'*64,'e'*64,'Synthetic St','000000000'): assert value not in log,value
    assert json.loads(run('select workforce.audit_verify();'))['ok']
    done('private tables, no policies, no direct grants, nothing can be edited, and no number reaches the audit log')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
