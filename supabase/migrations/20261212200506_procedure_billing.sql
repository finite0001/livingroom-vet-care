-- A billing decision is independent of providing or booking a procedure.
-- Reviewed service prices stay in the existing product catalog. All three
-- ledgers below retain the exact review and source used by the operator.
create table public.procedure_billing_reviews (
  id uuid primary key,
  procedure_id uuid not null references public.procedures(id),
  procedure_version integer not null check (procedure_version > 0),
  version integer not null check (version > 0),
  decision text not null check (decision in ('service', 'case_specific', 'included', 'treatment')),
  product_id uuid references public.catalog_products(id),
  product_version integer check (product_version > 0),
  product_name text,
  unit text,
  unit_price_cents bigint check (unit_price_cents > 0),
  review_note text not null check (length(trim(review_note)) between 1 and 1000),
  actor_id uuid not null references public.profiles(id),
  reviewed_at timestamptz not null default clock_timestamp(),
  unique (procedure_id, version),
  check (case when decision = 'service'
    then num_nonnulls(product_id, product_version, product_name, unit, unit_price_cents) = 5
    else num_nonnulls(product_id, product_version, product_name, unit, unit_price_cents) = 0 end)
);

create table public.procedure_estimate_links (
  operation_id uuid primary key references public.native_estimate_draft_operations(id),
  estimate_id uuid not null,
  draft_version integer not null,
  line_id uuid not null,
  appointment_id uuid not null references public.appointment_clinical_links(appointment_id),
  appointment_version integer not null check (appointment_version > 0),
  encounter_id uuid not null references public.appointment_clinical_links(encounter_id),
  procedure_id uuid not null references public.procedures(id),
  procedure_version integer not null check (procedure_version > 0),
  client_id uuid not null references public.clients(id),
  pet_id uuid not null references public.pets(id),
  review_id uuid not null references public.procedure_billing_reviews(id),
  actor_id uuid not null references public.profiles(id),
  linked_at timestamptz not null default clock_timestamp(),
  foreign key (estimate_id, draft_version) references public.native_estimate_draft_revisions(estimate_id,version),
  unique (estimate_id, draft_version)
);
create index procedure_estimate_link_visit on public.procedure_estimate_links
  (appointment_id, procedure_id, draft_version desc);

-- Retiring a proposal keeps every publication, response and revision in
-- history while allowing a different billing decision for the same visit.
create table public.procedure_estimate_retirements (
  estimate_id uuid primary key,
  id uuid generated always as (estimate_id) stored,
  draft_version integer not null,
  actor_id uuid not null references public.profiles(id),
  reason text not null check (length(trim(reason)) between 1 and 1000),
  retired_at timestamptz not null default clock_timestamp(),
  foreign key (estimate_id, draft_version) references public.procedure_estimate_links(estimate_id,draft_version)
);

-- A service is a reviewed suggestion until issuance. Treatment items already
-- exist in the stock ledger. The shared native draft never becomes unusable
-- when a suggestion is withdrawn or a clinical association is corrected.
create table public.procedure_invoice_links (
  id uuid not null,
  invoice_id uuid not null references public.billing_invoices(id),
  invoice_version integer not null check (invoice_version > 1),
  appointment_id uuid not null references public.appointment_clinical_links(appointment_id),
  appointment_version integer not null check (appointment_version > 0),
  encounter_id uuid not null references public.appointment_clinical_links(encounter_id),
  procedure_id uuid not null references public.procedures(id),
  procedure_version integer not null check (procedure_version > 0),
  client_id uuid not null references public.clients(id),
  pet_id uuid not null references public.pets(id),
  review_id uuid not null references public.procedure_billing_reviews(id),
  product_version integer check (product_version > 0),
  product_id uuid not null references public.catalog_products(id),
  description text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  amount_cents bigint generated always as (round(quantity * unit_price_cents)::bigint) stored,
  treatment_id uuid references public.patient_treatments(id),
  check (num_nonnulls(product_version, treatment_id) = 1 and (treatment_id is null or treatment_id = id)),
  estimate_id uuid,
  draft_version integer,
  publication_id uuid references public.native_estimate_publication_events(id),
  actor_id uuid not null references public.profiles(id),
  request jsonb not null,
  linked_at timestamptz not null default clock_timestamp(),
  check (num_nonnulls(estimate_id, draft_version, publication_id) in (0, 3)),
  foreign key (estimate_id, draft_version) references public.procedure_estimate_links(estimate_id, draft_version),
  primary key (id, invoice_version)
);
create unique index procedure_service_line_identity on public.procedure_invoice_links(id) where treatment_id is null;
create index procedure_invoice_link_visit on public.procedure_invoice_links
  (appointment_id, procedure_id, linked_at desc);

-- Each retirement covers exactly one reviewed suggestion or association.
-- No item recorded by inventory or any other invoice workflow is removed.
create table public.procedure_invoice_closures (
  id uuid not null,
  linked_version integer not null,
  invoice_id uuid not null references public.billing_invoices(id),
  invoice_version integer not null check (invoice_version > 0),
  actor_id uuid not null references public.profiles(id),
  reason text not null check (length(trim(reason)) between 1 and 1000),
  closed_at timestamptz not null default clock_timestamp(),
  primary key(id, linked_version),
  unique(invoice_id, invoice_version),
  foreign key(id, linked_version) references public.procedure_invoice_links(id, invoice_version)
);

do $$
declare t text;
begin
  foreach t in array array['procedure_billing_reviews', 'procedure_estimate_links', 'procedure_estimate_retirements',
                          'procedure_invoice_links', 'procedure_invoice_closures']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('create trigger procedure_billing_immutable before update or delete on public.%I for each row execute function public.native_correction_immutable()', t);
    execute format('create trigger procedure_billing_no_truncate before truncate on public.%I for each statement execute function public.native_correction_immutable()', t);
    execute format('create trigger reject_document_capability before insert on public.%I for each row execute function public.reject_persisted_document_capability()', t);
    execute format('create trigger procedure_billing_audit after insert on public.%I for each row execute function public.native_rx_audit()', t);
  end loop;
end
$$;

create function public.active_procedure_invoice_links()
returns setof public.procedure_invoice_links language sql stable security definer set search_path = public, pg_temp
as $$
  select l.* from public.procedure_invoice_links l
  where not exists (select 1 from public.procedure_invoice_closures c
    where c.id = l.id and c.linked_version = l.invoice_version)
$$;

create function public.current_procedure_treatment_links()
returns table(appointment_id uuid, procedure_id uuid, treatment_id uuid)
language sql stable security definer set search_path = public, pg_temp
as $$
  select l.appointment_id, l.procedure_id, l.treatment_id
  from public.active_procedure_invoice_links() l join public.billing_invoices i on i.id = l.invoice_id
  where l.treatment_id is not null and i.status <> 'void'
$$;

create function public.has_current_procedure_estimate(p_appointment_id uuid, p_procedure_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
  select exists (select 1 from public.procedure_estimate_links l
    where l.appointment_id = p_appointment_id and l.procedure_id = p_procedure_id
      and not exists (select 1 from public.procedure_estimate_retirements r where r.estimate_id = l.estimate_id))
$$;

create function public.procedure_billing_review_snapshot(r public.procedure_billing_reviews)
returns jsonb language sql stable security definer set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', r.id, 'procedure_id', r.procedure_id, 'procedure_version', r.procedure_version,
    'version', r.version, 'decision', r.decision, 'review_note', r.review_note,
    'actor_id', r.actor_id, 'reviewed_at', r.reviewed_at,
    'service', case when r.product_id is not null then jsonb_build_object(
      'id', r.product_id, 'version', r.product_version, 'name', r.product_name,
      'unit', r.unit, 'unit_price_cents', r.unit_price_cents) end,
    'current', p.provided and p.version = r.procedure_version and
      (r.product_id is null or exists (
        select 1 from public.catalog_products c where c.id = r.product_id
        and c.version = r.product_version and c.kind = 'service' and c.active
        and c.unit_price_cents = r.unit_price_cents and c.unit = r.unit and c.name = r.product_name
      )) and not exists (select 1 from public.procedure_billing_reviews newer
        where newer.procedure_id = r.procedure_id and newer.version > r.version)
  ) from public.procedures p where p.id = r.procedure_id
