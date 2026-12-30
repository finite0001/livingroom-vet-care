-- In-house payroll, part 2: each person's withholding forms, by the date they take effect.
-- The stored JSON is the shape in supabase/functions/_shared/payroll/contract.ts (W4Current, W4Legacy, Dr0004, TaxCode[]).
-- Nothing is edited: a later form replaces an earlier one from its own date, and the earlier one stays for the paydays it covered.
-- Colorado rule: a new federal W-4 handed in without a new DR 0004 ends the DR 0004 on file.
-- DR 0004 is stored with its form year because the lines changed: line 3 is a tax credit allowance on the 2027 form and was
-- extra withholding before. Line 2 left blank is stored as null with line2Blank true; that is not the same as a typed zero.
-- A W-4 holds the date it was signed or received (signedOn), because an "exempt" W-4 lapses each February. The signed_on column
-- repeats it and cannot differ.
-- A person may file their own W-4 and DR 0004. It starts after the last payday already frozen for them, so a frozen payroll never changes.
-- They may claim exemption from federal and Colorado income tax. Any other exemption is a matter of law and is entered by a pay manager.
-- Runs after 20261224180500 (employer tax settings).
begin;

-- The contract's AGENCY_OF. Null for anything that is not a tax code.
create function workforce.tax_agency(p_code text)returns text language sql immutable set search_path=pg_catalog as $$
 select case when p_code in('FIT','SS_EE','SS_ER','MED_EE','MED_ER','ADDL_MED')then'IRS_941'when p_code='FUTA'then'IRS_940'when p_code='BACKUP_WH'then'IRS_945'when p_code='CO_SIT'then'CO_DOR'
  when p_code in('CO_SUI_BASE','CO_SUI_SUPPORT','CO_SUI_SOLVENCY')then'CO_UI'when p_code in('CO_FAMLI_EE','CO_FAMLI_ER')then'CO_FAMLI'when p_code in('DEN_OPT_EE','DEN_OPT_ER')then'DENVER_OPT'end$$;
