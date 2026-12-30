-- In-house payroll, part 7: the workforce audit log becomes append-only and tamper-evident.
-- Each row stores the hash of the row before it and its own hash (SHA-256 over the previous hash and the row's content).
-- Changing, removing or reordering a row breaks every hash after it, which audit_verify reports.
-- Rows cut off the end would leave a shorter chain that still links up. So the count and last hash are also kept in audit_head, and the daily
-- anchor sent outside is recorded in audit_anchors: audit_verify compares the log with both.
-- Limit: a database owner can switch the triggers off and rewrite all three. Detecting that needs the count and last hash kept somewhere
-- else, such as the anchor the accountant gets.
-- Runs after 20261227181000 (deposits and filings).
begin;
alter table workforce.audit add column chain_seq bigint,add column prev_hash text,add column row_hash text;

create function workforce.audit_hash(p_prev text,p_seq bigint,p_id bigint,p_actor uuid,p_action text,p_subject uuid,p_details jsonb,p_at timestamptz)returns text
language sql stable set search_path=pg_catalog as $$
 select encode(sha256(convert_to(jsonb_build_array(p_prev,p_seq,p_id,p_actor,p_action,p_subject,p_details,to_char(p_at at time zone'UTC','YYYY-MM-DD"T"HH24:MI:SS.US'))::text,'UTF8')),'hex')$$;

-- Rows written before this migration join the chain in the order they were written.
do $$declare r record;prev text:=repeat('0',64);n bigint:=0;h text;begin
 for r in select * from workforce.audit order by id loop
  n:=n+1;h:=workforce.audit_hash(prev,n,r.id,r.actor,r.action,r.subject,r.details,r.created_at);
  update workforce.audit set chain_seq=n,prev_hash=prev,row_hash=h where id=r.id;prev:=h;
 end loop;end$$;
alter table workforce.audit alter column chain_seq set not null,alter column prev_hash set not null,alter column row_hash set not null,
 add constraint audit_chain_seq_key unique(chain_seq),add constraint audit_hash_shape check(prev_hash~'^[0-9a-f]{64}$'and row_hash~'^[0-9a-f]{64}$');

create table workforce.audit_head(only_row boolean primary key default true check(only_row),row_count bigint not null check(row_count>=0),last_hash text not null check(last_hash~'^[0-9a-f]{64}$'));
insert into workforce.audit_head(row_count,last_hash)select coalesce(max(a.chain_seq),0),coalesce((select x.row_hash from workforce.audit x order by x.chain_seq desc limit 1),repeat('0',64))from workforce.audit a;
-- One row for each anchor that was sent outside: how many rows the log had, its last hash, and who got it.
create table workforce.audit_anchors(
 id bigint generated always as identity primary key,day date not null,row_count bigint not null check(row_count>=0),last_hash text not null check(last_hash~'^[0-9a-f]{64}$'),
 sent_to text not null check(length(btrim(sent_to))between 1 and 200),recorded_at timestamptz not null default now(),unique(day,row_count,sent_to));

-- The chain has its own lock, always taken last, so two writers cannot link to the same row.
-- The time is set here so that no caller can backdate an entry.
create function workforce.audit_chain()returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare last workforce.audit_head;begin
 perform pg_advisory_xact_lock(hashtextextended('workforce-audit',0));
 -- Linked to the head, not to the last row that is left: a new entry after a cut leaves a gap that shows.
 select * into last from workforce.audit_head;
 new.chain_seq:=last.row_count+1;new.prev_hash:=last.last_hash;new.created_at:=clock_timestamp();
 new.row_hash:=workforce.audit_hash(new.prev_hash,new.chain_seq,new.id,new.actor,new.action,new.subject,new.details,new.created_at);
 update workforce.audit_head set row_count=new.chain_seq,last_hash=new.row_hash where only_row;
 return new;end$$;
create trigger audit_chain before insert on workforce.audit for each row execute function workforce.audit_chain();
create function workforce.keep_audit()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 raise exception 'The audit log cannot be changed'using errcode='PT409';end$$;
create trigger audit_permanent before update or delete on workforce.audit for each row execute function workforce.keep_audit();
-- The head only ever moves on by one row. Anchors never change.
create function workforce.keep_audit_head()returns trigger language plpgsql security definer set search_path=pg_catalog as $$begin
 if tg_op='UPDATE'and new.only_row and new.row_count=old.row_count+1 then return new;end if;
 raise exception 'The audit log cannot be changed'using errcode='PT409';end$$;
create trigger audit_head_permanent before update or delete on workforce.audit_head for each row execute function workforce.keep_audit_head();
create trigger audit_anchors_permanent before update or delete on workforce.audit_anchors for each row execute function workforce.keep_audit();
do $$declare n text;begin foreach n in array array['audit_head','audit_anchors']loop
 execute format('alter table workforce.%I enable row level security',n);
 execute format('revoke all on workforce.%I from public,anon,authenticated,service_role',n);
 execute format('create trigger %I before truncate on workforce.%I for each statement execute function workforce.keep_audit()',n||'_no_truncate',n);
end loop;end$$;
create trigger audit_no_truncate before truncate on workforce.audit for each statement execute function workforce.keep_audit();

-- Recomputes every hash and compares the log with its head and with every anchor recorded. "first_bad_seq" is the earliest position that fails;
-- null means the log is whole. "count" and "last_hash" are what the log holds now, for comparing with an anchor kept elsewhere.
-- problem: ROW_CHANGED, ROWS_MISSING (fewer rows than the head says), or ANCHOR_MISMATCH (not the log an anchor was taken from).
create function workforce.audit_verify()returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 with c as(select a.chain_seq,a.prev_hash,a.row_hash,lag(a.row_hash)over w as before_hash,lag(a.chain_seq)over w as before_seq,
   workforce.audit_hash(a.prev_hash,a.chain_seq,a.id,a.actor,a.action,a.subject,a.details,a.created_at)as expected from workforce.audit a window w as(order by a.chain_seq)),
 bad as(select min(c.chain_seq)as seq from c where c.row_hash<>c.expected or c.prev_hash<>coalesce(c.before_hash,repeat('0',64))or c.chain_seq<>coalesce(c.before_seq,0)+1),
 tail as(select count(*)as n,coalesce(max(c.chain_seq),0)as seq,coalesce((select x.row_hash from c x order by x.chain_seq desc limit 1),repeat('0',64))as hash from c),
 cut as(select 1 from workforce.audit_head h,tail t where h.row_count<>t.seq or h.last_hash<>t.hash),
 -- The first anchor whose last row is gone or different.
 off as(select min(n.row_count)as seq from workforce.audit_anchors n where n.row_count>0 and not exists(select 1 from c where c.chain_seq=n.row_count and c.row_hash=n.last_hash)),
 newest as(select n.* from workforce.audit_anchors n order by n.id desc limit 1)
 select jsonb_build_object('ok',bad.seq is null and not exists(select 1 from cut)and off.seq is null,
  'first_bad_seq',coalesce(bad.seq,case when exists(select 1 from cut)then t.seq+1 end,case when off.seq is not null then least(off.seq,t.seq+1)end),
  'problem',case when bad.seq is not null then'ROW_CHANGED'when exists(select 1 from cut)then'ROWS_MISSING'when off.seq is not null then'ANCHOR_MISMATCH'end,
  'rows',t.n,'head_seq',nullif(t.seq,0),'head_hash',case when t.n>0 then t.hash end,'count',t.n,'last_hash',t.hash,
  'anchor',(select jsonb_build_object('day',n.day,'count',n.row_count,'last_hash',n.last_hash,'sent_to',n.sent_to,'recorded_at',n.recorded_at)from newest n))from bad,tail t,off$$;

-- One page, newest first. Each row carries everything audit_hash covers, so supabase/functions/_shared/payroll/evidence/chain.ts
-- can recompute the chain outside the database. Filters: action_prefix, actor, subject, from, until (dates in Denver). p_before is the last position already seen.
create function workforce.audit_page(p_filters jsonb,p_before bigint,p_limit integer)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare f jsonb:=coalesce(p_filters,'{}');n integer:=least(greatest(coalesce(p_limit,50),1),200);prefix text;who uuid;what uuid;since timestamptz;upto timestamptz;page jsonb;begin
 if jsonb_typeof(f)<>'object'or exists(select 1 from jsonb_object_keys(f)k where k not in('action_prefix','actor','subject','from','until'))then raise exception 'Invalid request'using errcode='23514';end if;
 begin
  prefix:=f->>'action_prefix';who:=(f->>'actor')::uuid;what:=(f->>'subject')::uuid;
  since:=workforce.day(f->>'from')::timestamp at time zone'America/Denver';upto:=(workforce.day(f->>'until')+1)::timestamp at time zone'America/Denver';
 exception when others then raise exception 'Invalid request'using errcode='23514';end;
 select coalesce(jsonb_agg(to_jsonb(q)order by q.seq desc),'[]')into page from(
  select a.chain_seq as seq,a.id,a.created_at,a.actor,s.full_name as actor_name,a.action,a.subject,a.details,a.prev_hash,a.row_hash from workforce.audit a left join public.profiles s on s.id=a.actor
  where(p_before is null or a.chain_seq<p_before)and(prefix is null or left(a.action,length(prefix))=prefix)and(who is null or a.actor=who)and(what is null or a.subject=what)
   and(since is null or a.created_at>=since)and(upto is null or a.created_at<upto)order by a.chain_seq desc limit n)q;
 return jsonb_build_object('rows',page,'next_before',case when jsonb_array_length(page)=n then(page-> -1->>'seq')::bigint end,
  'head',(select jsonb_build_object('seq',a.chain_seq,'hash',a.row_hash)from workforce.audit a order by a.chain_seq desc limit 1));end$$;

create function public.payroll_audit_read(p_filters jsonb default'{}',p_before bigint default null,p_limit integer default 50)returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_pay_reader();return workforce.audit_page(p_filters,p_before,p_limit);end$$;
create function public.payroll_audit_verify()returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$begin
 perform workforce.require_pay_reader();return workforce.audit_verify();end$$;
-- Service role only: the daily anchor was sent. p_count and p_last_hash are what payroll_audit_day gave. A value that is not in the log is refused.
create function public.payroll_audit_anchor_record(p_day text,p_count bigint,p_last_hash text,p_sent_to text)returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare d date:=workforce.day(p_day);begin
 if d is null or p_count is null or p_count<0 or coalesce(p_last_hash,'')!~'^[0-9a-f]{64}$'or length(btrim(p_sent_to))not between 1 and 200 or p_sent_to is null then raise exception 'Invalid request'using errcode='23514';end if;
 perform pg_advisory_xact_lock(hashtextextended('workforce-audit',0));
 if exists(select 1 from workforce.audit_anchors a where a.day=d and a.row_count=p_count and a.sent_to=btrim(p_sent_to)and a.last_hash=p_last_hash)then return jsonb_build_object('day',d,'count',p_count,'last_hash',p_last_hash,'recorded',false);end if;
 if(case when p_count=0 then p_last_hash<>repeat('0',64)else not exists(select 1 from workforce.audit a where a.chain_seq=p_count and a.row_hash=p_last_hash)end)then
  raise exception 'This anchor does not match the audit log'using errcode='PT409',hint='AUDIT_ANCHOR_MISMATCH';end if;
 insert into workforce.audit_anchors(day,row_count,last_hash,sent_to)values(d,p_count,p_last_hash,btrim(p_sent_to));
 insert into workforce.audit(action,details)values('inhouse:audit_anchor',jsonb_build_object('day',d,'count',p_count,'last_hash',p_last_hash));
 return jsonb_build_object('day',d,'count',p_count,'last_hash',p_last_hash,'recorded',true);end$$;

revoke all on function workforce.audit_hash(text,bigint,bigint,uuid,text,uuid,jsonb,timestamptz),workforce.audit_chain(),workforce.keep_audit(),workforce.keep_audit_head(),workforce.audit_verify(),workforce.audit_page(jsonb,bigint,integer)
 from public,anon,authenticated,service_role;
revoke all on function public.payroll_audit_read(jsonb,bigint,integer),public.payroll_audit_verify(),public.payroll_audit_anchor_record(text,bigint,text,text)from public,anon,authenticated,service_role;
grant execute on function public.payroll_audit_read(jsonb,bigint,integer),public.payroll_audit_verify()to authenticated;
grant execute on function public.payroll_audit_anchor_record(text,bigint,text,text)to service_role;
commit;
