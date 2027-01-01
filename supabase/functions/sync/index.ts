// Brings the spreadsheet into the database. The database calls it with ?fetch when a sync is due (sync_tick), and it
// reads the sheet through its sharing link. It also takes the file itself, and without either only answers whether a sync is due.
// Secrets: SYNC_SECRET, which only the database knows, and SHEET_URL, the sheet's xlsx export link. Never called by a browser.
import pg from 'npm:pg@8.16.3';
import * as XLSX from 'npm:xlsx@0.18.5';
import { readModel, apply, anything, Held } from './core.mjs';

const sha = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const equal = async (a: string, b: string) => { const [x, y] = await Promise.all([sha(a), sha(b)]); return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0; };

// The sheet through its link. Trouble on the way is thrown, so the next minute tries again; a sheet that is not shared any more is a problem to report.
async function fetchSheet() {
  const r = await fetch(Deno.env.get('SHEET_URL')!, { signal: AbortSignal.timeout(30000) });
  if (r.status >= 500 || r.status === 429) throw new Error('Google answered ' + r.status);
  const b = new Uint8Array(await r.arrayBuffer());
  return r.ok && b[0] === 0x50 && b[1] === 0x4b ? b : null;   // xlsx files start with PK; a sign-in page does not
}

Deno.serve(async req => {
  const secret = Deno.env.get('SYNC_SECRET');
  if (!secret || !await equal(req.headers.get('x-sync-secret') || '', secret)) return new Response('Not allowed', { status: 401 });
  let file: Uint8Array | null = new Uint8Array(await req.arrayBuffer());
  const go = new URL(req.url).searchParams.has('fetch');
  if (file.length > 20e6) return new Response('Too big', { status: 413 });
  const db = new pg.Client({ connectionString: Deno.env.get('SUPABASE_DB_URL') });
  await db.connect();
  try {
    const st = (await db.query("select *, wanted_at::text as wanted, wanted_at is not null or checked_at is null or checked_at < now() - interval '59 minutes' as due from sheet_sync_state")).rows[0];
    if (go ? !st.due : !file.length) return Response.json({ due: st.due });
    if (go) file = await fetchSheet();
    let status = 'ok', message = '', changes: Record<string, unknown> = {};
    try {
      if (!file) throw new Error('The sheet could not be opened. Is it still shared with “Anyone with the link”?');
      const c = await apply(db, readModel(XLSX, file), { anyway: st.anyway });
      if (anything(c)) changes = c; else status = 'same';
    } catch (e) {
      status = e instanceof Held ? 'held' : 'failed'; message = (e as Error).message; changes = (e as { changes?: Record<string, unknown> }).changes || {};
      console.error('sheet sync', status, message);
    }
    const bad = status === 'held' || status === 'failed', news = bad && message !== st.problem;
    // the button counts as answered unless it was pressed again meanwhile
    await db.query('update sheet_sync_state set checked_at = now(), told_at = null, problem = $1, anyway = case when wanted_at is not distinct from $2::timestamptz then false else anyway end, wanted_at = case when wanted_at is not distinct from $2::timestamptz then null else wanted_at end', [bad ? message : null, st.wanted]);
    if (status === 'ok' || news || (bad && st.wanted_at)) await db.query('insert into sheet_syncs (status, by_hand, message, changes) values ($1, $2, $3, $4)', [status, !!st.wanted_at, message, JSON.stringify(changes)]);
    const added = (changes.added as unknown[] | undefined)?.length || 0;
    if (news) await db.query("select notify_perm('accounts', null, $1, 'control')", ['The spreadsheet was not loaded: ' + message]);
    else if (status === 'ok' && added) await db.query("select notify_perm('accounts', null, $1, 'control')", [added === 1 ? '1 new text came in from the spreadsheet' : added + ' new texts came in from the spreadsheet']);
    return Response.json({ status, message });
  } finally { await db.end(); }
});
