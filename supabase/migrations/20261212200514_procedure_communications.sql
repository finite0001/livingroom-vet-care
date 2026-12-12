-- One reviewed recipient per private grant. Staff see a template and a receipt.
-- The dispatch worker reconstructs a live URL only after claiming its queue row.
create table public.procedure_text_deliveries (
  id uuid primary key,
  actor_id uuid not null references auth.users(id),
  family text not null check (family in ('estimate','authorization')),
  estimate_grant_id uuid references public.native_estimate_decision_grants(id),
  authorization_id uuid references public.procedure_authorization_requests(id),
  outbox_id uuid not null unique references public.communication_outbox(id),
  pet_id uuid not null references public.pets(id),
  client_id uuid not null references public.clients(id),
  consent_id uuid not null references public.sms_consent(id),
  recipient_label text not null,
  reviewed_hash text not null check (reviewed_hash ~ '^[a-f0-9]{64}$'),
  authority_attested boolean not null check (authority_attested),
  previous_id uuid unique references public.procedure_text_deliveries(id),
  queued_at timestamptz not null default clock_timestamp(),
  check ((family='estimate' and estimate_grant_id is not null and authorization_id is null)
      or (family='authorization' and authorization_id is not null and estimate_grant_id is null))
);
create index procedure_text_grant_history on public.procedure_text_deliveries
  (family, (coalesce(estimate_grant_id, authorization_id)), queued_at desc);
create unique index procedure_text_first_delivery on public.procedure_text_deliveries
  (family, (coalesce(estimate_grant_id, authorization_id))) where previous_id is null;
alter table public.procedure_text_deliveries enable row level security;
revoke all on public.procedure_text_deliveries from public,anon,authenticated,service_role;
create trigger immutable_procedure_text before update or delete on public.procedure_text_deliveries
  for each row execute function public.guard_procedure_authorization_record();

-- Keep all supported private-link formats out of message history. A returning
-- webhook may quote the full SMS, so redact its copy before evidence is stored.
create or replace function public.redact_private_capabilities(p_text text) returns text
language sql immutable set search_path=public,pg_temp as $$
  select regexp_replace(regexp_replace(regexp_replace(regexp_replace(p_text,
    '(https?://[^[:space:]#]*#)?pa1\.[A-Za-z0-9_-]{1,40}\.[A-Za-z0-9_-]{43}', '[secure visit forms]', 'g'),
    '(https?://[^[:space:]#]*#)?v1\.[A-Za-z0-9_-]{43}', '[secure document link]', 'g'),
    '(https?://[^[:space:]#]*#)?[ps]1\.[A-Za-z0-9_-]{43}', '[secure payment link]', 'g'),
    '(https?://[^[:space:]#]*#)?e1\.[A-Za-z0-9_-]{43}', '[secure estimate link]', 'g')
$$;

-- CloudTalk echoes materialized outbound bodies. Normalize all four reviewed
-- templates to the same text as the redacted webhook for inbox deduplication.
create or replace function public.cloudtalk_app_send_text(p_body text) returns text
language sql immutable set search_path=public,pg_temp as $$
  select public.redact_private_capabilities(
    replace(replace(replace(replace(p_body, '{{document_link}}', '[secure document link]'),
      '{{payment_link}}', '[secure payment link]'), '{{authorization_link}}', '[secure visit forms]'),
      '{{estimate_link}}', '[secure estimate link]'))
$$;

create or replace function public.reject_persisted_document_capability() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
  if to_jsonb(new)::text ~ '(v1|p1|s1|e1|pa1\.[A-Za-z0-9_-]{1,40})\.[A-Za-z0-9_-]{43}' then
    raise exception 'Use the reviewed private-link workflow. Private links cannot be stored in message history' using errcode='23514';
  end if;
  return new;
end $$;
create trigger reject_document_capability before insert on public.procedure_text_deliveries
  for each row execute function public.reject_persisted_document_capability();

