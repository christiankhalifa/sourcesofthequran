-- Push notifications: a dashboard notification also reaches the person's phone or computer, with no email involved.
-- Each browser that turns notifications on stores one subscription here; the trigger hands new notifications
-- to the Edge Function "push", which sends them.
create extension if not exists pg_net with schema extensions;

create table push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
alter table push_subscriptions enable row level security;
create policy "see your own devices" on push_subscriptions for select to authenticated using (user_id = auth.uid());
revoke all on push_subscriptions from anon, authenticated;
grant select on push_subscriptions to authenticated;

-- Written only through these two functions. The endpoint must be a real push service, so a subscription
-- can never make the server call some other address. A device belongs to whoever turned it on last.
create function push_subscribe(sub_endpoint text, sub_p256dh text, sub_auth text) returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_member() then raise exception 'Only team members can turn on notifications'; end if;
  if sub_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9-]+\.push\.apple\.com)/'
     or length(sub_endpoint) > 1000 or length(sub_p256dh) > 200 or length(sub_auth) > 100 then raise exception 'Not a push subscription'; end if;
  delete from push_subscriptions where endpoint = sub_endpoint;
  insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (auth.uid(), sub_endpoint, sub_p256dh, sub_auth);
  -- ponytail: at most 10 devices a person, the oldest dropped; no device list to manage
  delete from push_subscriptions where user_id = auth.uid() and id not in (select id from push_subscriptions where user_id = auth.uid() order by id desc limit 10);
end $$;

create function push_unsubscribe(sub_endpoint text) returns void language sql security definer set search_path = public as $$
  delete from push_subscriptions where endpoint = sub_endpoint and user_id = auth.uid()
$$;

-- "Send a test" on the account page: a notification to yourself (notify_user skips the person acting).
create function push_test() returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, body, link) select auth.uid(), 'Test: notifications work on this device.', 'notes' where is_member()
$$;

revoke all on function push_subscribe(text, text, text), push_unsubscribe(text), push_test() from public, anon;
grant execute on function push_subscribe(text, text, text), push_unsubscribe(text), push_test() to authenticated;

-- Where the Edge Function is and its shared secret live in the vault under the name "push", as
-- {"url": "...", "secret": "..."}. Until that exists nothing is sent, and the dashboard works as before.
create function push_notify() returns trigger language plpgsql security definer set search_path = public as $$
declare cfg jsonb; subs jsonb;
begin
  select decrypted_secret::jsonb into cfg from vault.decrypted_secrets where name = 'push';
  if cfg is null then return new; end if;
  select jsonb_agg(jsonb_build_object('id', id, 'endpoint', endpoint, 'p256dh', p256dh, 'auth', auth)) into subs from push_subscriptions where user_id = new.user_id;
  if subs is null then return new; end if;
  perform net.http_post(url := cfg->>'url', headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', cfg->>'secret'),
    body := jsonb_build_object('body', left(new.body, 300), 'link', new.link, 'subs', subs));
  return new;
exception when others then
  raise warning 'push not sent: %', sqlerrm;   -- a push problem must never stop the notification itself
  return new;
end $$;
revoke all on function push_notify() from public, anon, authenticated;
create trigger push_notify after insert on notifications for each row execute function push_notify();
