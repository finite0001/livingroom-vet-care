-- Optional allowed procedure IDs on a reviewed appointment type and optional
-- versioned selections in the existing atomic, actor-scoped booking receipt.

create function public.appointment_procedure_ids(p_ids jsonb, p_limit integer)
returns uuid[]
language plpgsql immutable set search_path = public
as $$
declare
  ids uuid[];
begin
  if jsonb_typeof(p_ids) is distinct from 'array' or jsonb_array_length(p_ids) > p_limit then
    raise exception 'Review the planned procedure list' using errcode = '23514';
  end if;
  select coalesce(array_agg(public.native_rx_uuid(item) order by ord), '{}'::uuid[])
    into ids from jsonb_array_elements(p_ids) with ordinality as list(item, ord);
  if cardinality(ids) <> (select count(distinct id) from unnest(ids) as items(id)) then
    raise exception 'Choose each procedure once' using errcode = '23514';
  end if;
  return ids;
end
$$;

create function public.snapshot_appointment_procedures(p_definition jsonb, p_selection jsonb, p_species text)
returns jsonb
language plpgsql set search_path = public
as $$
declare
  allowed uuid[];
  ids uuid[];
  item jsonb;
  snapshot jsonb;
begin
  allowed := public.appointment_procedure_ids(coalesce(p_definition->'procedure_ids', '[]'), 50);
  if jsonb_typeof(p_selection) is distinct from 'array' or jsonb_array_length(p_selection) > 12 then
    raise exception 'Review the planned procedure list' using errcode = '23514';
  end if;
  for item in select value from jsonb_array_elements(p_selection) loop
    perform public.native_rx_keys(item, array['id', 'version']);
    perform public.appointment_catalog_integer(item->'version', 1, 2147483647);
  end loop;
  select public.appointment_procedure_ids(coalesce(jsonb_agg(value->'id'), '[]'), 12)
    into ids from jsonb_array_elements(p_selection);
  if not ids <@ allowed then
    raise exception 'A procedure is outside the reviewed appointment type' using errcode = '23514';
  end if;

  -- Serialize against checklist toggles. The caller holds schedule and care locks.
  perform id from public.procedures where id = any(ids) order by id for share;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'name', p.name, 'version', p.version
  ) order by requested.ord), '[]')
  into snapshot
  from jsonb_array_elements(p_selection) with ordinality as requested(item, ord)
  join public.procedures p on p.id = public.native_rx_uuid(requested.item->'id')
  where p.provided
    and p.version = (requested.item->>'version')::integer
    and lower(btrim(p_species)) in ('dog', 'cat')
    and p.species in ('both', lower(btrim(p_species)));
  if jsonb_array_length(snapshot) <> cardinality(ids) then
    raise exception 'Planned procedure changed or does not match this patient' using errcode = 'PT409';
  end if;
  return snapshot;
end
$$;

revoke all on function public.appointment_procedure_ids(jsonb, integer),
  public.snapshot_appointment_procedures(jsonb, jsonb, text)
  from public, anon, authenticated, service_role;

-- Preserve the established RPC identities and grants. Require the canonical
-- validation and snapshot points so an intervening change fails installation.
do $migration$
declare
  source text;
  type_keys constant text := 'perform public.native_rx_keys(v,array[''name'',''category'',''species'',''visit_types'',''duration_minutes'',''travel_before_minutes'',''travel_after_minutes'',''resource_kind'',''staffing'',''allow_override'']);';
  booking_keys constant text := 'perform public.native_rx_keys(p_values,array[''type_version_id'',''resource_version_id'',''client_id'',''pet_id'',''scheduled_at'',''duration_minutes'',''status'',''assigned_dvm_id'',''visit_type'',''address_snapshot'',''travel_before_minutes'',''travel_after_minutes'',''notes'',''reminder_offsets'',''override_note'']);';
  binding_insert constant text := 'insert into appointment_catalog_bindings(appointment_id,appointment_version,type_version_id,resource_version_id,snapshot,actor_id)';
begin
  source := pg_get_functiondef('public.validate_appointment_catalog_definition(text,jsonb)'::regprocedure);
  if strpos(source, type_keys) = 0 then
    raise exception 'Unexpected appointment type validator';
  end if;
  execute replace(source, type_keys,
    replace(type_keys, 'native_rx_keys(v,', 'native_rx_keys(v - ''procedure_ids'',')
    || $patch$
  if v ? 'procedure_ids' then
    perform public.appointment_procedure_ids(v->'procedure_ids', 50);
  end if;$patch$);

  source := pg_get_functiondef('public.save_catalog_appointment(uuid,uuid,uuid,integer,jsonb)'::regprocedure);
  if strpos(source, booking_keys) = 0
    or strpos(source, binding_insert) = 0
    or strpos(source, 'public.care_eligibility_lock()') = 0 then
    raise exception 'Unexpected reviewed appointment booking function';
  end if;
  source := replace(source, booking_keys,
    replace(booking_keys, 'native_rx_keys(p_values,', 'native_rx_keys(p_values - ''planned_procedures'','));
  execute replace(source, binding_insert, $patch$
 if p_values ? 'planned_procedures' then
  snapshot := snapshot || jsonb_build_object('planned_procedures',
    public.snapshot_appointment_procedures(def, p_values->'planned_procedures', patient.species));
 elsif p_id is not null and previous.pet_id = patient.id and previous.visit_type = mode then
  snapshot := snapshot || coalesce((
    select jsonb_build_object('planned_procedures', prior.snapshot->'planned_procedures')
    from appointment_catalog_bindings prior
    where prior.appointment_id = p_id and prior.appointment_version <= p_expected_version
      and prior.snapshot ? 'planned_procedures'
      and prior.appointment_version = (
        select max(current_binding.appointment_version)
        from appointment_catalog_bindings current_binding
        where current_binding.appointment_id = p_id and current_binding.appointment_version <= p_expected_version
      )
  ), '{}');
 end if;
 $patch$ || binding_insert);
end
$migration$;
