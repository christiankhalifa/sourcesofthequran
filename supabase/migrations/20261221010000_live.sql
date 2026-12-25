-- Live dashboard: pages refresh by themselves, people see who is online, and the activity log covers more.

-- Changes are sent only to people whose table rules let them read the row.
alter publication supabase_realtime add table jobs, activity, notifications, tickets, ticket_comments, job_comments,
  announcements, meetings, meeting_replies, text_sets;

-- "Who is online" runs on one private channel, for team members only.
create policy "team online: see" on realtime.messages for select to authenticated
  using (realtime.topic() = 'team' and public.is_member());   -- joining needs read access to messages too; nobody can send any
create policy "team online: join" on realtime.messages for insert to authenticated
  with check (realtime.topic() = 'team' and extension = 'presence' and public.is_member());

-- The same line by the same person within ten minutes is logged once (e.g. several English edits to one text).
-- Imports have no signed-in person and are not logged line by line.
create function log_once(msg text) returns void language sql security definer set search_path = public as $$
  insert into activity (actor, body) select auth.uid(), msg
  where auth.uid() is not null and not exists (select 1 from activity where actor = auth.uid() and body = msg and created_at > now() - interval '10 minutes')
$$;
create function log_changes() returns trigger language plpgsql security definer set search_path = public as $$
declare ttl text;
begin
  if tg_table_name = 'jobs' then
    if new.status = 'translating' and (tg_op = 'INSERT' or old.status = 'todo') then
      select title into ttl from texts where id = new.text_id;
      perform log_once('started translating "' || ttl || '" (' || new.lang || ')');
    end if;
  elsif tg_table_name = 'segments' then
    select title into ttl from texts where id = coalesce(new.text_id, old.text_id);
    if ttl is not null and (tg_op <> 'UPDATE' or new.body is distinct from old.body) then perform log_once('edited the English of "' || ttl || '"'); end if;
  elsif tg_table_name = 'tickets' then
    if tg_op = 'INSERT' then perform log_once('opened ticket #' || new.id || ': "' || new.title || '"');
    elsif new.status is distinct from old.status then perform log_once('moved ticket #' || new.id || ' to ' || case new.status when 'progress' then 'in progress' when 'waiting' then 'waiting for reply' else new.status end); end if;
  elsif tg_table_name = 'profiles' then perform log_once('created an account for ' || new.name);
  end if;
  return null;
end $$;
create trigger log_changes after insert or update of status on jobs for each row execute function log_changes();
create trigger log_changes after insert or update or delete on segments for each row execute function log_changes();
create trigger log_changes after insert or update of status on tickets for each row execute function log_changes();
create trigger log_changes after insert on profiles for each row execute function log_changes();
revoke execute on function log_once(text), log_changes() from anon, authenticated, public;
