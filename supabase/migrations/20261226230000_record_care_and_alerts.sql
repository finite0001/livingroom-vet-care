-- Client records are kept, and messages that mention self-harm stand out to staff.

-- 1. Messages, calls, files and payment links stay on the record. Staff correct
-- them with a new entry. No screen or server function deletes these rows.
do $$
declare t text;
begin
 foreach t in array array['messages','message_attachments','call_logs','voicemail_messages','client_files','outbound_message_attempts','payment_links'] loop
  execute format('drop policy %I on public.%I','Admins delete '||t,t);
  execute format('revoke delete,truncate on public.%I from anon,authenticated,service_role',t);
 end loop;
end $$;
drop policy "Admins delete client-files" on storage.objects;

-- Pet medical records are kept for at least three years after the last exam
-- (C.R.S. 12-315-119(3)(b)(I)). Staff decide when to remove them, so the unused
-- age-based clean-up can no longer be started.
revoke delete,truncate on public.lab_results,public.pet_vaccinations,public.consent_submissions from anon,service_role;
revoke execute on function public.apply_retention_policies() from service_role;

-- 2. The same first-person wording as src/config/crisis-support.ts; a test compares them.
-- A hint for staff only. It never blocks, changes or answers a message.
create function public.message_mentions_self_harm(p_body text) returns boolean language sql immutable set search_path=public as $$
 select words ~ '\mSUICID(E|AL)\M'
  or words ~ '\mSELF HARM(ING)?\M'
  or words ~ '\m(KILL|HARM)(ING)? MYSELF\M'
  or words ~ '\m(WANT|WANNA|GOING|GONNA|THINKING (ABOUT|OF)|THOUGHTS OF) (TO )?HURT(ING)? MYSELF\M'
  or words ~ '\m(END|ENDING|TAKE|TAKING) MY (OWN )?LIFE\M(?! (JACKET|VEST))'
  or words ~ '\mI ([[:alnum:]]+ ){0,2}(WANT|WANNA|WISH) (TO )?DIE\M(?! MY HAIR)'
  or words ~ '\mI WISH I (WAS|WERE) DEAD\M'
  or words ~ '\mI(D| WOULD|M| AM) ([[:alnum:]]+ )?BETTER OFF DEAD\M'
  or words ~ '\mBETTER OFF WITHOUT ME\M'
  or words ~ '\mI ([[:alnum:]]+ ){0,2}(DONT|DO NOT) WANT TO (LIVE|BE ALIVE|WAKE UP|BE HERE ANYMORE)\M'
  or words ~ '\mI( HAVE|VE GOT|VE| GOT) (NO REASON|NOTHING) (LEFT )?TO LIVE\M'
  or words ~ '\mI (CANT|CANNOT|CAN NOT) GO ON (LIVING|WITHOUT)\M'
 from (select public.sms_plain_words(p_body) words) plain
$$;
revoke all on function public.message_mentions_self_harm(text) from public,anon,authenticated,service_role;

-- A private note and the inbox's own urgent and unread marks. Nothing is sent to the client.
create function public.raise_self_harm_for_staff(p_conversation_id uuid,p_at timestamptz) returns void language plpgsql security definer set search_path=public as $$
begin
 insert into public.messages(conversation_id,type,sender_type,content,is_internal,created_at)
 values(p_conversation_id,'NOTE','SYSTEM','This person may be thinking about harming themselves. Read their message and call them now. They can call or text 988 at any time. If they are in immediate danger, call 911.',true,p_at+interval '2 milliseconds');
 update public.conversations set priority='URGENT',is_read=false where id=p_conversation_id;
end $$;
revoke all on function public.raise_self_harm_for_staff(uuid,timestamptz) from public,anon,authenticated,service_role;

create function public.raise_self_harm_message() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if public.message_mentions_self_harm(new.content) then perform public.raise_self_harm_for_staff(new.conversation_id,new.created_at);end if;
 return new;
end $$;
revoke all on function public.raise_self_harm_message() from public,anon,authenticated,service_role;
create trigger raise_self_harm_message after insert on public.messages for each row
 when(new.type in ('SMS','EMAIL','VOICEMAIL') and new.sender_type='CLIENT' and not new.is_internal)
 execute function public.raise_self_harm_message();

-- With no single household the review list carries the mark. An email's subject is
-- kept only here, so a filed email is checked for that as well.
create function public.flag_self_harm_inbound() returns trigger language plpgsql security definer set search_path=public as $$
begin
 if new.message_id is null then
  if public.message_mentions_self_harm(new.subject) or public.message_mentions_self_harm(new.body) then
   new.review_reason:=concat_ws('. ',nullif(new.review_reason,''),'Urgent: this person may be thinking about harming themselves');
  end if;
 elsif public.message_mentions_self_harm(new.subject) and not public.message_mentions_self_harm(new.body) then
  perform public.raise_self_harm_for_staff(new.conversation_id,(select created_at from public.messages where id=new.message_id));
 end if;
 return new;
end $$;
revoke all on function public.flag_self_harm_inbound() from public,anon,authenticated,service_role;
create trigger flag_self_harm_inbound before insert on public.communication_inbound for each row
 when(new.direction='inbound' and new.channel in ('SMS','EMAIL','VOICEMAIL'))
 execute function public.flag_self_harm_inbound();
