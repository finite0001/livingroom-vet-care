-- Payments taken in person (cash, check, a separate card terminal), and removing
-- mistakes from a draft invoice. Stripe evidence tables and rules are unchanged.

-- ---------------------------------------------------------------------------
-- 1. The one list of payment methods. Screens, the client timeline and any later
-- receipt or report read the label from here; change a row and all of them follow.

create table public.payment_methods (
 code text primary key check(code ~ '^[a-z_]{2,30}$'), label text not null check(length(trim(label)) between 1 and 40),
 position integer not null unique, in_person boolean not null, active boolean not null default true,
 reference_label text check(length(trim(reference_label)) between 1 and 40), note_required boolean not null default false
);
comment on table public.payment_methods is 'Every way a family can pay. in_person methods are recorded by staff; card_online comes only from Stripe evidence. Retire a method with active=false.';
insert into public.payment_methods(code,label,position,in_person,reference_label,note_required) values
 ('card_online','Card online',1,false,null,false),
 ('cash','Cash',2,true,null,false),
 ('check','Check',3,true,'Check number',false),
 ('card_terminal','Card terminal',4,true,'Last 4 digits',false),
 ('other','Other',5,true,'Reference',true);
alter table public.payment_methods enable row level security;
revoke all on public.payment_methods from public,anon,authenticated,service_role;
grant select on public.payment_methods to authenticated;
create policy "Active staff read" on public.payment_methods for select to authenticated using(public.is_active_staff(auth.uid()));
create function public.payment_method_label(p_code text) returns text language sql stable security definer set search_path=public as $$
 select label from public.payment_methods where code=p_code
$$;
create function public.in_person_methods_internal() returns jsonb language sql stable security definer set search_path=public as $$
 select coalesce(jsonb_agg(jsonb_build_object('code',code,'label',label,'reference_label',reference_label,'note_required',note_required) order by position),'[]'::jsonb)
 from public.payment_methods where in_person and active
$$;

-- ---------------------------------------------------------------------------
-- 2. Append-only records of money received or given back outside Stripe.

-- A run of 13 or more digits, however it is spaced, may be a full card number.
create function public.contains_card_number(p_text text) returns boolean language sql immutable parallel safe set search_path='' as $$
 select coalesce(p_text ~ '([0-9][[:space:]._-]*){13}',false)
$$;

