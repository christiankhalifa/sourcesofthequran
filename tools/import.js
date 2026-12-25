// Brings the database spreadsheet (and, if given, the Excel translation tracker) into Postgres.
// Run it again whenever Mary's sheet changes: it updates in place and keeps every translation.
//   - texts and focus points are recognised by their spreadsheet key, not by row order
//   - English that changed marks its translations "needs update" (the old English is kept for the translator)
//   - links and section ranges added by hand in the dashboard are left alone
//   - texts that disappear from the sheet are kept, with their translations, and listed
// Usage: node tools/import.js [--db=<sheet.xlsx>] [--reset] [path/to/tracker.xlsx]
//   --db=<file>  another copy of the database spreadsheet, e.g. Mary's master copy (default: final/IQP_Database (Suha).xlsx)
//   --reset      empties the content tables first (this deletes translations; local use only)
//   --test       runs the self-checks and exits
// DATABASE_URL defaults to the local Supabase database.
const XLSX = require('../final/xlsx.full.min.js'), fs = require('fs'), path = require('path'), { Client } = require('pg');
const DB = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const args = process.argv.slice(2), reset = args.includes('--reset'), trackerPath = args.find(a => !a.startsWith('--'));
const dbArg = args.find(a => a.startsWith('--db='));
const SHEET_FILE = dbArg ? dbArg.slice(5) : path.join(__dirname, '..', 'final', 'IQP_Database (Suha).xlsx');
// Columns that describe this use of a text under one focus point, rather than the text itself.
const PER_USE = ['Timestamp', 'Antecedent Unit', 'Noted by', 'Noted By', 'Notes', 'Owner', 'Significance', 'Overlap', 'Amalgamation', 'Conflation'];
const OWN = ['Focus Point', 'Antecedent', 'Broad Topic', 'Subtopic', 'Long Focus Point', 'Qur’anic Reference(s)', 'Qur’anic Unit(s)', 'Source Text', 'Presumed Composition Date'];

