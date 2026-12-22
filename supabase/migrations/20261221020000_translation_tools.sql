-- Own passwords, two-step sign-in, translation versions, comments on one section, italics, glossary for
-- everyone, reminders and the weekly summary.

-- ---------- two-step sign-in ----------
-- Once someone has set it up, a password alone gives no access: every rule in the database goes through
-- has_perm(), is_member() or has_lang(), and all three ask for the second step.
create function second_step_ok() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt()->>'aal', '') = 'aal2'
    or not exists (select 1 from auth.mfa_factors where user_id = auth.uid() and status = 'verified')
$$;
create or replace function has_perm(p text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles ur join role_perms rp on rp.role = ur.role where ur.user_id = auth.uid() and rp.perm = p) and second_step_ok()
$$;
create or replace function is_member() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles where user_id = auth.uid()) and second_step_ok()
$$;
create or replace function has_lang(l text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_langs where user_id = auth.uid() and lang = l and level = 'main') and second_step_ok()
$$;
create policy "second step" on profiles as restrictive for update to authenticated using (second_step_ok()) with check (second_step_ok());

-- A lost phone: another admin switches it off for them, and they set it up again.
create function reset_second_step(person uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('accounts') then raise exception 'Only admins can reset two-step sign-in'; end if;
  if person = auth.uid() then raise exception 'Another admin has to do this for you'; end if;
  delete from auth.mfa_factors where user_id = person;
  delete from auth.sessions where user_id = person;
  perform log_activity('reset two-step sign-in for ' || (select name from profiles where id = person));
end $$;
-- Which people have it on, for the People page.
create function second_step_people() returns setof uuid language sql stable security definer set search_path = public as $$
  select distinct user_id from auth.mfa_factors where status = 'verified' and has_perm('accounts')
$$;

-- ---------- passwords ----------
alter table profiles add column own_password boolean not null default false;   -- false while an admin's password is still in use
create or replace function set_password(person uuid, password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not has_perm('accounts') then raise exception 'Only admins can set passwords'; end if;
  perform check_password(password);
  update auth.users set encrypted_password = crypt(password, gen_salt('bf')), updated_at = now() where id = person;
  if not found then raise exception 'No such person'; end if;
  update profiles set own_password = (person = auth.uid()) where id = person;
  delete from auth.sessions where user_id = person and id::text is distinct from auth.jwt()->>'session_id';
end $$;
create function change_my_password(old_password text, new_password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare h text;
begin
  if not second_step_ok() then raise exception 'Finish signing in first'; end if;
  select encrypted_password into h from auth.users where id = auth.uid();
  if h is null or crypt(coalesce(old_password, ''), h) <> h then raise exception 'Your current password is not right'; end if;
  if old_password = new_password then raise exception 'Choose a different password'; end if;
  perform check_password(new_password);
  update auth.users set encrypted_password = crypt(new_password, gen_salt('bf')), updated_at = now() where id = auth.uid();
  update profiles set own_password = true where id = auth.uid();
  delete from auth.sessions where user_id = auth.uid() and id::text is distinct from auth.jwt()->>'session_id';
end $$;

-- ---------- every version of a translation ----------
create table translation_versions (
  id bigint generated always as identity primary key,
  segment_id bigint not null references segments on delete cascade,
  lang text not null references languages on delete cascade,
  body text not null,
  source_body text not null,
  author uuid references profiles on delete set null,
  created_at timestamptz not null default now()
);
create index on translation_versions (segment_id, lang);
alter table translation_versions enable row level security;
create policy "read" on translation_versions for select to authenticated using (is_member());
insert into translation_versions (segment_id, lang, body, source_body, author, created_at)
  select segment_id, lang, body, source_body, updated_by, updated_at from segment_translations where trim(body) <> '';
create function keep_version() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if trim(new.body) <> '' and (tg_op = 'INSERT' or new.body is distinct from old.body) then
    insert into translation_versions (segment_id, lang, body, source_body, author) values (new.segment_id, new.lang, new.body, new.source_body, new.updated_by);
  end if;
  return null;
end $$;
create trigger keep_version after insert or update on segment_translations for each row execute function keep_version();

-- Saving sends every section of a text. Only the ones that really changed count as written by this person.
create or replace function save_translation(t bigint, l text, parts jsonb) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; p jsonb;
begin
  if not (has_perm('translate') and has_lang(l)) then raise exception 'You cannot translate into this language'; end if;
  j := job_for(t, l);
  if j.status not in ('todo', 'translating', 'outdated') then raise exception 'This translation is being checked and cannot be edited now'; end if;
  for p in select * from jsonb_array_elements(parts) loop
    insert into segment_translations (segment_id, lang, body, source_body, updated_by)
    select s.id, l, p->>'body', s.body, auth.uid() from segments s where s.id = (p->>'segment_id')::bigint and s.text_id = t
    on conflict (segment_id, lang) do update set body = excluded.body, source_body = excluded.source_body, updated_by = excluded.updated_by, updated_at = now()
      where segment_translations.body is distinct from excluded.body or segment_translations.source_body is distinct from excluded.source_body;
  end loop;
  update jobs set status = case when status = 'todo' then 'translating' else status end, translated_by = auth.uid(), updated_at = now() where id = j.id;
end $$;

-- ---------- comments on one section ----------
alter table job_comments add column segment_id bigint references segments on delete set null, add column sorted_by uuid references profiles on delete set null;
create function sort_comment(comment bigint, done boolean) returns void language plpgsql security definer set search_path = public as $$
declare l text;
begin
  select j.lang into l from job_comments c join jobs j on j.id = c.job_id where c.id = comment;
  if l is null or not (has_lang(l) and (has_perm('translate') or has_perm('proofread'))) then raise exception 'Only people working in this language can do that'; end if;
  update job_comments set sorted_by = case when done then auth.uid() end where id = comment;
end $$;
-- The translator and whoever has checked the text so far hear about a new comment.
create function job_comments_notify() returns trigger language plpgsql security definer set search_path = public as $$
declare j jobs; ttl text; u uuid;
begin
  if current_setting('iqp.quiet', true) = '1' then return null; end if;   -- "ask for changes" sends its own message
  select * into j from jobs where id = new.job_id;
  select title into ttl from texts where id = j.text_id;
  for u in select distinct x from unnest(array[j.translated_by, j.assignee, j.p1, j.p2, j.w1, j.w2]) x where x is not null loop
    perform notify_user(u, 'New comment on "' || ttl || '" (' || j.lang || ')', 'job/' || j.id);
  end loop;
  return null;
end $$;
create trigger job_comments_notify after insert on job_comments for each row execute function job_comments_notify();
create or replace function request_changes(job bigint, note text) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; ttl text; open_ones int;
begin
  select * into j from jobs where id = job for update;
  if not found or not (has_perm('proofread') and has_lang(j.lang)) then raise exception 'You cannot proofread this language'; end if;
  if j.status not in ('pr1', 'pr2', 'web1', 'web2') then raise exception 'This text is not waiting for a check'; end if;
  select count(*) into open_ones from job_comments where job_id = job and segment_id is not null and sorted_by is null and author = auth.uid();
  if coalesce(trim(note), '') = '' and open_ones = 0 then raise exception 'Write what needs changing, or comment on a section'; end if;
  if coalesce(trim(note), '') <> '' then
    perform set_config('iqp.quiet', '1', true);
    insert into job_comments (job_id, body) values (job, note);
    perform set_config('iqp.quiet', '', true);
  end if;
  update jobs set status = 'translating', updated_at = now() where id = job;
  select title into ttl from texts where id = j.text_id;
  perform notify_user(j.translated_by, 'Changes were requested on "' || ttl || '"', 'job/' || job);
  perform log_activity('asked for changes on "' || ttl || '" (' || j.lang || ')');
end $$;

-- ---------- italics from the spreadsheet ----------
-- Character ranges [[from, to], ...] into the title or the section's text.
alter table texts add column title_italics jsonb not null default '[]';
alter table segments add column italics jsonb not null default '[]';
-- Editing the English moves the letters, so old ranges would land on the wrong words.
create function drop_italics() returns trigger language plpgsql as $$
begin
  if new.body is distinct from old.body and new.italics = old.italics then new.italics := '[]'; end if;
  return new;
end $$;
create trigger drop_italics before update on segments for each row execute function drop_italics();

-- ---------- glossary ----------
-- Everyone sees the Glossary sheet's terms beside the texts, also people without the Spreadsheets page.
create policy "read glossary" on sheets for select to authenticated using (lower(name) = 'glossary' and is_member());

-- ---------- reminders, once each ----------
create table reminders (key text primary key, created_at timestamptz not null default now());
alter table reminders enable row level security;   -- nobody reads this; only the function below uses it
create function remind_once(k text) returns boolean language plpgsql security definer set search_path = public as $$
begin
  insert into reminders (key) values (k) on conflict do nothing;
  return found;
end $$;
create function send_reminders() returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; today date := (now() at time zone 'Asia/Singapore')::date;
begin
  for r in select j.*, t.title, coalesce(j.assignee, j.translated_by) who from jobs j join texts t on t.id = j.text_id where j.status not in ('approved', 'live') loop
    if r.due is not null and r.who is not null and r.status in ('todo', 'translating', 'outdated') then
      if r.due < today and remind_once('late/' || r.id || '/' || r.due) then
        perform notify_user(r.who, '"' || r.title || '" (' || r.lang || ') was due on ' || to_char(r.due, 'FMDD Mon'), 'job/' || r.id); n := n + 1;
      elsif r.due between today and today + 2 and remind_once('due/' || r.id || '/' || r.due) then
        perform notify_user(r.who, '"' || r.title || '" (' || r.lang || ') is due on ' || to_char(r.due, 'FMDD Mon'), 'job/' || r.id); n := n + 1;
      end if;
    end if;
    if r.updated_at < now() - interval '7 days' and r.status <> 'todo' and remind_once('still/' || r.id || '/' || r.status || '/' || r.updated_at::date) then
      if r.status in ('translating', 'outdated') then perform notify_user(r.who, '"' || r.title || '" (' || r.lang || ') has not moved for a week. Can you carry on with it?', 'job/' || r.id);
      else perform notify_perm('proofread', r.lang, '"' || r.title || '" (' || r.lang || ') has been waiting for a check for a week', 'job/' || r.id); end if;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

-- ---------- weekly summary ----------
create table summaries (id bigint generated always as identity primary key, week_end date not null unique, data jsonb not null, created_at timestamptz not null default now());
alter table summaries enable row level security;
create policy "read" on summaries for select to authenticated using (has_perm('overview'));
-- What happened in the 7 days up to now. The counts come from the activity log, which only the workflow writes to.
create function summary_data() returns jsonb language sql stable security definer set search_path = public as $$
  with a as (select * from activity where created_at > now() - interval '7 days'),
  open_jobs as (select j.*, t.title from jobs j join texts t on t.id = j.text_id where j.status not in ('todo', 'approved', 'live'))
  select jsonb_build_object(
    'sent', (select count(*) from a where body like 'sent "%proofreading'),
    'checks', (select count(*) from a where body like 'approved %'),
    'published', (select count(*) from a where body like 'published "%'),
    'tickets', (select count(*) from tickets where created_at > now() - interval '7 days'),
    'people', coalesce((select jsonb_agg(x order by x->>'n' desc, x->>'name') from (
      select jsonb_build_object('name', p.name, 'n', count(*)) x from a join profiles p on p.id = a.actor
      where a.body like 'sent "%proofreading' or a.body like 'approved %' group by p.name) y), '[]'),
    'late', coalesce((select jsonb_agg(jsonb_build_object('job', id, 'title', title, 'lang', lang, 'due', due) order by due) from open_jobs where due < current_date), '[]'),
    'stuck', coalesce((select jsonb_agg(jsonb_build_object('job', id, 'title', title, 'lang', lang, 'status', status, 'days', extract(day from now() - updated_at)::int) order by updated_at) from open_jobs where updated_at < now() - interval '7 days'), '[]'),
    'quiet', coalesce((select jsonb_agg(l.code order by l.name) from languages l where l.on_website
      and not exists (select 1 from jobs j where j.lang = l.code and j.status <> 'todo' and j.updated_at > now() - interval '14 days')), '[]'))
$$;
create function week_so_far() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not has_perm('overview') then raise exception 'You cannot see reports'; end if;
  return summary_data();
end $$;
create function save_summary() returns void language plpgsql security definer set search_path = public as $$
begin
  insert into summaries (week_end, data) values ((now() at time zone 'Asia/Singapore')::date, summary_data()) on conflict (week_end) do nothing;
  if found then
    insert into notifications (user_id, body, link) select distinct user_id, 'The weekly summary is ready', 'reports' from user_roles where role in ('admin', 'head');
  end if;
end $$;

-- 9am in Singapore: reminders every day, the summary on Mondays.
create extension if not exists pg_cron;
select cron.schedule('reminders', '0 1 * * *', 'select public.send_reminders()');
select cron.schedule('weekly-summary', '0 1 * * 1', 'select public.save_summary()');

revoke execute on all functions in schema public from anon, public;
revoke execute on function keep_version(), job_comments_notify(), drop_italics(), remind_once(text), send_reminders(), summary_data(), save_summary(), second_step_ok() from authenticated;
grant execute on function second_step_ok(), change_my_password(text, text), reset_second_step(uuid), second_step_people(), sort_comment(bigint, boolean), week_so_far() to authenticated;
