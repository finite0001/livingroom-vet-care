-- The sign-off that record_release_policy has always required, given from Clinic
-- settings instead of by hand in the database. What a sign-off opens does not
-- change: every existing check still reads record_release_policy. Nothing is signed
-- off here, and third-party disclosure keeps its own separate review.
create table public.record_release_signoffs(
 id uuid primary key,
 version integer not null unique check(version>0),
 action text not null check(action in('signed','withdrawn')),
 -- The newest package form covered. A newer form needs a new sign-off.
 form_version integer not null check(form_version>0),
 note text not null check(note=btrim(note) and length(note) between 1 and 2000),
 actor_id uuid not null references auth.users(id),
 actor_name text not null check(length(actor_name) between 1 and 200),
 created_at timestamptz not null default clock_timestamp()
);
alter table public.record_release_signoffs enable row level security;
revoke all on public.record_release_signoffs from public,anon,authenticated,service_role;
create trigger record_release_signoffs_immutable before update or delete on public.record_release_signoffs
 for each row execute function public.guard_inquiry_history();
create trigger record_release_signoffs_no_truncate before truncate on public.record_release_signoffs
 for each statement execute function public.guard_inquiry_history();
create trigger record_release_signoffs_audit after insert on public.record_release_signoffs
 for each row execute function public.appointment_catalog_audit();

-- The newest package form the server can build. A migration that adds a form
-- raises this with the limit on record_release_policy; the tests compare them.
create function public.record_release_form_version() returns integer
language sql immutable set search_path=public as $$ select 14 $$;

create function public.read_record_release_signoff(p_actor_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare p record_release_policy;form integer:=public.record_release_form_version();begin
 perform public.clinic_settings_actor(p_actor_id);
 select * into p from record_release_policy where id;
 return jsonb_build_object(
  'form_version',form,
  'state',case when p.id is null then 'never' when not p.enabled then 'withdrawn' when p.accepted_at>now() then 'later'
   when p.accepted_schema_version<form then 'older_form' else 'signed' end,
  'signed_by',p.accepted_by,'signed_at',p.accepted_at,'signed_form_version',p.accepted_schema_version,'note',p.acceptance_reference,
  'version',(select coalesce(max(version),0) from record_release_signoffs),
  'can_sign',public.has_role(p_actor_id,'DVM'),
  'can_withdraw',public.has_role(p_actor_id,'DVM') or public.has_role(p_actor_id,'ADMIN'),
  'signers',(select coalesce(jsonb_agg(name order by name),'[]') from (
    select coalesce(nullif(trim(full_name),''),'Staff') as name from profiles where is_active and public.has_role(id,'DVM')) s),
  'history',(select coalesce(jsonb_agg(to_jsonb(h) order by h.version desc),'[]')
    from (select * from record_release_signoffs order by version desc limit 20) h));
end $$;

create function public.save_record_release_signoff(p_actor_id uuid,p_id uuid,p_expected_version integer,p_action text,p_form_version integer,p_note text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare actor uuid;saved record_release_signoffs;p record_release_policy;latest integer;form integer:=public.record_release_form_version();signer text;begin
 perform public.clinic_settings_actor(p_actor_id);
 perform pg_advisory_xact_lock(202612241680);
 -- Access is checked again in case it changed while waiting for the lock.
 actor:=public.clinic_settings_actor(p_actor_id);
 if p_action is null or p_action not in('signed','withdrawn') then
  raise exception 'Choose sign off or withdraw' using errcode='23514';end if;
 -- Clinical acceptance is the veterinarian's own. An administrator may only stop releases.
 if not public.has_role(actor,'DVM') and (p_action='signed' or not public.has_role(actor,'ADMIN')) then
  raise exception 'Only a veterinarian can sign this off' using errcode='42501';end if;
 select * into saved from record_release_signoffs where id=p_id;
 if found then
  -- A repeated save after a lost reply returns what it already recorded.
  if saved.actor_id=actor and saved.action=p_action and saved.form_version=p_form_version
   and saved.note=btrim(p_note) and saved.version=p_expected_version+1 then return to_jsonb(saved);end if;
  raise exception 'This save was already used for a different sign-off' using errcode='23514';
 end if;
 select coalesce(max(version),0) into latest from record_release_signoffs;
 if p_expected_version is distinct from latest or p_form_version is distinct from form then
  raise exception 'The sign-off changed. Review the newer version.' using errcode='PT409';end if;
 if p_id is null or p_note is null or length(btrim(p_note)) not between 1 and 2000 then
  raise exception 'Write a note of 1 to 2,000 characters' using errcode='23514';end if;
 select * into p from record_release_policy where id for update;
 if p_action='signed' and p.enabled and p.accepted_at<=now() and p.accepted_schema_version>=form then
  raise exception 'This form is already signed off' using errcode='23514';end if;
 if p_action='withdrawn' and p.enabled is distinct from true then
  raise exception 'There is no sign-off to withdraw' using errcode='23514';end if;
 select left(nullif(btrim(full_name),''),200) into signer from profiles where id=actor;
 if signer is null then raise exception 'Add your name to your staff account first' using errcode='23514';end if;
 if p_action='signed' then
  insert into record_release_policy(id,enabled,accepted_by,accepted_at,acceptance_reference,accepted_schema_version)
   values(true,true,signer,now(),btrim(p_note),form)
   on conflict(id) do update set enabled=true,accepted_by=excluded.accepted_by,accepted_at=excluded.accepted_at,
    acceptance_reference=excluded.acceptance_reference,accepted_schema_version=excluded.accepted_schema_version;
 else
  -- Who accepted it, and when, stays on the record.
  update record_release_policy set enabled=false where id;
 end if;
 insert into record_release_signoffs(id,version,action,form_version,note,actor_id,actor_name)
  values(p_id,latest+1,p_action,form,btrim(p_note),actor,signer) returning * into saved;
 return to_jsonb(saved);
end $$;

revoke all on function public.record_release_form_version(),public.read_record_release_signoff(uuid),
 public.save_record_release_signoff(uuid,uuid,integer,text,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.read_record_release_signoff(uuid),
 public.save_record_release_signoff(uuid,uuid,integer,text,integer,text) to authenticated;
