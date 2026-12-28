// Prints the shape of the database spreadsheet. Usage: node tools/inspect-xlsx.js
const XLSX = require('../final/xlsx.full.min.js'), fs = require('fs');
const wb = XLSX.read(fs.readFileSync(__dirname + '/../final/IQP_Database (Suha).xlsx'), { type: 'buffer' });
for (const name of wb.SheetNames) {
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '' });
  const filled = rows.filter(r => r['Broad Topic'] && r['Focus Point']);
  const key = r => (r['Antecedent'] || r['Biblical Reference(s)'] || '') + '|' + (r['Source Text'] || '').slice(0, 200);
  const groups = {};
  filled.forEach(r => (groups[key(r)] = groups[key(r)] || new Set()).add(r['Broad Topic'] + ' / ' + r['Focus Point']));
  const multi = Object.entries(groups).filter(([, s]) => s.size > 1);
  const cols = Object.keys(rows[0] || {}).filter(c => !c.startsWith('__EMPTY'));
  console.log(`## ${name}: ${rows.length} rows, ${filled.length} with topic+focus point, ${Object.keys(groups).length} distinct texts, ${multi.length} used in more than one focus point`);
  console.log('   columns:', cols.join(' | '));
  multi.slice(0, 3).forEach(([k, s]) => console.log('   shared:', k.split('|')[0], '->', [...s].join('; ')));
  const st = filled.map(r => String(r['Source Text'] || '')).filter(Boolean);
  console.log(`   source text: ${st.length} filled, longest ${Math.max(0, ...st.map(s => s.length))} chars, avg ${Math.round(st.reduce((a, s) => a + s.length, 0) / (st.length || 1))}`);
}