$$;

create function public.read_procedure_billing_reviews(p_actor_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if public.clinical_require_staff() is distinct from p_actor_id then
    raise exception 'Signed-in staff required' using errcode = '42501';
  end if;
  return jsonb_build_object('actor_id', p_actor_id, 'reviews',
    coalesce((select jsonb_agg(public.procedure_billing_review_snapshot(r))
      from public.procedure_billing_reviews r
      where not exists (select 1 from public.procedure_billing_reviews newer
        where newer.procedure_id = r.procedure_id and newer.version > r.version)), '[]'::jsonb));
end
$$;

create function public.save_procedure_billing_review(
  p_actor_id uuid, p_id uuid, p_procedure_id uuid, p_procedure_version integer,
  p_expected_version integer, p_decision text, p_product_id uuid,
  p_product_version integer, p_review_note text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_require_staff();
  review public.procedure_billing_reviews;
  product public.catalog_products;
  latest integer;
begin
  if actor is distinct from p_actor_id then
    raise exception 'Signed-in staff required' using errcode = '42501';
  end if;
  if p_id is null or p_procedure_id is null or p_procedure_version is null
    or p_expected_version < 1 or p_decision is null
    or p_decision not in ('service','case_specific','included','treatment')
    or length(trim(coalesce(p_review_note, ''))) not between 1 and 1000
    or (p_decision = 'service' and (p_product_id is null or p_product_version is null))
    or (p_decision <> 'service' and (p_product_id is not null or p_product_version is not null)) then
    raise exception 'Review a billing decision, service if applicable, and the reason' using errcode = '23514';
  end if;

  perform 1 from public.procedures where id = p_procedure_id for update;
  select * into review from public.procedure_billing_reviews where id = p_id;
  if found then
    if row(review.actor_id, review.procedure_id, review.procedure_version, review.version,
           review.decision, review.product_id, review.product_version, review.review_note)
      is distinct from row(actor, p_procedure_id, p_procedure_version, coalesce(p_expected_version,0) + 1,
                           p_decision, p_product_id, p_product_version, trim(p_review_note)) then
      raise exception 'Billing review identifier already used' using errcode = 'PT409';
    end if;
    return public.procedure_billing_review_snapshot(review);
  end if;
  select max(version) into latest from public.procedure_billing_reviews where procedure_id = p_procedure_id;
  if latest is distinct from p_expected_version or not exists (
    select 1 from public.procedures where id = p_procedure_id and provided and version = p_procedure_version
  ) then
    raise exception 'Procedure or billing decision changed. Review it again.' using errcode = 'PT409';
  end if;
  if p_decision = 'service' then
    select * into product from public.catalog_products
    where id = p_product_id and version = p_product_version and kind = 'service'
      and active and unit_price_cents > 0 for share;
    if not found then
      raise exception 'Review the current active service and its approved price' using errcode = 'PT409';
    end if;
  end if;
  insert into public.procedure_billing_reviews (
    id, procedure_id, procedure_version, version, decision, product_id, product_version,
    product_name, unit, unit_price_cents, review_note, actor_id
  ) values (
    p_id, p_procedure_id, p_procedure_version, coalesce(latest, 0) + 1, p_decision,
    product.id, product.version, product.name, product.unit, product.unit_price_cents, trim(p_review_note), actor
  ) returning * into review;
  return public.procedure_billing_review_snapshot(review);
end
$$;

-- Finance can finish after the clinical chart is signed. Revalidate every
-- other visit condition without reopening or modifying the signed encounter.
create function public.procedure_finance_plan(p_actor_id uuid, p_pet_id uuid, p_encounter_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  finance_plan jsonb := public.read_encounter_appointment_plan(p_actor_id, p_pet_id, p_encounter_id);
begin
  if finance_plan->>'actionable' = 'false' and exists (
    select 1 from public.appointment_clinical_links l
      join public.clinical_encounters e on e.id = l.encounter_id and e.pet_id = l.pet_id and e.status = 'signed'
      join public.appointments a on a.id = l.appointment_id and a.client_id = l.client_id and a.pet_id = l.pet_id
      join public.pets p on p.id = l.pet_id and p.client_id = l.client_id
    where l.encounter_id = p_encounter_id and l.pet_id = p_pet_id
      and a.status in ('SCHEDULED','CONFIRMED','COMPLETED') and p.archived_at is null and p.deceased_at is null
      and l.context = public.appointment_clinical_context(a)
      and finance_plan->'planned_procedures' = (select b.snapshot->'planned_procedures'
        from public.appointment_catalog_bindings b where b.appointment_id = a.id and b.appointment_version <= a.version
        order by b.appointment_version desc limit 1)
  ) then
    return finance_plan || jsonb_build_object('actionable', true);
  end if;
  return finance_plan;
end
$$;

-- Called inside the same transaction as the existing draft writers. Validate
-- the actual appointment snapshot, current patient, latest fee review and unit.
create function public.procedure_billing_visit_review(
  p_actor_id uuid, p_client_id uuid, p_pet_id uuid, p_source jsonb
) returns public.procedure_billing_reviews
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  plan jsonb;
  review public.procedure_billing_reviews;
  appointment uuid := (p_source->>'appointment_id')::uuid;
  encounter uuid := (p_source->>'encounter_id')::uuid;
  proc_id uuid := (p_source->>'procedure_id')::uuid;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  perform 1 from public.appointments where id = appointment and pet_id = p_pet_id
    and client_id = p_client_id for share;
  if not found then
    raise exception 'Visit household and patient must match' using errcode = 'PT409';
  end if;
  perform 1 from public.clinical_encounters where id = encounter and pet_id = p_pet_id for share;
  perform 1 from public.pets where id = p_pet_id and client_id = p_client_id for share;
  plan := public.procedure_finance_plan(p_actor_id, p_pet_id, encounter);
  if plan->>'actionable' is distinct from 'true'
    or not exists (select 1 from jsonb_array_elements(plan->'planned_procedures') e
      where e->'id' = p_source->'procedure_id' and e->'version' = p_source->'procedure_version') then
    raise exception 'The planned procedure changed. Reopen this encounter.' using errcode = 'PT409';
  end if;
  perform 1 from public.procedures where id = proc_id and provided for share;
  if not found then
    raise exception 'Procedure is unavailable' using errcode = 'PT409';
  end if;
  select * into review from public.procedure_billing_reviews
    where procedure_id = proc_id order by version desc limit 1;
  if not found or public.procedure_billing_review_snapshot(review)->>'current' is distinct from 'true'
    or p_source is distinct from jsonb_build_object(
      'appointment_id', plan->'appointment_id', 'appointment_version', plan->'appointment_version',
      'encounter_id', plan->'encounter_id', 'procedure_id', review.procedure_id,
      'procedure_version', review.procedure_version, 'review_id', review.id
    ) then
    raise exception 'Review the current visit and billing decision first' using errcode = 'PT409';
  end if;
  return review;
end
$$;

create function public.procedure_service_for_visit(
  p_actor_id uuid, p_client_id uuid, p_pet_id uuid, p_source jsonb,
  p_product_id uuid, p_product_version integer
) returns public.catalog_products
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  review public.procedure_billing_reviews;
  product public.catalog_products;
begin
  review := public.procedure_billing_visit_review(p_actor_id, p_client_id, p_pet_id, p_source);
  select * into product from public.catalog_products
    where id = p_product_id and active and kind = 'service' and version = p_product_version
      and unit_price_cents > 0 for share;
  if not found or review.decision not in ('service','case_specific')
    or (review.decision = 'service' and review.product_id <> product.id)
    or public.procedure_billing_review_snapshot(review)->>'current' is distinct from 'true' then
    raise exception 'The reviewed service or price changed. Review the current catalog.' using errcode = 'PT409';
  end if;
  return product;
end
$$;

create function public.procedure_estimate_source(l public.procedure_estimate_links)
returns jsonb language sql immutable set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'appointment_id', l.appointment_id, 'appointment_version', l.appointment_version,
    'encounter_id', l.encounter_id, 'procedure_id', l.procedure_id,
    'procedure_version', l.procedure_version, 'review_id', l.review_id, 'line_id', l.line_id
  )
$$;

-- Never allow a save through a second editor to silently sever the visit link.
-- The wrapper below adds its evidence after the native operation succeeds.
create function public.require_procedure_estimate_link()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.procedure_estimate_links
             where estimate_id = new.estimate_id and draft_version = new.version - 1)
    and not exists (select 1 from public.procedure_estimate_links where operation_id = new.operation_id) then
    raise exception 'Edit this estimate from the planned procedure visit' using errcode = 'PT409';
  end if;
  return null;
end
$$;

create constraint trigger require_procedure_estimate_link
  after insert on public.native_estimate_draft_revisions
  deferrable initially deferred for each row execute function public.require_procedure_estimate_link();

-- Retirement is final for this estimate. A new fee review can start a new
-- proposal, but no pending publisher may revive a retired draft.
create function public.guard_retired_procedure_estimate()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.procedure_estimate_retirements where estimate_id = new.estimate_id) then
    raise exception 'This procedure estimate was retired. Start a new review.' using errcode = 'PT409';
  end if;
  return new;
