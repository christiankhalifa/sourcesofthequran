-- Repeated sentences, approval checklists, a record of English edits, text sizes and per-person numbers.

-- Sections of a text whose exact English is already translated somewhere else in this language.
create function repeats(t bigint, l text) returns table (segment_id bigint, body text, title text) language sql stable security definer set search_path = public as $$
  select distinct on (s.id) s.id, ot.body, x.title from segments s
    join segments o on o.body = s.body and o.id <> s.id
    join segment_translations ot on ot.segment_id = o.id and ot.lang = l and trim(ot.body) <> '' and ot.source_body = o.body
    join texts x on x.id = o.text_id
  where s.text_id = t and is_member()
    and not exists (select 1 from segment_translations st where st.segment_id = s.id and st.lang = l and trim(st.body) <> '')
  order by s.id, ot.updated_at desc
$$;

-- What a proofreader confirms before approving, one line each, per language.
alter table languages add column checklist text not null default '';
create function set_language_checklist(l text, body text) returns void language plpgsql security definer set search_path = public as $$
begin
  if not (has_perm('assign') and has_lang(l)) then raise exception 'Only the people who lead this language can change its checklist'; end if;
  update languages set checklist = coalesce(trim(body), '') where code = l;
  perform log_activity('changed the approval checklist for ' || (select name from languages where code = l));
end $$;

-- Every change to the English made in the dashboard, so it can be copied back into the spreadsheet.
-- Imports from the spreadsheet are not recorded: they run without a signed-in person.
create table english_edits (
  id bigint generated always as identity primary key,
  text_id bigint not null references texts on delete cascade,
  n int not null, old_body text, new_body text,
  author uuid references profiles on delete set null,
  created_at timestamptz not null default now(),
  copied boolean not null default false
);
alter table english_edits enable row level security;
create policy "read" on english_edits for select to authenticated using (has_perm('english') or has_perm('overview'));
create policy "tick" on english_edits for update to authenticated using (has_perm('english')) with check (has_perm('english'));
grant select, update (copied) on english_edits to authenticated;
create function record_english_edit() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return null; end if;
  if tg_op = 'UPDATE' and new.body is not distinct from old.body then return null; end if;
  if (select kind from texts where id = coalesce(new.text_id, old.text_id)) is distinct from 'source' then return null; end if;
  insert into english_edits (text_id, n, old_body, new_body, author)
    values (coalesce(new.text_id, old.text_id), abs(coalesce(new.n, old.n)), case when tg_op <> 'INSERT' then old.body end, case when tg_op <> 'DELETE' then new.body end, auth.uid());
  return null;
end $$;
create trigger record_english_edit after insert or update or delete on segments for each row execute function record_english_edit();

-- How long each text is, for planning a set.
create function text_sizes() returns table (text_id bigint, sentences int, words int) language sql stable security definer set search_path = public as $$
  select s.text_id, count(*)::int, coalesce(sum(array_length(regexp_split_to_array(trim(s.body), '\s+'), 1)), 0)::int from segments s where is_member() group by 1
$$;

-- Sentences each person has translated, in total and this month.
create function person_stats() returns table (person uuid, sentences int, this_month int) language plpgsql stable security definer set search_path = public as $$
begin
  if not has_perm('overview') then raise exception 'You cannot see reports'; end if;
  return query select v.author, count(distinct (v.segment_id, v.lang))::int,
    count(distinct (v.segment_id, v.lang)) filter (where v.created_at >= date_trunc('month', now()))::int
    from translation_versions v where v.author is not null group by 1;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on function published_languages(), published(text) to anon;
revoke execute on function record_english_edit() from authenticated;
grant execute on function repeats(bigint, text), set_language_checklist(text, text), text_sizes(), person_stats() to authenticated;
