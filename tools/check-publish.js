// Checks that publishing reaches the website, and that nothing unpublished does. Local only; puts back what it changes.
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const { Client } = require('pg');
const SITE = 'http://127.0.0.1:8800/final/', API = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', TAG = 'zpub' + Date.now();
const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
  const anon = createClient(API, KEY, { auth: { persistSession: false } }), pub = async () => (await anon.rpc('published', { l: 'el' })).data;
  const t = (await db.query("select t.id, t.title from texts t where t.title = 'Bereshit Rabbah 38:13 (Extract 2)' and not exists (select 1 from jobs j where j.text_id = t.id and j.lang = 'el')")).rows[0];
  const w = (await db.query("select t.id, s.id seg, s.body from texts t join segments s on s.text_id = t.id where t.kind = 'site' and s.label = 'Topic' and s.body like 'Abraham%' and not exists (select 1 from jobs j where j.text_id = t.id and j.lang = 'el') limit 1")).rows[0];
  const b = await chromium.launch({ channel: 'chrome' });
  try {
    if (!t || !w) throw Error('the texts this check uses already have Greek work');
    const before = (await anon.rpc('published_languages')).data.map(l => l.code);
    await db.query("insert into segment_translations (segment_id, lang, body, source_body) select id, 'el', $2 || ' ' || n || ' _slanted_ <i>', body from segments where text_id = $1", [t.id, TAG]);
    await db.query("insert into segment_translations (segment_id, lang, body, source_body) values ($1, 'el', $2, $3)", [w.seg, TAG + ' topic', w.body]);
    await db.query("insert into jobs (text_id, lang, status) values ($1, 'el', 'approved'), ($2, 'el', 'approved')", [t.id, w.id]);
    check(!(await pub()).texts[t.title] && !(await anon.rpc('published_languages')).data.some(l => l.code === 'el' && !before.includes('el')), 'a text that passed every check but is not published stays off the website');
    await db.query("update jobs set status = 'live' where lang = 'el' and text_id = any($1)", [[t.id, w.id]]);
    const p = await pub();
    check(p.texts[t.title]?.startsWith(TAG + ' 1') && p.wording[w.body] === TAG + ' topic', 'once published, the website can read it, signed out');
    const drafts = (await db.query("select t.title from jobs j join texts t on t.id = j.text_id where j.status <> 'live'")).rows.map(r => r.title), ar = (await anon.rpc('published', { l: 'ar' })).data;
    check(drafts.every(d => !ar.texts[d]), `none of the ${drafts.length} drafts in the dashboard can be read from outside`);
    check(!(await anon.from('segment_translations').select('body').limit(1)).data?.length, 'and the translations themselves stay closed');
    const page = await b.newPage(), errs = []; page.on('pageerror', e => errs.push(e.message));
    await page.goto(SITE + '#m/abraham-ibrahim/f3'); await page.locator('#site-lang').waitFor();
    check((await page.locator('.card', { hasText: 'Bereshit Rabbah 38:13 (Extract 2)' }).first().locator('.fv').nth(1).innerText()).includes('[...] One time'), 'the site starts in English, with a language choice');
    await page.selectOption('#site-lang', 'el'); await page.locator('.fv[data-tr=el]').first().waitFor({ state: 'attached' });
    check((await page.locator('.fv[data-tr=el]').first().textContent()).startsWith(TAG + ' 1'), 'choosing the language shows the published translation in place');
    const em = page.locator('.fv[data-tr=el] em').first(); check(await em.textContent() === 'slanted' && !(await page.locator('.fv[data-tr=el]').first().textContent()).includes('_') && !await page.locator('.fv[data-tr=el] i').count(), 'with its italics, and nothing else typed in it becomes part of the page');
    check(await page.getByText(TAG + ' topic').count() > 0, 'and the site\'s own wording in that language');
    check(await page.locator('.card .fv', { hasText: 'On the day I was guarding the gods' }).count() > 0, 'texts not published yet stay in English');
    await db.query("update jobs set status = 'outdated' where lang = 'el' and text_id = $1", [t.id]);
    check(!(await pub()).texts[t.title], 'if the English changes after publishing, the old translation comes off the site until it is updated');
    check(!errs.length, 'no errors on the site' + (errs.length ? ': ' + errs.join(' | ') : ''));
  } catch (e) { fail.push('FAIL ' + (e.stack || e.message).split('\n').slice(0, 3).join(' ')); }
  finally {
    await b.close();
    await db.query("delete from segment_translations where lang = 'el' and body like $1", [TAG + '%']);
    await db.query("delete from translation_versions where lang = 'el' and body like $1", [TAG + '%']);
    if (t && w) await db.query("delete from jobs where lang = 'el' and text_id = any($1)", [[t.id, w.id]]);
    await db.query("delete from activity where body like '%(el)%' and created_at > now() - interval '5 minutes'");
    await db.end();
    console.log([...out, ...fail].join('\n') + `\n${out.length} passed, ${fail.length} failed`); process.exit(fail.length ? 1 : 0);
  }
})();
