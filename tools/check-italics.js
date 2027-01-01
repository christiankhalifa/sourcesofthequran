// Checks italics in translations: the button, drafts, proofreaders, Word, the shared reading page. Local dashboard only.
// Usage: node tools/check-italics.js   (SHOTS=<folder> also saves screenshots)
const { chromium } = require('playwright-core'), { Client } = require('pg'), { createClient } = require('@supabase/supabase-js'), fs = require('fs');
const BASE = 'http://127.0.0.1:8800/admin/', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only';
const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
  const q = async (s, a) => (await db.query(s, a)).rows, one = async (s, a) => (await q(s, a))[0], errs = [];
  const soon = async f => { for (let i = 0; i < 40; i++) { if (await f()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
  const note = (await one('select coalesce(max(id), 0) m from notifications')).m, act = (await one('select coalesce(max(id), 0) m from activity')).m;
  const seg = await one("select s.id, s.text_id, s.n from segments s join texts t on t.id = s.text_id where s.italics <> '[]' and t.kind = 'source' and not exists (select 1 from jobs j where j.text_id = t.id and j.lang = 'ar') order by s.id limit 1");
  const b = await chromium.launch({ channel: 'chrome' });
  const open = async (who, page, o = {}) => {
    const p = await (await b.newContext({ viewport: { width: 1440, height: 950 }, serviceWorkers: 'block', acceptDownloads: true, ...o })).newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept());
    await p.goto(BASE); await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', PW); await p.click('.wide'); await p.locator('nav[aria-label=Main]').waitFor({ state: 'attached' });
    await p.goto(BASE + '#' + page); await p.locator('#s-' + seg.id).waitFor(); return p;
  };
  const shot = async (p, n) => { if (process.env.SHOTS) { await p.locator('#s-' + seg.id).scrollIntoViewIfNeeded(); await p.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); } };
  try {
    if (!seg) throw Error('no free text with italics');
    const api = createClient('http://127.0.0.1:54321', KEY, { auth: { persistSession: false } }); await api.auth.signInWithPassword({ email: 'abd@intertextualquran.com', password: PW });
    const r = await api.rpc('send_out', { texts: [seg.text_id], l: 'ar', who: null, due_on: null, take: false }); if (r.error) throw Error(r.error.message);
    const at = `text/${seg.text_id}/ar`, bella = await open('bella', at), row = bella.locator('#s-' + seg.id), box = row.locator('textarea');
    check(await row.locator('.src em').count() > 0 && /Italics in the English/.test(await row.innerText()), 'the translator sees the English italics and is told about them');
    const pick = (p, a, c) => p.locator(`textarea[data-seg="${seg.id}"]`).evaluate((t, [a, c]) => { t.focus(); t.setSelectionRange(a, c); }, [a, c]), val = () => box.inputValue();
    await box.fill('قال: كواحد منا هنا 1'); await pick(bella, 5, 15); await row.locator('[data-act=italic]').click();
    check(await val() === 'قال: _كواحد منا_ هنا 1', 'Italic marks the selected words, without the space beside them');
    await row.locator('[data-act=italic]').click(); check(await val() === 'قال: كواحد منا هنا 1', 'pressing it again takes them away');
    await pick(bella, 5, 14); await bella.keyboard.press('Control+i'); check(await val() === 'قال: _كواحد منا_ هنا 1', 'Ctrl+I does the same'); await shot(bella, 'it-edit');
    await pick(bella, 0, 0); await row.locator('[data-act=italic]').click(); check(await val() === 'قال: _كواحد منا_ هنا 1', 'with nothing selected nothing changes');
    await bella.locator('#cm').focus(); check(await soon(async () => (await one("select body from segment_translations where segment_id = $1 and lang = 'ar'", [seg.id]))?.body === 'قال: _كواحد منا_ هنا 1'), 'and it is saved');
    await bella.reload(); await row.waitFor(); check(!/Italics in the English/.test(await row.innerText()), 'the reminder goes once there are italics');
    await q("update jobs set status = 'pr1', translated_by = (select id from profiles where name = 'Bella') where text_id = $1 and lang = 'ar'", [seg.text_id]);
    const abd = await open('abd', at), cell = abd.locator('#s-' + seg.id + ' .src[dir=auto]').last();
    check(await cell.locator('em').innerText() === 'كواحد منا' && !(await cell.innerText()).includes('_'), 'a proofreader reads real italics'); await shot(abd, 'it-read');
    const [dl] = await Promise.all([abd.waitForEvent('download'), abd.locator('[data-act=word]').click()]), doc = fs.readFileSync(await dl.path(), 'utf8');
    const it = [...doc.matchAll(/<w:r><w:rPr>(?:(?!<\/w:rPr>).)*<w:i\/>.*?<w:t[^>]*>(.*?)<\/w:t>/g)].map(m => m[1]);
    check(it.includes('كواحد منا') && it.some(x => /[a-z]/i.test(x)) && !doc.includes('_كواحد'), 'the Word file has both in italics');
    const job = (await one("select id from jobs where text_id = $1 and lang = 'ar'", [seg.text_id])).id, s = await api.from('shares').insert({ job_id: job }).select('token').single();
    const rd = await (await b.newContext({ serviceWorkers: 'block' })).newPage(); await rd.goto(BASE + 'read.html#' + s.data.token); await rd.locator('.pair').nth(1).waitFor();
    check(await rd.locator('.pair em').innerText() === 'كواحد منا', 'the shared reading page too');
    await q("update segment_translations set body = 'a _<b>x</b>_ snake_case ___ b' where segment_id = $1 and lang = 'ar'", [seg.id]); await abd.reload(); await cell.waitFor();
    check(await cell.innerHTML() === 'a <em>&lt;b&gt;x&lt;/b&gt;</em> snake_case ___ b', 'nothing typed can become part of the page, and other underscores stay');
    const ph = await open('bella', at.replace(/$/, ''), { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); await ph.waitForTimeout(400);
    check(await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off a phone screen'); await shot(ph, 'it-phone');
    check(!errs.length, 'no page errors ' + errs.join(' | '));
  } catch (e) { fail.push('FAIL ' + (e.stack || e.message).split('\n').slice(0, 3).join(' ')); }
  finally {
    await b.close();
    if (seg) { await q("delete from jobs where text_id = $1 and lang = 'ar'", [seg.text_id]); for (const t of ['segment_translations', 'translation_versions']) await q(`delete from ${t} where lang = 'ar' and segment_id in (select id from segments where text_id = $1)`, [seg.text_id]); }
    await q('delete from notifications where id > $1', [note]); await q('delete from activity where id > $1', [act]);
    await db.end(); console.log([...out, ...fail].join('\n') + `\n${out.length} passed, ${fail.length} failed`); process.exit(fail.length ? 1 : 0);
  }
})();
