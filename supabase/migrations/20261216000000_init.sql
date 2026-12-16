-- IQP dashboard schema.
-- Content: topics -> focus points <-> texts (many-to-many, optionally a range of a text's segments).
-- Translation: per segment and language, so a passage shared by several focus points is translated once.
-- Workflow: one job per text and language; it only moves through the functions at the bottom,
-- which enforce the rules (own languages, two different proofreaders, two different website checks).

create extension if not exists pg_trgm;

-- ---------- people, roles, permissions ----------
create table languages (code text primary key, name text not null, rtl boolean not null default false);

create table roles (key text primary key, name text not null);
create table role_perms (role text references roles on delete cascade on update cascade, perm text, primary key (role, perm));

create table profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null,
  initials text not null default '',
  created_at timestamptz not null default now()
);
create table user_roles (user_id uuid references profiles on delete cascade, role text references roles on delete cascade on update cascade, primary key (user_id, role));
create table user_langs (user_id uuid references profiles on delete cascade, lang text references languages on delete cascade, primary key (user_id, lang));

create function has_perm(p text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles ur join role_perms rp on rp.role = ur.role where ur.user_id = auth.uid() and rp.perm = p)
$$;
-- Only people with a role see anything.
create function is_member() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles where user_id = auth.uid())
$$;
create function has_lang(l text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_langs where user_id = auth.uid() and lang = l)
$$;

create function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, name, initials) values (
    new.id,
    coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
    upper(left(regexp_replace(coalesce(new.raw_user_meta_data->>'name', new.email), '(\w)\w*\W*', '\1', 'g'), 2)));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

-- Accounts exist only because an admin made them: sign-up is switched off (config.toml), and these two
-- functions are the only way in. Project addresses only, and the admin sets the password.
create function check_password(pw text) returns void language plpgsql as $$
begin
  if length(coalesce(pw, '')) < 10 then raise exception 'The password must be at least 10 characters'; end if;
end $$;

create function create_account(email text, password text, name text, roles text[], langs text[]) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare uid uuid := gen_random_uuid(); e text := lower(trim(email));
begin
  if not has_perm('accounts') then raise exception 'Only admins can create accounts'; end if;
  if e !~ '^[a-z0-9._%+-]+@intertextualquran\.com$' then raise exception 'Use a project address ending in @intertextualquran.com'; end if;
  if exists (select 1 from auth.users u where u.email = e) then raise exception 'That address already has an account'; end if;
  perform check_password(password);
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', e, crypt(password, gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}', jsonb_build_object('name', name), now(), now(), '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text, 'email', jsonb_build_object('sub', uid::text, 'email', e, 'email_verified', true), now(), now(), now());
  insert into user_roles select uid, unnest(roles);
  insert into user_langs select uid, unnest(langs);
  return uid;
end $$;

