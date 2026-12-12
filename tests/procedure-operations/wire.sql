-- Keep this projection in the same rollback-only transaction as its scenario.
-- Validate the actual SQL response with the parsers the staff app imports.
with target as (
  select pg_temp.proc_id('actor') actor, pg_temp.proc_id('client') client,
    pg_temp.proc_id('pet') pet, pg_temp.proc_id('appointment') appointment, pg_temp.proc_id('encounter') encounter
)
select 'operations-wire ' || jsonb_build_object(
  'target', jsonb_build_object('actorId',actor,'clientId',client,'petId',pet,'appointmentId',appointment,'encounterId',encounter),
  'authorization', public.read_procedure_authorizations(actor,appointment,pet),
  'chart', public.read_procedure_visit(actor,appointment,pet,client,encounter),
  'schedule', public.read_procedure_visit(actor,appointment,pet,client,null),
  'billing', public.read_procedure_billing(actor,pet,encounter),
  'messages', coalesce((select jsonb_agg(jsonb_build_object('target',jsonb_build_object(
      'family',d.family,'grantId',d.grant_id,'petId',pet,'clientId',client,'recipientName',d.recipient_label),
      'review',public.review_procedure_text(actor,d.family,d.grant_id,client,pet)))
    from (select distinct family,coalesce(authorization_id,estimate_grant_id) grant_id,recipient_label
      from public.procedure_text_deliveries where client_id=client and pet_id=pet) d),'[]'::jsonb)
)::text from target;
