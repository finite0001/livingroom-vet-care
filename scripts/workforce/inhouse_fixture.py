#!/usr/bin/env python3
"""Shared setup for the in-house payroll checks. Synthetic people, identifiers and amounts only. Not a check itself.
Set PAYROLL_SHAPES to a folder to keep each service answer, so the server's own shape checks can be run on it."""
import json
import os
import uuid
from harness import A,B,C,cmd,run
D='44444444-4444-4444-8444-444444444444'  # Synthetic second pay manager, paid hourly
E='55555555-5555-4555-8555-555555555555'  # Synthetic outside auditor: an account with no staff profile
ROLES=('anon','authenticated','service_role')
def lit(value): return "'"+json.dumps(value).replace("'","''")+"'::jsonb"
def txt(value): return 'null' if value is None else "'"+str(value).replace("'","''")+"'"
def call(expr,actor=None,role='authenticated',error=None,aal='aal2'):
    """Run one public RPC and decode its JSON answer."""
    out=run(f'select public.{expr};',actor,role,error,aal);return json.loads(out) if out else None
def rpc(name,action,data,id=None,actor=A,error=None,aal='aal2'):
    identity=id or str(uuid.uuid4());call(f"{name}('{action}','{identity}',{lit(data)})",actor,error=error,aal=aal);return identity
def pay(*a,**k): return rpc('payroll_command',*a,**k)
def people(*a,**k): return rpc('people_command',*a,**k)
def people_setup():
    """A: owner, administrator, time and pay manager. D: pay manager, hourly. B: hourly. C: staff with no pay set up."""
    run(f"insert into public.profiles values('{D}','Synthetic Second',true,false);update public.profiles set full_name='Synthetic Admin'where id='{A}';"
        f"update public.profiles set full_name='Synthetic Employee'where id='{B}';update public.profiles set full_name='Synthetic Other'where id='{C}';")
    cmd('access',{'time_manager':True,'pay_manager':True},A);cmd('access',{'time_manager':False,'pay_manager':True},D)
    cmd('settings',{'version':1,'workweek_start':0,'weekly_hours':40,'daily_hours':12,'auto_close_hours':None,'late_grace_minutes':None,'payroll_provider':None})
    run(f"insert into workforce.employment_types(staff_id,effective_from,kind)values('{A}','2026-01-01','OWNER'),('{B}','2026-01-01','HOURLY'),('{D}','2026-01-01','HOURLY');")
    people('rate',{'staff_id':B,'effective_on':'2026-01-01','amount_cents':2500,'basis':'HOURLY','reason':'Synthetic opening rate'})
    people('rate',{'staff_id':D,'effective_on':'2026-01-01','amount_cents':3000,'basis':'HOURLY','reason':'Synthetic opening rate'})
def frozen(starts,ends,payday,shifts,by=A):
    """Close a period with 8-hour shifts ({staff: [days]}), choose its payday and freeze version 1. Returns (period, run, hash)."""
    p=rpc('workforce_command','period',{'starts_on':starts,'ends_on':ends})
    for staff,days in shifts.items():
        for day in days: run(f"insert into public.time_entries(staff_id,clock_in_at,clock_out_at)values('{staff}','{day}T15:00Z','{day}T23:00Z');")
        cmd('submit_time',{},p,staff);cmd('approve_time',{'staff_id':staff},p)
    cmd('close_period',{},p);pay('payday',{'payday':payday,'version':0},p)
    r=pay('freeze',{'period_id':p,'version':0,'reason':''},actor=by)
    return p,r,run(f"select content_hash from workforce.payroll_runs where id='{r}';")
EMPLOYER={'effective_from':'2026-01-01','co_withholding_frequency':'QUARTERLY','denver_opt_enabled':False,'denver_opt_frequency':None,'federal_deposit_schedule':'MONTHLY','pay_periods_per_year':26,'famli_employer_share_paid':False,'ein':'000000000',
          'co_withholding_account':'00000000','co_ui_account':'0000000-00-0','co_famli_account':'SYNTHETIC-1','reason':'Synthetic setup'}
W4={'version':'2020_OR_LATER','filingStatus':'SINGLE_OR_MFS','step2Checkbox':False,'step3CreditsCents':0,'step4aOtherIncomeCents':0,'step4bDeductionsCents':0,'step4cExtraCents':0,'exempt':False,'signedOn':'2025-12-15'}
RATES={'effective_from':'2026-01-01','effective_to':'2026-12-31','source':'Synthetic rate notice','base':15300,'support':1700,'solvency':0}
def employer_setup():
    """Synthetic employer setup and a 2026 unemployment rate."""
    version=call('payroll_employer_read()',A)['version']
    call(f"payroll_employer_save({lit(EMPLOYER)},{version})",A)
    call(f"payroll_employer_rate_save('{uuid.uuid4()}',{lit(RATES)})",A)