create function set_password(person uuid, password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not has_perm('accounts') then raise exception 'Only admins can set passwords'; end if;
  perform check_password(password);
  update auth.users set encrypted_password = crypt(password, gen_salt('bf')), updated_at = now() where id = person;
  if not found then raise exception 'No such person'; end if;
end $$;

-- ---------- content ----------
create table topics (
  id bigint generated always as identity primary key,
  name text not null,
  subtopic text not null default '',
  position int not null default 0,
  unique (name, subtopic)
);
create table focus_points (
  id bigint generated always as identity primary key,
  topic_id bigint not null references topics on delete cascade,
  code text not null default '',          -- F1, F2 ...
  title text not null,                    -- short label
  long_title text not null default '',
  quran_refs text not null default '',
  quran_units text not null default '',
  slug text not null unique,
  legacy jsonb not null default '{}',     -- initials from the Excel translation tracker, by language
  position int not null default 0
);
create table texts (
  id bigint generated always as identity primary key,
  tradition text not null,                -- the spreadsheet sheet it came from
  title text not null,
  version int not null default 1,         -- goes up whenever the English changes
  -- numerical references under each referencing system, e.g. Josephus
  -- [{"system":"Old","ref":"1.7.1"},{"system":"New","ref":"1.155"}]; some works need three
  refs jsonb not null default '[]' check (jsonb_typeof(refs) = 'array'),
  fields jsonb not null default '{}',     -- every other spreadsheet column, by header
  updated_at timestamptz not null default now()
);
create table segments (
  id bigint generated always as identity primary key,
  text_id bigint not null references texts on delete cascade,
  n int not null,
  body text not null,
  unique (text_id, n)
);
create index segments_body_trgm on segments using gin (body gin_trgm_ops);
create table focus_point_texts (
  focus_point_id bigint references focus_points on delete cascade,
  text_id bigint references texts on delete cascade,
  seg_from int,                           -- null = the whole text
  seg_to int,
  fields jsonb not null default '{}',     -- columns that belong to this use of the text
  position int not null default 0,
  primary key (focus_point_id, text_id),
  check (seg_from is null or (seg_to is not null and seg_from <= seg_to))
);

-- ---------- translation ----------
create table segment_translations (
  segment_id bigint references segments on delete cascade,
  lang text references languages on delete cascade,
  body text not null,
  source_body text not null,              -- the English it was translated from
  updated_by uuid references profiles,
  updated_at timestamptz not null default now(),
  primary key (segment_id, lang)
);
create type job_status as enum ('todo', 'translating', 'outdated', 'pr1', 'pr2', 'web1', 'web2', 'approved', 'live');
create table jobs (
  id bigint generated always as identity primary key,
  text_id bigint not null references texts on delete cascade,
  lang text not null references languages on delete cascade,
  status job_status not null default 'todo',
  assignee uuid references profiles,
  due date,
  translated_by uuid references profiles,
  p1 uuid references profiles, p2 uuid references profiles,
  w1 uuid references profiles, w2 uuid references profiles,
  legacy jsonb not null default '{}',     -- initials carried over from the Excel tracker
  updated_at timestamptz not null default now(),
  unique (text_id, lang)
);
create table job_comments (
  id bigint generated always as identity primary key,
  job_id bigint not null references jobs on delete cascade,
  author uuid not null references profiles default auth.uid(),
  body text not null check (length(trim(body)) > 0),
  created_at timestamptz not null default now()
);

-- ---------- team ----------
create table notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references profiles on delete cascade,
  body text not null,
  link text not null default '',
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index on notifications (user_id, read);
create table activity (
  id bigint generated always as identity primary key,
  actor uuid references profiles default auth.uid(),
  body text not null,
  created_at timestamptz not null default now()
);
create table tickets (
  id bigint generated always as identity primary key,
  title text not null check (length(trim(title)) > 0),
  type text not null default 'Feature',
  priority text not null default 'Normal' check (priority in ('Low', 'Normal', 'High')),
  status text not null default 'open' check (status in ('open', 'progress', 'waiting', 'done')),
  body text not null default '',
  author uuid not null references profiles default auth.uid(),
  assignee uuid references profiles,
  job_id bigint references jobs on delete set null,
  created_at timestamptz not null default now()
);
create table ticket_comments (
  id bigint generated always as identity primary key,
  ticket_id bigint not null references tickets on delete cascade,
  author uuid not null references profiles default auth.uid(),
  body text not null check (length(trim(body)) > 0),
  created_at timestamptz not null default now()
);
create table announcements (
  id bigint generated always as identity primary key,
  author uuid not null references profiles default auth.uid(),
  body text not null check (length(trim(body)) > 0),
  created_at timestamptz not null default now()
);
create table meetings (
  id bigint generated always as identity primary key,
  title text not null,
  starts_at timestamptz not null,
  agenda text not null default '',
  created_by uuid references profiles default auth.uid()
);
-- Weekly availability: slot = hour of the week in UTC, Monday 00:00 = 0.
create table availability (user_id uuid references profiles on delete cascade default auth.uid(), slot int check (slot between 0 and 167), primary key (user_id, slot));
create table sheets (
  id bigint generated always as identity primary key,
  name text not null,
  cols jsonb not null default '[]',
  rows jsonb not null default '[]',
  position int not null default 0,
  updated_at timestamptz not null default now()
);
create table motifs (id bigint generated always as identity primary key, name text not null, position int not null default 0);
create table motif_sources (id bigint generated always as identity primary key, name text not null, year int not null, label text not null default '');
create table motif_marks (motif_id bigint references motifs on delete cascade, source_id bigint references motif_sources on delete cascade, present boolean not null, primary key (motif_id, source_id));

-- ---------- helpers ----------
create function log_activity(msg text) returns void language sql security definer set search_path = public as $$
  insert into activity (actor, body) values (auth.uid(), msg)
$$;
-- Everyone (but the actor) who has a permission and, if given, the language.
create function notify_perm(p text, l text, msg text, lnk text) returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, body, link)
  select distinct ur.user_id, msg, lnk from user_roles ur join role_perms rp on rp.role = ur.role
  where rp.perm = p and ur.user_id is distinct from auth.uid()
    and (l is null or exists (select 1 from user_langs ul where ul.user_id = ur.user_id and ul.lang = l))