create table public.invoice_in_person_entries (
 id uuid primary key, kind text not null check(kind in ('payment','refund')),
 invoice_id uuid not null references public.billing_invoices(id), client_id uuid not null references public.clients(id),
 payment_id uuid references public.invoice_in_person_entries(id),
 actor_id uuid not null references auth.users(id), source_hash text not null check(source_hash ~ '^[a-f0-9]{64}$'),
 method text not null references public.payment_methods(code) check(method<>'card_online'),
 amount_cents bigint not null check(amount_cents between 1 and 99999999), occurred_on date not null,
 reference text check(length(trim(reference)) between 1 and 40 and length(regexp_replace(reference,'[^0-9]','','g'))<13),
 note text check(length(trim(note)) between 1 and 500 and not public.contains_card_number(note)),
 created_at timestamptz not null default now(),
 constraint in_person_refund_names_payment check((kind='refund')=(payment_id is not null)),
 constraint in_person_refund_reason check(kind='payment' or note is not null)
);
comment on table public.invoice_in_person_entries is 'Money received or given back in person. Append-only: a mistake is undone in invoice_in_person_reversals, never edited.';
create table public.invoice_in_person_reversals (
 id uuid primary key, entry_id uuid not null unique references public.invoice_in_person_entries(id),
 invoice_id uuid not null references public.billing_invoices(id), actor_id uuid not null references auth.users(id),
 reason text not null check(length(trim(reason)) between 1 and 500 and not public.contains_card_number(reason)),
 created_at timestamptz not null default now()
);
-- Invoice lines are never edited or deleted, so a removed draft line keeps its row and gains one here.
create table public.billing_invoice_item_removals (
 id uuid primary key references public.billing_invoice_items(id), invoice_id uuid not null references public.billing_invoices(id),
 actor_id uuid not null references auth.users(id), created_at timestamptz not null default now()
);
-- Who asked for an online payment page to be cancelled. It never closes the page: only
-- provider evidence does, so a payment that completes first still counts.
create table public.invoice_checkout_cancel_requests (
 id uuid primary key default gen_random_uuid(),
 request_id uuid not null references public.invoice_checkout_attempts(id), actor_id uuid not null references auth.users(id),
 created_at timestamptz not null default now(), unique(request_id,actor_id)
);
create index in_person_entry_invoice_idx on public.invoice_in_person_entries(invoice_id);
create index in_person_entry_payment_idx on public.invoice_in_person_entries(payment_id) where payment_id is not null;
create index in_person_reversal_invoice_idx on public.invoice_in_person_reversals(invoice_id);
create index invoice_item_removal_invoice_idx on public.billing_invoice_item_removals(invoice_id);
do $$declare t text;begin
 foreach t in array array['invoice_in_person_entries','invoice_in_person_reversals','billing_invoice_item_removals','invoice_checkout_cancel_requests'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('create policy "Active staff read" on public.%I for select to authenticated using(public.is_active_staff(auth.uid()))',t);
 execute format('create trigger financial_history_immutable before update or delete on public.%I for each row execute function public.payment_immutable()',t);
 execute format('create trigger financial_history_no_truncate before truncate on public.%I for each statement execute function public.payment_immutable()',t);
 execute format('create trigger reject_document_capability before insert on public.%I for each row execute function public.reject_persisted_document_capability()',t);
 execute format('create trigger financial_history_audit after insert on public.%I for each row execute function public.audit_trigger_fn()',t);
 end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. One balance. Every screen, link, reminder and refund limit reads it here.

create function public.invoice_in_person_active_internal(p_invoice_id uuid) returns setof public.invoice_in_person_entries
language sql stable security definer set search_path=public as $$
 select e.* from public.invoice_in_person_entries e where e.invoice_id=p_invoice_id
 and not exists(select 1 from public.invoice_in_person_reversals u where u.entry_id=e.id)
$$;

-- The keys, and the values when nothing was recorded in person, must not change:
-- open Checkouts and saved dispense reviews are bound to a hash of this object.
-- refundable_cents is the Stripe refund limit, so it never counts in-person money.
create or replace function public.payment_balance_internal(p_invoice_id uuid) returns jsonb language sql stable security definer set search_path=public as $$
 with ledger as (
 select i.total_cents-coalesce((select sum(amount_cents) from public.billing_credits where invoice_id=i.id),0) obligation,
 coalesce((select sum(amount_cents) from public.invoice_payments where invoice_id=i.id),0) stripe_paid,
 coalesce((select sum(amount_cents) from public.invoice_refunds where invoice_id=i.id),0) stripe_refunded,
 coalesce((select sum(amount_cents) from public.invoice_in_person_active_internal(i.id) where kind='payment'),0) hand_paid,
 coalesce((select sum(amount_cents) from public.invoice_in_person_active_internal(i.id) where kind='refund'),0) hand_refunded,
 coalesce((select sum(amount_cents) from public.invoice_refund_requests where invoice_id=i.id and public.refund_state_internal(id) in ('pending','reconciliation')
 and not exists(select 1 from public.invoice_refunds settled where settled.request_id=invoice_refund_requests.id)),0) reserved
 from public.billing_invoices i where i.id=p_invoice_id),
 amounts as (select *,stripe_paid+hand_paid paid,stripe_refunded+hand_refunded refunded from ledger)
 select jsonb_build_object('obligation_cents',obligation::text,'paid_cents',paid::text,'refunded_cents',refunded::text,
 'net_cash_cents',(paid-refunded)::text,'outstanding_cents',greatest(0,obligation-paid+refunded)::text,
 'pending_refund_cents',reserved::text,
 'refundable_cents',greatest(0,least(paid-refunded-obligation,stripe_paid-stripe_refunded)-reserved)::text) from amounts
$$;

-- What can still be handed back against one in-person payment: only an overpayment.
create function public.in_person_refundable_internal(p_payment_id uuid) returns bigint language sql stable security definer set search_path=public as $$
 select greatest(0,least(
 p.amount_cents-coalesce((select sum(r.amount_cents) from public.invoice_in_person_active_internal(p.invoice_id) r where r.payment_id=p.id),0),
 (b->>'net_cash_cents')::numeric-(b->>'obligation_cents')::numeric-(b->>'pending_refund_cents')::numeric))::bigint
 from public.invoice_in_person_entries p cross join lateral public.payment_balance_internal(p.invoice_id) b
 where p.id=p_payment_id and p.kind='payment' and not exists(select 1 from public.invoice_in_person_reversals u where u.entry_id=p.id)
$$;
create function public.invoice_in_person_history_internal(p_invoice_id uuid) returns jsonb language sql stable security definer set search_path=public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'invoice_id',e.invoice_id,'payment_id',e.payment_id,'actor_id',e.actor_id,
 'recorded_by',(select full_name from public.profiles where id=e.actor_id),'method',e.method,'method_label',public.payment_method_label(e.method),'amount_cents',e.amount_cents::text,
 'occurred_on',e.occurred_on,'reference',e.reference,'note',e.note,'created_at',e.created_at,
 'refundable_cents',case when e.kind='payment' then coalesce(public.in_person_refundable_internal(e.id),0)::text end,
 'undone',(select jsonb_build_object('id',u.id,'reason',u.reason,'created_at',u.created_at,
 'undone_by',(select full_name from public.profiles where id=u.actor_id)) from public.invoice_in_person_reversals u where u.entry_id=e.id)) order by e.created_at,e.id),'[]'::jsonb)
 from public.invoice_in_person_entries e where e.invoice_id=p_invoice_id
$$;
create or replace function public.read_invoice_payment_state(p_invoice_id uuid, p_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
 perform public.clinical_require_staff();
 perform public.invoice_document_internal(p_invoice_id,p_client_id);
 return jsonb_build_object('invoice_id',p_invoice_id,'client_id',p_client_id,'source_hash',public.payment_source_hash_internal(p_invoice_id,p_client_id),
 'balance',public.payment_balance_internal(p_invoice_id),
 'reconciliation_observations',coalesce((select jsonb_agg(to_jsonb(o)||jsonb_build_object('resolved',not public.payment_blocker_is_open('observation',o.id)) order by o.created_at,o.id) from public.payment_reconciliation_observations o where o.invoice_id=p_invoice_id),'[]'::jsonb),
 'attempts',coalesce((select jsonb_agg(to_jsonb(a)||jsonb_build_object('amount_cents',a.amount_cents::text,'state',public.checkout_state_internal(a.id),
 'cancel_requested_by',(select coalesce(p.full_name,'staff') from public.invoice_checkout_cancel_requests c left join public.profiles p on p.id=c.actor_id where c.request_id=a.id order by c.created_at desc,c.actor_id limit 1)) order by a.created_at,a.id) from public.invoice_checkout_attempts a where a.invoice_id=p_invoice_id),'[]'::jsonb),
 'payments',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('amount_cents',p.amount_cents::text) order by p.created_at,p.id) from public.invoice_payments p where p.invoice_id=p_invoice_id),'[]'::jsonb),
 'in_person',public.invoice_in_person_history_internal(p_invoice_id),
 'payment_methods',public.in_person_methods_internal(),
 'online_method_label',public.payment_method_label('card_online'),
 'refund_requests',coalesce((select jsonb_agg(to_jsonb(r)||jsonb_build_object('amount_cents',r.amount_cents::text,'state',public.refund_state_internal(r.id)) order by r.created_at,r.id) from public.invoice_refund_requests r where r.invoice_id=p_invoice_id),'[]'::jsonb),
 'evidence',coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at,e.id) from public.invoice_payment_evidence e join public.invoice_checkout_attempts a on a.id=e.request_id where a.invoice_id=p_invoice_id),'[]'::jsonb),
 'refund_evidence',coalesce((select jsonb_agg(to_jsonb(e) order by e.created_at,e.id) from public.invoice_refund_evidence e join public.invoice_refund_requests r on r.id=e.request_id where r.invoice_id=p_invoice_id),'[]'::jsonb));
