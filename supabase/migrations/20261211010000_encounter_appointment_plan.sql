-- Read the booking snapshot that was current when this encounter was linked.
-- The plan stays visible on historical encounters. Clinical shortcuts require
-- the same current patient, visit context and selection on an unsigned encounter.
create function public.read_encounter_appointment_plan(
  p_actor_id uuid, p_pet_id uuid, p_encounter_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  plan jsonb;
begin
  perform public.clinical_dictation_actor(p_actor_id);

  select jsonb_build_object(
    'actor_id', p_actor_id,
    'pet_id', l.pet_id,
    'encounter_id', l.encounter_id,
    'appointment_id', l.appointment_id,
    'appointment_version', l.appointment_version,
    'actionable', coalesce(
      e.status = 'draft' and p.archived_at is null and p.deceased_at is null
      and p.client_id = l.client_id and a.status in ('SCHEDULED', 'CONFIRMED', 'COMPLETED')
      and l.context = public.appointment_clinical_context(a)
      and frozen.procedures = current_plan.procedures,
      false
    ),
    'planned_procedures', frozen.procedures
  ) into plan
  from public.appointment_clinical_links l
  join public.clinical_encounters e on e.id = l.encounter_id and e.pet_id = l.pet_id
  join public.appointments a on a.id = l.appointment_id
  join public.pets p on p.id = l.pet_id
  join lateral (
    select coalesce(b.snapshot->'planned_procedures', '[]'::jsonb) as procedures
    from public.appointment_catalog_bindings b
    where b.appointment_id = l.appointment_id and b.appointment_version <= l.appointment_version
    order by b.appointment_version desc limit 1
  ) frozen on true
  left join lateral (
    select coalesce(b.snapshot->'planned_procedures', '[]'::jsonb) as procedures
    from public.appointment_catalog_bindings b
    where b.appointment_id = l.appointment_id and b.appointment_version <= a.version
    order by b.appointment_version desc limit 1
  ) current_plan on true
  where l.pet_id = p_pet_id and l.encounter_id = p_encounter_id
    and jsonb_array_length(frozen.procedures) > 0;

  return plan;
end
$$;

revoke all on function public.read_encounter_appointment_plan(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_encounter_appointment_plan(uuid, uuid, uuid) to authenticated;
