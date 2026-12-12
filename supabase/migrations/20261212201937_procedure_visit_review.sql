-- Review of what happened to a scheduled item. This is not an order, a
-- prescription or a charge. Signed charts and their booking stay immutable.
create table public.procedure_visit_outcomes (
  id uuid primary key,
  actor_id uuid not null references public.profiles(id),
  appointment_id uuid not null references public.appointment_clinical_links(appointment_id),
  appointment_version integer not null check (appointment_version>0),
  encounter_id uuid not null references public.appointment_clinical_links(encounter_id),
  encounter_version integer not null check (encounter_version>0),
  procedure_id uuid not null references public.procedures(id),
  procedure_version integer not null check (procedure_version>0),
  pet_id uuid not null references public.pets(id),
  client_id uuid not null references public.clients(id),
  outcome text not null check (outcome in ('performed','deferred','skipped')),
  note text not null check (length(btrim(note)) between 1 and 1000),
  source_type text not null check (source_type in ('chart','service','lab','treatment')),
  source_id uuid,
  authorization_id uuid references public.procedure_authorization_requests(id),
  previous_id uuid unique references public.procedure_visit_outcomes(id),
  recorded_at timestamptz not null default clock_timestamp(),
  check ((source_type='chart')=(source_id is null)),
  check (outcome='performed' or (source_type='chart' and authorization_id is null))
);
create unique index procedure_visit_initial on public.procedure_visit_outcomes(encounter_id,procedure_id)
  where previous_id is null;
create index procedure_visit_history on public.procedure_visit_outcomes(encounter_id,procedure_id,recorded_at desc);
alter table public.procedure_visit_outcomes enable row level security;
revoke all on public.procedure_visit_outcomes from public,anon,authenticated,service_role;
create trigger immutable_procedure_visit_history before update or delete on public.procedure_visit_outcomes
  for each row execute function public.guard_procedure_authorization_record();
create trigger reject_document_capability before insert on public.procedure_visit_outcomes
  for each row execute function public.reject_persisted_document_capability();

create index procedure_visit_sources on public.procedure_visit_outcomes(source_type,source_id)
  where source_id is not null;

-- Recording an administration and linking its existing charge are independent.
-- Both writers take the same care lock and require the same procedure if the
-- other side has already linked that treatment. A correction frees old evidence.
alter function public.procedure_treatment_billing_eligible(uuid,uuid,uuid)
  rename to procedure_treatment_category_eligible;
