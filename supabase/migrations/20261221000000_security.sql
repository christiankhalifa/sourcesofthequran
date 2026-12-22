-- Gaps found by tools/check-security.js.

-- Someone whose roles were taken away keeps an account, but nothing more: no comments, replies or old tickets.
create policy "members only" on job_comments as restrictive for all to authenticated using (is_member()) with check (is_member());
create policy "members only" on tickets as restrictive for all to authenticated using (is_member()) with check (is_member());
create policy "members only" on ticket_comments as restrictive for all to authenticated using (is_member()) with check (is_member());
create policy "members only" on notifications as restrictive for all to authenticated using (is_member()) with check (is_member());
create policy "members only" on bible_versions as restrictive for all to authenticated using (is_member()) with check (is_member());

-- suggestions() reads translations past the table rules, so it checks membership itself.
create or replace function suggestions(seg bigint, l text) returns table (segment_id bigint, english text, translation text, similarity real)
language sql stable security definer set search_path = public, extensions as $$
  select o.id, o.body, st.body, similarity(o.body, s.body)
  from segments s join segments o on o.id <> s.id and o.body % s.body
  join segment_translations st on st.segment_id = o.id and st.lang = l and st.source_body = o.body
  where s.id = seg and is_member() order by similarity(o.body, s.body) desc limit 3
$$;

-- jobs.translated_by is only whoever saved or sent last. Nobody may check a text they wrote any section of.
create function no_self_check() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status in ('pr1', 'pr2', 'web1', 'web2') and new.status in ('pr2', 'web1', 'web2', 'approved') and exists (
    select 1 from segment_translations st join segments s on s.id = st.segment_id
    where s.text_id = new.text_id and st.lang = new.lang and st.updated_by = auth.uid()) then
    raise exception 'You translated part of this text, so someone else has to check it';
  end if;
  return new;
end $$;
create trigger no_self_check before update of status on jobs for each row execute function no_self_check();
revoke execute on function no_self_check() from anon, authenticated, public;

-- A new password also ends the person's other sign-ins (a lost phone, a shared computer).
create or replace function set_password(person uuid, password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not has_perm('accounts') then raise exception 'Only admins can set passwords'; end if;
  perform check_password(password);
  update auth.users set encrypted_password = crypt(password, gen_salt('bf')), updated_at = now() where id = person;
  if not found then raise exception 'No such person'; end if;
  delete from auth.sessions where user_id = person and id::text is distinct from auth.jwt()->>'session_id';
end $$;

-- Links are shown as links, so only web addresses.
alter table bible_versions add constraint link_is_web check (link = '' or link ~* '^https?://');

-- Functions added from now on are private until granted.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