end
$$;
create trigger guard_retired_procedure_estimate before insert on public.native_estimate_publication_events
  for each row execute function public.guard_retired_procedure_estimate();

create function public.retire_procedure_estimate(
  p_actor_id uuid, p_client_id uuid, p_pet_id uuid, p_appointment_id uuid, p_procedure_id uuid,
  p_estimate_id uuid, p_draft_version integer, p_reason text
) returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  prior public.procedure_estimate_retirements;
  link public.procedure_estimate_links;
begin
  if length(trim(coalesce(p_reason, ''))) not between 1 and 1000 then
    raise exception 'Record why this proposal is being retired.' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(73260123);
  perform public.care_eligibility_lock();
  perform 1 from public.appointments where id = p_appointment_id and pet_id = p_pet_id
    and client_id = p_client_id for share;
  if not found then raise exception 'Review the visit and household.' using errcode = 'PT409'; end if;
  perform pg_advisory_xact_lock(hashtextextended('procedure-authorization:' || p_appointment_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('native-estimate:' || p_estimate_id::text, 0));
  select * into link from public.procedure_estimate_links l where l.estimate_id = p_estimate_id
    order by l.draft_version desc limit 1;
  if not found or row(link.client_id,link.pet_id,link.appointment_id,link.procedure_id,link.draft_version)
    is distinct from row(p_client_id,p_pet_id,p_appointment_id,p_procedure_id,p_draft_version) then
    raise exception 'Review the latest estimate and patient.' using errcode = 'PT409';
  end if;
  select * into prior from public.procedure_estimate_retirements where estimate_id = p_estimate_id;
  if found then
    if prior.actor_id <> actor or prior.reason <> trim(p_reason) then
      raise exception 'A different retirement was recorded.' using errcode = 'PT409';
    end if;
    return prior.estimate_id;
  end if;
  if public.native_estpub_lifecycle(p_estimate_id)#>>'{current,id}' is not null or exists (
    select 1 from public.active_procedure_invoice_links() l join public.billing_invoices i on i.id = l.invoice_id
      where l.appointment_id = p_appointment_id and l.procedure_id = p_procedure_id and i.status <> 'void'
  ) then
    raise exception 'Withdraw the live publication and resolve any linked invoice first.' using errcode = 'PT409';
  end if;
  insert into public.procedure_estimate_retirements(estimate_id, draft_version, actor_id, reason)
    values(p_estimate_id, p_draft_version, actor, trim(p_reason));
  return p_estimate_id;
end
$$;

