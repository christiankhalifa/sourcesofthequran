-- Suggested edits, @mentions, unpublish, away dates, clashes between translations, and the monthly report.

-- ---------- suggest an edit ----------
-- A comment on a section can carry proposed wording. Accepting it replaces the section's translation
-- (the old one stays in the versions) and marks the comment sorted.
alter table job_comments add column proposal text, add column accepted boolean not null default false;
create function accept_proposal(comment bigint) returns void language plpgsql security definer set search_path = public as $$
declare c job_comments; j jobs; s segments;
begin
  select * into c from job_comments where id = comment for update;
  select * into j from jobs where id = c.job_id;
  if c.id is null or c.segment_id is null or coalesce(trim(c.proposal), '') = '' then raise exception 'There is no suggested wording here'; end if;
  if not (has_perm('translate') and has_lang(j.lang)) then raise exception 'Only translators of this language can accept a suggestion'; end if;
  if c.author = auth.uid() then raise exception 'Someone else has to accept your suggestion'; end if;
  if c.sorted_by is not null then raise exception 'This suggestion was already dealt with'; end if;
  if j.status = 'live' then raise exception 'This text is published. Take it off the website first'; end if;
  select * into s from segments where id = c.segment_id;
  insert into segment_translations (segment_id, lang, body, source_body, updated_by) values (s.id, j.lang, c.proposal, s.body, auth.uid())
    on conflict (segment_id, lang) do update set body = excluded.body, updated_by = excluded.updated_by, updated_at = now();
  update job_comments set sorted_by = auth.uid(), accepted = true where id = comment;
  perform notify_user(c.author, 'Your suggested wording was accepted', 'job/' || j.id);
end $$;

-- ---------- @mentions ----------
create function notify_mentions() returns trigger language plpgsql security definer set search_path = public as $$
declare u record; lnk text; what text;
begin
  if tg_table_name = 'job_comments' then lnk := 'job/' || new.job_id; what := 'a comment'; else lnk := 'ticket/' || new.ticket_id; what := 'a ticket'; end if;
  for u in select id from profiles p where new.body ~* ('@' || regexp_replace(p.name, '([^[:alnum:] ])', '\\\1', 'g') || '($|[^[:alnum:]])') loop
    perform notify_user(u.id, (select name from profiles where id = new.author) || ' mentioned you in ' || what, lnk);
  end loop;
  return null;
end $$;
create trigger notify_mentions after insert on job_comments for each row execute function notify_mentions();
create trigger notify_mentions after insert on ticket_comments for each row execute function notify_mentions();

-- ---------- unpublish ----------
create function unpublish_job(job bigint) returns void language plpgsql security definer set search_path = public as $$
declare j jobs; ttl text;
begin
  if not has_perm('publish') then raise exception 'You cannot publish'; end if;
  select * into j from jobs where id = job for update;
  if j.status <> 'live' then raise exception 'This text is not on the website'; end if;
  update jobs set status = 'approved', updated_at = now() where id = job;
  select title into ttl from texts where id = j.text_id;
  perform log_activity('took "' || ttl || '" (' || j.lang || ') off the website');
end $$;

-- ---------- away dates ----------
create table away (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references profiles on delete cascade,
  from_day date not null, to_day date not null, note text not null default '',
  check (to_day >= from_day)
);
alter table away enable row level security;
create policy "read" on away for select to authenticated using (is_member());
create policy "own" on away for all to authenticated using (user_id = auth.uid() and is_member()) with check (user_id = auth.uid() and is_member());
grant select, insert, update, delete on away to authenticated;

-- ---------- the same English translated differently ----------
-- For each section of a text: other sections with exactly the same English whose translation differs.
create function clashes(t bigint, l text) returns table (segment_id bigint, other text, title text) language sql stable security definer set search_path = public as $$
  select s.id, ot.body, x.title from segments s
    join segment_translations st on st.segment_id = s.id and st.lang = l
    join segments o on o.body = s.body and o.id <> s.id
    join segment_translations ot on ot.segment_id = o.id and ot.lang = l and trim(ot.body) <> '' and ot.body <> st.body
    join texts x on x.id = o.text_id
  where s.text_id = t and trim(st.body) <> '' and is_member()
$$;

-- ---------- the month in numbers, for board meetings ----------
create function month_report(m date) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a date := date_trunc('month', m)::date; b date := (date_trunc('month', m) + interval '1 month')::date;
begin
  if not has_perm('overview') then raise exception 'You cannot see reports'; end if;
  return jsonb_build_object(
    'sent', (select count(*) from activity where created_at >= a and created_at < b and body like 'sent "%proofreading'),
    'checks', (select count(*) from activity where created_at >= a and created_at < b and body like 'approved %'),
    'published', (select count(*) from activity where created_at >= a and created_at < b and body like 'published "%'),
    'tickets_opened', (select count(*) from tickets where created_at >= a and created_at < b),
    'tickets_open', (select count(*) from tickets where status <> 'done'),
    'active', (select count(distinct actor) from activity where created_at >= a and created_at < b),
    'by_lang', coalesce((select jsonb_object_agg(lang, n) from (select substring(body from '\(([a-z]+)\)[^(]*$') lang, count(*) n from activity
      where created_at >= a and created_at < b and (body like 'sent "%proofreading' or body like 'approved %' or body like 'published "%') group by 1) x where lang is not null), '{}'));
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on function published_languages(), published(text) to anon;
revoke execute on function notify_mentions() from authenticated;
grant execute on function accept_proposal(bigint), unpublish_job(bigint), clashes(bigint, text), month_report(date) to authenticated;
