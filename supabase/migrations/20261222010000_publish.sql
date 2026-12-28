-- Publishing: what the public website may read. Only translations that passed every check and were published
-- ("live") leave the database, and only through these two functions; every table stays closed to the public.
create function published_languages() returns table (code text, name text, rtl boolean) language sql stable security definer set search_path = public as $$
  select l.code, l.name, l.rtl from languages l where exists (select 1 from jobs j where j.lang = l.code and j.status = 'live') order by l.name
$$;
-- texts: source text title -> its translation. wording: a piece of the site's own English -> its translation.
create function published(l text) returns jsonb language sql stable security definer set search_path = public as $$
  with live as (select j.text_id, t.kind, t.title from jobs j join texts t on t.id = j.text_id where j.lang = l and j.status = 'live'),
  parts as (select v.kind, v.title, s.n, s.body en, st.body tr from live v join segments s on s.text_id = v.text_id
    join segment_translations st on st.segment_id = s.id and st.lang = l where trim(st.body) <> '')
  select jsonb_build_object(
    'texts', coalesce((select jsonb_object_agg(title, body) from (select title, string_agg(tr, ' ' order by n) body from parts where kind = 'source' group by title) x), '{}'),
    'wording', coalesce((select jsonb_object_agg(en, tr) from parts where kind = 'site'), '{}'))
$$;
revoke execute on all functions in schema public from anon, public;
grant execute on function published_languages(), published(text) to anon, authenticated;
