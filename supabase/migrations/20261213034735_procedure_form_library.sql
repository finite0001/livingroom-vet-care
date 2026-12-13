-- Shared wording is authored once. Only an explicit review can materialize the
-- three applicable sections into the existing, immutable client-facing form.
-- Private delivery, client decisions, billing and closeouts keep their original
-- procedure/revision identity. No policy text or delivery is activated here.
create table public.procedure_form_sections (
  id uuid primary key,
  kind text not null check (kind in ('consent','waiver','liability')),
  unique(id,kind)
);
create table public.procedure_form_section_versions (
  section_id uuid not null references public.procedure_form_sections(id),
  version integer not null check (version > 0),
  title text not null check (length(title) between 1 and 120 and title ~ '[^[:space:]]'),
  body text not null check (length(btrim(body)) between 1 and 12000 and body ~ '[^[:space:]]'),
  edited_by uuid not null references auth.users(id),
  edited_at timestamptz not null default clock_timestamp(),
  primary key(section_id,version)
);
create table public.procedure_form_section_approvals (
  section_id uuid not null,
  version integer not null,
  reviewed_by uuid not null references auth.users(id),
  reviewed_at timestamptz not null default clock_timestamp(),
  review_note text not null check (length(btrim(review_note)) between 1 and 500 and review_note ~ '[^[:space:]]'),
  primary key(section_id,version),
  foreign key(section_id,version) references public.procedure_form_section_versions(section_id,version)
);
create table public.procedure_form_bindings (
  procedure_id uuid not null,
  revision integer not null,
  kind text not null,
  section_id uuid not null,
  version integer not null,
  primary key(procedure_id,revision,kind),
  foreign key(procedure_id,revision) references public.procedure_authorization_terms(procedure_id,revision),
  foreign key(section_id,kind) references public.procedure_form_sections(id,kind),
  foreign key(section_id,version) references public.procedure_form_section_approvals(section_id,version)
);
create index procedure_form_section_usage on public.procedure_form_bindings(section_id,procedure_id,revision);

