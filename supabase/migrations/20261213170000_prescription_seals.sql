-- Only the digest of the two printed credentials crosses this boundary.
-- Each issue supersedes all older originals on this authorization. Revocation
-- appends a tombstone and preserves both the issue and its verification history.
create table public.prescription_seal_events (
  id uuid primary key,
  authorization_id uuid not null references public.native_prescription_authorizations(id),
  authorization_hash text not null check (authorization_hash ~ '^[0-9a-f]{64}$'),
  event_id uuid not null,
  event_version integer not null check (event_version>0),
  action text not null check (action in ('issue','revoke')),
  prior_seal_id uuid,
  digest text unique check (digest ~ '^[0-9a-f]{64}$'),
  actor_id uuid not null references public.profiles(id),
  session_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (authorization_id,id),
  unique (authorization_id,event_version),
  foreign key (authorization_id,event_id) references public.external_pharmacy_events(authorization_id,id),
  foreign key (authorization_id,prior_seal_id) references public.prescription_seal_events(authorization_id,id),
  check ((action='issue')=(digest is not null)),
  check ((prior_seal_id is null)=(event_version=1)),
  check (action='issue' or prior_seal_id is not null)
);
create unique index prescription_seal_single_revocation on public.prescription_seal_events(prior_seal_id)
  where action='revoke';

-- No patient information, submitted credentials, IP addresses or browser data.
create table public.prescription_seal_checks (
  id uuid primary key default gen_random_uuid(),
  seal_id uuid not null references public.prescription_seal_events(id),
  check_number integer not null check (check_number>0),
  checked_at timestamptz not null,
  unique (seal_id,check_number)
);
alter table public.prescription_seal_events enable row level security;
alter table public.prescription_seal_checks enable row level security;
revoke all on public.prescription_seal_events,public.prescription_seal_checks
  from public,anon,authenticated,service_role;
create trigger immutable_record before update or delete on public.prescription_seal_events
  for each row execute function public.guard_inquiry_history();
create trigger immutable_record before update or delete on public.prescription_seal_checks
  for each row execute function public.guard_inquiry_history();

-- The pharmacy writer already holds the native authorization lock. Confirm
-- which exact sheet was handed over while still under that same lock. A
-- later reprint or revocation must invalidate the staff member's review.
create function public.guard_prescription_seal_handoff()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare current_id uuid;
begin
  if new.stage='submitted' and new.destination->>'method'='paper' then
    select case when s.action='issue' and s.event_id=new.prior_event_id then s.id end
      into current_id from public.prescription_seal_events s
      where s.authorization_id=new.authorization_id order by s.event_version desc limit 1;
  end if;
  if new.request->'paper_seal_id' is distinct from to_jsonb(current_id) then
    raise exception 'Paper original changed. Refresh and confirm the exact sheet.' using errcode='PT409';
  end if;
  return new;
end $$;
create trigger confirm_paper_original before insert on public.external_pharmacy_events
  for each row execute function public.guard_prescription_seal_handoff();

-- This projection is also the only staff receipt. Never copy the credential
-- digest into a response or a second, more widely readable audit table.
create function public.prescription_seal_status(p_actor_id uuid,p_authorization_id uuid)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('version',1,'actor_id',p_actor_id,'authorization_id',p_authorization_id,'seal',(
    select jsonb_build_object('id',i.id,'event_id',i.event_id,'issued_at',i.created_at,
      'revoked_at',r.created_at,'check_count',coalesce(c.check_number,0),'last_checked_at',c.checked_at)
    from public.prescription_seal_events i
    left join public.prescription_seal_events r on r.prior_seal_id=i.id and r.action='revoke'
    left join lateral (select check_number,checked_at from public.prescription_seal_checks
      where seal_id=i.id order by check_number desc limit 1) c on true
    where i.authorization_id=p_authorization_id and i.action='issue'
    order by i.event_version desc limit 1
  ))
$$;

-- Caller locks the native prescriber, authorization and patient in that order.
-- The public check has no staff JWT, so compare the original signature against
-- the actual current staff profile, role and latest commissioning decision.
create function public.prescription_seal_signer(p_actor_id uuid,p_artifact jsonb)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare
  doctor jsonb:=p_artifact->'prescriber';
  phone text:=doctor->>'practice_phone';
  config jsonb;
