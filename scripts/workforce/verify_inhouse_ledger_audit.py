#!/usr/bin/env python3
"""In-house payroll ledger, audit chain and auditor access against a disposable database. Synthetic people, amounts and
confirmation numbers only. The audit rows are tampered with as the database superuser, which no app role can do."""
import datetime
import hashlib
import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from harness import A,B,C,run,start,stop
from inhouse_fixture import CIPHER,D,E,EMPLOYER,ROLES,TAXES,bank,call,employer_setup,frozen,liabilities,lit,pay,people,people_setup,rpc,safety_setup,stub,txt,w4_setup,write_stubs
checks=[]
def done(label): checks.append(label)
def count(sql): return int(run(f'select count(*)from {sql};'))
def ledger(action,data,id=None,actor=A,error=None): return rpc('payroll_ledger_command',action,data,id,actor,error)
def book(year=2026,actor=A,error=None): return call(f'payroll_ledger_read({year})',actor,error=error)
def verify(): return json.loads(run('select workforce.audit_verify();'))
def page(filters=None,before=None,limit=50,actor=A,error=None): return call(f"payroll_audit_read({lit(filters or {})},{txt(before)},{limit})",actor,error=error)
def as_owner(sql): run('set session_replication_role=replica;'+sql)  # superuser with triggers off: the one way around the guards
def audit_as(actor,resource,params=None,role='authenticated',error=None):
    out=call(f"auditor_read('{resource}',{lit(params or {})})",actor,role,error);return out['data'] if out else None
def turned_away(message,why,resource='runs',params=None,aal='aal2'):
    """A read refused to someone who has or had a grant: the answer is the refusal, and the log keeps it."""
    out=call(f"auditor_read('{resource}',{lit(params or {'year':2026})})",E,aal=aal);assert out['code']=='42501' and message in out['message'] and 'data' not in out,out
    assert run("select outcome from workforce.auditor_access_log order by id desc limit 1;")==why
