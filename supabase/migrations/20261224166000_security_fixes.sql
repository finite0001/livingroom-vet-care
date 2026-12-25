-- Security fixes: contact form limits per source, client-authored messages,
-- signed consents, and original files.

-- 1. The shared contact limit protects the service, so one source must run out
-- first. The caller sends a keyed hash; a network address is never stored.
create function public.consume_contact_source_budget(p_source_hash text) returns boolean
language plpgsql security definer set search_path=public as $$
declare minute_count integer;hour_count integer;
begin
 if p_source_hash is null or p_source_hash !~ '^[a-f0-9]{64}$' then raise exception 'Invalid source' using errcode='23514';end if;
 insert into contact_intake_budgets values('source-minute:'||p_source_hash,date_trunc('minute',now()),1) on conflict(bucket,window_start) do update set attempts=least(contact_intake_budgets.attempts+1,1000000) returning attempts into minute_count;
 insert into contact_intake_budgets values('source-hour:'||p_source_hash,date_trunc('hour',now()),1) on conflict(bucket,window_start) do update set attempts=least(contact_intake_budgets.attempts+1,1000000) returning attempts into hour_count;
 delete from contact_intake_budgets b using (
  select bucket,window_start from contact_intake_budgets
  where bucket like 'source-%' and window_start<now()-interval '2 hours' for update skip locked) old
 where b.bucket=old.bucket and b.window_start=old.window_start;
 return minute_count<=10 and hour_count<=40;
end $$;
revoke all on function public.consume_contact_source_budget(text) from public,anon,authenticated,service_role;
grant execute on function public.consume_contact_source_budget(text) to service_role;

-- 2. Staff write one kind of message directly: a private note under their own
-- name. Replies, reminders and incoming messages go through server functions.
drop policy "Active staff insert messages" on public.messages;
create policy "Active staff insert own private notes" on public.messages for insert to authenticated
with check (
 public.is_active_staff(auth.uid()) and type='NOTE' and sender_type='STAFF' and sender_id=auth.uid()
 and is_internal is true and provider is null and provider_message_id is null
);

-- 3. A signed consent is fixed for everyone. A correction is a new row; the
-- audit log keeps both. Foreign keys that clear a link still work.
drop policy "Active staff update consent_submissions" on public.consent_submissions;
create policy "Active staff update unsigned consent_submissions" on public.consent_submissions for update to authenticated
using (public.is_active_staff(auth.uid()) and signed_at is null and signature_data is null and upper(coalesce(status,''))<>'SIGNED')
with check (public.is_active_staff(auth.uid()));
drop policy "Admins delete consent_submissions" on public.consent_submissions;
create policy "Admins delete unsigned consent_submissions" on public.consent_submissions for delete to authenticated
using (public.has_role(auth.uid(),'ADMIN') and signed_at is null and signature_data is null and upper(coalesce(status,''))<>'SIGNED');

-- 4. An original follows the same rule as its record in client_files.
drop policy "Staff delete client-files" on storage.objects;
create policy "Admins delete client-files" on storage.objects for delete to authenticated
using (bucket_id='client-files' and public.has_role(auth.uid(),'ADMIN'));

-- Limits are checked only when a file is uploaded, so stored files still open.
update storage.buckets set file_size_limit=20971520,allowed_mime_types=array['application/pdf','image/jpeg','image/png'] where id='client-files';
update storage.buckets set file_size_limit=10485760,allowed_mime_types=array['application/pdf','image/jpeg','image/png'] where id='message-attachments';
update storage.buckets set file_size_limit=26214400,allowed_mime_types=array['audio/mpeg','audio/mp4','audio/wav','audio/x-wav','audio/ogg','audio/webm'] where id='voicemails';
