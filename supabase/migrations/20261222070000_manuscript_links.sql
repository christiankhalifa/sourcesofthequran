-- Manuscripts: references, web links and uploaded files, in the three kinds the database spreadsheet has:
-- "Reference to MS Scan(s)", "Reference to Transcription" and "Reference to MS Translation(s)".

-- Kept on the manuscript itself: [{ "kind": "scan", "label": "BL Add MS 25875", "url": "https://..." }]. A reference, a web
-- address, or both. Only web addresses are accepted as links, so a link can never run code.
create function links_ok(l jsonb) returns boolean language sql immutable set search_path = public as $$
  select jsonb_typeof(l) = 'array' and jsonb_array_length(l) <= 40 and not exists (
    select 1 from jsonb_array_elements(l) e where jsonb_typeof(e) <> 'object'
      or coalesce(e->>'kind', '') not in ('scan', 'transcription', 'translation')
      or (coalesce(e->>'url', '') <> '' and (e->>'url' !~* '^https?://[^\s<>"'']+$' or length(e->>'url') > 500))
      or length(coalesce(e->>'label', '')) > 300
      or coalesce(e->>'url', '') || coalesce(e->>'label', '') = '')
$$;
alter table manuscripts add column links jsonb not null default '[]' check (links_ok(links));

-- Files live in a private storage folder; this table says which manuscript each one belongs to.
create table manuscript_files (
  id bigint generated always as identity primary key,
  manuscript_id bigint not null references manuscripts on delete cascade,
  path text not null unique,
  kind text not null default 'scan' check (kind in ('scan', 'transcription', 'translation')),
  name text not null check (length(trim(name)) between 1 and 200),
  size bigint,
  added_by uuid default auth.uid() references profiles on delete set null,
  created_at timestamptz not null default now()
);
alter table manuscript_files enable row level security;
create policy "read" on manuscript_files for select to authenticated using (is_member());
create policy "add" on manuscript_files for insert to authenticated with check (has_perm('english'));
create policy "remove" on manuscript_files for delete to authenticated using (has_perm('english'));
grant select, insert (manuscript_id, kind, path, name, size), delete on manuscript_files to authenticated;

insert into storage.buckets (id, name, public, file_size_limit) values ('manuscripts', 'manuscripts', false, 52428800) on conflict (id) do nothing;
create policy "manuscripts read" on storage.objects for select to authenticated using (bucket_id = 'manuscripts' and public.is_member());
create policy "manuscripts add" on storage.objects for insert to authenticated with check (bucket_id = 'manuscripts' and public.has_perm('english'));
create policy "manuscripts remove" on storage.objects for delete to authenticated using (bucket_id = 'manuscripts' and public.has_perm('english'));

revoke execute on all functions in schema public from anon, public;
grant execute on function published_languages(), published(text), shared_text(uuid) to anon;
grant execute on function links_ok(jsonb) to authenticated;
