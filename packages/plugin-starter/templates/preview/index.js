// @ts-check
// My plugin: a FilePilot plugin.
// A preview of .csv files, in the preview sidebar: return HTML (no scripts).
// FilePilot reloads it every time you save this file.

/** @param {string} s */
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One line of CSV, with "quoted, values". @param {string} line */
function cells(line) {
  /** @type {string[]} */
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted && c === '"' && line[i + 1] === '"') {
      cur += '"';
      i++;
    } else if (c === '"') quoted = !quoted;
    else if (c === ',' && !quoted) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

FilePilotAPI.registerPreview('csv-table', (file) => {
  const all = file.text().split(/\r?\n/).filter(Boolean);
  const rows = all.slice(0, 200).map(cells);
  const more = all.length > rows.length ? `<p class="fp-muted">The first ${rows.length} of ${all.length.toLocaleString('en')} rows</p>` : '';
  return `<div class="fp-table-box"><table>${rows.map((r, i) => `<tr>${r.map((c) => (i === 0 ? `<th>${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join('')}</tr>`).join('')}</table></div>${more}`;
});
