// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => {} }));

import { collectValues, panelMarkup } from '../panelMarkup';
import { actionExtra, checkFields, enhancePanel, panelData, type PanelData } from './index';
import { cleanChart, niceMax, fmt } from './chart';
import { ansiSpans, cleanLog, levelOf } from './log';
import { ejsonText } from './json';
import { problemOf } from './form';

let hostEl: HTMLDivElement;
let shadow: ShadowRoot;
let acted: { action: string; extra: Record<string, unknown> }[];
const keep = new Map<string, unknown>();

/** The panel drawn as PluginPanelView draws it: cleaned HTML, then the parts. */
function draw(html: string, data: PanelData = {}) {
  shadow.innerHTML = panelMarkup(`<div>${html}</div>`);
  return enhancePanel({
    root: shadow,
    host: hostEl,
    data,
    keep,
    act: (action, extra = {}) => acted.push({ action, extra }),
    copy: (t) => acted.push({ action: 'copied', extra: { t } }),
    iconsChanged: () => {},
  });
}
const $ = <T extends Element = HTMLElement>(sel: string) => shadow.querySelector(sel) as unknown as T;
const $$ = (sel: string) => Array.from(shadow.querySelectorAll<HTMLElement>(sel));
const click = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
const key = (el: Element, k: string, more: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, ...more }));

beforeEach(() => {
  document.body.innerHTML = '';
  hostEl = document.createElement('div');
  document.body.append(hostEl);
  shadow = hostEl.attachShadow({ mode: 'open' });
  acted = [];
  keep.clear();
});

