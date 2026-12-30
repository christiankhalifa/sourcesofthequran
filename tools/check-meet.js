// Checks the "When can everyone meet?" grid across time zones: one person in India and one in Singapore
// pick the same moment and must land on the same slot. Local dashboard and database only.
// Usage: node tools/check-meet.js
const { chromium } = require('playwright-core'), { Client } = require('pg');
const BASE = 'http://127.0.0.1:8800/admin/', out = [], fail = [], check = (ok, msg) => (ok ? out : fail).push((ok ? 'ok   ' : 'FAIL ') + msg);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }); await db.connect();
  const q = async (s, a) => (await db.query(s, a)).rows;
  const ids = Object.fromEntries((await q(`select id, name from profiles where name in ('Bella', 'Bob')`)).map(r => [r.name, r.id]));
  const before = await q('select user_id, half from availability where user_id = any($1)', [Object.values(ids)]);
  await db.query('delete from availability where user_id = any($1)', [Object.values(ids)]);
  const b = await chromium.launch({ channel: 'chrome' });
  const open = async (who, timezoneId) => {
    const p = await (await b.newContext({ timezoneId, serviceWorkers: 'block' })).newPage();
    await p.goto(BASE); await p.fill('[name=email]', who + '@intertextualquran.com'); await p.fill('[name=password]', 'iqp-local-only');
    await p.click('.wide'); await p.locator('nav[aria-label=Main]').waitFor({ state: 'attached' });
    await p.goto(BASE + '#team'); await p.locator('table.av:not(.poll)').waitFor(); return p;
  };
  try {
    // Monday 1:00 UTC is 6:30am in India and 9am in Singapore
    const india = await open('bella', 'Asia/Kolkata');
    check(/My time \((Kolkata|Calcutta)\)/.test(await india.locator('#tz option:checked').innerText()) && (await india.locator('table.av:not(.poll) tbody tr:nth-child(2) th').innerText()) === '', 'the grid opens in your own time, and India\'s rows are on the half hour');
    await india.locator('table.av:not(.poll) button[aria-label^="Mon 6:30am to 7am:"]').click(); await india.waitForTimeout(1200);
    check((await q('select half from availability where user_id = $1', [ids.Bella])).map(r => r.half).join() === '2', 'Monday 6:30am in India is stored as Monday 1:00 UTC');
    const sg = await open('bob', 'Asia/Singapore');
    check(await sg.locator('table.av:not(.poll) button[aria-label^="Mon 9am to 9:30am:"]').innerText() === '1', 'someone in Singapore sees that hour at Monday 9am');
    await sg.locator('table.av:not(.poll) button[aria-label^="Mon 9am to 9:30am:"]').click(); await sg.waitForTimeout(1200);
    check(/Mon 9am to 9:30am \(2 people\)/.test(await sg.locator('main').innerText()), 'both people count toward the same best time');
    await sg.selectOption('#tz', 'America/Sao_Paulo'); await sg.locator('#week', { hasText: 'Sun 10pm' }).waitFor({ timeout: 10000 }).catch(() => { });
    check(/Sun 10pm to 10:30pm \(2 people\)/.test(await sg.locator('main').innerText()), 'choosing another zone moves the same hour, across midnight too');
  } catch (e) { fail.push('FAIL stopped: ' + e.message.split('\n')[0]); }
  finally {
    await db.query('delete from availability where user_id = any($1)', [Object.values(ids)]);
    for (const r of before) await db.query('insert into availability (user_id, half) values ($1, $2)', [r.user_id, r.half]);
    await db.end(); await b.close();
  }
  console.log([...out, ...fail].join('\n')); console.log(`\n${out.length} ok, ${fail.length} failed`); process.exit(fail.length ? 1 : 0);
})();
