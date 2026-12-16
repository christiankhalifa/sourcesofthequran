import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.86.0/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

// ---------- constants ----------
const STATUS = { todo: 'Not started', translating: 'In translation', outdated: 'Needs update', pr1: 'Proofread 1', pr2: 'Proofread 2', web1: 'Website check 1', web2: 'Website check 2', approved: 'Ready to publish', live: 'Live' };
const RANK = Object.keys(STATUS), rank = s => RANK.indexOf(s);
const STAGES = ['Translated', 'Proofread 1', 'Proofread 2', 'Database', 'Proofread 1', 'Proofread 2'];
const LEGACY_STEPS = ['translated', 'proofread1', 'proofread2', 'database', 'webProofread1', 'webProofread2'];
const PERMS = { overview: 'See progress for all languages', assign: 'Assign texts to people', english: 'Add and edit English texts', translate: 'Translate', proofread: 'Proofread and approve', publish: 'Publish to the website', accounts: 'Create accounts and set passwords', people: 'Change people\'s languages', roles: 'Create roles and change permissions', languages: 'Add languages', tickets: 'Open tickets and reply', ticketsAll: 'See, assign and close all tickets', motifs: 'See the motif tracker', motifEdit: 'Add and edit motifs', sheets: 'Open the spreadsheets', sheetsEdit: 'Edit the spreadsheets', announce: 'Post announcements and schedule meetings', log: 'See the activity log' };
const TSTAT = { open: 'Open', progress: 'In progress', waiting: 'Waiting for reply', done: 'Done' };
const TYPES = ['Bug', 'Feature', 'Website feedback', 'Web project', 'Translation question', 'Source question', 'Access request'];
const DATING = { unknown: 'Not known', needs: 'Needs re-evaluation', possible: 'Possibly pre-Qur\'anic', pre: 'Pre-Qur\'anic', post: 'Post-Qur\'anic' };
const SETSTAT = { preparing: 'Being prepared', waiting: 'Waiting', sent: 'Sent to translators', done: 'Done' };
const PERMIT = { unknown: 'Not known', asked: 'Asked', granted: 'Granted', refused: 'Refused', public: 'Public domain' };

