-- Two role limits. Only a veterinarian signs a visit note. Only an administrator voids an
-- issued invoice, gives an invoice credit or refunds a card.
-- Drafts, addenda, clinical records already signed and money already recorded are unchanged.

-- The same test prescription signing uses: an active staff member with the DVM role.
-- An administrator does not pass it by being an administrator.
create function public.clinical_require_dvm() returns uuid language plpgsql stable security definer set search_path=public as $$
declare actor uuid:=public.clinical_require_staff();begin
 if public.has_role(actor,'DVM') is not true then raise exception 'A veterinarian needs to sign this note' using errcode='42501';end if;return actor;
end $$;
revoke all on function public.clinical_require_dvm() from public,anon,authenticated,service_role;

create or replace function public.sign_clinical_encounter(p_id uuid, p_expected_version integer)
 RETURNS clinical_encounters
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare result public.clinical_encounters;
begin
 perform public.clinical_require_dvm();
 update public.clinical_encounters set status='signed' where id=p_id and version=p_expected_version returning * into result;
 if not found then raise exception 'Record changed or no longer exists; reload before signing' using errcode='PT409'; end if;
 return result;
end $function$;

-- Every visit note passes here however it was written, so no later path can skip the rule.
create or replace function public.clinical_guard_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare actor uuid;
begin
 actor := public.clinical_require_staff();
 if TG_OP = 'DELETE' then raise exception 'Clinical history cannot be deleted' using errcode = '23514'; end if;
 if TG_OP = 'UPDATE' and TG_TABLE_NAME in ('clinical_addenda','patient_weights') then raise exception 'Clinical history is append-only' using errcode = '23514'; end if;
 if TG_TABLE_NAME = 'clinical_encounters' then
  if TG_OP = 'UPDATE' and OLD.status = 'signed' then raise exception 'Signed encounters are immutable; add an addendum' using errcode = '23514'; end if;
  if NEW.status = 'signed' then perform public.clinical_require_dvm(); NEW.signed_by := actor; NEW.signed_at := now(); else NEW.signed_by := null; NEW.signed_at := null; end if;
 end if;
 if TG_TABLE_NAME = 'clinical_addenda' then
  perform 1 from public.clinical_encounters where id = NEW.encounter_id and status = 'signed' for share;
  if not found then raise exception 'Addenda require a signed encounter' using errcode = '23514'; end if;
 end if;
 if TG_TABLE_NAME = 'patient_weights' then NEW.recorded_by := actor;
 else
  if TG_OP = 'INSERT' then NEW.created_by := actor; else NEW.created_by := OLD.created_by; end if;
 end if;
 if TG_OP = 'INSERT' then NEW.created_at := now(); else NEW.created_at := OLD.created_at; end if;
 if TG_TABLE_NAME in ('clinical_encounters','patient_problems') then
  NEW.updated_by := actor; NEW.updated_at := now();
  if TG_OP = 'INSERT' then NEW.version := 1; else NEW.version := OLD.version + 1; NEW.pet_id := OLD.pet_id; end if;
 end if;
 return NEW;
end $function$;

-- Money. record_native_dispense_finance records its credits and refunds through the two
-- functions below, so the pharmacy screen follows the same rule. Medication returns and
-- dispense corrections never create a credit, so any staff member can still record those.
create or replace function public.void_billing_invoice(p_id uuid, p_expected_version integer, p_reason text)
 RETURNS billing_invoices
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare result public.billing_invoices;
begin
 perform public.payment_require_admin();
 if p_reason is null or length(trim(p_reason)) not between 1 and 2000 then raise exception 'Void reason is required' using errcode='23514'; end if;
 select * into result from public.billing_invoices where id=p_id for update;
 if not found or result.version<>p_expected_version or result.status<>'issued' then raise exception 'Invoice changed; reload before voiding' using errcode='PT409'; end if;
 if exists(select 1 from public.billing_credits where invoice_id=p_id) then raise exception 'Credited invoices cannot be voided; credit the remaining balance' using errcode='23514'; end if;
 if exists(select 1 from public.invoice_in_person_active_internal(p_id) where kind='payment') then raise exception 'This invoice has a recorded payment, so it cannot be voided. Undo the payment first if it was a mistake.' using errcode='23514';end if;
 update public.billing_invoices set status='void',voided_at=now(),void_reason=trim(p_reason) where id=p_id returning * into result; return result;
