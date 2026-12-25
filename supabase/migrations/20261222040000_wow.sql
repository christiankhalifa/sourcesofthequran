-- The team map, the prayer list and read-only links for people outside the team.

-- Where each person is, to the country (and a city if they want). Shown to the team on the map.
alter table profiles add column country text not null default '', add column city text not null default '';
create function set_place(person uuid, country text, city text) returns void language plpgsql security definer set search_path = public as $$
begin
  if not (person = auth.uid() or has_perm('accounts')) then raise exception 'You can only set your own place'; end if;
  update profiles set country = left(coalesce(trim(set_place.country), ''), 80), city = left(coalesce(trim(set_place.city), ''), 80) where id = person;
end $$;

-- Prayer needs and answered prayers for the team.
create table prayer (
  id bigint generated always as identity primary key,
  body text not null check (length(trim(body)) between 1 and 600),
  answered boolean not null default false,
  author uuid default auth.uid() references profiles on delete set null,
  created_at timestamptz not null default now()
);
alter table prayer enable row level security;
create policy "read" on prayer for select to authenticated using (is_member());
create policy "add" on prayer for insert to authenticated with check (is_member() and author = auth.uid());
create policy "change" on prayer for update to authenticated using (author = auth.uid() or has_perm('announce')) with check (author = auth.uid() or has_perm('announce'));
create policy "remove" on prayer for delete to authenticated using (author = auth.uid() or has_perm('announce'));
grant select, insert (body), update (answered), delete on prayer to authenticated;

-- A link that lets someone outside the team read one text beside its translation. Nothing else, and it runs out.
create table shares (
  token uuid primary key default gen_random_uuid(),
  job_id bigint not null references jobs on delete cascade,
  created_by uuid default auth.uid() references profiles on delete set null,
  expires_at timestamptz not null default now() + interval '30 days',
  created_at timestamptz not null default now()
);
alter table shares enable row level security;
create policy "read" on shares for select to authenticated using (has_perm('assign') or has_perm('publish'));
create policy "add" on shares for insert to authenticated with check ((has_perm('assign') or has_perm('publish')) and created_by = auth.uid() and has_lang((select lang from jobs where id = job_id)));
create policy "remove" on shares for delete to authenticated using (has_perm('assign') or has_perm('publish'));
grant select, insert (job_id), delete on shares to authenticated;
create function shared_text(t uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('title', x.title, 'italics', x.title_italics, 'lang', l.name, 'rtl', l.rtl, 'until', s.expires_at,
    'sections', (select jsonb_agg(jsonb_build_object('n', g.n, 'en', g.body, 'tr', coalesce(st.body, '')) order by g.n)
      from segments g left join segment_translations st on st.segment_id = g.id and st.lang = j.lang where g.text_id = j.text_id))
  from shares s join jobs j on j.id = s.job_id join texts x on x.id = j.text_id join languages l on l.code = j.lang
  where s.token = t and s.expires_at > now()
$$;

revoke execute on all functions in schema public from anon, public;
grant execute on function published_languages(), published(text), shared_text(uuid) to anon;
grant execute on function set_place(uuid, text, text), shared_text(uuid) to authenticated;
