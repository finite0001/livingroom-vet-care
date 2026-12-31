#!/usr/bin/env python3
"""Every payroll function answers a caller without access with the access refusal, even when nothing else was filled in; and none of ours
updates or deletes without a WHERE, which the API refuses. Synthetic, disposable PostgreSQL."""
import json
import re
from harness import A,C,run,start,stop
from inhouse_fixture import E,people_setup
checks=[];done=checks.append
# What any employee may call about themselves. Everything else needs access.
OWN={'payroll_read','payroll_my_address_save','payroll_notices_read','payroll_notice_seen','payroll_rate_requests_read','payroll_waiting_for_me'}
# The server's own jobs: nobody is signed in, and only the service role may call them.
JOBS={'payroll_audit_day','payroll_audit_anchor_record','payroll_audit_verify','payroll_sensitive_rotation_read','payroll_sensitive_rotation_write','payroll_law_findings_write'}
# What a manager may still change with only a password: everyday work about hours, leave and people that shows and sets no pay. The parts of
# these that do touch pay ask for the second step themselves (verify_inhouse_two_step.py). No payroll or auditor function is here. Any other
# function that writes fails this test; add one only with its reason.
PASSWORD_ONLY={
    'workforce_command',                                                  # shifts, hours, leave requests and pay periods; who may manage time and pay asks
    'workforce_break_command',                                            # meal and rest breaks
    'workforce_time_rules_command',                                       # workday and overtime rules; employment type asks
    'workforce_sick_command','workforce_sick_toggle','workforce_sick_run',# sick leave rules and running them; the payout of a leaver asks
    'workforce_pto_command','workforce_pto_toggle','workforce_pto_run',   # PTO rules and running them; a payout asks
    'workforce_toggle_jobs','workforce_run_jobs',                         # the older monthly leave job
    'people_command',                                                     # benefit forms and reviews; rates, bonuses and pay summaries ask
}
def attempt(sql,actor,role,aal='aal2'):
    """The error code of one call, or OK."""
    return run(f"create function pg_temp.attempt()returns text language plpgsql as $t$begin execute {sql};return'OK';exception when others then return sqlstate||' '||sqlerrm;end$t$;select pg_temp.attempt();",actor,role,aal=aal)
try:
    start();people_setup()
    found=json.loads(run("select jsonb_agg(jsonb_build_object('name',p.proname,'writes',p.provolatile='v','args',(select coalesce(jsonb_agg(jsonb_build_array(coalesce(p.proargnames[n],''),format_type(t,null))order by n),'[]')from unnest(p.proargtypes::oid[])with ordinality z(t,n)),'staff',has_function_privilege('authenticated',p.oid,'execute'),'pay',p.proname like'payroll\\_%'or p.proname like'auditor\\_%','service',has_function_privilege('service_role',p.oid,'execute'))order by p.proname)from pg_proc p where p.pronamespace='public'::regnamespace and(p.proname like'payroll\\_%'or p.proname like'auditor\\_%'or p.proname like'people\\_%'or p.proname like'workforce\\_%');"));every=[f for f in found if f['staff'] or f['service']];found=[f for f in found if f['pay']]
    assert len(found)>60;wrong=[];run("grant temporary on database clinic to public;")
    for f in found:
        assert not(f['staff'] and f['service']),f
        for who in (C,E):
            # Without a name, these reads answer about the caller. With someone else's, they need access too.
            other=f['name'].endswith('_read')or f['name']=='payroll_ytd'
            given=[("'"+who+"'" if n=='p_actor' else "'aal2'" if n=='p_aal' else "'"+A+"'" if n=='p_staff'and other else 'null')+'::'+t for n,t in f['args']]
            sql="'select public."+f['name']+'('+','.join(given).replace("'","''")+")'"
            got=attempt(sql,who if f['staff'] else None,'authenticated' if f['staff'] else 'service_role')
            if f['name'] in JOBS or (who==C and f['name'] in OWN): continue
            if not got.startswith('42501'): wrong.append((f['name'],'staff' if who==C else 'outsider',got[:160]))
    assert not wrong,'\n'.join(map(str,wrong))
    done(f'{len(found)-len(JOBS)} payroll functions refuse a caller without access before they look at anything else, apart from what staff ask about themselves')

    # Whatever can write asks a manager for the second step before anything else. A function that cannot write says so itself (stable).
    open_=set()
    for f in every:
        if not f['writes'] or f['name'] in JOBS: continue
        given=[("'"+A+"'" if n=='p_actor' else "'aal1'" if n=='p_aal' else 'null')+'::'+t for n,t in f['args']]
        got=attempt("'select public."+f['name']+'('+','.join(given).replace("'","''")+")'",A if f['staff'] else None,'authenticated' if f['staff'] else 'service_role','aal1')
        # Auditor functions refuse staff altogether, a manager too.
        if not got.startswith(('42501 Two-step sign-in required','42501 Auditor access is separate from staff access')): open_.add((f['name'],got[:160]))
    assert {n for n,_ in open_}==PASSWORD_ONLY,sorted(open_)
    done(f"{sum(f['writes'] and f['name'] not in JOBS for f in every)-len(PASSWORD_ONLY)} functions that write need the second step; {len(PASSWORD_ONLY)} about hours, leave and people do not")

    # Read from the functions themselves, so that one nobody calls here is found too.
    for name,body in json.loads(run("select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text,p.prosrc))from pg_proc p where p.pronamespace in('public'::regnamespace,'workforce'::regnamespace)and p.prokind='f'and p.prolang in(select oid from pg_language where lanname in('plpgsql','sql'));")):
        body=re.sub(r"'(?:[^']|'')*'","''",re.sub(r'--[^\n]*','',body))
        for part in body.split(';'):
            for m in re.finditer(r'(?<!do )\bupdate\s+(?:only\s+)?[\w.]+\s+(?:(?:as\s+)?\w+\s+)?set\b|\bdelete\s+from\b',part,re.I):
                if not re.search(r'\bwhere\b',part[m.end():],re.I): wrong.append((name,part[m.start():][:120]))
    assert not wrong,'\n'.join(map(str,wrong))
    run('update workforce.settings set version=version;',A,'service_role',error='permission denied');run("grant usage on schema workforce to service_role;grant select,update on workforce.settings to service_role;");run('update workforce.settings set version=version;',None,'service_role',error='UPDATE requires a WHERE clause')
    done('no function updates or deletes without a WHERE, and these checks run with the same refusal the API has')
    print(json.dumps({'passed':True,'checks':checks,'hostedWrites':0}))
finally:
    stop()
