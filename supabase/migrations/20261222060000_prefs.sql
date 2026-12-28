-- Account choices: a profile photo, a time zone, and which notifications you get.
alter table profiles add column photo text check (photo is null or (photo like 'data:image/jpeg;base64,%' and length(photo) < 60000)),
  add column tz text, add column muted text[] not null default '{}';
alter table notifications add column kind text;

create function set_my_photo(img text) returns void language sql security definer set search_path = public as $$
  update profiles set photo = img where id = auth.uid() $$;
create function set_my_tz(zone text) returns void language plpgsql security definer set search_path = public as $$
begin
  if zone is not null and not exists (select 1 from pg_timezone_names where name = zone) then raise exception 'That is not a time zone'; end if;
  update profiles set tz = zone where id = auth.uid();
end $$;
create function set_my_muted(kinds text[]) returns void language plpgsql security definer set search_path = public as $$
begin
  if not kinds <@ array['assign', 'checks', 'mine', 'tickets', 'mentions', 'reminders', 'team'] then raise exception 'Unknown kind of notification'; end if;
  update profiles set muted = kinds where id = auth.uid();
end $$;

-- Every notification gets its kind here, whatever wrote it, and is dropped if the person switched that kind off.
-- ponytail: the kind is read from the wording; pass it from each caller if the wording ever gets translated.
create function sort_notification() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.kind := case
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
create trigger sort_notification before insert on notifications for each row execute function sort_notification();

revoke execute on all functions in schema public from anon, public;
grant execute on function published_languages(), published(text), shared_text(uuid) to anon;
grant execute on function set_my_photo(text), set_my_tz(text), set_my_muted(text[]) to authenticated;
