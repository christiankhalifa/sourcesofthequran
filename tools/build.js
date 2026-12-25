// Builds dist/: the site from final/, plus one ready-made page per focus point at
// m/<slug>/index.html, so each loads with its content already in the HTML and
// search engines can read it. The page's own script takes over once it loads.
// Usage: node tools/build.js            (pages tell search engines to stay away; Mary wants the site private for now)
//        PUBLIC=1 node tools/build.js   (once she says the site can be found)
const ROBOTS = process.env.PUBLIC === "1" ? "" : `<meta name="robots" content="noindex, nofollow">`;
const { chromium } = require('playwright-core');
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..'), SRC = path.join(ROOT, 'final'), OUT = path.join(ROOT, 'dist'), PORT = 8811;
const KEEP = ['index.html', 'quran-data.js', 'bible-data.js', 'xlsx.full.min.js', 'iqp-logo.png', 'IQP_Database (Suha).xlsx', 'translations.js'];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of KEEP) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));

  const server = spawn(process.execPath, [path.join(__dirname, 'serve.js'), SRC, PORT], { stdio: 'ignore' });
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    for (let i = 0; i < 50; i++) { try { await page.goto(`http://127.0.0.1:${PORT}/`); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
    await page.locator('.motif-box').first().waitFor({ timeout: 20000 });
    const nodes = await page.evaluate(() => MODEL.nodes.map(n => ({ slug: n.slug, title: n.ftitle, topic: n.topic })));
    const template = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
    const urls = [];
    for (const n of nodes) {
      await page.evaluate(slug => { location.hash = 'm/' + slug; }, n.slug);
      await page.waitForFunction(t => document.title.startsWith(t), n.title);
      const content = await page.locator('#content').evaluate(el => el.innerHTML);
      const depth = n.slug.split('/').length + 1;
      const desc = `${n.title}: the Qur'an side by side with its Jewish, Christian and biblical antecedents. ${n.topic}.`;
      const html = template
        .replace('<html lang="en">', `<html lang="en" data-slug="${esc(n.slug)}">`)
        .replace(/<title>[^<]*<\/title>/, `<base href="${'../'.repeat(depth)}"><title>${esc(n.title)} · The Intertextual Qur'an Project</title><meta name="description" content="${esc(desc)}">${ROBOTS}`)
        .replace(/(<div[^>]*id="content"[^>]*>)/, `$1${content.replace(/\$/g, '$$$$')}`);
      if (!html.includes(`data-slug="${esc(n.slug)}"`) || !html.includes(content.slice(0, 200))) throw Error('template did not take the content for ' + n.slug);
      const dir = path.join(OUT, 'm', ...n.slug.split('/'));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), html);
      urls.push('m/' + n.slug + '/');
    }
    fs.writeFileSync(path.join(OUT, 'sitemap.txt'), ['', ...urls].map(u => 'https://intertextualquran.com/' + u).join('\n') + '\n');
    if (errs.length) throw Error('page errors: ' + errs.join(' | '));
    console.log(`built ${nodes.length} focus-point pages into dist/`);
  } finally {
    await browser.close();
    server.kill();
  }
})().catch(e => { console.error(e.message); process.exit(1); });
