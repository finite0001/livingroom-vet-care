#!/usr/bin/env python3
"""Provider code settings against a disposable database. Synthetic values only."""
import json
from harness import A,B,cmd,run,start,stop
def save(codes,version,provider='Auris',actor=A,error=None):
    payload=json.dumps(codes).replace("'","''")
    out=run(f"select public.payroll_codes_save('{provider}','{payload}'::jsonb,{version});",actor,'authenticated',error)
    return json.loads(out) if out else None
def read(actor=A,error=None):
    out=run('select public.payroll_codes_read();',actor,'authenticated',error);return json.loads(out) if out else None
def provider(name): run(f"update workforce.settings set payroll_provider={name};")
checks=[]
try:
    start()
    cmd('access',{'time_manager':False,'pay_manager':True},A)
    provider('null');assert read()=={'provider':None,'codes':{},'version':0}
    save({'legal':'TEST'},0,error='Payroll provider needs setup')
    provider("' Auris '");assert read()=={'provider':'auris','codes':{},'version':0}
    checks.append('nothing is set by default')
    first={'legal':'TEST','sick_hours':'E_Sick_Hours'}
    assert save(first,0)=={'provider':'auris','codes':first,'version':1}
    save(first,0,error='Provider setup changed');save(first,9,error='Provider setup changed')
    assert save({'legal':'TEST'},1)=={'provider':'auris','codes':{'legal':'TEST'},'version':2}
    save(first,2,provider='Gusto',error='Payroll provider changed')
    checks.append('versioned saves replace the whole set')
    for bad in ({'legal':''},{'legal':' x'},{'legal':5},{'legal':'x'*101},{'Legal!':'x'},{'legal':'a\tb'}): save(bad,2,error='Use names of 1 to 100')
    save([],2,error='Invalid request');save({'legal':'123-45-6789'},2,error='Social Security number')
    assert read()['version']==2
    checks.append('invalid names and Social Security numbers are refused')
    provider("'Other'");assert read()=={'provider':'other','codes':{},'version':0}
    provider("'Auris'");assert read()['codes']=={'legal':'TEST'}
    checks.append('each provider keeps its own codes')
    read(B,error='Assigned manager');save(first,2,actor=B,error='Assigned manager')
    for role in ('anon','authenticated','service_role'): run('select * from workforce.payroll_codes;',A,role,'permission denied')
    for role in ('anon','service_role'): run('select public.payroll_codes_read();',A,role,'permission denied')
    assert run("select relrowsecurity from pg_class where oid='workforce.payroll_codes'::regclass;")=='t'
    assert run("select count(*)from workforce.audit where action='payroll:codes';")=='2'
    checks.append('pay managers only, with an audit entry for each save')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
