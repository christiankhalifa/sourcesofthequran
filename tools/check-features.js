// End-to-end check of the planning and research features: manuscripts, sets of texts, main/possible
// languages, website wording and the goal, meeting replies, website feedback, motifs, Bible versions.
// Needs the same setup as check-admin.js, on freshly imported data (it adds records).
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const { Client } = require('pg');
const fs = require('fs');
const BASE = 'http://127.0.0.1:8800/admin/', API = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only';
const out = [], fail = [];
const check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const one = async (s, a) => (await db.query(s, a)).rows[0];
  const A = await one(`select t.id, t.title from texts t where kind = 'source' and composed_year is not null and exists (select 1 from segments s where s.text_id = t.id) order by t.id limit 1`);
  const B = await one(`select id, title from texts where kind = 'site' and site_ref like 'fp:%' order by id limit 1`);
  const FP = await one('select id, code, title, slug from focus_points order by id limit 1');
  const b = await chromium.launch({ channel: 'chrome' }), errs = [];
  const as = async who => {
    const p = await (await b.newContext({ acceptDownloads: true })).newPage(); p.setDefaultTimeout(15000);
    p.on('pageerror', e => errs.push(who + ': ' + e.message)); p.on('dialog', d => d.accept());
    await p.goto(BASE); await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', PW);
    await p.click('.wide'); await p.locator('nav').waitFor({ state: 'attached' });
    return p;
  };
  const open = async (p, h) => { await p.goto(BASE + '#' + h); await p.locator(`main[data-page="${h}"] h1`).waitFor(); };
  const btn = (p, name) => p.getByRole('button', { name, exact: true }).first().click();
  // Every change redraws the page; wait for the new page, not the old one still on screen.
  const redraw = async (p, act) => { await p.evaluate(() => document.querySelector('main').dataset.old = '1'); await act(); await p.locator('main:not([data-old]) h1').waitFor(); };
  const save = p => redraw(p, async () => { await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' }); });
  const api = async who => { const c = createClient(API, KEY, { auth: { persistSession: false } }); await c.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: PW }); return c; };

  try {
    // 1. manuscripts
    let p = await as('abd');
    await open(p, 'manuscripts'); await btn(p, 'Add manuscript');
    await p.fill('dialog [name=name]', 'Arabic manuscript (Trumpp)'); await p.fill('dialog [name=shelf_mark]', 'Or. 1234'); await p.fill('dialog [name=library]', 'Bavarian State Library');
    await p.fill('dialog [name=language]', 'Arabic'); await p.selectOption('dialog [name=dating]', 'needs'); await p.selectOption('dialog [name=text_id]', String(A.id));
    await p.check('dialog [name=translate_this]'); await save(p);
    await btn(p, 'Add manuscript');
    await p.fill('dialog [name=name]', 'Ethiopic version'); await p.fill('dialog [name=language]', 'Ethiopic');
    await p.selectOption('dialog [name=copy_of]', { label: 'Arabic manuscript (Trumpp)' }); await save(p);
    const msText = await p.locator('main table').innerText();
    check(msText.includes('Needs re-evaluation') && msText.includes('We translate this one') && /Ethiopic version[\s\S]*Arabic manuscript \(Trumpp\)/.test(msText), 'manuscripts: shelf mark, dating, which is a copy of which, which we translate');
    await open(p, `text/${A.id}/ar`);
    check((await p.locator('#refs').innerText()).includes('Or. 1234'), 'the text page lists its manuscript');

    // 2. sets of texts
    await open(p, 'sets'); await btn(p, 'New set');
    await p.fill('dialog [name=name]', 'Set 4'); await p.selectOption('dialog [name=status]', 'waiting'); await p.fill('dialog [name=waiting_on]', 'finding the Arabic manuscript'); await save(p);
    check(await p.locator('main .note', { hasText: 'finding the Arabic manuscript' }).count() === 1, 'a waiting set says what it is waiting for');
    await btn(p, 'Add text'); await p.selectOption('dialog [name=t]', String(A.id)); await save(p);
    await btn(p, 'Edit'); await p.selectOption('dialog [name=status]', 'sent'); await save(p);
    check((await one(`select count(*)::int n from notifications n join profiles p on p.id = n.user_id where p.name = 'Bella' and n.body like '%is ready to translate into Arabic'`)).n === 1, 'sending a set sends its texts out and tells the translators');
    await p.context().close();
    p = await as('bella');
    await open(p, 'translate');
    await redraw(p, () => p.selectOption('#set', { label: 'Set 4' }));
    const rows = await p.locator('main table tr').count();
    check(rows === 2 && (await p.locator('main table').innerText()).includes(A.title), 'a translator can narrow Translate to the set that was sent');
    await redraw(p, () => p.selectOption('#set', ''));

    // 4. website wording through the workflow
    await db.query("insert into jobs (text_id, lang, sent_at) values ($1, 'ar', now()) on conflict (text_id, lang) do update set sent_at = now()", [B.id]);
    await open(p, 'translate'); await p.reload(); await p.locator('main h1').waitFor(); await open(p, `text/${B.id}/ar`);
    check(await p.locator('.seg .pill', { hasText: /^Focus point title$/ }).count() === 1, 'website wording shows where each piece appears');
    const boxes = p.locator('textarea[data-seg]'), n = await boxes.count();
    for (let i = 0; i < n; i++) await boxes.nth(i).fill('نص تجريبي ' + (i + 1));
    await btn(p, 'Send to proofreading'); await p.waitForFunction(() => !document.querySelector('button[disabled][data-act]'));
    check((await one(`select status from jobs where text_id = $1 and lang = 'ar'`, [B.id])).status === 'pr1', 'website wording goes to proofreading like any text');

    // 6. website feedback ticket about one page
    await open(p, 'tickets'); await btn(p, 'New ticket');
    const types = await p.locator('dialog [name=type] option').allInnerTexts();
    await p.fill('dialog [name=title]', 'Typo on this page'); await p.selectOption('dialog [name=type]', 'Website feedback'); await p.selectOption('dialog [name=fp]', String(FP.id)); await save(p);
    const tk = await one(`select id from tickets where title = 'Typo on this page'`);
    await open(p, 'ticket/' + tk.id);
    const href = await p.getByRole('link', { name: /See the page/ }).getAttribute('href');
    check(types.includes('Web project') && types.includes('Website feedback') && href === '../final/#m/' + FP.slug, 'feedback tickets point at the page; "Web project" is a ticket type');
    await p.context().close();

    // 3. main and possible languages
    const bob = await api('bob');
    await db.query("insert into jobs (text_id, lang, sent_at) values ($1, 'fr', now()) on conflict (text_id, lang) do update set sent_at = now()", [A.id]);   // sent out, as an organiser would
    await db.query("insert into jobs (text_id, lang, sent_at) values ($1, 'ru', now()) on conflict (text_id, lang) do update set sent_at = now()", [A.id]);   // sent out, as an organiser would
    const fr = await bob.rpc('save_translation', { t: A.id, l: 'fr', parts: [] }), ru = await bob.rpc('save_translation', { t: A.id, l: 'ru', parts: [] });
    check(!!fr.error && !ru.error, 'Bob translates Russian, but not French while it is only "possibly"');
    p = await as('abd'); await open(p, 'people');
    check((await p.locator('tr', { hasText: 'Bob' }).innerText()).includes('French (possibly)'), 'People shows "French (possibly)"');
    const bobId = (await one(`select id from profiles where name = 'Bob'`)).id;
    await p.locator(`[data-act=person][data-v="${bobId}"]`).click(); await p.locator('dialog input[name=langs][value=fr]').check(); await save(p);
    check(!(await bob.rpc('save_translation', { t: A.id, l: 'fr', parts: [] })).error, 'once French is ticked as a main language, Bob can translate it');

    // 4b. the goal
    await open(p, 'overview'); await btn(p, 'Edit goal');
    await p.locator('dialog input[name=site][value=ar]').check(); await p.locator('dialog input[name=site][value=pt]').check(); await save(p);
    const goal = await p.locator('#goal').innerText();
    check(goal.includes('10 of 10 languages chosen, English included') && goal.includes('Arabic') && goal.includes('Portuguese') && goal.includes('March 2027'), 'the goal shows the chosen website languages and the date');

    // 5. meeting replies
    await open(p, 'team'); await btn(p, 'Schedule');
    await p.fill('dialog [name=title]', 'Translators meeting'); await p.fill('dialog [name=when]', '2027-01-08T21:00'); await save(p);
    await p.context().close();
    p = await as('bella'); await open(p, 'team');
    await redraw(p, () => btn(p, 'Available'));
    const meet = await p.locator('.comment', { hasText: 'Translators meeting' }).innerText();
    check(meet.includes('1 available: Bella') && meet.includes('Singapore'), 'meeting shows Singapore time and who is available');
    await p.context().close();

    // 7. motifs on real texts, timeline and export
    p = await as('abd'); await open(p, 'motifs');
    await btn(p, 'Add motif or tradition'); await p.fill('dialog [name=name]', 'Birds block the sunlight'); await p.selectOption('dialog [name=kind]', 'tradition'); await save(p);
    await btn(p, 'Add a text'); await p.selectOption('dialog [name=t]', String(A.id)); await save(p);
    await p.locator('.mk').first().click(); await p.waitForFunction(() => document.querySelector('.mk')?.textContent === 'Present');
    check(await p.locator('main svg circle').count() === 1 && (await p.locator('main table').innerText()).includes('Alternative tradition'), 'motif marked present on a real text and drawn at its date');
    const [dl] = await Promise.all([p.waitForEvent('download'), btn(p, 'Export for the website')]);
    const data = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    check(data.motifs[0].kind === 'tradition' && data.texts[0].id === +A.id && typeof data.texts[0].year === 'number' && data.marks[0].present === true, 'export has motifs, dated texts and marks ' + (data.texts[0]?.id === +A.id ? '' : JSON.stringify(data) + ' A=' + A.id));
    await p.context().close();

    // 8. Bible versions: the checker can update their language only
    // Sharu is an admin, so Tom stands in as the checker who can edit one row only
    await db.query("update bible_versions set checker = (select id from profiles where name = 'Tom') where lang = 'pt'");
    p = await as('tom'); await open(p, 'bibles');
    check(await p.locator('[data-act=editBible]').count() === 1, 'a checker can edit only the Portuguese row he is checking');
    await p.locator('[data-act=editBible][data-v=pt]').click(); await p.selectOption('dialog [name=online]', 'yes'); await p.fill('dialog [name=format]', 'web pages'); await save(p);
    const pt = await one(`select online, format, copyright from bible_versions where lang = 'pt'`);
    check(pt.online === 'yes' && pt.format === 'web pages' && pt.copyright.includes('Used with permission'), 'the checker marked Portuguese as online; the copyright line is kept');
    const sh = await api('tom');
    const r = await sh.from('bible_versions').update({ name: 'x' }).eq('lang', 'ar').select();
    check(!r.error && r.data.length === 0, 'the checker cannot change the Arabic row');
    await p.context().close();
    p = await as('bella'); await open(p, 'bibles');
    check(await p.locator('[data-act=editBible]').count() === 0, 'a translator can read Bible versions but not edit them');
    await p.context().close();
    check(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
  } catch (e) { fail.push('FAIL stopped: ' + e.message.split('\n')[0]); }
  finally { await b.close(); await db.end(); }
  console.log([...out, ...fail].join('\n'));
  process.exit(fail.length ? 1 : 0);
})();
