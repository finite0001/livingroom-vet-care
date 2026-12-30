#!/usr/bin/env python3
"""In-house payroll setup against a disposable database: employer tax settings, withholding forms and the encrypted store.
Synthetic people, identifiers and ciphertext only."""
import json
import uuid
from harness import A,B,C,cmd,run,start,stop
from inhouse_fixture import CIPHER,D,E,EMPLOYER,NONCE,NONCE2,RATES,ROLES,W4,age_account,allow_export,bank,call,confirm,lit,people_setup,safety_setup,txt
checks=[]
def done(label): checks.append(label)
def count(sql): return int(run(f'select count(*)from {sql};'))
def employer(actor=A,error=None): return call('payroll_employer_read()',actor,error=error)
def save(data,version,actor=A,error=None): return call(f"payroll_employer_save({lit(data)},{version})",actor,error=error)
def rate(data,id=None,actor=A,error=None): return call(f"payroll_employer_rate_save('{id or uuid.uuid4()}',{lit(data)})",actor,error=error)
def forms(staff,data,id=None,actor=A,error=None): return call(f"payroll_tax_profile_save('{id or uuid.uuid4()}','{staff}',{lit(data)})",actor,error=error)
def profile(staff=None,actor=A,error=None): return call(f"payroll_tax_profile_read({txt(staff)})",actor,error=error)
def on(staff,day):
    out=run(f"select workforce.tax_profile_on('{staff}','{day}');");return json.loads(out) if out else None
def secret(staff,field,last,actor=A,id=None,cipher=CIPHER,nonce=NONCE,key='synthetic-key-1',role='service_role',error=None,aal='aal2'):
    identity=id or str(uuid.uuid4())
    call(f"payroll_sensitive_write('{identity}','{actor}','{staff}','{field}',{txt(cipher)},{txt(nonce)},{txt(key)},{txt(last)},{txt(aal)})",None,role,error);return identity
def masked(staff=None,actor=A,error=None): return call(f"payroll_sensitive_read({txt(staff)})",actor,error=error)
def fetch(actor,purpose,fields,staff,role='service_role',error=None,aal='aal2',approval=None):
    return call(f"payroll_sensitive_fetch('{actor}','{purpose}',array{fields}::text[],array{staff}::uuid[],null,{txt(aal)},{txt(approval)})",None,role,error)
