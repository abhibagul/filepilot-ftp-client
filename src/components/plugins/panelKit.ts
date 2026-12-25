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
  /* A plugin's own accent (manifest "accent") takes the brand's place. */
  --fp-brand: var(--fp-accent, var(--color-brand-500, #00b857));
  --fp-ok: var(--color-accent-green, #00b857);
  --fp-warn: var(--color-accent-amber, #eab308);
  --fp-error: var(--color-accent-red, #ef4444);
  --fp-info: var(--color-accent-cyan, #0891b2);
  --fp-selected: var(--fp-accent-selected, var(--color-surface-4, #e1f3ea));
  --fp-tabbar: var(--color-tabbar, #e6edeb);
  --fp-on-brand: var(--fp-accent-on, #04131b);
  --fp-radius: 8px;
  /* Tokens a plugin may set (FilePilot 0.9.1): for the whole panel in its own <style>, :host { --fp-radius: 4px },
     or on any element; .fp-compact and .fp-comfortable set several at once. */
  --fp-radius-md: 10px;
  --fp-radius-lg: 12px;
  --fp-font: Inter, system-ui, sans-serif;
  --fp-font-mono: 'Fira Code', ui-monospace, monospace;
  --fp-font-size: 12.5px;
  --fp-control-h: 30px;
  --fp-control-h-sm: 24px;
  --fp-row-h: 26px;
  --fp-pad: 12px;
  --fp-gap: 12px;
  --fp-shadow: 0 14px 34px rgba(0,0,0,.42);
  background: transparent;
  color: var(--fp-text);
  font-family: var(--fp-font);
  font-size: var(--fp-font-size);
  line-height: 1.5;
}
*, *::before, *::after { box-sizing: border-box; }
/* data-while-busy: shown (and clickable) only while another action of the panel runs, e.g. Stop. */
.fp-root:not([data-busy]) [data-while-busy] { display: none !important; }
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
.fp-root { padding: var(--fp-pad); display: flex; flex-direction: column; gap: var(--fp-gap); container-type: inline-size; container-name: fp; font-size: var(--fp-font-size); }
/* Density: on the panel's first element (it reaches the whole panel), or on any part of it. */
.fp-root:has(> .fp-compact), .fp-compact { --fp-font-size: 12px; --fp-control-h: 26px; --fp-control-h-sm: 21px; --fp-row-h: 22px; --fp-pad: 8px; --fp-gap: 8px; }
.fp-root:has(> .fp-comfortable), .fp-comfortable { --fp-font-size: 13.5px; --fp-control-h: 34px; --fp-control-h-sm: 28px; --fp-row-h: 30px; --fp-pad: 16px; --fp-gap: 16px; }
.fp-compact, .fp-comfortable { font-size: var(--fp-font-size); }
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
code, kbd, .fp-mono { font-family: var(--fp-font-mono); font-size: 11.5px; }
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
.fp-card { background: var(--fp-card); border: 1px solid var(--fp-border); border-radius: var(--fp-radius-lg); padding: calc(var(--fp-pad) - 0px) calc(var(--fp-pad) + 2px); display: flex; flex-direction: column; gap: 8px; min-width: 0; }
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
  font: inherit; font-size: 12px; font-weight: 600; height: var(--fp-control-h); padding: 0 12px; border-radius: var(--fp-radius);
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
button.small { height: var(--fp-control-h-sm); padding: 0 8px; font-size: 11px; border-radius: calc(var(--fp-radius) - 2px); }
button.icon { width: var(--fp-control-h); padding: 0; }
button.small.icon { width: var(--fp-control-h-sm); }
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
  font: inherit; font-size: 12px; width: 100%; min-width: 0; height: var(--fp-control-h); padding: 0 9px; border-radius: var(--fp-radius);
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
.fp-stat { display: flex; flex-direction: column; gap: 1px; padding: 10px 12px; border-radius: var(--fp-radius-md); background: var(--fp-sunken); min-width: 0; }
.fp-stat-value { font-size: 18px; font-weight: 700; color: var(--fp-text); line-height: 1.2; font-variant-numeric: tabular-nums; }
.fp-stat-label { font-size: 11px; color: var(--fp-muted); }

/* Lists and tables */
.fp-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--fp-border); border-radius: var(--fp-radius-md); background: var(--fp-card); }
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
.fp-table-box { border: 1px solid var(--fp-border); border-radius: var(--fp-radius-md); overflow: auto; background: var(--fp-card); }

/* Notices */
.fp-notice { display: flex; align-items: flex-start; gap: 8px; padding: 9px 11px; border-radius: var(--fp-radius-md); font-size: 12px; background: var(--fp-sunken); border: 1px solid var(--fp-border); color: var(--fp-text); }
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

/* Tooltips: data-tip="…" on anything (an fp-info "i" for an explanation), on hover and keyboard focus.
   FilePilot draws them in one box above the whole panel (panelTips.ts): nothing clips them, and they stay
   inside the window. tip-below asks for below; tip-start and tip-end are no longer needed. */
.fp-tipbox { position: fixed; z-index: 1000; left: 0; top: 0; display: none; width: max-content; max-width: 260px; padding: 6px 8px; border-radius: 6px;
  white-space: normal; text-align: left; background: var(--fp-text); color: var(--fp-bg); font: 500 11px/1.4 var(--fp-font);
  pointer-events: none; box-shadow: 0 4px 14px rgba(0,0,0,.25); }
.fp-tipbox[data-show] { display: block; }
/* A card tooltip (data-tip-title, -sub, -tone, -tags; "Label\tvalue" rows): in the panel's own look, its colour on top. */
.fp-tipbox[data-card] { --tip-tone: var(--fp-brand); max-width: 270px; min-width: 200px; padding: 0; overflow: hidden; display: none;
  background: var(--fp-card); color: var(--fp-text); border: 1px solid var(--fp-border-2); border-radius: 10px;
  box-shadow: 0 10px 28px rgba(0,0,0,.35), 0 0 0 1px rgba(0,0,0,.04); border-top: 3px solid var(--tip-tone); font: 400 11.5px/1.45 var(--fp-font); }
.fp-tipbox[data-card][data-show] { display: flex; flex-direction: column; }
.fp-tip-head { display: flex; align-items: center; gap: 9px; padding: 10px 12px 8px; }
.fp-tip-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; background: var(--tip-tone); box-shadow: 0 0 0 4px color-mix(in srgb, var(--tip-tone) 22%, transparent); }
.fp-tip-words { display: flex; flex-direction: column; min-width: 0; }
.fp-tip-title { font-weight: 700; font-size: 12.5px; line-height: 1.3; }
.fp-tip-sub { color: var(--fp-text-2); font-size: 11px; }
.fp-tip-tags { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 12px 8px; }
.fp-tip-tags span { padding: 1px 7px; border-radius: 999px; font-size: 10px; font-weight: 600; color: var(--tip-tone); background: color-mix(in srgb, var(--tip-tone) 14%, transparent); }
.fp-tip-rows { display: grid; grid-template-columns: max-content 1fr; column-gap: 12px; row-gap: 4px; margin: 0 8px 8px; padding: 8px 10px; border-radius: 8px; background: var(--fp-sunken); }
.fp-tip-k { color: var(--fp-muted); }
.fp-tip-v { font-weight: 600; overflow-wrap: anywhere; }
.fp-tip-note { padding: 7px 12px 9px; border-top: 1px solid var(--fp-border); color: var(--fp-text-2); font-size: 11px; }
.fp-tipbox[data-card] > :first-child.fp-tip-rows { margin-top: 8px; }
/* data-tip-part="id": a copy of a hidden part of the panel, drawn by the plugin (its own styles apply). */
.fp-tip-part { padding: 0 12px 10px; }
.fp-tipbox[data-card] > :first-child.fp-tip-part { padding-top: 10px; }
.fp-tipbox:has(.fp-tip-part) { max-width: 300px; min-width: 240px; }
/* A label with an explanation: dotted underline, the tooltip on hover or focus. */
.fp-explained { text-decoration: underline dotted var(--fp-muted); text-underline-offset: 3px; cursor: help; }
.fp-info { display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; border-radius: 50%;
  border: 1px solid var(--fp-border-2); color: var(--fp-muted); font-size: 9.5px; font-weight: 700; font-style: normal; cursor: help; flex-shrink: 0; }
.fp-info::before { content: 'i'; }

/* Tabs inside a panel: buttons with aria-selected in a .fp-tabs row */
.fp-tabs { display: flex; gap: 2px; padding: 3px; border-radius: 9px; background: var(--fp-sunken); border: 1px solid var(--fp-border); }
.fp-tabs > button { flex: 1; height: calc(var(--fp-control-h) - 4px); border: none; background: transparent; color: var(--fp-text-2); font-size: 11.5px; }
.fp-tabs > button[aria-selected="true"] { background: var(--fp-card); color: var(--fp-text); box-shadow: 0 1px 2px rgba(0,0,0,.15); }

/* Details that open */
details { border: 1px solid var(--fp-border); border-radius: var(--fp-radius-md); background: var(--fp-card); }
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
.fpg-type { flex: 0 10 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; text-transform: none; letter-spacing: 0; font: 400 10.5px var(--fp-font-mono); color: var(--fp-muted); font-variant-ligatures: none; }
.fpg-key { color: var(--fp-warn); flex: none; }
.fpg-sort { margin-left: auto; color: var(--fp-brand); }
.fpg-resize { position: absolute; top: 0; right: -3px; width: 7px; height: 100%; cursor: col-resize; z-index: 1; }
.fpg-rn { position: sticky; left: 0; z-index: 1; background: var(--fp-sunken); color: var(--fp-muted); font: 400 11px var(--fp-font-mono); text-align: right; padding: 0 10px; cursor: pointer; user-select: none; }
.fpg-rn.on { background: var(--fp-brand); color: var(--fp-on-brand); }
.fpg-td { position: relative; height: 32px; padding: 0 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; background: var(--fp-bg); color: var(--fp-text); cursor: cell; user-select: none; }
.fpg-td.right { text-align: right; }
.fpg-td.mono, .fpg-td.num { font-family: var(--fp-font-mono); font-variant-ligatures: none; }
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
  font: 12px/1.55 var(--fp-font-mono); font-variant-ligatures: none; outline: none; }
.fpg-cell-text:focus { border-color: var(--fp-brand); }
.fpg-changes { flex: none; display: flex; flex-direction: column; gap: 8px; padding: 9px 12px; border-top: 1px solid var(--fp-border); background: var(--fp-sunken); }
.fpg-changes-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fpg-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--fp-warn); }
.fpg-preview { margin: 0; max-height: 140px; overflow: auto; padding: 8px 10px; border-radius: 8px; background: var(--fp-bg); border: 1px solid var(--fp-border);
  font: 11.5px/1.6 var(--fp-font-mono); font-variant-ligatures: none; white-space: pre-wrap; }
.fpg-btn { height: 28px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--fp-border); background: var(--fp-card); color: var(--fp-text); font: 600 12px var(--fp-font); cursor: pointer; }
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
.fpg-tree-key { flex: 0 0 auto; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fp-text-2); font-family: var(--fp-font-mono); font-size: 11.5px; }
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

/* ── The kit's parts (parts/*.ts), FilePilot 0.9.1 ── */
:host { --fp-chart-1: var(--fp-brand); --fp-chart-2: var(--fp-info); --fp-chart-3: #a78bfa; --fp-chart-4: var(--fp-warn); --fp-chart-5: #f472b6; --fp-chart-6: #94a3b8; }
fp-tree, fp-list, fp-chart, fp-json, fp-log, fp-segmented, fp-chips, fp-pager, fp-steps, fp-skeleton, fp-meter, fp-markdown, fp-drop { display: block; min-width: 0; }
fp-spark { display: inline-flex; vertical-align: middle; }
.fp-linkish { all: unset; color: var(--fp-brand); cursor: pointer; }
.fp-linkish:hover { text-decoration: underline; }

/* Tree */
fp-tree { display: flex; flex-direction: column; gap: 6px; min-height: 0; }
.fp-tree-find { height: 28px !important; }
.fp-tree-box { display: flex; flex-direction: column; min-height: 0; overflow: auto; outline: none; }
.fp-tree-row { display: flex; align-items: center; gap: 6px; min-height: var(--fp-row-h); padding-right: 8px; border-radius: 6px; cursor: pointer; user-select: none; outline: none; }
.fp-tree-row:hover { background-color: var(--fp-hover); }
.fp-tree-row[aria-selected="true"] { background-color: var(--fp-selected); box-shadow: inset 2px 0 0 var(--fp-brand); }
.fp-tree-row:focus-visible { outline: 2px solid color-mix(in srgb, var(--fp-brand) 55%, transparent); outline-offset: -2px; }
.fp-tree-chev { width: 14px; height: 14px; flex: none; display: inline-flex; align-items: center; justify-content: center; color: var(--fp-muted); }
.fp-tree-chev::before { content: ''; width: 5px; height: 5px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(-45deg); transition: transform .12s; }
.fp-tree-row[aria-expanded="true"] .fp-tree-chev::before { transform: rotate(45deg); }
.fp-tree-chev.none::before { display: none; }
.fp-tree-row > i[data-icon] { color: var(--fp-text-2); }
.fp-tree-row[data-tone="ok"] > i[data-icon] { color: var(--fp-ok); } .fp-tree-row[data-tone="warn"] > i[data-icon] { color: var(--fp-warn); }
.fp-tree-row[data-tone="error"] > i[data-icon] { color: var(--fp-error); } .fp-tree-row[data-tone="brand"] > i[data-icon] { color: var(--fp-brand); }
.fp-tree-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fp-tree-label small { margin-left: 6px; color: var(--fp-muted); }
.fp-tree-count { font-size: 11px; color: var(--fp-muted); font-variant-numeric: tabular-nums; }
.fp-tree-spin, .fp-spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--fp-muted); border-right-color: transparent; animation: fp-spin .7s linear infinite; flex: none; }
.fp-tree-none, .fp-list-none, .fp-log-none { padding: 14px; text-align: center; color: var(--fp-muted); }