end $function$;

-- ---------------------------------------------------------------------------
-- 4. Recording, giving back and undoing. Each takes the same invoice row lock as
-- Checkout, credits and refunds, so none of them can act on a balance in motion.
-- Any active staff member can record a payment. Giving money back and undoing need an administrator.

create function public.in_person_lock_invoice_internal(p_invoice_id uuid,p_client_id uuid) returns void language plpgsql security definer set search_path=public as $$
begin
 perform 1 from public.billing_invoices where id=p_invoice_id and client_id=p_client_id and status='issued' for update;
 if not found then raise exception 'Payments can only be recorded on an issued invoice' using errcode='23514';end if;
 if exists(select 1 from public.invoice_checkout_attempts where invoice_id=p_invoice_id and public.checkout_state_internal(id) not in ('paid','expired')) then
 raise exception 'An online card payment is still open for this invoice. Cancel its payment page or wait for it to finish, so the family does not pay twice.' using errcode='23514';end if;
 if exists(select 1 from public.invoice_refund_requests where invoice_id=p_invoice_id and public.refund_state_internal(id) in ('pending','reconciliation')) then
 raise exception 'A card refund is still in progress for this invoice. Finish it first.' using errcode='23514';end if;
 if public.payment_invoice_has_observations(p_invoice_id) then raise exception 'A card payment on this invoice needs review first' using errcode='23514';end if;
end $$;

create function public.record_in_person_entry_internal(p_entry public.invoice_in_person_entries) returns public.invoice_in_person_entries
language plpgsql security definer set search_path=public as $$
declare saved public.invoice_in_person_entries;fresh public.invoice_in_person_entries:=p_entry;way public.payment_methods;
begin
 if p_entry.id is null then raise exception 'Payment request id required' using errcode='23514';end if;
 fresh.actor_id:=case when p_entry.kind='payment' then public.clinical_require_staff() else public.payment_require_admin() end;fresh.reference:=nullif(trim(p_entry.reference),'');fresh.note:=nullif(trim(p_entry.note),'');
 perform pg_advisory_xact_lock(hashtextextended(p_entry.id::text,3007));
 select * into saved from public.invoice_in_person_entries where id=p_entry.id;
 if found then
 fresh.created_at:=saved.created_at;
 if saved is distinct from fresh then raise exception 'This payment was already recorded with different details' using errcode='23514';end if;
 return saved;end if;
 select * into way from public.payment_methods where code=fresh.method and in_person and active;
 if not found then raise exception 'Choose how it was paid' using errcode='23514';end if;
 if length(regexp_replace(coalesce(fresh.reference,''),'[^0-9]','','g'))>=13 or public.contains_card_number(fresh.note) then
 raise exception 'Do not enter a full card number. Use only the last 4 digits.' using errcode='23514';end if;
 if fresh.note is null and (fresh.kind='refund' or way.note_required) then raise exception 'Add a short note' using errcode='23514';end if;
 if fresh.occurred_on is null or not isfinite(fresh.occurred_on) or fresh.occurred_on>(now() at time zone 'America/Denver')::date then
 raise exception 'The date cannot be in the future' using errcode='23514';end if;
 perform public.in_person_lock_invoice_internal(fresh.invoice_id,fresh.client_id);
 if fresh.source_hash is distinct from public.payment_source_hash_internal(fresh.invoice_id,fresh.client_id) then
 raise exception 'The invoice balance changed. Check the new amount due.' using errcode='PT409';end if;
 if fresh.amount_cents is null or fresh.amount_cents<=0 then raise exception 'Enter an amount above zero' using errcode='23514';end if;
 if fresh.kind='payment' then
 if fresh.amount_cents>(public.payment_balance_internal(fresh.invoice_id)->>'outstanding_cents')::bigint then
 raise exception 'This is more than the amount due' using errcode='23514';end if;
 else
 if not exists(select 1 from public.invoice_in_person_active_internal(fresh.invoice_id) where id=fresh.payment_id and kind='payment') then
 raise exception 'Choose the recorded payment being given back' using errcode='23514';end if;
 if fresh.amount_cents>public.in_person_refundable_internal(fresh.payment_id) then
 raise exception 'This is more than the family overpaid. Record an invoice credit first.' using errcode='23514';end if;
 end if;
 fresh.created_at:=now();
 insert into public.invoice_in_person_entries select fresh.* returning * into saved;return saved;
end $$;

create function public.record_invoice_payment(p_request_id uuid,p_invoice_id uuid,p_client_id uuid,p_source_hash text,p_method text,p_amount_cents bigint,p_received_on date,p_reference text,p_note text)
returns public.invoice_in_person_entries language plpgsql security definer set search_path=public as $$
declare e public.invoice_in_person_entries;
begin
 e.id:=p_request_id;e.kind:='payment';e.invoice_id:=p_invoice_id;e.client_id:=p_client_id;e.source_hash:=p_source_hash;
 e.method:=p_method;e.amount_cents:=p_amount_cents;e.occurred_on:=p_received_on;e.reference:=p_reference;e.note:=p_note;
 return public.record_in_person_entry_internal(e);
