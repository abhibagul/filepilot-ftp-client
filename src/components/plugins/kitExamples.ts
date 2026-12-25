/**
 * The plugin kit's gallery: every part and API, with a live example, its options to try, the code to copy and
 * what each attribute does. KitGallery draws these; KitPreview draws each example as a real panel would.
 */
import type { PanelData } from './parts';

export type KitGroup = 'Customizing' | 'Basics' | 'Overlays' | 'Data' | 'Inputs and content' | 'APIs';
type Opts = Record<string, boolean>;

export interface KitEntry {
  id: string;
  group: KitGroup;
  title: string;
  /** New in FilePilot 0.9.1. */
  isNew?: boolean;
  text: string;
  /** Switches to try its options. */
  options?: { key: string; label: string; on?: boolean }[];
  html?: (o: Opts) => string;
  data?: (o: Opts) => PanelData;
  height?: number;
  js: (o: Opts) => string;
  attrs?: [string, string][];
  /** For APIs: buttons that show FilePilot's real dialog. */
  tryIt?: { label: string; run: 'confirm' | 'toast' | 'pick' | 'form' }[];
  /** A page of its own (the theme designer). */
  custom?: 'theme';
}

const panelJs = (html: string, more = '', action = "  onAction: async (action, values, ctx) => {\n    // action and values as shown under the example\n  },") =>
  `FilePilotAPI.registerPanel('main', {\n  title: 'My panel',\n  render: () => ${more ? `({\n    html: \`${html}\`,\n${more}\n  })` : `\`${html}\``},\n${action}\n});`;

const rows = Array.from({ length: 12480 }, (_, i) => ({ id: `session:${(0x8f2a00 + i).toString(16)}`, label: `session:${(0x8f2a00 + i).toString(16)}`, right: `${30 - (i % 30)}m`, tone: i % 23 === 0 ? 'warn' : undefined }));
const times = Array.from({ length: 36 }, (_, i) => `14:${String(i).padStart(2, '0')}`);
/** The tree example's nodes, with buttons on each when asked. */
const withActions = (on: boolean, nodes: unknown[]) => (on ? { nodes, actions: [{ id: 'refresh', icon: 'RefreshCw', label: 'Load again' }, { id: 'remove', icon: 'Trash2', label: 'Remove' }] } : nodes);
const rowsWithCells = rows.map((r, i) => ({ ...r, right: undefined, cells: { type: i % 5 === 0 ? 'hash' : 'string', ttl: r.right } }));
const reads = times.map((_, i) => Math.round(60 + 25 * Math.sin(i / 4) + (i % 4) * 4));
const writes = times.map((_, i) => Math.round(35 + 15 * Math.cos(i / 5)));

export const KIT: KitEntry[] = [
  // ── Customizing ──
  {
    id: 'theme',
    group: 'Customizing',
    title: 'Theme',
    isNew: true,
    custom: 'theme',
    text: 'Every part reads a few tokens: your colour, corners, density, fonts, the charts’ colours. Set them for your whole panel in a <style> of its HTML, or for one part on its element. Change them here and copy the style.',
    js: () => '',
  },
  {
    id: 'density',
    group: 'Customizing',
    title: 'Density',
    isNew: true,
    text: 'fp-compact fits more in the side bar; fp-comfortable gives a tab room. On your panel’s first element it sets the whole panel (its padding too); on any element, just that part.',
    options: [
      { key: 'compact', label: 'Compact', on: true },
      { key: 'comfortable', label: 'Comfortable' },
    ],
    html: (o) =>
      `<div class="${o.compact ? 'fp-compact' : o.comfortable ? 'fp-comfortable' : ''} fp-stack"><div class="fp-row"><button class="primary" data-action="save">Save</button><button data-action="test">Test</button><input name="q" placeholder="Find" style="width:140px"></div><fp-tree data-tree="t" data-open="a"></fp-tree></div>`,
    data: () => ({ trees: { t: [{ id: 'a', label: 'shop', icon: 'Database', children: [{ id: 'b', label: 'orders', icon: 'Table', count: '4,812' }, { id: 'c', label: 'customers', icon: 'Table', count: 318 }] }] } }),
    height: 200,
    js: (o) => `render: () => \`<div class="${o.compact ? 'fp-compact' : o.comfortable ? 'fp-comfortable' : ''}">…your panel…</div>\`,`,
    attrs: [
      ['class="fp-compact"', 'Smaller controls and rows, less padding'],
      ['class="fp-comfortable"', 'Bigger controls and rows, more room'],
      ['--fp-control-h, --fp-row-h, --fp-pad, --fp-gap, --fp-font-size', 'What they set; set them yourself for anything between'],
    ],
  },

  // ── Basics ──
  {
    id: 'buttons',
    group: 'Basics',
    title: 'Buttons',
    text: 'A plain <button> already looks like FilePilot’s. Classes give the other kinds and sizes; data-action sends the click to onAction, data-confirm asks first, and a button turns into a spinner while its action runs.',
    html: () =>
      `<div class="fp-row"><button class="primary" data-action="save">Save</button><button data-action="test">Test</button><button class="quiet" data-action="cancel">Cancel</button><button class="danger" data-action="remove" data-confirm="Remove it?">Remove</button><button class="small icon" data-action="refresh" aria-label="Refresh"><i data-icon="RefreshCw"></i></button></div>`,
    js: () => panelJs('<button class="primary" data-action="save">Save</button>'),
    attrs: [
      ['class="primary | danger | quiet | small | icon | wide"', 'Its kind and size'],
      ['data-action="save"', 'onAction("save", values)'],
      ['data-confirm="Remove it?"', 'FilePilot asks first, in its own dialog'],
      ['data-shortcut="ctrl+s"', 'That key presses it'],
      ['data-while-busy', 'Shown, and clickable, only while another action runs (a Stop button)'],
    ],
  },
  {
    id: 'fields',
    group: 'Basics',
    title: 'Fields',
    text: 'Inputs, selects and text areas in FilePilot’s look. Every named field reaches onAction in values, by its name.',
    html: () =>
      `<div class="fp-stack"><label class="fp-field"><span>Host</span><input name="host" placeholder="cache.example.com"><span class="fp-hint">Its address or name</span></label><label class="fp-field"><span>Kind</span><select name="kind"><option>Redis</option><option>Valkey</option></select></label><label class="fp-check"><input type="checkbox" name="tls" checked> TLS</label><button class="primary" data-action="save">Save</button></div>`,
    js: () => panelJs('<label class="fp-field"><span>Host</span><input name="host"></label>'),
    attrs: [
      ['.fp-field > label|span + input + .fp-hint', 'A field with its label above and a hint under it'],
      ['label.fp-check', 'A checkbox with its words'],
      ['data-submit="run"', 'Enter in a text box (Ctrl+Enter in a text area) runs that action'],
      ['data-autofocus', 'The field the keys go to when the panel is drawn'],
    ],
  },
  {
    id: 'cards',
    group: 'Basics',
    title: 'Cards, tiles and figures',
    text: 'Cards hold a part of a panel; tiles put an icon on a soft colour; figures show a number with its label, with a sparkline if you like.',
    html: () =>
      `<div class="fp-grid"><div class="fp-stat"><span class="fp-stat-value">99.62%</span><span class="fp-stat-label">Up, 30 days</span></div><div class="fp-stat"><span class="fp-stat-value">1.4 s <fp-spark values="3,4,5,7,9,8,10,9,11,12" tone="warn"></fp-spark></span><span class="fp-stat-label">Median now</span></div></div><div class="fp-card"><div class="fp-card-title"><span class="fp-tile ok"><i data-icon="CircleCheck"></i></span>All checks pass</div><p class="fp-muted">7 checks, every 5 minutes.</p></div>`,
    js: () => panelJs('<div class="fp-stat"><span class="fp-stat-value">99.62%</span><span class="fp-stat-label">Up</span></div>'),
    attrs: [
      ['.fp-card, .fp-card-title', 'A card and its heading row (.fp-card.flat: on the panel’s colour)'],
      ['.fp-tile ok | warn | error | info', 'An icon on a soft coloured square'],
      ['.fp-stat, .fp-stat-value, .fp-stat-label', 'A figure with its label'],
      ['<fp-spark values="3,4,9" tone="warn">', 'A small line of recent values (0.9.1)'],
    ],
  },
  {
    id: 'lists',
    group: 'Basics',
    title: 'Lists and tables',
    text: 'A list in a box, a row each, with rows you click; tables in a box that scrolls sideways when narrow. For thousands of rows use the long list; for editing, the spreadsheet.',
    html: () =>
      `<ul class="fp-list"><li><button class="fp-item" data-action="open:shop"><span class="fp-tile ok"><i data-icon="Globe"></i></span><span class="fp-item-main"><span class="fp-item-title">shop.example.com</span><span class="fp-item-sub">182 ms · every 5 minutes</span></span><i data-icon="ChevronRight" class="fp-chevron"></i></button></li><li><button class="fp-item" data-action="open:mail"><span class="fp-tile error"><i data-icon="Mail"></i></span><span class="fp-item-main"><span class="fp-item-title">mail.example.com</span><span class="fp-item-sub">Down for 4 minutes</span></span><i data-icon="ChevronRight" class="fp-chevron"></i></button></li></ul>`,
    js: () => panelJs('<ul class="fp-list"><li><button class="fp-item" data-action="open:shop">…</button></li></ul>'),
    attrs: [
      ['ul.fp-list > li', 'A list in a box'],
      ['li > button.fp-item', 'A whole row you click'],
      ['.fp-item-main, .fp-item-title, .fp-item-sub', 'Its words'],
      ['.fp-table-box > table, td.num', 'A table that scrolls sideways; figures aligned right'],
    ],
  },
  {
    id: 'badges',
    group: 'Basics',
    title: 'Badges, dots and notices',
    text: 'Small coloured labels, status lights, and notices with an icon.',
    html: () =>
      `<div class="fp-row"><span class="fp-badge ok">Up</span><span class="fp-badge warn">Slow</span><span class="fp-badge error">Down</span><span class="fp-badge info">New</span><span class="fp-dot ok"></span><span class="fp-dot warn"></span><span class="fp-dot error"></span></div><div class="fp-notice warn"><i data-icon="TriangleAlert"></i><span>status.example.com answers slowly: 1.4 s.</span></div><div class="fp-error"><i data-icon="CircleX"></i><div><b>Couldn’t reach cache.example.com</b><div class="fp-muted fp-mono">Connection refused (port 6380)</div></div></div>`,
    js: () => panelJs('<span class="fp-badge warn">Slow</span>'),
    attrs: [
      ['.fp-badge ok | warn | error | info', 'A small coloured label'],
      ['.fp-dot …', 'A status light'],
      ['.fp-notice …', 'A notice: an icon (its first child) and text'],
      ['.fp-error', 'A failure card: an icon, what failed, why (0.9.1)'],
      ['.fp-empty', 'Nothing yet: an icon, a heading, a sentence, a button'],
    ],
  },
  {
    id: 'tabs',
    group: 'Basics',
    title: 'Tabs',
    isNew: true,
    text: 'A row of tabs inside a panel. With data-close, a tab gets a ✕ that runs that action (inner tabs that close, as in Database and MongoDB explorer).',
    html: () => `<div class="fp-tabs"><button data-action="tab:orders" aria-selected="true" data-close="close:orders">orders</button><button data-action="tab:customers" data-close="close:customers">customers</button><button data-action="tab:schema">Schema</button></div>`,
    js: () => panelJs('<div class="fp-tabs"><button data-action="tab:orders" aria-selected="true" data-close="close:orders">orders</button></div>'),
    attrs: [
      ['.fp-tabs > button[aria-selected]', 'A tab (data-action to switch)'],
      ['data-close="close:orders"', 'A ✕ on it that runs that action (0.9.1)'],
    ],
  },
  {
    id: 'timeline',
    group: 'Basics',
    title: 'Timeline',
    isNew: true,
    text: 'What happened, newest first: deploys, restarts, failures (as Docker’s and Git’s histories draw them).',
    html: () =>
      `<ol class="fp-timeline"><li data-tone="ok"><time>14:02</time><b>Deployed 2.4.0</b><span>by ada</span></li><li data-tone="error"><time>13:40</time><b>Health check failed</b><span>HTTP 502 for 3 minutes</span></li><li><time>12:10</time><b>Restarted</b><span>docker compose up -d</span></li></ol>`,
    js: () => panelJs('<ol class="fp-timeline"><li data-tone="ok"><time>14:02</time><b>Deployed</b><span>by ada</span></li></ol>'),
    attrs: [['ol.fp-timeline > li[data-tone]', 'An entry: <time>, <b> what, <span> more; tone ok, warn, error, info']],
  },
  {
    id: 'props',
    group: 'Basics',
    title: 'Properties',
    isNew: true,
    text: 'Labels and values in two columns; data-copy puts a copy button beside a value.',
    html: () =>
      `<dl class="fp-props"><dt>Address</dt><dd data-copy>https://status.example.com/health</dd><dt>Status</dt><dd><span class="fp-badge warn">Slow</span></dd><dt>Checked</dt><dd>every 5 minutes, from Frankfurt</dd><dt>Last answer</dt><dd class="fp-mono">HTTP 200 · 1,384 ms</dd></dl>`,
    js: () => panelJs('<dl class="fp-props"><dt>Address</dt><dd data-copy>https://…</dd></dl>'),
    attrs: [
      ['dl.fp-props > dt + dd', 'A label and its value'],
      ['[data-copy] / [data-copy="text"]', 'A copy button after it: its text, or the attribute’s'],
    ],
  },

  // ── Overlays ──
  {
    id: 'dialog',
    group: 'Overlays',
    title: 'Dialog',
    isNew: true,
    text: 'A dialog over the panel, the rest dimmed, shown while it has open: you decide when, in render(). Escape, the ✕ and a click outside run data-close. Its fields check themselves before the primary button’s action.',
    options: [
      { key: 'wide', label: 'Large' },
      { key: 'drawer', label: 'A drawer from the side' },
      { key: 'stay', label: 'A click outside keeps it' },
    ],
    html: (o) =>
      `<p>A panel behind the dialog</p><div class="fp-card">Row</div><div class="fp-card">Row</div><fp-dialog heading="Add a check" open data-close="cancel"${o.wide ? ' data-size="lg"' : ''}${o.drawer ? ' data-placement="right"' : ''}${o.stay ? ' data-no-dismiss' : ''}><label class="fp-field"><span>Address</span><input name="url" type="url" data-required placeholder="https://status.example.com"></label><label class="fp-field"><span>Every (minutes)</span><input name="every" data-min="1" data-max="1440" value="5"></label><footer><button class="quiet" data-action="cancel">Cancel</button><button class="primary" data-action="add">Add check</button></footer></fp-dialog>`,
    height: 320,
    js: (o) =>
      `let adding = false;\nFilePilotAPI.registerPanel('main', {\n  title: 'Checks',\n  render: () => \`…\${adding ? \`<fp-dialog heading="Add a check" open data-close="cancel"${o.wide ? ' data-size="lg"' : ''}${o.drawer ? ' data-placement="right"' : ''}${o.stay ? ' data-no-dismiss' : ''}>\n    <label class="fp-field"><span>Address</span><input name="url" type="url" data-required></label>\n    <footer><button class="quiet" data-action="cancel">Cancel</button><button class="primary" data-action="add">Add check</button></footer>\n  </fp-dialog>\` : ''}\`,\n  onAction: async (action, values) => {\n    if (action === 'new') adding = true;\n    if (action === 'cancel') adding = false;\n    if (action === 'add') { await save(values.url); adding = false; return { toast: { text: 'Check added', tone: 'ok' } }; }\n  },\n});`,
    attrs: [
      ['<fp-dialog heading open>', 'Shown while it has open'],
      ['data-close="cancel"', 'Escape, ✕ and a click outside run this action'],
      ['data-size="sm | md | lg | full"', 'Its width (md at first)'],
      ['data-placement="right"', 'A drawer from the side, the panel’s full height'],
      ['data-no-dismiss', 'A click outside does not close it (Escape and ✕ still do)'],
      ['<footer>', 'Its buttons, at the end'],
    ],
  },
  {
    id: 'confirm',
    group: 'Overlays',
    title: 'Confirm',
    isNew: true,
    text: 'FilePilot’s own question, from anywhere in your plugin (a panel, a timer, an event), saying which plugin asks. data-confirm on a button does the same for one click.',
    js: () =>
      "const { ok, checked } = await FilePilotAPI.ui.confirm({\n  title: 'Remove status.example.com?',\n  text: 'Its 30 days of history go too.',\n  danger: true,\n  confirmLabel: 'Remove',\n  checkbox: 'Remove its alerts as well',\n});",
    tryIt: [{ label: 'Show it', run: 'confirm' }],
    attrs: [
      ['title, text', 'The question and what it means'],
      ['danger, confirmLabel, cancelLabel', 'A red button, and the buttons’ words'],
      ['checkbox', 'A box to tick; its answer is checked'],
    ],
  },
  {
    id: 'toast',
    group: 'Overlays',
    title: 'Toast',
    isNew: true,
    text: 'A message in FilePilot’s corner with your plugin’s name: return { toast } from onAction, or call FilePilotAPI.ui.toast from anywhere; it resolves with the button chosen.',
    js: () =>
      "// After an action:\nreturn { toast: { text: 'Check added', tone: 'ok' } };\n\n// Anywhere:\nconst choice = await FilePilotAPI.ui.toast({\n  title: 'mail.example.com is down', text: 'No answer for 4 minutes.', tone: 'error',\n  actions: [{ id: 'open', label: 'Open it' }, { id: 'mute', label: 'Mute an hour' }],\n});",
    tryIt: [{ label: 'Show one', run: 'toast' }],
    attrs: [
      ['title, text', 'A bold line, and the message'],
      ['tone', 'ok, info, warn or error'],
      ['actions: [{ id, label }]', 'Up to 3 buttons; ui.toast resolves with the id chosen (null when it goes)'],
      ['seconds', 'How long it stays (0: until closed)'],
    ],
  },
  {
    id: 'menu',
    group: 'Overlays',
    title: 'Menu',
    isNew: true,
    text: 'A menu under its button, with icons, keys, ticks, separators, a danger item and submenus. Arrow keys move, Escape closes.',
    html: () =>
      `<div class="fp-row"><button data-menu="new"><i data-icon="Plus"></i> New <i data-icon="ChevronDown"></i></button></div><fp-menu id="new"><button data-action="add:web" data-icon="Globe" data-key="N">Website check</button><button data-action="add:port" data-icon="Server">Server port</button><button data-action="alert" aria-checked="true">Alert me when slow</button><hr><fp-menu label="From a template" data-icon="Layers"><button data-action="t:shop">Shop: 5 checks</button><button data-action="t:api">API: 3 checks</button></fp-menu><button class="danger" data-action="remove" data-icon="Trash2">Remove…</button></fp-menu>`,
    height: 240,
    js: () => panelJs('<button data-menu="new">New</button>\n<fp-menu id="new">\n  <button data-action="add:web" data-icon="Globe" data-key="N">Website check</button>\n  <hr><fp-menu label="From a template">…</fp-menu>\n</fp-menu>'),
    attrs: [
      ['<button data-menu="id">', 'Opens the <fp-menu id> under it'],
      ['<fp-menu id> > button[data-action]', 'An item'],
      ['data-icon, data-key, aria-checked, class="danger"', 'Its icon, its key, a tick, red'],
      ['<hr>, <fp-menu label>', 'A separator, a submenu'],
    ],
  },
  {
    id: 'context',
    group: 'Overlays',
    title: 'Right-click menu',
    isNew: true,
    text: 'The same menu at the pointer when something is right-clicked (or the menu key pressed); the action gets values.context, the element’s data-context.',
    html: () =>
      `<p class="fp-muted">Right-click a row</p><div class="fp-table-box"><table><tr data-context-menu="row" data-context="status"><td>status.example.com</td><td class="num">1.4 s</td></tr><tr data-context-menu="row" data-context="shop"><td>shop.example.com</td><td class="num">182 ms</td></tr></table></div><fp-menu id="row"><button data-action="check" data-icon="RefreshCw">Check now</button><button data-action="copy" data-icon="Copy">Copy the address</button><hr><button class="danger" data-action="remove" data-icon="Trash2">Remove…</button></fp-menu>`,
    height: 200,
    js: () => panelJs('<tr data-context-menu="row" data-context="status">…</tr>\n<fp-menu id="row"><button data-action="remove">Remove…</button></fp-menu>', '', "  onAction: async (action, values) => {\n    if (action === 'remove') remove(values.context); // 'status'\n  },"),
    attrs: [
      ['data-context-menu="id"', 'Right-click opens that menu'],
      ['data-context="status"', 'values.context for its actions'],
    ],
  },
  {
    id: 'popover',
    group: 'Overlays',
    title: 'Popover',
    isNew: true,
    text: 'A small form under its button; an action in it closes it (unless data-keep-open).',
    html: () =>
      `<div class="fp-row"><button data-popover="filters"><i data-icon="Filter"></i> Filter</button></div><fp-popover id="filters"><b>Show</b><label class="fp-check"><input type="checkbox" name="down" checked> Down</label><label class="fp-check"><input type="checkbox" name="slow" checked> Slow</label><label class="fp-check"><input type="checkbox" name="up"> Up</label><footer><button class="primary small" data-action="filter">Apply</button></footer></fp-popover>`,
    height: 220,
    js: () => panelJs('<button data-popover="filters">Filter</button>\n<fp-popover id="filters">…fields… <button class="primary" data-action="filter">Apply</button></fp-popover>'),
    attrs: [
      ['<button data-popover="id">', 'Opens the <fp-popover id> under it'],
      ['data-keep-open', 'On a button inside: its action leaves it open'],
    ],
  },

  // ── Data ──
  {
    id: 'tree',
    group: 'Data',
    title: 'Tree',
    isNew: true,
    text: 'Folders, databases, anything nested. FilePilot draws it, keeps what is open and chosen between redraws, and asks your plugin for children only when a node is opened.',
    options: [
      { key: 'checks', label: 'Checkboxes', on: true },
      { key: 'find', label: 'A filter box' },
      { key: 'later', label: 'Children given later', on: true },
      { key: 'lines', label: 'Guide lines' },
      { key: 'buttons', label: 'Buttons on nodes' },
    ],
    html: (o) => `<fp-tree data-tree="site" data-action="open"${o.checks ? ' data-checkboxes' : ''}${o.find ? ' data-find="Filter"' : ''}${o.lines ? ' data-lines' : ''} data-open="site,public"></fp-tree>`,
    data: (o) => ({
      trees: {
        site: withActions(o.buttons, [
          {
            id: 'site',
            label: 'site',
            icon: 'Folder',
            children: [
              { id: 'public', label: 'public', icon: 'Folder', count: 214, children: [{ id: 'index.php', label: 'index.php', icon: 'FileCode' }, { id: 'assets', label: 'assets', icon: 'Folder', count: 188, children: o.later ? 'later' : [{ id: 'app.css', label: 'app.css' }] }] },
              { id: 'storage', label: 'storage', icon: 'Folder', count: '1,024', children: o.later ? 'later' : [] },
              { id: 'vendor', label: 'vendor', icon: 'Folder', count: '9,310', badge: 'big', tone: 'warn', children: o.later ? 'later' : [] },
            ],
          },
        ]),
      },
    }),
    height: 230,
    js: (o) =>
      `FilePilotAPI.registerPanel('files', {\n  title: 'Files',\n  render: () => ({\n    html: '<fp-tree data-tree="site" data-action="open"${o.checks ? ' data-checkboxes' : ''}${o.find ? ' data-find="Filter"' : ''}${o.lines ? ' data-lines' : ''}></fp-tree>',\n    trees: { site: ${o.buttons ? '{ nodes: ' : ''}[{ id: 'site', label: 'site', icon: 'Folder', children: ${o.later ? "'later'" : '[…]'} }]${o.buttons ? ", actions: [{ id: 'copy', icon: 'Copy', label: 'Copy the name' }] }" : ''} },\n  }),\n  onAction: async (action, values) => {\n    // 'open:index.php' when chosen${o.later ? "; 'tree-open:site' when opened (give its children in the next render)" : ''}${o.checks ? '\n    // values.site: the ticked ids' : ''}${o.buttons ? "\n    // 'copy:<node id>' from a node's button" : ''}\n  },\n});`,
    attrs: [
      ['<fp-tree data-tree="id">', 'Draws render()’s trees[id]'],
      ['nodes: { id, label, icon, count, sub, tone, children, checked }', 'children: [...] or \'later\''],
      ['data-action="open"', 'Choosing a node runs open:<its id>'],
      ['data-checkboxes', 'A box on each node; values[<tree id>] = the ticked ids'],
      ['data-find="Filter"', 'A filter box above it'],
      ['data-open="a,b"', 'Nodes open at first'],
      ['tree-open:<id> (values.tree)', 'A node with children \'later\' was opened'],
      ['{ nodes, actions: [{ id, icon, label }] }', 'Buttons on every node (a node’s own actions too): <id>:<node id>'],
      ['node badge, tone, badgeColor: "#rrggbb"', 'A small label after it; in its tone, or filled with a colour of your own'],
      ['data-folders="toggle"', 'A click on a node with children opens or closes it; only the others run the action'],
      ['selected="id"', 'The node chosen; a new one from your render is chosen again'],
      ['data-lines, data-indent="20"', 'Guide lines; how far each level goes in'],
      ['data-row-menu="menu"', 'A right-click on a node opens that <fp-menu> (values.context = its id)'],
    ],
  },
  {
    id: 'list',
    group: 'Data',
    title: 'Long list',
    isNew: true,
    text: 'Thousands of rows, smooth: only those on screen are drawn. Give them all, or a page at a time with total and data-more (asked for as the end comes near).',
    options: [
      { key: 'columns', label: 'Columns', on: true },
      { key: 'multiple', label: 'Choose several' },
      { key: 'buttons', label: 'Buttons on rows' },
    ],
    html: (o) => `<fp-list data-list="keys" data-action="pick"${o.multiple ? ' data-multiple' : ''} style="height:220px"></fp-list>`,
    data: (o) => ({
      lists: {
        keys: {
          rows: o.columns ? rowsWithCells : rows,
          selected: rows[3].id,
          columns: o.columns ? [{ key: 'name', title: 'Key' }, { key: 'type', title: 'Type', width: 80 }, { key: 'ttl', title: 'Expires in', align: 'right', width: 100 }] : undefined,
          actions: o.buttons ? [{ id: 'copy', icon: 'Copy', label: 'Copy the name' }, { id: 'delete', icon: 'Trash2', label: 'Delete' }] : undefined,
        },
      },
    }),
    js: (o) =>
      `FilePilotAPI.registerPanel('keys', {\n  title: 'Keys',\n  render: () => ({\n    html: '<fp-list data-list="keys" data-action="pick" data-more="more"${o.multiple ? ' data-multiple' : ''}></fp-list>',\n    lists: { keys: { rows: loaded, total: 12480${o.columns ? ",\n      columns: [{ key: 'name', title: 'Key' }, { key: 'type', title: 'Type', width: 80 }, { key: 'ttl', title: 'Expires in', align: 'right', width: 100 }]" : ''}${o.buttons ? ",\n      actions: [{ id: 'copy', icon: 'Copy', label: 'Copy the name' }, { id: 'delete', icon: 'Trash2', label: 'Delete' }]" : ''} } },\n  }),${o.columns ? '\n  // a row: { id, label, cells: { name, type, ttl } }' : ''}\n  onAction: async (action, values) => {\n    if (action === 'more') loaded.push(...(await nextPage(values.from)));\n    // 'pick:<row id>' when a row is chosen; values.keys = ${o.multiple ? 'the ids chosen' : 'its id'}${o.buttons ? "\n    // 'copy:<row id>', 'delete:<row id>' from a row's buttons" : ''}\n  },\n});`,
    attrs: [
      ['<fp-list data-list="id">', 'Draws render()’s lists[id] = { rows, total, selected }'],
      ['rows: text, or { id, label, sub, icon, tone, badge, badgeColor, right }', 'Up to 100,000; badgeColor: "#rrggbb" fills the badge'],
      ['selected: "id"', 'The row chosen; a new one is scrolled into view'],
      ['data-action="pick"', 'Choosing a row runs pick:<its id>'],
      ['data-more="more"', 'With total above the rows given: run once as the end comes near (values.from)'],
      ['data-row-height="28"', 'Each row’s height (else the panel’s --fp-row-h)'],
      ['columns: [{ key, title, width, align, sort }]', 'A table with headers; row cells: { <key>: value }; a header click sorts'],
      ['data-sort="sort"', 'The plugin sorts instead: sort:<key>:<asc|desc>'],
      ['data-multiple', 'Ctrl, Shift and Ctrl+A choose several; values[<list id>] = their ids'],
      ['actions: [{ id, icon, label }]', 'Buttons on each row (on hover): <id>:<row id>'],
      ['data-row-menu="menu"', 'A right-click on a row opens that <fp-menu>'],
    ],
  },
  {
    id: 'chart',
    group: 'Data',
    title: 'Charts',
    isNew: true,
    text: 'Lines, areas, bars (side by side or stacked), donuts and meters, in the theme’s colours, with a legend and a card on hover.',
    options: [
      { key: 'area', label: 'Area', on: true },
      { key: 'mark', label: 'Mark a span', on: true },
      { key: 'smooth', label: 'Smooth' },
      { key: 'limit', label: 'A line across' },
      { key: 'colors', label: 'Own colours' },
    ],
    html: () => `<fp-chart data-chart="rps" data-height="140"></fp-chart><div class="fp-row nowrap" style="align-items:flex-start;gap:18px"><fp-chart data-chart="deploys" data-height="90" style="flex:1"></fp-chart><div class="fp-stack" style="flex:1"><fp-chart data-chart="disk"></fp-chart><fp-chart data-chart="store"></fp-chart></div></div>`,
    data: (o) => ({
      charts: {
        rps: {
          type: o.area ? 'area' : 'line',
          x: times,
          series: [{ name: 'Reads', values: reads, color: o.colors ? '#8b5cf6' : undefined }, { name: 'Writes', values: writes, color: o.colors ? '#f97316' : undefined }],
          unit: '/s',
          mark: o.mark ? [15, 19] : undefined,
          smooth: !!o.smooth,
          lines: o.limit ? [{ value: 90, label: 'Limit 90/s', tone: 'error' }] : undefined,
        },
        deploys: { type: 'stacked', x: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], series: [{ name: 'Fine', values: [32, 41, 38, 55, 47, 60, 52], tone: 'ok' }, { name: 'Failed', values: [8, 6, 12, 9, 4, 14, 7], tone: 'error' }] },
        disk: { type: 'donut', value: 82, max: 100, label: 'Disk', sub: '41 of 50 GB', tone: 'warn' },
        store: { type: 'meter', label: 'Docker storage', unit: 'GB', max: 50, parts: [{ name: 'Images', value: 18 }, { name: 'Containers', value: 6 }, { name: 'Volumes', value: 11 }] },
      },
    }),
    height: 400,
    js: (o) =>
      `render: () => ({\n  html: '<fp-chart data-chart="rps" data-height="140"></fp-chart>',\n  charts: {\n    rps: { type: '${o.area ? 'area' : 'line'}', x: times, series: [{ name: 'Reads', values: reads${o.colors ? ", color: '#8b5cf6'" : ''} }, { name: 'Writes', values: writes${o.colors ? ", color: '#f97316'" : ''} }], unit: '/s'${o.mark ? ', mark: [15, 19]' : ''}${o.smooth ? ', smooth: true' : ''}${o.limit ? ", lines: [{ value: 90, label: 'Limit 90/s', tone: 'error' }]" : ''} },\n    disk: { type: 'donut', value: 82, max: 100, label: 'Disk', sub: '41 of 50 GB', tone: 'warn' },\n  },\n}),`,
    attrs: [
      ['type: line | area | bar | stacked', 'x: labels; series: [{ name, values, tone }]; unit; max; mark: [from, to]'],
      ['type: donut | meter', 'value and max, or parts: [{ name, value, tone }]; label; sub'],
      ['data-height="140"', 'Its height'],
      ['series color: "#rrggbb", smooth, legend: false, grid: false', 'Its look; the palette is --fp-chart-1 … -6'],
      ['lines: [{ value, label, tone }]', 'Lines across: a limit, a target'],
      ['data-action="point"', 'A click runs point:<index> (values.x)'],
      ['<fp-spark values="1,4,2" tone="ok">', 'A sparkline in a line of text'],
      ['<fp-meter value="41" max="50" unit="GB" tone="warn">Disk</fp-meter>', 'A meter from its own HTML'],
    ],
  },
  {
    id: 'json',
    group: 'Data',
    title: 'JSON',
    isNew: true,
    text: 'A value folded open to a depth, its types in colour (as MongoDB explorer and Redis explorer show documents). With data-ejson, MongoDB’s extended JSON reads as mongosh shows it.',
    options: [
      { key: 'ejson', label: 'Extended JSON', on: true },
      { key: 'tools', label: 'Expand, collapse, copy', on: true },
    ],
    html: (o) => `<fp-json data-json="doc" data-open="1"${o.ejson ? ' data-ejson' : ''}${o.tools ? ' data-tools' : ''}></fp-json>`,
    data: () => ({ json: { doc: { _id: { $oid: '65a1f0c2e4b0a1b2c3d4e5f6' }, orderNo: 'A-10000', total: { $numberDouble: '129.5' }, status: 'paid', createdAt: { $date: { $numberLong: '1766491200000' } }, customer: { name: 'Ada Lovelace', tier: 'gold' }, items: [{ sku: 'TEE-01', qty: 2 }] } } }),
    height: 220,
    js: (o) => `render: () => ({ html: '<fp-json data-json="doc" data-open="1"${o.ejson ? ' data-ejson' : ''}${o.tools ? ' data-tools' : ''}></fp-json>', json: { doc } }),`,
    attrs: [
      ['<fp-json data-json="id">', 'render()’s json[id]; or its own text, as JSON'],
      ['data-open="1"', 'How deep it is open at first'],
      ['data-ejson', 'ObjectId(…), ISODate(…), NumberLong(…)'],
      ['data-tools', 'Expand all, Collapse all, Copy'],
    ],
  },
  {
    id: 'log',
    group: 'Data',
    title: 'Log',
    isNew: true,
    text: 'Lines as a log (as Docker’s container logs and WordPress’s debug log): errors and warnings stand out, terminal colours are kept, and it follows new lines while scrolled to the end.',
    options: [{ key: 'tools', label: 'Find, Wrap, Follow', on: true }],
    html: (o) => `<fp-log data-log="out"${o.tools ? ' data-tools' : ''} data-height="180"></fp-log>`,
    data: () => ({
      logs: {
        out: [
          '2026-12-25 14:01:02 [info] started on :8080',
          '2026-12-25 14:01:09 GET /health 200 3ms',
          { text: 'slow query 1.4s', level: 'warn', time: '14:02:11' },
          'PHP Fatal error:  Uncaught Error: Call to undefined function foo() in /var/www/shop/app.php:42',
          '\x1b[32mOK\x1b[0m cache warmed',
          '2026-12-25 14:03:00 GET /checkout 200 120ms',
        ],
      },
    }),
    height: 240,
    js: (o) => `render: () => ({ html: '<fp-log data-log="out"${o.tools ? ' data-tools' : ''}></fp-log>', logs: { out: lines } }),\n// lines: text, or { text, level: 'error' | 'warn' | 'info' | 'debug', time }`,
    attrs: [
      ['<fp-log data-log="id">', 'render()’s logs[id]; or its own text'],
      ['data-tools', 'A find box, Wrap and Follow'],
      ['data-height="320"', 'At most this tall'],
    ],
  },
  {
    id: 'grid',
    group: 'Data',
    title: 'Spreadsheet',
    text: 'A spreadsheet FilePilot runs itself: select, edit in place, fill down, copy and paste with Excel, undo; changes wait for Save. Database explorer is built on it.',
    js: () => "render: () => ({\n  html: '<fp-grid data-grid=\"rows\"></fp-grid>',\n  grids: { rows: { columns: [{ name: 'id', type: 'int', key: true }, { name: 'email', type: 'varchar(255)' }], rows: [[1, 'ada@example.com']], editable: true, version: 1 } },\n}),\n// onAction('grid-save', { grid, changes })",
    attrs: [
      ['<fp-grid data-grid="id">', 'render()’s grids[id] (see the guide: Spreadsheets in panels)'],
      ['grid-save, grid-sort, grid-filter, grid-page', 'Its actions'],
    ],
  },
  {
    id: 'code',
    group: 'Data',
    title: 'Code editor',
    text: 'FilePilot’s code editor in a panel, with words to offer as people type; Ctrl+Enter runs its data-submit.',
    js: () => "render: () => ({\n  html: '<fp-code name=\"sql\" data-language=\"sql\" data-submit=\"run\">SELECT 1</fp-code>',\n  code: { sql: { completions: ['orders', 'customers'] } },\n}),\n// onAction('run', { sql, sql_selection })",
    attrs: [
      ['<fp-code name data-language data-submit>', 'Its text arrives as values[name]'],
      ['code[name].completions', 'Words to offer'],
    ],
  },

  // ── Inputs and content ──
  {
    id: 'checks',
    group: 'Inputs and content',
    title: 'Fields that check themselves',
    isNew: true,
    text: 'Rules on fields; FilePilot checks them before a primary button’s action (or one with data-check), marks the wrong ones and puts the keys on the first. Your onAction never sees a bad form.',
    html: () =>
      `<div class="fp-stack" data-form><label class="fp-field"><span>Host</span><input name="host" data-required placeholder="cache.example.com"></label><label class="fp-field"><span>Port</span><input name="port" data-min="1" data-max="65535" value="70000"></label><label class="fp-field"><span>Email</span><input name="mail" type="email" value="ada"></label><label class="fp-field"><span>Code</span><input name="code" data-pattern="[a-z]+" data-error="Lower case letters" value="AB"></label><button class="primary" data-action="save">Save</button></div>`,
    js: () => panelJs('<input name="port" data-required data-min="1" data-max="65535" data-error="From 1 to 65535">'),
    attrs: [
      ['data-required', 'Needed'],
      ['data-min, data-max', 'A number in that range'],
      ['data-minlength, data-maxlength', 'How long'],
      ['data-pattern="[a-z]+"', 'The whole value matches'],
      ['type="email" | "url"', 'An email address, a web address'],
      ['data-error="…"', 'The sentence to show'],
      ['[data-form], fp-dialog, fp-popover', 'Where a button’s fields are (else the whole panel)'],
    ],
  },
  {
    id: 'drop',
    group: 'Inputs and content',
    title: 'Drop files',
    isNew: true,
    text: 'Files dropped from your computer or the file pane, or chosen; the action gets them, and may read them in that action (with "files:read").',
    html: () => `<fp-drop data-action="import" accept=".json,.csv">Drop a .json or .csv file</fp-drop>`,
    js: () => panelJs('<fp-drop data-action="import" accept=".json,.csv">Drop a .json or .csv file</fp-drop>', '', "  onAction: async (action, values, ctx) => {\n    if (action === 'import') for (const f of values.files) rows.push(...parse(await ctx.readText(f.path)));\n  },"),
    attrs: [
      ['<fp-drop data-action accept>', 'values.files = [{ name, size, path, connection }]'],
      ['ctx.readFile / readText(f.path)', 'Read them in that action'],
    ],
  },
  {
    id: 'chips',
    group: 'Inputs and content',
    title: 'Chips',
    isNew: true,
    text: 'Tags typed in (Enter or a comma adds one, Backspace takes the last), with suggestions.',
    html: () => `<fp-chips name="tags" data-suggest="staging,cache" placeholder="Add a tag">production,shop</fp-chips>`,
    js: () => panelJs('<fp-chips name="tags" data-suggest="staging,cache">production,shop</fp-chips>'),
    attrs: [
      ['<fp-chips name>chips</fp-chips>', 'values[name] = the chips (an array)'],
      ['data-suggest="a,b"', 'Offered under it'],
      ['data-action', 'Run when they change'],
    ],
  },
  {
    id: 'segmented',
    group: 'Inputs and content',
    title: 'Segmented control',
    isNew: true,
    text: 'One of a few choices, side by side.',
    html: () => `<fp-segmented name="period" value="24h" data-action="period">24h:24 hours,7d:7 days,30d:30 days</fp-segmented>`,
    js: () => panelJs('<fp-segmented name="period" value="24h" data-action="period">24h:24 hours,7d:7 days</fp-segmented>'),
    attrs: [
      ['value:Label,…', 'Its choices (or just labels)'],
      ['name, value', 'values[name], and the one chosen now'],
      ['data-action', 'Run when it changes'],
    ],
  },
  {
    id: 'pager',
    group: 'Inputs and content',
    title: 'Pager',
    isNew: true,
    text: 'Pages: first, before, after, last, and where you are.',
    html: () => `<fp-pager data-action="page" from="41" to="60" total="4812" size="20"></fp-pager>`,
    js: () => panelJs('<fp-pager data-action="page" from="41" to="60" total="4812" size="20"></fp-pager>', '', "  onAction: async (action) => { if (action.startsWith('page:')) page = Number(action.slice(5)); },"),
    attrs: [
      ['page, pages', 'Page 3 of 12'],
      ['from, to, total, size', '41–60 of 4,812'],
      ['data-action="page"', 'Runs page:<number>'],
    ],
  },
  {
    id: 'steps',
    group: 'Inputs and content',
    title: 'Steps',
    isNew: true,
    text: 'Where you are in a set-up.',
    html: () => `<fp-steps value="3">Connect,Choose what to check,Alerts,Done</fp-steps>`,
    js: () => panelJs('<fp-steps value="3">Connect,Choose,Alerts,Done</fp-steps>'),
    attrs: [['value="3"', 'The step now (those before are done)']],
  },
  {
    id: 'loading',
    group: 'Inputs and content',
    title: 'Loading and empty',
    isNew: true,
    text: 'Lines that shimmer while something loads; a friendly nothing-yet.',
    html: () => `<fp-skeleton lines="4"></fp-skeleton><div class="fp-empty"><i data-icon="Activity"></i><h2>No checks yet</h2><p>Add a website or a server port to watch.</p><button class="primary small" data-action="new"><i data-icon="Plus"></i> Add a check</button></div>`,
    js: () => panelJs('<fp-skeleton lines="4"></fp-skeleton>'),
    attrs: [
      ['<fp-skeleton lines="4">', 'Shimmering lines'],
      ['.fp-empty', 'An icon, a heading, a sentence, a button'],
    ],
  },
  {
    id: 'markdown',
    group: 'Inputs and content',
    title: 'Markdown',
    isNew: true,
    text: 'Text shown as Markdown: headings, lists, code, tables, links (which open in the browser). No HTML or pictures from the text, so text from anywhere is safe.',
    html: () => '<fp-markdown>### Release 2.4.0\nDeployed by **ada**. [See the commits](https://example.com)\n\n- Checkout v2\n- Faster search\n\n```\nphp artisan migrate --force\n```</fp-markdown>',
    js: () => panelJs('<fp-markdown>${escapeHtml(text)}</fp-markdown>'),
    attrs: [['<fp-markdown>text</fp-markdown>', 'Escape < and & in the text as for any HTML']],
  },

  // ── APIs ──
  {
    id: 'ui',
    group: 'APIs',
    title: 'FilePilotAPI.ui',
    isNew: true,
    text: 'FilePilot’s own dialogs, from anywhere in a plugin: confirm, a form, a quick pick, a toast; links and the clipboard.',
    js: () =>
      "const ok = await FilePilotAPI.ui.confirm({ title: 'Flush the cache?', danger: true });\nconst values = await FilePilotAPI.ui.form({ title: 'New check', fields: [{ key: 'url', label: 'Address', type: 'text' }] });\nconst id = await FilePilotAPI.ui.pick({ placeholder: 'Choose a server', items: [{ id: 'web', title: 'prod-web', sub: 'deploy@…', icon: 'Server' }] });\nawait FilePilotAPI.ui.toast({ text: 'Done', tone: 'ok' });\nawait FilePilotAPI.ui.openLink('https://status.example.com');\nawait FilePilotAPI.ui.copy('https://status.example.com');",
    tryIt: [
      { label: 'A quick pick', run: 'pick' },
      { label: 'A form', run: 'form' },
    ],
    attrs: [
      ['confirm({ title, text, danger, confirmLabel, cancelLabel, checkbox })', '{ ok, checked }'],
      ['form({ title, text, fields, confirmLabel })', 'The values, or null (the same form as ctx.ask)'],
      ['pick({ placeholder, items: [{ id, title, sub, icon }] })', 'The id chosen, or null'],
      ['toast(…)', 'See Toast'],
      ['openLink(url)', 'http(s) or mailto, in the browser (one every 2 seconds)'],
      ['copy(text)', 'To the clipboard'],
    ],
  },
  {
    id: 'storage',
    group: 'APIs',
    title: 'Storage',
    isNew: true,
    text: 'JSON values by name, kept with the plugin and removed with it: lists, what was last chosen, caches. Up to 1 MB a value and 5 MB in all.',
    js: () => "const checks = await FilePilotAPI.storage.get('checks', []);\nchecks.push({ url, every: 5 });\nawait FilePilotAPI.storage.set('checks', checks);\nawait FilePilotAPI.storage.delete('old');\nconst names = await FilePilotAPI.storage.keys();",
    attrs: [
      ['get(key, fallback)', 'The value, or fallback (else null)'],
      ['set(key, value)', 'Any JSON; undefined removes it'],
      ['delete(key), keys()', 'Remove one; the names'],
    ],
  },
  {
    id: 'frame',
    group: 'APIs',
    title: 'Badges and the status bar',
    isNew: true,
    text: 'What your plugin shows in FilePilot’s frame: a count on its panel’s button and its title, and up to 3 items in the status bar that open its panel or run its command.',
    js: () =>
      "await FilePilotAPI.panel('checks').setBadge(1, 'error');   // null removes it\nawait FilePilotAPI.panel('checks').setTitle('Uptime · 1 down');\nawait FilePilotAPI.statusBar.set('down', { text: '1 down', icon: 'Activity', tone: 'error', panel: 'checks' });\nawait FilePilotAPI.statusBar.remove('down');",
    attrs: [
      ['panel(id).setBadge(value, tone)', 'A count or short word; tone ok, warn, error, info'],
      ['panel(id).setTitle(title)', 'Its title now'],
      ['statusBar.set(id, { text, icon, tone, tip, panel | command })', 'A click opens the panel or runs the command'],
    ],
  },
  {
    id: 'events',
    group: 'APIs',
    title: 'App events',
    isNew: true,
    text: 'Hear what happens in FilePilot: the theme, connections opening and closing, the folder a pane shows, what is selected.',
    js: () => "const stop = FilePilotAPI.events.on('folder-changed', ({ pane, connection, path }) => {\n  // a pane shows another folder (needs \"files:read\")\n});\nFilePilotAPI.events.on('theme-changed', ({ theme }) => FilePilotAPI.refreshPanel('main'));",
    attrs: [
      ['theme-changed', '{ theme }'],
      ['connection-opened, connection-closed', '{ id, name, protocol } (needs "files:read", "ssh" or "proxy")'],
      ['folder-changed', '{ pane, connection, path } (needs "files:read")'],
      ['selection-changed', '{ pane, connection, paths } (needs "files:read")'],
    ],
  },
  {
    id: 'marks',
    group: 'APIs',
    title: 'File marks',
    isNew: true,
    text: 'Small marks after file names in the file list, for each folder a pane shows: “secret” on .env, “2.1 GB”, a status.',
    js: () =>
      "await FilePilotAPI.registerDecorations(({ connection, path, files }) =>\n  files\n    .filter((f) => f.name === '.env')\n    .map((f) => ({ name: f.name, badge: 'secret', tone: 'info', tip: 'Holds passwords' })),\n);",
    attrs: [
      ['registerDecorations(fn)', 'Needs "files:read"; asked for each folder shown (its first 2,000 entries)'],
      ['→ [{ name, badge, tone, tip }]', 'Answer within 3 seconds'],
    ],
  },
  {
    id: 'pickers',
    group: 'APIs',
    title: 'Files the person picks',
    isNew: true,
    text: 'In a panel or a command: the person picks a file or folder (the plugin may read it in that run, with "files:read"), or where to save something (with "files:write").',
    js: () =>
      "const file = await ctx.pickFile({ title: 'Choose a backup', extensions: ['sql', 'gz'] });\nif (file) rows = parse(await ctx.readText(file.path));\nconst saved = await ctx.saveFile('report.csv', csv, { extensions: ['csv'] });",
    attrs: [
      ['ctx.pickFile({ title, extensions })', '{ path, name } or null'],
      ['ctx.pickFolder({ title })', '{ path, name } or null'],
      ['ctx.saveFile(name, data, { title, extensions })', 'Written there; { path, name } or null'],
    ],
  },
  {
    id: 'network',
    group: 'APIs',
    title: 'Network connections',
    text: 'Any protocol, spoken by your plugin (needs "sockets"): FilePilot does the TLS, asks once before an address on this computer or your network, and reaches a server’s own services through its SSH connection.',
    js: () =>
      "const s = await FilePilotAPI.net.connect({ host: 'cache.example.com', port: 6380, tls: true });\nawait s.write('PING\\r\\n');\nconst line = await s.readLine();   // '+PONG'\nawait s.close();\n// Through a saved server: { host: '127.0.0.1', port: 6379, via: (await FilePilotAPI.net.servers())[0].id }",
    attrs: [
      ['net.connect({ host, port, tls, insecureTls, via })', 'A connection'],
      ['write, read, readExact, readUntil, readLine, close', 'Bytes or text'],
      ['net.servers()', 'Saved SSH servers to go through'],
    ],
  },
  {
    id: 'accent',
    group: 'APIs',
    title: 'Your plugin’s colour',
    isNew: true,
    text: 'One colour in manifest.json takes FilePilot’s green in your panels: primary buttons, what is chosen, charts and icons. Errors and warnings keep FilePilot’s colours; text on it stays readable.',
    html: () => `<div class="fp-row"><button class="primary" data-action="save">Save</button><span class="fp-badge info">Default green</span></div>`,
    js: () => '// manifest.json\n{\n  "accent": "#DC382C"\n}',
    attrs: [['"accent": "#rrggbb"', 'In manifest.json']],
  },
];

export const KIT_GROUPS: KitGroup[] = ['Customizing', 'Basics', 'Overlays', 'Data', 'Inputs and content', 'APIs'];
