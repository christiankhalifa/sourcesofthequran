// Loads the database spreadsheet (and, if given, the Excel translation tracker) into Postgres.
// Usage: node tools/import.js [--reset] [path/to/tracker.xlsx]
//   --reset  empties the content tables first (this also deletes translations; local use only)
// DATABASE_URL defaults to the local Supabase database.
const XLSX = require('../final/xlsx.full.min.js'), fs = require('fs'), path = require('path'), { Client } = require('pg');
const DB = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const args = process.argv.slice(2), reset = args.includes('--reset'), trackerPath = args.find(a => !a.startsWith('--'));
const dbArg = args.find(a => a.startsWith('--db='));
// --db=<file> loads another copy of the database spreadsheet, e.g. Mary's master copy
const SHEET_FILE = dbArg ? dbArg.slice(5) : path.join(__dirname, '..', 'final', 'IQP_Database (Suha).xlsx');
// Columns that describe this use of a text under one focus point, rather than the text itself.
const PER_USE = ['Timestamp', 'Antecedent Unit', 'Noted by', 'Noted By', 'Notes', 'Owner', 'Significance', 'Overlap', 'Amalgamation', 'Conflation'];
const OWN = ['Focus Point', 'Antecedent', 'Broad Topic', 'Subtopic', 'Long Focus Point', 'Qur’anic Reference(s)', 'Qur’anic Unit(s)', 'Source Text', 'Presumed Composition Date'];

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
const selfTest = () => {
  for (const [l, y] of [['ca. 4th to 5th century AD', 400], ['ca. 2nd century BC', -150], ['501–600', 551], ['pre-3rd century BC', -250],
    ['ca. 7th century AD (range: 4th to 14th century AD)', 650], ['ca. 1st to 2nd century AD', 100], ['ca. 5th–6th century AD', 500], ['', null]])
    if (yearOf(l) !== y) throw Error(`yearOf("${l}") = ${yearOf(l)}, expected ${y}`);
  console.log('yearOf ok'); process.exit(0);
};