create function workforce.valid_tax_form(p_kind text,c jsonb)returns boolean language plpgsql immutable set search_path=pg_catalog as $$
declare n integer;begin
 if p_kind is null or c is null then return false;end if;
 if p_kind='EXEMPT_FROM'then
  if jsonb_typeof(c)<>'array'then return false;end if;
  -- Any code that can be on a paystub. Backup withholding never is.
  if exists(select 1 from jsonb_array_elements(c)e where jsonb_typeof(e)<>'string'or workforce.tax_agency(e#>>'{}')is null or e#>>'{}'='BACKUP_WH')then return false;end if;
  return(select count(*)=count(distinct e)from jsonb_array_elements_text(c)e);
 end if;
 if jsonb_typeof(c)<>'object'then return false;end if;
 select count(*)into n from jsonb_object_keys(c);
 if p_kind='DR0004'then
  if n<>5 or not c?&array['formYear','annualAllowanceCents','line2Blank','taxCreditAllowanceCents','extraCents']or jsonb_typeof(c->'line2Blank')<>'boolean'
   or not workforce.is_cents(c->'formYear',2022)or not workforce.is_cents(c->'taxCreditAllowanceCents')or not workforce.is_cents(c->'extraCents')then return false;end if;
  if(c->>'formYear')::bigint>2100 or((c->>'formYear')::bigint<2027 and(c->>'taxCreditAllowanceCents')::bigint<>0)then return false;end if;
  -- Blank and a number are different answers, and the flag must agree with which one was given.
  if(c->>'line2Blank')::boolean then return c->'annualAllowanceCents'='null'::jsonb;end if;
  return workforce.is_cents(c->'annualAllowanceCents');
 elsif p_kind<>'W4'or jsonb_typeof(c->'exempt')is distinct from'boolean'or jsonb_typeof(c->'signedOn')is distinct from'string'or not workforce.is_day(c->>'signedOn')then return false;
 elsif c->>'version'='2020_OR_LATER'then
  return n=9 and coalesce(c->>'filingStatus'in('SINGLE_OR_MFS','MARRIED_JOINT','HEAD_OF_HOUSEHOLD'),false)and jsonb_typeof(c->'step2Checkbox')is not distinct from'boolean'
   and workforce.is_cents(c->'step3CreditsCents')and workforce.is_cents(c->'step4aOtherIncomeCents')and workforce.is_cents(c->'step4bDeductionsCents')and workforce.is_cents(c->'step4cExtraCents');
 elsif c->>'version'='2019_OR_EARLIER'then
  if n<>6 or not coalesce(c->>'maritalStatus'in('SINGLE','MARRIED'),false)or not workforce.is_cents(c->'allowances')or not workforce.is_cents(c->'extraCents')then return false;end if;
  return(c->>'allowances')::bigint<=99;
 end if;
 return false;end$$;

create table workforce.tax_forms(
 id uuid primary key default gen_random_uuid(),request_id uuid not null,staff_id uuid not null references public.profiles(id),
 kind text not null check(kind in('W4','DR0004','EXEMPT_FROM')),effective_on date not null,content jsonb not null,
 signed_on date,ended_on date,ended_by uuid,saved_by uuid not null,saved_at timestamptz not null default now(),seq bigint generated always as identity,
 unique(request_id,kind),check(workforce.valid_tax_form(kind,content)),check((ended_on is null)=(ended_by is null)),check(ended_on>=effective_on),
 check(kind<>'W4'or(signed_on is not null and content->>'signedOn'=to_char(signed_on,'YYYY-MM-DD'))),check(kind<>'EXEMPT_FROM'or signed_on is null));
create index tax_forms_staff on workforce.tax_forms(staff_id,kind,effective_on);
alter table workforce.tax_forms enable row level security;
revoke all on workforce.tax_forms from public,anon,authenticated,service_role;
-- The only change ever allowed is ending a form once.
create function workforce.keep_tax_form()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if tg_op='UPDATE'and old.ended_on is null and new.ended_on is not null and to_jsonb(new)-'ended_on'-'ended_by'=to_jsonb(old)-'ended_on'-'ended_by'then return new;end if;
 raise exception 'Payroll records are permanent; add a correcting record instead'using errcode='PT409';end$$;
create trigger tax_forms_permanent before update or delete on workforce.tax_forms for each row execute function workforce.keep_tax_form();
create trigger tax_forms_no_truncate before truncate on workforce.tax_forms for each statement execute function workforce.keep_appended();

create function workforce.tax_form_row(p_staff uuid,p_kind text,p_on date)returns workforce.tax_forms language sql stable security definer set search_path=pg_catalog as $$
 select f from workforce.tax_forms f where f.staff_id=p_staff and f.kind=p_kind and f.effective_on<=p_on and(f.ended_on is null or f.ended_on>p_on)
 order by f.effective_on desc,f.seq desc limit 1$$;
create function workforce.tax_form_on(p_staff uuid,p_kind text,p_on date)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select(workforce.tax_form_row(p_staff,p_kind,p_on)).content$$;
-- The contract's EmployeeTaxProfile for one payday, plus w4SignedOn. Null means no W-4 covers that date: the person needs setup.
create function workforce.tax_profile_on(p_staff uuid,p_on date)returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select case when workforce.tax_form_on(p_staff,'W4',p_on)is not null then jsonb_build_object('staffId',p_staff,'w4',workforce.tax_form_on(p_staff,'W4',p_on),
  'dr0004',workforce.tax_form_on(p_staff,'DR0004',p_on),'w4SignedOn',(workforce.tax_form_row(p_staff,'W4',p_on)).signed_on,'exemptFrom',coalesce(workforce.tax_form_on(p_staff,'EXEMPT_FROM',p_on),'[]'::jsonb))end$$;

-- Staff read their own forms. Pay managers read anyone's.
create function public.payroll_tax_profile_read(p_staff uuid default null)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();who uuid:=coalesce(p_staff,a);today date:=(now()at time zone'America/Denver')::date;begin
 if who<>a then perform workforce.require_pay_reader();end if;
 return jsonb_build_object('staff_id',who,'today',today,'profile',workforce.tax_profile_on(who,today),
  'forms',(select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'kind',f.kind,'effective_on',f.effective_on,'signed_on',f.signed_on,'ended_on',f.ended_on,'content',f.content,'saved_at',f.saved_at)
   order by f.effective_on desc,f.seq desc),'[]')from workforce.tax_forms f where f.staff_id=who));end$$;
