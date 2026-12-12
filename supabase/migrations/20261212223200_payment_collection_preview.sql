-- Snapshot the checked balance and access window on the same database clock.
-- Preparation still checks the current amount, source, staff identity and expiry.
create function public.preview_payment_collection(
  p_invoice_id uuid, p_client_id uuid, p_days integer
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  as_of_utc timestamp := statement_timestamp() at time zone 'UTC';
  iso constant text := 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
begin
  if p_days is null or p_days not between 1 and 7 then
    raise exception 'Choose one to seven days of payment access' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'state', public.read_invoice_payment_state(p_invoice_id, p_client_id),
    'as_of', to_char(as_of_utc, iso),
    'expires_at', to_char(as_of_utc + p_days * interval '24 hours', iso)
  );
end;
$$;

revoke all on function public.preview_payment_collection(uuid,uuid,integer) from public, anon, service_role;
grant execute on function public.preview_payment_collection(uuid,uuid,integer) to authenticated;