const slugify = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clean = v => String(v ?? '').trim();
// Paragraphs, then sentences; "[…]" and quotes stay with their sentence.
const segment = text => clean(text).split(/\n\s*\n|\r?\n/).flatMap(p =>
  p.trim().split(/(?<=[.!?…][”’"')\]]*)\s+(?=[“‘"'(\[A-Z0-9])/)).map(s => s.trim()).filter(Boolean);

if (args.includes('--test')) selfTest();

function readSheets() {
  const wb = XLSX.read(fs.readFileSync(SHEET_FILE), { type: 'buffer', cellDates: false });
  return wb.SheetNames.map(name => ({ name, rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '', raw: false }) }));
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

(async () => {
  const db = new Client({ connectionString: DB });
  await db.connect();
  try {
    await db.query('begin');
    const { rows: [{ n }] } = await db.query('select count(*)::int n from texts');
    if (n && !reset) throw Error(`The database already has ${n} texts. Run with --reset to replace them (this deletes translations).`);
    if (reset) await db.query('truncate topics, texts restart identity cascade');

    const topics = new Map(), fps = new Map(), texts = new Map(), links = new Set();
    let segCount = 0;
    for (const { name: sheetName, rows } of readSheets()) {
      for (const r of rows) {
        // Bible rows have no antecedent title; their reference is the title. Their verses come from
        // each language's own Bible version, so they have no source text to translate.
        const topic = clean(r['Broad Topic']), sub = clean(r['Subtopic']), focus = clean(r['Focus Point']);
        const title = clean(r['Antecedent']) || clean(r['Biblical Reference(s)']) || clean(r['Biblical Unit']);
        const tradition = clean(r['Broad Literary Category']) || sheetName;
        if (!topic || !focus || !title) continue;
        const tk = topic + '|' + sub;
        if (!topics.has(tk)) topics.set(tk, (await db.query('insert into topics (name, subtopic, position) values ($1,$2,$3) returning id', [topic, sub, topics.size])).rows[0].id);
        const fk = tk + '|' + focus;
        if (!fps.has(fk)) {
          const m = focus.match(/^([A-Za-z]*\d+)\s*[:.]\s*(.*)$/), code = m ? m[1] : '';
          let slug = slugify(topic + ' ' + sub) + '/' + (slugify(code) || 'm' + fps.size);
          while ([...fps.values()].some(f => f.slug === slug)) slug += '-' + fps.size;
          const long = clean(r['Long Focus Point']).replace(/^[A-Za-z]*\d+\s*[:.]\s*/, '');
          const id = (await db.query('insert into focus_points (topic_id, code, title, long_title, quran_refs, quran_units, slug, position) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
            [topics.get(tk), code, m ? m[2] : focus, long, clean(r['Qur’anic Reference(s)']), clean(r['Qur’anic Unit(s)']), slug, fps.size])).rows[0].id;
          fps.set(fk, { id, slug, code, title: m ? m[2] : focus, topic });
        }
        const source = clean(r['Source Text']), xk = tradition + '|' + title + '|' + source;
        if (!texts.has(xk)) {
          const fields = Object.fromEntries(Object.entries(r).filter(([k, v]) => !k.startsWith('__EMPTY') && !OWN.includes(k) && !PER_USE.includes(k) && clean(v)).map(([k, v]) => [k.trim(), clean(v)]));
          // titles like "Antiquities of the Jews 1.7.1 (i.e., 1.155)" already carry both systems
          const both = title.match(/(\d[\d.:,–-]*)\s*\(i\.\s?e\.,?\s*([\d.:,–-]+)\)\s*$/);
          const refs = both ? [{ system: 'Old', ref: both[1] }, { system: 'New', ref: both[2] }] : [];
          const date = clean(r['Presumed Composition Date']);
          const id = (await db.query('insert into texts (tradition, title, refs, fields, composed_label, composed_year) values ($1,$2,$3,$4,$5,$6) returning id',
            [tradition, title, JSON.stringify(refs), fields, date, yearOf(date)])).rows[0].id;
          const segs = segment(source);
          if (segs.length) await db.query('insert into segments (text_id, n, body) select $1, n, body from unnest($2::text[]) with ordinality as s(body, n)', [id, segs]);
          segCount += segs.length;
          texts.set(xk, id);
        }
        const lk = fps.get(fk).id + '|' + texts.get(xk);
        if (links.has(lk)) continue;
        links.add(lk);
        const use = Object.fromEntries(PER_USE.filter(k => clean(r[k])).map(k => [k, clean(r[k])]));
        await db.query('insert into focus_point_texts (focus_point_id, text_id, fields, position) values ($1,$2,$3,$4)', [fps.get(fk).id, texts.get(xk), use, links.size]);
        if (use.Significance) (fps.get(fk).sig = fps.get(fk).sig || []).push([title, use.Significance]);
        fps.get(fk).long = fps.get(fk).long || clean(r['Long Focus Point']).replace(/^[A-Za-z]*\d+\s*[:.]\s*/, '');
      }
    }

    // The website's own wording, to be translated like any text: one per topic, one per focus point.
    const site = async (ref, title, parts) => {
      parts = parts.filter(([, body]) => body);
      const id = (await db.query(`insert into texts (kind, site_ref, tradition, title) values ('site', $1, 'Website wording', $2) returning id`, [ref, title])).rows[0].id;
      await db.query('insert into segments (text_id, n, label, body) select $1, n, label, body from unnest($2::text[], $3::text[]) with ordinality as s(label, body, n)',
        [id, parts.map(p => p[0]), parts.map(p => p[1])]);
      return parts.length;
    };
    let siteSegs = 0;
    for (const name of new Set([...topics.keys()].map(k => k.split('|')[0])))
      siteSegs += await site('topic:' + name, 'Topic: ' + name, [['Topic', name], ...[...topics.keys()].filter(k => k.split('|')[0] === name && k.split('|')[1]).map(k => ['Subtopic', k.split('|')[1]])]);
    for (const f of fps.values())
      siteSegs += await site('fp:' + f.id, `${f.topic} · ${f.code}: ${f.title}`, [['Focus point title', f.title], ['Long focus point title', f.long], ...(f.sig || []).map(([t, s]) => ['Significance: ' + t, s])]);

    let matched = 0, unmatched = [];
    if (trackerPath) {
      const key = (code, title) => code.toLowerCase() + '|' + slugify(title);
      const byKey = new Map();
      for (const f of fps.values()) (byKey.get(key(f.code, f.title)) || byKey.set(key(f.code, f.title), []).get(key(f.code, f.title))).push(f);
      for (const t of readTracker(trackerPath)) {
        const m = t.focus.match(/^([A-Za-z]*\d+)\s*[:.]\s*(.*)$/);
        const cands = m ? byKey.get(key(m[1], m[2])) || [] : [];
        // the same short title can occur under two topics; use the topic name to pick
        const f = cands.length > 1 ? cands.find(c => slugify(t.topic).startsWith(slugify(c.topic))) : cands[0];
        if (!f) { if (Object.keys(t.legacy).length) unmatched.push(t.topic + ' / ' + t.focus); continue; }
        await db.query('update focus_points set legacy = $2 where id = $1', [f.id, t.legacy]);
        matched++;
      }
    }
    await db.query('commit');
    const shared = (await db.query('select count(*)::int n from (select text_id from focus_point_texts group by 1 having count(*) > 1) x')).rows[0].n;
    console.log(`topics ${topics.size}, focus points ${fps.size}, texts ${texts.size} (${shared} used by more than one focus point), segments ${segCount}, links ${links.size}; website wording: ${siteSegs} sections`);
    if (trackerPath) console.log(`tracker: ${matched} focus points matched` + (unmatched.length ? `; not in the database (initials kept only in the Excel file): ${unmatched.join('; ')}` : ''));
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw e;
  } finally { await db.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
