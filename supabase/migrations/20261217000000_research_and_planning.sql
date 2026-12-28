-- Manuscripts, sets of texts, main/possible languages, translating the website wording with a goal,
-- meeting replies, website feedback, motifs linked to real texts with composition dates, Bible versions.

-- ---------- languages people work in: main, or only possibly ----------
-- A possible language is noted, but gives no right to translate or check until it becomes main.
alter table user_langs add column level text not null default 'main' check (level in ('main', 'possible'));
create or replace function has_lang(l text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_langs where user_id = auth.uid() and lang = l and level = 'main')
$$;
create or replace function notify_perm(p text, l text, msg text, lnk text) returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, body, link)
  select distinct ur.user_id, msg, lnk from user_roles ur join role_perms rp on rp.role = ur.role
  where rp.perm = p and ur.user_id is distinct from auth.uid()
    and (l is null or exists (select 1 from user_langs ul where ul.user_id = ur.user_id and ul.lang = l and ul.level = 'main'))
$$;
create or replace function segments_changed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.body is not distinct from old.body then return new; end if;
  update texts set version = version + 1, updated_at = now() where id = coalesce(new.text_id, old.text_id);
  update jobs set status = 'outdated', updated_at = now() where text_id = coalesce(new.text_id, old.text_id) and status <> 'todo' and status <> 'outdated';
  insert into notifications (user_id, body, link)
  select distinct ul.user_id, 'The English changed for "' || t.title || '". Please update the translation.', 'job/' || j.id
  from jobs j join texts t on t.id = j.text_id join user_langs ul on ul.lang = j.lang and ul.level = 'main'
  join user_roles ur on ur.user_id = ul.user_id join role_perms rp on rp.role = ur.role and rp.perm = 'translate'
  where j.text_id = coalesce(new.text_id, old.text_id) and j.status = 'outdated' and ul.user_id is distinct from auth.uid();
  return new;
end $$;

drop function create_account(text, text, text, text[], text[]);
create function create_account(email text, password text, name text, roles text[], langs text[], maybe text[] default '{}') returns uuid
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
  insert into user_langs (user_id, lang, level) select uid, unnest(langs), 'main';
  insert into user_langs (user_id, lang, level) select uid, x, 'possible' from unnest(maybe) x where x <> all (langs);
  return uid;
end $$;

-- ---------- texts: composition date, and website wording ----------
-- kind 'site' texts hold the website's own wording (topic names, focus point titles, significance notes),
-- one per topic or focus point (site_ref 'topic:<id>' / 'fp:<id>'), so they go through the same
-- translate -> two proofreads -> two website checks -> publish workflow as the sources.
alter table texts
  add column kind text not null default 'source' check (kind in ('source', 'site')),
  add column site_ref text unique,
  add column composed_label text not null default '',   -- as written, e.g. "ca. 4th to 5th century AD"
  add column composed_year int;                         -- for sorting and timelines; negative = BC
alter table segments add column label text not null default '';   -- what a website-wording section is, e.g. "Focus point title"

-- ---------- manuscripts ----------
create table manuscripts (
  id bigint generated always as identity primary key,
  name text not null check (length(trim(name)) > 0),
  shelf_mark text not null default '',
  library text not null default '',
  language text not null default '',
  date_label text not null default '',
  dating text not null default 'unknown' check (dating in ('unknown', 'needs', 'possible', 'pre', 'post')),
  copy_of bigint references manuscripts on delete set null,
  translate_this boolean not null default false,       -- the version our translations are made from
  text_id bigint references texts on delete set null,  -- the text in the database it belongs to
  notes text not null default '',
  updated_at timestamptz not null default now()
);

-- ---------- sets of texts sent out together ----------
create table text_sets (
  id bigint generated always as identity primary key,
  name text not null check (length(trim(name)) > 0),
  status text not null default 'preparing' check (status in ('preparing', 'waiting', 'sent', 'done')),
  waiting_on text not null default '',
  due date,
  created_at timestamptz not null default now()
);
create table text_set_items (set_id bigint references text_sets on delete cascade, text_id bigint references texts on delete cascade, primary key (set_id, text_id));

-- ---------- the website goal: which languages, by when ----------
alter table languages add column on_website boolean not null default false;
create table settings (key text primary key, value jsonb not null);

-- ---------- meetings: who is coming ----------
create table meeting_replies (
  meeting_id bigint references meetings on delete cascade,
  user_id uuid references profiles on delete cascade default auth.uid(),
  coming boolean not null,
  primary key (meeting_id, user_id)
);

-- ---------- tickets about a page of the website ----------
alter table tickets add column focus_point_id bigint references focus_points on delete set null;

-- ---------- motifs and alternative traditions, marked against real texts ----------
drop table motif_marks; drop table motif_sources;
alter table motifs add column kind text not null default 'motif' check (kind in ('motif', 'tradition')), add column notes text not null default '';
create table motif_texts (text_id bigint primary key references texts on delete cascade, position int not null default 0);   -- the tracker's columns
create table motif_marks (motif_id bigint references motifs on delete cascade, text_id bigint references texts on delete cascade, present boolean not null, primary key (motif_id, text_id));

-- ---------- Bible versions used for each language ----------
create table bible_versions (
  lang text primary key references languages on delete cascade,
  name text not null default '',
  year text not null default '',
  copyright text not null default '',          -- shown on the website word for word
  permission text not null default 'unknown' check (permission in ('unknown', 'asked', 'granted', 'refused', 'public')),
  online text not null default 'unknown' check (online in ('unknown', 'yes', 'no')),
  format text not null default '',
  link text not null default '',
  checker uuid references profiles on delete set null,
  notes text not null default '',
  updated_at timestamptz not null default now()
);

-- ---------- access ----------
do $$ declare t text; begin
  foreach t in array array['manuscripts','text_sets','text_set_items','settings','meeting_replies','motif_texts','motif_marks','bible_versions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy "read" on %I for select to authenticated using (is_member())', t);
  end loop;
end $$;
create policy "edit" on manuscripts for all to authenticated using (has_perm('english')) with check (has_perm('english'));
create policy "edit" on text_sets for all to authenticated using (has_perm('assign')) with check (has_perm('assign'));
create policy "edit" on text_set_items for all to authenticated using (has_perm('assign')) with check (has_perm('assign'));
create policy "edit" on settings for all to authenticated using (has_perm('languages')) with check (has_perm('languages'));
create policy "own" on meeting_replies for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid() and is_member());
create policy "edit" on motif_texts for all to authenticated using (has_perm('motifEdit')) with check (has_perm('motifEdit'));
create policy "edit" on motif_marks for all to authenticated using (has_perm('motifEdit')) with check (has_perm('motifEdit'));
-- whoever checks a language's Bible (often the web team) can update that row
create policy "edit" on bible_versions for all to authenticated using (has_perm('languages') or checker = auth.uid()) with check (has_perm('languages') or checker = auth.uid());

revoke execute on function create_account(text, text, text, text[], text[], text[]) from anon, authenticated, public;
grant execute on function create_account(text, text, text, text[], text[], text[]) to authenticated;
