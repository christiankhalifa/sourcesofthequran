-- Announcements, meetings and date polls can be for everyone, or only for certain languages and roles.
-- Empty means everyone; with both set, a person needs one of the languages and one of the roles (Arabic + translators).
do $$ declare t text; begin
  foreach t in array array['announcements', 'meetings', 'date_polls'] loop
    execute format('alter table %I add column langs text[] not null default ''{}'', add column roles text[] not null default ''{}''', t);
  end loop;
end $$;

create function is_for(u uuid, langs text[], roles text[]) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles r where r.user_id = u and (cardinality(roles) = 0 or r.role = any(roles)))
    and (cardinality(langs) = 0 or exists (select 1 from user_langs l where l.user_id = u and l.level = 'main' and l.lang = any(langs)))
$$;

-- People see what is for them; whoever may post sees everything.
do $$ declare t text; begin
  foreach t in array array['announcements', 'meetings', 'date_polls'] loop
    execute format('drop policy "read" on %I', t);
    execute format('create policy "read" on %I for select to authenticated using (is_member() and (has_perm(''announce'') or is_for(auth.uid(), langs, roles)))', t);
  end loop;
end $$;

create or replace function announcements_notify() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, body, link)
    select id, 'New announcement: ' || left(new.body, 120), 'team' from profiles where id <> new.author and is_for(id, new.langs, new.roles);
  return new;
end $$;
create or replace function date_polls_notify() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, body, link)
    select id, 'New date poll: "' || new.title || '". Mark when you can come.', 'team' from profiles where id is distinct from auth.uid() and is_for(id, new.langs, new.roles);
  return new;
end $$;
create or replace function meetings_notify() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.starts_at > now() then
    insert into notifications (user_id, body, link)
      select id, 'New meeting: "' || new.title || '". See the time and say if you can come.', 'team' from profiles where id is distinct from auth.uid() and is_for(id, new.langs, new.roles);
  end if;
  return new;
end $$;
-- Reminders also go to anyone outside the audience who said they are coming, such as whoever set the meeting up.
create or replace function remind_meetings() returns void language plpgsql security definer set search_path = public as $$
declare m meetings;
begin
  for m in update meetings set day_sent = true where not day_sent and starts_at between now() + interval '23 hours' and now() + interval '24 hours' returning * loop
    insert into notifications (user_id, body, link)
      select p.id, 'Meeting tomorrow: "' || m.title || '". Open it to see the time where you are.', 'team'
      from profiles p left join meeting_replies r on r.meeting_id = m.id and r.user_id = p.id
      where coalesce(r.coming, p.id = m.created_by or is_for(p.id, m.langs, m.roles));
  end loop;
  for m in update meetings set hour_sent = true where not hour_sent and starts_at between now() and now() + interval '1 hour' returning * loop
    insert into notifications (user_id, body, link)
      select p.id, 'Meeting soon: "' || m.title || '" starts in ' || greatest(1, round(extract(epoch from m.starts_at - now()) / 60)) || ' minutes.', 'team'
      from profiles p left join meeting_replies r on r.meeting_id = m.id and r.user_id = p.id
      where coalesce(r.coming, p.id = m.created_by or is_for(p.id, m.langs, m.roles));
  end loop;
end $$;
revoke execute on function is_for(uuid, text[], text[]) from anon, public;
grant execute on function is_for(uuid, text[], text[]) to authenticated;