$$;
create function notify_user(u uuid, msg text, lnk text) returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, body, link) select u, msg, lnk where u is not null and u is distinct from auth.uid()
$$;

-- When the English of a segment changes, every translation of that text needs an update.
create function segments_changed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.body is not distinct from old.body then return new; end if;
  update texts set version = version + 1, updated_at = now() where id = coalesce(new.text_id, old.text_id);
  update jobs set status = 'outdated', updated_at = now() where text_id = coalesce(new.text_id, old.text_id) and status <> 'todo' and status <> 'outdated';
  insert into notifications (user_id, body, link)
  select distinct ul.user_id, 'The English changed for "' || t.title || '". Please update the translation.', 'job/' || j.id
  from jobs j join texts t on t.id = j.text_id join user_langs ul on ul.lang = j.lang
  join user_roles ur on ur.user_id = ul.user_id join role_perms rp on rp.role = ur.role and rp.perm = 'translate'
  where j.text_id = coalesce(new.text_id, old.text_id) and j.status = 'outdated' and ul.user_id is distinct from auth.uid();
  return new;
end $$;
create trigger segments_changed after update or delete on segments for each row execute function segments_changed();

-- Tickets and announcements tell the people concerned.
create function tickets_notify() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.assignee is not null then perform notify_user(new.assignee, 'Ticket #' || new.id || ' was assigned to you: "' || new.title || '"', 'ticket/' || new.id);
    else perform notify_perm('ticketsAll', null, 'New ticket #' || new.id || ': "' || new.title || '"', 'ticket/' || new.id); end if;
  elsif new.assignee is distinct from old.assignee then
    perform notify_user(new.assignee, 'Ticket #' || new.id || ' was assigned to you: "' || new.title || '"', 'ticket/' || new.id);
  elsif new.status is distinct from old.status then
    perform notify_user(new.author, 'Ticket #' || new.id || ' is now ' || replace(new.status, 'progress', 'in progress') || ': "' || new.title || '"', 'ticket/' || new.id);
  end if;
  return new;
end $$;
create trigger tickets_notify after insert or update on tickets for each row execute function tickets_notify();
create function ticket_comments_notify() returns trigger language plpgsql security definer set search_path = public as $$
declare k tickets;
begin
  select * into k from tickets where id = new.ticket_id;
  perform notify_user(k.author, 'New reply on ticket #' || k.id || ': "' || k.title || '"', 'ticket/' || k.id);
  if k.assignee is distinct from k.author then perform notify_user(k.assignee, 'New reply on ticket #' || k.id || ': "' || k.title || '"', 'ticket/' || k.id); end if;
  return new;
end $$;
create trigger ticket_comments_notify after insert on ticket_comments for each row execute function ticket_comments_notify();
create function announcements_notify() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, body, link) select id, 'New announcement: ' || left(new.body, 120), 'team' from profiles where id <> new.author;
  return new;
end $$;
create trigger announcements_notify after insert on announcements for each row execute function announcements_notify();