end $$;
create function public.record_invoice_in_person_refund(p_request_id uuid,p_invoice_id uuid,p_client_id uuid,p_source_hash text,p_payment_id uuid,p_method text,p_amount_cents bigint,p_refunded_on date,p_reference text,p_reason text)
returns public.invoice_in_person_entries language plpgsql security definer set search_path=public as $$
declare e public.invoice_in_person_entries;
begin
 e.id:=p_request_id;e.kind:='refund';e.invoice_id:=p_invoice_id;e.client_id:=p_client_id;e.source_hash:=p_source_hash;e.payment_id:=p_payment_id;
 e.method:=p_method;e.amount_cents:=p_amount_cents;e.occurred_on:=p_refunded_on;e.reference:=p_reference;e.note:=p_reason;
 return public.record_in_person_entry_internal(e);
end $$;
create function public.undo_invoice_in_person_entry(p_request_id uuid,p_entry_id uuid,p_reason text)
returns public.invoice_in_person_reversals language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.payment_require_admin();u public.invoice_in_person_reversals;e public.invoice_in_person_entries;
begin
 if p_request_id is null or length(trim(coalesce(p_reason,''))) not between 1 and 500 then raise exception 'Say why this entry is being undone' using errcode='23514';end if;
 if public.contains_card_number(p_reason) then raise exception 'Do not enter a full card number. Use only the last 4 digits.' using errcode='23514';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,3007));
 select * into u from public.invoice_in_person_reversals where id=p_request_id;
 if found then
 if row(u.actor_id,u.entry_id,u.reason) is distinct from row(actor,p_entry_id,trim(p_reason)) then raise exception 'This undo was already used with different details' using errcode='23514';end if;
 return u;end if;
 select * into e from public.invoice_in_person_entries where id=p_entry_id;
 if not found then raise exception 'Recorded payment unavailable' using errcode='42501';end if;
 perform public.in_person_lock_invoice_internal(e.invoice_id,e.client_id);
 if exists(select 1 from public.invoice_in_person_reversals where entry_id=e.id) then raise exception 'This entry was already undone' using errcode='23514';end if;
 if exists(select 1 from public.invoice_in_person_active_internal(e.invoice_id) where payment_id=e.id) then raise exception 'Undo the money given back from this payment first' using errcode='23514';end if;
 insert into public.invoice_in_person_reversals(id,entry_id,invoice_id,actor_id,reason) values(p_request_id,e.id,e.invoice_id,actor,trim(p_reason)) returning * into u;return u;
end $$;

-- Cancelling an online payment page: the person who set it up, or any administrator.
-- checkout_payment_context stays creator-only for opening and recovering a page.
create function public.cancel_checkout_context(p_request_id uuid,p_actor_id uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare context jsonb;
begin
 if p_actor_id is null or public.is_active_staff(p_actor_id) is not true or not exists(select 1 from public.invoice_checkout_attempts where id=p_request_id
 and (actor_id=p_actor_id or public.has_role(p_actor_id,'ADMIN'))) then raise exception 'Checkout unavailable' using errcode='42501';end if;
 context:=public.provider_checkout_context(p_request_id);
 if context->>'state'='open' then
 insert into public.invoice_checkout_cancel_requests(request_id,actor_id) values(p_request_id,p_actor_id) on conflict do nothing;end if;
 return context||jsonb_build_object('cancel_actor_id',p_actor_id);
end $$;

create or replace function public.void_billing_invoice(p_id uuid, p_expected_version integer, p_reason text)
 RETURNS billing_invoices
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare result public.billing_invoices;
begin
 perform public.clinical_require_staff();
 if p_reason is null or length(trim(p_reason)) not between 1 and 2000 then raise exception 'Void reason is required' using errcode='23514'; end if;
 select * into result from public.billing_invoices where id=p_id for update;
 if not found or result.version<>p_expected_version or result.status<>'issued' then raise exception 'Invoice changed; reload before voiding' using errcode='PT409'; end if;
 if exists(select 1 from public.billing_credits where invoice_id=p_id) then raise exception 'Credited invoices cannot be voided; credit the remaining balance' using errcode='23514'; end if;
 if exists(select 1 from public.invoice_in_person_active_internal(p_id) where kind='payment') then raise exception 'This invoice has a recorded payment, so it cannot be voided. Undo the payment first if it was a mistake.' using errcode='23514';end if;
 update public.billing_invoices set status='void',voided_at=now(),void_reason=trim(p_reason) where id=p_id returning * into result; return result;
end $function$;

-- ---------------------------------------------------------------------------
-- 5. Fixing a draft. Treatment, dispense and procedure charges keep their own rules.

create function public.remove_invoice_line(p_item_id uuid,p_invoice_id uuid,p_expected_version integer)
returns public.billing_invoice_item_removals language plpgsql security definer set search_path=public as $$
declare actor uuid:=public.clinical_require_staff();r public.billing_invoice_item_removals;i public.billing_invoices;
begin
 select * into i from public.billing_invoices where id=p_invoice_id for update;
 select * into r from public.billing_invoice_item_removals where id=p_item_id and invoice_id=p_invoice_id;
 if found then return r;end if;
 if i.id is null or i.status<>'draft' or i.version is distinct from p_expected_version then raise exception 'This draft changed. Check it and try again.' using errcode='PT409';end if;
 if not exists(select 1 from public.billing_invoice_items l join public.catalog_products p on p.id=l.product_id and p.kind='service' where l.id=p_item_id and l.invoice_id=i.id)
 or exists(select 1 from public.patient_treatments where id=p_item_id) or exists(select 1 from public.native_dispenses where invoice_item_id=p_item_id)
 or exists(select 1 from public.procedure_invoice_links where id=p_item_id) then
 raise exception 'Only a service added by hand can be removed here' using errcode='23514';end if;
 insert into public.billing_invoice_item_removals(id,invoice_id,actor_id) values(p_item_id,i.id,actor) returning * into r;
 update public.billing_invoices set version=version+1 where id=i.id;
 return r;
end $$;

-- A discarded draft becomes a void invoice, so every existing rule that refuses a void
-- invoice already refuses it. issued_at = voided_at is what marks it as never sent.
create function public.discard_invoice_draft(p_id uuid,p_expected_version integer) returns public.billing_invoices
language plpgsql security definer set search_path=public as $$
declare i public.billing_invoices;
begin
 perform public.clinical_require_staff();
 select * into i from public.billing_invoices where id=p_id for update;
 if i.status='void' and i.voided_at=i.issued_at then return i;end if;
 if i.id is null or i.status<>'draft' or i.version is distinct from p_expected_version then raise exception 'This draft changed. Check it and try again.' using errcode='PT409';end if;
 if exists(select 1 from public.patient_treatments where invoice_id=i.id) or exists(select 1 from public.native_dispenses where invoice_id=i.id) then
 raise exception 'This draft has charges for treatment or medication already given, so it cannot be discarded' using errcode='23514';end if;
 if exists(select 1 from public.active_procedure_invoice_links() where invoice_id=i.id) then raise exception 'Remove the proposed services before discarding this draft' using errcode='23514';end if;
 update public.billing_invoices set status='issued',issued_at=now(),total_cents=(select coalesce(sum(l.amount_cents),0) from public.billing_invoice_items l where l.invoice_id=i.id
 and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=l.id)) where id=i.id;
 update public.billing_invoices set status='void',voided_at=now(),void_reason='Draft discarded' where id=i.id returning * into i;
 return i;