create function public.procedure_estimate_draft(
  p_actor_id uuid, p_action text, p_id uuid, p_request jsonb, p_source jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  prior public.procedure_estimate_links;
  result jsonb;
  line jsonb;
  product public.catalog_products;
  appointment uuid := (p_source->>'appointment_id')::uuid;
  proc_id uuid := (p_source->>'procedure_id')::uuid;
  root_id uuid := (p_request->>'estimate_id')::uuid;
  client uuid := (p_request->>'client_id')::uuid;
  pet uuid := (p_request->>'pet_id')::uuid;
begin
  if p_id is null or p_action is null or p_action not in ('save','recover','close')
    or jsonb_typeof(p_source) is distinct from 'object' then
    raise exception 'An exact visit and estimate operation are required' using errcode = '23514';
  end if;
  perform public.native_estimate_validate_request(p_request);
  if p_action = 'save' then
    perform pg_advisory_xact_lock(73260123);
    perform public.care_eligibility_lock();
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  select * into prior from public.procedure_estimate_links where operation_id = p_id;
  if found then
    if prior.actor_id <> actor or public.procedure_estimate_source(prior) is distinct from p_source
      or not exists (select 1 from public.native_estimate_draft_operations where id = p_id and request = p_request) then
      raise exception 'This operation differs from the saved procedure estimate' using errcode = 'PT409';
    end if;
    result := case when p_action = 'close' then public.close_native_estimate_draft(p_id, p_request)
      else public.recover_native_estimate_draft(p_id) end;
  elsif exists (select 1 from public.native_estimate_draft_operations where id = p_id) then
    raise exception 'This save already belongs to another estimate' using errcode = 'PT409';
  elsif p_action = 'close' then
    result := public.close_native_estimate_draft(p_id, p_request);
  elsif p_action = 'save' then
    select e into line from jsonb_array_elements(p_request#>'{fields,lines}') e
      where e->'id' = p_source->'line_id';
    if not found or line->>'kind' <> 'service' or line#>>'{pricing,kind}' <> 'unit'
      or (select count(*) from jsonb_array_elements(p_request#>'{fields,lines}') e
          where e->'product_id' = line->'product_id') <> 1 then
      raise exception 'Include the reviewed service exactly once' using errcode = '23514';
    end if;
    product := public.procedure_service_for_visit(actor, client, pet, p_source - 'line_id',
      (line->>'product_id')::uuid, (line->>'product_version')::integer);
    if line#>>'{pricing,unit_price_cents}' is distinct from product.unit_price_cents::text
      or line->>'description' is distinct from product.name or line->>'unit' is distinct from product.unit
      or round((line->>'quantity')::numeric * product.unit_price_cents) < 1 then
      raise exception 'Use the reviewed service description, unit and price' using errcode = '23514';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('native-estimate:' || root_id::text, 0));
    select * into prior from public.procedure_estimate_links l
      where l.appointment_id = appointment and l.procedure_id = proc_id
        and not exists (select 1 from public.procedure_estimate_retirements r where r.estimate_id = l.estimate_id)
      order by draft_version desc limit 1;
    if prior.estimate_id is distinct from (case when p_request->>'expected_version' is null then null::uuid else root_id end)
      or prior.draft_version is distinct from (p_request->>'expected_version')::integer then
      raise exception 'Reopen the existing procedure estimate and compare its revision' using errcode = 'PT409';
    end if;
    if exists (select 1 from public.active_procedure_invoice_links() l join public.billing_invoices i on i.id = l.invoice_id
      where l.appointment_id = appointment and l.procedure_id = proc_id and i.status <> 'void') then
      raise exception 'Resolve the linked invoice before changing this estimate' using errcode = 'PT409';
    end if;
    result := public.save_native_estimate_draft(p_id, p_request);
    insert into public.procedure_estimate_links(
      operation_id, estimate_id, draft_version, line_id, appointment_id, appointment_version, encounter_id,
      procedure_id, procedure_version, client_id, pet_id, review_id, actor_id
    ) values (
      p_id, root_id, (result#>>'{result,version}')::integer, (line->>'id')::uuid, appointment,
      (p_source->>'appointment_version')::integer, (p_source->>'encounter_id')::uuid, proc_id,
      (p_source->>'procedure_version')::integer, client, pet, (p_source->>'review_id')::uuid, actor
    );
  end if;
  return jsonb_build_object('source', p_source, 'result', result);
end
$$;

-- The publication ledger's version counts events, including withdrawals.
-- Bind financial decisions to the exact *draft* revision in the verified
-- current publication, never to an equal-looking event sequence number.
create function public.procedure_estimate_state(
  p_appointment_id uuid, p_encounter_id uuid, p_procedure_id uuid, p_pet_id uuid, p_client_id uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  link public.procedure_estimate_links;
  doc jsonb;
  line jsonb;
  life jsonb;
  decision jsonb;
  state text;
begin
  select l.* into link from public.procedure_estimate_links l
    where l.appointment_id = p_appointment_id and l.procedure_id = p_procedure_id
      and (p_encounter_id is null or l.encounter_id = p_encounter_id)
      and l.pet_id = p_pet_id and l.client_id = p_client_id
      and not exists (select 1 from public.procedure_estimate_retirements r where r.estimate_id = l.estimate_id)
    order by l.draft_version desc limit 1;
  if not found then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('native-estimate:' || link.estimate_id::text, 0));
  select l.* into link from public.procedure_estimate_links l
    where l.estimate_id = link.estimate_id
      and not exists (select 1 from public.procedure_estimate_retirements r where r.estimate_id = l.estimate_id)
    order by l.draft_version desc limit 1;
  if not found then return null; end if;
  doc := public.native_estimate_verified_revision(link.estimate_id, link.draft_version);
  if doc->>'client_id' is distinct from p_client_id::text or doc->>'pet_id' is distinct from p_pet_id::text
    or exists (select 1 from public.native_estimate_draft_revisions
      where estimate_id = link.estimate_id and version > link.draft_version) then
    raise exception 'Procedure estimate revision mismatch' using errcode = 'PT409';
  end if;
  select e into strict line from jsonb_array_elements(doc#>'{fields,lines}') e where e->>'id' = link.line_id::text;
  life := public.native_estpub_lifecycle(link.estimate_id);
  if life#>>'{current,draft_version}' = link.draft_version::text then
    select e into decision from jsonb_array_elements(public.native_estdec_verified_state(link.estimate_id)->'decisions') e
      where e#>>'{binding,publication_id}' = life#>>'{current,id}';
    state := case when decision->>'choice' = 'accept' then 'accepted'
                  when decision->>'choice' = 'decline' then 'declined'
                  when clock_timestamp() >= (life#>>'{current,expires_at}')::timestamptz then 'expired'
                  else 'pending' end;
  elsif life#>>'{latest_publication,draft_version}' = link.draft_version::text then
    state := 'withdrawn';
  else
    state := 'draft';
  end if;
  return jsonb_build_object(
    'estimate_id', link.estimate_id, 'draft_version', link.draft_version, 'status', state,
    'total_cents', doc->'total_cents', 'title', doc#>'{fields,title}',
    'publication_id', case when life#>>'{current,draft_version}' = link.draft_version::text then life#>'{current,id}' end,
    'decision', decision->'choice', 'decided_at', decision->'recorded_at',
    'source', public.procedure_estimate_source(link),
    'service', jsonb_build_object(
      'id', line->'product_id', 'version', line->'product_version',
      'name', line->'description', 'unit', line->'unit',
      'unit_price_cents', (line#>>'{pricing,unit_price_cents}')::bigint
    ), 'quantity', line->'quantity'
  );
end
$$;

-- Internal helper shared with the clinical authorization workflow. No staff
-- notes, price-review metadata or other line items enter a client packet.
create function public.current_procedure_estimate(
  p_appointment_id uuid, p_encounter_id uuid, p_procedure_id uuid, p_pet_id uuid, p_client_id uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  state jsonb := public.procedure_estimate_state(
    p_appointment_id, p_encounter_id, p_procedure_id, p_pet_id, p_client_id
  );
begin
  if state->>'status' in ('accepted','pending') then
    return state - array['source','status','decided_at','service','quantity'];
  end if;
  return null;
end
$$;

create function public.procedure_invoice_summary(p_item_id uuid, p_linked_version integer default null)
returns jsonb language sql stable security definer set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'item_id', l.id, 'invoice_id', i.id, 'invoice_version', i.version,
    'linked_version', l.invoice_version, 'estimate_id', l.estimate_id,
    'draft_version', l.draft_version, 'publication_id', l.publication_id,
    'review_id', l.review_id, 'treatment_id', l.treatment_id,
    'status', case when c.id is not null then 'retired' else i.status end,
    'description', l.description, 'quantity', l.quantity::text,
    'amount_cents', l.amount_cents::text, 'total_cents', case when c.id is null then i.total_cents::text end,
    'outstanding_cents', case when c.id is null and i.status = 'issued'
      then public.payment_balance_internal(i.id)->'outstanding_cents' end,
    'reconciliation', c.id is null and i.status = 'issued' and (
      public.payment_invoice_has_observations(i.id)
      or exists (select 1 from public.invoice_checkout_attempts a where a.invoice_id = i.id
        and public.checkout_state_internal(a.id) = 'reconciliation')
      or exists (select 1 from public.invoice_refund_requests r where r.invoice_id = i.id
        and public.refund_state_internal(r.id) = 'reconciliation')
    )
  ) from public.procedure_invoice_links l
  join public.billing_invoices i on i.id = l.invoice_id and i.client_id = l.client_id
  left join public.procedure_invoice_closures c on c.id = l.id and c.linked_version = l.invoice_version
  where l.id = p_item_id and (p_linked_version is null or l.invoice_version = p_linked_version)
  order by l.invoice_version desc limit 1
$$;

-- Match the administration category, patient and appointment before showing
-- a charge. The visit-review migration also checks the selected clinical evidence.
create function public.procedure_treatment_billing_eligible(
  p_appointment_id uuid, p_procedure_id uuid, p_treatment_id uuid
) returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.appointments a
      join public.patient_treatments t on t.id = p_treatment_id and t.pet_id = a.pet_id and not t.historical
      join public.procedures p on p.id = p_procedure_id
    where a.id = p_appointment_id and (
      (p.category = 'vaccines' and t.kind = 'vaccine') or
      (p.category = 'urgent_care' and t.kind = 'medication')
    )
  )
$$;

create function public.read_procedure_billing(p_actor_id uuid, p_pet_id uuid, p_encounter_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  plan jsonb := public.procedure_finance_plan(actor, p_pet_id, p_encounter_id);
  appointment uuid := (plan->>'appointment_id')::uuid;
  client uuid;
  item jsonb;
  pricing jsonb;
  estimate jsonb;
  invoice jsonb;
  procedures jsonb := '[]';
  treatments jsonb;
begin
  select l.client_id into client from public.appointment_clinical_links l
    join public.pets p on p.id = l.pet_id and p.client_id = l.client_id
    join public.appointments a on a.id = l.appointment_id and a.client_id = l.client_id and a.pet_id = l.pet_id
    where l.pet_id = p_pet_id and l.encounter_id = p_encounter_id and l.appointment_id = appointment;
  if not found then
    raise exception 'Visit or patient is unavailable for this household' using errcode = 'PT409';
  end if;
  for item in select e from jsonb_array_elements(plan->'planned_procedures') e loop
    select public.procedure_billing_review_snapshot(r) into pricing from public.procedure_billing_reviews r
      where r.procedure_id = (item->>'id')::uuid order by r.version desc limit 1;
    estimate := public.procedure_estimate_state(appointment, p_encounter_id, (item->>'id')::uuid, p_pet_id, client);
    select public.procedure_invoice_summary(i.id, i.invoice_version) into invoice from public.procedure_invoice_links i
      where i.appointment_id = appointment and i.procedure_id = (item->>'id')::uuid
        and i.encounter_id = p_encounter_id and i.client_id = client and i.pet_id = p_pet_id
      order by i.linked_at desc, i.id limit 1;
    procedures := procedures || jsonb_build_array(jsonb_build_object(
      'procedure_id', item->'id', 'procedure_version', item->'version',
      'pricing', pricing, 'estimate', estimate,
      'current_estimate', case when estimate->>'status' in ('accepted','pending')
        then estimate - array['source','status','decided_at','service','quantity'] end,
      'invoice', invoice
    ));
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'invoice_id', i.id, 'invoice_version', i.version, 'description', b.description,
    'amount_cents', b.amount_cents::text, 'administered_at', t.administered_at,
    'event_version', e.version,
    'procedure_ids', array(
      select (entry->>'id')::uuid from jsonb_array_elements(plan->'planned_procedures') entry
      where public.procedure_treatment_billing_eligible(appointment, (entry->>'id')::uuid, t.id)
      order by entry->>'id'
    )
  ) order by t.administered_at, t.id), '[]') into treatments
  from public.patient_treatments t
  join lateral (select a.appointment_id, a.version from public.treatment_appointment_events a
    where a.treatment_id = t.id order by a.version desc limit 1) e on e.appointment_id = appointment
  join public.billing_invoice_items b on b.id = t.id and b.pet_id = t.pet_id and b.invoice_id = t.invoice_id
  join public.billing_invoices i on i.id = b.invoice_id and i.client_id = client and i.status = 'draft'
  where t.pet_id = p_pet_id and not t.historical
    and not exists (select 1 from public.patient_treatment_corrections c where c.treatment_id = t.id)
    and not exists (select 1 from public.active_procedure_invoice_links() l where l.id = t.id);
  return (plan - 'planned_procedures') || jsonb_build_object(
    'client_id', client, 'procedures', procedures, 'treatments', treatments
  );
end
$$;

create function public.procedure_invoice_available(p_appointment_id uuid, p_procedure_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
  select not exists (
    select 1 from public.active_procedure_invoice_links() l join public.billing_invoices i on i.id = l.invoice_id
    where l.appointment_id = p_appointment_id and l.procedure_id = p_procedure_id and i.status <> 'void'
  )
$$;

-- Recording care and billing it are separate actions. Serialize only the
-- encounter/product pair so simultaneous chart and invoice actions cannot
-- create conflicting invoice references for the same performed service.
create function public.check_procedure_service_invoice(
  p_encounter_id uuid, p_pet_id uuid, p_product_id uuid, p_invoice_id uuid, p_new_charge boolean
) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(
    'procedure-service:' || p_encounter_id::text || ':' || p_product_id::text, 0));
  if exists (
    select 1 from public.active_procedure_invoice_links() l
      join public.billing_invoices i on i.id = l.invoice_id and i.status <> 'void'
    where l.encounter_id = p_encounter_id and l.pet_id = p_pet_id and l.product_id = p_product_id
      and (p_new_charge or i.id <> p_invoice_id)
  ) or (p_new_charge and exists (
    select 1 from public.patient_service_events e
      join public.billing_invoices i on i.id = e.invoice_id and i.status <> 'void'
    where e.encounter_id = p_encounter_id and e.pet_id = p_pet_id and e.product_id = p_product_id
      and e.invoice_id <> p_invoice_id
      and not exists (select 1 from public.patient_service_corrections c where c.service_event_id = e.id)
  )) then
    raise exception 'This visit service already references another invoice. Review the existing charge.' using errcode = 'PT409';
  end if;
end
$$;

create function public.guard_procedure_service_invoice()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform public.check_procedure_service_invoice(new.encounter_id, new.pet_id, new.product_id, new.invoice_id, false);
  return new;
end
$$;
create trigger guard_procedure_service_invoice before insert on public.patient_service_events
  for each row when (new.invoice_id is not null) execute function public.guard_procedure_service_invoice();

create function public.add_procedure_invoice_service(
  p_actor_id uuid, p_item_id uuid, p_invoice_id uuid, p_expected_version integer,
  p_client_id uuid, p_pet_id uuid, p_source jsonb, p_product_id uuid, p_product_version integer,
  p_quantity numeric, p_estimate_id uuid, p_draft_version integer, p_publication_id uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  appointment uuid := (p_source->>'appointment_id')::uuid;
  encounter uuid := (p_source->>'encounter_id')::uuid;
  proc_id uuid := (p_source->>'procedure_id')::uuid;
  inv public.billing_invoices;
  product public.catalog_products;
  prior public.procedure_invoice_links;
  estimate jsonb;
  request jsonb := jsonb_build_object(
    'invoice_id', p_invoice_id, 'expected_version', p_expected_version,
    'client_id', p_client_id, 'pet_id', p_pet_id, 'source', p_source, 'product_id', p_product_id,
    'product_version', p_product_version, 'quantity', p_quantity, 'estimate_id', p_estimate_id,
    'draft_version', p_draft_version, 'publication_id', p_publication_id
  );
begin
  if p_item_id is null or p_invoice_id is null or p_quantity is null
    or p_quantity not between 0.001 and 99999999999.999 or p_quantity <> round(p_quantity,3)
    or p_expected_version < 1 or num_nonnulls(p_estimate_id, p_draft_version, p_publication_id) not in (0, 3) then
    raise exception 'Review the charge quantity, invoice and estimate' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(73260123);
  perform public.care_eligibility_lock();
  perform pg_advisory_xact_lock(hashtextextended(p_item_id::text, 0));
  select * into prior from public.procedure_invoice_links where id = p_item_id;
  if found then
    if prior.actor_id <> actor or prior.request is distinct from request then
      raise exception 'Invoice line identifier already used' using errcode = 'PT409';
    end if;
    return public.procedure_invoice_summary(p_item_id);
  end if;
  select * into inv from public.billing_invoices where id = p_invoice_id for update;
  if inv.version is distinct from p_expected_version
    or (inv.id is not null and (inv.client_id is distinct from p_client_id or inv.status <> 'draft'))
    or exists (select 1 from public.active_procedure_invoice_links() where invoice_id = p_invoice_id
               and pet_id = p_pet_id and product_id = p_product_id)
    or exists (select 1 from public.billing_invoice_items where id = p_item_id)
    or exists (select 1 from public.billing_invoice_items where invoice_id = p_invoice_id
               and pet_id = p_pet_id and product_id = p_product_id)
    or not public.procedure_invoice_available(appointment, proc_id) then
    raise exception 'Recheck the draft. The invoice changed or a charge already exists.' using errcode = 'PT409';
  end if;
  product := public.procedure_service_for_visit(actor, p_client_id, p_pet_id, p_source, p_product_id, p_product_version);
  perform public.check_procedure_service_invoice(encounter, p_pet_id, product.id, p_invoice_id, true);
  if round(p_quantity * product.unit_price_cents) not between 1 and 9223372036854775807 then
    raise exception 'Review the quantity and price' using errcode = '23514';
  end if;
  estimate := public.procedure_estimate_state(appointment, encounter, proc_id, p_pet_id, p_client_id);
  if (estimate is null and p_estimate_id is not null) or
    (estimate is not null and (
      estimate->>'status' is distinct from 'accepted'
      or estimate->>'estimate_id' is distinct from p_estimate_id::text
      or estimate->>'draft_version' is distinct from p_draft_version::text
      or estimate->>'publication_id' is distinct from p_publication_id::text
      or ((estimate->'source') - 'line_id') is distinct from p_source
      or estimate#>>'{service,id}' is distinct from product.id::text
      or estimate#>>'{service,version}' is distinct from product.version::text
      or (estimate->>'quantity')::numeric is distinct from p_quantity
    )) then
    raise exception 'Review the accepted procedure estimate and current fee before invoicing' using errcode = 'PT409';
  end if;
  if inv.id is null then
    inv := public.create_billing_invoice(p_invoice_id, p_client_id);
    if inv.version <> 1 or inv.status <> 'draft' then
      raise exception 'Invoice identifier changed' using errcode = 'PT409';
    end if;
  end if;
  update public.billing_invoices set version = version + 1 where id = inv.id;
  insert into public.procedure_invoice_links(
    id, invoice_id, invoice_version, appointment_id, appointment_version, encounter_id,
    procedure_id, procedure_version, client_id, pet_id, review_id, product_version,
    product_id, description, quantity, unit_price_cents, estimate_id, draft_version, publication_id, actor_id, request
  ) values (
    p_item_id, inv.id, inv.version + 1, appointment, (p_source->>'appointment_version')::integer,
    encounter, proc_id, (p_source->>'procedure_version')::integer, p_client_id, p_pet_id,
    (p_source->>'review_id')::uuid, product.version, product.id, product.name, p_quantity,
    product.unit_price_cents, p_estimate_id, p_draft_version, p_publication_id, actor, request
  );
  return public.procedure_invoice_summary(p_item_id);
end
$$;

-- A previously administered vaccine or medication already created its invoice
-- item. A reviewed association reuses that item without posting a service,
-- adjusting inventory, or performing a treatment.
create function public.link_procedure_treatment_charge(
  p_actor_id uuid, p_client_id uuid, p_pet_id uuid, p_source jsonb,
  p_treatment_id uuid, p_event_version integer, p_invoice_id uuid, p_expected_version integer
) returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  appointment uuid := (p_source->>'appointment_id')::uuid;
  proc_id uuid := (p_source->>'procedure_id')::uuid;
  review public.procedure_billing_reviews;
  prior public.procedure_invoice_links;
  request jsonb := jsonb_build_object(
    'client_id', p_client_id, 'pet_id', p_pet_id, 'source', p_source, 'treatment_id', p_treatment_id,
    'event_version', p_event_version, 'invoice_id', p_invoice_id, 'expected_version', p_expected_version
  );
begin
  perform pg_advisory_xact_lock(73260123);
  perform public.care_eligibility_lock();
  select * into prior from public.procedure_invoice_links where id = p_treatment_id
    and invoice_version = p_expected_version + 1;
  if found then
    if prior.actor_id <> actor or prior.request is distinct from request then
      raise exception 'This treatment charge is already linked' using errcode = 'PT409';
    end if;
    return public.procedure_invoice_summary(p_treatment_id, prior.invoice_version);
  end if;
  perform 1 from public.billing_invoices where id = p_invoice_id and client_id = p_client_id
    and version = p_expected_version and status = 'draft' for update;
  if not found or not public.procedure_invoice_available(appointment, proc_id)
    or exists (select 1 from public.procedure_invoice_links where id = p_treatment_id and treatment_id is null)
    or exists (select 1 from public.active_procedure_invoice_links() where id = p_treatment_id)
    or public.has_current_procedure_estimate(appointment, proc_id) then
    raise exception 'Review the existing charge and estimate' using errcode = 'PT409';
  end if;
  review := public.procedure_billing_visit_review(actor, p_client_id, p_pet_id, p_source);
  if review.decision <> 'treatment' then
    raise exception 'Confirm treatment billing for this procedure first' using errcode = 'PT409';
  end if;
  perform 1 from public.patient_treatments t join public.billing_invoice_items i
    on i.id = t.id and i.invoice_id = t.invoice_id and i.pet_id = t.pet_id and i.product_id = t.product_id
    where t.id = p_treatment_id and t.pet_id = p_pet_id and t.invoice_id = p_invoice_id and not t.historical
    for share of t;
  if not found or not public.procedure_treatment_billing_eligible(appointment, proc_id, p_treatment_id)
    or exists (select 1 from public.patient_treatment_corrections where treatment_id = p_treatment_id)
    or not exists (select 1 from public.treatment_appointment_events e
      where e.treatment_id = p_treatment_id and e.appointment_id = appointment and e.version = p_event_version
        and not exists (select 1 from public.treatment_appointment_events n
          where n.treatment_id = e.treatment_id and n.version > e.version)) then
    raise exception 'Review the treatment and visit again' using errcode = 'PT409';
  end if;
  update public.billing_invoices set version = version + 1 where id = p_invoice_id;
  insert into public.procedure_invoice_links(
    id, invoice_id, invoice_version, appointment_id, appointment_version, encounter_id,
    procedure_id, procedure_version, client_id, pet_id, review_id, treatment_id, actor_id, request,
    product_id, description, quantity, unit_price_cents
  ) select
    p_treatment_id, p_invoice_id, p_expected_version + 1, appointment, (p_source->>'appointment_version')::integer,
    (p_source->>'encounter_id')::uuid, proc_id, (p_source->>'procedure_version')::integer,
    p_client_id, p_pet_id, review.id, p_treatment_id, actor, request,
    b.product_id, b.description, b.quantity, b.unit_price_cents
    from public.billing_invoice_items b where b.id = p_treatment_id;
  return public.procedure_invoice_summary(p_treatment_id);
end
$$;

create function public.retire_procedure_invoice_draft(
  p_actor_id uuid, p_client_id uuid, p_invoice_id uuid, p_expected_version integer, p_reason text, p_item_id uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_dictation_actor(p_actor_id);
  prior public.procedure_invoice_closures;
  link public.procedure_invoice_links;
  inv public.billing_invoices;
begin
  if length(trim(coalesce(p_reason, ''))) not between 1 and 1000 or p_item_id is null then
    raise exception 'Select a proposal and record a reason for retiring it' using errcode = '23514';
  end if;
  perform public.care_eligibility_lock();
  select * into inv from public.billing_invoices where id = p_invoice_id and client_id = p_client_id for update;
  if not found then
    raise exception 'Review the invoice household' using errcode = 'PT409';
  end if;
  select * into prior from public.procedure_invoice_closures
    where invoice_id = inv.id and invoice_version = p_expected_version;
  if found then
    if prior.actor_id <> actor or prior.id <> p_item_id or prior.reason <> trim(p_reason) then
      raise exception 'The draft changed. Review the current proposal.' using errcode = 'PT409';
    end if;
  else
    select * into link from public.active_procedure_invoice_links()
      where invoice_id = inv.id and id = p_item_id;
    if not found or inv.version is distinct from p_expected_version or inv.status <> 'draft' then
      raise exception 'This charge changed. Review the current draft.' using errcode = 'PT409';
    end if;
    -- Removing a clinical association does not remove the real treatment
    -- charge or its consent requirement. Recheck it again at issuance.
    if link.treatment_id is not null then
      if not (public.has_role(actor, 'ADMIN') or public.has_role(actor, 'DVM')) then
        raise exception 'A clinician or administrator must review a treatment correction' using errcode = '42501';
      end if;
      if exists (select 1 from public.procedure_authorization_terms where procedure_id = link.procedure_id)
        and public.procedure_authorization_ready(link.appointment_id, link.procedure_id) is not true then
        raise exception 'Resolve required consent before removing this treatment association' using errcode = 'PT409';
      end if;
    end if;
    insert into public.procedure_invoice_closures(id, linked_version, invoice_id, invoice_version, actor_id, reason)
      values (link.id, link.invoice_version, inv.id, inv.version, actor, trim(p_reason));
    update public.billing_invoices set version = version + 1 where id = inv.id;
  end if;
  return jsonb_build_object('invoice_id', inv.id, 'item_id', p_item_id, 'status', 'retired');
end
$$;

-- Keep the established write entry points, replay checks and invoice locks.
-- Billing tables are part of the inventory module's attested relation set,
-- so these extra checks live at the RPC boundary, not on the ledger tables.
create or replace function public.add_invoice_service(
  p_id uuid, p_invoice_id uuid, p_pet_id uuid, p_product_id uuid, p_quantity numeric
) returns public.billing_invoice_items
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_require_staff();
  result public.billing_invoice_items;
  product public.catalog_products;
  inv public.billing_invoices;
begin
  if p_quantity is null or p_quantity::text in ('NaN','Infinity','-Infinity')
    or p_quantity <= 0 or p_quantity <> round(p_quantity,3) then
    raise exception 'Invalid service quantity' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  select * into result from public.billing_invoice_items where id = p_id;
  if found then
    if result.created_by <> actor or row(result.invoice_id, result.pet_id, result.product_id, result.quantity)
      is distinct from row(p_invoice_id, p_pet_id, p_product_id, p_quantity) then
      raise exception 'Line identifier already used' using errcode = '23514';
    end if;
    return result;
  end if;
  select * into inv from public.billing_invoices where id = p_invoice_id for update;
  if not found or inv.status <> 'draft' then
    raise exception 'A draft invoice is required' using errcode = '23514';
  end if;
  if p_pet_id is not null and not exists (select 1 from public.pets where id = p_pet_id and client_id = inv.client_id) then
    raise exception 'Invoice patient mismatch' using errcode = '23514';
  end if;
  if exists (select 1 from public.procedure_invoice_links where id = p_id)
    or exists (select 1 from public.active_procedure_invoice_links() l
      where l.invoice_id = p_invoice_id and l.pet_id = p_pet_id and l.treatment_id is null
        and l.product_id = p_product_id) then
    raise exception 'This patient already has that linked service on the draft' using errcode = 'PT409';
  end if;
  select * into product from public.catalog_products where id = p_product_id and kind = 'service' and active for share;
  if not found then
    raise exception 'Active service product required' using errcode = '23514';
  end if;
  insert into public.billing_invoice_items(id,invoice_id,pet_id,product_id,description,quantity,unit_price_cents,created_by)
    values (p_id,p_invoice_id,p_pet_id,product.id,product.name,p_quantity,product.unit_price_cents,actor)
    returning * into result;
  update public.billing_invoices set version = version + 1 where id = p_invoice_id;
  return result;
end
$$;

-- The same issue gate applies to the existing generic invoice editor and to
-- this handoff. No client acceptance is inferred from a payment or a booking.
create function public.issue_reviewed_procedure_invoice(
  p_actor_id uuid, p_id uuid, p_expected_version integer, p_expected_items uuid[]
) returns public.billing_invoices language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  actor uuid := public.clinical_require_staff();
  inv public.billing_invoices;
  link public.procedure_invoice_links;
  estimate jsonb;
  reviewed uuid[];
begin
  if actor is distinct from p_actor_id then
    raise exception 'Signed-in staff required' using errcode = '42501';
  end if;
  perform public.care_eligibility_lock();
  select * into inv from public.billing_invoices where id = p_id for update;
  if not found or inv.version is distinct from p_expected_version or inv.status <> 'draft' then
    raise exception 'Invoice changed. Reload before issuing.' using errcode = 'PT409';
  end if;
  -- The ordinary editor cannot unknowingly issue proposals that were absent
  -- from its review. Retired treatment associations still have real charges.
  reviewed := array(
    select distinct l.id from public.procedure_invoice_links l
      left join public.procedure_invoice_closures c on c.id = l.id and c.linked_version = l.invoice_version
    where l.invoice_id = inv.id and (c.id is null or l.treatment_id is not null) order by l.id
  );
  if p_expected_items is null or reviewed is distinct from array(select x from unnest(p_expected_items) x order by x) then
    raise exception 'Review the current procedure charges before issuing.' using errcode = 'PT409';
  end if;
  -- The stock writer records the treatment before the procedure association.
  -- An older editor must not issue it in that gap when the visit has a
  -- matching treatment fee and the practice requires signed permission.
  if exists (
    select 1 from public.patient_treatments t
      join lateral (select ev.appointment_id from public.treatment_appointment_events ev
        where ev.treatment_id = t.id order by ev.version desc limit 1) current_event on true
      join public.appointments a on a.id = current_event.appointment_id and a.pet_id = t.pet_id
      join lateral (select b.snapshot->'planned_procedures' as items from public.appointment_catalog_bindings b
        where b.appointment_id = a.id and b.appointment_version <= a.version
        order by b.appointment_version desc limit 1) plan on true
      cross join lateral jsonb_array_elements(plan.items) item
      join lateral (select r.procedure_id, r.decision from public.procedure_billing_reviews r
        where r.procedure_id = (item->>'id')::uuid order by r.version desc limit 1) fee on fee.decision = 'treatment'
    where t.invoice_id = inv.id and not t.historical
      and public.procedure_treatment_billing_eligible(a.id, fee.procedure_id, t.id)
      and not exists (select 1 from public.current_procedure_treatment_links() current_link
        where current_link.appointment_id = a.id and current_link.treatment_id = t.id)
      and case when a.status = 'COMPLETED'
        then exists (select 1 from public.procedure_authorization_closeouts f
          where f.appointment_id = a.id and f.procedure_id = fee.procedure_id and f.required)
        else exists (select 1 from public.procedure_authorization_terms where procedure_id = fee.procedure_id)
      end
  ) then
    raise exception 'Link the recorded treatment to its procedure and review required consent before issuing.' using errcode = 'PT409';
  end if;
  -- A corrected association never bypasses an earlier required approval.
  for link in select l.* from public.procedure_invoice_links l
    join public.procedure_invoice_closures c on c.id = l.id and c.linked_version = l.invoice_version
    where l.invoice_id = inv.id and l.treatment_id is not null
    order by l.appointment_id, l.procedure_id
  loop
    if exists (select 1 from public.procedure_authorization_terms where procedure_id = link.procedure_id)
      and public.procedure_authorization_ready(link.appointment_id, link.procedure_id) is not true then
      raise exception 'Review required consent for the original treatment.' using errcode = 'PT409';
    end if;
  end loop;
  for link in select * from public.active_procedure_invoice_links() where invoice_id = inv.id
    order by appointment_id, procedure_id
  loop
    perform 1 from public.appointments a
    join public.appointment_clinical_links l on l.appointment_id = a.id and l.encounter_id = link.encounter_id
    join public.pets p on p.id = a.pet_id and p.client_id = a.client_id
    join lateral (select b.snapshot->'planned_procedures' as items from public.appointment_catalog_bindings b
      where b.appointment_id = a.id and b.appointment_version <= a.version
      order by b.appointment_version desc limit 1) plan on true
    where a.id = link.appointment_id and a.pet_id = link.pet_id and a.client_id = link.client_id
      and inv.client_id = link.client_id and a.status in ('SCHEDULED','CONFIRMED','COMPLETED')
      and l.context = public.appointment_clinical_context(a)
      and plan.items @> jsonb_build_array(jsonb_build_object('id',link.procedure_id,'version',link.procedure_version))
      and plan.items = (select b.snapshot->'planned_procedures' from public.appointment_catalog_bindings b
        where b.appointment_id = a.id and b.appointment_version <= l.appointment_version
        order by b.appointment_version desc limit 1)
    for share of a, p;
    if not found then
      raise exception 'Review the appointment and patient before issuing' using errcode = 'PT409';
    end if;
    -- Implemented by the procedure authorization migration. A procedure with
    -- no configured consent requirement passes this check.
    if public.procedure_authorization_ready(link.appointment_id, link.procedure_id) is not true then
      raise exception 'Review the required procedure authorization before issuing' using errcode = 'PT409';
    end if;
    if link.estimate_id is not null then
      estimate := public.current_procedure_estimate(link.appointment_id, link.encounter_id, link.procedure_id,
        link.pet_id, link.client_id);
      if estimate->>'decision' is distinct from 'accept'
        or estimate->>'publication_id' is distinct from link.publication_id::text
        or estimate->>'draft_version' is distinct from link.draft_version::text
        or estimate->>'estimate_id' is distinct from link.estimate_id::text then
        raise exception 'The accepted procedure estimate changed. Review before issuing.' using errcode = 'PT409';
      end if;
    end if;
    if link.treatment_id is not null then
      perform 1 from public.patient_treatments where id = link.treatment_id for share;
      if exists (select 1 from public.patient_treatment_corrections where treatment_id = link.treatment_id)
        or not public.procedure_treatment_billing_eligible(link.appointment_id, link.procedure_id, link.treatment_id)
        or not exists (select 1 from public.treatment_appointment_events e
          where e.treatment_id = link.treatment_id and e.appointment_id = link.appointment_id
            and e.version = (link.request->>'event_version')::integer
            and not exists (select 1 from public.treatment_appointment_events n
              where n.treatment_id = e.treatment_id and n.version > e.version))
        or not exists (select 1 from public.billing_invoice_items b
          where b.id = link.treatment_id and b.invoice_id = inv.id and b.pet_id = link.pet_id
            and b.product_id = link.product_id and b.amount_cents = link.amount_cents) then
        raise exception 'The linked treatment changed. Review it before issuing.' using errcode = 'PT409';
      end if;
    else
      -- Freeze the exact reviewed amount, then post once in this transaction.
      -- A blocked or stale approval rolls back every proposed posting.
      perform 1 from public.procedures where id = link.procedure_id and provided
        and version = link.procedure_version for share;
      if not found or not exists (
        select 1 from public.procedure_billing_reviews r where r.id = link.review_id
          and public.procedure_billing_review_snapshot(r)->>'current' = 'true'
      ) then
        raise exception 'The fee review changed. Retire this suggestion and review the fee.' using errcode = 'PT409';
      end if;
      perform 1 from public.catalog_products where id = link.product_id and version = link.product_version
        and active and kind = 'service' and unit_price_cents = link.unit_price_cents
        and name = link.description for share;
      if not found or exists (select 1 from public.billing_invoice_items b where b.id = link.id
        or (b.invoice_id = inv.id and b.pet_id = link.pet_id and b.product_id = link.product_id)) then
        raise exception 'The reviewed service changed or is already on this invoice.' using errcode = 'PT409';
      end if;
      insert into public.billing_invoice_items(id, invoice_id, pet_id, product_id, description,
        quantity, unit_price_cents, created_by) values
        (link.id, inv.id, link.pet_id, link.product_id, link.description, link.quantity, link.unit_price_cents, actor);
    end if;
  end loop;
  if not exists (select 1 from public.billing_invoice_items where invoice_id = inv.id) then
    raise exception 'Invoice requires at least one item' using errcode = '23514';
  end if;
  update public.billing_invoices set status = 'issued', issued_at = now(),
    total_cents = (select sum(amount_cents) from public.billing_invoice_items where invoice_id = p_id)
    where id = p_id returning * into inv;
  return inv;
end
$$;

create or replace function public.issue_billing_invoice(p_id uuid, p_expected_version integer)
returns public.billing_invoices language sql security definer set search_path = public, pg_temp
as $$
  select public.issue_reviewed_procedure_invoice(public.clinical_require_staff(), p_id, p_expected_version, '{}'::uuid[])
$$;

-- Include unposted service suggestions in the staff draft preview. After issue
-- the standard immutable invoice document already includes each posted line.
create or replace function public.read_invoice_document(p_invoice_id uuid, p_client_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  doc jsonb;
  suggestions jsonb;
  subtotal numeric;
begin
  perform public.clinical_require_staff();
  doc := public.invoice_document_internal(p_invoice_id, p_client_id);
  if doc->>'status' = 'draft' then
    select jsonb_agg(jsonb_build_object(
      'id', l.id, 'description', l.description, 'quantity', l.quantity::text,
      'unit_price_cents', l.unit_price_cents::text, 'amount_cents', l.amount_cents::text
    ) order by l.invoice_version), sum(l.amount_cents) into suggestions, subtotal
      from public.active_procedure_invoice_links() l
      where l.invoice_id = p_invoice_id and l.client_id = p_client_id and l.treatment_id is null;
    if suggestions is not null then
      doc := doc || jsonb_build_object('items', (doc->'items') || suggestions,
        'total_cents', ((doc->>'total_cents')::numeric + subtotal)::text);
    end if;
  end if;
  return doc;
end
$$;

-- Reverse links from the ordinary household editors. Keep the read bounded to
-- the displayed estimates and invoices and the current household.
create function public.read_procedure_billing_origins(
  p_actor_id uuid, p_client_id uuid, p_estimate_ids uuid[], p_invoice_ids uuid[]
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if public.clinical_require_staff() is distinct from p_actor_id then
    raise exception 'Signed-in staff required' using errcode = '42501';
  end if;
  if p_client_id is null or cardinality(p_estimate_ids) > 100 or cardinality(p_invoice_ids) > 100 then
    raise exception 'Select one household page' using errcode = '23514';
  end if;
  return jsonb_build_object(
    'actor_id', p_actor_id, 'client_id', p_client_id,
    'estimates', coalesce((select jsonb_agg(jsonb_build_object(
      'id', l.estimate_id, 'pet_id', l.pet_id, 'appointment_id', l.appointment_id,
      'encounter_id', l.encounter_id, 'procedure_id', l.procedure_id, 'name', p.name,
      'retired', exists (select 1 from public.procedure_estimate_retirements r where r.estimate_id = l.estimate_id)))
      from public.procedure_estimate_links l join public.procedures p on p.id = l.procedure_id
      where l.client_id = p_client_id and l.estimate_id = any(p_estimate_ids) and l.draft_version = 1), '[]'),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object(
      'id', l.invoice_id, 'pet_id', l.pet_id, 'appointment_id', l.appointment_id,
      'encounter_id', l.encounter_id, 'procedure_id', l.procedure_id, 'name', p.name,
      'retired', c.id is not null, 'treatment', l.treatment_id is not null,
      'item_id', l.id, 'linked_version', l.invoice_version, 'invoice_version', i.version,
      'description', l.description, 'quantity', l.quantity::text, 'unit_price_cents', l.unit_price_cents::text,
      'amount_cents', l.amount_cents::text) order by l.invoice_version)
      from public.procedure_invoice_links l join public.procedures p on p.id = l.procedure_id
      join public.billing_invoices i on i.id = l.invoice_id
      left join public.procedure_invoice_closures c on c.id = l.id and c.linked_version = l.invoice_version
      where l.client_id = p_client_id and l.invoice_id = any(p_invoice_ids)), '[]')
  );
end
$$;

do $$
declare f record;
begin
  for f in select oid::regprocedure signature, proname from pg_proc
    where pronamespace = 'public'::regnamespace and proname in (
      'active_procedure_invoice_links','current_procedure_treatment_links','has_current_procedure_estimate',
      'procedure_billing_review_snapshot','read_procedure_billing_reviews','save_procedure_billing_review',
      'procedure_finance_plan','procedure_billing_visit_review','procedure_service_for_visit','procedure_estimate_source',
      'guard_retired_procedure_estimate','require_procedure_estimate_link','procedure_estimate_draft','procedure_estimate_state',
      'current_procedure_estimate','procedure_invoice_summary','read_procedure_billing',
      'procedure_treatment_billing_eligible','check_procedure_service_invoice','guard_procedure_service_invoice',
      'procedure_invoice_available','add_procedure_invoice_service','link_procedure_treatment_charge',
      'retire_procedure_invoice_draft','add_invoice_service','issue_billing_invoice',
      'read_procedure_billing_origins','read_invoice_document','retire_procedure_estimate','issue_reviewed_procedure_invoice'
    )
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f.signature);
    if f.proname in (
      'read_procedure_billing_reviews','save_procedure_billing_review','procedure_estimate_draft',
      'read_procedure_billing','add_procedure_invoice_service','link_procedure_treatment_charge',
      'retire_procedure_invoice_draft','read_procedure_billing_origins','read_invoice_document','retire_procedure_estimate','issue_reviewed_procedure_invoice',
      'add_invoice_service','issue_billing_invoice'
    ) then
      execute format('grant execute on function %s to authenticated', f.signature);
    end if;
  end loop;
end
$$;
