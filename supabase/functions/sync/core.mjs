// Reads Mary's database spreadsheet and brings Postgres in line with it. Used by the sync Edge Function and by tools/import.js.
//   - texts and focus points are recognised by their spreadsheet key, not by row order
//   - English that changed marks its translations "needs update" (the old English is kept for the translator)
//   - links and section ranges added by hand in the dashboard are left alone
//   - texts that disappear from the sheet are kept, with their translations, and listed
// Columns that describe this use of a text under one focus point, rather than the text itself.
const PER_USE = ['Timestamp', 'Antecedent Unit', 'Noted by', 'Noted By', 'Notes', 'Owner', 'Significance', 'Overlap', 'Amalgamation', 'Conflation'];
const OWN = ['Focus Point', 'Antecedent', 'Broad Topic', 'Subtopic', 'Long Focus Point', 'Qur’anic Reference(s)', 'Qur’anic Unit(s)', 'Source Text', 'Presumed Composition Date'];

const slugify = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clean = v => String(v ?? '').trim();
// Paragraphs, then sentences; "[…]" and quotes stay with their sentence.
const segment = text => clean(text).split(/\n\s*\n|\r?\n/).flatMap(p =>
  p.trim().split(/(?<=[.!?…][”’"')\]]*)\s+(?=[“‘"'(\[A-Z0-9])/)).map(s => s.trim()).filter(Boolean);

// Cells set in italics as a whole. The library reads words in italics but not the style of a cell, so that comes from
// the file itself. Gives, per tab, a function from a cell's address to true or false.
function italicCells(wb) {
  const file = n => { const c = wb.files?.[n]?.content; return c ? new TextDecoder().decode(Uint8Array.from(c)) : ''; };
  const all = (s, re) => [...s.matchAll(re)], attr = (s, n) => (s.match(new RegExp(`\\s${n}="([^"]*)"`)) || [])[1];
  const block = (s, n) => (s.match(new RegExp(`<${n}[ >][\\s\\S]*?</${n}>`)) || [''])[0], styles = file('xl/styles.xml');
  const fonts = all(block(styles, 'fonts'), /<font\s*\/>|<font[ >][\s\S]*?<\/font>/g).map(m => ITALIC.test(m[0]));
  const xfs = all(block(styles, 'cellXfs'), /<xf\s[^>]*>/g).map(m => !!fonts[+attr(m[0], 'fontId')]);
  const rels = Object.fromEntries(all(file('xl/_rels/workbook.xml.rels'), /<Relationship\s[^>]*>/g).map(m => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  return all(block(file('xl/workbook.xml'), 'sheets'), /<sheet\s[^>]*>/g).map(m => {
    const target = rels[attr(m[0], 'r:id')] || '', cells = new Set();
    for (const [, c] of all(file(target.startsWith('/') ? target.slice(1) : 'xl/' + target), /<c(\s[^>]*)>/g)) if (xfs[+attr(c, 's')]) cells.add(attr(c, 'r'));
    return a => cells.has(a);
  });
}
// Italics in a cell, as [from, to] ranges into the cell's trimmed text.
const ITALIC = /<i(\s+val="(1|true)")?\s*\/>/;
const XML = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function italicsOf(cell, whole) {
  if (!cell) return [];
  const len = clean(cell.w ?? cell.v).length;
  if (!/<r>/.test(cell.r || '')) return whole && len ? [[0, len]] : [];
  const runs = [...String(cell.r).matchAll(/<r>([\s\S]*?)<\/r>/g)].map(([, r]) => {
    const pr = (r.match(/<rPr>[\s\S]*?<\/rPr>/) || [''])[0], i = pr ? ITALIC.test(pr) : !!whole;   // words without a style of their own take the cell's
    const t = [...r.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join('').replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => XML[k]);
    return { t, i };
  });
  const full = runs.map(r => r.t).join(''), lead = full.length - full.trimStart().length, out = [];
  if (full.trim() !== clean(cell.w ?? cell.v)) return [];   // runs don't add up to the text: leave it plain
  let at = -lead;
  for (const r of runs) { const a = Math.max(0, at), b = Math.min(full.trim().length, at + r.t.length); if (r.i && b > a && r.t.trim()) out.push([a, b]); at += r.t.length; }
  return out;
}
// The ranges that fall inside one section, counted from the section's start.
const within = (ranges, from, len) => ranges.map(([a, b]) => [Math.max(a, from) - from, Math.min(b, from + len) - from]).filter(([a, b]) => b > a);
function sectionsOf(source, ranges) {
  let at = 0;
  return segment(source).map(body => { const i = source.indexOf(body, at); at = i + body.length; return { body, italics: i < 0 ? [] : within(ranges, i, body.length) }; });
}

// Things in a source text that are probably slips: a word typed twice, "The she" for "Then she", a bracket or quote never closed.
function slips(text) {
  const out = [], twice = text.match(/\b(\p{L}{2,})\s+\1\b/iu);
  if (twice && !/^(that|had|her|very|so|no|bye|ha|out)$/i.test(twice[1])) out.push(`The word "${twice[1]}" is there twice in a row`);
  const the = text.match(/\bThe (she|he|they|it|we|you|I)\b/);
  if (the) out.push(`"${the[0]}" is probably "Then ${the[1]}"`);
  for (const [a, b, name] of [['[', ']', 'square bracket'], ['(', ')', 'bracket'], ['“', '”', 'quotation mark']]) {
    const n = text.split(a).length - text.split(b).length;
    if (n) out.push(`${Math.abs(n)} ${name}${Math.abs(n) > 1 ? 's are' : ' is'} never ${n > 0 ? 'closed' : 'opened'}`);
  }
  return out;
}

// A rough year for a date as written, for sorting and timelines: the middle of the centuries named
// before any "(range: …)". "ca. 4th to 5th century AD" -> 400, "ca. 2nd century BC" -> -150, "501–600" -> 551.
function yearOf(label) {
  const main = clean(label).split('(')[0];
  const span = main.match(/(\d{3,4})\s*[–-]\s*(\d{3,4})/);
  if (span) return Math.round((+span[1] + +span[2]) / 2);
  const cs = [...main.matchAll(/(\d+)(?:st|nd|rd|th)/g)].map(m => +m[1]);
  if (!cs.length) return null;
  const bc = /\bBC|BCE\b/.test(main), y = c => (bc ? -1 : 1) * ((c - 1) * 100 + 50);
  return Math.round((y(cs[0]) + y(cs[cs.length - 1])) / 2);
}

// Lines up the old sections of a text with the new ones. Unchanged sentences keep their section (and
// translation) even if others are added or removed around them; within a stretch that changed, old and
// new sections are paired in order, so an edited sentence keeps its translation, marked as needing an update.
// Returns, for each new section, the index of the old section it continues, or -1 for a new one.
function align(oldB, newB) {
  const n = oldB.length, m = newB.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = oldB[i] === newB[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const same = [];
  for (let i = 0, j = 0; i < n && j < m;) { if (oldB[i] === newB[j]) { same.push([i, j]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
  const out = new Array(m).fill(-1);
  let pi = 0, pj = 0;
  for (const [i, j] of [...same, [n, m]]) {
    for (let k = 0; k < Math.min(i - pi, j - pj); k++) out[pj + k] = pi + k;   // changed sentences, paired in order
    if (j < m) out[j] = i;
    pi = i + 1; pj = j + 1;
  }
  return out;
}

export function selfTest() {
  for (const [l, y] of [['ca. 4th to 5th century AD', 400], ['ca. 2nd century BC', -150], ['501–600', 551], ['pre-3rd century BC', -250],
    ['ca. 7th century AD (range: 4th to 14th century AD)', 650], ['ca. 1st to 2nd century AD', 100], ['ca. 5th–6th century AD', 500], ['', null]])
    if (yearOf(l) !== y) throw Error(`yearOf("${l}") = ${yearOf(l)}, expected ${y}`);
  const it = italicsOf({ v: ' Apocalypse of Abraham 6. Then Gen 1. ', r: '<r><rPr><i/></rPr><t xml:space="preserve"> Apocalypse of Abraham</t></r><r><t xml:space="preserve"> 6. Then </t></r><r><rPr><i val="1"/></rPr><t>Gen</t></r><r><t xml:space="preserve"> 1. </t></r>' });
  if (JSON.stringify(it) !== '[[0,21],[30,33]]') throw Error('italicsOf: ' + JSON.stringify(it));
  if (JSON.stringify(sectionsOf('Apocalypse of Abraham 6. Then Gen 1.', it).map(x => x.italics)) !== '[[[0,21]],[[5,8]]]') throw Error('sectionsOf: ' + JSON.stringify(sectionsOf('Apocalypse of Abraham 6. Then Gen 1.', it)));
  for (const [t, n] of [['The she called Adam.', 1], ['He went to to the city.', 1], ['He said [to him: "go".', 1], ['A fine (and whole) “sentence” that that works.', 0]])
    if (slips(t).length !== n) throw Error(`slips("${t}") = ${JSON.stringify(slips(t))}`);
  if (JSON.stringify(italicsOf({ v: ' Jubilees ', r: '<t>Jubilees</t>' }, true)) !== '[[0,8]]' || italicsOf({ v: 'Jubilees' }).length) throw Error('italicsOf: a cell in italics as a whole');
  if (JSON.stringify(italicsOf({ v: 'Jubilees 3', r: '<r><t>Jubilees</t></r><r><rPr><b/></rPr><t> 3</t></r>' }, true)) !== '[[0,8]]') throw Error('italicsOf: words that take the style of the cell');
  if (italicsOf({ v: 'x', r: '<r><rPr><i/></rPr><t>y</t></r>' }).length) throw Error('italicsOf should give up when the runs do not match');
  for (const [o, nw, want] of [
    ['abc', 'abc', [0, 1, 2]], ['abc', 'axc', [0, 1, 2]], ['ab', 'abc', [0, 1, -1]], ['abc', 'bc', [1, 2]],
    ['ac', 'abc', [0, -1, 1]], ['abc', 'xyz', [0, 1, 2]], ['', 'ab', [-1, -1]], ['abcd', 'axd', [0, 1, 3]]]) {
    const got = align([...o], [...nw]);
    if (JSON.stringify(got) !== JSON.stringify(want)) throw Error(`align(${o} -> ${nw}) = ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  }
}

// ---------- read the spreadsheet into one model ----------
export function readModel(XLSX, bytes, trackerBytes) {
  const wb = XLSX.read(bytes, { type: 'array', cellDates: false, bookFiles: true }), slanted = italicCells(wb);
  const topics = new Map(), fps = new Map(), texts = new Map(), links = new Map(), variants = [], issues = new Map();
  const addFp = (topic, sub, focus, long = '', quran_refs = '', quran_units = '') => {
    const tk = topic + '|' + sub, fk = tk + '|' + focus;
    long = long.replace(/^[A-Za-z]*\d+\s*[:.]\s*/, '');
    if (!topics.has(tk)) topics.set(tk, { name: topic, sub, position: topics.size });
    if (fps.has(fk)) { const f = fps.get(fk); f.long ||= long; f.quran_refs ||= quran_refs; f.quran_units ||= quran_units; return f; }
    const m = focus.match(/^([A-Za-z]*\d+)\s*[:.]\s*(.*)$/);
    return fps.set(fk, { key: fk, tk, topic, sub, code: m ? m[1] : '', title: m ? m[2] : focus, position: fps.size, sig: [], long, quran_refs, quran_units }).get(fk);
  };
  // Mary keeps new, unchecked entries on a tab named "Unchecked" until she moves them to their real tab.
  for (const sheetName of wb.SheetNames.filter(n => !/unchecked/i.test(n))) {
  const ws = wb.Sheets[sheetName], range = XLSX.utils.decode_range(ws['!ref'] || 'A1'), col = {};
  for (let c = range.s.c; c <= range.e.c; c++) { const h = ws[XLSX.utils.encode_cell({ r: range.s.r, c })]; if (h) col[clean(h.v)] = c; }
  const inItalics = slanted[wb.SheetNames.indexOf(sheetName)];
  const italicsIn = (r, name) => { if (col[name] == null) return []; const a = XLSX.utils.encode_cell({ r: r.__rowNum__, c: col[name] }); return italicsOf(ws[a], inItalics?.(a)); };
  for (const r of XLSX.utils.sheet_to_json(ws, { defval: '', raw: false })) {
    // Bible rows have no antecedent title; their reference is the title. Their verses come from
    // each language's own Bible version, so they have no source text to translate.
    const topic = clean(r['Broad Topic']), sub = clean(r['Subtopic']), focus = clean(r['Focus Point']);
    const title = clean(r['Antecedent']) || clean(r['Biblical Reference(s)']) || clean(r['Biblical Unit']);
    const tradition = clean(r['Broad Literary Category']) || sheetName;
    if (!topic || !focus) continue;
    const tk = topic + '|' + sub, fk = tk + '|' + focus, xk = tradition + '|' + title;
    addFp(topic, sub, focus, clean(r['Long Focus Point']), clean(r['Qur’anic Reference(s)']), clean(r['Qur’anic Unit(s)']));
    const f = fps.get(fk);
    if (!title) continue;   // a focus point with no texts yet still exists
    // A text used under several focus points is one text. Its rows sometimes carry slightly different or
    // empty copies of the source; the fullest copy is used and the others are listed so Mary can align them.
    const source = clean(r['Source Text']);
    const x = texts.get(xk) || texts.set(xk, { key: xk, tradition, title, source: '', copies: new Set(), fields: {}, date: '', titleIt: clean(r['Antecedent']) ? italicsIn(r, 'Antecedent') : [], it: [] }).get(xk);
    if (source) x.copies.add(source);
    if (source.length > x.source.length) {
      x.source = source;
      x.it = italicsIn(r, 'Source Text');
      x.fields = Object.fromEntries(Object.entries(r).filter(([k, v]) => !k.startsWith('__EMPTY') && !OWN.includes(k) && !PER_USE.includes(k) && clean(v)).map(([k, v]) => [k.trim(), clean(v)]));
    }
    x.date = x.date || clean(r['Presumed Composition Date']);
    // what Mary may want to fix in the sheet, with the cell to go to
    const at = name => (col[name] == null ? '' : XLSX.utils.encode_col(col[name])) + (r.__rowNum__ + 1), flag = (name, problem) => issues.set(sheetName + at(name) + problem, { sheet: sheetName, cell: at(name), title, problem });
    if (clean(r['Antecedent'])) {
      if (!source) flag('Source Text', 'No source text yet');
      if (!clean(r['Presumed Composition Date'])) flag('Presumed Composition Date', 'No composition date');
      for (const p of slips(source)) flag('Source Text', p);
    }
    const lk = fk + '\u0000' + xk;
    if (links.has(lk)) continue;
    const use = Object.fromEntries(PER_USE.filter(k => clean(r[k])).map(k => [k, clean(r[k])]));
    links.set(lk, { fk, xk, use, position: links.size });
    if (use.Significance) f.sig.push([title, use.Significance]);
  }
  }
  for (const x of texts.values()) if (x.copies.size > 1) { variants.push(x.title); issues.set('v' + x.key, { sheet: x.tradition, cell: '', title: x.title, problem: `Its rows have ${x.copies.size} different copies of the source text` }); }
  // The Excel tracker: its initials go on the matching focus point. A focus point that is only in the
  // tracker (its heading is in neither sheet yet, e.g. Apes) is added, since Mary keeps the tracker's names right.
  // ponytail: such a focus point is removed again by an import run without the tracker file.
  const fromTracker = [];
  let matched = 0;
  if (trackerBytes) {
    const key = (code, title) => code.toLowerCase() + '|' + slugify(title), byKey = new Map();
    for (const f of fps.values()) (byKey.get(key(f.code, f.title)) || byKey.set(key(f.code, f.title), []).get(key(f.code, f.title))).push(f);
    for (const t of readTracker(XLSX, trackerBytes)) {
      const m = t.focus.match(/^([A-Za-z]*\d+)\s*[:.]\s*(.*)$/), cands = m ? byKey.get(key(m[1], m[2])) || [] : [];
      // the same short title can occur under two topics; use the topic name to pick
      let f = cands.length > 1 ? cands.find(c => slugify(t.topic).startsWith(slugify(c.topic))) : cands[0];
      if (f) matched++;
      else {
        const [topic, ...rest] = t.topic.split(' - ');
        f = addFp(topic.trim(), rest.join(' - ').trim(), t.focus);
        fromTracker.push(t.topic + ' / ' + t.focus);
      }
      f.legacy = t.legacy;
    }
  }
  return { topics, fps, texts, links, variants, matched, fromTracker, issues: [...issues.values()] };
}

// The tracker has one row per focus point ("F1: Contemplation") under topic rows, and six columns per language.
function readTracker(XLSX, bytes) {
  const LANGS = { Arabic: 'ar', Bengali: 'bn', Dari: 'prs', Dutch: 'nl', Farsi: 'fa', French: 'fr', German: 'de', Greek: 'el', Hausa: 'ha', Hebrew: 'he', Hindi: 'hi', Igbo: 'ig', Indonesian: 'id', Malay: 'ms', Malayalam: 'ml', Mandarin: 'zh', Maranao: 'mrw', Portuguese: 'pt', Russian: 'ru', Spanish: 'es', Tamil: 'ta', Turkish: 'tr', Urdu: 'ur', Uzbek: 'uz' };
  const STEPS = ['translated', 'proofread1', 'proofread2', 'database', 'webProofread1', 'webProofread2'];
  const wb = XLSX.read(bytes, { type: 'array' });
  const g = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  const out = [];
  let topic = '';
  for (const row of g.slice(2)) {
    if (row[0] && !row[1]) { topic = clean(row[0]); continue; }
    if (!row[1]) continue;
    const legacy = {};
    for (let c = 2; c < row.length; c++) {
      const lang = LANGS[clean(g[1][c])], v = clean(row[c]);
      if (!lang || !v) continue;
      (legacy[lang] = legacy[lang] || {})[STEPS[(c - 2) % 6]] = v.toUpperCase();
    }
    out.push({ topic, focus: clean(row[0]), legacy });
  }
  return out;
}

// ---------- bring the database in line with the model ----------
// Everything is read first and only differences are written, in one transaction, so nobody sees half a sync.
// Returns what changed. Throws a Held error, changing nothing, if it looks like a mistake in the sheet (unless opts.anyway).
export class Held extends Error { }
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const sorted = v => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
export async function apply(db, M, opts = {}) {
  const rows = async (s, a) => (await db.query(s, a)).rows;
  const ch = { added: [], changed: [], renamed: [], gone: [], back: [], kept_edits: [], fps_new: [], fps_gone: [] };
  const sec = { same: 0, edited: 0, added: 0, removed: 0 };
  let lost = 0;   // translated sections that would be deleted
  if (!M.texts.size) throw new Held('No texts were found in the sheet. Were the column names changed?');
  await db.query('begin');
  try {
    await db.query("select pg_advisory_xact_lock(hashtext('sheet sync'))");
    if (opts.reset) await db.query('truncate topics, texts restart identity cascade');

    const segs = new Map();
    for (const s of await rows('select s.id, s.text_id, s.n, s.label, s.body, s.italics, exists (select 1 from segment_translations t where t.segment_id = s.id and trim(t.body) <> $1) tr from segments s order by s.text_id, s.n', ['']))
      (segs.get(s.text_id) || segs.set(s.text_id, []).get(s.text_id)).push(s);
    // The sections of one text: unchanged ones stay put, edited ones are updated in place (the database
    // marks translations outdated), new ones are added, removed ones deleted. Returns whether the wording changed.
    async function syncSections(textId, parts) {
      const old = segs.get(textId) || [], map = align(old.map(s => s.body), parts.map(p => p.body)), used = new Set(map.filter(i => i >= 0));
      const moved = old.length !== parts.length || map.some((i, j) => i !== j || old[i].n !== j + 1);
      let words = false;
      if (moved && old.length) await db.query('update segments set n = -n where text_id = $1', [textId]);   // free the numbers; the body is untouched
      for (const [i, s] of old.entries()) if (!used.has(i)) { await db.query('delete from segments where id = $1', [s.id]); sec.removed++; words = true; if (s.tr) lost++; }
      for (const [j, p] of parts.entries()) {
        const o = map[j] >= 0 ? old[map[j]] : null, it = p.italics || [], label = p.label || '';
        if (!o) { await db.query('insert into segments (text_id, n, label, body, italics) values ($1,$2,$3,$4,$5)', [textId, j + 1, label, p.body, JSON.stringify(it)]); sec.added++; words = true; continue; }
        if (o.body !== p.body) { sec.edited++; words = true; } else sec.same++;
        if (moved || o.body !== p.body || o.label !== label || !same(o.italics, it)) await db.query('update segments set n = $2, label = $3, body = $4, italics = $5 where id = $1', [o.id, j + 1, label, p.body, JSON.stringify(it)]);
      }
      return words;
    }

    // topics
    const topicId = new Map(), topicAt = new Map();
    for (const t of await rows('select id, name, subtopic, position from topics')) { topicId.set(t.name + '|' + t.subtopic, t.id); topicAt.set(t.id, t.position); }
    for (const [tk, t] of M.topics) {
      if (!topicId.has(tk)) topicId.set(tk, (await rows('insert into topics (name, subtopic, position) values ($1,$2,$3) returning id', [t.name, t.sub, t.position]))[0].id);
      else if (topicAt.get(topicId.get(tk)) !== t.position) await db.query('update topics set position = $2 where id = $1', [topicId.get(tk), t.position]);
    }

    // focus points: kept by key, so their slug (the website address) and tracker initials stay
    // ponytail: a focus point renamed in the sheet is a new one here (new address, hand-made links lost); match by its texts if that starts to hurt
    const oldFps = await rows('select id, source_key, slug, title, code, topic_id, long_title, quran_refs, quran_units, position from focus_points');
    const slugs = new Set(oldFps.map(f => f.slug)), fpId = new Map(oldFps.filter(f => f.source_key).map(f => [f.source_key, f.id])), fpOld = new Map(oldFps.map(f => [f.id, f]));
    for (const f of M.fps.values()) {
      const vals = [topicId.get(f.tk), f.code, f.title, f.long, f.quran_refs, f.quran_units, f.position];
      if (fpId.has(f.key)) {
        const o = fpOld.get(fpId.get(f.key));
        if (!same([o.topic_id, o.code, o.title, o.long_title, o.quran_refs, o.quran_units, o.position], vals)) await db.query('update focus_points set topic_id=$2, code=$3, title=$4, long_title=$5, quran_refs=$6, quran_units=$7, position=$8 where id=$1', [o.id, ...vals]);
        continue;
      }
      let slug = slugify(f.topic + ' ' + f.sub) + '/' + (slugify(f.code) || 'm' + f.position);
      for (let k = 2; slugs.has(slug); k++) slug = slug.replace(/-\d+$/, '') + '-' + k;
      slugs.add(slug);
      fpId.set(f.key, (await rows('insert into focus_points (topic_id, code, title, long_title, quran_refs, quran_units, position, slug, source_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [...vals, slug, f.key]))[0].id);
      ch.fps_new.push((f.topic + ': ' + f.code + ' ' + f.title).trim());
    }
    for (const f of oldFps) if (f.source_key && !M.fps.has(f.source_key)) { ch.fps_gone.push((f.source_key.split('|')[0] + ': ' + f.code + ' ' + f.title).trim()); await db.query('delete from focus_points where id = $1', [f.id]); }
    await db.query('delete from topics t where not exists (select 1 from focus_points f where f.topic_id = t.id)');

    // source texts
    const oldTexts = await rows("select id, source_key, tradition, title, fields, composed_label, composed_year, refs, title_italics, left_sheet_at from texts where kind = 'source' and source_key is not null");
    const byKey = new Map(oldTexts.map(t => [t.source_key, t])), textId = new Map(oldTexts.map(t => [t.source_key, t.id]));
    // A text whose title or category was changed is still the same text if its English is identical: it keeps its translations.
    const left = new Map();
    for (const t of oldTexts) if (!M.texts.has(t.source_key) && segs.has(t.id)) { const k = segs.get(t.id).map(s => s.body).join('\n'); left.set(k, left.has(k) ? null : t); }
    for (const x of M.texts.values()) {
      if (byKey.has(x.key) || !x.source) continue;
      const k = segment(x.source).join('\n'), t = left.get(k);
      if (!t) continue;
      left.delete(k); byKey.delete(t.source_key); textId.delete(t.source_key); byKey.set(x.key, t); textId.set(x.key, t.id);
      await db.query('update texts set source_key = $2 where id = $1', [t.id, x.key]);
      ch.renamed.push({ id: t.id, title: x.title, was: t.title });
    }
    // English changed in the dashboard and not ticked off as copied yet: the sheet must not put the old English back
    const edited = new Set((await rows('select distinct text_id from english_edits where not copied')).map(r => r.text_id));
    for (const x of M.texts.values()) {
      // titles like "Antiquities of the Jews 1.7.1 (i.e., 1.155)" already carry both referencing systems
      const both = x.title.match(/(\d[\d.:,–-]*)\s*\(i\.\s?e\.,?\s*([\d.:,–-]+)\)\s*$/);
      const refs = both ? [{ system: 'Old', ref: both[1] }, { system: 'New', ref: both[2] }] : [], o = byKey.get(x.key), year = yearOf(x.date);
      if (!o) {
        const id = (await rows('insert into texts (tradition, title, refs, fields, composed_label, composed_year, source_key, title_italics) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
          [x.tradition, x.title, JSON.stringify(refs), x.fields, x.date, year, x.key, JSON.stringify(x.titleIt)]))[0].id;
        textId.set(x.key, id); ch.added.push({ id, title: x.title });
        await syncSections(id, sectionsOf(x.source, x.it));
        continue;
      }
      // the sheet is the master for these; references added in the dashboard are not overwritten
      if (o.left_sheet_at || !same([o.tradition, o.title, o.fields, o.composed_label, o.composed_year, o.title_italics], [x.tradition, x.title, x.fields, x.date, year, x.titleIt]) || (!o.refs.length && refs.length))
        await db.query("update texts set tradition=$2, title=$3, fields=$4, composed_label=$5, composed_year=$6, refs = case when refs = '[]' then $7::jsonb else refs end, title_italics=$8, left_sheet_at=null where id=$1",
          [o.id, x.tradition, x.title, x.fields, x.date, year, JSON.stringify(refs), JSON.stringify(x.titleIt)]);
      if (o.left_sheet_at) ch.back.push({ id: o.id, title: x.title });
      const parts = sectionsOf(x.source, x.it);
      if (edited.has(o.id)) { if (!same((segs.get(o.id) || []).map(s => s.body), parts.map(p => p.body))) ch.kept_edits.push({ id: o.id, title: x.title }); continue; }
      if (await syncSections(o.id, parts)) ch.changed.push({ id: o.id, title: x.title });
    }
    for (const [k, t] of byKey) if (!M.texts.has(k) && !t.left_sheet_at) { ch.gone.push({ id: t.id, title: t.title }); await db.query('update texts set left_sheet_at = now() where id = $1', [t.id]); }

    if (!opts.anyway && !opts.reset) {
      const why = [];
      if (ch.gone.length > Math.max(5, oldTexts.length * .05)) why.push(ch.gone.length + ' texts are missing from the sheet');
      if (ch.fps_gone.length > Math.max(5, oldFps.length * .1)) why.push(ch.fps_gone.length + ' focus points are missing from the sheet');
      if (lost > 5) why.push(lost + ' translated sections would be deleted');
      if (why.length) { const e = new Held(why.join(', and ') + '.'); e.changes = { gone: ch.gone, fps_gone: ch.fps_gone }; throw e; }
    }

    // links between focus points and texts; ones made by hand in the dashboard are not touched
    const want = new Set(), oldLinks = new Map((await rows('select focus_point_id f, text_id t, fields, position, manual from focus_point_texts')).map(l => [l.f + '|' + l.t, l]));
    for (const l of M.links.values()) {
      const f = fpId.get(l.fk), t = textId.get(l.xk), o = oldLinks.get(f + '|' + t);
      want.add(f + '|' + t);
      if (!o || !same([o.fields, o.position], [l.use, l.position])) await db.query('insert into focus_point_texts (focus_point_id, text_id, fields, position, manual) values ($1,$2,$3,$4,false) on conflict (focus_point_id, text_id) do update set fields = excluded.fields, position = excluded.position', [f, t, l.use, l.position]);
    }
    for (const [k, l] of oldLinks) if (!l.manual && !want.has(k)) await db.query('delete from focus_point_texts where focus_point_id = $1 and text_id = $2', [l.f, l.t]);

    // the website's own wording, one text per topic name and per focus point, translated like any text
    const siteRefs = new Set(), siteText = new Map((await rows("select id, site_ref, title from texts where kind = 'site'")).map(t => [t.site_ref, t]));
    const site = async (ref, title, parts) => {
      siteRefs.add(ref);
      const o = siteText.get(ref), id = o ? o.id : (await rows("insert into texts (kind, site_ref, tradition, title) values ('site', $1, 'Website wording', $2) returning id", [ref, title]))[0].id;
      if (o && o.title !== title) await db.query('update texts set title = $2 where id = $1', [id, title]);
      await syncSections(id, parts.filter(([, body]) => body).map(([label, body]) => ({ label, body })));
    };
    for (const name of new Set([...M.topics.values()].map(t => t.name)))
      await site('topic:' + name, 'Topic: ' + name, [['Topic', name], ...[...M.topics.values()].filter(t => t.name === name && t.sub).map(t => ['Subtopic', t.sub])]);
    for (const f of M.fps.values())
      await site('fp:' + fpId.get(f.key), f.topic + ' · ' + f.code + ': ' + f.title, [['Focus point title', f.title], ['Long focus point title', f.long], ...f.sig.map(([t, s]) => ['Significance: ' + t, s])]);
    for (const [ref, t] of siteText) if (!siteRefs.has(ref)) await db.query('delete from texts where id = $1', [t.id]);

    for (const f of M.fps.values()) if (f.legacy) await db.query('update focus_points set legacy = $2 where id = $1', [fpId.get(f.key), f.legacy]);
    const rep = (await rows("select value from settings where key = 'sheet_report'"))[0]?.value;
    if (!rep || !same(rep.items, M.issues)) await db.query("insert into settings (key, value) values ('sheet_report', $1) on conflict (key) do update set value = excluded.value", [{ at: new Date().toISOString(), items: M.issues }]);
    await db.query('commit');
  } catch (e) { await db.query('rollback').catch(() => { }); throw e; }
  return { ...ch, sections: sec, texts: M.texts.size };
}
// texts left alone because they were edited in the dashboard are the same every hour, so they alone are not news
export const anything = c => ['added', 'changed', 'renamed', 'gone', 'back', 'fps_new', 'fps_gone'].some(k => c[k].length);