end $$;

-- The same functions as before, skipping removed lines.
create or replace function public.invoice_document_internal(p_invoice_id uuid, p_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare result jsonb;
begin

 select jsonb_build_object(
  'id',i.id,'status',i.status,'currency',i.currency,'version',i.version,
  'created_at',i.created_at,'issued_at',i.issued_at,'voided_at',i.voided_at,
  'rendered_at',statement_timestamp(),
  'client',jsonb_build_object('id',c.id,'name',c.full_name,'mailing_address',c.mailing_address),
  'items',coalesce((select jsonb_agg(jsonb_build_object(
    'id',l.id,'description',l.description,'quantity',l.quantity::text,
    'unit_price_cents',l.unit_price_cents::text,'amount_cents',l.amount_cents::text
  ) order by l.created_at,l.id) from public.billing_invoice_items l where l.invoice_id=i.id
   and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=l.id)),'[]'::jsonb),
  'credits',coalesce((select jsonb_agg(jsonb_build_object(
    'id',cr.id,'amount_cents',cr.amount_cents::text,'created_at',cr.created_at
  ) order by cr.created_at,cr.id) from public.billing_credits cr where cr.invoice_id=i.id),'[]'::jsonb),
  'total_cents',coalesce(i.total_cents,(select coalesce(sum(l.amount_cents),0) from public.billing_invoice_items l where l.invoice_id=i.id
   and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=l.id)))::text
 ) into result from public.billing_invoices i join public.clients c on c.id=i.client_id
 where i.id=p_invoice_id and i.client_id=p_client_id;
 if result is null then raise exception 'Invoice not available for this household' using errcode='42501'; end if;
 return result;
end $function$;

create or replace function public.add_procedure_invoice_service(p_actor_id uuid, p_item_id uuid, p_invoice_id uuid, p_expected_version integer, p_client_id uuid, p_pet_id uuid, p_source jsonb, p_product_id uuid, p_product_version integer, p_quantity numeric, p_estimate_id uuid, p_draft_version integer, p_publication_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    or exists (select 1 from public.billing_invoice_items b where b.invoice_id = p_invoice_id
               and b.pet_id = p_pet_id and b.product_id = p_product_id
               and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=b.id))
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
$function$;

create or replace function public.issue_reviewed_procedure_invoice(p_actor_id uuid, p_id uuid, p_expected_version integer, p_expected_items uuid[])
 RETURNS billing_invoices
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
        or (b.invoice_id = inv.id and b.pet_id = link.pet_id and b.product_id = link.product_id
          and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=b.id))) then
        raise exception 'The reviewed service changed or is already on this invoice.' using errcode = 'PT409';
      end if;
      insert into public.billing_invoice_items(id, invoice_id, pet_id, product_id, description,
        quantity, unit_price_cents, created_by) values
        (link.id, inv.id, link.pet_id, link.product_id, link.description, link.quantity, link.unit_price_cents, actor);
    end if;
  end loop;
  if not exists (select 1 from public.billing_invoice_items b where b.invoice_id = inv.id
    and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=b.id)) then
    raise exception 'Invoice requires at least one item' using errcode = '23514';
  end if;
  update public.billing_invoices set status = 'issued', issued_at = now(),
    total_cents = (select sum(b.amount_cents) from public.billing_invoice_items b where b.invoice_id = p_id
      and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=b.id))
    where id = p_id returning * into inv;
  return inv;
end
$function$;

-- ---------------------------------------------------------------------------
-- 6. Client timeline: in-person payments, and removed lines no longer count.