describe('the kit’s parts', () => {
  // (Scripts are removed by the same cleaner in the app's WebView; the test DOM cannot show it: DOMPurify keeps
  // <script> under happy-dom even with its own defaults.)
  it('keeps the kit’s elements and attributes through the HTML cleaner', () => {
    shadow.innerHTML = panelMarkup(`<div><fp-dialog heading="Add" open data-close="x"><p>hi</p></fp-dialog><fp-pager page="2" pages="5"></fp-pager></div>`);
    expect($('fp-dialog').getAttribute('heading')).toBe('Add');
    expect($('fp-dialog').hasAttribute('open')).toBe(true);
    expect($('fp-pager').getAttribute('pages')).toBe('5');
    expect(panelData({ html: '', trees: { a: [] }, nope: 1 })).toEqual({ trees: { a: [] }, charts: undefined, lists: undefined, json: undefined, logs: undefined });
  });

  it('a tree: opens, asks for children given later, keeps what is open between redraws, ticks into values', () => {
    const trees = { site: [{ id: 'root', label: 'site', icon: 'Folder', children: [{ id: 'public', label: 'public', children: 'later' }, { id: 'a.txt', label: 'a.txt', count: 3 }] }] };
    draw('<fp-tree data-tree="site" data-action="open" data-checkboxes></fp-tree>', { trees });
    expect($$('.fp-tree-row').map((r) => r.textContent)).toEqual(['site']);
    click($('.fp-tree-row [data-fp-toggle]'));
    expect($$('.fp-tree-row').map((r) => r.dataset.node)).toEqual(['root', 'public', 'a.txt']);
    // Children given later: asked for when opened, and a spinner until then.
    click($('.fp-tree-row[data-node="public"] [data-fp-toggle]'));
    expect(acted.at(-1)).toEqual({ action: 'tree-open:public', extra: { tree: 'site' } });
    expect($('.fp-tree-row[data-node="public"] .fp-tree-spin')).not.toBeNull();
    // Choosing: its action; ticking: values.
    click($('.fp-tree-row[data-node="a.txt"] .fp-tree-label'));
    expect(acted.at(-1)!.action).toBe('open:a.txt');
    click($('.fp-tree-row[data-node="root"] .fp-tree-check'));
    expect(collectValues(shadow).site).toEqual(['root', 'public', 'a.txt']);
    // The plugin gives the children and draws again: still open, still chosen and ticked.
    trees.site[0].children[0].children = [{ id: 'index.php', label: 'index.php' }] as never;
    draw('<fp-tree data-tree="site" data-action="open" data-checkboxes></fp-tree>', { trees });
    expect($$('.fp-tree-row').map((r) => r.dataset.node)).toEqual(['root', 'public', 'index.php', 'a.txt']);
    expect($('.fp-tree-row[data-node="a.txt"]').getAttribute('aria-selected')).toBe('true');
    expect(collectValues(shadow).site).toEqual(['root', 'public', 'a.txt']);
  });

  it('a tree filters, and the keyboard moves and opens', () => {
    draw('<fp-tree data-tree="t" data-find="Filter"></fp-tree>', { trees: { t: [{ id: 'a', label: 'alpha', children: [{ id: 'b', label: 'beta' }] }, { id: 'c', label: 'gamma' }] } });
    const find = $<HTMLInputElement>('.fp-tree-find');
    find.value = 'bet';
    find.dispatchEvent(new Event('input'));
    expect($$('.fp-tree-row').map((r) => r.dataset.node)).toEqual(['a', 'b']);
    find.value = '';
    find.dispatchEvent(new Event('input'));
    const first = $('.fp-tree-row');
    first.focus();
    key(first, 'ArrowRight');
    expect($$('.fp-tree-row').map((r) => r.dataset.node)).toEqual(['a', 'b', 'c']);
  });

  it('a long list draws only what shows, chooses rows, and asks for more near the end', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ id: `k${i}`, label: `key ${i}` }));
    draw('<fp-list data-list="keys" data-action="pick" data-more="more"></fp-list>', { lists: { keys: { rows: rows.slice(0, 100), total: 5000 } } });
    expect($$('.fp-list-row').length).toBeLessThan(80);
    expect($('.fp-list-inner').style.height).toBe('140000px');
    click($('.fp-list-row[data-row="2"]'));
    expect(acted.at(-1)!.action).toBe('pick:k2');
    expect(collectValues(shadow).keys).toBe('k2');
    // Scrolled near the end of the 100 given: the next ones, once.
    const scroller = $('.fp-list-scroll');
    scroller.scrollTop = 85 * 28;
    scroller.dispatchEvent(new Event('scroll'));
    scroller.dispatchEvent(new Event('scroll'));
    expect(acted.filter((a) => a.action === 'more')).toEqual([{ action: 'more', extra: { list: 'keys', from: 100 } }]);
  });

  it('charts: lines, bars, donuts and meters in the theme’s colours, with a hover card', () => {
    draw('<fp-chart data-chart="rps" aria-label="Requests"></fp-chart><fp-chart data-chart="deploys"></fp-chart><fp-chart data-chart="disk"></fp-chart><fp-meter value="41" max="50" tone="warn" unit="GB">Disk</fp-meter><fp-spark values="1,4,2,8" tone="ok"></fp-spark>', {
      charts: {
        rps: { type: 'area', x: ['14:00', '14:15', '14:30'], series: [{ name: 'Reads', values: [10, 40, 30] }, { name: 'Writes', values: [5, null, 9] }], unit: '/s' },
        deploys: { type: 'stacked', x: ['Mon', 'Tue'], series: [{ name: 'Fine', values: [3, 4], tone: 'ok' }, { name: 'Failed', values: [1, 0], tone: 'error' }] },
        disk: { type: 'donut', value: 82, max: 100, label: 'Disk', sub: '41 of 50 GB', tone: 'warn' },
      },
    });
    const [rps, deploys, disk] = $$('fp-chart');
    expect(rps.querySelectorAll('.fp-chart-line').length).toBe(3); // Writes broken by its gap
    expect(rps.querySelector('.fp-chart-legend')!.textContent).toBe('ReadsWrites');
    expect(rps.getAttribute('aria-label')).toBe('Requests');
    expect(deploys.querySelectorAll('.fp-chart-bar').length).toBe(4);
    expect((deploys.querySelector('.fp-chart-bar') as SVGElement).getAttribute('style')).toContain('var(--fp-ok)');
    expect(disk.querySelector('.fp-donut-text')!.textContent).toBe('82%');
    expect(disk.getAttribute('aria-label')).toBe('Disk: 82%, 41 of 50 GB');
    expect($('fp-meter').textContent).toContain('41 GB of 50 GB');
    expect($('fp-spark svg polyline')).not.toBeNull();
    // Hovering shows the values at that point.
    const area = rps.querySelector('.fp-chart-area-box') as HTMLElement;
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 160, right: 600, bottom: 160, x: 0, y: 0, toJSON: () => ({}) });
    area.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 50, bubbles: true }));
    const card = rps.querySelector('.fp-chart-hover') as HTMLElement;
    expect(card.hidden).toBe(false);
    expect(card.textContent).toBe('14:15Reads 40/sWrites —');
    expect(niceMax(87)).toBe(100);
    expect(niceMax(1340)).toBe(1500);
    expect(fmt(18233)).toBe('18.2k');
    expect(cleanChart({ type: 'nope', series: 'x' }).type).toBe('line');
  });

  it('JSON folds open to a depth, keeps what was folded, and reads MongoDB’s extended JSON', () => {
    const doc = { _id: { $oid: '65a1' }, total: { $numberDouble: '12.5' }, at: { $date: { $numberLong: '0' } }, customer: { name: 'Ada', tags: ['a', 'b'] } };
    draw('<fp-json data-json="doc" data-ejson></fp-json>', { json: { doc } });
    const text = () => $('.fp-json').textContent;
    expect(text()).toContain("_id: ObjectId('65a1')");
    expect(text()).toContain("at: ISODate('1970-01-01T00:00:00.000Z')");
    expect(text()).toContain('customer: { 2 fields }');
    click($('[data-path="$.customer"]'));
    expect(text()).toContain('name: "Ada"');
    draw('<fp-json data-json="doc" data-ejson></fp-json>', { json: { doc } });
    expect(text()).toContain('name: "Ada"');
    // Its own text as JSON.
    draw('<fp-json>{"a": [1, true, null]}</fp-json>');
    expect($('.fp-json').textContent).toContain('a: [ 3 items ]');
    expect(ejsonText({ $numberLong: '9' })).toEqual({ text: 'NumberLong(9)', kind: 'number' });
    expect(ejsonText({ a: 1 })).toBeNull();
  });

  it('a log: levels, terminal colours, finding, wrapping', () => {
    draw('<fp-log data-log="out" data-tools></fp-log>', { logs: { out: ['started', 'PHP Fatal error: boom', { text: 'slow', level: 'warn', time: '14:02' }, '\x1b[31mred\x1b[0m plain'] } });
    const lines = $$('.fp-log-line');
    expect(lines.map((l) => l.className)).toEqual(['fp-log-line', 'fp-log-line error', 'fp-log-line warn', 'fp-log-line']);
    expect(lines[2].querySelector('time')!.textContent).toBe('14:02');
    expect(lines[3].querySelector('.fp-a-fg-red')!.textContent).toBe('red');
    const find = $<HTMLInputElement>('.fp-log-bar input');
    find.value = 'boom';
    find.dispatchEvent(new Event('input'));
    expect($$('.fp-log-line').length).toBe(1);
    expect($('.fp-log-count').textContent).toBe('1 of 4');
    expect(levelOf({ text: '[warn] deprecated call' })).toBe('warn');
    expect(cleanLog({ lines: 'a\nb' }).lines.length).toBe(2);
    expect(ansiSpans('\x1b[1;32mok\x1b[0m').map((x) => (typeof x === 'string' ? x : x.className))).toEqual(['fp-a-bold fp-a-fg-green']);
  });

  it('menus open under their button, with icons, keys and ticks; a right-click menu gives its context', () => {
    draw(`<button data-menu="m">More</button>
      <fp-menu id="m"><button data-action="check" data-icon="RefreshCw" data-key="Ctrl+R">Check now</button><button data-action="alert" aria-checked="true">Alert</button><hr><fp-menu label="From a template"><button data-action="t1">Shop</button></fp-menu></fp-menu>
      <table><tr data-context-menu="row" data-context="status"><td>status</td></tr></table>
      <fp-menu id="row"><button data-action="remove" class="danger">Remove</button></fp-menu>`);
    const menu = $('fp-menu#m');
    expect(menu.hasAttribute('data-open')).toBe(false);
    click($('[data-menu="m"]'));
    expect(menu.hasAttribute('data-open')).toBe(true);
    expect($('[data-menu="m"]').getAttribute('aria-expanded')).toBe('true');
    expect(menu.querySelector('[data-action="check"] i[data-icon="RefreshCw"]')).not.toBeNull();
    expect(menu.querySelector('.fp-menu-key')!.textContent).toBe('Ctrl+R');
    expect(menu.querySelector('.fp-menu-tick.on')).not.toBeNull();
    // A submenu opens from its row.
    click($('.fp-menu-sub'));
    expect($('fp-menu.fp-submenu').hasAttribute('data-open')).toBe(true);
    // Escape closes it, then the menu.
    key(menu, 'Escape');
    expect($('fp-menu.fp-submenu').hasAttribute('data-open')).toBe(false);
    key(menu, 'Escape');
    expect(menu.hasAttribute('data-open')).toBe(false);
    // Right-click on a row: that menu, its context for the action.
    $('tr').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, clientX: 50, clientY: 60 }));
    expect($('fp-menu#row').hasAttribute('data-open')).toBe(true);
    expect(actionExtra($<HTMLElement>('[data-action="remove"]'))).toEqual({ context: 'status' });
    expect(actionExtra($<HTMLElement>('[data-action="check"]'))).toEqual({});
    // A click elsewhere closes it.
    $('table').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }));
    expect($('fp-menu#row').hasAttribute('data-open')).toBe(false);
  });

  it('a dialog covers the panel while open, Escape and ✕ run its close action; a popover opens under its button', () => {
    draw(`<fp-dialog heading="Add a check" open data-close="cancel"><input name="url"><footer><button class="primary" data-action="add">Add</button></footer></fp-dialog>
      <button data-popover="f">Filter</button><fp-popover id="f"><label><input type="checkbox" name="down"> Down</label></fp-popover>`);
    const scrim = $('.fp-scrim');
    expect(scrim.querySelector('fp-dialog')!.getAttribute('role')).toBe('dialog');
    expect(scrim.querySelector('.fp-dialog-head h2')!.textContent).toBe('Add a check');
    key(scrim.querySelector('input')!, 'Escape');
    expect(acted.at(-1)!.action).toBe('cancel');
    click(scrim.querySelector('[aria-label="Close"]')!);
    expect(acted.at(-1)!.action).toBe('cancel');
    click($('[data-popover="f"]'));
    expect($('fp-popover#f').hasAttribute('data-open')).toBe(true);
    // A dialog without `open` is not shown.
    draw('<fp-dialog heading="Hidden"><p>x</p></fp-dialog>');
    expect($('.fp-scrim')).toBeNull();
  });

  it('fields check themselves: the first wrong one is marked and gets the keys', () => {
    draw(`<div data-form><input name="host" data-required><input name="port" data-min="1" data-max="65535" value="70000"><input name="mail" type="email" value="ada"><input name="code" data-pattern="[a-z]+" data-error="Lower case letters" value="AB"><button class="primary" data-action="save">Save</button></div>
      <fp-dialog heading="Other"><input name="x" data-required></fp-dialog>`);
    const form = $('[data-form]');
    expect(checkFields(form)).toBe(false);
    const errors = $$('.fp-field-error').map((e) => e.textContent);
    expect(errors).toEqual(['Needed', 'From 1 to 65535', 'An email address, e.g. ada@example.com', 'Lower case letters']);
    expect(shadow.activeElement).toBe($('[name="host"]'));
    // Fixed as typed.
    const host = $<HTMLInputElement>('[name="host"]');
    host.value = 'cache.example.com';
    host.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(host.hasAttribute('aria-invalid')).toBe(false);
    expect(problemOf(Object.assign(document.createElement('input'), { value: '12' }))).toBeNull();
    // The closed dialog's field is not this form's business.
    for (const [n, v] of [['port', '6379'], ['mail', 'ada@example.com'], ['code', 'ab']]) $<HTMLInputElement>(`[name="${n}"]`).value = v;
    expect(checkFields(shadow.querySelector('.fp-root')!)).toBe(true);
  });

  it('segmented controls, chips, pagers, steps, skeletons, copy buttons, closable tabs and markdown', () => {
    draw(`<fp-segmented name="view" value="table" data-action="view">list:List,table:Table,JSON</fp-segmented>
      <fp-chips name="tags" data-suggest="staging,cache">production,shop</fp-chips>
      <fp-pager data-action="page" from="41" to="60" total="4812" size="20"></fp-pager>
      <fp-steps value="2">Connect,Choose,Done</fp-steps><fp-skeleton lines="3"></fp-skeleton>
      <dl class="fp-props"><dt>Address</dt><dd data-copy>https://x.example</dd></dl>
      <div class="fp-tabs"><button data-action="tab:1" aria-selected="true" data-close="close:1">orders</button></div>
      <fp-markdown># Hi\n\n- one\n\n<img src=x onerror=alert(1)></fp-markdown>`);
    expect(collectValues(shadow).view).toBe('table');
    click($('.fp-segmented [data-value="JSON"]'));
    expect(acted.at(-1)).toEqual({ action: 'view', extra: { view: 'JSON' } });
    expect(collectValues(shadow).view).toBe('JSON');
    expect(collectValues(shadow).tags).toEqual(['production', 'shop']);
    const input = $<HTMLInputElement>('.fp-chips-input');
    input.value = 'eu-west';
    key(input, 'Enter');
    click($('.fp-chip.suggest'));
    expect(collectValues(shadow).tags).toEqual(['production', 'shop', 'eu-west', 'staging']);
    click($('[aria-label="Remove shop"]'));
    expect(collectValues(shadow).tags).toEqual(['production', 'eu-west', 'staging']);
    expect($('.fp-pager-words').textContent).toBe('41–60 of 4,812');
    expect($('[aria-label="Next page"]').getAttribute('data-action')).toBe('page:4');
    expect($$('ol.fp-steps li').map((l) => l.dataset.state)).toEqual(['done', 'now', 'next']);
    expect($$('fp-skeleton .fp-skel').length).toBe(3);
    click($('.fp-copy'));
    expect(acted.at(-1)).toEqual({ action: 'copied', extra: { t: 'https://x.example' } });
    expect($('.fp-tab .fp-tab-close').getAttribute('data-action')).toBe('close:1');
    expect($('fp-markdown h1')!.textContent).toBe('Hi');
    expect($('fp-markdown img')).toBeNull();
  });

  it('one part that fails leaves the others working', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    draw('<fp-tree data-tree="t"></fp-tree><fp-log>one</fp-log>', { trees: { t: [{ id: 'a', label: 'a' }] }, charts: null as never });
    expect($$('.fp-tree-row').length).toBe(1);
    expect($$('.fp-log-line').length).toBe(1);
    warn.mockRestore();
  });

  it('customizing a list: columns with headers, sorting (here or by the plugin), several rows, row buttons, a row menu', () => {
    const lists = {
      keys: {
        columns: [{ key: 'name', title: 'Key' }, { key: 'size', title: 'Size', align: 'right', width: 80 }],
        actions: [{ id: 'del', icon: 'Trash2', label: 'Delete' }],
        rows: [
          { id: 'a', label: 'alpha', cells: { size: '1,200' } },
          { id: 'b', label: 'beta', cells: { size: '30' } },
          { id: 'c', label: 'gamma', cells: { size: '450' } },
        ],
      },
    };
    draw('<fp-list data-list="keys" data-multiple data-action="open" data-row-menu="m"></fp-list><fp-menu id="m"><button data-action="x">X</button></fp-menu>', { lists });
    expect($$('.fp-list-th').map((t) => t.textContent)).toEqual(['Key', 'Size']);
    expect($('.fp-list-row').getAttribute('style')).toContain('grid-template-columns:minmax(0, 1fr) 80px 32px');
    // Sorting by size, as numbers ("1,200" after "450").
    click($$('.fp-list-th')[1]);
    expect($$('.fp-list-row').map((r) => r.querySelector('.fp-list-label')!.textContent)).toEqual(['beta', 'gamma', 'alpha']);
    click($$('.fp-list-th')[1]);
    expect($$('.fp-list-row').map((r) => r.querySelector('.fp-list-label')!.textContent)).toEqual(['alpha', 'gamma', 'beta']);
    expect($$('.fp-list-th')[1].getAttribute('aria-sort')).toBe('descending');
    // Several rows: Shift chooses those between.
    click($('.fp-list-row[data-row="0"]'));
    $('.fp-list-row[data-row="2"]').dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, shiftKey: true }));
    expect(collectValues(shadow).keys).toEqual(['a', 'c', 'b']);
    // A row's button runs its action with the row's id; the row's right-click menu gets its id.
    click($('.fp-list-row[data-row="1"] [data-row-action="del"]'));
    expect(acted.at(-1)!.action).toBe('del:c');
    expect($('.fp-list-row[data-row="1"]').dataset.context).toBe('c');
    // The plugin sorts: an action, not a sort here.
    draw('<fp-list data-list="keys" data-sort="sort"></fp-list>', { lists });
    click($$('.fp-list-th')[0]);
    expect(acted.at(-1)).toEqual({ action: 'sort:name:asc', extra: { list: 'keys' } });
  });

  it('customizing a tree: buttons on nodes, badges, guide lines, a menu per node', () => {
    draw('<fp-tree data-tree="t" data-lines data-indent="20" data-row-menu="m"></fp-tree>', {
      trees: { t: { actions: [{ id: 'refresh', icon: 'RefreshCw', label: 'Refresh' }], nodes: [{ id: 'db0', label: 'db0', badge: '13', children: [{ id: 'k', label: 'k', actions: [] }] }] } },
    });
    expect($('fp-tree').classList.contains('fp-tree-lines')).toBe(true);
    expect($('.fp-tree-row .fp-badge').textContent).toBe('13');
    click($('.fp-tree-row [data-row-action="refresh"]'));
    expect(acted.at(-1)!.action).toBe('refresh:db0');
    expect($('.fp-tree-row').dataset.context).toBe('db0');
    click($('.fp-tree-row [data-fp-toggle]'));
    const child = $('.fp-tree-row[data-node="k"]');
    expect(child.getAttribute('style')).toContain('padding-left:26px');
    expect(child.querySelector('[data-row-action]')).toBeNull();
  });

  it('customizing a chart: own colours, a line across, smooth, no legend, clicking a point', () => {
    draw('<fp-chart data-chart="c" data-action="point"></fp-chart>', {
      charts: { c: { type: 'line', x: ['a', 'b', 'c'], smooth: true, legend: false, series: [{ name: 'ms', values: [1, 5, 2], color: '#ff0000' }], lines: [{ value: 4, label: 'Limit', tone: 'error' }] } },
    });
    const line = $('.fp-chart-line');
    expect(line.getAttribute('style')).toContain('#ff0000');
    expect(line.getAttribute('d')).toContain('C');
    expect($('.fp-chart-legend')).toBeNull();
    expect($('.fp-chart-limit')).not.toBeNull();
    expect($('.fp-chart-limit-label').textContent).toBe('Limit');
    const area = $('.fp-chart-area-box');
    area.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 160, right: 600, bottom: 160, x: 0, y: 0, toJSON: () => ({}) });
    area.dispatchEvent(new MouseEvent('click', { clientX: 590, clientY: 40, bubbles: true }));
    expect(acted.at(-1)).toEqual({ action: 'point:2', extra: { x: 'c', chart: 'c' } });
  });

  it('customizing overlays: a drawer that a click outside does not close', () => {
    draw('<fp-dialog heading="Details" open data-close="close" data-placement="right" data-no-dismiss data-size="lg"><p>x</p></fp-dialog>');
    const scrim = $('.fp-scrim');
    expect(scrim.classList.contains('drawer')).toBe(true);
    scrim.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(acted).toEqual([]);
    key(scrim.querySelector('p')!, 'Escape');
    expect(acted.at(-1)!.action).toBe('close');
  });

  it('customizing JSON, logs and segmented controls: JSON tools, a level filter, icons', () => {
    draw('<fp-json data-json="d" data-tools data-open="0"></fp-json>', { json: { d: { a: { b: { c: 1 } } } } });
    expect($('.fp-json').textContent).toContain('{ 1 field }');
    click($$('.fp-json-bar button')[0]);
    expect($('.fp-json').textContent).toContain('c: 1');
    click($$('.fp-json-bar button')[2]);
    expect(acted.at(-1)).toEqual({ action: 'copied', extra: { t: '{\n  "a": {\n    "b": {\n      "c": 1\n    }\n  }\n}' } });
    draw('<fp-log data-log="l" data-tools></fp-log>', { logs: { l: ['ok', 'WARN slow', 'ERROR boom'] } });
    click($$('.fp-log-bar .fp-segmented button')[2]);
    expect($$('.fp-log-line').map((l) => l.textContent)).toEqual(['ERROR boom']);
    click($$('.fp-log-bar .fp-segmented button')[1]);
    expect($$('.fp-log-line').length).toBe(2);
    draw('<fp-segmented name="v">list:List:List,grid::Table2</fp-segmented>');
    const [list, grid] = $$('.fp-segmented button');
    expect(list.querySelector('i[data-icon="List"]')).not.toBeNull();
    expect(grid.getAttribute('aria-label')).toBe('grid');
  });
});

