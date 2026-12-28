// Sends one dashboard notification to a person's phones and computers as a push message.
// Called by the database (trigger push_notify on notifications) with a shared secret; never by a browser.
// Needs two secrets: VAPID_KEY (the private signing key, as JSON) and PUSH_SECRET.
import { send, PUSH_HOSTS } from './webpush.mjs';

Deno.serve(async req => {
  const secret = Deno.env.get('PUSH_SECRET');
  if (!secret || req.headers.get('x-push-secret') !== secret) return new Response('Not allowed', { status: 401 });
  const { body, link, subs } = await req.json();
  const jwk = JSON.parse(Deno.env.get('VAPID_KEY')!), test = Deno.env.get('PUSH_TEST_HOST');   // PUSH_TEST_HOST is only set on a developer's computer
  const dead: number[] = [];
  await Promise.all(subs.map(async (s: { id: number; endpoint: string; p256dh: string; auth: string }) => {
    if (!PUSH_HOSTS.test(s.endpoint) && !(test && s.endpoint.startsWith(test))) return dead.push(s.id);
    try {
      const r = await send(s, { title: 'IQP Dashboard', body, link }, jwk, 'https://intertextualquran.com');
      if (r.status === 404 || r.status === 410) dead.push(s.id);   // the browser dropped this subscription
      else if (!r.ok) console.error('push refused', r.status, await r.text());
    } catch (e) { console.error('push failed', e); }
  }));
  // forget subscriptions that no longer exist, so they are not tried again
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  if (dead.length) await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/push_subscriptions?id=in.(${dead.join(',')})`, { method: 'DELETE', headers: { apikey: key, Authorization: 'Bearer ' + key } });
  return Response.json({ sent: subs.length - dead.length, removed: dead.length });
});
