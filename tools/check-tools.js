// Checks own passwords, two-step sign-in, translation versions, section comments, italics, the glossary,
// pasting an earlier translation, the website preview, reminders and the weekly summary.
// Local database only; puts back what it changes.
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const { Client } = require('pg');
const crypto = require('crypto');
const BASE = 'http://127.0.0.1:8800/admin/', API = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only', TAG = 'ztools' + Date.now();
const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
// The 6-digit code an authenticator app would show (RFC 6238).
function totp(secret, at = Date.now()) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', bits = secret.replace(/=+$/, '').toUpperCase().split('').map(c => abc.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2))), msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = crypto.createHmac('sha1', key).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
if (totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000) !== '287082') throw Error('totp self-check');   // RFC 6238 test vector

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
  const one = async (s, a) => (await db.query(s, a)).rows[0];
  const api = async (who, pw = PW) => { const c = createClient(API, KEY, { auth: { persistSession: false } }); const { error } = await c.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: pw }); if (error) throw error; return c; };
  const ok = async p => { const { data, error } = await p; if (error) throw error; return data; };
  const err = async p => (await p).error?.message || '';
  const mark = { act: (await one('select coalesce(max(id),0) n from activity')).n, note: (await one('select coalesce(max(id),0) n from notifications')).n };
  const t = (await one("select t.id from texts t join segments s on s.text_id = t.id where t.kind = 'source' and t.title_italics <> '[]' and not exists (select 1 from jobs j where j.text_id = t.id and j.lang = 'ar') and exists (select 1 from focus_point_texts l where l.text_id = t.id) group by t.id having count(*) between 2 and 4 order by t.id limit 1")).id;
  const segs = (await db.query('select id, body from segments where text_id = $1 order by n', [t])).rows;
  const ids = { sv: (await one("select id from profiles where name = 'SV'")).id, bella: (await one("select id from profiles where name = 'Bella'")).id };
  const b = await chromium.launch({ channel: 'chrome' }), errs = []; let numText = 0;
  try {
    // ---------- versions ----------
    const bella = await api('bella'), parts = v => segs.map((s, i) => ({ segment_id: +s.id, body: `${v} ${i}` }));
    await db.query("insert into jobs (text_id, lang, sent_at) values ($1, 'ar', now()) on conflict (text_id, lang) do update set sent_at = now()", [t]);   // sent out, as an organiser would
    await ok(bella.rpc('save_translation', { t, l: 'ar', parts: parts(TAG + 'a') }));
    await ok(bella.rpc('save_translation', { t, l: 'ar', parts: [{ segment_id: +segs[0].id, body: TAG + 'b 0' }, { segment_id: +segs[1].id, body: TAG + 'a 1' }] }));
    const vs = (await db.query('select segment_id, body from translation_versions where segment_id = any($1) and lang = $2 order by id', [segs.map(s => s.id), 'ar'])).rows;
    check(vs.filter(v => v.segment_id === segs[0].id).length === 2 && vs.filter(v => v.segment_id === segs[1].id).length === 1, 'every saved change is kept as a version; saving the same words again adds none');
    check((await ok(bella.from('translation_versions').select('id').in('segment_id', segs.map(s => s.id)))).length === vs.length, 'translators can read the versions');
    check(/permission|denied|policy/i.test(await err(bella.from('translation_versions').insert({ segment_id: segs[0].id, lang: 'ar', body: 'x', source_body: 'x' }))), 'nobody can write versions directly');
    const job = await one("select id from jobs where text_id = $1 and lang = 'ar'", [t]);

    // ---------- comments on a section ----------
    const sara = await api('arp1'), pa = await api('pa');
    await ok(sara.from('job_comments').insert({ job_id: job.id, segment_id: segs[1].id, body: TAG + ' word order' }));
    const c = await one('select id from job_comments where body = $1', [TAG + ' word order']);
    check(!!(await one("select 1 x from notifications where user_id = $1 and body like 'New comment on%' and id > $2", [ids.bella, mark.note])), 'the translator is told about a comment on their text');
    check(/language/i.test(await err(pa.rpc('sort_comment', { comment: c.id, done: true }))), 'someone in another language cannot mark it sorted');
    await ok(bella.rpc('sort_comment', { comment: c.id, done: true }));
    check(!!(await one('select sorted_by from job_comments where id = $1', [c.id])).sorted_by, 'the translator marks it sorted');
    await ok(bella.rpc('sort_comment', { comment: c.id, done: false }));

    const sv = await api('sv');
    await db.query("delete from role_perms where role = 'translator' and perm = 'sheets'");   // the Glossary must not depend on the Spreadsheets page
    // ---------- glossary, italics ----------
    check((await ok(bella.from('sheets').select('name'))).some(x => x.name === 'Glossary') && (await ok(sv.from('sheets').select('name'))).some(x => x.name === 'Glossary'), 'everyone on the team can read the Glossary');
    check((await one("select count(*)::int n from segments where italics <> '[]'")).n > 0 && (await one("select count(*)::int n from texts where title_italics <> '[]'")).n > 100, 'italics from the spreadsheet are kept for titles and sentences');

    await db.query("insert into role_perms (role, perm) values ('translator', 'sheets')");
    // ---------- passwords ----------
    check(/not right/i.test(await err(sv.rpc('change_my_password', { old_password: 'wrong-one-123', new_password: 'a-new-one-4567' }))), 'changing your password needs the current one');
    check(/at least/i.test(await err(sv.rpc('change_my_password', { old_password: PW, new_password: 'short' }))), 'a short new password is refused');
    await ok(sv.rpc('change_my_password', { old_password: PW, new_password: 'a-new-one-4567' }));
    check(!!(await api('sv', 'a-new-one-4567')) && !!(await one('select own_password from profiles where id = $1', [ids.sv])).own_password, 'the new password works, and the person is no longer asked to change it');
    await ok((await api('mary')).rpc('set_password', { person: ids.sv, password: PW }));
    check(!(await one('select own_password from profiles where id = $1', [ids.sv])).own_password, 'once an admin sets it again, they are asked to choose their own');

    // ---------- two-step sign-in ----------
    const sv1 = await api('sv'), f = await ok(sv1.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Phone' }));
    await ok(sv1.auth.mfa.challengeAndVerify({ factorId: f.id, code: totp(f.totp.secret) }));
    const sv2 = await api('sv'), seen = async c => (await ok(c.from('jobs').select('id'))).length;
    check(await seen(sv2) === 0 && /Finish signing in/.test(await err(sv2.rpc('change_my_password', { old_password: PW, new_password: 'whatever-12345' }))), 'with two-step on, the password alone shows nothing and changes nothing');
    check((await err(sv2.from('profiles').update({ name: 'SV' }).eq('id', ids.sv).select())) === '' && (await one('select name from profiles where id = $1', [ids.sv])).name === 'SV', 'and cannot edit their profile');
    await ok(sv2.auth.mfa.challengeAndVerify({ factorId: f.id, code: totp(f.totp.secret, Date.now() + 30000) }));
    check(await seen(sv2) > 0, 'after the code, everything is there');
    check(/admin/i.test(await err(sv2.rpc('reset_second_step', { person: ids.bella }))), 'only admins can reset someone\'s two-step sign-in');
    const mary = await api('mary');
    check((await ok(mary.rpc('second_step_people'))).includes(ids.sv), 'admins see who has it on');
    await ok(mary.rpc('reset_second_step', { person: ids.sv }));
    check(!(await one('select 1 x from auth.mfa_factors where user_id = $1', [ids.sv])) && await seen(await api('sv')) > 0, 'an admin resets it for a lost phone, and the password works on its own again');

    // ---------- reminders and the weekly summary ----------
    await db.query("update jobs set due = current_date - 2, assignee = $2 where id = $1", [job.id, ids.bella]);
    await db.query('select send_reminders()'); await db.query('select send_reminders()');
    check((await one("select count(*)::int n from notifications where user_id = $1 and body like '%was due on%' and id > $2", [ids.bella, mark.note])).n === 1, 'a late text sends its translator one reminder, not one a day');
    await db.query("update jobs set due = null, updated_at = now() - interval '8 days' where id = $1", [job.id]);
    await db.query('select send_reminders()');
    check(!!(await one("select 1 x from notifications where user_id = $1 and body like '%has not moved for a week%' and id > $2", [ids.bella, mark.note])), 'a text that has not moved for a week gets a nudge');
    const week = await ok(mary.rpc('week_so_far'));
    check(week.late !== undefined && week.stuck.some(x => String(x.job) === String(job.id)), 'the weekly summary lists what is stuck');
    check(/reports/i.test(await err(bella.rpc('week_so_far'))), 'translators cannot see the summary');
    await db.query('update jobs set updated_at = now() where id = $1', [job.id]);
    check((await one("select count(*)::int n from cron.job where jobname in ('reminders', 'weekly-summary')")).n === 2, 'reminders run every morning and the summary every Monday');

    // ---------- in the browser ----------
    const open = async who => {
      const p = await (await b.newContext()).newPage(); p.setDefaultTimeout(15000); p.on('pageerror', e => errs.push(who + ': ' + e.message));
      p.on('console', m => { if (m.type() === 'error' && /Content Security Policy/.test(m.text())) errs.push(who + ': ' + m.text()); });
      await p.goto(BASE); await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', PW); await p.click('.wide'); await p.locator('nav').waitFor({ state: 'attached' });
      return p;
    };
    const bp = await open('bella');
    check(await bp.locator('.note', { hasText: 'still using the password you were given' }).count() === 1, 'someone on a password they were given is asked to choose their own');
    await bp.goto(BASE + '#translate'); await bp.goto(BASE + `#text/${t}/ar`); await bp.locator('textarea[data-seg]').first().waitFor();
    check(await bp.locator('main h1 em').count() > 0, 'the title shows its italics');
    await bp.locator('textarea[data-seg]').first().waitFor(); await bp.evaluate(() => { document.querySelector('textarea[data-seg]').__mark = 1; window.__log = []; const o = document.querySelector('#dlg'); o.addEventListener('close', () => window.__log.push('close ' + o.returnValue + ' box-attached=' + document.querySelector('textarea[data-seg]').__mark)); });
    await bp.click('[data-act=history]'); await bp.locator('#dlg[open]').waitFor({ timeout: 5000 }).catch(async () => { throw Error('no dialog; toast: ' + await bp.locator('#toast').innerText() + ' | buttons: ' + await bp.locator('[data-act=history]').count() + ' | errs: ' + errs.join(';')); });
    await bp.click('#dlg button:has-text("Put this one back")');
    const back = await soon(async () => await bp.locator('textarea[data-seg]').first().inputValue() === TAG + 'a 0');
    check(back, 'an earlier version can be put back' + (back ? '' : ' (box shows: ' + await bp.locator('textarea[data-seg]').first().inputValue() + ', log: ' + await bp.evaluate(() => JSON.stringify(window.__log) + ' same box now=' + document.querySelector('textarea[data-seg]').__mark) + ')'));
    await bp.locator('textarea[data-seg]').first().fill(TAG + 'b 0');
    check(await bp.locator('.comment', { hasText: TAG + ' word order' }).count() === 1, 'the section comment shows under its section');
    await bp.click(`[data-act=segComment][data-v="${segs[0].id}"]`); await bp.fill('#dlg textarea', TAG + ' my note'); await bp.click('#dlg button[value=ok]');
    check(await soon(async () => !!(await one('select 1 x from job_comments where body = $1 and segment_id = $2', [TAG + ' my note', segs[0].id]))), 'a comment can be put on one section');
    await bp.locator(`#s-${segs[0].id} .comment`, { hasText: TAG + ' my note' }).waitFor();
    // pasting: the wrong number of sentences is shown to copy from; the right number fills the sections
    await bp.click('[data-act=pasteOld]'); await bp.fill('#dlg textarea', 'Only one sentence here.'); await bp.click('#dlg button[value=ok]');
    await bp.locator('main .card h2', { hasText: 'Earlier translation' }).waitFor();
    check(true, 'a pasted translation that does not line up is shown above the sections to copy from');
    await bp.click('[data-act=dropEarlier]');
    const pasted = segs.map((s, i) => `جملة رقم ${i + 1}.`).join(' ');
    await bp.click('[data-act=pasteOld]'); await bp.fill('#dlg textarea', pasted); bp.once('dialog', d => d.accept()); await bp.click('#dlg button[value=ok]');
    check(await soon(async () => (await one('select body from segment_translations where segment_id = $1 and lang = $2', [segs[1].id, 'ar'])).body === 'جملة رقم 2.'), 'a pasted translation that lines up goes into each section as a draft');
    await soon(async () => await bp.locator(`#s-${segs[1].id} textarea`).inputValue() === 'جملة رقم 2.');   // the page has redrawn with the pasted text
    const [site] = await Promise.all([bp.context().waitForEvent('page'), bp.click('[data-act=preview]')]);
    await site.locator('text=Nothing here is published').waitFor({ timeout: 20000 });
    const shown = await site.locator('.card[data-open=true] .fv[dir=rtl]').innerText();
    check(shown.includes('جملة رقم 1.'), 'the preview opens the real website page with the translation in place' + (shown.includes('جملة رقم 1.') ? '' : ' (it shows: ' + shown.slice(0, 120) + ')'));
    await site.close();
    await bp.click('[data-act=back]'); await bp.waitForFunction(() => !location.hash.startsWith('#text'));
    check(true, 'the Back button works');
    await bp.click('aside a.mecard'); await bp.locator('main h1', { hasText: 'Your account' }).waitFor();
    check(await bp.locator('main [data-act=mfaOn]').count() === 1 && await bp.locator('#dlg[open]').count() === 0 && await bp.locator('#pwform [name=old]').count() === 1, 'Your account is a page: two-step sign-in, password, place and time away');
    await bp.fill('#pwform [name=old]', 'x'); await bp.fill('#pwform [name=pw]', 'aaaaaaaaaaaa'); await bp.fill('#pwform [name=pw2]', 'bbbbbbbbbbbb'); await bp.click('#pwform button');
    check(await soon(async () => (await bp.locator('#pwerr').innerText()).includes('not the same')), 'the password form says when the two new passwords differ');
    const mp = await open('mary');
    check(await mp.locator('.note', { hasText: 'Admins need two-step sign-in' }).count() === 1, 'an admin without two-step sign-in is asked to set it up');
    await mp.goto(BASE + '#reports'); await mp.locator('h2', { hasText: 'The last 7 days' }).waitFor();
    check(true, 'Reports shows the last 7 days');
    await mp.goto(BASE + '#text/319/ar'); await mp.locator('.gl').first().waitFor();
    check((await mp.locator('.gl').first().innerText()).includes('لتسجد للبحر'), 'a sentence with a glossary word shows the agreed translation');
    // ---------- notes per language, what changed, saving by itself, Word, workload, progress ----------
    check(/lead this language/i.test(await err(bella.rpc('set_language_notes', { l: 'ar', body: 'x' }))), 'a translator cannot change the notes for a language');
    await ok((await api('abd')).rpc('set_language_notes', { l: 'ar', body: TAG + ' notes' }));
    check(/reports/i.test(await err(bella.rpc('progress_series'))) && Array.isArray(await ok(mary.rpc('progress_series'))), 'progress over time is only for people who see reports');
    await bp.goto(BASE + `#text/${t}/ar`); await bp.locator('textarea[data-seg]').first().waitFor();
    check((await bp.locator('details.card', { hasText: 'Notes for Arabic' }).innerText()).includes(TAG + ' notes'), 'the notes for the language show on its texts');
    await bp.click('[data-act=history]'); await bp.locator('#dlg[open]').waitFor();
    check(await bp.locator('#dlg .comment ins').count() > 0 && await bp.locator('#dlg .comment del').count() > 0, 'earlier versions mark the words that were added and removed');
    await bp.click('#dlg button[value=no]');
    const b0 = bp.locator('textarea[data-seg]').first(), b1 = bp.locator('textarea[data-seg]').nth(1);
    await b0.fill(TAG + ' auto'); await bp.locator('main h1').click();
    check(await soon(async () => (await one('select body from segment_translations where segment_id = $1 and lang = $2', [segs[0].id, 'ar'])).body === TAG + ' auto'), 'a section saves by itself when you leave it');
    await b1.click(); await b1.pressSequentially(' zz'); await bp.reload(); await bp.locator('textarea[data-seg]').first().waitFor();
    check((await bp.locator('textarea[data-seg]').nth(1).inputValue()).endsWith(' zz') && await bp.locator('.note', { hasText: 'Typing from last time was put back' }).count() === 1, 'typing that was never saved comes back after the page is closed');
    await bp.click('[data-act=saveTr]'); await bp.locator('#toast.on', { hasText: 'Draft saved' }).waitFor();
    check(await bp.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('iqp-draft-')).length) === 0, 'and is cleared once it is saved');
    const [dl] = await Promise.all([bp.waitForEvent('download'), bp.click('main [data-act=word]')]), doc = require('fs').readFileSync(await dl.path(), 'utf8');
    check(dl.suggestedFilename().endsWith('(Arabic).docx') && doc.startsWith('PK') && doc.includes('<w:tbl>') && doc.includes(TAG + ' auto') && doc.includes(segs[1].body.slice(0, 20).replace(/&/g, '&amp;')), 'a text downloads as a Word file with English and translation side by side');
    await mp.goto(BASE + '#reports'); await mp.locator('h2', { hasText: 'Workload' }).waitFor();
    check(await mp.locator('h2', { hasText: 'Progress toward the goal' }).count() === 1 && await mp.locator('svg polyline').count() === 1, 'Reports shows the workload and progress toward the goal');
    if (await one("select 1 x from jobs where text_id = 319 and lang = 'ar'")) throw Error('text 319 already has Arabic work; the glossary check needs it empty');
    await mp.goto(BASE + '#text/319/ar'); await mp.locator('.gl').first().waitFor();
    const gbox = mp.locator('.seg:has(.gl) textarea').first(); await gbox.fill('كلمات بدون المصطلح'); await mp.click('[data-act=saveTr]');
    await mp.locator('.gl.warn').first().waitFor();
    check((await mp.locator('.gl.warn').first().innerText()).includes('لتسجد للبحر'), 'a translation that leaves out the agreed glossary word is flagged');
    // ---------- suggested wording, mentions, unpublish, away, clashes, numbers, search, help, board report ----------
    const omar = (await one("select id from profiles where name = 'Omar'")).id, saraId = (await one("select id from profiles where name = 'Sara'")).id;
    await ok(sara.from('job_comments').insert({ job_id: job.id, segment_id: segs[0].id, body: TAG + ' try this @Omar', proposal: TAG + ' better wording' }));
    const pc = await one('select id from job_comments where proposal = $1', [TAG + ' better wording']);
    check(!!(await one("select 1 x from notifications where user_id = $1 and body like '%mentioned you in a comment' and id > $2", [omar, mark.note])), 'writing @Name in a comment notifies that person');
    check(/translators/i.test(await err(sara.rpc('accept_proposal', { comment: pc.id }))), 'a proofreader cannot accept their own suggested wording');
    await bp.goto(BASE + '#translate'); await bp.goto(BASE + `#text/${t}/ar`); await bp.locator('[data-act=acceptProposal]').waitFor();
    check(await bp.locator('.comment', { hasText: TAG + ' try this' }).locator('ins, del').count() > 0, 'suggested wording shows what would change');
    await bp.click('[data-act=acceptProposal]');
    check(await soon(async () => (await one('select body from segment_translations where segment_id = $1 and lang = $2', [segs[0].id, 'ar'])).body === TAG + ' better wording') && (await one('select accepted, sorted_by from job_comments where id = $1', [pc.id])).accepted, 'the translator accepts it with one click and the section changes');
    check(!!(await one("select 1 x from notifications where user_id = $1 and body = 'Your suggested wording was accepted' and id > $2", [saraId, mark.note])), 'and the person who suggested it is told');
    await db.query("update jobs set status = 'live' where id = $1", [job.id]);
    check(/cannot publish/i.test(await err(bella.rpc('unpublish_job', { job: job.id }))), 'a translator cannot take a text off the website');
    await ok(mary.rpc('unpublish_job', { job: job.id }));
    check((await one('select status from jobs where id = $1', [job.id])).status === 'approved', 'an admin takes a published text off the website and it stays ready to publish again');
    await db.query("update jobs set status = 'translating' where id = $1", [job.id]);
    await ok(bella.from('away').insert({ from_day: new Date().toISOString().slice(0, 10), to_day: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), note: TAG }));
    await pa.from('away').delete().eq('note', TAG);
    check(!!(await one('select 1 x from away where note = $1', [TAG])) && !!(await err(pa.from('away').insert({ user_id: ids.bella, from_day: '2027-01-01', to_day: '2027-01-02' }))), 'people set only their own away dates');
    const pair = await one("select a.id a, b.id b, a.text_id ta, a.body from segments a join segments b on a.body = b.body and a.text_id < b.text_id where a.body ~ '[[:alpha:]]{2}' and not exists (select 1 from segment_translations st where st.segment_id in (a.id, b.id) and st.lang = 'ar') limit 1");
    await db.query("insert into segment_translations (segment_id, lang, body, source_body) values ($1, 'ar', $3, $5), ($2, 'ar', $4, $5)", [pair.a, pair.b, TAG + ' one way', TAG + ' another way', pair.body]);
    const cl = await ok(bella.rpc('clashes', { t: pair.ta, l: 'ar' }));
    check(cl.some(c => String(c.segment_id) === String(pair.a) && c.other === TAG + ' another way'), 'the same English sentence translated two ways is pointed out');
    check(/reports/i.test(await err(bella.rpc('month_report', { m: '2026-12-01' }))) && (await ok(mary.rpc('month_report', { m: '2026-12-01' }))).sent !== undefined, 'the board report is for people who see reports');
    const nt = await one("select s.id, s.text_id, (regexp_match(s.body, '[0-9]{2,}'))[1] num from segments s join texts t on t.id = s.text_id where t.kind = 'source' and s.body ~ '[0-9]{2}' and not exists (select 1 from jobs j where j.text_id = t.id) and (select count(*) from segments x where x.text_id = t.id) <= 3 limit 1");
    numText = nt.text_id;
    await mp.goto(BASE + `#text/${nt.text_id}/ar`); await mp.locator('textarea[data-seg]').first().waitFor();
    await mp.click('[data-act=submitTr]'); await mp.locator('#toast.on', { hasText: 'still empty' }).waitFor();
    check(true, 'sending with empty sections says which ones are empty');
    const nbox = mp.locator(`textarea[data-seg="${nt.id}"]`); await nbox.fill('نص بدون أرقام'); await mp.click('[data-act=saveTr]');
    await mp.locator(`#s-${nt.id} .gl.warn`, { hasText: 'Check the numbers' }).waitFor();
    const all = (await one('select body from segments where id = $1', [nt.id])).body.match(/\d+/g).map(n => n.replace(/\d/g, d => String.fromCharCode(0x660 + +d))).join(' ');
    await mp.locator(`textarea[data-seg="${nt.id}"]`).fill('نص ' + all); await mp.click('[data-act=saveTr]'); await mp.locator('#toast.on', { hasText: 'Draft saved' }).waitFor();
    check(await soon(async () => await mp.locator(`#s-${nt.id} .gl.warn`, { hasText: 'Check the numbers' }).count() === 0), 'a missing number is flagged, and Arabic digits count as the same number');
    await mp.click('[data-act=assign]'); await mp.locator('#dlg[open]').waitFor();
    check((await mp.locator('#dlg select[name=who]').innerText()).includes('Bella (away until'), 'someone who is away shows as away when a text is assigned');
    await mp.click('#dlg button[value=no]');
    await mp.goto(BASE + '#team'); await mp.locator('h2', { hasText: 'Away dates' }).waitFor();
    check(await mp.locator('.comment', { hasText: 'Away now' }).count() > 0, 'Team and meetings lists who is away');
    await mp.goto(BASE + '#overview'); await mp.fill('#hq', TAG); await mp.press('#hq', 'Enter'); await mp.locator('main[data-page=search]').waitFor(); await mp.locator('h2', { hasText: 'Translations' }).waitFor();
    check(await mp.locator('mark').count() > 0 && await mp.locator('h2', { hasText: 'Comments' }).count() === 1, 'Search finds a word in translations and comments');
    await mp.goto(BASE + '#reports'); await mp.locator('#board').waitFor();
    check((await mp.locator('#board').inputValue()).includes('translation report') && await mp.locator('#credits').count() === 1, 'Reports has the board report and the credits, ready to copy');
    await mp.goto(BASE + '#help'); await mp.locator('h2', { hasText: 'Translating' }).waitFor();
    check(await mp.locator('[data-act=helpLinks]').count() === 1 && await mp.locator('h2', { hasText: 'Proofreading' }).count() === 1, 'the Help page explains translating and proofreading');
    // ---------- repeats, compare, Bible quotes, shortcuts, reading view, checklist, sheet check, sets, my work, numbers per person ----------
    await db.query("delete from segment_translations where segment_id = $1 and lang = 'ar'", [pair.a]);
    check((await ok(bella.rpc('repeats', { t: pair.ta, l: 'ar' }))).some(r => String(r.segment_id) === String(pair.a) && r.body.startsWith(TAG)), 'a sentence already translated in another text is offered for the same sentence here');
    await mp.goto(BASE + `#text/${pair.ta}/ar`); await mp.locator(`#s-${pair.a} textarea`).waitFor();
    check((await mp.locator(`#s-${pair.a} textarea`).inputValue()).startsWith(TAG) && await mp.locator(`#s-${pair.a} .gl`, { hasText: 'Filled in' }).count() === 1, 'and is filled in as a draft to check');
    await db.query("insert into segment_translations (segment_id, lang, body, source_body) values ($1, 'el', $2, $3)", [segs[0].id, TAG + ' greek', segs[0].body]);
    await bp.goto(BASE + '#translate'); await bp.goto(BASE + `#text/${t}/ar`); await bp.locator('textarea[data-seg]').first().waitFor();
    await bp.selectOption('#cmp', 'el'); await bp.locator('.cmp').first().waitFor();
    check((await bp.locator('.cmp').first().innerText()).includes(TAG + ' greek'), 'another language can be shown beside the English');
    await bp.selectOption('#cmp', ''); await bp.locator('textarea[data-seg]').first().waitFor();
    await bp.locator('textarea[data-seg]').first().focus(); await bp.keyboard.press('Control+Enter');
    check(await bp.evaluate(() => [...document.querySelectorAll('textarea[data-seg]')].indexOf(document.activeElement)) === 1, 'Ctrl+Enter moves to the next section');
    await bp.locator('main h1').click(); await bp.click('[data-act=reading]'); await bp.locator('.reading').waitFor();
    check(await bp.locator('.reading span[title]').count() >= segs.length && await bp.locator('[data-act=print]').count() === 1, 'the reading view shows the text as running text, and it can be printed');
    await bp.click('[data-act=reading]');
    const bt = await one("select s.text_id from segments s join texts x on x.id = s.text_id where x.kind = 'source' and s.body ~ '(Genesis|Gen\\.|Kings|Exodus|Psalms?) [0-9]+:[0-9]+' limit 1");
    await mp.goto(BASE + `#text/${bt.text_id}/ar`); await mp.locator('.gl', { hasText: 'Bible quote' }).first().waitFor();
    check((await mp.locator('.gl', { hasText: 'Bible quote' }).first().innerText()).includes('Van Dyck'), 'a Bible quote in a text names the Bible version to use for that language');
    check(/lead this language/i.test(await err(bella.rpc('set_language_checklist', { l: 'ar', body: 'x' }))), 'a translator cannot change the approval checklist');
    await ok((await api('abd')).rpc('set_language_checklist', { l: 'ar', body: TAG + ' names checked\nCitations checked' }));
    await db.query("update jobs set status = 'pr1' where id = $1", [job.id]);
    await mp.goto(BASE + '#proofread'); await mp.goto(BASE + `#text/${t}/ar`); await mp.locator('[data-act=approve]').waitFor(); await mp.click('[data-act=approve]');
    await mp.locator('#dlg[open] h2', { hasText: 'Before you approve' }).waitFor();
    check((await one('select status from jobs where id = $1', [job.id])).status === 'pr1', 'approving first asks the language\'s checklist');
    for (const c of await mp.locator('#dlg input[type=checkbox]').all()) await c.check();
    await mp.click('#dlg button[value=ok]');
    check(await soon(async () => (await one('select status from jobs where id = $1', [job.id])).status === 'pr2'), 'and approves once every line is ticked');
    await db.query("update jobs set status = 'translating', p1 = null where id = $1", [job.id]);
    const was = (await one('select body from segments where id = $1', [nt.id])).body;
    await ok(mary.from('segments').update({ body: was + ' ' + TAG }).eq('id', nt.id));
    await db.query('update segments set body = $2 where id = $1', [nt.id, was]);
    check((await one('select count(*)::int n from english_edits where text_id = $1', [nt.text_id])).n === 1, 'an English edit made in the dashboard is recorded; an import from the spreadsheet is not');
    await mp.goto(BASE + '#sheet'); await mp.locator('h2', { hasText: 'English changed in the dashboard' }).waitFor();
    await mp.locator('input[data-copied]').first().check();
    check(await soon(async () => (await one('select copied from english_edits where text_id = $1', [nt.text_id])).copied) && await mp.locator('h2', { hasText: 'To fix in the spreadsheet' }).count() === 1, 'the Sheet check page lists it, and it can be ticked off as copied');
    check((await ok(bella.rpc('text_sizes'))).some(x => String(x.text_id) === String(t) && x.words > 0) && /reports/i.test(await err(bella.rpc('person_stats'))) && (await ok(mary.rpc('person_stats'))).some(x => x.person === ids.bella && x.sentences > 0), 'text sizes are there for planning, and sentences per person for people who see reports');
    const set = (await one("insert into text_sets (name, status) values ($1, 'sent') returning id", [TAG + ' set'])).id;
    await db.query('insert into text_set_items (set_id, text_id) values ($1, $2)', [set, t]); await db.query('update jobs set assignee = null, due = null where id = $1', [job.id]);
    await mp.goto(BASE + '#sets'); await mp.locator('.card', { hasText: TAG + ' set' }).waitFor();
    check(/\d+ sentences · [\d,.]+ words/.test(await mp.locator('.card', { hasText: TAG + ' set' }).innerText()), 'a set shows how many sentences and words it is');
    await mp.locator('.card', { hasText: TAG + ' set' }).locator('[data-act=assignSet]').click(); await mp.locator('#dlg select[name=who]').selectOption(ids.bella); await mp.click('#dlg button[value=ok]');
    check(await soon(async () => (await one('select assignee from jobs where id = $1', [job.id])).assignee === ids.bella), 'a whole set is assigned to one person in one go');
    await bp.goto(BASE + '#mine'); await bp.locator('h2', { hasText: 'To translate' }).waitFor();
    check(await bp.locator('.card', { hasText: 'To translate' }).locator('a').count() >= 1 && (await bp.locator('main h1').innerText()) === 'My work', 'My work shows each person what is waiting for them');
    // ---------- team map, timeline, connections, forecast, pack, meeting page, milestones, share link, prayer, onboarding ----------
    // ---------- photo, time zone, notification choices, search over the explore pages, install ----------
    const notesFor = async () => +(await one("select count(*) c from notifications where user_id = $1 and body like $2", [ids.bella, '%' + TAG + '%'])).c;
    await ok(bella.rpc('set_my_muted', { kinds: ['team'] }));
    await db.query("insert into notifications (user_id, body, link) values ($1, $2, 'team'), ($1, $3, 'job/1')", [ids.bella, 'New announcement: ' + TAG, '"' + TAG + '" (ar) was assigned to you']);
    const kinds = (await db.query("select kind from notifications where user_id = $1 and body like $2", [ids.bella, '%' + TAG + '%'])).rows.map(r => r.kind);
    check(await notesFor() === 1 && kinds[0] === 'assign' && /unknown/i.test(await err(bella.rpc('set_my_muted', { kinds: ['everything'] }))), 'a kind of notification that is switched off is not sent, the others still are');
    await ok(bella.rpc('set_my_muted', { kinds: [] })); await db.query("delete from notifications where user_id = $1 and body like $2", [ids.bella, '%' + TAG + '%']);
    check(/time zone/i.test(await err(bella.rpc('set_my_tz', { zone: 'Mars/Olympus' }))) && !(await bella.rpc('set_my_tz', { zone: 'Asia/Singapore' })).error && !!(await bella.rpc('set_my_photo', { img: '<svg onload=alert(1)>' })).error && !(await bella.rpc('set_my_photo', { img: 'data:image/jpeg;base64,/9j/4AAQ' })).error, 'a time zone must be real and a photo must be a small JPEG picture');
    await db.query("update profiles set tz = null, photo = null where id = $1", [ids.bella]);
    await mp.goto(BASE + '#overview'); await mp.locator('#hq').fill('Abraham'); await mp.locator('#hq').press('Enter'); await mp.locator('h2', { hasText: 'Connections' }).waitFor();
    check(await mp.locator('h2', { hasText: 'Timeline' }).count() === 1 && await mp.locator('[data-act=openFp]').count() > 0, 'search also finds focus points for Connections and dated sources for the Timeline');
    check((await (await fetch(BASE + 'manifest.json')).json()).icons.length === 2 && (await fetch(BASE + 'sw.js')).ok && await mp.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())), 'the dashboard can be installed as an app');
    // ---------- manuscripts: three kinds of reference, links are web addresses only, files are for editors ----------
    const msRow = await ok(mary.from('manuscripts').insert({ name: TAG + ' ms', links: [{ kind: 'scan', label: 'BL Add MS 1', url: 'https://example.org/scan' }, { kind: 'transcription', label: 'Witztum 193', url: '' }] }).select('id').single());
    check(!!(await mary.from('manuscripts').update({ links: [{ kind: 'scan', label: 'x', url: 'javascript:alert(1)' }] }).eq('id', msRow.id).select()).error && !!(await mary.from('manuscripts').update({ links: [{ kind: 'other', label: 'x', url: '' }] }).eq('id', msRow.id).select()).error, 'a manuscript link must be a web address and one of the three kinds');
    const up = await mary.storage.from('manuscripts').upload(msRow.id + '/' + TAG + '.txt', new Blob(['scan']), { contentType: 'text/plain' });
    check(!up.error && !!(await bella.storage.from('manuscripts').upload(msRow.id + '/' + TAG + '-b.txt', new Blob(['x']))).error && !!(await bella.from('manuscript_files').insert({ manuscript_id: msRow.id, path: 'x', name: 'x' })).error && !(await bella.storage.from('manuscripts').createSignedUrl(msRow.id + '/' + TAG + '.txt', 60)).error, 'editors add manuscript files, everyone on the team can open them, a translator cannot add one');
    await mary.storage.from('manuscripts').remove([msRow.id + '/' + TAG + '.txt']); await db.query('delete from manuscripts where id = $1', [msRow.id]);
    check(/your own place/i.test(await err(bella.rpc('set_place', { person: ids.sv, country: 'Syria', city: '' }))), 'people set only their own place on the map');
    await ok(mary.rpc('set_place', { person: ids.bella, country: 'Singapore', city: TAG }));
    await mp.goto(BASE + '#map'); await mp.locator('.map svg').waitFor();
    check(await soon(async () => await mp.locator('.map svg g').count() >= 1 && (await mp.locator('main').innerText()).includes('Singapore')), 'the team map shows a star for each person with a place');
    await mp.goto(BASE + '#timeline'); await mp.locator('main svg circle').first().waitFor(); await mp.waitForTimeout(2500);   // a page opens from recent data and may redraw once
    check(await mp.locator('main svg circle').count() > 100 && (await mp.locator('main svg').textContent()).includes("The Qur'an"), 'the timeline draws the dated sources and marks the Qur\'an');
    await mp.locator('main svg circle').nth(5).scrollIntoViewIfNeeded(); await mp.waitForTimeout(400); await mp.locator('main svg circle').nth(5).hover(); await mp.mouse.move(0, 0); await mp.locator('main svg circle').nth(5).hover(); await mp.waitForTimeout(200);
    check(await mp.locator('#tip.on b').count() === 1 && await mp.locator('main table tr').count() > 100, 'pointing at a dot names the text, and the same texts are in a list');
    const before = await mp.locator('main svg circle').count(); await mp.selectOption('#ttopic', { index: 1 }); await mp.waitForTimeout(600);
    check(await mp.locator('main svg circle').count() < before, 'the timeline filters by topic'); await mp.selectOption('#ttopic', '0');
    await mp.goto(BASE + '#help'); await mp.locator('h2', { hasText: 'Questions people ask' }).waitFor();
    check(await mp.locator('main .card').count() >= 9 && (await mp.locator('nav[aria-label=Main]').innerText()).trim().endsWith('Sign out') && (await mp.locator('aside > :last-child').innerText()).includes('Mary'), 'Help is a full page, Help and Sign out close the menu, and your name is the last thing in it');
    const sum = await ok(bella.rpc('my_summary')); await ok(bella.rpc('set_my_name', { new_name: 'Bella Test', new_initials: 'bt' }));
    check(sum.sentences >= 0 && Array.isArray(sum.recent) && (await one('select name, initials from profiles where id = $1', [ids.bella])).initials === 'BT' && /name/i.test(await err(bella.rpc('set_my_name', { new_name: ' ', new_initials: '' }))), 'people see their own numbers and can change their own name, not an empty one');
    await db.query("update profiles set name = 'Bella', initials = $2 where id = $1", [ids.bella, 'IM']);
    await mp.goto(BASE + '#links'); await mp.locator('text.ln-t').first().waitFor();
    const fp1 = await mp.locator('#fp').inputValue(); await mp.locator('#fp').selectOption({ index: 3 });
    check(await soon(async () => await mp.locator('#fp').inputValue() !== fp1 && await mp.locator('text.ln-t').count() >= 1), 'Connections shows the sources behind a chosen focus point');
    const hundred = (await db.query("select id from segments where id not in (select segment_id from translation_versions where lang = 'el') limit 100")).rows;
    for (const v of hundred) await db.query("insert into translation_versions (segment_id, lang, body, source_body, author) values ($1, 'el', $2, '', $3)", [v.id, TAG + ' m', ids.bella]);
    await mp.goto(BASE + '#sets'); await mp.goto(BASE + '#overview'); await mp.locator('h2', { hasText: 'When each language finishes' }).waitFor();
    check(await mp.locator('.card', { hasText: 'Milestones this month' }).locator('b', { hasText: /Bella has translated 100 sentences/ }).count() === 1, 'Overview has the finish forecast, and a milestone when someone passes 100 sentences');
    await mp.locator('[data-act=thanks]').first().click(); await mp.locator('#dlg textarea').waitFor();
    check((await mp.locator('#dlg textarea').inputValue()).includes('Thank you Bella'), 'with a thank-you message ready to send');
    await mp.click('#dlg button[value=no]');
    await mp.goto(BASE + '#sets'); await mp.locator('.card', { hasText: TAG + ' set' }).waitFor();
    const [pk] = await Promise.all([mp.waitForEvent('download'), mp.locator('.card', { hasText: TAG + ' set' }).locator('[data-pack]').click()]);
    const pack = require('fs').readFileSync(await pk.path(), 'utf8');
    check(pk.suggestedFilename().startsWith('Translator pack') && pack.includes('How to work') && pack.startsWith('PK') && pack.includes('<w:tbl>'), 'a translator pack downloads with instructions and the texts');
    await mp.goto(BASE + '#brief'); await mp.locator('h2', { hasText: 'Stuck for two weeks' }).waitFor();
    check(await mp.locator('#since').count() === 1 && await mp.locator('h2', { hasText: 'Open tickets' }).count() === 1, 'the meeting page gathers what to go through');
    await mp.goto(BASE + '#sheet'); await mp.locator('h2', { hasText: 'To fix in the spreadsheet' }).waitFor();
    if (await mp.locator('[data-act=sheetCsv]').count()) { const [dl] = await Promise.all([mp.waitForEvent('download'), mp.click('[data-act=sheetCsv]')]); check(dl.suggestedFilename().endsWith('.csv'), 'the sheet problems download as a list for Excel'); }
    await mp.goto(BASE + '#reports'); await mp.locator('#lupd').waitFor();
    check((await mp.locator('#lupd').inputValue()).includes('source texts are translated and fully checked'), 'Reports writes an update for supporters in each language');
    check(!!(await err(bella.from('shares').insert({ job_id: job.id }))), 'a translator cannot make a read-only link');
    const sh = await ok(mary.from('shares').insert({ job_id: job.id }).select('token').single());
    const anon = createClient(API, KEY, { auth: { persistSession: false } });
    const sharedDoc = (await anon.rpc('shared_text', { t: sh.token })).data;
    check(sharedDoc?.sections?.length === segs.length && (await anon.from('shares').select('token')).data?.length === 0 && (await anon.from('segments').select('id').limit(1)).data?.length === 0, 'a read-only link shows that one text to someone without an account, and nothing else');
    const rp = await (await b.newContext()).newPage(); await rp.goto(BASE + 'read.html#' + sh.token); await rp.locator('.pair').nth(1).waitFor();
    check((await rp.locator('h1').innerText()).length > 3 && await rp.locator('.pair').count() === segs.length + 1, 'and the reading page shows English beside the translation');
    await db.query("update shares set expires_at = now() - interval '1 minute' where token = $1", [sh.token]);
    await rp.reload(); await rp.goto(BASE + 'read.html#' + sh.token); await rp.reload();
    check((await anon.rpc('shared_text', { t: sh.token })).data === null && await soon(async () => (await rp.locator('h1').innerText()).includes('no longer works')), 'the link stops working when it runs out');
    await rp.close();
    await ok(bella.from('prayer').insert({ body: TAG + ' prayer' }));
    const pr = await one('select id from prayer where body = $1', [TAG + ' prayer']);
    await pa.from('prayer').update({ answered: true }).eq('id', pr.id);
    const untouched = !(await one('select answered from prayer where id = $1', [pr.id])).answered;
    await ok(mary.from('prayer').update({ answered: true }).eq('id', pr.id));
    await bp.goto(BASE + '#translate'); await bp.goto(BASE + '#mine'); await bp.locator('h2', { hasText: 'Prayer and praise' }).waitFor();
    check(untouched && (await one('select answered from prayer where id = $1', [pr.id])).answered && (await bp.locator('.card', { hasText: 'Prayer and praise' }).innerText()).includes('Answered'), 'the prayer list shows on My work; only its author or an admin marks it answered');
    await mp.goto(BASE + '#people'); await mp.click('[data-act=addPerson]'); await mp.locator('#dlg [name=email]').waitFor();
    await mp.fill('#dlg [name=name]', 'Wow Check'); await mp.fill('#dlg [name=email]', 'wow-check@intertextualquran.com'); await mp.locator('#dlg input[name=langs][value=ar]').check();
    await mp.locator('#dlg select[name=set]').selectOption({ label: TAG + ' set' }); await mp.click('#dlg button[value=ok]');
    await mp.locator('#dlg h2', { hasText: 'Welcome message' }).waitFor();
    const nu = await one("select id from auth.users where email = 'wow-check@intertextualquran.com'");
    check((await mp.locator('#dlg textarea').inputValue()).includes('wow-check@intertextualquran.com') && (await one('select assignee from jobs where id = $1', [job.id])).assignee === nu.id, 'creating an account assigns the first set and writes the welcome message');
    await mp.click('#dlg button[value=no]');
    // the second step in the browser
    const s3 = await api('sv'), f3 = await ok(s3.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Phone' }));
    await ok(s3.auth.mfa.challengeAndVerify({ factorId: f3.id, code: totp(f3.totp.secret) }));
    const vp = await (await b.newContext()).newPage(); vp.on('pageerror', e => errs.push('sv: ' + e.message));
    await vp.goto(BASE); await vp.fill('[name=email]', 'sv@intertextualquran.com'); await vp.fill('[name=password]', PW); await vp.click('.wide');
    await vp.locator('h1', { hasText: 'One more step' }).waitFor();
    await vp.fill('[name=code]', '000000'); await vp.click('.wide'); await vp.locator('.err', { hasText: 'not right' }).waitFor();
    await vp.fill('[name=code]', totp(f3.totp.secret, Date.now() + 30000)); await vp.click('.wide'); await vp.locator('nav').waitFor({ state: 'attached' });
    check(true, 'signing in asks for the code, refuses a wrong one and lets the right one in');
    check(!errs.length, 'no errors in the pages' + (errs.length ? ': ' + errs.join(' | ') : ''));
  } catch (e) { fail.push('FAIL ' + (e.stack || e.message).split('\n').slice(0, 3).join(' ')); }
  finally {
    await b.close();
    await db.query('delete from auth.mfa_factors where user_id = $1', [ids.sv]);
    await db.query("update auth.users set encrypted_password = crypt($2, gen_salt('bf')) where id = $1", [ids.sv, PW]);
    await db.query("update profiles set own_password = false where id = $1", [ids.sv]);
    await db.query("delete from jobs where text_id = $1 and lang = 'ar'", [t]);
    await db.query("delete from segment_translations where lang = 'ar' and segment_id = any($1)", [segs.map(s => s.id)]);
    await db.query("delete from translation_versions where lang = 'ar' and segment_id = any($1)", [segs.map(s => s.id)]);
    await db.query('delete from activity where id > $1', [mark.act]);
    await db.query('delete from notifications where id > $1', [mark.note]);
    await db.query('delete from reminders');
    await db.query('delete from away where note = $1', [TAG]);
    await db.query("delete from auth.users where email = 'wow-check@intertextualquran.com'");
    await db.query("update profiles set country = '', city = '' where city = $1", [TAG]);
    await db.query('delete from prayer where body like $1', [TAG + '%']);
    await db.query('delete from shares where job_id in (select id from jobs where text_id = $1)', [t]);
    await db.query('delete from text_sets where name = $1', [TAG + ' set']);
    await db.query("update languages set checklist = '' where code = 'ar'");
    await db.query('delete from english_edits where text_id = $1', [numText]);
    await db.query("delete from segment_translations where lang = 'el' and body like $1", [TAG + '%']);
    await db.query("delete from translation_versions where lang = 'el' and body like $1", [TAG + '%']);
    await db.query("delete from translation_versions where lang = 'ar' and (body like $1 or segment_id in (select id from segments where text_id = $2))", [TAG + '%', numText]);
    await db.query("delete from segment_translations where lang = 'ar' and (body like $1 or segment_id in (select id from segments where text_id = $2))", [TAG + '%', numText]);
    await db.query("delete from jobs where text_id = $1 and lang = 'ar'", [numText]);
    await db.query("update languages set notes = '' where code = 'ar'");
    await db.query("delete from translation_versions where lang = 'ar' and segment_id in (select id from segments where text_id = 319)");
    await db.query("delete from segment_translations where lang = 'ar' and segment_id in (select id from segments where text_id = 319)");
    await db.query("delete from jobs where text_id = 319 and lang = 'ar'");
    await db.end();
    console.log([...out, ...fail].join('\n') + `\n${out.length} passed, ${fail.length} failed`);
    process.exit(fail.length ? 1 : 0);
  }
})();
async function soon(fn, ms = 10000) { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return true; await new Promise(r => setTimeout(r, 200)); } return false; }
