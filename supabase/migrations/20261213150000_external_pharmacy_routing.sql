-- The signed native order remains the clinical source. These events record
-- staff actions outside the app. They never send, release, dispense or bill.
create table public.external_pharmacy_events (
  id uuid primary key,
  authorization_id uuid not null references public.native_prescription_authorizations(id),
  authorization_hash text not null check (authorization_hash ~ '^[a-f0-9]{64}$'),
  event_version integer not null check (event_version > 0),
  prior_event_id uuid unique,
  stage text not null check (stage in ('prepared','in_progress','submitted','received','declined','not_sent','resolved')),
  destination jsonb not null,
  note text,
  actor_id uuid not null references public.profiles(id),
  actor_name text,
  session_id uuid not null,
  request jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (authorization_id,event_version),
  unique (authorization_id,id),
  foreign key (authorization_id,prior_event_id) references public.external_pharmacy_events(authorization_id,id),
  check ((prior_event_id is null) = (event_version=1)),
  check ((stage in ('prepared','in_progress')) = (note is null))
);
alter table public.external_pharmacy_events enable row level security;
revoke all on public.external_pharmacy_events from public,anon,authenticated,service_role;
create trigger immutable_record before update or delete on public.external_pharmacy_events
  for each row execute function public.guard_inquiry_history();
create trigger reject_document_capability before insert on public.external_pharmacy_events
  for each row execute function public.reject_persisted_document_capability();
create trigger pharmacy_event_audit after insert on public.external_pharmacy_events
  for each row execute function public.native_rx_audit();

-- Independent practice-wide switches. The absence of a decision means off.
-- Keep the change history separate from signed orders and submission evidence.
create table public.external_pharmacy_portal_changes (
  id uuid primary key,
  provider text not null check (provider in ('vetsource','vetcove')),
  revision integer not null check (revision>0),
  enabled boolean not null,
  actor_id uuid not null references public.profiles(id),
  session_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(provider,revision)
);
alter table public.external_pharmacy_portal_changes enable row level security;
revoke all on public.external_pharmacy_portal_changes from public,anon,authenticated,service_role;
create trigger immutable_record before update or delete on public.external_pharmacy_portal_changes
  for each row execute function public.guard_inquiry_history();
create trigger pharmacy_portal_audit after insert on public.external_pharmacy_portal_changes
  for each row execute function public.native_rx_audit();

create function public.external_pharmacy_portals() returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_object_agg(p.name,jsonb_build_object(
    'enabled',coalesce(c.enabled,false),'revision',coalesce(c.revision,0)))
  from (values ('vetsource'),('vetcove')) p(name)
  left join lateral (
    select enabled,revision from public.external_pharmacy_portal_changes
      where provider=p.name order by revision desc limit 1
  ) c on true
$$;

