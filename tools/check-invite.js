// Checks accounts: only admins create them (project addresses only) and set passwords; nobody can sign up.
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const { Client } = require('pg');
const BASE = 'http://127.0.0.1:8800/admin/', API = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH', PW = 'iqp-local-only';
const out = [], fail = [];
const check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const email = `new${Date.now()}@intertextualquran.com`;
  const b = await chromium.launch({ channel: 'chrome' }), errs = [];
  const signin = async (who, pw) => {
    const p = await (await b.newContext()).newPage(); p.setDefaultTimeout(15000);
    p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE); await p.fill('[name=email]', who); await p.fill('[name=password]', pw);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await p.locator('nav, .err:not(:empty)').first().waitFor();
    return p;
  };
  try {
    let p = await signin('mary@intertextualquran.com', PW);
    check(await p.getByText('First time').count() === 0, 'no self sign-up button');
    await p.goto(BASE + '#people'); await p.locator('main[data-page="people"] h1').waitFor();
    await p.getByRole('button', { name: 'Create account' }).click();
    await p.fill('dialog [name=name]', 'New Translator'); await p.fill('dialog [name=email]', 'someone@gmail.com');
    await p.fill('dialog [name=password]', 'first-password-1');
    await p.locator('dialog input[name=roles][value=translator]').check();
    await p.locator('dialog input[name=langs][value=ur]').check();
    await p.locator('dialog button[value=ok]').click();
    await p.locator('#ferr:not(:empty)').waitFor();
    check((await p.locator('#ferr').innerText()).includes('@intertextualquran.com'), 'outside address refused: ' + await p.locator('#ferr').innerText());
    await p.fill('dialog [name=email]', email);
    await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    await p.getByText('New Translator').waitFor();
    check(true, 'mary created an account');
    const id = (await db.query('select id from auth.users where email = $1', [email])).rows[0].id;

    p = await signin(email, 'first-password-1');
    check((await p.locator('aside .me').innerText()).includes('Urdu') && await p.locator('nav a[href="#translate"]').count() === 1, 'new person signs in as a Urdu translator');
    check(await p.locator('nav a[href="#people"]').count() === 0, 'a translator has no People page');

    p = await signin('mary@intertextualquran.com', PW);
    await p.goto(BASE + '#people'); await p.locator('main[data-page="people"] h1').waitFor();
    await p.locator(`[data-act=setPassword][data-v="${id}"]`).click();
    await p.fill('dialog [name=password]', 'short'); await p.locator('dialog button[value=ok]').click();
    await p.locator('#ferr:not(:empty)').waitFor();
    check((await p.locator('#ferr').innerText()).includes('10 characters'), 'short password refused');
    await p.fill('dialog [name=password]', 'second-password-2'); await p.locator('dialog button[value=ok]').click(); await p.locator('dialog').waitFor({ state: 'hidden' });
    p = await signin(email, 'first-password-1');
    check((await p.locator('.err').innerText()).includes("don't match"), 'old password no longer works');
    p = await signin(email, 'second-password-2');
    check(await p.locator('nav').count() === 1, 'new password works');

    p = await signin('bella@intertextualquran.com', PW);
    await p.locator('[data-act=mini]').click(); await p.locator('.app.mini').waitFor();
    check(!(await p.locator('nav .lbl').first().isVisible()) && await p.locator('nav .ic').first().isVisible(), 'menu collapses to icons');
    await p.reload(); await p.locator('.app.mini').waitFor();
    await p.locator('[data-act=mini]').click(); await p.locator('.app:not(.mini)').waitFor();
    check(await p.locator('nav .lbl').first().isVisible(), 'menu expands again, and remembers across reloads');

    const c = createClient(API, KEY, { auth: { persistSession: false } });
    const su = await c.auth.signUp({ email: `x${Date.now()}@intertextualquran.com`, password: 'a-long-password-1' });
    check(!!su.error, 'sign-up through the API is off: ' + (su.error && su.error.message));
    const as = async who => { const x = createClient(API, KEY, { auth: { persistSession: false } }); await x.auth.signInWithPassword({ email: who + '@intertextualquran.com', password: PW }); return x; };
    const bella = await as('bella'), abd = await as('abd'), tom = await as('tom');
    const r1 = await bella.rpc('create_account', { email: 'z@intertextualquran.com', password: 'a-long-password-1', name: 'Z', roles: ['admin'], langs: [] });
    check(!!r1.error, 'a translator cannot create accounts: ' + (r1.error && r1.error.message));
    check(!!(await bella.rpc('set_password', { person: id, password: 'a-long-password-1' })).error, 'a translator cannot set passwords');
    check(!!(await tom.rpc('set_password', { person: id, password: 'a-long-password-1' })).error, 'the web team cannot set passwords');
    check(!(await abd.rpc('set_password', { person: id, password: 'third-password-3' })).error, 'abd can set passwords');
    check(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
  } catch (e) { fail.push('FAIL stopped: ' + e.message.split('\n')[0]); }
  finally {
    await b.close();
    await db.query('delete from auth.users where email = $1', [email]);
    await db.query("delete from activity where body = 'created an account for New Translator'");
    await db.end();
  }
  console.log([...out, ...fail].join('\n'));
  process.exit(fail.length ? 1 : 0);
})();