-- ---------- workflow (the only way jobs change) ----------
create function job_for(t bigint, l text) returns jobs language plpgsql security definer set search_path = public as $$
declare j jobs;
begin
  insert into jobs (text_id, lang) values (t, l) on conflict (text_id, lang) do nothing;
  select * into j from jobs where text_id = t and lang = l;
  return j;
end $$;

create function save_translation(t bigint, l text, parts jsonb) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; p jsonb;
begin
  if not (has_perm('translate') and has_lang(l)) then raise exception 'You cannot translate into this language'; end if;
  j := job_for(t, l);
  if j.status not in ('todo', 'translating', 'outdated') then raise exception 'This translation is being checked and cannot be edited now'; end if;
  for p in select * from jsonb_array_elements(parts) loop
    insert into segment_translations (segment_id, lang, body, source_body, updated_by)
    select s.id, l, p->>'body', s.body, auth.uid() from segments s where s.id = (p->>'segment_id')::bigint and s.text_id = t
    on conflict (segment_id, lang) do update set body = excluded.body, source_body = excluded.source_body, updated_by = excluded.updated_by, updated_at = now();
  end loop;
  update jobs set status = case when status = 'todo' then 'translating' else status end, translated_by = auth.uid(), updated_at = now() where id = j.id;
end $$;

create function submit_job(t bigint, l text) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; missing int; ttl text;
begin
  if not (has_perm('translate') and has_lang(l)) then raise exception 'You cannot translate into this language'; end if;
  j := job_for(t, l);
  if j.status not in ('todo', 'translating', 'outdated') then raise exception 'This translation was already sent'; end if;
  select count(*) into missing from segments s left join segment_translations st on st.segment_id = s.id and st.lang = l
  where s.text_id = t and (st.body is null or trim(st.body) = '' or st.source_body <> s.body);
  if missing > 0 then raise exception '% section(s) still need translating or updating', missing; end if;
  update jobs set status = 'pr1', translated_by = auth.uid(), p1 = null, p2 = null, w1 = null, w2 = null, updated_at = now() where id = j.id;
  select title into ttl from texts where id = t;
  perform notify_perm('proofread', l, '"' || ttl || '" is waiting for proofread 1', 'job/' || j.id);
  perform log_activity('sent "' || ttl || '" (' || l || ') for proofreading');
end $$;

create function approve_job(job bigint) returns job_status language plpgsql security definer set search_path = public as $$
declare j jobs; ttl text; nxt job_status;
begin
  select * into j from jobs where id = job for update;
  if not found then raise exception 'No such job'; end if;
  if not (has_perm('proofread') and has_lang(j.lang)) then raise exception 'You cannot proofread this language'; end if;
  if j.status not in ('pr1', 'pr2', 'web1', 'web2') then raise exception 'This text is not waiting for a check'; end if;
  if j.translated_by = auth.uid() then raise exception 'You translated this text, so someone else has to check it'; end if;
  if j.status = 'pr2' and j.p1 = auth.uid() then raise exception 'You did proofread 1, so a different person has to do proofread 2'; end if;
  if j.status = 'web2' and j.w1 = auth.uid() then raise exception 'You did website check 1, so a different person has to do website check 2'; end if;
  nxt := case j.status when 'pr1' then 'pr2' when 'pr2' then 'web1' when 'web1' then 'web2' else 'approved' end;
  update jobs set status = nxt, updated_at = now(),
    p1 = case when j.status = 'pr1' then auth.uid() else p1 end, p2 = case when j.status = 'pr2' then auth.uid() else p2 end,
    w1 = case when j.status = 'web1' then auth.uid() else w1 end, w2 = case when j.status = 'web2' then auth.uid() else w2 end
  where id = job;
  select title into ttl from texts where id = j.text_id;
  if nxt = 'approved' then perform notify_perm('publish', null, '"' || ttl || '" (' || j.lang || ') is ready to publish', 'job/' || job);
  else perform notify_perm('proofread', j.lang, '"' || ttl || '" is waiting for ' || replace(replace(replace(nxt::text, 'pr', 'proofread '), 'web', 'website check '), '  ', ' '), 'job/' || job);
  end if;
  perform log_activity('approved ' || j.status || ' of "' || ttl || '" (' || j.lang || ')');
  return nxt;
