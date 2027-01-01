// Checks the spreadsheet sync and the control room: what comes in, what is stopped, what translators see before and
// after it is sent out. Uses small made-up changes to the sheet copy given as an argument. Local dashboard and database only.
// Usage: npx supabase functions serve --env-file supabase/functions/.env   (in another window), then node tools/check-control.js <sheet.xlsx>
// It syncs that sheet into the local database first, so use the copy that is already loaded there.
const { chromium } = require('playwright-core'), { Client } = require('pg'), { createClient } = require('@supabase/supabase-js'), XLSX = require('../final/xlsx.full.min.js'), fs = require('fs');
const BASE = 'http://127.0.0.1:8800/admin/', API = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only', TAG = 'zz control ' + Date.now();
const SECRET = /^SYNC_SECRET=(.+)$/m.exec(fs.readFileSync(__dirname + '/../supabase/functions/.env', 'utf8'))[1].trim(), SHEET = process.argv[2] || __dirname + '/../final/IQP_Database (Suha).xlsx';
const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
const fetchSync = async () => { const r = await fetch(API + '/functions/v1/sync?fetch', { method: 'POST', headers: { 'x-sync-secret': SECRET }, body: '{}' }); return r.ok ? r.json() : r.status; };
const post = async (body, secret = SECRET) => { const r = await fetch(API + '/functions/v1/sync', { method: 'POST', headers: { 'x-sync-secret': secret }, body }); return r.ok ? r.json() : r.status; };
// the sheet with one change made to its first tab, as the file Google would send
const sheet = fn => { if (!fn) return fs.readFileSync(SHEET);   // untouched: writing it again would lose the italics
  const wb = XLSX.read(fs.readFileSync(SHEET)), name = wb.SheetNames.find(n => /jewish/i.test(n)), ws = wb.Sheets[name], aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
  const next = fn(aoa) || aoa; wb.Sheets[name] = XLSX.utils.aoa_to_sheet(next); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
  const q = async (s, a) => (await db.query(s, a)).rows, one = async (s, a) => Object.values((await q(s, a))[0] || {})[0], errs = [], b = await chromium.launch({ channel: 'chrome' });
  const open = async (who, page, viewport = { width: 1440, height: 900 }) => { const p = await (await b.newContext({ viewport, serviceWorkers: 'block' })).newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(BASE); await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', PW); await p.click('.wide'); await p.locator('nav[aria-label=Main]').waitFor({ state: 'attached' }); await p.goto(BASE + '#' + page); await p.locator(`main[data-page="${page}"] h1`).waitFor(); return p; };
  const api = async who => { const c = createClient(API, KEY, { auth: { persistSession: false } }); if (who) await c.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: PW }); return c; };
  const until = async (fn, ms = 9000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise(r => setTimeout(r, 250))) if (await fn()) return true; return false; };
  const marks = (await q('select (select coalesce(max(id),0) from notifications) n, (select coalesce(max(id),0) from sheet_syncs) s, (select coalesce(max(id),0) from activity) a, (select coalesce(max(id),0) from jobs) j'))[0];
  const last = () => q('select * from sheet_syncs order by id desc limit 1').then(r => r[0]), told = (s, kind) => one('select count(*)::int from notifications where id > $1 and body like $2 and kind = $3', [marks.n, s, kind]);
  const admins = await one("select count(distinct ur.user_id)::int from user_roles ur join role_perms rp on rp.role = ur.role where rp.perm = 'accounts'");
  try {
    // ---- the sync
    await until(async () => typeof await post('') === 'object');   // the function may still be starting
    check(await post('', 'wrong') === 401 && typeof await post(sheet(), 'wrong') === 'number', 'without the secret nothing can be sent in');
    const base = await post(sheet()); check(['ok', 'same'].includes(base.status), 'the sheet as it is loads: ' + JSON.stringify(base));
    check((await post(sheet())).status === 'same', 'the same sheet a second time changes nothing');
    check((await post('')).due === false, 'no sync is due right after one');
    const counts = () => one("select (select count(*) from texts) || '|' || (select count(*) from segments) || '|' || (select count(*) from focus_points) || '|' || (select count(*) from focus_point_texts)"), before = await counts();

    // find the columns and a full row to copy
    const H = 0; let T, S, row; sheet(a => { const h = a[0].map(c => String(c).trim().toLowerCase()); T = h.indexOf('antecedent'); S = h.indexOf('source text'); });
    sheet(a => { row = a.slice(H + 1).find(r => String(r[S]).length > 60 && r[T]); });
    const withNew = body => sheet(a => { const r = [...row]; r[T] = TAG; r[S] = body; return [...a, r]; });
    const add = await post(withNew('The first line of the test. The second line of the test.')), text = await one('select id from texts where title = $1', [TAG]);
    check(add.status === 'ok' && !!text && (await last()).changes.added.some(x => +x.id === +text), 'a new row in the sheet comes in as a new text');
    check(await told('1 new text came in%', 'team') === admins, 'admins are told that it came in');

    // ---- held until sent out
    const bella = await api('bella'), segs = (await q('select id from segments where text_id = $1 order by n', [text])).map(r => r.id);
    const save = c => c.rpc('save_translation', { t: +text, l: 'ar', parts: segs.map(id => ({ segment_id: id, body: 'نص ' + id })) });
    check(/not been sent out/.test((await bella.rpc('claim_job', { t: +text, l: 'ar' })).error?.message) && /not been sent out/.test((await save(bella)).error?.message), 'a translator cannot take or translate it before it is sent out');
    for (const [m, r] of [['send texts out', bella.rpc('send_out', { texts: [+text], l: 'ar', who: null, due_on: null })], ['ask for a sync', bella.rpc('sync_now')], ['read the sync history', bella.from('sheet_syncs').select('*')], ['change the sync state', bella.from('sheet_sync_state').update({ anyway: true }).eq('id', true).select()]]) { const x = await r; check(!!x.error || !x.data?.length, 'a translator cannot ' + m); }
    const anon = await api(); check(!!(await anon.rpc('sync_now')).error && !!(await anon.rpc('send_out', { texts: [+text], l: 'ar', who: null, due_on: null })).error && !!(await anon.from('sheet_syncs').select('*')).error, 'someone signed out can do none of it');
    const bp = await open('bella', 'translate');
    check(!(await bp.locator('main').innerText()).includes(TAG) && await bp.locator('nav a[href="#control"]').count() === 0, 'it is not in her list, and she has no control room');
    await bp.goto(BASE + `#text/${text}/ar`); await bp.locator('.note', { hasText: 'has not been sent out yet' }).waitFor(); check(await bp.locator('main textarea[data-seg]').count() === 0, 'she can read it but not type in it');
    await bp.goto(BASE + '#translate'); await bp.locator('main[data-page="translate"] h1').waitFor();

    const abd = await open('abd', 'control'); await abd.selectOption('#cl', 'ar'); await abd.locator('#sendout[data-l=ar]').waitFor(); const tr = abd.locator('tr', { hasText: TAG }); await tr.waitFor();
    check(await tr.locator('.pill', { hasText: 'New' }).count() === 1 && await abd.locator('#sendout').isDisabled(), 'the control room shows it as new, and nothing is ticked');
    await abd.fill('#q', TAG); await abd.check('#pickall'); check(await abd.locator('#sendout').innerText() === 'Send out 1 text', 'ticking all after a search ticks only what is shown');
    const ids = Object.fromEntries((await q('select name, id from profiles')).map(r => [r.name, r.id]));
    await abd.click('#sendout'); await abd.selectOption('#dlg [name=who]', ids.Bella); await abd.fill('#dlg [name=due]', new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10)); await abd.click('#dlg button[value=ok]');
    check(await until(async () => await bp.locator('main tr', { hasText: TAG }).count() === 1), 'after sending, it appears in her list by itself');
    check(await told(`"${TAG}" (Arabic) was assigned to you`, 'assign') === 1, 'she gets one notification');
    check(await until(async () => await abd.locator('tr', { hasText: TAG }).count() === 0), 'it leaves the waiting list');
    const job = (await q("select * from jobs where text_id = $1 and lang = 'ar'", [text]))[0]; check(job.assignee === ids.Bella && !!job.due && !!job.sent_at, 'person and due date are saved');
    const mine = abd.locator('details', { hasText: 'Bella' }).filter({ hasText: TAG }).last(); await mine.locator('summary').click(); await mine.locator('.row', { hasText: TAG }).locator('[data-act=holdBack]').click();
    check(await until(async () => !(await one('select sent_at from jobs where id = $1', [job.id]))) && await until(async () => await bp.locator('main tr', { hasText: TAG }).count() === 0), 'an admin can take it back, and it leaves her list');
    const A = await api('abd'); check((await A.rpc('send_out', { texts: [+text], l: 'ar', who: null, due_on: null })).data === 1 && await told(`"${TAG}" is ready to translate into Arabic`, 'assign') >= 1, 'it can go to everyone who translates into the language');
    check(!(await save(bella)).error, 'now she can translate it'); check(!!(await A.rpc('hold_back', { job: +job.id })).error, 'once started it cannot be taken back');
    check((await A.rpc('send_out', { texts: [+text], l: 'ar', who: ids.Abd, due_on: null })).data === 0, 'sending to someone else does not take it from her');
    check(!!(await A.rpc('send_out', { texts: [+text], l: 'ar', who: ids.Tom, due_on: null })).error, 'it cannot go to someone who does not translate');

    // ---- changes in the sheet
    await post(withNew('The first line of the test. The second line was changed.'));
    check((await last()).changes.changed.some(x => +x.id === +text) && await one('select status from jobs where id = $1', [job.id]) === 'outdated', 'changed English marks the translation as needing an update');
    await bella.auth.getSession(); await A.from('segments').update({ body: 'Edited in the dashboard.' }).eq('id', segs[0]);
    const again = await post(withNew('The first line of the test. The second line was changed again.'));
    check(await one('select body from segments where id = $1', [segs[0]]) === 'Edited in the dashboard.' && again.status === 'same', 'English edited in the dashboard is not overwritten');
    await q('update english_edits set copied = true where text_id = $1', [text]);
    await post(sheet(a => { const r = [...row]; r[T] = TAG + ' renamed'; r[S] = 'The first line of the test. The second line was changed again.'; return [...a, r]; }));
    const n1 = await q('select id, title from texts where title like $1', [TAG + '%']);
    await post(sheet(a => { const r = [...row]; r[T] = TAG + ' renamed twice'; r[S] = 'The first line of the test. The second line was changed again.'; return [...a, r]; }));
    const n2 = (await q('select id, title from texts where title = $1', [TAG + ' renamed twice']))[0];
    check(n2 && n1.some(x => x.id === n2.id) && (await last()).changes.renamed.length === 1, 'a new title for the same English is the same text');
    const s0 = await one('select count(*)::int from sheet_syncs'); await post(sheet());
    check((await last()).changes.gone.some(x => +x.id === +n2.id) && !!(await one('select left_sheet_at from texts where id = $1', [n2.id])), 'a text that leaves the sheet is kept and listed');

    // ---- something wrong with the sheet
    const held = await post(sheet(a => a.slice(0, H + 6))), now = await counts();
    check(held.status === 'held' && /missing/.test(held.message), 'a sheet with most texts missing is not loaded: ' + held.message);
    check(+now.split('|')[2] >= +before.split('|')[2], 'and nothing was removed');
    check(await told('The spreadsheet was not loaded%', 'team') === admins, 'admins are told'); await post(sheet(a => a.slice(0, H + 6))); check(await told('The spreadsheet was not loaded%', 'team') === admins, 'only once for the same problem');
    check(await until(async () => await abd.locator('[data-act=syncAnyway]').count() === 1), 'the control room shows the problem by itself');
    if (process.env.SHOTS) await abd.screenshot({ path: process.env.SHOTS + '/held.png' });
    const junk = await post('this is not a spreadsheet'); check(junk.status === 'failed' || junk.status === 'held', 'a broken file changes nothing: ' + junk.message);
    check((await post(sheet())).status !== 'held' && !(await one('select problem from sheet_sync_state')), 'the next good sheet clears the problem');
    await abd.locator('[data-act=syncNow]:not([disabled])').click(); await abd.locator('[data-act=syncNow][disabled]').waitFor(); check(await until(async () => (await post('')).due === true), '"Sync now" asks for one at the next minute');
    await post(sheet()); check((await post('')).due === false && await until(async () => await abd.locator('[data-act=syncNow]:not([disabled])').count() === 1), 'and it is answered once');
    await q("update sheet_sync_state set checked_at = now() - interval '4 hours'"); await q('select sync_watch()'); await q('select sync_watch()');
    check(await told('The spreadsheet sync has stopped%', 'team') === admins, 'if nothing comes in for three hours, admins are told once');
    await post(sheet());

    // ---- reading the sheet through its link: this stands in for Google (SHEET_URL in supabase/functions/.env points at port 8899)
    let answer = [200, fs.readFileSync(SHEET)], hits = 0; const google = require('http').createServer((_, r) => { hits++; r.writeHead(answer[0]); r.end(answer[1]); }).listen(8899);
    try {
      check((await fetchSync()).due === false && hits === 0, 'the sheet is not fetched when no sync is due');
      await A.rpc('sync_now'); check((await fetchSync()).status === 'same' && hits === 1 && (await post('')).due === false, 'when one is due it is fetched and read');
      await A.rpc('sync_now'); answer = [503, 'busy']; check(typeof await fetchSync() === 'number' && (await post('')).due === true && !(await one('select problem from sheet_sync_state')), 'a hiccup at Google is tried again, without an alarm');
      answer = [200, '<html>Sign in</html>']; const shut = await fetchSync(); check(shut.status === 'failed' && /Anyone with the link/.test(shut.message), 'a sheet that is no longer shared is reported');
      answer = [200, fs.readFileSync(SHEET)]; await q("delete from vault.secrets where name = 'sync'"); await A.rpc('sync_now'); await q('select sync_tick()'); await new Promise(r => setTimeout(r, 1500)); check((await post('')).due === true, 'without its key in the vault the database asks for nothing');
      await q("select vault.create_secret($1, 'sync')", [JSON.stringify({ url: 'http://host.docker.internal:54321/functions/v1/sync', secret: SECRET })]); await q('select sync_tick()');
      check(await until(async () => (await post('')).due === false) && !(await one('select problem from sheet_sync_state')), 'with it, the database gets the sheet synced by itself');
      check(!!(await bella.rpc('sync_tick')).error, 'nobody can set it off from outside');
    } finally { google.close(); google.closeAllConnections(); await q("delete from vault.secrets where name = 'sync'"); }

    // ---- phone
    const ph = await open('abd', 'control', { width: 390, height: 844 }); check(await ph.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'nothing runs off a phone screen');
    await ph.locator('[data-pick]').nth(20).check(); check(await ph.locator('#sendout').evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom < innerHeight && document.elementFromPoint(r.x + 5, r.y + 5) === e; }), 'the send button stays in reach down the list');
    if (process.env.SHOTS) await ph.screenshot({ path: process.env.SHOTS + '/phone-down.png' });
    check(!errs.length, 'no page errors ' + errs.join(' | '));
  } catch (e) { fail.push('FAIL stopped: ' + e.message.split('\n').slice(0, 7).join(' ')); }
  await b.close();
  await q('delete from english_edits where text_id in (select id from texts where title like $1)', [TAG + '%']); await q('delete from texts where title like $1', [TAG + '%']);
  await q('delete from notifications where id > $1', [marks.n]); await q('delete from sheet_syncs where id > $1', [marks.s]); await q('delete from activity where id > $1', [marks.a]);
  await db.end();
  console.log([...fail, ...out].join('\n')); console.log(`${out.length} passed, ${fail.length} failed`); process.exit(fail.length ? 1 : 0);
})();