begin
  if doctor->>'user_id' is distinct from p_actor_id::text
    or doctor->>'name' is distinct from p_artifact->>'signature_name'
    or lower(doctor->>'license_state') not in ('co','colorado')
    or nullif(btrim(doctor->>'license_number'),'') is null
    or phone is null or btrim(phone) !~ '^[+]?[0-9.()[:space:]-]+$'
    or regexp_replace(phone,'[^0-9]','','g') !~ '^1?[2-9][0-9]{2}[2-9][0-9]{6}$' then
    return false;
  end if;
  perform 1 from public.profiles p join public.user_roles r on r.user_id=p.id
    join auth.users u on u.id=p.id
    where p.id=p_actor_id and p.is_active and r.role='DVM' and p.full_name=doctor->>'name'
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<=clock_timestamp())
    for share of p,r,u;
  if not found then return false; end if;
  select fields into config from public.native_prescriber_configurations
    where user_id=p_actor_id order by version desc limit 1;
  return coalesce(config->'active'='true'::jsonb
    and (config->>'license_expires_on')::date>=(clock_timestamp() at time zone 'America/Denver')::date
    and config->>'license_state'=doctor->>'license_state' and config->>'license_number'=doctor->>'license_number'
    and config->>'practice_name'=doctor->>'practice_name' and config->>'practice_phone'=phone,false);
end $$;

