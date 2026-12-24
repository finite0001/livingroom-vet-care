-- Scheduling safety fixes. Additive: no existing row is rewritten.
--   1. Client confirmation: staff record that a client said they are coming, separately from
--      check-in (appointments.status = 'CONFIRMED' means the visit has started).
--   2. Opt-out texts: the opt-out words survive punctuation and spacing; REVOKE and OPT OUT are
--      added; anything a person must look at is raised in the household's conversation.
--   3. Automated reminders of every kind wait for the 8am to 9pm America/Denver window.

-- ---------------------------------------------------------------------------
-- 1. Client confirmation. Append-only; the highest version is the current answer.

create table public.appointment_client_confirmations(
 appointment_id uuid not null references public.appointments(id),
 version integer not null check(version>0),
 confirmed boolean not null,
 method text check(method in ('phone','text','email','in_person')),
 cleared_reason text check(cleared_reason in ('undone','visit_changed')),
 scheduled_at timestamptz not null,
 recorded_by uuid references public.profiles(id),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(appointment_id,version),
 check(confirmed=(method is not null) and confirmed=(cleared_reason is null)),
 check(recorded_by is not null or cleared_reason='visit_changed')
);
comment on table public.appointment_client_confirmations is
 'What the client told us about coming, and who recorded it. Never means the visit has started; that is appointments.status CONFIRMED (checked in).';
alter table public.appointment_client_confirmations enable row level security;
revoke all on public.appointment_client_confirmations from public,anon,authenticated,service_role;
grant select on public.appointment_client_confirmations to authenticated;
create policy "Active staff read client confirmations" on public.appointment_client_confirmations
 for select to authenticated using(public.is_active_staff(auth.uid()));

create function public.guard_client_confirmation_history() returns trigger language plpgsql set search_path=public as $$
begin raise exception 'Client confirmation history is append-only' using errcode='23514';end $$;
revoke all on function public.guard_client_confirmation_history() from public,anon,authenticated,service_role;
create trigger guard_client_confirmation_history before update or delete on public.appointment_client_confirmations
 for each row execute function public.guard_client_confirmation_history();

create function public.record_client_confirmation(p_actor_id uuid,p_appointment_id uuid,p_expected_version integer,
 p_confirmation_version integer,p_confirmed boolean,p_method text default null)
returns public.appointment_client_confirmations language plpgsql security definer set search_path=public as $$
declare a public.appointments;c public.appointment_client_confirmations;r public.appointment_client_confirmations;
begin
 if public.clinical_require_staff() is distinct from p_actor_id then raise exception 'Matched actor required' using errcode='42501';end if;
 perform pg_advisory_xact_lock(73260123);perform public.clinical_require_staff();
 select * into a from public.appointments where id=p_appointment_id for update;
 if not found or a.version is distinct from p_expected_version then
  raise exception 'Appointment changed; reload before saving' using errcode='PT409';end if;
 select * into c from public.appointment_client_confirmations where appointment_id=a.id order by version desc limit 1;
 if coalesce(c.version,0) is distinct from p_confirmation_version then
  raise exception 'Client confirmation changed; reload before saving' using errcode='PT409';end if;
 if a.status<>'SCHEDULED' then raise exception 'Only a booked visit can change its client confirmation' using errcode='23514';end if;
 if p_confirmed is null or p_confirmed=coalesce(c.confirmed,false) then
  raise exception 'Client confirmation already has this answer' using errcode='23514';end if;
 if p_confirmed and (p_method is null or p_method not in ('phone','text','email','in_person')) then
  raise exception 'Choose how the client confirmed' using errcode='23514';end if;
 insert into public.appointment_client_confirmations(appointment_id,version,confirmed,method,cleared_reason,scheduled_at,recorded_by)
 values(a.id,coalesce(c.version,0)+1,p_confirmed,case when p_confirmed then p_method end,case when not p_confirmed then 'undone' end,a.scheduled_at,p_actor_id)
 returning * into r;
 return r;
