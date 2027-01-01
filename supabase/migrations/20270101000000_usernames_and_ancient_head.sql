-- Head of Ancient Languages: the same as Head of Modern Languages, in the languages set for that person.
-- On an empty database the seed file adds the roles instead.
insert into roles (key, name) select 'ancient', 'Head of Ancient Languages'
  where exists (select 1 from roles where key = 'head') and not exists (select 1 from roles where name = 'Head of Ancient Languages');
insert into role_perms (role, perm) select 'ancient', perm from role_perms
  where role = 'head' and exists (select 1 from roles where key = 'ancient') on conflict do nothing;

create or replace function save_summary() returns void language plpgsql security definer set search_path = public as $$
begin
  insert into summaries (week_end, data) values ((now() at time zone 'Asia/Singapore')::date, summary_data()) on conflict (week_end) do nothing;
  if found then
    insert into notifications (user_id, body, link) select distinct user_id, 'The weekly summary is ready', 'reports' from user_roles where role in ('admin', 'head', 'ancient');
  end if;
end $$;

-- Usernames: what someone signs in with. Admins can change one, for example when a person prefers a pseudonym.
-- The account, password, work and roles stay the same.
create function usernames() returns table (id uuid, username text) language plpgsql stable security definer set search_path = public as $$
begin
  if not has_perm('accounts') then raise exception 'Only admins can see usernames'; end if;
  return query select u.id, split_part(u.email, '@', 1) from auth.users u join profiles p on p.id = u.id;
end $$;
create function set_username(person uuid, username text) returns text language plpgsql security definer set search_path = public as $$
declare n text := lower(trim(split_part(coalesce(username, ''), '@', 1))); e text := n || '@intertextualquran.com';
begin
  if not has_perm('accounts') then raise exception 'Only admins can change usernames'; end if;
  if n !~ '^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$' then raise exception 'A username can have letters a to z, numbers, dots and dashes'; end if;
  if exists (select 1 from auth.users u where lower(u.email) = e and u.id <> person) then raise exception 'Someone already has the username %', n; end if;
  update auth.users set email = e, updated_at = now() where id = person;
  if not found then raise exception 'No such person'; end if;
  update auth.identities set identity_data = identity_data || jsonb_build_object('email', e), updated_at = now() where user_id = person and provider = 'email';
  return e;
end $$;
revoke execute on function usernames(), set_username(uuid, text) from anon, authenticated, public;
grant execute on function usernames(), set_username(uuid, text) to authenticated;
