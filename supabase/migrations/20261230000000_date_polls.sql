-- Date polls ("which of these dates works for you?", next to the usual-week grid) and meeting reminders.
create table date_polls (
  id bigint generated always as identity primary key,
  title text not null check (length(title) between 1 and 200),
  slots timestamptz[] not null check (cardinality(slots) between 1 and 400),   -- the hours people can pick, as exact moments
  closed boolean not null default false,
  created_by uuid references profiles on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create table poll_answers (
  poll_id bigint references date_polls on delete cascade,
  user_id uuid references profiles on delete cascade default auth.uid(),
  slot timestamptz,
  primary key (poll_id, user_id, slot)
);
alter table date_polls enable row level security;
alter table poll_answers enable row level security;
create policy "read" on date_polls for select to authenticated using (is_member());
create policy "edit" on date_polls for all to authenticated using (has_perm('announce')) with check (has_perm('announce'));
create policy "read" on poll_answers for select to authenticated using (is_member());
create policy "own" on poll_answers for all to authenticated using (user_id = auth.uid() and is_member())
  with check (user_id = auth.uid() and is_member() and exists (select 1 from date_polls p where p.id = poll_id and not p.closed and slot = any(p.slots)));
revoke all on date_polls, poll_answers from anon;
grant select, insert, update, delete on date_polls, poll_answers to authenticated;
alter publication supabase_realtime add table date_polls, poll_answers;

create function date_polls_notify() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, body, link)
    select id, 'New date poll: "' || new.title || '". Mark when you can come.', 'team' from profiles where id is distinct from auth.uid();
  return new;
end $$;
create trigger date_polls_notify after insert on date_polls for each row execute function date_polls_notify();

-- ---------- meetings: told when one is scheduled, reminded a day and an hour before ----------
alter table meetings add column day_sent boolean not null default false, add column hour_sent boolean not null default false;
create function meetings_notify() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.starts_at > now() then
    insert into notifications (user_id, body, link)
      select id, 'New meeting: "' || new.title || '". See the time and say if you can come.', 'team' from profiles where id is distinct from auth.uid();
  end if;
  return new;
end $$;
create trigger meetings_notify after insert on meetings for each row execute function meetings_notify();

-- Runs every five minutes. People who said they can't come are left alone.
create function remind_meetings() returns void language plpgsql security definer set search_path = public as $$
declare m meetings;
begin
  for m in update meetings set day_sent = true where not day_sent and starts_at between now() + interval '23 hours' and now() + interval '24 hours' returning * loop
    insert into notifications (user_id, body, link)
      select id, 'Meeting tomorrow: "' || m.title || '". Open it to see the time where you are.', 'team' from profiles p
      where not exists (select 1 from meeting_replies r where r.meeting_id = m.id and r.user_id = p.id and not r.coming);
  end loop;
  for m in update meetings set hour_sent = true where not hour_sent and starts_at between now() and now() + interval '1 hour' returning * loop
    insert into notifications (user_id, body, link)
      select id, 'Meeting soon: "' || m.title || '" starts in ' || greatest(1, round(extract(epoch from m.starts_at - now()) / 60)) || ' minutes.', 'team' from profiles p
      where not exists (select 1 from meeting_replies r where r.meeting_id = m.id and r.user_id = p.id and not r.coming);
  end loop;
end $$;
select cron.schedule('meeting-reminders', '*/5 * * * *', 'select public.remind_meetings()');

-- same as before, plus the messages above
create or replace function sort_notification() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.kind := case
    when new.body ~ '^(New date poll|New meeting): ' then 'team'
    when new.body ~ '^Meeting (tomorrow|soon): ' then 'reminders'
    when new.body like '%mentioned you%' then 'mentions'
    when new.link like 'ticket/%' then 'tickets'
    when new.body ~ '(was due on|is due on|has not moved for a week|for a week)' then 'reminders'
    when new.body like '%assigned to you%' then 'assign'
    when new.body ~ '(is waiting for|is ready to publish)' then 'checks'
    when new.body ~ '^(New announcement|The weekly summary)' then 'team'
    else 'mine' end;
  if exists (select 1 from profiles where id = new.user_id and new.kind = any(muted)) then return null; end if;
  return new;
end $$;
revoke execute on function date_polls_notify(), meetings_notify(), remind_meetings(), sort_notification() from anon, public, authenticated;