create function public.read_external_pharmacy_portals(p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform public.clinical_dictation_actor(p_actor_id);
  perform public.native_rx_require_admin();
  return jsonb_build_object('version',1,'actor_id',p_actor_id,'portals',public.external_pharmacy_portals());
end $$;

create function public.set_external_pharmacy_portal(p_actor_id uuid,p_id uuid,p_provider text,
    p_enabled boolean,p_expected_revision integer)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare
  saved public.external_pharmacy_portal_changes;
  setting jsonb;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  perform public.native_rx_require_admin();
  if p_id is null or p_provider is null or p_provider not in ('vetsource','vetcove')
    or p_enabled is null or p_expected_revision is null or p_expected_revision<0 then
    raise exception 'Select a supported portal and its current revision' using errcode='23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('external-pharmacy-portals',0));
  perform public.clinical_dictation_actor(p_actor_id);
  perform public.native_rx_require_admin();
  select * into saved from public.external_pharmacy_portal_changes where id=p_id;
  if found then
    if saved.actor_id<>p_actor_id or saved.provider<>p_provider or saved.enabled<>p_enabled
      or saved.revision-1<>p_expected_revision then
      raise exception 'Portal action ID already used' using errcode='23505';
    end if;
    return saved.revision;
  end if;
  setting:=public.external_pharmacy_portals()->p_provider;
  if (setting->>'revision')::integer is distinct from p_expected_revision then
    raise exception 'Portal settings changed. Refresh and review.' using errcode='PT409';
  end if;
  if setting->'enabled'=to_jsonb(p_enabled) then
    raise exception 'No portal change requested' using errcode='23514';
  end if;
  insert into public.external_pharmacy_portal_changes(id,provider,revision,enabled,actor_id,session_id)
    values(p_id,p_provider,p_expected_revision+1,p_enabled,p_actor_id,public.next_visit_review_session());
  return p_expected_revision+1;
end $$;

-- Turning a portal back on cannot silently reactivate an older selection.
create function public.external_pharmacy_destination_current(d jsonb,settings jsonb)
returns boolean language sql immutable set search_path=public,pg_temp as $$
  select coalesce(case when d->>'provider' in ('vetsource','vetcove') then
    d->>'method'='portal' and settings->(d->>'provider')->'enabled'='true'::jsonb
      and settings->(d->>'provider')->'revision'=d->'portal_revision'
    when d->>'provider'='owner' then d->>'method'='paper'
    else d->>'provider' in ('cvs','walgreens','other') end,false)
$$;

-- Portals have fixed destinations, without user-supplied URLs or contact overrides.
-- A chain name is insufficient to identify a retail pharmacy.
create function public.external_pharmacy_destination(d jsonb) returns jsonb
language plpgsql immutable set search_path=public,pg_temp as $$
declare
  brand text;
  method text;
begin
  brand:=public.native_rx_text(d->'provider',15);
  method:=public.native_rx_text(d->'method',15);
  -- The client may take the signed original to their pharmacy of choice.
  -- There is no network, retailer, or destination override on this path.
  if d=jsonb_build_object('provider','owner','method','paper',
      'name',null,'address',null,'phone',null,'fax',null,'service',null) then
    return d;
  end if;
  if brand in ('vetsource','vetcove') and public.native_rx_revision(d->'portal_revision') is not null
      and d=jsonb_build_object('provider',brand,'method','portal','portal_revision',d->'portal_revision',
        'name',null,'address',null,'phone',null,'fax',null,'service',null) then
    return d;
  end if;
  perform public.native_rx_keys(d,array['provider','method','name','address','phone','fax','service']);
  if brand not in ('cvs','walgreens','other') or method not in ('phone','fax','paper','external_erx')
    or (brand='other')<>(d->'name'<>'null'::jsonb)
    or (method='fax')<>(d->'fax'<>'null'::jsonb)
    or (method='external_erx')<>(d->'service'<>'null'::jsonb)
    or public.native_rx_text(d->'phone',10) !~ '^[2-9][0-9]{2}[2-9][0-9]{6}$'
    or d::text ~* '(https?://|www\.|@)'
    or exists (select 1 from unnest(array[d->>'name',d->>'address',d->>'service']) label
      where regexp_replace(lower(normalize(label,NFKC)),'[^a-z0-9]','','g') ~ '(chewy|practicehub|vetsource|vetcove)') then
    raise exception 'Choose a specific pharmacy with verified contact details' using errcode='23514';
  end if;
  perform public.native_rx_text(d->'address',300);
  if brand='other' then perform public.native_rx_text(d->'name',120); end if;
  if method='external_erx' then perform public.native_rx_text(d->'service',100); end if;
  if method='fax' and public.native_rx_text(d->'fax',10) !~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' then
    raise exception 'Verify this pharmacy fax number' using errcode='23514';
  end if;
  return d;
end $$;

create function public.external_pharmacy_event_view(e public.external_pharmacy_events) returns jsonb
language sql stable set search_path=public,pg_temp as $$
  select to_jsonb(e)-'session_id'-'request'
$$;

create function public.external_pharmacy_order_state(d jsonb, terminal text, patient_current boolean, local_day date)
returns text language sql stable set search_path=public,pg_temp as $$
  select case when terminal='cancel' then 'cancelled'
    when terminal='replace' then 'replaced'
    when patient_current is not true then 'inactive'
    when d#>>'{artifact,expires_on}' < to_char(local_day,'YYYY-MM-DD') then 'expired'
    when d#>>'{artifact,starts_on}' > to_char(local_day,'YYYY-MM-DD') then 'future'
    else 'active' end
$$;

-- A local cancellation cannot retract an external submission. Also catch a
-- handoff with unknown outcome, even if nobody has recorded submission yet.
create function public.external_pharmacy_follow_up(state text, stage text) returns boolean
language sql immutable set search_path=public,pg_temp as $$
  select coalesce(stage in ('in_progress','submitted')
    or (stage='declined' and state='active')
    or (stage='received' and state in ('cancelled','replaced','inactive')),false)
$$;

-- Include ancestors so that replacing a replacement cannot evade an earlier
-- outstanding stop. A terminal native order cannot start a new handoff.
create function public.external_pharmacy_blocker(p_id uuid) returns uuid
language sql stable security definer set search_path=public,pg_temp as $$
  with recursive prior(id) as (
    select authorization_id from public.native_prescription_authorization_events where replacement_id=p_id
    union
    select e.authorization_id from public.native_prescription_authorization_events e
      join prior p on p.id=e.replacement_id
  )
  select p.id from prior p join lateral (
    select stage from public.external_pharmacy_events where authorization_id=p.id order by event_version desc limit 1
  ) h on true where public.external_pharmacy_follow_up('replaced',h.stage)
  order by p.id limit 1
$$;

-- This single eligibility check is shared by detail review and every new
-- event. All changes serialize on the lock used by cancel and replace.
create function public.external_pharmacy_context(p_actor_id uuid,p_authorization_id uuid,p_pet_id uuid,p_client_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  d jsonb;
  pet public.pets;
  terminal public.native_prescription_authorization_events;
  status text;
  prescriber jsonb;
  eligible boolean:=false;
begin
  perform pg_advisory_xact_lock(hashtextextended('native-prescription-authorization:'||p_authorization_id::text,0));
  perform public.clinical_dictation_actor(p_actor_id);
  d:=public.native_rx_verified_authorization(p_authorization_id);
  if d is null or d->>'pet_id' is distinct from p_pet_id::text or d->>'client_id' is distinct from p_client_id::text
      or d#>>'{artifact,fulfillment_mode}' is distinct from 'external_pharmacy'
      or d#>'{context,draft,fields,product_id}' is distinct from 'null'::jsonb then
    raise exception 'Exact signed external order, patient and household required' using errcode='23514';
  end if;
  select * into pet from public.pets where id=p_pet_id for share;
  perform pg_advisory_xact_lock_shared(hashtextextended('external-pharmacy-portals',0));
  select * into terminal from public.native_prescription_authorization_events
    where authorization_id=p_authorization_id order by event_version desc limit 1;
  status:=public.external_pharmacy_order_state(d,terminal.action,
    pet.client_id=p_client_id and pet.archived_at is null and pet.deceased_at is null,
    (clock_timestamp() at time zone 'America/Denver')::date);
  -- A different current DVM may document a stop after cancellation. Only
  -- the original signer can start or complete an active submission.
  if d->>'signed_by'=p_actor_id::text or status not in ('active','future') then
    begin
      prescriber:=public.native_rx_require_dvm();
      eligible:=d->>'signed_by'=p_actor_id::text and prescriber->>'name'=d#>>'{artifact,signature_name}'
        and prescriber#>>'{configuration,fields,license_number}'=d#>>'{artifact,prescriber,license_number}'
        and prescriber#>>'{configuration,fields,license_state}'=d#>>'{artifact,prescriber,license_state}';
    exception when insufficient_privilege then eligible:=false;
    end;
  end if;
  perform public.clinical_dictation_actor(p_actor_id);
  return jsonb_build_object('version',1,'actor_id',p_actor_id,'authorization_id',p_authorization_id,
    'authorization_hash',d->'authorization_hash','pet_id',p_pet_id,'client_id',p_client_id,
    'artifact',d->'artifact','state',status,'signer_eligible',coalesce(eligible,false),
    'portals',public.external_pharmacy_portals(),
    'can_resolve',status not in ('active','future') and prescriber is not null,
    'replacement_id',terminal.replacement_id,'blocked_by',public.external_pharmacy_blocker(p_authorization_id));
end $$;

create function public.read_external_pharmacy_route(p_actor_id uuid,p_authorization_id uuid,p_pet_id uuid,p_client_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  review jsonb;
  previous jsonb;
  history jsonb;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  review:=public.external_pharmacy_context(p_actor_id,p_authorization_id,p_pet_id,p_client_id);
  select coalesce(jsonb_agg(public.external_pharmacy_event_view(e) order by e.event_version desc),'[]'::jsonb)
    into history from public.external_pharmacy_events e where e.authorization_id=p_authorization_id;
  -- Reuse requires a fresh confirmation. Never suggest a different patient's
  -- pharmacy or a route that was declined, replaced or cancelled.
  if review->>'state'='active' then
    select h.destination into previous from public.native_prescription_authorizations a
      join lateral (select e.* from public.external_pharmacy_events e where e.authorization_id=a.id
        order by e.event_version desc limit 1) h on true
      where a.pet_id=p_pet_id and a.client_id=p_client_id and a.id<>p_authorization_id
        and h.stage in ('submitted','received')
        and h.destination->>'provider'<>'owner'
        and public.external_pharmacy_destination_current(h.destination,review->'portals')
        and not exists(select 1 from public.native_prescription_authorization_events t where t.authorization_id=a.id)
      order by h.created_at desc,h.id desc limit 1;
  end if;
  return review||jsonb_build_object('events',history,'previous_destination',previous);
end $$;

-- A lost reply can be recovered without opening a second attempt. The action
-- lock makes a same-id retry wait for any in-flight transaction to finish.
create function public.read_external_pharmacy_event(p_actor_id uuid,p_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare e public.external_pharmacy_events;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('external-pharmacy-operation:'||p_id::text,0));
  perform public.clinical_dictation_actor(p_actor_id);
  select * into e from public.external_pharmacy_events where id=p_id and actor_id=p_actor_id;
  if not found then return null; end if;
  return public.external_pharmacy_event_view(e);
end $$;

create function public.record_external_pharmacy_event(p_actor_id uuid,p_id uuid,p_request jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  aid uuid;
  previous uuid;
  action text;
  review jsonb;
  current_event public.external_pharmacy_events;
  saved public.external_pharmacy_events;
  destination jsonb;
  note text;
  status text;
begin
  if p_id is null then raise exception 'Action ID required' using errcode='23514'; end if;
  perform pg_advisory_xact_lock(hashtextextended('external-pharmacy-operation:'||p_id::text,0));
  perform public.clinical_dictation_actor(p_actor_id);
  select * into saved from public.external_pharmacy_events where id=p_id;
  if found then
    if saved.actor_id<>actor or saved.request is distinct from p_request then
      raise exception 'Action ID already used' using errcode='23505';
    end if;
    return public.external_pharmacy_event_view(saved);
  end if;

  -- Migration 228 additionally matches a submitted original to its exact seal.
  -- Keep historical and handwritten submissions unchanged.
  if p_request ? 'paper_seal_id' then
    perform public.native_rx_uuid(p_request->'paper_seal_id');
    if p_request->>'stage' is distinct from 'submitted' then
      raise exception 'Paper seal requires a handoff' using errcode='23514';
    end if;
  end if;
  perform public.native_rx_keys(p_request-'paper_seal_id',array['authorization_id','authorization_hash','pet_id','client_id',
    'expected_event_id','stage','destination','note','attest_review','attest_noncontrolled']);
  aid:=public.native_rx_uuid(p_request->'authorization_id');
  previous:=public.native_rx_uuid(p_request->'expected_event_id',true);
  action:=public.native_rx_text(p_request->'stage',20);
  if action not in ('prepared','in_progress','submitted','received','declined','not_sent','resolved')
      or p_request->'attest_review' is distinct from 'true'::jsonb
      or jsonb_typeof(p_request->'attest_noncontrolled') is distinct from 'boolean'
      or (action='prepared')<>(p_request->'destination'<>'null'::jsonb)
      or (action in ('prepared','in_progress'))<>(p_request->'note'='null'::jsonb) then
    raise exception 'Exact pharmacy action and confirmation required' using errcode='23514';
  end if;
  if action='prepared' then destination:=public.external_pharmacy_destination(p_request->'destination'); end if;
  if action not in ('prepared','in_progress') then
    note:=public.native_rx_text(p_request->'note',500);
    if note ~* '(https?://|www\.|@)' then
      raise exception 'Use a reference or a brief note without links or email addresses' using errcode='23514';
    end if;
  end if;
  if action in ('in_progress','submitted','not_sent','resolved') then
    perform pg_advisory_xact_lock(hashtextextended('native-prescriber:'||actor::text,0));
  end if;
  review:=public.external_pharmacy_context(actor,aid,public.native_rx_uuid(p_request->'pet_id'),
    public.native_rx_uuid(p_request->'client_id'));
  status:=review->>'state';
  select * into current_event from public.external_pharmacy_events
    where authorization_id=aid order by event_version desc limit 1;
  if review->'authorization_hash' is distinct from p_request->'authorization_hash'
      or previous is distinct from current_event.id then
    raise exception 'Order or pharmacy history changed. Refresh and review.' using errcode='PT409';
  end if;
  if action='resolved' and review->'can_resolve' is distinct from 'true'::jsonb then
    raise exception 'A currently eligible veterinarian must document stop follow-up' using errcode='42501';
  end if;
  if action in ('in_progress','submitted','not_sent') and review->'signer_eligible' is distinct from 'true'::jsonb then
    raise exception 'Current original prescribing veterinarian required' using errcode='42501';
  end if;
  -- A prior submission made outside the app must be documented honestly.
  -- Only a signer can record it, with the same review as a fresh handoff.
  if p_request->'attest_noncontrolled' is distinct from
      to_jsonb(action='in_progress' or (action='submitted' and coalesce(current_event.stage='prepared',false))) then
    raise exception 'Confirm noncontrolled status at the start of a handoff' using errcode='23514';
  end if;

  -- A disabled portal cannot be selected, started, or used to log a new
  -- direct handoff. Existing attempts still need truthful outcome recording.
  if (action in ('prepared','in_progress') or (action='submitted' and current_event.stage='prepared'))
      and not public.external_pharmacy_destination_current(coalesce(destination,current_event.destination),review->'portals') then
    raise exception 'Pharmacy access changed. Refresh and choose an available destination.' using errcode='PT409';
  end if;
  -- No re-routing while a pharmacy might already have the order. Submission
  -- represents an explicit human report. A pharmacy reply never records a fill.
  if not coalesce(case action
    when 'prepared' then status='active' and review->'blocked_by'='null'::jsonb
      and (current_event.id is null or current_event.stage in ('prepared','not_sent','declined'))
    when 'in_progress' then status='active' and review->'blocked_by'='null'::jsonb and current_event.stage='prepared'
    when 'submitted' then status='active' and review->'blocked_by'='null'::jsonb
      and current_event.stage in ('in_progress','prepared')
    when 'not_sent' then status='active' and current_event.stage='in_progress'
    when 'received' then status='active' and current_event.stage='submitted'
    when 'declined' then status='active' and current_event.stage in ('submitted','received')
    when 'resolved' then status not in ('active','future') and public.external_pharmacy_follow_up(status,current_event.stage)
    else false end,false) then
    raise exception 'The current order or handoff prevents this action. Refresh and check with the pharmacy.' using errcode='PT409';
  end if;
  perform public.clinical_dictation_actor(p_actor_id);
  insert into public.external_pharmacy_events(id,authorization_id,authorization_hash,event_version,prior_event_id,
      stage,destination,note,actor_id,actor_name,session_id,request)
    values(p_id,aid,review->>'authorization_hash',coalesce(current_event.event_version,0)+1,previous,
      action,coalesce(destination,current_event.destination),note,actor,(select full_name from public.profiles where id=actor),
      public.next_visit_review_session(),p_request)
    returning * into saved;
  return public.external_pharmacy_event_view(saved);
end $$;

-- Read-only queue. Use stable signed time + ID for paging even as staff work
-- through the list. Detail and writes verify the full original evidence again.
create function public.list_external_pharmacy_work(p_actor_id uuid,p_filter text,p_search text,p_after uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  today date:=(clock_timestamp() at time zone 'America/Denver')::date;
  settings jsonb:=public.external_pharmacy_portals();
  cursor_time timestamptz;
  result jsonb;
begin
  if p_filter is null or p_filter not in ('open','follow_up','all')
    or p_search is null or length(p_search)>80 or p_search<>btrim(p_search) then
    raise exception 'Choose a valid queue filter' using errcode='23514';
  end if;
  if p_after is not null then
    select (document->>'signed_at')::timestamptz into cursor_time
      from public.native_prescription_authorizations where id=p_after
      and document#>>'{artifact,fulfillment_mode}'='external_pharmacy';
    if not found then raise exception 'Unknown page cursor' using errcode='23514'; end if;
  end if;
  with orders as (
    select a.id authorization_id,a.pet_id,a.client_id,
      a.document#>>'{artifact,patient,name}' pet_name,a.document#>>'{artifact,household,name}' client_name,
      a.document#>>'{artifact,medication,name}' medication,a.document#>>'{artifact,medication,strength}' strength,
      a.document#>>'{artifact,signature_name}' signer,(a.document->>'signed_at')::timestamptz signed_at,
      a.document#>>'{artifact,expires_on}' expires_on,
      public.external_pharmacy_order_state(a.document,t.action,
        p.client_id=a.client_id and p.archived_at is null and p.deceased_at is null,today) state,
      h.stage,h.destination->>'provider' provider,h.destination->>'name' pharmacy_name,
      coalesce(h.stage in ('prepared','in_progress') and
        not public.external_pharmacy_destination_current(h.destination,settings),false) recheck_destination,
      greatest(h.created_at,t.created_at,(a.document->>'signed_at')::timestamptz) updated_at
    from public.native_prescription_authorizations a join public.pets p on p.id=a.pet_id
    left join lateral (select action,created_at from public.native_prescription_authorization_events
      where authorization_id=a.id order by event_version desc limit 1) t on true
    left join lateral (select stage,destination,created_at from public.external_pharmacy_events
      where authorization_id=a.id order by event_version desc limit 1) h on true
    where a.document#>>'{artifact,fulfillment_mode}'='external_pharmacy'
      and a.document#>'{context,draft,fields,product_id}'='null'::jsonb
      and (p_after is null or ((a.document->>'signed_at')::timestamptz,a.id)<(cursor_time,p_after))
  ), flagged as (
    select o.*,(public.external_pharmacy_follow_up(o.state,o.stage)
      or (o.recheck_destination and o.state='active')) follow_up from orders o
  ), page as materialized (
    select * from flagged
    where (p_filter='all' or follow_up or (p_filter='open' and state in ('active','future') and stage is distinct from 'received'))
      and (p_search='' or strpos(lower(concat_ws(' ',pet_name,client_name,medication,strength,provider,pharmacy_name,signer)),lower(p_search))>0
        or (replace(p_search,'-','') ~ '^[a-fA-F0-9]{8,32}$'
          and starts_with(replace(authorization_id::text,'-',''),lower(replace(p_search,'-','')))))
    order by signed_at desc,authorization_id desc limit 26
  ), visible as (select * from page order by signed_at desc,authorization_id desc limit 25)
  select jsonb_build_object('version',1,'actor_id',actor,
    'items',coalesce(jsonb_agg(to_jsonb(v) order by signed_at desc,authorization_id desc),'[]'::jsonb),
    'next_after',case when (select count(*) from page)>25
      then (select authorization_id from visible order by signed_at,authorization_id limit 1) end)
    into result from visible v;
  return result;
end $$;

revoke all on function public.external_pharmacy_destination(jsonb),
  public.external_pharmacy_portals(),
  public.external_pharmacy_destination_current(jsonb,jsonb),
  public.read_external_pharmacy_portals(uuid),
  public.set_external_pharmacy_portal(uuid,uuid,text,boolean,integer),
  public.external_pharmacy_event_view(public.external_pharmacy_events),
  public.external_pharmacy_order_state(jsonb,text,boolean,date),
  public.external_pharmacy_follow_up(text,text),
  public.external_pharmacy_blocker(uuid),
  public.external_pharmacy_context(uuid,uuid,uuid,uuid),
  public.read_external_pharmacy_route(uuid,uuid,uuid,uuid),
  public.read_external_pharmacy_event(uuid,uuid),
  public.record_external_pharmacy_event(uuid,uuid,jsonb),
  public.list_external_pharmacy_work(uuid,text,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.read_external_pharmacy_route(uuid,uuid,uuid,uuid),
  public.read_external_pharmacy_portals(uuid),
  public.set_external_pharmacy_portal(uuid,uuid,text,boolean,integer),
  public.read_external_pharmacy_event(uuid,uuid),
  public.record_external_pharmacy_event(uuid,uuid,jsonb),
  public.list_external_pharmacy_work(uuid,text,text,uuid)
  to authenticated;
notify pgrst,'reload schema';