do $$
declare t text;
begin
  foreach t in array array['procedure_form_sections','procedure_form_section_versions',
                           'procedure_form_section_approvals','procedure_form_bindings'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role',t);
    execute format('create trigger immutable_record before update or delete on public.%I
      for each row execute function public.guard_procedure_authorization_record()',t);
    execute format('create trigger reject_document_capability before insert on public.%I
      for each row execute function public.reject_persisted_document_capability()',t);
  end loop;
end $$;

-- Keep the existing trusted writer private. Before linking any previously
-- approved form, preserve the exact text, timestamp and reviewer of its latest
-- revision. Separate sources stay separate even if their wording is identical.
-- Older forms remain in the original immutable history, never republished.
revoke all on function public.publish_procedure_authorization_terms(uuid,uuid,integer,integer,text,text,text,text,boolean)
  from public,anon,authenticated,service_role;
do $$
declare
  t record;
  field text;
  sid uuid;
  wording text;
begin
  lock table public.procedure_authorization_terms in share row exclusive mode;
  for t in select distinct on (a.procedure_id) a.*,p.name
      from public.procedure_authorization_terms a join public.procedures p on p.id=a.procedure_id
      order by a.procedure_id,a.revision desc loop
    foreach field in array array['consent','waiver','liability'] loop
      wording:=to_jsonb(t)->>field;
      if wording is null then continue; end if;
      sid:=gen_random_uuid();
      insert into public.procedure_form_sections(id,kind) values(sid,field);
      insert into public.procedure_form_section_versions(section_id,version,title,body,edited_by,edited_at)
        values(sid,1,left(t.name,105)||' – '||field,wording,t.reviewed_by,t.reviewed_at);
      insert into public.procedure_form_section_approvals(section_id,version,reviewed_by,reviewed_at,review_note)
        values(sid,1,t.reviewed_by,t.reviewed_at,t.review_note);
      insert into public.procedure_form_bindings(procedure_id,revision,kind,section_id,version)
        values(t.procedure_id,t.revision,field,sid,1);
    end loop;
  end loop;
end $$;

create function public.procedure_form_approval(a public.procedure_form_section_approvals)
returns jsonb language sql stable set search_path=public,pg_temp as $$
  select jsonb_build_object('version',a.version,'title',v.title,'body',v.body,
    'reviewed_by',a.reviewed_by,'reviewer',p.full_name,'reviewed_at',a.reviewed_at,'review_note',a.review_note)
  from public.procedure_form_section_versions v left join public.profiles p on p.id=a.reviewed_by
  where v.section_id=a.section_id and v.version=a.version
$$;

-- Every reference includes the exact version the reviewer saw, including when
-- a procedure was disabled and its linked section has since moved forward.
create function public.procedure_form_references(p_procedure_id uuid,p_revision integer)
returns jsonb language sql stable set search_path=public,pg_temp as $$
  select '{"consent":null,"waiver":null,"liability":null}'::jsonb ||
    coalesce(jsonb_object_agg(kind,jsonb_build_object('id',section_id,'version',version)),'{}'::jsonb)
  from public.procedure_form_bindings where procedure_id=p_procedure_id and revision=p_revision
$$;

create function public.read_procedure_form_history(p_actor_id uuid,p_section_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform public.clinical_dictation_actor(p_actor_id);
  return (select coalesce(jsonb_agg(public.procedure_form_approval(a) order by version desc),'[]'::jsonb)
    from public.procedure_form_section_approvals a where a.section_id=p_section_id);
end $$;

create function public.read_procedure_form_library(p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  manage boolean:=public.has_role(actor,'ADMIN') or public.has_role(actor,'DVM');
begin
  return (select jsonb_build_object(
    'actor_id',actor,'can_manage',manage,
    'sections',coalesce((
      select jsonb_agg(jsonb_build_object('id',s.id,'kind',s.kind,
        'approved',a.approved,
        'draft',case when manage and v.version>coalesce(a.version,0) then jsonb_build_object(
          'version',v.version,'title',v.title,'body',v.body,'edited_by',v.edited_by,
          'editor',editor.full_name,'edited_at',v.edited_at) end) order by s.kind,s.id)
      from public.procedure_form_sections s
      join lateral (select * from public.procedure_form_section_versions where section_id=s.id
        order by version desc limit 1) v on true
      left join lateral (select version,public.procedure_form_approval(r) as approved
        from public.procedure_form_section_approvals r where section_id=s.id
        order by version desc limit 1) a on true
      left join public.profiles editor on editor.id=v.edited_by
      where manage or a.version is not null
    ),'[]'::jsonb),
    'procedures',coalesce((
      select jsonb_agg((jsonb_build_object('id',p.id,'name',p.name,'category',p.category,
        'subcategory',p.subcategory,'species',p.species,'version',p.version,'provided',p.provided,
        'revision',coalesce(t.revision,0),'procedure_version',t.procedure_version,
        'open_requests',(select count(*) from public.procedure_authorization_requests r
          join public.appointments ap on ap.id=r.appointment_id
          where r.procedure_id=p.id and r.revision=t.revision and ap.status in ('SCHEDULED','CONFIRMED')
            and r.expires_at>clock_timestamp() and public.procedure_authorization_status(r) in ('pending','approved')))
        || public.procedure_form_references(p.id,t.revision)) order by p.sort_order,p.name,p.id)
      from public.procedures p
      left join lateral (select revision,procedure_version from public.procedure_authorization_terms
        where procedure_id=p.id order by revision desc limit 1) t on true
    ),'[]'::jsonb)));
end $$;

-- Central staff queue. Filter the appointment range before opening the latest
-- plan, then inspect only the newest request per required procedure. Use the
-- same scope checks as the actual handoff, without returning a link or chart.
create function public.read_procedure_form_visits(p_actor_id uuid,p_from date,p_through date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.clinical_dictation_actor(p_actor_id);
  visits jsonb;
begin
  if p_from is null or p_through is null or not isfinite(p_from) or not isfinite(p_through)
     or p_through<p_from or p_through-p_from>=31 then
    raise exception 'Select up to 31 calendar days' using errcode='23514';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'appointment_id',a.id,'pet_id',a.pet_id,'client_id',a.client_id,'scheduled_at',a.scheduled_at,
      'patient_name',p.name,'owner_name',c.full_name,'procedures',forms.items)
      order by a.scheduled_at,a.id),'[]'::jsonb) into visits
    from public.appointments a
    join public.clients c on c.id=a.client_id
    join public.pets p on p.id=a.pet_id and p.client_id=c.id
    cross join lateral (
      select b.snapshot->'planned_procedures' as items from public.appointment_catalog_bindings b
        where b.appointment_id=a.id and b.appointment_version<=a.version order by b.appointment_version desc limit 1
    ) plan
    cross join lateral (
      select jsonb_agg(jsonb_build_object(
          'id',t.procedure_id,'name',item->>'name','revision',t.revision,
          'status',case
            when latest.state in ('pending','approved','declined') then latest.state
            when public.procedure_authorization_scope(a.id,t.procedure_id) is null then 'blocked'
            else coalesce(latest.state,'needed') end) order by item->>'name',t.procedure_id) as items
        from jsonb_array_elements(plan.items) item
        cross join lateral (
          select x.procedure_id,x.revision from public.procedure_authorization_terms x
            where x.procedure_id=(item->>'id')::uuid order by x.revision desc limit 1
        ) t
        left join lateral (
          select public.procedure_authorization_status(r) as state from public.procedure_authorization_requests r
            where r.appointment_id=a.id and r.pet_id=a.pet_id and r.client_id=a.client_id
              and r.procedure_id=t.procedure_id order by r.issued_at desc limit 1
        ) latest on true
    ) forms
    where a.status in ('SCHEDULED','CONFIRMED') and forms.items is not null
      and a.scheduled_at >= (p_from::timestamp at time zone 'America/Denver')
      and a.scheduled_at < ((p_through+1)::timestamp at time zone 'America/Denver');
  return jsonb_build_object('actor_id',actor,'visits',visits);
end $$;

-- Serialize infrequent library edits. This lock closes the gap between
-- enumerating every linked procedure and publishing to exactly that set.
-- The procedure locks below also serialize against independent catalog edits.
create function public.procedure_form_editor(p_actor_id uuid)
returns uuid language plpgsql set search_path=public,pg_temp as $$
declare actor uuid:=public.clinical_dictation_actor(p_actor_id);
begin
  if (public.has_role(actor,'ADMIN') or public.has_role(actor,'DVM')) is not true then
    raise exception 'Veterinarian or administrator required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('procedure-form-library',0));
  return actor;
end $$;

create function public.save_procedure_form_section(
  p_actor_id uuid,p_section_id uuid,p_kind text,p_title text,p_body text,
  p_expected_version integer,p_expected_published_version integer
) returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.procedure_form_editor(p_actor_id);
  latest integer;
  approved integer;
  heading text:=btrim(p_title,E' \t\n\r\f');
  wording text:=btrim(p_body,E' \t\n\r\f');
begin
  if p_section_id is null or p_kind is null or p_kind not in ('consent','waiver','liability') or
     coalesce(length(heading),0) not between 1 and 120 or heading ~ '[[:cntrl:]]' or
     coalesce(length(wording),0) not between 1 and 12000 then
    raise exception 'Check the section, title and wording' using errcode='23514';
  end if;
  select coalesce(max(version),0) into latest from public.procedure_form_section_versions where section_id=p_section_id;
  select coalesce(max(version),0) into approved from public.procedure_form_section_approvals where section_id=p_section_id;
  if latest is distinct from p_expected_version or approved is distinct from p_expected_published_version then
    raise exception 'Review the latest draft and approved wording' using errcode='PT409';
  end if;
  if latest=0 then
    insert into public.procedure_form_sections(id,kind) values(p_section_id,p_kind);
  elsif not exists(select from public.procedure_form_sections where id=p_section_id and kind=p_kind) then
    raise exception 'Section kind cannot change' using errcode='23514';
  end if;
  insert into public.procedure_form_section_versions(section_id,version,title,body,edited_by)
    values(p_section_id,latest+1,heading,wording,actor);
  return latest+1;
end $$;

-- Canonical, complete target rows only. Refuse coercion of quoted numbers,
-- duplicate procedures and partial version tokens before touching any form.
create function public.procedure_form_target_ids(p_targets jsonb)
returns uuid[] language plpgsql immutable set search_path=public,pg_temp as $$
declare
  ids uuid[];
  valid boolean;
begin
  if jsonb_typeof(p_targets) is distinct from 'array' then
    raise exception 'Review the list of affected procedures' using errcode='23514';
  end if;
  select coalesce(array_agg(t.procedure_id order by t.procedure_id),'{}'::uuid[]),
    count(distinct t.procedure_id)=count(*) and coalesce(bool_and(
      t.procedure_version is not null and t.procedure_version>0 and
      t.expected_revision is not null and t.expected_revision>=0 and e.value=to_jsonb(t)
    ),true)
  into ids,valid from jsonb_array_elements(p_targets) e
    cross join lateral jsonb_to_record(e.value) as t(procedure_id uuid,procedure_version integer,expected_revision integer);
  if valid is not true then
    raise exception 'Check each procedure and revision once' using errcode='23514';
  end if;
  return ids;
exception when data_exception then
  raise exception 'Invalid procedure or revision' using errcode='23514';
end $$;

-- Resolve the complete reviewed reference, including its kind and current
-- publication. Never silently advance an old reference during reassignment.
create function public.procedure_form_body(p_kind text,p_ref jsonb)
returns text language plpgsql stable set search_path=public,pg_temp as $$
declare
  ref jsonb;
  wording text;
begin
  if p_ref is null or p_ref='null'::jsonb then
    if p_kind='consent' then raise exception 'Procedure consent is required' using errcode='23514'; end if;
    return null;
  end if;
  select jsonb_build_object('id',s.id,'version',a.version),v.body into ref,wording
    from public.procedure_form_sections s
    join public.procedure_form_section_approvals a on a.section_id=s.id
    join public.procedure_form_section_versions v using(section_id,version)
    where s.kind=p_kind and s.id::text=p_ref->>'id'
    order by a.version desc limit 1;
  if not found or ref is distinct from p_ref then
    raise exception 'Review and assign the latest approved section' using errcode='PT409';
  end if;
  return wording;
end $$;

create function public.apply_procedure_form_sections(
  p_actor_id uuid,p_targets jsonb,p_changes jsonb,p_review_note text,p_confirmed boolean
) returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.procedure_form_editor(p_actor_id);
  ids uuid[]:=public.procedure_form_target_ids(p_targets);
  t record;
  current_revision integer;
  catalog_version integer;
  prior_refs jsonb;
  refs jsonb;
  note text:=btrim(p_review_note,E' \t\n\r\f');
  added integer;
begin
  if p_confirmed is not true then raise exception 'Explicit review required' using errcode='42501'; end if;
  if cardinality(ids)=0 or coalesce(length(note),0) not between 1 and 500 or
     jsonb_typeof(p_changes) is distinct from 'object' or p_changes='{}'::jsonb or
     p_changes-array['consent','waiver','liability']::text[]<>'{}'::jsonb then
    raise exception 'Review the procedure choices and change note' using errcode='23514';
  end if;
  for t in select * from jsonb_to_recordset(p_targets)
      as x(procedure_id uuid,procedure_version integer,expected_revision integer) order by x.procedure_id loop
    perform 1 from public.procedures where id=t.procedure_id and provided and version=t.procedure_version for update;
    if not found then raise exception 'Review the offered procedures' using errcode='PT409'; end if;
    select a.revision,a.procedure_version into current_revision,catalog_version from public.procedure_authorization_terms a
      where a.procedure_id=t.procedure_id order by a.revision desc limit 1;
    if coalesce(current_revision,0)<>t.expected_revision then
      raise exception 'Review the updated procedure form' using errcode='PT409';
    end if;
    prior_refs:=public.procedure_form_references(t.procedure_id,current_revision);
    if current_revision is not null and prior_refs->'consent'='null'::jsonb then
      raise exception 'Procedure form has no verified library binding' using errcode='PT409';
    end if;
    refs:=prior_refs||p_changes;
    if prior_refs=refs and catalog_version=t.procedure_version then
      raise exception 'Select only procedures that need a change' using errcode='23514';
    end if;
    added:=public.publish_procedure_authorization_terms(actor,t.procedure_id,t.procedure_version,t.expected_revision,
      public.procedure_form_body('consent',refs->'consent'),
      public.procedure_form_body('waiver',refs->'waiver'),
      public.procedure_form_body('liability',refs->'liability'),note,true);
    insert into public.procedure_form_bindings(procedure_id,revision,kind,section_id,version)
      select t.procedure_id,added,key,(value->>'id')::uuid,(value->>'version')::integer
        from jsonb_each(refs) where value<>'null'::jsonb;
  end loop;
  return cardinality(ids);
end $$;

create function public.publish_procedure_form_section(
  p_actor_id uuid,p_section_id uuid,p_version integer,p_targets jsonb,p_review_note text,p_confirmed boolean
) returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare
  actor uuid:=public.procedure_form_editor(p_actor_id);
  ids uuid[]:=public.procedure_form_target_ids(p_targets);
  linked uuid[];
  field text;
  draft public.procedure_form_section_versions;
  old_version integer;
  note text:=btrim(p_review_note,E' \t\n\r\f');
begin
  if p_confirmed is not true then raise exception 'Explicit review required' using errcode='42501'; end if;
  if coalesce(length(note),0) not between 1 and 500 then
    raise exception 'Review note required' using errcode='23514';
  end if;
  select kind into field from public.procedure_form_sections where id=p_section_id;
  select * into draft from public.procedure_form_section_versions
    where section_id=p_section_id order by version desc limit 1;
  select max(version) into old_version from public.procedure_form_section_approvals where section_id=p_section_id;
  if draft.version is null or draft.version is distinct from p_version or old_version=p_version then
    raise exception 'Review the latest unpublished draft' using errcode='PT409';
  end if;
  if exists(select from public.procedure_form_section_versions
            where section_id=p_section_id and version=old_version and body=draft.body) then
    raise exception 'Publishing unchanged wording would invalidate existing signatures' using errcode='23514';
  end if;
  -- Also lock inactive links so a simultaneous catalog toggle cannot add a
  -- target the reviewer did not see. Reactivation requires a current form.
  select coalesce(array_agg(id order by id) filter(where provided),'{}'::uuid[]) into linked
    from (select p.id,p.provided from public.procedures p
      join public.procedure_form_bindings b on b.procedure_id=p.id and b.section_id=p_section_id
      where b.revision=(select max(revision) from public.procedure_authorization_terms where procedure_id=p.id)
      order by p.id for update of p) locked;
  if linked is distinct from ids then
    raise exception 'Review all procedures currently using this section' using errcode='PT409';
  end if;
  insert into public.procedure_form_section_approvals(section_id,version,reviewed_by,review_note)
    values(p_section_id,p_version,actor,note);
  if cardinality(ids)=0 then return 0; end if;
  return public.apply_procedure_form_sections(actor,p_targets,
    jsonb_build_object(field,jsonb_build_object('id',p_section_id,'version',p_version)),note,true);
end $$;

revoke all on function
  public.procedure_form_approval(public.procedure_form_section_approvals),
  public.procedure_form_references(uuid,integer),
  public.procedure_form_editor(uuid),
  public.procedure_form_target_ids(jsonb),
  public.procedure_form_body(text,jsonb),
  public.read_procedure_form_history(uuid,uuid),
  public.read_procedure_form_library(uuid),
  public.read_procedure_form_visits(uuid,date,date),
  public.save_procedure_form_section(uuid,uuid,text,text,text,integer,integer),
  public.apply_procedure_form_sections(uuid,jsonb,jsonb,text,boolean),
  public.publish_procedure_form_section(uuid,uuid,integer,jsonb,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function
  public.read_procedure_form_history(uuid,uuid),
  public.read_procedure_form_library(uuid),
  public.read_procedure_form_visits(uuid,date,date),
  public.save_procedure_form_section(uuid,uuid,text,text,text,integer,integer),
  public.apply_procedure_form_sections(uuid,jsonb,jsonb,text,boolean),
  public.publish_procedure_form_section(uuid,uuid,integer,jsonb,text,boolean)
  to authenticated;
