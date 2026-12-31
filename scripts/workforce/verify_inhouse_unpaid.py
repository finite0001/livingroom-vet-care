#!/usr/bin/env python3
"""Pay that never went out is taken back for named people, after others in the same payroll were paid, and is paid in a new payroll. Disposable database, synthetic data, no hosted access."""
import copy
import datetime
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from harness import sign_tax_year,A,B,C,cmd,run,start,stop
from inhouse_fixture import D,RATES,TAXES,age_account,approve_run,backdate,bank,call,confirm,employer_setup,liabilities,lit,people_setup,safety_setup,service,special,stub,txt,w4_setup,write_stubs
checks=[]
def done(label): checks.append(label)
def new(): return str(uuid.uuid4())
def paid(r): return call(f"payroll_payments_read('{r}')",A)
def inputs(r): return service(f"payroll_payment_inputs('{A}','{r}','aal2')")
def owed(r): return {o['payment_id'] or o['payee_id']:(o['problem'],o['amount_cents']) for o in paid(r)['outstanding']}
def ok(r,digest,total,actor=A): call(f"payroll_payments_approve('{new()}','{r}','{digest}',{total})",actor)
def item(r,payee,cents,account=None,kind='STAFF'):
    return {'runId':r,'idempotencyKey':uuid.uuid4().hex,'purpose':'NET_PAY' if kind=='STAFF' else 'CONTRACTOR','payeeKind':kind,'payeeId':payee,'method':'ACH' if account else 'CHECK','accountId':account and account[0],'accountFingerprint':account and account[1]*64,'amountCents':cents,'effectiveDate':OLD}
def file(kind,r,digest,items,error=None):
    f=new();service(f"payroll_file_record('{f}','{A}','{kind}','{r}',null,'{digest}','synthetic-{f[:4]}.txt','{'ab'*32}',null,{lit(items)},'aal2',null,true)",error);return f
def sent(f,on,error=None): return call(f"payroll_file_sent('{f}',{txt(on)})",A,error=error)
def void(f): call(f"payroll_file_void('{f}','Synthetic: not handed over',true)",A)
def cheque(r,who,number,error=None): call(f"payroll_check_number_save('{new()}','{r}','{who}','{number}')",A,error=error)
def outside(r,p,on,error=None): call(f"payroll_outside_payment_save('{new()}','{r}','{p}','{on}')",A,error=error)
def opposite(s,r):
    n=copy.deepcopy(s);n.update(stubId=new(),runId=r,grossCents=-s['grossCents'],netCents=-s['netCents'],reimbursementCents=-s['reimbursementCents'],warnings=[])
    n['earnings']=[{**e,'hours':-e['hours'],'cents':-e['cents']} for e in s['earnings']]
    for side in ('employeeTaxes','employerTaxes'): n[side]=[{**t,'cents':-t['cents'],'taxableWagesCents':-t['taxableWagesCents']} for t in s[side]]
    return {'role':'REVERSAL','stub':n,'originalStubId':s['stubId']}
def payroll(payday,who,gross=20000,taxes=TAXES,pay=True):
    """An off-cycle payroll, approved and calculated. Returns its id and {person: paystub}."""
    r=special('OFF_CYCLE',{'payday':payday,'period':SPAN,'request':{'people':[{'staffId':w,'earnings':[{'kind':'REGULAR','hours':gross/2500,'cents':gross}]} for w in who]}});approve_run(r)
    rows=[stub(r,w,payday,SPAN['starts_on'],SPAN['ends_on'],gross,taxes) for w in who];write_stubs(r,rows,liabilities(r,payday,rows));return r,{s['staffId']:s for s in rows}