// ---------- small helpers ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = (m, bad) => { const t = $('#toast'); t.textContent = m; t.style.background = bad ? 'var(--bad)' : ''; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), bad ? 5000 : 2600); };
const q = async p => { const { data, error } = await p; if (error) throw error; return data; };
async function all(table, cols = '*') {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const d = await q(sb.from(table).select(cols).range(from, from + 999));
    out.push(...d);
    if (d.length < 1000) return out;
  }
}
const pill = s => `<span class="pill s-${s}">${STATUS[s]}</span>`;
const head = (h, s) => `<h1>${h}</h1><p class="sub">${s}</p>`;
// Same sentence splitting as tools/import.js.
const segment = text => String(text || '').trim().split(/\n\s*\n|\r?\n/).flatMap(p => p.trim().split(/(?<=[.!?…][”’"')\]]*)\s+(?=[“‘"'(\[A-Z0-9])/)).map(s => s.trim()).filter(Boolean);
// Excel opens UTF-8 CSV correctly with a BOM; the leading quote stops cells being read as formulas.
function csv(name, rows) {
  const cell = v => { v = String(v ?? ''); if (/^[=+@-]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = name + '.csv'; a.click();
}

// ---------- data ----------
let D = null;
const ui = { tm: 'sum', jl: 'all', topic: 'all', tf: 'all', sheet: 0, tz: 8 };
try { Object.assign(ui, JSON.parse(localStorage.getItem('iqp-ui') || '{}')); } catch { }
const saveUi = () => { try { localStorage.setItem('iqp-ui', JSON.stringify(ui)); } catch { } };

async function load() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const uid = session.user.id;
  const [langs, roles, rolePerms, profiles, userRoles, userLangs, topics, fps, texts, segs, links, jobs, notes, settings] = await Promise.all([
    all('languages'), all('roles'), all('role_perms'), all('profiles'), all('user_roles'), all('user_langs'), all('topics'),
    all('focus_points'), all('texts', 'id,kind,tradition,title,version,composed_label,composed_year'), all('segments', 'id,text_id,n'), all('focus_point_texts', 'focus_point_id,text_id,seg_from,seg_to,position'),
    all('jobs'), q(sb.from('notifications').select('*').eq('user_id', uid).order('id', { ascending: false }).limit(200)), all('settings')]);
  const myRoles = userRoles.filter(r => r.user_id === uid).map(r => r.role);
  const d = {
    uid, langs, roles, rolePerms, profiles, userRoles, userLangs, topics, fps, texts, links, jobs, notes,
    me: profiles.find(p => p.id === uid) || { id: uid, name: session.user.email, initials: '' },
    perms: new Set(rolePerms.filter(p => myRoles.includes(p.role)).map(p => p.perm)),
    myRoles, myLangs: userLangs.filter(l => l.user_id === uid && l.level === 'main').map(l => l.lang),
    myMaybe: userLangs.filter(l => l.user_id === uid && l.level === 'possible').map(l => l.lang),
    lang: Object.fromEntries(langs.map(l => [l.code, l])),
    topic: Object.fromEntries(topics.map(t => [t.id, t])),
    text: Object.fromEntries(texts.map(t => [t.id, t])),
    person: Object.fromEntries(profiles.map(p => [p.id, p])),
    segCount: {}, job: {},
    goal: settings.find(s => s.key === 'site_goal')?.value || { date: '2027-03-31', count: 10 },
  };
  segs.forEach(s => d.segCount[s.text_id] = (d.segCount[s.text_id] || 0) + 1);
  jobs.forEach(j => d.job[j.text_id + '|' + j.lang] = j);
  d.fps.sort((a, b) => d.topic[a.topic_id].position - d.topic[b.topic_id].position || a.position - b.position);
  d.translatable = texts.filter(t => d.segCount[t.id]);
  d.sources = d.translatable.filter(t => t.kind === 'source');   // texts from the database spreadsheet
  d.wording = d.translatable.filter(t => t.kind === 'site');     // the website's own wording
  return d;
}
const can = p => D.perms.has(p);
const jobOf = (textId, lang) => D.job[textId + '|' + lang] || { text_id: textId, lang, status: 'todo' };
const ini = id => D.person[id]?.initials || '';
const pname = id => D.person[id]?.name || 'Someone';
const topicName = t => t.name + (t.subtopic ? ' – ' + t.subtopic : '');
const langName = l => D.lang[l]?.name || l;
const yearLabel = y => y < 0 ? -y + ' BC' : 'AD ' + y;
const visibleLangs = () => can('overview') ? D.langs.map(l => l.code) : D.myLangs;
const fpTexts = fpId => D.links.filter(l => l.focus_point_id === fpId).sort((a, b) => a.position - b.position).map(l => ({ ...l, text: D.text[l.text_id] }));
const textFps = textId => D.links.filter(l => l.text_id === textId).map(l => ({ ...l, fp: D.fps.find(f => f.id === l.focus_point_id) }));

// Two checks by two different people, and never by the translator.
function proofBlock(j) {
  if (j.translated_by === D.uid) return 'You translated this text, so someone else has to check it.';
  if (j.status === 'pr2' && j.p1 === D.uid) return 'You did proofread 1, so a different person has to do proofread 2.';
  if (j.status === 'web2' && j.w1 === D.uid) return 'You did website check 1, so a different person has to do website check 2.';
  return '';
}
function queue(kind) {
  const out = [];
  for (const t of D.translatable) for (const l of D.myLangs) {
    const j = jobOf(t.id, l), s = j.status;
    if (kind === 'translate' && ['outdated', 'translating', 'todo'].includes(s) && (!j.assignee || j.assignee === D.uid)
      || kind === 'proofread' && ['pr1', 'pr2', 'web1', 'web2'].includes(s) && !proofBlock(j)
      || kind === 'publish' && s === 'approved') out.push({ t, l, j });
  }
  if (kind === 'publish' && can('publish')) for (const j of D.jobs) if (j.status === 'approved' && !D.myLangs.includes(j.lang)) out.push({ t: D.text[j.text_id], l: j.lang, j });
  const o = x => (x.j.assignee === D.uid ? 0 : 3) + (['outdated', 'translating'].indexOf(x.j.status) + 1 || 3);
  return out.sort((a, b) => o(a) - o(b));
}

// ---------- pages ----------
const PAGES = {
  overview: ['Overview', () => can('overview')],
  tracker: ['Translation tracker', () => can('overview') || can('translate') || can('proofread')],
  texts: ['Texts', () => can('english') || can('overview')],
  wording: ['Website wording', () => can('english') || can('overview') || can('translate')],
  manuscripts: ['Manuscripts', () => can('english') || can('overview')],
  sets: ['Sets of texts', () => can('assign') || can('translate') || can('overview')],
  translate: ['Translate', () => can('translate')],
  proofread: ['Proofread', () => can('proofread')],
  publish: ['Publish', () => can('publish')],
  tickets: ['Tickets', () => can('tickets')],
  motifs: ['Motif tracker', () => can('motifs')],
  bibles: ['Bible versions', () => D.myRoles.length > 0],
  sheets: ['Spreadsheets', () => can('sheets')],
  team: ['Team and meetings', () => D.myRoles.length > 0],
  reports: ['Reports', () => can('overview')],
  log: ['Activity log', () => can('log')],
  people: ['People and roles', () => can('people') || can('roles')],
  notes: ['Notifications', () => true],
};

function shell(html) {
  const wide = D.myLangs.length > 3;
  const n = {
    notes: D.notes.filter(x => !x.read).length,
    translate: can('translate') && !wide ? queue('translate').filter(x => x.j.status !== 'todo').length : 0,
    proofread: can('proofread') && !wide ? queue('proofread').length : 0,
    publish: can('publish') ? D.jobs.filter(j => j.status === 'approved').length : 0,
  };
  const page = location.hash.slice(1).split('/')[0] || '';
  const nav = Object.entries(PAGES).filter(([, p]) => p[1]()).map(([k, p]) =>
    `<a href="#${k}" class="navl ${page === k ? 'on' : ''}" ${page === k ? 'aria-current="page"' : ''} title="${p[0]}">${icon(k)}<span class="lbl">${p[0]}</span>${n[k] ? `<span class="count">${n[k]}</span>` : ''}</a>`).join('');
  const roleNames = D.myRoles.map(r => D.roles.find(x => x.key === r)?.name || r).join(', ') || 'No role yet';
  const langs = !D.myLangs.length ? '' : D.myLangs.length === D.langs.length ? 'all languages' : D.myLangs.map(langName).join(', ');
  const mini = localStorage.getItem('iqp-mini') === '1';
  $('#root').innerHTML = `<div class="app ${mini ? 'mini' : ''}"><aside><div class="brand"><img src="../final/iqp-logo.png" alt=""><span class="lbl">Intertextual<br>Qur'an Project</span></div>
    <button class="collapse" data-act="mini" aria-label="${mini ? 'Expand' : 'Collapse'} the menu" title="${mini ? 'Expand' : 'Collapse'} the menu" aria-expanded="${!mini}">${icon('chev')}</button>
    <nav aria-label="Main">${nav}</nav>
    <button class="navl out" data-act="signout" title="Sign out">${icon('out')}<span class="lbl">Sign out</span></button></aside>
    <div class="scrim" data-act="drawer" aria-hidden="true"></div>
    <div><header><button class="menu-btn" data-act="drawer" aria-label="Open the menu" aria-expanded="false">${icon('menu')}</button><span class="avatar" aria-hidden="true">${esc(D.me.initials || D.me.name.slice(0, 2).toUpperCase())}</span><span><b>${esc(D.me.name)}</b><br><span class="mute">${esc(roleNames)}${langs ? ' · ' + esc(langs) : ''}</span></span></header><main id="main" data-page="${esc(location.hash.slice(1))}">${html}</main></div></div>`;
  // On phones, short tables turn into one card per row; each cell gets its column name as a label.
  for (const t of document.querySelectorAll("main .card > table")) {
    const heads = [...(t.rows[0]?.cells || [])];
    if (!heads.length || heads.some(c => c.tagName !== "TH") || heads.length > 5) continue;
    t.classList.add("stack");
    for (const r of [...t.rows].slice(1)) [...r.cells].forEach((c, i) => c.dataset.label = heads[i]?.textContent.trim() || "");
  }
}

// Outline icons, 24px grid (shapes after Lucide, ISC licence).
const ICONS = {
  overview: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  tracker: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
  texts: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  translate: '<path d="m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6"/>',
  proofread: '<path d="M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16"/>',
  publish: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
  tickets: '<path d="M2 9a3 3 0 0 0 0 6v3a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3a3 3 0 0 0 0-6V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z"/><path d="M13 5v2M13 17v2M13 11v2"/>',
  motifs: '<circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/><path d="M7 12h3M14 12h3"/>',
  sheets: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8M12 13v4"/>',
  team: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  reports: '<path d="M3 3v18h18M7 16v-5M12 16V7M17 16v-3"/>',
  log: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
  people: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  notes: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  wording: '<path d="M4 7V4h16v3M9 20h6M12 4v16"/>',
  manuscripts: '<path d="M8 21h12a2 2 0 0 0 2-2v-2H10v2a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v3h4"/><path d="M19 17V5a2 2 0 0 0-2-2H4M14 8h-4M15 12h-5"/>',
  sets: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>',
  bibles: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2zM22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  chev: '<path d="m15 18-6-6 6-6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
};
const icon = k => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[k] || ''}</svg>`;

const V = {};

// Mary's goal: the website in N languages by a date. Counts what has passed all checks (ready or live).
function goalCard() {
  const g = D.goal, site = D.langs.filter(l => l.on_website), days = Math.ceil((new Date(g.date) - Date.now()) / 864e5);
  const pct = (list, l) => list.length ? Math.round(list.filter(t => ['approved', 'live'].includes(jobOf(t.id, l.code).status)).length / list.length * 100) : 0;
  const when = new Date(g.date).toLocaleDateString([], { month: 'long', year: 'numeric' });
  return `<div class="card scroll" id="goal"><div class="row between"><h2>Goal: the website in ${g.count} languages by ${esc(when)}</h2>${can('languages') ? '<button class="btn" data-act="editGoal">Edit goal</button>' : ''}</div>
    <p class="mute">${days > 0 ? days + ' days left' : 'The date has passed'} · ${site.length + 1} of ${g.count} languages chosen, English included · "Ready" means it passed both proofreads and both website checks.</p>
    ${site.length ? `<table><tr><th>Language</th><th>Website wording</th><th></th><th>Source texts</th><th></th></tr><tr><td><b>English</b></td><td colspan="4" class="mute">The original, nothing to translate</td></tr>${site.map(l => `<tr><td><b>${esc(l.name)}</b></td><td><div class="bar"><i style="width:${pct(D.wording, l)}%;background:var(--ok)"></i></div></td><td>${pct(D.wording, l)}%</td><td><div class="bar"><i style="width:${pct(D.sources, l)}%;background:var(--ok)"></i></div></td><td>${pct(D.sources, l)}%</td></tr>`).join('')}</table>`
      : `<p>No languages chosen yet.${can('languages') ? ' Use "Edit goal" to pick them.' : ''}</p>`}</div>`;
}

V.overview = () => {
  const ls = visibleLangs(), total = D.sources.length;
  const count = (l, ...s) => D.sources.filter(t => s.includes(jobOf(t.id, l).status)).length;
  const sum = (...s) => ls.reduce((a, l) => a + count(l, ...s), 0);
  const rows = ls.map(l => {
    const w = x => total ? x / total * 100 : 0;
    return `<tr><td><b>${esc(langName(l))}</b></td><td><div class="bar" role="img" aria-label="${count(l, 'live')} of ${total} live"><i style="width:${w(count(l, 'live', 'approved'))}%;background:var(--brand)"></i><i style="width:${w(count(l, 'pr1', 'pr2', 'web1', 'web2'))}%;background:#9a7fc9"></i><i style="width:${w(count(l, 'translating'))}%;background:#86a5de"></i><i style="width:${w(count(l, 'outdated'))}%;background:#e0a030"></i></div></td>
      <td>${count(l, 'live')} of ${total}</td><td>${count(l, 'pr1', 'pr2', 'web1', 'web2') || ''}</td><td>${count(l, 'outdated') ? `<span class="pill s-outdated">${count(l, 'outdated')}</span>` : ''}</td></tr>`;
  }).join('');
  return head('Overview', `${D.fps.length} focus points and ${D.texts.filter(t => t.kind === 'source').length} source texts, ${total} of which have English text to translate, plus ${D.wording.length} pieces of website wording.`) +
    goalCard() + `<div class="stats"><div><b>${sum('live')}</b>live on the website</div><div><b>${sum('approved')}</b>ready to publish</div><div><b>${sum('pr1', 'pr2', 'web1', 'web2')}</b>being checked</div><div><b>${sum('translating')}</b>in translation</div><div><b>${sum('outdated')}</b>need an update</div></div>
    <div class="card scroll"><h2>Source texts by language</h2><table><tr><th>Language</th><th>Progress</th><th>Live</th><th>Being checked</th><th>Needs update</th></tr>${rows}</table>
    <p class="mute">Green: ready or live. Purple: being checked. Blue: in translation. Amber: needs update.</p></div>`;
};

// The six Excel columns for one focus point in one language: done steps show who did them;
// steps not done in the dashboard yet fall back to the initials from the Excel tracker.
function trackerSteps(fp, l) {
  const js = fpTexts(fp.id).filter(x => D.segCount[x.text_id]).map(x => jobOf(x.text_id, l));
  const legacy = (fp.legacy || {})[l] || {};
  const who = (k, minRank) => js.length && js.every(j => rank(j.status) >= minRank && (k === 'auto' || j[k])) ? (k === 'auto' ? 'Auto' : [...new Set(js.map(j => ini(j[k])))].join(' ')) : '';
  const live = [who('translated_by', rank('pr1')), who('p1', rank('pr2')), who('p2', rank('web1')), who('auto', rank('web1')), who('w1', rank('web2')), who('w2', rank('approved'))];
  return live.map((v, i) => v || legacy[LEGACY_STEPS[i]] || '');
}
function trackerStatus(fp, l) {
  const js = fpTexts(fp.id).filter(x => D.segCount[x.text_id]).map(x => jobOf(x.text_id, l).status);
  if (!js.length) return (fp.legacy || {})[l]?.translated ? 'excel' : 'none';
  if (js.includes('outdated')) return 'outdated';
  const s = RANK[Math.min(...js.map(rank))];
  return s === 'todo' && (fp.legacy || {})[l]?.translated ? 'excel' : s;
}

V.tracker = () => {
  const see = visibleLangs(), m = see.includes(ui.tm) || ui.tm === 'full' ? ui.tm : 'sum', ls = m === 'full' || m === 'sum' ? see : [m];
  const short = { none: '', excel: 'Translated', todo: '', translating: 'In translation', outdated: 'Update', pr1: 'Translated', pr2: 'PR 1 done', web1: 'In database', web2: 'Check 1 done', approved: 'Ready', live: 'Live' };
  let last = '';
  const cell = (fp, l) => {
    const at = `data-act="openFp" data-v="${fp.id}" data-l="${l}"`;
    if (m === 'sum') { const s = trackerStatus(fp, l); return `<td class="g g-${s === 'excel' ? 'done' : s}" ${at} title="${esc(langName(l))}: ${s === 'excel' ? 'translated (from the Excel tracker)' : STATUS[s] || 'no English text yet'}">${short[s]}</td>`; }
    return trackerSteps(fp, l).map((x, i) => `<td class="g ${x ? 'g-done' : ''} ${i === 5 ? 'end' : ''}" ${at}>${esc(x)}</td>`).join('');
  };
  const w = m === 'sum' ? ls.length : ls.length * 6;
  return head('Translation tracker', 'The same layout as the Excel tracker. Steps done here fill in by themselves; initials from the Excel file are kept. Click a cell to open that focus point.') +
    `<div class="row" style="margin-bottom:14px"><label>View <select id="tm"><option value="sum" ${m === 'sum' ? 'selected' : ''}>Summary, one column per language</option><option value="full" ${m === 'full' ? 'selected' : ''}>Full tracker, all six steps</option>${see.map(l => `<option value="${l}" ${m === l ? 'selected' : ''}>${esc(langName(l))} only</option>`).join('')}</select></label>
    <input type="text" id="q" placeholder="Search" aria-label="Search focus points"><button class="btn" data-act="csvTracker">Export to Excel</button></div>
    <div class="grid"><table><thead><tr><th>Focus point</th>${ls.map(l => `<th ${m === 'sum' ? '' : 'colspan="6" class="end"'}>${esc(langName(l))}</th>`).join('')}</tr>${m === 'sum' ? '' : `<tr class="h2"><th></th>${ls.map(() => STAGES.map((x, i) => `<th class="${i === 5 ? 'end' : ''}">${x}</th>`).join('')).join('')}</tr>`}</thead><tbody>
    ${D.fps.map(fp => { const t = topicName(D.topic[fp.topic_id]), h = t !== last ? `<tr class="grp"><th>${esc(t)}</th><td colspan="${w}"></td></tr>` : ''; last = t; return h + `<tr data-s="${esc((t + ' ' + fp.title).toLowerCase())}"><th title="${esc(fp.long_title)}">${esc(fp.code)}: ${esc(fp.title)}</th>${ls.map(l => cell(fp, l)).join('')}</tr>`; }).join('')}</tbody></table></div>`;
};

V.texts = () => {
  const tops = D.topics.slice().sort((a, b) => a.position - b.position);
  const fps = D.fps.filter(f => ui.topic === 'all' || String(f.topic_id) === String(ui.topic));
  const lang = D.lang[ui.lang] ? ui.lang : (D.myLangs[0] || 'ar');
  let last = '';
  return head('Texts', 'Every focus point with its source texts. A text is stored once and can belong to several focus points, whole or only some of its sections.') +
    `<div class="row" style="margin-bottom:14px"><label>Topic <select id="topic"><option value="all">All topics</option>${tops.map(t => `<option value="${t.id}" ${String(t.id) === String(ui.topic) ? 'selected' : ''}>${esc(topicName(t))}</option>`).join('')}</select></label>
    <label>Status in <select id="lang">${D.langs.map(l => `<option value="${l.code}" ${l.code === lang ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>
    <input type="text" id="q" placeholder="Search" aria-label="Search texts">${can('english') ? '<button class="btn p" data-act="addText">Add text</button>' : ''}</div>
    <div class="card scroll"><table class="list">${fps.map(fp => {
      const t = topicName(D.topic[fp.topic_id]), h = t !== last ? `<tr class="grp"><td colspan="3">${esc(t)}</td></tr>` : ''; last = t;
      const xs = fpTexts(fp.id);
      return h + `<tr data-s="${esc((t + ' ' + fp.title + ' ' + fp.long_title + ' ' + xs.map(x => x.text.title).join(' ')).toLowerCase())}"><td style="width:32%"><b>${esc(fp.code)}: ${esc(fp.title)}</b><br><span class="mute">${esc(fp.long_title)}${fp.quran_refs ? ' · Q ' + esc(fp.quran_refs) : ''}</span></td>
        <td colspan="2">${xs.map(x => `<div class="row between" style="padding:4px 0"><a href="#text/${x.text_id}/${lang}">${esc(x.text.title)}</a><span class="row">${x.seg_from ? `<span class="mute">sections ${x.seg_from}–${x.seg_to}</span>` : ''}${textFps(x.text_id).length > 1 ? `<span class="pill">in ${textFps(x.text_id).length} focus points</span>` : ''}${D.segCount[x.text_id] ? pill(jobOf(x.text_id, lang).status) : '<span class="mute">no English text yet</span>'}</span></div>`).join('') || '<span class="mute">No texts</span>'}</td></tr>`;
    }).join('')}</table></div>`;
};

const langSelect = (id, lang) => `<label>Status in <select id="${id}">${D.langs.map(l => `<option value="${l.code}" ${l.code === lang ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>`;

V.wording = () => {
  const lang = D.lang[ui.lang] ? ui.lang : (D.myLangs[0] || 'ar');
  const group = (title, list) => `<div class="card scroll"><h2>${title}</h2><table class="list">${list.map(t => `<tr data-s="${esc(t.title.toLowerCase())}"><td><a href="#text/${t.id}/${lang}">${esc(t.title.replace(/^Topic: /, ''))}</a> <span class="mute">${D.segCount[t.id]} pieces</span></td><td style="text-align:right">${pill(jobOf(t.id, lang).status)}</td></tr>`).join('')}</table></div>`;
  return head('Website wording', 'The website\'s own words: topic names, focus point titles and the significance notes. They are translated and checked like any text, so the site can switch language.') +
    `<div class="row" style="margin-bottom:14px">${langSelect('lang', lang)}<input type="text" id="q" placeholder="Search" aria-label="Search website wording"></div>` +
    group('Topics', D.wording.filter(t => t.title.startsWith('Topic: '))) + group('Focus points', D.wording.filter(t => !t.title.startsWith('Topic: ')));
};

V.manuscripts = async () => {
  const ms = (await all('manuscripts')).sort((a, b) => a.name.localeCompare(b.name)), E = can('english'), by = Object.fromEntries(ms.map(m => [m.id, m]));
  D.manuscripts = ms;
  return head('Manuscripts', 'Where each source is kept, how old it is believed to be, which copies depend on which, and which version we translate from.') +
    (E ? '<div class="row" style="margin-bottom:14px"><button class="btn p" data-act="editMs">Add manuscript</button><input type="text" id="q" placeholder="Search" aria-label="Search manuscripts"></div>' : '') +
    (ms.length ? `<div class="card scroll"><table><tr><th>Manuscript</th><th>Where</th><th>Dating</th><th>Copy of</th><th>Text</th><th></th></tr>${ms.map(m => `<tr data-s="${esc([m.name, m.shelf_mark, m.library, m.language, m.notes].join(' ').toLowerCase())}">
      <td><b>${esc(m.name)}</b>${m.language ? ` <span class="mute">${esc(m.language)}</span>` : ''}${m.translate_this ? ' <span class="pill s-live">We translate this one</span>' : ''}${m.notes ? `<br><span class="mute">${esc(m.notes)}</span>` : ''}</td>
      <td>${esc(m.shelf_mark) || '<span class="mute">No shelf mark yet</span>'}${m.library ? `<br><span class="mute">${esc(m.library)}</span>` : ''}</td>
      <td><span class="pill ${m.dating === 'needs' ? 's-outdated' : m.dating === 'pre' ? 's-live' : ''}">${DATING[m.dating]}</span>${m.date_label ? `<br><span class="mute">${esc(m.date_label)}</span>` : ''}</td>
      <td>${m.copy_of && by[m.copy_of] ? esc(by[m.copy_of].name) : ''}</td>
      <td>${m.text_id && D.text[m.text_id] ? `<a href="#text/${m.text_id}/${D.myLangs[0] || 'ar'}">${esc(D.text[m.text_id].title)}</a>` : ''}</td>
      <td>${E ? `<button class="btn" data-act="editMs" data-v="${m.id}">Edit</button>` : ''}</td></tr>`).join('')}</table></div>` : '<div class="card">No manuscripts yet.</div>');
};

V.sets = async () => {
  const [sets, items] = await Promise.all([all('text_sets'), all('text_set_items')]), E = can('assign');
  D.sets = sets.sort((a, b) => b.id - a.id); D.setItems = items;
  const lang = D.lang[ui.lang] ? ui.lang : (D.myLangs[0] || 'ar');
  const show = E || can('overview') ? D.sets : D.sets.filter(s => s.status === 'sent' || s.status === 'done');
  return head('Sets of texts', 'Texts go out to the translators in sets. Each set says what it is waiting for, so everyone can see why the next one has not gone out yet.') +
    `<div class="row" style="margin-bottom:14px">${E ? '<button class="btn p" data-act="editSet">New set</button>' : ''}${langSelect('lang', lang)}</div>` +
    (show.map(s => { const ts = items.filter(i => i.set_id === s.id).map(i => D.text[i.text_id]).filter(Boolean), done = ts.filter(t => ['approved', 'live'].includes(jobOf(t.id, lang).status)).length;
      return `<div class="card"><div class="row between"><h2>${esc(s.name)} <span class="pill ${s.status === 'waiting' ? 's-outdated' : s.status === 'sent' ? 's-translating' : s.status === 'done' ? 's-live' : ''}">${SETSTAT[s.status]}</span></h2>${E ? `<div class="row"><button class="btn" data-act="setAdd" data-v="${s.id}">Add text</button><button class="btn" data-act="editSet" data-v="${s.id}">Edit</button></div>` : ''}</div>
        ${s.status === 'waiting' && s.waiting_on ? `<div class="note"><b>Waiting for:</b> ${esc(s.waiting_on)}</div>` : ''}
        <p class="mute">${ts.length} texts · ${done} ready in ${esc(langName(lang))}${s.due ? ' · due ' + esc(s.due) : ''}</p>
        ${ts.map(t => `<div class="row between comment"><a href="#text/${t.id}/${lang}">${esc(t.title)}</a><span class="row">${D.segCount[t.id] ? pill(jobOf(t.id, lang).status) : '<span class="mute">no English text yet</span>'}${E ? `<button class="x" data-act="setRemove" data-v="${s.id}" data-l="${t.id}">Remove</button>` : ''}</span></div>`).join('') || '<p class="mute">No texts in this set yet.</p>'}</div>`; }).join('') || '<div class="card">No sets yet.</div>');
};

V.bibles = async () => {
  const rows = await all('bible_versions'), by = Object.fromEntries(rows.map(r => [r.lang, r])), E = can('languages');
  D.bibles = by;
  return head('Bible versions', 'The Bible version used for each language, its copyright line, and whether it is online in a form the website can link to. The copyright line is shown on the website word for word.') +
    `<div class="row" style="margin-bottom:14px"><input type="text" id="q" placeholder="Search" aria-label="Search languages"></div><div class="card scroll"><table><tr><th>Language</th><th>Version</th><th>Permission</th><th>Online</th><th>Checking</th><th></th></tr>${D.langs.map(l => { const b = by[l.code] || {};
      return `<tr data-s="${esc((l.name + ' ' + (b.name || '')).toLowerCase())}"><td><b>${esc(l.name)}</b></td><td>${b.name ? esc(b.name) + (b.year ? ` <span class="mute">${esc(b.year)}</span>` : '') : '<span class="mute">Not chosen</span>'}${b.copyright ? `<br><span class="mute">© line saved</span>` : ''}${b.notes ? `<br><span class="mute">${esc(b.notes)}</span>` : ''}</td>
      <td>${b.permission ? `<span class="pill ${b.permission === 'granted' || b.permission === 'public' ? 's-live' : b.permission === 'refused' ? 's-outdated' : ''}">${PERMIT[b.permission]}</span>` : ''}</td>
      <td>${b.online === 'yes' ? 'Yes' + (b.format ? ` <span class="mute">${esc(b.format)}</span>` : '') : b.online === 'no' ? 'No' : '<span class="mute">Not checked</span>'}${b.link ? `<br><a href="${esc(b.link)}" target="_blank" rel="noopener">Link</a>` : ''}</td>
      <td>${b.checker ? esc(pname(b.checker)) : ''}</td><td>${E || (b.checker && b.checker === D.uid) ? `<button class="btn" data-act="editBible" data-v="${l.code}">Edit</button>` : ''}</td></tr>`; }).join('')}</table></div>`;
};

function jobTable(list, label, empty) {
  const multi = D.myLangs.length > 1, filtered = list.filter(x => !multi || ui.jl === 'all' || x.l === ui.jl), cap = 80;
  return (multi ? `<div class="row" style="margin-bottom:14px"><label>Language <select id="jl"><option value="all">All languages</option>${D.myLangs.map(l => `<option value="${l}" ${l === ui.jl ? 'selected' : ''}>${esc(langName(l))}</option>`).join('')}</select></label><span class="mute">${filtered.length > cap ? `Showing ${cap} of ${filtered.length}` : filtered.length + ' texts'}</span></div>` : '') +
    (filtered.length ? `<div class="card scroll"><table><tr><th>Text</th><th>Focus points</th><th>Language</th><th>Status</th><th>Due</th><th></th></tr>${filtered.slice(0, cap).map(({ t, l, j }) =>
      `<tr><td><b>${esc(t.title)}</b><br><span class="mute">${D.segCount[t.id]} sections</span></td><td class="mute">${t.kind === 'site' ? 'Website wording' : textFps(t.id).map(x => esc(x.fp.code + ' ' + x.fp.title)).join('<br>')}</td><td>${esc(langName(l))}</td><td>${pill(j.status)}</td><td>${esc(j.due || '')}</td><td><a class="btn" href="#text/${t.id}/${l}">${label}</a></td></tr>`).join('')}</table></div>` : `<div class="card">${empty}</div>`);
}
// Translators can narrow the list to one set of texts that has been sent out.
V.translate = async () => {
  const [sets, items] = await Promise.all([all('text_sets'), all('text_set_items')]), open = sets.filter(s => s.status === 'sent');
  const set = open.find(s => String(s.id) === String(ui.set)), inSet = set && new Set(items.filter(i => i.set_id === set.id).map(i => i.text_id));
  return head('Translate', 'Texts waiting for you in your languages. Anything assigned to you or where the English changed comes first.') +
    (open.length ? `<div class="row" style="margin-bottom:14px"><label>Set <select id="set"><option value="">All texts</option>${open.map(s => `<option value="${s.id}" ${s === set ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label></div>` : '') +
    jobTable(queue('translate').filter(x => !inSet || inSet.has(x.t.id)), 'Translate', set ? 'Nothing left to translate in this set.' : 'Nothing to translate right now.');
};
V.proofread = () => head('Proofread', 'Every text gets two proofreads and two website checks, each by a different person. You cannot check your own translation.') + jobTable(queue('proofread'), 'Review', 'Nothing is waiting for you right now.');
V.publish = () => head('Publish', 'These passed all four checks. Nothing reaches the website until it is published here.') + jobTable(queue('publish'), 'Review and publish', 'Nothing is ready to publish right now.');

V.text = async (id, lang) => {
  const t = D.text[id];
  if (!t) return '<p>That text does not exist.</p>';
  lang = D.lang[lang] ? lang : (D.myLangs[0] || 'ar');
  const j = jobOf(t.id, lang), mine = D.myLangs.includes(lang);
  const site = t.kind === 'site';
  const [segs, trs, comments, full, mss] = await Promise.all([
    q(sb.from('segments').select('id,n,body,label').eq('text_id', id).order('n')),
    q(sb.from('segment_translations').select('*').eq('lang', lang).in('segment_id', (await q(sb.from('segments').select('id').eq('text_id', id))).map(s => s.id))),
    j.id ? q(sb.from('job_comments').select('*').eq('job_id', j.id).order('id')) : [],
    q(sb.from('texts').select('fields,refs').eq('id', id).single()),
    q(sb.from('manuscripts').select('*').eq('text_id', id))]);
  const tr = Object.fromEntries(trs.map(x => [x.segment_id, x]));
  const editing = can('translate') && mine && ['todo', 'translating', 'outdated'].includes(j.status);
  const checking = can('proofread') && mine && ['pr1', 'pr2', 'web1', 'web2'].includes(j.status), block = checking ? proofBlock(j) : '';
  const rtl = D.lang[lang].rtl ? 'rtl' : '';
  const flow = ['translating', 'pr1', 'pr2', 'web1', 'web2', 'approved', 'live'], at = Math.max(0, flow.indexOf(j.status === 'outdated' ? 'translating' : j.status));
  const uses = textFps(t.id);
  const f = full.fields || {};
  return `<a class="btn" href="javascript:history.back()" style="margin-bottom:16px">Back</a>
    ${head(esc(t.title), `${esc(t.tradition)} · English version ${t.version} · <label>Language <select id="tlang" data-v="${t.id}">${D.langs.map(l => `<option value="${l.code}" ${l.code === lang ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label> ${pill(j.status)}`)}
    <ol class="steps">${flow.map((s, i) => `<li class="${i < at || j.status === 'live' ? 'done' : i === at && j.status !== 'todo' ? 'now' : ''}">${s === 'translating' ? 'Translate' : s === 'approved' ? 'Publish' : STATUS[s]}</li>`).join('')}</ol>
    ${site ? '<div class="note">This is the website\'s own wording, not a source text. Each piece is labelled with where it appears on the site.</div>' : `<div class="card" id="refs"><div class="row between"><h2>Date and references</h2>${can('english') ? `<button class="btn" data-act="editRefs" data-v="${t.id}">Edit</button>` : ''}</div>
    <table><tr><th style="width:30%">Presumed composition date</th><td>${t.composed_label ? esc(t.composed_label) + (t.composed_year != null ? ` <span class="mute">(about ${yearLabel(t.composed_year)}, used for timelines)</span>` : '') : '<span class="mute">Not set</span>'}</td></tr>
    ${full.refs.map(r => `<tr><th>${esc(r.system)} referencing system</th><td>${esc(r.ref)}</td></tr>`).join('') || '<tr><th>Numerical references</th><td class="mute">None yet.</td></tr>'}</table>
    ${mss.length ? `<p style="margin-top:12px"><b>Manuscripts:</b> ${mss.map(m => `${esc(m.name)}${m.shelf_mark ? ' (' + esc(m.shelf_mark) + ')' : ''} <span class="pill ${m.dating === 'needs' ? 's-outdated' : ''}">${DATING[m.dating]}</span>${m.translate_this ? ' <span class="pill s-live">We translate this one</span>' : ''}`).join(' · ')} <a href="#manuscripts">All manuscripts</a></p>` : ''}</div>`}
    ${j.status === 'outdated' ? '<div class="note"><b>The English changed after this was translated.</b> The sections that changed show the old English above the translation.</div>' : ''}
    ${block ? `<div class="note">${block}</div>` : ''}
    <div class="card"><div class="row between"><h2>Sections</h2><span class="row">${can('english') ? `<button class="btn" data-act="editEnglish" data-v="${t.id}">Edit English</button>` : ''}</span></div>
    <div class="seg mute" style="border-top:0"><span></span><b>English</b><b>${esc(langName(lang))}</b></div>
    ${segs.map(s => { const x = tr[s.id], changed = x && x.source_body !== s.body; return `<div class="seg"><span class="num">${s.n}</span><div class="src" data-label="English">${s.label ? `<span class="pill">${esc(s.label)}</span><br>` : ''}${esc(s.body)}</div><div data-label="${esc(langName(lang))}">
      ${changed ? `<div class="old"><b>English before:</b> ${esc(x.source_body)}</div>` : ''}
      ${editing ? `<textarea class="${rtl}" dir="auto" data-seg="${s.id}" aria-label="Section ${s.n} in ${esc(langName(lang))}">${esc(x?.body || '')}</textarea><button class="btn" data-act="suggest" data-v="${s.id}" data-l="${lang}" style="margin-top:6px">Similar translations</button><div id="sg-${s.id}"></div>`
        : `<div class="src ${rtl}" dir="auto">${x ? esc(x.body) : '<span class="mute">Not translated yet</span>'}</div>`}</div></div>`; }).join('') || '<p class="mute">This text has no English source text yet.</p>'}
    ${editing && segs.length ? `<div class="row" style="margin-top:14px"><button class="btn" data-act="saveTr" data-v="${t.id}" data-l="${lang}">Save draft</button><button class="btn p" data-act="submitTr" data-v="${t.id}" data-l="${lang}">Send to proofreading</button></div>` : ''}
    ${j.translated_by ? `<p class="mute">Translated by ${esc(pname(j.translated_by))}${['p1', 'p2', 'w1', 'w2'].filter(k => j[k]).map(k => ` · ${{ p1: 'proofread 1', p2: 'proofread 2', w1: 'website check 1', w2: 'website check 2' }[k]} by ${esc(pname(j[k]))}`).join('')}</p>` : ''}</div>
    <div class="card"><h2>Comments</h2>${comments.map(c => `<div class="comment"><b>${esc(pname(c.author))}</b> <span class="mute">${new Date(c.created_at).toLocaleString()}</span><br>${esc(c.body)}</div>`).join('') || '<p class="mute">No comments yet.</p>'}
    <label class="field">Add a comment<input type="text" id="cm"></label>
    <div class="row"><button class="btn" data-act="comment" data-v="${t.id}" data-l="${lang}">Post comment</button>
    ${checking && !block ? `<button class="btn d" data-act="changes" data-v="${j.id}">Ask for changes</button><button class="btn p" data-act="approve" data-v="${j.id}">Approve ${STATUS[j.status].toLowerCase()}</button>` : ''}
    ${can('publish') && j.status === 'approved' ? `<button class="btn p" data-act="publish" data-v="${j.id}">Publish to website</button>` : ''}
    ${can('assign') && (mine || can('overview')) ? `<button class="btn" data-act="assign" data-v="${t.id}" data-l="${lang}">Assign${j.assignee ? 'ed to ' + esc(pname(j.assignee)) : ''}</button>` : ''}
    ${can('assign') ? `<button class="btn" data-act="toSet" data-v="${t.id}">Add to a set</button>` : ''}
    ${can('tickets') ? `<button class="btn" data-act="newTicket" data-v="${j.id || ''}" data-t="${esc(t.title + ' (' + langName(lang) + ')')}">Open a ticket</button>` : ''}</div></div>
    ${site ? '' : `<div class="card"><div class="row between"><h2>Used in</h2>${can('english') ? `<button class="btn" data-act="linkFp" data-v="${t.id}">Link to another focus point</button>` : ''}</div>
    ${uses.map(u => `<div class="row between comment used"><span><b>${esc(topicName(D.topic[u.fp.topic_id]))}</b> · ${esc(u.fp.code)}: ${esc(u.fp.title)}</span><span class="row">${u.seg_from ? `sections ${u.seg_from}–${u.seg_to}` : 'whole text'}${can('english') && uses.length > 1 ? `<button class="x" data-act="unlink" data-v="${t.id}" data-l="${u.focus_point_id}">Remove</button>` : ''}</span></div>`).join('')}</div>
    <details class="card"><summary>Source details</summary><table>${Object.entries(f).map(([k, v]) => `<tr><th style="width:30%">${esc(k)}</th><td class="src">${esc(v)}</td></tr>`).join('')}</table></details>`}`;
};

V.tickets = async () => {
  const [tickets] = await Promise.all([all('tickets')]);
  D.tickets = tickets;
  const list = tickets.filter(k => ui.tf === 'all' || (ui.tf === 'mine' ? k.assignee === D.uid : k.type === ui.tf));
  return head('Tickets', can('ticketsAll') ? 'Bugs, requests and questions in one place, each with an owner and a status.' : 'Tickets you opened or that are assigned to you.') +
    `<div class="row between" style="margin-bottom:14px"><label>Show <select id="tf">${[['all', 'All tickets'], ['mine', 'Assigned to me'], ...TYPES.map(x => [x, x])].map(([k, v]) => `<option value="${k}" ${k === ui.tf ? 'selected' : ''}>${v}</option>`).join('')}</select></label><button class="btn p" data-act="newTicket">New ticket</button></div>
    <div class="board">${Object.entries(TSTAT).map(([st, n]) => { const c = list.filter(k => k.status === st); return `<section><h2>${n} <span class="mute">${c.length}</span></h2>${c.map(k => `<a class="tk" href="#ticket/${k.id}"><b>${esc(k.title)}</b><span class="mute">#${k.id} · ${esc(k.type)}</span><span class="row between"><span>${k.assignee ? esc(pname(k.assignee)) : 'Unassigned'}</span>${k.priority === 'High' ? '<span class="pill s-outdated">High</span>' : ''}</span></a>`).join('') || '<p class="mute">None</p>'}</section>`; }).join('')}</div>`;
};
V.ticket = async id => {
  const [k, comments] = await Promise.all([q(sb.from('tickets').select('*').eq('id', id).maybeSingle()), q(sb.from('ticket_comments').select('*').eq('ticket_id', id).order('id'))]);
  if (!k) return '<p>That ticket does not exist or you cannot see it.</p>';
  const M = can('ticketsAll'), sel = (n, o, v, on) => `<select data-tk="${n}" data-v="${k.id}" ${on ? '' : 'disabled'}>${o.map(([a, b]) => `<option value="${a}" ${a === v ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>`;
  const job = k.job_id && D.jobs.find(j => j.id === k.job_id), fp = k.focus_point_id && D.fps.find(f => f.id === k.focus_point_id);
  return `<a class="btn" href="#tickets" style="margin-bottom:16px">Back</a>${head(esc(k.title), `Ticket #${k.id} · ${esc(k.type)} · opened by ${esc(pname(k.author))}`)}
    <div class="card row" style="gap:24px"><label>Status ${sel('status', Object.entries(TSTAT), k.status, M || k.assignee === D.uid)}</label><label>Assigned to ${sel('assignee', [['', 'Unassigned'], ...D.profiles.map(u => [u.id, u.name])], k.assignee || '', M)}</label><label>Priority ${sel('priority', ['Low', 'Normal', 'High'].map(x => [x, x]), k.priority, M)}</label>${job ? `<a class="btn" href="#text/${job.text_id}/${job.lang}">Open the text</a>` : ''}${fp ? `<a class="btn" href="../final/#m/${esc(fp.slug)}" target="_blank" rel="noopener">See the page: ${esc(fp.code + ' ' + fp.title)}</a>` : ''}</div>
    <div class="card"><h2>Details</h2><div class="src">${esc(k.body) || '<span class="mute">No details added.</span>'}</div></div>
    <div class="card"><h2>Replies</h2>${comments.map(c => `<div class="comment"><b>${esc(pname(c.author))}</b> <span class="mute">${new Date(c.created_at).toLocaleString()}</span><br>${esc(c.body)}</div>`).join('') || '<p class="mute">No replies yet.</p>'}
    <label class="field">Reply<input type="text" id="tm"></label><button class="btn p" data-act="reply" data-v="${k.id}">Send reply</button></div>`;
};

V.sheets = async () => {
  D.sheets = (await all('sheets')).sort((a, b) => a.position - b.position || a.id - b.id);
  const E = can('sheetsEdit');
  if (!D.sheets.length) return head('Spreadsheets', 'For everything else the team keeps in Excel.') + (E ? '<button class="btn p" data-act="newSheet">New sheet</button>' : '<p>No sheets yet.</p>');
  const s = D.sheets[Math.min(ui.sheet, D.sheets.length - 1)];
  return head('Spreadsheets', 'For everything else the team keeps in Excel. Everyone works on the same copy, and changes save as you type.') +
    `<div class="row">${D.sheets.map((x, i) => `<button class="btn ${x === s ? 'p' : ''}" data-act="sheet" data-v="${i}">${esc(x.name)}</button>`).join('')}${E ? '<button class="btn" data-act="newSheet">New sheet</button>' : ''}</div>
    <div class="row" style="margin:14px 0">${E ? `<button class="btn" data-act="addRow" data-v="${s.id}">Add row</button><button class="btn" data-act="addCol" data-v="${s.id}">Add column</button>` : ''}<input type="text" id="q" placeholder="Search" aria-label="Search this sheet"><button class="btn" data-act="csvSheet" data-v="${s.id}">Export to Excel</button></div>
    <div class="grid sheet"><table><thead><tr><th class="n"></th>${s.cols.map((c, i) => `<th><button data-act="sort" data-v="${s.id}" data-l="${i}" title="Sort by ${esc(c)}">${esc(c)}</button></th>`).join('')}${E ? '<th></th>' : ''}</tr></thead><tbody>
    ${s.rows.map((row, i) => `<tr data-s="${esc(row.join(' ').toLowerCase())}"><th class="n">${i + 1}</th>${s.cols.map((c, j) => `<td><input dir="auto" value="${esc(row[j] ?? '')}" data-cell="${s.id},${i},${j}" aria-label="${esc(c)}, row ${i + 1}" ${E ? '' : 'readonly'}></td>`).join('')}${E ? `<td><button class="x" data-act="delRow" data-v="${s.id}" data-l="${i}" aria-label="Delete row ${i + 1}">Delete</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;
};

// Motifs and alternative traditions, marked against the database's own texts. Columns run in order of
// each text's presumed composition date, and the timeline and the website export come from the same data.
async function motifData() {
  const [motifs, cols, marks] = await Promise.all([all('motifs'), all('motif_texts'), all('motif_marks')]);
  motifs.sort((a, b) => a.position - b.position || a.id - b.id);
  const ts = cols.map(c => D.text[c.text_id]).filter(Boolean).sort((a, b) => (a.composed_year ?? 1e9) - (b.composed_year ?? 1e9) || a.title.localeCompare(b.title));
  return { motifs, ts, marks, mk: Object.fromEntries(marks.map(m => [m.motif_id + '|' + m.text_id, m.present])) };
}
V.motifs = async () => {
  const { motifs, ts, mk } = await motifData(), E = can('motifEdit');
  const lab = v => v === true ? 'Present' : v === false ? 'Absent' : 'Not checked', cls = v => v === true ? 'yes' : v === false ? 'no' : '';
  const dated = ts.filter(t => t.composed_year != null), undated = ts.filter(t => t.composed_year == null);
  const ys = dated.map(t => t.composed_year), lo = Math.min(...ys), hi = Math.max(...ys), W = 900, L = 260, x = y => L + 30 + (hi === lo ? 0 : (y - lo) / (hi - lo)) * (W - L - 70), H = motifs.length * 44 + 50;
  const kind = m => m.kind === 'tradition' ? ' <span class="pill">Alternative tradition</span>' : '';
  return head('Motif tracker', 'Add a motif or tradition when you come across one, link it to the texts it is in, and mark it absent where you would expect it but it is missing. Texts run in order of their presumed composition date.') +
    `<div class="row" style="margin-bottom:14px">${E ? '<button class="btn p" data-act="addMotif">Add motif or tradition</button><button class="btn" data-act="addMotifText">Add a text</button>' : ''}<button class="btn" data-act="exportMotifs">Export for the website</button></div>` +
    (!motifs.length || !ts.length ? '<div class="card">Add a motif and a text to start.</div>' :
      `<div class="card scroll"><h2>Motifs by text</h2><table><tr><th>Motif</th>${ts.map(t => `<th class="center">${esc(t.title)}<br><span class="mute">${esc(t.composed_label || 'no date yet')}</span>${E ? `<br><button class="x" data-act="dropMotifText" data-v="${t.id}" aria-label="Remove ${esc(t.title)} from the tracker">Remove</button>` : ''}</th>`).join('')}</tr>
      ${motifs.map(m => `<tr><td><b>${esc(m.name)}</b>${kind(m)}${m.notes ? `<br><span class="mute">${esc(m.notes)}</span>` : ''}</td>${ts.map(t => { const v = mk[m.id + '|' + t.id]; return `<td class="center"><button class="mk ${cls(v)}" ${E ? '' : 'disabled'} data-act="mark" data-v="${m.id}" data-l="${t.id}" data-m="${v}" aria-label="${esc(m.name)} in ${esc(t.title)}: ${lab(v)}">${lab(v)}</button></td>`; }).join('')}</tr>`).join('')}</table>
      <p class="mute">Click a cell to go from not checked, to present, to absent, and back.</p></div>
      <div class="card scroll"><h2>Timeline</h2>${undated.length ? `<div class="note">Not on the timeline until they have a composition date: ${undated.map(t => `<a href="#text/${t.id}/${D.myLangs[0] || 'ar'}">${esc(t.title)}</a>`).join(', ')}</div>` : ''}
      ${dated.length ? `<svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:700px" role="img" aria-label="Motifs over time">${motifs.map((m, i) => { const y = 24 + i * 44; return `<text x="0" y="${y + 5}" font-size="14" fill="#1a1f2b">${esc(m.name.length > 36 ? m.name.slice(0, 35) + '…' : m.name)}</text><line x1="${L}" x2="${W - 10}" y1="${y}" y2="${y}" stroke="#e3ded2"/>${dated.filter(t => mk[m.id + '|' + t.id] !== undefined).map(t => { const v = mk[m.id + '|' + t.id]; return `<circle cx="${x(t.composed_year)}" cy="${y}" r="8" fill="${v ? '#3a5a40' : '#fff'}" stroke="${v ? '#3a5a40' : '#9b2c2c'}" stroke-width="2"><title>${esc(t.title)} (${esc(t.composed_label)}): ${lab(v)}</title></circle>`; }).join('')}`; }).join('')}<text x="${x(lo)}" y="${H - 8}" font-size="13" fill="#5d6470" text-anchor="middle">${yearLabel(lo)}</text>${hi > lo ? `<text x="${x(hi)}" y="${H - 8}" font-size="13" fill="#5d6470" text-anchor="middle">${yearLabel(hi)}</text>` : ''}</svg><p class="mute">Filled: present. Outlined in red: absent.</p>` : ''}</div>`);
};

V.team = async () => {
  const [ann, meet, avail, replies] = await Promise.all([q(sb.from('announcements').select('*').order('id', { ascending: false }).limit(50)), q(sb.from('meetings').select('*').gte('starts_at', new Date(Date.now() - 864e5).toISOString()).order('starts_at')), all('availability'), all('meeting_replies')]);
  D.avail = avail;
  // Each meeting in your own time and in Singapore time (Mary's), with who said they can come.
  const sgt = d => new Date(d).toLocaleString([], { timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const rsvp = m => { const r = replies.filter(x => x.meeting_id === m.id), mine = r.find(x => x.user_id === D.uid), yes = r.filter(x => x.coming), no = r.filter(x => !x.coming);
    return `<div class="row" style="margin-top:8px"><span class="mute">Can you make it?</span><button class="btn ${mine?.coming === true ? 'p' : ''}" data-act="rsvp" data-v="${m.id}" data-l="1" aria-pressed="${mine?.coming === true}">Available</button><button class="btn ${mine?.coming === false ? 'p' : ''}" data-act="rsvp" data-v="${m.id}" data-l="0" aria-pressed="${mine?.coming === false}">Unavailable</button></div>
      <p class="mute" style="margin:6px 0 0">${yes.length} available${yes.length ? ': ' + esc(yes.map(x => pname(x.user_id)).join(', ')) : ''} · ${no.length} unavailable${no.length ? ': ' + esc(no.map(x => pname(x.user_id)).join(', ')) : ''} · ${Math.max(0, D.profiles.length - r.length)} not answered</p>`; };
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], who = x => avail.filter(a => a.slot === x).map(a => a.user_id), slot = (d, h) => (d * 24 + h - ui.tz + 168) % 168, hl = h => (h % 12 || 12) + (h < 12 ? 'am' : 'pm');
  const best = []; for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) { const n = who(slot(d, h)).length; if (n > 1) best.push({ n, s: days[d] + ' ' + hl(h) }); } best.sort((a, b) => b.n - a.n);
  return head('Team and meetings', 'Announcements, meetings and availability in one place, shown in your chosen time zone.') +
    `<div class="two"><div class="card"><div class="row between"><h2>Announcements</h2>${can('announce') ? '<button class="btn" data-act="announce">Post</button>' : ''}</div>${ann.map(a => `<div class="comment"><b>${esc(pname(a.author))}</b> <span class="mute">${new Date(a.created_at).toLocaleDateString()}</span><br>${esc(a.body)}</div>`).join('') || '<p class="mute">Nothing yet.</p>'}</div>
    <div class="card"><div class="row between"><h2>Meetings</h2>${can('announce') ? '<button class="btn" data-act="meeting">Schedule</button>' : ''}</div>${meet.map(m => `<div class="comment"><b>${esc(m.title)}</b><br>${esc(new Date(m.starts_at).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }))} <span class="mute">your time · ${esc(sgt(m.starts_at))} Singapore</span>${m.agenda ? '<br><span class="mute">' + esc(m.agenda) + '</span>' : ''}${rsvp(m)}</div>`).join('') || '<p class="mute">No meetings scheduled.</p>'}</div></div>
    <div class="card scroll"><div class="row between"><h2>When can everyone meet?</h2><label>Time zone <select id="tz">${[[8, 'Singapore'], [3, 'UTC+3'], [0, 'UTC'], [2, 'Greece, winter'], [5, 'Pakistan'], [-3, 'Brazil, São Paulo'], [-5, 'New York, winter']].map(([v, n]) => `<option value="${v}" ${v === ui.tz ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
    <p>${best.length ? 'Best times: <b>' + best.slice(0, 3).map(b => b.s + ' (' + b.n + ' people)').join(', ') + '</b>' : 'No overlap yet.'}</p><p class="mute">Click a slot to add or remove your own availability. A thick border marks yours.</p>
    <table class="av"><tr><th></th>${days.map(d => `<th>${d}</th>`).join('')}</tr>${Array.from({ length: 18 }, (_, i) => i + 6).map(h => `<tr><th>${hl(h)}</th>${days.map((d, i) => { const x = slot(i, h), w = who(x); return `<td><button class="a${Math.min(3, w.length)} ${w.includes(D.uid) ? 'me' : ''}" data-act="avail" data-v="${x}" title="${esc(w.map(pname).join(', '))}" aria-label="${d} ${hl(h)}: ${w.length} available">${w.length || ''}</button></td>`; }).join('')}</tr>`).join('')}</table></div>`;
};

V.reports = () => {
  const js = D.jobs, n = (k, u) => js.filter(j => j[k] === u && (k !== 'translated_by' || rank(j.status) >= rank('pr1'))).length;
  const ppl = D.profiles.map(u => ({ u, a: n('translated_by', u.id), b: n('p1', u.id) + n('p2', u.id), c: n('w1', u.id) + n('w2', u.id) })).filter(x => x.a + x.b + x.c).sort((x, y) => y.a + y.b + y.c - x.a - x.b - x.c);
  const ls = visibleLangs();
  const tops = D.topics.slice().sort((a, b) => a.position - b.position).map(tp => {
    const ts = [...new Set(D.fps.filter(f => f.topic_id === tp.id).flatMap(f => fpTexts(f.id).map(x => x.text_id)))].filter(id => D.segCount[id]);
    const done = ts.length * ls.length ? ts.reduce((a, id) => a + ls.filter(l => rank(jobOf(id, l).status) >= rank('pr1')).length, 0) / (ts.length * ls.length) : 0;
    return { tp, ts: ts.length, done, full: ls.filter(l => ts.length && ts.every(id => rank(jobOf(id, l).status) >= rank('pr1'))).length };
  });
  const idle = ls.filter(l => !D.jobs.some(j => j.lang === l) && !D.fps.some(f => (f.legacy || {})[l]));
  const overdue = D.jobs.filter(j => j.due && j.due < new Date().toISOString().slice(0, 10) && rank(j.status) < rank('approved'));
  return head('Reports', 'Who did what, how far each topic is, and where help is needed.') +
    `<div class="two"><div class="card"><h2>Languages with nothing started</h2><p>${idle.map(l => `<span class="pill">${esc(langName(l))}</span>`).join(' ') || 'None. Every language has started.'}</p></div>
    <div class="card"><h2>Overdue</h2>${overdue.map(j => `<div class="comment"><a href="#text/${j.text_id}/${j.lang}">${esc(D.text[j.text_id]?.title)}</a> · ${esc(langName(j.lang))} · due ${esc(j.due)} · ${j.assignee ? esc(pname(j.assignee)) : 'unassigned'}</div>`).join('') || '<p class="mute">Nothing overdue.</p>'}</div></div>
    <div class="card scroll"><h2>By topic</h2><table><tr><th>Topic</th><th>Texts to translate</th><th>Translated</th><th></th><th>Fully translated in</th></tr>${tops.map(x => `<tr><td><b>${esc(topicName(x.tp))}</b></td><td>${x.ts}</td><td><div class="bar"><i style="width:${x.done * 100}%;background:var(--brand)"></i></div></td><td>${Math.round(x.done * 100)}%</td><td>${x.full} of ${ls.length} languages</td></tr>`).join('')}</table></div>
    <div class="card scroll"><h2>By person</h2><table><tr><th>Name</th><th>Translated</th><th>Proofread</th><th>Website checks</th></tr>${ppl.map(x => `<tr><td><b>${esc(x.u.name)}</b></td><td>${x.a}</td><td>${x.b}</td><td>${x.c}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">Nothing done in the dashboard yet.</td></tr>'}</table></div>`;
};

V.log = async () => {
  const rows = await q(sb.from('activity').select('*').order('id', { ascending: false }).limit(300));
  return head('Activity log', 'Every step in the workflow, with who did it and when.') + `<div class="card">${rows.map(x => `<div class="comment row between"><span><b>${esc(pname(x.actor))}</b> ${esc(x.body)}</span><span class="mute">${new Date(x.created_at).toLocaleString()}</span></div>`).join('') || 'Nothing yet.'}</div>`;
};

V.people = async () => {
  const R = can('roles'), A = can('accounts');
  const rolesOf = id => D.userRoles.filter(r => r.user_id === id).map(r => D.roles.find(x => x.key === r.role)?.name || r.role);
  const langsOf = id => {
    const mine = D.userLangs.filter(r => r.user_id === id), main = mine.filter(r => r.level === 'main').map(r => r.lang), maybe = mine.filter(r => r.level === 'possible').map(r => langName(r.lang) + ' (possibly)');
    return [main.length === D.langs.length ? 'All' : main.map(langName).join(', '), ...maybe].filter(Boolean).join(', ') || 'None';
  };
  const permOn = (r, p) => D.rolePerms.some(x => x.role === r && x.perm === p);
  return head('People and roles', 'Each person sees only what their roles and languages allow.') +
    `<div class="card scroll"><div class="row between"><h2>People</h2><div class="row">${can('languages') ? '<button class="btn" data-act="addLang">Add language</button>' : ''}${A ? '<button class="btn p" data-act="addPerson">Create account</button>' : ''}</div></div>
    <table><tr><th>Name</th><th>Roles</th><th>Languages</th><th></th></tr>${D.profiles.map(u => `<tr><td><b>${esc(u.name)}</b> <span class="mute">${esc(u.initials)}</span></td><td>${esc(rolesOf(u.id).join(', ') || 'None')}</td><td>${esc(langsOf(u.id))}</td><td><div class="row">${can('people') && u.id !== D.uid ? `<button class="btn" data-act="person" data-v="${u.id}">Edit</button>` : ''}${A ? `<button class="btn" data-act="setPassword" data-v="${u.id}">Set password</button>` : ''}</div></td></tr>`).join('')}</table>
    <p class="mute">${A ? 'Only admins can create accounts and set passwords. Project addresses only (@intertextualquran.com).' : 'New accounts and passwords: ask Mary or Abd.'}</p></div>
    <div class="card scroll"><div class="row between"><h2>What each role can do</h2>${R ? '<button class="btn" data-act="addRole">Create role</button>' : ''}</div>
    <table><tr><th>Permission</th>${D.roles.map(r => `<th class="center">${esc(r.name)}</th>`).join('')}</tr>${Object.entries(PERMS).map(([p, n]) => `<tr><td>${n}</td>${D.roles.map(r => `<td class="center"><input type="checkbox" data-perm="${p}" data-r="${esc(r.key)}" ${permOn(r.key, p) ? 'checked' : ''} ${R && r.key !== 'admin' ? '' : 'disabled'} aria-label="${esc(r.name)}: ${n}"></td>`).join('')}</tr>`).join('')}</table>
    <p class="mute">${R ? 'Tick or untick a box and that role changes straight away. The Admin role always has everything.' : 'Only an admin can change these.'}</p></div>`;
};

V.notes = () => (D.myRoles.length ? '' : '<div class="note"><b>You don\'t have access yet.</b> Ask Mary or Abd to give you a role.</div>') +
  head('Notifications', 'Only what concerns your roles and languages.') +
  `<div class="row" style="margin-bottom:14px"><button class="btn" data-act="readAll">Mark all as read</button></div><div class="card">${D.notes.map(n => `<div class="row between comment"><span>${n.read ? '' : '<span class="pill s-outdated">New</span> '}${esc(n.body)} <span class="mute">${new Date(n.created_at).toLocaleString()}</span></span>${n.link ? `<button class="btn" data-act="note" data-v="${n.id}">Open</button>` : ''}</div>`).join('') || 'No notifications yet.'}</div>`;

// ---------- sign in ----------
function login(msg, email = '') {
  $('#root').innerHTML = `<div class="auth"><section class="auth-art" aria-hidden="true"><img src="../final/iqp-logo.png" alt="">
      <p class="auth-quote">The Intertextual Qur'an Project</p><p class="auth-tag">Team dashboard for translation, proofreading and publishing.</p></section>
    <section class="auth-form"><form id="loginForm" novalidate><h1>Sign in</h1><p class="sub">Use your project address, like <b>name@intertextualquran.com</b>.</p>
    <label class="field">Email<input type="email" name="email" required autocomplete="username" value="${esc(email)}" placeholder="name@intertextualquran.com" ${email ? '' : 'autofocus'}></label>
    <label class="field">Password<span class="pw"><input type="password" name="password" required autocomplete="current-password" ${email ? 'autofocus' : ''}><button type="button" class="eye" data-act="peek" aria-label="Show password" aria-pressed="false">${icon('eye')}</button></span></label>
    <p class="err" role="alert">${msg ? esc(msg) : ''}</p>
    <button class="btn p wide">Sign in</button>
    <p class="mute help">Accounts are made by Mary or Abd. Forgot your password? Ask one of them to set a new one.</p></form></section></div>`;
  $('#loginForm').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target)), b = e.target.querySelector('.wide');
    if (!f.email || !f.password) return login('Enter your email and password.', f.email);
    b.disabled = true; b.textContent = 'Signing in…';
    const { error } = await sb.auth.signInWithPassword({ email: f.email.trim(), password: f.password });
    if (error) login(error.message === 'Invalid login credentials' ? 'That email and password don\'t match.' : error.message, f.email); else go();
  };
}

// ---------- router ----------
async function go() {
  try {
    D = await load();
    if (!D) return login();
    let [page, a, b] = location.hash.slice(1).split('/');
    if (page === 'text') return shell(await V.text(+a, b));
    if (page === 'ticket') return shell(await V.ticket(+a));
    if (!PAGES[page] || !PAGES[page][1]()) page = Object.keys(PAGES).find(k => PAGES[k][1]());
    shell('<p class="loading">Loading…</p>');
    shell(await V[page]());
  } catch (e) {
    console.error(e);
    $('#root').innerHTML = `<div class="login card"><h1>Something went wrong</h1><p class="err">${esc(e.message)}</p><button class="btn" onclick="location.reload()">Try again</button></div>`;
  }
}
window.addEventListener('hashchange', go);
sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_IN' && !D) go(); if (ev === 'SIGNED_OUT') login(); });

// ---------- dialogs ----------
const F = (n, l, v = '', ph = '', type = 'text') => `<label class="field">${l}<input type="${type}" name="${n}" value="${esc(v)}" placeholder="${esc(ph)}" required></label>`;
// A readable random password for the admin to pass on, e.g. "tamo-kesi-ruva-84"
const newPassword = () => { const r = n => crypto.getRandomValues(new Uint32Array(1))[0] % n, s = () => 'bdfgklmnprstvz'[r(14)] + 'aeiou'[r(5)];
  return [0, 0, 0].map(() => s() + s()).join('-') + '-' + (10 + r(90)); };
const checks = (name, opts, on) => `<div class="cks">${opts.map(([k, v]) => `<label class="ck"><input type="checkbox" name="${name}" value="${esc(k)}" ${on.includes(k) ? 'checked' : ''}> ${esc(v)}</label>`).join('')}</div>`;
// Languages someone works in, and ones they might take on later (no translating or checking in those yet).
const langChecks = (main, maybe) => `<p><b>Languages</b></p>${checks('langs', D.langs.map(l => [l.code, l.name]), main)}
  <details${maybe.length ? ' open' : ''}><summary>Possibly also</summary><p class="mute">Noted for planning. They can't translate or check in these until it is ticked above.</p>${checks('maybe', D.langs.map(l => [l.code, l.name]), maybe)}</details>`;
function form(title, fields, btn, fn) {
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog"><h2>${title}</h2>${fields}<p class="err" id="ferr"></p><div class="row"><button class="btn p" value="ok">${btn}</button><button class="btn" value="no" formnovalidate>Cancel</button></div></form>`;
  const f = d.querySelector('form');
  f.onsubmit = async e => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    const fd = new FormData(f);
    try { await fn(Object.fromEntries(fd), fd); d.close(); go(); } catch (err) { $('#ferr').textContent = err.message; }
  };
  d.showModal();
}

// ---------- actions ----------
const segBodies = () => [...document.querySelectorAll('textarea[data-seg]')].map(t => ({ segment_id: +t.dataset.seg, body: t.value }));
const fpOptions = sel => D.fps.map(f => `<option value="${f.id}" ${f.id === sel ? 'selected' : ''}>${esc(topicName(D.topic[f.topic_id]) + ' · ' + f.code + ': ' + f.title)}</option>`).join('');
const sheetById = id => D.sheets.find(s => s.id === +id);
const saveSheet = s => q(sb.from('sheets').update({ cols: s.cols, rows: s.rows, updated_at: new Date().toISOString() }).eq('id', s.id));

const ACT = {
  async signout() { await sb.auth.signOut(); D = null; login(); return false; },
  openFp(d) {
    const xs = fpTexts(+d.v).filter(x => D.segCount[x.text_id]);
    if (xs.length === 1) location.hash = `text/${xs[0].text_id}/${d.l}`;
    else { ui.topic = String(D.fps.find(f => f.id === +d.v).topic_id); ui.lang = d.l; saveUi(); location.hash = 'texts'; }
    return false;
  },
  async saveTr(d) { await q(sb.rpc('save_translation', { t: +d.v, l: d.l, parts: segBodies() })); toast('Draft saved'); },
  async submitTr(d) { await q(sb.rpc('save_translation', { t: +d.v, l: d.l, parts: segBodies() })); await q(sb.rpc('submit_job', { t: +d.v, l: d.l })); toast('Sent to the proofreaders'); },
  async suggest(d) {
    const rows = await q(sb.rpc('suggestions', { seg: +d.v, l: d.l }));
    const box = $('#sg-' + d.v), rtl = D.lang[d.l].rtl ? 'rtl' : '';
    box.innerHTML = rows.length ? rows.map((r, i) => `<div class="sugg"><span class="mute">${Math.round(r.similarity * 100)}% the same English: ${esc(r.english)}</span><div class="${rtl}" dir="auto">${esc(r.translation)}</div><button class="btn" data-act="useSugg" data-v="${d.v}" data-i="${i}">Copy into this section</button></div>`).join('') : '<div class="sugg">No similar translated sections yet.</div>';
    box._rows = rows; return false;
  },
  useSugg(d) { const r = $('#sg-' + d.v)._rows[+d.i]; document.querySelector(`textarea[data-seg="${d.v}"]`).value = r.translation; toast('Copied. Adjust what is different.'); return false; },
  async comment(d) {
    const v = $('#cm').value.trim(); if (!v) return toast('Write a comment first', true), false;
    let j = jobOf(+d.v, d.l);
    if (!j.id) j = (await q(sb.from('jobs').select('*').eq('text_id', +d.v).eq('lang', d.l).maybeSingle())) || j;
    if (!j.id) return toast('Comments open once translation has started', true), false;
    await q(sb.from('job_comments').insert({ job_id: j.id, body: v })); toast('Comment posted');
  },
  async approve(d) { await q(sb.rpc('approve_job', { job: +d.v })); toast('Approved'); },
  async changes(d) { await q(sb.rpc('request_changes', { job: +d.v, note: $('#cm').value })); toast('Sent back to the translator'); },
  async publish(d) { await q(sb.rpc('publish_job', { job: +d.v })); toast('Published'); },
  assign(d) {
    const j = jobOf(+d.v, d.l), people = D.profiles.filter(p => D.userLangs.some(x => x.user_id === p.id && x.lang === d.l && x.level === 'main'));
    form('Assign', `<label class="field">Person<select name="who"><option value="">Nobody</option>${people.map(p => `<option value="${p.id}" ${p.id === j.assignee ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label><label class="field">Due<input type="date" name="due" value="${esc(j.due || '')}"></label>`, 'Save', async f => {
      let id = j.id;
      if (!id) id = (await q(sb.from('jobs').insert({ text_id: +d.v, lang: d.l }).select('id').single())).id;
      await q(sb.rpc('assign_job', { job: id, who: f.who || null, due_on: f.due || null }));
    }); return false;
  },
  editEnglish(d) {
    q(sb.from('segments').select('id,n,body').eq('text_id', +d.v).order('n')).then(segs => {
      form('Edit English', `<p class="mute">Translations of sections you change are marked as needing an update. Empty a section to delete it.</p>${segs.map(s => `<label class="field">Section ${s.n}<textarea name="s${s.id}" style="min-height:80px">${esc(s.body)}</textarea></label>`).join('')}<label class="field">Add text at the end<textarea name="add" style="min-height:80px"></textarea></label>`, 'Save', async f => {
        for (const s of segs) {
          const v = (f['s' + s.id] || '').trim();
          if (!v) await q(sb.from('segments').delete().eq('id', s.id));
          else if (v !== s.body) await q(sb.from('segments').update({ body: v }).eq('id', s.id));
        }
        const add = segment(f.add);
        let n = Math.max(0, ...segs.map(s => s.n));
        if (add.length) await q(sb.from('segments').insert(add.map(body => ({ text_id: +d.v, n: ++n, body }))));
        toast('English saved');
      });
    }).catch(e => toast(e.message, true));
    return false;
  },
  addText() {
    const trads = [...new Set(D.texts.map(t => t.tradition))];
    form('Add text', `<label class="field">Focus point<select name="fp">${fpOptions()}</select></label><label class="field">Tradition<select name="tradition">${trads.map(t => `<option>${esc(t)}</option>`).join('')}</select></label>${F('title', 'Title', '', 'e.g. Targum Sheni to Esther 1:2')}<label class="field">English source text<textarea name="body" required></textarea></label>`, 'Add text', async f => {
      const t = await q(sb.from('texts').insert({ tradition: f.tradition, title: f.title }).select('id').single());
      await q(sb.from('segments').insert(segment(f.body).map((body, i) => ({ text_id: t.id, n: i + 1, body }))));
      await q(sb.from('focus_point_texts').insert({ focus_point_id: +f.fp, text_id: t.id, position: 9999 }));
      toast('Text added');
    }); return false;
  },
  linkFp(d) {
    form('Link to a focus point', `<label class="field">Focus point<select name="fp">${fpOptions()}</select></label><p class="mute">Leave the sections empty to use the whole text.</p><div class="row"><label class="field">From section<input type="number" name="from" min="1"></label><label class="field">To section<input type="number" name="to" min="1"></label></div>`, 'Link', async f => {
      if (!!f.from !== !!f.to || +f.from > +f.to) throw Error('Give both sections, with "from" not after "to".');
      await q(sb.from('focus_point_texts').insert({ focus_point_id: +f.fp, text_id: +d.v, seg_from: f.from ? +f.from : null, seg_to: f.to ? +f.to : null, position: 9999 }));
      toast('Linked');
    }); return false;
  },
  editRefs(d) {
    q(sb.from('texts').select('refs').eq('id', +d.v).single()).then(({ refs }) => {
      const rows = [...refs, ...[{ system: 'Old' }, { system: 'New' }, { system: 'Third' }].slice(refs.length)], t = D.text[+d.v];
      form('Date and references', `<div class="row"><label class="field">Presumed composition date<input type="text" name="cl" value="${esc(t.composed_label || '')}" placeholder="e.g. ca. 4th to 5th century AD"></label>
        <label class="field">Year for timelines (minus for BC)<input type="number" name="cy" value="${t.composed_year ?? ''}" placeholder="e.g. 400"></label></div>
        <p class="mute">The same passage under each referencing system. Leave a reference empty to remove it.</p>` +
        rows.map((r, i) => `<div class="row"><label class="field">System<input type="text" name="s${i}" value="${esc(r.system)}"></label><label class="field">Reference<input type="text" name="r${i}" value="${esc(r.ref || '')}" placeholder="e.g. 1.155"></label></div>`).join(''), 'Save', async f => {
        const next = rows.map((_, i) => ({ system: f['s' + i].trim(), ref: f['r' + i].trim() })).filter(r => r.ref);
        if (next.some(r => !r.system)) throw Error('Give every reference the name of its system.');
        await q(sb.from('texts').update({ refs: next, composed_label: f.cl.trim(), composed_year: f.cy === '' ? null : Math.round(+f.cy) }).eq('id', +d.v)); toast('Saved');
      });
    }).catch(e => toast(e.message, true));
    return false;
  },
  async unlink(d) { if (!confirm('Remove this text from that focus point?')) return false; await q(sb.from('focus_point_texts').delete().eq('text_id', +d.v).eq('focus_point_id', +d.l)); toast('Removed'); },
  newTicket(d) {
    const opt = a => a.map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
    form('New ticket', F('title', 'Title', d.t ? d.t + ': ' : '') + `<label class="field">Type<select name="type">${opt(TYPES.map(x => [x, x]))}</select></label><label class="field">Priority<select name="priority">${opt(['Normal', 'High', 'Low'].map(x => [x, x]))}</select></label>${can('ticketsAll') ? `<label class="field">Assign to<select name="assignee">${opt([['', 'Unassigned'], ...D.profiles.map(u => [u.id, u.name])])}</select></label>` : ''}<label class="field">About a page of the website (optional)<select name="fp"><option value="">No particular page</option>${fpOptions()}</select></label><label class="field">Details<textarea name="body" style="min-height:100px"></textarea></label>`, 'Open ticket', async f => {
      const k = await q(sb.from('tickets').insert({ title: f.title, type: f.type, priority: f.priority, body: f.body, assignee: f.assignee || null, job_id: d.v ? +d.v : null, focus_point_id: f.fp ? +f.fp : null }).select('id').single());
      toast('Ticket #' + k.id + ' opened');
    }); return false;
  },
  async reply(d) { const v = $('#tm').value.trim(); if (!v) return toast('Write a reply first', true), false; await q(sb.from('ticket_comments').insert({ ticket_id: +d.v, body: v })); toast('Reply sent'); },
  sheet(d) { ui.sheet = +d.v; saveUi(); },
  async addRow(d) { const s = sheetById(d.v); s.rows.push(s.cols.map(() => '')); await saveSheet(s); },
  async delRow(d) { const s = sheetById(d.v); s.rows.splice(+d.l, 1); await saveSheet(s); },
  addCol(d) { form('Add column', F('name', 'Column name'), 'Add column', async f => { const s = sheetById(d.v); s.cols.push(f.name); s.rows.forEach(r => r.push('')); await saveSheet(s); }); return false; },
  newSheet() {
    form('New sheet', F('name', 'Sheet name') + F('cols', 'Columns, separated by commas', 'Name, Status, Notes'), 'Create sheet', async f => {
      const cols = f.cols.split(',').map(x => x.trim()).filter(Boolean);
      await q(sb.from('sheets').insert({ name: f.name, cols, rows: [1, 2, 3].map(() => cols.map(() => '')), position: D.sheets.length }));
      ui.sheet = D.sheets.length; saveUi();
    }); return false;
  },
  async sort(d) { const s = sheetById(d.v), i = +d.l; s.rows.sort((a, b) => String(a[i] ?? '').localeCompare(String(b[i] ?? ''), undefined, { numeric: true })); if (sort.last === s.id + '|' + i) s.rows.reverse(), sort.last = ''; else sort.last = s.id + '|' + i; await saveSheet(s); },
  csvSheet(d) { const s = sheetById(d.v); csv(s.name, [s.cols, ...s.rows]); return false; },
  csvTracker() {
    const ls = visibleLangs();
    csv('IQP translation tracker', [['Topic', 'Focus point', ...ls.flatMap(() => STAGES)], ['', '', ...ls.flatMap(l => STAGES.map(() => langName(l)))],
      ...D.fps.map(fp => [topicName(D.topic[fp.topic_id]), fp.code + ': ' + (fp.long_title || fp.title), ...ls.flatMap(l => trackerSteps(fp, l))])]);
    return false;
  },
  async mark(d) {
    const cur = d.m === 'true' ? true : d.m === 'false' ? false : undefined, next = cur === undefined ? true : cur === true ? false : undefined;
    if (next === undefined) await q(sb.from('motif_marks').delete().eq('motif_id', +d.v).eq('text_id', +d.l));
    else await q(sb.from('motif_marks').upsert({ motif_id: +d.v, text_id: +d.l, present: next }));
  },
  addMotif() {
    form('Add motif or tradition', F('name', 'Name', '', 'e.g. Birds block the sunlight') + `<label class="field">Kind<select name="kind"><option value="motif">Motif</option><option value="tradition">Alternative tradition</option></select></label><label class="field">Notes<input type="text" name="notes"></label>`, 'Add', async f => {
      await q(sb.from('motifs').insert({ name: f.name, kind: f.kind, notes: f.notes }));
    }); return false;
  },
  addMotifText() {
    const opts = [...D.texts].filter(t => t.kind === 'source').sort((a, b) => a.title.localeCompare(b.title)).map(t => `<option value="${t.id}">${esc(t.title)}${t.composed_label ? ' · ' + esc(t.composed_label) : ''}</option>`).join('');
    form('Add a text to the tracker', `<label class="field">Text from the database<select name="t">${opts}</select></label><p class="mute">Its presumed composition date places it on the timeline. Set or correct the date on the text's page${can('english') ? '' : ' (someone who edits texts can do that)'}.</p>`, 'Add text', async f => {
      await q(sb.from('motif_texts').upsert({ text_id: +f.t }));
    }); return false;
  },
  async dropMotifText(d) { if (!confirm('Take this text off the tracker? Its marks are removed too.')) return false; await q(sb.from('motif_marks').delete().eq('text_id', +d.v)); await q(sb.from('motif_texts').delete().eq('text_id', +d.v)); },
  // Everything the website needs for its tables, graphs and timelines, in one file.
  async exportMotifs() {
    const { motifs, ts, marks } = await motifData();
    const data = { exported: new Date().toISOString(), motifs: motifs.map(m => ({ id: m.id, name: m.name, kind: m.kind, notes: m.notes })),
      texts: ts.map(t => ({ id: t.id, title: t.title, tradition: t.tradition, date: t.composed_label, year: t.composed_year })),
      marks: marks.map(m => ({ motif: m.motif_id, text: m.text_id, present: m.present })) };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })); a.download = 'iqp-motifs.json'; a.click();
    return false;
  },
  async rsvp(d) { await q(sb.from('meeting_replies').upsert({ meeting_id: +d.v, user_id: D.uid, coming: d.l === '1' })); toast(d.l === '1' ? 'Marked as available' : 'Marked as unavailable'); },
  editGoal() {
    form('Website goal', `<div class="row"><label class="field">Date<input type="date" name="date" value="${esc(D.goal.date)}" required></label><label class="field">Number of languages<input type="number" name="count" min="1" value="${D.goal.count}" required></label></div>
      <p><b>Website languages</b></p>${checks('site', D.langs.map(l => [l.code, l.name]), D.langs.filter(l => l.on_website).map(l => l.code))}`, 'Save goal', async (f, fd) => {
      const on = fd.getAll('site');
      await q(sb.from('settings').upsert({ key: 'site_goal', value: { date: f.date, count: +f.count } }));
      await q(sb.from('languages').update({ on_website: false }).not('code', 'in', `(${on.join(',') || '""'})`));
      if (on.length) await q(sb.from('languages').update({ on_website: true }).in('code', on));
      toast('Goal saved');
    }); return false;
  },
  editMs(d) {
    const m = D.manuscripts.find(x => x.id === +d.v) || { dating: 'unknown' }, sel = (n, o, v) => `<select name="${n}">${o.map(([a, b]) => `<option value="${esc(a)}" ${String(a) === String(v ?? '') ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>`;
    const texts = [...D.texts].filter(t => t.kind === 'source').sort((a, b) => a.title.localeCompare(b.title));
    form(m.id ? 'Edit manuscript' : 'Add manuscript', F('name', 'Name', m.name, 'e.g. Arabic Alexander romance') +
      `<div class="row"><label class="field">Shelf mark<input type="text" name="shelf_mark" value="${esc(m.shelf_mark || '')}"></label><label class="field">Library<input type="text" name="library" value="${esc(m.library || '')}"></label></div>
      <div class="row"><label class="field">Language<input type="text" name="language" value="${esc(m.language || '')}" placeholder="e.g. Arabic"></label><label class="field">Date as written<input type="text" name="date_label" value="${esc(m.date_label || '')}" placeholder="e.g. 7th century?"></label></div>
      <label class="field">Dating ${sel('dating', Object.entries(DATING), m.dating)}</label>
      <label class="field">Copy of ${sel('copy_of', [['', 'Not a copy'], ...D.manuscripts.filter(x => x.id !== m.id).map(x => [x.id, x.name])], m.copy_of)}</label>
      <label class="field">Text in the database ${sel('text_id', [['', 'None yet'], ...texts.map(t => [t.id, t.title])], m.text_id)}</label>
      <label class="ck"><input type="checkbox" name="translate_this" ${m.translate_this ? 'checked' : ''}> We translate from this one</label>
      <label class="field">Notes<textarea name="notes" style="min-height:80px">${esc(m.notes || '')}</textarea></label>`, 'Save', async f => {
      const row = { name: f.name, shelf_mark: f.shelf_mark, library: f.library, language: f.language, date_label: f.date_label, dating: f.dating, copy_of: f.copy_of ? +f.copy_of : null, text_id: f.text_id ? +f.text_id : null, translate_this: !!f.translate_this, notes: f.notes, updated_at: new Date().toISOString() };
      if (m.id) await q(sb.from('manuscripts').update(row).eq('id', m.id)); else await q(sb.from('manuscripts').insert(row));
      toast('Manuscript saved');
    }); return false;
  },
  editSet(d) {
    const s = D.sets.find(x => x.id === +d.v) || { status: 'preparing' };
    form(s.id ? 'Edit set' : 'New set', F('name', 'Name', s.name, 'e.g. Set 4: Alexander') + `<label class="field">Status<select name="status">${Object.entries(SETSTAT).map(([k, v]) => `<option value="${k}" ${k === s.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="field">Waiting for (if it is waiting)<input type="text" name="waiting_on" value="${esc(s.waiting_on || '')}" placeholder="e.g. finding the Arabic manuscript"></label><label class="field">Due<input type="date" name="due" value="${esc(s.due || '')}"></label>`, 'Save', async f => {
      const row = { name: f.name, status: f.status, waiting_on: f.waiting_on, due: f.due || null };
      if (s.id) await q(sb.from('text_sets').update(row).eq('id', s.id)); else await q(sb.from('text_sets').insert(row));
      if (f.status === 'sent' && s.status !== 'sent') await q(sb.from('announcements').insert({ body: `New set of texts sent out: "${f.name}". Find it under Translate.` }));
      toast('Set saved');
    }); return false;
  },
  setAdd(d) {
    const have = new Set(D.setItems.filter(i => i.set_id === +d.v).map(i => i.text_id));
    const opts = D.texts.filter(t => !have.has(t.id)).sort((a, b) => a.title.localeCompare(b.title)).map(t => `<option value="${t.id}">${esc(t.title)}${t.kind === 'site' ? ' (website wording)' : ''}</option>`).join('');
    form('Add a text to this set', `<label class="field">Text<select name="t">${opts}</select></label>`, 'Add', async f => { await q(sb.from('text_set_items').insert({ set_id: +d.v, text_id: +f.t })); toast('Added'); }); return false;
  },
  async setRemove(d) { await q(sb.from('text_set_items').delete().eq('set_id', +d.v).eq('text_id', +d.l)); },
  async toSet(d) {
    const sets = (await all('text_sets')).filter(s => s.status !== 'done');
    if (!sets.length) return toast('Make a set first, on the Sets of texts page', true), false;
    form('Add to a set', `<label class="field">Set<select name="s">${sets.map(s => `<option value="${s.id}">${esc(s.name)} (${SETSTAT[s.status]})</option>`).join('')}</select></label>`, 'Add', async f => {
      await q(sb.from('text_set_items').upsert({ set_id: +f.s, text_id: +d.v })); toast('Added to the set');
    }); return false;
  },
  editBible(d) {
    const b = D.bibles[d.v] || {}, sel = (n, o, v) => `<select name="${n}">${o.map(([a, c]) => `<option value="${esc(a)}" ${String(a) === String(v ?? '') ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`, L = can('languages');
    form('Bible version: ' + esc(langName(d.v)), F('name', 'Version', b.name || '', 'e.g. Van Dyck').replace(' required', '') + `<label class="field">Year<input type="text" name="year" value="${esc(b.year || '')}"></label>
      <label class="field">Copyright line, exactly as it must appear<textarea name="copyright" style="min-height:90px">${esc(b.copyright || '')}</textarea></label>
      <div class="row"><label class="field">Permission ${sel('permission', Object.entries(PERMIT), b.permission || 'unknown')}</label><label class="field">Online in a usable form ${sel('online', [['unknown', 'Not checked'], ['yes', 'Yes'], ['no', 'No']], b.online || 'unknown')}</label></div>
      <div class="row"><label class="field">Format<input type="text" name="format" value="${esc(b.format || '')}" placeholder="e.g. USFM, API, web pages"></label><label class="field">Link<input type="url" name="link" value="${esc(b.link || '')}"></label></div>
      ${L ? `<label class="field">Who is checking ${sel('checker', [['', 'Nobody'], ...D.profiles.map(p => [p.id, p.name])], b.checker)}</label>` : ''}
      <label class="field">Notes<textarea name="notes" style="min-height:70px">${esc(b.notes || '')}</textarea></label>`, 'Save', async f => {
      const row = { lang: d.v, name: f.name, year: f.year, copyright: f.copyright, permission: f.permission, online: f.online, format: f.format, link: f.link, notes: f.notes, updated_at: new Date().toISOString(), ...(L ? { checker: f.checker || null } : {}) };
      // update when the row exists: an upsert is also checked as an insert, which the checker may not do
      if (D.bibles[d.v]) await q(sb.from('bible_versions').update(row).eq('lang', d.v)); else await q(sb.from('bible_versions').insert(row));
      toast('Saved');
    }); return false;
  },
  async avail(d) {
    const x = +d.v, has = D.avail.some(a => a.user_id === D.uid && a.slot === x);
    if (has) await q(sb.from('availability').delete().eq('user_id', D.uid).eq('slot', x)); else await q(sb.from('availability').insert({ slot: x }));
  },
  announce() { form('Post announcement', '<label class="field">Message<textarea name="body" required style="min-height:110px"></textarea></label>', 'Post to everyone', async f => { await q(sb.from('announcements').insert({ body: f.body })); toast('Posted'); }); return false; },
  meeting() {
    form('Schedule meeting', F('title', 'Title', 'Team meeting') + '<label class="field">Date and time (your time)<input type="datetime-local" name="when" required></label><label class="field">Agenda<textarea name="agenda" style="min-height:90px"></textarea></label>', 'Schedule', async f => {
      await q(sb.from('meetings').insert({ title: f.title, starts_at: new Date(f.when).toISOString(), agenda: f.agenda })); toast('Meeting scheduled');
    }); return false;
  },
  person(d) {
    const u = D.person[d.v], R = can('roles');
    const roles = D.userRoles.filter(r => r.user_id === u.id).map(r => r.role), mine = D.userLangs.filter(r => r.user_id === u.id);
    const langs = mine.filter(r => r.level === 'main').map(r => r.lang), maybe = mine.filter(r => r.level === 'possible').map(r => r.lang);
    form('Edit ' + esc(u.name), F('name', 'Name', u.name) + F('initials', 'Initials (as used in the tracker)', u.initials) +
      (R ? `<p><b>Roles</b></p>${checks('roles', D.roles.map(r => [r.key, r.name]), roles)}` : '') + langChecks(langs, maybe), 'Save', async (f, fd) => {
      await q(sb.from('profiles').update({ name: f.name, initials: f.initials.toUpperCase() }).eq('id', u.id));
      if (R) { await q(sb.from('user_roles').delete().eq('user_id', u.id)); const r = fd.getAll('roles'); if (r.length) await q(sb.from('user_roles').insert(r.map(role => ({ user_id: u.id, role })))); }
      const l = fd.getAll('langs'), m = fd.getAll('maybe').filter(x => !l.includes(x));
      await q(sb.from('user_langs').delete().eq('user_id', u.id));
      if (l.length + m.length) await q(sb.from('user_langs').insert([...l.map(lang => ({ user_id: u.id, lang, level: 'main' })), ...m.map(lang => ({ user_id: u.id, lang, level: 'possible' }))]));
      toast(f.name + ' updated');
    }); return false;
  },
  addPerson() {
    form('Create account', F('name', 'Name') + F('email', 'Project email', '', 'name@intertextualquran.com', 'email') +
      F('password', 'Password (at least 10 characters)', newPassword()) +
      `<p><b>Roles</b></p>${checks('roles', D.roles.map(r => [r.key, r.name]), ['translator'])}${langChecks([], [])}
      <p class="mute">Send them the email and password yourself. They can sign in straight away.</p>`, 'Create account', async (f, fd) => {
      await q(sb.rpc('create_account', { email: f.email, password: f.password, name: f.name, roles: fd.getAll('roles'), langs: fd.getAll('langs'), maybe: fd.getAll('maybe') }));
      toast('Account created for ' + f.email);
    }); return false;
  },
  setPassword(d) {
    form('New password for ' + esc(D.person[d.v].name), F('password', 'Password (at least 10 characters)', newPassword()) + '<p class="mute">Send it to them yourself.</p>', 'Set password', async f => {
      await q(sb.rpc('set_password', { person: d.v, password: f.password })); toast('Password changed');
    }); return false;
  },
  drawer() { const a = $('.app'), open = a.classList.toggle('open'); $('.menu-btn').setAttribute('aria-expanded', open); if (open) $('nav a').focus(); return false; },
  mini() { localStorage.setItem('iqp-mini', localStorage.getItem('iqp-mini') === '1' ? '0' : '1'); go(); return false; },
  peek(d, el) { const i = el.previousElementSibling, show = i.type === 'password'; i.type = show ? 'text' : 'password'; el.setAttribute('aria-pressed', show); el.setAttribute('aria-label', (show ? 'Hide' : 'Show') + ' password'); return false; },
  addLang() { form('Add language', F('name', 'Language', '', 'e.g. Somali') + F('code', 'Short code', '', 'e.g. so') + '<label class="ck"><input type="checkbox" name="rtl"> Written right to left</label>', 'Add language', async f => { await q(sb.from('languages').insert({ code: f.code.trim().toLowerCase(), name: f.name, rtl: !!f.rtl })); toast(f.name + ' added'); }); return false; },
  addRole() { form('Create role', F('name', 'Role name', '', 'e.g. Head of Ancient Languages') + '<p class="mute">It starts with no permissions. Tick what it can do in the table.</p>', 'Create role', async f => { await q(sb.from('roles').insert({ key: f.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name: f.name })); toast(f.name + ' created'); }); return false; },
  async note(d) { const n = D.notes.find(x => x.id === +d.v); await q(sb.from('notifications').update({ read: true }).eq('id', n.id)); const [k, id] = n.link.split('/'); if (k === 'job') { const j = D.jobs.find(x => x.id === +id); location.hash = j ? `text/${j.text_id}/${j.lang}` : 'notes'; } else if (k === 'ticket') location.hash = 'ticket/' + id; else location.hash = n.link; return false; },
  async readAll() { await q(sb.from('notifications').update({ read: true }).eq('user_id', D.uid).eq('read', false)); },
};
const sort = {};

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]');
  if (!b || !ACT[b.dataset.act]) return;
  e.preventDefault();
  if (b.tagName === 'BUTTON') b.disabled = true;
  try { if (await ACT[b.dataset.act](b.dataset, b) !== false) await go(); }
  catch (err) { toast(err.message, true); }
  finally { if (b.isConnected) b.disabled = false; }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('.app.open')) { ACT.drawer(); $('.menu-btn').focus(); } });
document.addEventListener('change', async e => {
  const t = e.target;
  try {
    if (['tm', 'jl', 'topic', 'tf', 'lang', 'set'].includes(t.id)) { ui[t.id] = t.value; saveUi(); return go(); }
    if (t.id === 'tz') { ui.tz = +t.value; saveUi(); return go(); }
    if (t.id === 'tlang') { location.hash = `text/${t.dataset.v}/${t.value}`; return; }
    if (t.dataset.cell) { const [id, i, j] = t.dataset.cell.split(',').map(Number), s = sheetById(id); s.rows[i][j] = t.value; await saveSheet(s); return; }
    if (t.dataset.tk) { await q(sb.from('tickets').update({ [t.dataset.tk]: t.value || null }).eq('id', +t.dataset.v)); toast('Ticket updated'); return; }
    if (t.dataset.perm) {
      const row = { role: t.dataset.r, perm: t.dataset.perm };
      if (t.checked) await q(sb.from('role_perms').insert(row)); else await q(sb.from('role_perms').delete().match(row));
      toast('Role updated'); return go();
    }
  } catch (err) { toast(err.message, true); go(); }
});
document.addEventListener('input', e => {
  if (e.target.id !== 'q') return;
  const v = e.target.value.toLowerCase();
  document.querySelectorAll('[data-s]').forEach(x => x.hidden = !x.dataset.s.includes(v));
  document.querySelectorAll('tr.grp').forEach(g => { let n = g.nextElementSibling, on = false; while (n && !n.classList.contains('grp')) { if (!n.hidden) on = true; n = n.nextElementSibling; } g.hidden = !on; });
});

go();
