// Brings translations from the team's Word files into the dashboard as drafts.
// The files have tables with the English in one column and the translation in the next, one text per row,
// each cell starting with the text's title line.
// Usage: node tools/import-docx.js <file.docx> --lang=ar            (shows what it would do)
//        node tools/import-docx.js <file.docx> --lang=ar --write    (does it)
// A text comes in only if it is found by its title, has no translation yet, and the translation has exactly
// as many sentences as the English. Everything else is listed, for pasting by hand on the text's page.
// ponytail: knows only this one table layout; add a reader per layout if other languages' files differ
const XLSX = require('../final/xlsx.full.min.js'), fs = require('fs'), { Client } = require('pg');
const args = process.argv.slice(2), file = args.find(a => !a.startsWith('--')), lang = (args.find(a => a.startsWith('--lang=')) || '').slice(7), write = args.includes('--write');
const DB = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
// Same as the dashboard's "Paste an earlier translation".
const sentences = text => String(text || '').trim().split(/\n\s*\n|\r?\n/).flatMap(p => p.trim().split(/(?<=[.!?…؟۔।][”’"')\]»]*)\s+(?=[^\sa-z])/u)).map(s => s.trim()).filter(Boolean);
const norm = s => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘`]/g, "'").replace(/[^a-z0-9:.']+/g, ' ').trim();
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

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
    if (all.some(r => r[0]?.[0] === 'Lang.')) throw Error('This file keeps a whole focus point in one cell, English above and the translation below. It has to be pasted by hand, text by text.');
    for (const r of all) {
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
      await db.query(`insert into jobs (text_id, lang, status) values ($1,$2,'translating') on conflict (text_id, lang) do update set status = 'translating' where jobs.status = 'todo'`, [t.id, lang]);
      done.push(t.title);
    }
    await db.query(write ? 'commit' : 'rollback');
    console.log(`${write ? 'Brought in' : 'Would bring in'} ${done.length} text${done.length === 1 ? '' : 's'} as drafts${done.length ? ':\n  ' + done.join('\n  ') : ''}`);
    if (skip.length) console.log(`Left for pasting by hand (${skip.length}):\n  ` + skip.join('\n  '));
    if (!write && done.length) console.log('Nothing was changed. Run again with --write to do it.');
  } catch (e) { await db.query('rollback').catch(() => {}); throw e; }
  finally { await db.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