describe('customizing the look', () => {
  it('a plugin’s own <style> with the kit’s tokens is kept, after the kit’s, so its values win', () => {
    const out = panelMarkup('<style>:host { --fp-accent: #7c3aed; --fp-radius: 4px; }</style><div class="fp-compact">x</div>');
    const kitEnd = out.indexOf('</style>');
    const mine = out.indexOf('--fp-accent: #7c3aed');
    expect(out.slice(0, kitEnd)).toContain('--fp-radius-md');
    expect(mine).toBeGreaterThan(kitEnd);
    expect(out).toContain('class="fp-compact"');
  });

  // (In Chrome the cleaner dropped a heading like "Rename user:1" as a link to an unknown scheme, until the kit's
  // attributes were marked as no links; the test DOM's cleaner keeps it either way, so this guards the rest.)
  it('the kit’s attributes keep their text, colons too (a dialog about a key named user:1 keeps its heading)', () => {
    draw('<fp-dialog heading="Rename user:1" open data-close="x"><p>…</p></fp-dialog><fp-meter value="3" max="4" unit="req:s">Rate</fp-meter>');
    expect($('.fp-dialog-head h2').textContent).toBe('Rename user:1');
    expect(panelMarkup('<div><fp-meter value="3" max="4" unit="req:s">Rate</fp-meter></div>')).toContain('unit="req:s"');
    // A link's address is still checked.
    expect(panelMarkup('<a href="javascript:alert(1)">x</a>')).not.toContain('javascript:');
  });

  it('a long list with data-multiple starts with its selected row chosen, and keeps what the person chose', () => {
    const lists = { keys: { rows: ['a', 'b', 'c'], selected: 'b' } };
    draw('<fp-list data-list="keys" data-multiple></fp-list>', { lists });
    expect(collectValues(shadow).keys).toEqual(['b']);
    $('.fp-list-row[data-row="2"]').dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, ctrlKey: true }));
    draw('<fp-list data-list="keys" data-multiple></fp-list>', { lists });
    expect(collectValues(shadow).keys).toEqual(['b', 'c']);
  });

  it('badges in colours of the plugin’s own, with readable text; anything but #rrggbb is left out', () => {
    draw('<fp-list data-list="keys"></fp-list><fp-tree data-tree="t"></fp-tree>', {
      lists: { keys: { rows: [{ id: 'a', label: 'a', badge: 'hash', badgeColor: '#8A4FD3' }, { id: 'b', label: 'b', badge: 'json', badgeColor: '#F5D90A' }, { id: 'c', label: 'c', badge: 'x', badgeColor: 'red;background:url(x)' }] } },
      trees: { t: [{ id: 'n', label: 'n', badge: 'big', tone: 'warn' }, { id: 'm', label: 'm', badge: 'set', badgeColor: '#D97A0B' }] },
    });
    const [hash, json, bad] = $$('.fp-list-row .fp-badge');
    expect(hash.getAttribute('style')).toContain('background:#8A4FD3;color:#ffffff');
    expect(json.getAttribute('style')).toContain('background:#F5D90A;color:#04131b');
    expect(bad.getAttribute('style')).toBeNull();
    const [big, set] = $$('.fp-tree-row .fp-badge');
    expect(big.className).toBe('fp-badge warn');
    expect(set.getAttribute('style')).toContain('background:#D97A0B');
  });

  it('a tree with data-folders="toggle": folders open and close on a click, the rest are chosen; it follows the plugin’s choice', () => {
    const trees = { t: [{ id: 'f', label: 'user:', children: [{ id: '1', label: '1' }, { id: '2', label: '2' }] }] };
    draw('<fp-tree data-tree="t" data-action="key" data-folders="toggle" selected="1" data-open="f"></fp-tree>', { trees });
    expect($('.fp-tree-row[aria-selected="true"]').dataset.node).toBe('1');
    click($('.fp-tree-row[data-node="f"] .fp-tree-label'));
    expect(acted).toEqual([]);
    expect($$('.fp-tree-row').length).toBe(1);
    click($('.fp-tree-row[data-node="f"] .fp-tree-label'));
    click($('.fp-tree-row[data-node="2"] .fp-tree-label'));
    expect(acted.at(-1)!.action).toBe('key:2');
    // Drawn again with the same choice: the person's stays; with a new one from the plugin: that one.
    draw('<fp-tree data-tree="t" data-action="key" data-folders="toggle" selected="1" data-open="f"></fp-tree>', { trees });
    expect($('.fp-tree-row[aria-selected="true"]').dataset.node).toBe('2');
    draw('<fp-tree data-tree="t" data-action="key" data-folders="toggle" selected="2" data-open="f"></fp-tree>', { trees });
    draw('<fp-tree data-tree="t" data-action="key" data-folders="toggle" selected="1" data-open="f"></fp-tree>', { trees });
    expect($('.fp-tree-row[aria-selected="true"]').dataset.node).toBe('1');
  });

  it('a long list shows the row the plugin chose (once: scrolling away later is left alone)', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(280);
    try {
      const rows = Array.from({ length: 500 }, (_, i) => ({ id: `k${i}`, label: `key ${i}` }));
      draw('<fp-list data-list="keys"></fp-list>', { lists: { keys: { rows, selected: 'k300' } } });
      const scroller = $('.fp-list-scroll');
      // Row 300 (28 px rows) in the middle of the 280 px it shows.
      expect(scroller.scrollTop).toBe(300 * 28 - (280 - 28) / 2);
      expect($('.fp-list-row[aria-selected="true"]')?.textContent).toContain('key 300');
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll'));
      draw('<fp-list data-list="keys"></fp-list>', { lists: { keys: { rows, selected: 'k300' } } });
      expect($('.fp-list-scroll').scrollTop).toBe(0);
      // Another row chosen by the plugin: shown.
      draw('<fp-list data-list="keys"></fp-list>', { lists: { keys: { rows, selected: 'k40' } } });
      expect($('.fp-list-scroll').scrollTop).toBe(40 * 28 - (280 - 28) / 2);
    } finally {
      height.mockRestore();
    }
  });

  it('a narrow chart shows fewer labels under it, so they never run together', () => {
    const x = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`);
    const charts = { c: { type: 'line', x, series: [{ name: 'n', values: x.map((_, i) => i) }] } };
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(240);
    try {
      draw('<fp-chart data-chart="c"></fp-chart>', { charts });
      expect($$('.fp-chart-x > span').length).toBeLessThanOrEqual(4);
    } finally {
      width.mockRestore();
    }
    draw('<fp-chart data-chart="c"></fp-chart>', { charts });
    expect($$('.fp-chart-x > span').length).toBe(8);
  });

  it('a chart’s axis labels sit on their grid lines, top to bottom', () => {
    draw('<fp-chart data-chart="c" data-height="100"></fp-chart>', { charts: { c: { type: 'line', x: ['a', 'b'], max: 100, series: [{ name: 'n', values: [10, 80] }] } } });
    expect($$('.fp-chart-y > span').map((s) => [s.textContent, (s as HTMLElement).style.top])).toEqual([
      ['100', '0%'],
      ['75', '25%'],
      ['50', '50%'],
      ['25', '75%'],
      ['0', '100%'],
    ]);
  });
});