def standing(who,since):
    """Their paychecks from that payday on that still stand. An earlier one is not a later paycheck, and the races below can leave one."""
    return json.loads(run(f"select coalesce(jsonb_agg(s.id),'[]')from workforce.paystubs s where s.staff_id=any('{{{','.join(who)}}}'::uuid[])and s.payday>='{since}'and s.payday_year={Y-1} and s.correction_role is distinct from'REVERSAL'and not workforce.stub_corrected(s.id)and not workforce.superseded(s.run_id);"))
def back(r,who,records=None,payday=None,id=None,error=None,**k):
    """Take back staff pay, up to the save. records: a function of the new run's id."""
    x=id or new();special('FIX_MISTAKE',{'payday':payday or OLD,'period':SPAN,'corrects_run_id':r,'reason':'Synthetic: checks not handed over','request':{'records':records(x),'reversesUnpaid':{'staffIds':who},'recalculatedStubIds':standing(who,payday or OLD),**k}},id=x,error=error);return x
def back_bills(r,ids,error=None,id=None,request=None):
    x=id or new();special('FIX_MISTAKE',{'payday':OLD,'period':{'starts_on':OLD,'ends_on':OLD},'corrects_run_id':r,'reason':'Synthetic: checks not handed over','request':request or {'records':[],'recalculatedStubIds':[],'reversesUnpaid':{'paymentIds':ids}}},id=x,error=error);return x
def finish(x,records):
    rows=[q['stub'] for q in records];days=sorted({s['payday'] for s in rows});write_stubs(x,rows,[l for d in days for l in liabilities(x,d,[s for s in rows if s['payday']==d])])