create function public.procedure_text_source(p_family text,p_grant_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp set timezone='UTC' as $$
declare
  g jsonb;
  c public.native_estimate_decision_grant_captures;
  estimate uuid;
  link public.procedure_estimate_links;
  binding jsonb;
  label text;
  template text;
  grant_data jsonb;
begin
  if p_family='authorization' then
    grant_data:=public.procedure_authorization_delivery_context(p_grant_id);
    label:=grant_data->>'recipient_name';
    template:='The Living Room Vet: Review your visit forms securely. {{authorization_link}}';
    return jsonb_build_object('actor_id',grant_data->'actor_id','client_id',grant_data->'client_id',
      'pet_id',grant_data->'pet_id','expires_at',grant_data->'expires_at','recipient_label',label,
      'body_template',template,'grant',grant_data);
  elsif p_family='estimate' then
    select estimate_id into estimate from public.native_estimate_decision_grants where id=p_grant_id;
    if not found then raise exception 'Estimate link unavailable' using errcode='42501'; end if;
    perform pg_advisory_xact_lock(hashtextextended('native-estimate:'||estimate::text,0));
    g:=public.native_estdec_verified_grant(p_grant_id);
    select * into c from public.native_estimate_decision_grant_captures where grant_id=p_grant_id;
    if c.grant_id is null or public.native_estdec_eligibility(g) is distinct from 'active'
        or g#>'{request,attest_recipient_authority}' is distinct from 'true'::jsonb then
      raise exception 'Estimate link is no longer available' using errcode='42501';
    end if;
    binding:=g#>'{request,binding}';
    -- A standalone estimate remains eligible. A linked one also needs the
    -- latest procedure publication and the same visit, household and plan.
    select * into link from public.procedure_estimate_links where estimate_id=estimate order by draft_version desc limit 1;
    if found then
      if public.current_procedure_estimate(link.appointment_id,link.encounter_id,link.procedure_id,link.pet_id,link.client_id)->'publication_id'
            is distinct from binding->'publication_id'
          or not exists (
            select 1 from public.appointments a
            join public.appointment_clinical_links l on l.appointment_id=a.id
            join lateral (select b.snapshot from public.appointment_catalog_bindings b
              where b.appointment_id=a.id and b.appointment_version<=a.version
              order by b.appointment_version desc limit 1) plan on true
            where a.id=link.appointment_id and l.encounter_id=link.encounter_id
              and l.client_id=link.client_id and l.pet_id=link.pet_id and l.context=public.appointment_clinical_context(a)
              and a.status in ('SCHEDULED','CONFIRMED','COMPLETED')
              and plan.snapshot->'planned_procedures' @> jsonb_build_array(
                jsonb_build_object('id',link.procedure_id,'version',link.procedure_version))
          ) then
        raise exception 'Visit or estimate changed' using errcode='PT409';
      end if;
    end if;
    grant_data:=jsonb_build_object('id',p_grant_id,'actor_id',g->'actor_id','binding',binding,
      'expires_at',g#>'{request,expires_at}','origin',c.origin,'key_version',c.key_version,
      'capability_context',public.native_estdec_context(g,c.origin,c.key_version),'context_hash',c.context_hash);
    template:='The Living Room Vet: Review your estimate securely. {{estimate_link}}';
    return jsonb_build_object('actor_id',g->'actor_id','client_id',binding#>'{target,client_id}',
      'pet_id',binding#>'{target,pet_id}','expires_at',g#>'{request,expires_at}',
      'recipient_label',g#>'{request,recipient_label}','body_template',template,'grant',grant_data,'token_hash',c.token_hash);
  end if;
  raise exception 'Unknown type of private link' using errcode='23514';
end $$;
revoke all on function public.procedure_text_source(text,uuid) from public,anon,authenticated,service_role;

-- Consent recorded before a second household acquired the same number is
-- insufficient for reminders, payment links, reviewed documents or free text.
alter function public.communication_is_suppressed(text,text,uuid) rename to communication_suppressed_before_phone_review;
revoke all on function public.communication_suppressed_before_phone_review(text,text,uuid) from public,anon,authenticated,service_role;
create function public.communication_is_suppressed(p_channel text,p_recipient text,p_client_id uuid)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select public.communication_suppressed_before_phone_review(p_channel,p_recipient,p_client_id)
    or (p_channel='SMS' and exists (
      select 1 from public.clients c where c.id is distinct from p_client_id
        and public.communication_recipient('SMS',c.primary_phone)=p_recipient))
$$;
revoke all on function public.communication_is_suppressed(text,text,uuid) from public,anon,authenticated,service_role;

-- Reject pasted estimate and visit-form links inside decoded invoice attachments
-- through the same preflight used by document and payment capabilities.
do $guard$
declare
  original text:=pg_get_functiondef('public.payment_delivery_current(uuid)'::regprocedure);
  needle text:=$old$(v1|p1|s1)\.[A-Za-z0-9_-]{43}$old$;
begin
  if strpos(original,needle)=0 then raise exception 'Unexpected payment attachment guard'; end if;
  execute replace(original,needle,$new$(v1|p1|s1|e1|pa1\.[A-Za-z0-9_-]{1,40})\.[A-Za-z0-9_-]{43}$new$);
end $guard$;

-- Approval of a form, consent to a charge and permission to send a text are
-- independent. Bind the staff review to this exact recipient and consent record.
create function public.procedure_text_context(p_family text,p_grant_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp set timezone='UTC' as $$
declare
  source jsonb;
  actor uuid;
  client public.clients;
  phone text;
  consent public.sms_consent;
  reason text;
  review jsonb;
begin
  perform public.care_eligibility_lock();
  source:=public.procedure_text_source(p_family,p_grant_id);
  actor:=(source->>'actor_id')::uuid;
  if actor is null or not public.is_active_staff(actor)
    or source#>>'{grant,id}' is distinct from p_grant_id::text
    or not exists(select 1 from public.pets where id=(source->>'pet_id')::uuid
       and client_id=(source->>'client_id')::uuid and archived_at is null and deceased_at is null)
    or (source->>'expires_at')::timestamptz<=clock_timestamp() then
    raise exception 'Recipient or link unavailable' using errcode='42501';
  end if;
  select * into strict client from public.clients where id=(source->>'client_id')::uuid for share;
  phone:=public.communication_recipient('SMS',client.primary_phone);
  perform pg_advisory_xact_lock(hashtextextended('SMS:'||phone,936));
  select * into consent from public.sms_consent where client_id=client.id
    and public.communication_recipient('SMS',phone_number)=phone order by updated_at desc,id desc limit 1 for share;
  if phone is null then reason:='no_phone';
  elsif exists(select 1 from public.clients where id<>client.id and public.communication_recipient('SMS',primary_phone)=phone)
    then reason:='shared_phone';
  elsif public.communication_is_suppressed('SMS',phone,client.id) then
    reason:=case when exists(select 1 from public.communication_suppressions where channel='SMS' and recipient=phone)
      then 'suppressed' when consent.id is null then 'consent_missing'
      when not consent.opted_in then 'consent_withdrawn' else 'suppressed' end;
  elsif consent.opted_in is distinct from true then reason:='consent_missing';
  end if;
  review:=(source-array['grant','token_hash'])||jsonb_build_object('family',p_family,'grant_id',p_grant_id,
    'phone',phone,'block_reason',reason);
  return jsonb_build_object('review',review,'consent_id',consent.id,'grant',source->'grant','token_hash',source->'token_hash',
    'review_hash',encode(sha256(convert_to(jsonb_build_array(source,review,client.version,consent.id,consent.updated_at,
      (select count(*) from public.sms_suppression_events where recipient=phone))::text,'UTF8')),'hex'));
end $$;
revoke all on function public.procedure_text_context(text,uuid) from public,anon,authenticated,service_role;

-- The chain ends at the row with no successor. A stale browser cannot turn a
-- double-click, lost response or unresolved transport result into a resend.
create function public.procedure_text_latest(p_family text,p_grant_id uuid)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('id',d.id,'outbox_id',o.id,'state',o.state,'queued_at',d.queued_at,
    'updated_at',o.updated_at,'recipient',o.recipient,'attempted',o.first_attempt_at is not null)
  from public.procedure_text_deliveries d join public.communication_outbox o on o.id=d.outbox_id
  where d.family=p_family and coalesce(d.estimate_grant_id,d.authorization_id)=p_grant_id
    and not exists (select 1 from public.procedure_text_deliveries next_text where next_text.previous_id=d.id)
$$;
revoke all on function public.procedure_text_latest(text,uuid) from public,anon,authenticated,service_role;

create function public.review_procedure_text(
  p_actor_id uuid,p_family text,p_grant_id uuid,p_client_id uuid,p_pet_id uuid
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare ctx jsonb;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  ctx:=public.procedure_text_context(p_family,p_grant_id);
  if ctx#>>'{review,actor_id}' is distinct from p_actor_id::text
    or ctx#>>'{review,client_id}' is distinct from p_client_id::text
    or ctx#>>'{review,pet_id}' is distinct from p_pet_id::text then
    raise exception 'Reopen this private request as its creator' using errcode='42501';
  end if;
  return (ctx->'review')||jsonb_build_object('review_hash',ctx->'review_hash',
    'latest',public.procedure_text_latest(p_family,p_grant_id));
end $$;
revoke all on function public.review_procedure_text(uuid,text,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.review_procedure_text(uuid,text,uuid,uuid,uuid) to authenticated;

create function public.queue_procedure_text(
  p_actor_id uuid,p_id uuid,p_family text,p_grant_id uuid,p_client_id uuid,p_pet_id uuid,
  p_review_hash text,p_previous_id uuid,p_confirm_recipient boolean
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  prior public.procedure_text_deliveries;
  ctx jsonb;
  review jsonb;
  latest jsonb;
  thread public.conversations;
  box public.communication_outbox;
begin
  perform public.clinical_dictation_actor(p_actor_id);
  if p_confirm_recipient is distinct from true or p_id is null or p_grant_id is null or p_review_hash is null then
    raise exception 'Confirm this recipient and message first' using errcode='23514';
  end if;
  perform public.care_eligibility_lock();
  perform pg_advisory_xact_lock(hashtextextended('procedure-text:'||p_grant_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,914));
  select * into prior from public.procedure_text_deliveries where id=p_id;
  if found then
    if row(prior.actor_id,prior.family,coalesce(prior.estimate_grant_id,prior.authorization_id),
        prior.client_id,prior.pet_id,prior.reviewed_hash,prior.previous_id) is distinct from
        row(p_actor_id,p_family,p_grant_id,p_client_id,p_pet_id,p_review_hash,p_previous_id) then
      raise exception 'Request already used for another message' using errcode='23505';
    end if;
    return jsonb_build_object('id',prior.id,'outbox_id',prior.outbox_id);
  end if;
  if exists(select 1 from public.communication_outbox where request_id=p_id) then
    raise exception 'Message request already in use' using errcode='23505';
  end if;
  ctx:=public.procedure_text_context(p_family,p_grant_id);
  review:=ctx->'review';
  if review->>'actor_id' is distinct from p_actor_id::text or review->>'client_id' is distinct from p_client_id::text
    or review->>'pet_id' is distinct from p_pet_id::text or review->>'block_reason' is not null
    or ctx->>'review_hash' is distinct from p_review_hash then
    raise exception 'Review current recipient, consent and message before sending' using errcode='42501';
  end if;
  latest:=public.procedure_text_latest(p_family,p_grant_id);
  if latest->>'id' is distinct from p_previous_id::text or
    (latest is not null and not (latest->>'state'='delivered' or
      (latest->>'state'='failed' and latest->'attempted'='false'::jsonb))) then
    raise exception 'Check the existing delivery before sending again' using errcode='PT409';
  end if;
  thread:=public.ensure_active_conversation(p_client_id);
  box:=public.enqueue_prepared_communication_internal(p_actor_id,p_id,thread.id,'SMS',
    review->>'phone','',review->>'body_template','{}');
  insert into public.procedure_text_deliveries(
    id,actor_id,family,estimate_grant_id,authorization_id,outbox_id,pet_id,client_id,
    consent_id,recipient_label,reviewed_hash,authority_attested,previous_id
  ) values(p_id,p_actor_id,p_family,case when p_family='estimate' then p_grant_id end,
      case when p_family='authorization' then p_grant_id end,box.id,p_pet_id,p_client_id,
      (ctx->>'consent_id')::uuid,review->>'recipient_label',p_review_hash,true,p_previous_id);
  return jsonb_build_object('id',p_id,'outbox_id',box.id);
end $$;
revoke all on function public.queue_procedure_text(uuid,uuid,text,uuid,uuid,uuid,text,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.queue_procedure_text(uuid,uuid,text,uuid,uuid,uuid,text,uuid,boolean) to authenticated;

-- Only the worker holding the current, unstarted lease can request HMAC inputs.
create function public.procedure_text_delivery_context(p_outbox_id uuid,p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  o public.communication_outbox;
  d public.procedure_text_deliveries;
  grant_id uuid;
  ctx jsonb;
  review jsonb;
begin
  perform public.communication_require_service();
  perform public.care_eligibility_lock();
  select * into o from public.communication_outbox where id=p_outbox_id for update;
  if not found or o.state<>'claimed' or p_lease_token is null or o.lease_token is distinct from p_lease_token
    or o.lease_expires_at<=clock_timestamp() or o.attempt_started_at is not null then
    raise exception 'Outbox lease unavailable' using errcode='PT409';
  end if;
  select * into d from public.procedure_text_deliveries where outbox_id=o.id;
  if not found or exists(select 1 from public.procedure_text_deliveries where previous_id=d.id) then
    raise exception 'Private message unavailable' using errcode='42501';
  end if;
  grant_id:=coalesce(d.estimate_grant_id,d.authorization_id);
  ctx:=public.procedure_text_context(d.family,grant_id);
  review:=ctx->'review';
  if row(o.request_id,o.channel,o.recipient,o.body,o.client_id,o.created_by) is distinct from
     row(d.id,'SMS'::text,review->>'phone',review->>'body_template',d.client_id,d.actor_id)
     or review->>'block_reason' is not null or ctx->>'review_hash' is distinct from d.reviewed_hash
     or ctx->>'consent_id' is distinct from d.consent_id::text or review->>'recipient_label' is distinct from d.recipient_label
     or review->>'actor_id' is distinct from d.actor_id::text or review->>'client_id' is distinct from d.client_id::text
     or review->>'pet_id' is distinct from d.pet_id::text
     or not exists(select 1 from public.conversations t where t.id=o.conversation_id and t.client_id=d.client_id) then
    raise exception 'Private message requires a fresh review' using errcode='42501';
  end if;
  return jsonb_build_object('outbox_id',o.id,'family',d.family,'grant_id',grant_id,'grant',ctx->'grant',
    'recipient',o.recipient,'body_template',o.body,'review_hash',d.reviewed_hash,'token_hash',ctx->'token_hash');
end $$;
revoke all on function public.procedure_text_delivery_context(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.procedure_text_delivery_context(uuid,uuid) to service_role;

-- Preserve every earlier payment, document, reminder, suppression and provider
-- guard. An older worker with no reviewed hash must never send a placeholder.
alter function public.start_communication_attempt(uuid,uuid,jsonb) rename to start_communication_attempt_before_procedure_text;
revoke all on function public.start_communication_attempt_before_procedure_text(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
create function public.start_communication_attempt(p_id uuid,p_lease_token uuid,p_provider_config jsonb)
returns public.communication_outbox language plpgsql security definer set search_path=public,pg_temp as $$
declare
  ctx jsonb;
  o public.communication_outbox;
begin
  perform public.communication_require_service();
  -- Serialize the send decision with STOP, START and staff consent updates.
  select * into o from public.communication_outbox where id=p_id;
  if o.channel='SMS' then
    perform public.care_eligibility_lock();
    perform pg_advisory_xact_lock(hashtextextended('SMS:'||o.recipient,936));
  end if;
  if exists(select 1 from public.procedure_text_deliveries where outbox_id=p_id) then
    begin
      ctx:=public.procedure_text_delivery_context(p_id,p_lease_token);
    exception when sqlstate '42501' or sqlstate '23514' or sqlstate 'PT409' or sqlstate 'P0002' then
      ctx:=null;
    end;
    if ctx is null or p_provider_config->>'procedure_text_review' is distinct from ctx->>'review_hash'
       or p_provider_config->>'procedure_text_grant' is distinct from ctx->>'grant_id' then
      perform public.release_communication_claim(p_id,p_lease_token,'procedure_text_ineligible');
      select * into strict o from public.communication_outbox where id=p_id;
      return o;
    end if;
    p_provider_config:=p_provider_config-array['procedure_text_review','procedure_text_grant'];
  end if;
  return public.start_communication_attempt_before_procedure_text(p_id,p_lease_token,p_provider_config);
end $$;
revoke all on function public.start_communication_attempt(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.start_communication_attempt(uuid,uuid,jsonb) to service_role;

-- The regular retry screen does not collect recipient attestation. Leave the
-- original failure visible but require recovery through the reviewed form.
alter function public.outbox_retry_source_internal(uuid) rename to outbox_retry_source_before_procedure_text;
revoke all on function public.outbox_retry_source_before_procedure_text(uuid) from public,anon,authenticated,service_role;
create function public.outbox_retry_source_internal(p_outbox_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare d public.procedure_text_deliveries;
begin
  select * into d from public.procedure_text_deliveries where outbox_id=p_outbox_id;
  if not found then return public.outbox_retry_source_before_procedure_text(p_outbox_id); end if;
  return jsonb_build_object('family','procedure_text','source_id',d.id,'eligible',false,
    'ambiguous',false,'fingerprint',d.reviewed_hash);
end $$;
revoke all on function public.outbox_retry_source_internal(uuid) from public,anon,authenticated,service_role;
