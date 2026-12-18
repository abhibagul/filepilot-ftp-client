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
  for (const file of ctx.files) {
    const text = await ctx.readText(file.path);
    words += text.split(/\s+/).filter(Boolean).length;
  }
  return `${words} words in ${ctx.files.length} file(s)`;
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
