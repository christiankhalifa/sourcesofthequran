-- Fixes from the dashboard audit: half hours, correcting meetings and posts, one translator per text,
-- removing someone's access, and hearing about pages that break.

-- ---------- free time in half hours ----------
-- Was: hour of the week in UTC (0-167). Now: half hour of the week (0-335). Everyone's hours are kept.
-- The column gets a new name so a page still open from before gets an error instead of saving a wrong time.
alter table availability drop constraint availability_slot_check;
alter table availability rename column slot to half;
update availability set half = half + 1000;                       -- out of the way, so doubling never collides
insert into availability (user_id, half) select user_id, (half - 1000) * 2 + 1 from availability where half >= 1000;
update availability set half = (half - 1000) * 2 where half >= 1000;
alter table availability add constraint availability_half_check check (half between 0 and 335);
-- asking about dates in half-hour boxes needs more of them
alter table date_polls drop constraint date_polls_slots_check;
alter table date_polls add constraint date_polls_slots_check check (cardinality(slots) between 1 and 800);

-- ---------- meetings: a link, notes, repeats, moving and cancelling ----------
alter table meetings add column link text not null default '' check (link = '' or link ~ '^https?://[^\s"<>]+$'),
  add column notes text not null default '', add column series uuid;

-- The time zone of each person's device, so a notification can say the time where they are.
alter table profiles add column device_tz text;
create function set_device_tz(zone text) returns void language sql security definer set search_path = public as $$
  update profiles set device_tz = zone where id = auth.uid() and device_tz is distinct from zone and exists (select 1 from pg_timezone_names where name = zone)
$$;
create function when_for(u uuid, t timestamptz) returns text language sql stable security definer set search_path = public as $$
  select to_char(t at time zone z, 'FMDy FMDD Mon, FMHH12:MIam') || ' (' || replace(split_part(z, '/', -1), '_', ' ') || ' time)'
  from (select coalesce((select coalesce(tz, device_tz) from profiles where id = u), 'UTC') z) x
$$;

-- A repeating meeting is several rows with the same series: people hear about it once, not once per date.
create or replace function meetings_notify() returns trigger language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if new.starts_at <= now() then return new; end if;
  if tg_op = 'UPDATE' then
    insert into notifications (user_id, body, link)
      select id, 'Meeting moved: "' || new.title || '" is now ' || when_for(id, new.starts_at) || '.', 'team' from profiles where id is distinct from auth.uid() and is_for(id, new.langs, new.roles);
    return new;
  end if;
  if new.series is not null and exists (select 1 from meetings where series = new.series and starts_at < new.starts_at) then return new; end if;
  select count(*) into n from meetings where series = new.series;
  insert into notifications (user_id, body, link)
    select id, 'New meeting: "' || new.title || '", ' || when_for(id, new.starts_at) || case when n > 1 then ', and ' || n - 1 || ' more dates' else '' end || '. Say if you can come.', 'team'
    from profiles where id is distinct from auth.uid() and is_for(id, new.langs, new.roles);
  return new;
end $$;
create trigger meetings_moved after update of starts_at on meetings for each row when (old.starts_at is distinct from new.starts_at) execute function meetings_notify();

-- a moved meeting is reminded about again
create function meetings_reset() returns trigger language plpgsql set search_path = public as $$
begin new.day_sent := false; new.hour_sent := false; return new; end $$;
create trigger meetings_reset before update of starts_at on meetings for each row when (old.starts_at is distinct from new.starts_at) execute function meetings_reset();

create function meetings_cancelled() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, body, link)
    select p.id, 'Meeting cancelled: "' || g.title || '", ' || when_for(p.id, g.starts_at) || case when g.n > 1 then ', and the ' || g.n - 1 || ' after it' else '' end || '.', 'team'
    from (select distinct on (coalesce(series::text, id::text)) *, count(*) over (partition by coalesce(series::text, id::text)) n from gone where starts_at > now()
          order by coalesce(series::text, id::text), starts_at) g
    join profiles p on p.id is distinct from auth.uid() and is_for(p.id, g.langs, g.roles);
  return null;
end $$;
create trigger meetings_cancelled after delete on meetings referencing old table as gone for each statement execute function meetings_cancelled();

create or replace function remind_meetings() returns void language plpgsql security definer set search_path = public as $$
declare m meetings;
begin
  for m in update meetings set day_sent = true where not day_sent and starts_at between now() + interval '23 hours' and now() + interval '24 hours' returning * loop
    insert into notifications (user_id, body, link)
      select p.id, 'Meeting tomorrow: "' || m.title || '", ' || when_for(p.id, m.starts_at) || '.', 'team'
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

create or replace function sort_notification() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.kind := case
    when new.body ~ '^(New date poll|New meeting|Meeting moved|Meeting cancelled): ' then 'team'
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

-- ---------- announcements can be corrected or removed ----------
create policy "correct" on announcements for update to authenticated using (has_perm('announce')) with check (has_perm('announce'));
create policy "remove" on announcements for delete to authenticated using (has_perm('announce'));
revoke update on announcements from authenticated;
grant update (body, langs, roles) on announcements to authenticated;   -- not who posted it

-- ---------- a text added by mistake ----------
-- Only texts added in the dashboard that nobody translated: the spreadsheet would bring its own texts back.
create function delete_text(t bigint) returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('english') then raise exception 'You cannot delete texts'; end if;
  if exists (select 1 from texts where id = t and (source_key is not null or kind <> 'source')) then raise exception 'This text comes from the spreadsheet. Remove it there, or the next import brings it back'; end if;
  if exists (select 1 from segment_translations st join segments s on s.id = st.segment_id where s.text_id = t and trim(st.body) <> '') then raise exception 'This text already has translations, so it cannot be deleted'; end if;
  delete from texts where id = t;