end $$;

create function request_changes(job bigint, note text) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; ttl text;
begin
  select * into j from jobs where id = job for update;
  if not (has_perm('proofread') and has_lang(j.lang)) then raise exception 'You cannot proofread this language'; end if;
  if j.status not in ('pr1', 'pr2', 'web1', 'web2') then raise exception 'This text is not waiting for a check'; end if;
  if coalesce(trim(note), '') = '' then raise exception 'Write what needs changing'; end if;
  insert into job_comments (job_id, body) values (job, note);
  update jobs set status = 'translating', updated_at = now() where id = job;
  select title into ttl from texts where id = j.text_id;
  perform notify_user(j.translated_by, 'Changes were requested on "' || ttl || '"', 'job/' || job);
  perform log_activity('asked for changes on "' || ttl || '" (' || j.lang || ')');
end $$;

create function publish_job(job bigint) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; ttl text;
begin
  if not has_perm('publish') then raise exception 'You cannot publish'; end if;
  select * into j from jobs where id = job for update;
  if j.status <> 'approved' then raise exception 'Only texts that passed every check can be published'; end if;
  update jobs set status = 'live', updated_at = now() where id = job;
  select title into ttl from texts where id = j.text_id;
  perform notify_user(j.translated_by, '"' || ttl || '" is now live', 'job/' || job);
  perform log_activity('published "' || ttl || '" (' || j.lang || ')');
end $$;

create function assign_job(job bigint, who uuid, due_on date) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; ttl text;
begin
  select * into j from jobs where id = job;
  if not (has_perm('assign') and (has_lang(j.lang) or has_perm('overview'))) then raise exception 'You cannot assign this text'; end if;
  update jobs set assignee = who, due = due_on, updated_at = now() where id = job;
  select title into ttl from texts where id = j.text_id;
  perform notify_user(who, '"' || ttl || '" (' || j.lang || ') was assigned to you', 'job/' || job);
end $$;

-- Translations of other segments whose English is the same or close, to copy from.
create function suggestions(seg bigint, l text) returns table (segment_id bigint, english text, translation text, similarity real)
language sql stable security definer set search_path = public as $$
  select o.id, o.body, st.body, similarity(o.body, s.body)
  from segments s join segments o on o.id <> s.id and o.body % s.body
  join segment_translations st on st.segment_id = o.id and st.lang = l and st.source_body = o.body
  where s.id = seg order by similarity(o.body, s.body) desc limit 3
$$;

