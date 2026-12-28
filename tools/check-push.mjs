// Checks push notifications: the encryption against the Web Push standard's own example, who may store a
// subscription, and (when the local Edge Function is running: `npx supabase functions serve`) a notification
// travelling from the database, through the function, to a stand-in push service. Local database only.
// Usage: node tools/check-push.mjs
import http from 'node:http';
import fs from 'node:fs';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { encrypt, vapid, hkdf, cat, b64u, unb64u, PUSH_HOSTS } from '../supabase/functions/push/webpush.mjs';

const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
const enc = new TextEncoder(), P256 = { name: 'ECDH', namedCurve: 'P-256' };
const pair = async (pub, priv) => { const p = unb64u(pub), jwk = { kty: 'EC', crv: 'P-256', x: b64u(p.slice(1, 33)), y: b64u(p.slice(33)), d: priv }; return { publicKey: await crypto.subtle.importKey('raw', p, P256, true, []), privateKey: await crypto.subtle.importKey('jwk', jwk, P256, true, ['deriveBits']) }; };
// what a browser does with a push message
async function decrypt(body, uaPub, uaPrivKey, auth) {
  const salt = body.slice(0, 16), as = body.slice(21, 21 + body[20]), ua = unb64u(uaPub);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', as, P256, false, []) }, uaPrivKey, 256));
  const ikm = await hkdf(unb64u(auth), shared, cat(enc.encode('WebPush: info\0'), ua, as), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12) }, key, body.slice(21 + body[20])));
  return new TextDecoder().decode(plain.slice(0, plain.lastIndexOf(2)));
}

// 1. the example in RFC 8291, section 5: same keys and salt must give the same bytes
const UA_PUB = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', UA_PRIV = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';
const rfc = await encrypt({ p256dh: UA_PUB, auth: AUTH }, 'When I grow up, I want to be a watermelon',
  { salt: unb64u('DGv6ra1nlYgDCS1FRnbzlw'), kp: await pair('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') });