create function public.read_prescription_seal(
  p_actor_id uuid,p_authorization_id uuid,p_pet_id uuid,p_client_id uuid
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform public.clinical_dictation_actor(p_actor_id);
  perform public.external_pharmacy_context(p_actor_id,p_authorization_id,p_pet_id,p_client_id);
  return public.prescription_seal_status(p_actor_id,p_authorization_id);
end $$;

create function public.issue_prescription_seal(
  p_actor_id uuid,p_authorization_id uuid,p_pet_id uuid,p_client_id uuid,
  p_authorization_hash text,p_event_id uuid,p_expected_seal_id uuid,p_seal_id uuid,p_digest text
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  review jsonb;
  handoff public.external_pharmacy_events;
  latest public.prescription_seal_events;
  prior uuid;
begin
  if p_seal_id is null or p_event_id is null or p_digest is null or p_digest !~ '^[0-9a-f]{64}$'
    or p_authorization_hash is null or p_authorization_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Complete paper original reference required' using errcode='23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('native-prescriber:'||actor::text,0));
  review:=public.external_pharmacy_context(actor,p_authorization_id,p_pet_id,p_client_id);
  if review->'signer_eligible' is distinct from 'true'::jsonb
    or not public.prescription_seal_signer(actor,review->'artifact') then
    raise exception 'Current signing veterinarian and valid Colorado practice details required' using errcode='42501';
  end if;
  select * into handoff from public.external_pharmacy_events
    where authorization_id=p_authorization_id order by event_version desc limit 1;
  if review->>'state' is distinct from 'active' or review->'blocked_by' is distinct from 'null'::jsonb
    or review->>'authorization_hash' is distinct from p_authorization_hash
    or handoff.id is distinct from p_event_id or handoff.authorization_hash is distinct from p_authorization_hash
    or handoff.stage is distinct from 'in_progress' or handoff.actor_id is distinct from actor
    or handoff.destination->>'method' is distinct from 'paper'
    or handoff.request->'attest_noncontrolled' is distinct from 'true'::jsonb then
    raise exception 'Refresh the exact active paper handoff' using errcode='PT409';
  end if;
  select * into latest from public.prescription_seal_events
    where authorization_id=p_authorization_id order by event_version desc limit 1;
  prior:=case when latest.action='revoke' then latest.prior_seal_id else latest.id end;
  if latest.id=p_seal_id and latest.action='issue' and latest.digest=p_digest and latest.event_id=p_event_id
    and latest.prior_seal_id is not distinct from p_expected_seal_id then
    return public.prescription_seal_status(actor,p_authorization_id);
  end if;
  if prior is distinct from p_expected_seal_id then
    raise exception 'The current paper original changed. Refresh before replacing it.' using errcode='PT409';
  end if;
  perform public.clinical_dictation_actor(actor);
  begin
    insert into public.prescription_seal_events(id,authorization_id,authorization_hash,event_id,event_version,
      action,prior_seal_id,digest,actor_id,session_id)
    values(p_seal_id,p_authorization_id,p_authorization_hash,p_event_id,coalesce(latest.event_version,0)+1,
      'issue',prior,p_digest,actor,public.next_visit_review_session());
  exception when unique_violation then
    raise exception 'Paper original reference already used' using errcode='23505';
  end;
  return public.prescription_seal_status(actor,p_authorization_id);
end $$;

create function public.revoke_prescription_seal(
  p_actor_id uuid,p_authorization_id uuid,p_pet_id uuid,p_client_id uuid,p_seal_id uuid
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  review jsonb;
  latest public.prescription_seal_events;
begin
  perform pg_advisory_xact_lock(hashtextextended('native-prescriber:'||actor::text,0));
  review:=public.external_pharmacy_context(actor,p_authorization_id,p_pet_id,p_client_id);
  if review->'signer_eligible' is distinct from 'true'::jsonb then
    raise exception 'Current signing veterinarian required' using errcode='42501';
  end if;
  select * into latest from public.prescription_seal_events
    where authorization_id=p_authorization_id order by event_version desc limit 1;
  if latest.action='revoke' and latest.prior_seal_id=p_seal_id then
    return public.prescription_seal_status(actor,p_authorization_id);
  end if;
  if p_seal_id is null or latest.action is distinct from 'issue' or latest.id is distinct from p_seal_id then
    raise exception 'Refresh the current paper original before revoking it' using errcode='PT409';
  end if;
  perform public.clinical_dictation_actor(actor);
  insert into public.prescription_seal_events(id,authorization_id,authorization_hash,event_id,event_version,
    action,prior_seal_id,actor_id,session_id)
  values(gen_random_uuid(),p_authorization_id,latest.authorization_hash,latest.event_id,latest.event_version+1,
    'revoke',p_seal_id,actor,public.next_visit_review_session());
  return public.prescription_seal_status(actor,p_authorization_id);
end $$;

-- Only the verification handler may call this function. It hashes the QR
-- credential together with the separately entered paper code before calling.
-- Link previews and bare QR scans must never consume a successful check.
create function public.verify_prescription_seal(p_digest text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  seal public.prescription_seal_events;
  doc jsonb;
  a jsonb;
  checked timestamptz;
  previous integer;
begin
  if p_digest is null or p_digest !~ '^[0-9a-f]{64}$'
    or current_setting('request.method',true) in ('GET','HEAD') then return null; end if;
  select * into seal from public.prescription_seal_events where digest=p_digest;
  if not found then return null; end if;

  -- Share the exact native locks used to change a prescriber, cancel, replace
  -- or advance the handoff. Recheck the seal after waiting for other writers.
  perform pg_advisory_xact_lock_shared(hashtextextended('native-prescriber:'||seal.actor_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('native-prescription-authorization:'||seal.authorization_id::text,0));
  if exists(select 1 from public.prescription_seal_events
      where authorization_id=seal.authorization_id and event_version>seal.event_version)
    or exists(select 1 from public.native_prescription_authorization_events
      where authorization_id=seal.authorization_id) then return null; end if;

  begin
    doc:=public.native_rx_verified_authorization(seal.authorization_id);
  exception when check_violation then return null;
  end;
  a:=doc->'artifact';
  if doc->>'authorization_hash' is distinct from seal.authorization_hash
    or doc->>'signed_by' is distinct from seal.actor_id::text
    or a->>'fulfillment_mode' is distinct from 'external_pharmacy'
    or doc#>'{context,draft,fields,product_id}' is distinct from 'null'::jsonb
    or public.external_pharmacy_blocker(seal.authorization_id) is not null then return null; end if;
  perform 1 from public.pets where id=(doc->>'pet_id')::uuid and client_id=(doc->>'client_id')::uuid
    and archived_at is null and deceased_at is null for share;
  if not found or not public.prescription_seal_signer(seal.actor_id,a) then return null; end if;

  -- A submission directly from 'prepared' documents a past handoff. It cannot
  -- activate an original. Follow the exact sealed attempt to the current head.
  if not exists(
    select 1 from public.external_pharmacy_events started
    join public.external_pharmacy_events submitted on submitted.prior_event_id=started.id
      and submitted.authorization_id=started.authorization_id
    cross join lateral (select * from public.external_pharmacy_events e
      where e.authorization_id=started.authorization_id order by e.event_version desc limit 1) latest
    where started.id=seal.event_id and started.authorization_id=seal.authorization_id
      and started.authorization_hash=seal.authorization_hash and started.actor_id=seal.actor_id
      and started.stage='in_progress' and started.destination->>'method'='paper'
      and started.request->'attest_noncontrolled'='true'::jsonb
      and submitted.stage='submitted' and submitted.actor_id=seal.actor_id
      and submitted.request->>'paper_seal_id'=seal.id::text
      and submitted.authorization_hash=seal.authorization_hash and submitted.destination=started.destination
      and latest.authorization_hash=seal.authorization_hash and latest.destination=started.destination
      and (latest.id=submitted.id or (latest.stage='received' and latest.prior_event_id=submitted.id))
  ) then return null; end if;

  checked:=clock_timestamp();
  if public.external_pharmacy_order_state(doc,null,true,(checked at time zone 'America/Denver')::date)<>'active'
    or (doc->>'signed_at')::timestamptz>seal.created_at or seal.created_at>checked then return null; end if;

  -- The authorization lock serializes both the rolling ten-per-minute limit
  -- and the count shown to the next verifier. Failed attempts leave no rows.
  select coalesce(max(check_number),0) into previous from public.prescription_seal_checks where seal_id=seal.id;
  if previous>=10 and exists(select 1 from public.prescription_seal_checks where seal_id=seal.id
    and check_number=previous-9 and checked_at>checked-interval '1 minute') then return null; end if;
  insert into public.prescription_seal_checks(seal_id,check_number,checked_at) values(seal.id,previous+1,checked);
  return jsonb_build_object('version',1,'checked_at',checked,'prior_checks',previous,
    'reference',left(seal.authorization_id::text,8),'seal_reference',left(seal.id::text,8),
    'issued_at',seal.created_at,'signed_at',a->'signed_at',
    'starts_on',a->'starts_on','expires_on',a->'expires_on','patient_name',a#>'{patient,name}',
    'species',a#>'{patient,species}','owner_name',a#>'{household,name}',
    'prescriber_name',a#>'{prescriber,name}','license_state',a#>'{prescriber,license_state}',
    'license_number',a#>'{prescriber,license_number}','practice_name',a#>'{prescriber,practice_name}',
    'practice_phone',a#>'{prescriber,practice_phone}','medication',a#>'{medication,name}',
    'strength',a#>'{medication,strength}','form',a#>'{medication,form}','route',a#>'{medication,route}',
    'directions',a#>'{medication,directions}','quantity_per_fill',a->'quantity_per_fill',
    'unit',a->'unit','refills_authorized',a->'refills_authorized');
end $$;

revoke all on function public.guard_prescription_seal_handoff(),
  public.prescription_seal_status(uuid,uuid),public.prescription_seal_signer(uuid,jsonb),
  public.read_prescription_seal(uuid,uuid,uuid,uuid),
  public.issue_prescription_seal(uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,text),
  public.revoke_prescription_seal(uuid,uuid,uuid,uuid,uuid),public.verify_prescription_seal(text)
  from public,anon,authenticated,service_role;
grant execute on function public.read_prescription_seal(uuid,uuid,uuid,uuid),
  public.issue_prescription_seal(uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,text),
  public.revoke_prescription_seal(uuid,uuid,uuid,uuid,uuid) to authenticated;
grant execute on function public.verify_prescription_seal(text) to service_role;

-- Redact an echoed full link as one unit and reject bare credentials in the
-- existing message-history triggers. A short printed order reference is safe.
create or replace function public.redact_private_capabilities(p_text text) returns text
language sql immutable set search_path=public,pg_temp as $$
  select regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(p_text,
    '(https?://[^[:space:]#]*#)?pa1\.[A-Za-z0-9_-]{1,40}\.[A-Za-z0-9_-]{43}', '[secure visit forms]', 'g'),
    '(https?://[^[:space:]#]*#)?v1\.[A-Za-z0-9_-]{43}', '[secure document link]', 'g'),
    '(https?://[^[:space:]#]*#)?[ps]1\.[A-Za-z0-9_-]{43}', '[secure payment link]', 'g'),
    '(https?://[^[:space:]#]*#)?e1\.[A-Za-z0-9_-]{43}', '[secure estimate link]', 'g'),
    '(https?://[^[:space:]#]*#)?rx1\.[0-9a-f]{48}', '[secure prescription link]', 'g')
$$;
create or replace function public.reject_persisted_document_capability() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
  if to_jsonb(new)::text ~ '(v1|p1|s1|e1|pa1\.[A-Za-z0-9_-]{1,40})\.[A-Za-z0-9_-]{43}|rx1\.[0-9a-f]{48}' then
    raise exception 'Use the reviewed private-link workflow. Private links cannot be stored in message history' using errcode='23514';
  end if;
  return new;
end $$;
