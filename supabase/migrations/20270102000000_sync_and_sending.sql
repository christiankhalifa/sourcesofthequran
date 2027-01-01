-- The spreadsheet syncs by itself, and texts reach translators only when an organiser sends them out.

-- ---------- sending out ----------
alter table jobs add column sent_at timestamptz;   -- empty: held, translators do not see it
update jobs set sent_at = updated_at;              -- work that already exists goes on as before
alter table texts add column created_at timestamptz;   -- empty for texts from before this existed
alter table texts alter column created_at set default now();
alter table texts add column left_sheet_at timestamptz;   -- when it disappeared from the spreadsheet

-- Sends texts to one person, or to everyone who translates into the language when "who" is empty.
-- Texts someone else already has are left with them unless "take" is set. Returns how many went out.
create function send_out(texts bigint[], l text, who uuid, due_on date, take boolean default false) returns int language plpgsql security definer set search_path = public as $$
declare ids bigint[]; n int; lname text; one text; msg text;
begin
  if not (has_perm('assign') and (has_lang(l) or has_perm('overview'))) then raise exception 'You cannot send out texts in this language'; end if;
  select name into lname from languages where code = l;
  if lname is null then raise exception 'No such language'; end if;
  if who is not null and not exists (select 1 from user_langs ul join user_roles ur on ur.user_id = ul.user_id join role_perms rp on rp.role = ur.role and rp.perm = 'translate' where ul.user_id = who and ul.lang = l and ul.level = 'main') then
    raise exception '% does not translate into %', coalesce((select name from profiles where id = who), 'This person'), lname; end if;
  insert into jobs (text_id, lang) select distinct x, l from unnest(send_out.texts) x where exists (select 1 from segments s where s.text_id = x) on conflict (text_id, lang) do nothing;
  with went as (
    update jobs j set sent_at = coalesce(j.sent_at, now()), assignee = coalesce(who, j.assignee), due = coalesce(due_on, j.due), updated_at = now()
    where j.text_id = any(send_out.texts) and j.lang = l and (take or j.status in ('todo', 'translating', 'outdated')) and (take or j.assignee is null or who is null or j.assignee = who)
      and exists (select 1 from segments s where s.text_id = j.text_id)
    returning j.id)
  select array_agg(id) into ids from went;
  n := coalesce(cardinality(ids), 0);
  if n = 0 then return 0; end if;
  select t.title into one from jobs j join texts t on t.id = j.text_id where j.id = ids[1];
  if who is not null then
    perform notify_user(who, case when n = 1 then '"' || one || '" (' || lname || ') was assigned to you' else n || ' texts (' || lname || ') were assigned to you' end, case when n = 1 then 'job/' || ids[1] else 'mine' end);
  else
    perform notify_perm('translate', l, case when n = 1 then '"' || one || '" is ready to translate into ' || lname else n || ' texts are ready to translate into ' || lname end, 'translate');
  end if;
  perform log_activity('sent out ' || case when n = 1 then '"' || one || '"' else n || ' texts' end || ' (' || lname || ')' || coalesce(' to ' || (select name from profiles where id = who), ''));
  return n;
end $$;

-- Takes back a text nobody has started, for example one sent by mistake.
create function hold_back(job bigint) returns void language plpgsql security definer set search_path = public as $$
declare j jobs;
begin
  select * into j from jobs where id = job;
  if j.id is null or not (has_perm('assign') and (has_lang(j.lang) or has_perm('overview'))) then raise exception 'You cannot take back this text'; end if;
  if j.status <> 'todo' then raise exception 'Someone has already started on this text'; end if;
  update jobs set sent_at = null, assignee = null, due = null, updated_at = now() where id = job;
end $$;

-- Translators can only start on texts that were sent out. Organisers who translate send it out by starting.
create or replace function claim_job(t bigint, l text) returns void language plpgsql security definer set search_path = public as $$
declare j jobs;
begin
  if not (has_perm('translate') and has_lang(l)) then raise exception 'You cannot translate into this language'; end if;
  j := job_for(t, l);
  if j.status not in ('todo', 'translating', 'outdated') then raise exception 'This text is already being checked'; end if;
  if j.sent_at is null and not has_perm('assign') then raise exception 'This text has not been sent out yet'; end if;
  update jobs set assignee = auth.uid(), sent_at = coalesce(sent_at, now()), updated_at = now() where id = j.id and (assignee is null or assignee = auth.uid());
  if not found then raise exception '% is already working on this text', (select p.name from jobs x join profiles p on p.id = x.assignee where x.id = j.id); end if;
