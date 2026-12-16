// Checks the invite flow: an invited email that creates a password gets its roles and languages;
// an email nobody invited gets an account with no access. Local database only.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const BASE = 'http://127.0.0.1:8800/admin/';
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const stamp = Date.now(), invited = `invited${stamp}@iqp.local`, stranger = `stranger${stamp}@iqp.local`;
  const b = await chromium.launch({ channel: 'chrome' }), out = [];
  try {
    const signin = async (email, pw, button) => {
      const p = await (await b.newContext()).newPage(); p.setDefaultTimeout(15000);
      await p.goto(BASE); await p.fill('[name=email]', email); await p.fill('[name=password]', pw);
      await p.getByRole('button', { name: button }).click();
      await p.locator('nav, .err').first().waitFor();
      return p;
    };
    let p = await signin('mary@iqp.local', 'iqp-local-only', 'Sign in');
    out.push('magic link button gone: ' + (await p.context().pages()[0].goto(BASE).then(() => p.getByText('Email me').count()) === 0));
    await p.goto(BASE + '#people'); await p.locator('main[data-page="people"] h1').waitFor();
    await p.getByRole('button', { name: 'Invite person' }).click();
    await p.fill('dialog [name=name]', 'New Translator'); await p.fill('dialog [name=email]', invited);
    await p.locator('dialog input[name=langs][value=ur]').check();
    await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    out.push('invite listed: ' + (await p.getByText(invited).count() === 1));

    p = await signin(invited, 'a-good-password', 'First time? Create my password');
    out.push('invited person sees: ' + (await p.locator('header').innerText()).replace(/\s+/g, ' ') + ' | pages: ' + (await p.locator('nav a').allInnerTexts()).join(', '));
    p = await signin(stranger, 'a-good-password', 'First time? Create my password');
    out.push('uninvited person sees: ' + (await p.locator('header').innerText()).replace(/\s+/g, ' ') + ' | pages: ' + (await p.locator('nav a').allInnerTexts()).join(', '));
    p = await signin(invited, 'wrong-password', 'Sign in');
    out.push('wrong password: ' + await p.locator('.err').innerText());
  } finally {
    await b.close();
    await db.query(`delete from auth.users where email in ($1, $2)`, [invited, stranger]);
    await db.query(`delete from invites where email in ($1, $2)`, [invited, stranger]);
    await db.end();
  }
  console.log(out.join('\n'));
})().catch(e => { console.error(e.message); process.exit(1); });
