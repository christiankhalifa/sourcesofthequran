// Brings the database spreadsheet (and, if given, the Excel translation tracker) into Postgres by hand.
// The dashboard does this by itself every hour (supabase/functions/sync); this is for local data, the tracker and emergencies.
// What it does and never does is described in supabase/functions/sync/core.mjs.
// Usage: node tools/import.js [--db=<sheet.xlsx>] [--reset] [--anyway] [path/to/tracker.xlsx]
//   --db=<file>  another copy of the database spreadsheet, e.g. Mary's master copy (default: final/IQP_Database (Suha).xlsx)
//   --anyway     loads it even if a lot is missing from the sheet
//   --reset      empties the content tables first (this deletes translations; local use only)
//   --test       runs the self-checks and exits
// DATABASE_URL defaults to the local Supabase database.
const XLSX = require('../final/xlsx.full.min.js'), fs = require('fs'), path = require('path'), { Client } = require('pg');
const args = process.argv.slice(2), trackerPath = args.find(a => !a.startsWith('--')), dbArg = args.find(a => a.startsWith('--db='));
const SHEET_FILE = dbArg ? dbArg.slice(5) : path.join(__dirname, '..', 'final', 'IQP_Database (Suha).xlsx');
(async () => {
  const { readModel, apply, selfTest } = await import('../supabase/functions/sync/core.mjs');
  if (args.includes('--test')) { selfTest(); return console.log('self-checks ok'); }
  const M = readModel(XLSX, fs.readFileSync(SHEET_FILE), trackerPath && fs.readFileSync(trackerPath));
  const db = new Client({ connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' });
  await db.connect();
  try {
    const c = await apply(db, M, { reset: args.includes('--reset'), anyway: args.includes('--anyway') }), s = c.sections, t = xs => xs.map(x => x.title || x).join('; ');
    console.log(`topics ${M.topics.size}, focus points ${M.fps.size}, texts ${M.texts.size} (${c.added.length} new, ${M.texts.size - c.added.length} already here), links ${M.links.size}`);
    console.log(`sections: ${s.same} unchanged, ${s.edited} edited, ${s.added} new, ${s.removed} removed (translations of edited or removed sections are marked "needs update")`);
    if (c.fps_gone.length) console.log('focus points no longer in the sheet, removed: ' + t(c.fps_gone));
    if (c.renamed.length) console.log('same English under a new title, translations kept: ' + c.renamed.map(x => x.was + ' -> ' + x.title).join('; '));
    if (c.gone.length) console.log('texts no longer in the sheet, kept with their translations: ' + t(c.gone));
    if (c.kept_edits.length) console.log('English changed in the dashboard and not copied to the sheet yet, left alone: ' + t(c.kept_edits));
    if (M.variants.length) console.log('texts whose rows have different copies of the source (the fullest was used): ' + M.variants.join('; '));
    if (M.issues.length) console.log(M.issues.length + " things to look at in the sheet, listed on the dashboard's Sheet check page");
    if (trackerPath) console.log(`tracker: ${M.matched} focus points matched` + (M.fromTracker.length ? `; only in the tracker, added: ${M.fromTracker.join('; ')}` : ''));
  } finally { await db.end(); }
})().catch(e => { console.error(e.message); process.exit(1); });
