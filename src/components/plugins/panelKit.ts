/**
 * The look of plugin panels: the app's theme (light or dark, through its
 * colour variables, which reach into the panel's shadow root) and a small kit
 * of parts plugins use by class name. Plain HTML (headings, buttons, inputs,
 * tables) already looks like the app; the fp- classes add the rest.
 *
 * The plugin guide documents every class (see PANEL_KIT_DOC in the guide).
 */
export const PANEL_KIT_CSS = `
:host {
  all: initial;
  display: block;
  min-height: 100%;
  --fp-bg: var(--color-surface-1, #fff);
  --fp-card: var(--color-surface-3, #fff);
  --fp-sunken: var(--color-surface-2, #f1f5f4);
  --fp-hover: var(--color-surface-hover, #f4f6f6);
  --fp-text: var(--color-text-primary, #1c2d38);
  --fp-text-2: var(--color-text-secondary, #5c6c75);
  --fp-muted: var(--color-text-muted, #889aa3);
  --fp-border: var(--color-border, #d8e2e0);
  --fp-border-2: var(--color-border-hover, #b2c2bf);
  --fp-brand: var(--color-brand-500, #00b857);
  --fp-ok: var(--color-accent-green, #00b857);
  --fp-warn: var(--color-accent-amber, #eab308);
  --fp-error: var(--color-accent-red, #ef4444);
  --fp-info: var(--color-accent-cyan, #0891b2);
  --fp-selected: var(--color-surface-4, #e1f3ea);
  --fp-tabbar: var(--color-tabbar, #e6edeb);
  --fp-on-brand: #04131b;
  --fp-radius: 8px;
  background: transparent;
  color: var(--fp-text);
  font-family: Inter, system-ui, sans-serif;
  font-size: 12.5px;
  line-height: 1.5;
}
*, *::before, *::after { box-sizing: border-box; }
/* data-resize: the handle FilePilot puts beside a part people size (an 8 px grip, a 2 px line when used). */
.fp-resize { flex: none; position: relative; z-index: 6; align-self: stretch; outline: none; }
.fp-resize-x { width: 0; cursor: col-resize; }
.fp-resize-y { height: 0; cursor: row-resize; }
.fp-resize::before { content: ''; position: absolute; }
.fp-resize-x::before { top: 0; bottom: 0; left: -4px; width: 8px; }
.fp-resize-y::before { left: 0; right: 0; top: -4px; height: 8px; }
.fp-resize::after { content: ''; position: absolute; background: var(--fp-brand); opacity: 0; transition: opacity .12s; pointer-events: none; }
.fp-resize-x::after { top: 0; bottom: 0; left: -1px; width: 2px; }
.fp-resize-y::after { left: 0; right: 0; top: -1px; height: 2px; }
.fp-resize:hover::after, .fp-resize:focus-visible::after, .fp-resize.fp-resizing::after { opacity: .7; }
.fp-root:has(.fp-resizing) { user-select: none; }
.fp-root { padding: 12px; display: flex; flex-direction: column; gap: 12px; container-type: inline-size; container-name: fp; }
/* A bar above the file list (folder views): one compact row. */
.fp-root.fp-bar { padding: 5px 12px; gap: 6px; }

/* Wide and narrow: the panel in the side bar, or opened in a tab (600 px and up). */
@container fp (min-width: 600px) { .fp-narrow { display: none !important; } }
@container fp (max-width: 599.98px) { .fp-wide { display: none !important; } }

/* Filtering as you type: <input data-filter="sites">, items data-filter-item="sites". */
[data-filter-hidden] { display: none !important; }

/* Text */
h1, h2, h3, h4 { margin: 0; color: var(--fp-text); line-height: 1.3; }
h1 { font-size: 16px; font-weight: 650; }
h2 { font-size: 13.5px; font-weight: 650; }
h3 { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--fp-muted); }
h4 { font-size: 12.5px; font-weight: 600; }
p { margin: 0; }
a { color: var(--fp-brand); text-decoration: none; }
a:hover { text-decoration: underline; }
small, .fp-small { font-size: 11px; }
.fp-muted { color: var(--fp-muted); }
.fp-soft { color: var(--fp-text-2); }
.fp-ok-text { color: var(--fp-ok); }
.fp-warn-text { color: var(--fp-warn); }
.fp-error-text { color: var(--fp-error); }
code, kbd, .fp-mono { font-family: 'Fira Code', ui-monospace, monospace; font-size: 11.5px; }
code { padding: 1px 5px; border-radius: 4px; background: var(--fp-sunken); border: 1px solid var(--fp-border); }
hr { border: none; border-top: 1px solid var(--fp-border); margin: 4px 0; width: 100%; }
.fp-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }

/* Layout */
.fp-stack { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.fp-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.fp-row.nowrap { flex-wrap: nowrap; }
.fp-spacer { flex: 1; }
.fp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; }
.fp-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }

/* Cards */
.fp-card { background: var(--fp-card); border: 1px solid var(--fp-border); border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.fp-card.flat { background: var(--fp-sunken); }
.fp-card-title { display: flex; align-items: center; gap: 8px; font-weight: 650; font-size: 13px; min-width: 0; }

/* Icons: <i data-icon="Cloud"></i>, drawn by FilePilot */
i[data-icon] { display: inline-flex; align-items: center; justify-content: center; width: 1.15em; height: 1.15em; flex-shrink: 0; font-style: normal; vertical-align: -0.2em; }
i[data-icon] svg { width: 100%; height: 100%; }
.fp-tile { width: 32px; height: 32px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; background: color-mix(in srgb, var(--fp-brand) 12%, transparent); color: var(--fp-brand); font-size: 16px; }
.fp-tile.ok { background: color-mix(in srgb, var(--fp-ok) 14%, transparent); color: var(--fp-ok); }
.fp-tile.warn { background: color-mix(in srgb, var(--fp-warn) 16%, transparent); color: var(--fp-warn); }
.fp-tile.error { background: color-mix(in srgb, var(--fp-error) 14%, transparent); color: var(--fp-error); }
.fp-tile.info { background: color-mix(in srgb, var(--fp-info) 14%, transparent); color: var(--fp-info); }

/* Buttons */
button, .fp-btn {
  font: inherit; font-size: 12px; font-weight: 600; height: 30px; padding: 0 12px; border-radius: var(--fp-radius);
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; cursor: pointer;
  border: 1px solid var(--fp-border); background: var(--fp-card); color: var(--fp-text);
  transition: background-color .12s, border-color .12s, color .12s, opacity .12s;
}
button:hover, .fp-btn:hover { background: var(--fp-hover); border-color: var(--fp-border-2); }
button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid color-mix(in srgb, var(--fp-brand) 55%, transparent); outline-offset: 1px; }
button.primary { background: var(--fp-brand); border-color: transparent; color: var(--fp-on-brand); }
button.primary:hover { filter: brightness(1.08); background: var(--fp-brand); }
button.danger { color: var(--fp-error); }
button.danger:hover { background: color-mix(in srgb, var(--fp-error) 10%, transparent); border-color: color-mix(in srgb, var(--fp-error) 45%, transparent); }
button.quiet { background: transparent; border-color: transparent; color: var(--fp-text-2); }
button.quiet:hover { background: var(--fp-hover); color: var(--fp-text); }
button.small { height: 24px; padding: 0 8px; font-size: 11px; border-radius: 6px; }
button.icon { width: 30px; padding: 0; }
button.small.icon { width: 24px; }
button.wide { width: 100%; }
button[disabled] { opacity: .55; cursor: default; pointer-events: none; }
button[data-busy] { position: relative; color: transparent !important; }
button[data-busy]::after {
  content: ''; position: absolute; width: 12px; height: 12px; border-radius: 50%;
  border: 2px solid currentColor; border-color: var(--fp-muted) transparent var(--fp-muted) var(--fp-muted);
  animation: fp-spin .7s linear infinite;
}
button.primary[data-busy]::after { border-color: #fff transparent #fff #fff; }
@keyframes fp-spin { to { transform: rotate(360deg); } }

/* A switch: <button class="fp-switch" role="switch" aria-checked="true" data-action="…" aria-label="…"></button> */
button.fp-switch { width: 36px; height: 20px; padding: 0; border-radius: 999px; border: none; background: var(--fp-border-2); position: relative; flex-shrink: 0; }
button.fp-switch::before { content: ''; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--fp-text-2); transition: transform .15s, background-color .15s; }
button.fp-switch[aria-checked="true"] { background: var(--fp-brand); }
button.fp-switch[aria-checked="true"]::before { transform: translateX(16px); background: #fff; }
button.fp-switch:hover { filter: brightness(1.1); background: var(--fp-border-2); }
button.fp-switch[aria-checked="true"]:hover { background: var(--fp-brand); }
button.fp-switch[data-busy] { color: transparent; }
button.fp-switch[data-busy]::after { display: none; }
button.fp-switch[data-busy]::before { opacity: .5; }

/* Fields */
.fp-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.fp-field > label, label.fp-label { font-size: 11.5px; font-weight: 600; color: var(--fp-text-2); }
.fp-hint { font-size: 11px; color: var(--fp-muted); }
input:not([type=checkbox]):not([type=radio]), select, textarea {
  font: inherit; font-size: 12px; width: 100%; min-width: 0; height: 30px; padding: 0 9px; border-radius: var(--fp-radius);
  border: 1px solid var(--fp-border); background: var(--fp-bg); color: var(--fp-text);
}
textarea { height: auto; min-height: 64px; padding: 7px 9px; resize: vertical; line-height: 1.45; }
input::placeholder, textarea::placeholder { color: var(--fp-muted); }
input:focus, select:focus, textarea:focus { outline: none; border-color: var(--fp-brand); }
input[type=checkbox], input[type=radio] { accent-color: var(--fp-brand); width: 14px; height: 14px; margin: 0; }
label.fp-check { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; cursor: pointer; }

/* Badges and status lights */
.fp-badge { display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 7px; border-radius: 999px; font-size: 10.5px; font-weight: 650; white-space: nowrap; background: var(--fp-sunken); color: var(--fp-text-2); border: 1px solid var(--fp-border); }
.fp-badge.ok { background: color-mix(in srgb, var(--fp-ok) 13%, transparent); color: var(--fp-ok); border-color: transparent; }
.fp-badge.warn { background: color-mix(in srgb, var(--fp-warn) 16%, transparent); color: var(--fp-warn); border-color: transparent; }
.fp-badge.error { background: color-mix(in srgb, var(--fp-error) 13%, transparent); color: var(--fp-error); border-color: transparent; }
.fp-badge.info { background: color-mix(in srgb, var(--fp-info) 13%, transparent); color: var(--fp-info); border-color: transparent; }
.fp-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--fp-muted); flex-shrink: 0; }
.fp-dot.ok { background: var(--fp-ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--fp-ok) 20%, transparent); }
.fp-dot.warn { background: var(--fp-warn); }
.fp-dot.error { background: var(--fp-error); }
.fp-dot.info { background: var(--fp-info); }

/* Figures */
.fp-stat { display: flex; flex-direction: column; gap: 1px; padding: 10px 12px; border-radius: 10px; background: var(--fp-sunken); min-width: 0; }
.fp-stat-value { font-size: 18px; font-weight: 700; color: var(--fp-text); line-height: 1.2; font-variant-numeric: tabular-nums; }
.fp-stat-label { font-size: 11px; color: var(--fp-muted); }

/* Lists and tables */
.fp-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--fp-border); border-radius: 10px; background: var(--fp-card); }
/* Rounded ends without clipping (tooltips may reach outside the list). */
.fp-list > li:first-child { border-top-left-radius: 9px; border-top-right-radius: 9px; }
.fp-list > li:last-child { border-bottom-left-radius: 9px; border-bottom-right-radius: 9px; }
.fp-list > li { display: flex; align-items: center; gap: 10px; padding: 8px 12px; min-width: 0; }
.fp-list > li + li { border-top: 1px solid var(--fp-border); }
.fp-list > li.clickable:hover { background: var(--fp-hover); }
/* A whole row you click: <li><button class="fp-item" data-action="…">…</button></li> */
.fp-list > li:has(> button.fp-item) { padding: 0; }
button.fp-item { width: 100%; height: auto; min-height: 44px; padding: 8px 12px; border: none; border-radius: inherit; background: transparent; justify-content: flex-start; gap: 10px; text-align: left; font-weight: 400; }
button.fp-item:hover { background: var(--fp-hover); border-color: transparent; }
button.fp-item[data-busy] { color: inherit !important; }
button.fp-item[data-busy]::after { right: 12px; }
.fp-chevron { color: var(--fp-muted); flex-shrink: 0; }
input[type=search]::-webkit-search-cancel-button { filter: grayscale(1); }
.fp-item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.fp-item-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fp-item-sub { font-size: 11px; color: var(--fp-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th { text-align: left; font-weight: 600; font-size: 11px; color: var(--fp-muted); padding: 6px 10px; border-bottom: 1px solid var(--fp-border); white-space: nowrap; }
td { padding: 7px 10px; border-bottom: 1px solid var(--fp-border); vertical-align: middle; }
tr:last-child td { border-bottom: none; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.fp-table-box { border: 1px solid var(--fp-border); border-radius: 10px; overflow: auto; background: var(--fp-card); }

/* Notices */
.fp-notice { display: flex; align-items: flex-start; gap: 8px; padding: 9px 11px; border-radius: 10px; font-size: 12px; background: var(--fp-sunken); border: 1px solid var(--fp-border); color: var(--fp-text); }
.fp-notice > i[data-icon] { margin-top: 1px; font-size: 14px; }
.fp-notice.ok { background: color-mix(in srgb, var(--fp-ok) 9%, transparent); border-color: color-mix(in srgb, var(--fp-ok) 30%, transparent); }
.fp-notice.ok > i[data-icon] { color: var(--fp-ok); }
.fp-notice.warn { background: color-mix(in srgb, var(--fp-warn) 10%, transparent); border-color: color-mix(in srgb, var(--fp-warn) 35%, transparent); }
.fp-notice.warn > i[data-icon] { color: var(--fp-warn); }
.fp-notice.error { background: color-mix(in srgb, var(--fp-error) 9%, transparent); border-color: color-mix(in srgb, var(--fp-error) 32%, transparent); }
.fp-notice.error > i[data-icon] { color: var(--fp-error); }
.fp-notice.info { background: color-mix(in srgb, var(--fp-info) 9%, transparent); border-color: color-mix(in srgb, var(--fp-info) 30%, transparent); }
.fp-notice.info > i[data-icon] { color: var(--fp-info); }

/* Empty state */
.fp-empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 6px; padding: 28px 16px; color: var(--fp-text-2); }
.fp-empty > i[data-icon] { font-size: 26px; color: var(--fp-muted); margin-bottom: 4px; }
.fp-empty > h2 { font-size: 13.5px; }
.fp-empty > p { max-width: 300px; font-size: 12px; color: var(--fp-muted); }
.fp-empty > button, .fp-empty > .fp-row { margin-top: 6px; }

/* Progress */
progress { appearance: none; -webkit-appearance: none; width: 100%; height: 6px; border: none; border-radius: 999px; background: var(--fp-sunken); overflow: hidden; }
progress::-webkit-progress-bar { background: var(--fp-sunken); border-radius: 999px; }
progress::-webkit-progress-value { background: var(--fp-brand); border-radius: 999px; transition: width .2s; }
progress::-moz-progress-bar { background: var(--fp-brand); border-radius: 999px; }
progress.ok::-webkit-progress-value { background: var(--fp-ok); }
progress.warn::-webkit-progress-value { background: var(--fp-warn); }
progress.error::-webkit-progress-value { background: var(--fp-error); }

/* Tooltips: data-tip="…" on anything (an fp-info "i" for an explanation), on hover and keyboard focus. */
[data-tip] { position: relative; }
[data-tip]:hover::after, [data-tip]:focus-visible::after {
  content: attr(data-tip); position: absolute; z-index: 20; left: 50%; bottom: calc(100% + 6px); transform: translateX(-50%);
  width: max-content; max-width: 220px; padding: 6px 8px; border-radius: 6px; white-space: normal; text-align: left;
  background: var(--fp-text); color: var(--fp-bg); font-size: 11px; font-weight: 500; line-height: 1.4; pointer-events: none;
  box-shadow: 0 4px 14px rgba(0,0,0,.25);
}
[data-tip].tip-end:hover::after, [data-tip].tip-end:focus-visible::after { left: auto; right: 0; transform: none; }
[data-tip].tip-start:hover::after, [data-tip].tip-start:focus-visible::after { left: 0; transform: none; }
[data-tip].tip-below:hover::after, [data-tip].tip-below:focus-visible::after { bottom: auto; top: calc(100% + 6px); }
/* A label with an explanation: dotted underline, the tooltip on hover or focus. */
.fp-explained { text-decoration: underline dotted var(--fp-muted); text-underline-offset: 3px; cursor: help; }
.fp-info { display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; border-radius: 50%;
  border: 1px solid var(--fp-border-2); color: var(--fp-muted); font-size: 9.5px; font-weight: 700; font-style: normal; cursor: help; flex-shrink: 0; }
.fp-info::before { content: 'i'; }

/* Tabs inside a panel: buttons with aria-selected in a .fp-tabs row */
.fp-tabs { display: flex; gap: 2px; padding: 3px; border-radius: 9px; background: var(--fp-sunken); border: 1px solid var(--fp-border); }
.fp-tabs > button { flex: 1; height: 26px; border: none; background: transparent; color: var(--fp-text-2); font-size: 11.5px; }
.fp-tabs > button[aria-selected="true"] { background: var(--fp-card); color: var(--fp-text); box-shadow: 0 1px 2px rgba(0,0,0,.15); }

/* Details that open */
details { border: 1px solid var(--fp-border); border-radius: 10px; background: var(--fp-card); }
details > summary { cursor: pointer; padding: 8px 12px; font-weight: 600; list-style: none; display: flex; align-items: center; gap: 6px; }
details > summary::-webkit-details-marker { display: none; }
details > summary::before { content: '›'; color: var(--fp-muted); transition: transform .15s; display: inline-block; width: 10px; }
details[open] > summary::before { transform: rotate(90deg); }
details > :not(summary) { padding: 0 12px 10px; }

/* A panel that fills its tab edge to edge (an app of its own): <div class="fp-fill"> first. */
.fp-root:has(> .fp-fill) { padding: 0; height: 100%; min-height: 100%; }
.fp-fill { flex: 1; min-height: 0; min-width: 0; display: flex; }
.fp-fill > * { min-width: 0; }

/* A spreadsheet: <fp-grid data-grid="id">, drawn by FilePilot (render() returns { html, grids }). */
fp-grid { display: flex; flex-direction: column; min-height: 0; min-width: 0; flex: 1; }
.fpg { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--fp-bg); }
.fpg-empty { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; color: var(--fp-muted); text-align: center; }
.fpg-scroll { flex: 1; min-height: 0; overflow: auto; outline: none; }
.fpg-table { border-collapse: separate; border-spacing: 0; table-layout: fixed; font-size: 12px; }
.fpg-table th, .fpg-table td { border-right: 1px solid var(--fp-border); border-bottom: 1px solid var(--fp-border); }
.fpg-table thead th { position: sticky; top: 0; z-index: 2; height: 32px; padding: 0; background: var(--fp-sunken); text-align: left; }
.fpg-corner { left: 0; z-index: 3 !important; }
.fpg-head { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 6px; width: 100%; height: 32px; padding: 0 10px; cursor: pointer;
  font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; color: var(--fp-text-2); white-space: nowrap; overflow: hidden; }
.fpg-head:hover { color: var(--fp-text); background: var(--fp-hover); }
.fpg-head:focus-visible { outline: 2px solid var(--fp-brand); outline-offset: -2px; }
.fpg-name { flex: 0 1 auto; min-width: 24px; overflow: hidden; text-overflow: ellipsis; }
.fpg-type { flex: 0 10 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; text-transform: none; letter-spacing: 0; font: 400 10.5px 'Fira Code', ui-monospace, monospace; color: var(--fp-muted); font-variant-ligatures: none; }
.fpg-key { color: var(--fp-warn); flex: none; }
.fpg-sort { margin-left: auto; color: var(--fp-brand); }
.fpg-resize { position: absolute; top: 0; right: -3px; width: 7px; height: 100%; cursor: col-resize; z-index: 1; }
.fpg-rn { position: sticky; left: 0; z-index: 1; background: var(--fp-sunken); color: var(--fp-muted); font: 400 11px 'Fira Code', ui-monospace, monospace; text-align: right; padding: 0 10px; cursor: pointer; user-select: none; }
.fpg-rn.on { background: var(--fp-brand); color: var(--fp-on-brand); }
.fpg-td { position: relative; height: 32px; padding: 0 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; background: var(--fp-bg); color: var(--fp-text); cursor: cell; user-select: none; }
.fpg-td.right { text-align: right; }
.fpg-td.mono, .fpg-td.num { font-family: 'Fira Code', ui-monospace, monospace; font-variant-ligatures: none; }
.fpg-td.null, .fpg-td.default { color: var(--fp-muted); font-style: italic; }
.fpg-td.bin { color: var(--fp-muted); }
.fpg-td.edited { background: color-mix(in srgb, var(--fp-brand) 15%, var(--fp-bg)); }
.fpg-td.in { background: color-mix(in srgb, var(--fp-brand) 9%, var(--fp-bg)); }
.fpg-td.in.edited { background: color-mix(in srgb, var(--fp-brand) 22%, var(--fp-bg)); }
.fpg-td.current { box-shadow: inset 0 0 0 2px var(--fp-brand); }
.fpg-td.fill { box-shadow: inset 0 0 0 1px var(--fp-brand); background: color-mix(in srgb, var(--fp-brand) 6%, var(--fp-bg)); }
.fpg-deleted .fpg-td { background: color-mix(in srgb, var(--fp-error) 11%, var(--fp-bg)); color: var(--fp-error); text-decoration: line-through; }
.fpg-td.editing { padding: 0; overflow: visible; }
.fpg-input { all: unset; box-sizing: border-box; display: block; width: 100%; height: 31px; padding: 0 8px; border: 2px solid var(--fp-brand); background: var(--fp-bg); color: var(--fp-text); font-size: 12px; }
.fpg-handle { position: absolute; right: 0; bottom: 0; width: 8px; height: 8px; background: var(--fp-brand); border: 1px solid var(--fp-bg); cursor: crosshair; }
.fpg-cell { height: 128px; flex: none; display: flex; gap: 12px; padding: 10px 12px; border-top: 1px solid var(--fp-border); background: var(--fp-sunken); }
.fpg-cell-info { width: 180px; flex: none; display: flex; flex-direction: column; gap: 3px; font-size: 12px; min-width: 0; }
.fpg-cell-info strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fpg-cap { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: var(--fp-muted); }
.fpg-cell-text { flex: 1; resize: none; border-radius: 8px; border: 1px solid var(--fp-border); background: var(--fp-bg); color: var(--fp-text); padding: 8px 10px;
  font: 12px/1.55 'Fira Code', ui-monospace, monospace; font-variant-ligatures: none; outline: none; }
.fpg-cell-text:focus { border-color: var(--fp-brand); }
.fpg-changes { flex: none; display: flex; flex-direction: column; gap: 8px; padding: 9px 12px; border-top: 1px solid var(--fp-border); background: var(--fp-sunken); }
.fpg-changes-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fpg-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--fp-warn); }
.fpg-preview { margin: 0; max-height: 140px; overflow: auto; padding: 8px 10px; border-radius: 8px; background: var(--fp-bg); border: 1px solid var(--fp-border);
  font: 11.5px/1.6 'Fira Code', ui-monospace, monospace; font-variant-ligatures: none; white-space: pre-wrap; }
.fpg-btn { height: 28px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--fp-border); background: var(--fp-card); color: var(--fp-text); font: 600 12px Inter, system-ui, sans-serif; cursor: pointer; }
.fpg-btn:hover { background: var(--fp-hover); }
.fpg-btn.primary { background: var(--fp-brand); border-color: transparent; color: var(--fp-on-brand); }
.fpg-btn.ghost { background: transparent; border-color: transparent; color: var(--fp-text-2); }
.fpg-status { flex: none; height: 26px; display: flex; align-items: center; gap: 12px; padding: 0 12px; border-top: 1px solid var(--fp-border); background: var(--fp-sunken); font-size: 11.5px; color: var(--fp-muted); white-space: nowrap; overflow: hidden; }
.fpg-hint { overflow: hidden; text-overflow: ellipsis; }
.fpg-link { all: unset; cursor: pointer; color: var(--fp-text-2); font-weight: 600; }
.fpg-link:hover { color: var(--fp-text); }
.fpg-spacer { flex: 1; }
.fpg-status { height: 32px; }
.fpg-pager, .fpg-zoom { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.fpg-pager select { height: 24px; width: auto; padding: 0 6px; font-size: 11.5px; }
.fpg-icon { all: unset; box-sizing: border-box; width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; color: var(--fp-text-2); font-size: 14px; cursor: pointer; }
.fpg-icon:hover:not(:disabled) { background: var(--fp-hover); color: var(--fp-text); }
.fpg-icon:disabled { opacity: .35; cursor: default; }
.fpg-icon:focus-visible, .fpg-link:focus-visible { outline: 2px solid var(--fp-brand); outline-offset: 1px; }
.fpg-input.bad { border-color: var(--fp-error); }
.fpg-err { position: absolute; left: 0; top: 32px; z-index: 5; padding: 4px 8px; border-radius: 6px; background: var(--fp-error); color: #fff; font-size: 11px; white-space: nowrap; }
select.fpg-input { appearance: auto; }
.fpg-check { display: inline-block; width: 14px; height: 14px; border-radius: 4px; border: 1.5px solid var(--fp-border-2); vertical-align: -2px; }
.fpg-check.on { background: var(--fp-brand); border-color: var(--fp-brand); box-shadow: inset 0 0 0 2px var(--fp-bg); }
.fpg-ref { all: unset; position: absolute; right: 4px; top: 50%; transform: translateY(-50%); width: 18px; height: 18px; border-radius: 4px; text-align: center; line-height: 18px; font-size: 11px; color: var(--fp-brand); background: var(--fp-card); cursor: pointer; opacity: 0; }
.fpg-td:hover .fpg-ref, .fpg-td.current .fpg-ref { opacity: 1; }
.fpg-cell-tree { flex: 1; min-width: 0; overflow: auto; border-radius: 8px; border: 1px solid var(--fp-border); background: var(--fp-bg); padding: 6px 10px; }
.fpg-tree { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.fpg-tree-row { display: flex; align-items: center; gap: 8px; min-height: 26px; }
.fpg-tree-key { flex: 0 0 auto; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fp-text-2); font-family: 'Fira Code', ui-monospace, monospace; font-size: 11.5px; }
.fpg-tree-row input, .fpg-tree-row select { flex: 1; min-width: 0; height: 24px; font-size: 12px; }
.fpg-form { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.fpg-form-head { display: flex; align-items: center; gap: 8px; padding: 8px 14px; border-bottom: 1px solid var(--fp-border); background: var(--fp-sunken); }
.fpg-form-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; max-width: 920px; }
.fpg-form-field { display: grid; grid-template-columns: minmax(140px, 220px) 1fr; gap: 12px; align-items: start; }
.fpg-form-field label { display: flex; flex-direction: column; gap: 1px; padding-top: 6px; font-weight: 600; font-size: 12.5px; overflow: hidden; }
.fpg-form-field label span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fpg-form-input { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.fpg-form-input input:not([type=checkbox]), .fpg-form-input select, .fpg-form-input textarea { width: 100%; }
.fpg-form-input input[type=checkbox] { width: 16px; height: 16px; margin-top: 8px; }
.fpg-form-tools { display: flex; gap: 12px; }
.fpg-zoom-pct { min-width: 40px; text-align: center; font-variant-numeric: tabular-nums; }
.fpg-muted { color: var(--fp-muted); font-size: 11.5px; }
.fpg-menu { position: fixed; z-index: 50; width: 230px; padding: 5px; border-radius: 10px; border: 1px solid var(--fp-border); background: var(--fp-card); box-shadow: 0 12px 32px rgba(0,0,0,.35); }
.fpg-mi { all: unset; box-sizing: border-box; display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; height: 30px; padding: 0 10px; border-radius: 6px; font-size: 12.5px; color: var(--fp-text); cursor: pointer; }
.fpg-mi:hover:not(:disabled) { background: var(--fp-hover); }
.fpg-mi:disabled { opacity: .45; cursor: default; }
.fpg-mi.danger { color: var(--fp-error); }
.fpg-sep { height: 1px; margin: 4px 2px; background: var(--fp-border); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation-duration: .001s !important; }
}
`;
