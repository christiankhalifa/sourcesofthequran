// Shows published translations on the site. The team dashboard decides what is published; this file only reads
// it. With no published language, or if the dashboard cannot be reached, the site stays exactly as it is.
// ponytail: reads the dashboard's address from ../admin/config.js, so the site and dashboard must be served
// together; give this file its own two values if they are ever hosted apart.
(async () => {
  let cfg; try { cfg = await import('../admin/config.js'); } catch { return; }
  const call = async (fn, args) => { const r = await fetch(`${cfg.SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: cfg.SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) }); if (!r.ok) throw Error(r.status); return r.json(); };
  let langs; try { langs = await call('published_languages'); } catch { return; }
  if (!langs.length) return;
  let cur = null; try { cur = localStorage.getItem('iqp-lang'); } catch { }
  const lang = langs.find(l => l.code === cur);

  const sel = document.createElement('select');
  sel.id = 'site-lang'; sel.setAttribute('aria-label', 'Language'); sel.className = 'btn';
  for (const [v, n] of [['', 'English'], ...langs.map(l => [l.code, l.name])]) { const o = document.createElement('option'); o.value = v; o.textContent = n; o.selected = v === (lang ? lang.code : ''); sel.append(o); }
  sel.onchange = () => { try { sel.value ? localStorage.setItem('iqp-lang', sel.value) : localStorage.removeItem('iqp-lang'); } catch { } location.reload(); };
  const reload = document.getElementById('reload'); if (reload) reload.before(sel); else document.body.prepend(sel);
  if (!lang) return;

  let pub; try { pub = await call('published', { l: lang.code }); } catch { return; }
  // _word_ in a translation is italic, as in the dashboard
  const MARK = /_(?=\S)([^_\n]*[^_\s])_/g, safe = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const dir = lang.rtl ? 'rtl' : 'ltr';
  function apply(root) {
    for (const card of root.querySelectorAll('.card')) {
      const body = pub.texts[card.querySelector('.card-title')?.textContent.trim()];
      const field = body && [...card.querySelectorAll('.field')].find(f => f.querySelector('.fk')?.textContent.trim() === 'Source Text');
      const v = field?.querySelector('.fv');
      if (v && !v.dataset.tr) { v.dataset.tr = lang.code; v.innerHTML = safe(body).replace(MARK, '<em class="it">$1</em>'); v.dir = dir; v.lang = lang.code; if (lang.rtl) v.style.textAlign = 'right'; }
    }
    // the site's own wording: any piece of text that is exactly a published English piece
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      const en = n.data.trim(), tr = en && pub.wording[en];
      if (tr && !n.parentElement.closest('[data-tr], script, style')) { n.data = n.data.replace(en, () => tr.replace(MARK, '$1')); n.parentElement.dir = 'auto'; }
    }
  }
  // The site redraws its pages itself; translate each time it does.
  let busy = false;
  const run = () => { if (busy) return; busy = true; try { apply(document.body); } finally { queueMicrotask(() => { busy = false; }); } };
  new MutationObserver(run).observe(document.body, { childList: true, subtree: true });
  run();
})();
