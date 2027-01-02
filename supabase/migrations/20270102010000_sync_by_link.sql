-- The sync function reads the spreadsheet through its sharing link. The database asks it to when a sync is due.
-- Where the function is and its shared secret live in the vault under the name "sync", as {"url": "...", "secret": "..."};
-- until that is there, nothing is asked.
create function sync_tick() returns void language plpgsql security definer set search_path = public as $$
declare cfg jsonb;
begin
  if not exists (select 1 from sheet_sync_state where wanted_at is not null or checked_at is null or checked_at < now() - interval '59 minutes') then return; end if;
  select decrypted_secret::jsonb into cfg from vault.decrypted_secrets where name = 'sync';
  if cfg is null then return; end if;
  perform net.http_post(url := (cfg->>'url') || '?fetch', headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', cfg->>'secret'), body := '{}'::jsonb, timeout_milliseconds := 60000);
end $$;
revoke execute on function sync_tick() from anon, authenticated, public;
select cron.schedule('sheet-sync', '* * * * *', 'select public.sync_tick()');
-- one line a minute adds up
select cron.schedule('cron-history', '40 2 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