-- Who still needs a form, for the pay manager's setup list.
create function public.payroll_tax_profiles_read()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare today date:=(now()at time zone'America/Denver')::date;begin
 perform workforce.require_pay_reader();
 return(select coalesce(jsonb_agg(jsonb_build_object('staff_id',s.id,'name',s.full_name,'active',s.is_active,'profile',workforce.tax_profile_on(s.id,today))order by s.full_name,s.id),'[]')from public.profiles s);end$$;

-- For a person's own forms, effective_on may be left out, and a date that is too early is moved; the answer says which date was used.
-- p_data: effective_on, and any of w4 (its signedOn, or w4_signed_on, which must agree), dr0004 (dr0004_signed_on optional), exempt_from.
-- One request can file a W-4 and a DR 0004 together. On a DR 0004, formYear is required; line 2 is annualAllowanceCents, null
-- when left blank; a missing taxCreditAllowanceCents is saved as 0 and line2Blank is filled in from line 2.
create function public.payroll_tax_profile_save(p_id uuid,p_staff uuid,p_data jsonb)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a uuid:=workforce.actor();prior workforce.mutation_receipts;d date;signed date;dr jsonb;w4 jsonb;today date:=(now()at time zone'America/Denver')::date;kinds text[]:='{}';ended integer:=0;own boolean:=false;claims jsonb:=p_data->'exempt_from';begin
 if not workforce.can_manage(a,true)then
  if p_staff is distinct from a then raise exception 'Assigned manager access required'using errcode='42501';end if;
  own:=true;end if;
 perform workforce.require_two_step();
 if p_id is null or p_staff is null or p_data is null or jsonb_typeof(p_data)<>'object'or length(p_data::text)>5000
  or exists(select 1 from jsonb_object_keys(p_data)k where k not in('effective_on','w4','w4_signed_on','dr0004','dr0004_signed_on','exempt_from'))then raise exception 'Invalid request'using errcode='23514';end if;
 perform workforce.inhouse_lock();
 select * into prior from workforce.mutation_receipts where area='inhouse'and action='tax_profile'and id=p_id;
 if found then
  if prior.actor<>a or prior.payload_hash<>md5(p_staff::text||p_data::text)then raise exception 'Request was already used; refresh saved records before starting a new request'using errcode='PT409';end if;
  return jsonb_build_object('id',p_id,'action','tax_profile','effective_on',(select min(t.effective_on)from workforce.tax_forms t where t.request_id=p_id));end if;
 if workforce.is_day(p_data->>'effective_on')then d:=workforce.day(p_data->>'effective_on');end if;
 if own and coalesce(p_data->'effective_on','null')='null'then d:=today;end if;
 if d is null then raise exception 'Choose the date these forms take effect'using errcode='23514';end if;
 if not exists(select 1 from public.profiles where id=p_staff)then raise exception 'Staff member not found'using errcode='23514';end if;
 if own then
  d:=greatest(d,today,(select max(workforce.day(q.content->>'payday'))+1 from workforce.payroll_runs q where not workforce.superseded(q.id)and p_staff=any(workforce.run_staff(q.content))));
  if coalesce(claims,'null')<>'null'then
   if jsonb_typeof(claims)<>'array'or exists(select 1 from jsonb_array_elements(claims)e where e not in('"FIT"','"CO_SIT"'))then raise exception 'You can claim exemption only from federal and Colorado income tax'using errcode='23514';end if;
   -- What a pay manager entered for other taxes stays.
   claims:=claims||coalesce((select jsonb_agg(e)from jsonb_array_elements(coalesce(workforce.tax_form_on(p_staff,'EXEMPT_FROM',d),'[]'))e where e not in('"FIT"','"CO_SIT"')),'[]');end if;end if;
 if coalesce(p_data->'w4','null')<>'null'then
  w4:=p_data->'w4';
  if jsonb_typeof(w4)<>'object'then raise exception 'Check the Form W-4 entries'using errcode='23514';end if;
  if not w4?'signedOn'then w4:=w4||jsonb_build_object('signedOn',p_data->'w4_signed_on');end if;
  if workforce.is_day(w4->>'signedOn')and coalesce(p_data->>'w4_signed_on',w4->>'signedOn')=w4->>'signedOn'then signed:=workforce.day(w4->>'signedOn');end if;
  if signed is not null and not workforce.valid_tax_form('W4',w4)then raise exception 'Check the Form W-4 entries'using errcode='23514';end if;
  if signed is null or signed>today then raise exception 'Enter the date the Form W-4 was signed or received'using errcode='23514';end if;
  insert into workforce.tax_forms(request_id,staff_id,kind,effective_on,content,signed_on,saved_by)values(p_id,p_staff,'W4',d,w4,signed,a);kinds:=kinds||'W4'::text;
  if coalesce(p_data->'dr0004','null')='null'then
   update workforce.tax_forms set ended_on=d,ended_by=a where staff_id=p_staff and kind='DR0004'and effective_on<=d and ended_on is null;
   get diagnostics ended=row_count;
  end if;
 end if;
 if coalesce(p_data->'dr0004','null')<>'null'then
  dr:=p_data->'dr0004';
  if jsonb_typeof(dr)='object'and dr?'annualAllowanceCents'then
   if not dr?'taxCreditAllowanceCents'then dr:=dr||jsonb_build_object('taxCreditAllowanceCents',0);end if;
   if not dr?'line2Blank'then dr:=dr||jsonb_build_object('line2Blank',dr->'annualAllowanceCents'='null'::jsonb);end if;
  end if;
  if not workforce.valid_tax_form('DR0004',dr)then raise exception 'Check the Colorado DR 0004 entries'using errcode='23514';end if;
  signed:=null;
  if p_data->>'dr0004_signed_on'is not null then
   if workforce.is_day(p_data->>'dr0004_signed_on')then signed:=workforce.day(p_data->>'dr0004_signed_on');end if;
   if signed is null or signed>today then raise exception 'Check the date the DR 0004 was signed or received'using errcode='23514';end if;
  end if;
  insert into workforce.tax_forms(request_id,staff_id,kind,effective_on,content,signed_on,saved_by)values(p_id,p_staff,'DR0004',d,dr,signed,a);kinds:=kinds||'DR0004'::text;
 end if;
 if coalesce(claims,'null')<>'null'then
  if not workforce.valid_tax_form('EXEMPT_FROM',claims)then raise exception 'Check the tax exemptions'using errcode='23514';end if;
  insert into workforce.tax_forms(request_id,staff_id,kind,effective_on,content,saved_by)values(p_id,p_staff,'EXEMPT_FROM',d,claims,a);kinds:=kinds||'EXEMPT_FROM'::text;
 end if;
 if cardinality(kinds)=0 then raise exception 'Nothing to save'using errcode='23514';end if;
 insert into workforce.mutation_receipts values('inhouse','tax_profile',p_id,a,md5(p_staff::text||p_data::text));
 -- Which forms and from when. Not what they say.
 insert into workforce.audit(actor,action,subject,details)values(a,'inhouse:tax_profile',p_staff,jsonb_build_object('effective_on',d,'forms',to_jsonb(kinds),'dr0004_ended',ended,'own',own));
 return jsonb_build_object('id',p_id,'action','tax_profile','effective_on',d);end$$;

revoke all on function workforce.tax_agency(text),workforce.valid_tax_form(text,jsonb),workforce.keep_tax_form(),workforce.tax_form_row(uuid,text,date),workforce.tax_form_on(uuid,text,date),workforce.tax_profile_on(uuid,date)from public,anon,authenticated,service_role;
revoke all on function public.payroll_tax_profile_read(uuid),public.payroll_tax_profiles_read(),public.payroll_tax_profile_save(uuid,uuid,jsonb)from public,anon,authenticated,service_role;
grant execute on function public.payroll_tax_profile_read(uuid),public.payroll_tax_profiles_read(),public.payroll_tax_profile_save(uuid,uuid,jsonb)to authenticated;
commit;
