// @ts-check
// My plugin: a FilePilot plugin.
// FilePilot reloads it every time you save this file (Plugins in the sidebar → ⋯ → Load a plugin folder…).
// The API: FilePilotAPI (types in filepilot-plugin-types; guide: Plugins → ⋯ → Plugin guide).

// A workflow step (listed in manifest.json under contributes.steps).
// params.file is the place chosen in the step: { path, server }.
FilePilotAPI.registerStep('count-lines', async (params, ctx) => {
  const text = await ctx.readText(params.file.path);
  const lines = text.split('\n').length;
  await ctx.log(`${params.file.path} has ${lines} lines`);
  return `${lines} lines`;
});

// A command in the right-click menu of .txt and .md files, the command palette and the toolbar.
FilePilotAPI.registerCommand('word-count', async (ctx) => {
  let words = 0;
  /** @type {string[]} */
  const details = [];
  for (const [i, file] of ctx.files.entries()) {
    // A card with a bar and Stop while it works; false once Stop is pressed.
    if (!(await ctx.progress(i, ctx.files.length, file.name))) break;
    const n = (await ctx.readText(file.path)).split(/\s+/).filter(Boolean).length;
    words += n;
    details.push(`${file.name}: ${n} words`);
  }
  // One file: a short notice. Several: a result window with the figures and a line each.
  if (ctx.files.length === 1) return `${words} words in ${ctx.files[0].name}`;
  return {
    title: 'Words counted',
    stats: [
      { label: 'Words', value: words },
      { label: 'Files', value: details.length },
    ],
    details,
  };
});

// A preview of .csv files: return HTML (no scripts; it is shown in the preview sidebar).
FilePilotAPI.registerPreview('csv-table', (file) => {
  const rows = file.text().split(/\r?\n/).filter(Boolean).slice(0, 50);
  /** @param {string} s */
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  /** @param {string} row @param {string} tag */
  const cells = (row, tag) => row.split(',').map((c) => `<${tag}>${esc(c)}</${tag}>`).join('');
  return `<table>${rows.map((r, i) => `<tr>${cells(r, i === 0 ? 'th' : 'td')}</tr>`).join('')}</table>`;
});
