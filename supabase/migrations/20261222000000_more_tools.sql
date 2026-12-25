-- Notes for each language, and progress over time.

-- A short style guide per language, shown on every text in that language.
alter table languages add column notes text not null default '';
create function set_language_notes(l text, body text) returns void language plpgsql security definer set search_path = public as $$
begin
  if not (has_perm('assign') and has_lang(l)) then raise exception 'Only the people who lead this language can change its notes'; end if;
  update languages set notes = coalesce(trim(body), '') where code = l;
  if not found then raise exception 'No such language'; end if;
  perform log_activity('changed the notes for ' || (select name from languages where code = l));
end $$;

-- How many texts passed their last check, week by week, from the activity log.
create function progress_series() returns table (week date, ready int) language plpgsql stable security definer set search_path = public as $$
begin
  if not has_perm('overview') then raise exception 'You cannot see reports'; end if;
  return query select date_trunc('week', created_at)::date, count(*)::int from activity
    where body like 'approved web2 of %' or body like 'approved website check 2 of %' group by 1 order by 1;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on function set_language_notes(text, text), progress_series() to authenticated;