def deductions(staff,lines=(),starts='2026-01-01',actor=None,id=None,error=None,aal='aal2',reason='Synthetic deductions'):
    """Save one person's whole set of regular deductions, by a pay manager who is not that person."""
    identity=id or str(uuid.uuid4());out=call(f"payroll_deductions_save('{identity}','{staff}',{lit({'effective_from':starts,'lines':list(lines),'reason':reason})})",actor or(D if staff==A else A),error=error,aal=aal)
    return identity,out
def w4_setup(*staff):
    """A synthetic W-4 for each person, in effect all of 2026, and an answer of "none" for regular deductions."""
    for s in staff:
        call(f"payroll_tax_profile_save('{uuid.uuid4()}','{s}',{lit({'effective_on':'2026-01-01','w4':W4})})",A);deductions(s)
EE=('FIT','SS_EE','MED_EE','ADDL_MED','CO_SIT','CO_FAMLI_EE','DEN_OPT_EE')
ER=('SS_ER','MED_ER','FUTA','CO_SUI_BASE','CO_SUI_SUPPORT','CO_SUI_SOLVENCY','CO_FAMLI_ER','DEN_OPT_ER')
AGENCY={'FIT':'IRS_941','SS_EE':'IRS_941','SS_ER':'IRS_941','MED_EE':'IRS_941','MED_ER':'IRS_941','ADDL_MED':'IRS_941','FUTA':'IRS_940','CO_SIT':'CO_DOR','CO_SUI_BASE':'CO_UI','CO_SUI_SUPPORT':'CO_UI','CO_SUI_SOLVENCY':'CO_UI','DEN_OPT_EE':'DENVER_OPT','DEN_OPT_ER':'DENVER_OPT','BACKUP_WH':'IRS_945','CO_FAMLI_EE':'CO_FAMLI','CO_FAMLI_ER':'CO_FAMLI'}
def stub(run_id,staff,payday,starts,ends,gross,taxes,reimbursement=0,deductions=()):
    """A contract-shaped Paystub. taxes: {code: cents}; those lines use gross as their taxable wages, every other code is zero. Made-up amounts, not a tax calculation."""
    lines=lambda codes:[{'code':c,'taxableWagesCents':gross if c in taxes else 0,'cents':taxes.get(c,0)} for c in codes]
    ded=[{'kind':'OTHER_POSTTAX','label':label,'cents':cents,'lowers':[]} for label,cents in deductions]
    net=gross-sum(v for c,v in taxes.items() if c in EE)-sum(d['cents'] for d in ded)+reimbursement
    return {'stubId':str(uuid.uuid4()),'runId':run_id,'staffId':staff,'payday':payday,'periodStart':starts,'periodEnd':ends,
            'earnings':[{'kind':'REGULAR','hours':gross/2500,'cents':gross}],'grossCents':gross,'deductions':ded,'employeeTaxes':lines(EE),'employerTaxes':lines(ER),
            'reimbursementCents':reimbursement,'netCents':net,'tablesVersion':'SYNTHETIC-1','warnings':[]}