const slugify = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clean = v => String(v ?? '').trim();
// Paragraphs, then sentences; "[…]" and quotes stay with their sentence.
const segment = text => clean(text).split(/\n\s*\n|\r?\n/).flatMap(p =>
  p.trim().split(/(?<=[.!?…][”’"')\]]*)\s+(?=[“‘"'(\[A-Z0-9])/)).map(s => s.trim()).filter(Boolean);

// Italics in a cell, as [from, to] ranges into the cell's trimmed text. Only rich-text runs count, the way
// Tom marks book titles; a cell set in italics as a whole has none in this sheet.
const XML = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function italicsOf(cell) {
  if (!cell || !cell.r) return [];
  const runs = [...String(cell.r).matchAll(/<r>([\s\S]*?)<\/r>/g)].map(([, r]) => {
    const pr = (r.match(/<rPr>[\s\S]*?<\/rPr>/) || [''])[0], i = /<i(\s+val="(1|true)")?\s*\/>/.test(pr);
    const t = [...r.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join('').replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => XML[k]);
    return { t, i };
  });
  const full = runs.map(r => r.t).join(''), lead = full.length - full.trimStart().length, out = [];
  if (full.trim() !== clean(cell.w ?? cell.v)) return [];   // runs don't add up to the text: leave it plain
  let at = -lead;
  for (const r of runs) { const a = Math.max(0, at), b = Math.min(full.trim().length, at + r.t.length); if (r.i && b > a && r.t.trim()) out.push([a, b]); at += r.t.length; }
  return out;
}
// The ranges that fall inside one section, counted from the section's start.
const within = (ranges, from, len) => ranges.map(([a, b]) => [Math.max(a, from) - from, Math.min(b, from + len) - from]).filter(([a, b]) => b > a);
function sectionsOf(source, ranges) {
  let at = 0;
  return segment(source).map(body => { const i = source.indexOf(body, at); at = i + body.length; return { body, italics: i < 0 ? [] : within(ranges, i, body.length) }; });
}

// Things in a source text that are probably slips: a word typed twice, "The she" for "Then she", a bracket or quote never closed.
function slips(text) {
  const out = [], twice = text.match(/\b(\p{L}{2,})\s+\1\b/iu);
  if (twice && !/^(that|had|her|very|so|no|bye|ha|out)$/i.test(twice[1])) out.push(`The word "${twice[1]}" is there twice in a row`);
  const the = text.match(/\bThe (she|he|they|it|we|you|I)\b/);
  if (the) out.push(`"${the[0]}" is probably "Then ${the[1]}"`);
  for (const [a, b, name] of [['[', ']', 'square bracket'], ['(', ')', 'bracket'], ['“', '”', 'quotation mark']]) {
    const n = text.split(a).length - text.split(b).length;
    if (n) out.push(`${Math.abs(n)} ${name}${Math.abs(n) > 1 ? 's are' : ' is'} never ${n > 0 ? 'closed' : 'opened'}`);
  }
  return out;
}

// A rough year for a date as written, for sorting and timelines: the middle of the centuries named
// before any "(range: …)". "ca. 4th to 5th century AD" -> 400, "ca. 2nd century BC" -> -150, "501–600" -> 551.
function yearOf(label) {
  const main = clean(label).split('(')[0];
  const span = main.match(/(\d{3,4})\s*[–-]\s*(\d{3,4})/);
  if (span) return Math.round((+span[1] + +span[2]) / 2);
  const cs = [...main.matchAll(/(\d+)(?:st|nd|rd|th)/g)].map(m => +m[1]);
  if (!cs.length) return null;
  const bc = /\bBC|BCE\b/.test(main), y = c => (bc ? -1 : 1) * ((c - 1) * 100 + 50);
  return Math.round((y(cs[0]) + y(cs[cs.length - 1])) / 2);
}

// Lines up the old sections of a text with the new ones. Unchanged sentences keep their section (and
// translation) even if others are added or removed around them; within a stretch that changed, old and
// new sections are paired in order, so an edited sentence keeps its translation, marked as needing an update.
// Returns, for each new section, the index of the old section it continues, or -1 for a new one.
function align(oldB, newB) {
  const n = oldB.length, m = newB.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = oldB[i] === newB[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const same = [];
  for (let i = 0, j = 0; i < n && j < m;) { if (oldB[i] === newB[j]) { same.push([i, j]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
  const out = new Array(m).fill(-1);
  let pi = 0, pj = 0;
  for (const [i, j] of [...same, [n, m]]) {
    for (let k = 0; k < Math.min(i - pi, j - pj); k++) out[pj + k] = pi + k;   // changed sentences, paired in order
    if (j < m) out[j] = i;
    pi = i + 1; pj = j + 1;
  }
  return out;
}

if (args.includes('--test')) {
  for (const [l, y] of [['ca. 4th to 5th century AD', 400], ['ca. 2nd century BC', -150], ['501–600', 551], ['pre-3rd century BC', -250],
    ['ca. 7th century AD (range: 4th to 14th century AD)', 650], ['ca. 1st to 2nd century AD', 100], ['ca. 5th–6th century AD', 500], ['', null]])
    if (yearOf(l) !== y) throw Error(`yearOf("${l}") = ${yearOf(l)}, expected ${y}`);
  const it = italicsOf({ v: ' Apocalypse of Abraham 6. Then Gen 1. ', r: '<r><rPr><i/></rPr><t xml:space="preserve"> Apocalypse of Abraham</t></r><r><t xml:space="preserve"> 6. Then </t></r><r><rPr><i val="1"/></rPr><t>Gen</t></r><r><t xml:space="preserve"> 1. </t></r>' });
  if (JSON.stringify(it) !== '[[0,21],[30,33]]') throw Error('italicsOf: ' + JSON.stringify(it));
  if (JSON.stringify(sectionsOf('Apocalypse of Abraham 6. Then Gen 1.', it).map(x => x.italics)) !== '[[[0,21]],[[5,8]]]') throw Error('sectionsOf: ' + JSON.stringify(sectionsOf('Apocalypse of Abraham 6. Then Gen 1.', it)));
  for (const [t, n] of [['The she called Adam.', 1], ['He went to to the city.', 1], ['He said [to him: "go".', 1], ['A fine (and whole) “sentence” that that works.', 0]])
    if (slips(t).length !== n) throw Error(`slips("${t}") = ${JSON.stringify(slips(t))}`);
  if (italicsOf({ v: 'x', r: '<r><rPr><i/></rPr><t>y</t></r>' }).length) throw Error('italicsOf should give up when the runs do not match');
  for (const [o, nw, want] of [
    ['abc', 'abc', [0, 1, 2]], ['abc', 'axc', [0, 1, 2]], ['ab', 'abc', [0, 1, -1]], ['abc', 'bc', [1, 2]],
    ['ac', 'abc', [0, -1, 1]], ['abc', 'xyz', [0, 1, 2]], ['', 'ab', [-1, -1]], ['abcd', 'axd', [0, 1, 3]]]) {
    const got = align([...o], [...nw]);
    if (JSON.stringify(got) !== JSON.stringify(want)) throw Error(`align(${o} -> ${nw}) = ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  }
  console.log('self-checks ok'); process.exit(0);
}

// ---------- read the spreadsheet into one model ----------
function readModel() {
  const wb = XLSX.read(fs.readFileSync(SHEET_FILE), { type: 'buffer', cellDates: false });
  const topics = new Map(), fps = new Map(), texts = new Map(), links = new Map(), variants = [], issues = new Map();
  const addFp = (topic, sub, focus, long = '', quran_refs = '', quran_units = '') => {
    const tk = topic + '|' + sub, fk = tk + '|' + focus;
    long = long.replace(/^[A-Za-z]*\d+\s*[:.]\s*/, '');
    if (!topics.has(tk)) topics.set(tk, { name: topic, sub, position: topics.size });
    if (fps.has(fk)) { const f = fps.get(fk); f.long ||= long; f.quran_refs ||= quran_refs; f.quran_units ||= quran_units; return f; }
    const m = focus.match(/^([A-Za-z]*\d+)\s*[:.]\s*(.*)$/);
    return fps.set(fk, { key: fk, tk, topic, sub, code: m ? m[1] : '', title: m ? m[2] : focus, position: fps.size, sig: [], long, quran_refs, quran_units }).get(fk);
  };
  // Mary keeps new, unchecked entries on a tab named "Unchecked" until she moves them to their real tab.
  for (const sheetName of wb.SheetNames.filter(n => !/unchecked/i.test(n))) {
  const ws = wb.Sheets[sheetName], range = XLSX.utils.decode_range(ws['!ref'] || 'A1'), col = {};
  for (let c = range.s.c; c <= range.e.c; c++) { const h = ws[XLSX.utils.encode_cell({ r: range.s.r, c })]; if (h) col[clean(h.v)] = c; }
  const cellOf = (r, name) => col[name] == null ? null : ws[XLSX.utils.encode_cell({ r: r.__rowNum__, c: col[name] })];
  for (const r of XLSX.utils.sheet_to_json(ws, { defval: '', raw: false })) {
    // Bible rows have no antecedent title; their reference is the title. Their verses come from
    // each language's own Bible version, so they have no source text to translate.
    const topic = clean(r['Broad Topic']), sub = clean(r['Subtopic']), focus = clean(r['Focus Point']);
    const title = clean(r['Antecedent']) || clean(r['Biblical Reference(s)']) || clean(r['Biblical Unit']);
    const tradition = clean(r['Broad Literary Category']) || sheetName;
    if (!topic || !focus) continue;
    const tk = topic + '|' + sub, fk = tk + '|' + focus, xk = tradition + '|' + title;
    addFp(topic, sub, focus, clean(r['Long Focus Point']), clean(r['Qur’anic Reference(s)']), clean(r['Qur’anic Unit(s)']));
    const f = fps.get(fk);
    if (!title) continue;   // a focus point with no texts yet still exists
    // A text used under several focus points is one text. Its rows sometimes carry slightly different or
    // empty copies of the source; the fullest copy is used and the others are listed so Mary can align them.
    const source = clean(r['Source Text']);
    const x = texts.get(xk) || texts.set(xk, { key: xk, tradition, title, source: '', copies: new Set(), fields: {}, date: '', titleIt: clean(r['Antecedent']) ? italicsOf(cellOf(r, 'Antecedent')) : [], it: [] }).get(xk);
    if (source) x.copies.add(source);
    if (source.length > x.source.length) {
      x.source = source;
      x.it = italicsOf(cellOf(r, 'Source Text'));
      x.fields = Object.fromEntries(Object.entries(r).filter(([k, v]) => !k.startsWith('__EMPTY') && !OWN.includes(k) && !PER_USE.includes(k) && clean(v)).map(([k, v]) => [k.trim(), clean(v)]));
    }
    x.date = x.date || clean(r['Presumed Composition Date']);
    // what Mary may want to fix in the sheet, with the cell to go to
    const at = name => (col[name] == null ? '' : XLSX.utils.encode_col(col[name])) + (r.__rowNum__ + 1), flag = (name, problem) => issues.set(sheetName + at(name) + problem, { sheet: sheetName, cell: at(name), title, problem });
    if (clean(r['Antecedent'])) {
      if (!source) flag('Source Text', 'No source text yet');
      if (!clean(r['Presumed Composition Date'])) flag('Presumed Composition Date', 'No composition date');
      for (const p of slips(source)) flag('Source Text', p);
    }
    const lk = fk + '\u0000' + xk;
    if (links.has(lk)) continue;
    const use = Object.fromEntries(PER_USE.filter(k => clean(r[k])).map(k => [k, clean(r[k])]));
    links.set(lk, { fk, xk, use, position: links.size });
    if (use.Significance) f.sig.push([title, use.Significance]);
  }
  }
  for (const x of texts.values()) if (x.copies.size > 1) { variants.push(x.title); issues.set('v' + x.key, { sheet: x.tradition, cell: '', title: x.title, problem: `Its rows have ${x.copies.size} different copies of the source text` }); }
  // The Excel tracker: its initials go on the matching focus point. A focus point that is only in the
  // tracker (its heading is in neither sheet yet, e.g. Apes) is added, since Mary keeps the tracker's names right.
  // ponytail: such a focus point is removed again by an import run without the tracker file.
  const fromTracker = [];
  let matched = 0;
  if (trackerPath) {
    const key = (code, title) => code.toLowerCase() + '|' + slugify(title), byKey = new Map();
    for (const f of fps.values()) (byKey.get(key(f.code, f.title)) || byKey.set(key(f.code, f.title), []).get(key(f.code, f.title))).push(f);
    for (const t of readTracker(trackerPath)) {
      const m = t.focus.match(/^([A-Za-z]*\d+)\s*[:.]\s*(.*)$/), cands = m ? byKey.get(key(m[1], m[2])) || [] : [];
      // the same short title can occur under two topics; use the topic name to pick
      let f = cands.length > 1 ? cands.find(c => slugify(t.topic).startsWith(slugify(c.topic))) : cands[0];
      if (f) matched++;
      else {
        const [topic, ...rest] = t.topic.split(' - ');
        f = addFp(topic.trim(), rest.join(' - ').trim(), t.focus);
        fromTracker.push(t.topic + ' / ' + t.focus);
      }
      f.legacy = t.legacy;
    }
  }
  return { topics, fps, texts, links, variants, matched, fromTracker, issues: [...issues.values()] };
}

// The tracker has one row per focus point ("F1: Contemplation") under topic rows, and six columns per language.
function readTracker(file) {
  const LANGS = { Arabic: 'ar', Bengali: 'bn', Dari: 'prs', Dutch: 'nl', Farsi: 'fa', French: 'fr', German: 'de', Greek: 'el', Hausa: 'ha', Hebrew: 'he', Hindi: 'hi', Igbo: 'ig', Indonesian: 'id', Malay: 'ms', Malayalam: 'ml', Mandarin: 'zh', Maranao: 'mrw', Portuguese: 'pt', Russian: 'ru', Spanish: 'es', Tamil: 'ta', Turkish: 'tr', Urdu: 'ur', Uzbek: 'uz' };
  const STEPS = ['translated', 'proofread1', 'proofread2', 'database', 'webProofread1', 'webProofread2'];
  const wb = XLSX.read(fs.readFileSync(file), { type: 'buffer' });
  const g = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  const out = [];
  let topic = '';
  for (const row of g.slice(2)) {
    if (row[0] && !row[1]) { topic = clean(row[0]); continue; }
    if (!row[1]) continue;
    const legacy = {};
    for (let c = 2; c < row.length; c++) {
      const lang = LANGS[clean(g[1][c])], v = clean(row[c]);
      if (!lang || !v) continue;
      (legacy[lang] = legacy[lang] || {})[STEPS[(c - 2) % 6]] = v.toUpperCase();
    }
    out.push({ topic, focus: clean(row[0]), legacy });
  }
  return out;
}

// ---------- bring the database in line with the model ----------
(async () => {
  const M = readModel();
  const db = new Client({ connectionString: DB });
  await db.connect();
  const rows = async (s, a) => (await db.query(s, a)).rows;
  const stat = { added: 0, changed: 0, kept: [], sections: { same: 0, edited: 0, added: 0, removed: 0 }, fpsGone: [] };
  try {
    await db.query('begin');
    if (reset) await db.query('truncate topics, texts restart identity cascade');

    // The sections of one text: unchanged ones stay put, edited ones are updated in place (the database
    // marks translations outdated), new ones are added, removed ones deleted.
    async function syncSections(textId, parts) {
      const old = await rows('select id, body, label from segments where text_id = $1 order by n', [textId]);
      const map = align(old.map(s => s.body), parts.map(p => p.body)), used = new Set(map.filter(i => i >= 0));
      await db.query('update segments set n = -n where text_id = $1', [textId]);   // free the numbers; the body is untouched
      for (const [i, s] of old.entries()) if (!used.has(i)) { await db.query('delete from segments where id = $1', [s.id]); stat.sections.removed++; }
      for (const [j, p] of parts.entries()) {
        const o = map[j] >= 0 ? old[map[j]] : null;
        if (!o) { await db.query('insert into segments (text_id, n, label, body, italics) values ($1,$2,$3,$4,$5)', [textId, j + 1, p.label || '', p.body, JSON.stringify(p.italics || [])]); stat.sections.added++; continue; }
        await db.query('update segments set n = $2, label = $3, body = $4, italics = $5 where id = $1', [o.id, j + 1, p.label || '', p.body, JSON.stringify(p.italics || [])]);
        stat.sections[o.body === p.body ? 'same' : 'edited']++;
      }
    }

    // topics
    const topicId = new Map();
    for (const t of await rows('select id, name, subtopic from topics')) topicId.set(t.name + '|' + t.subtopic, t.id);
    for (const [tk, t] of M.topics) {
      if (topicId.has(tk)) await db.query('update topics set position = $2 where id = $1', [topicId.get(tk), t.position]);
      else topicId.set(tk, (await rows('insert into topics (name, subtopic, position) values ($1,$2,$3) returning id', [t.name, t.sub, t.position]))[0].id);
    }

    // focus points: kept by key, so their slug (the website address) and tracker initials stay
    const oldFps = await rows('select id, source_key, slug, title, code from focus_points');
    const slugs = new Set(oldFps.map(f => f.slug)), fpId = new Map(oldFps.filter(f => f.source_key).map(f => [f.source_key, f.id]));
    for (const f of M.fps.values()) {
      const vals = [topicId.get(f.tk), f.code, f.title, f.long, f.quran_refs, f.quran_units, f.position];
      if (fpId.has(f.key)) { await db.query('update focus_points set topic_id=$2, code=$3, title=$4, long_title=$5, quran_refs=$6, quran_units=$7, position=$8 where id=$1', [fpId.get(f.key), ...vals]); continue; }
      let slug = slugify(f.topic + ' ' + f.sub) + '/' + (slugify(f.code) || 'm' + f.position);
      for (let k = 2; slugs.has(slug); k++) slug = slug.replace(/-\d+$/, '') + '-' + k;
      slugs.add(slug);
      fpId.set(f.key, (await rows('insert into focus_points (topic_id, code, title, long_title, quran_refs, quran_units, position, slug, source_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [...vals, slug, f.key]))[0].id);
    }
    for (const f of oldFps) if (f.source_key && !M.fps.has(f.source_key)) { stat.fpsGone.push(f.code + ': ' + f.title); await db.query('delete from focus_points where id = $1', [f.id]); }
    await db.query('delete from topics t where not exists (select 1 from focus_points f where f.topic_id = t.id)');

    // source texts
    const textId = new Map((await rows(`select id, source_key from texts where kind = 'source' and source_key is not null`)).map(t => [t.source_key, t.id]));
    for (const x of M.texts.values()) {
      // titles like "Antiquities of the Jews 1.7.1 (i.e., 1.155)" already carry both referencing systems
      const both = x.title.match(/(\d[\d.:,–-]*)\s*\(i\.\s?e\.,?\s*([\d.:,–-]+)\)\s*$/);
      const refs = JSON.stringify(both ? [{ system: 'Old', ref: both[1] }, { system: 'New', ref: both[2] }] : []);
      if (textId.has(x.key)) {
        // the sheet is the master for these; references added in the dashboard are not overwritten
        await db.query(`update texts set tradition=$2, title=$3, fields=$4, composed_label=$5, composed_year=$6, refs = case when refs = '[]' then $7::jsonb else refs end, title_italics=$8 where id=$1`,
          [textId.get(x.key), x.tradition, x.title, x.fields, x.date, yearOf(x.date), refs, JSON.stringify(x.titleIt)]);
        stat.changed++;
      } else {
        textId.set(x.key, (await rows('insert into texts (tradition, title, refs, fields, composed_label, composed_year, source_key, title_italics) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
          [x.tradition, x.title, refs, x.fields, x.date, yearOf(x.date), x.key, JSON.stringify(x.titleIt)]))[0].id);
        stat.added++;
      }
      await syncSections(textId.get(x.key), sectionsOf(x.source, x.it));
    }
    stat.kept = (await rows(`select title from texts where kind = 'source' and source_key is not null and not (source_key = any($1))`, [[...M.texts.keys()]])).map(t => t.title);

    // links between focus points and texts; ones made by hand in the dashboard are not touched
    const want = new Set();
    for (const l of M.links.values()) {
      const f = fpId.get(l.fk), t = textId.get(l.xk);
      want.add(f + '|' + t);
      await db.query(`insert into focus_point_texts (focus_point_id, text_id, fields, position, manual) values ($1,$2,$3,$4,false)
        on conflict (focus_point_id, text_id) do update set fields = excluded.fields, position = excluded.position`, [f, t, l.use, l.position]);
    }
    for (const l of await rows('select focus_point_id f, text_id t from focus_point_texts where not manual'))
      if (!want.has(l.f + '|' + l.t)) await db.query('delete from focus_point_texts where focus_point_id = $1 and text_id = $2', [l.f, l.t]);

    // the website's own wording, one text per topic name and per focus point, translated like any text
    const siteRefs = new Set(), siteText = new Map((await rows(`select id, site_ref from texts where kind = 'site'`)).map(t => [t.site_ref, t.id]));
    const site = async (ref, title, parts) => {
      siteRefs.add(ref);
      let id = siteText.get(ref);
      if (id) await db.query('update texts set title = $2 where id = $1', [id, title]);
      else id = (await rows(`insert into texts (kind, site_ref, tradition, title) values ('site', $1, 'Website wording', $2) returning id`, [ref, title]))[0].id;
      await syncSections(id, parts.filter(([, body]) => body).map(([label, body]) => ({ label, body })));
    };
    for (const name of new Set([...M.topics.values()].map(t => t.name)))
      await site('topic:' + name, 'Topic: ' + name, [['Topic', name], ...[...M.topics.values()].filter(t => t.name === name && t.sub).map(t => ['Subtopic', t.sub])]);
    for (const f of M.fps.values())
      await site('fp:' + fpId.get(f.key), `${f.topic} · ${f.code}: ${f.title}`, [['Focus point title', f.title], ['Long focus point title', f.long], ...f.sig.map(([t, s]) => ['Significance: ' + t, s])]);
    for (const [ref, id] of siteText) if (!siteRefs.has(ref)) await db.query('delete from texts where id = $1', [id]);

    for (const f of M.fps.values()) if (f.legacy) await db.query('update focus_points set legacy = $2 where id = $1', [fpId.get(f.key), f.legacy]);
    await db.query(`insert into settings (key, value) values ('sheet_report', $1) on conflict (key) do update set value = excluded.value`, [{ at: new Date().toISOString(), items: M.issues }]);
    await db.query('commit');

    const s = stat.sections, shared = (await rows('select count(*)::int n from (select text_id from focus_point_texts group by 1 having count(*) > 1) x'))[0].n;
    console.log(`topics ${M.topics.size}, focus points ${M.fps.size}, texts ${M.texts.size} (${stat.added} new, ${stat.changed} already here; ${shared} used by more than one focus point), links ${M.links.size}`);
    console.log(`sections: ${s.same} unchanged, ${s.edited} edited, ${s.added} new, ${s.removed} removed (translations of edited or removed sections are marked "needs update")`);
    if (stat.fpsGone.length) console.log(`focus points no longer in the sheet, removed: ${stat.fpsGone.join('; ')}`);
    if (stat.kept.length) console.log(`texts no longer in the sheet, kept with their translations: ${stat.kept.join('; ')}`);
    if (M.variants.length) console.log(`texts whose rows have different copies of the source (the fullest was used): ${M.variants.join('; ')}`);
    if (M.issues.length) console.log(`${M.issues.length} things to look at in the sheet, listed on the dashboard's Sheet check page`);
    if (trackerPath) console.log(`tracker: ${M.matched} focus points matched` + (M.fromTracker.length ? `; only in the tracker, added: ${M.fromTracker.join('; ')}` : ''));
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw e;
  } finally { await db.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
