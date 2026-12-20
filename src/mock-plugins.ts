/**
 * A plugin for the browser preview that uses every part FilePilot gives
 * plugins: its own icon, a panel made of the kit, guided settings with a
 * Test, and a command that asks, shows progress and ends with a result.
 * (Development only: the preview loads it instead of real plugins.)
 */

export const KIT_DEMO_ID = 'com.filepilot.kit-demo';

export const KIT_DEMO_ICON =
  'data:image/svg+xml;base64,' +
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c3aed"/><stop offset="1" stop-color="#2563eb"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/><path d="M18 40l10-14 8 10 6-7 6 11z" fill="#fff" opacity=".95"/><circle cx="24" cy="22" r="4" fill="#fff"/></svg>`,
  );

export const KIT_DEMO_MANIFEST = {
  id: KIT_DEMO_ID,
  name: 'Site tools (demo)',
  version: '1.1.0',
  author: 'FilePilot',
  description: 'Shows every part a plugin can use: its own icon, a panel, guided settings with a Test, and a command that asks, shows progress and reports.',
  icon: 'icon.svg',
  entry: 'index.js',
  permissions: ['network'],
  panels: [{ id: 'overview', title: 'Site tools', icon: 'Gauge' }],
  contributes: {
    commands: [{ id: 'optimise', title: 'Optimise pictures…', where: ['file-menu', 'palette'] }],
  },
  tags: ['demo'],
  min_app_version: '0.7.0',
};

export const KIT_DEMO_README = `# Site tools (demo)

A plugin made for the preview: it shows the parts FilePilot gives plugins.

- **Its own icon**, here and in the Plugins view.
- **A panel** in the app's look, light or dark.
- **Settings that guide**: hints, a link to where a token is made, a list filled by the plugin, and **Test settings**.
- **A command** (right-click a file → *Optimise pictures…*) that asks first, shows progress with Stop, and ends with a result window.
`;

