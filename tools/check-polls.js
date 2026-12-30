// Checks date polls: an organiser asks about dates in different weeks, people in other time zones answer,
// the best time becomes a meeting, and reminders go out before it. Local dashboard and database only.
// Usage: node tools/check-polls.js
const { chromium } = require('playwright-core'), { Client } = require('pg'), { createClient } = require('@supabase/supabase-js');
const BASE = 'http://127.0.0.1:8800/admin/', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only', TAG = 'zz poll ' + Date.now();
const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), A = day(9), B = day(70);
const label = d => new Date(d + 'T00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
  const q = async (s, a) => (await db.query(s, a)).rows, b = await chromium.launch({ channel: 'chrome' }), errs = [];
  const mark = (await q('select coalesce(max(id), 0) m from notifications'))[0].m;
  const open = async (who, timezoneId, viewport = { width: 1440, height: 900 }) => {
    const p = await (await b.newContext({ timezoneId, viewport, serviceWorkers: 'block' })).newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(BASE); await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', PW);
    await p.click('.wide'); await p.locator('nav[aria-label=Main]').waitFor({ state: 'attached' });
    await p.goto(BASE + '#team'); await p.locator('main[data-page="team"] h1').waitFor(); return p;
  };
  const api = async who => { const c = createClient('http://127.0.0.1:54321', KEY, { auth: { persistSession: false } }); if (who) await c.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: PW }); return c; };
  try {
    const abd = await open('abd', 'Asia/Baghdad');   // UTC+3 all year
    await abd.click('[data-act=askDates]'); await abd.fill('#dlg [name=title]', TAG);
    await abd.click('#dlg button[value=ok]');
    check(/at least one date/.test(await abd.locator('#ferr').innerText()), 'a poll needs at least one date');
    for (const d of [A, B]) await abd.check(`#dlg [name=days][value="${d}"]`, { force: true });
    await abd.selectOption('#dlg [name=from]', '1'); await abd.selectOption('#dlg [name=to]', '4');
    if (process.env.SHOTS) await abd.screenshot({ path: process.env.SHOTS + '/poll-form.png' });
    await abd.click('#dlg button[value=ok]'); await abd.locator('[data-poll]', { hasText: TAG }).waitFor();
    const poll = (await q('select id, slots from date_polls where title = $1', [TAG]))[0];
    check(poll.slots.length === 6 && +poll.slots[0] === Date.parse(A + 'T01:00+03:00') && +poll.slots[5] === Date.parse(B + 'T03:00+03:00'), 'two dates weeks apart are saved at the organiser\'s own hours');
    const told = await q('select user_id, kind from notifications where id > $1 and body like $2', [mark, 'New date poll%' + TAG + '%']);
    check(told.length === (await q('select distinct user_id from user_roles')).length - 1 && told.every(n => n.kind === 'team'), 'everyone else is notified');

    const bella = await open('bella', 'America/Sao_Paulo'), box = bella.locator('[data-poll]', { hasText: TAG });   // UTC-3: 1am in Baghdad is 7pm the evening before
    const eve = label(new Date(Date.parse(A) - 864e5).toISOString().slice(0, 10));
    await box.locator(`button[aria-label^="${eve} 7pm to 8pm:"]`).click(); await bella.waitForTimeout(1200);
    const saved = await q('select slot from poll_answers where poll_id = $1', [poll.id]);
    check(saved.length === 1 && +saved[0].slot === +poll.slots[0], 'someone in Brazil sees the same moment on the evening before');
    check(await bella.locator('[data-act=askDates], [data-act=dropPoll], [data-poll] [data-act=meeting]').count() === 0, 'translators can answer but not organise');
    await box.locator(`button[aria-label^="${eve} 8pm to 9pm:"]`).click(); await bella.waitForTimeout(1000); await box.locator(`button[aria-label^="${eve} 8pm to 9pm:"]`).click(); await bella.waitForTimeout(1200);
    check((await q('select 1 from poll_answers where poll_id = $1', [poll.id])).length === 1, 'clicking an hour again takes it off');

    const tr = await api('bella'), no = async (p, m) => { const r = await p; check(!!r.error || !r.data?.length, m); };
    const other = (await q(`select id from profiles where name = 'Bob'`))[0].id, slot = poll.slots[1].toISOString();
    await no(tr.from('poll_answers').insert({ poll_id: poll.id, user_id: other, slot }).select(), 'nobody can answer for someone else');
    await no(tr.from('poll_answers').insert({ poll_id: poll.id, slot: '2030-01-01T00:00:00Z' }).select(), 'only the hours asked about can be picked');
    await no(tr.from('date_polls').insert({ title: TAG + ' x', slots: [slot] }).select(), 'translators cannot start a poll');
    await no((await api()).from('date_polls').select('*'), 'outsiders cannot see polls');

    await abd.reload(); const mine = abd.locator('[data-poll]', { hasText: TAG }); await mine.waitFor();
    await mine.locator(`button[aria-label^="${label(A)} 1am to 2am:"]`).click(); await abd.waitForTimeout(1200);
    check((await mine.innerText()).includes(`Best times: ${label(A)} 1am (2)`), 'the best time counts both people');
    if (process.env.SHOTS) { await mine.scrollIntoViewIfNeeded(); await abd.screenshot({ path: process.env.SHOTS + '/poll-page.png' });
      const ph = await open('bob', 'Asia/Kolkata', { width: 390, height: 844 }); await ph.locator('[data-poll]', { hasText: TAG }).scrollIntoViewIfNeeded(); await ph.screenshot({ path: process.env.SHOTS + '/poll-phone.png' });
      check(await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page fits a phone'); }
    await mine.locator('[data-act=meeting]').first().click();
    check(await abd.inputValue('#dlg [name=when]') === A + 'T01:00', 'the chosen time is already filled in');
    await abd.click('#dlg button[value=ok]'); await abd.locator('.comment b', { hasText: TAG }).waitFor(); await abd.waitForTimeout(800);
    const m = await q('select starts_at from meetings where title = $1', [TAG]);
    check(m.length === 1 && +m[0].starts_at === +poll.slots[0] && await abd.locator('[data-poll]', { hasText: TAG }).count() === 0, 'it becomes a meeting at that moment and the poll closes');
    const sent = async start => (await q('select user_id, kind from notifications where id > $1 and body like $2', [mark, start + '%' + TAG + '%']));
    check((await sent('New meeting')).length === told.length, 'everyone is told about the meeting');
    const team = told.length + 1, mid = (await q('select id from meetings where title = $1', [TAG]))[0].id;
    await db.query('insert into meeting_replies (meeting_id, user_id, coming) values ($1, $2, false)', [mid, other]);
    await db.query('select remind_meetings()');
    check(!(await sent('Meeting ')).length, 'no reminder while the meeting is days away');
    await db.query("update meetings set starts_at = now() + interval '23 hours 58 minutes' where id = $1", [mid]);
    await db.query('select remind_meetings()'); await db.query('select remind_meetings()');
    let r = await sent('Meeting tomorrow');
    check(r.length === team - 1 && !r.some(n => n.user_id === other) && r.every(n => n.kind === 'reminders'), 'a day before: one reminder each, except for people who cannot come');
    await db.query("update meetings set starts_at = now() + interval '58 minutes' where id = $1", [mid]);
    await db.query('select remind_meetings()'); await db.query('select remind_meetings()');
    r = await q('select body from notifications where id > $1 and body like $2', [mark, 'Meeting soon%' + TAG + '%']);
    check(r.length === team - 1 && /starts in 5[78] minutes/.test(r[0].body), 'an hour before: one more, with the minutes left');
    await no(tr.rpc('remind_meetings'), 'nobody can set off reminders by hand');
    await no(tr.from('poll_answers').insert({ poll_id: poll.id, slot }).select(), 'a closed poll takes no more answers');

    // ---- posts for some people only
    await abd.click('[data-act=announce]'); await abd.fill('#dlg [name=body]', TAG + ' ar'); await abd.click('#dlg .aud summary');
    await abd.check('#dlg [name=langs][value=ar]'); await abd.check('#dlg [name=roles][value=translator]');
    check((await abd.locator('#audwho').innerText()) === '1 person: Bella', 'the form says who will be told');
    if (process.env.SHOTS) await abd.screenshot({ path: process.env.SHOTS + '/aud-form.png' });
    await abd.click('#dlg button[value=ok]'); await abd.locator('.comment', { hasText: TAG + ' ar' }).locator('.pill', { hasText: 'Arabic · Translator' }).waitFor();
    const names = async start => (await q('select p.name from notifications n join profiles p on p.id = n.user_id where n.id > $1 and n.body like $2 order by 1', [mark, start + '%' + TAG + ' ar%'])).map(x => x.name).join();
    check(await names('New announcement') === 'Bella', 'only the Arabic translator is notified, not the Arabic proofreaders or other languages');
    const pt = await api('ab'), seen = async (c, t, col) => (await c.from(t).select('id').like(col, TAG + ' ar%')).data.length;
    check(await seen(tr, 'announcements', 'body') === 1 && await seen(pt, 'announcements', 'body') === 0, 'other languages do not see it on the page either');
    const org = await api('abd'), only = { langs: ['ar'], roles: ['translator', 'proofreader'] };
    const p2 = (await org.from('date_polls').insert({ title: TAG + ' ar', slots: [slot], ...only }).select('id').single()).data.id;
    await org.from('meetings').insert({ title: TAG + ' ar', starts_at: new Date(Date.now() + 58 * 6e4).toISOString(), ...only });
    check(await names('New date poll') === 'Bella,Omar,Sara' && await names('New meeting') === 'Bella,Omar,Sara', 'polls and meetings can be for some people too');
    await no(pt.from('poll_answers').insert({ poll_id: p2, slot }).select(), 'nobody answers a poll that is not for them');
    await db.query('select remind_meetings()');
    check(await names('Meeting soon') === 'Abd,Bella,Omar,Sara', 'reminders go to those people and whoever set the meeting');
    await no(pt.from('announcements').insert({ body: TAG + ' ar no' }).select(), 'translators cannot post');
    check(!errs.length, 'no page errors ' + errs.join(' | '));
  } catch (e) { fail.push('FAIL stopped: ' + e.message.split('\n')[0]); }
  finally {
    await db.query('delete from date_polls where title like $1', [TAG + '%']); await db.query('delete from meetings where title like $1', [TAG + '%']); await db.query('delete from announcements where body like $1', [TAG + '%']);
    await db.query('delete from notifications where id > $1 and body like $2', [mark, `%${TAG}%`]); await db.query('delete from activity where body like $1', [`%${TAG}%`]);
    await db.end(); await b.close();
  }
  console.log([...out, ...fail].join('\n')); console.log(`\n${out.length} ok, ${fail.length} failed`); process.exit(fail.length ? 1 : 0);
})();
