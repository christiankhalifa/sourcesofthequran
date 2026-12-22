-- The account page: change your own name, see your own numbers and what you did lately.
create function set_my_name(new_name text, new_initials text) returns void language plpgsql security definer set search_path = public as $$
begin
  if length(trim(coalesce(new_name, ''))) < 2 then raise exception 'Please write your name'; end if;
  update profiles set name = left(trim(new_name), 60), initials = upper(left(trim(coalesce(new_initials, '')), 3)) where id = auth.uid();
end $$;
create function my_summary() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'sentences', (select count(distinct (segment_id, lang)) from translation_versions where author = auth.uid()),
    'this_month', (select count(distinct (segment_id, lang)) from translation_versions where author = auth.uid() and created_at >= date_trunc('month', now())),
    'translated', (select count(*) from jobs where translated_by = auth.uid() and status in ('pr1', 'pr2', 'web1', 'web2', 'approved', 'live')),
    'checked', (select count(*) from jobs where auth.uid() in (p1, p2, w1, w2)),
    'since', (select created_at from profiles where id = auth.uid()),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('body', body, 'at', created_at) order by id desc) from (select id, body, created_at from activity where actor = auth.uid() order by id desc limit 8) a), '[]'::jsonb))
$$;
revoke execute on all functions in schema public from anon, public;
grant execute on function published_languages(), published(text), shared_text(uuid) to anon;
grant execute on function set_my_name(text, text), my_summary() to authenticated;