export const KIT_DEMO_SCRIPT = String.raw`
const SITES = [
  { value: 'z1', label: 'shop.example.com' },
  { value: 'z2', label: 'blog.example.net' },
];
let cleared = [
  { what: 'Everything', when: '10:42', by: 'Workflow “Deploy shop”' },
  { what: '3 addresses', when: 'Yesterday', by: 'Right-click menu' },
];

FilePilotAPI.registerSetting('token', {
  label: 'API token', type: 'password', required: true, group: 'Account',
  placeholder: 'Paste your token',
  help: 'It needs the permission “Zone → Cache Purge”.',
  link: { label: 'Create a token', url: 'https://example.com/profile/api-tokens' },
});
FilePilotAPI.registerSetting('site', {
  label: 'Site', type: 'select', required: true, group: 'Account',
  options: async () => SITES,
  help: 'The sites your token can reach.',
});
FilePilotAPI.registerSetting('root', {
  label: 'Server folder of the site', group: 'Right-click menu', placeholder: '/var/www/html',
  help: 'Files under it are cleared by their address.',
});
FilePilotAPI.registerSetting('notify', { label: 'Notify me when it is done', type: 'boolean', group: 'Right-click menu', default: true });

FilePilotAPI.registerCheck(async () => {
  const token = await FilePilotAPI.getSetting('token');
  if (!token) return { ok: false, message: 'No API token yet', details: ['Paste a token under Account, then test again.'] };
  return { ok: true, message: 'Connected: the token reaches 2 sites', details: ['shop.example.com — active', 'blog.example.net — active'] };
});

FilePilotAPI.registerPanel('overview', {
  title: 'Site tools',
  icon: 'Gauge',
  render: async () => {
    const chosen = await FilePilotAPI.getSetting('site');
    const site = SITES.find((s) => s.value === chosen) || SITES[0];
    const rows = cleared.map((c) => '<li><span class="fp-tile ok"><i data-icon="CircleCheck"></i></span><div class="fp-item-main"><span class="fp-item-title">' + c.what + '</span><span class="fp-item-sub">' + c.by + '</span></div><span class="fp-muted fp-small">' + c.when + '</span></li>').join('');
    return '' +
      '<div class="fp-card">' +
        '<div class="fp-between"><div class="fp-row nowrap"><span class="fp-tile"><i data-icon="Globe"></i></span><div class="fp-stack" style="gap:0"><h2>' + site.label + '</h2><span class="fp-small fp-muted">Zone z1 · Pro plan</span></div></div><span class="fp-badge ok"><span class="fp-dot ok"></span> Active</span></div>' +
        '<div class="fp-grid"><div class="fp-stat"><span class="fp-stat-value">94%</span><span class="fp-stat-label">Served from cache</span></div><div class="fp-stat"><span class="fp-stat-value">1.2 GB</span><span class="fp-stat-label">Saved today</span></div></div>' +
        '<div class="fp-row"><button class="primary" data-action="purge-all" data-confirm="Clear everything Cloudflare keeps for ' + site.label + '? Visitors get fresh files; the first visits are slower." data-confirm-label="Clear everything"><i data-icon="RefreshCw"></i> Clear everything</button><button class="quiet" data-action="refresh"><i data-icon="RefreshCw"></i> Refresh</button></div>' +
      '</div>' +
      '<div class="fp-notice info"><i data-icon="Info"></i><div>Right-click files on your server → <b>Clear cache for these files</b> clears only their addresses.</div></div>' +
      '<div class="fp-card"><h3>Clear chosen addresses</h3><div class="fp-field"><label>Addresses, one per line</label><textarea name="urls" placeholder="https://shop.example.com/css/site.css"></textarea><span class="fp-hint">Up to 30 at a time.</span></div><div class="fp-row"><button data-action="purge-urls"><i data-icon="Send"></i> Clear these</button></div></div>' +
      '<h3>Last clears</h3>' +
      (cleared.length ? '<ul class="fp-list">' + rows + '</ul>' : '<div class="fp-empty"><i data-icon="Inbox"></i><h2>Nothing cleared yet</h2><p>Clears from workflows and the right-click menu show here.</p></div>');
  },
  onAction: async (action, values) => {
    if (action === 'purge-all') cleared.unshift({ what: 'Everything', when: 'Just now', by: 'This panel' });
    if (action === 'purge-urls') {
      const n = String(values.urls || '').split(/\n/).filter((u) => u.trim()).length;
      if (!n) return false;
      cleared.unshift({ what: n + ' address' + (n === 1 ? '' : 'es'), when: 'Just now', by: 'This panel' });
    }
    await new Promise((r) => setTimeout(r, 700));
  },
});

FilePilotAPI.registerCommand('optimise', async (ctx) => {
  const answer = await ctx.ask({
    title: 'Optimise pictures',
    message: ctx.files.length + ' picture' + (ctx.files.length === 1 ? '' : 's') + ' chosen. Copies are saved next to them; the originals are not changed.',
    submit: 'Optimise',
    remember: 'optimise',
    fields: [
      { key: 'preset', label: 'Size', type: 'select', default: 'web', options: [{ value: 'web', label: 'Web (1600 px)' }, { value: 'thumb', label: 'Thumbnail (400 px)' }, { value: 'custom', label: 'Your own size' }] },
      { key: 'width', label: 'Width (px)', type: 'number', default: 1600, min: 16, max: 10000 },
      { key: 'quality', label: 'Quality', type: 'number', default: 82, min: 1, max: 100 },
      { key: 'format', label: 'Save as', type: 'select', default: 'webp', options: [{ value: 'webp', label: 'WebP (smallest)' }, { value: 'jpeg', label: 'JPEG' }] },
      { key: 'meta', label: 'Keep camera details (EXIF)', type: 'toggle' },
    ],
  });
  if (!answer) return;
  const names = ctx.files.length ? ctx.files.map((f) => f.name) : ['hero.jpg', 'team.png', 'product-1.jpg', 'product-2.jpg', 'logo.png'];
  const details = [];
  for (let i = 0; i < names.length; i++) {
    if (!(await ctx.progress(i, names.length, names[i]))) break;
    await new Promise((r) => setTimeout(r, 450));
    details.push(i === 3 ? { text: names[i] + ': not a picture FilePilot can read', status: 'error' } : { text: names[i] + ' → ' + names[i].replace(/\.\w+$/, '-small.' + answer.format) + '  (−7' + i + '%)', status: 'ok' });
  }
  return {
    title: 'Pictures optimised',
    status: details.some((d) => d.status === 'error') ? 'warn' : 'ok',
    message: 'The copies are next to the originals.',
    stats: [{ label: 'Pictures', value: details.filter((d) => d.status === 'ok').length + ' of ' + names.length }, { label: 'Before → after', value: '8.4 → 2.1 MB' }, { label: 'Smaller by', value: '75%' }],
    details,
    link: { label: 'About WebP', url: 'https://developers.google.com/speed/webp' },
  };
});
`;
