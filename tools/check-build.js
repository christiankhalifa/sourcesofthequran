// Checks a built focus-point page in dist/, with and without JavaScript. Usage: node tools/check-build.js
const { chromium } = require('playwright-core');
const path = require('path'), { spawn } = require('child_process');
(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, 'serve.js'), path.join(__dirname, '..', 'dist'), 8812], { stdio: 'ignore' });
  const b = await chromium.launch({ channel: 'chrome' }), out = [];
  try {
    const url = 'http://127.0.0.1:8812/m/joseph-yusuf-divine-interventions/f2/';
    const noJs = await (await b.newContext({ javaScriptEnabled: false })).newPage();
    for (let i = 0; i < 50; i++) { try { await noJs.goto(url); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    out.push('without JS: ' + await noJs.locator('h1.focus-head').innerText() + ' | cards ' + await noJs.locator('.card').count() + ' | ' + await noJs.title());
    const p = await b.newPage(), errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.goto(url);
    await p.locator('.motif-box, h1.focus-head').first().waitFor();
    await p.waitForFunction(() => typeof MODEL !== 'undefined' && MODEL);
    out.push('with JS: ' + await p.locator('h1.focus-head').innerText() + ' | logo loaded ' + await p.locator('img').first().evaluate(i => i.naturalWidth > 0));
    await p.locator('.card .tile-head').first().click();
    out.push('card opens ' + await p.locator('.card[data-open=true]').count());
    await p.locator('#backBtn').click();
    out.push('back to motifs: boxes ' + await p.locator('.motif-box').count());
    await p.locator('.motif-box').nth(1).click();
    out.push('next motif: ' + await p.locator('h1.focus-head').innerText() + ' at ' + p.url());
    out.push('errors ' + JSON.stringify(errs));
  } finally { await b.close(); server.kill(); }
  console.log(out.join('\n'));
})().catch(e => { console.error(e.message); process.exit(1); });
