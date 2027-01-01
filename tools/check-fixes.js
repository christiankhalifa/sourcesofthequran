// Checks the audit fixes: free time by dragging, moving and cancelling meetings, one translator per text,
// removing access, double clicks, deleting texts and hearing about pages that break. Local dashboard only.
// Usage: node tools/check-fixes.js   (SHOTS=<folder> also saves screenshots)
const { chromium } = require('playwright-core'), { Client } = require('pg'), { createClient } = require('@supabase/supabase-js');
const BASE = 'http://127.0.0.1:8800/admin/', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only', TAG = 'zz fix ' + Date.now();
const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
  const q = async (s, a) => (await db.query(s, a)).rows, one = async (s, a) => (await q(s, a))[0], errs = [];
  const soon = async f => { for (let i = 0; i < 40; i++) { if (await f()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
  const mark = (await one('select coalesce(max(id), 0) m from notifications')).m, act = (await one('select coalesce(max(id), 0) m from activity')).m;
  const ids = Object.fromEntries((await q('select id, name from profiles')).map(r => [r.name, r.id]));
  const before = await q('select half from availability where user_id = $1', [ids.Bella]), tzs = await q('select id, device_tz from profiles');
  const b = await chromium.launch({ channel: 'chrome' });
  const open = async (who, page, o = {}) => {
    const c = await b.newContext({ timezoneId: 'Asia/Singapore', viewport: { width: 1440, height: 950 }, serviceWorkers: 'block', ...o }), p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(BASE); await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', PW); await p.click('.wide'); await p.locator('nav[aria-label=Main]').waitFor({ state: 'attached' });
    await p.goto(BASE + '#' + page); await p.locator(`main[data-page="${page}"] h1`).waitFor(); return p;
  };
  const api = async who => { const c = createClient('http://127.0.0.1:54321', KEY, { auth: { persistSession: false } }); if (who) { const r = await c.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: PW }); if (r.error) throw r.error; } return c; };
  const shot = (p, n) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${n}.png` });
  let person, text, renamed;
  try {
    await db.query('delete from availability where user_id = $1', [ids.Bella]);
    const [bella, abd, api1, api2, anon] = await Promise.all([open('bella', 'team'), open('abd', 'team'), api('bella'), api('abd'), api()]);
    const halves = async () => (await q('select half from availability where user_id = $1 order by half', [ids.Bella])).map(r => r.half).join();
    const cell = (p, l) => p.locator(`#week button[aria-label^="${l}"]`), mid = async l => { const r = await l.boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
    // ---- dragging with a mouse: Mary's example, Monday 9am to 12pm in Singapore = 1:00 to 4:00 UTC
    await cell(bella, 'Mon 12pm').scrollIntoViewIfNeeded(); await bella.evaluate(() => { document.querySelector('main').dataset.same = '1'; });
    const drag = async (from, to) => { await bella.mouse.move(...await mid(cell(bella, from))); await bella.mouse.down(); await bella.mouse.move(...await mid(cell(bella, to)), { steps: 8 }); await shot(bella, 'drag'); await bella.mouse.up(); };
    await drag('Mon 9am', 'Mon 11:30am');
    check(await soon(async () => await halves() === '2,3,4,5,6,7'), 'dragging from 9am to noon saves all of it at once'); await shot(bella, 'grid');
    check(await bella.evaluate(() => document.querySelector('main').dataset.same) === '1', 'the page is not reloaded by it');
    await drag('Mon 10am', 'Mon 10am'); check(await soon(async () => await halves() === '2,3,5,6,7'), 'one half hour can be taken out again');
    await cell(bella, 'Mon 10am').focus(); await bella.keyboard.press('Enter'); check(await soon(async () => await halves() === '2,3,4,5,6,7'), 'the keyboard works too');
    await drag('Tue 9am', 'Wed 9:30am'); check(await soon(async () => await halves() === '2,3,4,5,6,7,50,51,98,99'), 'dragging sideways fills several days');
    // ---- a finger: a tap picks one, hold and drag picks many, a quick swipe only scrolls
    const ph = await open('bella', 'team', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), cdp = await ph.context().newCDPSession(ph);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await cell(ph, 'Thu 12pm').evaluate(e => e.scrollIntoView({ block: 'center', behavior: 'instant' })); await ph.waitForTimeout(300);
    const [x, y] = await mid(cell(ph, 'Thu 11am')), [, y2] = await mid(cell(ph, 'Thu 12:30pm'));
    await touch('touchStart', x, y); await touch('touchEnd'); check(await soon(async () => (await halves()).endsWith(',150')), 'phone: a tap picks one half hour');
    await ph.waitForTimeout(400); await touch('touchStart', x, y + 26); await ph.waitForTimeout(450); for (let i = 1; i <= 6; i++) await touch('touchMove', x, y + 26 + (y2 - y - 26) * i / 6); await touch('touchEnd');
    check(await soon(async () => (await halves()).endsWith(',150,151,152,153')), 'phone: hold and drag picks several'); const now = await halves(), sy = await ph.evaluate(() => scrollY);
    await ph.waitForTimeout(400); await touch('touchStart', x, 500); for (let i = 1; i <= 8; i++) await touch('touchMove', x, 500 - i * 25); await touch('touchEnd'); await ph.waitForTimeout(700);
    check(await halves() === now && await ph.evaluate(() => scrollY) > sy, 'phone: a swipe scrolls the page and changes nothing');
    check(await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'phone: the week fits the screen'); await shot(ph, 'phone-week');
    const top = await ph.evaluate(() => { const h = document.querySelector('.week thead th:nth-child(2)').getBoundingClientRect(); return document.elementFromPoint(h.x + h.width / 2, h.y + h.height / 2)?.textContent; });
    check(top === 'Mon', 'the day names stay in sight while scrolling');
    await ph.goto(BASE + '#translate'); await ph.locator('main[data-page=translate] table').waitFor(); await shot(ph, 'phone-translate');
    check((await ph.locator('main table tr:nth-child(2) td b').first().boundingBox()).width > 180, 'phone: titles in the Translate list are readable'); await ph.context().close();
    // ---- meetings
    const at = d => new Date(Date.now() + d * 864e5 + 8 * 36e5).toISOString().slice(0, 11) + '14:30', news = async re => (await q('select user_id, body from notifications where id > $1', [mark])).filter(n => re.test(n.body) && n.body.includes(TAG));
    await abd.click('[data-act=meeting]:not([data-e])'); await abd.fill('#dlg [name=title]', TAG); await abd.fill('#dlg [name=when]', at(9)); await abd.fill('#dlg [name=link]', 'https://zoom.us/j/123');
    await abd.selectOption('#dlg [name=every]', '1'); await abd.fill('#dlg [name=times]', '3');
    await abd.evaluate(() => { const b = document.querySelector('#dlg [value=ok]'); b.click(); b.click(); b.click(); });
    await abd.locator('.comment', { hasText: TAG }).first().waitFor();
    const ms = await q('select * from meetings where title = $1 order by starts_at', [TAG]);
    check(ms.length === 3 && ms[1].starts_at - ms[0].starts_at === 6048e5, 'clicking three times still schedules once: a weekly meeting on 3 dates');
    const told = await news(/^New meeting/);
    check(new Set(told.map(n => n.user_id)).size === told.length && told.length > 3 && /and 2 more dates/.test(told[0].body), 'each person hears about the whole series once');
    check(/2:30pm \(Singapore time\)/.test(told.find(n => n.user_id === ids.Bella)?.body), 'the notification says the time where the person is');
    await bella.reload(); const mine = bella.locator('.comment', { hasText: TAG }).first(); await mine.waitFor();
    check(await mine.locator('a', { hasText: 'Join' }).getAttribute('href') === 'https://zoom.us/j/123' && await mine.locator('[data-act=dropMeeting]').count() === 0, 'everyone gets the Join button, only organisers can cancel'); await shot(bella, 'meeting');
    const [dl] = await Promise.all([bella.waitForEvent('download'), mine.locator('[data-act=toCal]').click()]), ics = require('fs').readFileSync(await dl.path(), 'utf8');
    check(ics.includes('DTSTART:' + ms[0].starts_at.toISOString().replace(/[-:]|\.\d+/g, '')) && ics.includes('SUMMARY:' + TAG), 'the calendar file has the right time');
    await db.query('update meetings set day_sent = true where id = $1', [ms[0].id]);
    await abd.locator(`[data-act=meeting][data-e="${ms[0].id}"]`).click(); await abd.fill('#dlg [name=notes]', 'We agreed'); await abd.click('#dlg [value=ok]');
    await soon(async () => (await one('select notes from meetings where id = $1', [ms[0].id])).notes === 'We agreed'); check(!(await news(/^Meeting moved/)).length, 'adding notes tells nobody');
    await abd.waitForTimeout(800); await abd.locator(`[data-act=meeting][data-e="${ms[0].id}"]`).click(); await abd.fill('#dlg [name=when]', at(10)); await abd.click('#dlg [value=ok]');
    check(await soon(async () => (await news(/^Meeting moved/)).length > 3) && !(await one('select day_sent from meetings where id = $1', [ms[0].id])).day_sent, 'moving it tells everyone, and they are reminded again');
    await abd.waitForTimeout(800); await abd.locator(`[data-act=dropMeeting][data-v="${ms[1].id}"]`).click(); await abd.selectOption('#dlg [name=which]', 'on'); await abd.click('#dlg [value=ok]');
    check(await soon(async () => (await q('select 1 from meetings where title = $1', [TAG])).length === 1) && /and the 1 after it/.test((await news(/^Meeting cancelled/))[0]?.body), 'this date and all later ones can be cancelled together, with one notification');
    check((await api1.from('meetings').delete().eq('id', ms[0].id).select()).data?.length === 0, 'a translator cannot cancel a meeting');
    check(!!(await api2.from('meetings').insert({ title: TAG, starts_at: new Date().toISOString(), link: 'javascript:alert(1)' })).error, 'only real web links are accepted');
    // ---- announcements
    const an = (await api2.from('announcements').insert({ body: TAG, roles: ['web'] }).select('id').single()).data.id; await abd.reload();
    await abd.locator(`[data-act=announce][data-v="${an}"]`).click(); await abd.fill('#dlg [name=body]', TAG + ' corrected'); await abd.click('#dlg [value=ok]');
    check(await soon(async () => { const r = await one('select body, roles from announcements where id = $1', [an]); return r.body === TAG + ' corrected' && r.roles.join() === 'web'; }), 'a post can be corrected and keeps who it is for');
    await api1.from('announcements').delete().eq('id', an); check(!!await one('select 1 from announcements where id = $1', [an]) && !!(await api2.from('announcements').update({ author: ids.Bella }).eq('id', an)).error, 'a translator cannot remove it, and nobody can change who posted it');
    // ---- one translator per text
    text = (await api2.from('texts').insert({ tradition: 'Extra-Biblical Jewish', title: TAG }).select('id').single()).data.id; const seg = (await api2.from('segments').insert({ text_id: text, n: 1, body: 'zz check' }).select('id').single()).data.id, parts = [{ segment_id: seg, body: 'x' }];
    await db.query("insert into jobs (text_id, lang, sent_at) values ($1, 'ar', now()) on conflict (text_id, lang) do update set sent_at = now()", [text]);   // sent out, as an organiser would
    await api1.rpc('claim_job', { t: text, l: 'ar' }); const r2 = await api2.rpc('save_translation', { t: text, l: 'ar', parts });
    check(/Bella is already working/.test(r2.error?.message), 'nobody can save over a text someone else has');
    await abd.goto(BASE + '#text/' + text + '/ar'); await abd.locator('main h1').waitFor(); check(await soon(async () => /Bella is working on this text/.test(await abd.locator('main').innerText())) && !await abd.locator('textarea[data-seg]').count(), 'their page says who has it');
    const del = abd.locator('main [data-act=dropText]'), own = await del.count(); await abd.goto(BASE + '#text/49/ar'); await abd.locator('main h1', { hasText: (await one('select title from texts where id = 49')).title }).waitFor(); await abd.locator('#refs').waitFor();
    check(own === 1 && await del.count() === 0, 'only texts added in the dashboard have a Delete button');
    await api1.rpc('release_job', { t: text, l: 'ar' }); check(!(await api2.rpc('save_translation', { t: text, l: 'ar', parts })).error && (await one('select assignee from jobs where text_id = $1', [text])).assignee === ids.Abd, 'after it is given back, the next person to save has it');
    // ---- deleting texts
    check(/already has translations/.test((await api2.rpc('delete_text', { t: text })).error?.message) && /spreadsheet/.test((await api2.rpc('delete_text', { t: 49 })).error?.message) && !!(await api1.rpc('delete_text', { t: text })).error, 'translated texts, texts from the sheet, and other people\'s texts cannot be deleted');
    await db.query('delete from segment_translations where segment_id = $1', [seg]); check(!(await api2.rpc('delete_text', { t: text })).error && !await one('select 1 from texts where id = $1', [text]), 'a text added by mistake can be deleted');
    // ---- a new account, then a pseudonym: the username follows the name, the password and the account stay
    const u1 = 'zz.pseudo.' + Date.now(), nm = async t => { await abd.locator('#dlg [name=name]').fill(t); };
    await abd.goto(BASE + '#people'); await abd.locator('main[data-page=people] h1').waitFor(); await abd.click('[data-act=addPerson]');
    check(await abd.locator('#dlg label', { hasText: 'Head of Ancient Languages' }).count() === 1, '"Head of Ancient Languages" is in the list of roles');
    await nm(u1.replace(/\./g, ' ')); await abd.fill('#dlg [name=email]', u1 + '@intertextualquran.com'); const pw = await abd.inputValue('#dlg [name=password]'); await abd.locator('#dlg label', { hasText: 'Head of Ancient Languages' }).locator('input').check(); await abd.locator('#dlg [name=langs][value=el]').check(); await abd.click('#dlg [value=ok]');
    await abd.locator('#dlg textarea[name=body]').waitFor(); const wm = await abd.inputValue('#dlg textarea[name=body]');
    check(wm.includes('Username: ' + u1 + '@') && wm.includes('Initial password: ' + pw) && wm.includes('Go to "Your account" to change your password, and download the dashboard as an app for quicker access. The Help page shows how everything works in a few minutes.\n\nSo glad to have you with us!'), 'the welcome message has Mary\'s wording'); await shot(abd, 'welcome');
    await abd.click('#dlg [value=no]'); renamed = (await one('select id from auth.users where email = $1', [u1 + '@intertextualquran.com'])).id;
    const anc = await api(); await anc.auth.signInWithPassword({ email: u1 + '@intertextualquran.com', password: pw });
    check(!(await anc.from('announcements').insert({ body: TAG + ' anc' })).error && !!(await anc.rpc('usernames')).error && !!(await anc.rpc('create_account', { email: 'zz-no@intertextualquran.com', password: pw + 'x', name: 'x', roles: [], langs: [], maybe: [] })).error, 'they can do what the Head of Modern Languages can, but not manage accounts');
    await abd.locator(`[data-act=person][data-v="${renamed}"]`).click(); await abd.locator('#dlg [name=username]').waitFor(); await nm('Zz Étoile ' + u1.slice(-6)); const u2 = await abd.inputValue('#dlg [name=username]'); await shot(abd, 'rename');
    check(u2 === 'zz.etoile.' + u1.slice(-6), 'changing the name changes the username with it'); await abd.click('#dlg [value=ok]'); await abd.locator('#dlg textarea[name=body]').waitFor();
    check((await abd.inputValue('#dlg textarea[name=body]')).includes(u2 + '@intertextualquran.com'), 'there is a message to tell them'); await abd.click('#dlg [value=no]');
    const si = async u => (await (await api()).auth.signInWithPassword({ email: u + '@intertextualquran.com', password: pw })).data.user?.id;
    check(await si(u2) === renamed && !await si(u1), 'the new username signs in to the same account with the same password, the old one does not');
    check(/already has/.test((await api2.rpc('set_username', { person: renamed, username: 'Bella' })).error?.message) && !!(await api2.rpc('set_username', { person: renamed, username: 'a b' })).error && !!(await api1.rpc('set_username', { person: renamed, username: 'zz-x' })).error && !!(await api1.rpc('usernames')).error && !!(await anon.rpc('set_username', { person: renamed, username: 'zz-x' })).error, 'a taken or odd username is refused, and only admins can change or see them');
    // ---- removing access
    const email = 'zz-fix@intertextualquran.com'; person = (await api2.rpc('create_account', { email, password: PW + '-9', name: TAG, roles: ['translator'], langs: ['ar'], maybe: [] })).data;
    const gone = await api(); await gone.auth.signInWithPassword({ email, password: PW + '-9' }); const saw = (await gone.from('texts').select('id').limit(1)).data.length;
    check(!!(await api1.rpc('remove_access', { person })).error && !!(await api2.rpc('remove_access', { person: ids.Abd })).error, 'only admins can remove access, and not their own');
    await abd.goto(BASE + '#people'); await abd.locator(`[data-act=removeAccess][data-v="${person}"]`).click(); await abd.locator('main tr', { hasText: TAG }).locator('text=No access').waitFor();
    check(saw === 1 && !(await gone.from('texts').select('id').limit(1)).data?.length && !!await one('select 1 from profiles where id = $1', [person]), 'after "Remove access" they see nothing, and their name stays');
    // ---- pages that break
    await bella.evaluate(t => { setTimeout(() => Promise.reject(Error(t)), 0); setTimeout(() => Promise.reject(Error('Failed to fetch')), 0); }, TAG);
    check(await soon(async () => (await q('select 1 from client_errors where message like $1', ['%' + TAG + '%'])).length === 1) && (await q('select 1 from notifications where id > $1 and body like $2 and user_id = $3', [mark, 'Something broke for Bella%', ids.Abd])).length === 1 && !await one("select 1 from client_errors where message like '%Failed to fetch%'"), 'admins hear when a page breaks, but not about a lost connection');
    check(!(await api1.from('client_errors').select('*')).data?.length && !!(await anon.rpc('report_error', { page: 'x', message: 'x' })).error, 'translators cannot read those reports and strangers cannot send them');
    // ---- quicker pages
    let n = 0; bella.on('request', r => r.url().includes('/rest/v1/') && n++); await bella.goto(BASE + '#help'); await bella.locator('main[data-page=help] h1').waitFor(); await bella.waitForTimeout(600); n = 0; await bella.goto(BASE + '#account'); await bella.locator('main[data-page=account] h1').waitFor(); await bella.goto(BASE + '#help'); await bella.locator('main[data-page=help] h1').waitFor();
    check(n < 8, `moving between pages does not load everything again (${n} requests, was about 40)`);
    check(!errs.filter(e => !e.includes(TAG) && !/Failed to fetch/.test(e)).length, 'no errors on any page ' + errs.filter(e => !e.includes(TAG)).slice(0, 2).join(' | '));
  } catch (e) { fail.push('FAIL stopped: ' + e.message.split('\n').slice(0, 3).join(' ')); }
  finally {
    await db.query('delete from meetings where title = $1', [TAG]); await db.query("delete from announcements where body like $1", [TAG + '%']); await db.query('delete from client_errors where message like $1', ['%' + TAG + '%']);
    if (text) await db.query('delete from texts where id = $1', [text]);
    if (renamed) { await db.query('delete from activity where actor = $1', [renamed]); await db.query('delete from auth.users where id = $1', [renamed]); }
    if (person) { await db.query('delete from activity where actor = $1', [person]); await db.query('delete from auth.users where id = $1', [person]); }
    await db.query('delete from notifications where id > $1', [mark]); await db.query('delete from activity where id > $1', [act]); await db.query('delete from availability where user_id = $1', [ids.Bella]);
    for (const r of before) await db.query('insert into availability (user_id, half) values ($1, $2)', [ids.Bella, r.half]);
    for (const r of tzs) await db.query('update profiles set device_tz = $2 where id = $1', [r.id, r.device_tz]);
    await db.end(); await b.close();
  }
  console.log([...out, ...fail].join('\n')); console.log(`\n${out.length} ok, ${fail.length} failed`); process.exit(fail.length ? 1 : 0);
})();
