-- One person can be translator and proofreader, but never checks a text they worked on themselves.
-- Counts everyone who wrote any part of it, also when someone else edited it afterwards or sent it in.
create function wrote_text(u uuid, t bigint, l text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from jobs where text_id = t and lang = l and translated_by = u)
    or exists (select 1 from segment_translations x join segments s on s.id = x.segment_id where s.text_id = t and x.lang = l and x.updated_by = u)
    or exists (select 1 from translation_versions x join segments s on s.id = x.segment_id where s.text_id = t and x.lang = l and x.author = u)
$$;

create or replace function no_self_check() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status in ('pr1', 'pr2', 'web1', 'web2') and new.status in ('pr2', 'web1', 'web2', 'approved') and wrote_text(auth.uid(), new.text_id, new.lang) then
    raise exception 'You translated part of this text, so someone else has to check it';
  end if;
  return new;
end $$;

-- "Waiting for proofreading" only goes to people who may do that check.
create or replace function notify_perm(p text, l text, msg text, lnk text) returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, body, link)
  select distinct ur.user_id, msg, lnk from user_roles ur join role_perms rp on rp.role = ur.role
  where rp.perm = p and ur.user_id is distinct from auth.uid()
    and (l is null or exists (select 1 from user_langs ul where ul.user_id = ur.user_id and ul.lang = l and ul.level = 'main'))
    and not (p = 'proofread' and exists (select 1 from jobs j where 'job/' || j.id = lnk
      and (wrote_text(ur.user_id, j.text_id, j.lang) or (j.status = 'pr2' and j.p1 = ur.user_id) or (j.status = 'web2' and j.w1 = ur.user_id))))
$$;

-- The texts I worked on, so the Proofread page doesn't offer them to me.
create function my_written_jobs() returns setof bigint language sql stable security definer set search_path = public as $$
  select id from jobs where is_member() and wrote_text(auth.uid(), text_id, lang)
$$;
revoke execute on function wrote_text(uuid, bigint, text), my_written_jobs() from anon, public, authenticated;
grant execute on function my_written_jobs() to authenticated;