/* Long list */
fp-list { display: flex; flex-direction: column; min-height: 120px; flex: 1; }
.fp-list-scroll { position: relative; flex: 1; min-height: 0; overflow: auto; outline: none; }
.fp-list-scroll:focus-visible { box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--fp-brand) 45%, transparent); border-radius: 8px; }
.fp-list-inner { position: relative; }
.fp-list-row { position: absolute; left: 0; right: 0; display: flex; align-items: center; gap: 8px; padding: 0 10px; border-radius: 6px; cursor: pointer; box-sizing: border-box; }
.fp-list-row:hover { background: var(--fp-hover); }
.fp-list-row[aria-selected="true"] { background: var(--fp-selected); }
.fp-list-text { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
.fp-list-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fp-list-sub { font-size: 11px; color: var(--fp-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fp-list-right { font-size: 11px; color: var(--fp-muted); font-variant-numeric: tabular-nums; }
.fp-skel { display: block; height: 10px; width: 60%; border-radius: 4px; background: linear-gradient(90deg, var(--fp-sunken), var(--fp-hover), var(--fp-sunken)); background-size: 200% 100%; animation: fp-shimmer 1.2s linear infinite; }
@keyframes fp-shimmer { to { background-position: -200% 0; } }
fp-skeleton { display: flex; flex-direction: column; gap: 8px; padding: 4px 0; }

/* Charts */
fp-chart { display: flex; flex-direction: column; gap: 6px; }
.fp-chart-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 11.5px; color: var(--fp-text-2); }
.fp-chart-legend > span { display: inline-flex; align-items: center; gap: 6px; }
.fp-chart-key { display: inline-block; width: 10px; height: 10px; border-radius: 3px; flex: none; }
.fp-chart-body { display: flex; gap: 6px; }
.fp-chart-y { position: relative; flex: none; font-size: 10.5px; color: var(--fp-muted); text-align: right; min-width: 28px; font-variant-numeric: tabular-nums; }
.fp-chart-y > span { position: absolute; right: 0; transform: translateY(-50%); line-height: 1; white-space: nowrap; }
.fp-chart-area-box { position: relative; flex: 1; min-width: 0; }
.fp-chart-svg { display: block; width: 100%; overflow: visible; }
.fp-chart-grid { stroke: var(--fp-border); stroke-width: 1; vector-effect: non-scaling-stroke; }
.fp-chart-line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.fp-chart-area { opacity: .14; stroke: none; }
.fp-chart-bar { opacity: .95; }
.fp-chart-mark { fill: var(--fp-warn); opacity: .09; }
.fp-chart-cursor { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--fp-text-2); opacity: .6; pointer-events: none; }
.fp-chart-hover { position: absolute; z-index: 3; display: flex; flex-direction: column; gap: 1px; padding: 6px 9px; border-radius: 8px; background: var(--fp-card); border: 1px solid var(--fp-border-2); box-shadow: 0 6px 18px rgba(0,0,0,.3); font-size: 11px; white-space: nowrap; pointer-events: none; }
.fp-chart-hover > span { display: inline-flex; align-items: center; gap: 6px; }
.fp-chart-hover[hidden], .fp-chart-cursor[hidden] { display: none; }
.fp-chart-x { position: relative; height: 16px; margin-left: 34px; font-size: 10.5px; color: var(--fp-muted); }
.fp-chart-x > span { position: absolute; transform: translateX(-50%); white-space: nowrap; }
fp-chart.fp-chart-donut { flex-direction: row; align-items: center; gap: 12px; }
.fp-donut-track { fill: none; stroke: var(--fp-border); stroke-width: 8; }
.fp-donut-part { fill: none; stroke-width: 8; stroke-linecap: butt; }
.fp-donut-text { fill: var(--fp-text); font: 700 13px var(--fp-font); }
.fp-donut-words { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.fp-donut-words > span { font-size: 11px; color: var(--fp-muted); }
fp-chart.fp-chart-meter, fp-meter { display: flex; flex-direction: column; gap: 5px; }
.fp-meter-head { display: flex; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.fp-meter { display: flex; gap: 2px; height: 8px; border-radius: 999px; background: var(--fp-sunken); overflow: hidden; }
.fp-meter > span { height: 100%; min-width: 2px; }
.fp-spark polyline { fill: none; stroke-width: 1.6; stroke-linejoin: round; vector-effect: non-scaling-stroke; }

/* JSON */
.fp-json { font: 12px/1.65 var(--fp-font-mono); font-variant-ligatures: none; overflow: auto; }
.fp-j-row { white-space: pre-wrap; word-break: break-word; }
.fp-j-node { cursor: pointer; border-radius: 4px; outline: none; }
.fp-j-node:hover { background: var(--fp-hover); }
.fp-j-node:focus-visible { box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--fp-brand) 50%, transparent); }
.fp-j-chev { display: inline-flex; width: 16px; justify-content: center; color: var(--fp-muted); }
.fp-j-chev::before { content: '▸'; font-size: 10px; }
.fp-j-node[aria-expanded="true"] .fp-j-chev::before { content: '▾'; }
.fp-j-key { color: var(--fp-text); }
.fp-j-index { color: var(--fp-muted); }
.fp-j-sum, .fp-j-null { color: var(--fp-muted); }
.fp-j-string { color: #4ea870; }
.fp-j-number { color: var(--fp-info); }
.fp-j-bool { color: #c084fc; }
.fp-j-oid { color: #d19a66; }
.fp-j-date { color: #e5a50a; }
.fp-j-other { color: var(--fp-text-2); }
.fp-j-more { all: unset; color: var(--fp-brand); cursor: pointer; font: 11px var(--fp-font); }

/* Log */
fp-log { display: flex; flex-direction: column; min-height: 0; border: 1px solid var(--fp-border); border-radius: var(--fp-radius-md); background: var(--fp-sunken); overflow: hidden; }
.fp-log-bar { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--fp-border); }
.fp-log-bar input { height: 26px; flex: 1; }
.fp-log-bar button[aria-pressed="true"] { color: var(--fp-brand); background: color-mix(in srgb, var(--fp-brand) 12%, transparent); }
.fp-log-count { font-size: 11px; color: var(--fp-muted); white-space: nowrap; }
.fp-log-lines { flex: 1; min-height: 80px; overflow: auto; padding: 6px 0; font: 11.5px/1.6 var(--fp-font-mono); font-variant-ligatures: none; outline: none; }
.fp-log-line { padding: 0 10px; white-space: pre; }
.fp-log-lines.wrap .fp-log-line { white-space: pre-wrap; word-break: break-word; }
.fp-log-line time { color: var(--fp-muted); margin-right: 10px; }
.fp-log-line.error { color: var(--fp-error); background: color-mix(in srgb, var(--fp-error) 7%, transparent); }
.fp-log-line.warn { color: var(--fp-warn); }
.fp-log-line.debug { color: var(--fp-muted); }
.fp-a-bold { font-weight: 700; } .fp-a-fg-red { color: #f87171; } .fp-a-fg-green { color: #4ade80; } .fp-a-fg-yellow { color: #facc15; }
.fp-a-fg-blue { color: #60a5fa; } .fp-a-fg-magenta { color: #e879f9; } .fp-a-fg-cyan { color: #22d3ee; } .fp-a-fg-white { color: var(--fp-text); } .fp-a-fg-black { color: var(--fp-muted); }

/* Timeline: <ol class="fp-timeline"><li data-tone="ok"><time>14:02</time><b>Deployed</b><span>by ada</span></li></ol> */
.fp-timeline { list-style: none; margin: 0; padding: 0 0 0 4px; display: flex; flex-direction: column; }
.fp-timeline > li { position: relative; display: grid; grid-template-columns: 70px 1fr; column-gap: 14px; padding: 0 0 12px 14px; }
.fp-timeline > li::before { content: ''; position: absolute; left: 0; top: 6px; width: 8px; height: 8px; border-radius: 50%; background: var(--fp-muted); box-shadow: 0 0 0 3px var(--fp-bg); }
.fp-timeline > li::after { content: ''; position: absolute; left: 3.5px; top: 16px; bottom: 0; width: 1px; background: var(--fp-border); }
.fp-timeline > li:last-child::after { display: none; }
.fp-timeline > li[data-tone="ok"]::before { background: var(--fp-ok); } .fp-timeline > li[data-tone="warn"]::before { background: var(--fp-warn); }
.fp-timeline > li[data-tone="error"]::before { background: var(--fp-error); } .fp-timeline > li[data-tone="info"]::before { background: var(--fp-info); }
.fp-timeline time { grid-row: span 2; font-size: 11px; color: var(--fp-muted); font-variant-numeric: tabular-nums; }
.fp-timeline > li > span { color: var(--fp-text-2); font-size: 11.5px; }

/* Properties: <dl class="fp-props"><dt>Address</dt><dd data-copy>…</dd></dl> */
dl.fp-props { margin: 0; display: grid; grid-template-columns: minmax(80px, max-content) minmax(0, 1fr) auto; align-items: center; }
dl.fp-props > dt { padding: 6px 12px 6px 0; color: var(--fp-muted); font-size: 11.5px; border-bottom: 1px solid var(--fp-border); align-self: stretch; display: flex; align-items: center; }
dl.fp-props > dd { margin: 0; padding: 6px 0; min-width: 0; overflow-wrap: anywhere; border-bottom: 1px solid var(--fp-border); grid-column: 2; align-self: stretch; display: flex; align-items: center; }
dl.fp-props > dd:not(:has(+ .fp-copy)) { grid-column: 2 / 4; }
dl.fp-props > .fp-copy { grid-column: 3; border-bottom: 1px solid var(--fp-border); border-radius: 0; height: 100%; }

/* Overlays */
.fp-scrim { position: fixed; z-index: 900; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; background: rgba(2, 10, 15, .55); }
fp-dialog { display: none; }
.fp-scrim > fp-dialog { display: flex; flex-direction: column; gap: 12px; width: min(440px, 100%); max-height: 100%; overflow: auto; padding: 16px; border-radius: var(--fp-radius-lg); background: var(--fp-card); border: 1px solid var(--fp-border-2); box-shadow: 0 18px 44px rgba(0,0,0,.45); }
.fp-scrim > fp-dialog[data-wide] { width: min(680px, 100%); }
.fp-dialog-head { display: flex; align-items: center; gap: 8px; }
.fp-dialog-head h2 { flex: 1; font-size: 14px; }
fp-dialog footer, fp-popover footer { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
fp-menu, fp-popover { display: none; }
fp-menu[data-open], fp-popover[data-open] { display: flex; position: fixed; z-index: 950; flex-direction: column; background: var(--fp-card); border: 1px solid var(--fp-border-2); border-radius: var(--fp-radius-md); box-shadow: var(--fp-shadow); }
fp-menu[data-open] { min-width: 180px; max-width: 320px; padding: 5px; }
fp-menu > button, fp-menu > .fp-menu-sub { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 9px; height: var(--fp-control-h); padding: 0 10px; border-radius: 6px; font: 400 12.5px var(--fp-font); color: var(--fp-text); cursor: pointer; white-space: nowrap; }
fp-menu > button:hover, fp-menu > button:focus, fp-menu > .fp-menu-sub:hover, fp-menu > .fp-menu-sub:focus, fp-menu > .fp-menu-sub[aria-expanded="true"] { background: var(--fp-hover); }
fp-menu > button.danger { color: var(--fp-error); }
fp-menu > button[disabled] { opacity: .45; cursor: default; }
fp-menu > button > i[data-icon], fp-menu > .fp-menu-sub > i[data-icon] { color: var(--fp-text-2); }
fp-menu > button.danger > i[data-icon] { color: var(--fp-error); }
.fp-menu-gap { width: 1.15em; flex: none; }
.fp-menu-label { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.fp-menu-key { color: var(--fp-muted); font-size: 11px; }
.fp-menu-tick { width: 12px; height: 7px; border-left: 2px solid transparent; border-bottom: 2px solid transparent; transform: rotate(-45deg) translateY(-2px); }
.fp-menu-tick.on { border-color: var(--fp-brand); }
.fp-menu-more { width: 6px; height: 6px; border-right: 1.5px solid var(--fp-muted); border-bottom: 1.5px solid var(--fp-muted); transform: rotate(-45deg); }
fp-menu > hr { margin: 4px 2px; }
fp-popover[data-open] { width: 280px; max-width: calc(100vw - 16px); padding: 12px; gap: 10px; }

/* Form checks */
[aria-invalid="true"] { border-color: var(--fp-error) !important; }
.fp-field-error { display: flex; align-items: center; gap: 5px; font-size: 11px; color: var(--fp-error); }
.fp-field-error::before { content: '!'; display: inline-flex; align-items: center; justify-content: center; width: 12px; height: 12px; border-radius: 50%; border: 1.3px solid currentColor; font-size: 8.5px; font-weight: 800; }

/* Segmented, chips, pager, steps */
.fp-segmented { display: inline-flex; padding: 2px; gap: 2px; border-radius: 8px; background: var(--fp-sunken); border: 1px solid var(--fp-border); max-width: 100%; }
.fp-segmented > button { height: var(--fp-control-h-sm); padding: 0 10px; border: none; background: transparent; color: var(--fp-text-2); font-size: 11.5px; border-radius: 6px; }
.fp-segmented > button[aria-checked="true"] { background: var(--fp-card); color: var(--fp-text); box-shadow: 0 1px 2px rgba(0,0,0,.15); }
.fp-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-height: 32px; padding: 3px 6px; border-radius: var(--fp-radius); border: 1px solid var(--fp-border); background: var(--fp-bg); cursor: text; }
.fp-chips:focus-within { border-color: var(--fp-brand); }
.fp-chip { display: inline-flex; align-items: center; gap: 3px; height: 22px; padding: 0 3px 0 9px; border-radius: 999px; background: var(--fp-hover); border: 1px solid var(--fp-border-2); font-size: 11.5px; white-space: nowrap; }
button.fp-chip.suggest { padding: 0 9px; font-weight: 500; cursor: pointer; }
.fp-chip-x { all: unset; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; color: var(--fp-muted); cursor: pointer; font-size: 11px; }
.fp-chip-x:hover { background: var(--fp-border); color: var(--fp-text); }
input.fp-chips-input { all: unset; flex: 1; min-width: 80px; height: 22px; font-size: 12px; color: var(--fp-text); }
.fp-chips-suggest { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; font-size: 11px; }
.fp-chips-suggest:empty { display: none; }
.fp-pager { display: inline-flex; align-items: center; gap: 2px; }
.fp-pager-words { padding: 0 8px; font-size: 11.5px; color: var(--fp-text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
ol.fp-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
ol.fp-steps > li { display: flex; align-items: center; gap: 8px; color: var(--fp-muted); }
ol.fp-steps > li[data-state="now"] { color: var(--fp-text); font-weight: 650; }
ol.fp-steps > li[data-state="done"] { color: var(--fp-brand); }
.fp-step-dot { width: 22px; height: 22px; flex: none; border-radius: 50%; border: 2px solid currentColor; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; box-sizing: border-box; }
li[data-state="done"] > .fp-step-dot { background: var(--fp-brand); border-color: var(--fp-brand); }
li[data-state="done"] > .fp-step-dot::before { content: ''; width: 8px; height: 4px; border-left: 2px solid var(--fp-on-brand); border-bottom: 2px solid var(--fp-on-brand); transform: rotate(-45deg) translate(1px, -1px); }
@container fp (min-width: 600px) { fp-steps[data-row] ol.fp-steps { flex-direction: row; } }

/* Tabs that close, copy buttons, drop zones, markdown, error card */
.fp-tabs > .fp-tab { flex: 1; display: flex; align-items: center; border-radius: 6px; }
.fp-tabs > .fp-tab > button:first-child { flex: 1; height: calc(var(--fp-control-h) - 4px); border: none; background: transparent; color: var(--fp-text-2); font-size: 11.5px; padding-right: 4px; }
.fp-tabs > .fp-tab[aria-selected="true"] { background: var(--fp-card); box-shadow: 0 1px 2px rgba(0,0,0,.15); }
.fp-tabs > .fp-tab[aria-selected="true"] > button:first-child { color: var(--fp-text); }
.fp-tab-close { all: unset; width: 18px; height: 18px; margin-right: 4px; display: inline-flex; align-items: center; justify-content: center; border-radius: 4px; color: var(--fp-muted); cursor: pointer; font-size: 11px; }
.fp-tab-close:hover { background: var(--fp-hover); color: var(--fp-text); }
button.fp-copy { opacity: .6; }
button.fp-copy:hover, button.fp-copy:focus-visible { opacity: 1; }
.fp-drop { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; min-height: 96px; padding: 14px; border-radius: var(--fp-radius-md); border: 1.5px dashed var(--fp-border-2); color: var(--fp-text-2); text-align: center; outline: none; }
.fp-drop > i[data-icon] { font-size: 20px; color: var(--fp-muted); }
.fp-drop > b { color: var(--fp-text); }
.fp-drop.over { border-color: var(--fp-brand); background: color-mix(in srgb, var(--fp-brand) 8%, transparent); color: var(--fp-brand); }
.fp-drop:focus-visible { border-color: var(--fp-brand); }
.fp-markdown { display: flex; flex-direction: column; gap: 8px; line-height: 1.55; }
.fp-markdown h1, .fp-markdown h2, .fp-markdown h3 { font-size: 14px; text-transform: none; letter-spacing: 0; color: var(--fp-text); }
.fp-markdown ul, .fp-markdown ol { margin: 0; padding-left: 18px; color: var(--fp-text-2); }
.fp-markdown pre { margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--fp-sunken); border: 1px solid var(--fp-border); overflow: auto; font: 11.5px/1.6 var(--fp-font-mono); }
.fp-markdown pre code { border: 0; padding: 0; background: none; }
.fp-markdown blockquote { margin: 0; padding-left: 10px; border-left: 3px solid var(--fp-border-2); color: var(--fp-text-2); }
.fp-error { display: flex; gap: 10px; padding: 10px 12px; border-radius: var(--fp-radius-md); border: 1px solid color-mix(in srgb, var(--fp-error) 35%, transparent); background: color-mix(in srgb, var(--fp-error) 8%, transparent); }
.fp-error > i[data-icon] { color: var(--fp-error); font-size: 16px; margin-top: 1px; }


/* ── Customizing the parts (FilePilot 0.9.1) ── */
/* Buttons on a row of a list or a tree: shown on hover, on the chosen row and with the keys. */
.fp-row-actions { display: none; align-items: center; gap: 2px; margin-left: auto; flex: none; }
.fp-list-row:hover .fp-row-actions, .fp-list-row[aria-selected="true"] .fp-row-actions, .fp-tree-row:hover .fp-row-actions, .fp-tree-row[aria-selected="true"] .fp-row-actions, .fp-row-actions:focus-within { display: inline-flex; }
.fp-row-actions > button { height: calc(var(--fp-row-h) - 4px); width: calc(var(--fp-row-h) - 4px); }
/* A list with columns. */
.fp-list-head { display: grid; align-items: center; column-gap: 8px; padding: 0 10px; border-bottom: 1px solid var(--fp-border); flex: none; }
.fp-list-th { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 4px; height: calc(var(--fp-row-h) + 2px); font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--fp-muted); cursor: pointer; min-width: 0; overflow: hidden; white-space: nowrap; }
.fp-list-th:hover:not(:disabled) { color: var(--fp-text); }
.fp-list-th:disabled { cursor: default; }
.fp-list-th.right { justify-content: flex-end; } .fp-list-th.center { justify-content: center; }
.fp-list-th:focus-visible { outline: 2px solid color-mix(in srgb, var(--fp-brand) 55%, transparent); border-radius: 4px; }
.fp-sort { width: 0; height: 0; border-left: 4px solid transparent; border-right: 4px solid transparent; }
.fp-sort.asc { border-bottom: 5px solid var(--fp-brand); } .fp-sort.desc { border-top: 5px solid var(--fp-brand); }
.fp-list-row.cols { display: grid; column-gap: 8px; }
.fp-list-td { display: flex; align-items: center; gap: 8px; min-width: 0; overflow: hidden; white-space: nowrap; }
.fp-list-td.right { justify-content: flex-end; font-variant-numeric: tabular-nums; } .fp-list-td.center { justify-content: center; }
.fp-list-td > .fp-list-label { overflow: hidden; text-overflow: ellipsis; }
fp-list[data-multiple] .fp-list-row { user-select: none; }
/* A tree's guide lines (data-lines). */
.fp-tree-lines .fp-tree-row { background-image: repeating-linear-gradient(90deg, transparent 0 6.5px, var(--fp-border) 6.5px 7.5px, transparent 7.5px var(--fp-tree-indent, 16px)); background-position: 6px 0; background-size: calc(var(--fp-tree-depth, 0) * var(--fp-tree-indent, 16px)) 100%; background-repeat: no-repeat; }
.fp-tree-row .fp-badge { height: 17px; font-size: 10px; }
/* Charts: lines across, points that can be clicked. */
.fp-chart-limit { stroke-width: 1.5; stroke-dasharray: 5 4; fill: none; }
.fp-chart-limit-label { position: absolute; right: 4px; transform: translateY(-110%); font-size: 10.5px; font-weight: 600; pointer-events: none; }
.fp-chart-area-box.clickable { cursor: pointer; }
/* Dialogs: sizes and a drawer. */
.fp-scrim > fp-dialog[data-size="sm"] { width: min(360px, 100%); }
.fp-scrim > fp-dialog[data-size="lg"] { width: min(680px, 100%); }
.fp-scrim > fp-dialog[data-size="full"] { width: 100%; height: 100%; }
.fp-scrim.drawer { justify-content: flex-end; align-items: stretch; padding: 0; }
.fp-scrim.drawer > fp-dialog { height: 100%; max-height: none; width: min(420px, 92%); border-radius: var(--fp-radius-lg) 0 0 var(--fp-radius-lg); border-right: 0; animation: fp-drawer .16s ease-out; }
.fp-scrim.drawer > fp-dialog[data-size="lg"] { width: min(680px, 96%); }
@keyframes fp-drawer { from { transform: translateX(24px); opacity: .4; } }
/* JSON's tools, segmented sizes and icons. */
.fp-json-bar { display: flex; gap: 2px; margin-bottom: 4px; }
fp-segmented[data-size="small"] .fp-segmented > button { height: calc(var(--fp-control-h-sm) - 4px); padding: 0 8px; font-size: 11px; }
.fp-segmented > button > i[data-icon] { font-size: 13px; }
.fp-log-bar .fp-segmented > button { height: 20px; font-size: 11px; padding: 0 7px; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation-duration: .001s !important; }
}
`;