revoke all on function public.procedure_treatment_category_eligible(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
create function public.procedure_treatment_billing_eligible(
  p_appointment_id uuid,p_procedure_id uuid,p_treatment_id uuid
) returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select public.procedure_treatment_category_eligible(p_appointment_id,p_procedure_id,p_treatment_id)
    and not exists (
      select 1 from public.procedure_visit_outcomes o
      where o.source_type='treatment'
        and (o.source_id=p_treatment_id or (o.appointment_id,o.procedure_id)=(p_appointment_id,p_procedure_id))
        and (o.appointment_id,o.procedure_id,o.source_id)<>(p_appointment_id,p_procedure_id,p_treatment_id)
        and not exists(select 1 from public.procedure_visit_outcomes n where n.previous_id=o.id)
    )
$$;
revoke all on function public.procedure_treatment_billing_eligible(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

-- Show only records from this encounter or explicitly linked to this visit.
-- A correction or appointment reassignment takes the old record out of the
-- current list. Earlier attestations are retained and flagged for review.
create function public.procedure_visit_evidence(
  p_appointment_id uuid,p_encounter_id uuid,p_pet_id uuid,p_procedure_id uuid
) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(jsonb_agg(to_jsonb(s) order by s.kind,s.label,s.id),'[]'::jsonb)
  from (
    select 'lab' kind,l.id,l.test_name label,l.status::text as status
    from public.lab_order_procedure_links link
    join public.patient_lab_orders l on l.id=link.lab_order_id and l.pet_id=link.pet_id
    where link.appointment_id=p_appointment_id and link.encounter_id=p_encounter_id
      and link.pet_id=p_pet_id and link.procedure_id=p_procedure_id
    union all
    select 'treatment',t.id,t.product_name,t.kind::text
    from public.patient_treatments t
    join lateral (select ev.appointment_id from public.treatment_appointment_events ev
      where ev.treatment_id=t.id order by ev.version desc limit 1) current_link on current_link.appointment_id=p_appointment_id
    where t.pet_id=p_pet_id and not t.historical
      and public.procedure_treatment_category_eligible(p_appointment_id,p_procedure_id,t.id)
      and not exists (
        select 1 from public.procedure_visit_outcomes o
        where o.source_type='treatment' and o.source_id=t.id
          and (o.appointment_id,o.procedure_id)<>(p_appointment_id,p_procedure_id)
          and not exists(select 1 from public.procedure_visit_outcomes n where n.previous_id=o.id)
      )
      and not exists (
        select 1 from public.current_procedure_treatment_links() l
        where (l.treatment_id=t.id or (l.appointment_id,l.procedure_id)=(p_appointment_id,p_procedure_id))
          and (l.appointment_id,l.procedure_id,l.treatment_id)<>(p_appointment_id,p_procedure_id,t.id)
      )
      and not exists(select 1 from public.patient_treatment_corrections c where c.treatment_id=t.id)
    union all
    select 'service',s.id,s.product_name,'recorded'::text from public.patient_service_events s
    where s.pet_id=p_pet_id and s.encounter_id=p_encounter_id
      and not exists(select 1 from public.patient_service_corrections c where c.service_event_id=s.id)
  ) s
$$;
revoke all on function public.procedure_visit_evidence(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.record_procedure_visit_outcome(
  p_actor_id uuid,p_id uuid,p_appointment_id uuid,p_appointment_version integer,p_encounter_id uuid,p_encounter_version integer,
  p_client_id uuid,p_pet_id uuid,p_procedure_id uuid,p_procedure_version integer,p_previous_id uuid,
  p_outcome text,p_note text,p_source_type text,p_source_id uuid,p_authorization_id uuid,p_confirm boolean
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  a public.appointments;
  plan jsonb;
  previous uuid;
  decision uuid;
  saved public.procedure_visit_outcomes;
  evidence jsonb;
begin
  if p_confirm is distinct from true or p_id is null or p_note is null or length(btrim(p_note)) not between 1 and 1000
     or p_outcome is null or p_outcome not in ('performed','deferred','skipped')
     or p_source_type is null or p_source_type not in ('chart','service','lab','treatment')
     or (p_source_type='chart')<>(p_source_id is null)
     or (p_outcome<>'performed' and (p_source_type<>'chart' or p_authorization_id is not null)) then
    raise exception 'Confirm this procedure outcome, source and review note' using errcode='23514';
  end if;
  if not (public.has_role(actor,'DVM') or public.has_role(actor,'TECH')) then
    raise exception 'A clinical team member must review the visit' using errcode='42501';
  end if;
  perform public.care_eligibility_lock();
  perform pg_advisory_xact_lock(hashtextextended('procedure-outcome:'||p_id::text,0));
  select * into saved from public.procedure_visit_outcomes where id=p_id;
  if found then
    if row(saved.actor_id,saved.appointment_id,saved.appointment_version,saved.encounter_id,saved.encounter_version,
      saved.client_id,saved.pet_id,saved.procedure_id,saved.procedure_version,saved.previous_id,
      saved.outcome,saved.note,saved.source_type,saved.source_id,saved.authorization_id)
        is distinct from row(actor,p_appointment_id,p_appointment_version,p_encounter_id,p_encounter_version,
      p_client_id,p_pet_id,p_procedure_id,p_procedure_version,p_previous_id,
      p_outcome,btrim(p_note),p_source_type,p_source_id,p_authorization_id) then
      raise exception 'Review id already in use' using errcode='23505';
    end if;
    return p_id;
  end if;
  select * into a from public.appointments where id=p_appointment_id and pet_id=p_pet_id
    and client_id=p_client_id and version=p_appointment_version for share;
  if not found then raise exception 'Reopen the current appointment' using errcode='PT409'; end if;
  perform 1 from public.clinical_encounters where id=p_encounter_id and pet_id=p_pet_id
    and version=p_encounter_version and status='draft' for update;
  if not found then raise exception 'The encounter has changed' using errcode='PT409'; end if;
  plan:=public.read_encounter_appointment_plan(actor,p_pet_id,p_encounter_id);
  if plan->>'appointment_id' is distinct from p_appointment_id::text
    or plan->'actionable' is distinct from 'true'::jsonb
    or (plan->'planned_procedures' @> jsonb_build_array(
      jsonb_build_object('id',p_procedure_id,'version',p_procedure_version))) is distinct from true then
    raise exception 'Review the current appointment plan' using errcode='PT409';
  end if;
  select id into previous from public.procedure_visit_outcomes r
    where r.encounter_id=p_encounter_id and r.procedure_id=p_procedure_id
      and not exists(select 1 from public.procedure_visit_outcomes newer where newer.previous_id=r.id);
  if previous is distinct from p_previous_id then
    raise exception 'Another reviewer saved an outcome' using errcode='PT409';
  end if;
  if p_outcome='performed' then
    if not public.procedure_authorization_ready(p_appointment_id,p_procedure_id) then
      raise exception 'Review the current clinical authorization first' using errcode='PT409';
    end if;
    select id into decision from public.procedure_authorization_requests
      where appointment_id=p_appointment_id and procedure_id=p_procedure_id order by issued_at desc limit 1;
    if decision is distinct from p_authorization_id then raise exception 'Authorization changed' using errcode='PT409'; end if;
    if p_source_id is not null then
      select s into evidence from jsonb_array_elements(
        public.procedure_visit_evidence(p_appointment_id,p_encounter_id,p_pet_id,p_procedure_id)) s
        where s->>'kind'=p_source_type and s->>'id'=p_source_id::text;
      if evidence is null or (p_source_type='lab' and lower(evidence->>'status') not in ('collected','resulted'))
        or exists(select 1 from public.procedure_visit_outcomes other
          where other.source_type=p_source_type and other.source_id=p_source_id
            and (other.encounter_id,other.procedure_id)<>(p_encounter_id,p_procedure_id)
            and not exists(select 1 from public.procedure_visit_outcomes newer where newer.previous_id=other.id)) then
        raise exception 'Use a current, distinct clinical record for this visit' using errcode='PT409';
      end if;
    end if;
  end if;
  insert into public.procedure_visit_outcomes(id,actor_id,appointment_id,appointment_version,encounter_id,encounter_version,
    procedure_id,procedure_version,pet_id,client_id,outcome,note,source_type,source_id,authorization_id,previous_id)
    values(p_id,actor,p_appointment_id,p_appointment_version,p_encounter_id,p_encounter_version,
    p_procedure_id,p_procedure_version,p_pet_id,p_client_id,p_outcome,btrim(p_note),p_source_type,p_source_id,decision,previous);
  return p_id;
end $$;
revoke all on function public.record_procedure_visit_outcome(uuid,uuid,uuid,integer,uuid,integer,uuid,uuid,uuid,integer,uuid,text,text,text,uuid,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.record_procedure_visit_outcome(uuid,uuid,uuid,integer,uuid,integer,uuid,uuid,uuid,integer,uuid,text,text,text,uuid,uuid,boolean)
  to authenticated;

-- Retain the distinction between an explicitly released record and a receipt
-- for the email or SMS used to deliver it. Neither proves a pharmacy filled it.
create function public.procedure_release_state(p_pet_id uuid,p_client_id uuid,p_kind text,p_source_id uuid)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('id',r.id,'channel',r.channel,'created_at',r.created_at,
    'state',coalesce((select kind from public.record_release_events where release_id=r.id
      order by created_at desc limit 1),'released'),
    'delivery',(select state from (
      select o.state,o.created_at from public.release_email_requests req
        join public.release_email_outbox_links l on l.request_id=req.id
        join public.communication_outbox o on o.id=l.outbox_id and o.client_id=p_client_id
        where req.release_id=r.id
      union all
      select o.state,o.created_at from public.document_link_grants g
        join public.document_link_outbox_links l on l.grant_id=g.id
        join public.communication_outbox o on o.id=l.outbox_id and o.client_id=p_client_id
        where g.family='record_release' and g.source_id=r.id
    ) delivery order by created_at desc limit 1))
  from public.record_release_sources s join public.record_releases r on r.id=s.release_id
  where s.source_kind=p_kind and s.source_id=p_source_id and r.pet_id=p_pet_id and r.client_id=p_client_id
  order by r.created_at desc limit 1
$$;
revoke all on function public.procedure_release_state(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;

create function public.read_procedure_visit(
  p_actor_id uuid,p_appointment_id uuid,p_pet_id uuid,p_client_id uuid,p_encounter_id uuid
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  a public.appointments;
  e public.clinical_encounters;
  link public.appointment_clinical_links;
  plan jsonb;
  current_plan jsonb;
  items jsonb;
  item jsonb;
  proc_id uuid;
  history jsonb;
  latest_form public.procedure_authorization_requests;
  consent text;
  billing jsonb;
  fees jsonb;
  decision_text text;
  payment_text text;
  response jsonb:='[]'::jsonb;
  rx jsonb;
  followup jsonb;
  releases jsonb;
  jobs jsonb;
  boosters jsonb;
begin
  perform public.care_eligibility_lock();
  select * into a from public.appointments where id=p_appointment_id and pet_id=p_pet_id
    and (p_client_id is null or client_id=p_client_id) for share;
  if not found or not exists(select 1 from public.pets where id=p_pet_id and client_id=a.client_id) then
    raise exception 'Visit unavailable for this patient and household' using errcode='PT409';
  end if;
  select * into link from public.appointment_clinical_links where appointment_id=a.id
    and pet_id=p_pet_id and client_id=a.client_id;
  if p_encounter_id is not null and p_encounter_id is distinct from link.encounter_id then
    raise exception 'Encounter does not match this visit' using errcode='PT409';
  end if;
  select * into e from public.clinical_encounters where id=link.encounter_id and pet_id=p_pet_id;
  select b.snapshot->'planned_procedures' into current_plan from public.appointment_catalog_bindings b
    where b.appointment_id=a.id and b.appointment_version<=a.version order by b.appointment_version desc limit 1;
  if e.id is not null then
    plan:=public.read_encounter_appointment_plan(actor,p_pet_id,e.id);
    if plan is not null then billing:=public.read_procedure_billing(actor,p_pet_id,e.id); end if;
  end if;
  items:=case when p_encounter_id is null then current_plan else plan->'planned_procedures' end;
  for item in select value from jsonb_array_elements(coalesce(items,'[]'::jsonb)) loop
    proc_id:=(item->>'id')::uuid;
    select v into fees from jsonb_array_elements(billing->'procedures') v
      where v->>'procedure_id'=item->>'id' and v->'procedure_version'=item->'version';
    select r.* into latest_form from public.procedure_authorization_requests r
      where r.appointment_id=a.id and r.pet_id=p_pet_id and r.client_id=a.client_id and r.procedure_id=proc_id
      order by r.issued_at desc limit 1;
    consent:=case when latest_form.id is not null then public.procedure_authorization_status(latest_form)
      when exists(select 1 from public.procedure_authorization_terms t where t.procedure_id=proc_id)
        and not public.procedure_authorization_ready(a.id,proc_id) then 'needed'
      else 'unconfigured' end;
    select o.state into decision_text from public.procedure_text_deliveries d
      join public.native_estimate_decision_grants g on g.id=d.estimate_grant_id
      join public.communication_outbox o on o.id=d.outbox_id
      where d.client_id=a.client_id and d.pet_id=a.pet_id
        and g.publication_id=(fees#>>'{estimate,publication_id}')::uuid order by d.queued_at desc limit 1;
    select o.state into payment_text from public.payment_delivery_requests req
      join public.payment_delivery_outbox_links l on l.request_id=req.id
      join public.communication_outbox o on o.id=l.outbox_id and o.client_id=a.client_id
      where fees#>>'{invoice,status}'='issued'
        and req.invoice_id=(fees#>>'{invoice,invoice_id}')::uuid and req.channel='SMS'
      order by l.queued_at desc limit 1;
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'outcome',r.outcome,'note',r.note,
      'source_type',r.source_type,'source_id',r.source_id,'operator',u.full_name,
      'authorization_id',r.authorization_id,'recorded_at',r.recorded_at,
      'current',not exists(select 1 from public.procedure_visit_outcomes later where later.previous_id=r.id))
      order by r.recorded_at desc,r.id),'[]'::jsonb) into history
      from public.procedure_visit_outcomes r join public.profiles u on u.id=r.actor_id
      where r.appointment_id=a.id and r.procedure_id=proc_id and r.encounter_id=e.id and r.client_id=a.client_id and r.pet_id=a.pet_id;
    response:=response||jsonb_build_array(jsonb_build_object(
      'id',proc_id,'name',item->'name','version',item->'version','history',history,
      'consent',consent,'authorization_id',latest_form.id,
      'consent_text',public.procedure_text_latest('authorization',latest_form.id)->'state',
      'estimate',fees#>'{estimate,status}','estimate_text',decision_text,
      'invoice',fees#>'{invoice,status}','payment_text',payment_text,
      'outstanding_cents',fees#>>'{invoice,outstanding_cents}','reconciliation',coalesce((fees#>>'{invoice,reconciliation}')::boolean,false),
      'evidence',public.procedure_visit_evidence(a.id,e.id,p_pet_id,proc_id)));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'authorization_id',d.authorization_id,'medication',d.fields#>'{medication,name}',
    'status',case ev.action when 'cancel' then 'cancelled' when 'replace' then 'replaced' else d.status end,
    'release',public.procedure_release_state(a.pet_id,a.client_id,'native_prescription',d.authorization_id))
      order by d.updated_at desc),'[]'::jsonb) into rx from public.native_prescription_drafts d
    left join lateral (select action from public.native_prescription_authorization_events
      where authorization_id=d.authorization_id order by event_version desc limit 1) ev on true
    where d.pet_id=a.pet_id and d.client_id=a.client_id and d.fields->>'encounter_id'=e.id::text
      and d.fields->>'fulfillment_mode'='external_pharmacy';

  select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'file',d.file_name,'visibility',d.visibility,
    'release',public.procedure_release_state(a.pet_id,a.client_id,'document',d.id))
    order by d.created_at desc),'[]'::jsonb) into releases from public.patient_documents d
    where d.encounter_id=e.id and d.pet_id=a.pet_id and d.status='ready';
  select jsonb_build_object('kind',coalesce(d.kind,'pending'),'followup_on',d.followup_on,
    'booked_status',booked.status,'booked_at',booked.scheduled_at) into followup
    from public.appointment_completion_occurrences o
    left join public.appointment_next_visit_heads h on h.occurrence_id=o.id
    left join public.appointment_next_visit_decisions d on d.id=h.current_decision_id
    left join public.appointments booked on booked.id=d.appointment_id and booked.client_id=a.client_id and booked.pet_id=a.pet_id
    where o.appointment_id=a.id and o.pet_id=a.pet_id and o.client_id=a.client_id
    order by o.appointment_version desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('product',t.product_name,'due',v.current_due_on,'status',v.status,
    'reminders',v.reminders_enabled) order by v.current_due_on),'[]'::jsonb) into boosters
    from public.patient_vaccine_due_plans v join public.patient_treatments t on t.id=v.treatment_id and t.pet_id=v.pet_id
    join lateral (select appointment_id from public.treatment_appointment_events ev
      where ev.treatment_id=t.id order by ev.version desc limit 1) current_link on current_link.appointment_id=a.id
    where t.pet_id=a.pet_id and not exists(select 1 from public.patient_treatment_corrections c where c.treatment_id=t.id);

  select coalesce(jsonb_agg(job-array['body','subject']),'[]'::jsonb) into jobs
    from jsonb_array_elements(public.preview_appointment_reminders(actor,a.id,a.pet_id,a.version)->'jobs') job;
  return jsonb_build_object('actor_id',actor,'client_id',a.client_id,'pet_id',a.pet_id,'appointment_id',a.id,
    'appointment_version',a.version,'status',a.status,'encounter_id',e.id,'encounter_version',e.version,
    'matching_plan',plan is null or plan->'planned_procedures'=current_plan,
    'can_record',coalesce(p_encounter_id=e.id and (plan->>'actionable')::boolean and
      (public.has_role(actor,'DVM') or public.has_role(actor,'TECH')),false),
    'procedures',response,'prescriptions',rx,'reminders',jobs,'followup',followup,'vaccines',boosters,'documents',releases,
    'encounter_release',public.procedure_release_state(a.pet_id,a.client_id,'encounter',e.id));
end $$;
revoke all on function public.read_procedure_visit(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_procedure_visit(uuid,uuid,uuid,uuid,uuid) to authenticated;