check(b64u(rfc) === 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN', 'encryption matches the example in the Web Push standard');
const ua = await pair(UA_PUB, UA_PRIV);
check(await decrypt(await encrypt({ p256dh: UA_PUB, auth: AUTH }, 'ترجمة ✓'), UA_PUB, ua.privateKey, AUTH) === 'ترجمة ✓', 'a message with fresh random keys can be read back, Arabic included');

// 2. the sender's signature
const env = Object.fromEntries(fs.readFileSync(new URL('../supabase/functions/.env', import.meta.url), 'utf8').split('\n').filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const jwk = JSON.parse(env.VAPID_KEY), cfg = fs.readFileSync(new URL('../admin/config.js', import.meta.url), 'utf8');
const head = await vapid('https://fcm.googleapis.com/fcm/send/abc', jwk, 'https://intertextualquran.com'), [, t, k] = head.match(/^vapid t=(.+), k=(.+)$/), [h, c, sig] = t.split('.');
const pubKey = await crypto.subtle.importKey('raw', unb64u(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
const claims = JSON.parse(new TextDecoder().decode(unb64u(c)));
check(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, unb64u(sig), enc.encode(h + '.' + c)) && claims.aud === 'https://fcm.googleapis.com' && claims.exp - Date.now() / 1000 < 86400, 'the signature is valid, names the push service and expires within a day');
check(cfg.includes(k), 'the public key in admin/config.js belongs to the private signing key');
check(['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-par02p.notify.windows.com/w/?token=x', 'https://web.push.apple.com/x'].every(u => PUSH_HOSTS.test(u))
  && ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.io/x', 'https://127.0.0.1/x', 'https://evil.io/?https://fcm.googleapis.com/'].every(u => !PUSH_HOSTS.test(u)), 'only the four real push services are accepted as destinations');

// 3. who may store a subscription
const URL_ = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const db = new pg.Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
const q = async (s, a) => (await db.query(s, a)).rows;
const as = async who => { const c = createClient(URL_, KEY, { auth: { persistSession: false } }); const { error } = await c.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: 'iqp-local-only' }); if (error) throw Error(who + ': ' + error.message); return c; };
const EP = 'https://fcm.googleapis.com/fcm/send/zz-check-push';
let server;
try {
  const bella = await as('bella'), mary = await as('mary'), anon = createClient(URL_, KEY, { auth: { persistSession: false } });
  const [{ id: bid }] = await q(`select id from profiles where name = 'Bella'`);
  check(!(await bella.rpc('push_subscribe', { sub_endpoint: EP, sub_p256dh: UA_PUB, sub_auth: AUTH })).error && (await bella.from('push_subscriptions').select('endpoint')).data.length === 1, 'a team member can turn notifications on for a device');
  check((await mary.from('push_subscriptions').select('endpoint')).data.length === 0 && !!(await mary.from('push_subscriptions').insert({ user_id: bid, endpoint: EP + '2', p256dh: 'x', auth: 'x' })).error, 'nobody sees or writes another person\'s devices');
  check(!!(await bella.rpc('push_subscribe', { sub_endpoint: 'https://evil.example/hook', sub_p256dh: UA_PUB, sub_auth: AUTH })).error && !!(await anon.rpc('push_subscribe', { sub_endpoint: EP, sub_p256dh: UA_PUB, sub_auth: AUTH })).error && !!(await anon.rpc('push_test')).error, 'other addresses are refused, and so is anyone not signed in');
  await mary.rpc('push_subscribe', { sub_endpoint: EP, sub_p256dh: UA_PUB, sub_auth: AUTH });
  check((await bella.from('push_subscriptions').select('endpoint')).data.length === 0 && (await mary.from('push_subscriptions').select('endpoint')).data.length === 1, 'a device belongs to whoever turned it on last');
  await bella.rpc('push_unsubscribe', { sub_endpoint: EP });
  check((await mary.from('push_subscriptions').select('endpoint')).data.length === 1, 'one person cannot turn off another person\'s device');
  await mary.rpc('push_unsubscribe', { sub_endpoint: EP });
  check((await q('select 1 from push_subscriptions where endpoint = $1', [EP])).length === 0, 'turning notifications off removes the device');

  // 4. end to end, when the Edge Function is being served locally
  const up = await fetch(URL_ + '/functions/v1/push', { method: 'POST', body: '{}' }).then(r => r.status).catch(() => 0);
  if (up !== 401) out.push('skip the journey from database to phone: start `npx supabase functions serve` to check it (got ' + up + ')');
  else {
    const got = [];
    server = http.createServer((req, res) => { const b = []; req.on('data', d => b.push(d)).on('end', () => { got.push({ url: req.url, auth: req.headers.authorization, body: new Uint8Array(Buffer.concat(b)) }); res.writeHead(req.url === '/gone' ? 410 : 201).end(); }); }).listen(8799);
    await db.query(`delete from vault.secrets where name = 'push'`);
    await db.query(`select vault.create_secret($1, 'push')`, [JSON.stringify({ url: 'http://host.docker.internal:54321/functions/v1/push', secret: env.PUSH_SECRET })]);
    await db.query(`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, 'http://host.docker.internal:8799/ok', $2, $3), ($1, 'http://host.docker.internal:8799/gone', $2, $3), ($1, 'https://evil.example/hook', $2, $3)`, [bid, UA_PUB, AUTH]);
    await db.query(`insert into notifications (user_id, body, link) values ($1, 'zz check push', 'notes')`, [bid]);
    for (let i = 0; i < 40 && (got.length < 2 || (await q('select 1 from push_subscriptions where user_id = $1', [bid])).length > 1); i++) await new Promise(r => setTimeout(r, 500));
    const ok = got.find(g => g.url === '/ok'), msg = ok && JSON.parse(await decrypt(ok.body, UA_PUB, ua.privateKey, AUTH));
    check(msg?.body === 'zz check push' && msg.link === 'notes' && /^vapid t=/.test(ok.auth), 'a new notification reaches the device, encrypted and signed (' + got.length + ' sent)');
    check((await q('select endpoint from push_subscriptions where user_id = $1', [bid])).map(r => r.endpoint).join() === 'http://host.docker.internal:8799/ok', 'devices that no longer exist, or point somewhere else, are forgotten');
    check(await fetch(URL_ + '/functions/v1/push', { method: 'POST', headers: { 'x-push-secret': 'wrong' }, body: '{}' }).then(r => r.status) === 401, 'the sender refuses calls without the shared secret');
  }
} catch (e) { fail.push('FAIL stopped: ' + e.message); }
finally {
  await db.query(`delete from vault.secrets where name = 'push'`).catch(() => { });
  await db.query(`delete from push_subscriptions where endpoint like 'http://host.docker.internal%' or endpoint like '%evil.example%' or endpoint like '%zz-check-push%'`);
  await db.query(`delete from notifications where body = 'zz check push'`);
  await db.end(); server?.close();
}
console.log([...out, ...fail].join('\n')); console.log(`\n${out.length} ok, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
