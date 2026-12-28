// Click-through check of the public site. Usage: node tools/check-site.js <url>
const { chromium } = require('playwright-core');
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8800/';
  const b = await chromium.launch({ channel: 'chrome' });
  const p = await b.newPage(), errs = [], out = [];
  p.on('pageerror', e => errs.push(e.message));
  p.setDefaultTimeout(15000);
  await p.goto(url);
  await p.locator('.motif-box').first().waitFor();
  out.push('boxes ' + await p.locator('.motif-box').count());
  await p.locator('.motif-box').nth(3).click();
  const hash = await p.evaluate(() => location.hash), head = await p.locator('h1.focus-head').innerText();
  out.push('opened ' + hash + ' | ' + head + ' | title: ' + await p.title());
  await p.goto(url + 'about:blank'.slice(0, 0));
  await p.goto(url + hash);
  await p.locator('h1.focus-head').waitFor();
  out.push('deep link -> ' + await p.locator('h1.focus-head').innerText());
  await p.locator('#backBtn').click();
  out.push('back -> hash "' + await p.evaluate(() => location.hash) + '" boxes ' + await p.locator('.motif-box').count());
  await p.goBack();
  out.push('browser back -> ' + await p.locator('h1.focus-head').innerText());
  const slugs = await p.evaluate(() => MODEL.nodes.map(n => n.slug));
  out.push('slugs ' + slugs.length + ' unique ' + new Set(slugs).size + ' e.g. ' + slugs.slice(0, 3).join(', '));
  out.push('errors ' + JSON.stringify(errs));
  console.log(out.join('\n'));
  await b.close();
})().catch(e => { console.error(e.message); process.exit(1); });
