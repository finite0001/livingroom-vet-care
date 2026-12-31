#!/usr/bin/env python3
"""Each finding of the final payroll review, reproduced as an attempt that must now fail or a figure that must now be right. Disposable database, synthetic data, no hosted access."""
import copy
import datetime
import json
import uuid
import zoneinfo
from concurrent.futures import ThreadPoolExecutor
from harness import sign_tax_year,A,B,C,cmd,run,start,stop
from inhouse_fixture import CIPHER,D,E,EMPLOYER,NONCE,TAXES,age_account,allow_export,approve_run,bank,call,confirm,deductions,employer_setup,frozen,liabilities,lit,pay,people,people_setup,rpc,safety_setup,service,special,stub,txt,w4_setup,write_stubs,backdate
checks=[]
def done(label): checks.append(label)
def later(days): return (datetime.datetime.now(zoneinfo.ZoneInfo('America/Denver')).date()+datetime.timedelta(days=days)).isoformat()
def as_owner(sql): run('set session_replication_role=replica;'+sql)
def paid(run_id,actor=A): return call(f"payroll_payments_read('{run_id}')",actor)
def ok(run_id,digest,total,actor=A,error=None): return call(f"payroll_payments_approve('{uuid.uuid4()}','{run_id}','{digest}',{total})",actor,error=error)
def item(run_id,payee,cents,account=None,kind='STAFF',method=None):
    return {'runId':run_id,'idempotencyKey':uuid.uuid4().hex,'purpose':{'STAFF':'NET_PAY','CONTRACTOR':'CONTRACTOR','AGENCY':'TAX'}[kind],'payeeKind':kind,'payeeId':payee,'method':method or('ACH'if account else'CHECK'),'accountId':account and account[0],'accountFingerprint':account and account[1]*64,'amountCents':cents,'effectiveDate':'2026-04-24'}
def file(kind,run_id,digest,items,reason=None,actor=A,id=None,sure=False,error=None):
    identity=id or str(uuid.uuid4());service(f"payroll_file_record('{identity}','{actor}','{kind}','{run_id}',null,'{digest}','synthetic-{identity[:4]}.txt','{'ab'*32}',{txt(reason)},{lit(items)},'aal2',null,{'true' if sure else 'false'})",error);return identity
def sent(file_id,error=None,on=None): return call(f"payroll_file_sent('{file_id}',{txt(on)})",A,error=error)
def inputs(run_id,actor=A,error=None): return service(f"payroll_payment_inputs('{actor}','{run_id}','aal2')",error)
def off(payday,staff=B,hours=1,**more): return {'payday':payday,'period':{'starts_on':'2026-04-05','ends_on':'2026-04-18'},'request':{'people':[{'staffId':staff,'earnings':[{'kind':'REGULAR','hours':hours,'cents':hours*2500}]}],**more.pop('request',{})},**more}
def written(kind,data,payday,cents,staff=B,reimbursement=0,**k):
    """Freeze, approve and calculate a one-person run."""
    data['request']['people'][0]['earnings']=[{'kind':'REGULAR','hours':cents/2500,'cents':cents}];r=special(kind,data,**k);approve_run(r);s=stub(r,staff,payday,'2026-04-05','2026-04-18',cents,{'SS_EE':0},reimbursement);write_stubs(r,[s],[]);return r,s
def undo(s,run_id,gross):
    n=copy.deepcopy(s);n.update(stubId=str(uuid.uuid4()),runId=run_id,grossCents=-s['grossCents'],netCents=-s['netCents'],reimbursementCents=-s['reimbursementCents'],warnings=[])
    n['earnings']=[{**e,'hours':-e['hours'],'cents':-e['cents']} for e in s['earnings']]
    for side in ('employeeTaxes','employerTaxes'): n[side]=[{**t,'cents':-t['cents'],'taxableWagesCents':-t['taxableWagesCents']} for t in s[side]]
    return [{'role':'REVERSAL','stub':n,'originalStubId':s['stubId']},{'role':'REPLACEMENT','stub':stub(run_id,s['staffId'],s['payday'],s['periodStart'],s['periodEnd'],gross,{'SS_EE':0}),'originalStubId':s['stubId']}]
