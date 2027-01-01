// Checks live updates between two people, that typing is never interrupted, and that outsiders can't listen in.
// Local database only; puts back what it changes.
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const { Client } = require('pg');
const BASE = 'http://127.0.0.1:8800/admin/', API = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only', TAG = 'zlive' + Date.now();
const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
const soon = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return true; await new Promise(r => setTimeout(r, 200)); } return false; };
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
  const b = await chromium.launch({ channel: 'chrome' }), errs = [], socks = [];
  const api = async who => { const c = createClient(API, KEY, { auth: { persistSession: false } }); socks.push(c); if (who) { const { error } = await c.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: PW }); if (error) throw error; } return c; };
  const open = async who => {
    const p = await (await b.newContext()).newPage(); p.setDefaultTimeout(15000); p.on('pageerror', e => errs.push(who + ': ' + e.message));
    await p.goto(BASE); await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', PW); await p.click('.wide'); await p.locator('nav').waitFor({ state: 'attached' });
    return p;
  };
  const at = async (p, h) => { await p.goto(BASE + '#' + h); await p.locator(`main[data-page="${h}"] h1`).waitFor(); };
  const t = (await db.query("select t.id from texts t join segments s on s.text_id = t.id where t.kind = 'source' and not exists (select 1 from jobs j where j.text_id = t.id and j.lang = 'ar') group by t.id having count(*) between 2 and 4 order by t.id limit 1")).rows[0].id;
  const seg = (await db.query('select id, body from segments where text_id = $1 order by n limit 1', [t])).rows[0];
  const bobRoles = (await db.query("select user_id, role from user_roles where user_id = (select id from profiles where name = 'Bob')")).rows;
  try {
    const [mary, bella] = await Promise.all([open('mary'), open('bella')]), bellaApi = await api('bella');
    await at(mary, 'overview');
    check(await soon(() => mary.locator('#online .avatar[title="Bella"]').count()), 'Mary sees that Bella is online');
    await mary.evaluate(() => { window.__same = true; });
    const started = Date.now();
    await db.query("insert into jobs (text_id, lang, sent_at) values ($1, 'ar', now()) on conflict (text_id, lang) do update set sent_at = now()", [+t]);   // sent out, as an organiser would
    const r = await bellaApi.rpc('save_translation', { t: +t, l: 'ar', parts: [{ segment_id: +seg.id, body: TAG }] }); if (r.error) throw r.error;
    const showed = await soon(async () => (await mary.locator('#recent').innerText()).includes('started translating'));
    check(showed, `Bella starts a translation and Mary's Overview shows it by itself (${((Date.now() - started) / 1000).toFixed(1)} s)`);

    await at(mary, 'tickets'); await bellaApi.from('tickets').insert({ title: TAG });
    check(await soon(() => mary.locator('a.tk', { hasText: TAG }).count()), 'a new ticket appears on the open board');
    check(await mary.evaluate(() => window.__same === true), 'all without the page reloading');

    // Bella is typing when the English of the same text changes
    await at(bella, `text/${t}/ar`);
    const box = bella.locator('textarea[data-seg]').nth(1); await box.click(); await box.pressSequentially('half a sentence');
    await db.query('update segments set body = body || $2 where id = $1', [seg.id, ' ' + TAG]);
    await bella.waitForTimeout(5000);
    check((await box.inputValue()).includes('half a sentence') && await box.evaluate(e => e === document.activeElement), 'someone typing keeps their text and their place');
    check(!(await bella.locator('.old').count()), 'their page waits until they are done');
    await box.fill(''); await box.blur();
    check(await soon(() => bella.locator('.old').count()), 'then it updates and shows the changed English');

    const joins = async c => { await c.realtime.setAuth(); return new Promise(res => { c.channel('team', { config: { private: true } }).on('presence', { event: 'sync' }, () => {}).subscribe(s => { if (s !== 'CLOSED') res(s === 'SUBSCRIBED'); }); setTimeout(() => res(false), 6000); }); };
    await db.query("delete from user_roles where user_id = (select id from profiles where name = 'Bob')");
    const heard = [], bob = await api('bob');
    bob.channel('x' + TAG).on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, x => heard.push(x)).on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, x => heard.push(x)).subscribe();
    const ct = await api('ct'), seen = []; let ready = false;
    ct.channel('y' + TAG).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tickets' }, x => seen.push(x)).on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'jobs' }, () => { ready = true; }).subscribe();
    const [j1, j2, j3] = await Promise.all([joins(await api()), joins(await api('bob')), joins(await api('ab'))]);
    check(!j1, 'signed out: cannot see who is online'); check(!j2, 'removed member: cannot see who is online'); check(j3, 'a team member can (so the two refusals mean something)');
    await soon(async () => { await db.query("update jobs set updated_at = now() where text_id = $1 and lang = 'ar'", [t]); await new Promise(r => setTimeout(r, 500)); return ready; });
    await bellaApi.from('tickets').insert({ title: TAG + ' private' }); await new Promise(r => setTimeout(r, 2500));
    check(ready && !seen.length, "a translator is not sent other people's tickets");
    check(ready && !heard.length, 'a removed member is sent nothing' + (heard.length ? ' ' + JSON.stringify(heard.map(h => [h.table, h.eventType, h.new?.id, h.old?.id])) : ''));
    await mary.locator('[data-act=signout]').click(); await mary.locator('#loginForm').waitFor();
    check(!errs.length, 'no page errors ' + JSON.stringify(errs));
  } catch (e) { fail.push('FAIL stopped: ' + e.message.split('\n')[0]); }
  finally {
    await b.close(); for (const c of socks) await c.removeAllChannels();
    await db.query('update segments set body = $2 where id = $1', [seg.id, seg.body]);
    await db.query("delete from segment_translations where body = $1 or (lang = 'ar' and segment_id in (select id from segments where text_id = $2))", [TAG, t]);
    await db.query("delete from translation_versions where body = $1 or (lang = 'ar' and segment_id in (select id from segments where text_id = $2))", [TAG, t]);
    await db.query("delete from notifications where link in (select 'job/' || id from jobs where text_id = $1 and lang = 'ar') or body like $2", [t, `%${TAG}%`]);
    await db.query("delete from jobs where text_id = $1 and lang = 'ar'", [t]);
    await db.query('delete from tickets where title like $1', [TAG + '%']);
    await db.query("delete from activity where body like $1 or (body like 'started translating%' and created_at > now() - interval '3 minutes')", [`%${TAG}%`]);
    for (const x of bobRoles) await db.query('insert into user_roles values ($1, $2) on conflict do nothing', [x.user_id, x.role]);
    await db.end();
  }
  console.log([...out, ...fail].join('\n')); process.exit(fail.length ? 1 : 0);
})();
