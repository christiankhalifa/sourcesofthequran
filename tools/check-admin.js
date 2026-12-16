// End-to-end check of the dashboard against the local database: the whole translation workflow
// through the UI as different people, plus the rules the database must refuse.
// Needs: npx supabase start, node tools/import.js, node tools/seed-users.js, npm run serve.
// It changes data (a translation goes live); re-run tools/import.js --reset to start clean.
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const { Client } = require('pg');
const BASE = 'http://127.0.0.1:8800/admin/', API = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only';
const out = [], fail = [];
const check = (ok, msg) => { (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg); };

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const one = async (s, a) => (await db.query(s, a)).rows[0];
  // a Queen of Sheba text with English sections, used in more than one place if possible
  const T = await one(`select t.id, t.title, count(s.*)::int segs from texts t join segments s on s.text_id = t.id
    join focus_point_texts l on l.text_id = t.id join focus_points f on f.id = l.focus_point_id join topics tp on tp.id = f.topic_id
    where tp.subtopic ilike '%sheba%' and not exists (select 1 from jobs j where j.text_id = t.id and j.lang = 'ar') group by t.id order by count(s.*) limit 1`);
  check(!!T, `test text: ${T && T.title} (${T && T.segs} sections)`);
  const status = async () => (await one(`select status from jobs where text_id = $1 and lang = 'ar'`, [T.id]))?.status;

  const browser = await chromium.launch({ channel: 'chrome' });
  const errs = [];
  const as = async who => {
    const ctx = await browser.newContext(), p = await ctx.newPage();
    p.setDefaultTimeout(15000);
    p.on('pageerror', e => errs.push(who + ': ' + e.message));
    p.on('dialog', d => d.accept());
    await p.goto(BASE);
    await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', PW);
    await p.click('button:has-text("Sign in")');
    await p.locator('nav').waitFor();
    return p;
  };
  const open = async (p, hash) => { await p.goto(BASE + '#' + hash); await p.locator(`main[data-page="${hash}"] h1`).waitFor(); };
  const btn = (p, name) => p.getByRole('button', { name, exact: true }).first().click();
  const settle = p => p.waitForFunction(() => !document.querySelector('button[disabled][data-act]'));

  try {
    // every page loads for every role
    for (const who of ['mary', 'abd', 'bella', 'arp1', 'sharu']) {
      const p = await as(who);
      const links = await p.locator('nav a').evaluateAll(a => a.map(x => x.getAttribute('href')));
      for (const h of links) { await p.goto(BASE + h); await p.locator('main h1').waitFor(); }
      check(true, `${who}: ${links.length} pages load (${links.map(h => h.slice(1)).join(', ')})`);
      await p.context().close();
    }

    // translator
    let p = await as('bella');
    await open(p, `text/${T.id}/ar`);
    const boxes = p.locator('textarea[data-seg]');
    check(await boxes.count() === T.segs, `bella sees ${await boxes.count()} sections to translate`);
    for (let i = 0; i < T.segs; i++) await boxes.nth(i).fill('ترجمة تجريبية للقسم ' + (i + 1));
    await btn(p, 'Save draft'); await settle(p);
    check(await status() === 'translating', 'draft saved, status ' + await status());
    await btn(p, 'Send to proofreading'); await settle(p);
    check(await status() === 'pr1', 'sent, status ' + await status());
    await p.context().close();

    // checks by different people
    for (const [who, label, next] of [['arp1', 'Approve proofread 1', 'pr2'], ['arp2', 'Approve proofread 2', 'web1'], ['arp1', 'Approve website check 1', 'web2']]) {
      p = await as(who); await open(p, `text/${T.id}/ar`);
      await btn(p, label); await settle(p);
      check(await status() === next, `${who}: ${label} -> ${await status()}`);
      if (next === 'web2') check(await p.getByRole('button', { name: 'Approve website check 2' }).count() === 0 && (await p.locator('.note').innerText()).includes('different person'), 'arp1 cannot do website check 2 after check 1 (UI)');
      await p.context().close();
    }
    p = await as('arp2'); await open(p, `text/${T.id}/ar`);
    await p.fill('#cm', 'Looks good.'); await btn(p, 'Approve website check 2'); await settle(p);
    check(await status() === 'approved', 'arp2: website check 2 -> ' + await status());
    await p.context().close();

    p = await as('mary');
    const pubCount = await p.locator('nav a[href="#publish"] .count').innerText().catch(() => '0');
    check(+pubCount >= 1, 'mary sees ' + pubCount + ' ready to publish');
    await open(p, `text/${T.id}/ar`); await btn(p, 'Publish to website'); await settle(p);
    check(await status() === 'live', 'mary published -> ' + await status());

    // English changes -> translation marked as needing an update
    await btn(p, 'Edit English');
    const first = p.locator('dialog textarea').first();
    await first.fill((await first.inputValue()) + ' (edited)');
    await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    check(await status() === 'outdated', 'english edited -> ' + await status());

    // link the text to a second focus point, sections 1-1
    await btn(p, 'Link to another focus point');
    await p.locator('dialog select[name=fp]').selectOption({ index: 3 });
    await p.fill('dialog [name=from]', '1'); await p.fill('dialog [name=to]', '1');
    await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    check((await one('select count(*)::int n from focus_point_texts where text_id = $1 and seg_from = 1', [T.id])).n === 1, 'linked to another focus point with a section range');

    // a near-copy of a translated section offers that translation to copy
    await open(p, 'texts'); await btn(p, 'Add text');
    const src = (await one('select body from segments where text_id = $1 order by n offset 1 limit 1', [T.id])).body;
    await p.fill('dialog [name=title]', 'Check: overlapping text');
    await p.fill('dialog [name=body]', src.replace(/\.$/, '') + ' again.');
    await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    const T2 = await one(`select id from texts where title = 'Check: overlapping text'`);
    await p.context().close();

    p = await as('bella');
    await open(p, `text/${T.id}/ar`);
    check(await p.locator('.old').count() === 1, 'bella sees the old English above the changed section');
    await open(p, `text/${T2.id}/ar`);
    await btn(p, 'Similar translations');
    await p.locator('.sugg').first().waitFor();
    await btn(p, 'Copy into this section');
    check((await p.locator('textarea[data-seg]').first().inputValue()).startsWith('ترجمة تجريبية'), 'similar translation copied into the new text');
    const notes = await p.locator('nav a[href="#notes"] .count').innerText().catch(() => '0');
    check(+notes >= 2, `bella has ${notes} unread notifications (live + English changed)`);

    // ticket from a translator reaches the managers
    await open(p, 'tickets'); await btn(p, 'New ticket');
    await p.fill('dialog [name=title]', 'Check ticket'); await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    check((await one(`select count(*)::int n from notifications n join profiles p on p.id = n.user_id where p.name = 'Mary' and n.body like '%Check ticket%'`)).n === 1, 'new ticket notified Mary');
    await p.context().close();

    p = await as('mary');
    await open(p, 'tracker'); await p.selectOption('#tm', 'full');
    check(await p.locator('.grid td.g-done').count() > 0, 'tracker full view shows initials (' + await p.locator('.grid td.g-done').count() + ' filled cells)');
    await open(p, 'sheets'); const cell = p.locator('[data-cell]').first(); await cell.fill('Arabic*'); await cell.press('Tab'); await p.waitForTimeout(400);
    check((await one(`select rows->0->>0 v from sheets order by position limit 1`)).v === 'Arabic*', 'sheet cell saved');
    await cell.fill('Arabic'); await cell.press('Tab'); await p.waitForTimeout(400);
    await open(p, 'motifs'); await btn(p, 'Add motif'); await p.fill('dialog [name=name]', 'Bird carries a letter'); await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    await btn(p, 'Add text with date'); await p.fill('dialog [name=name]', "Qur'an 27"); await p.fill('dialog [name=year]', '625'); await p.fill('dialog [name=label]', '7th c. AD'); await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    await p.locator('.mk').first().click(); await settle(p);
    check((await p.locator('.mk').first().innerText()) === 'Present' && await p.locator('main svg circle').count() === 1, 'motif marked present and drawn on the timeline');
    // numerical references: imported from "1.7.1 (i.e., 1.155)" titles, and a third system can be added
    const jos = await one(`select id from texts where title like 'Josephus%(i.e.%' limit 1`);
    await open(p, `text/${jos.id}/ar`);
    check((await p.locator('#refs').innerText()).includes('Old referencing system') && (await p.locator('#refs').innerText()).includes('New referencing system'), 'Josephus shows old and new references');
    await p.locator('#refs').getByRole('button', { name: 'Edit' }).click();
    await p.fill('dialog [name=s2]', 'Tischendorf'); await p.fill('dialog [name=r2]', '1.2.3');
    await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    await p.locator('#refs', { hasText: 'Tischendorf' }).waitFor();
    check((await one('select jsonb_array_length(refs) n from texts where id = $1', [jos.id])).n === 3 && (await p.locator('#refs').innerText()).includes('Tischendorf'), 'a third referencing system saved');
    await open(p, 'log');
    check(await p.locator('main .comment').count() >= 5, 'activity log has ' + await p.locator('main .comment').count() + ' entries');
    await p.context().close();

    // what the database itself must refuse
    const signin = async who => { const c = createClient(API, KEY, { auth: { persistSession: false } }); await c.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: PW }); return c; };
    const bella = await signin('bella'), arp1 = await signin('arp1');
    const job = await one(`select id from jobs where text_id = $1 and lang = 'ar'`, [T.id]);
    const r1 = await bella.rpc('save_translation', { t: T.id, l: 'el', parts: [] });
    check(!!r1.error, 'bella cannot translate Greek: ' + (r1.error && r1.error.message));
    const r2 = await bella.rpc('approve_job', { job: job.id });
    check(!!r2.error, 'bella cannot approve: ' + (r2.error && r2.error.message));
    const r3 = await bella.from('role_perms').insert({ role: 'translator', perm: 'publish' });
    check(!!r3.error, 'bella cannot give herself permissions');
    const r4 = await bella.from('jobs').update({ status: 'live' }).eq('id', job.id).select();
    check(!r4.error && r4.data.length === 0 && await status() === 'outdated', 'bella cannot set a job status directly');
    const r5 = await bella.from('activity').select('id');
    check(!r5.error && r5.data.length === 0, 'bella cannot read the activity log');
    const r6 = await bella.rpc('notify_perm', { p: 'translate', l: null, msg: 'spam', lnk: '' });
    check(!!r6.error, 'bella cannot send notifications to others');
    const r7 = await arp1.from('segments').update({ body: 'x' }).eq('text_id', T.id).select();
    check(!r7.error && r7.data.length === 0, 'a proofreader cannot edit the English');
    const anon = createClient(API, KEY, { auth: { persistSession: false } });
    const r8 = await anon.from('texts').select('id').limit(1);
    check(!r8.error && r8.data.length === 0, 'signed-out visitors see no data');
    check(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
  } catch (e) {
    fail.push('FAIL stopped: ' + e.message.split('\n')[0]);
  } finally {
    await browser.close(); await db.end();
  }
  console.log([...out, ...fail].join('\n'));
  process.exit(fail.length ? 1 : 0);
})();