DIG,DIG2='1'*64,'2'*64
try:
    start();people_setup();employer_setup();w4_setup(B,D)

    # 1. One manager alone cannot shorten the wait, confirm what they typed, or clear a review about it.
    hold=lambda:call('payroll_safety_read()',A)['bank_hold_days'];safety_setup(3,30);assert hold()==3
    v=safety_setup(1,1,decide=False);seen=call('payroll_safety_read()',A);assert hold()==3 and seen['sensitive_retention_days']==30 and seen['pending']['bank_hold_days']==1 and seen['pending']['can_decide'] is False
    call(f"payroll_safety_decide({v},'APPROVED')",A,error='Someone other than the person who made this change');call(f"payroll_safety_decide({v},'APPROVED')",D,aal='aal1',error='Two-step sign-in required')
    assert ('SAFETY','SAFETY') in {(w['kind'],w['id']) for w in call('payroll_waiting_for_me()',D)}
    mine=bank(B,'0001','a');before=run(f"select hold_until from workforce.bank_accounts where id='{mine}';");call(f"payroll_safety_decide({v},'APPROVED')",D);assert hold()==1 and run(f"select hold_until from workforce.bank_accounts where id='{mine}';")==before
    confirm(mine,D);age_account(mine)
    taken=bank(B,'0009','b',actor=A);confirm(taken,A,error='Someone other than the person who entered this account');confirm(taken,B,'REJECTED',aal='aal1',error='Two-step sign-in required')
    cut=str(uuid.uuid4());call(f"payroll_pay_split_save('{cut}','{B}',{lit([{'account_id':taken,'rule':{'kind':'REMAINDER'}}])})",A);call(f"payroll_pay_split_decide('{cut}','CONFIRMED')",A,error='Someone other than the person who entered this split');call(f"payroll_pay_split_decide('{cut}','REJECTED')",B)
    confirm(taken,D);age_account(taken)
    P1,R1,H1=frozen('2026-04-05','2026-04-18','2026-04-24',{B:['2026-04-06','2026-04-07'],D:['2026-04-08']});assert len(H1)==64;approve_run(R1)
    s1=[stub(R1,B,'2026-04-24','2026-04-05','2026-04-18',40000,TAXES),stub(R1,D,'2026-04-24','2026-04-05','2026-04-18',24000,TAXES)];write_stubs(R1,s1,liabilities(R1,'2026-04-24',s1))
    for code in ('ACCOUNT_CHANGED','NEW_PAYEE'): call(f"payroll_payment_review('{uuid.uuid4()}','{R1}','{B}','{code}','Synthetic')",A,error='You entered where this payment goes')
    for who in (A,D): ok(R1,DIG,35580,who,error='Two people other than the one who entered it')
    note=next(n['id'] for n in call('payroll_notices_read()',B) if n['subject_id']==taken and n['kind']=='BANK_ACCOUNT_CHANGED')
    call(f"payroll_notice_seen('{note}')",A,error='Record not found');call(f"payroll_notice_seen('{note}')",B,aal='aal1',error='Two-step sign-in required');call(f"payroll_notice_seen('{note}')",B);ok(R1,DIG,35580)
    done('1 the writer of an account neither confirms nor reviews it, two other people look before the first payment, and safety settings need a second person')

    # 2. A password alone opens nothing but a person's own pay.
    sign_in='Two-step sign-in required'
    agency={'agency':'IRS_941',**{k:{'value':x,'source':'Synthetic letter','confirmedOn':'2026-01-15'} for k,x in (('routingNumber','000000000'),('accountNumber','00001234'),('accountType','CHECKING'),('receivingName','SYNTHETIC AGENCY'),('companyEntryDescription','TAXPAY'),('taxTypeCode','00000'),('txpLayout',{'fields':[],'subcategories':[],'maxSubcategories':3}),('identificationKey','EIN'))}}
    call(f"payroll_agency_setup_save('IRS_941',{lit({'method':'ACH','ach':agency})},0)",A);call("payroll_payment_setup_decide('IRS_941',1,'APPROVED')",D)
    reads=['payroll_employer_read()','payroll_safety_read()','payroll_tax_profiles_read()',f"payroll_tax_profile_read('{B}')",f"payroll_sensitive_read('{B}')",'payroll_sensitive_read()','payroll_bank_accounts_read()',f"payroll_pay_split_read('{B}')",f"payroll_approval_read('{P1}')",'payroll_rate_requests_read()',
        'payroll_stubs_read(2026)',f"payroll_ytd(2026,'{B}')",'payroll_liabilities_read(2026)','payroll_ledger_read(2026)','payroll_audit_read()','payroll_audit_verify()','payroll_auditor_read()','payroll_special_read(2026)',f"payroll_payments_read('{R1}')",'payroll_contractors_read()','payroll_staff_info_read()','payroll_deductions_read()',
        'payroll_denver_other_employer_read()','payroll_setup_registrations_read()','payroll_second_people_read()','payroll_payment_setup_read()','payroll_export_requests_read()','payroll_waiting_for_me()','payroll_employer_filing_read()','payroll_accounting_mapping_read()','payroll_accounting_postings_read(null,null,2026)','payroll_law_read(2026)']
    for fn in reads:
        for aal in ('aal1',None): call(fn,A,aal=aal,error=sign_in)
        call(fn,A)
    own=['payroll_stubs_read(2026)','payroll_ytd(2026)','payroll_tax_profile_read()','payroll_sensitive_read()','payroll_bank_accounts_read()','payroll_pay_split_read()','payroll_notices_read()','payroll_staff_info_read()','payroll_deductions_read()','payroll_denver_other_employer_read()','payroll_rate_requests_read()','payroll_waiting_for_me()']
    for fn in own: call(fn,B,aal='aal1')
    # Every read there is appears in one of the lists above, so a new one cannot be forgotten.
    known={f.split('(')[0] for f in reads+own};every=set(run("select string_agg(p.proname,',')from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'and p.proname like'payroll%read'and has_function_privilege('authenticated',p.oid,'execute');").split(','))
    assert every-known=={'payroll_codes_read','payroll_read'} or every-known<={'payroll_codes_read','payroll_read'},every-known
    shown=call('payroll_payment_setup_read()',A);assert '00001234' not in json.dumps(shown) and shown['agencies'][0]['ach']['accountNumber']['value']=='••••1234' and inputs(R1)['agencies']['IRS_941']['accountNumber']['value']=='00001234'
    # Saving what the screen shows back keeps the number on file.
    call(f"payroll_agency_setup_save('IRS_941',{lit({'method':'ACH','ach':shown['agencies'][0]['ach']})},1)",A);call("payroll_payment_setup_decide('IRS_941',2,'APPROVED')",D);assert inputs(R1)['agencies']['IRS_941']['accountNumber']['value']=='00001234'
    done('2 every payroll read for managers and administrators needs a second step; agency bank details are read as last four')

    # 3d. A paystub in the records of a run is held to the year of its own payday. The rest of item 3 is in verify_inhouse_law.
    content={'payday':'2026-01-08','request':{'records':[{'role':'REVERSAL','stub':{'staffId':D,'payday':'2024-12-31'}}]}}
    run(f"insert into workforce.payroll_runs(id,kind,version,content,content_hash,reason,created_by)values('{uuid.uuid4()}','FIX_MISTAKE',1,{lit(content)},'{'0'*64}','','{A}');",error='2024 tax tables have not been reviewed')
    done('3 a run is gated on the year of every paystub in it')

    # 4. Rows cut off the end of the audit log are found, by the head and by the newest anchor.
    day=lambda:service(f"payroll_audit_day('{later(-1)}')");verify=lambda:call('payroll_audit_verify()',A);whole=verify();assert whole['ok'] and whole['count']==whole['rows'] and whole['last_hash']==whole['head_hash'] and whole['anchor'] is None and day()['count']==0 and day()['last_hash']=='0'*64
    anchor=lambda count,digest,to='accountant@example.test',error=None:service(f"payroll_audit_anchor_record('{later(-1)}',{count},'{digest}','{to}')",error)
    anchor(whole['count'],'f'*64,error='does not match the audit log');anchor(whole['count']+99,whole['last_hash'],error='does not match the audit log');assert anchor(whole['count'],whole['last_hash'])['recorded'] and not anchor(whole['count'],whole['last_hash'])['recorded']
    for role in ('anon','authenticated'): call(f"payroll_audit_anchor_record('{later(-1)}',0,'{'0'*64}','x')",A,role,'permission denied')
    n=int(run('select count(*)from workforce.audit;'));tail=json.loads(run(f"select jsonb_agg(to_jsonb(a))from workforce.audit a where chain_seq>{n-3};"));as_owner(f"delete from workforce.audit where chain_seq>{n-3};");seen=verify();assert not seen['ok'] and seen['problem']=='ROWS_MISSING' and seen['first_bad_seq']==n-2 and seen['count']==n-3
    # Even with the head rewritten to match, the anchor shows it. A new entry does not hide it either.
    head=run('select row_count,last_hash from workforce.audit_head;').split('|');as_owner(f"update workforce.audit_head set row_count={n-3},last_hash='{seen['last_hash']}';");seen=verify();assert not seen['ok'] and seen['problem']=='ANCHOR_MISMATCH' and seen['anchor']['count']==whole['count']
    as_owner(f"update workforce.audit_head set row_count={head[0]},last_hash='{head[1]}';insert into workforce.audit overriding system value select * from jsonb_populate_recordset(null::workforce.audit,{lit(tail)});");assert verify()['ok']
    run('update workforce.audit_head set row_count=1;',error='The audit log cannot be changed');run('delete from workforce.audit_head;',error='The audit log cannot be changed');run('delete from workforce.audit_anchors;',error='The audit log cannot be changed')
    done('4 a cut tail of the audit log is found, and anchors that were sent are kept and compared')

    # 5. Errors echo nothing, fingerprints stay on the server, and the service reads check the second step.
    secret={**EMPLOYER,'ein':'987654321','co_ui_account':'bad account!'}
    try: call(f"payroll_employer_save({lit(secret)},{call('payroll_employer_read()',A)['version']})",A);raise SystemExit('a bad account was saved')
    except AssertionError as refused: assert 'Check the employer tax entries' in str(refused) and '987654321' not in str(refused) and 'bad account!' not in str(refused) and 'Failing row' not in str(refused),refused
    for fn in ('payroll_calc_inputs','payroll_payment_inputs'):
        for tail_ in ('',",'aal1'"): service(f"{fn}('{A}','{R1}'{tail_})",sign_in)
    wrote=service(f"payroll_bank_account_write('{uuid.uuid4()}','{D}','{D}','CHECKING','CONSUMER','{'c'*64}','synthetic-key-1','{CIPHER}','{NONCE}','0003','{CIPHER}','BBBBBBBBBBBBBBBB','0006','aal2')");got=run(f"select string_agg(v.field||'='||v.id,','order by v.field)from workforce.sensitive_values v join workforce.bank_accounts b on v.id in(b.routing_value_id,b.account_value_id)where b.id='{wrote['account_id']}';");assert got==f"BANK_ACCOUNT={wrote['account_value_id']},BANK_ROUTING={wrote['routing_value_id']}"
    fetched=service(f"payroll_sensitive_fetch('{A}','BANK_FILE',array['BANK_ACCOUNT'],array['{B}']::uuid[],null,'aal2')");assert fetched[0]['id']==run(f"select account_value_id from workforce.bank_accounts where id='{taken}';")
    everything=json.dumps([call(fn,A) for fn in reads]+[call(fn,B) for fn in own]);assert all(x*64 not in everything for x in 'abc') and 'fingerprint' not in everything
    done('5 errors echo no row, fingerprints reach the server only, service reads check the second step, and a stored value has its own id')

    # 6. The reviewer's case: a check is calculated at a year-to-date, then pay with an earlier payday turns up.
    late,s_late=written('OFF_CYCLE',off('2026-10-08'),'2026-10-08',1040000)
    special('OFF_CYCLE',off('2026-10-06'),error="Synthetic Employee's pay for October 8, 2026 was already worked out. Date this pay on or after October 8, 2026, or use Fix a payroll mistake")
    # Frozen before the later one was worked out: approving is refused. Approved before: calculating is refused.
    two=special('OFF_CYCLE',off('2026-11-03'));three=special('OFF_CYCLE',off('2026-11-04'));approve_run(three);last,_=written('OFF_CYCLE',off('2026-11-05'),'2026-11-05',2500)
    approve_run(two,error='was already worked out');write_stubs(three,[stub(three,B,'2026-11-04','2026-04-05','2026-04-18',2500,{'SS_EE':0})],[],error='was already worked out');assert 'already worked out' in service(f"payroll_calc_inputs('{A}','{three}','aal2')")['order_problem']
    # Someone who was not in the later run is not held up by it.
    written('OFF_CYCLE',off('2026-11-04',D),'2026-11-04',2500,D)
    # Same payday: only with the year-to-date that already counts the other one.
    same=special('OFF_CYCLE',off('2026-11-05'));approve_run(same);rows=[stub(same,B,'2026-11-05','2026-04-05','2026-04-18',2500,{'SS_EE':0})];write_stubs(same,rows,[],basis_=None,error='Date this pay after November 5, 2026');write_stubs(same,rows,[],basis_='0'*64,error='was paid again after these paystubs were worked out');write_stubs(same,rows,[])
    call(f"payroll_reverse('{uuid.uuid4()}','{late}','Synthetic')",A,error='was worked out counting this payroll')
    # A correction names every later paycheck it worked out again, changed or not.
    FX=str(uuid.uuid4());fix={**off('2026-11-06'),'corrects_run_id':late,'request':{'records':undo(s_late,FX,1050000)}};special('FIX_MISTAKE',fix,id=FX,later=False,error='which this correction does not count');special('FIX_MISTAKE',fix,id=FX)
    written('OFF_CYCLE',off('2026-11-09'),'2026-11-09',2500);approve_run(FX,error='already paid on November 9, 2026')
    done('6 pay is never worked out behind a later paycheck, at freezing, approval, calculation, reversal or correction')

    # Two kinds may be dated before pay that was worked out: final pay and pay already made outside. They must count exactly what is there.
    out_day=lambda payday:{'payday':payday,'period':{'starts_on':'2026-04-05','ends_on':'2026-04-18'}};later_of=lambda r:service(f"payroll_calc_inputs('{A}','{r}','aal2')")['later_stubs']
    fin=special('FINAL_PAY',{**out_day('2026-10-20'),'request':{'staffId':D}});approve_run(fin);mine_fin=stub(fin,D,'2026-10-20','2026-04-05','2026-04-18',5000,{'SS_EE':0})
    look=service(f"payroll_calc_inputs('{A}','{fin}','aal2')");assert look['order_problem'] is None;seen=look['later_stubs'];assert len(seen)==1 and (seen[0]['payday'],seen[0]['staffId'],seen[0]['inYearToDate'],seen[0]['grossCents'])==('2026-11-04',D,False,2500) and {'employeeTaxes','employerTaxes','earnings','stubId','runId','role','corrected'}<=set(seen[0])
    ids=[x['stubId'] for x in seen];write_stubs(fin,[mine_fin],[],error="Synthetic Second's pay for November 4, 2026 was already worked out, and these paystubs do not count it");write_stubs(fin,[mine_fin],[],later=ids+[str(uuid.uuid4())],error='have changed since it was worked out');write_stubs(fin,[mine_fin],[],later={'a':1},error='not in the agreed form')
    # The race: another payroll is worked out for the same person after the list was read.
    between,_=written('OFF_CYCLE',off('2026-11-10',D),'2026-11-10',2500,D);write_stubs(fin,[mine_fin],[],later=ids,error='for November 10, 2026 was already worked out');ids=[x['stubId'] for x in later_of(fin)];assert len(ids)==2;write_stubs(fin,[mine_fin],[],later=ids)
    # What it counted cannot be reversed on its own. The final pay itself, which nothing counted, can.
    call(f"payroll_reverse('{uuid.uuid4()}','{between}','Synthetic')",A,error='was worked out counting this payroll');call(f"payroll_reverse('{uuid.uuid4()}','{fin}','Synthetic')",A);call(f"payroll_reverse('{uuid.uuid4()}','{between}','Synthetic')",A)
    # A paycheck that was counted and then reversed is noticed too.
    gone_,_=written('OFF_CYCLE',off('2026-11-10',D),'2026-11-10',2500,D);hand=str(uuid.uuid4());check=stub(hand,D,'2026-10-19','2026-04-05','2026-04-18',5000,{'SS_EE':0});listed=json.loads(run(f"select jsonb_agg(id)from workforce.paystubs s where staff_id='{D}'and payday>='2026-10-19'and not workforce.superseded(run_id);"));assert len(listed)==2
    made_out=lambda id,s,ids_:special('EXTERNAL_PAY',{**out_day('2026-10-19'),'request':{'taxesAlreadyDeposited':True,'records':[{'stub':s}],**({} if ids_ is None else {'recalculatedStubIds':ids_})}},id=id)
    made_out(hand,check,listed);approve_run(hand);call(f"payroll_reverse('{uuid.uuid4()}','{gone_}','Synthetic')",A);write_stubs(hand,[check],[],error='have changed since it was worked out')
    call(f"payroll_reverse('{uuid.uuid4()}','{hand}','Synthetic')",A);hand=str(uuid.uuid4());check={**check,'stubId':str(uuid.uuid4()),'runId':hand};made_out(hand,check,None);approve_run(hand);write_stubs(hand,[check],[],error='do not count it')
    call(f"payroll_reverse('{uuid.uuid4()}','{hand}','Synthetic')",A);hand=str(uuid.uuid4());check={**check,'stubId':str(uuid.uuid4()),'runId':hand};made_out(hand,check,[x for x in listed if x in {s['stubId'] for s in later_of(fin)}]);approve_run(hand);write_stubs(hand,[check],[],later=[],error='Invalid request');write_stubs(hand,[check],[])
    # Every other kind is still refused, list or no list.
    for kind,ask_ in (('OFF_CYCLE',off('2026-10-21',D,request={'recalculatedStubIds':listed})),('EXTRA_PAY',{**out_day('2026-10-21'),'request':{'people':[{'staffId':D}],'recalculatedStubIds':listed}}),('FIRST_PAY',{**out_day('2026-10-21'),'request':{'staffId':D,'recalculatedStubIds':listed}})): special(kind,ask_,error='Date this pay on or after November 4, 2026')
    # A correction lists the later paychecks it looked at and left as they were, no more and no fewer.
    base=[x['id'] for x in call('payroll_stubs_read(2026)',A) if x['staff_id']==B and x['payday']>='2026-10-08' and not x['superseded'] and x['id']!=s_late['stubId']];assert len(base)>=3
    FY=str(uuid.uuid4());again={**off('2026-11-20'),'corrects_run_id':late};again['request']={'records':undo(s_late,FY,1050000),'recalculatedStubIds':base}
    for wrong,text in ((base[1:],'which this correction does not count'),(base+[str(uuid.uuid4())],'have changed since it was worked out')): special('FIX_MISTAKE',{**again,'request':{**again['request'],'recalculatedStubIds':wrong}},id=FY,error=text)
    special('FIX_MISTAKE',again,id=FY)
    # A later paycheck that was corrected since: the list names what stands now, not the corrected paystub and not the lines that undo it.
    wrong_,s_wrong=written('OFF_CYCLE',off('2026-11-12',D),'2026-11-12',2500,D);FZ=str(uuid.uuid4());recs=undo(s_wrong,FZ,5000)
    special('FIX_MISTAKE',{**off('2026-11-13',D),'corrects_run_id':wrong_,'request':{'records':recs}},id=FZ);fin=special('FINAL_PAY',{**out_day('2026-10-20'),'request':{'staffId':D}});approve_run(fin);before=later_of(fin)
    approve_run(FZ);write_stubs(FZ,[r['stub'] for r in recs],[]);after=later_of(fin);stands={x['stubId'] for x in after if x['standing']};assert s_wrong['stubId'] in {x['stubId'] for x in before if x['standing']} and stands=={x['stubId'] for x in before}-{s_wrong['stubId']}|{recs[1]['stub']['stubId']},(before,after)
    assert {x['stubId'] for x in after}-stands=={s_wrong['stubId'],recs[0]['stub']['stubId']}
    mine_fin=stub(fin,D,'2026-10-20','2026-04-05','2026-04-18',5000,{'SS_EE':0});write_stubs(fin,[mine_fin],[],later=[x['stubId'] for x in before],error='was already worked out');write_stubs(fin,[mine_fin],[],later=[x['stubId'] for x in after],error='have changed since it was worked out');write_stubs(fin,[mine_fin],[],later=sorted(stands))
    done('final pay and outside pay may be dated before later pay when they count exactly the later paychecks, checked again as they are written')

    # 7. Finished paystubs come only from the server.
    for kind in ('FIX_MISTAKE','EXTERNAL_PAY'): call(f"payroll_special_freeze('{uuid.uuid4()}','{kind}',{lit({**fix,'request':{'records':[]}})})",A,error='saved by the payroll server')
    for role in ('anon','authenticated'): call(f"payroll_plan_freeze('{FX}','{A}','FIX_MISTAKE',{lit(fix)},'aal2')",A,role,'permission denied')
    service(f"payroll_plan_freeze('{FX}','{A}','FIX_MISTAKE',{lit(fix)},'aal1')",sign_in);service(f"payroll_plan_freeze('{FX}','{B}','FIX_MISTAKE',{lit(fix)},'aal2')",'Assigned manager');service(f"payroll_plan_freeze('{FX}','{A}','OFF_CYCLE',{lit(fix)},'aal2')",'Invalid request')
    done('7 a signed-in person cannot send finished paystubs')

    # 8. A contractor payment counts for a 1099 once it was sent, whatever happened to the taxes of its run.
    K='66666666-6666-4666-8666-666666666666';call(f"payroll_contractor_save('{K}',{lit({'name':'Synthetic Contractor','outside_us':False,'active':True,'entity_type':'INDIVIDUAL','tax_form':None,'tin_status':'MISSING','gave_ssn':False,'new_hire_reported':False})},0)",A)
    # Tax is held back from what the return counts. A card payment is reported by the card company, so none is held back from it.
    held=lambda method,gross:0 if method=='CARD_OR_PAYMENT_APP' else gross*24//100
    bill=lambda n,method,gross:{'paymentId':n,'contractorId':K,'displayName':'Synthetic Contractor','paidOn':'2026-05-05','grossCents':gross,'reportableCents':gross,'backupWithholdingCents':held(method,gross),'netCents':gross-held(method,gross),'reportedOrWithheldLastYear':True,'method':method}
    special('US_CONTRACTOR',{'payday':'2026-05-05','period':{'starts_on':'2026-05-01','ends_on':'2026-05-05'},'request':{'contractors':[{**bill('bill-1','CARD_OR_PAYMENT_APP',10000),'backupWithholdingCents':2400,'netCents':7600}]}},error='by card or payment app, so no tax is held back')
    con=special('US_CONTRACTOR',{'payday':'2026-05-05','period':{'starts_on':'2026-05-01','ends_on':'2026-05-05'},'request':{'contractors':[bill('bill-1','CHECK',10000),bill('bill-2','CARD_OR_PAYMENT_APP',20000)],'form1099NecThresholdCents':100000}});approve_run(con)
    write_stubs(con,[],[{'runId':con,'payday':'2026-05-05','agency':'IRS_945','returnPeriodEnd':'2026-12-31','lines':[{'code':'BACKUP_WH','cents':2400}],'cents':2400}])
    rpc('payroll_ledger_command','deposit',{'agency':'IRS_945','period_start':'2026-05-01','period_end':'2026-05-31','amount_cents':2400,'due_on':'2026-06-15','paid_on':'2026-06-01','method':'AGENCY_SITE','confirmation':'SYNTHETIC-1','run_ids':[con]})
    filing=lambda:{p['paymentId']:(p['sentOn'],p['sentHow'],p['reportableCents']) for p in service(f"payroll_filing_inputs('{A}',2026,'aal2')")['contractorPayments']};year=lambda:call('payroll_contractors_read()',A)[0]['paid_this_year_cents']
    assert paid(con)['payment_started'] and filing()=={'bill-1':(None,None,10000),'bill-2':(None,None,20000)} and year()==0 and not paid(con)['payment_complete']
    ok(con,DIG,7600);slip=file('CHECKS',con,DIG,[item(con,K,7600,kind='CONTRACTOR')]);assert filing()['bill-1'][0] is None;call(f"payroll_check_number_save('{uuid.uuid4()}','{con}','{K}','2001')",A)
    # A check number is not a check. The check stays outstanding, and the payroll unfinished, until its list is marked.
    owed=lambda:{o['payment_id']:o['problem'] for o in paid(con)['outstanding']};assert filing()['bill-1'][0] is None and owed()=={'bill-1':'NOT_SENT','bill-2':'NOT_RECORDED'}
    sent(slip,'Enter the day these checks were handed over');backdate(con,'2026-05-04');sent(slip,'before May 4, 2026, when this payroll was approved','2026-05-03');sent(slip,on='2026-05-06');assert filing()['bill-1'][1]=='CHECK' and owed()=={'bill-2':'NOT_RECORDED'} and not paid(con)['payment_complete']
    call(f"payroll_outside_payment_save('{uuid.uuid4()}','{con}','bill-2','2026-05-06')",A);assert filing()['bill-2']==('2026-05-06','OUTSIDE',20000) and paid(con)['payment_complete']
    # A record made by mistake is undone with a reason. It stays on file, and counts for nothing.
    full=year();assert full==10000 and [(x['payment_id'],x['payee_name'],x['amount_cents'],x['paid_on']) for x in paid(con)['outside_payments']]==[('bill-2','Synthetic Contractor',20000,'2026-05-06')]
    call(f"payroll_outside_payment_save('{uuid.uuid4()}','{con}','bill-2',null,p_reason:='Synthetic mistake')",A);assert year()==10000 and filing()['bill-2']==(None,None,20000) and not paid(con)['payment_complete'] and [(o['payment_id'],o['problem']) for o in paid(con)['outstanding']]==[('bill-2','NOT_RECORDED')]
    assert run("select count(*)from workforce.audit where details->>'reason'='Synthetic mistake'and details->>'undone'='true';")=='1' and paid(con)['outside_payments'][0]['undone_reason']=='Synthetic mistake'
    call(f"payroll_outside_payment_save('{uuid.uuid4()}','{con}','bill-2','2026-05-06')",A);assert year()==full and paid(con)['payment_complete']
    done('8 a contractor payment counts for the year it was sent in, not when a tax deposit was made')

    # 8b. Tax is held back by the rule the planner uses (runs/contractors.ts). The yearly amount comes with the request; this one is synthetic.
    K9='99999999-9999-4999-8999-999999999999';call(f"payroll_contractor_save('{K9}',{lit({'name':'Synthetic Second Contractor','outside_us':False,'active':True,'entity_type':'INDIVIDUAL','tax_form':None,'tin_status':'MISSING','gave_ssn':False,'new_hire_reported':False})},0)",A)
    def fee(gross,back=0,last=False,n='fee-1',**more): return {'paymentId':n,'contractorId':K9,'displayName':'Synthetic Second Contractor','paidOn':'2026-05-05','grossCents':gross,'reportableCents':gross,'backupWithholdingCents':back,'netCents':gross-back,'method':'INTERNATIONAL_TRANSFER',**({} if last is None else {'reportedOrWithheldLastYear':last}),**more}
    def hire(*fees,limit=100000,error=None): return special('US_CONTRACTOR',{'payday':'2026-05-05','period':{'starts_on':'2026-05-01','ends_on':'2026-05-05'},'request':{'contractors':list(fees),**({} if limit is None else {'form1099NecThresholdCents':limit})}},error=error)
    NEED='needs backup withholding';NOT='does not need backup withholding on this payment';ASK='Say whether Synthetic Second Contractor needed a Form 1099 for 2025'
    for limit in (None,0,'100000'): hire(fee(60000),limit=limit,error='yearly Form 1099 amount was not sent')
    # Under the amount: nothing is held back, once last year's answer is there. The last cent before it counts as under.
    hire(fee(60000,14400),error=NOT);hire(fee(60000,last=None),error=ASK);hire(fee(60000,reportedOrWithheldLastYear='no'),error=ASK);hire(fee(99999));hire(fee(100000),error=NEED);under=hire(fee(60000))
    # Reported or held back last year: from the first dollar.
    hire(fee(60000,last=True),error=NEED);hire(fee(60000,14400,last=True))
    # Two payments in one run count together, in order. Paid back expenses do not count.
    hire(fee(60000),fee(40000,n='fee-2'),error=NEED);hire(fee(60000),fee(40000,9600,n='fee-2'));hire(fee(100000,reportableCents=60000))
    look=lambda q:call(f"payroll_approval_read(null,'{q}')",A);warned=[c for c in look(under)['setup_checks'] if c['code']=='CONTRACTOR_W9_NEEDED'];assert len(warned)==1 and warned[0]['blocks'] is False and 'signed Form W-9' in warned[0]['message'] and '$1,000.00' in warned[0]['message'],warned
    # Saved before the first was paid, and stopped at approval if the year's pay has since reached the amount.
    stale=hire(fee(50000));approve_run(under);write_stubs(under,[],[]);call(f"payroll_outside_payment_save('{uuid.uuid4()}','{under}','fee-1','2026-05-06')",A);approve_run(stale,error=NEED)
    # The payment that reaches it, whole, and every one after it. Last year no longer matters, so it is not asked.
    hire(fee(39999));hire(fee(40000,last=None),error=NEED);reach=hire(fee(40000,9600,last=None));approve_run(reach);write_stubs(reach,[],[{'runId':reach,'payday':'2026-05-05','agency':'IRS_945','returnPeriodEnd':'2026-12-31','lines':[{'code':'BACKUP_WH','cents':9600}],'cents':9600}]);call(f"payroll_outside_payment_save('{uuid.uuid4()}','{reach}','fee-1','2026-05-07')",A)
    hire(fee(100,last=None),error=NEED);hire(fee(100,24,last=None))
    # What was approved stays right after later payments, and a good Form W-9 ends it.
    assert [(look(q)['changed'],look(q)['change_problem']) for q in (under,reach)]==[(False,None)]*2
    call(f"payroll_contractor_save('{K9}',{lit({'name':'Synthetic Second Contractor','outside_us':False,'active':True,'entity_type':'INDIVIDUAL','tax_form':'W-9','tax_form_on':'2026-05-08','tin_status':'OK','gave_ssn':False,'new_hire_reported':False})},1)",A)
    hire(fee(100,24),error='does not need backup withholding');good=hire(fee(100,last=None),limit=None);assert not [c for c in look(good)['setup_checks'] if c['code']=='CONTRACTOR_W9_NEEDED']
    done('8b tax is held back from a contractor without a good Form W-9 by the rule the planner uses, and the form is asked for every time')
    # 8c. Approved and waiting to be paid counts too, in the order of the payday and then of the approval.
    names=iter(range(1,99));LOW={'tax_form':None,'tin_status':'MISSING','gave_ssn':False,'outside_us':False,'active':True,'entity_type':'INDIVIDUAL','new_hire_reported':False}
    def person():
        n=next(names);k=f'{n:08d}-9999-4999-8999-999999999999';call(f"payroll_contractor_save('{k}',{lit({**LOW,'name':f'Synthetic Waiting {n}'})},0)",A);return k,f'Synthetic Waiting {n}'
    def owe(who,gross,back=0,day='2026-05-05',error=None,**more): return special('US_CONTRACTOR',{'payday':day,'period':{'starts_on':day,'ends_on':day},'request':{'contractors':[{**fee(gross,back),'contractorId':who[0],'displayName':who[1],'paidOn':day,**more}],'form1099NecThresholdCents':100000}},error=error)
    def settle(q,on='2026-05-06'): call(f"payroll_outside_payment_save('{uuid.uuid4()}','{q}','fee-1','{on}')",A)
    def finish(q,day='2026-05-05',back=0): write_stubs(q,[],[{'runId':q,'payday':day,'agency':'IRS_945','returnPeriodEnd':day[:4]+'-12-31','lines':[{'code':'BACKUP_WH','cents':back}],'cents':back}] if back else [])
    def totals(q):
        got=[service(f"{fn}('{A}','{q}','aal2')") for fn in ('payroll_calc_inputs','payroll_payment_inputs')];assert got[0]['contractor_totals']==got[1]['contractor_totals'] and len(got[0]['contractor_totals'])==1 and got[1]['form1099NecThresholdCents']==100000 and got[1]['contractorPayments'][0]['reportedOrWithheldLastYear'] is False;return got[0]['contractor_totals'][0]
    def seen_year(who,y=2026):
        row=[c for c in call('payroll_contractors_read()',A) if c['contractor_id']==who[0]][0];return [x for x in row['year_totals'] if x['year']==y][0]
    # Two waiting payrolls that pass the amount together: the second is refused, and is right with tax held back.
    w=person();one,two=owe(w,60000),owe(w,60000);assert totals(one)=={'contractorId':w[0],'year':2026,'backupWithholding':True,'paidCents':0,'pendingCents':0}
    approve_run(one);assert totals(two)['pendingCents']==60000 and totals(one)['pendingCents']==0;approve_run(two,error=NEED);owe(w,60000,error=NEED);held=owe(w,60000,14400);approve_run(held)
    assert seen_year(w)=={'year':2026,'paid_cents':0,'pending_cents':120000,'pending':[{'payday':'2026-05-05','reportableCents':60000}]*2} and (totals(one)['pendingCents'],totals(held)['pendingCents'])==(0,60000)
    # Sent, it is counted once, as paid. What comes later in the order never changes an approved payroll's own total.
    finish(one);settle(one);assert (seen_year(w)['paid_cents'],seen_year(w)['pending_cents'])==(60000,60000) and (totals(held)['paidCents'],totals(held)['pendingCents'])==(60000,0);finish(held,back=14400);settle(held)
    assert (totals(one)['paidCents'],totals(one)['pendingCents'])==(0,0) and look(one)['change_problem'] is None and (seen_year(w)['paid_cents'],seen_year(w)['pending'])==(120000,[])
    # A canceled payroll counts for nothing.
    w=person();one,two=owe(w,60000),owe(w,60000);approve_run(one);approve_run(two,error=NEED);call(f"payroll_reverse('{uuid.uuid4()}','{one}','Synthetic')",A);assert totals(two)['pendingCents']==0;approve_run(two)
    # Two approvals at the same moment: one passes.
    for _ in range(4):
        w=person();pair=[owe(w,60000),owe(w,60000)];digests={q:run(f"select content_hash from workforce.payroll_runs where id='{q}';") for q in pair}
        def attempt(q):
            try: call(f"payroll_approve('{q}','{digests[q]}')",D);return 'yes'
            except AssertionError as refused: return str(refused)
        with ThreadPoolExecutor(2) as pool: got=sorted(pool.map(attempt,pair),key=len)
        assert got[0]=='yes' and NEED in got[1] and seen_year(w)['pending_cents']==60000,got
    # A later payday does not count toward an earlier one. But an earlier one that makes it wrong waits until it is reversed.
    w=person();late=owe(w,60000,day='2026-06-05');approve_run(late);small=owe(w,30000);assert totals(small)['pendingCents']==0;approve_run(small);assert totals(late)['pendingCents']==30000
    owe(w,60000,error='already approved for June 5, 2026 needs tax held back');call(f"payroll_reverse('{uuid.uuid4()}','{late}','Synthetic')",A);approve_run(owe(w,60000))
    # The next year starts from zero, and this year's waiting payments stay in it.
    sign_tax_year(2027);w=person();approve_run(owe(w,60000));new=owe(w,60000,day='2027-01-05');assert (totals(new)['year'],totals(new)['paidCents'],totals(new)['pendingCents'])==(2027,0,0);approve_run(new);assert (seen_year(w)['pending_cents'],seen_year(w,2027)['pending_cents'])==(60000,60000)
    # Card payments stay out. The flag is the one from the approval, also after a Form W-9 came in.
    w=person();card=owe(w,90000,method='CARD_OR_PAYMENT_APP');approve_run(card);one=owe(w,60000);approve_run(one);assert seen_year(w)['pending_cents']==60000 and totals(one)['pendingCents']==0
    call(f"payroll_contractor_save('{w[0]}',{lit({**LOW,'name':w[1],'tax_form':'W-9','tax_form_on':'2026-05-08','tin_status':'OK'})},1)",A);assert totals(one)['backupWithholding'] is True and totals(owe(w,60000))['backupWithholding'] is False
    done('8c payments waiting to be paid count toward holding tax back, once each, and two approvals at the same moment cannot both pass')

    # 8d. A payment counts in the year of its payday, whenever it was sent. The day it was sent is only a record.
    today=datetime.date.fromisoformat(run("select(now()at time zone'America/Denver')::date;"));Y=today.year;OLD=f'{Y-1}-12-30';sign_tax_year(Y-1);sign_tax_year(Y)
    def slip_for(who,gross,day,since,method='CHECK'):
        q=owe(who,gross,day=day,method=method);approve_run(q);write_stubs(q,[],[])
        if method!='CHECK': backdate(q,since);return q,None
        ok(q,DIG,gross);f=file('CHECKS',q,DIG,[item(q,who[0],gross,kind='CONTRACTOR')]);backdate(q,since);return q,f
    bills=lambda y:[(p['runId'],p['payday'],p['sentOn']) for p in service(f"payroll_filing_inputs('{A}',{y},'aal2')")['contractorPayments']]
    money=lambda who,y:(seen_year(who,y)['paid_cents'],seen_year(who,y)['pending_cents'])
    w=person();q,f=slip_for(w,50000,OLD,f'{Y-1}-12-20');wrong=f'payday of this payment is in {Y-1}, so it cannot be recorded as paid in {Y}. Reverse this payment and enter it again with a payday in {Y}'
    sent(f,'Enter the day');sent(f,'cannot be in the future',(today+datetime.timedelta(days=1)).isoformat());sent(f,f'before December 20, {Y-1}, when this payroll was approved',f'{Y-1}-12-19');sent(f,wrong,f'{Y}-01-01');assert money(w,Y-1)==(0,50000)
    # Marked long after the day it was handed over: both dates are kept, and both years are right.
    assert sent(f,on=f'{Y-1}-12-31')=={'id':f,'action':'file_sent','sent_on':f'{Y-1}-12-31','payday':OLD};sent(f,on=f'{Y-1}-12-31');sent(f,'already marked as sent',f'{Y-1}-12-30')
    seen=paid(q)['files'][0];assert (seen['payday'],seen['sent_on'])==(OLD,f'{Y-1}-12-31') and (q,OLD,f'{Y-1}-12-31') in bills(Y-1) and q not in [b[0] for b in bills(Y)] and money(w,Y-1)==(50000,0) and money(w,Y)==(0,0)
    # It came back, and that payroll can no longer be reversed. The new check goes out this year and still counts in the payday's year.
    back_=seen['items'][0]['id'];call(f"payroll_payment_return('{back_}','Synthetic: lost')",A);assert money(w,Y-1)==(0,50000);call(f"payroll_payment_resend('{uuid.uuid4()}','{back_}','{today}')",A)
    ok(q,DIG,50000);f=file('CHECKS',q,DIG,[item(q,w[0],50000,kind='CONTRACTOR')]);sent(f,'Enter the day');sent(f,'when this list was made',(today-datetime.timedelta(days=2)).isoformat());sent(f,on=today.isoformat());assert money(w,Y-1)==(50000,0) and (q,OLD,today.isoformat()) in bills(Y-1) and q not in [b[0] for b in bills(Y)]
    # Paid another way: the same rule.
    w=person();q,_=slip_for(w,40000,OLD,f'{Y-1}-12-20','INTERNATIONAL_TRANSFER');pay_out=lambda on,error=None:call(f"payroll_outside_payment_save('{uuid.uuid4()}','{q}','fee-1','{on}')",A,error=error)
    pay_out(f'{Y}-01-01',wrong);pay_out(f'{Y-1}-12-31');seen=paid(q)['outside_payments'][0];assert (seen['payday'],seen['paid_on'])==(OLD,f'{Y-1}-12-31') and money(w,Y-1)==(40000,0)
    # A bank file uploaded in December for a January payday counts in January's year.
    w=person();q,f=slip_for(w,30000,f'{Y}-01-02',f'{Y-1}-12-29');as_owner(f"update workforce.payroll_files set kind='BANK_FILE' where id='{f}';");assert sent(f,on=f'{Y-1}-12-30')['payday']==f'{Y}-01-02'
    assert money(w,Y)==(30000,0) and money(w,Y-1)==(0,0) and (q,f'{Y}-01-02',f'{Y-1}-12-30') in bills(Y) and q not in [b[0] for b in bills(Y-1)];days=[b[1] for b in bills(Y)];assert days==sorted(days)
    done('8d a payment counts in the year of its payday, and a check cannot be recorded as handed over in another year')

    # 9. Files: a clean answer when a file was replaced, a stop after a download, and one word for "all paid".
    seen=paid(R1);assert not seen['payment_complete'] and {o['payee_id']:o['problem'] for o in seen['outstanding']}=={B:'NOT_IN_A_FILE',D:'NOT_IN_A_FILE'}
    unsent=lambda y=2026:{u['runId']:(u['payday'],u['staffIds']) for u in service(f"payroll_filing_inputs('{A}',{y},'aal2')")['unsentPay']};assert unsent()[R1]==('2026-04-24',sorted([B,D])) and unsent(2025)=={}
    pay_b=[item(R1,B,35580,(taken,'b'))];F1=file('BANK_FILE',R1,DIG,pay_b);call(f"payroll_file_void('{F1}','Synthetic')",A,error='This file was given to Synthetic Admin on');file('BANK_FILE',R1,DIG,pay_b,'Synthetic',error='Check that it was not sent to the bank, then confirm')
    # With a wait on file, an old download no longer needs the confirmation.
    call(f"payroll_payment_setup_save({lit({'limits':None,'originator':None,'handout_hold_minutes':60,'reason':'Synthetic'})},0)",A);call("payroll_payment_setup_decide('PAYMENT_SETUP',1,'APPROVED')",D);file('BANK_FILE',R1,DIG,pay_b,'Synthetic',error='This file was given to');as_owner("update workforce.payroll_file_handouts set handed_at=handed_at-interval'61 minutes';")
    F2=file('BANK_FILE',R1,DIG,pay_b,'Synthetic: lost');file('BANK_FILE',R1,DIG,pay_b,id=F2);seen=[f for f in paid(R1)['files'] if f['id']==F2][0];assert [h['handed_to'] for h in seen['handouts']]==['Synthetic Admin']*2 and seen['handed_out']
    try: sent(F1);raise SystemExit('a replaced file was marked as sent')
    except AssertionError as refused: assert 'This file was replaced and synthetic-'+F2[:4]+'.txt is the current one' in str(refused) and F2 in str(refused) and 'FILE_NOT_CURRENT' in str(refused),refused
    sent(F2);seen=paid(R1);assert {o['payee_id']:o['problem'] for o in seen['outstanding']}=={D:'NOT_IN_A_FILE'} and not seen['payment_complete'];slips=file('CHECKS',R1,DIG,[item(R1,D,19580)]);assert paid(R1)['outstanding'][0]['problem']=='NOT_SENT'
    call(f"payroll_check_number_save('{uuid.uuid4()}','{R1}','{D}','2002')",A);seen=paid(R1);assert not seen['payment_complete'] and [(o['payee_id'],o['problem'],o['amount_cents']) for o in seen['outstanding']]==[(D,'NOT_SENT',19580)];backdate(R1,'2026-04-22');sent(slips,on='2026-04-24');assert paid(R1)['payment_complete'] and paid(R1)['outstanding']==[] and R1 not in unsent()
    it=[i for f in paid(R1)['files'] if f['id']==slips for i in f['items']][0]['id'];call(f"payroll_payment_return('{it}','Synthetic: lost')",A);assert unsent()[R1]==('2026-04-24',[D])
    gone=special('OFF_CYCLE',off('2026-12-01',D));approve_run(gone);assert unsent()[gone]==('2026-12-01',[D]);look=lambda:call(f"payroll_approval_read(null,'{gone}')",A)['approval'];assert look()['current'] and look()['reversed_by'] is None;call(f"payroll_reverse('{uuid.uuid4()}','{gone}','Synthetic')",A);assert gone not in unsent();seen=look();assert seen['current'] is False and seen['reversed_by']=='Synthetic Admin' and seen['reversed_at']
    done('9 a stale file names the current one, a handed-out file needs a confirmation, a run is complete only when everything was sent, and a reversed approval says so')

    # 10. The way to pay that was chosen is kept, and a difference has a reason.
    asked=lambda method,staff=B:special('OFF_CYCLE',off('2026-12-02',staff,request={'paymentSpeed':{'method':method}}));method=lambda r:[(m['requested'],m['method'],m['reason']) for m in paid(r)['methods']]
    r=asked('CHECK');assert method(r)==[('CHECK','CHECK',None)] and [(s['requestedMethod'],s['method'],s['destinations']) for s in inputs(r)['staff']]==[('CHECK','CHECK',[])]
    assert method(asked('ACH'))==[('ACH','ACH',None)] and method(asked('ACH',D))==[('ACH','CHECK','Paid by check: the bank account ending 0006 is not confirmed')];confirm(wrote['account_id'],A)
    wait=run(f"select to_char(hold_until,'FMMonth FMDD, YYYY')from workforce.bank_accounts where id='{wrote['account_id']}';");r=asked('ACH',D);assert method(r)==[('ACH','CHECK','Paid by check: the bank account ending 0006 is on hold until '+wait)] and inputs(r)['staff'][0]['methodReason']==method(r)[0][2]
    special('OFF_CYCLE',off('2026-12-02',request={'paymentSpeed':{'method':'GOLD'}}),error='Choose bank payment or check')
    short=off('2026-12-03',request={'reason':'FIX_MISTAKE'});special('OFF_CYCLE',short,error='Choose the payroll this fixes');special('OFF_CYCLE',{**short,'corrects_run_id':R1},error='Choose the paychecks this fixes');special('OFF_CYCLE',{**short,'corrects_run_id':R1,'corrects_stub_ids':[s1[1]['stubId']]},error='Choose the paycheck that was short')
    made=special('OFF_CYCLE',{**short,'corrects_run_id':R1,'corrects_stub_ids':[s1[0]['stubId']]});assert [(x['corrects_run_id'],x['corrects_stub_ids']) for x in call('payroll_special_read(2026)',A) if x['id']==made]==[(R1,[s1[0]['stubId']])];approve_run(made)
    done('10 the chosen pay method is stored and followed or explained, and make-up pay is linked to the paycheck that was short')

    # 11. Money taken back never makes a paycheck's reimbursement negative.
    P2=rpc('workforce_command','period',{'starts_on':'2026-12-06','ends_on':'2026-12-19'})
    back=lambda cents:run(f"insert into workforce.reimbursements(id,staff_id,period_id,amount_cents,category,spent_on,reason,created_by,status,approved_by,decided_by,decided_at)values('{uuid.uuid4()}','{D}','{P2}',{cents},'OTHER','2026-12-07','Synthetic','{D}','APPROVED','{A}','{A}',now());")
    back(500);first=run(f"select id from workforce.reimbursements where period_id='{P2}';");run(f"insert into workforce.reimbursements(id,staff_id,period_id,amount_cents,category,spent_on,reason,reverses_id,created_by,status,approved_by,decided_by,decided_at)values('{uuid.uuid4()}','{D}','{P2}',-500,'OTHER','2026-12-07','Synthetic','{first}','{D}','APPROVED','{A}','{A}',now());")
    run(f"insert into public.time_entries(staff_id,clock_in_at,clock_out_at)values('{D}','2026-12-07T15:00Z','2026-12-07T23:00Z');");cmd('submit_time',{},P2,D);cmd('approve_time',{'staff_id':D},P2);cmd('close_period',{},P2);pay('payday',{'payday':'2026-12-24','version':0},P2);R2=pay('freeze',{'period_id':P2,'version':0,'reason':''})
    netted=lambda:[s['reimbursementCents'] for s in service(f"payroll_calc_inputs('{A}','{R2}','aal2')")['staff']];assert netted()==[0]
    # A frozen run that somehow holds only the taking back cannot be approved, and never gives a negative figure.
    as_owner(f"update workforce.payroll_runs set content=jsonb_set(content,'{{reimbursements}}',(select jsonb_agg(x)from jsonb_array_elements(content->'reimbursements')x where(x->>'amount_cents')::bigint<0))where id='{R2}';");assert netted()==[0] and 'REIMBURSEMENT_BELOW_ZERO' in {c['code'] for c in service(f"payroll_calc_inputs('{A}','{R2}','aal2')")['setup_checks']}
    done('11 reimbursements are netted within the run and a total below zero stops it')

    # 12. What was paid stays paid when the deposit schedule changes, and a used credit is shown.
    dep=rpc('payroll_ledger_command','deposit',{'agency':'IRS_941','period_start':'2026-04-01','period_end':'2026-04-30','amount_cents':10120,'due_on':'2026-05-15','paid_on':'2026-05-01','method':'AGENCY_SITE','confirmation':'SYNTHETIC-2','run_ids':[R1]})
    owes=lambda:[(l['id'],l['deposit_id']) for l in call('payroll_liabilities_read(2026)',A) if l['run_id']==R1 and l['agency']=='IRS_941'];was=owes();assert was[0][1]==dep
    call(f"payroll_employer_save({lit({**EMPLOYER,'federal_deposit_schedule':'SEMIWEEKLY','reason':'Synthetic change'})},{call('payroll_employer_read()',A)['version']})",A);assert owes()==was;row=[d for d in call('payroll_ledger_read(2026)',A)['deposits'] if d['id']==dep][0];assert row['liability_ids']==[was[0][0]] and row['owed_cents']==10120 and row['credit_used_cents']==0
    done('12 a paid tax keeps its record whatever the deposit schedule is')

    # 13. The cap on a garnishment comes from the order. 14. Exempt W-4 rows have names: in verify_inhouse_law.
    order={'kind':'GARNISHMENT','label':'Synthetic order','cents':1000,'lowers':[],'payeeRef':'SYNTHETIC'}
    for bad in (order,{**order,'maxDisposableBasisPoints':0},{**order,'maxDisposableBasisPoints':10001},{**order,'maxDisposableBasisPoints':None},{**order,'noPercentageLimit':False},{**order,'noPercentageLimit':True,'maxDisposableBasisPoints':2500}): deductions(B,[bad],error='Enter the percentage limit written on the garnishment order')
    held,_=deductions(B,[{**order,'maxDisposableBasisPoints':2500}]);call(f"payroll_deductions_decide('{held}','APPROVED')",D);assert [s['regularDeductions'][0]['maxDisposableBasisPoints'] for s in service(f"payroll_calc_inputs('{A}','{same}','aal2')")['staff']]==[2500]
    deductions(B,[{'kind':'OTHER_POSTTAX','label':'Synthetic','cents':1,'lowers':[],'maxDisposableBasisPoints':2500}],error='Check the deductions')
    none,_=deductions(B,[{**order,'noPercentageLimit':True}]);call(f"payroll_deductions_decide('{none}','APPROVED')",D);got=service(f"payroll_calc_inputs('{A}','{same}','aal2')")['staff'][0]['regularDeductions'][0];assert got['noPercentageLimit'] is True and 'maxDisposableBasisPoints' not in got
    done('13 a garnishment carries the cap from its order, never an assumed one')
    # Additions. A person's own mailing address, and nothing else on their record.
    home={'deliveryAddress':'1 Synthetic St','city':'Synthetic','state':'CO','zip':'00000'};call(f"payroll_staff_info_save('{B}',{lit({'first_name':'Syn','last_name':'Thetic','address':home,'staff_group':'CLINICAL'})},0)",A);moved={**home,'deliveryAddress':'2 Synthetic St'}
    mine_=lambda v,address=moved,**k:call(f"payroll_my_address_save({lit(address)},{v})",B,**k)
    mine_(1,aal='aal1',error=sign_in);mine_(0,error='This record changed');mine_(1,{**home,'zip':'x'},error='Check the address');mine_(1,{**home,'staff_group':'OTHER'},error='Check the address');call(f"payroll_staff_info_save('{B}',{lit({'address':moved})},1)",B,error='Assigned manager');assert mine_(1)=={'staff_id':B,'version':2}
    got=call('payroll_staff_info_read()',B)[0];assert (got['address'],got['first_name'],got['last_name'],got['staff_group'])==(moved,'Syn','Thetic','CLINICAL') and run("select actor||' '||subject||' '||details::text from workforce.audit where action='inhouse:own_address';")==f'{B} {B} '+'{"version": 2}'
    done('a person saves only their own mailing address')

    # The Form 945 lookback amount is entered by tax year. A missing year stays missing, and a save that does not mention it keeps it.
    now_=lambda:call('payroll_employer_read()',A);put945=lambda actor=A,**k:call(f"payroll_employer_save({lit({**EMPLOYER,**k})},{now_()['version']})",actor)
    assert now_()['settings']['form_945_lookback'] is None;put945(form_945_lookback={'2027':0},reason='Synthetic: none filed');assert now_()['settings']['form_945_lookback']=={'2027':0} and run("select details->>'changed' from workforce.audit where action='inhouse:employer_tax'order by id desc limit 1;").count('form_945_lookback')==1
    put945(pay_periods_per_year=24);assert now_()['settings']['form_945_lookback']=={'2027':0}
    for bad in ({'2027':-1},{'2027':1.5},{'2027':'0'},{'2027':None},{'27':0},[0],5):
        try: put945(form_945_lookback=bad);raise SystemExit('a bad lookback amount was saved')
        except AssertionError as refused: assert 'Enter the Form 945 total' in str(refused),refused
    call(f"payroll_employer_save({lit({**EMPLOYER,'form_945_lookback':{'2028':1}})},{now_()['version']})",A,aal='aal1',error=sign_in);call(f"payroll_employer_save({lit({**EMPLOYER,'form_945_lookback':{'2028':1}})},{now_()['version']})",B,error='Assigned manager')
    put945(form_945_lookback={'2027':0,'2028':123456});assert now_()['settings']['form_945_lookback']=={'2027':0,'2028':123456}
    done('the Form 945 lookback amount is entered for each tax year, never assumed')

    # Moving stored numbers to a new key, in parts. A value that changed in between is left alone.
    turn=lambda what,after=None,key='synthetic-key-2',limit=2,**k:service(f"payroll_sensitive_rotation_read('{what}','{key}',{txt(after)},{limit})",**k);put=lambda what,rows,**k:service(f"payroll_sensitive_rotation_write('{what}',{lit(rows)})",**k)['written'];NEW='TkVXLVNZTlRIRVRJQy1DSVBIRVJURVhULTAx'
    for role in ('anon','authenticated'): call("payroll_sensitive_rotation_read('KEYS','k')",A,role,'permission denied');call("payroll_sensitive_rotation_write('KEYS','[]')",A,role,'permission denied')
    total=int(run('select count(*)from workforce.sensitive_values;'));one=turn('KEYS');assert one['left']==total and len(one['rows'])==2 and set(one['rows'][0])=={'id','staff_id','field','ciphertext','nonce','key_id','last_four','account_id','fingerprint'}
    move=lambda r,**k:{'id':r['id'],'was_key_id':r['key_id'],'was_ciphertext':r['ciphertext'],'ciphertext':NEW,'nonce':NONCE,'key_id':'synthetic-key-2',**k};first,second=one['rows']
    assert put('KEYS',[move(first),move(second,was_key_id='synthetic-key-0')])==1 and put('KEYS',[move(second,was_ciphertext=NEW)])==0 and put('KEYS',[move(first)])==0 and turn('KEYS')['left']==total-1
    service(f"payroll_sensitive_rotation_write('KEYS',{lit([{k:v for k,v in move(second).items() if k!='was_ciphertext'}])})",'Invalid request');assert put('KEYS',[move(second,was_ciphertext=None)])==0
    after=None
    while (part:=turn('KEYS',after))['rows']: put('KEYS',[move(r) for r in part['rows']]);after=part['rows'][-1]['id']
    assert turn('KEYS')=={'left':0,'rows':[]} and {v['key_id'] for v in service(f"payroll_sensitive_fetch('{A}','BANK_FILE',array['BANK_ACCOUNT'],array['{B}']::uuid[],null,'aal2')")}=={'synthetic-key-2'}
    seen,after=[],None
    while (part:=turn('FINGERPRINTS',after))['rows']:
        assert [r['field'] for r in part['rows']]==['BANK_ACCOUNT','BANK_ROUTING'];r=part['rows'][0];after=r['account_id'];seen.append(after);swap={'account_id':after,'was_fingerprint':r['fingerprint'],'fingerprint':'7'*64};assert put('FINGERPRINTS',[{**swap,'was_fingerprint':'8'*64}])==0 and put('FINGERPRINTS',[swap])==1
    assert len(seen)==int(run('select count(*)from workforce.bank_accounts;')) and seen==sorted(seen);put('KEYS',[{**move(first),'extra':1}],error='Invalid request') if False else service(f"payroll_sensitive_rotation_write('KEYS',{lit([{**move(first),'extra':1}])})",'Invalid request');service(f"payroll_sensitive_rotation_write('KEYS',{lit([move(first,ciphertext='123456789')])})",'Send encrypted text')
    run("update workforce.sensitive_values set key_id='x';",error='Payroll records are permanent');log=run("select string_agg(details::text,' ')from workforce.audit where action in('inhouse:rotation_read','inhouse:rotation_write');");assert '"written": 1' in log and NEW not in log and '7'*64 not in log and first['id'] not in log
    done('stored numbers move to a new key in parts, only where nothing changed meanwhile, and the log holds counts')

    # A file with Social Security numbers: one approval by a second person, for one file.
    may=lambda actor=A,kind='CO_W2',period='2026',draft='false':service(f"payroll_export_approval_read('{actor}','{kind}','{period}',{draft},'aal2')");service(f"payroll_export_approval_read('{A}','CO_W2','2026',false,'aal1')",sign_in);service(f"payroll_export_approval_read('{B}','CO_W2','2026',false,'aal2')",'Assigned manager')
    ask=lambda id,kind='CO_W2',period='2026',draft='false',actor=A,**k:call(f"payroll_export_request('{id}','{kind}','{period}',{draft},'Synthetic')",actor,**k);let=lambda id,actor,decision='APPROVED',**k:call(f"payroll_export_decide('{id}','{decision}')",actor,**k)
    wage=lambda id,error=None,actor=A:service(f"payroll_file_record('{id}','{actor}','CO_W2',null,'2026',null,'synthetic.txt','{'ab'*32}','Synthetic',null,'aal2',false)",error)
    # The numbers themselves leave only with that approval, whatever purpose is given.
    ssn=lambda id,kind='CO_W2',actor=A,fields="'SSN'",error=None:service(f"payroll_sensitive_fetch('{actor}','{kind}',array[{fields}],array['{B}']::uuid[],null,'aal2',{txt(id)})",error);no_ssn=lambda id,**k:ssn(id,error='Ask a second person to approve making this file',**k)
    X1,W1=str(uuid.uuid4()),str(uuid.uuid4());wage(W1,'Ask a second person to approve making this file');ask(X1,actor=B,error='Assigned manager');ask(X1,aal='aal1',error=sign_in);ask(X1,'CO_UI_WAGES','2026-Q1','true',error='Choose the file and the period');ask(X1,period='2026-Q1',error='Choose the file and the period')
    assert ask(X1)=={'id':X1,'status':'WAITING'}==ask(X1);ask(str(uuid.uuid4()),error='already asked for this file');assert may() is None and ('EXPORT',X1) in {(w['kind'],w['id']) for w in call('payroll_waiting_for_me()',D)} and ('EXPORT',X1) not in {(w['kind'],w['id']) for w in call('payroll_waiting_for_me()',A)}
    let(X1,A,error='Someone other than the person who asked');let(X1,B,error='Assigned manager');let(X1,D,aal='aal1',error=sign_in);no_ssn(X1);no_ssn(None);let(X1,D);ssn(X1);no_ssn(None);no_ssn(X1,kind='W2_EFW2');no_ssn(X1,kind='BANK_FILE');no_ssn(X1,actor=D);no_ssn(str(uuid.uuid4()));ssn(X1,fields="'BANK_ACCOUNT'",error='Invalid request');got=may();assert (got['id'],got['approved_by'])==(X1,D) and may(D) is None and may(period='2025') is None and may(draft='true') is None
    wage(W1);no_ssn(X1);wage(W1);assert may() is None and call('payroll_export_requests_read()',A)[0]['status']=='USED';wage(str(uuid.uuid4()),'Ask a second person')
    X2=allow_export('CO_W2','2026');as_owner(f"update workforce.export_decisions set decided_at=decided_at-interval'25 hours'where request_id='{X2}';");no_ssn(X2);assert may() is None and call('payroll_export_requests_read()',D)[0]['status']=='EXPIRED';wage(str(uuid.uuid4()),'Ask a second person');X3=str(uuid.uuid4());ask(X3);let(X3,A,'REJECTED');let(X3,D,error='already decided')
    done('a file with Social Security numbers needs a second person, once, for that file, within a day')

    # Sent back: the reason reaches the person who prepared it, nothing is approved, and it can be saved again.
    P3,R3,H3=frozen('2026-11-08','2026-11-21','2026-11-27',{B:['2026-11-09']});back_=lambda run_id,kind,actor=D,reason='Synthetic: wrong hours',**k:call(f"payroll_send_back('{uuid.uuid4()}','{run_id}','{kind}',{txt(reason)})",actor,**k)
    back_(R3,'RUN',A,error='Someone other than the person who saved');back_(R3,'RUN',B,error='Assigned manager');back_(R3,'RUN',reason=None,error='Say what to correct');back_(R3,'RUN',aal='aal1',error=sign_in);back_(R3,'PAYMENTS',error='Approve this payroll before');back_(R3,'RUN');back_(R3,'RUN',error='already sent back')
    seen=call(f"payroll_approval_read('{P3}')",A);assert (seen['sent_back']['reason'],seen['sent_back']['sent_by'],seen['approval'])==('Synthetic: wrong hours','Synthetic Second',None);assert not call(f"payroll_approval_read('{P3}')",D)['can_approve'] and ('RUN',R3) not in {(w['kind'],w['id']) for w in call('payroll_waiting_for_me()',D)};approve_run(R3,error='This payroll was sent back: Synthetic: wrong hours')
    R3b=pay('freeze',{'period_id':P3,'version':1,'reason':'Synthetic'});assert R3b!=run(f"select id from workforce.payroll_runs where period_id='{P3}'and version=1;") and int(run(f"select max(version)from workforce.payroll_runs where period_id='{P3}';"))==2;approve_run(R3b);assert call(f"payroll_approval_read('{P3}')",A)['sent_back'] is None
    s3=[stub(R3b,B,'2026-11-27','2026-11-08','2026-11-21',20000,{'SS_EE':0})];write_stubs(R3b,s3,[]);ok(R3b,DIG,20000);back_(R3b,'PAYMENTS',reason='Synthetic: wrong account');seen=paid(R3b);assert seen['approval'] is None and seen['sent_back']['reason']=='Synthetic: wrong account' and 'were sent back' in seen['approve_problem']
    ok(R3b,DIG,20000,error='These payments were sent back');file('CHECKS',R3b,DIG,[item(R3b,B,20000)],error='not the payments that were approved');note_=lambda actor,text='Synthetic: corrected',**k:call(f"payroll_send_back_answer('{seen['sent_back']['id']}',{txt(text)})",actor,**k)
    note_(B,error='Assigned manager');note_(A,None,error='Say what was corrected');note_(A);assert paid(R3b)['sent_back']['answered_by']=='Synthetic Admin';file('CHECKS',R3b,DIG,[item(R3b,B,20000)],error='not the payments that were approved');ok(R3b,DIG,20000);F3=file('CHECKS',R3b,DIG,[item(R3b,B,20000)]);back_(R3b,'PAYMENTS',error='cancel it first')
    assert int(run("select count(*)from workforce.audit where action in('inhouse:send_back','inhouse:send_back_answer');"))==3;call(f"payroll_file_void('{F3}','Synthetic',true)",A)
    # Or the pay itself was wrong: reversed, then saved again.
    back_(R3b,'PAYMENTS');call(f"payroll_reverse('{uuid.uuid4()}','{R3b}','Synthetic')",A);R3c=pay('freeze',{'period_id':P3,'version':2,'reason':'Synthetic'});approve_run(R3c)
    done('a payroll or its payments go back with a reason, and can be corrected and saved again')

    # With one pay manager, the administrator who approves one payroll can look at that one and make its paystubs. Nothing else.
    P5,R5,H5=frozen('2026-11-22','2026-12-05','2026-12-11',{B:['2026-11-23']},by=D);cmd('access',{'time_manager':True,'pay_manager':False},A);s5=[stub(R5,B,'2026-12-11','2026-11-22','2026-12-05',20000,{'SS_EE':0})]
    look5=lambda run_id=R5,actor=A,**k:service(f"payroll_calc_inputs('{actor}','{run_id}','aal2')",**k)
    assert look5()['run']['id']==R5;write_stubs(R5,s5,[],error='Assigned manager');look5(R3c,error='Assigned manager');look5(actor=C,error='Assigned manager');service(f"payroll_calc_inputs('{A}','{R5}','aal1')",sign_in)
    approve_run(R5,A);assert look5()['approved'];write_stubs(R5,s5,[],actor=C,error='Assigned manager');write_stubs(R5,s5,[]);call(f"payroll_reverse('{uuid.uuid4()}','{R5}','Synthetic')",D);look5(error='Assigned manager')
    done('the administrator standing in as second person works out only the payroll they may approve')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
