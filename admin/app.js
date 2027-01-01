// supabase.js is the 2.86.0 browser build from npm, kept here so no outside site can change the code this page runs.
if (self !== top) { document.body.textContent = 'Open the dashboard in its own tab.'; throw Error('framed'); }
const { createClient } = window.supabase;
import { SUPABASE_URL, SUPABASE_KEY, PUSH_KEY } from './config.js';

// Moving between pages reuses data loaded in the last half minute. Anything written, here or by someone else, ends that.
let loadedAt = 0;
const READS = /\/auth\/v1\/|\/rpc\/(my_written_jobs|clashes|repeats|month_report|my_summary|person_stats|progress_series|second_step_people|suggestions|text_sizes|week_so_far|set_device_tz|report_error)\b/;
const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { global: { fetch: async (u, o) => {
  const write = !/^(GET|HEAD)$/.test(o?.method || 'GET') && !READS.test(String(u?.url || u));
  if (write) loadedAt = 0;
  try { return await fetch(u, o); } finally { if (write) loadedAt = 0; }
} } });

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
// The same for a translation in any script: a sentence ends with . ! ? … or the Arabic, Urdu or Indian full stops,
// and the next one starts with anything but a small Latin letter (so "e.g. this" stays one sentence).
const sentences = text => String(text || '').trim().split(/\n\s*\n|\r?\n/).flatMap(p => p.trim().split(/(?<=[.!?…؟۔।][”’"')\]»]*)\s+(?=[^\sa-z])/u)).map(s => s.trim()).filter(Boolean);
// Excel opens UTF-8 CSV correctly with a BOM; the leading quote stops cells being read as formulas.
function csv(name, rows) {
  const cell = v => { v = String(v ?? ''); if (/^[=+@-]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = name + '.csv'; a.click();
}

// ---------- data ----------
let D = null;
const ui = { tm: 'sum', jl: 'all', topic: 'all', tf: 'all', sheet: 0, zone: 'me' };
try { Object.assign(ui, JSON.parse(localStorage.getItem('iqp-ui') || '{}')); } catch { }
const saveUi = () => { try { localStorage.setItem('iqp-ui', JSON.stringify(ui)); } catch { } };

async function load() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const uid = session.user.id;
  const [aal, factors] = await Promise.all([q(sb.auth.mfa.getAuthenticatorAssuranceLevel()), q(sb.auth.mfa.listFactors())]);
  if (aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') return { need2: factors.totp.filter(x => x.status === 'verified') };
  const [langs, roles, rolePerms, profiles, userRoles, userLangs, topics, fps, texts, segs, links, jobs, notes, settings, away, prayer, wrote] = await Promise.all([
    all('languages'), all('roles'), all('role_perms'), all('profiles'), all('user_roles'), all('user_langs'), all('topics'),
    all('focus_points'), all('texts', 'id,kind,tradition,title,version,composed_label,composed_year,created_at,left_sheet_at'), all('segments', 'id,text_id,n'), all('focus_point_texts', 'focus_point_id,text_id,seg_from,seg_to,position'),
    all('jobs'), q(sb.from('notifications').select('*').eq('user_id', uid).order('id', { ascending: false }).limit(200)), all('settings'), all('away'), all('prayer'), q(sb.rpc('my_written_jobs'))]);
  const myRoles = userRoles.filter(r => r.user_id === uid).map(r => r.role);
  const d = {
    uid, email: session.user.email, factors: factors.totp.filter(x => x.status === 'verified'), langs, roles, rolePerms, profiles, userRoles, userLangs, topics, fps, texts, links, jobs, notes,
    me: profiles.find(p => p.id === uid) || { id: uid, name: session.user.email, initials: '' },
    perms: new Set(rolePerms.filter(p => myRoles.includes(p.role)).map(p => p.perm)),
    myRoles, myLangs: userLangs.filter(l => l.user_id === uid && l.level === 'main').map(l => l.lang),
    myMaybe: userLangs.filter(l => l.user_id === uid && l.level === 'possible').map(l => l.lang),
    lang: Object.fromEntries(langs.map(l => [l.code, l])),
    topic: Object.fromEntries(topics.map(t => [t.id, t])),
    text: Object.fromEntries(texts.map(t => [t.id, t])),
    person: Object.fromEntries(profiles.map(p => [p.id, p])),
    prayer, away, help: settings.find(x => x.key === 'help_videos')?.value || {}, sheetReport: settings.find(x => x.key === 'sheet_report')?.value,
    segCount: {}, job: {}, wrote: new Set(wrote),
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
const avatar = (id, cls = '', attrs = 'aria-hidden="true"') => { const p = D.person[id] || {}, t = esc(p.initials || (p.name || '?').slice(0, 2).toUpperCase()); return p.photo ? `<img class="avatar ${cls}" src="${esc(p.photo)}" alt="" ${attrs}>` : `<span class="avatar ${cls}" ${attrs}>${t}</span>`; };
// Times are shown in the person's chosen time zone. Dates without a time are left alone, so a due date never slips a day.
for (const m of ['toLocaleString', 'toLocaleTimeString']) { const orig = Date.prototype[m]; Date.prototype[m] = function (l, o) { const tz = D?.me?.tz; return orig.call(this, l, tz && (!o || o.timeStyle || o.hour) && !o?.timeZone ? { ...o, timeZone: tz } : o); }; }
const NKINDS = [['assign', 'A text is assigned to me'], ['checks', 'A text is waiting for my check, or ready to publish'], ['mine', 'News on my translations: comments, changes asked, published'], ['tickets', 'Tickets'], ['mentions', 'Someone mentions me'], ['reminders', 'Reminders: meetings, and texts that are due or stuck'], ['team', 'Announcements, new meetings, date polls and the weekly summary']];
// The browser decides when the app can be installed and says so with an event, often a few seconds after the page opens.
// So the install box is redrawn when that arrives. Where no button is possible, it gives the steps for that device.
let installEvt = null;
const installBox = () => {
  if (matchMedia('(display-mode: standalone)').matches) return '<span class="pill s-approved">Installed</span> You are using the installed app.';
  if (installEvt) return '<button class="btn p" data-act="install">Install the app</button>';
  const ua = navigator.userAgent, steps = xs => '<ol class="steps-list">' + xs.map(x => '<li>' + x + '</li>').join('') + '</ol>';
  if (/iPhone|iPad|iPod/.test(ua)) return steps(['Open this page in <b>Safari</b>.', 'Tap the <b>Share</b> button.', 'Choose <b>Add to Home Screen</b>.']);
  if (/Android/.test(ua)) return steps(['Open this page in <b>Chrome</b> itself. If you came here from WhatsApp or another app, tap the three dots at the top and choose <b>Open in Chrome</b> first.', 'In Chrome, tap the three dots at the top right.', 'Choose <b>Add to Home screen</b>, then <b>Install</b>.']);
  return steps(['Use <b>Chrome</b> or <b>Edge</b>.', 'Open the browser menu (three dots, top right).', 'Choose <b>Install IQP Dashboard</b>, or <b>Apps</b> then <b>Install this site as an app</b>.']);
};
const redrawInstall = () => { const b = document.getElementById('installbox'); if (b) b.innerHTML = installBox(); };
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; redrawInstall(); });
addEventListener('appinstalled', () => { installEvt = null; redrawInstall(); });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { });
  // a tapped notification asks the open dashboard to show what it is about
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.link && D?.uid) location.hash = noteHash(e.data.link); });
}
// ---- notifications on this device (Web Push): Android, Windows, Mac, and iPhone once the dashboard is on the Home Screen ----
const pushCan = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const pushSub = async () => pushCan ? (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() : null;
const dropPush = async () => { const sub = await pushSub(); if (!sub) return; await sb.rpc('push_unsubscribe', { sub_endpoint: sub.endpoint }); await sub.unsubscribe(); };
const noteHash = link => { const [k, id] = String(link).split('/'); if (k === 'job') { const j = D.jobs.find(x => x.id === +id); return j ? `text/${j.text_id}/${j.lang}` : 'notes'; } return k === 'ticket' ? 'ticket/' + id : link; };
async function paintPush() {
  const b = document.getElementById('pushbox'); if (!b) return;
  if (!pushCan) return b.innerHTML = `<p class="mute">${/iPhone|iPad|iPod/.test(navigator.userAgent) ? 'On an iPhone or iPad, first add the dashboard to your Home Screen (the steps are under "Use it like an app"). Open it from there and the switch appears here.' : 'This browser cannot show notifications. Chrome, Edge and Firefox can.'}</p>`;
  if (Notification.permission === 'denied') return b.innerHTML = '<p class="mute">Notifications are blocked for this site. Allow them in the browser\'s site settings (the icon left of the address), then reload.</p>';
  b.innerHTML = await pushSub()
    ? '<p><b>On for this device.</b> New notifications show up here even when the dashboard is closed.</p><div class="row"><button class="btn" data-act="pushTest">Send a test</button><button class="btn" data-act="pushOff">Turn off</button></div>'
    : '<p class="mute">Get your notifications on this phone or computer, even when the dashboard is closed. No email needed.</p><button class="btn p" data-act="pushOn">Turn on notifications</button>';
}
if (!navigator.onLine) document.body.classList.add('offline');
addEventListener('offline', () => document.body.classList.add('offline'));
addEventListener('online', () => { document.body.classList.remove('offline'); if (D?.uid) soon(); });
// ---- a real Word file (.docx), made in the browser: three small XML files in an uncompressed zip ----
const wx = t => String(t ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
// a paragraph: plain text, or { v, r } with its italics as ranges
const wp = (t, o = {}) => { const { v, r } = t?.r ? t : { v: String(t ?? ''), r: [] }, bits = []; let at = 0; for (const [a, b] of r) { if (a < at) continue; bits.push([v.slice(at, a)], [v.slice(a, b), 1]); at = b; } bits.push([v.slice(at)]); return `<w:p><w:pPr>${o.rtl ? '<w:bidi/>' : ''}${o.h ? '<w:spacing w:before="240" w:after="120"/>' : ''}</w:pPr>${bits.flatMap(([s, i]) => s.split('\n').map((line, k) => `<w:r><w:rPr>${o.b || o.h ? '<w:b/>' : ''}${i ? '<w:i/><w:iCs/>' : ''}${o.h ? `<w:sz w:val="${o.h === 1 ? 36 : 28}"/>` : ''}${o.rtl ? '<w:rtl/>' : ''}</w:rPr>${k ? '<w:br/>' : ''}<w:t xml:space="preserve">${wx(line)}</w:t></w:r>`)).join('')}</w:p>`; };
const wt = (rows, widths, rtlCol) => `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(b => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`).join('')}</w:tblBorders></w:tblPr>${rows.map((r, ri) => `<w:tr>${r.map((c, ci) => `<w:tc><w:tcPr><w:tcW w:w="${widths[ci]}" w:type="pct"/></w:tcPr>${wp(c, { b: ri === 0, rtl: ri > 0 && ci === rtlCol })}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
function zipStore(files) {
  const enc = new TextEncoder(), T = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = b => { let c = -1; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }, u16 = n => [n & 255, n >> 8 & 255], u32 = n => [n & 255, n >> 8 & 255, n >> 16 & 255, n >>> 24];
  const parts = [], dir = []; let off = 0;
  for (const [name, text] of files) {
    const nm = enc.encode(name), data = enc.encode(text), head = [...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc(data)), ...u32(data.length), ...u32(data.length), ...u16(nm.length), ...u16(0)];
    parts.push(new Uint8Array([0x50, 0x4b, 3, 4, ...head]), nm, data);
    dir.push(new Uint8Array([0x50, 0x4b, 1, 2, ...u16(20), ...head, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), nm);
    off += 30 + nm.length + data.length;
  }
  const size = dir.reduce((n, p) => n + p.length, 0);
  return new Blob([...parts, ...dir, new Uint8Array([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(files.length), ...u16(files.length), ...u32(size), ...u32(off), 0, 0])], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
const docx = body => zipStore([
  ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
  ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
  ['word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000" w:header="700" w:footer="700" w:gutter="0"/></w:sectPr></w:body></w:document>']]);
// One per line: "Reference | https://...", just the address, or just the reference.
const MSKINDS = [['scan', 'Scans', 'British Library, Add MS 25875 | https://www.bl.uk/...'], ['transcription', 'Transcription', 'Witztum, Syriac Milieu, 193-194'], ['translation', 'Translations', 'Budge 1927, p. 61 | https://...']];
const parseLinks = text => String(text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => { const i = l.lastIndexOf('|'), isUrl = v => /^(https?:\/\/|www\.)/i.test(v), fix = u => /^www\./i.test(u) ? 'https://' + u : u;
  return i >= 0 ? { label: l.slice(0, i).trim(), url: fix(l.slice(i + 1).trim()) } : isUrl(l) ? { label: '', url: fix(l) } : { label: l, url: '' }; });
const pname = id => D.person[id]?.name || 'Someone';
const topicName = t => t.name + (t.subtopic ? ' – ' + t.subtopic : '');
const langName = l => D.lang[l]?.name || l;
const yearLabel = y => y < 0 ? -y + ' BC' : 'AD ' + y;
const visibleLangs = () => can('overview') ? D.langs.map(l => l.code) : D.myLangs;
const fpTexts = fpId => D.links.filter(l => l.focus_point_id === fpId).sort((a, b) => a.position - b.position).map(l => ({ ...l, text: D.text[l.text_id] }));
const textFps = textId => D.links.filter(l => l.text_id === textId).map(l => ({ ...l, fp: D.fps.find(f => f.id === l.focus_point_id) }));

// Two checks by two different people, and never by anyone who translated part of it.
function proofBlock(j) {
  if (j.translated_by === D.uid || D.wrote.has(j.id)) return 'You translated this text, or part of it, so someone else has to check it.';
  if (j.status === 'pr2' && j.p1 === D.uid) return 'You did proofread 1, so a different person has to do proofread 2.';
  if (j.status === 'web2' && j.w1 === D.uid) return 'You did website check 1, so a different person has to do website check 2.';
  return '';
}
function queue(kind) {
  const out = [];
  for (const t of D.translatable) for (const l of D.myLangs) {
    const j = jobOf(t.id, l), s = j.status;
    if (kind === 'translate' && j.sent_at && ['outdated', 'translating', 'todo'].includes(s) && (!j.assignee || j.assignee === D.uid)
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
  control: ['Control room', () => can('accounts')],
  mine: ['My work', () => D.myRoles.length > 0],
  tracker: ['Translation tracker', () => can('overview') || can('translate') || can('proofread')],
  texts: ['Texts', () => can('english') || can('overview')],
  wording: ['Website wording', () => can('english') || can('overview') || can('translate')],
  manuscripts: ['Manuscripts', () => can('english') || can('overview')],
  timeline: ['Timeline', () => D.myRoles.length > 0],
  links: ['Connections', () => D.myRoles.length > 0],
  sheet: ['Sheet check', () => can('english') || can('overview')],
  sets: ['Sets of texts', () => can('assign') || can('translate') || can('overview')],
  translate: ['Translate', () => can('translate')],
  proofread: ['Proofread', () => can('proofread')],
  publish: ['Publish', () => can('publish')],
  tickets: ['Tickets', () => can('tickets')],
  motifs: ['Motif tracker', () => can('motifs')],
  bibles: ['Bible versions', () => D.myRoles.length > 0],
  sheets: ['Spreadsheets', () => can('sheets')],
  team: ['Team and meetings', () => D.myRoles.length > 0],
  map: ['Team map', () => D.myRoles.length > 0],
  brief: ['Meeting summary', () => can('overview')],
  reports: ['Reports', () => can('overview')],
  log: ['Activity log', () => can('log')],
  people: ['People and roles', () => can('people') || can('roles')],
  search: ['Search', () => D.myRoles.length > 0],
  notes: ['Notifications', () => true],
  help: ['Help', () => true],
  account: ['Your account', () => true],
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
  const link = k => `<a href="#${k}" class="navl ${page === k ? 'on' : ''}" ${page === k ? 'aria-current="page"' : ''} title="${PAGES[k][0]}">${icon(k)}<span class="lbl">${PAGES[k][0]}</span>${n[k] ? `<span class="count">${n[k]}</span>` : ''}</a>`;
  const named = new Set(GROUPS.flatMap(g => g[1])), shut = ui.shut || SHUT, isMini = localStorage.getItem('iqp-mini') === '1';
  const nav = GROUPS.map(([g, ks], gi) => { const mine = [...ks, ...(gi === GROUPS.length - 1 ? Object.keys(PAGES).filter(k => !named.has(k) && !['search', 'account', 'notes', 'help'].includes(k)) : [])].filter(k => PAGES[k]?.[1]()); if (!mine.length) return '';
    const sum = mine.reduce((a, k) => a + (n[k] || 0), 0);
    return g ? `<details class="navgrp" data-g="${g}" ${isMini || !shut[g] || mine.includes(page) ? 'open' : ''}><summary>${g}${sum ? `<span class="count">${sum}</span>` : ''}</summary>${mine.map(link).join('')}</details>` : mine.map(link).join(''); }).join('');
  const roleNames = D.myRoles.map(r => D.roles.find(x => x.key === r)?.name || r).join(', ') || 'No role yet';
  const langs = !D.myLangs.length ? '' : D.myLangs.length === D.langs.length ? 'all languages' : D.myLangs.map(langName).join(', ');
  const mini = localStorage.getItem('iqp-mini') === '1', tab2 = can('translate') ? 'translate' : can('proofread') ? 'proofread' : 'overview';
  const menuAt = $('nav[aria-label=Main]')?.scrollTop || 0;
  $('#root').innerHTML = `<button class="skip">Skip to the page</button><div class="app ${mini ? 'mini' : ''}"><aside><div class="brand"><img src="../final/iqp-logo.png" alt=""><span class="lbl">Intertextual<br>Qur'an Project</span></div>
    <button class="collapse" data-act="mini" aria-label="${mini ? 'Expand' : 'Collapse'} the menu" title="${mini ? 'Expand' : 'Collapse'} the menu" aria-expanded="${!mini}">${icon('chev')}</button>
    <nav aria-label="Main">${nav}<div class="navend"><a href="#help" class="navl ${page === 'help' ? 'on' : ''}" title="Help">${icon('help')}<span class="lbl">Help</span></a><button class="navl" data-act="signout" title="Sign out">${icon('out')}<span class="lbl">Sign out</span></button></div></nav>
    <div class="me"><a class="mecard ${page === 'account' ? 'on' : ''}" href="#account" title="Your account">${avatar(D.uid)}<span class="lbl"><b>${esc(D.me.name)}</b><span class="mute">${esc(roleNames)}${langs ? ' · ' + esc(langs) : ''}</span></span></a></div></aside>
    <div class="scrim" data-act="drawer" aria-hidden="true"></div>
    <div><header><button class="menu-btn" data-act="drawer" aria-label="Open the menu" aria-expanded="false">${icon('menu')}</button><input type="search" id="hq" class="hq" placeholder="Search texts, translations, connections, tickets" aria-label="Search everything" value="${page === 'search' ? esc(ui.sq || '') : ''}"><span id="online" class="online"></span><a class="bell ${page === 'notes' ? 'on' : ''}" href="#notes" title="Notifications" aria-label="Notifications${n.notes ? ', ' + n.notes + ' unread' : ''}">${icon('notes')}${n.notes ? `<span class="count">${n.notes}</span>` : ''}</a></header><main id="main" data-page="${esc(location.hash.slice(1))}">${nudge()}${html}</main>
    <div class="tabs" role="navigation" aria-label="Quick">${[['mine', 'My work'], [tab2, PAGES[tab2][0]], ['notes', 'Notifications']].filter(([k]) => PAGES[k][1]()).map(([k, l]) => `<a href="#${k}" class="${page === k ? 'on' : ''}">${icon(k)}<span>${l}</span>${k === 'notes' && n.notes ? `<b class="count">${n.notes}</b>` : ''}</a>`).join('')}<button data-act="drawer">${icon('menu')}<span>Menu</span></button></div></div></div>`;
  navigator.setAppBadge?.(n.notes).catch(() => { });
  // On phones, short tables turn into one card per row; each cell gets its column name as a label.
  for (const t of document.querySelectorAll("main .card > table")) {
    const heads = [...(t.rows[0]?.cells || [])];
    if (!heads.length || heads.some(c => c.tagName !== "TH") || (heads.length > 5 && !t.dataset.stack)) continue;
    t.classList.add("stack");
    for (const r of [...t.rows].slice(1)) [...r.cells].forEach((c, i) => c.dataset.label = heads[i]?.textContent.trim() || "");
  }
  const main = $('#main'), cards = [...main.querySelectorAll(':scope > .card, :scope > .two > .card')].map(c => [c, c.querySelector(':scope > h2, :scope > .row > h2, :scope > summary, :scope > details > summary')]).filter(x => x[1]);
  if (cards.length >= 5) {
    const bar = document.createElement('nav'); bar.className = 'jump'; bar.setAttribute('aria-label', 'On this page');
    cards.forEach(([c, h]) => { const b = document.createElement('button'); b.textContent = [...h.childNodes].filter(x => x.nodeType === 3).map(x => x.textContent).join('').trim() || h.textContent.trim(); b.onclick = () => c.scrollIntoView({ behavior: 'smooth', block: 'start' }); bar.append(b); });
    (main.querySelector(':scope > .pick, :scope > .sub') || main.firstElementChild).after(bar);
  }
  for (const t of main.querySelectorAll('.card table')) {
    if (t.rows.length < 60 || t.closest('.grid, .sheet')) continue;
    t.classList.add('long'); const b = document.createElement('button'); b.className = 'btn more'; b.textContent = `Show all ${t.rows.length - 1}`; b.onclick = () => { t.classList.remove('long'); b.remove(); }; t.after(b);
  }
  const menu = $('nav[aria-label=Main]'), cur = menu.querySelector('.navl.on'); menu.scrollTop = menuAt;
  if (cur) { const a = cur.getBoundingClientRect(), b = menu.getBoundingClientRect(); if (a.top < b.top || a.bottom > b.bottom) cur.scrollIntoView({ block: 'nearest' }); }
  $('.skip').onclick = () => { main.tabIndex = -1; main.focus(); };
  paintOnline(); paintPush();
}

function nudge() {
  if (can('accounts') && !D.factors.length) return '<div class="note"><b>Admins need two-step sign-in.</b> It keeps the whole team safe if your password leaks. <button class="btn p" data-act="mfaOn">Set it up</button></div>';
  let seen = '1'; try { seen = localStorage.getItem('iqp-welcomed-' + D.uid); } catch { }
  if (!D.me.own_password) return '<div class="note"><b>You are still using the password you were given.</b> Choose your own so only you know it. <a class="btn p" href="#account">Change password</a></div>';
  if (!seen && D.myRoles.length && !location.hash.startsWith('#help')) return '<div class="note"><b>New here?</b> The Help page shows how the dashboard works in a few minutes. <a class="btn p" href="#help">Open Help</a></div>';
  const hush = k => { try { return localStorage.getItem('iqp-hush-' + k); } catch { return '1'; } };
  if (installEvt && !hush('install')) return '<div class="note"><b>Use the dashboard as an app.</b> It gets its own icon and opens in its own window. <button class="btn p" data-act="install">Install</button> <button class="btn" data-act="hush" data-v="install">Not now</button></div>';
  if (pushCan && Notification.permission === 'default' && D.myRoles.length && !hush('push')) return '<div class="note"><b>Get notifications on this device.</b> You hear about new work even when the dashboard is closed. <button class="btn p" data-act="pushOn">Turn on</button> <button class="btn" data-act="hush" data-v="push">Not now</button></div>';
  return '';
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
  mine: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  control: '<path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4"/><circle cx="16" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="14" cy="18" r="2"/>',
  sheet: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>',
  map: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
  timeline: '<path d="M3 12h18M7 12V7M12 12v6M17 12V5"/><circle cx="7" cy="6" r="1.5"/><circle cx="12" cy="19" r="1.5"/><circle cx="17" cy="4" r="1.5"/>',
  links: '<circle cx="5" cy="6" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="12" r="2"/><path d="M7 6c6 0 6 6 10 6M7 18c6 0 6-6 10-6"/>',
  brief: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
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

const logRows = rows => rows.map(x => `<div class="comment row between"><span><b>${esc(pname(x.actor))}</b> ${esc(x.body)}</span><span class="mute">${new Date(x.created_at).toLocaleString()}</span></div>`).join('') || 'Nothing yet.';
V.overview = async () => {
  const recent = can('log') ? await q(sb.from('activity').select('*').order('id', { ascending: false }).limit(6)) : null;
  const stats = can('overview') ? await q(sb.rpc('person_stats')) : [];
  const ls = visibleLangs(), total = D.sources.length;
  const count = (l, ...s) => D.sources.filter(t => s.includes(jobOf(t.id, l).status)).length;
  const sum = (...s) => ls.reduce((a, l) => a + count(l, ...s), 0);
  const rows = ls.map(l => {
    const w = x => total ? x / total * 100 : 0;
    return `<tr><td><b>${esc(langName(l))}</b></td><td><div class="bar" role="img" aria-label="${count(l, 'live')} of ${total} live"><i style="width:${w(count(l, 'live', 'approved'))}%;background:var(--brand)"></i><i style="width:${w(count(l, 'pr1', 'pr2', 'web1', 'web2'))}%;background:#9a7fc9"></i><i style="width:${w(count(l, 'translating'))}%;background:#86a5de"></i><i style="width:${w(count(l, 'outdated'))}%;background:#e0a030"></i></div></td>
      <td>${count(l, 'live')} of ${total}</td><td>${count(l, 'pr1', 'pr2', 'web1', 'web2') || ''}</td><td>${count(l, 'outdated') ? `<span class="pill s-outdated">${count(l, 'outdated')}</span>` : ''}</td></tr>`;
  }).join('');
  return head('Overview', `${D.fps.length} focus points and ${D.texts.filter(t => t.kind === 'source').length} source texts, ${total} of which have English text to translate, plus ${D.wording.length} pieces of website wording.`) +
    goalCard() + milestoneCard(stats) + forecastCard() + `<div class="stats"><div><b>${sum('live')}</b>live on the website</div><div><b>${sum('approved')}</b>ready to publish</div><div><b>${sum('pr1', 'pr2', 'web1', 'web2')}</b>being checked</div><div><b>${sum('translating')}</b>in translation</div><div><b>${sum('outdated')}</b>need an update</div></div>
    ${recent ? `<div class="card" id="recent"><div class="row between"><h2>Live activity</h2><a href="#log">See everything</a></div>${logRows(recent)}</div>` : ''}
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
  const short = { none: '', excel: 'Old Excel', todo: '', translating: 'In translation', outdated: 'Update', pr1: 'Translated', pr2: 'PR 1 done', web1: 'In database', web2: 'Check 1 done', approved: 'Ready', live: 'Live' };
  let last = '';
  const cell = (fp, l) => {
    const at = `data-act="openFp" data-v="${fp.id}" data-l="${l}"`;
    if (m === 'sum') { const s = trackerStatus(fp, l); return `<td class="g g-${s}" ${at} title="${esc(langName(l))}: ${s === 'excel' ? 'done according to the old Excel tracker, the translation is not in the dashboard yet' : STATUS[s] || 'no English text yet'}">${short[s]}</td>`; }
    return trackerSteps(fp, l).map((x, i) => `<td class="g ${x ? 'g-done' : ''} ${i === 5 ? 'end' : ''}" ${at}>${esc(x)}</td>`).join('');
  };
  const w = m === 'sum' ? ls.length : ls.length * 6;
  return head('Translation tracker', 'The same layout as the Excel tracker. Steps done here fill in by themselves; initials from the Excel file are kept. "Old Excel" means it was done before the dashboard and still has to be pasted in. Click a cell to open that focus point.') +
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
  const [msAll, files] = await Promise.all([all('manuscripts'), all('manuscript_files')]);
  const ms = msAll.sort((a, b) => a.name.localeCompare(b.name)), E = can('english'), by = Object.fromEntries(ms.map(m => [m.id, m]));
  D.manuscripts = ms;
  const kb = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round((n || 0) / 1024)) + ' KB';
  const extras = m => MSKINDS.map(([k, label]) => {
    const ln = (m.links || []).filter(l => (l.kind || 'scan') === k), fl = files.filter(x => x.manuscript_id === m.id && x.kind === k);
    if (!E && !ln.length && !fl.length) return '';
    return `<div class="exl"><span class="exk">${label}</span><span>` +
      ln.map(l => l.url ? `<a class="chip" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${esc(l.url)}">${icon('publish')} ${esc(l.label || new URL(l.url).hostname.replace(/^www\./, ''))}</a>` : `<span class="chip plain">${esc(l.label)}</span>`).join('') +
      fl.map(x => `<span class="chipgrp"><button class="chip" data-act="msOpen" data-v="${esc(x.path)}" title="Open ${esc(x.name)}">${icon('texts')} ${esc(x.name)} <span class="mute">${kb(x.size)}</span></button>${E ? `<button class="x" data-act="msFileDrop" data-v="${x.id}" data-l="${esc(x.path)}" aria-label="Remove ${esc(x.name)}">×</button>` : ''}</span>`).join('') +
      (E ? `<label class="chip add">Add file<input type="file" data-msfile="${m.id}" data-kind="${k}" hidden></label>` : '') + '</span></div>';
  }).join('') || '<span class="mute">None yet</span>';
  return head('Manuscripts', 'Where each source is kept, how old it is believed to be, which copies depend on which, and which version we translate from.') +
    (E ? '<div class="row" style="margin-bottom:14px"><button class="btn p" data-act="editMs">Add manuscript</button><input type="text" id="q" placeholder="Search" aria-label="Search manuscripts"></div>' : '') +
    (ms.length ? `<div class="card scroll"><table><tr><th>Manuscript</th><th>Where</th><th>Dating</th><th>Copy of</th><th>Text</th><th>Scans, transcription and translations</th><th></th></tr>${ms.map(m => `<tr data-s="${esc([m.name, m.shelf_mark, m.library, m.language, m.notes, ...(m.links || []).flatMap(l => [l.label, l.url]), ...files.filter(x => x.manuscript_id === m.id).map(x => x.name)].join(' ').toLowerCase())}">
      <td><b>${esc(m.name)}</b>${m.language ? ` <span class="mute">${esc(m.language)}</span>` : ''}${m.translate_this ? ' <span class="pill s-live">We translate this one</span>' : ''}${m.notes ? `<br><span class="mute">${esc(m.notes)}</span>` : ''}</td>
      <td>${esc(m.shelf_mark) || '<span class="mute">No shelf mark yet</span>'}${m.library ? `<br><span class="mute">${esc(m.library)}</span>` : ''}</td>
      <td><span class="pill ${m.dating === 'needs' ? 's-outdated' : m.dating === 'pre' ? 's-live' : ''}">${DATING[m.dating]}</span>${m.date_label ? `<br><span class="mute">${esc(m.date_label)}</span>` : ''}</td>
      <td>${m.copy_of && by[m.copy_of] ? esc(by[m.copy_of].name) : ''}</td>
      <td>${m.text_id && D.text[m.text_id] ? `<a href="#text/${m.text_id}/${D.myLangs[0] || 'ar'}">${esc(D.text[m.text_id].title)}</a>` : ''}</td>
      <td class="extras">${extras(m)}</td>
      <td>${E ? `<button class="btn" data-act="editMs" data-v="${m.id}">Edit</button>` : ''}</td></tr>`).join('')}</table>${E ? '<p class="mute">References and links go in under Edit, in the same three kinds as the database spreadsheet. Files can be up to 50 MB each: a PDF, a scan or a photo.</p>' : ''}</div>` : '<div class="card">No manuscripts yet.</div>');
};

V.sets = async () => {
  const [sets, items] = await Promise.all([all('text_sets'), all('text_set_items')]), E = can('assign');
  D.sets = sets.sort((a, b) => b.id - a.id); D.setItems = items;
  const lang = D.lang[ui.lang] ? ui.lang : (D.myLangs[0] || 'ar');
  const show = E || can('overview') ? D.sets : D.sets.filter(s => s.status === 'sent' || s.status === 'done');
  const size = Object.fromEntries((await q(sb.rpc('text_sizes'))).map(x => [x.text_id, x])), sum = (ts, k) => ts.reduce((a, t) => a + (size[t.id]?.[k] || 0), 0);
  return head('Sets of texts', 'Texts go out to the translators in sets. Each set says what it is waiting for, so everyone can see why the next one has not gone out yet.') +
    `<div class="row" style="margin-bottom:14px">${E ? '<button class="btn p" data-act="editSet">New set</button>' : ''}${langSelect('lang', lang)}</div>` +
    (show.map(s => { const ts = items.filter(i => i.set_id === s.id).map(i => D.text[i.text_id]).filter(Boolean), done = ts.filter(t => ['approved', 'live'].includes(jobOf(t.id, lang).status)).length;
      return `<div class="card"><div class="row between"><h2>${esc(s.name)} <span class="pill ${s.status === 'waiting' ? 's-outdated' : s.status === 'sent' ? 's-translating' : s.status === 'done' ? 's-live' : ''}">${SETSTAT[s.status]}</span></h2>${E ? `<div class="row"><button class="btn" data-act="setAdd" data-v="${s.id}">Add text</button><button class="btn" data-act="word" data-s="${s.id}" data-l="${lang}" data-pack="1">Translator pack</button><button class="btn" data-act="assignSet" data-v="${s.id}" data-l="${lang}">Assign the whole set</button><button class="btn" data-act="editSet" data-v="${s.id}">Edit</button><button class="btn d" data-act="dropSet" data-v="${s.id}">Delete</button></div>` : ''}</div>
        ${s.status === 'waiting' && s.waiting_on ? `<div class="note"><b>Waiting for:</b> ${esc(s.waiting_on)}</div>` : ''}
        <p class="mute">${ts.length} texts · ${sum(ts, 'sentences')} sentences · ${sum(ts, 'words').toLocaleString()} words · ${done} ready in ${esc(langName(lang))}${s.due ? ' · due ' + dmy(s.due) : ''}${ts.some(t => D.segCount[t.id]) ? ` · <button class="x" data-act="word" data-s="${s.id}" data-l="${lang}">Download for Word</button>` : ''}</p>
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

const WORK = ['todo', 'translating', 'outdated'];
// Done according to the initials in the old Excel tracker, but the translation itself is not in the dashboard.
const inExcel = j => j.status === 'todo' && textFps(j.text_id).some(x => (x.fp.legacy || {})[j.lang]?.translated);
const jobPill = j => inExcel(j) ? '<span class="pill s-excel" title="The old Excel tracker has initials for this one, but the translation is not in the dashboard yet">Done in the old Excel</span>' : pill(j.status);
const claimBtn = j => can('translate') && WORK.includes(j.status) && D.myLangs.includes(j.lang) ? j.assignee === D.uid ? '<span class="pill s-live">Yours</span>' : j.assignee ? '' : `<button class="btn" data-act="claim" data-v="${j.text_id}" data-l="${j.lang}">I'll take this one</button>` : '';
function jobTable(list, label, empty) {
  const multi = D.myLangs.length > 1, filtered = list.filter(x => !multi || ui.jl === 'all' || x.l === ui.jl), cap = 80;
  return (multi ? `<div class="row" style="margin-bottom:14px"><label>Language <select id="jl"><option value="all">All languages</option>${D.myLangs.map(l => `<option value="${l}" ${l === ui.jl ? 'selected' : ''}>${esc(langName(l))}</option>`).join('')}</select></label><span class="mute">${filtered.length > cap ? `Showing ${cap} of ${filtered.length}` : filtered.length + ' texts'}</span></div>` : '') +
    (filtered.length ? `<div class="card scroll"><table data-stack="1"><tr><th>Text</th><th>Focus points</th><th>Language</th><th>Status</th><th>Due</th><th></th></tr>${filtered.slice(0, cap).map(({ t, l, j }) =>
      `<tr><td><div><b>${esc(t.title)}</b><br><span class="mute">${D.segCount[t.id]} sections</span></div></td><td class="mute"><div>${t.kind === 'site' ? 'Website wording' : textFps(t.id).map(x => esc(x.fp.code + ' ' + x.fp.title)).join('<br>')}</div></td><td>${esc(langName(l))}</td><td>${jobPill(j)}</td><td>${dmy(j.due)}</td><td><div class="row">${label === 'Translate' ? claimBtn(j) : ''}<a class="btn" href="#text/${t.id}/${l}">${label}</a></div></td></tr>`).join('')}</table></div>` : `<div class="card">${empty}</div>`);
}
// Translators can narrow the list to one set of texts that has been sent out.
V.translate = async () => {
  const [sets, items] = await Promise.all([all('text_sets'), all('text_set_items')]), open = sets.filter(s => s.status === 'sent');
  const set = open.find(s => String(s.id) === String(ui.set)), inSet = set && new Set(items.filter(i => i.set_id === set.id).map(i => i.text_id));
  return head('Translate', 'Texts waiting for you in your languages. Anything assigned to you or where the English changed comes first.') +
    (open.length ? `<div class="row" style="margin-bottom:14px"><label>Set <select id="set"><option value="">All texts</option>${open.map(s => `<option value="${s.id}" ${s === set ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label></div>` : '') +
    jobTable(queue('translate').filter(x => !inSet || inSet.has(x.t.id)), 'Translate', set ? 'Nothing left to translate in this set.' : 'Nothing has been sent out to you yet. You get a notification when there is something to translate.') + taken();
};
function taken() {
  const js = D.jobs.filter(j => WORK.includes(j.status) && j.assignee && j.assignee !== D.uid && D.myLangs.includes(j.lang) && D.text[j.text_id]);
  return js.length ? `<details class="card"><summary>Taken by someone else <span class="mute">${js.length}</span></summary>${js.map(j => `<div class="row between comment"><a href="#text/${j.text_id}/${j.lang}">${esc(D.text[j.text_id].title)}</a><span class="mute">${esc(pname(j.assignee))} · ${esc(langName(j.lang))}</span></div>`).join('')}</details>` : '';
}
V.proofread = () => head('Proofread', 'Every text gets two proofreads and two website checks, each by a different person. You cannot check your own translation.') + jobTable(queue('proofread'), 'Review', 'Nothing is waiting for you right now.');
V.publish = () => head('Publish', 'These passed all four checks. Nothing reaches the website until it is published here.') + jobTable(queue('publish'), 'Review and publish', 'Nothing is ready to publish right now.');

// Italics in a translation are written like in WhatsApp: _word_. marked() takes the marks out and says where they were.
function marked(s) { let v = '', at = 0; const r = []; s = String(s ?? ''); for (const m of s.matchAll(/_(?=\S)([^_\n]*[^_\s])_/g)) { v += s.slice(at, m.index); r.push([v.length, v.length + m[1].length]); v += m[1]; at = m.index + m[0].length; } return { v: v + s.slice(at), r }; }
const plain = s => marked(s).v, trx = s => { const m = marked(s); return itx(m.v, m.r); };
// Text with Tom's italics: ranges [[from, to], ...] into the plain text.
const itx = (s, r) => { s = String(s ?? ''); let o = '', at = 0; for (const [a, b] of [...(r || [])].sort((x, y) => x[0] - y[0])) { if (a < at) continue; o += esc(s.slice(at, a)) + '<em>' + esc(s.slice(a, b)) + '</em>'; at = b; } return o + esc(s.slice(at)); };
// Glossary terms in a piece of English, with the agreed word in this language (the Glossary sheet's column of that name).
function glossaryFor(gl, lang) {
  const s = gl[0]; if (!s) return () => [];
  const en = s.cols.findIndex(c => /^english$/i.test(String(c).trim())), tr = s.cols.findIndex(c => String(c).trim().toLowerCase() === langName(lang).toLowerCase()), note = s.cols.findIndex(c => /^note/i.test(String(c).trim()));
  if (en < 0 || tr < 0) return () => [];
  const terms = s.rows.filter(r => String(r[en] ?? '').trim() && String(r[tr] ?? '').trim()).map(r => ({ en: String(r[en]).trim(), tr: String(r[tr]).trim(), note: note < 0 ? '' : String(r[note] ?? '').trim() }))
    .map(t => ({ ...t, re: new RegExp('(^|[^\\p{L}])' + t.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[^\\p{L}])', 'iu') }));
  return body => terms.filter(t => t.re.test(body));
}
// What changed between two versions, word by word.
function diff(a, b) {
  const x = a.split(/(\s+)/), y = b.split(/(\s+)/), n = x.length, m = y.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let o = '', i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { o += esc(x[i]); i++; j++; }
    else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) o += '<ins>' + esc(y[j++]) + '</ins>';
    else o += '<del>' + esc(x[i++]) + '</del>';
  }
  return o;
}
// Typing is kept in the browser as it happens, so a dropped connection or a closed tab loses nothing.
const draftKey = (seg, lang) => `iqp-draft-${seg}-${lang}`;
const draft = (seg, lang) => { try { return localStorage.getItem(draftKey(seg, lang)); } catch { return null; } };
const clearDrafts = lang => document.querySelectorAll('textarea[data-seg]').forEach(t => { try { localStorage.removeItem(draftKey(t.dataset.seg, lang)); } catch { } });
// Numbers written in the English that are not in the translation. Arabic, Persian and Indian digits count as the same numbers.
const ZERO = [0x660, 0x6f0, 0x966, 0x9e6, 0xbe6, 0xd66];
const western = t => String(t).replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef\u0be6-\u0bef\u0d66-\u0d6f]/g, c => c.charCodeAt(0) - ZERO.find(z => c.charCodeAt(0) >= z && c.charCodeAt(0) <= z + 9));
function numbersMissing(en, tr) {
  const have = western(tr).match(/\d+/g) || [], out = [];
  for (const n of en.match(/\d+/g) || []) { const i = have.indexOf(n); if (i < 0) out.push(n); else have.splice(i, 1); }
  return out;
}
// Bible references written in a sentence, e.g. "1 Kings 5:11" or "Gen. 1:26–27".
const BOOKS = 'Genesis|Gen|Exodus|Exod?|Leviticus|Lev|Numbers|Num|Deuteronomy|Deut|Joshua|Josh|Judges|Judg|Ruth|Samuel|Sam|Kings|Kgs|Chronicles|Chr|Ezra|Nehemiah|Neh|Esther|Job|Psalms?|Ps|Proverbs|Prov|Ecclesiastes|Eccl|Song of Songs|Isaiah|Isa|Jeremiah|Jer|Lamentations|Lam|Ezekiel|Ezek|Daniel|Dan|Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Zech|Malachi|Mal|Matthew|Matt|Mark|Luke|John|Acts|Romans|Rom|Corinthians|Cor|Galatians|Gal|Ephesians|Eph|Philippians|Phil|Colossians|Col|Thessalonians|Thess|Timothy|Tim|Titus|Philemon|Hebrews|Heb|James|Peter|Pet|Jude|Revelation|Rev';
const BIBLE_RE = new RegExp('(?:(?:[1-3]|I{1,3}) )?(?:' + BOOKS + ')\\.? \\d+:\\d+(?:[–-]\\d+)?', 'g');
const bibleRefs = t => [...new Set(String(t).match(BIBLE_RE) || [])];
const DMY = { day: 'numeric', month: 'short', year: 'numeric' }, dmy = d => d ? new Date(d + 'T00:00Z').toLocaleDateString('en-GB', { ...DMY, timeZone: 'UTC' }) : '';
const today = () => new Date().toISOString().slice(0, 10);
const awayOn = (u, day) => D.away.find(a => a.user_id === u && a.from_day <= day && a.to_day >= day);
const earlierKey = (id, lang) => `iqp-earlier-${id}-${lang}`;

V.text = async (id, lang) => {
  const t = D.text[id];
  if (!t) return '<p>That text does not exist.</p>';
  lang = D.lang[lang] ? lang : (D.myLangs[0] || 'ar');
  const j = jobOf(t.id, lang), mine = D.myLangs.includes(lang);
  const site = t.kind === 'site';
  const segIds = (await q(sb.from('segments').select('id').eq('text_id', id))).map(s => s.id);
  const [segs, trs, comments, full, mss, versions, gl, clash, reps, cmp, bible] = await Promise.all([
    q(sb.from('segments').select('id,n,body,label,italics').eq('text_id', id).order('n')),
    q(sb.from('segment_translations').select('*').eq('lang', lang).in('segment_id', segIds)),
    j.id ? q(sb.from('job_comments').select('*').eq('job_id', j.id).order('id')) : [],
    q(sb.from('texts').select('fields,refs,title_italics,source_key').eq('id', id).single()),
    q(sb.from('manuscripts').select('*').eq('text_id', id)),
    q(sb.from('translation_versions').select('id,segment_id,body,author,created_at').eq('lang', lang).in('segment_id', segIds).order('id', { ascending: false })),
    q(sb.from('sheets').select('cols,rows').ilike('name', 'glossary').limit(1)),
    q(sb.rpc('clashes', { t: id, l: lang })),
    q(sb.rpc('repeats', { t: id, l: lang })),
    ui.cmp && ui.cmp !== lang && D.lang[ui.cmp] ? q(sb.from('segment_translations').select('segment_id,body').eq('lang', ui.cmp).in('segment_id', segIds)) : [],
    q(sb.from('bible_versions').select('name,link').eq('lang', lang).maybeSingle())]);
  const rp = Object.fromEntries(reps.map(r => [r.segment_id, r])), other = Object.fromEntries(cmp.map(c => [c.segment_id, c.body]));
  const tr = Object.fromEntries(trs.map(x => [x.segment_id, x]));
  const other1 = j.assignee && j.assignee !== D.uid && WORK.includes(j.status);
  const held = can('translate') && mine && !j.sent_at && !can('assign') && WORK.includes(j.status);   // not sent out yet
  const editing = can('translate') && mine && WORK.includes(j.status) && !other1 && !held;
  const checking = can('proofread') && mine && ['pr1', 'pr2', 'web1', 'web2'].includes(j.status), block = checking ? proofBlock(j) : '';
  const sorts = mine && (can('translate') || can('proofread'));
  const rtl = D.lang[lang].rtl ? 'rtl' : '';
  const flow = ['translating', 'pr1', 'pr2', 'web1', 'web2', 'approved', 'live'], at = Math.max(0, flow.indexOf(j.status === 'outdated' ? 'translating' : j.status));
  const uses = textFps(t.id), f = full.fields || {}, terms = glossaryFor(gl, lang);
  D.versions = versions; D.tr = tr;
  const drafts = editing ? Object.fromEntries(segs.map(s => [s.id, draft(s.id, lang)]).filter(([id, v]) => v != null && v !== (tr[id]?.body || ''))) : {};
  const notes = D.lang[lang].notes, canNotes = can('assign') && mine;
  const byseg = id => comments.filter(c => c.segment_id === id), general = comments.filter(c => !c.segment_id), open = comments.filter(c => c.segment_id && !c.sorted_by).length;
  const comment = c => `<div class="comment ${c.sorted_by ? 'done' : ''}"><b>${esc(pname(c.author))}</b> <span class="mute">${new Date(c.created_at).toLocaleString()}</span>${c.segment_id && c.sorted_by ? ` <span class="pill s-live">Sorted by ${esc(pname(c.sorted_by))}</span>` : ''}<br>${esc(c.body)}${c.proposal ? `<div class="gl"><b>Suggested wording${c.accepted ? ' (accepted)' : ''}:</b><div class="src ${rtl}" dir="auto">${c.accepted || !tr[c.segment_id] ? trx(c.proposal) : diff(tr[c.segment_id].body, c.proposal)}</div>${!c.sorted_by && can('translate') && mine && c.author !== D.uid && j.status !== 'live' ? `<button class="btn p" data-act="acceptProposal" data-v="${c.id}" style="margin-top:6px">Use this wording</button>` : ''}</div>` : ''}${c.segment_id && sorts ? `<br><button class="x" data-act="sortComment" data-v="${c.id}" data-l="${c.sorted_by ? '' : '1'}">${c.sorted_by ? 'Reopen' : 'Mark as sorted'}</button>` : ''}</div>`;
  let earlier = ''; try { earlier = sessionStorage.getItem(earlierKey(id, lang)) || ''; } catch { }
  return `<button class="btn" data-act="back" style="margin-bottom:16px">Back</button>
    ${head(itx(t.title, full.title_italics), `${esc(t.tradition)} · English version ${t.version}`)}<div class="row pick"><label>Language <select id="tlang" data-v="${t.id}">${D.langs.map(l => `<option value="${l.code}" ${l.code === lang ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label><label>Compare with <select id="cmp"><option value="">Nothing</option>${D.langs.filter(l => l.code !== lang).map(l => `<option value="${l.code}" ${l.code === ui.cmp ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>${pill(j.status)}</div>
    <ol class="steps">${flow.map((s, i) => `<li class="${i < at || j.status === 'live' ? 'done' : i === at && j.status !== 'todo' ? 'now' : ''}">${s === 'translating' ? 'Translate' : s === 'approved' ? 'Publish' : STATUS[s]}</li>`).join('')}</ol>
    ${site ? '<div class="note">This is the website\'s own wording, not a source text. Each piece is labelled with where it appears on the site.</div>' : `<div class="card" id="refs"><div class="row between"><h2>Date and references</h2>${can('english') ? `<div class="row">${full.source_key == null ? `<button class="btn d" data-act="dropText" data-v="${t.id}">Delete text</button>` : ''}<button class="btn" data-act="editRefs" data-v="${t.id}">Edit</button></div>` : ''}</div>
    <table><tr><th style="width:30%">Presumed composition date</th><td>${t.composed_label ? esc(t.composed_label) + (t.composed_year != null ? ` <span class="mute">(about ${yearLabel(t.composed_year)}, used for timelines)</span>` : '') : '<span class="mute">Not set</span>'}</td></tr>
    ${full.refs.map(r => `<tr><th>${esc(r.system)} referencing system</th><td>${esc(r.ref)}</td></tr>`).join('') || '<tr><th>Numerical references</th><td class="mute">None yet.</td></tr>'}</table>
    ${mss.length ? `<p style="margin-top:12px"><b>Manuscripts:</b> ${mss.map(m => `${esc(m.name)}${m.shelf_mark ? ' (' + esc(m.shelf_mark) + ')' : ''} <span class="pill ${m.dating === 'needs' ? 's-outdated' : ''}">${DATING[m.dating]}</span>${m.translate_this ? ' <span class="pill s-live">We translate this one</span>' : ''}`).join(' · ')} <a href="#manuscripts">All manuscripts</a></p>` : ''}</div>`}
    ${j.status === 'outdated' ? '<div class="note"><b>The English changed after this was translated.</b> The sections that changed show the old English above the translation.</div>' : ''}
    ${block ? `<div class="note">${block}</div>` : ''}
    ${held ? '<div class="note"><b>This text has not been sent out yet.</b> You can read it, and you get a notification when it is ready to translate.</div>' : ''}
    ${other1 && can('translate') && mine ? `<div class="note"><b>${esc(pname(j.assignee))} is working on this text.</b> So nobody overwrites their work, only they can type here. An organiser can give it to someone else.</div>` : ''}
    ${editing && inExcel(j) ? '<div class="note"><b>The old Excel says this was already translated.</b> Look for that translation first, then paste it in here instead of translating it again.</div>' : ''}
    ${editing && segs.length ? `<div class="row" style="margin-bottom:14px">${j.assignee === D.uid ? `<span class="pill s-live">Yours</span><button class="btn" data-act="release" data-v="${t.id}" data-l="${lang}">Give it back</button>` : claimBtn(j) + '<span class="mute">It also becomes yours when you save your first section.</span>'}</div>` : ''}
    ${open ? `<div class="note"><b>${open} comment${open > 1 ? 's' : ''} on sections still open.</b> They are shown under the section they are about.</div>` : ''}
    ${earlier && editing ? `<div class="card"><div class="row between"><h2>Earlier translation</h2><button class="x" data-act="dropEarlier" data-v="${id}" data-l="${lang}">Remove</button></div><p class="mute">It has a different number of sentences from the English, so it was not split into sections. Copy each part into its section below.</p><div class="src ${rtl}" dir="auto" style="white-space:pre-wrap">${esc(earlier)}</div></div>` : ''}
    ${Object.keys(drafts).length ? '<div class="note"><b>Typing from last time was put back.</b> It was not saved yet. Check it, then press Save draft.</div>' : ''}
    ${notes || canNotes ? `<details class="card" ${notes && (editing || checking) ? 'open' : ''}><summary>Notes for ${esc(langName(lang))}</summary><div class="src" dir="auto" style="white-space:pre-wrap;margin-top:10px">${notes ? esc(notes) : '<span class="mute">No notes yet. Agreed spellings, tone and style for this language go here.</span>'}</div>${canNotes ? `<button class="btn" data-act="langNotes" data-l="${lang}" style="margin-top:10px">Edit notes</button>` : ''}${D.lang[lang].checklist ? `<p style="margin-top:14px"><b>Before approving, proofreaders confirm:</b></p><ul>${D.lang[lang].checklist.split('\n').filter(x => x.trim()).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${canNotes ? `<button class="btn" data-act="langChecklist" data-l="${lang}" style="margin-top:10px">Edit approval checklist</button>` : ''}</details>` : ''}
    ${ui.read ? `<div class="card reading"><div class="row between"><h2>Reading view</h2><span class="mute">Hold the pointer over a sentence to see its other half.</span></div><div class="two"><div>${segs.map(x => `<span title="${esc(plain(tr[x.id]?.body))}">${itx(x.body, x.italics)}</span>`).join(' ')}</div><div class="${rtl}" dir="auto">${segs.map(x => tr[x.id]?.body ? `<span title="${esc(x.body)}">${trx(tr[x.id].body)}</span>` : '<span class="mute">[not translated]</span>').join(' ')}</div></div></div>` : ''}
    <div class="card"><div class="row between"><h2>Sections</h2><span class="row"><button class="btn" data-act="reading" aria-pressed="${!!ui.read}">${ui.read ? 'Hide reading view' : 'Reading view'}</button><button class="btn" data-act="print">Print</button>${j.id && (can('assign') || can('publish')) && mine && Object.keys(tr).length ? `<button class="btn" data-act="share" data-v="${j.id}">Share to read</button>` : ''}${segs.length ? `<button class="btn" data-act="word" data-v="${t.id}" data-l="${lang}">Download for Word</button>` : ''}${editing && segs.length ? `<button class="btn" data-act="pasteOld" data-v="${t.id}" data-l="${lang}">Paste an earlier translation</button>` : ''}${!site && segs.length ? `<button class="btn" data-act="preview" data-v="${t.id}" data-l="${lang}">Preview on the website</button>` : ''}${can('english') ? `<button class="btn" data-act="editEnglish" data-v="${t.id}">Edit English</button>` : ''}</span></div>
    <div class="seg mute" style="border-top:0"><span></span><b>English</b><b>${esc(langName(lang))}</b></div>
    ${segs.map(s => { const x = tr[s.id], changed = x && x.source_body !== s.body, vs = versions.filter(v => v.segment_id === s.id), g = terms(s.body), sc = byseg(s.id), fromRep = editing && drafts[s.id] == null && !x?.body && rp[s.id], val = drafts[s.id] ?? (x?.body || (fromRep ? fromRep.body : '')), refs = site ? [] : bibleRefs(s.body), miss = val.trim() ? g.filter(k => !plain(val).includes(k.tr)) : [], nums = val.trim() ? numbersMissing(s.body, plain(val)) : [], cl = clash.filter(c => c.segment_id === s.id).slice(0, 2); return `<div class="seg" id="s-${s.id}"><span class="num">${s.n}</span><div class="src" data-label="English">${s.label ? `<span class="pill">${esc(s.label)}</span><br>` : ''}${itx(s.body, s.italics)}
      ${g.length ? `<div class="gl"><b>Glossary:</b> ${g.map(x => `${esc(x.en)} → <span dir="auto">${esc(x.tr)}</span>${x.note ? ` <span class="mute">(${esc(x.note)})</span>` : ''}`).join(' · ')}</div>` : ''}${other[s.id] ? `<div class="cmp"><b>${esc(langName(ui.cmp))}:</b> <span dir="auto">${trx(other[s.id])}</span></div>` : ''}${refs.length ? `<div class="gl"><b>Bible quote:</b> ${esc(refs.join(', '))}. ${bible?.name ? `Use the wording of ${bible.link ? `<a href="${esc(bible.link)}" target="_blank" rel="noopener">${esc(bible.name)}</a>` : esc(bible.name)}.` : `No Bible version is chosen for ${esc(langName(lang))} yet.`}</div>` : ''}</div><div data-label="${esc(langName(lang))}">
      ${changed ? `<div class="old"><b>English before:</b> ${esc(x.source_body)}</div>` : ''}
      ${editing ? `<textarea class="${rtl}" dir="auto" data-seg="${s.id}" aria-label="Section ${s.n} in ${esc(langName(lang))}">${esc(val)}</textarea><div class="row" style="margin-top:6px"><button class="btn" data-act="italic" data-v="${s.id}" title="Select words first (Ctrl+I)"><em>Italic</em></button><button class="btn" data-act="suggest" data-v="${s.id}" data-l="${lang}">Similar translations</button></div><div id="sg-${s.id}"></div>`
        : `<div class="src ${rtl}" dir="auto">${x ? trx(x.body) : '<span class="mute">Not translated yet</span>'}</div>`}
      ${s.italics?.length && (editing || val.trim()) && !marked(val).r.length ? `<div class="gl${val.trim() ? ' warn' : ''}"><b>Italics in the English:</b> ${s.italics.map(([a, b]) => `<em>${esc(s.body.slice(a, b).trim())}</em>`).join(', ')}.${editing ? ' Select the same words in your translation and press Italic.' : ' The translation has none.'}</div>` : ''}
      ${miss.length ? `<div class="gl warn"><b>Check the glossary:</b> ${miss.map(k => `"${esc(k.en)}" should be <span dir="auto">${esc(k.tr)}</span>`).join(' · ')}</div>` : ''}
      ${fromRep ? `<div class="gl"><b>Filled in</b> from ${esc(fromRep.title)}, where the same sentence is already translated. Check it, then save.</div>` : ''}
      ${nums.length ? `<div class="gl warn"><b>Check the numbers:</b> ${esc(nums.join(', '))} ${nums.length > 1 ? 'are' : 'is'} in the English but not here.</div>` : ''}
      ${cl.map(c => `<div class="gl warn"><b>The same sentence is translated differently</b> in ${esc(c.title)}: <span dir="auto">${trx(c.other)}</span></div>`).join('')}
      <div class="row seg-tools">${j.id ? `<button class="x" data-act="segComment" data-v="${s.id}" data-n="${s.n}" data-t="${t.id}" data-l="${lang}">Comment on this section</button>` : ''}${vs.length > 1 ? `<button class="x" data-act="history" data-v="${s.id}" data-l="${editing ? 1 : ''}">Earlier versions (${vs.length - 1})</button>` : ''}</div>
      ${sc.map(comment).join('')}</div></div>`; }).join('') || '<p class="mute">This text has no English source text yet.</p>'}
    ${editing && segs.length ? `<div class="row" style="margin-top:14px"><button class="btn" data-act="saveTr" data-v="${t.id}" data-l="${lang}">Save draft</button><button class="btn p" data-act="submitTr" data-v="${t.id}" data-l="${lang}">Send to proofreading</button><span class="mute">Each section saves by itself when you leave it. Ctrl+Enter goes to the next section, Ctrl+S saves, Ctrl+I makes the selected words italic. Italics look like _this_ while you type.</span></div>` : ''}
    ${j.translated_by ? `<p class="mute">Translated by ${esc(pname(j.translated_by))}${['p1', 'p2', 'w1', 'w2'].filter(k => j[k]).map(k => ` · ${{ p1: 'proofread 1', p2: 'proofread 2', w1: 'website check 1', w2: 'website check 2' }[k]} by ${esc(pname(j[k]))}`).join('')}</p>` : ''}</div>
    <div class="card"><h2>Comments on the whole text</h2>${general.map(comment).join('') || '<p class="mute">No comments yet.</p>'}
    <label class="field">Add a comment<input type="text" id="cm" placeholder="Write @Name to notify someone"></label>
    <div class="row acts"><button class="btn" data-act="comment" data-v="${t.id}" data-l="${lang}">Post comment</button>
    ${checking && !block ? `<button class="btn d" data-act="changes" data-v="${j.id}">Ask for changes</button><button class="btn p" data-act="approve" data-v="${j.id}" data-l="${lang}">Approve ${STATUS[j.status].toLowerCase()}</button>` : ''}
    ${can('publish') && j.status === 'approved' ? `<button class="btn p" data-act="publish" data-v="${j.id}">Publish to website</button>` : ''}${can('publish') && j.status === 'live' ? `<button class="btn d" data-act="unpublish" data-v="${j.id}">Take off the website</button>` : ''}
    ${can('assign') && (mine || can('overview')) ? `<button class="btn" data-act="assign" data-v="${t.id}" data-l="${lang}">Assign${j.assignee ? 'ed to ' + esc(pname(j.assignee)) : ''}</button>` : ''}
    ${can('assign') ? `<button class="btn" data-act="toSet" data-v="${t.id}">Add to a set</button>` : ''}
    ${can('tickets') ? `<button class="btn" data-act="newTicket" data-v="${j.id || ''}" data-t="${esc(t.title + ' (' + langName(lang) + ')')}">Open a ticket</button>` : ''}</div>
    ${checking && !block ? '<p class="mute">Ask for changes sends it back with your open section comments. Add a note above if you want to say more.</p>' : ''}</div>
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
    (!motifs.length || !ts.length ? `<div class="card empty"><svg viewBox="0 0 360 120" width="360" aria-hidden="true"><g stroke="#e3ded2">${[30, 60, 90].map(y => `<line x1="110" x2="350" y1="${y}" y2="${y}"/>`).join('')}</g><g fill="#c9cfd8">${[30, 60, 90].map(y => `<rect x="0" y="${y - 5}" width="${70 + y % 40}" height="10" rx="5"/>`).join('')}</g>${[[140, 30, 1], [200, 30, 1], [290, 30, 0], [170, 60, 1], [250, 60, 0], [320, 60, 1], [140, 90, 0], [230, 90, 1]].map(([x, y, on]) => `<circle cx="${x}" cy="${y}" r="8" fill="${on ? '#3a5a40' : '#fff'}" stroke="${on ? '#3a5a40' : '#9b2c2c'}" stroke-width="2"/>`).join('')}</svg><h2>Follow a motif from text to text</h2><p class="mute">A motif is a detail that keeps coming back, such as "the hoopoe brings news" or "the glass floor". Track which texts have it and which leave it out, in the order they were written.</p><ol class="steps-list"><li><b>Add a motif</b> or an alternative tradition.</li><li><b>Add the texts</b> you want to compare.</li><li>Click each cell: <b>present</b>, <b>absent</b>, or not checked. The timeline draws itself.</li></ol>${E ? '<div class="row"><button class="btn p" data-act="addMotif">Add the first motif</button><button class="btn" data-act="addMotifText">Add a text</button></div>' : '<p class="mute">Researchers and admins can add motifs.</p>'}</div>` :
      `<div class="card scroll"><h2>Motifs by text</h2><table><tr><th>Motif</th>${ts.map(t => `<th class="center">${esc(t.title)}<br><span class="mute">${esc(t.composed_label || 'no date yet')}</span>${E ? `<br><button class="x" data-act="dropMotifText" data-v="${t.id}" aria-label="Remove ${esc(t.title)} from the tracker">Remove</button>` : ''}</th>`).join('')}</tr>
      ${motifs.map(m => `<tr><td><b>${esc(m.name)}</b>${kind(m)}${m.notes ? `<br><span class="mute">${esc(m.notes)}</span>` : ''}</td>${ts.map(t => { const v = mk[m.id + '|' + t.id]; return `<td class="center"><button class="mk ${cls(v)}" ${E ? '' : 'disabled'} data-act="mark" data-v="${m.id}" data-l="${t.id}" data-m="${v}" aria-label="${esc(m.name)} in ${esc(t.title)}: ${lab(v)}">${lab(v)}</button></td>`; }).join('')}</tr>`).join('')}</table>
      <p class="mute">Click a cell to go from not checked, to present, to absent, and back.</p></div>
      <div class="card scroll"><h2>Timeline</h2>${undated.length ? `<div class="note">Not on the timeline until they have a composition date: ${undated.map(t => `<a href="#text/${t.id}/${D.myLangs[0] || 'ar'}">${esc(t.title)}</a>`).join(', ')}</div>` : ''}
      ${dated.length ? `<svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:700px" role="img" aria-label="Motifs over time">${motifs.map((m, i) => { const y = 24 + i * 44; return `<text x="0" y="${y + 5}" font-size="14" fill="#1a1f2b">${esc(m.name.length > 36 ? m.name.slice(0, 35) + '…' : m.name)}</text><line x1="${L}" x2="${W - 10}" y1="${y}" y2="${y}" stroke="#e3ded2"/>${dated.filter(t => mk[m.id + '|' + t.id] !== undefined).map(t => { const v = mk[m.id + '|' + t.id]; return `<circle cx="${x(t.composed_year)}" cy="${y}" r="8" fill="${v ? '#3a5a40' : '#fff'}" stroke="${v ? '#3a5a40' : '#9b2c2c'}" stroke-width="2"><title>${esc(t.title)} (${esc(t.composed_label)}): ${lab(v)}</title></circle>`; }).join('')}`; }).join('')}<text x="${x(lo)}" y="${H - 8}" font-size="13" fill="#5d6470" text-anchor="middle">${yearLabel(lo)}</text>${hi > lo ? `<text x="${x(hi)}" y="${H - 8}" font-size="13" fill="#5d6470" text-anchor="middle">${yearLabel(hi)}</text>` : ''}</svg><p class="mute">Filled: present. Outlined in red: absent.</p>` : ''}</div>`);
};

// Hours a time zone is ahead of UTC at a moment (now, unless given), so summer time is always right. 5.5 for India.
const zoneOff = (z, d = new Date()) => { try { return (Date.parse(d.toLocaleString('en-US', { timeZone: z })) - Date.parse(d.toLocaleString('en-US', { timeZone: 'UTC' }))) / 36e5; } catch { return 0; } };
const ZONES = [['America/Los_Angeles', 'Los Angeles'], ['America/New_York', 'New York'], ['America/Sao_Paulo', 'Brazil (São Paulo)'], ['UTC', 'UTC'], ['Europe/London', 'UK, Portugal'], ['Europe/Berlin', 'Central Europe'], ['Africa/Lagos', 'Nigeria'],
  ['Europe/Athens', 'Greece'], ['Africa/Cairo', 'Egypt'], ['Europe/Moscow', 'Moscow'], ['Asia/Riyadh', 'Saudi Arabia, Iraq'], ['Asia/Tehran', 'Iran'], ['Asia/Kabul', 'Afghanistan'], ['Asia/Karachi', 'Pakistan'], ['Asia/Tashkent', 'Uzbekistan'],
  ['Asia/Kolkata', 'India'], ['Asia/Dhaka', 'Bangladesh'], ['Asia/Jakarta', 'Indonesia (Jakarta)'], ['Asia/Singapore', 'Singapore, Malaysia'], ['Asia/Manila', 'Philippines'], ['Asia/Tokyo', 'Japan']];
const myZone = () => D.me.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
// '2027-01-08T14:00' as read on a clock in zone z, as an exact moment; and back again
const fromZone = (local, z) => { const t = Date.parse(local + 'Z'); return new Date(t - zoneOff(z, new Date(t - zoneOff(z, new Date(t)) * 36e5)) * 36e5); };
const inZone = (d, z) => new Date(+d + zoneOff(z, d) * 36e5).toISOString().slice(0, 16);
const dayName = day => new Date(day + 'T00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const hourName = t => { const [h, m] = t.split(':'); return (h % 12 || 12) + (m === '00' ? '' : ':' + m) + (h < 12 ? 'am' : 'pm'); };
// Who a post, meeting or poll is for. Nothing ticked means everyone; the database applies the same rule (is_for).
const isFor = (u, x) => { const r = D.userRoles.filter(y => y.user_id === u); return r.length > 0 && (!x.roles.length || r.some(y => x.roles.includes(y.role))) && (!x.langs.length || D.userLangs.some(y => y.user_id === u && y.level === 'main' && x.langs.includes(y.lang))); };
const forTag = x => x.langs.length || x.roles.length ? ` <span class="pill">For: ${esc([x.langs.map(langName).join(', '), x.roles.map(r => D.roles.find(y => y.key === r)?.name || r).join(', ')].filter(Boolean).join(' · '))}</span>` : '';
const audience = (x = { langs: [], roles: [] }) => `<details class="aud" ${x.langs.length || x.roles.length ? 'open' : ''}><summary><b>Who is it for?</b> <span id="audwho"></span></summary><p class="mute">Tick nothing for everyone. Tick Arabic and Translator for the Arabic translators only.</p>
  <p><b>Languages</b></p>${checks('langs', D.langs.map(l => [l.code, l.name]), x.langs)}<p><b>Roles</b></p>${checks('roles', D.roles.map(r => [r.key, r.name]), x.roles)}</details>`;
const readAudience = fd => { const x = { langs: fd.getAll('langs'), roles: fd.getAll('roles') }; if (!D.profiles.some(u => isFor(u.id, x))) throw Error('Nobody on the team matches that choice'); return x; };
// says who will be told, and keeps up as boxes are ticked
function paintAudience() {
  const f = $('#dlg form'), show = () => { const fd = new FormData(f), x = { langs: fd.getAll('langs'), roles: fd.getAll('roles') }, to = D.profiles.filter(u => isFor(u.id, x));
    $('#audwho').textContent = !x.langs.length && !x.roles.length ? 'Everyone' : to.length ? to.length + (to.length === 1 ? ' person: ' : ' people: ') + to.map(u => u.name).join(', ') : 'Nobody matches'; };
  f.addEventListener('change', show); show();
}
// Free time, a usual week: a column per day and a row per half hour, in the chosen time zone.
// ponytail: zones on a quarter hour (Nepal) are rounded to the nearest half hour
const gridZone = () => ui.zone === 'me' ? myZone() : ui.zone;
const cellBtn = (x, c, r, w, most, name) => `<td><button type="button" class="a${Math.ceil(3 * w.length / most)} ${w.includes(D.uid) ? 'me' : ''}" data-cell="${x}" data-c="${c}" data-r="${r}" title="${esc(name + (w.length ? ': ' + w.map(pname).join(', ') : ''))}" aria-pressed="${w.includes(D.uid)}" aria-label="${esc(name)}: ${w.length} available">${w.length || ''}</button></td>`;
function weekGrid(zone) {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], off = Math.round(zoneOff(zone) * 2), slot = (d, r) => (d * 48 + r - off + 672) % 336, by = {};
  for (const a of D.avail) (by[a.half] ??= []).push(a.user_id);
  const at = r => r === 48 ? 'midnight' : hourName(Math.floor(r / 2) + (r % 2 ? ':30' : ':00')), who = (d, r) => by[slot(d, r)] || [];
  const most = Math.max(1, ...Object.values(by).map(w => w.length)), runs = [];   // shades are relative to the busiest time, so the best times stand out however big the team is
  for (let d = 0; d < 7; d++) for (let r = 0, a = 0; r < 48; r++) { const n = who(d, r).length; if (r === 47 || who(d, r + 1).length !== n) { if (n > 1) runs.push({ n, len: r + 1 - a, s: `${days[d]} ${at(a)} to ${at(r + 1)}` }); a = r + 1; } }
  runs.sort((a, b) => b.n - a.n || b.len - a.len);
  return `<p>${runs.length ? 'Best times: <b>' + runs.slice(0, 3).map(b => `${b.s} (${b.n} people)`).join(', ') + '</b>' : 'No overlap yet.'}</p>
    <table class="av week"><thead><tr><th></th>${days.map(d => `<th>${d}</th>`).join('')}</tr></thead><tbody>${Array.from({ length: 36 }, (_, i) => i + 12).map(r => `<tr class="${r % 2 ? 'half' : ''}"><th>${r % 2 ? '' : at(r)}</th>${days.map((d, c) => cellBtn(slot(c, r), c, r, who(c, r), most, `${d} ${at(r)} to ${at(r + 1)}`)).join('')}</tr>`).join('')}</tbody></table>`;
}
// One date poll: a column per date and a row per box, as they fall in the chosen time zone.
function pollGrid(p, zone) {
  const who = {}, cell = {}, ts = p.slots.map(x => Date.parse(x)).sort((a, b) => a - b), step = Math.min(36e5, ...ts.slice(1).map((x, i) => x - ts[i]).filter(Boolean));
  for (const a of D.pollAnswers) if (a.poll_id === p.id) (who[Date.parse(a.slot)] ??= []).push(a.user_id);
  for (const x of ts) cell[inZone(new Date(x), zone)] = x;
  const keys = Object.keys(cell).sort(), days = [...new Set(keys.map(k => k.slice(0, 10)))], hours = [...new Set(keys.map(k => k.slice(11)))].sort();
  const most = Math.max(1, ...Object.values(who).map(w => w.length)), done = new Set(Object.values(who).flat()), wait = D.profiles.filter(u => !done.has(u.id) && isFor(u.id, p));
  const best = keys.filter(k => who[cell[k]]).sort((a, b) => who[cell[b]].length - who[cell[a]].length).slice(0, 3), A = can('announce'), name = k => dayName(k.slice(0, 10)) + ' ' + hourName(k.slice(11));
  const range = k => name(k) + ' to ' + hourName(inZone(new Date(cell[k] + step), zone).slice(11));
  return `<div class="comment" data-poll="${p.id}"><div class="row between"><h3>${esc(p.title)}${forTag(p)}</h3>${A ? `<button class="x" data-act="dropPoll" data-v="${p.id}">Remove</button>` : ''}</div>
    <p>${best.length ? 'Best times: ' + best.map(k => `<b>${name(k)}</b> (${who[cell[k]].length})${A ? ` <button class="chip" data-act="meeting" data-v="${p.id}" data-l="${cell[k]}">Set this time</button>` : ''}`).join(' ') : 'Nobody has answered yet. Drag over every time you can come.'}</p>
    <div class="scroll"><table class="av poll"><thead><tr><th></th>${days.map(d => `<th>${dayName(d)}</th>`).join('')}</tr></thead><tbody>${hours.map((h, r) => `<tr><th>${hourName(h)}</th>${days.map((d, c) => { const k = d + 'T' + h, x = cell[k]; return x ? cellBtn(x, c, r, who[x] || [], most, range(k)) : '<td></td>'; }).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="mute">${done.size} answered${wait.length ? ' · not yet: ' + esc(wait.map(u => u.name).join(', ')) : ''}</p></div>`;
}
// Dragging over boxes adds or removes them all at once. Saved in the background, so the page never reloads under you.
let paint = null, hold = null, saving = 0, queue1 = Promise.resolve();
const between = (x, a, b) => x >= Math.min(a, b) && x <= Math.max(a, b);
function sweep(to) {
  const a = paint.from.dataset, b = to.dataset; paint.to = to;
  paint.cells = [...paint.table.querySelectorAll('[data-cell]')].filter(x => between(+x.dataset.c, +a.c, +b.c) && between(+x.dataset.r, +a.r, +b.r));
  paint.table.querySelectorAll('.sel').forEach(x => x.classList.remove('sel')); paint.cells.forEach(x => x.classList.add('sel'));
}
function paintStart(b) { paint = { from: b, table: b.closest('table'), add: b.getAttribute('aria-pressed') !== 'true' }; paint.table.classList.toggle('off', !paint.add); sweep(b); }
function paintStop(save) {
  clearTimeout(hold?.t); if (save && hold && !paint) paintStart(hold.b); hold = null;
  if (!paint) return;
  const { cells, add, table } = paint; paint = null;
  table.querySelectorAll('.sel').forEach(x => x.classList.remove('sel'));
  if (save) paintSave(cells, add, table);
}
function paintSave(cells, add, table) {
  const box = table.closest('[data-poll]'), id = +box?.dataset.poll, focus = document.activeElement?.dataset?.cell;
  const xs = cells.map(b => +b.dataset.cell).filter(x => { const has = table.querySelector(`[data-cell="${x}"]`).getAttribute('aria-pressed') === 'true'; return has !== add; });
  if (!xs.length) return;
  const set = new Set(xs), T = box ? 'poll_answers' : 'availability', col = box ? 'slot' : 'half', val = x => box ? new Date(x).toISOString() : x;
  if (box) { D.pollAnswers = D.pollAnswers.filter(a => !(a.poll_id === id && a.user_id === D.uid && set.has(Date.parse(a.slot)))); if (add) D.pollAnswers.push(...xs.map(x => ({ poll_id: id, user_id: D.uid, slot: val(x) }))); }
  else { D.avail = D.avail.filter(a => !(a.user_id === D.uid && set.has(a.half))); if (add) D.avail.push(...xs.map(half => ({ user_id: D.uid, half }))); }
  if (box) { const sc = box.querySelector('.scroll'), [x, y] = [sc.scrollLeft, sc.scrollTop]; box.outerHTML = pollGrid(D.polls.find(p => p.id === id), gridZone()); const n = $(`[data-poll="${id}"] .scroll`); n.scrollLeft = x; n.scrollTop = y; }
  else $('#week').innerHTML = weekGrid(gridZone());
  if (focus) $(box ? `[data-poll="${id}"] [data-cell="${focus}"]` : `#week [data-cell="${focus}"]`)?.focus({ preventScroll: true });
  saving++;
  queue1 = queue1.then(async () => {
    if (add) await q(sb.from(T).upsert(xs.map(x => ({ ...(box ? { poll_id: id } : {}), user_id: D.uid, [col]: val(x) })), { ignoreDuplicates: true }));
    else for (let i = 0; i < xs.length; i += 100) { const del = sb.from(T).delete().eq('user_id', D.uid).in(col, xs.slice(i, i + 100).map(val)); await q(box ? del.eq('poll_id', id) : del); }
    toast('Saved');
  }).catch(e => { toast('That was not saved: ' + e.message, true); setTimeout(go); }).finally(() => saving--);
}
document.addEventListener('pointerdown', e => {
  const b = e.target.closest?.('[data-cell]'); if (!b || e.button) return;
  if (e.pointerType === 'mouse') paintStart(b); else { clearTimeout(hold?.t); hold = { b, t: setTimeout(() => { if (hold) { paintStart(hold.b); navigator.vibrate?.(10); } }, 300) }; }
});
document.addEventListener('pointermove', e => {
  if (!paint) return;
  if (e.pointerType === 'mouse' && !e.buttons) return paintStop(true);
  const c = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-cell]'); if (c && c !== paint.to && paint.table.contains(c)) sweep(c);
});
document.addEventListener('pointerup', () => paintStop(true));
document.addEventListener('pointercancel', () => paintStop(false));   // the finger is scrolling the page instead
document.addEventListener('touchmove', e => { if (paint) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', e => { if (hold || paint) e.preventDefault(); });
document.addEventListener('click', e => { const b = e.target.closest?.('[data-cell]'); if (b && e.detail === 0) { paintStart(b); paintStop(true); } });   // Enter and Space
// A meeting in the person's own calendar app: a file any calendar opens, or a Google Calendar link.
const calTime = t => new Date(t).toISOString().replace(/[-:]|\.\d+/g, ''), calEnd = m => calTime(Date.parse(m.starts_at) + 36e5);
const gcal = m => 'https://calendar.google.com/calendar/render?' + new URLSearchParams({ action: 'TEMPLATE', text: m.title, dates: calTime(m.starts_at) + '/' + calEnd(m), details: m.agenda || '', location: m.link || '' });
const icsText = m => { const t = x => String(x || '').replace(/[\\;,]/g, c => '\\' + c).replace(/\r?\n/g, '\\n'); return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//IQP//Dashboard//EN', 'BEGIN:VEVENT', 'UID:iqp-meeting-' + m.id + '@intertextualquran.com', 'DTSTAMP:' + calTime(Date.now()), 'DTSTART:' + calTime(m.starts_at), 'DTEND:' + calEnd(m), 'SUMMARY:' + t(m.title), 'DESCRIPTION:' + t(m.agenda), 'LOCATION:' + t(m.link), 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'); };
V.team = async () => {
  const [ann, meet, avail, replies, polls, answers] = await Promise.all([q(sb.from('announcements').select('*').order('id', { ascending: false }).limit(50)), q(sb.from('meetings').select('*').gte('starts_at', new Date(Date.now() - 864e5).toISOString()).order('starts_at')), all('availability'), all('meeting_replies'), q(sb.from('date_polls').select('*').eq('closed', false).order('id', { ascending: false })), all('poll_answers')]);
  const past = await q(sb.from('meetings').select('*').lt('starts_at', new Date(Date.now() - 864e5).toISOString()).order('starts_at', { ascending: false }).limit(10));
  D.avail = avail; D.ann = ann; D.meets = [...meet, ...past]; D.polls = polls; D.pollAnswers = answers;
  const zone = ui.zone === 'me' ? myZone() : ui.zone, open = polls.filter(p => p.slots.some(x => Date.parse(x) > Date.now()));
  // Each meeting in your own time and in Singapore time (Mary's), with who said they can come.
  const sgt = d => new Date(d).toLocaleString([], { timeZone: 'Asia/Singapore', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const rsvp = m => { const r = replies.filter(x => x.meeting_id === m.id), mine = r.find(x => x.user_id === D.uid), yes = r.filter(x => x.coming), no = r.filter(x => !x.coming);
    return `<div class="row" style="margin-top:8px"><span class="mute">Can you make it?</span><button class="btn ${mine?.coming === true ? 'p' : ''}" data-act="rsvp" data-v="${m.id}" data-l="1" aria-pressed="${mine?.coming === true}">Available</button><button class="btn ${mine?.coming === false ? 'p' : ''}" data-act="rsvp" data-v="${m.id}" data-l="0" aria-pressed="${mine?.coming === false}">Unavailable</button></div>
      <p class="mute" style="margin:6px 0 0">${yes.length} available${yes.length ? ': ' + esc(yes.map(x => pname(x.user_id)).join(', ')) : ''} · ${no.length} unavailable${no.length ? ': ' + esc(no.map(x => pname(x.user_id)).join(', ')) : ''} · ${D.profiles.filter(u => isFor(u.id, m) && !r.some(x => x.user_id === u.id)).length} not answered</p>`; };
  const link = m => m.link ? `<a class="btn p" href="${esc(m.link)}" target="_blank" rel="noopener noreferrer">Join</a>` : '';
  const row = m => `<div class="comment"><b>${esc(m.title)}</b>${m.series ? ' <span class="pill">Repeats</span>' : ''}${forTag(m)}<br>${esc(new Date(m.starts_at).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }))} <span class="mute">your time · ${esc(sgt(m.starts_at))} Singapore</span>${m.agenda ? '<br><span class="mute" style="white-space:pre-wrap">' + esc(m.agenda) + '</span>' : ''}${notes(m)}
    <div class="row" style="margin-top:8px">${link(m)}<button class="btn" data-act="toCal" data-v="${m.id}">Add to calendar</button><a class="btn" href="${esc(gcal(m))}" target="_blank" rel="noopener noreferrer">Google Calendar</a>${can('announce') ? `<button class="btn" data-act="meeting" data-e="${m.id}">Edit</button><button class="btn d" data-act="dropMeeting" data-v="${m.id}">Cancel meeting</button>` : ''}</div>${rsvp(m)}</div>`;
  const notes = m => m.notes ? `<div class="gl" style="white-space:pre-wrap"><b>Notes:</b> ${esc(m.notes)}</div>` : '';
  return head('Team and meetings', 'Announcements, meetings and availability in one place, shown in your chosen time zone.') +
    `<div class="two"><div class="card"><div class="row between"><h2>Announcements</h2>${can('announce') ? '<button class="btn" data-act="announce">Post</button>' : ''}</div>${ann.map(a => `<div class="comment"><b>${esc(pname(a.author))}</b> <span class="mute">${new Date(a.created_at).toLocaleDateString('en-GB', DMY)}</span>${forTag(a)}<br><span style="white-space:pre-wrap">${esc(a.body)}</span>${can('announce') ? `<br><button class="x" data-act="announce" data-v="${a.id}">Edit</button> <button class="x" data-act="dropAnn" data-v="${a.id}">Remove</button>` : ''}</div>`).join('') || '<p class="mute">Nothing yet.</p>'}</div>
    <div class="card"><div class="row between"><h2>Meetings</h2>${can('announce') ? '<button class="btn" data-act="meeting">Schedule</button>' : ''}</div>${meet.slice(0, 4).map(row).join('') || '<p class="mute">No meetings scheduled. You get a notification when there is one, and reminders a day and an hour before.</p>'}${meet.length > 4 ? `<details><summary>${meet.length - 4} more</summary>${meet.slice(4).map(row).join('')}</details>` : ''}${past.length ? `<details><summary>Earlier meetings</summary>${past.map(m => `<div class="comment"><b>${esc(m.title)}</b> <span class="mute">${new Date(m.starts_at).toLocaleDateString('en-GB', DMY)}</span>${notes(m) || '<br><span class="mute">No notes.</span>'}${can('announce') ? `<br><button class="x" data-act="meeting" data-e="${m.id}">${m.notes ? 'Edit' : 'Add'} notes</button>` : ''}</div>`).join('')}</details>` : ''}</div></div>
    ${prayerCard(true)}
    <div class="card"><div class="row between"><h2>Away dates</h2><button class="btn" data-act="addAway">Add your dates</button></div>${D.away.filter(a => a.to_day >= today()).sort((a, b) => a.from_day.localeCompare(b.from_day)).map(a => `<div class="row between comment"><span><b>${esc(pname(a.user_id))}</b> · ${dmy(a.from_day)} to ${dmy(a.to_day)}${a.note ? ' · <span class="mute">' + esc(a.note) + '</span>' : ''}${awayOn(a.user_id, today()) === a ? ' <span class="pill s-outdated">Away now</span>' : ''}</span>${a.user_id === D.uid ? `<button class="x" data-act="dropAway" data-v="${a.id}">Remove</button>` : ''}</div>`).join('') || '<p class="mute">Nobody has marked time away. People who are away show as such when texts are assigned.</p>'}</div>
    <div class="card"><div class="row between"><h2>When can everyone meet?</h2><label>Time zone <select id="tz"><option value="me" ${ui.zone === 'me' ? 'selected' : ''}>My time (${esc(myZone().split('/').pop().replace(/_/g, ' '))})</option>${ZONES.map(([z, n]) => `<option value="${z}" ${z === ui.zone ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>
    <p class="mute">Hours are in the time zone chosen above. <b>Drag over the boxes when you are free</b>, or click one. Do it again to remove them. On a phone, tap a box, or hold and then drag. A thick border marks yours, and it saves by itself.</p>
    <div class="row between"><h3>Specific dates</h3>${can('announce') ? '<button class="btn" data-act="askDates">Ask about dates</button>' : ''}</div>
    ${open.map(p => pollGrid(p, zone)).join('') || '<p class="mute">Nothing to answer right now.</p>'}
    <h3 style="margin-top:26px">A usual week</h3>
    <p class="mute">The hours you are free in most weeks. Fill it in once. Each box is half an hour, so the box beside 9am is 9 to 9:30 and the one under it is 9:30 to 10.</p>
    <div id="week">${weekGrid(zone)}</div></div>`;
};

// One week in a few lines: what got done, what's late, what's stuck. Saved every Monday 9am Singapore time.
function weekCard(w, title) {
  const job = x => `<a href="#text/${D.jobs.find(j => j.id === x.job)?.text_id}/${x.lang}">${esc(x.title)}</a> · ${esc(langName(x.lang))}`;
  return `<div class="card"><h2>${title}</h2>
    <p><b>${w.sent}</b> sent to proofreading · <b>${w.checks}</b> checks passed · <b>${w.published}</b> published · <b>${w.tickets}</b> new tickets</p>
    ${w.people.length ? `<p><b>Who did the work:</b> ${w.people.map(p => esc(p.name) + ' (' + p.n + ')').join(', ')}</p>` : '<p class="mute">Nobody sent or checked anything.</p>'}
    ${w.late.length ? `<p><b>Late:</b><br>${w.late.map(x => job(x) + ' · due ' + dmy(x.due)).join('<br>')}</p>` : ''}
    ${w.stuck.length ? `<p><b>Not moved for a week or more:</b><br>${w.stuck.map(x => job(x) + ' · ' + esc(STATUS[x.status]) + ', ' + x.days + ' days').join('<br>')}</p>` : ''}
    ${w.quiet.length ? `<p><b>Website languages with nothing happening for two weeks:</b> ${w.quiet.map(l => `<span class="pill">${esc(langName(l))}</span>`).join(' ')}</p>` : ''}</div>`;
}
V.reports = async () => {
  const ul = D.lang[ui.ul] ? ui.ul : (D.langs.find(l => l.on_website) || D.langs[0]).code;
  const bm = /^\d{4}-\d{2}$/.test(ui.bm || '') ? ui.bm : new Date().toISOString().slice(0, 7);
  const [now, past, series, mr, stats] = await Promise.all([q(sb.rpc('week_so_far')), q(sb.from('summaries').select('*').order('week_end', { ascending: false }).limit(12)), q(sb.rpc('progress_series')), q(sb.rpc('month_report', { m: bm + '-01' })), q(sb.rpc('person_stats'))]);
  // Workload: what each person still has on their plate.
  const today = new Date().toISOString().slice(0, 10), in7 = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const load = D.profiles.map(u => { const mine = D.jobs.filter(j => (j.assignee || j.translated_by) === u.id && ['todo', 'translating', 'outdated'].includes(j.status));
    return { u, n: mine.length, soon: mine.filter(j => j.due && j.due >= today && j.due <= in7).length, late: mine.filter(j => j.due && j.due < today).length, checks: D.jobs.filter(j => ['pr1', 'pr2', 'web1', 'web2'].includes(j.status) && j.translated_by !== u.id && D.userLangs.some(x => x.user_id === u.id && x.lang === j.lang && x.level === 'main') && D.userRoles.some(r => r.user_id === u.id && D.rolePerms.some(p => p.role === r.role && p.perm === 'proofread')) && !D.userRoles.some(r => r.user_id === u.id && ['admin', 'head', 'ancient'].includes(r.role))).length }; })
    .filter(x => x.n + x.checks).sort((a, b) => b.n + b.checks - a.n - a.checks);
  // Progress toward the goal: texts that passed every check, in the website languages, week by week.
  const site = D.langs.filter(l => l.on_website).map(l => l.code), total = D.translatable.length * site.length, ready = D.jobs.filter(j => site.includes(j.lang) && ['approved', 'live'].includes(j.status)).length;
  const goalT = +new Date(D.goal.date), nowT = Date.now(), wk = 7 * 864e5, logged = series.reduce((a, x) => a + x.ready, 0);
  let acc = ready - logged; const pts = series.map(x => [+new Date(x.week), acc += x.ready]);
  const t0 = Math.min(pts[0]?.[0] ?? nowT, nowT - 8 * wk), t1 = Math.max(goalT, nowT + wk), W = 900, H = 240, px = t => 50 + (t - t0) / (t1 - t0) * (W - 70), py = v => H - 30 - (total ? v / total : 0) * (H - 50);
  const line = [[t0, ready - logged], ...pts, [nowT, ready]].map(([t, v]) => px(t).toFixed(1) + ',' + py(v).toFixed(1)).join(' ');
  const last4 = series.filter(x => +new Date(x.week) > nowT - 4 * wk).reduce((a, x) => a + x.ready, 0) / 4, need = goalT > nowT ? (total - ready) / ((goalT - nowT) / wk) : 0;
  const mon = t => new Date(t).toLocaleDateString([], { month: 'short', year: 'numeric' });
  const done = D.jobs.filter(j => ['approved', 'live'].includes(j.status)), liveLangs = [...new Set(D.jobs.filter(j => j.status === 'live').map(j => j.lang))];
  const board = [`Intertextual Qur'an Project: translation report, ${new Date(bm + '-01').toLocaleDateString([], { month: 'long', year: 'numeric' })}`, '',
    `Translations sent to proofreading: ${mr.sent}`, `Checks passed: ${mr.checks}`, `Published to the website: ${mr.published}`,
    `Work by language: ${Object.entries(mr.by_lang).sort((a, b) => b[1] - a[1]).map(([l, n]) => langName(l) + ' ' + n).join(', ') || 'none this month'}`,
    `People active: ${mr.active}`, `Tickets opened: ${mr.tickets_opened} (open now: ${mr.tickets_open})`, '',
    `Overall today: ${ready} of ${total} texts ready in the ${site.length} website languages (${total ? Math.round(ready / total * 100) : 0}%).`,
    `Languages with something published: ${liveLangs.map(langName).join(', ') || 'none yet'}.`].join('\n');
  const names = (l, ks) => [...new Set(done.filter(j => j.lang === l).flatMap(j => ks.map(k => j[k])).filter(Boolean).map(pname))].sort().join(', ');
  const credits = [...new Set(done.map(j => j.lang))].map(l => `${langName(l)}\nTranslation: ${names(l, ['translated_by']) || 'not recorded'}\nProofreading: ${names(l, ['p1', 'p2', 'w1', 'w2']) || 'not recorded'}`).join('\n\n');
  const st = Object.fromEntries(stats.map(x => [x.person, x])), js = D.jobs, n = (k, u) => js.filter(j => j[k] === u && (k !== 'translated_by' || rank(j.status) >= rank('pr1'))).length;
  const ppl = D.profiles.map(u => ({ u, a: n('translated_by', u.id), b: n('p1', u.id) + n('p2', u.id), c: n('w1', u.id) + n('w2', u.id) })).filter(x => x.a + x.b + x.c || st[x.u.id]).sort((x, y) => y.a + y.b + y.c - x.a - x.b - x.c);
  const ls = visibleLangs();
  const tops = D.topics.slice().sort((a, b) => a.position - b.position).map(tp => {
    const ts = [...new Set(D.fps.filter(f => f.topic_id === tp.id).flatMap(f => fpTexts(f.id).map(x => x.text_id)))].filter(id => D.segCount[id]);
    const done = ts.length * ls.length ? ts.reduce((a, id) => a + ls.filter(l => rank(jobOf(id, l).status) >= rank('pr1')).length, 0) / (ts.length * ls.length) : 0;
    return { tp, ts: ts.length, done, full: ls.filter(l => ts.length && ts.every(id => rank(jobOf(id, l).status) >= rank('pr1'))).length };
  });
  const idle = ls.filter(l => !D.jobs.some(j => j.lang === l) && !D.fps.some(f => (f.legacy || {})[l]));
  const overdue = D.jobs.filter(j => j.due && j.due < new Date().toISOString().slice(0, 10) && rank(j.status) < rank('approved'));
  return head('Reports', 'Who did what, how far each topic is, and where help is needed.') + weekCard(now, 'The last 7 days') +
    `<div class="card scroll"><h2>Progress toward the goal</h2><p><b>${ready}</b> of <b>${total}</b> texts are ready in the website languages (${total ? Math.round(ready / total * 100) : 0}%). Over the last 4 weeks: <b>${last4.toFixed(1)}</b> a week. To reach the goal by ${esc(mon(goalT))}: <b>${need.toFixed(0)}</b> a week.</p>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:600px" role="img" aria-label="Texts ready over time, against the pace needed for the goal"><line x1="50" x2="${W - 20}" y1="${py(0)}" y2="${py(0)}" stroke="#e3ded2"/><line x1="50" x2="${W - 20}" y1="${py(total)}" y2="${py(total)}" stroke="#e3ded2"/>
    <text x="44" y="${py(0) + 4}" font-size="12" fill="#5d6470" text-anchor="end">0</text><text x="44" y="${py(total) + 4}" font-size="12" fill="#5d6470" text-anchor="end">${total}</text>
    <line x1="${px(nowT)}" y1="${py(ready)}" x2="${px(goalT)}" y2="${py(total)}" stroke="#a6854a" stroke-width="2" stroke-dasharray="6 5"/><polyline points="${line}" fill="none" stroke="#3a5a40" stroke-width="3"/><circle cx="${px(nowT)}" cy="${py(ready)}" r="5" fill="#3a5a40"/>
    <text x="${px(t0)}" y="${H - 8}" font-size="12" fill="#5d6470">${esc(mon(t0))}</text><text x="${px(nowT)}" y="${H - 8}" font-size="12" fill="#1a1f2b" text-anchor="middle">Today</text><text x="${px(goalT)}" y="${H - 8}" font-size="12" fill="#5d6470" text-anchor="end">Goal: ${esc(mon(goalT))}</text></svg>
    <p class="mute"><span style="color:#3a5a40">━</span> ready so far · <span style="color:#7d6230">┅</span> the pace needed from today</p></div>
    <div class="two"><div class="card"><div class="row between"><h2>Board report</h2><label>Month <input type="month" id="bm" value="${bm}"></label></div><textarea id="board" readonly style="min-height:230px;width:100%">${esc(board)}</textarea><button class="btn" data-act="copy" data-v="#board" style="margin-top:8px">Copy</button></div>
    <div class="card"><h2>Credits for the website</h2><p class="mute">Everyone who translated or checked a text that is ready or published.</p><textarea id="credits" readonly style="min-height:190px;width:100%">${esc(credits || 'Nothing is ready yet, so there is nobody to credit yet.')}</textarea><button class="btn" data-act="copy" data-v="#credits" style="margin-top:8px">Copy</button></div></div>
    <div class="card"><div class="row between"><h2>Update for churches and supporters</h2><label>Language <select id="ul">${D.langs.map(l => `<option value="${l.code}" ${l.code === ul ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label></div><textarea id="lupd" readonly style="min-height:230px;width:100%">${esc(languageUpdate(ul))}</textarea><button class="btn" data-act="copy" data-v="#lupd" style="margin-top:8px">Copy</button></div>
    <div class="card scroll"><h2>Workload</h2>${load.length ? `<table><tr><th>Name</th><th>Texts to translate</th><th>Due in 7 days</th><th>Late</th><th>Checks waiting in their languages</th></tr>${load.map(x => `<tr><td><b>${esc(x.u.name)}</b></td><td>${x.n}</td><td>${x.soon}</td><td>${x.late ? `<span class="pill s-outdated">${x.late}</span>` : 0}</td><td>${x.checks}</td></tr>`).join('')}</table>` : '<p class="mute">Nobody has open work right now.</p>'}</div>` +
    (past.length ? `<details class="card"><summary>Earlier weekly summaries</summary>${past.map(p => weekCard(p.data, 'Week to ' + new Date(p.week_end).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' }))).join('')}</details>` : '') +
    `<div class="two"><div class="card"><h2>Languages with nothing started</h2><p>${idle.map(l => `<span class="pill">${esc(langName(l))}</span>`).join(' ') || 'None. Every language has started.'}</p></div>
    <div class="card"><h2>Overdue</h2>${overdue.map(j => `<div class="comment"><a href="#text/${j.text_id}/${j.lang}">${esc(D.text[j.text_id]?.title)}</a> · ${esc(langName(j.lang))} · due ${dmy(j.due)} · ${j.assignee ? esc(pname(j.assignee)) : 'unassigned'}</div>`).join('') || '<p class="mute">Nothing overdue.</p>'}</div></div>
    <div class="card scroll"><h2>By topic</h2><table><tr><th>Topic</th><th>Texts to translate</th><th>Translated</th><th></th><th>Fully translated in</th></tr>${tops.map(x => `<tr><td><b>${esc(topicName(x.tp))}</b></td><td>${x.ts}</td><td><div class="bar"><i style="width:${x.done * 100}%;background:var(--brand)"></i></div></td><td>${Math.round(x.done * 100)}%</td><td>${x.full} of ${ls.length} languages</td></tr>`).join('')}</table></div>
    <div class="card scroll"><h2>By person</h2><table><tr><th>Name</th><th>Sentences translated</th><th>This month</th><th>Texts translated</th><th>Proofreads</th><th>Website checks</th></tr>${ppl.map(x => `<tr><td><b>${esc(x.u.name)}</b></td><td>${st[x.u.id]?.sentences || 0}</td><td>${st[x.u.id]?.this_month || 0}</td><td>${x.a}</td><td>${x.b}</td><td>${x.c}</td></tr>`).join('') || '<tr><td colspan="6" class="mute">Nothing done in the dashboard yet.</td></tr>'}</table></div>`;
};

V.log = async () => {
  const [rows, bad] = await Promise.all([q(sb.from('activity').select('*').order('id', { ascending: false }).limit(300)), can('accounts') ? q(sb.from('client_errors').select('*').order('id', { ascending: false }).limit(30)) : []]);
  return head('Activity log', 'Every step in the workflow, with who did it and when.') + (bad.length ? `<details class="card"><summary>Pages that broke for someone <span class="mute">${bad.length}</span></summary>${bad.map(x => `<div class="comment"><b>${esc(pname(x.user_id))}</b> · ${esc(x.page)} · <span class="mute">${new Date(x.created_at).toLocaleString()}</span><br><span class="mute">${esc(x.message.slice(0, 200))}</span></div>`).join('')}</details>` : '') + `<div class="card">${logRows(rows)}</div>`;
};

V.people = async () => {
  const R = can('roles'), A = can('accounts'), two = A ? new Set(await q(sb.rpc('second_step_people'))) : new Set();
  const rolesOf = id => D.userRoles.filter(r => r.user_id === id).map(r => D.roles.find(x => x.key === r.role)?.name || r.role);
  const langsOf = id => {
    const mine = D.userLangs.filter(r => r.user_id === id), main = mine.filter(r => r.level === 'main').map(r => r.lang), maybe = mine.filter(r => r.level === 'possible').map(r => langName(r.lang) + ' (possibly)');
    return [main.length === D.langs.length ? 'All' : main.map(langName).join(', '), ...maybe].filter(Boolean).join(', ') || 'None';
  };
  const permOn = (r, p) => D.rolePerms.some(x => x.role === r && x.perm === p);
  return head('People and roles', 'Each person sees only what their roles and languages allow.') +
    `<div class="card scroll"><div class="row between"><h2>People</h2><div class="row">${can('languages') ? '<button class="btn" data-act="addLang">Add language</button>' : ''}${A ? '<button class="btn p" data-act="addPerson">Create account</button>' : ''}</div></div>
    <table><tr><th>Name</th><th>Roles</th><th>Languages</th><th></th></tr>${D.profiles.map(u => `<tr><td><b>${esc(u.name)}</b> <span class="mute">${esc(u.initials)}</span>${two.has(u.id) ? ' <span class="pill s-live">Two-step on</span>' : ''}${A && !u.own_password ? ' <span class="pill">Password not changed yet</span>' : ''}</td><td>${esc(rolesOf(u.id).join(', ')) || '<span class="pill s-outdated">No access</span>'}</td><td>${esc(langsOf(u.id))}</td><td><div class="row">${can('people') && u.id !== D.uid ? `<button class="btn" data-act="person" data-v="${u.id}">Edit</button>` : ''}${A ? `<button class="btn" data-act="setPassword" data-v="${u.id}">Set password</button>` : ''}${A && two.has(u.id) && u.id !== D.uid ? `<button class="btn" data-act="resetMfa" data-v="${u.id}">Reset two-step</button>` : ''}${A && u.id !== D.uid && rolesOf(u.id).length ? `<button class="btn d" data-act="removeAccess" data-v="${u.id}">Remove access</button>` : ''}</div></td></tr>`).join('')}</table>
    <p class="mute">${A ? 'Only admins can create accounts and set passwords. Project addresses only (@intertextualquran.com).' : 'New accounts and passwords: ask Mary, Abd or Sharu.'}</p></div>
    <div class="card scroll"><div class="row between"><h2>What each role can do</h2>${R ? '<button class="btn" data-act="addRole">Create role</button>' : ''}</div>
    <table><tr><th>Permission</th>${D.roles.map(r => `<th class="center">${esc(r.name)}</th>`).join('')}</tr>${Object.entries(PERMS).map(([p, n]) => `<tr><td>${n}</td>${D.roles.map(r => `<td class="center"><input type="checkbox" data-perm="${p}" data-r="${esc(r.key)}" ${permOn(r.key, p) ? 'checked' : ''} ${R && r.key !== 'admin' ? '' : 'disabled'} aria-label="${esc(r.name)}: ${n}"></td>`).join('')}</tr>`).join('')}</table>
    <p class="mute">${R ? 'Tick or untick a box and that role changes straight away. The Admin role always has everything.' : 'Only an admin can change these.'}</p></div>`;
};

const snip = (text, term) => { const t = String(text), i = t.toLowerCase().indexOf(term.toLowerCase()), a = Math.max(0, i - 70), b = Math.min(t.length, i + term.length + 90);
  return i < 0 ? esc(t.slice(0, 160)) : (a ? '…' : '') + esc(t.slice(a, i)) + '<mark>' + esc(t.slice(i, i + term.length)) + '</mark>' + esc(t.slice(i + term.length, b)) + (b < t.length ? '…' : ''); };
V.mine = async () => {
  const me = D.uid, T = ['todo', 'translating', 'outdated'];
  const mineT = D.jobs.filter(j => T.includes(j.status) && (j.assignee === me || (!j.assignee && j.translated_by === me && j.status !== 'todo'))).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
  const free = can('translate') ? queue('translate').filter(x => !x.j.assignee && !inExcel(x.j)) : [];
  const checks = can('proofread') ? queue('proofread') : [], sent = D.jobs.filter(j => j.translated_by === me && ['pr1', 'pr2', 'web1', 'web2'].includes(j.status));
  const done = D.jobs.filter(j => [j.translated_by, j.p1, j.p2, j.w1, j.w2].includes(me) && rank(j.status) >= rank('pr1')).length;
  const tickets = can('tickets') ? await q(sb.from('tickets').select('id,title,status').eq('assignee', me).neq('status', 'done')) : [];
  const away = awayOn(me, today()), row = j => `<div class="row between comment"><span><a href="#text/${j.text_id}/${j.lang}">${esc(D.text[j.text_id]?.title)}</a> · ${esc(langName(j.lang))}</span><span class="row">${pill(j.status)}${j.due ? `<span class="${j.due < today() ? 'pill s-outdated' : 'mute'}">due ${dmy(j.due)}</span>` : ''}</span></div>`;
  const card = (h, rows, empty, more = '') => `<div class="card"><h2>${h} <span class="mute">${rows.length}</span></h2>${rows.slice(0, 15).map(row).join('') || `<p class="mute">${empty}</p>`}${rows.length > 15 ? `<p class="mute">And ${rows.length - 15} more. ${more}</p>` : ''}</div>`;
  return head('My work', `Hello ${esc(D.me.name)}. Everything that is waiting for you, in one place.`) +
    (away ? `<div class="note">You are marked as away until ${dmy(away.to_day)}.</div>` : '') + prayerCard(false) +
    (can('translate') ? card('To translate', mineT, 'Nothing is assigned to you yet.') : '') +
    (can('translate') && !mineT.length && free.length ? `<div class="card"><h2>Pick your first text</h2><p class="mute">Nobody has these yet. Take one and it is yours, so nobody else translates it at the same time.</p>${free.slice(0, 5).map(({ t, l, j }) => `<div class="row between comment"><span><a href="#text/${t.id}/${l}">${esc(t.title)}</a> · ${esc(langName(l))} · <span class="mute">${D.segCount[t.id]} sections</span></span>${claimBtn(j)}</div>`).join('')}<p class="mute"><a href="#translate">See all ${free.length} under Translate</a></p></div>` : '') +
    (can('proofread') ? card('Waiting for your check', checks.map(x => x.j), 'Nothing is waiting for you.', 'See them all under <a href="#proofread">Proofread</a>.') : '') +
    (can('translate') ? card('Sent on, being checked', sent, 'Nothing of yours is being checked right now.') : '') +
    (tickets.length ? `<div class="card"><h2>Your tickets <span class="mute">${tickets.length}</span></h2>${tickets.map(k => `<div class="comment"><a href="#ticket/${k.id}">${esc(k.title)}</a> · ${TSTAT[k.status]}</div>`).join('')}</div>` : '') +
    `<p class="mute">So far you have translated or checked ${done} text${done === 1 ? '' : 's'} here. Thank you.</p>`;
};
V.sheet = async () => {
  const edits = await q(sb.from('english_edits').select('*').order('id', { ascending: false }).limit(300)), r = D.sheetReport, E = can('english');
  return head('Sheet check', 'What to fix in the spreadsheet, and what was changed here that the spreadsheet does not have yet.') +
    `<div class="card scroll"><div class="row between"><h2>To fix in the spreadsheet ${r ? `<span class="mute">${r.items.length}</span>` : ''}</h2>${r?.items.length ? '<button class="btn" data-act="sheetCsv">Download the list for Excel</button>' : ''}</div>${!r ? '<p class="mute">This fills in the next time the spreadsheet is brought in.</p>' : `<p class="mute">From the spreadsheet brought in on ${new Date(r.at).toLocaleString()}.</p>${r.items.length ? `<div class="row" style="margin-bottom:10px">${[['no source text', 'No source text'], ['no composition date', 'No date'], ['quotation mark', 'Quotation marks'], ['bracket', 'Brackets'], ['different copies', 'Rows differ'], ['probably', 'Likely typos']].map(([k, l]) => [k, l, r.items.filter(x => x.problem.toLowerCase().includes(k)).length]).filter(x => x[2]).map(([k, l, n]) => `<button class="chip" data-act="fillq" data-v="${k}">${l} <b>${n}</b></button>`).join('')}<button class="chip" data-act="fillq" data-v="">All</button></div><input type="text" id="q" placeholder="Search" aria-label="Search the list" style="margin-bottom:10px"><table><tr><th>Sheet</th><th>Cell</th><th>Text</th><th>What to look at</th></tr>${r.items.map(x => `<tr data-s="${esc((x.sheet + ' ' + x.title + ' ' + x.problem).toLowerCase())}"><td>${esc(x.sheet)}</td><td><b>${esc(x.cell)}</b></td><td>${esc(x.title)}</td><td>${esc(x.problem)}</td></tr>`).join('')}</table>` : '<p>Nothing to fix. 🎉</p>'}`}</div>
    <div class="card scroll"><h2>English changed in the dashboard <span class="mute">${edits.filter(e => !e.copied).length} not copied yet</span></h2><p class="mute">The spreadsheet stays the master copy. Copy each change into it, then tick it off, because the sync leaves a text changed here alone until every change to it is ticked.</p>
    ${edits.length ? `<table><tr><th>Text</th><th>Section</th><th>Change</th><th>Who</th><th>Copied</th></tr>${edits.map(e => `<tr class="${e.copied ? 'mute' : ''}"><td><a href="#text/${e.text_id}/${D.myLangs[0] || 'ar'}">${esc(D.text[e.text_id]?.title || 'A deleted text')}</a></td><td>${e.n}</td><td>${e.old_body == null ? '<b>Added:</b> ' + esc(e.new_body) : e.new_body == null ? '<b>Removed:</b> ' + esc(e.old_body) : diff(e.old_body, e.new_body)}</td><td>${esc(pname(e.author))}<br><span class="mute">${new Date(e.created_at).toLocaleDateString('en-GB', DMY)}</span></td><td class="center"><input type="checkbox" data-copied="${e.id}" ${e.copied ? 'checked' : ''} ${E ? '' : 'disabled'} aria-label="Copied into the spreadsheet"></td></tr>`).join('')}</table>` : '<p class="mute">Nobody has changed the English here.</p>'}</div>`;
};
// ---------- the control room: what came in from the spreadsheet, what goes out, and who has what ----------
const PICK = new Set();   // texts ticked to be sent out; kept while the page refreshes
const translatorsOf = l => D.profiles.filter(p => D.userLangs.some(x => x.user_id === p.id && x.lang === l && x.level === 'main') && hasPerm(p.id, 'translate'));
const hasPerm = (u, perm) => D.userRoles.some(r => r.user_id === u && D.rolePerms.some(p => p.role === r.role && p.perm === perm));
const nOf = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);
const agoText = t => { const m = Math.round((Date.now() - new Date(t)) / 6e4); return m < 1 ? 'just now' : m < 60 ? nOf(m, 'minute') + ' ago' : m < 1440 ? nOf(Math.round(m / 60), 'hour') + ' ago' : 'on ' + new Date(t).toLocaleString(); };
// Who could do the next check on this text: not its translator, and not whoever did the check before.
const canCheck = j => D.profiles.filter(p => hasPerm(p.id, 'proofread') && p.id !== j.translated_by && !(j.status === 'pr2' && p.id === j.p1) && !(j.status === 'web2' && p.id === j.w1) && D.userLangs.some(x => x.user_id === p.id && x.lang === j.lang && x.level === 'main'));
const pickLabel = () => { const b = $('#sendout'); if (b) { b.disabled = !PICK.size; b.textContent = PICK.size ? `Send out ${nOf(PICK.size, 'text')}` : 'Send out'; } };
V.control = async () => {
  const [state, syncs] = await Promise.all([q(sb.from('sheet_sync_state').select('*').maybeSingle()), q(sb.from('sheet_syncs').select('*').order('id', { ascending: false }).limit(20))]);
  // 1. the spreadsheet
  const st = state || {}, CH = [['added', 'new text'], ['changed', 'text with changed English', 'texts with changed English'], ['renamed', 'renamed text'], ['gone', 'text no longer in the sheet', 'texts no longer in the sheet'], ['back', 'text back in the sheet', 'texts back in the sheet'], ['kept_edits', 'text left alone, because its English was edited here', 'texts left alone, because their English was edited here'], ['fps_new', 'new focus point'], ['fps_gone', 'focus point removed', 'focus points removed']];
  const item = x => typeof x === 'string' ? esc(x) : D.text[x.id] ? `<a href="#text/${x.id}/${D.myLangs[0] || 'ar'}">${esc(x.title)}</a>${x.was ? ` <span class="mute">(was ${esc(x.was)})</span>` : ''}` : esc(x.title);
  const sync = s => { const parts = CH.filter(([k]) => s.changes[k]?.length); return `<details class="comment"><summary><span class="pill ${s.status === 'ok' ? 's-live' : 's-outdated'}">${{ ok: 'Loaded', held: 'Stopped', failed: 'Failed' }[s.status]}</span> ${new Date(s.at).toLocaleString()} · ${esc(s.message) || parts.map(([k, a, b]) => nOf(s.changes[k].length, a, b)).join(', ')}</summary>${parts.map(([k, a, b]) => `<p><b>${nOf(s.changes[k].length, a, b)}</b><br>${s.changes[k].map(item).join('<br>')}</p>`).join('') || '<p class="mute">Nothing was loaded.</p>'}</details>`; };
  const off = st.checked_at && Date.now() - new Date(st.checked_at) > 3 * 36e5;
  const sheet = `<div class="card"><div class="row between"><h2>From the spreadsheet</h2><button class="btn" data-act="syncNow" ${st.wanted_at || !st.checked_at ? 'disabled' : ''}>${st.wanted_at ? 'Syncing, about a minute' : 'Sync now'}</button></div>
    ${!st.checked_at ? '<p class="mute">The automatic sync is not connected yet.</p>' : `<p class="mute">Read every hour. Last time: ${agoText(st.checked_at)}.</p>`}
    ${off ? '<div class="note"><b>The sync has stopped.</b> The spreadsheet has not been read for more than three hours, so new texts are not coming in.</div>' : ''}
    ${st.problem ? `<div class="note"><b>The spreadsheet was not loaded.</b> ${esc(st.problem)} Nothing here was changed.${syncs[0]?.status === 'held' ? '<br>If this is right, load it anyway. If not, fix the sheet and it loads by itself.<br><button class="btn" data-act="syncAnyway" style="margin-top:8px">Load it anyway</button>' : ''}</div>` : ''}
    ${syncs.slice(0, 4).map(sync).join('') + (syncs.length > 4 ? `<details class="comment"><summary>Earlier</summary>${syncs.slice(4).map(sync).join('')}</details>` : '') || '<p class="mute">Nothing has changed in the spreadsheet since the sync was connected.</p>'}</div>`;
  // 2. waiting to be sent out
  const teams = D.langs.filter(l => translatorsOf(l.code).some(p => !hasPerm(p.id, 'accounts'))), lang = D.lang[ui.cl] ? ui.cl : (teams[0] || D.langs[0]).code, kind = ui.ck === 'site' ? 'site' : 'source';
  const heldIn = l => D.translatable.filter(t => t.kind === kind && !t.left_sheet_at && !jobOf(t.id, l).sent_at);
  const topicOf = t => t.kind === 'site' ? 'Website wording' : [...new Set(textFps(t.id).map(x => D.topic[x.fp?.topic_id]?.name).filter(Boolean))].join(', ') || 'No focus point';
  const held = heldIn(lang).sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '') || a.id - b.id), ids = new Set(held.map(t => t.id)), week = new Date(Date.now() - 7 * 864e5).toISOString();
  for (const id of PICK) if (!ids.has(id)) PICK.delete(id);
  const noEnglish = D.texts.filter(t => t.kind === 'source' && !D.segCount[t.id]).length;
  const out = `<div class="card"><div class="row between sendbar"><h2>Waiting to be sent out <span class="mute">${held.length}</span></h2><button class="btn p" id="sendout" data-act="sendOut" data-l="${lang}" ${PICK.size ? '' : 'disabled'}>${PICK.size ? 'Send out ' + nOf(PICK.size, 'text') : 'Send out'}</button></div>
    <p class="mute">Translators see a text only after you send it out. Check it first, tick it, then choose who gets it.</p>
    <div class="row" style="margin-bottom:10px"><label>Language <select id="cl">${[['With translators', teams], ['No translator yet', D.langs.filter(l => !teams.includes(l))]].map(([g, ls]) => ls.length ? `<optgroup label="${g}">${ls.map(l => `<option value="${l.code}" ${l.code === lang ? 'selected' : ''}>${esc(l.name)} (${heldIn(l.code).length})</option>`).join('')}</optgroup>` : '').join('')}</select></label>
      <label>Show <select id="ck"><option value="source">Texts</option><option value="site" ${kind === 'site' ? 'selected' : ''}>Website wording</option></select></label>${held.length ? '<input type="text" id="q" placeholder="Search by title or topic" aria-label="Search the texts waiting to be sent out">' : ''}</div>
    ${held.length ? `<table data-stack="1"><tr><th><input type="checkbox" id="pickall" aria-label="Tick all texts in the list"></th><th>Text</th><th>Topic</th><th>Sections</th></tr>${held.map(t => `<tr data-s="${esc((t.title + ' ' + topicOf(t)).toLowerCase())}"><td><input type="checkbox" data-pick="${t.id}" ${PICK.has(t.id) ? 'checked' : ''} aria-label="${esc(t.title)}"></td><td><div><a href="#text/${t.id}/${lang}">${esc(t.title)}</a>${t.created_at > week ? ' <span class="pill s-live">New</span>' : ''}${inExcel(jobOf(t.id, lang)) ? ' <span class="pill">Done in the old Excel</span>' : ''}</div></td><td class="mute">${esc(topicOf(t))}</td><td>${D.segCount[t.id]}</td></tr>`).join('')}</table>` : `<p>Everything is sent out in ${esc(langName(lang))}.</p>`}
    ${kind === 'source' && noEnglish ? `<p class="mute">${nOf(noEnglish, 'more text has', 'more texts have')} no English in the sheet yet, so there is nothing to send.</p>` : ''}</div>`;
  // 3. who has what
  const js = D.jobs.filter(j => D.text[j.text_id]), T = ['translating', 'outdated'], C = ['pr1', 'pr2', 'web1', 'web2'], now = today();
  const person = p => { const ls = D.userLangs.filter(x => x.user_id === p.id && x.level === 'main').map(x => x.lang), todo = js.filter(j => j.assignee === p.id && j.sent_at && j.status === 'todo'), doing = js.filter(j => T.includes(j.status) && (j.assignee || j.translated_by) === p.id), chk = js.filter(j => C.includes(j.status) && j.translated_by === p.id), done = js.filter(j => ['approved', 'live'].includes(j.status) && j.translated_by === p.id), late = [...todo, ...doing].filter(j => j.due && j.due < now);
    return { p, ls, todo, doing, chk, done, late, n: todo.length + doing.length }; };
  const ppl = D.profiles.filter(p => hasPerm(p.id, 'translate') && !hasPerm(p.id, 'accounts') || js.some(j => j.assignee === p.id)).map(person).sort((a, b) => b.late.length - a.late.length || b.n - a.n || a.p.name.localeCompare(b.p.name));
  const line = j => `<div class="row between"><span><a href="#text/${j.text_id}/${j.lang}">${esc(D.text[j.text_id].title)}</a> · ${esc(langName(j.lang))}</span><span class="row">${pill(j.status)}${j.due ? `<span class="${j.due < now ? 'pill s-outdated' : 'mute'}">due ${dmy(j.due)}</span>` : ''}${j.status === 'todo' ? `<button class="x" data-act="holdBack" data-v="${j.id}">Take back</button>` : ''}</span></div>`;
  const who = `<div class="card"><h2>Who has what</h2>${ppl.map(x => `<details class="comment"><summary><b>${esc(x.p.name)}</b> <span class="mute">${x.ls.length === D.langs.length ? 'All languages' : esc(x.ls.map(langName).join(', '))}</span> ${awayOn(x.p.id, now) ? '<span class="pill">Away</span>' : ''} ${x.late.length ? `<span class="pill s-outdated">${x.late.length} late</span>` : ''} ${x.n ? `${x.todo.length} to start · ${x.doing.length} in progress` : '<span class="pill">Nothing to do</span>'}${x.chk.length ? ` · ${x.chk.length} being checked` : ''}${x.done.length ? ` · ${x.done.length} finished` : ''}</summary>${[...x.late, ...[...x.doing, ...x.todo].filter(j => !x.late.includes(j)), ...x.chk].slice(0, 40).map(line).join('') || '<p class="mute">No texts at the moment.</p>'}</details>`).join('') || '<p class="mute">No translators yet. Add them under People and roles.</p>'}</div>`;
  // 4. needs you
  const old = new Date(Date.now() - 7 * 864e5).toISOString(), free = js.filter(j => j.sent_at && !j.assignee && j.status === 'todo' && j.sent_at < old), ready = js.filter(j => j.status === 'approved'), stuck = js.filter(j => [...T, ...C].includes(j.status) && j.updated_at < old), nobody = js.filter(j => C.includes(j.status) && !canCheck(j).length), lateAll = js.filter(j => j.due && j.due < now && WORK.includes(j.status));
  const need = [[nobody, 'Nobody can do the next check', 'The language needs one more proofreader who did not translate or check it.'], [lateAll, 'Past the due date', ''], [stuck, 'No change for a week', ''], [free, 'Sent out a week ago, and nobody has taken it', ''], [ready, 'Passed every check, ready to publish', '<a href="#publish">Open Publish</a>']].filter(x => x[0].length);
  const needs = `<div class="card"><h2>Needs you</h2>${need.map(([xs, h, more]) => `<details class="comment"><summary><b>${xs.length}</b> ${h}</summary>${more ? `<p class="mute">${more}</p>` : ''}${xs.slice(0, 30).map(line).join('')}${xs.length > 30 ? `<p class="mute">And ${xs.length - 30} more.</p>` : ''}</details>`).join('') || '<p class="mute">Nothing is stuck, late or waiting for you.</p>'}</div>`;
  return head('Control room', 'What came in from the spreadsheet, what goes out to the team, and who is working on what. Only admins see this page.') + sheet + needs + out + who;
};
// ---------- the team map, the timeline, connections, the meeting page, and the cards that go with them ----------
const STAR = 'M0-11 3.2-3.4 11-3.4 4.6 1.3 6.8 9 0 4.4-6.8 9-4.6 1.3-11-3.4-3.2-3.4Z';
const KINDS = [['Translators', '#e8622c'], ['Proofreaders', '#2f5fd0'], ['Leads, web and research', '#2f9e5b']];
const starKind = u => { const r = D.userRoles.filter(x => x.user_id === u).map(x => x.role); return r.includes('translator') ? 0 : r.includes('proofreader') ? 1 : 2; };
let WORLD, MILESTONES = [];
V.map = async () => {
  WORLD ||= await import('./world.js');
  const placed = D.profiles.filter(p => WORLD.PLACES[p.country]), seen = {}, by = {};
  const stars = placed.map(p => {
    const [x, y] = WORLD.PLACES[p.country], i = seen[p.country] = (seen[p.country] || 0) + 1, a = i * 2.4, r = i === 1 ? 0 : 12 + i * 5;
    return `<g transform="translate(${Math.round(x + r * Math.cos(a))} ${Math.round(y + r * Math.sin(a))}) scale(2)"><path d="${STAR}" fill="${KINDS[starKind(p.id)][1]}" stroke="#fff" stroke-width="1" tabindex="0" aria-label="${esc(p.name)}, ${esc(p.country)}" data-tip="${esc(p.name)}|${esc(p.city ? p.city + ', ' : '')}${esc(p.country)}|${KINDS[starKind(p.id)][0]}"/></g>`;
  }).join('');
  placed.forEach(p => (by[p.country] ||= []).push(p));
  const n = Object.keys(by).length, missing = D.profiles.filter(p => !WORLD.PLACES[p.country]);
  return head('Team map', `${placed.length} of ${D.profiles.length} of us are on the map, in ${n} ${n === 1 ? 'country' : 'countries'}. One star for each person.`) +
    `<div class="row" style="margin-bottom:14px"><button class="btn p" data-act="place" data-v="${D.uid}">${WORLD.PLACES[D.me.country] ? 'Change my place' : 'Put me on the map'}</button>${KINDS.map(([k, c]) => `<span class="key"><svg width="16" height="16" viewBox="-12 -12 24 24" aria-hidden="true"><path d="${STAR}" fill="${c}"/></svg>${k}</span>`).join('')}</div>
    <div class="card map"><svg viewBox="0 0 2000 800" role="img" aria-label="World map with a star for each team member. The same list is below."><path d="${WORLD.LAND}" fill="#fff" stroke="#5b6b8a" stroke-width="1" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>${stars}</svg></div>
    <div class="card"><h2>Where everyone is</h2>${Object.keys(by).sort().map(c => `<div class="comment"><b>${esc(c)}</b> · ${by[c].map(p => esc(p.name) + (p.city ? ' <span class="mute">(' + esc(p.city) + ')</span>' : '')).join(', ')}</div>`).join('') || '<p class="mute">Nobody is on the map yet.</p>'}
    ${missing.length ? `<p class="mute" style="margin-top:12px">Not on the map yet: ${missing.map(p => can('accounts') ? `<button class="x" data-act="place" data-v="${p.id}">${esc(p.name)}</button>` : esc(p.name)).join(', ')}</p>` : ''}</div>`;
};

const yr = y => y <= 0 ? (1 - y) + ' BC' : 'AD ' + y;
// One colour per tradition, in a fixed order, the same on every chart. The eight were checked for colour-blind separation;
// four are light on white, so every chart also names the tradition in words (row label, legend, tooltip or table).
const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const tradColor = tr => { const all = [...new Set(D.texts.filter(t => t.kind === 'source').map(t => t.tradition))].sort(), i = all.indexOf(tr); return i < 0 || i >= SERIES.length ? '#8a8f98' : SERIES[i]; };
const tile = (n, l) => `<div><b>${n}</b>${l}</div>`;
const topicTexts = tp => new Set(D.fps.filter(f => f.topic_id === tp).flatMap(f => D.links.filter(l => l.focus_point_id === f.id).map(l => l.text_id)));
V.timeline = () => {
  const lang = D.myLangs[0] || 'ar', tp = D.topic[ui.ttopic] ? +ui.ttopic : 0, only = tp ? topicTexts(tp) : null;
  const pool = D.texts.filter(t => t.kind === 'source' && (!only || only.has(t.id))), ts = pool.filter(t => t.composed_year != null).sort((a, b) => a.composed_year - b.composed_year);
  const pick = `<div class="row" style="margin-bottom:14px"><label>Topic <select id="ttopic"><option value="0">All topics</option>${D.topics.map(t => `<option value="${t.id}" ${t.id === tp ? 'selected' : ''}>${esc(topicName(t))}</option>`).join('')}</select></label></div>`;
  const title = head('Timeline of the sources', 'Every source text by the date it was written, one row for each tradition. The gold band is the Qur\'an.');
  if (!ts.length) return title + pick + '<div class="card">No text here has a composition date yet.</div>';
  const trads = [...new Set(ts.map(t => t.tradition))].sort(), years = ts.map(t => t.composed_year), before = ts.filter(t => t.composed_year < 610).length;
  const lo = Math.floor(Math.min(...years, 0) / 100) * 100, hi = Math.ceil(Math.max(...years, 700) / 100) * 100, W = 1400, L = 300, X = y => L + (y - lo) / (hi - lo) * (W - L - 24);
  let y0 = 40, body = '';
  for (const tr of trads) {
    const col = {}, dots = ts.filter(t => t.tradition === tr).map(t => { let x = Math.round(X(t.composed_year) / 11) * 11; while ((col[x] || 0) >= 6) x += 11; const k = col[x] = (col[x] || 0) + 1; return [t, x, k]; });   // at most 6 high, then the next column
    const h = Math.max(...dots.map(d => d[2])) * 11 + 12, base = y0 + h;
    body += `<text x="0" y="${base - 2}" class="tl-l">${esc(tr)}</text><text x="${L - 16}" y="${base - 2}" text-anchor="end" class="tl-n">${dots.length}</text><line x1="${L - 8}" x2="${W - 12}" y1="${base + 4}" y2="${base + 4}" stroke="#e3ded2"/>` +
      dots.map(([t, x, k]) => `<a href="#text/${t.id}/${lang}" aria-label="${esc(t.title)}, ${esc(t.composed_label || yr(t.composed_year))}"><circle cx="${x}" cy="${base + 4 - k * 11 + 5}" r="4.6" fill="${tradColor(tr)}" stroke="#fff" stroke-width="1.5" data-tip="${esc(t.title)}|${esc(t.composed_label || yr(t.composed_year))}|${esc(tr)}"/></a>`).join('');
    y0 = base + 20;
  }
  let ticks = ''; for (let y = lo; y <= hi; y += 100) ticks += `<line x1="${X(y)}" x2="${X(y)}" y1="30" y2="${y0 - 8}" stroke="#f0ede5"/><text x="${X(y)}" y="${y0 + 12}" text-anchor="middle" class="tl-n">${y === 0 ? 'AD 1' : yr(y)}</text>`;
  const cent = {}; ts.forEach(t => { const c = Math.floor(t.composed_year / 100); cent[c] = (cent[c] || 0) + 1; });
  const top = +Object.keys(cent).sort((a, b) => cent[b] - cent[a])[0], cname = c => c < 0 ? `${-c}${['th', 'st', 'nd', 'rd'][-c < 4 ? -c : 0]} century BC` : `${c + 1}${['th', 'st', 'nd', 'rd'][c + 1 < 4 ? c + 1 : 0]} century AD`;
  return title + pick +
    `<div class="stats">${tile(ts.length, 'dated source texts')}${tile(before, `written before the Qur'an (${Math.round(before / ts.length * 100)}%)`)}${tile(yr(years[0]), 'the earliest')}${tile(cent[top], 'from the ' + cname(top) + ', the busiest')}</div>
    <div class="card scroll"><h2>By tradition</h2><svg class="fit viz" style="min-width:900px" viewBox="0 0 ${W} ${y0 + 24}" role="img" aria-label="Timeline of ${ts.length} source texts by tradition. The same texts are in the list below.">${ticks}<rect x="${X(610)}" y="30" width="${Math.max(X(632) - X(610), 6)}" height="${y0 - 38}" fill="#c9a24a" opacity=".38"/><text x="${X(621)}" y="20" text-anchor="middle" class="tl-q">The Qur'an, AD 610 to 632</text>${body}</svg>
    <p class="mute">Each dot is one text: point at it for the title, click to open it. Dates are the "presumed composition date" from the database spreadsheet, drawn as one year. ${pool.length - ts.length} ${pool.length - ts.length === 1 ? 'text has' : 'texts have'} no date yet and ${pool.length - ts.length === 1 ? 'is' : 'are'} not shown.</p></div>
    <div class="card scroll"><h2>The same as a list</h2><table><tr><th>Written</th><th>Source text</th><th>Tradition</th></tr>${ts.map(t => `<tr><td>${esc(t.composed_label || yr(t.composed_year))}</td><td><a href="#text/${t.id}/${lang}">${esc(t.title)}</a></td><td><span class="dot" style="background:${tradColor(t.tradition)}"></span>${esc(t.tradition)}</td></tr>`).join('')}</table></div>`;
};

V.links = () => {
  const withTexts = D.fps.filter(f => D.links.some(l => l.focus_point_id === f.id)), at = Math.max(0, withTexts.findIndex(f => f.id === +ui.fp)), fp = withTexts[at], lang = D.myLangs[0] || 'ar';
  if (!fp) return head('Connections', 'The earlier texts behind each passage of the Qur\'an.') + '<div class="card">No focus point has texts yet.</div>';
  const ts = [...new Set(D.links.filter(l => l.focus_point_id === fp.id).map(l => l.text_id))].map(id => D.text[id]).filter(t => t && t.kind === 'source').sort((a, b) => (a.composed_year ?? 9999) - (b.composed_year ?? 9999));
  const others = id => [...new Set(D.links.filter(l => l.text_id === id && l.focus_point_id !== fp.id).map(l => l.focus_point_id))].map(i => D.fps.find(f => f.id === i)).filter(Boolean);
  const W = 1100, R = 36, H = Math.max(ts.length * R + 28, 150), cut = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s, fpName = f => `${f.code}: ${f.title}`, mid = H / 2;
  const rows = ts.map((t, i) => { const y = 30 + i * R, c = tradColor(t.tradition);
    return `<g class="ln" data-tip="${esc(t.title)}|${esc(t.composed_label || 'no date yet')}|${esc(t.tradition)}"><rect x="0" y="${y - R / 2}" width="600" height="${R}" fill="transparent"/><path d="M588 ${y}C720 ${y} 720 ${mid} 838 ${mid}" fill="none" stroke="${c}" stroke-width="2" opacity=".5"/><circle cx="582" cy="${y}" r="5.5" fill="${c}" stroke="#fff" stroke-width="2"/><a href="#text/${t.id}/${lang}"><text x="566" y="${y + 5}" text-anchor="end" class="ln-t">${esc(cut(t.title, 54))}</text></a><text x="0" y="${y + 5}" class="tl-n">${esc(t.composed_year == null ? 'no date' : yr(t.composed_year))}</text></g>`; }).join('');
  const dated = ts.filter(t => t.composed_year != null), first = dated[0], used = [...new Set(ts.map(t => t.tradition))].sort();
  const multi = D.texts.filter(t => t.kind === 'source').map(t => [t, new Set(D.links.filter(l => l.text_id === t.id).map(l => l.focus_point_id)).size]).filter(x => x[1] > 2).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return head('Connections', 'Pick a passage of the Qur\'an and see every earlier text behind it, oldest first.') +
    `<div class="row" style="margin-bottom:14px"><label>Focus point <select id="fp">${D.topics.map(tp => { const fs = withTexts.filter(f => f.topic_id === tp.id); return fs.length ? `<optgroup label="${esc(topicName(tp))}">${fs.map(f => `<option value="${f.id}" ${f.id === fp.id ? 'selected' : ''}>${esc(fpName(f))}</option>`).join('')}</optgroup>` : ''; }).join('')}</select></label><button class="btn" data-act="pickFp" data-v="${withTexts[(at - 1 + withTexts.length) % withTexts.length].id}">Previous</button><button class="btn" data-act="pickFp" data-v="${withTexts[(at + 1) % withTexts.length].id}">Next</button><span class="mute">${at + 1} of ${withTexts.length}</span></div>
    <div class="stats">${tile(ts.length, ts.length === 1 ? 'source text behind it' : 'source texts behind it')}${tile(used.length, used.length === 1 ? 'tradition' : 'traditions')}${first ? tile(yr(first.composed_year), 'the oldest source') + tile((610 - first.composed_year).toLocaleString(), 'years before the Qur\'an') : ''}</div>
    <div class="card scroll only-wide"><div class="row between"><h2>${esc(topicName(D.topic[fp.topic_id]))}</h2><span class="row">${used.map(tr => `<span class="key"><span class="dot" style="background:${tradColor(tr)}"></span>${esc(tr)}</span>`).join('')}</span></div>
      <svg class="fit viz" style="min-width:760px" viewBox="0 0 ${W} ${H}" role="img" aria-label="${ts.length} source texts that connect to ${esc(fpName(fp))}. The same list is in the table below.">${rows}<rect x="838" y="${mid - 46}" width="256" height="92" rx="12" fill="#24406e"/><text x="966" y="${mid - 16}" text-anchor="middle" class="ln-f">${esc(cut(fpName(fp), 30))}</text><text x="966" y="${mid + 6}" text-anchor="middle" class="ln-q">Qur'an ${esc(cut(String(fp.quran_refs || ''), 34))}</text><text x="966" y="${mid + 26}" text-anchor="middle" class="ln-q">${ts.length} ${ts.length === 1 ? 'source' : 'sources'}</text></svg></div>
    <div class="card scroll"><h2>${esc(fpName(fp))}</h2><p class="mute">${esc(fp.long_title || '')}${fp.quran_refs ? ' · Q ' + esc(fp.quran_refs) : ''}</p><table><tr><th>Source text</th><th>Written</th><th>Tradition</th><th>Also behind</th></tr>${ts.map(t => `<tr><td><a href="#text/${t.id}/${lang}">${esc(t.title)}</a></td><td>${esc(t.composed_label || '')}</td><td><span class="dot" style="background:${tradColor(t.tradition)}"></span>${esc(t.tradition)}</td><td>${others(t.id).map(f => `<button class="chip" data-act="pickFp" data-v="${f.id}">${esc(fpName(f))}</button>`).join(' ')}</td></tr>`).join('')}</table></div>
    ${multi.length ? `<div class="card"><h2>Sources behind the most passages</h2>${multi.map(([t, n]) => `<div class="row between comment"><a href="#text/${t.id}/${lang}">${esc(t.title)}</a><span class="row"><span class="bar" style="min-width:120px;width:120px"><i style="width:${n / multi[0][1] * 100}%;background:var(--brand)"></i></span><span class="mute">${n} focus points</span></span></div>`).join('')}</div>` : ''}`;
};

V.brief = async () => {
  const last = (await q(sb.from('meetings').select('title,starts_at').lt('starts_at', new Date().toISOString()).order('starts_at', { ascending: false }).limit(1)))[0];
  const since = /^\d{4}-\d{2}-\d{2}$/.test(ui.since || '') ? ui.since : last ? last.starts_at.slice(0, 10) : new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const [acts, tickets] = await Promise.all([can('log') ? q(sb.from('activity').select('body,created_at').gte('created_at', since).order('id', { ascending: false }).limit(1000)) : [],
    can('tickets') ? q(sb.from('tickets').select('id,title,status,priority').neq('status', 'done').order('id')) : []]);
  const n = re => acts.filter(a => re.test(a.body)).length, old = new Date(Date.now() - 14 * 864e5).toISOString(), busy = ['translating', 'outdated', 'pr1', 'pr2', 'web1', 'web2'];
  const stuck = D.jobs.filter(j => busy.includes(j.status) && j.updated_at < old && D.text[j.text_id]).sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  const late = D.jobs.filter(j => j.due && j.due < today() && rank(j.status) < rank('approved') && D.text[j.text_id]);
  const fresh = D.profiles.filter(p => p.created_at >= since), away = D.away.filter(a => a.to_day >= today());
  const row = j => `<div class="row between comment"><span><a href="#text/${j.text_id}/${j.lang}">${esc(D.text[j.text_id].title)}</a> · ${esc(langName(j.lang))} · ${j.assignee ? esc(pname(j.assignee)) : 'nobody assigned'}</span><span class="row">${pill(j.status)}<span class="mute">${j.due && j.due < today() ? 'due ' + dmy(j.due) : 'no change since ' + new Date(j.updated_at).toLocaleDateString('en-GB', DMY)}</span></span></div>`;
  const card = (h, rows, empty) => `<div class="card"><h2>${h} <span class="mute">${rows.length}</span></h2>${rows.slice(0, 12).join('') || `<p class="mute">${empty}</p>`}${rows.length > 12 ? `<p class="mute">And ${rows.length - 12} more.</p>` : ''}</div>`;
  return head('Meeting summary', 'Everything to go through in a meeting, on one page. Nothing to prepare.') +
    `<div class="row" style="margin-bottom:14px"><label>Since <input type="date" id="since" value="${since}"></label><button class="btn" data-act="print">Print</button>${last ? `<span class="mute">Last meeting: ${esc(last.title)}, ${new Date(last.starts_at).toLocaleDateString('en-GB', DMY)}</span>` : ''}</div>
    <div class="stats"><div><b>${n(/^started translating/)}</b>translations started</div><div><b>${n(/^sent ".*proofreading/)}</b>sent to proofreading</div><div><b>${n(/^approved/)}</b>checks passed</div><div><b>${n(/^published/)}</b>published</div><div><b>${fresh.length}</b>new ${fresh.length === 1 ? 'person' : 'people'}</div></div>` +
    card('Stuck for two weeks or more', stuck.map(row), 'Nothing is stuck.') + card('Past its due date', late.map(row), 'Nothing is late.') +
    (can('tickets') ? card('Open tickets', tickets.map(k => `<div class="row between comment"><a href="#ticket/${k.id}">${esc(k.title)}</a><span class="mute">${TSTAT[k.status]}</span></div>`), 'No open tickets.') : '') +
    card('Away', away.map(a => `<div class="comment"><b>${esc(pname(a.user_id))}</b> · ${dmy(a.from_day)} to ${dmy(a.to_day)}${a.note ? ' · ' + esc(a.note) : ''}</div>`), 'Nobody is away.') +
    (fresh.length ? card('New on the team', fresh.map(p => `<div class="comment"><b>${esc(p.name)}</b></div>`), '') : '');
};

// When each website language finishes at the pace of the last four weeks.
function forecastCard() {
  const site = D.langs.filter(l => l.on_website && l.code !== 'en'), total = D.sources.length, goal = new Date(D.goal.date), cut = new Date(Date.now() - 28 * 864e5).toISOString();
  if (!can('overview') || !total || !site.length) return '';
  const weeks = Math.max((goal - Date.now()) / (7 * 864e5), 1), day = d => d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  return `<div class="card scroll"><h2>When each language finishes at this pace</h2><table><tr><th>Language</th><th>Ready</th><th>Last 4 weeks</th><th>Finishes</th></tr>${site.map(l => {
    const js = D.jobs.filter(j => j.lang === l.code && ['approved', 'live'].includes(j.status) && D.text[j.text_id]?.kind === 'source' && D.segCount[j.text_id]), pace = js.filter(j => j.updated_at > cut).length / 4, left = total - js.length;
    const end = pace ? new Date(Date.now() + left / pace * 7 * 864e5) : null;
    return `<tr><td><b>${esc(l.name)}</b></td><td>${js.length} of ${total}</td><td>${pace ? pace.toFixed(1) + ' a week' : '<span class="mute">none</span>'}</td><td>${!left ? '<span class="pill s-live">Finished</span>' : end ? `${day(end)} <span class="pill ${end <= goal ? 's-approved' : 's-outdated'}">${end <= goal ? 'in time' : Math.ceil((end - goal) / (7 * 864e5)) + ' weeks late'}</span>` : `<span class="mute">needs ${Math.ceil(left / weeks)} a week to make ${day(goal)}</span>`}</td></tr>`; }).join('')}</table></div>`;
}

// Things worth a thank-you: reached this month, worked out from what is there, nothing stored.
function milestoneCard(stats) {
  const out = [], month = new Date(Date.now() - 30 * 864e5).toISOString();
  for (const s of stats) for (const m of [5000, 2500, 1000, 500, 100]) if (s.sentences >= m && s.sentences - s.this_month < m) {
    out.push([`${pname(s.person)} has translated ${m.toLocaleString()} sentences`, `Thank you ${pname(s.person)}! You have now translated more than ${m.toLocaleString()} sentences for the project. Every one of them helps someone read these texts in their own language. We are so grateful for you.`]); break; }
  for (const l of D.langs.filter(l => l.code !== 'en')) for (const tp of D.topics) {
    const ids = [...new Set(D.fps.filter(f => f.topic_id === tp.id).flatMap(f => D.links.filter(k => k.focus_point_id === f.id).map(k => k.text_id)))].filter(id => D.segCount[id] && D.text[id]?.kind === 'source');
    const js = ids.map(id => jobOf(id, l.code));
    if (ids.length && js.every(j => ['approved', 'live'].includes(j.status)) && js.some(j => j.updated_at > month))
      out.push([`${l.name} has finished "${topicName(tp)}"`, `Wonderful news: every text in "${topicName(tp)}" is now translated and checked in ${l.name}. Thank you to everyone on the ${l.name} team!`]);
  }
  MILESTONES = out;
  return out.length ? `<div class="card"><h2>Milestones this month 🎉</h2>${out.map((m, i) => `<div class="row between comment"><b>${esc(m[0])}</b><button class="btn" data-act="thanks" data-v="${i}">Write a thank-you</button></div>`).join('')}</div>` : '';
}

function prayerCard(full) {
  const open = D.prayer.filter(p => !p.answered).sort((a, b) => b.id - a.id), done = D.prayer.filter(p => p.answered).sort((a, b) => b.id - a.id);
  if (!full && !D.prayer.length) return '';
  const row = p => `<div class="row between comment"><span>${p.answered ? '<span class="pill s-approved">Answered</span> ' : ''}${esc(p.body)} <span class="mute">· ${esc(pname(p.author))}</span></span>${full && (p.author === D.uid || can('announce')) ? `<span class="row"><button class="x" data-act="prayerDone" data-v="${p.id}" data-l="${p.answered ? '' : '1'}">${p.answered ? 'Not yet answered' : 'Answered'}</button><button class="x" data-act="prayerDrop" data-v="${p.id}">Remove</button></span>` : ''}</div>`;
  return `<div class="card"><div class="row between"><h2>Prayer and praise</h2>${full ? '<button class="btn" data-act="prayerAdd">Add</button>' : '<a href="#team">See all</a>'}</div>${(full ? [...open, ...done] : [...open.slice(0, 4), ...done.slice(0, 2)]).map(row).join('') || '<p class="mute">Nothing here yet. Add a need or a thank-you for the team to pray over.</p>'}</div>`;
}

function languageUpdate(l) {
  const total = D.sources.length, js = D.sources.map(t => jobOf(t.id, l)), c = (...s) => js.filter(j => s.includes(j.status)).length, names = ks => [...new Set(js.flatMap(j => ks.map(k => j[k])).filter(Boolean).map(pname))].sort().join(', ');
  const topics = D.topics.filter(tp => { const ids = [...new Set(D.fps.filter(f => f.topic_id === tp.id).flatMap(f => D.links.filter(k => k.focus_point_id === f.id).map(k => k.text_id)))].filter(id => D.segCount[id] && D.text[id]?.kind === 'source'); return ids.length && ids.every(id => ['approved', 'live'].includes(jobOf(id, l).status)); }).map(topicName);
  return [`Intertextual Qur'an Project: ${langName(l)} update, ${new Date().toLocaleDateString([], { month: 'long', year: 'numeric' })}`, '',
    `${c('approved', 'live')} of ${total} source texts are translated and fully checked (${total ? Math.round(c('approved', 'live') / total * 100) : 0}%). ${c('live')} are published on the website.`,
    `In progress: ${c('translating', 'outdated')} being translated, ${c('pr1', 'pr2', 'web1', 'web2')} being checked.`,
    `Topics finished: ${topics.join('; ') || 'none yet'}.`, '',
    `Translators: ${names(['translated_by']) || 'not recorded yet'}.`, `Proofreaders: ${names(['p1', 'p2', 'w1', 'w2']) || 'not recorded yet'}.`, '',
    'Every text gets two proofreads and two website checks by different people before it is published.'].join('\n');
}

V.account = async () => {
  const me = await q(sb.rpc('my_summary'));
  const on = D.factors.length, away = D.away.filter(a => a.user_id === D.uid && a.to_day >= today()).sort((a, b) => a.from_day.localeCompare(b.from_day));
  const roles = D.myRoles.map(r => D.roles.find(x => x.key === r)?.name || r).join(', ') || 'No role yet', langs = !D.myLangs.length ? 'None' : D.myLangs.length === D.langs.length ? 'All' : D.myLangs.map(langName).join(', ');
  return head('Your account', 'Your sign-in details, your place on the team map and your time away.') +
    `<div class="two"><div class="card"><h2>You</h2><div class="row" style="margin-bottom:12px">${avatar(D.uid, 'big')}<div><b>${esc(D.me.name)}</b><br><span class="mute">${esc(D.email)}</span></div><button class="btn" data-act="myName" style="margin-left:auto">Edit name</button></div>
      <div class="row" style="margin-bottom:12px"><label class="btn">${D.me.photo ? 'Change photo' : 'Add a photo'}<input type="file" id="photo" accept="image/*" hidden></label>${D.me.photo ? '<button class="btn" data-act="photoDrop">Remove photo</button>' : ''}<span class="mute">Shown beside your name to the team.</span></div>
      <table class="kv"><tr><th>Roles</th><td>${esc(roles)}</td></tr><tr><th>Languages</th><td>${esc(langs)}</td></tr><tr><th>On the team map</th><td>${D.me.country ? esc((D.me.city ? D.me.city + ', ' : '') + D.me.country) : '<span class="mute">Not yet</span>'} <button class="chip" data-act="place" data-v="${D.uid}">${D.me.country ? 'Change' : 'Put me on the map'}</button></td></tr></table></div>
    <div class="card"><h2>Two-step sign-in</h2><p>${on ? '<span class="pill s-approved">On</span> You sign in with your password and a code from your phone.' : '<span class="pill s-outdated">Off</span> Turn it on so a stolen password is not enough to get in.'}${can('accounts') ? ' <b>Admins need it on.</b>' : ''}</p><button class="btn ${on ? '' : 'p'}" data-act="${on ? 'mfaOff' : 'mfaOn'}">${on ? 'Turn it off' : 'Turn it on'}</button></div></div>
    <div class="stats">${tile(me.sentences.toLocaleString(), 'sentences you translated')}${tile(me.this_month.toLocaleString(), 'of them this month')}${tile(me.translated, 'texts you sent on')}${tile(me.checked, 'texts you checked')}${tile(new Date(me.since).toLocaleDateString([], { month: 'short', year: 'numeric' }), 'on the team since')}</div>
    <div class="card"><h2>What you did lately</h2>${me.recent.map(a => `<div class="row between comment"><span>You ${esc(a.body)}</span><span class="mute">${new Date(a.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></div>`).join('') || '<p class="mute">Nothing yet. What you translate, check and publish shows here.</p>'}</div>
    <div class="two"><div class="card"><h2>Notifications</h2><p class="mute">Choose what the bell tells you about. What you switch off is not sent to you at all.</p>${NKINDS.map(([k, l]) => `<label class="check"><input type="checkbox" data-nkind="${k}" ${D.me.muted?.includes(k) ? '' : 'checked'}> ${l}</label>`).join('')}
      <h2 style="margin-top:22px">On this device</h2><div id="pushbox"></div></div>
    <div class="card"><h2>Time zone</h2><p class="mute">Times in the dashboard are shown in this time zone. Right now it is ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} for you.</p><label class="field">Time zone<select id="mytz"><option value="">Same as this device (${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)})</option>${Intl.supportedValuesOf('timeZone').map(z => `<option ${z === D.me.tz ? 'selected' : ''}>${z}</option>`).join('')}</select></label>
      <h2 style="margin-top:22px">Use it like an app</h2><p class="mute">Install the dashboard on this computer or phone: it gets its own icon and opens in its own window.</p><div id="installbox">${installBox()}</div></div></div>
    <div class="card"><h2>Change your password</h2>${D.me.own_password ? '' : '<p class="note">You are still using the password you were given. Choose your own so only you know it.</p>'}<form id="pwform" class="narrow"><label class="field">Current password<input type="password" name="old" required autocomplete="current-password"></label><label class="field">New password (at least 10 characters)<input type="password" name="pw" required minlength="10" autocomplete="new-password"></label><label class="field">New password again<input type="password" name="pw2" required autocomplete="new-password"></label><p class="mute">You stay signed in here. Anywhere else you are signed in is signed out.</p><p class="err" id="pwerr"></p><button class="btn p">Change password</button></form></div>
    <div class="card"><div class="row between"><h2>Time away</h2><button class="btn" data-act="addAway">Add dates</button></div>${away.map(a => `<div class="row between comment"><span>${dmy(a.from_day)} to ${dmy(a.to_day)}${a.note ? ' · <span class="mute">' + esc(a.note) + '</span>' : ''}</span><button class="x" data-act="dropAway" data-v="${a.id}">Remove</button></div>`).join('') || '<p class="mute">No time away planned. Add your dates so nothing is assigned to you while you are gone.</p>'}</div>
    <div class="card"><h2>Sign out</h2><p class="mute">Sign out here, or everywhere at once if you left the dashboard open on another computer or phone.</p><div class="row"><button class="btn" data-act="signout">Sign out on this device</button><button class="btn d" data-act="signoutAll">Sign out everywhere</button></div></div>`;
};
document.addEventListener('submit', async e => {
  if (e.target.id !== 'pwform') return;
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  try {
    if (f.pw !== f.pw2) throw Error('The two new passwords are not the same');
    await q(sb.rpc('change_my_password', { old_password: f.old, new_password: f.pw })); toast('Password changed'); document.activeElement?.blur(); go();
  } catch (err) { $('#pwerr').textContent = err.message; }
});

V.search = async () => {
  const term = (ui.sq || '').trim(), like = '%' + term.replace(/[%_\\]/g, '\\$&') + '%', lang = D.myLangs[0] || 'ar';
  let out = '<div class="card">Type at least two letters in the search box at the top, then press Enter. It looks in the English texts, the translations, comments, tickets, the focus points behind Connections, the dated sources on the Timeline and the Motif tracker.</div>';
  if (term.length >= 2) {
    const has = v => String(v ?? '').toLowerCase().includes(term.toLowerCase());
    const fpsHit = PAGES.links[1]() ? D.fps.filter(f => (has(f.code) || has(f.title) || has(f.long_title) || has(f.quran_refs)) && D.links.some(l => l.focus_point_id === f.id)).slice(0, 20) : [];
    const dated = PAGES.timeline[1]() ? D.texts.filter(t => t.kind === 'source' && t.composed_year != null && (has(t.title) || has(t.tradition) || has(t.composed_label))).sort((a, b) => a.composed_year - b.composed_year).slice(0, 20) : [];
    const motifs = PAGES.motifs[1]() ? (await all('motifs')).filter(m => has(m.name) || has(m.notes)).slice(0, 20) : [];
    const [en, tr, cm, t1, t2] = await Promise.all([
      q(sb.from('segments').select('text_id,n,body').ilike('body', like).limit(40)),
      q(sb.from('segment_translations').select('lang,body,segments!inner(text_id,n)').ilike('body', like).limit(40)),
      q(sb.from('job_comments').select('body,job_id').ilike('body', like).limit(20)),
      can('tickets') ? q(sb.from('tickets').select('id,title,body').ilike('title', like).limit(20)) : [],
      can('tickets') ? q(sb.from('tickets').select('id,title,body').ilike('body', like).limit(20)) : []]);
    const titles = D.texts.filter(t => t.title.toLowerCase().includes(term.toLowerCase())).slice(0, 20), tk = [...new Map([...t1, ...t2].map(k => [k.id, k])).values()];
    const sec = (h, rows) => rows.length ? `<div class="card"><h2>${h} <span class="mute">${rows.length}</span></h2>${rows.map(r => `<div class="comment">${r}</div>`).join('')}</div>` : '';
    out = sec('Text titles', titles.map(t => `<a href="#text/${t.id}/${lang}">${snip(t.title, term)}</a>`)) +
      sec('English texts', en.filter(x => D.text[x.text_id]).map(x => `<a href="#text/${x.text_id}/${lang}"><b>${esc(D.text[x.text_id].title)}</b></a> · section ${x.n}<br>${snip(x.body, term)}`)) +
      sec('Translations', tr.filter(x => D.text[x.segments.text_id]).map(x => `<a href="#text/${x.segments.text_id}/${x.lang}"><b>${esc(D.text[x.segments.text_id].title)}</b></a> · ${esc(langName(x.lang))} · section ${x.segments.n}<br><span dir="auto">${snip(plain(x.body), term)}</span>`)) +
      sec('Comments', cm.map(x => { const j = D.jobs.find(k => k.id === x.job_id); return j ? `<a href="#text/${j.text_id}/${j.lang}"><b>${esc(D.text[j.text_id]?.title)}</b></a> · ${esc(langName(j.lang))}<br>${snip(x.body, term)}` : snip(x.body, term); })) +
      sec('Connections', fpsHit.map(f => `<a href="#links" data-act="openFp" data-v="${f.id}"><b>${snip(f.code + ': ' + f.title, term)}</b></a> · ${new Set(D.links.filter(l => l.focus_point_id === f.id).map(l => l.text_id)).size} sources${f.quran_refs ? ' · Q ' + snip(f.quran_refs, term) : ''}${f.long_title ? '<br>' + snip(f.long_title, term) : ''}`)) +
      sec('Timeline', dated.map(t => `<span class="mute">${snip(t.composed_label || yr(t.composed_year), term)}</span> · <a href="#text/${t.id}/${lang}"><b>${snip(t.title, term)}</b></a> · <span class="dot" style="background:${tradColor(t.tradition)}"></span>${snip(t.tradition, term)}`).concat(dated.length ? ['<a href="#timeline">Open the timeline</a>'] : [])) +
      sec('Motif tracker', motifs.map(m => `<a href="#motifs"><b>${snip(m.name, term)}</b></a>${m.notes ? '<br>' + snip(m.notes, term) : ''}`)) +
      sec('Tickets', tk.map(k => `<a href="#ticket/${k.id}"><b>${snip(k.title, term)}</b></a>${k.body ? '<br>' + snip(k.body, term) : ''}`)) ||
      '<div class="card">Nothing found for that.</div>';
  }
  return head(term.length >= 2 ? `Results for “${esc(term)}”` : 'Search', 'Type in the box at the top of any page. You only see what you are allowed to see.') +
    out;
};
V.help = () => {
  try { localStorage.setItem('iqp-welcomed-' + D.uid, '1'); } catch { }
  const h = D.help, all = can('overview'), vid = (k, l) => h[k] ? `<a class="btn" href="${esc(h[k])}" target="_blank" rel="noopener">Watch the video: ${l}</a>` : '';
  const step = xs => '<ol class="steps-list">' + xs.map(x => '<li>' + x + '</li>').join('') + '</ol>', qa = xs => xs.map(([q, a]) => `<details class="qa"><summary>${q}</summary><p>${a}</p></details>`).join('');
  const card = (t, body, extra = '') => `<div class="card"><div class="row between"><h2>${t}</h2>${extra}</div>${body}</div>`;
  return head('Help', 'How the dashboard works. Use the buttons below to jump to the part you need.') +
    card('Start here', step(['Click your name at the bottom of the menu and <b>choose your own password</b>.', 'On the same page, turn on <b>two-step sign-in</b>. It takes a minute and keeps your account safe.', 'Put yourself on the team map with <b>Put me on the map</b>.', 'Open <b>My work</b>: everything waiting for you is there.', 'The bell at the top right shows what is new for you.'])) +
    card('Finding your way', `<table class="kv"><tr><th>The menu</th><td>Pages are in groups: Work, Texts, Explore, Team and Reports. Click a group name to fold it away. You only see the pages your role needs.</td></tr><tr><th>On your phone</th><td>Open <b>Your account</b> (your name at the bottom of the menu). <b>Use it like an app</b> puts the dashboard on your home screen, and <b>On this device</b> sends your notifications to the phone, even when the dashboard is closed.</td></tr><tr><th>Search</th><td>The box at the top of every page looks in the English texts, the translations, comments and tickets. Press <kbd>/</kbd> to jump to it.</td></tr><tr><th>Notifications</th><td>The bell at the top right. It only shows what concerns your roles and languages.</td></tr><tr><th>Your account</th><td>Click your name at the bottom of the menu: password, two-step sign-in, your place on the map and your time away.</td></tr><tr><th>Long pages</th><td>A row of buttons under the title jumps to each part of the page.</td></tr></table>`) +
    (can('translate') || all ? card('Translating', step(['Open <b>Translate</b>. Texts assigned to you, and texts whose English changed, come first.', 'Press <b>I\'ll take this one</b> on a text nobody has. Then it is yours and nobody else can type in it. <b>Give it back</b> on the text lets someone else take it.', 'Translate section by section. Each section saves by itself when you leave it, and your typing is kept even if the connection drops.', 'Read the yellow notes under a section: agreed glossary words, missing numbers, a Bible quote, or the same sentence translated differently elsewhere.', 'A sentence that was already translated in another text is filled in for you. Check it and keep it or change it.', 'Already have a translation in Word? Use <b>Paste an earlier translation</b> and it goes into the right sections.', 'When every section is done, press <b>Send to proofreading</b>. It tells you if a section is still empty.']) + `<p class="mute">Useful buttons on a text: <b>Compare with</b> shows another finished language beside the English. <b>Reading view</b> shows the whole text as running prose. <b>Earlier versions</b> shows what changed and lets you put an older version back.</p>`, vid('translate', 'how to translate')) : '') +
    (can('proofread') || all ? card('Proofreading', step(['Open <b>Proofread</b>. Every text gets two proofreads and two website checks, each by a different person. You never check your own translation.', 'Use <b>Comment on this section</b> to point at one sentence. You can change the wording there as a suggestion: the translator sees what changed and accepts it with one click.', 'Write <b>@Name</b> in a comment to notify someone.', 'Press <b>Approve</b> if it is good. If the language has a checklist, you tick each line first.', 'Press <b>Ask for changes</b> to send it back. Your open comments go with it.']), vid('proofread', 'how to proofread')) : '') +
    (can('assign') || all ? card('Leading a language', step(['<b>Sets of texts</b>: texts go out in sets. <b>Assign the whole set</b> gives every text in it to one person with one due date.', '<b>Translator pack</b> on a set downloads a Word file with instructions, the glossary and the texts, ready to send to a new translator.', 'On any text, open <b>Notes for your language</b> to write a style guide and the checklist proofreaders confirm before approving.', 'Someone who is away shows as "away" when you assign. People add their dates on their account page.', '<b>Share to read</b> on a text makes a link for someone outside the team, such as a pastor, to read it for 30 days.'])) : '') +
    (can('accounts') || can('publish') || all ? card('Running the project', `<table class="kv"><tr><th>New texts</th><td>They come in from the spreadsheet by themselves. In the <b>Control room</b>, tick the ones you have checked and press <b>Send out</b>. Translators only see what was sent out.</td></tr><tr><th>New people</th><td><b>People and roles</b>, then <b>Create account</b>. Choose their first set and you get a welcome message to copy and send them yourself.</td></tr><tr><th>Someone changes their name</th><td><b>Edit</b> on the same page. The username changes along with the name, and their password and work stay the same. You get a short message to send them.</td></tr><tr><th>Someone leaves</th><td><b>Remove access</b> on the same page signs them out and closes the dashboard to them. Their work and name stay.</td></tr><tr><th>Publishing</th><td><b>Publish</b> lists texts that passed all four checks. <b>Take off the website</b> on a text removes it again without losing it.</td></tr><tr><th>The spreadsheet</th><td>The database spreadsheet stays the master copy. <b>Sheet check</b> lists what to fix in it, with the cell, and every English change made here that still needs copying into it.</td></tr><tr><th>Something broke</th><td>If a page breaks for someone, admins get a notification and the details are in the <b>Activity log</b>.</td></tr><tr><th>Meetings</th><td><b>Meeting summary</b> gathers what is stuck, what is late, open tickets and who is away since the last meeting.</td></tr><tr><th>Reports</th><td>The board report, credits for the website and an update for supporters are ready to copy. <b>Overview</b> shows when each language finishes at the current pace.</td></tr></table>`, vid('tour', 'the full tour')) : '') +
    card('Exploring the texts', `<table class="kv"><tr><th>Timeline</th><td>Every dated source text from the earliest to the Qur'an, by tradition. Filter by topic.</td></tr><tr><th>Connections</th><td>Pick a passage of the Qur'an and see every earlier text behind it, and which other passages each source feeds.</td></tr><tr><th>Motif tracker</th><td>Follow a motif from text to text, and mark where it is missing.</td></tr><tr><th>Team map</th><td>The world map with a star for everyone on the team.</td></tr></table>`) +
    card('Meetings and news', step(['Open <b>Team and meetings</b> and <b>drag over the boxes when you are usually free</b>. On a phone, tap a box, or hold and then drag. Each box is half an hour.', 'When an organiser asks about certain dates, answer the same way.', 'Press <b>Available</b> or <b>Unavailable</b> on a meeting. <b>Join</b> opens the call, and <b>Add to calendar</b> puts it in your own calendar.', 'You are told about a new, moved or cancelled meeting, and reminded a day and an hour before.'])) +
    card('Keyboard shortcuts', `<table class="kv"><tr><th><kbd>/</kbd></th><td>Jump to the search box</td></tr><tr><th><kbd>Ctrl</kbd> <kbd>I</kbd></th><td>Make the selected words italic while translating. They look like _this_ until the text is read</td></tr><tr><th><kbd>Ctrl</kbd> <kbd>Enter</kbd></th><td>Next section while translating (<kbd>Shift</kbd> goes back)</td></tr><tr><th><kbd>Ctrl</kbd> <kbd>S</kbd></th><td>Save the draft</td></tr><tr><th><kbd>Tab</kbd></th><td>On a new page, the first press offers "Skip to the page"</td></tr></table>`) +
    card('Questions people ask', qa([
      ['I forgot my password.', 'Ask Mary or another admin. They set a new one for you under People and roles, and you choose your own again after signing in.'],
      ['The English changed after I translated it.', 'The text comes back to you marked "Needs update". Only the sections that changed are marked; the rest of your translation is kept.'],
      ['I closed the page before saving.', 'Each section saves when you leave it, and what you were typing is kept in your browser. Open the text again and it is there.'],
      ['Can I work in Word?', 'Yes. Download the text or the whole set for Word, translate there, then use Paste an earlier translation on each text.'],
      ['Who can see my translation?', 'Your team for that language, the leads and the admins. Nothing is on the website until it passed two proofreads and two website checks and an admin published it.'],
      ['I will be away for a while.', 'Add the dates on your account page. You show as away when texts are assigned.'],
      ['Something looks wrong in a source text.', 'Open a ticket from that text with Open a ticket. It goes to the people who look after the English.']])) +
    card('Something not working?', `<p>Open a ticket under <b>Tickets</b>, or from the text you are on with <b>Open a ticket</b>. Say what you did and what you expected.</p>${can('languages') ? '<button class="btn" data-act="helpLinks">Set the video links</button>' : ''}`);
};

V.notes = () => (D.myRoles.length ? '' : '<div class="note"><b>You don\'t have access yet.</b> Ask Mary, Abd or Sharu to give you a role.</div>') +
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
    <p class="mute help">Accounts are made by the project's admins. Forgot your password? Ask Mary, Abd or Sharu to set a new one.</p></form></section></div>`;
  $('#loginForm').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target)), b = e.target.querySelector('.wide');
    if (!f.email || !f.password) return login('Enter your email and password.', f.email);
    b.disabled = true; b.textContent = 'Signing in…';
    const { error } = await sb.auth.signInWithPassword({ email: f.email.trim(), password: f.password });
    if (error) login(error.message === 'Invalid login credentials' ? 'That email and password don\'t match.' : error.message, f.email); else go();
  };
}

// The second step: a code from the authenticator app.
function code2(factors, msg) {
  $('#root').innerHTML = `<div class="auth"><section class="auth-art" aria-hidden="true"><img src="../final/iqp-logo.png" alt=""><p class="auth-quote">The Intertextual Qur'an Project</p></section>
    <section class="auth-form"><form id="codeForm"><h1>One more step</h1><p class="sub">Type the 6-digit code from the authenticator app on your phone.</p>
    <label class="field">Code<input name="code" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" autofocus></label>
    <p class="err" role="alert">${msg ? esc(msg) : ''}</p><button class="btn p wide">Continue</button>
    <p class="mute help">Lost your phone? Ask an admin to reset two-step sign-in for you. <button type="button" class="x" data-act="signout">Sign out</button></p></form></section></div>`;
  $('#codeForm').onsubmit = async e => {
    e.preventDefault();
    const code = new FormData(e.target).get('code').trim();
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factors[0].id, code });
    if (error) code2(factors, error.code === 'mfa_verification_failed' || /invalid|expired/i.test(error.message) ? 'That code is not right. Try the newest one.' : error.message); else go();
  };
}

// ---------- router ----------
let turn = 0;   // goes up with every page the person opens, so a slower live refresh never replaces a newer page
// Only the newest call draws: signing in, a click and a link can each start one, and an older, slower one
// must not draw over the page the person is already using.
// The menu, in groups. A page not named here lands in the last group, so a new page is never lost.
const SHUT = { Explore: true, Reports: true };   // folded until someone opens them
const GROUPS = [['', ['overview', 'control', 'mine']], ['Work', ['sets', 'translate', 'proofread', 'publish', 'tickets']],
  ['Texts', ['tracker', 'texts', 'wording', 'manuscripts', 'bibles', 'sheets', 'sheet']], ['Explore', ['timeline', 'links', 'motifs']],
  ['Team', ['map', 'team', 'brief', 'people']], ['Reports', ['reports', 'log']]];
// After a page opened from data already loaded, look for anything newer and redraw only if there is.
let behind;
async function checkBehind() {
  try {
    const at = Date.now(), next = await load(); if (!next || !D || next.need2) return;
    const same = Object.keys(next).every(k => JSON.stringify(next[k]) === JSON.stringify(D[k]));
    if (same) loadedAt = at; else soon(0);
  } catch { }   // the page they have stays
}
async function go(e) {
  const mine = ++turn, reuse = e?.type === 'hashchange' && D && live?.state === 'joined' && Date.now() - loadedAt < 30000;
  try {
    const at = Date.now(), d = reuse ? D : await load();
    if (mine !== turn) return;
    if (!reuse) loadedAt = at;
    D = d;
    if (!D) return login();
    if (D.need2) { const f = D.need2; D = null; return code2(f); }
    goLive();
    let [page, a, b] = location.hash.slice(1).split('/');
    if (page !== 'text' && page !== 'ticket') {
      if (!PAGES[page] || !PAGES[page][1]()) page = Object.keys(PAGES).find(k => PAGES[k][1]());
      shell('<div class="loading" role="status" aria-label="Loading"><i></i><i></i><i></i></div>');
    }
    const html = page === 'text' ? await V.text(+a, b) : page === 'ticket' ? await V.ticket(+a) : await V[page]();
    if (mine === turn) shell(html);
    if (reuse) { clearTimeout(behind); behind = setTimeout(checkBehind, 400); }
  } catch (e) {
    if (mine !== turn) return;
    console.error(e); report(e);
    $('#root').innerHTML = navigator.onLine ? `<div class="login card"><h1>Something went wrong</h1><p class="err">${esc(e.message)}</p><a class="btn" href="">Try again</a></div>` : `<div class="login card"><h1>You are offline</h1><p>The dashboard needs a connection to load your work. Anything you were typing is kept in this browser.</p><a class="btn" href="">Try again</a></div>`;
  }
}
window.addEventListener('hashchange', go);
// A page that breaks for someone is written down for the admins (Activity log). Lost connections are not errors.
const report = e => { const m = String(e?.stack || e?.message || e); if (D?.uid && navigator.onLine && !/Failed to fetch|NetworkError|Load failed|ResizeObserver/.test(m)) sb.rpc('report_error', { page: location.hash.slice(1) || 'start', message: m }).then(() => { }, () => { }); };
window.addEventListener('error', e => { if (e.filename?.startsWith(location.origin)) report(e.error || e.message); });
window.addEventListener('unhandledrejection', e => report(e.reason));

// ---------- live updates ----------
// When someone else changes something, the open page is redrawn in place. Never while the person is typing,
// has unsaved text, or has a dialog open: then it waits until they are done.
// ponytail: every change reloads the page's data; fine for a team this size, load single rows if it grows past ~50 people online
let live = null, online = [], timer;
const LIVE = ['jobs', 'activity', 'notifications', 'tickets', 'ticket_comments', 'job_comments', 'announcements', 'meetings', 'meeting_replies', 'text_sets', 'date_polls', 'poll_answers', 'sheet_sync_state'];
const busy = () => paint || saving || $('dialog[open], .app.open, .sugg') || document.activeElement?.matches('main input, main textarea, main select, header input') ||
  [...document.querySelectorAll('main textarea, main input[type=text]')].some(t => t.value !== t.defaultValue);
const soon = (ms = 700) => { clearTimeout(timer); timer = setTimeout(refresh, ms); };
async function refresh() {
  if (!D) return;
  if (busy() || document.hidden) return soon(3000);
  const mine = turn, page = location.hash.slice(1).split('/');
  try {
    const next = await load();
    if (!next || mine !== turn) return;
    D = { ...D, ...next };
    const k = PAGES[page[0]]?.[1]() ? page[0] : Object.keys(PAGES).find(x => PAGES[x][1]());
    const html = page[0] === 'text' ? await V.text(+page[1], page[2]) : page[0] === 'ticket' ? await V.ticket(+page[1]) : await V[k]();
    if (mine !== turn) return;
    if (busy()) return soon(3000);
    const can = 'a,button,input,select,textarea', at = [...document.querySelectorAll(can)].indexOf(document.activeElement);
    const y = scrollY, xs = [...document.querySelectorAll('.scroll, .grid')].map(e => [e.scrollLeft, e.scrollTop]);
    shell(html);
    document.querySelectorAll('.scroll, .grid').forEach((e, i) => { if (xs[i]) [e.scrollLeft, e.scrollTop] = xs[i]; });
    scrollTo(0, y);
    if (at >= 0) document.querySelectorAll(can)[at]?.focus({ preventScroll: true });
  } catch (e) { console.error(e); }   // the page they have stays; the next change or click tries again
}
function paintOnline() {
  const box = $('#online'); if (!box) return;
  const who = online.filter(id => id !== D.uid && D.person[id]);
  box.innerHTML = who.length ? `<span class="mute">Online now</span>${who.slice(0, 6).map(id => avatar(id, '', `title="${esc(pname(id))}" aria-label="${esc(pname(id))}"`)).join('')}${who.length > 6 ? `<span class="mute">+${who.length - 6}</span>` : ''}` : '';
}
let tzSent = false;
async function goLive() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!tzSent && tz && D.me.device_tz !== tz) { tzSent = true; sb.rpc('set_device_tz', { zone: tz }).then(() => { }, () => { }); }   // so notifications can say the time where they are
  if (live || !D.myRoles.length) return;
  const ch = live = sb.channel('team', { config: { private: true, presence: { key: D.uid } } });
  await sb.realtime.setAuth();
  for (const table of LIVE) ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => { loadedAt = 0; soon(); });
  let before = false;
  ch.on('presence', { event: 'sync' }, () => { online = Object.keys(ch.presenceState()); paintOnline(); })
    .subscribe(s => { if (s !== 'SUBSCRIBED') return; ch.track({}); if (before) soon(); before = true; });   // after a lost connection, catch up
}
function stopLive() { clearTimeout(timer); clearTimeout(behind); loadedAt = 0; if (live) sb.removeChannel(live); live = null; online = []; }

sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_IN' && !D) go(); if (ev === 'SIGNED_OUT') { stopLive(); login(); } });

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
  let sending = false;
  f.onsubmit = async e => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    if (sending) return;
    const fd = new FormData(f), ok = e.submitter; sending = ok.disabled = true;
    try { await fn(Object.fromEntries(fd), fd); d.close(); go(); } catch (err) { $('#ferr').textContent = err.message; }
    finally { sending = ok.disabled = false; }
  };
  d.showModal();
}

// ---------- actions ----------
// The job for a text in a language, made on first use (comments can come before anyone starts translating).
async function jobId(textId, lang) {
  let j = jobOf(textId, lang);
  if (!j.id) j = (await q(sb.from('jobs').select('*').eq('text_id', textId).eq('lang', lang).maybeSingle())) || j;
  if (!j.id) throw Error('Comments open once translation has started');
  return j.id;
}
const segBodies = () => [...document.querySelectorAll('textarea[data-seg]')].map(t => ({ segment_id: +t.dataset.seg, body: t.value }));
const fpOptions = sel => D.fps.map(f => `<option value="${f.id}" ${f.id === sel ? 'selected' : ''}>${esc(topicName(D.topic[f.topic_id]) + ' · ' + f.code + ': ' + f.title)}</option>`).join('');
const sheetById = id => D.sheets.find(s => s.id === +id);
const saveSheet = s => q(sb.from('sheets').update({ cols: s.cols, rows: s.rows, updated_at: new Date().toISOString() }).eq('id', s.id));

const ACT = {
  back() { history.length > 1 ? history.back() : location.hash = 'texts'; return false; },
  history(d) {
    const vs = D.versions.filter(v => v.segment_id === +d.v);
    $('#dlg').innerHTML = `<form method="dialog"><h2>Versions of this section</h2><p class="mute">Newest first. Every save is kept. <ins>Added</ins> and <del>removed</del> words are marked.</p>${vs.map((v, i) => `<div class="comment"><b>${esc(pname(v.author))}</b> <span class="mute">${new Date(v.created_at).toLocaleString()}${i === 0 ? ' · current' : ''}</span><div class="src" dir="auto">${vs[i + 1] ? diff(vs[i + 1].body, v.body) : trx(v.body)}</div>${d.l && i ? `<button class="btn" value="${v.id}">Put this one back</button>` : ''}</div>`).join('')}<div class="row"><button class="btn" value="no">Close</button></div></form>`;
    const dl = $('#dlg');
    dl.onclose = () => { const v = vs.find(x => String(x.id) === dl.returnValue), box = document.querySelector(`textarea[data-seg="${d.v}"]`); if (v && box) { box.value = v.body; toast('Put back. Save the draft to keep it.'); } dl.onclose = null; };
    dl.showModal(); return false;
  },
  segComment(d) {
    const cur = document.querySelector(`textarea[data-seg="${d.v}"]`)?.value ?? D.tr[d.v]?.body ?? '';
    form('Comment on section ' + esc(d.n), `<label class="field">Comment<textarea name="body" style="min-height:90px" placeholder="Write @Name to notify someone"></textarea></label>${cur ? `<label class="field">Suggest different wording (optional): change the translation below<textarea name="proposal" dir="auto" style="min-height:110px">${esc(cur)}</textarea></label>` : ''}`, 'Post comment', async f => {
      const proposal = f.proposal && f.proposal.trim() !== cur.trim() ? f.proposal.trim() : null, body = f.body.trim() || (proposal ? 'Suggested wording' : '');
      if (!body) throw Error('Write a comment or change the wording');
      await q(sb.from('job_comments').insert({ job_id: await jobId(+d.t, d.l), segment_id: +d.v, body, proposal })); toast(proposal ? 'Suggestion sent' : 'Comment posted');
    }); return false;
  },
  async acceptProposal(d) { await q(sb.rpc('accept_proposal', { comment: +d.v })); try { for (const k of Object.keys(localStorage)) if (k.startsWith('iqp-draft-')) localStorage.removeItem(k); } catch { } toast('The suggested wording is in'); },
  async unpublish(d) { if (!confirm('Take this translation off the website? It stays here, ready to publish again.')) return false; await q(sb.rpc('unpublish_job', { job: +d.v })); toast('Taken off the website'); },
  async copy(d) { await navigator.clipboard.writeText($(d.v).value); toast('Copied'); return false; },
  addAway() {
    form('When are you away?', `<div class="row"><label class="field">From<input type="date" name="from" required value="${today()}"></label><label class="field">Until<input type="date" name="to" required value="${today()}"></label></div><label class="field">Note (optional)<input type="text" name="note" placeholder="e.g. holiday"></label>`, 'Save', async f => {
      if (f.to < f.from) throw Error('The end date is before the start date');
      await q(sb.from('away').insert({ from_day: f.from, to_day: f.to, note: f.note || '' })); toast('Saved');
    }); return false;
  },
  async dropAway(d) { await q(sb.from('away').delete().eq('id', +d.v)); },
  helpLinks() {
    const h = D.help, row = (k, l) => `<label class="field">${l}<input type="url" name="${k}" value="${esc(h[k] || '')}" placeholder="https://" pattern="https://.+"></label>`;
    form('Video links', '<p class="mute">Paste the sharing link of each video, for example from Google Drive.</p>' + row('translate', 'How to translate') + row('proofread', 'How to proofread') + row('tour', 'Full tour (admins only)'), 'Save links', async f => {
      await q(sb.from('settings').upsert({ key: 'help_videos', value: { translate: f.translate, proofread: f.proofread, tour: f.tour } })); toast('Links saved');
    }); return false;
  },
  async sortComment(d) { await q(sb.rpc('sort_comment', { comment: +d.v, done: !!d.l })); toast(d.l ? 'Marked as sorted' : 'Reopened'); },
  pasteOld(d) {
    form('Paste an earlier translation', '<p class="mute">Paste the whole translation of this text, for example from a Word file. If it has the same number of sentences as the English, each one goes into its section and is saved as a draft. If not, it is shown above the sections for you to copy from.</p><label class="field">Translation<textarea name="body" required dir="auto" style="min-height:220px"></textarea></label>', 'Bring it in', async f => {
      const parts = sentences(f.body), boxes = [...document.querySelectorAll('textarea[data-seg]')];
      if (parts.length !== boxes.length) { sessionStorage.setItem(earlierKey(d.v, d.l), f.body.trim()); toast(`${parts.length} sentences, the English has ${boxes.length}. It is shown above the sections.`); return; }
      if (boxes.some(b => b.value.trim()) && !confirm('Some sections already have a translation. Replace them? The old ones stay in Earlier versions.')) return;
      await q(sb.rpc('save_translation', { t: +d.v, l: d.l, parts: boxes.map((b, i) => ({ segment_id: +b.dataset.seg, body: parts[i] })) }));
      sessionStorage.removeItem(earlierKey(d.v, d.l)); clearDrafts(d.l); toast('Saved as a draft. Check each section before sending it on.');
    }); return false;
  },
  langNotes(d) {
    form('Notes for ' + esc(langName(d.l)), `<p class="mute">Shown on every text in this language: agreed spellings, tone, how to write names and references.</p><label class="field">Notes<textarea name="body" dir="auto" style="min-height:220px">${esc(D.lang[d.l].notes)}</textarea></label>`, 'Save notes', async f => { await q(sb.rpc('set_language_notes', { l: d.l, body: f.body })); toast('Notes saved'); }); return false;
  },
  // A file Word opens, for people who proofread on paper or offline: one text, or every text of a set.
  async word(d) {
    const ids = d.s ? D.setItems.filter(i => i.set_id === +d.s).map(i => i.text_id).filter(id => D.segCount[id]) : [+d.v];
    if (!ids.length) return toast('Nothing to download yet', true), false;
    const L = D.lang[d.l], rtl = !!L.rtl, ln = langName(d.l);
    const parts = await Promise.all(ids.map(async id => {
      const segs = await q(sb.from('segments').select('id,n,body,italics').eq('text_id', id).order('n')), trs = await q(sb.from('segment_translations').select('segment_id,body').eq('lang', d.l).in('segment_id', segs.map(x => x.id)));
      const tr = Object.fromEntries(trs.map(x => [x.segment_id, x.body]));
      return wp(D.text[id].title, { h: 2 }) + wp(`${ln}: ${STATUS[jobOf(id, d.l).status]}`) + wt([['#', 'English', ln, 'Notes'], ...segs.map(x => [x.n, { v: x.body, r: x.italics || [] }, marked(tr[x.id]), ''])], [300, 2000, 2000, 700], rtl ? 2 : -1);
    }));
    const name = d.s ? D.sets.find(x => x.id === +d.s).name : D.text[ids[0]].title;
    if (d.pack) {
      const g = (await q(sb.from('sheets').select('cols,rows').ilike('name', 'glossary').limit(1)))[0], set = D.sets.find(x => x.id === +d.s), col = n => g ? g.cols.findIndex(c => String(c).trim().toLowerCase() === n) : -1, en = col('english'), tc = col(L.name.toLowerCase());
      const terms = en < 0 || tc < 0 ? [] : g.rows.filter(r => String(r[en] ?? '').trim() && String(r[tc] ?? '').trim()), list = t => t.split('\n').filter(x => x.trim()).map(x => wp('•  ' + x.trim())).join('');
      parts.unshift(wp(name, { h: 1 }) + wp(`Translator pack · ${ln} · ${ids.length} texts${set?.due ? ' · due ' + dmy(set.due) : ''}`, { b: true }) + wp('How to work', { h: 2 }) +
        ['Translate sentence by sentence into the ' + ln + ' column. Keep one sentence per row.', 'Keep brackets, numbers and Bible references exactly as in the English.', 'Use the agreed words from the glossary below.', 'Write questions in the Notes column.', 'When you are done, paste each text into the dashboard with "Paste an earlier translation", or send this file back.'].map((x, i) => wp(`${i + 1}.  ${x}`)).join('') +
        (L.notes ? wp('Notes for ' + ln, { h: 2 }) + list(L.notes) : '') + (L.checklist ? wp('What the proofreaders will check', { h: 2 }) + list(L.checklist) : '') +
        (terms.length ? wp('Glossary', { h: 2 }) + wt([['English', ln], ...terms.map(r => [r[en], r[tc]])], [2500, 2500], rtl ? 1 : -1) : ''));
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(docx(parts.join(wp(''))));
    a.download = ((d.pack ? 'Translator pack - ' : '') + name + ' (' + ln + ')').replace(/[\\/:*?"<>|]+/g, ' ') + '.docx'; a.click(); return false;
  },
  dropEarlier(d) { sessionStorage.removeItem(earlierKey(d.v, d.l)); },
  // Opens the real website page and puts this translation into the text's card. Nothing is saved or published.
  // ponytail: reaches into the site's page, so it only works while the dashboard and site share an address; a ?preview= mode in the site if they split
  async preview(d) {
    const t = D.text[+d.v], fp = textFps(t.id)[0]?.fp, rtl = D.lang[d.l].rtl;
    if (!fp) return toast('This text is not on any focus point yet', true), false;
    const body = [...document.querySelectorAll('textarea[data-seg]')].map(b => b.value.trim()).filter(Boolean).join(' ') ||
      (await q(sb.from('segment_translations').select('body,segments!inner(n,text_id)').eq('lang', d.l).eq('segments.text_id', t.id))).sort((a, b) => a.segments.n - b.segments.n).map(x => x.body).join(' ');
    if (!body) return toast('Nothing translated yet to preview', true), false;
    const w = window.open('../final/', '_blank');
    if (!w) return toast('Allow pop-ups for the dashboard to see the preview', true), false;
    // The site finds its pages in its own copy of the spreadsheet, so look the text up there rather than trusting our address.
    let page = null;
    for (let i = 0; i < 80 && !page; i++) {
      await new Promise(r => setTimeout(r, 250));
      let M; try { M = w.eval('typeof MODEL === "undefined" ? null : MODEL'); } catch { }
      const ns = M?.nodes?.filter(n => n.antecedents.some(a => a.title.trim() === t.title.trim()));
      if (ns) { page = ns.find(n => n.slug === fp.slug) || ns[0]; if (!page) break; }
    }
    if (!page) { w.close(); return toast('This text is not on the website yet, so there is nothing to preview', true), false; }
    w.location.hash = 'm/' + page.slug;
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 250));
      const card = [...(w.document?.querySelectorAll('.card') || [])].find(c => c.querySelector('.card-title')?.textContent.trim() === t.title.trim());
      const field = card && [...card.querySelectorAll('.field')].find(x => x.querySelector('.fk')?.textContent.trim() === 'Source Text');
      if (!field) continue;
      const v = field.querySelector('.fv'); v.innerHTML = trx(body); v.dir = rtl ? 'rtl' : 'auto'; v.style.textAlign = rtl ? 'right' : '';
      card.dataset.open = 'true'; card.querySelector('.tile-head')?.setAttribute('aria-expanded', 'true');
      const bar = w.document.createElement('div');
      bar.textContent = `Preview of the ${langName(d.l)} translation of "${t.title}". Nothing here is published.`;
      bar.style.cssText = 'position:sticky;top:0;z-index:99;background:#9b2c2c;color:#fff;padding:10px 16px;font:15px system-ui;text-align:center';
      w.document.body.prepend(bar); card.scrollIntoView({ block: 'center' }); return false;
    }
    toast('Could not find this text on the website page', true); return false;
  },
  async mfaOn() {
    for (const x of (await q(sb.auth.mfa.listFactors())).all.filter(x => x.status !== 'verified')) await q(sb.auth.mfa.unenroll({ factorId: x.id }));
    const e = await q(sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Phone' }));
    form('Turn on two-step sign-in', `<p>1. Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or similar) and scan this code.</p>
      <p class="center"><img src="${esc(e.totp.qr_code)}" alt="QR code to scan" width="200" height="200" style="background:#fff;padding:8px"></p>
      <p class="mute">Can't scan? Type this key into the app instead: <b style="word-break:break-all">${esc(e.totp.secret)}</b></p>
      <label class="field">2. Type the 6-digit code the app shows<input name="code" required inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"></label>`, 'Turn it on', async f => {
      await q(sb.auth.mfa.challengeAndVerify({ factorId: e.id, code: f.code.trim() })); toast('Two-step sign-in is on');
    }); return false;
  },
  async mfaOff() {
    if (can('accounts') && !confirm('Admins need two-step sign-in. Turn it off anyway?')) return false;
    if (!can('accounts') && !confirm('Turn off two-step sign-in?')) return false;
    for (const x of D.factors) await q(sb.auth.mfa.unenroll({ factorId: x.id }));
    await sb.auth.refreshSession(); toast('Two-step sign-in is off'); go(); return false;
  },
  async resetMfa(d) { if (!confirm(`Switch off two-step sign-in for ${D.person[d.v].name}? They can sign in with their password and set it up again.`)) return false; await q(sb.rpc('reset_second_step', { person: d.v })); toast('Reset'); },
  async install() { if (!installEvt) return redrawInstall(), false; installEvt.prompt(); await installEvt.userChoice; installEvt = null; },
  hush(d) { try { localStorage.setItem('iqp-hush-' + d.v, '1'); } catch { } },
  async pushOn() {
    if (await Notification.requestPermission() !== 'granted') { toast('Notifications were not allowed. You can allow them in the browser\'s site settings.', true); return; }
    const key = Uint8Array.from(atob(PUSH_KEY.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const sub = (await (await navigator.serviceWorker.ready).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })).toJSON();
    await q(sb.rpc('push_subscribe', { sub_endpoint: sub.endpoint, sub_p256dh: sub.keys.p256dh, sub_auth: sub.keys.auth }));
    toast('Notifications are on for this device');
  },
  async pushOff() { await dropPush(); toast('Notifications are off for this device'); },
  async pushTest() { await q(sb.rpc('push_test')); toast('Sent. It should appear in a few seconds.'); return false; },
  async photoDrop() { await q(sb.rpc('set_my_photo', { img: null })); toast('Photo removed'); },
  myName() { form('Your name', `<label class="field">Name<input type="text" name="name" required maxlength="60" value="${esc(D.me.name)}"></label><label class="field">Initials (up to 3 letters, shown in the tracker)<input type="text" name="initials" maxlength="3" value="${esc(D.me.initials || '')}"></label>`, 'Save', async f => { await q(sb.rpc('set_my_name', { new_name: f.name, new_initials: f.initials })); toast('Saved'); }); return false; },
  async signoutAll() { if (!confirm('Sign out on every device, including this one?')) return false; stopLive(); await dropPush().catch(() => { }); navigator.clearAppBadge?.().catch(() => { }); await sb.auth.signOut({ scope: 'global' }); D = null; login(); return false; },
  async signout() { stopLive(); await dropPush().catch(() => { }); navigator.clearAppBadge?.().catch(() => { }); await sb.auth.signOut({ scope: 'local' }); D = null; login(); return false; },
  openFp(d) {
    const xs = fpTexts(+d.v).filter(x => D.segCount[x.text_id]);
    if (xs.length === 1) location.hash = `text/${xs[0].text_id}/${d.l}`;
    else { ui.topic = String(D.fps.find(f => f.id === +d.v).topic_id); ui.lang = d.l; saveUi(); location.hash = 'texts'; }
    return false;
  },
  async saveTr(d) { await q(sb.rpc('save_translation', { t: +d.v, l: d.l, parts: segBodies() })); clearDrafts(d.l); toast('Draft saved'); },
  async submitTr(d) {
    const empty = [...document.querySelectorAll('textarea[data-seg]')].map((t, i) => t.value.trim() ? 0 : i + 1).filter(Boolean);
    if (empty.length) { document.querySelectorAll('textarea[data-seg]')[empty[0] - 1].focus(); return toast(`Section${empty.length > 1 ? 's' : ''} ${empty.join(', ')} ${empty.length > 1 ? 'are' : 'is'} still empty`, true), false; }
    await q(sb.rpc('save_translation', { t: +d.v, l: d.l, parts: segBodies() })); await q(sb.rpc('submit_job', { t: +d.v, l: d.l })); clearDrafts(d.l); toast('Sent to the proofreaders');
  },
  async suggest(d) {
    const rows = await q(sb.rpc('suggestions', { seg: +d.v, l: d.l }));
    const box = $('#sg-' + d.v), rtl = D.lang[d.l].rtl ? 'rtl' : '';
    box.innerHTML = rows.length ? rows.map((r, i) => `<div class="sugg"><span class="mute">${Math.round(r.similarity * 100)}% the same English: ${esc(r.english)}</span><div class="${rtl}" dir="auto">${trx(r.translation)}</div><button class="btn" data-act="useSugg" data-v="${d.v}" data-i="${i}">Copy into this section</button></div>`).join('') : '<div class="sugg">No similar translated sections yet.</div>';
    box._rows = rows; return false;
  },
  // Puts _marks_ around the selected words, or takes them away.
  italic(d) {
    const t = document.querySelector(`textarea[data-seg="${d.v}"]`), v = t.value; let a = t.selectionStart, b = t.selectionEnd;
    while (a < b && /\s/.test(v[a])) a++; while (b > a && /\s/.test(v[b - 1])) b--;
    if (a === b) return toast('Select the words first, then press Italic'), false;
    if (v[a - 1] === '_' && v[b] === '_') { a--; b++; }
    const s = v.slice(a, b), out = /_/.test(s) ? s.replace(/_/g, '') : s.replace(/[^\n]+/g, x => x.trim() ? x.replace(/^(\s*)(.*?)(\s*)$/, '$1_$2_$3') : x);
    t.focus(); t.setRangeText(out, a, b, 'select'); t.dispatchEvent(new Event('input', { bubbles: true })); return false;
  },
  useSugg(d) { const r = $('#sg-' + d.v)._rows[+d.i]; document.querySelector(`textarea[data-seg="${d.v}"]`).value = r.translation; toast('Copied. Adjust what is different.'); return false; },
  async comment(d) {
    const v = $('#cm').value.trim(); if (!v) return toast('Write a comment first', true), false;
    await q(sb.from('job_comments').insert({ job_id: await jobId(+d.v, d.l), body: v })); toast('Comment posted');
  },
  // ponytail: the checklist is asked in the browser only; enforce it in approve_job if someone skips it on purpose
  async approve(d) {
    const list = (D.lang[d.l]?.checklist || '').split('\n').map(x => x.trim()).filter(Boolean);
    if (!list.length) { await q(sb.rpc('approve_job', { job: +d.v })); toast('Approved'); return; }
    form('Before you approve', '<p class="mute">Tick each one to confirm.</p>' + list.map((x, i) => `<label class="ck"><input type="checkbox" name="c${i}" required> ${esc(x)}</label>`).join(''), 'Approve', async () => { await q(sb.rpc('approve_job', { job: +d.v })); toast('Approved'); }); return false;
  },
  langChecklist(d) {
    form('Approval checklist for ' + esc(langName(d.l)), `<p class="mute">One line each. Proofreaders tick every line before they can approve a text in this language. Leave it empty for no checklist.</p><label class="field">Checklist<textarea name="body" dir="auto" style="min-height:180px" placeholder="Names are spelled the agreed way&#10;Citations follow the agreed form">${esc(D.lang[d.l].checklist)}</textarea></label>`, 'Save checklist', async f => { await q(sb.rpc('set_language_checklist', { l: d.l, body: f.body })); toast('Checklist saved'); }); return false;
  },
  async place(d) {
    WORLD ||= await import('./world.js');
    const p = D.person[d.v];
    form(p.id === D.uid ? 'Where are you?' : 'Where is ' + esc(p.name) + '?', `<p class="mute">The team sees your star on the map. Only the country is needed.</p><label class="field">Country<input type="text" name="country" list="countries" required value="${esc(p.country)}" autocomplete="off"></label><datalist id="countries">${Object.keys(WORLD.PLACES).map(c => `<option value="${esc(c)}">`).join('')}</datalist><label class="field">City (optional)<input type="text" name="city" maxlength="80" value="${esc(p.city)}"></label>`, 'Save', async f => {
      const c = Object.keys(WORLD.PLACES).find(k => k.toLowerCase() === f.country.trim().toLowerCase());
      if (!c) throw Error('Choose a country from the list');
      await q(sb.rpc('set_place', { person: p.id, country: c, city: f.city })); toast('On the map');
    }); return false;
  },
  openFp(d) { ui.fp = d.v; saveUi(); location.hash = 'links'; return false; },
  pickFp(d) { ui.fp = d.v; saveUi(); scrollTo(0, 0); },
  thanks(d) { form('A thank-you to send', `<label class="field">Message<textarea name="body" style="min-height:150px">${esc(MILESTONES[+d.v][1])}</textarea></label>`, 'Copy', async f => { await navigator.clipboard.writeText(f.body); toast('Copied'); }); return false; },
  prayerAdd() { form('Prayer and praise', '<label class="field">A need, or something to give thanks for<textarea name="body" required maxlength="600" style="min-height:110px"></textarea></label>', 'Add', async f => { await q(sb.from('prayer').insert({ body: f.body.trim() })); toast('Added'); }); return false; },
  async prayerDone(d) { await q(sb.from('prayer').update({ answered: !!d.l }).eq('id', +d.v)); },
  async prayerDrop(d) { await q(sb.from('prayer').delete().eq('id', +d.v)); },
  sheetCsv() { csv('IQP sheet check', [['Sheet', 'Cell', 'Text', 'What to look at'], ...D.sheetReport.items.map(x => [x.sheet, x.cell, x.title, x.problem])]); return false; },
  async share(d) {
    let s = (await q(sb.from('shares').select('token,expires_at').eq('job_id', +d.v).gt('expires_at', new Date().toISOString()).limit(1)))[0];
    if (!s) s = await q(sb.from('shares').insert({ job_id: +d.v }).select('token,expires_at').single());
    form('A link to read this text', `<p class="mute">Anyone with this link can read this one text beside its translation, without an account, and nothing else. It stops working on ${new Date(s.expires_at).toLocaleDateString('en-GB', DMY)}.</p><label class="field">Link<input type="text" name="url" readonly value="${esc(new URL('read.html#' + s.token, location.href).href)}"></label><button type="button" class="btn d" data-act="unshare" data-v="${s.token}">Stop sharing now</button>`, 'Copy link', async f => { await navigator.clipboard.writeText(f.url); toast('Link copied'); });
    return false;
  },
  async unshare(d) { await q(sb.from('shares').delete().eq('token', d.v)); $('#dlg').close(); toast('That link no longer works'); return false; },
  reading() { ui.read = !ui.read; saveUi(); },
  fillq(d) { const b = $('#q'); b.value = d.v; b.dispatchEvent(new Event('input', { bubbles: true })); return false; },
  print() { window.print(); return false; },
  async syncNow() { await q(sb.rpc('sync_now')); toast('Asked for a sync. It takes about a minute.'); },
  async syncAnyway() { if (!confirm('Load the spreadsheet even though a lot is missing from it?\n\nTexts that are missing stay here with their translations. Focus points that are missing are removed.')) return false; await q(sb.rpc('sync_now', { anyway: true })); toast('Loading it. It takes about a minute.'); },
  async holdBack(d) { await q(sb.rpc('hold_back', { job: +d.v })); toast('Taken back. Translators no longer see it.'); },
  sendOut(d) {
    const ids = [...PICK], people = translatorsOf(d.l); if (!ids.length) return false;
    form(`Send out ${nOf(ids.length, 'text')} in ${esc(langName(d.l))}`, people.length ? `<label class="field">Who gets ${ids.length === 1 ? 'it' : 'them'}<select name="who"><option value="">Everyone who translates into ${esc(langName(d.l))} (${people.length}), first come first served</option>${people.map(p => { const a = D.away.find(x => x.user_id === p.id && x.to_day >= today()); return `<option value="${p.id}">${esc(p.name)}${a ? ` (away ${a.from_day > today() ? 'from ' + dmy(a.from_day) : 'until ' + dmy(a.to_day)})` : ''}</option>`; }).join('')}</select></label><label class="field">Due (optional)<input type="date" name="due" min="${today()}"></label><p class="mute">They get a notification. You can take a text back until someone starts on it.</p>` : `<p>Nobody translates into ${esc(langName(d.l))} yet. You can send ${ids.length === 1 ? 'it' : 'them'} out now, and the first translator you add will find ${ids.length === 1 ? 'it' : 'them'} waiting.</p>`, 'Send out', async f => {
      const n = await q(sb.rpc('send_out', { texts: ids, l: d.l, who: f.who || null, due_on: f.due || null }));
      PICK.clear(); toast(n === ids.length ? nOf(n, 'text') + ' sent out' : `${n} sent out, ${ids.length - n} left alone because someone else has them`);
    }); return false;
  },
  assignSet(d) {
    const texts = D.setItems.filter(i => i.set_id === +d.v).map(i => i.text_id).filter(id => D.segCount[id]), people = translatorsOf(d.l);
    if (!texts.length) return toast('This set has no texts with English yet', true), false;
    form(`Assign all ${texts.length} texts in ${esc(langName(d.l))}`, `<label class="field">Person<select name="who"><option value="">Everyone who translates into ${esc(langName(d.l))}</option>${people.map(p => { const a = D.away.find(x => x.user_id === p.id && x.to_day >= today()); return `<option value="${p.id}">${esc(p.name)}${a ? ` (away ${a.from_day > today() ? 'from ' + dmy(a.from_day) : 'until ' + dmy(a.to_day)})` : ''}</option>`; }).join('')}</select></label><label class="field">Due<input type="date" name="due"></label><p class="mute">Texts already being checked or finished keep going as they are; they are only given the new person and date.</p>`, 'Assign', async f => {
      await q(sb.rpc('send_out', { texts, l: d.l, who: f.who || null, due_on: f.due || null, take: !!f.who }));
      toast(`${nOf(texts.length, 'text')} sent out`);
    }); return false;
  },
  async changes(d) { await q(sb.rpc('request_changes', { job: +d.v, note: $('#cm').value })); toast('Sent back to the translator'); },
  async publish(d) { await q(sb.rpc('publish_job', { job: +d.v })); toast('Published'); },
  assign(d) {
    const j = jobOf(+d.v, d.l), people = translatorsOf(d.l);
    form('Assign', `<label class="field">Person<select name="who"><option value="">Nobody</option>${people.map(p => { const a = awayOn(p.id, today()) || D.away.find(x => x.user_id === p.id && x.to_day >= today()); return `<option value="${p.id}" ${p.id === j.assignee ? 'selected' : ''}>${esc(p.name)}${a ? ` (away ${a.from_day > today() ? 'from ' + dmy(a.from_day) : 'until ' + dmy(a.to_day)})` : ''}</option>`; }).join('')}</select></label><label class="field">Due<input type="date" name="due" value="${esc(j.due || '')}"></label>`, 'Save', async f => {
      if (j.id) await q(sb.rpc('assign_job', { job: j.id, who: f.who || null, due_on: f.due || null }));
      else await q(sb.rpc('send_out', { texts: [+d.v], l: d.l, who: f.who || null, due_on: f.due || null, take: true }));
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
    form('Add text', `<div class="note"><b>This does not reach the website yet.</b> The website still reads the English from the Excel sheet, so add new texts there too.</div><label class="field">Focus point<select name="fp">${fpOptions()}</select></label><label class="field">Tradition<select name="tradition">${trads.map(t => `<option>${esc(t)}</option>`).join('')}</select></label>${F('title', 'Title', '', 'e.g. Targum Sheni to Esther 1:2')}<label class="field">English source text<textarea name="body" required></textarea></label>`, 'Add text', async f => {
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
    q(sb.from('texts').select('refs,source_key').eq('id', +d.v).single()).then(({ refs, source_key }) => {
      const rows = [...refs, ...[{ system: 'Old' }, { system: 'New' }, { system: 'Third' }].slice(refs.length)], t = D.text[+d.v];
      const own = source_key == null, trads = [...new Set(D.texts.map(x => x.tradition))];   // the spreadsheet decides the title of its own texts
      form('Date and references', (own ? F('title', 'Title', t.title) + `<label class="field">Tradition<select name="tradition">${trads.map(x => `<option ${x === t.tradition ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>` : '') + `<div class="row"><label class="field">Presumed composition date<input type="text" name="cl" value="${esc(t.composed_label || '')}" placeholder="e.g. ca. 4th to 5th century AD"></label>
        <label class="field">Year for timelines (minus for BC)<input type="number" name="cy" value="${t.composed_year ?? ''}" placeholder="e.g. 400"></label></div>
        <p class="mute">The same passage under each referencing system. Leave a reference empty to remove it.</p>` +
        rows.map((r, i) => `<div class="row"><label class="field">System<input type="text" name="s${i}" value="${esc(r.system)}"></label><label class="field">Reference<input type="text" name="r${i}" value="${esc(r.ref || '')}" placeholder="e.g. 1.155"></label></div>`).join(''), 'Save', async f => {
        const next = rows.map((_, i) => ({ system: f['s' + i].trim(), ref: f['r' + i].trim() })).filter(r => r.ref);
        if (next.some(r => !r.system)) throw Error('Give every reference the name of its system.');
        await q(sb.from('texts').update({ ...(own ? { title: f.title.trim(), tradition: f.tradition } : {}), refs: next, composed_label: f.cl.trim(), composed_year: f.cy === '' ? null : Math.round(+f.cy) }).eq('id', +d.v)); toast('Saved');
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
  async msOpen(d) { const { data, error } = await sb.storage.from('manuscripts').createSignedUrl(d.v, 300); if (error) return toast(error.message, true), false; window.open(data.signedUrl, '_blank', 'noopener'); return false; },
  async msFileDrop(d) { if (!confirm('Remove this file?')) return false; const { error } = await sb.storage.from('manuscripts').remove([d.l]); if (error) return toast(error.message, true), false; await q(sb.from('manuscript_files').delete().eq('id', +d.v)); toast('File removed'); },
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
      <p class="mute" style="margin:14px 0 4px">One on each line: a reference, a web address, or both as <b>Reference | https://...</b></p>
      ${MSKINDS.map(([k, label, ph]) => `<label class="field">${label}<textarea name="links_${k}" style="min-height:58px" placeholder="${ph}">${esc((m.links || []).filter(l => (l.kind || 'scan') === k).map(l => [l.label, l.url].filter(Boolean).join(' | ')).join('\n'))}</textarea></label>`).join('')}
      <label class="field">Notes<textarea name="notes" style="min-height:80px">${esc(m.notes || '')}</textarea></label>`, 'Save', async f => {
      const links = MSKINDS.flatMap(([k]) => parseLinks(f['links_' + k]).map(l => ({ kind: k, ...l }))), bad = links.find(l => l.url && !/^https?:\/\/[^\s<>"']+$/i.test(l.url));
      if (bad) throw Error('This is not a web address: ' + bad.url + '. It has to start with https://');
      const row = { name: f.name, shelf_mark: f.shelf_mark, library: f.library, language: f.language, date_label: f.date_label, dating: f.dating, copy_of: f.copy_of ? +f.copy_of : null, text_id: f.text_id ? +f.text_id : null, translate_this: !!f.translate_this, notes: f.notes, links, updated_at: new Date().toISOString() };
      if (m.id) await q(sb.from('manuscripts').update(row).eq('id', m.id)); else await q(sb.from('manuscripts').insert(row));
      toast('Manuscript saved');
    }); return false;
  },
  editSet(d) {
    const s = D.sets.find(x => x.id === +d.v) || { status: 'preparing' };
    form(s.id ? 'Edit set' : 'New set', F('name', 'Name', s.name, 'e.g. Set 4: Alexander') + `<label class="field">Status<select name="status">${Object.entries(SETSTAT).map(([k, v]) => `<option value="${k}" ${k === s.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="field">Waiting for (if it is waiting)<input type="text" name="waiting_on" value="${esc(s.waiting_on || '')}" placeholder="e.g. finding the Arabic manuscript"></label><label class="field">Due<input type="date" name="due" value="${esc(s.due || '')}"></label><p class="mute">When you set it to “${SETSTAT.sent}”, its texts go to everyone who translates into your languages, and they are notified.</p>`, 'Save', async f => {
      const row = { name: f.name, status: f.status, waiting_on: f.waiting_on, due: f.due || null };
      if (s.id) await q(sb.from('text_sets').update(row).eq('id', s.id)); else await q(sb.from('text_sets').insert(row));
      let n = 0;   // newly sent: its texts go out in every language that has translators and that this person organises
      if (f.status === 'sent' && s.status !== 'sent') {
        const texts = D.setItems.filter(i => i.set_id === s.id).map(i => i.text_id).filter(t => D.segCount[t]);
        if (texts.length) for (const l of D.langs) if ((D.myLangs.includes(l.code) || can('overview')) && translatorsOf(l.code).some(p => !hasPerm(p.id, 'accounts'))) { await q(sb.rpc('send_out', { texts, l: l.code, who: null, due_on: f.due || null })); n++; }
      }
      toast(n ? `Set saved, and its texts sent out in ${nOf(n, 'language')}` : 'Set saved');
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
  claim(d) { return q(sb.rpc('claim_job', { t: +d.v, l: d.l })).then(() => toast('It is yours')); },
  async release(d) { if (!confirm('Give this text back, so someone else can take it? What you saved stays.')) return false; await q(sb.rpc('release_job', { t: +d.v, l: d.l })); toast('Given back'); },
  async dropText(d) { if (!confirm(`Delete "${D.text[+d.v]?.title}"?`)) return false; await q(sb.rpc('delete_text', { t: +d.v })); toast('Deleted'); location.hash = 'texts'; return false; },
  async dropSet(d) { if (!confirm(`Delete the set "${D.sets.find(x => x.id === +d.v)?.name}"? The texts and translations in it stay.`)) return false; await q(sb.from('text_sets').delete().eq('id', +d.v)); toast('Set deleted'); },
  async removeAccess(d) { if (!confirm(`Remove ${pname(d.v)}'s access? They are signed out and can no longer see anything. Their work and name stay. To let them back in, give them a role again under Edit.`)) return false; await q(sb.rpc('remove_access', { person: d.v })); toast('Access removed'); },
  toCal(d) { const m = D.meets.find(x => x.id === +d.v), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([icsText(m)], { type: 'text/calendar' })); a.download = 'meeting.ics'; a.click(); return false; },
  announce(d) {
    const a = D.ann?.find(x => x.id === +d.v);
    form(a ? 'Edit announcement' : 'Post announcement', `<label class="field">Message<textarea name="body" required style="min-height:110px">${esc(a?.body || '')}</textarea></label>${a ? '<p class="mute">Nobody is notified again.</p>' : ''}` + audience(a), a ? 'Save' : 'Post', async (f, fd) => {
      const row = { body: f.body, ...readAudience(fd) };
      if (a) await q(sb.from('announcements').update(row).eq('id', a.id)); else await q(sb.from('announcements').insert(row));
      toast(a ? 'Saved' : 'Posted');
    }); paintAudience(); return false;
  },
  async dropAnn(d) { if (!confirm('Remove this announcement for everyone?')) return false; await q(sb.from('announcements').delete().eq('id', +d.v)); toast('Removed'); },
  askDates() {
    const z = myZone(), now = inZone(new Date(), z).slice(0, 10), monday = Date.parse(now) - (new Date(now).getUTCDay() + 6) % 7 * 864e5;
    // ponytail: six months ahead covers planning a meeting; raise the number if anyone needs further
    const days = Array.from({ length: 182 }, (_, i) => new Date(monday + i * 864e5).toISOString().slice(0, 10));
    const hour = (n, l, v) => `<label class="field">${l}<select name="${n}">${Array.from({ length: 25 }, (_, h) => `<option value="${h}" ${h === v ? 'selected' : ''}>${h === 24 ? 'midnight' : hourName(h + ':00')}</option>`).join('')}</select></label>`;
    form('Ask about dates', F('title', 'What is it for?', 'Team meeting') + `<p><b>Which dates?</b></p><div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span class="mute">${d}</span>`).join('')}${days.map(d => `<label><input type="checkbox" name="days" value="${d}" ${d < now ? 'disabled' : ''} aria-label="${dayName(d)}"><span>${dayName(d).split(' ').slice(1).join(' ')}</span></label>`).join('')}</div>
      <div class="row">${hour('from', 'From (your time)', 9)}${hour('to', 'Until', 21)}<label class="field">Boxes of<select name="step"><option value="60">1 hour</option><option value="30">30 minutes</option></select></label></div><p class="mute">Each person gets a notification and sees these hours in their own time.</p>${audience()}`, 'Ask', async (f, fd) => {
      const picked = fd.getAll('days'), slots = [];
      if (!picked.length) throw Error('Choose at least one date');
      if (+f.to <= +f.from) throw Error('"Until" has to be later than "From"');
      for (const d of picked) for (let h = +f.from * 60; h < +f.to * 60; h += +f.step) { const t = fromZone(`${d}T${String(Math.floor(h / 60)).padStart(2, '0')}:${String(h % 60).padStart(2, '0')}`, z); if (t > new Date()) slots.push(t.toISOString()); }
      if (!slots.length) throw Error('Those hours have already passed');
      if (slots.length > 800) throw Error('That is too many hours to choose from. Pick fewer dates or a shorter part of the day.');
      await q(sb.from('date_polls').insert({ title: f.title, slots: [...new Set(slots)], ...readAudience(fd) })); toast('Sent');
    }); paintAudience(); return false;
  },
  async dropPoll(d) { if (!confirm('Remove this poll and all its answers?')) return false; await q(sb.from('date_polls').delete().eq('id', +d.v)); toast('Removed'); },
  meeting(d) {
    const p = D.polls.find(x => x.id === +d.v), m = D.meets.find(x => x.id === +d.e), z = myZone();   // p: a poll's best time was chosen; m: an existing meeting
    const when = m ? inZone(new Date(m.starts_at), z) : p ? inZone(new Date(+d.l), z) : '';
    form(m ? 'Edit meeting' : 'Schedule meeting', F('title', 'Title', m?.title || p?.title || 'Team meeting') + `<label class="field">Date and time (your time)<input type="datetime-local" name="when" value="${when}" required></label>
      <label class="field">Link to join (Zoom or similar)<input type="url" name="link" value="${esc(m?.link || '')}" placeholder="https://…"></label>
      ${m ? '' : `<div class="row"><label class="field">Repeats<select name="every"><option value="0">Does not repeat</option><option value="1">Every week</option><option value="2">Every 2 weeks</option><option value="4">Every 4 weeks</option></select></label><label class="field">How many times<input type="number" name="times" min="2" max="26" value="6"></label></div>`}
      <label class="field">Agenda<textarea name="agenda" style="min-height:90px">${esc(m?.agenda || '')}</textarea></label>${m ? `<label class="field">Notes from the meeting<textarea name="notes" style="min-height:90px">${esc(m.notes)}</textarea></label><p class="mute">People are only told if you change the time.${m.series ? ' This changes this date only, not the others.' : ''}</p>` : ''}` + audience(m || p), m ? 'Save' : 'Schedule', async (f, fd) => {
      if (f.link && !/^https?:\/\//.test(f.link)) throw Error('The link has to start with https://');
      const row = { title: f.title, agenda: f.agenda, link: f.link.trim(), ...readAudience(fd) };
      if (m) { await q(sb.from('meetings').update({ ...row, notes: f.notes, ...(f.when !== when ? { starts_at: fromZone(f.when, z).toISOString() } : {}) }).eq('id', m.id)); return toast('Saved'); }
      const every = +f.every, series = every ? crypto.randomUUID() : null, n = every ? Math.min(26, Math.max(2, +f.times || 2)) : 1;
      // the same clock time on each date, also after the clocks change
      await q(sb.from('meetings').insert(Array.from({ length: n }, (_, i) => ({ ...row, series, starts_at: fromZone(new Date(Date.parse(f.when + 'Z') + i * every * 6048e5).toISOString().slice(0, 16), z).toISOString() }))));
      if (p) await q(sb.from('date_polls').update({ closed: true }).eq('id', p.id));
      toast('Meeting scheduled, and the people it is for have been told');
    }); paintAudience(); return false;
  },
  dropMeeting(d) {
    const m = D.meets.find(x => x.id === +d.v), later = m.series && D.meets.some(x => x.series === m.series && x.starts_at > m.starts_at);
    form('Cancel meeting', `<p>"${esc(m.title)}", ${esc(new Date(m.starts_at).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }))}. The people it is for are told.</p>${later ? '<label class="field">Which ones?<select name="which"><option value="one">Only this date</option><option value="on">This date and all later ones</option></select></label>' : ''}`, 'Cancel the meeting', async f => {
      const del = sb.from('meetings').delete(); await q(f.which === 'on' ? del.eq('series', m.series).gte('starts_at', m.starts_at) : del.eq('id', m.id)); toast('Meeting cancelled');
    }); return false;
  },
  async person(d) {
    const u = D.person[d.v], R = can('roles'), old = can('accounts') ? (await q(sb.rpc('usernames'))).find(x => x.id === u.id)?.username : '';
    const roles = D.userRoles.filter(r => r.user_id === u.id).map(r => r.role), mine = D.userLangs.filter(r => r.user_id === u.id);
    const langs = mine.filter(r => r.level === 'main').map(r => r.lang), maybe = mine.filter(r => r.level === 'possible').map(r => r.lang);
    form('Edit ' + esc(u.name), F('name', 'Name', u.name) + (old ? F('username', 'Username (what they sign in with, before @intertextualquran.com)', old) : '') + F('initials', 'Initials (as used in the tracker)', u.initials) +
      (R ? `<p><b>Roles</b></p>${checks('roles', D.roles.map(r => [r.key, r.name]), roles)}` : '') + langChecks(langs, maybe), 'Save', async (f, fd) => {
      const mail = old && f.username.trim() !== old ? await q(sb.rpc('set_username', { person: u.id, username: f.username })) : '';   // first, so a taken username changes nothing
      await q(sb.from('profiles').update({ name: f.name, initials: f.initials.toUpperCase() }).eq('id', u.id));
      if (R) { await q(sb.from('user_roles').delete().eq('user_id', u.id)); const r = fd.getAll('roles'); if (r.length) await q(sb.from('user_roles').insert(r.map(role => ({ user_id: u.id, role })))); }
      const l = fd.getAll('langs'), m = fd.getAll('maybe').filter(x => !l.includes(x));
      await q(sb.from('user_langs').delete().eq('user_id', u.id));
      if (l.length + m.length) await q(sb.from('user_langs').insert([...l.map(lang => ({ user_id: u.id, lang, level: 'main' })), ...m.map(lang => ({ user_id: u.id, lang, level: 'possible' }))]));
      toast(f.name + ' updated');
      if (mail) setTimeout(() => form('Tell ' + esc(f.name), `<p class="mute">The old username no longer works. Copy this and send it to them yourself.</p><label class="field">Message<textarea name="body" style="min-height:130px">${esc(`Hi ${f.name}, your username for the IQP Dashboard is now ${mail}\n\nYour password is still the same.`)}</textarea></label>`, 'Copy', async g => { await navigator.clipboard.writeText(g.body); toast('Copied'); }), 400);
    });
    // The username follows the name while it was made from it; typing in the username stops that.
    const n = $('#dlg [name=name]'), un = $('#dlg [name=username]'), made = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
    let follow = un && un.value === made(u.name);
    if (un) { un.oninput = () => follow = false; n.oninput = () => { if (follow) un.value = made(n.value) || old; }; }
    return false;
  },
  async addPerson() {
    const sets = (await all('text_sets')).filter(x => x.status !== 'done'), items = await all('text_set_items');
    form('Create account', F('name', 'Name') + F('email', 'Project email', '', 'name@intertextualquran.com', 'email') +
      F('password', 'Password (at least 10 characters)', newPassword()) +
      `<p><b>Roles</b></p>${checks('roles', D.roles.map(r => [r.key, r.name]), ['translator'])}${langChecks([], [])}
      ${sets.length ? `<div class="row"><label class="field" style="flex:1">First set to assign (optional)<select name="set"><option value="">None</option>${sets.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label><label class="field">Due<input type="date" name="due"></label></div>` : ''}
      <p class="mute">Next you get a welcome message to send them, with their sign-in details.</p>`, 'Create account', async (f, fd) => {
      const id = await q(sb.rpc('create_account', { email: f.email, password: f.password, name: f.name, roles: fd.getAll('roles'), langs: fd.getAll('langs'), maybe: fd.getAll('maybe') })), lang = fd.getAll('langs')[0], set = sets.find(x => x.id === +f.set);
      let texts = set && lang ? items.filter(i => i.set_id === set.id).map(i => i.text_id).filter(t => D.segCount[t]) : [];
      if (texts.length) try { await q(sb.rpc('send_out', { texts, l: lang, who: id, due_on: f.due || null, take: true })); } catch (e) { texts = []; toast('The account is ready, but the set was not assigned: ' + e.message, true); }
      const msg = `Hi ${f.name}, welcome to the IQP Dashboard! 🎉\n\nLink: ${location.href.split('#')[0]}\nUsername: ${f.email}\nInitial password: ${f.password}\n\nGo to "Your account" to change your password, and download the dashboard as an app for quicker access. The Help page shows how everything works in a few minutes.${texts.length ? `\n\nYour first texts are waiting for you under "My work": ${set.name} (${texts.length} texts${f.due ? ', due ' + dmy(f.due) : ''}).` : ''}\n\nSo glad to have you with us!`;
      setTimeout(() => form('Welcome message for ' + esc(f.name), `<p class="mute">Copy it and send it to them yourself, for example on WhatsApp. The dashboard does not send it, and their @intertextualquran.com address is only for signing in, not an inbox. The password is not shown again.</p><label class="field">Message<textarea name="body" style="min-height:300px">${esc(msg)}</textarea></label>`, 'Copy', async g => { await navigator.clipboard.writeText(g.body); toast('Copied'); }), 400);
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
  addRole() { form('Create role', F('name', 'Role name', '', 'e.g. Communications') + '<p class="mute">It starts with no permissions. Tick what it can do in the table.</p>', 'Create role', async f => { await q(sb.from('roles').insert({ key: f.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name: f.name })); toast(f.name + ' created'); }); return false; },
  async note(d) { const n = D.notes.find(x => x.id === +d.v); await q(sb.from('notifications').update({ read: true }).eq('id', n.id)); location.hash = noteHash(n.link); return false; },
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
// A photo is cut to a square and shrunk to 160px in the browser, so only a few kilobytes are stored.
async function smallPhoto(file) {
  const bmp = await createImageBitmap(file), side = Math.min(bmp.width, bmp.height), c = Object.assign(document.createElement('canvas'), { width: 160, height: 160 });
  c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 160, 160);
  return c.toDataURL('image/jpeg', 0.82);
}
document.addEventListener('change', async e => {
  if (e.target.id === 'cl' || e.target.id === 'ck') { ui[e.target.id] = e.target.value; PICK.clear(); saveUi(); e.target.blur(); return go(); }
  if (e.target.dataset.pick) { const id = +e.target.dataset.pick; if (e.target.checked) PICK.add(id); else PICK.delete(id); return pickLabel(); }
  if (e.target.id === 'pickall') { for (const b of document.querySelectorAll('[data-pick]')) if (!b.closest('tr').hidden) { b.checked = e.target.checked; if (b.checked) PICK.add(+b.dataset.pick); else PICK.delete(+b.dataset.pick); } return pickLabel(); }
  if (e.target.dataset.msfile && e.target.files[0]) {
    const file = e.target.files[0], id = +e.target.dataset.msfile;
    if (file.size > 52428800) return toast('That file is over 50 MB', true);
    // the stored name is plain letters and digits; the real name is kept beside it
    const path = id + '/' + Date.now() + '-' + file.name.normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);
    toast('Uploading ' + file.name + '…');
    const { error } = await sb.storage.from('manuscripts').upload(path, file, { contentType: file.type || 'application/octet-stream' });
    if (error) return toast(error.message, true);
    try { await q(sb.from('manuscript_files').insert({ manuscript_id: id, kind: e.target.dataset.kind, path, name: file.name.slice(0, 200), size: file.size })); } catch (x) { await sb.storage.from('manuscripts').remove([path]); return toast(x.message, true); }
    toast('File added'); return go();
  }
  if (e.target.id === 'photo' && e.target.files[0]) { try { await q(sb.rpc('set_my_photo', { img: await smallPhoto(e.target.files[0]) })); toast('Photo saved'); go(); } catch (x) { toast(x.message?.includes('decode') || x.name === 'InvalidStateError' ? 'That file is not a picture' : x.message, true); } return; }
  if (e.target.id === 'mytz') { await q(sb.rpc('set_my_tz', { zone: e.target.value || null })); toast('Time zone saved'); return go(); }
  if (e.target.dataset.nkind) { const off = [...document.querySelectorAll('[data-nkind]')].filter(b => !b.checked).map(b => b.dataset.nkind); await q(sb.rpc('set_my_muted', { kinds: off })); D.me.muted = off; return toast('Saved'); }
  const t = e.target;
  try {
    if (t.dataset.copied) { await q(sb.from('english_edits').update({ copied: t.checked }).eq('id', +t.dataset.copied)); toast(t.checked ? 'Ticked off' : 'Marked as not copied'); return; }
    if (['tm', 'jl', 'topic', 'tf', 'lang', 'set', 'cmp', 'fp', 'ul', 'since', 'ttopic'].includes(t.id)) { ui[t.id] = t.value; saveUi(); return go(); }
    if (t.id === 'hq') { ui.sq = t.value; if (location.hash === '#search') return go(); location.hash = '#search'; return; }
    if (t.id === 'bm') { ui.bm = t.value; return go(); }
    if (t.id === 'tz') { ui.zone = t.value; saveUi(); return go(); }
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
  if (e.target.dataset.seg) { try { localStorage.setItem(draftKey(e.target.dataset.seg, location.hash.split('/')[2]), e.target.value); } catch { } return; }
  if (e.target.id !== 'q') return;
  const v = e.target.value.toLowerCase();
  document.querySelectorAll('table.long').forEach(t => { t.classList.remove('long'); t.nextElementSibling?.remove(); });
  document.querySelectorAll('[data-s]').forEach(x => x.hidden = !x.dataset.s.includes(v));
  document.querySelectorAll('tr.grp').forEach(g => { let n = g.nextElementSibling, on = false; while (n && !n.classList.contains('grp')) { if (!n.hidden) on = true; n = n.nextElementSibling; } g.hidden = !on; });
});

document.addEventListener('mousedown', e => { if (e.target.closest('[data-act=italic]')) e.preventDefault(); });   // keeps the words selected
document.addEventListener('keydown', e => {
  const t = e.target;
  if (e.key === '/' && !t.matches?.('input, textarea, select, [contenteditable]') && !$('dialog[open]')) { e.preventDefault(); return $('#hq')?.focus(); }
  if (!t.dataset?.seg || !(e.ctrlKey || e.metaKey)) return;
  if (e.key === 's') { e.preventDefault(); $('[data-act=saveTr]')?.click(); }
  if (e.key === 'i') { e.preventDefault(); ACT.italic({ v: t.dataset.seg }); }
  if (e.key === 'Enter') { e.preventDefault(); const xs = [...document.querySelectorAll('textarea[data-seg]')]; xs[xs.indexOf(t) + (e.shiftKey ? -1 : 1)]?.focus(); }
});
const tipBox = document.createElement('div'); tipBox.id = 'tip'; tipBox.setAttribute('role', 'tooltip'); document.body.append(tipBox);
function tipShow(e) {
  const m = e.target.closest?.('[data-tip]') || e.target.querySelector?.('[data-tip]');
  if (!m) return tipBox.classList.remove('on');
  const [a, ...rest] = m.dataset.tip.split('|'); tipBox.textContent = '';
  const b = document.createElement('b'); b.textContent = a; tipBox.append(b);
  for (const r of rest) { const d = document.createElement('span'); d.textContent = r; tipBox.append(d); }
  const box = m.getBoundingClientRect(), x = e.clientX ?? box.left + box.width / 2, y = e.clientY ?? box.top;
  tipBox.classList.add('on'); tipBox.style.left = Math.max(8, Math.min(x + 14, innerWidth - tipBox.offsetWidth - 8)) + 'px'; tipBox.style.top = Math.max(8, y - tipBox.offsetHeight - 12) + 'px';
}
document.addEventListener('pointermove', tipShow); document.addEventListener('focusin', tipShow);
document.addEventListener('focusout', () => tipBox.classList.remove('on')); addEventListener('hashchange', () => tipBox.classList.remove('on')); addEventListener('scroll', () => tipBox.classList.remove('on'), true);
document.addEventListener('toggle', e => { const g = e.target; if (!g.classList?.contains('navgrp') || localStorage.getItem('iqp-mini') === '1') return; (ui.shut ||= { ...SHUT })[g.dataset.g] = !g.open; saveUi(); }, true);
document.addEventListener('focusout', async e => {
  const t = e.target;
  if (!t.dataset?.seg || t.value === t.defaultValue || e.relatedTarget?.closest?.('[data-act=saveTr],[data-act=submitTr]')) return;
  const [, id, lang] = location.hash.slice(1).split('/'), v = t.value;
  try {
    await q(sb.rpc('save_translation', { t: +id, l: lang, parts: [{ segment_id: +t.dataset.seg, body: v }] }));
    if (t.isConnected && t.value === v) t.defaultValue = v;
    try { localStorage.removeItem(draftKey(t.dataset.seg, lang)); } catch { }
  } catch { toast('Could not save just now. Your typing is kept on this computer.', true); }
});

go();