end $$;

-- ---------- one translator per text ----------
-- Whoever starts a text has it. Nobody else can save over them until they give it back or an organiser reassigns it.
create function claim_job(t bigint, l text) returns void language plpgsql security definer set search_path = public as $$
declare j jobs;
begin
  if not (has_perm('translate') and has_lang(l)) then raise exception 'You cannot translate into this language'; end if;
  j := job_for(t, l);
  if j.status not in ('todo', 'translating', 'outdated') then raise exception 'This text is already being checked'; end if;
  update jobs set assignee = auth.uid(), updated_at = now() where id = j.id and (assignee is null or assignee = auth.uid());
  if not found then raise exception '% is already working on this text', (select p.name from jobs x join profiles p on p.id = x.assignee where x.id = j.id); end if;
end $$;
create function release_job(t bigint, l text) returns void language sql security definer set search_path = public as $$
  update jobs set assignee = null, due = null, updated_at = now() where text_id = t and lang = l and assignee = auth.uid() and status in ('todo', 'translating', 'outdated')
$$;

create or replace function save_translation(t bigint, l text, parts jsonb) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; p jsonb;
begin
  if not (has_perm('translate') and has_lang(l)) then raise exception 'You cannot translate into this language'; end if;
  j := job_for(t, l);
  if j.status not in ('todo', 'translating', 'outdated') then raise exception 'This translation is being checked and cannot be edited now'; end if;
  perform claim_job(t, l);
  for p in select * from jsonb_array_elements(parts) loop
    insert into segment_translations (segment_id, lang, body, source_body, updated_by)
    select s.id, l, p->>'body', s.body, auth.uid() from segments s where s.id = (p->>'segment_id')::bigint and s.text_id = t
    on conflict (segment_id, lang) do update set body = excluded.body, source_body = excluded.source_body, updated_by = excluded.updated_by, updated_at = now()
      where segment_translations.body is distinct from excluded.body or segment_translations.source_body is distinct from excluded.source_body;
  end loop;
  update jobs set status = case when status = 'todo' then 'translating' else status end, translated_by = auth.uid(), updated_at = now() where id = j.id;
end $$;

-- ---------- someone leaves ----------
-- Their name stays on the work they did. Give them a role again to let them back in.
create function remove_access(person uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('accounts') then raise exception 'Only admins can remove access'; end if;
  if person = auth.uid() then raise exception 'You cannot remove your own access'; end if;
  delete from user_roles where user_id = person;
  delete from user_langs where user_id = person;
  delete from push_subscriptions where user_id = person;
  delete from availability where user_id = person;
  update jobs set assignee = null where assignee = person and status in ('todo', 'translating', 'outdated');
  delete from auth.sessions where user_id = person;
end $$;

-- ---------- pages that break ----------
create table client_errors (id bigint generated always as identity primary key, user_id uuid references profiles on delete cascade default auth.uid(),
  page text not null, message text not null, created_at timestamptz not null default now());
alter table client_errors enable row level security;
revoke all on client_errors from anon, authenticated;
grant select on client_errors to authenticated;
create policy "admins read" on client_errors for select to authenticated using (has_perm('accounts'));
-- At most 20 an hour from one person; admins get one notification a week for the same problem.
create function report_error(page text, message text) returns void language plpgsql security definer set search_path = public as $$
declare m text := left(coalesce(message, ''), 400); pg text := left(coalesce(page, ''), 80);
begin
  if not is_member() or m = '' or (select count(*) from client_errors e where e.user_id = auth.uid() and e.created_at > now() - interval '1 hour') >= 20 then return; end if;
  if not exists (select 1 from client_errors e where e.message = m and e.created_at > now() - interval '7 days') then
    insert into notifications (user_id, body, link)
      select distinct ur.user_id, 'Something broke for ' || (select name from profiles where id = auth.uid()) || ' on the page "' || pg || '". The details are in the Activity log.', 'log'
      from user_roles ur join role_perms rp on rp.role = ur.role and rp.perm = 'accounts';
  end if;
  insert into client_errors (page, message) values (pg, m);
  delete from client_errors e where e.created_at < now() - interval '90 days';
end $$;

-- "[...]" and other pieces without words are not a sentence that was translated differently
create or replace function clashes(t bigint, l text) returns table (segment_id bigint, other text, title text) language sql stable security definer set search_path = public as $$
  select s.id, ot.body, x.title from segments s
    join segment_translations st on st.segment_id = s.id and st.lang = l
    join segments o on o.body = s.body and o.id <> s.id
    join segment_translations ot on ot.segment_id = o.id and ot.lang = l and trim(ot.body) <> '' and ot.body <> st.body
    join texts x on x.id = o.text_id
  where s.text_id = t and s.body ~ '[[:alpha:]]{2}' and trim(st.body) <> '' and is_member()
$$;

revoke execute on function set_device_tz(text), delete_text(bigint), claim_job(bigint, text), release_job(bigint, text), remove_access(uuid), report_error(text, text) from anon, public;
grant execute on function set_device_tz(text), delete_text(bigint), claim_job(bigint, text), release_job(bigint, text), remove_access(uuid), report_error(text, text) to authenticated;
revoke execute on function when_for(uuid, timestamptz), meetings_reset(), meetings_cancelled(), meetings_notify(), remind_meetings(), sort_notification() from anon, public, authenticated;
