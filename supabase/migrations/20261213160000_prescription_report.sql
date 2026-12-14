-- Signed orders are a separate audit from Whogot's received care. One row per
-- authorization, including superseded orders and orders with no fulfillment.
create function public.search_prescription_report(
  p_actor_id uuid, p_medication text, p_household text, p_staff text, p_mode text,
  p_from date, p_through date, p_as_of timestamptz, p_after uuid
) returns jsonb language plpgsql security definer set search_path=public,pg_temp set timezone='UTC' as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  observed timestamptz:=clock_timestamp();
  cutoff timestamptz:=coalesce(p_as_of,observed);
  local_day date:=(cutoff at time zone 'America/Denver')::date;
  cursor_time timestamptz;
  cursor_valid boolean;
  result jsonb;
begin
  if p_mode is null or p_mode not in ('all','practice_stock','external_pharmacy')
    or p_medication is null or length(p_medication)>200
    or p_household is null or length(p_household)>200
    or p_staff is null or length(p_staff)>200
    or (p_from is not null and not isfinite(p_from))
    or (p_through is not null and not isfinite(p_through)) or p_from>p_through
    or not isfinite(cutoff) or cutoff>observed or (p_after is not null and p_as_of is null) then
    raise exception 'Valid prescription report filters and search time required' using errcode='23514';
  end if;
  if p_after is not null then
    select (document->>'signed_at')::timestamptz into cursor_time
      from public.native_prescription_authorizations where id=p_after;
    if not found then raise exception 'Unknown prescription report cursor' using errcode='23514'; end if;
  end if;

  -- Use the signed patient, household and medication even if their current
  -- records change. Draft creation and pickup store staff IDs, not names.
  with orders as (
    select a.id authorization_id,a.pet_id,a.client_id,(a.document->>'signed_at')::timestamptz signed_at,
      a.document#>>'{artifact,patient,name}' pet_name,a.document#>>'{artifact,household,name}' client_name,
      a.document#>>'{artifact,medication,name}' medication,a.document#>>'{artifact,medication,strength}' strength,
      a.document#>>'{artifact,medication,form}' form,a.document#>>'{artifact,quantity_per_fill}' quantity_per_fill,
      a.document#>>'{artifact,unit}' unit,(a.document#>>'{artifact,refills_authorized}')::integer refills_authorized,
      a.document#>>'{artifact,fulfillment_mode}' fulfillment_mode,
      a.document#>>'{artifact,signature_name}' signer,nullif(btrim(creator.full_name),'') prepared_by
    from public.native_prescription_authorizations a
    left join public.profiles creator on creator.id=(a.document#>>'{context,draft,created_by}')::uuid
  ), candidates as (
    select * from orders
    where signed_at<=cutoff and (p_mode='all' or fulfillment_mode=p_mode)
      and (p_from is null or (signed_at at time zone 'America/Denver')::date>=p_from)
      and (p_through is null or (signed_at at time zone 'America/Denver')::date<=p_through)
      and (p_medication='' or strpos(lower(medication),lower(p_medication))>0)
      and (p_household='' or strpos(lower(client_name),lower(p_household))>0
        or strpos(lower(pet_name),lower(p_household))>0)
      and (p_after is null or (signed_at,authorization_id)<=(cursor_time,p_after))
    order by signed_at desc,authorization_id desc
  ), evidence as (
    -- Aggregate each ledger independently. Multiple lots, corrections or
    -- pharmacy handoffs must never multiply a dispense or pickup.
    select o.*,d.*,k.*,c.*,r.*,h.stage pharmacy_stage,h.destination->>'provider' pharmacy_provider,h.actor_name pharmacy_by,
      -- The latest step answers "what next?" but an audit must still find
      -- the technician who prepared or acknowledged an earlier handoff.
      array(select distinct a.actor_name from public.external_pharmacy_events a
        where a.authorization_id=o.authorization_id and a.created_at<=cutoff
          and nullif(btrim(a.actor_name),'') is not null order by 1) handoff_by,
      array(select distinct btrim(u.full_name) from public.native_prescription_authorization_events a
        join public.profiles u on u.id=a.actor_id
        where a.authorization_id=o.authorization_id and a.created_at<=cutoff
          and nullif(btrim(u.full_name),'') is not null order by 1) status_by
    from candidates o
    cross join lateral (
      select count(*) dispense_count,max(d.dispensed_at) last_dispensed_at,
        coalesce(array_agg(distinct d.document#>>'{artifact,recorded_by,name}'
          order by d.document#>>'{artifact,recorded_by,name}'),'{}') dispensed_by
      from public.native_dispenses d where d.authorization_id=o.authorization_id and d.dispensed_at<=cutoff
    ) d
    cross join lateral (
      select count(*) pickup_count,max(k.picked_up_at) last_pickup_at,
        coalesce(array_agg(distinct btrim(u.full_name) order by btrim(u.full_name))
          filter (where nullif(btrim(u.full_name),'') is not null),'{}') pickup_by
      from public.native_pickups k left join public.profiles u on u.id=k.actor_id
      where k.authorization_id=o.authorization_id and k.picked_up_at<=cutoff
    ) k
    cross join lateral (
      select count(*) correction_count,
        coalesce(array_agg(distinct c.document#>>'{actor,name}' order by c.document#>>'{actor,name}'),'{}') corrected_by
      from public.native_dispense_correction_events c
      where c.authorization_id=o.authorization_id and c.created_at<=cutoff
    ) c
    cross join lateral (
      -- A disposal or restock can involve another employee, but it does
      -- not count as another intake.
      select count(*) filter (where r.intake) return_count,
        coalesce(array_agg(distinct r.name order by r.name),'{}') return_by
      from (
        select action='intake' intake,document#>>'{actor,name}' name from public.native_return_events
        where authorization_id=o.authorization_id and created_at<=cutoff
        union all
        select false,document#>>'{actor,name}' from public.native_return_discrepancy_events
        where authorization_id=o.authorization_id and created_at<=cutoff
      ) r
    ) r
    left join lateral (
      select stage,destination,actor_name from public.external_pharmacy_events
      where authorization_id=o.authorization_id and created_at<=cutoff order by event_version desc limit 1
    ) h on true
  ), matched as materialized (
    -- Include the anchor in this bounded set to verify that it belongs to
    -- the same filtered report. Never return the anchor a second time.
    select * from evidence e
    where p_staff='' or exists (
      select 1 from unnest(array[e.signer,e.prepared_by] || e.dispensed_by || e.pickup_by
        || e.handoff_by || e.status_by || e.corrected_by || e.return_by) n
      where strpos(lower(n),lower(p_staff))>0
    )
    order by signed_at desc,authorization_id desc limit case when p_after is null then 101 else 102 end
  ), page as (
    select * from matched where authorization_id is distinct from p_after
    order by signed_at desc,authorization_id desc limit 100
  ), visible as (
    select b.*,public.external_pharmacy_order_state(a.document,t.action,
      p.client_id=a.client_id and (p.archived_at is null or p.archived_at>cutoff)
        and (p.deceased_at is null or p.deceased_at>local_day),local_day) state
    from page b join public.native_prescription_authorizations a on a.id=b.authorization_id
    join public.pets p on p.id=b.pet_id
    left join lateral (
      select action from public.native_prescription_authorization_events
      where authorization_id=b.authorization_id and created_at<=cutoff order by event_version desc limit 1
    ) t on true
  )
  select p_after is null or exists(select 1 from matched where authorization_id=p_after),
    jsonb_build_object('version',1,'actor_id',actor,'as_of',cutoff,
      'items',coalesce(jsonb_agg(to_jsonb(v) order by signed_at desc,authorization_id desc),'[]'::jsonb),
      'next_after',case when (select count(*) from matched where authorization_id is distinct from p_after)>100
        then (select authorization_id from page order by signed_at,authorization_id limit 1) end)
    into cursor_valid,result from visible v;
  if not cursor_valid then raise exception 'Prescription report cursor does not match this search' using errcode='23514'; end if;
  return result;
end $$;

revoke all on function public.search_prescription_report(uuid,text,text,text,text,date,date,timestamptz,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.search_prescription_report(uuid,text,text,text,text,date,date,timestamptz,uuid)
  to authenticated;