def period_end(agency,payday):
    """The return period: the year for the yearly returns, otherwise the quarter."""
    year,month=payday[:4],int(payday[5:7]);return year+('-12-31' if agency in('IRS_940','IRS_945') else ('-03-31','-06-30','-09-30','-12-31')[(month-1)//3])
def liabilities(run_id,payday,stubs):
    """Contract-shaped Liability rows that equal the tax lines on the given stubs."""
    owed={}
    for s in stubs:
        for t in s['employeeTaxes']+s['employerTaxes']: owed.setdefault(AGENCY[t['code']],{}).setdefault(t['code'],0);owed[AGENCY[t['code']]][t['code']]+=t['cents']
    return [{'runId':run_id,'payday':payday,'agency':agency,'returnPeriodEnd':period_end(agency,payday),'lines':[{'code':c,'cents':v} for c,v in sorted(lines.items())],'cents':sum(lines.values())} for agency,lines in sorted(owed.items()) if any(lines.values())]
TAXES={'FIT':2000,'SS_EE':1240,'MED_EE':290,'CO_SIT':800,'CO_FAMLI_EE':90,'SS_ER':1240,'MED_ER':290,'FUTA':120,'CO_SUI_BASE':300,'CO_SUI_SUPPORT':40}
TABLES={str(y):'SYNTHETIC-1' for y in(2025,2026,2027,2028)}  # What harness.sign_tax_year signs
def basis(run_id): return run(f"select workforce.ytd_basis('{run_id}');")
def write_stubs(run_id,stubs,owed,actor=A,role='service_role',error=None,aal='aal2',basis_=True,tables=TABLES,later=None):
    """basis_: True for the paychecks on file now, None for none, or the text to send."""
    return call(f"payroll_stubs_write('{actor}','{run_id}',{lit(stubs)},{lit(owed)},{txt(aal)},{txt(basis(run_id) if basis_ is True else basis_)},{'null' if tables is None else lit(tables)},{'null' if later is None else lit(later)})",None,role,error)
CIPHER='U1lOVEhFVElDLUNJUEhFUlRFWFQtMDAwMQ=='  # Synthetic stand-ins for encrypted values: base64 text that decrypts to nothing
NONCE='AAAAAAAAAAAAAAAA';NONCE2='BBBBBBBBBBBBBBBB'
def safety_setup(hold=3,keep=30,decide=True):
    """Synthetic waits, saved by one manager and approved by another: a new bank account waits `hold` days, numbers are kept `keep` days."""
    version=call('payroll_safety_read()',A)['version'];call(f"payroll_safety_save({lit({'bank_hold_days':hold,'sensitive_retention_days':keep})},{version})",A)
    if decide: call(f"payroll_safety_decide({version+1},'APPROVED')",D)
    return version+1
def bank(staff,last,print_,actor=None,id=None,kind='CHECKING',holder='CONSUMER',nonces=(NONCE,NONCE2),aal='aal2',role='service_role',error=None):
    """File one synthetic bank account, by its owner when that is a staff member. print_: one hex digit repeated as the fingerprint."""
    identity=id or str(uuid.uuid4());actor=actor or(staff if staff in(A,B,C,D) else A)
    call(f"payroll_bank_account_write('{identity}','{actor}','{staff}',{txt(kind)},{txt(holder)},'{print_*64}','synthetic-key-1','{CIPHER}','{nonces[0]}','0003','{CIPHER}','{nonces[1]}','{last}',{txt(aal)})",None,role,error);return identity
def confirm(account,actor=None,decision='CONFIRMED',error=None,aal='aal2'):
    """By default A, or D when A entered or owns the account."""
    actor=actor or(D if run(f"select '{A}'::uuid in(staff_id,written_by)from workforce.bank_accounts where id='{account}';")=='t' else A)
    return call(f"payroll_bank_account_decide('{account}','{decision}')",actor,error=error,aal=aal)
def age_account(account,days=30):
    """Move an account's hold into the past, as the database owner with triggers off."""
    run(f"set session_replication_role=replica;update workforce.bank_accounts set hold_until=hold_until-{days} where id='{account}';")
def backdate(run_id,day,files=True):
    """Move a run's approval, and its files, to noon on an earlier day, as the database owner with triggers off."""
    at=f"'{day}T12:00-07:00'"
    run(f"set session_replication_role=replica;update workforce.payroll_approvals set approved_at={at} where run_id='{run_id}';"+(f"update workforce.payroll_files set created_at={at} where run_id='{run_id}';"if files else''))
def service(expr,error=None,save=None):
    """One service-role RPC, optionally keeping its answer in the PAYROLL_SHAPES folder."""
    out=call(expr,None,'service_role',error)
    if save and os.environ.get('PAYROLL_SHAPES'): open(os.path.join(os.environ['PAYROLL_SHAPES'],save+'.json'),'w').write(json.dumps(out))
    return out
def special(kind,data,actor=A,error=None,id=None,aal='aal2',later=True):
    """Freeze one run that is not a regular one."""
    identity=id or str(uuid.uuid4())
    # The server works out the later paychecks again and says which. later=None leaves that out.
    if kind=='FIX_MISTAKE'and later and 'recalculatedStubIds' not in data['request']:
        first=[r['originalStubId'] for r in data['request'].get('records',[]) if 'originalStubId' in r]
        known=json.loads(run(f"select coalesce(jsonb_agg(s.id),'[]')from workforce.paystubs s where exists(select 1 from workforce.paystubs o where o.id=any(array[{','.join(txt(x) for x in first)}]::uuid[])and o.staff_id=s.staff_id and o.payday_year=s.payday_year and s.payday>=o.payday and s.id<>o.id)and not workforce.superseded(s.run_id);"))
        data={**data,'request':{**data['request'],'recalculatedStubIds':known}}
    # Finished paystubs come only from the server's own plan.
    if kind in('FIX_MISTAKE','EXTERNAL_PAY'): call(f"payroll_plan_freeze('{identity}','{actor}','{kind}',{lit(data)},{txt(aal)})",None,'service_role',error)
    else: call(f"payroll_special_freeze('{identity}','{kind}',{lit(data)})",actor,error=error,aal=aal)
    return identity
def allow_export(kind,period,draft=False,actor=A,by=D):
    """Ask for one wage file and have a second person approve it, unless an approval is waiting to be used."""
    if service(f"payroll_export_approval_read('{actor}','{kind}','{period}',{str(draft).lower()},'aal2')"): return None
    asked=str(uuid.uuid4());call(f"payroll_export_request('{asked}','{kind}','{period}',{str(draft).lower()},'Synthetic')",actor);call(f"payroll_export_decide('{asked}','APPROVED')",by);return asked
def approve_run(run_id,actor=D,error=None):
    return call(f"payroll_approve('{run_id}','{run(f"select content_hash from workforce.payroll_runs where id='{run_id}';")}')",actor,error=error)