def grant(action,data,id=None,actor=A,error=None): return rpc('payroll_auditor_command',action,data,id,actor,error)
def soon(days): return (datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(days=days)).isoformat()
try:
    start();people_setup();employer_setup();w4_setup(B,D)
    # One approved, written payroll to audit: B $400.00 and D $240.00 gross, paid April 24, 2026.
    P1,R1,H1=frozen('2026-04-05','2026-04-18','2026-04-24',{B:['2026-04-06','2026-04-07'],D:['2026-04-08']})
    call(f"payroll_approve('{R1}','{H1}')",D)
    s1=[stub(R1,B,'2026-04-24','2026-04-05','2026-04-18',40000,TAXES),stub(R1,D,'2026-04-24','2026-04-05','2026-04-18',24000,TAXES)];owed=liabilities(R1,'2026-04-24',s1);write_stubs(R1,s1,owed)
    safety_setup();bank(B,'0002','a');call(f"payroll_sensitive_write('{uuid.uuid4()}','{A}','{B}','SSN','{CIPHER}','AAAAAAAAAAAAAAAA','synthetic-key-1','0001','aal2')",None,'service_role')

    # 6. Deposits and filings.
    deposit={'agency':'IRS_941','period_start':'2026-04-01','period_end':'2026-04-30','amount_cents':10120,'due_on':'2026-05-15','paid_on':'2026-05-01','method':'AGENCY_SITE','confirmation':'SYNTHETIC-0001'}
    dep=ledger('deposit',deposit);ledger('deposit',deposit,dep);ledger('deposit',{**deposit,'amount_cents':1},dep,error='already used');ledger('deposit',deposit,dep,actor=D,error='already used')
    for bad in ({'agency':'IRS'},{'method':'CASH'},{'amount_cents':0},{'amount_cents':-10120},{'confirmation':''},{'confirmation':' padded '},{'period_end':'2026-03-31'},{'due_on':None}):
        ledger('deposit',{**deposit,**bad},error='violates' if bad!={'due_on':None} else 'Invalid request')
    ledger('deposit',{**deposit,'paid_on':'2999-01-01'},error='cannot be in the future');ledger('deposit',{**deposit,'paid_on':'not a date'},error='Invalid request');ledger('pay',deposit,error='Invalid request')
    filing={'agency':'IRS_941','form':'941','period_start':'2026-04-01','period_end':'2026-06-30','filed_on':'2026-07-15','confirmation':'SYNTHETIC-ACK-1','file_sha256':'ab'*32}
    fil=ledger('filing',filing,actor=D);ledger('filing',{**filing,'file_sha256':'short'},error='violates');ledger('filing',{**filing,'form':'nine forty-one'},error='violates')
    ledger('filing',{**filing,'filed_on':'2999-01-01'},error='cannot be in the future')
    # Not before the period is over, unless it is the last return of a business that stopped paying wages. That is said on purpose, and kept.
    early={**filing,'period_start':'2024-04-01','period_end':'2024-06-30','filed_on':'2024-06-29','confirmation':'SYNTHETIC-EARLY'}
    for data in (early,{**early,'final_return':False},{**early,'final_return':None}): ledger('filing',data,error='This return covers pay through June 30, 2024')
    for bad in ('true',1): ledger('filing',{**early,'final_return':bad},error='Invalid request')
    last=ledger('filing',{**early,'final_return':True});rows={f['id']:f['final_return'] for f in book(2024)['filings']+book()['filings']};assert rows[last] is True and rows[fil] is False
    ledger('reverse_filing',{'reverses_id':last,'reason':'Synthetic'});assert [f['final_return'] for f in book(2024)['filings'] if f['reverses_id']==last]==[True]
    onday=ledger('filing',{**early,'filed_on':'2024-06-30','confirmation':'SYNTHETIC-ON-DAY'});ledger('reverse_filing',{'reverses_id':onday,'reason':'Synthetic'})
    seen=book();assert [(d['id'],d['amount_cents'],d['method'],d['confirmation'],d['recorded_by'],d['reversed']) for d in seen['deposits']]==[(dep,10120,'AGENCY_SITE','SYNTHETIC-0001','Synthetic Admin',False)]
    assert [(f['id'],f['form'],f['file_sha256'],f['recorded_by'],f['reversed']) for f in seen['filings']]==[(fil,'941','ab'*32,'Synthetic Second',False)] and book(2025)=={'year':2025,'tax_credits':[],'deposits':[],'filings':[]}
    # Without a file, the figures are kept and hashed in the canonical form that evidence/canonical.ts writes.
    canon=lambda value:hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
    figures={'title':'Synthetic "return" é\n','lines':[['Wages','$640.00'],['Tax',10120]],'b':{'z':None,'a':True,'n':-12.5,'big':9007199254740},'A':[]}
    nofile={k:v for k,v in filing.items() if k!='file_sha256'};far={**nofile,'period_start':'2025-01-01','period_end':'2025-03-31','confirmation':'SYNTHETIC-ACK-2','figures':figures};ledger('filing',nofile,error='Send the hash of the file')
    for bad,message in (({},'Send the figures'),([1],'Send the figures'),({'x':'000-00-0000'},'Leave Social Security numbers out'),({'é':1},'cannot be recorded'),({'x':0.00000012},'cannot be recorded')): ledger('filing',{**far,'figures':bad},error=message)
    ledger('filing',far);[got]=book(2025)['filings'];assert got['figures']==figures and got['file_sha256']==got['figures_sha256']==canon(figures) and got['hash_of']=='FIGURES' and seen['filings'][0]['hash_of']=='FILE' and seen['filings'][0]['figures'] is None
    paid_={k:deposit[k] for k in ('agency','amount_cents','confirmation','due_on','method','paid_on','period_end','period_start')};assert seen['deposits'][0]['figures_sha256']==canon({**paid_,'lines':None})
    if __import__('os').environ.get('CANON_OUT'): open(__import__('os').environ['CANON_OUT'],'w').write(json.dumps([[figures,got['figures_sha256']],[{**paid_,'lines':None},seen['deposits'][0]['figures_sha256']]]))
    # Correction is a reversing row with a reason, then a new row. Nothing is edited.
    ledger('reverse_deposit',{'reverses_id':dep},error='violates');ledger('reverse_deposit',{'reverses_id':str(uuid.uuid4()),'reason':'Synthetic'},error='Choose a recorded payment')
    back=ledger('reverse_deposit',{'reverses_id':dep,'reason':'Synthetic: wrong amount'});ledger('reverse_deposit',{'reverses_id':dep,'reason':'Synthetic again'},error='already reversed')
    ledger('reverse_deposit',{'reverses_id':back,'reason':'Synthetic'},error='Choose a recorded payment')
    ledger('deposit',{**deposit,'amount_cents':10210,'confirmation':'SYNTHETIC-0002'})
    assert sorted((d['amount_cents'],d['reversed'],d['reverses_id']) for d in book()['deposits'])==[(-10120,False,dep),(10120,True,None),(10210,False,None)]
    gone=ledger('reverse_filing',{'reverses_id':fil,'reason':'Synthetic: amended'});ledger('reverse_filing',{'reverses_id':fil,'reason':'Synthetic'},error='already reversed');ledger('reverse_filing',{'reverses_id':fil},gone,error='already used')
    assert [(f['reversed'],f['reason']) for f in book()['filings']]==[(True,None),(False,'Synthetic: amended')]
    for table in ('tax_deposits','tax_filings'):
        run(f"update workforce.{table} set confirmation='x';",error='Payroll records are permanent');run(f"delete from workforce.{table};",error='Payroll records are permanent')
        run(f"truncate workforce.{table} cascade;",error='Payroll records are permanent')
    for actor,message in ((B,'Assigned manager'),(C,'Assigned manager'),(E,'Active staff access required')): ledger('deposit',deposit,actor=actor,error=message);book(actor=actor,error=message)
    for role in ('anon','service_role'): call('payroll_ledger_read(2026)',A,role,'permission denied');call(f"payroll_ledger_command('deposit','{uuid.uuid4()}',{lit(deposit)})",A,role,'permission denied')
    done('deposits and filings are recorded by pay managers, permanent, and corrected only by reversal')

    # 7. Audit log: append-only, hash-chained, readable in pages.
    total=count('workforce.audit');whole=verify()
    assert whole['ok'] and whole['first_bad_seq'] is None and whole['rows']==whole['head_seq']==total and len(whole['head_hash'])==64
    assert run("select prev_hash from workforce.audit where chain_seq=1;")=='0'*64 and count('workforce.audit a join workforce.audit b on b.chain_seq=a.chain_seq+1 where b.prev_hash<>a.row_hash')==0
    run("update workforce.audit set action='x'where chain_seq=3;",error='The audit log cannot be changed');run("delete from workforce.audit where chain_seq=3;",error='The audit log cannot be changed')
    run("truncate workforce.audit;",error='The audit log cannot be changed')
    # A caller cannot choose its place in the chain or its time.
    run("insert into workforce.audit(action,chain_seq,prev_hash,row_hash,created_at)values('synthetic',1,'x','y','2000-01-01');")
    assert json.loads(run("select jsonb_build_array(chain_seq,created_at>now()-interval'1 minute',prev_hash=(select row_hash from workforce.audit where chain_seq=%d))from workforce.audit where action='synthetic';"%total))==[total+1,True,True]
    assert verify()['ok']
    # Tampering as the database owner, with the guards switched off, is detected at the first changed row.
    original=run("select details from workforce.audit where chain_seq=5;")
    as_owner("update workforce.audit set details='{\"synthetic\":\"tampered\"}'where chain_seq=5;")
    assert verify()['ok'] is False and verify()['first_bad_seq']==5 and call('payroll_audit_verify()',D)['first_bad_seq']==5
    # Recomputing that row's own hash only moves the break to the next row.
    kept=run("select row_hash from workforce.audit where chain_seq=5;")
    as_owner("update workforce.audit set row_hash=workforce.audit_hash(prev_hash,chain_seq,id,actor,action,subject,details,created_at)where chain_seq=5;");assert verify()['first_bad_seq']==6
    as_owner(f"update workforce.audit set details='{original}',row_hash='{kept}'where chain_seq=5;");assert verify()['ok']
    as_owner("update workforce.audit set actor=null where chain_seq=2;");assert verify()['first_bad_seq']==2
    as_owner(f"update workforce.audit set actor='{A}'where chain_seq=2 and action='access';");assert verify()['ok'],'restore the synthetic row'
    as_owner("update workforce.audit set created_at=created_at-interval'1 day'where chain_seq=7;");assert verify()['first_bad_seq']==7
    as_owner("update workforce.audit set created_at=created_at+interval'1 day'where chain_seq=7;");assert verify()['ok']
    # A removed row leaves a gap.
    saved=run("select to_jsonb(a)from workforce.audit a where chain_seq=4;");as_owner("delete from workforce.audit where chain_seq=4;");assert verify()['first_bad_seq']==5
    as_owner(f"insert into workforce.audit overriding system value select * from jsonb_populate_record(null::workforce.audit,{lit(json.loads(saved))});");assert verify()['ok']
    done('the audit log is append-only and its hash chain detects a changed, re-hashed, re-dated or removed row')
    # Writers running at the same time still form one chain.
    def record(n): return ledger('deposit',{**deposit,'agency':'CO_DOR','amount_cents':100+n,'confirmation':f'SYNTHETIC-P{n}'})
    with ThreadPoolExecutor(4) as pool: assert len(list(pool.map(record,range(8))))==8
    after=verify();assert after['ok'] and after['rows']==after['head_seq']==count('workforce.audit')
    # Reading: pay managers only, newest first, in pages, with filters.
    first=page(limit=3);assert [r['seq'] for r in first['rows']]==[after['head_seq']-i for i in range(3)] and first['next_before']==after['head_seq']-2 and first['head']=={'seq':after['head_seq'],'hash':after['head_hash']}
    second=page(before=first['next_before'],limit=3);assert [r['seq'] for r in second['rows']]==[after['head_seq']-i for i in range(3,6)]
    assert set(first['rows'][0])=={'seq','created_at','actor','actor_name','action','subject','details','row_hash','prev_hash','id'} and first['rows'][0]['actor_name']=='Synthetic Admin'
    mine=page({'action_prefix':'inhouse:filing','actor':D});assert [(r['action'],r['subject']) for r in mine['rows']]==[('inhouse:filing',fil)] and mine['next_before'] is None
    assert len(page({'action_prefix':'inhouse:reverse_'})['rows'])==4 and page({'until':'2020-01-01'})['rows']==[] and len(page({'from':'2020-01-01','subject':dep})['rows'])==1 and len(page(limit=1000)['rows'])==min(200,after['rows'])
    page({'anything':1},error='Invalid request');page({'actor':'someone'},error='Invalid request')
    for actor,message in ((B,'Assigned manager'),(E,'Active staff access required')): page(actor=actor,error=message);call('payroll_audit_verify()',actor,error=message)
    for role in ('anon','service_role'): call('payroll_audit_read()',A,role,'permission denied');call('payroll_audit_verify()',A,role,'permission denied')
    done('concurrent writers keep one chain; the log is read in pages with filters by pay managers only')
    # The whole log exported through the read RPC carries everything the hash covers, so the chain can be recomputed from the export alone.
    export=[];before=None
    while True:
        part=page(before=before,limit=40);export+=part['rows'];before=part['next_before']
        if before is None: break
    export.reverse();assert [r['seq'] for r in export]==list(range(1,len(export)+1))
    recomputed=f"""with recursive x as(select(r->>'seq')::bigint as seq,r from jsonb_array_elements({lit(export)})r),
     c as(select 0::bigint as seq,repeat('0',64)as hash,true as ok union all
      select x.seq,h.hash,h.hash=x.r->>'row_hash'and c.hash=x.r->>'prev_hash'from c join x on x.seq=c.seq+1 cross join lateral(select encode(sha256(convert_to(
       '['||to_json(c.hash)||', '||x.seq||', '||(x.r->>'id')||', '||(x.r->'actor')::text||', '||(x.r->'action')::text||', '||(x.r->'subject')::text||', '||(x.r->'details')::text||', '
       ||to_json(to_char((x.r->>'created_at')::timestamptz at time zone'UTC','YYYY-MM-DD"T"HH24:MI:SS.US'))||']','UTF8')),'hex')as hash)h)
     select jsonb_build_array(count(*)-1,bool_and(ok),(array_agg(hash order by seq desc))[1])from c;"""
    assert json.loads(run(recomputed))==[len(export),True,after['head_hash']]
    done('the chain recomputes from rows exported through the read RPC')
    # The daily summary's worker reads one finished Denver day with the service key and nobody signed in: positions and hashes only.
    today=run("select(now()at time zone'America/Denver')::date;");day=lambda d,error=None,role='service_role',actor=None:call(f"payroll_audit_day({txt(d)})",actor,role,error)
    day(today,'Choose a day that has ended');day('yesterday','write dates as YYYY-MM-DD');day(None,'Choose a day')
    for role in ('anon','authenticated'): day('2026-01-01','permission denied',role,A)
    as_owner("update workforce.audit set created_at=created_at-interval'2 days'where chain_seq<=3;")
    past=run("select(now()at time zone'America/Denver')::date-2;");got=day(past)
    assert [r['seq'] for r in got['rows']]==[1,2,3] and got['total_count']==3 and got['last']=={'seq':3,'hash':export[2]['row_hash']} and set(got['rows'][0])=={'seq','created_at','denver_date','prev_hash','row_hash'} and got['verify']['first_bad_seq']==1
    as_owner("update workforce.audit set created_at=created_at+interval'2 days'where chain_seq<=3;");assert verify()['ok'] and day(past)['rows']==[] and day(past)['last'] is None
    done('the worker reads one finished day of the audit log without a signed-in person, and sees no names or details')
    # A deposit can carry its split by tax and names the payrolls it pays; dates are plain dates.
    split={**deposit,'agency':'CO_UI','amount_cents':680,'confirmation':'SYNTHETIC-UI','lines':[{'code':'CO_SUI_BASE','cents':600},{'code':'CO_SUI_SUPPORT','cents':80}]}
    ledger('deposit',{**split,'lines':[{'code':'CO_SUI_BASE','cents':680},{'code':'FIT','cents':0}]},error='do not match this agency');ledger('deposit',{**split,'amount_cents':681},error='do not match this agency')
    ledger('deposit',{**split,'run_ids':[str(uuid.uuid4())]},error='owes this agency nothing');ledger('deposit',{**split,'run_ids':['x']},error='Invalid request')
    for word in ('today','infinity','epoch','2026-02-30','2026-4-1'): ledger('deposit',{**split,'due_on':word},error='write dates as YYYY-MM-DD')
    ui=ledger('deposit',{**split,'run_ids':[R1]});row=[d for d in book()['deposits'] if d['id']==ui][0];assert row['lines']==split['lines'] and row['run_ids']==[R1]
    ledger('reverse_deposit',{'reverses_id':ui,'reason':'Synthetic'});page({'from':'yesterday'},error='Invalid request')
    done('a deposit keeps its split by tax and the payrolls it pays, and only plain dates are read')

    # 8. Auditor access: a dated grant, read-only, every read logged.
    audit_as(E,'runs',{'year':2026},error='Auditor access required')
    give={'auditor_id':E,'expires_at':soon(30),'note':'Synthetic annual review'}
    grant('grant',give,actor=D,error='Administrator required');grant('grant',{**give,'auditor_id':B},error='Staff accounts cannot be auditors');grant('grant',{**give,'auditor_id':A},error='Staff accounts cannot be auditors')
    grant('grant',{**give,'expires_at':soon(-1)},error='within the next 400 days');grant('grant',{**give,'expires_at':soon(401)},error='within the next 400 days');grant('grant',{'auditor_id':E},error='an end date')
    # By email: a confirmed account only, and one answer for every address without one.
    run(f"insert into auth.users values('{E}','Accountant@example.test',now(),null),('{C}','staff@example.test',now(),null),('{uuid.uuid4()}','waiting@example.test',null,null),('{uuid.uuid4()}','gone@example.test',now(),now());")
    mail=lambda address,**more:{'auditor_email':address,'expires_at':give['expires_at'],'note':give['note'],**more};none='No account with that email. Ask them to create one first.'
    for address in ('nobody@example.test','waiting@example.test','gone@example.test','','%@example.test'): grant('grant',mail(address),error=none)
    grant('grant',mail('staff@example.test'),error='Staff accounts cannot be auditors');grant('grant',mail('accountant@example.test',auditor_id=E),error='Invalid request');grant('grant',mail('nobody@example.test'),actor=D,error='Administrator required')
    G=grant('grant',mail(' accountant@Example.test '));grant('grant',mail(' accountant@Example.test '),G);assert call('payroll_auditor_read()',A)['grants'][0]['auditor_email']=='Accountant@example.test' and count("workforce.audit where details::text ilike '%example.test%'")==0;grant('grant',{**give,'auditor_id':str(uuid.uuid4())},G,error='already used')
    assert count('workforce.auditor_access_log')==0
    runs=audit_as(E,'runs',{'year':2026});assert [(r['id'],r['content_hash'],r['approved'],r['superseded'],r['frozen_by']) for r in runs]==[(R1,H1,True,False,'Synthetic Admin')] and runs[0]['content']['rows']
    approvals=audit_as(E,'approvals',{'year':2026});assert [(a['run_id'],a['approved_by'],a['frozen_by'],a['rule'],a['reversal']) for a in approvals]==[(R1,'Synthetic Second','Synthetic Admin','SECOND_PAY_MANAGER',None)]
    stubs=audit_as(E,'stubs',{'year':2026})
    assert [(s['name'],s['ssn_last_four'],s['bank_last_four'],s['content']['netCents']) for s in stubs]==[('Synthetic Employee','0001','0002',35580),('Synthetic Second',None,None,19580)]
    assert {l['agency']:l['cents'] for l in audit_as(E,'liabilities',{'year':2026})}=={l['agency']:l['cents'] for l in owed}
    assert len(audit_as(E,'deposits',{'year':2026}))==13 and len(audit_as(E,'filings',{'year':2026}))==2 and audit_as(E,'stubs',{'year':2025})==[]
    log=audit_as(E,'audit',{'filters':{'action_prefix':'inhouse:approve'},'limit':5});assert [r['subject'] for r in log['rows']]==[R1] and audit_as(E,'audit_verify')['ok']
    # Last four digits only: no ciphertext, nonce or key reaches the auditor.
    everything=json.dumps([runs,approvals,stubs,audit_as(E,'audit',{'limit':200})])
    for value in (CIPHER,'AAAAAAAAAAAAAAAA','synthetic-key-1','ciphertext','"000000000"'): assert value not in everything,value
    audit_as(E,'employer',{'year':2026},error='Invalid request');audit_as(E,'stubs',error='Choose a year');audit_as(E,'audit',{'filters':{'actor':'x'}},error='Invalid request')
    # Every read that returned data wrote one log row, with what was asked. Refused requests wrote none.
    reads=json.loads(run("select jsonb_agg(jsonb_build_array(auditor_id,grant_id,resource)order by id)from workforce.auditor_access_log;"))
    assert reads==[[E,G,r] for r in ('runs','approvals','stubs','liabilities','deposits','filings','stubs','audit','audit_verify','audit')],reads
    assert run("select params from workforce.auditor_access_log order by id limit 1;")=='{"year": 2026}'
    seen=call('payroll_auditor_read()',D);assert len(seen['reads'])==10 and [(g['id'],g['auditor_id'],g['granted_by'],g['active']) for g in seen['grants']]==[(G,E,'Synthetic Admin',True)]
    call('payroll_auditor_read()',B,error='Assigned manager');call('payroll_auditor_read()',E,error='Active staff access required')
    for table in ('auditor_grants','auditor_access_log'):
        run(f"update workforce.{table} set auditor_id='{B}';",error='Payroll records are permanent');run(f"delete from workforce.{table};",error='Payroll records are permanent')
        run(f"truncate workforce.{table} cascade;",error='Payroll records are permanent')
    run(f"update workforce.auditor_grants set revoked_at=now(),revoked_by='{A}',expires_at=expires_at+interval'1 day';",error='Payroll records are permanent')
    done('an auditor reads runs, approvals, paystubs, liabilities, deposits, filings and the audit log; numbers are masked; every read is logged')
    # Staff, other accounts and anonymous callers are not auditors.
    for actor in (A,B,D): audit_as(actor,'runs',{'year':2026},error='Auditor access is separate from staff access')
    audit_as(str(uuid.uuid4()),'runs',{'year':2026},error='Auditor access required');audit_as(None,'runs',{'year':2026},error='Auditor access required')
    for role in ('anon','service_role'): audit_as(E,'runs',{'year':2026},role=role,error='permission denied')
    # Without the second sign-in step, nothing. Account numbers only when the grant says so.
    for aal in (None,'aal1'): turned_away('Two-step sign-in required','REFUSED_TWO_STEP',aal=aal)
    grant('grant',{**give,'expires_at':soon(5),'show_account_numbers':True},actor=D,error='Administrator required')
    turned_away('account numbers','REFUSED_NOT_INCLUDED','employer_accounts')
    GA=grant('grant',{**give,'expires_at':soon(31),'show_account_numbers':True})
    shown=audit_as(E,'employer_accounts');assert shown[0]['ein']=='000000000' and shown[0]['co_ui_account']=='0000000-00-0'
    grant('revoke',{},GA)
    done('an auditor needs a two-step sign-in, and sees account numbers only when the grant allows it')
    # An auditor can call no write RPC, and no staff read either.
    before={t:count(f'workforce.{t}') for t in run("select string_agg(tablename,',')from pg_tables where schemaname='workforce';").split(',')}
    some=str(uuid.uuid4());obj="'{}'::jsonb"
    writes=[f"workforce_command('period','{some}',{lit({'starts_on':'2026-08-01','ends_on':'2026-08-14'})})",f"people_command('rate','{some}',{obj})",f"payroll_command('freeze','{some}',{lit({'period_id':P1,'version':1})})",
            f"payroll_codes_save('synthetic',{obj},0)",f"workforce_break_command('start_meal','{some}',{obj})",f"workforce_time_rules_command('type','{some}',{obj})","workforce_run_jobs()","workforce_toggle_jobs(true)",
            f"payroll_employer_save({obj},2)",f"payroll_employer_rate_save('{some}',{obj})",f"payroll_tax_profile_save('{some}','{B}',{lit({'effective_on':'2026-01-01','exempt_from':[]})})",
            f"payroll_approve('{R1}','{H1}')",f"payroll_reverse('{some}','{R1}','Synthetic')",f"payroll_rate_request('request','{some}',{obj})",f"payroll_ledger_command('deposit','{some}',{lit(deposit)})",
            f"payroll_auditor_command('grant','{some}',{lit({**give,'expires_at':soon(300)})})",f"payroll_auditor_command('revoke','{G}',{obj})"]
    reads_refused=['payroll_read()',f"payroll_period('{P1}')",'people_read()','payroll_employer_read()','payroll_tax_profile_read()','payroll_sensitive_read()','payroll_stubs_read(2026)','payroll_ytd(2026)',
                   'payroll_liabilities_read(2026)','payroll_ledger_read(2026)','payroll_audit_read()',f"payroll_approval_read('{P1}')",'payroll_rate_requests_read()','payroll_auditor_read()',"workforce_read('2026-04-01','2026-04-30')"]
    for fn in writes+reads_refused: call(fn,E,error='Active staff access required')
    for fn in (f"payroll_sensitive_write('{some}','{E}','{B}','SSN','{CIPHER}','AAAAAAAAAAAAAAAA','k','0001')",f"payroll_sensitive_fetch('{E}','PAYMENT_FILE',array['SSN'],array['{B}']::uuid[])",
               f"payroll_stubs_write('{E}','{R1}',{lit(s1)},{lit(owed)})",f"payroll_calc_inputs('{E}','{R1}','aal2')"):
        call(fn,E,error='permission denied');call(fn,None,'service_role','Assigned manager access required')
    assert before=={t:count(f'workforce.{t}') for t in before}
    done('an auditor is not staff: every write RPC and every staff read refuses them')
    # Access ends on its date, when revoked, or if the account becomes staff.
    grant('revoke',{},G,actor=D,error='Administrator required');grant('revoke',{},G);grant('revoke',{},G);turned_away('Auditor access required','REFUSED_REVOKED')
    assert not call('payroll_auditor_read()',A)['grants'][0]['active'] and count("workforce.audit where action in('inhouse:auditor_grant','inhouse:auditor_revoke')")==4
    G2=grant('grant',{**give,'expires_at':soon(2)});assert audit_as(E,'runs',{'year':2026})
    as_owner(f"update workforce.auditor_grants set granted_at=now()-interval'3 days',expires_at=now()-interval'1 minute'where id='{G2}';");turned_away('Auditor access required','REFUSED_EXPIRED')
    G3=grant('grant',{**give,'expires_at':soon(2)});assert audit_as(E,'runs',{'year':2026})
    run(f"insert into public.profiles values('{E}','Synthetic Auditor',true,false);");audit_as(E,'runs',{'year':2026},error='Auditor access is separate from staff access')
    assert verify()['ok']
    done('auditor access ends on expiry, on revocation, and never combines with a staff account')

    for table in ('tax_deposits','tax_filings','auditor_grants','auditor_access_log','audit'):
        for role in ROLES: run(f'select * from workforce.{table};',A,role,'permission denied')
        assert run(f"select relrowsecurity from pg_class where oid='workforce.{table}'::regclass;")=='t' and count(f"pg_policies where schemaname='workforce'and tablename='{table}'")==0
    for fn in ('workforce.audit_verify()','workforce.auditor()',"workforce.audit_page('{}',null,5)"): run(f'select {fn};',A,'authenticated','permission denied')
    done('private tables, no policies, no direct grants')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
