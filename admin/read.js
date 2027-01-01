// A read-only page for someone outside the team: one text beside its translation, opened with a link that runs out.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tr = s => esc(s).replace(/_(?=\S)([^_\n]*[^_\s])_/g, '<em>$1</em>');   // _word_ is italic, as in app.js
const box = document.getElementById('reader'), token = location.hash.slice(1);
const gone = () => { box.innerHTML = '<h1>This link no longer works</h1><p class="sub">It may have run out or been switched off. Please ask the person who sent it for a new one.</p>'; };
(async () => {
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(token)) return gone();
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/shared_text', { method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ t: token }) }).catch(() => null);
  const d = r?.ok ? await r.json() : null;
  if (!d) return gone();
  document.title = d.title + ' · Intertextual Qur\'an Project';
  box.innerHTML = `<p class="k">Intertextual Qur'an Project</p><h1>${esc(d.title)}</h1><p class="sub">English beside ${esc(d.lang)}. Shared for reading only, until ${new Date(d.until).toLocaleDateString()}. <button class="btn" id="print">Print</button></p>
    <div class="card"><div class="pair k"><span>English</span><span>${esc(d.lang)}</span></div>${(d.sections || []).map(s => `<div class="pair"><div>${esc(s.en)}</div><div ${d.rtl ? 'class="rtl" dir="rtl"' : 'dir="auto"'}>${tr(s.tr) || '<span class="mute">Not translated yet</span>'}</div></div>`).join('')}</div>`;
  document.getElementById('print').onclick = () => print();
})();
