// Checks that re-importing a changed spreadsheet keeps translations: edits a copy of the sheet the way
// Mary might (one sentence reworded, one added, a text removed, a text added), imports it over a database
// that has a translation, and checks what survived. Starts with import --reset, so local data only.
// Usage: node tools/check-sync.js [--db=<sheet.xlsx>]
const XLSX = require('../final/xlsx.full.min.js'), path = require('path'), os = require('os'), { execFileSync } = require('child_process'), { Client } = require('pg');
const dbArg = process.argv.find(a => a.startsWith('--db='));
const SHEET = dbArg ? dbArg.slice(5) : path.join(__dirname, '..', 'final', 'IQP_Database (Suha).xlsx');
const CHANGED = path.join(os.tmpdir(), 'iqp-sync-check.xlsx');
const imp = (...a) => execFileSync('node', [path.join(__dirname, 'import.js'), ...a], { encoding: 'utf8' });
const out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);

(async () => {
  imp('--reset', '--db=' + SHEET);
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  const q = async (s, a) => (await db.query(s, a)).rows;
  await db.query('truncate notifications');
  try {
    // a text with at least three sections, used under one focus point, and another to remove
    const [T] = await q(`select t.id, t.title, t.source_key from texts t where kind = 'source'
      and (select count(*) from segments s where s.text_id = t.id) >= 3 and (select count(*) from focus_point_texts l where l.text_id = t.id) = 1 order by id limit 1`);
    const [U] = await q(`select t.id, t.title from texts t where kind = 'source' and t.id <> $1 and (select count(*) from focus_point_texts l where l.text_id = t.id) = 1 order by id desc limit 1`, [T.id]);
    const segs = await q('select id, n, body from segments where text_id = $1 order by n', [T.id]);
    const slugsBefore = new Map((await q('select id, slug from focus_points')).map(r => [r.id, r.slug]));

    // Bella has translated it into Arabic and it is with the proofreaders; someone also linked it by hand to a second focus point
    const [bella] = await q(`select id from profiles where name = 'Bella'`);
    await db.query(`insert into jobs (text_id, lang, status, translated_by) values ($1, 'ar', 'pr1', $2)`, [T.id, bella?.id]);
    for (const s of segs) await db.query(`insert into segment_translations (segment_id, lang, body, source_body) values ($1, 'ar', $2, $3)`, [s.id, 'ترجمة ' + s.n, s.body]);
    const [other] = await q('select id from focus_points where id not in (select focus_point_id from focus_point_texts where text_id = $1) limit 1', [T.id]);
    await db.query('insert into focus_point_texts (focus_point_id, text_id) values ($1, $2)', [other.id, T.id]);
    const notesBefore = +(await q('select count(*) n from notifications'))[0].n;

    // Mary's edits, made to a copy of the sheet
    const wb = XLSX.read(require('fs').readFileSync(SHEET), { type: 'buffer' });
    let edited = 0, removed = 0, added = false;
    for (const name of wb.SheetNames) {
      const g = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: false });
      const h = g[0].map(c => String(c).trim()), src = h.indexOf('Source Text'), ttl = h.indexOf('Antecedent');
      if (src < 0 || ttl < 0) continue;
      const rows = [g[0]];
      for (const r of g.slice(1)) {
        const title = String(r[ttl]).trim();
        if (title === U.title) { removed++; continue; }
        if (title === T.title && String(r[src]).includes(segs[1].body)) {
          r[src] = String(r[src]).replace(segs[1].body, segs[1].body.replace(' ', ' indeed ')) + '\n\nA sentence Mary added.';
          edited++;
        }
        rows.push(r);
        if (!added && title === T.title) {   // a new text under the same focus point
          const n = [...r]; n[ttl] = 'Sync check new text 1:1'; n[src] = 'First sentence. Second sentence.'; rows.push(n); added = true;
        }
      }
      wb.Sheets[name] = XLSX.utils.aoa_to_sheet(rows);
    }
    require('fs').writeFileSync(CHANGED, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    check(edited > 0 && removed > 0 && added, `sheet copy changed (${edited} rows reworded, ${removed} removed, 1 added)`);

    const report = imp('--db=' + CHANGED);
    const [T2] = await q('select id from texts where source_key = $1', [T.source_key]);
    const now = await q(`select s.n, s.body, st.body tr, st.source_body from segments s left join segment_translations st on st.segment_id = s.id and st.lang = 'ar' where s.text_id = $1 order by s.n`, [T.id]);
    check(T2?.id === T.id, 'the text keeps its id, so links to it still work');
    check(now.length === segs.length + 1, 'the added sentence is a new section');
    check(now.filter(s => s.n !== 2 && s.n <= segs.length).every(s => s.tr && s.source_body === s.body), 'untouched sentences keep their translation as up to date');
    check(now[1].tr === 'ترجمة 2' && now[1].source_body === segs[1].body && now[1].body !== segs[1].body, 'the reworded sentence keeps its translation and the English it was made from');
    check(!now[now.length - 1].tr, 'the new sentence has no translation yet');
    check((await q(`select status from jobs where text_id = $1 and lang = 'ar'`, [T.id]))[0].status === 'outdated', 'the Arabic job is marked "needs update"');
    const notes = +(await q('select count(*) n from notifications'))[0].n - notesBefore;
    const [{ n: people }] = await q(`select count(distinct user_id)::int n from notifications where link = (select 'job/' || id from jobs where text_id = $1 and lang = 'ar')`, [T.id]);
    check(notes > 0 && notes === people && (await q('select 1 from notifications where user_id = $1', [bella?.id])).length === 1, `Arabic translators told once each, not once per sentence (${notes} messages, ${people} people)`);
    check((await q('select 1 from focus_point_texts where focus_point_id = $1 and text_id = $2', [other.id, T.id])).length === 1, 'the link made by hand is kept');
    check((await q('select 1 from texts where id = $1', [U.id])).length === 1 && report.includes('kept with their translations: ' + U.title), 'a text removed from the sheet is kept and listed');
    check((await q(`select 1 from texts where title = 'Sync check new text 1:1'`)).length === 1, 'a text added to the sheet is added');
    // a focus point whose only row was removed from the sheet goes with it; every one that stays keeps its address
    const slugsNow = await q('select id, slug from focus_points');
    check(slugsNow.length >= slugsBefore.size - 1 && slugsNow.every(r => slugsBefore.get(r.id) === r.slug), 'website addresses of focus points are unchanged');

    const again = imp('--db=' + CHANGED);
    check(/sections: \d+ unchanged, 0 edited, 0 new, 0 removed/.test(again) && +(await q('select count(*) n from notifications'))[0].n - notesBefore === notes, 'importing the same sheet twice changes nothing');
  } catch (e) { fail.push('FAIL stopped: ' + e.message.split('\n')[0]); }
  finally { await db.end(); imp('--reset', '--db=' + SHEET); }
  console.log([...out, ...fail].join('\n'));
  process.exit(fail.length ? 1 : 0);
})();
