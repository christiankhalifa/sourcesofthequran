// Creates local test accounts (one per role) and starter spreadsheets. Local database only.
// Usage: node tools/seed-users.js   (all accounts use the password below)
const { createClient } = require('@supabase/supabase-js');
const { execSync } = require('child_process');
const PASSWORD = 'iqp-local-only';

const env = Object.fromEntries(execSync('npx --yes supabase@2.84.4 status -o env', { cwd: __dirname + '/..', encoding: 'utf8' })
  .split('\n').map(l => l.match(/^(\w+)="?(.*?)"?$/)).filter(Boolean).map(m => [m[1], m[2]]));
if (!/127\.0\.0\.1|localhost/.test(env.API_URL)) throw Error('Refusing to seed a non-local database: ' + env.API_URL);
const sb = createClient(env.API_URL, env.SECRET_KEY || env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const q = async p => { const { data, error } = await p; if (error) throw error; return data; };
const ALL = ['ar', 'bn', 'prs', 'nl', 'fa', 'fr', 'de', 'el', 'ha', 'he', 'hi', 'ig', 'id', 'ms', 'ml', 'zh', 'mrw', 'pt', 'ru', 'es', 'ta', 'tr', 'ur', 'uz'];
const PEOPLE = [
  ['mary', 'Mary', 'MB', ['admin'], ALL], ['abd', 'Abd', 'AA', ['admin', 'head'], ALL],
  ['bella', 'Bella', 'IM', ['translator'], ['ar']], ['ct', 'CT', 'CT', ['translator'], ['el']], ['pa', 'PA', 'PA', ['translator'], ['ms']],
  ['sv', 'SV', 'SV', ['translator'], ['ml', 'ru']], ['cv', 'CV', 'CV', ['translator'], ['pt']], ['ab', 'AB', 'AB', ['translator'], ['pt']], ['ep', 'EP', 'EP', ['translator'], ['ur']],
  ['arp1', 'Arabic proofreader 1', 'P1', ['proofreader'], ['ar']], ['arp2', 'Arabic proofreader 2', 'P2', ['proofreader'], ['ar']],
  ['sharu', 'Sharu', 'SH', ['web'], []], ['tom', 'Tom', 'TM', ['web'], []],
];
const sheet = (name, cols, rows, position) => ({ name, cols, rows: rows.map(r => cols.map((_, i) => r[i] || '')), position });

(async () => {
  const existing = (await q(sb.auth.admin.listUsers({ perPage: 1000 }))).users;
  for (const [id, name, ini, roles, langs] of PEOPLE) {
    const email = id + '@intertextualquran.com';
    let u = existing.find(x => x.email === email);
    if (!u) u = (await q(sb.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true, user_metadata: { name } }))).user;
    await q(sb.from('profiles').update({ name, initials: ini }).eq('id', u.id));
    await q(sb.from('user_roles').delete().eq('user_id', u.id));
    await q(sb.from('user_langs').delete().eq('user_id', u.id));
    if (roles.length) await q(sb.from('user_roles').insert(roles.map(role => ({ user_id: u.id, role }))));
    if (langs.length) await q(sb.from('user_langs').insert(langs.map(lang => ({ user_id: u.id, lang }))));
  }
  if (!(await q(sb.from('sheets').select('id'))).length) await q(sb.from('sheets').insert([
    sheet('Bible versions', ['Language', 'Bible version', 'Year', 'On Bible in Every Language?', 'Status'], (await q(sb.from('languages').select('name').order('name'))).map(({ name }) =>
      name === 'Arabic' ? [name, 'Van Dyck', '1865', 'Yes', 'Proposed'] : ['Urdu', 'Greek'].includes(name) ? [name, '', '', 'Missing', 'Needs a decision'] : [name]), 0),
    sheet('Glossary', ['English', 'Arabic', 'Note'], [['cock of the wood', 'ديك البرّ', 'Keep it literal'], ['devils, demons and spirits', 'الشياطين والعفاريت والأرواح', 'Always in this order'], ['to worship the sea', 'لتسجد للبحر', 'Literal, follows Cassel'], ['Targum Sheni', 'الترجوم الثاني', ''], ['Source:', 'المصدر:', 'Bold, above the citation']], 1),
    sheet('Sources and copyright', ['Source', 'Edition', 'Year', 'Used in', 'Copyright checked?'], [['Targum Sheni to Esther', 'Cassel, T&T Clark, Edinburgh', '1888', 'Queen of Sheba', '']], 2),
    sheet('Outreach', ['Organisation', 'Language', 'Owner', 'Status', 'Next step'], [['One for Israel', 'Arabic', 'Abdul', 'To contact', '']], 3),
  ]));
  console.log(`${PEOPLE.length} accounts ready: <name>@intertextualquran.com, password "${PASSWORD}" (mary, abd, bella, arp1, arp2, sharu, ...)`);
})().catch(e => { console.error(e.message); process.exit(1); });
