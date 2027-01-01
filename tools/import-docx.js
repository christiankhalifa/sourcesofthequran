// Brings translations from the team's Word files into the dashboard as drafts.
// The files have tables with the English in one column and the translation in the next, one text per row,
// each cell starting with the text's title line.
// Usage: node tools/import-docx.js <file.docx> --lang=ar            (shows what it would do)
//        node tools/import-docx.js <file.docx> --lang=ar --write    (does it)
// A text comes in only if it is found by its title, has no translation yet, and the translation has exactly
// as many sentences as the English. Everything else is listed, for pasting by hand on the text's page.
// The older files ("Archive") are different: one table per focus point, one row per language, and the whole focus point
// in one cell, each text under its own heading line. There the English is matched to the dashboard by its wording,
// because many titles have changed since, and the translation is found by the numbers in its heading.
// ponytail: two layouts known; add a reader per layout if another one turns up
const XLSX = require('../final/xlsx.full.min.js'), fs = require('fs'), { Client } = require('pg');
const args = process.argv.slice(2), file = args.find(a => !a.startsWith('--')), lang = (args.find(a => a.startsWith('--lang=')) || '').slice(7), write = args.includes('--write');
const DB = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
// Same as the dashboard's "Paste an earlier translation".
const sentences = text => String(text || '').trim().split(/\n\s*\n|\r?\n/).flatMap(p => p.trim().split(/(?<=[.!?…؟۔।][”’"')\]»]*)\s+(?=[^\sa-z])/u)).map(s => s.trim()).filter(Boolean);
const norm = s => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘`]/g, "'").replace(/[^a-z0-9:.']+/g, ' ').trim();
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// ---- the older layout ----
const western = s => s.replace(/[\u0660-\u0669]/g, d => d.charCodeAt(0) - 0x660).replace(/[\u06F0-\u06F9]/g, d => d.charCodeAt(0) - 0x6F0);
const sig = h => (western(h).split(/\s[–-]\s|[(\[]/)[0].match(/\d+/g) || []).map(Number);
const sameRef = (a, b) => { const eq = (x, y) => x.length > 0 && x.join() === y.join(); return eq(a, b) || eq(a.slice(1), b) || eq(a, b.slice(1)) || (a.length > 1 && eq([...a].reverse(), b)); };
const isHead = l => l.length < 150 && /\d/.test(western(l)) && !/[.!?؟۔”"]$/.test(l) && (/\d+\p{L}?\s*[:.]\s*\d+/u.test(western(l)) || /^\p{Lu}/u.test(l));
const blocks = lines => { const out = []; for (const l of lines) { if (isHead(l)) out.push({ head: l, body: [] }); else if (out.length && !/^_{3,}/.test(l)) out.at(-1).body.push(l); } return out; };
// Pairs each English text in the file with its translation: [{ en: {head, body}, tr: {head, body} }]
function oldPairs(rows, langName) {
  const out = []; let en = null;
  for (const r of rows) {
    if (r.length !== 3) continue; const label = (r[0] || []).join(' ').trim();
    if (label === 'English') en = blocks(r[1]);
    else if (label === langName && en && r[1].length > 2) { const tr = blocks(r[1]); let p = 0;
      for (const b of en) { const a = sig(b.head), i = tr.findIndex((x, k) => k >= p && sameRef(a, sig(x.head))); if (i >= 0) { out.push({ en: b, tr: tr[i] }); p = i + 1; } else out.push({ en: b, tr: null }); } }
  }
  return out;
}

function tableRows(docx) {
  const zip = XLSX.CFB.read(fs.readFileSync(docx), { type: 'buffer' }), xml = Buffer.from(zip.FileIndex[zip.FullPaths.findIndex(p => p.endsWith('/word/document.xml'))].content).toString('utf8');
  const cell = s => s.split(/<\/w:p>/).map(p => [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join('').replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => ENT[k]).trim()).filter(Boolean);
  const rows = [];
  for (const t of xml.split('<w:tbl>').slice(1)) for (const r of t.split('</w:tbl>')[0].split(/<w:tr[ >]/).slice(1)) rows.push(r.split(/<w:tc>/).slice(1).map(cell));
  return rows;
}

if (args.includes('--test')) {
  if (sentences('جملة 1. جملة 2؟ و3.').length !== 3 || sentences('One, e.g. this. Two.').length !== 2) throw Error('sentences');
  if (norm('Bereshit Rabbah 8:4 (unit: Gen. Rab.)') !== 'bereshit rabbah 8:4 unit: gen. rab.') throw Error('norm: ' + norm('Bereshit Rabbah 8:4 (unit: Gen. Rab.)'));
  if (!sameRef(sig('b. Sanhedrin 68b:4 – ca. AD mid-6th century'), sig('β. Σανχέτριν 68β:4')) || !sameRef(sig('1 John 2:1-6 (MSB)'), sig('Α΄ Ιωάννου 2:1-6')) || !sameRef(sig('Q 16:36 [MWK]'), sig('سورۃ النحل 36:16')) || sameRef(sig('Psalm 51:1-4'), sig('Ψαλμός 52:1-4'))) throw Error('sameRef');
  if (!isHead('Deuteronomy 21:18 (MSB, Hebrew Bible)') || !isHead('β. Σανχέτριν 68β:4') || isHead('3 For I know my transgressions,') || isHead('He said, "Go 2 miles."')) throw Error('isHead');
  const pp = oldPairs([[['English'], ['Psalm 51:1-4 (MSB)', 'Have mercy.', 'John 1:29 (MSB)', 'The next day.'], []], [['Greek'], ['Ιωάννης 1:29', 'Την επόμενη.', 'Τέλος.'], []]], 'Greek');
  if (pp.length !== 2 || pp[0].tr || pp[1].tr.body[0] !== 'Την επόμενη.') throw Error('oldPairs');
  console.log('self-checks ok'); process.exit(0);
}
if (!file || !lang) { console.error('Usage: node tools/import-docx.js <file.docx> --lang=<code> [--write]'); process.exit(1); }

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const q = async (s, a) => (await db.query(s, a)).rows;
  try {
    if (!(await q('select 1 from languages where code = $1', [lang])).length) throw Error('No language with the code ' + lang);
    const texts = (await q(`select id, title from texts where kind = 'source'`)).sort((a, b) => b.title.length - a.title.length);
    const done = [], skip = [], seen = new Set();
    await db.query('begin');
    const all = tableRows(file);
    const old = all.some(r => r.length === 3 && (r[0] || []).join(' ').trim() === 'English');
    if (old) {
      const langName = (await q('select name from languages where code = $1', [lang]))[0].name, segRows = await q(`select s.text_id, s.id, s.body from segments s join texts t on t.id = s.text_id where t.kind = 'source' order by s.text_id, s.n`);
      const byText = new Map(); for (const r of segRows) (byText.get(r.text_id) || byText.set(r.text_id, []).get(r.text_id)).push(r);
      const key = b => norm(b).slice(0, 50), cands = texts.map(t => ({ ...t, segs: byText.get(t.id) || [] })).filter(t => t.segs.length && key(t.segs[0].body).length >= 20).sort((a, b) => b.segs.length - a.segs.length);
      for (const { en, tr } of oldPairs(all, langName)) {
        const body = norm(en.body.filter(l => !/^(credit|source|noted by)\b/i.test(l)).join(' ')); if (body.length < 20) continue;
        const t = cands.find(x => body.includes(key(x.segs[0].body)) && body.includes(key(x.segs.at(-1).body)));
        if (!t) { skip.push(`the English is not in the dashboard in this wording: ${en.head.slice(0, 70)}`); continue; }
        if (seen.has(t.id)) continue; seen.add(t.id);
        if (!tr) { skip.push(`no ${langName} found under this heading: ${t.title}`); continue; }
        if ((await q('select 1 from segment_translations st join segments s on s.id = st.segment_id where s.text_id = $1 and st.lang = $2 limit 1', [t.id, lang])).length) { skip.push(`already has a translation: ${t.title}`); continue; }
        // the last line is often the credit line, in the translation's own language
        const tries = [tr.body, tr.body.slice(0, -1)].map(b => sentences(b.join('\n'))), parts = tries.find(p => p.length === t.segs.length);
        if (!parts) { skip.push(`${tries[0].length} sentences, the English has ${t.segs.length}: ${t.title}`); continue; }
        for (const [i, sg] of t.segs.entries()) await db.query('insert into segment_translations (segment_id, lang, body, source_body) values ($1,$2,$3,$4)', [sg.id, lang, parts[i], sg.body]);
        await db.query(`insert into jobs (text_id, lang, status, sent_at) values ($1,$2,'translating', now()) on conflict (text_id, lang) do update set status = 'translating', sent_at = coalesce(jobs.sent_at, now()) where jobs.status = 'todo'`, [t.id, lang]);
        done.push(t.title);
      }
    }
    for (const r of old ? [] : all) {
      let [en, tr] = r;
      if (!en?.length || !tr || tr.length < 2 || tr.join('').length < 20) continue;   // headings, empty rows and "xxx" placeholders
      if (/^(broad topic|subtopic|f\d+)\b/i.test(en[0])) continue;                    // the focus point's own heading row
      const first = norm(en[0]), t = texts.find(x => first.startsWith(norm(x.title)));
      if (!t) { skip.push(`not in the dashboard: ${en[0].slice(0, 70)}`); continue; }
      // The cells end with the source citation ("Source:", "Noted by:"), which is not part of the text.
      const cut = en.findIndex(l => /^(source|noted by)\s*:?$/i.test(l));
      if (cut > 0) { if (tr.length !== en.length) { skip.push(`the translation has ${tr.length} lines, the English ${en.length}: ${t.title}`); continue; } tr = tr.slice(0, cut); }
      if (seen.has(t.id)) continue; seen.add(t.id);
      const segs = await q('select id, body from segments where text_id = $1 order by n', [t.id]), parts = sentences(tr.slice(1).join('\n'));
      if ((await q('select 1 from segment_translations st join segments s on s.id = st.segment_id where s.text_id = $1 and st.lang = $2 limit 1', [t.id, lang])).length) { skip.push(`already has a translation: ${t.title}`); continue; }
      if (parts.length !== segs.length) { skip.push(`${parts.length} sentences, the English has ${segs.length}: ${t.title}`); continue; }
      for (const [i, s] of segs.entries()) await db.query('insert into segment_translations (segment_id, lang, body, source_body) values ($1,$2,$3,$4)', [s.id, lang, parts[i], s.body]);
      await db.query(`insert into jobs (text_id, lang, status, sent_at) values ($1,$2,'translating', now()) on conflict (text_id, lang) do update set status = 'translating', sent_at = coalesce(jobs.sent_at, now()) where jobs.status = 'todo'`, [t.id, lang]);
      done.push(t.title);
    }
    await db.query(write ? 'commit' : 'rollback');
    console.log(`${write ? 'Brought in' : 'Would bring in'} ${done.length} text${done.length === 1 ? '' : 's'} as drafts${done.length ? ':\n  ' + done.join('\n  ') : ''}`);
    if (skip.length) console.log(`Left for pasting by hand (${skip.length}):\n  ` + skip.join('\n  '));
    if (!write && done.length) console.log('Nothing was changed. Run again with --write to do it.');
  } catch (e) { await db.query('rollback').catch(() => {}); throw e; }
  finally { await db.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
