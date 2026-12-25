// Pictures of your panels without FilePilot: preview/<panel>.html shows each panel as FilePilot draws it
// (the same look and parts, from scripts/kit.js), in the side bar's width and a tab's, dark and light.
// Open the files in a browser; clicking shows what onAction would get. Usage: npm run preview
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadPlugin } from '../test/harness.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const panels = manifest.panels ?? [];
if (!panels.length) {
  console.log('This plugin has no panels (manifest.json "panels"): nothing to preview.');
  process.exit(0);
}
await mkdir(join(root, 'preview'), { recursive: true });

// What the panels are drawn with: the harness's options (settings, storage, files…, see test/harness.mjs),
// e.g. { storage: { notes: [{ id: '1', title: 'Backups', text: '…', at: Date.now() }] } }.
const OPTIONS = {};
// A tab's state, for panels opened with ctx.openTab: { note: { id: '1' } }.
const STATES = {};
const json = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

for (const panel of panels) {
  const plugin = await loadPlugin(OPTIONS);
  let html;
  try {
    html = await plugin.renderPanel(panel.id, STATES[panel.id] ? { state: STATES[panel.id] } : undefined);
  } catch (err) {
    console.log(`✖ ${panel.id}: ${err.message}${panel.tabOnly ? ' (a tab: give its state in STATES in scripts/preview.mjs)' : ''}`);
    continue;
  }
  const drawn = { html, grids: plugin.record.grids, ...plugin.record.parts };
  const frame = (theme, width) => `<figure><figcaption>${theme === 'dark' ? 'Dark' : 'Light'} · ${width === 300 ? 'side bar' : 'tab'}</figcaption><div class="panel" data-theme="${theme}" style="width:${width}px"></div></figure>`;
  const page = `<!doctype html>
<meta charset="utf-8">
<title>${panel.title} · ${manifest.name}</title>
<style>
  body { margin: 0; padding: 24px; background: #e6edeb; font: 13px Inter, system-ui, sans-serif; color: #1c2d38; }
  h1 { font-size: 16px; margin: 0 0 4px; } p { margin: 0 0 18px; color: #46565f; }
  .row { display: flex; gap: 24px; align-items: flex-start; flex-wrap: wrap; margin-bottom: 24px; }
  figure { margin: 0; } figcaption { font-size: 11px; font-weight: 600; color: #56676f; margin-bottom: 6px; text-transform: uppercase; letter-spacing: .05em; }
  .panel { min-height: 120px; max-height: 720px; overflow: auto; border-radius: 10px; box-shadow: 0 0 0 1px rgba(0,0,0,.12), 0 8px 24px rgba(0,0,0,.12); }
  #said { position: fixed; left: 24px; right: 24px; bottom: 16px; margin: 0; padding: 8px 12px; border-radius: 8px; background: #091f2b; color: #e8f0f2; font: 12px 'Fira Code', ui-monospace, monospace; white-space: pre-wrap; }
</style>
<h1>${panel.title}</h1>
<p>${manifest.name} · drawn by FilePilot’s plugin kit · ${new Date().toLocaleString()}</p>
<div class="row">${frame('dark', 300)}${frame('dark', 900)}</div>
<div class="row">${frame('light', 300)}${frame('light', 900)}</div>
<pre id="said">Click in a panel: what onAction would get shows here.</pre>
<script src="../scripts/kit.js"></script>
<script>
  const drawn = ${json(drawn)};
  for (const el of document.querySelectorAll('.panel'))
    FilePilotKit.showPanel(el, drawn, { theme: el.dataset.theme, accent: ${json(manifest.accent ?? null)}, onAction: (a, v) => (document.getElementById('said').textContent = 'onAction(' + JSON.stringify(a) + ', ' + JSON.stringify(v) + ')') });
</script>
`;
  const file = join(root, 'preview', `${panel.id}.html`);
  await writeFile(file, page);
  console.log(`✔ ${panel.id} → preview/${panel.id}.html`);
  for (const w of plugin.record.warnings ?? []) console.log(`  ! ${w}`);
}