def accounts(staff=None,actor=A,error=None): return call(f"payroll_bank_accounts_read({txt(staff)})",actor,error=error)
def state(account): return next(a['status'] for a in accounts() if a['account_id']==account)
def erase(staff,actor=A,error=None,aal='aal2'): return call(f"payroll_sensitive_erase('{staff}')",actor,error=error,aal=aal)
try:
    start();people_setup()

    # 1. Employer tax settings: nothing is set until a pay manager enters it.
    first=employer()
    assert first['version']==0 and first['settings'] is None and first['co_sui_rates']==[] and first['co_sui_today']=={'base':None,'support':None,'solvency':None}
    assert set(first['needs_setup'])=={'FEDERAL_DEPOSIT_SCHEDULE','PAY_PERIODS_PER_YEAR','FAMLI_EMPLOYER_SHARE','EIN','CO_WITHHOLDING_ACCOUNT','CO_UI_ACCOUNT','CO_FAMLI_ACCOUNT','CO_WITHHOLDING_FREQUENCY','DENVER_OPT','CO_SUI_BASE_RATE','CO_SUI_SUPPORT_RATE','CO_SUI_SOLVENCY_RATE'},first
    assert count('workforce.employer_tax_versions')==0 and count('workforce.co_sui_rates')==0
    assert json.loads(run("select workforce.employer_tax_on('2026-04-24');"))['settings'] is None
    done('no legal value is set by default')
    partial={'effective_from':'2026-01-01','pay_periods_per_year':26,'reason':'Synthetic first entry'}
    assert save(partial,0)['version']==1 and 'PAY_PERIODS_PER_YEAR' not in employer()['needs_setup'] and 'EIN' in employer()['needs_setup']
    save(partial,0,error='Employer tax setup changed');save(partial,1,error='Nothing has changed')
    for bad in ({**EMPLOYER,'ein':'12-3456789'},{**EMPLOYER,'pay_periods_per_year':27},{**EMPLOYER,'federal_deposit_schedule':'WEEKLY'},{**EMPLOYER,'reason':' '},{**EMPLOYER,'co_ui_account':'bad account!'},{**EMPLOYER,'co_withholding_frequency':'YEARLY'},{**EMPLOYER,'denver_opt_frequency':'MONTHLY'}):
        save(bad,1,error='Check the employer tax entries')
    save({**EMPLOYER,'surprise':1},1,error='Invalid request');save({k:v for k,v in EMPLOYER.items() if k!='effective_from'},1,error='Choose the date')
    for word in ('yesterday','infinity','epoch','now','2026-02-30'): save({**EMPLOYER,'effective_from':word},1,error='Invalid request')
    save({**EMPLOYER,'pay_periods_per_year':'many'},1,error='Check the employer tax entries')
    saved=save(EMPLOYER,1);assert saved['version']==2 and saved['settings']['ein']=='000000000' and saved['needs_setup']==['CO_SUI_BASE_RATE','CO_SUI_SUPPORT_RATE','CO_SUI_SOLVENCY_RATE']
    assert [h['version'] for h in saved['history']]==[2,1] and saved['history'][0]['saved_by']=='Synthetic Admin'
    run("update workforce.employer_tax_versions set ein='111111111'where version=2;",error='Payroll records are permanent')
    run("delete from workforce.employer_tax_versions where version=1;",error='Payroll records are permanent')
    run("truncate workforce.employer_tax_versions;",error='Payroll records are permanent')
    done('employer settings are versioned, validated and permanent')
    year=dict(RATES);key=str(uuid.uuid4());rate(year,key);rate(year,key);rate({**year,'base':15400},key,error='already used')
    for bad in ({'effective_to':'2025-12-31'},{'base':200001},{'source':''}): rate({**year,**bad},error='Check the rates, dates and source from the notice')
    for word in ('soon','yesterday','infinity','-infinity','epoch','today','2026-13-01'): rate({**year,'effective_from':word},error='Invalid request')
    for bad in ({'base':1.5},{'base':'15300'},{'base':-1}): rate({**year,**bad},error='in millionths')
    rate({k:v for k,v in year.items() if k not in('base','support','solvency')},error='in millionths');rate({**year,'rate_basis_points':170},error='Invalid request')
    def sui(day): return json.loads(run(f"select workforce.employer_tax_on('{day}');"))
    def part(value): return {'ratePerMillion':value,'effectiveFrom':'2026-01-01','effectiveTo':'2026-12-31'}
    april=sui('2026-04-24');assert april['missing']==[] and april['settings']=={'payPeriodsPerYear':26,'coSuiRates':{'base':part(15300),'support':part(1700),'solvency':part(0)},'famliEmployerSharePaid':False,
        'federalDepositSchedule':'MONTHLY','coloradoWithholdingFrequency':'QUARTERLY','denverOptEnabled':False},april
    # A new year without its own rate needs setup; last year's rate is not reused.
    assert sui('2027-01-08')['settings'] is None and sui('2027-01-08')['missing']==['CO_SUI_BASE_RATE','CO_SUI_SUPPORT_RATE','CO_SUI_SOLVENCY_RATE']
    # With no end date a notice covers the rest of its calendar year. One part alone leaves the others missing.
    rate({'effective_from':'2027-01-01','source':'Synthetic 2027 notice','base':16000});late=sui('2027-01-08');assert late['missing']==['CO_SUI_SUPPORT_RATE','CO_SUI_SOLVENCY_RATE'] and sui('2028-01-07')['missing'][0]=='CO_SUI_BASE_RATE'
    assert employer()['co_sui_rates'][0]['effective_to']=='2027-12-31'
    # A correction is a later row for the same dates, and only changes the parts it names.
    rate({**{k:v for k,v in year.items() if k not in('support','solvency')},'base':18100,'source':'Synthetic corrected notice'});rates=sui('2026-04-24')['settings']['coSuiRates'];assert rates['base']['ratePerMillion']==18100 and rates['support']['ratePerMillion']==1700
    run("delete from workforce.co_sui_rates;",error='Payroll records are permanent')
    # Settings have a start date. A later start leaves earlier paydays alone; before the first start everything is missing.
    save({**EMPLOYER,'effective_from':'2026-07-01','federal_deposit_schedule':'SEMIWEEKLY','denver_opt_enabled':True},2);assert sui('2026-06-30')['settings']['federalDepositSchedule']=='MONTHLY'
    assert sui('2026-07-01')['missing']==['DENVER_OPT_FREQUENCY'];save({**EMPLOYER,'effective_from':'2026-07-01','federal_deposit_schedule':'SEMIWEEKLY','denver_opt_enabled':True,'denver_opt_frequency':'QUARTERLY'},3)
    july=sui('2026-07-01');assert july['version']==4 and july['settings']['federalDepositSchedule']=='SEMIWEEKLY' and july['settings']['denverOptEnabled'] and july['denver_opt_frequency']=='QUARTERLY'
    assert sui('2025-12-31')['version']==0 and 'EIN' in sui('2025-12-31')['missing'] and employer()['settings']['effective_from']=='2026-07-01'
    done('the three unemployment rates and dated employer settings answer by payday, never carried into a new year')
    # Only pay managers read or write, and the audit entry names fields, never identifiers.
    for actor,message in ((B,'Assigned manager'),(C,'Assigned manager'),(E,'Active staff access required')):
        employer(actor,message);save(EMPLOYER,4,actor,message);rate(year,actor=actor,error=message)
    cmd('access',{'time_manager':True,'pay_manager':False},C);employer(C,'Assigned manager');cmd('access',{'time_manager':False,'pay_manager':False},C)
    assert employer(D)['settings']['co_ui_account']=='0000000-00-0'
    for role in ('anon','service_role'):
        for fn in ('payroll_employer_read()',f"payroll_employer_save({lit(EMPLOYER)},4)",f"payroll_employer_rate_save('{uuid.uuid4()}',{lit(year)})"): call(fn,A,role,'permission denied')
    logged=run("select string_agg(details::text,' ')from workforce.audit where action like'inhouse:employer%';")
    assert '"ein"' in logged and '000000000' not in logged and '0000000-00-0' not in logged and 'SYNTHETIC-1' not in logged,logged
    done('employer identifiers reach pay managers only and stay out of the audit log')

    # 2. Employee tax profiles.
    assert profile(B)['profile'] is None and on(B,'2026-04-24') is None
    def want(staff,w4,dr0004,signed,exempt=()): return {'staffId':staff,'w4':{**w4,'signedOn':signed},'dr0004':dr0004,'w4SignedOn':signed,'exemptFrom':list(exempt)}
    # A 2026 DR 0004: line 2 filled in, no tax credit line on that year's form.
    dr={'formYear':2026,'annualAllowanceCents':500000,'line2Blank':False,'taxCreditAllowanceCents':0,'extraCents':1000}
    key=str(uuid.uuid4());both={'effective_on':'2026-01-01','w4':W4,'dr0004':dr,'dr0004_signed_on':'2025-12-15','exempt_from':[]}
    forms(B,both,key);forms(B,both,key);forms(B,{**both,'effective_on':'2026-02-01'},key,error='already used');forms(C,both,key,error='already used')
    assert on(B,'2026-04-24')==want(B,W4,dr,'2025-12-15') and on(B,'2025-12-31') is None
    legacy={'version':'2019_OR_EARLIER','maritalStatus':'MARRIED','allowances':2,'extraCents':0,'exempt':False}
    forms(D,{'effective_on':'2026-01-01','w4':legacy,'w4_signed_on':'2019-03-01'});assert on(D,'2026-04-24')==want(D,legacy,None,'2019-03-01')
    for bad in ({**W4,'filingStatus':'SINGLE'},{**W4,'step3CreditsCents':-1},{**W4,'step3CreditsCents':10.5},{**W4,'ssn':'000-00-0000'},{k:v for k,v in W4.items() if k!='exempt'},
                {**legacy,'allowances':100},{**legacy,'maritalStatus':'SINGLE_OR_MFS'},{'version':'2030'},'W-4',[]):
        forms(B,{'effective_on':'2026-03-01','w4':{**bad,'signedOn':'2026-02-20'} if isinstance(bad,dict) else bad},error='Check the Form W-4')
    # The date a W-4 was signed or received is required, because an exempt W-4 lapses each February.
    unsigned={k:v for k,v in W4.items() if k!='signedOn'}
    for signed in (None,'someday','yesterday','infinity','2999-01-01'): forms(B,{'effective_on':'2026-03-01','w4':unsigned,'w4_signed_on':signed},error='Enter the date the Form W-4 was signed or received')
    forms(B,{'effective_on':'2026-03-01','w4':W4,'w4_signed_on':'2025-12-16'},error='Enter the date the Form W-4 was signed or received')
    for word in ('yesterday','infinity','epoch'): forms(B,{'effective_on':word,'exempt_from':[]},error='Choose the date')
    forms(B,{'effective_on':'2026-03-01','dr0004':dr,'dr0004_signed_on':'2999-01-01'},error='Check the date the DR 0004')
    run(f"insert into workforce.tax_forms(request_id,staff_id,kind,effective_on,content,saved_by)values('{uuid.uuid4()}','{B}','W4','2026-03-01','{json.dumps(W4)}','{A}');",error='check constraint')
    # DR 0004: form year required; line 2 blank is null and is not zero; the tax credit line exists from the 2027 form; nothing extra.
    for bad in ({**dr,'annualAllowanceCents':-5},{k:v for k,v in dr.items() if k!='formYear'},{**dr,'formYear':2021},{**dr,'formYear':'2026'},{**dr,'taxCreditAllowanceCents':100},
                {**dr,'annualAllowanceCents':None},{**dr,'annualAllowanceCents':0,'line2Blank':True},{**dr,'line2Blank':'no'},{**dr,'extraCents':1.5},{**dr,'other':1},
                {'formYear':2027,'extraCents':0},{'annualAllowanceCents':500000,'extraCents':1000},'DR 0004',[]):
        forms(B,{'effective_on':'2026-03-01','dr0004':bad},error='Check the Colorado DR 0004')
    forms(B,{'effective_on':'2026-03-01','exempt_from':['FICA']},error='Check the tax exemptions');forms(B,{'effective_on':'2026-03-01','exempt_from':['CO_SUI']},error='Check the tax exemptions');forms(B,{'effective_on':'2026-03-01','exempt_from':['BACKUP_WH']},error='Check the tax exemptions');forms(B,{'effective_on':'2026-03-01','exempt_from':['FUTA','FUTA']},error='Check the tax exemptions')
    forms(B,{'effective_on':'2026-03-01'},error='Nothing to save');forms(B,{'w4':W4},error='Choose the date');forms(B,{'effective_on':'2026-03-01','w4':W4,'other':1},error='Invalid request')
    forms(E,both,error='Staff member not found')
    run(f"insert into workforce.tax_forms(request_id,staff_id,kind,effective_on,content,signed_on,saved_by)values('{uuid.uuid4()}','{B}','W4','2026-03-01','{{}}','2026-02-20','{A}');",error='check constraint')
    done('W-4 (both versions, with its signed date) and DR 0004 (with its form year) are stored in the agreed shape and anything else is refused')
    # A later DR 0004 takes over from its date; the earlier one still answers for earlier paydays.
    # This one leaves line 2 blank: saved as null with line2Blank true, and the defaults are filled in. A typed zero stays zero.
    forms(B,{'effective_on':'2026-03-01','dr0004':{'formYear':2026,'annualAllowanceCents':None,'extraCents':0},'exempt_from':['FUTA']})
    later={'formYear':2026,'annualAllowanceCents':None,'line2Blank':True,'taxCreditAllowanceCents':0,'extraCents':0}
    assert on(B,'2026-02-28')['dr0004']==dr and on(B,'2026-03-01')['dr0004']==later and on(B,'2026-03-01')['exemptFrom']==['FUTA'] and on(B,'2026-02-28')['exemptFrom']==[]
    forms(C,{'effective_on':'2026-03-01','dr0004':{'formYear':2026,'annualAllowanceCents':0,'extraCents':0}})
    typed_zero=json.loads(run(f"select workforce.tax_form_on('{C}','DR0004','2026-03-01');"));assert typed_zero['annualAllowanceCents']==0 and typed_zero['line2Blank'] is False and typed_zero!=later
    # State rule: a new W-4 on June 1 without a new DR 0004 ends every DR 0004 then on file.
    newer={**unsigned,'filingStatus':'HEAD_OF_HOUSEHOLD','step4cExtraCents':2500}
    forms(B,{'effective_on':'2026-06-01','w4':newer,'w4_signed_on':'2026-05-20'})
    assert on(B,'2026-05-31')==want(B,W4,later,'2025-12-15',['FUTA'])
    assert on(B,'2026-06-01')==want(B,newer,None,'2026-05-20',['FUTA']) and on(B,'2026-12-31')['dr0004'] is None
    assert on(B,'2026-02-15')['dr0004']==dr and count(f"workforce.tax_forms where staff_id='{B}'and kind='DR0004'and ended_on='2026-06-01'")==2
    assert json.loads(run("select details from workforce.audit where action='inhouse:tax_profile'order by id desc limit 1;"))=={'effective_on':'2026-06-01','forms':['W4'],'dr0004_ended':2,'own':False}
    # A new W-4 with a new DR 0004 keeps state withholding going. The 2027 form has the line 3 tax credit allowance.
    credit={'formYear':2027,'annualAllowanceCents':1000000,'line2Blank':False,'taxCreditAllowanceCents':20000,'extraCents':500}
    forms(B,{'effective_on':'2026-09-01','w4':{**W4,'signedOn':'2026-08-25'},'dr0004':credit});assert on(B,'2026-09-01')==want(B,W4,credit,'2026-08-25',['FUTA']) and on(B,'2026-08-31')['dr0004'] is None
    done('forms take effect by date, a blank DR 0004 line 2 is not zero, and a new W-4 alone ends the DR 0004')
    form=run(f"select id from workforce.tax_forms where staff_id='{B}'and kind='W4'order by seq limit 1;")
    run(f"update workforce.tax_forms set content='{json.dumps(W4)}'where id='{form}';",error='Payroll records are permanent')
    run(f"update workforce.tax_forms set ended_on='2026-01-02',ended_by='{A}',effective_on='2025-01-01'where id='{form}';",error='Payroll records are permanent')
    run(f"delete from workforce.tax_forms where id='{form}';",error='Payroll records are permanent');run("truncate workforce.tax_forms;",error='Payroll records are permanent')
    run(f"update workforce.tax_forms set ended_on='2026-01-01',ended_by='{A}'where staff_id='{B}'and kind='DR0004'and ended_on is not null;",error='Payroll records are permanent')
    # Staff read their own forms; pay managers read and write everyone's.
    mine=profile(actor=B);assert mine['staff_id']==B and mine==profile(B,B) and len(mine['forms'])==8 and mine==profile(B,D)
    profile(D,B,'Assigned manager');profile(B,C,'Assigned manager');forms(B,both,actor=C,error='Assigned manager');profile(actor=E,error='Active staff access required')
    assert profile(actor=C)['profile'] is None and [f['kind'] for f in profile(actor=C)['forms']]==['DR0004']
    call('payroll_tax_profiles_read()',B,error='Assigned manager')
    listed={p['staff_id']:p['profile'] for p in call('payroll_tax_profiles_read()',D)};assert listed[C] is None and listed[A] is None and listed[D]['w4']=={**legacy,'signedOn':'2019-03-01'}
    for role in ('anon','service_role'):
        for fn in ('payroll_tax_profile_read()','payroll_tax_profiles_read()',f"payroll_tax_profile_save('{uuid.uuid4()}','{B}',{lit(both)})"): call(fn,A,role,'permission denied')
    done('staff read their own forms; pay managers read and write all; forms are permanent')

    # 3. Sensitive store: ciphertext in, last four digits out.
    before_audit=count('workforce.audit')
    ssn=secret(B,'SSN','0001');secret(B,'SSN','0001',id=ssn);secret(C,'SSN','0001',id=ssn,error='already used');secret(B,'SSN','0001',actor=D,id=ssn,error='already used');secret(D,'SSN','0004')
    # What looks like a typed number is refused before it can be stored or echoed.
    for kwargs in ({'cipher':'000000000'},{'cipher':'000-00-0000'},{'cipher':'0000000000000000000000000000'[:27]},{'cipher':'not base64 text at all, far too plain!'},{'nonce':'short'},{'key':'bad key'},{'last':'00001'},{'last':'abcd'}):
        args={'staff':B,'field':'SSN','last':'0001',**kwargs};secret(args.pop('staff'),args.pop('field'),args.pop('last'),error='Send encrypted text',**args)
    secret(B,'PASSPORT','0001',error='Invalid request');secret(E,'SSN','0001',error='Staff member not found')
    for field in ('BANK_ROUTING','BANK_ACCOUNT'): secret(B,field,'0001',error='together as one bank account')
    # Staff may file their own number, never a coworker's; an outsider or inactive account may file nothing.
    secret(D,'SSN','0001',actor=B,error='Assigned manager');secret(B,'SSN','0001',actor=E,error='Assigned manager')
    for role in ('anon','authenticated'): secret(B,'SSN','0001',role=role,error='permission denied')
    # Filing for someone else needs a two-step sign-in; filing one's own does not.
    for aal in (None,'aal1'): secret(B,'SSN','0001',aal=aal,error='Two-step sign-in required')
    # Filing your own number needs the second step too.
    for aal in (None,'aal1'): secret(C,'SSN','0006',actor=C,aal=aal,error='Two-step sign-in required')
    secret(C,'SSN','0006',actor=C)
    run(f"insert into workforce.sensitive_values(id,staff_id,field,ciphertext,nonce,key_id,last_four,written_by)values('{uuid.uuid4()}','{B}','SSN','000000000','{NONCE}','k','0001','{A}');",error='check constraint')
    done('only the service role writes, for a pay manager or the person themselves, and only ciphertext')

    # 4. Bank accounts. No wait is assumed: one must be chosen first.
    settings=call('payroll_safety_read()',A);assert settings=={'version':0,'bank_hold_days':None,'sensitive_retention_days':None,'two_step_required':True,'pending':None,'needs_setup':['BANK_HOLD_DAYS','SENSITIVE_RETENTION_DAYS']}
    bank(B,'0002','a',error='choose how many days a new bank account waits')
    call(f"payroll_safety_save({lit({'bank_hold_days':3})},0)",B,error='Assigned manager');call(f"payroll_safety_save({lit({'bank_hold_days':0})},0)",A,error='1 to 60 days')
    call(f"payroll_safety_save({lit({'require_two_step':False})},0)",A,error='Invalid request');safety_setup(3,30);call(f"payroll_safety_save({lit({'bank_hold_days':3})},0)",A,error='refresh before saving')
    for aal in (None,'aal1'): bank(B,'0002','a',actor=B,aal=aal,error='Two-step sign-in required')
    first=bank(B,'0002','a',actor=B);bank(B,'0002','a',actor=B,id=first);bank(B,'0002','b',actor=B,id=first,error='already used')
    bank(B,'0002','a',kind='CREDIT',error='checking or savings');bank(B,'0002','a',holder=None,error='checking or savings');bank(B,'0002','z',error='fingerprint');bank(D,'0002','a',actor=B,error='Assigned manager')
    bank(B,'0002','a',actor=A,aal=None,error='Two-step sign-in required')
    for role in ('anon','authenticated'): bank(B,'0002','a',role=role,error='permission denied')
    # New means unconfirmed and on hold. Neither pays anyone.
    assert state(first)=='UNCONFIRMED' and fetch(A,'PAYMENT_FILE',"['BANK_ACCOUNT']",f"['{B}']")==[]
    confirm(first,B,error='Someone else must confirm your bank account');confirm(first,C,error='Assigned manager');confirm(first,D,aal='aal1',error='Two-step sign-in required');confirm(str(uuid.uuid4()),D,error='Bank account not found')
    confirm(first,D);confirm(first,D);confirm(first,A,error='already decided');assert state(first)=='ON_HOLD' and fetch(A,'PAYMENT_FILE',"['BANK_ACCOUNT']",f"['{B}']")==[]
    age_account(first);assert state(first)=='IN_USE'
    got=fetch(A,'PAYMENT_FILE',"['BANK_ACCOUNT','BANK_ROUTING']",f"['{B}','{D}']")
    assert [(g['field'],g['account_id'],g['last_four'],g['account_type'],g['holder'],g['fingerprint']) for g in got]==[('BANK_ACCOUNT',first,'0002','CHECKING','CONSUMER','a'*64),('BANK_ROUTING',first,'0003','CHECKING','CONSUMER','a'*64)]
    # Changing it keeps the confirmed account in use until the new one is confirmed and its wait is over.
    second=bank(B,'0005','c',kind='SAVINGS',actor=A);assert (state(first),state(second))==('IN_USE','UNCONFIRMED');confirm(second,D);assert (state(first),state(second))==('IN_USE','ON_HOLD')
    age_account(second);assert (state(first),state(second))==('REPLACED','IN_USE') and fetch(A,'PAYMENT_FILE',"['BANK_ACCOUNT']",f"['{B}']")[0]['account_id']==second
    # The owner can refuse an account they did not add. A manager's own account needs the other manager.
    third=bank(B,'0007','d',actor=A);confirm(third,B,'REJECTED',aal='aal1',error='Two-step sign-in required');confirm(third,B,'REJECTED');assert state(third)=='REJECTED' and state(second)=='IN_USE'
    own=bank(D,'0008','e',actor=D);confirm(own,D,error='Someone else must confirm');confirm(own,A)
    # The person is told each time, and only they can read or clear it.
    notices=call('payroll_notices_read()',B);assert sorted(n['kind'] for n in notices)==['BANK_ACCOUNT_CHANGED']*3+['BANK_ACCOUNT_CONFIRMED']*2+['BANK_ACCOUNT_REJECTED'] and all(n['seen_at'] is None for n in notices)
    note=next(n for n in notices if n['subject_id']==second and n['kind']=='BANK_ACCOUNT_CHANGED');assert note['details']['by']=='Synthetic Admin' and note['details']['by_you'] is False and note['details']['last_four']=='0005'
    call(f"payroll_notice_seen('{note['id']}')",A,error='Record not found');call(f"payroll_notice_seen('{note['id']}')",B);call(f"payroll_notice_seen('{note['id']}')",B);assert sum(n['seen_at'] is not None for n in call('payroll_notices_read()',B))==1
    assert [a['account_id'] for a in accounts(actor=B)]==[third,second,first] and accounts(B,B)==accounts(actor=B) and accounts(actor=C)==[];accounts(D,B,'Assigned manager');accounts(actor=E,error='Active staff access required')
    assert 'fingerprint' not in json.dumps(accounts()) and CIPHER not in json.dumps(accounts())
    done('a new bank account is unconfirmed, needs another pay manager and a wait, and its owner is told')

    # Reads return last four digits, the latest value per field.
    seen=masked();assert {(v['staff_id'],v['field']):v['last_four'] for v in seen}=={(B,'SSN'):'0001',(B,'BANK_ACCOUNT'):'0007',(B,'BANK_ROUTING'):'0003',(C,'SSN'):'0006',(D,'SSN'):'0004',(D,'BANK_ACCOUNT'):'0008',(D,'BANK_ROUTING'):'0003'}
    assert all(set(v)=={'staff_id','field','last_four','written_at','erased'} and not v['erased'] for v in seen) and CIPHER not in json.dumps(seen)
    assert masked(B,B)==masked(actor=B) and len(masked(actor=B))==3;masked(D,B,'Assigned manager');masked(actor=E,error='Active staff access required')
    for role in ('anon','service_role'): call('payroll_sensitive_read()',A,role,'permission denied')
    done('pay managers and the person see last four digits only')
    # Ciphertext leaves only through the service role, for a pay manager, with a stated purpose, and every value is logged.
    logged=count('workforce.sensitive_access_log');assert logged==3
    fetch(D,'CO_W2',"['SSN']",f"['{B}','{D}','{A}']",approval=allow_export('CO_W2','2026',actor=D,by=A));assert count('workforce.sensitive_access_log')==logged+2
    fetch(B,'PAYMENT_FILE',"['SSN']",f"['{B}']",error='Assigned manager');fetch(E,'PAYMENT_FILE',"['SSN']",f"['{B}']",error='Assigned manager')
    for aal in (None,'aal1'): fetch(A,'PAYMENT_FILE',"['SSN']",f"['{B}']",aal=aal,error='Two-step sign-in required')
    fetch(A,'because',"['SSN']",f"['{B}']",error='Invalid request');fetch(A,'PAYMENT_FILE',"['PIN']",f"['{B}']",error='Invalid request');fetch(A,'PAYMENT_FILE',"['SSN']","[]",error='Invalid request')
    for role in ('anon','authenticated'): fetch(A,'PAYMENT_FILE',"['SSN']",f"['{B}']",role=role,error='permission denied')
    assert count('workforce.sensitive_access_log')==logged+2
    for table in ('sensitive_values','bank_accounts','bank_account_decisions','staff_notices','sensitive_access_log'):
        run(f"update workforce.{table} set staff_id='{C}';",error='Payroll records are permanent');run(f"delete from workforce.{table};",error='Payroll records are permanent')
        run(f"truncate workforce.{table} cascade;",error='Payroll records are permanent')
    run(f"update workforce.bank_accounts set hold_until='2020-01-01'where id='{own}';",error='Payroll records are permanent')
    done('ciphertext is fetched by the service role only, and each value handed out is logged')

    # 5. Disposal: only for someone who has left, only after the chosen time, and the last four digits stay.
    erase(B,error='still works here');run(f"update public.profiles set is_active=false where id='{B}';");erase(B,B,'Active staff');erase(B,C,'Assigned manager');erase(B,aal='aal1',error='Two-step sign-in required')
    erase(B,error='These numbers must be kept until')
    run(f"set session_replication_role=replica;update workforce.sensitive_values set written_at=written_at-interval'31 days' where staff_id='{B}';")
    held=count(f"workforce.sensitive_values where staff_id='{B}'");assert held==7 and erase(B)=={'staff_id':B,'erased':7} and erase(B)=={'staff_id':B,'erased':0}
    assert count(f"workforce.sensitive_values where staff_id='{B}'and num_nonnulls(ciphertext,nonce,key_id)=0 and last_four is not null and erased_by='{A}'")==7 and count(f"workforce.bank_accounts where staff_id='{B}'and fingerprint is null")==3
    assert fetch(A,'CO_W2',"['SSN','BANK_ACCOUNT','BANK_ROUTING']",f"['{B}']",approval=allow_export('CO_W2','2026'))==[] and all(v['erased'] for v in masked(B)) and state(second)=='ERASED'
    run(f"update workforce.sensitive_values set ciphertext='{CIPHER}'where id='{ssn}';",error='Payroll records are permanent')
    assert count("workforce.audit where action='inhouse:sensitive_erase'")==1;run(f"update public.profiles set is_active=true where id='{B}';")
    done('numbers of someone who left are erased after the chosen time, leaving the last four digits and an audit row')

    # Nothing that was sent reaches the audit log or the receipts.
    trail=json.loads(run(f"select jsonb_agg(to_jsonb(a))from(select * from workforce.audit order by id desc limit {count('workforce.audit')-before_audit})a;"))
    assert {t['action'] for t in trail}=={'inhouse:'+x for x in ('sensitive_write','sensitive_fetch','sensitive_erase','bank_account_write','bank_account_decide','safety_settings','safety_decide','export_request','export_decide')}
    dump=run("select string_agg(to_jsonb(a)::text,' ')from workforce.audit a;")+run("select coalesce(string_agg(to_jsonb(r)::text,' '),'')from workforce.mutation_receipts r;")
    for value in (CIPHER,NONCE,NONCE2,'synthetic-key-1','"0001"','"0005"','last_four','a'*64,'c'*64): assert value not in dump,value
    done('no sensitive payload reaches the audit log or receipts')

    # 6. Two-step sign-in: required unless the database owner switches it off for this environment.
    for actor,fn in ((A,f"payroll_employer_save({lit(EMPLOYER)},4)"),(A,f"payroll_employer_rate_save('{uuid.uuid4()}',{lit(RATES)})"),(A,f"payroll_tax_profile_save('{uuid.uuid4()}','{B}',{lit(both)})"),(A,f"payroll_safety_save({lit({})},1)")):
        for aal in ('aal1',None,'AAL2'): call(fn,actor,error='Two-step sign-in required',aal=aal)
    run('update workforce.inhouse_settings set require_two_step=false;');assert call('payroll_safety_read()',A)['two_step_required'] is False
    call(f"payroll_safety_save({lit({'bank_hold_days':3,'sensitive_retention_days':30})},1)",A,aal='aal1');call("payroll_safety_decide(2,'APPROVED')",D,aal='aal1');assert run('select require_two_step from workforce.inhouse_settings;')=='f'
    run('update workforce.inhouse_settings set require_two_step=true;');call(f"payroll_safety_save({lit({})},2)",A,aal='aal1',error='Two-step sign-in required')
    done('settings, forms and numbers need a two-step sign-in, and only the database owner can switch that off')

    # Direct table access is closed to every app role.
    for table in ('inhouse_settings','employer_tax_versions','co_sui_rates','tax_forms','sensitive_values','bank_accounts','bank_account_decisions','staff_notices','sensitive_access_log'):
        for role in ROLES: run(f'select * from workforce.{table};',A,role,'permission denied')
        assert run(f"select relrowsecurity from pg_class where oid='workforce.{table}'::regclass;")=='t'
        assert count(f"pg_policies where schemaname='workforce'and tablename='{table}'")==0
    for fn in ("workforce.employer_tax_on('2026-04-24')",f"workforce.tax_profile_on('{B}','2026-04-24')","workforce.inhouse_lock()","workforce.require_two_step('aal2')",f"workforce.bank_account_on('{B}','2026-04-24')"): run(f'select {fn};',A,'authenticated','permission denied')
    done('private tables, no policies, no direct grants')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