def taxes(year): return json.loads(run(f"select coalesce(jsonb_object_agg(agency,cents),'{{}}')from(select l.agency,sum(l.cents)as cents from workforce.liabilities l where l.payday_year={year} and not workforce.superseded(l.run_id)group by 1 having sum(l.cents)<>0)x;"))
def filing(year): return service(f"payroll_filing_inputs('{A}',{year},'aal2')")
def wages(year,who): return sum(s['grossCents'] for s in filing(year)['stubs'] if s['staffId']==who)
def unsent(year): return {u['runId']:u['staffIds'] for u in filing(year)['unsentPay']}
H1,H2='1'*64,'2'*64
try:
    start();people_setup();employer_setup();w4_setup(B,D);safety_setup()
    today=datetime.date.fromisoformat(run("select(now()at time zone'America/Denver')::date;"));Y=today.year;OLD,NEW=f'{Y-1}-12-30',f'{Y}-01-05';SPAN={'starts_on':f'{Y-1}-12-06','ends_on':f'{Y-1}-12-19'}
    sign_tax_year(Y-1,Y)
    for y in {Y-1,Y}-{2026}: call(f"payroll_employer_rate_save('{new()}',{lit({**RATES,'effective_from':f'{y}-01-01','effective_to':f'{y}-12-31'})})",A)
    dated=json.loads(run("select coalesce(jsonb_agg(jsonb_build_array(table_name,column_name)),'[]')from information_schema.columns where table_schema='workforce'and column_name in('effective_from','effective_on')and table_name in('employment_types','pay_rates','employer_tax_versions','tax_forms','deduction_sets');"))
    # The setup is dated this year. Date it a year earlier, as the database owner, so last December can be paid.
    run('set session_replication_role=replica;'+''.join(f"update workforce.{t} set {c}='{Y-1}-01-01' where true;" for t,c in dated))

    # 1. One person was paid by bank before New Year. The other's check was never handed over.
    mine=bank(B,'0001','a',actor=B);confirm(mine,D);age_account(mine)
    R,s=payroll(OLD,[B,D]);NET=s[D]['netCents'];before=taxes(Y-1);call(f"payroll_payment_review('{new()}','{R}','{B}','NEW_PAYEE','Synthetic: called them')",A);ok(R,H1,2*NET)
    sent(file('BANK_FILE',R,H1,[item(R,B,NET,(mine,'a'))]),None);cheque(R,D,'5001');F=file('CHECKS',R,H1,[item(R,D,NET)]);backdate(R,f'{Y-1}-12-28',files=False)
    sent(F,f'{Y}-01-01',error=f'payday of this payment is in {Y-1}');call(f"payroll_reverse('{new()}','{R}','Synthetic')",A,error='Payment has started')
    only=lambda who:lambda x:[opposite(s[w],x) for w in who]
    # What is refused: someone who was paid, a list still open, the wrong people or paystubs, another payday, a payroll of another kind.
    back(R,[B],only([B]),error='Synthetic Employee was already paid');back(R,[B,D],only([B,D]),error='Synthetic Employee was already paid');assert paid(R)['approval_needed'] is False
    back(R,[D],only([B]),error='do not match the people');back(R,[D],only([B,D]),error='do not match the people');back(R,[D],lambda x:[opposite(s[D],x),{'role':'REPLACEMENT','stub':stub(x,D,OLD,SPAN['starts_on'],SPAN['ends_on'],100,{}),'originalStubId':s[D]['stubId']}],error='do not match the people')
    back(R,[D],only([D]),payday=f'{Y-1}-12-31',error='Use the payday of the payroll');back(R,[],only([D]),error='Choose whose pay');back(R,[D,D],only([D]),error='Choose whose pay');back(R,[C],only([D]),error='do not match the people')
    back_bills(R,['bill-1'],error='Choose whose pay did not go out');special('OFF_CYCLE',{'payday':NEW,'period':SPAN,'request':{'people':[{'staffId':D,'earnings':[{'kind':'REGULAR','hours':1,'cents':2500}]}],'reversesUnpaid':{'staffIds':[D]}}})
    x=new();service(f"payroll_plan_freeze('{x}','{B}','FIX_MISTAKE',{lit({'payday':OLD,'period':SPAN,'corrects_run_id':R,'request':{'records':only([D])(x),'reversesUnpaid':{'staffIds':[D]}}})},'aal2')",'Assigned manager')
    rec=[];X=new();back(R,[D],lambda i:rec.extend(only([D])(i)) or rec,id=X);assert run(f"select details->'reverses_unpaid'from workforce.audit where subject='{X}'and action='inhouse:special_freeze';")==json.dumps({'staffIds':[D]})
    assert owed(R)=={D:('NOT_SENT',NET)};approve_run(X,actor=A,error='Someone other than the person who saved')
    # The approval makes the only check left on the list void, so the list closes. Nobody had to cancel it.
    approve_run(X);seen=paid(R);assert owed(R)=={} and seen['payment_complete'] and [(q['status'],q['void_reason'],[(i['void'],i['check_number'],i['paid_on'],i['returned']) for i in q['items']]) for q in seen['files'] if q['id']==F]==[('VOIDED','Every check on this list was taken back',[(True,'5001',None,None)])] and seen['approval_needed'] is False
    sent(F,OLD,error='was canceled');file('CHECKS',R,H1,[item(R,D,NET)],error='more than this payroll owes');cheque(R,D,'5002',error='taken back from this payroll')
    finish(X,rec);seen=paid(R);assert seen['reversed_unpaid']==[{'payee_id':D,'name':'Synthetic Second','payment_id':None,'run_id':X}] and [(n['check_number'],n['void']) for n in seen['check_numbers']]==[('5001',True)] and {i['staffId'] for i in inputs(R)['stubs']}=={B,D}=={i['staffId'] for i in inputs(R)['staff']} and inputs(R)['taken_back']=={'staffIds':[D],'paymentIds':[],'afterApproval':{'staffIds':[D],'paymentIds':[]}} and inputs(R)['approvalNeeded'] is False
    after=taxes(Y-1);assert after=={k:v//2 for k,v in before.items()} and before and wages(Y-1,D)==0 and wages(Y-1,B)==20000 and unsent(Y-1)=={}
    assert paid(X)['payment_complete'] and owed(X)=={} and inputs(X)['staffCorrections']==[] and not [w for w in call('payroll_waiting_for_me()',D) if w['id']==X]
    back(R,[D],only([D]),error='already taken back');call(f"payroll_reverse('{new()}','{X}','Synthetic')",A,error='cannot be undone');call(f"payroll_reverse('{new()}','{R}','Synthetic')",A,error='Payment has started')
    done('someone whose check was not handed over is taken back after another person was paid, and that year holds only what was paid')

    # 2. They are paid in a new payroll in the new year. The first check number is not used again.
    N,n=payroll(NEW,[D]);cheque(N,D,'5001',error='already used');cheque(N,D,'5003');assert taxes(Y-1)==after and wages(Y,D)==20000 and taxes(Y)==after and owed(N)=={D:('NOT_IN_A_FILE',NET)} and unsent(Y)=={N:[D]}
    done('the new payroll counts in its own year, with a new check number')

    # 3. A check list is marked and its payee taken back at the same moment: the list is marked for the others, and that person is either paid or taken back.
    for k in range(6):
        q,t=payroll(OLD,[B,D],gross=40000+k*100);net=t[D]['netCents'];ok(q,H1,2*net);backdate(q,f'{Y-1}-12-28');recs=[];x=back(q,[D],lambda i:recs.extend([opposite(t[D],i)]) or recs);f=file('CHECKS',q,H1,[item(q,B,net),item(q,D,net)]);h=run(f"select content_hash from workforce.payroll_runs where id='{x}';")
        def go(step):
            try:
                if step=='mark': sent(f,OLD)
                else: call(f"payroll_approve('{x}','{h}')",D)
                return step
            except AssertionError as refused: return str(refused)
        with ThreadPoolExecutor(2) as pool: got=list(pool.map(go,('mark','back') if k%2 else ('back','mark')))
        won=[g for g in got if g in('mark','back')];assert 'mark' in won,got
        out=run(f"select count(*)from workforce.payment_items i where i.run_id='{q}'and i.payee_id='{D}'and workforce.item_paid_on(i.id)is not null;")=='1';gone=run(f"select '{D}'=any(workforce.staff_taken_back('{q}'));")=='t';assert out!=gone and gone==('back' in won)
        assert run(f"select count(*)from workforce.payment_items i where i.run_id='{q}'and i.payee_id='{B}'and workforce.item_paid_on(i.id)is not null;")=='1'and owed(q)=={}
        if out: approve_run(x,error='was already paid')
        else: finish(x,recs);i=[i for i in paid(q)['files'][0]['items'] if i['payee_id']==D][0];assert i['void'] and i['paid_on'] is None;call(f"payroll_payment_return('{i['id']}','Synthetic')",A,error='This check is void')
    # One of two checks is void. The rest of the list is marked as written with the approval it had.
    def mixed(gross,one,two):
        q,t=payroll(OLD,[B,D],gross=gross);net=t[D]['netCents'];ok(q,H1,2*net);backdate(q,f'{Y-1}-12-28');cheque(q,D,one);cheque(q,B,two);f=file('CHECKS',q,H1,[item(q,B,net),item(q,D,net)]);recs=[];x=back(q,[D],lambda i:recs.extend([opposite(t[D],i)]) or recs);approve_run(x);finish(x,recs);return q,net,f
    waiting=lambda r,who=D:[w['kind'] for w in call('payroll_waiting_for_me()',who) if w['id']==r]
    q,net,f=mixed(50000,'5101','5102');seen=paid(q);assert [(i['payee_id'],i['void'],i['check_number']) for i in sorted(seen['files'][0]['items'],key=lambda i:i['check_number'])]==[(D,True,'5101'),(B,False,'5102')] and seen['files'][0]['status']=='MADE' and owed(q)=={B:('NOT_SENT',net)} and not seen['approval_needed'] and {n['check_number']:n['void'] for n in seen['check_numbers']}=={'5101':True,'5102':False}
    assert waiting(q)==[];cheque(q,B,'5101',error='already used');sent(f,OLD);seen=paid(q);assert owed(q)=={} and seen['payment_complete'] and {i['payee_id']:i['paid_on'] for i in seen['files'][0]['items']}=={B:OLD,D:None} and run(f"select count(*)from workforce.payment_approvals where run_id='{q}';")=='1'
    run("update workforce.payment_item_voids set check_number=null;",error='permanent')
    # Canceling that list still works. The approval still covers the person who is left, so the list is simply made again.
    q,net,f=mixed(55000,'5103','5104');void(f);seen=paid(q);assert owed(q)=={B:('NOT_IN_A_FILE',net)} and not seen['approval_needed'] and not inputs(q)['approvalNeeded'] and waiting(q)==[];file('CHECKS',q,H1,[item(q,B,net),item(q,D,net)],error='more than this payroll owes')
    f=file('CHECKS',q,H1,[item(q,B,net)]);sent(f,OLD);assert paid(q)['payment_complete']
    done('marking a check list and taking a person back at the same moment cannot both pass')

    # 4. A later paycheck that year is worked out again. Only the difference on it is paid.
    R3,s3=payroll(f'{Y-1}-12-30',[B,D],gross=30000);L,l=payroll(f'{Y-1}-12-31',[D],gross=10000,taxes={'SS_EE':620})
    pair=lambda x:[opposite(s3[D],x),opposite(l[D],x),{'role':'REPLACEMENT','stub':stub(x,D,f'{Y-1}-12-31',SPAN['starts_on'],SPAN['ends_on'],10000,{'SS_EE':600}),'originalStubId':l[D]['stubId']}]
    back(R3,[D],lambda x:pair(x)[:1],recalculatedStubIds=[],error='which this correction does not count')
    rec=[];X=back(R3,[D],lambda i:rec.extend(pair(i)) or rec);approve_run(X);finish(X,rec);assert owed(X)=={D:('NOT_IN_A_FILE',20)} and [c['amountCents'] for c in inputs(X)['staffCorrections']]==[20] and owed(R3)=={B:('NOT_IN_A_FILE',s3[B]['netCents'])}
    file('CHECKS',X,H1,[item(X,D,20)],error='not the payments that were approved');ok(X,H1,20);file('CHECKS',X,H1,[item(X,D,21)],error='more than this payroll owes');file('CHECKS',X,H1,[item(X,D,20)])
    done('later paychecks are named and worked out again, and only the difference on them is paid')

    # 5. Contractors: one was paid, one was not, and one of two equal payments to the same person was not.
    K=['66666666-6666-4666-8666-666666666666','77777777-7777-4777-8777-777777777777']
    for i,k in enumerate(K): call(f"payroll_contractor_save('{k}',{lit({'name':f'Synthetic Contractor {i+1}','outside_us':False,'active':True,'entity_type':'INDIVIDUAL','tax_form':None,'tin_status':'MISSING','gave_ssn':False,'new_hire_reported':False})},0)",A)
    bill=lambda n,k,gross,method='CHECK',day=OLD:{'paymentId':n,'contractorId':K[k],'displayName':f'Synthetic Contractor {k+1}','paidOn':day,'grossCents':gross,'reportableCents':gross,'backupWithholdingCents':0 if method=='CARD_OR_PAYMENT_APP' else gross*24//100,'netCents':gross if method=='CARD_OR_PAYMENT_APP' else gross-gross*24//100,'reportedOrWithheldLastYear':True,'method':method}
    def bills(rows,day=OLD):
        q=special('US_CONTRACTOR',{'payday':day,'period':{'starts_on':day,'ends_on':day},'request':{'contractors':rows,'form1099NecThresholdCents':100000}});approve_run(q);cut=sum(b['backupWithholdingCents'] for b in rows)
        write_stubs(q,[],[{'runId':q,'payday':day,'agency':'IRS_945','returnPeriodEnd':day[:4]+'-12-31','lines':[{'code':'BACKUP_WH','cents':cut}],'cents':cut}] if cut else []);return q
    minus=lambda x,cents:[{'runId':x,'payday':OLD,'agency':'IRS_945','returnPeriodEnd':f'{Y-1}-12-31','lines':[{'code':'BACKUP_WH','cents':-cents}],'cents':-cents}]
    nec=lambda y:{(p['runId'],p['paymentId']):p['sentOn'] for p in filing(y)['contractorPayments']}
    def year(k,y):
        row=[c for c in call('payroll_contractors_read()',A) if c['contractor_id']==K[k]][0];return [(t['paid_cents'],t['pending_cents']) for t in row['year_totals'] if t['year']==y][0]
    con=bills([bill('bill-1',0,10000),bill('bill-2',1,20000),bill('bill-3',1,5000),bill('bill-4',0,7000,'CARD_OR_PAYMENT_APP'),bill('bill-5',0,8000,'CARD_OR_PAYMENT_APP')]);backdate(con,f'{Y-1}-12-20')
    assert taxes(Y-1)['IRS_945']==8400;cheque(con,K[0],'6001');cheque(con,K[1],'6002');ok(con,H1,26600);outside(con,'bill-4',OLD);f=file('CHECKS',con,H1,[item(con,K[0],7600,kind='CONTRACTOR'),item(con,K[1],15200,kind='CONTRACTOR'),item(con,K[1],3800,kind='CONTRACTOR')])
    void(f);f=file('CHECKS',con,H1,[item(con,K[0],7600,kind='CONTRACTOR')]);sent(f,f'{Y-1}-12-30')
    back_bills(con,['bill-1'],error='Synthetic Contractor 1 was already paid');back_bills(con,['bill-4'],error='Synthetic Contractor 1 was already paid');back_bills(con,['bill-9'],error='not in that payroll');back_bills(con,['bill-2'],request={'records':[],'recalculatedStubIds':[new()],'reversesUnpaid':{'paymentIds':['bill-2']}},error='no paystubs to correct')
    # A payment that came back did go out: it is sent again, not taken back.
    i=paid(con)['files'][0]['items'][0]['id'];call(f"payroll_payment_return('{i}','Synthetic: lost')",A);back_bills(con,['bill-1'],error='sent and came back. Send it again instead')
    x=back_bills(con,['bill-2','bill-5']);assert year(1,Y-1)==(0,25000);approve_run(x);assert service(f"payroll_calc_inputs('{A}','{x}','aal2')")['canceled_payments']==[{'paymentId':'bill-2','contractorId':K[1],'payday':OLD,'backupWithholdingCents':4800},{'paymentId':'bill-5','contractorId':K[0],'payday':OLD,'backupWithholdingCents':0}]
    write_stubs(x,[],[],error='Liabilities do not equal');write_stubs(x,[],minus(x,4700),error='Liabilities do not equal');write_stubs(x,[],minus(x,4800))
    assert taxes(Y-1)['IRS_945']==3600 and year(1,Y-1)==(0,5000) and set(nec(Y-1))=={(con,'bill-1'),(con,'bill-3'),(con,'bill-4')} and set(owed(con))=={'bill-1','bill-3'} and len(inputs(con)['contractorPayments'])==5 and inputs(con)['taken_back']['paymentIds']==['bill-2','bill-5']
    outside(con,'bill-5',OLD,error='was taken back');back_bills(con,['bill-2'],error='already taken back');assert [n['void'] for n in paid(con)['check_numbers']]==[False,False]
    x=back_bills(con,['bill-3']);approve_run(x);write_stubs(x,[],minus(x,1200));assert [n['void'] for n in paid(con)['check_numbers']]==[False,True] and taxes(Y-1)['IRS_945']==2400
    late=bills([bill('bill-2',1,20000,day=NEW)],NEW);cheque(late,K[1],'6002',error='already used');cheque(late,K[1],'6003');assert taxes(Y)['IRS_945']==4800 and year(1,Y)==(0,20000) and (late,'bill-2') in nec(Y)
    done('contractor payments that did not go out are taken back one by one, with the tax held back from them')
    # Two equal payments: only as many as were not sent. A race with a payment recorded by hand.
    twin=bills([bill('bill-1',0,10000),bill('bill-2',0,10000)]);backdate(twin,f'{Y-1}-12-20');ok(twin,H1,15200);sent(file('CHECKS',twin,H1,[item(twin,K[0],7600,kind='CONTRACTOR')]),OLD);back_bills(twin,['bill-1','bill-2'],error='already paid');x=back_bills(twin,['bill-1']);other=back_bills(twin,['bill-2']);approve_run(x);approve_run(other,error='already paid');write_stubs(x,[],minus(x,2400));assert owed(twin)=={} and year(0,Y-1)[0]==10000+0
    # Both equal checks are on an open list: one is void, the other is paid.
    twin=bills([bill('bill-1',0,10000),bill('bill-2',0,10000)]);backdate(twin,f'{Y-1}-12-20');cheque(twin,K[0],'6101');ok(twin,H1,15200);f=file('CHECKS',twin,H1,[item(twin,K[0],7600,kind='CONTRACTOR'),item(twin,K[0],7600,kind='CONTRACTOR')]);was=year(0,Y-1)
    x=back_bills(twin,['bill-1']);approve_run(x);write_stubs(x,[],minus(x,2400));assert sorted([(i['void'],i['check_number']) for i in paid(twin)['files'][0]['items']],key=str)==[(False,'6101'),(True,None)] and year(0,Y-1)==(was[0],was[1]-10000) and owed(twin)=={'bill-2':('NOT_SENT',7600)}
    sent(f,OLD);assert owed(twin)=={} and year(0,Y-1)==(was[0]+10000,was[1]-20000) and nec(Y-1)[(twin,'bill-2')]==OLD and (twin,'bill-1') not in nec(Y-1)
    # A reversal after a new approval is told apart from one before it.
    q=bills([bill('bill-1',0,3000),bill('bill-2',1,4000),bill('bill-3',1,5000)]);assert inputs(q)['taken_back']=={'staffIds':[],'paymentIds':[],'afterApproval':{'staffIds':[],'paymentIds':[]}};ok(q,H1,9120);x=back_bills(q,['bill-1']);approve_run(x);write_stubs(x,[],minus(x,720));assert not paid(q)['approval_needed']
    ok(q,H2,6840);x=back_bills(q,['bill-2']);approve_run(x);assert inputs(q)['taken_back']=={'staffIds':[],'paymentIds':['bill-1','bill-2'],'afterApproval':{'staffIds':[],'paymentIds':['bill-2']}} and not paid(q)['approval_needed'] and len(inputs(q)['contractorPayments'])==3
    for k in range(4):
        q=bills([bill('bill-1',0,1000,'CARD_OR_PAYMENT_APP'),bill('bill-2',1,1000,'CARD_OR_PAYMENT_APP')]);outside(q,'bill-1',OLD);x=back_bills(q,['bill-2']);h=run(f"select content_hash from workforce.payroll_runs where id='{x}';")
        def go(step):
            try: outside(q,'bill-2',OLD) if step=='mark' else call(f"payroll_approve('{x}','{h}')",D);return step
            except AssertionError as refused: return str(refused)
        with ThreadPoolExecutor(2) as pool: got=list(pool.map(go,('mark','back') if k%2 else ('back','mark')))
        assert len([g for g in got if g in('mark','back')])==1,got
    done('two equal payments and a payment recorded at the same moment are told apart')

    for fn in ('staff_taken_back(uuid,uuid)','payments_canceled(uuid,uuid)','pay_taken_back(workforce.paystubs)','payments_taken_back(workforce.payroll_runs)','unpaid_problem(uuid,uuid,jsonb)','payee_taken_back(uuid,uuid)','payday_year_problem(uuid,date)','item_void(uuid)','taken_back(uuid)','payment_basis(uuid,jsonb)','approval_needed(uuid)','void_checks()'):
        for role in ('anon','authenticated','service_role'): assert run(f"select has_function_privilege('{role}','workforce.{fn}','execute');")=='f',(fn,role)
    # A reversal that was approved and undone before it was written: the pay is owed again, but the void check stays void and its number is not used again.
    q,t=payroll(f'{Y-1}-12-31',[D],gross=52000);net=t[D]['netCents'];ok(q,H1,net);cheque(q,D,'5110');f=file('CHECKS',q,H1,[item(q,D,net)]);x=back(q,[D],lambda i:[opposite(t[D],i)],payday=f'{Y-1}-12-31');approve_run(x);assert owed(q)=={}
    call(f"payroll_reverse('{new()}','{x}','Synthetic: approved by mistake')",A);seen=paid(q);assert owed(q)=={D:('NOT_IN_A_FILE',net)} and [n['void'] for n in seen['check_numbers']]==[True] and seen['files'][0]['status']=='VOIDED' and not seen['approval_needed']
    cheque(q,D,'5110',error='already used');cheque(q,D,'5111');f=file('CHECKS',q,H1,[item(q,D,net)]);assert [(i['void'],i['check_number']) for z in paid(q)['files'] if z['id']==f for i in z['items']]==[(False,'5111')]
    # The payments themselves changed after the approval: asked for again, but only once something must go into a new file. Q has not started. S has.
    END=f'{Y-1}-12-31'
    def two(gross):
        q,t=payroll(END,[B,D],gross=gross);net=t[D]['netCents'];ok(q,H1,2*net);backdate(q,f'{Y-1}-12-28');return q,t,net
    Q,_,n1=two(60000);S,t,n2=two(61000);cheque(Q,B,'5105');cheque(Q,D,'5106');cheque(S,B,'5107');f=file('CHECKS',Q,H1,[item(Q,B,n1),item(Q,D,n1)]);sent(file('CHECKS',S,H1,[item(S,B,n2)]),END);assert waiting(Q)==[]==waiting(S) and not paid(S)['approval_needed']
    own=bank(D,'0002','b',actor=D);confirm(own,A);age_account(own);assert not paid(Q)['approval_needed'] and waiting(Q)==[];void(f);assert paid(Q)['approval_needed'] and waiting(Q)==['PAYMENTS']
    assert paid(S)['payment_started'] and paid(S)['approval_needed'] and inputs(S)['approvalNeeded'] and waiting(S)==['PAYMENTS'] and waiting(S,A)==['PAYMENTS'] and waiting(S,B)==[] and waiting(S,C)==[];call(f"payroll_payments_approve('{new()}','{S}','{H2}',{2*n2})",B,error='anager')
    call(f"payroll_payment_review('{new()}','{S}','{D}','NEW_PAYEE','Synthetic: called them')",A);cmd('access',{'time_manager':False,'pay_manager':True},C);assert waiting(S,C)==['PAYMENTS'];ok(S,H2,2*n2,C);cmd('access',{'time_manager':False,'pay_manager':False},C);assert not paid(S)['approval_needed'] and waiting(S)==[]
    file('BANK_FILE',S,H1,[item(S,D,n2,(own,'b'))],error='not the payments that were approved');f=file('BANK_FILE',S,H2,[item(S,D,n2,(own,'b'))]);back(S,[D],lambda i:[opposite(t[D],i)],payday=END,error='cancel that file first');void(f)
    done('the new helpers are private')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally: stop()
