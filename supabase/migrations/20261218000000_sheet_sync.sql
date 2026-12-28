-- Re-importing Mary's spreadsheet updates the database in place instead of replacing it,
-- so translations survive. Rows are recognised by their spreadsheet key.
alter table focus_points add column source_key text unique;   -- "Broad Topic|Subtopic|Focus Point"
alter table texts add column source_key text unique;          -- "category|title" for texts from the spreadsheet
-- Links made by hand in the dashboard (another focus point, a range of sections) are never removed by an import.
alter table focus_point_texts add column manual boolean not null default true;

-- A section added to a text that is already being translated is a change to the English too.
create or replace function segments_changed() returns trigger language plpgsql security definer set search_path = public as $$
declare tid bigint := coalesce(new.text_id, old.text_id);
begin
  if tg_op = 'UPDATE' and new.body is not distinct from old.body then return new; end if;
  if tg_op = 'INSERT' and not exists (select 1 from jobs where text_id = tid and status <> 'todo') then return new; end if;
  update texts set version = version + 1, updated_at = now() where id = tid;
  -- notify only for jobs that have just become outdated, so a text with many changed sections sends one message
  with became as (update jobs set status = 'outdated', updated_at = now() where text_id = tid and status <> 'todo' and status <> 'outdated' returning id, lang)
  insert into notifications (user_id, body, link)
  select distinct ul.user_id, 'The English changed for "' || t.title || '". Please update the translation.', 'job/' || b.id
  from became b join texts t on t.id = tid join user_langs ul on ul.lang = b.lang and ul.level = 'main'
  join user_roles ur on ur.user_id = ul.user_id join role_perms rp on rp.role = ur.role and rp.perm = 'translate'
  where ul.user_id is distinct from auth.uid();
  return new;
end $$;
drop trigger segments_changed on segments;
create trigger segments_changed after insert or update or delete on segments for each row execute function segments_changed();