end $function$;

create or replace function public.credit_billing_invoice(p_id uuid, p_invoice_id uuid, p_amount_cents bigint, p_reason text)
 RETURNS billing_credits
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare actor uuid:=public.payment_require_admin(); result public.billing_credits; inv public.billing_invoices;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 select * into result from public.billing_credits where id=p_id;
 if found then if result.created_by<>actor or row(result.invoice_id,result.amount_cents,result.reason) is distinct from row(p_invoice_id,p_amount_cents,p_reason) then raise exception 'Credit identifier already used' using errcode='23514'; end if; return result; end if;
 select * into inv from public.billing_invoices where id=p_invoice_id for update;
 if not found or inv.status<>'issued' then raise exception 'Credit requires issued invoice' using errcode='23514'; end if;
 if (select coalesce(sum(amount_cents),0) from public.billing_credits where invoice_id=p_invoice_id)+p_amount_cents>inv.total_cents then raise exception 'Credit exceeds invoice balance' using errcode='23514'; end if;
 insert into public.billing_credits(id,invoice_id,amount_cents,reason,created_by) values(p_id,p_invoice_id,p_amount_cents,p_reason,actor) returning * into result; return result;
end $function$;

create or replace function public.prepare_invoice_refund(p_request_id uuid, p_invoice_id uuid, p_payment_id uuid, p_amount_cents bigint, p_reason text)
 RETURNS invoice_refund_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare actor uuid:=public.payment_require_admin(); r public.invoice_refund_requests; p public.invoice_payments; remaining bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,3003));
 select * into r from public.invoice_refund_requests where id=p_request_id;
 if found then
 if row(r.actor_id,r.invoice_id,r.payment_id,r.amount_cents,r.reason) is distinct from row(actor,p_invoice_id,p_payment_id,p_amount_cents,p_reason) then raise exception 'Refund identifier already used' using errcode='23514';end if;return r;end if;
 perform 1 from public.billing_invoices where id=p_invoice_id and status='issued' for update;
 if not found then raise exception 'Issued invoice required' using errcode='23514';end if;
 if exists(select 1 from public.invoice_checkout_attempts where invoice_id=p_invoice_id and public.checkout_state_internal(id) not in ('paid','expired')) then raise exception 'Resolve existing checkout first' using errcode='23514';end if;
 select * into p from public.invoice_payments where id=p_payment_id and invoice_id=p_invoice_id;
 if not found then raise exception 'Captured payment required' using errcode='23514';end if;
 remaining:=p.amount_cents-coalesce((select sum(amount_cents) from public.invoice_refund_requests where payment_id=p.id and public.refund_state_internal(id)<>'failed'),0);
 if p_amount_cents is null or p_amount_cents<=0 or p_amount_cents>remaining or p_amount_cents>(public.payment_balance_internal(p_invoice_id)->>'refundable_cents')::bigint then raise exception 'Refund exceeds credited or unreserved cash' using errcode='23514';end if;
 insert into public.invoice_refund_requests(id,invoice_id,payment_id,actor_id,amount_cents,reason,idempotency_key)
 values(p_request_id,p_invoice_id,p_payment_id,actor,p_amount_cents,p_reason,'lrv-refund-'||p_request_id) returning * into r;return r;
end $function$;

-- The invoice-refund edge function asks this before it contacts Stripe. It is still only
-- the person who prepared the refund, who must be an administrator when it is sent.
create or replace function public.refund_payment_context(p_request_id uuid, p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
 if public.is_active_staff(p_actor_id) is not true or public.has_role(p_actor_id,'ADMIN') is not true or not exists(select 1 from public.invoice_refund_requests where id=p_request_id and actor_id=p_actor_id) then raise exception 'Refund unavailable' using errcode='42501';end if;
 return public.provider_refund_context(p_request_id);
end $function$;