-- ---------- row level security ----------
do $$ declare t text; begin
  foreach t in array array['languages','roles','role_perms','profiles','user_roles','user_langs','topics','focus_points','texts','segments',
    'focus_point_texts','segment_translations','jobs','job_comments','notifications','activity','tickets','ticket_comments','announcements',
    'meetings','availability','sheets','motifs','motif_sources','motif_marks'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Signed-in team members can read the shared reference and content tables.
create policy "read" on languages for select to authenticated using (is_member());
create policy "read" on roles for select to authenticated using (is_member());
create policy "read" on role_perms for select to authenticated using (is_member());
create policy "read" on profiles for select to authenticated using (is_member());
create policy "read" on user_roles for select to authenticated using (is_member());
create policy "read" on user_langs for select to authenticated using (is_member());
create policy "read" on topics for select to authenticated using (is_member());
create policy "read" on focus_points for select to authenticated using (is_member());
create policy "read" on texts for select to authenticated using (is_member());
create policy "read" on segments for select to authenticated using (is_member());
create policy "read" on focus_point_texts for select to authenticated using (is_member());
create policy "read" on segment_translations for select to authenticated using (is_member());
create policy "read" on jobs for select to authenticated using (is_member());
create policy "read" on job_comments for select to authenticated using (is_member());
create policy "read" on announcements for select to authenticated using (is_member());
create policy "read" on meetings for select to authenticated using (is_member());
create policy "read" on availability for select to authenticated using (is_member());

-- Managing people and roles.
create policy "edit" on languages for all to authenticated using (has_perm('languages')) with check (has_perm('languages'));
create policy "edit" on roles for all to authenticated using (has_perm('roles')) with check (has_perm('roles'));
create policy "edit" on role_perms for all to authenticated using (has_perm('roles') and role <> 'admin') with check (has_perm('roles') and role <> 'admin');
create policy "edit" on user_roles for all to authenticated using (has_perm('roles')) with check (has_perm('roles'));
create policy "edit" on user_langs for all to authenticated using (has_perm('people')) with check (has_perm('people'));
create policy "own name" on profiles for update to authenticated using (id = auth.uid() or has_perm('people')) with check (id = auth.uid() or has_perm('people'));

-- English content.
create policy "edit" on topics for all to authenticated using (has_perm('english')) with check (has_perm('english'));
create policy "edit" on focus_points for all to authenticated using (has_perm('english')) with check (has_perm('english'));
create policy "edit" on texts for all to authenticated using (has_perm('english')) with check (has_perm('english'));
create policy "edit" on segments for all to authenticated using (has_perm('english')) with check (has_perm('english'));
create policy "edit" on focus_point_texts for all to authenticated using (has_perm('english')) with check (has_perm('english'));

-- Comments, notifications, activity.
create policy "write" on job_comments for insert to authenticated with check (author = auth.uid());
create policy "own read" on notifications for select to authenticated using (user_id = auth.uid());
create policy "own update" on notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "read" on activity for select to authenticated using (has_perm('log'));

-- Tickets: everyone with the permission sees their own; managers see all.
create policy "read" on tickets for select to authenticated using (has_perm('ticketsAll') or author = auth.uid() or assignee = auth.uid());
create policy "open" on tickets for insert to authenticated with check (has_perm('tickets') and author = auth.uid() and (assignee is null or has_perm('ticketsAll')));
create policy "update" on tickets for update to authenticated using (has_perm('ticketsAll') or assignee = auth.uid()) with check (has_perm('ticketsAll') or assignee = auth.uid());
create policy "read" on ticket_comments for select to authenticated using (exists (select 1 from tickets t where t.id = ticket_id));
create policy "write" on ticket_comments for insert to authenticated with check (author = auth.uid() and exists (select 1 from tickets t where t.id = ticket_id));

-- Team page.
create policy "post" on announcements for insert to authenticated with check (has_perm('announce') and author = auth.uid());
create policy "edit" on meetings for all to authenticated using (has_perm('announce')) with check (has_perm('announce'));
create policy "own" on availability for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid() and is_member());

-- Spreadsheets and motifs.
create policy "read" on sheets for select to authenticated using (has_perm('sheets'));
create policy "edit" on sheets for all to authenticated using (has_perm('sheetsEdit')) with check (has_perm('sheetsEdit'));
create policy "read" on motifs for select to authenticated using (has_perm('motifs'));
create policy "read" on motif_sources for select to authenticated using (has_perm('motifs'));
create policy "read" on motif_marks for select to authenticated using (has_perm('motifs'));
create policy "edit" on motifs for all to authenticated using (has_perm('motifEdit')) with check (has_perm('motifEdit'));
create policy "edit" on motif_sources for all to authenticated using (has_perm('motifEdit')) with check (has_perm('motifEdit'));
create policy "edit" on motif_marks for all to authenticated using (has_perm('motifEdit')) with check (has_perm('motifEdit'));

-- Workflow functions are callable by signed-in users only; each checks its own rules.
-- (Supabase grants every new function to anon and authenticated by default, so take that back first;
-- the helpers that write notifications and the log stay internal.)
revoke execute on all functions in schema public from anon, authenticated, public;
grant execute on function has_perm(text), has_lang(text), is_member(), save_translation(bigint, text, jsonb), submit_job(bigint, text),
  approve_job(bigint), request_changes(bigint, text), publish_job(bigint), assign_job(bigint, uuid, date), suggestions(bigint, text),
  create_account(text, text, text, text[], text[]), set_password(uuid, text)
  to authenticated;