end $$;
create or replace function assign_job(job bigint, who uuid, due_on date) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; ttl text;
begin
  select * into j from jobs where id = job;
  if not (has_perm('assign') and (has_lang(j.lang) or has_perm('overview'))) then raise exception 'You cannot assign this text'; end if;
  update jobs set assignee = who, due = due_on, sent_at = coalesce(sent_at, now()), updated_at = now() where id = job;
  select title into ttl from texts where id = j.text_id;
  perform notify_user(who, '"' || ttl || '" (' || j.lang || ') was assigned to you', 'job/' || job);
end $$;

create or replace function sort_notification() returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.kind := case
    when new.body ~ '^(New date poll|New meeting|Meeting moved|Meeting cancelled): ' then 'team'
    when new.body ~ '^Meeting (tomorrow|soon): ' then 'reminders'
    when new.body like '%mentioned you%' then 'mentions'
    when new.link like 'ticket/%' then 'tickets'
    when new.link = 'control' then 'team'
    when new.body ~ '(was due on|is due on|has not moved for a week|for a week)' then 'reminders'
    when new.body like '%assigned to you%' or new.body like '%ready to translate into%' then 'assign'
    when new.body ~ '(is waiting for|is ready to publish)' then 'checks'
    when new.body ~ '^(New announcement|The weekly summary)' then 'team'
    else 'mine' end;
  if exists (select 1 from profiles where id = new.user_id and new.kind = any(muted)) then return null; end if;
  return new;
end $$;

-- ---------- the spreadsheet sync ----------
create table sheet_syncs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  status text not null check (status in ('ok', 'held', 'failed')),
  by_hand boolean not null default false,
  message text not null default '',
  changes jsonb not null default '{}'
);
create table sheet_sync_state (
  id boolean primary key default true check (id),
  checked_at timestamptz,          -- the last time the spreadsheet was read, whatever came of it
  wanted_at timestamptz,           -- an admin pressed "Sync now"
  anyway boolean not null default false,   -- load it even though a lot is missing
  problem text,                    -- why the last one was not loaded
  told_at timestamptz              -- admins were told that it stopped
);
insert into sheet_sync_state default values;
alter table sheet_syncs enable row level security;
alter table sheet_sync_state enable row level security;
revoke all on sheet_syncs, sheet_sync_state from anon, authenticated;
grant select on sheet_syncs, sheet_sync_state to authenticated;
create policy "admins read" on sheet_syncs for select to authenticated using (has_perm('accounts'));
create policy "admins read" on sheet_sync_state for select to authenticated using (has_perm('accounts'));
alter publication supabase_realtime add table sheet_sync_state;

create function sync_now(anyway boolean default false) returns void language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('accounts') then raise exception 'Only admins can sync the spreadsheet'; end if;
  update sheet_sync_state s set wanted_at = now(), anyway = sync_now.anyway where s.id;
  perform log_activity('asked for a spreadsheet sync' || case when anyway then ', even though a lot is missing from it' else '' end);
end $$;

-- If the spreadsheet has not been read for three hours, something outside is broken: tell the admins once.
create function sync_watch() returns void language plpgsql security definer set search_path = public as $$
begin
  update sheet_sync_state set told_at = now() where told_at is null and checked_at < now() - interval '3 hours';
  if found then perform notify_perm('accounts', null, 'The spreadsheet sync has stopped. New texts are not coming in.', 'control'); end if;
  delete from sheet_syncs where at < now() - interval '1 year';
end $$;
select cron.schedule('sheet-sync-watch', '20 * * * *', 'select public.sync_watch()');

revoke execute on function send_out(bigint[], text, uuid, date, boolean), hold_back(bigint), sync_now(boolean), sync_watch() from anon, authenticated, public;
grant execute on function send_out(bigint[], text, uuid, date, boolean), hold_back(bigint), sync_now(boolean) to authenticated;