end $$;
revoke all on function public.record_client_confirmation(uuid,uuid,integer,integer,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.record_client_confirmation(uuid,uuid,integer,integer,boolean,text) to authenticated;

-- A client agreed to one time for one pet, so every write path that moves either clears it.
create function public.clear_client_confirmation() returns trigger language plpgsql security definer set search_path=public as $$
declare c public.appointment_client_confirmations;
begin
 select * into c from public.appointment_client_confirmations where appointment_id=new.id order by version desc limit 1;
 if c.confirmed then
  insert into public.appointment_client_confirmations(appointment_id,version,confirmed,cleared_reason,scheduled_at,recorded_by)
  values(new.id,c.version+1,false,'visit_changed',new.scheduled_at,(select id from public.profiles where id=auth.uid()));
 end if;
 return new;
end $$;
revoke all on function public.clear_client_confirmation() from public,anon,authenticated,service_role;
create trigger clear_client_confirmation after update on public.appointments for each row
 when(new.scheduled_at is distinct from old.scheduled_at or new.client_id is distinct from old.client_id or new.pet_id is distinct from old.pet_id)
 execute function public.clear_client_confirmation();

-- ---------------------------------------------------------------------------
-- 2. Opt-out texts.

create function public.sms_plain_words(p_body text) returns text language sql immutable set search_path=public as $$
 select btrim(regexp_replace(regexp_replace(upper(coalesce(p_body,'')),'[''’‘]','','g'),'[^[:alnum:]]+',' ','g'))
$$;
revoke all on function public.sms_plain_words(text) from public,anon,authenticated,service_role;

-- START, YES and HELP still need the bare word; "Yes." answers a question more often than it resumes texts.
create or replace function public.sms_keyword(p_body text) returns text
language sql immutable set search_path = public as $$
  select case
    when public.sms_plain_words(p_body) in ('STOP','STOPALL','STOP ALL','UNSUBSCRIBE','CANCEL','END','QUIT','REVOKE','OPTOUT','OPT OUT') then 'STOP'
    else case upper(regexp_replace(coalesce(p_body, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'))
      when 'START' then 'START' when 'UNSTOP' then 'START' when 'YES' then 'START'
      when 'HELP' then 'HELP' when 'INFO' then 'HELP'
    end
  end
$$;

-- A hint for staff only. Nothing is ever suppressed on the strength of this.
create function public.sms_sounds_like_opt_out(p_body text) returns boolean language sql immutable set search_path=public as $$
 select public.sms_keyword(p_body) is null and (
  words ~ '\m(STOP|QUIT|CEASE|CANCEL|END|NO MORE)( (ALL|ANY|THE|THESE|THOSE|THIS|YOUR|MY|ME|MORE|SENDING|GETTING|RECEIVING|WITH|SO|MANY)){0,5} (TEXT|TEXTS|TEXTING|MESSAGE|MESSAGES|MESSAGING|MSG|MSGS|SMS|CONTACTING)\M'
  or words ~ '\m(DONT|DO NOT|NEVER) (EVER )?(TEXT|MESSAGE|CONTACT|SMS) (ME|US|THIS)\M'
  or words ~ '\m(UNSUBSCRIBE|OPT (ME |US )?OUT|OPTOUT)\M'
  or words ~ '\m(REMOVE|TAKE) (ME|US|MY NUMBER|THIS NUMBER) (OFF|FROM)\M'
  or words ~ '^(PLEASE |OK |JUST )*STOP( IT| THIS| NOW| PLEASE| THANKS| THANK YOU)*$')
 from (select public.sms_plain_words(p_body) words) plain
$$;
revoke all on function public.sms_sounds_like_opt_out(text) from public,anon,authenticated,service_role;

-- The retained Twilio path kept its own word list; use the shared one.
do $$
declare d text:=pg_get_functiondef('public.record_inbound_sms(text,text,text,text,text,timestamptz)'::regprocedure);
 from_at integer:=position('  keyword := upper(regexp_replace(normalized_body' in d);
 to_at integer:=position('  if normalized_opt_out_type = ''STOP'' then' in d);
begin
 if from_at=0 or to_at<=from_at then raise exception 'Canonical inbound SMS keyword block changed';end if;
 execute left(d,from_at-1)||'  normalized_opt_out_type := coalesce(normalized_opt_out_type, public.sms_keyword(normalized_body));'||E'\n\n'||substr(d,to_at);
end $$;

create function public.raise_text_for_staff() returns trigger language plpgsql security definer set search_path=public as $$
declare visit timestamptz;visits integer;note text;
begin
 if public.sms_plain_words(new.content)='CANCEL' then
  select min(a.scheduled_at),count(*) into visit,visits from public.appointments a join public.conversations c on c.client_id=a.client_id
  where c.id=new.conversation_id and a.status in ('SCHEDULED','CONFIRMED') and a.scheduled_at>new.created_at;
  if visits>0 then
   note:='This client texted CANCEL, which stops our texts to them. They have '
    ||case when visits=1 then 'a visit on ' else visits||' visits, the next on ' end
    ||to_char(visit at time zone 'America/Denver','Dy, Mon FMDD "at" FMHH12:MI AM')
    ||'. Call to ask if they also want to cancel '||case when visits=1 then 'it.' else 'any of them.' end;
  end if;
 elsif public.sms_sounds_like_opt_out(new.content) then
  note:='This client may be asking us to stop texting. Read their message. If so, turn off texts under SMS consent on their page.';
 end if;
 if note is not null then
  insert into public.messages(conversation_id,type,sender_type,content,is_internal,created_at)
  values(new.conversation_id,'NOTE','SYSTEM',note,true,new.created_at+interval '1 millisecond');
  update public.conversations set priority='URGENT',is_read=false where id=new.conversation_id;
 end if;
 return new;
end $$;
revoke all on function public.raise_text_for_staff() from public,anon,authenticated,service_role;
create trigger raise_text_for_staff after insert on public.messages for each row
 when(new.type='SMS' and new.sender_type='CLIENT' and not new.is_internal and new.provider in ('cloudtalk','twilio'))
 execute function public.raise_text_for_staff();

-- With no single household there is no conversation to raise; say it in the review queue instead.
create function public.flag_unmatched_text() returns trigger language plpgsql security definer set search_path=public as $$
declare flag text;
begin
 if public.sms_plain_words(new.body)='CANCEL' then
  if exists(select 1 from public.appointments a join public.clients c on c.id=a.client_id
   where public.communication_recipient('SMS',c.primary_phone)=public.communication_recipient('SMS',new.sender)
   and a.status in ('SCHEDULED','CONFIRMED') and a.scheduled_at>new.occurred_at) then flag:='Texted CANCEL and has an upcoming visit';end if;
 elsif public.sms_sounds_like_opt_out(new.body) then flag:='May be asking us to stop texting';end if;
 if flag is not null then new.review_reason:=concat_ws('. ',nullif(new.review_reason,''),flag);end if;
 return new;
end $$;
revoke all on function public.flag_unmatched_text() from public,anon,authenticated,service_role;
create trigger flag_unmatched_text before insert on public.communication_inbound for each row
 when(new.channel='SMS' and new.direction='inbound' and new.message_id is null)
 execute function public.flag_unmatched_text();

-- ---------------------------------------------------------------------------
-- 3. One send window for every automated reminder. Care plans keep their own reviewed window.

create table public.automated_send_window(
 id boolean primary key default true check(id),
 start_minute integer not null check(start_minute between 0 and 1439),
 end_minute integer not null check(end_minute between 1 and 1440),
 check(end_minute>start_minute)
);
comment on table public.automated_send_window is 'Minutes after midnight, America/Denver. Holds automated reminders only, never a message a person sends.';
insert into public.automated_send_window(start_minute,end_minute) values(480,1260);
alter table public.automated_send_window enable row level security;
revoke all on public.automated_send_window from public,anon,authenticated,service_role;
grant select on public.automated_send_window to authenticated;
create policy "Active staff read the automated send window" on public.automated_send_window
 for select to authenticated using(public.is_active_staff(auth.uid()));

create or replace function public.care_defer_attempt(p_id uuid,p_lease_token uuid) returns public.communication_outbox
language plpgsql security definer set search_path=public as $$
declare r public.communication_outbox;w record;next_open timestamptz;instant timestamptz:=clock_timestamp();
begin
 perform public.care_eligibility_lock();perform public.communication_require_service();
 select * into r from public.communication_outbox where id=p_id for update;
 if r.id is null or r.state<>'claimed' or r.lease_token is distinct from p_lease_token or r.attempt_started_at is not null
 or r.lease_expires_at<=clock_timestamp() then raise exception 'Outbox lease is unavailable' using errcode='PT409';end if;
 select coalesce(own.start_minute,shared.start_minute) start_minute,coalesce(own.end_minute,shared.end_minute) end_minute into w
 from public.automated_send_window shared
 left join public.reminder_outbox_links link on link.outbox_id=r.id
 left join public.reminder_automation_policies policy on policy.id=link.policy_id and policy.source_kind='care_plan'
 left join public.care_plan_delivery_windows own on own.policy_id=policy.id
 where link.outbox_id is not null or exists(select 1 from public.invoice_reminder_jobs where outbox_id=r.id);
 if not found then return null;end if;
 instant:=clock_timestamp();next_open:=public.care_window_next_open(w.start_minute,w.end_minute,instant);
 if next_open<=instant then return null;end if;
 insert into public.care_delivery_deferrals(outbox_id,eligible_at) values(p_id,next_open)
 on conflict(outbox_id) do update set eligible_at=excluded.eligible_at,recorded_at=clock_timestamp();
 update public.communication_outbox set state='pending',lease_token=null,lease_expires_at=null,updated_at=clock_timestamp()
 where id=p_id returning * into r;
 return r;
end $$;
