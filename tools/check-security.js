// Attacks the local dashboard the way an outsider, a removed member or a curious team member could, and checks each is refused.
// Local database only. Uses throwaway accounts and removes everything it adds.
const { chromium } = require('playwright-core');
const { createClient } = require('@supabase/supabase-js');
const { Client } = require('pg');
const BASE = 'http://127.0.0.1:8800/admin/', API = 'http://127.0.0.1:54321', KEY = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH';
const PW = 'iqp-local-only', PW2 = 'a-long-password-1', TAG = 'zsec' + Date.now(), L = 'uz';
const out = [], fail = [];
const check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);
const client = () => createClient(API, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const signin = async (email, password) => { const c = client(), { data, error } = await c.auth.signInWithPassword({ email, password }); if (error) throw Error(email + ': ' + error.message); c.uid = data.user.id; c.session = data.session; return c; };
const refused = async (p, msg) => { const { data, error } = await p; check(!!error || (Array.isArray(data) && !data.length), msg + (error ? '' : data && data.length ? ' -> ' + JSON.stringify(data).slice(0, 120) : '')); };

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const tables = (await db.query("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map(r => r.tablename);
  const ids = {}, mail = n => `${TAG}-${n}@intertextualquran.com`;
  const text = +(await one("select t.id from texts t join segments s on s.text_id = t.id where t.kind = 'source' group by t.id having count(*) between 2 and 4 order by t.id limit 1")).id;
  const segs = (await db.query('select id, body from segments where text_id = $1 order by n', [text])).rows;
  const parts = segs.map(s => ({ segment_id: +s.id, body: 'test ' + s.id }));
  const bible = await one("select * from bible_versions where lang = 'ar'");
  let b, ticket, motif;
  try {
    const abd = await signin('abd@intertextualquran.com', PW);
    const make = async (n, roles, langs = []) => { const { data, error } = await abd.rpc('create_account', { email: mail(n), password: PW2, name: TAG + n, roles, langs }); if (error) throw error; ids[n] = data; return signin(mail(n), PW2); };

    // ---------- nobody signed in ----------
    const anon = client(), leaks = [];
    for (const t of tables) { const { data } = await anon.from(t).select('*').limit(1); if (data?.length) leaks.push(t); }
    check(!leaks.length, `signed out: none of the ${tables.length} tables can be read ${leaks}`);
    await refused(anon.rpc('suggestions', { seg: +segs[0].id, l: 'ar' }), 'signed out: no translations through suggestions');
    await refused(anon.rpc('create_account', { email: mail('x'), password: PW2, name: 'x', roles: ['admin'], langs: [] }), 'signed out: cannot create an account');
    check(!!(await anon.auth.signUp({ email: mail('y'), password: PW2 })).error, 'signed out: sign-up is off');

    // ---------- an account without a role, e.g. someone who left the team ----------
    const gone = await make('gone', ['translator'], ['ar']);
    const own = (await gone.from('tickets').insert({ title: TAG }).select('id').single()).data; ticket = own?.id;
    await db.query('delete from user_roles where user_id = $1', [ids.gone]);
    const seen = [];
    for (const t of tables) { const { data } = await gone.from(t).select('*').limit(1); if (data?.length) seen.push(t); }
    check(!seen.length, 'removed member: reads nothing ' + seen);
    const known = await one("select s.id from segments s join segments o on o.id <> s.id and o.body = s.body join segment_translations st on st.segment_id = o.id and st.lang = 'ar' and st.source_body = o.body where length(s.body) > 30 limit 1");
    if (known) await refused(gone.rpc('suggestions', { seg: +known.id, l: 'ar' }), 'removed member: no translations through suggestions');
    if (known) check((await abd.rpc('suggestions', { seg: +known.id, l: 'ar' })).data?.length > 0, 'a member still gets suggestions');
    else out.push('--   no pair of identical sections to test suggestions with');
    const job = +(await one('select id from jobs order by id limit 1')).id;
    await refused(gone.from('job_comments').insert({ job_id: job, body: TAG }), 'removed member: cannot comment on translations');
    await refused(gone.from('ticket_comments').insert({ ticket_id: ticket, body: TAG }), 'removed member: cannot reply on tickets');
    await refused(gone.rpc('save_translation', { t: text, l: 'ar', parts }), 'removed member: cannot translate');

    // ---------- a translator reaching for more ----------
    const tr = await make('tr', ['translator'], [L]), mary = await one("select id from profiles where name = 'Mary'");
    await refused(tr.from('user_roles').insert({ user_id: tr.uid, role: 'admin' }).select(), 'translator: cannot make themselves admin');
    await refused(tr.from('role_perms').insert({ role: 'translator', perm: 'accounts' }).select(), 'translator: cannot add permissions to their role');
    await refused(tr.from('user_langs').insert({ user_id: tr.uid, lang: 'ar' }).select(), 'translator: cannot give themselves a language');
    await refused(tr.from('segments').update({ body: TAG }).eq('id', segs[0].id).select(), 'translator: cannot change the English');
    await refused(tr.from('segment_translations').insert({ segment_id: segs[0].id, lang: L, body: TAG, source_body: segs[0].body }).select(), 'translator: cannot write a translation around the workflow');
    await refused(tr.from('jobs').update({ status: 'live' }).eq('id', job).select(), 'translator: cannot mark a text live');
    await refused(tr.from('texts').delete().eq('id', text).select(), 'translator: cannot delete a text');
    await refused(tr.from('profiles').update({ name: 'x' }).eq('id', mary.id).select(), 'translator: cannot rename Mary');
    await refused(tr.from('notifications').select('id').neq('user_id', tr.uid), "translator: cannot read other people's notifications");
    await refused(tr.from('notifications').insert({ user_id: mary.id, body: TAG }).select(), 'translator: cannot send fake notifications');
    await refused(tr.from('tickets').select('id').neq('author', tr.uid), "translator: cannot read other people's tickets");
    await refused(tr.from('activity').select('id').limit(1), 'translator: cannot read the activity log');
    await refused(tr.from('job_comments').insert({ job_id: job, body: TAG, author: mary.id }).select(), 'translator: cannot comment as Mary');
    await refused(tr.from('announcements').insert({ body: TAG }).select(), 'translator: cannot post announcements');
    await refused(tr.from('settings').update({ value: {} }).neq('key', '').select(), 'translator: cannot change the goal');
    await refused(tr.rpc('save_translation', { t: text, l: 'ar', parts }), 'translator: cannot translate into a language that is not theirs');
    await refused(tr.rpc('set_password', { person: mary.id, password: PW2 }), "translator: cannot set Mary's password");
    await refused(tr.rpc('create_account', { email: mail('z'), password: PW2, name: 'z', roles: ['admin'], langs: [] }), 'translator: cannot create accounts');
    await refused(tr.rpc('log_activity', { msg: TAG }), 'translator: cannot write to the activity log');

    // ---------- Head of Modern Languages (not an admin) ----------
    const hd = await make('hd', ['head'], [L]);
    await refused(hd.from('user_roles').insert({ user_id: hd.uid, role: 'admin' }).select(), 'head: cannot make themselves admin');
    await refused(hd.from('role_perms').insert({ role: 'head', perm: 'publish' }).select(), 'head: cannot give themselves publishing');
    await refused(hd.rpc('set_password', { person: mary.id, password: PW2 }), "head: cannot set Mary's password");

    // ---------- checks have to be by someone else ----------
    const a = await make('a', ['translator', 'proofreader'], [L]), c = await make('c', ['translator', 'proofreader'], [L]);
    const must = async p => { const { data, error } = await p; if (error) throw error; return data; };
    await db.query("insert into jobs (text_id, lang, sent_at) values ($1, $2, now()) on conflict (text_id, lang) do update set sent_at = now()", [text, L]);   // sent out, as an organiser would
    await must(a.rpc('save_translation', { t: text, l: L, parts }));
    await must(c.rpc('submit_job', { t: text, l: L }));
    const j = +(await one('select id from jobs where text_id = $1 and lang = $2', [text, L])).id;
    await refused(a.rpc('approve_job', { job: j }), 'the translator cannot proofread their own work, even when someone else sent it');
    const segIds = (await db.query('select id from segments where text_id = $1', [text])).rows.map(r => r.id);
    await db.query('update segment_translations set updated_by = $1 where lang = $2 and segment_id = any($3)', [c.uid, L, segIds]);
    await refused(a.rpc('approve_job', { job: j }), 'nor when someone else edited every section afterwards');
    check((await must(a.rpc('my_written_jobs'))).includes(j) && !(await must(hd.rpc('my_written_jobs'))).includes(j), 'the Proofread page knows which texts are your own');
    await db.query("update jobs set status = 'pr1', p1 = null where id = $1", [j]);
    await must(hd.rpc('approve_job', { job: j }));
    check(!(await one("select count(*)::int n from notifications where user_id = any($1) and link = $2 and body like '%proofread 2%'", [[a.uid, c.uid, hd.uid], 'job/' + j])).n, 'people who may not do the next check are not asked to');
    await refused(hd.rpc('approve_job', { job: j }), 'the same person cannot do both proofreads');
    await refused(tr.rpc('save_translation', { t: text, l: L, parts }), 'a translation cannot be changed while it is being checked');
    await refused(abd.rpc('publish_job', { job: j }), 'an admin cannot publish before all four checks');

    // ---------- passwords and sessions ----------
    await refused(tr.auth.updateUser({ password: 'short12' }).then(r => ({ error: r.error, data: [1] })), 'nobody can switch to a password under 10 characters');
    await tr.auth.updateUser({ email: TAG + '@example.com' });
    check((await one('select email from auth.users where id = $1', [tr.uid])).email.endsWith('@intertextualquran.com'), 'nobody can switch to an address outside the project');
    const lost = await signin(mail('c'), PW2);
    await must(abd.rpc('set_password', { person: ids.c, password: 'another-password-2' }));
    check(!!(await lost.auth.refreshSession({ refresh_token: lost.session.refresh_token })).error, 'a new password signs the person out everywhere else');
    await must(abd.rpc('set_password', { person: abd.uid, password: PW }));
    check(!(await abd.auth.refreshSession()).error, 'an admin changing their own password stays signed in');

    // ---------- code planted in names and notes ----------
    await refused(abd.from('bible_versions').update({ link: 'javascript:alert(1)' }).eq('lang', 'ar').select(), 'a Bible link has to be a web address');
    const X = `"'><img src=x onerror="window.__hit=1"><script>window.__hit=1</script>`;
    motif = (await must(abd.from('motifs').insert({ name: TAG + X, notes: X }).select('id').single())).id;
    await must(tr.from('profiles').update({ name: TAG + X, initials: X }).eq('id', tr.uid).select());
    const xt = (await must(tr.from('tickets').insert({ title: TAG + X, body: X }).select('id').single())).id;
    await must(tr.from('ticket_comments').insert({ ticket_id: xt, body: X }));
    await must(tr.from('job_comments').insert({ job_id: j, body: X }));
    await must(abd.from('announcements').insert({ body: TAG + X }));
    await must(abd.from('meetings').insert({ title: TAG + X, agenda: X, starts_at: '2027-01-08T13:00:00Z' }));
    await must(abd.from('manuscripts').insert({ name: TAG + X, shelf_mark: X, library: X, language: X, date_label: X, notes: X }));
    await must(abd.from('text_sets').insert({ name: TAG + X, status: 'waiting', waiting_on: X }));
    await must(abd.from('sheets').insert({ name: TAG + X, cols: [X], rows: [[X]], position: -1 }));
    await must(abd.from('bible_versions').update({ name: X, year: X, copyright: X, notes: X, format: X, online: 'yes', link: 'https://example.com/"onmouseover="window.__hit=1' }).eq('lang', 'ar'));
    await db.query('update segment_translations set body = $1 where lang = $2', [X, L]);
    await db.query('insert into activity (actor, body) values ($1, $2)', [tr.uid, X]);
    b = await chromium.launch({ channel: 'chrome' });
    const x = await b.newContext(), p = await x.newPage(), errs = [], hits = [];
    x.on('weberror', e => errs.push(e.error().message));
    await p.goto(BASE); await p.fill('[name=email]', 'abd@intertextualquran.com'); await p.fill('[name=password]', PW); await p.click('.wide');
    await p.locator('nav').waitFor({ state: 'attached' });
    const pages = ['overview', 'tracker', 'texts', 'wording', 'manuscripts', 'sets', 'translate', 'proofread', 'publish', 'tickets', 'motifs', 'bibles', 'sheets', 'team', 'reports', 'log', 'people', 'notes', `text/${text}/${L}`, `ticket/${xt}`];
    // four tabs at a time; an <img src="x"> in the page means the planted code became real HTML, even if the page's own policy stopped it running
    const todo = [...pages];
    await Promise.all([1, 2, 3, 4].map(async () => {
      const t = await x.newPage(); t.setDefaultTimeout(20000);
      for (let h; h = todo.shift();) {
        await t.goto(BASE + '#' + h); await t.locator(`main[data-page="${h}"] h1`).waitFor(); await t.waitForTimeout(250);
        if (await t.evaluate(() => window.__hit || document.querySelector('img[src="x"]'))) hits.push(h);
      }
      await t.close();
    }));
    check(!hits.length, `code planted in names, notes, tickets and sheets never runs (${pages.length} pages) ${hits}`);
    check(!errs.length, 'no page errors ' + JSON.stringify(errs));

    // ---------- the page itself ----------
    const f = await b.newPage(); await f.setContent(`<iframe src="${BASE}" style="width:900px;height:700px"></iframe>`);
    await f.waitForTimeout(2500);
    check(!(await f.frames()[1]?.locator('[name=password]').count()), 'the sign-in page does not work inside another website');
    const blocked = await p.evaluate(() => fetch('https://example.com/', { mode: 'no-cors' }).then(() => false, () => true));
    check(blocked, 'the page can only talk to the dashboard database, so stolen data has nowhere to go');
  } catch (e) { fail.push('FAIL stopped: ' + (e.message || JSON.stringify(e)).split('\n')[0]); }
  finally {
    if (b) await b.close();
    const who = Object.values(ids);
    await db.query("delete from notifications where link in (select 'job/' || id from jobs where text_id = $1 and lang = $2)", [text, L]);
    await db.query('delete from jobs where text_id = $1 and lang = $2', [text, L]);
    await db.query('delete from segment_translations where lang = $1 and updated_by = any($2)', [L, who]);
    await db.query('delete from translation_versions where lang = $1 and author = any($2)', [L, who]);
    await db.query('delete from job_comments where author = any($1) or body = $2', [who, TAG]);
    await db.query('delete from ticket_comments where author = any($1)', [who]);
    await db.query('delete from tickets where author = any($1)', [who]);
    await db.query('delete from activity where actor = any($1) or body like $2', [who, `%${TAG}%`]);
    for (const [t, col] of [['motifs', 'name'], ['announcements', 'body'], ['meetings', 'title'], ['manuscripts', 'name'], ['text_sets', 'name'], ['sheets', 'name']]) await db.query(`delete from ${t} where ${col} like $1`, [TAG + '%']);
    await db.query('delete from notifications where body like $1', [`%${TAG}%`]);
    if (bible) await db.query("update bible_versions set name=$1, year=$2, copyright=$3, notes=$4, format=$5, online=$6, link=$7 where lang='ar'", [bible.name, bible.year, bible.copyright, bible.notes, bible.format, bible.online, bible.link]);
    await db.query('delete from auth.users where email like $1', [TAG + '%']);
    await db.end();
  }
  console.log([...out, ...fail].join('\n'));
  console.log(`${out.length} ok, ${fail.length} failed`);
  process.exit(fail.length ? 1 : 0);
})();