create or replace function public.patient_360_timeline_internal(p_client_id uuid, p_pet_id uuid, p_kinds text[], p_before_at timestamp with time zone, p_before_key text, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  allowed constant text[] := array['appointment','encounter','chart','treatment','lab','document','certificate','prescription','refill','estimate','invoice','payment','refund','credit','message','call','voicemail','reminder','record_release'];
  kinds text[];
  household boolean := p_pet_id is null;
  pets uuid[];
  rows jsonb;
  more boolean;
  last_entry jsonb;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Timeline page size must be 1-100' using errcode = '23514'; end if;
  if (p_before_at is null) <> (p_before_key is null) or (p_before_at is not null and not isfinite(p_before_at))
    or (p_before_key is not null and p_before_key !~ '^[a-z_]+:[0-9a-f-]{36}$') then
    raise exception 'Invalid timeline cursor' using errcode = '23514';
  end if;
  kinds := coalesce(p_kinds, allowed);
  if cardinality(kinds) = 0 or not kinds <@ allowed then raise exception 'Unknown timeline kind' using errcode = '23514'; end if;
  select coalesce(array_agg(p.id), '{}') into pets from public.pets p where p.client_id = p_client_id and (household or p.id = p_pet_id);

  with entries as (
    select * from (
      select 'appointment'::text kind, a.id, a.scheduled_at at, a.pet_id, nullif(trim(a.appointment_type), '') title, a.visit_type detail, a.status::text status, null::bigint amount_cents,
        jsonb_build_object('date', (a.scheduled_at at time zone 'America/Denver')::date, 'duration_minutes', a.duration_minutes) ref
      from public.appointments a
      where 'appointment' = any(kinds) and a.client_id = p_client_id and (household or a.pet_id = p_pet_id)
        and (p_before_at is null or (a.scheduled_at, 'appointment:' || a.id) < (p_before_at, p_before_key))
      order by a.scheduled_at desc, a.id desc limit p_limit + 1) s1
    union all select * from (
      select 'encounter', e.id, e.visit_at, e.pet_id, 'Visit note (SOAP)', nullif(trim(public.clinical_visit_mode(e.visit_type,e.location)), ''), e.status, null::bigint, jsonb_build_object('signed_at', e.signed_at)
      from public.clinical_encounters e
      where 'encounter' = any(kinds) and e.pet_id = any(pets) and (p_before_at is null or (e.visit_at, 'encounter:' || e.id) < (p_before_at, p_before_key))
      order by e.visit_at desc, e.id desc limit p_limit + 1) s2
    union all select * from (
      select c.* from (
        select 'chart'::text kind, d.id, d.visit_at at, d.pet_id, 'Dental chart'::text title, null::text detail, d.status, null::bigint amount_cents, jsonb_build_object('chart', 'dental') ref from public.dental_charts d where d.pet_id = any(pets)
        union all select 'chart', a.id, a.started_at, a.pet_id, coalesce(nullif(trim(a.procedure_name), ''), 'Anesthesia record'), 'Anesthesia record', a.status, null, jsonb_build_object('chart', 'anesthesia') from public.patient_anesthesia_records a where a.pet_id = any(pets)
        union all select 'chart', q.id, q.observed_at, q.pet_id, 'Quality of life check-in', null, q.status, null, jsonb_build_object('chart', 'qol') from public.patient_qol_records q where q.pet_id = any(pets)
        union all select 'chart', s.id, s.assessed_at, s.pet_id, 'HHHHHMM quality-of-life scale', case when s.total is not null then 'Total ' || s.total || ' / 70' end, s.status, null, jsonb_build_object('chart', 'qol_scale') from public.patient_qol_scale_assessments s where s.pet_id = any(pets)
      ) c where 'chart' = any(kinds) and (p_before_at is null or (c.at, 'chart:' || c.id) < (p_before_at, p_before_key))
      order by c.at desc, c.id desc limit p_limit + 1) s3
    union all select * from (
      select t.* from (
        select 'treatment'::text kind, t.id, t.administered_at at, t.pet_id, t.product_name title, concat_ws(' · ', t.kind, nullif(trim(t.dose), ''), nullif(trim(t.route), '')) detail,
          case when exists(select 1 from public.patient_treatment_corrections x where x.treatment_id = t.id) then 'corrected' when t.historical then 'historical' else 'administered' end status,
          null::bigint amount_cents, jsonb_build_object('treatment_kind', t.kind, 'next_due_on', t.next_due_on) ref
        from public.patient_treatments t where t.pet_id = any(pets)
        union all select 'treatment', v.id, (v.administered_at::timestamp + time '12:00') at time zone 'America/Denver', v.pet_id, v.vaccine_name, 'Vaccination record', 'recorded', null,
          jsonb_build_object('treatment_kind', 'vaccine_record', 'next_due_on', v.next_due_at)
        from public.pet_vaccinations v where v.pet_id = any(pets)
      ) t where 'treatment' = any(kinds) and (p_before_at is null or (t.at, 'treatment:' || t.id) < (p_before_at, p_before_key))
      order by t.at desc, t.id desc limit p_limit + 1) s4
    union all select * from (
      select l.* from (
        select 'lab'::text kind, o.id, coalesce((coalesce(o.result_date, o.collected_date)::timestamp + time '12:00') at time zone 'America/Denver', o.created_at) at, o.pet_id, o.test_name title,
          nullif(trim(o.accession), '') detail, o.status, null::bigint amount_cents, jsonb_build_object('due_date', o.due_date, 'lab', 'order') ref
        from public.patient_lab_orders o where o.pet_id = any(pets)
        union all select 'lab', r.id, r.created_at, r.pet_id, coalesce(nullif(trim(r.result_type), ''), 'Lab result'), r.lab_provider, r.status, null, jsonb_build_object('lab', 'result')
        from public.lab_results r where r.pet_id = any(pets)
      ) l where 'lab' = any(kinds) and (p_before_at is null or (l.at, 'lab:' || l.id) < (p_before_at, p_before_key))
      order by l.at desc, l.id desc limit p_limit + 1) s5
    union all select * from (
      select d.* from (
        -- Finalized documents only: never another user's in-progress upload.
        select 'document'::text kind, pd.id, pd.finalized_at at, pd.pet_id, pd.file_name title, pd.category detail, pd.status, null::bigint amount_cents, jsonb_build_object('document', 'patient', 'source', pd.source) ref
        from public.patient_documents pd where pd.pet_id = any(pets) and pd.status in ('ready', 'void')
        union all select 'document', f.id, f.created_at, null::uuid, f.file_name, f.category::text, 'ready', null, jsonb_build_object('document', 'household', 'conversation_id', f.conversation_id)
        from public.client_files f where household and f.client_id = p_client_id
      ) d where 'document' = any(kinds) and (p_before_at is null or (d.at, 'document:' || d.id) < (p_before_at, p_before_key))
      order by d.at desc, d.id desc limit p_limit + 1) s6
    union all select * from (
      select 'certificate', v.id, v.issued_at, v.pet_id, v.kind, v.signature_name,
        coalesce((select case e.kind when 'void' then 'void' when 'superseded' then 'superseded' else 'issued' end from public.vaccine_certificate_events e where e.certificate_id = v.id and e.kind in ('void', 'superseded') order by e.created_at desc limit 1), 'issued'),
        null::bigint, '{}'::jsonb
      from public.vaccine_certificates v
      where 'certificate' = any(kinds) and v.pet_id = any(pets) and (p_before_at is null or (v.issued_at, 'certificate:' || v.id) < (p_before_at, p_before_key))
      order by v.issued_at desc, v.id desc limit p_limit + 1) s7
    union all select * from (
      select 'prescription', d.id, d.created_at, d.pet_id, coalesce(nullif(trim(d.fields #>> '{medication,name}'), ''), 'Prescription'), nullif(trim(d.fields #>> '{medication,strength}'), ''),
        coalesce((select case e.action when 'cancel' then 'cancelled' else 'replaced' end from public.native_prescription_authorization_events e where e.authorization_id = d.authorization_id order by e.event_version desc limit 1), d.status),
        null::bigint, '{}'::jsonb
      from public.native_prescription_drafts d
      where 'prescription' = any(kinds) and d.pet_id = any(pets) and (p_before_at is null or (d.created_at, 'prescription:' || d.id) < (p_before_at, p_before_key))
      order by d.created_at desc, d.id desc limit p_limit + 1) s8
    union all select * from (
      select r.* from (
        select 'refill'::text kind, f.id, f.created_at at, f.pet_id, f.medication_requested title, f.channel detail, f.state status, null::bigint amount_cents, jsonb_build_object('refill', 'native') ref
        from public.native_refills f where f.pet_id = any(pets)
        union all select 'refill', q.id, q.created_at, q.pet_id, q.medication_name, null, lower(q.status::text), null, jsonb_build_object('refill', 'legacy', 'conversation_id', q.conversation_id)
        from public.refill_requests q where q.client_id = p_client_id and (household or q.pet_id = p_pet_id)
      ) r where 'refill' = any(kinds) and (p_before_at is null or (r.at, 'refill:' || r.id) < (p_before_at, p_before_key))
      order by r.at desc, r.id desc limit p_limit + 1) s9
    union all select * from (
      select 'estimate', d.id, d.created_at, d.pet_id, 'Estimate', null::text, st->>'status', (st->>'total_cents')::bigint, st - 'status' - 'total_cents'
      from public.native_estimate_drafts d cross join lateral public.patient_360_estimate_status_internal(d.id) st
      where 'estimate' = any(kinds) and d.client_id = p_client_id and (household or d.pet_id = p_pet_id)
        and (p_before_at is null or (d.created_at, 'estimate:' || d.id) < (p_before_at, p_before_key))
      order by d.created_at desc, d.id desc limit p_limit + 1) s10
    union all select * from (
      select 'invoice', i.id, coalesce(i.issued_at, i.created_at), null::uuid, 'Invoice', case when i.status = 'void' and i.voided_at = i.issued_at then i.void_reason end, i.status, i.total_cents,
        jsonb_build_object('outstanding_cents', case when i.status = 'issued' then public.payment_balance_internal(i.id)->>'outstanding_cents' end)
      from public.billing_invoices i
      where 'invoice' = any(kinds) and i.client_id = p_client_id
        and (household or exists(select 1 from public.billing_invoice_items it where it.invoice_id = i.id and it.pet_id = p_pet_id
          and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=it.id)))
        and (p_before_at is null or (coalesce(i.issued_at, i.created_at), 'invoice:' || i.id) < (p_before_at, p_before_key))
      order by coalesce(i.issued_at, i.created_at) desc, i.id desc limit p_limit + 1) s11
    union all select * from (
      select m.kind, m.id, m.at, m.pet_id, m.title, m.detail, m.status, m.amount_cents, m.ref from (
        select 'payment'::text kind, p.id, p.created_at at, null::uuid pet_id, 'Payment received'::text title, public.payment_method_label('card_online') detail, 'settled'::text status, p.amount_cents, jsonb_build_object('invoice_id', p.invoice_id) ref, i.client_id, i.id invoice_id
        from public.invoice_payments p join public.billing_invoices i on i.id = p.invoice_id
        union all select 'refund', r.id, r.created_at, null, 'Refund issued', public.payment_method_label('card_online'), 'settled', r.amount_cents, jsonb_build_object('invoice_id', r.invoice_id), i.client_id, i.id
        from public.invoice_refunds r join public.billing_invoices i on i.id = r.invoice_id
        union all select e.kind, e.id, e.created_at, null, case e.kind when 'payment' then 'Payment received' else 'Refund issued' end,
          public.payment_method_label(e.method),
          case when exists(select 1 from public.invoice_in_person_reversals u where u.entry_id = e.id) then 'undone' else 'settled' end,
          e.amount_cents, jsonb_build_object('invoice_id', e.invoice_id), i.client_id, i.id
        from public.invoice_in_person_entries e join public.billing_invoices i on i.id = e.invoice_id
        union all select 'credit', c.id, c.created_at, null, 'Credit applied', c.reason, 'applied', c.amount_cents, jsonb_build_object('invoice_id', c.invoice_id), i.client_id, i.id
        from public.billing_credits c join public.billing_invoices i on i.id = c.invoice_id
      ) m where m.kind = any(kinds) and m.client_id = p_client_id
        and (household or exists(select 1 from public.billing_invoice_items it where it.invoice_id = m.invoice_id and it.pet_id = p_pet_id
          and not exists(select 1 from public.billing_invoice_item_removals gone where gone.id=it.id)))
        and (p_before_at is null or (m.at, m.kind || ':' || m.id) < (p_before_at, p_before_key))
      order by m.at desc, m.kind desc, m.id desc limit p_limit + 1) s12
    union all select * from (
      -- Messages are household-level; the patient view shows the household thread too.
      -- Never recordings, transcriptions or audio links.
      select case when m.type in ('CALL_INBOUND', 'CALL_OUTBOUND') then 'call' when m.type = 'VOICEMAIL' then 'voicemail' else 'message' end kind,
        m.id, m.created_at, null::uuid, m.type::text, left(m.content, 200), m.sender_type::text, null::bigint,
        jsonb_build_object('conversation_id', m.conversation_id, 'internal', m.is_internal, 'provider', m.provider)
      from public.messages m join public.conversations c on c.id = m.conversation_id
      where c.client_id = p_client_id
        and (case when m.type in ('CALL_INBOUND', 'CALL_OUTBOUND') then 'call' when m.type = 'VOICEMAIL' then 'voicemail' else 'message' end) = any(kinds)
        and (p_before_at is null or (m.created_at, (case when m.type in ('CALL_INBOUND', 'CALL_OUTBOUND') then 'call' when m.type = 'VOICEMAIL' then 'voicemail' else 'message' end) || ':' || m.id) < (p_before_at, p_before_key))
      order by m.created_at desc, 1 desc, m.id desc limit p_limit + 1) s13
    union all select * from (
      select r.* from (
        select 'reminder'::text kind, j.id, j.created_at at, j.pet_id, j.source_kind title, j.channel detail,
          case when l.state = 'blocked' then 'blocked' when o.state is not null then o.state when j.status = 'invalidated' then 'invalidated' else 'scheduled' end status,
          null::bigint amount_cents, jsonb_build_object('reminder', 'care', 'due_on', j.due_on, 'scheduled_on', j.scheduled_on, 'reason', coalesce(l.reason, j.invalidation_reason)) ref
        from public.care_reminder_jobs j
        left join public.reminder_outbox_links l on l.job_kind = 'care' and l.job_id = j.id
        left join public.communication_outbox o on o.id = l.outbox_id
        where j.pet_id = any(pets)
        union all
        select 'reminder', ar.id, coalesce(ar.sent_at, ar.remind_at), a.pet_id, 'appointment', ar.channel,
          case when l.state = 'blocked' then 'blocked' when o.state is not null then o.state else lower(ar.status::text) end, null,
          jsonb_build_object('reminder', 'appointment', 'appointment_id', a.id, 'date', (a.scheduled_at at time zone 'America/Denver')::date, 'reason', coalesce(l.reason, ar.error_message))
        from public.appointment_reminders ar join public.appointments a on a.id = ar.appointment_id
        left join public.reminder_outbox_links l on l.job_kind = 'appointment' and l.job_id = ar.id
        left join public.communication_outbox o on o.id = l.outbox_id
        where a.client_id = p_client_id and (household or a.pet_id = p_pet_id) and (ar.status <> 'PENDING' or ar.remind_at <= now())
      ) r where 'reminder' = any(kinds) and (p_before_at is null or (r.at, 'reminder:' || r.id) < (p_before_at, p_before_key))
      order by r.at desc, r.id desc limit p_limit + 1) s14
    union all select * from (
      select 'record_release', r.id, r.created_at, r.pet_id, r.channel, r.recipient,
        case when exists(select 1 from public.record_release_events e where e.release_id = r.id and e.kind = 'withdrawn') then 'withdrawn' else 'prepared' end,
        null::bigint, jsonb_build_object('email', (select q.state from public.release_email_requests q where q.release_id = r.id order by q.created_at desc, q.id desc limit 1))
      from public.record_releases r
      where 'record_release' = any(kinds) and r.pet_id = any(pets) and (p_before_at is null or (r.created_at, 'record_release:' || r.id) < (p_before_at, p_before_key))
      order by r.created_at desc, r.id desc limit p_limit + 1) s15
  ), page as (
    select e.*, e.kind || ':' || e.id sort_key from entries e
    order by e.at desc, e.kind || ':' || e.id desc limit p_limit + 1
  )
  select coalesce(jsonb_agg(jsonb_build_object('kind', pg.kind, 'id', pg.id, 'at', pg.at, 'sort_key', pg.sort_key, 'pet_id', pg.pet_id, 'pet_name', p.name,
      'title', pg.title, 'detail', pg.detail, 'status', pg.status, 'amount_cents', pg.amount_cents::text, 'ref', pg.ref) order by pg.at desc, pg.sort_key desc), '[]')
  into rows
  from page pg left join public.pets p on p.id = pg.pet_id;

  more := jsonb_array_length(rows) > p_limit;
  if more then rows := rows - p_limit; end if;
  last_entry := rows -> (jsonb_array_length(rows) - 1);
  return jsonb_build_object('version', 1, 'scope', case when household then 'household' else 'patient' end, 'client_id', p_client_id, 'pet_id', p_pet_id,
    'kinds', to_jsonb(kinds), 'entries', rows, 'has_more', more,
    'next_cursor', case when more then jsonb_build_object('before_at', last_entry->'at', 'before_key', last_entry->'sort_key') end);
end $function$;

do $$declare f record;begin
 for f in select oid::regprocedure signature,proname from pg_proc where pronamespace='public'::regnamespace and proname in (
 'payment_method_label','in_person_methods_internal','contains_card_number','invoice_in_person_active_internal','in_person_refundable_internal','invoice_in_person_history_internal','in_person_lock_invoice_internal',
 'record_in_person_entry_internal','record_invoice_payment','record_invoice_in_person_refund','undo_invoice_in_person_entry','remove_invoice_line','discard_invoice_draft','cancel_checkout_context') loop
 execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
 if f.proname in ('record_invoice_payment','record_invoice_in_person_refund','undo_invoice_in_person_entry','remove_invoice_line','discard_invoice_draft') then
 execute format('grant execute on function %s to authenticated',f.signature);end if;
 if f.proname='cancel_checkout_context' then execute format('grant execute on function %s to service_role',f.signature);end if;
 end loop;
end $$;
