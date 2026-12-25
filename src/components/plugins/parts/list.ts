/**
 * <fp-list data-list="id" data-action="open" data-more="more">: a long list FilePilot draws from render()'s
 * lists[id], only the rows on screen at a time (100,000 rows scroll smoothly).
 *
 *   { rows, total, selected, columns, actions }
 *   rows: text, or { id, label, sub, icon, tone, badge, badgeColor: '#rrggbb', right, cells: { <column key>: value } }
 *   columns: [{ key, title, width, align: 'right', sort: false }]: a table with headers; a click on a header sorts
 *            the rows given (data-sort="sort": the plugin sorts instead, sort:<key>:<asc|desc>)
 *   actions: [{ id, icon, label }]: buttons on each row, shown on hover; a click runs <id>:<row id>
 *
 * Choosing a row runs <data-action>:<row id>; values[<list id>] = the chosen row's id, or with data-multiple the
 * ids chosen (Ctrl and Shift choose several). data-row-menu="menu": a right-click on a row opens that <fp-menu>,
 * values.context = the row's id. Near the end of the rows given (total above them), <data-more> runs once.
 * Row height: data-row-height, else the panel's --fp-row-h (more with a sub line).
 */
import { badgeOf, h, hexColor, icon, setValue, text, tone } from './dom';
import type { Part, PartsHost } from './types';

export interface ListColumn {
  key: string;
  title: string;
  width?: string;
  align?: 'right' | 'center';
  sort: boolean;
}
export interface ListAction {
  id: string;
  icon?: string;
  label: string;
}
export interface ListRow {
  id: string;
  label: string;
  sub?: string;
  icon?: string;
  tone?: string;
  badge?: string;
  badgeColor?: string;
  right?: string;
  cells?: Record<string, string>;
}
export interface ListSpec {
  rows: ListRow[];
  total: number;
  selected: string | null;
  columns: ListColumn[];
  actions: ListAction[];
}

const MAX_ROWS = 100000;
const ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;

export function cleanList(raw: unknown): ListSpec {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : { rows: raw };
  const list = Array.isArray(o.rows) ? o.rows.slice(0, MAX_ROWS) : [];
  const columns = (Array.isArray(o.columns) ? o.columns : []).slice(0, 12).flatMap((c): ListColumn[] => {
    const x = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const key = text(x.key, 60);
    if (!key) return [];
    const width = /^\d{1,4}(px|%|fr)?$/.test(String(x.width ?? '')) ? (String(x.width).match(/\d$/) ? `${x.width}px` : String(x.width)) : undefined;
    return [{ key, title: text(x.title ?? key, 60), width, align: x.align === 'right' || x.align === 'center' ? x.align : undefined, sort: x.sort !== false }];
  });
  const actions = (Array.isArray(o.actions) ? o.actions : []).slice(0, 4).flatMap((a): ListAction[] => {
    const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
    const id = text(x.id, 80);
    return ID_RE.test(id) ? [{ id, icon: x.icon ? text(x.icon, 40) : undefined, label: text(x.label ?? id, 60) }] : [];
  });
  const rows = list.map((r, i): ListRow => {
    if (r === null || typeof r !== 'object') return { id: text(r, 300) || String(i), label: text(r, 500) };
    const x = r as Record<string, unknown>;
    const cells = x.cells && typeof x.cells === 'object' ? Object.fromEntries(Object.entries(x.cells as Record<string, unknown>).slice(0, 12).map(([k, v]) => [k, text(v, 300)])) : undefined;
    return {
      id: text(x.id ?? x.label ?? i, 300),
      label: text(x.label ?? x.id, 500),
      sub: x.sub ? text(x.sub, 300) : undefined,
      icon: x.icon ? text(x.icon, 40) : undefined,
      tone: tone(x.tone),
      badge: x.badge ? text(x.badge, 40) : undefined,
      badgeColor: hexColor(x.badgeColor),
      right: x.right ? text(x.right, 60) : undefined,
      cells,
    };
  });
  const total = Number.isFinite(Number(o.total)) ? Math.max(rows.length, Math.floor(Number(o.total))) : rows.length;
  return { rows, total, selected: o.selected === undefined || o.selected === null ? null : text(o.selected, 300), columns, actions };
}

/** A row's value in a column: its cell, else the label for the first column. */
const cellOf = (r: ListRow, c: ListColumn, first: boolean) => r.cells?.[c.key] ?? (first ? r.label : '');

/** Compares cells as numbers when both read as numbers ("1,204", "3.5 MB" by its number), else as text. */
export function compareCells(a: string, b: string): number {
  const num = (s: string) => {
    const m = /^-?[\d,]*\.?\d+/.exec(s.trim());
    return m ? Number(m[0].replace(/,/g, '')) : NaN;
  };
  const x = num(a);
  const y = num(b);
  if (!Number.isNaN(x) && !Number.isNaN(y) && x !== y) return x - y;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

interface Keep {
  scroll: number;
  selected: string | null;
  chosen: Set<string>;
  anchor: number;
  askedAt: number;
  focus: number;
  sort: { key: string; dir: 'asc' | 'desc' } | null;
  /** The row the plugin last gave as selected: a new one is brought into view, once. */
  given: string | null;
}

export const listPart: Part = (host: PartsHost) => {
  const undo: (() => void)[] = [];
  for (const el of Array.from(host.root.querySelectorAll<HTMLElement>('fp-list[data-list]'))) undo.push(drawList(host, el));
  return () => undo.forEach((u) => u());
};

type Drawn = HTMLElement & { fpUndo?: () => void };

function drawList(host: PartsHost, el: Drawn): () => void {
  // Drawn again (sorted): what the last drawing set up goes first.
  el.fpUndo?.();
  el.fpUndo = undefined;
  const id = el.dataset.list || '';
  const spec = cleanList(host.data.lists?.[id]);
  const key = `list:${id}`;
  const keep: Keep = host.keep.get(key) ?? { scroll: 0, selected: null, chosen: new Set(), anchor: -1, askedAt: -1, focus: 0, sort: null, given: null };
  host.keep.set(key, keep);
  const multiple = el.hasAttribute('data-multiple');
  let reveal = spec.selected !== null && spec.selected !== keep.given;
  keep.given = spec.selected;
  if (spec.selected !== null) {
    keep.selected = spec.selected;
    // With data-multiple the row given as selected starts chosen too, unless the person already chose others.
    if (multiple && !keep.chosen.size) keep.chosen.add(spec.selected);
  }
  const hasSub = spec.rows.some((r) => r.sub);
  const base = parseFloat(getComputedStyle(el).getPropertyValue('--fp-row-h')) || 26;
  const rowH = Math.max(18, Math.min(120, Number(el.dataset.rowHeight) || (hasSub ? base + 14 : base + 2)));
  const action = el.dataset.action;
  const more = el.dataset.more;
  const sortAction = el.dataset.sort;
  const rowMenu = el.dataset.rowMenu;
  const cols = spec.columns;
  const template = cols.length ? cols.map((c) => c.width ?? 'minmax(0, 1fr)').join(' ') + (spec.actions.length ? ` ${spec.actions.length * 26 + 6}px` : '') : '';

  // Sorted here (the rows given), unless the plugin sorts.
  let rows = spec.rows;
  if (keep.sort && !sortAction) {
    const c = cols.find((x) => x.key === keep.sort!.key);
    if (c) {
      const first = cols[0] === c;
      rows = [...rows].sort((a, b) => compareCells(cellOf(a, c, first), cellOf(b, c, first)) * (keep.sort!.dir === 'asc' ? 1 : -1));
    }
  }

  const inner = h('div', { class: 'fp-list-inner', style: `height:${spec.total * rowH}px` });
  const scroller = h('div', { class: 'fp-list-scroll', role: cols.length ? 'grid' : 'listbox', 'aria-label': el.getAttribute('aria-label') || 'List', 'aria-multiselectable': multiple ? 'true' : null, tabindex: 0 }, inner);
  const parts: HTMLElement[] = [];
  if (cols.length) {
    const head = h(
      'div',
      { class: 'fp-list-head', role: 'row', style: `grid-template-columns:${template}` },
      ...cols.map((c) => {
        const on = keep.sort?.key === c.key ? keep.sort.dir : null;
        const b = h('button', { type: 'button', class: `fp-list-th${c.align ? ` ${c.align}` : ''}`, role: 'columnheader', 'aria-sort': on === 'asc' ? 'ascending' : on === 'desc' ? 'descending' : 'none', disabled: !c.sort }, c.title, on ? h('span', { class: `fp-sort ${on}`, 'aria-hidden': 'true' }) : null);
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          const dir = keep.sort?.key === c.key && keep.sort.dir === 'asc' ? 'desc' : 'asc';
          keep.sort = { key: c.key, dir };
          if (sortAction) host.act(`${sortAction}:${c.key}:${dir}`, { list: id });
          else redraw();
        });
        return b;
      }),
      spec.actions.length ? h('span', {}) : null,
    );
    parts.push(head);
  }
  parts.push(scroller);
  el.replaceChildren(...parts);
  if (!spec.rows.length) {
    scroller.replaceChildren(h('div', { class: 'fp-list-none' }, el.dataset.empty || 'Nothing here'));
    return () => {};
  }
  const value = () => (multiple ? [...keep.chosen] : keep.selected);
  setValue(el, id, value());
  const isOn = (r: ListRow) => (multiple ? keep.chosen.has(r.id) : keep.selected === r.id);

  const actionButtons = (r: ListRow) =>
    spec.actions.length
      ? h(
          'span',
          { class: 'fp-row-actions' },
          ...spec.actions.map((a) => h('button', { type: 'button', class: 'small icon quiet', 'data-row-action': a.id, 'aria-label': `${a.label}: ${r.label}`, 'data-tip': a.label }, a.icon ? icon(a.icon) : a.label)),
        )
      : null;

  const rowEl = (r: ListRow | undefined, i: number) => {
    if (!r) return h('div', { class: 'fp-list-row loading', style: `top:${i * rowH}px;height:${rowH}px` }, h('span', { class: 'fp-skel' }));
    const attrs = {
      class: `fp-list-row${cols.length ? ' cols' : ''}`,
      role: cols.length ? 'row' : 'option',
      'data-row': i,
      'aria-selected': String(isOn(r)),
      'data-tone': r.tone,
      'data-context-menu': rowMenu,
      'data-context': rowMenu ? r.id : null,
      style: `top:${i * rowH}px;height:${rowH}px${cols.length ? `;grid-template-columns:${template}` : ''}`,
    };
    if (cols.length)
      return h(
        'div',
        attrs,
        ...cols.map((c, k) =>
          h(
            'span',
            { class: `fp-list-td${c.align ? ` ${c.align}` : ''}`, role: 'gridcell' },
            k === 0 && r.tone ? h('span', { class: `fp-dot ${r.tone}` }) : null,
            k === 0 ? icon(r.icon) : null,
            h('span', { class: 'fp-list-label' }, cellOf(r, c, k === 0)),
            k === 0 && r.badge ? badgeOf(r.badge, r.badgeColor) : null,
          ),
        ),
        actionButtons(r),
      );
    return h(
      'div',
      attrs,
      r.tone ? h('span', { class: `fp-dot ${r.tone}` }) : null,
      icon(r.icon),
      h('span', { class: 'fp-list-text' }, h('span', { class: 'fp-list-label' }, r.label), r.sub ? h('span', { class: 'fp-list-sub' }, r.sub) : null),
      r.badge ? badgeOf(r.badge, r.badgeColor) : null,
      r.right ? h('span', { class: 'fp-list-right' }, r.right) : null,
      actionButtons(r),
    );
  };

  let drawnFrom = -1;
  let drawnTo = -1;
  const paint = (force = false) => {
    const top = scroller.scrollTop;
    const height = scroller.clientHeight || 400;
    const from = Math.max(0, Math.floor(top / rowH) - 8);
    const to = Math.min(spec.total, Math.ceil((top + height) / rowH) + 8);
    if (!force && from === drawnFrom && to === drawnTo) return;
    drawnFrom = from;
    drawnTo = to;
    const out: HTMLElement[] = [];
    for (let i = from; i < to; i++) out.push(rowEl(rows[i], i));
    inner.replaceChildren(...out);
    host.iconsChanged();
    // Near the end of what was given: the next ones, once.
    if (more && spec.total > spec.rows.length && to >= spec.rows.length - 20 && keep.askedAt !== spec.rows.length) {
      keep.askedAt = spec.rows.length;
      host.act(more, { list: id, from: spec.rows.length });
    }
  };
  // Sorted again: the same element, its rows in the new order (and its header).
  const redraw = () => void drawList(host, el);

  const choose = (i: number, e?: MouseEvent | KeyboardEvent) => {
    const r = rows[i];
    if (!r) return;
    keep.focus = i;
    if (multiple && e && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      if (e.shiftKey && keep.anchor >= 0) {
        const [a, b] = [Math.min(keep.anchor, i), Math.max(keep.anchor, i)];
        for (let k = a; k <= b; k++) if (rows[k]) keep.chosen.add(rows[k].id);
      } else if (keep.chosen.has(r.id)) keep.chosen.delete(r.id);
      else keep.chosen.add(r.id);
      if (!e.shiftKey) keep.anchor = i;
      setValue(el, id, value());
      paint(true);
      return;
    }
    keep.selected = r.id;
    keep.anchor = i;
    if (multiple) keep.chosen = new Set([r.id]);
    setValue(el, id, value());
    paint(true);
    if (action) host.act(`${action}:${r.id}`, {});
  };
  scroller.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const row = t.closest<HTMLElement>('.fp-list-row[data-row]');
    if (!row) return;
    e.stopPropagation();
    const b = t.closest<HTMLElement>('[data-row-action]');
    const r = rows[Number(row.dataset.row)];
    if (b && r) return host.act(`${b.dataset.rowAction}:${r.id}`, {}, b);
    choose(Number(row.dataset.row), e);
  });
  scroller.addEventListener('keydown', (e) => {
    const page = Math.max(1, Math.floor(scroller.clientHeight / rowH) - 1);
    const at = rows.findIndex((r) => r.id === keep.selected);
    const cur = at < 0 ? keep.focus : at;
    const next = { ArrowDown: cur + 1, ArrowUp: cur - 1, PageDown: cur + page, PageUp: cur - page, Home: 0, End: rows.length - 1 }[e.key];
    if (multiple && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      keep.chosen = new Set(rows.map((r) => r.id));
      setValue(el, id, value());
      return paint(true);
    }
    if (next === undefined && e.key !== 'Enter') return;
    e.preventDefault();
    if (e.key === 'Enter') return choose(cur);
    const i = Math.max(0, Math.min(rows.length - 1, next!));
    keep.selected = rows[i]?.id ?? null;
    keep.focus = i;
    if (multiple && e.shiftKey && keep.anchor >= 0) {
      keep.chosen = new Set(rows.slice(Math.min(keep.anchor, i), Math.max(keep.anchor, i) + 1).map((r) => r.id));
    } else if (multiple) {
      keep.chosen = new Set(keep.selected ? [keep.selected] : []);
      keep.anchor = i;
    }
    setValue(el, id, value());
    inView(i);
    paint(true);
  });
  const onScroll = () => {
    keep.scroll = scroller.scrollTop;
    paint();
  };
  function inView(i: number) {
    if (i * rowH < scroller.scrollTop) scroller.scrollTop = i * rowH;
    else if ((i + 1) * rowH > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = (i + 1) * rowH - scroller.clientHeight;
  }
  scroller.addEventListener('scroll', onScroll, { passive: true });
  scroller.scrollTop = keep.scroll;
  // A row the plugin chose (a key just opened, renamed or found): shown, in the middle when it was out of view.
  const revealSelected = () => {
    if (!reveal || !scroller.clientHeight) return;
    reveal = false;
    const i = rows.findIndex((r) => r.id === keep.selected);
    if (i >= 0 && (i * rowH < scroller.scrollTop || (i + 1) * rowH > scroller.scrollTop + scroller.clientHeight)) scroller.scrollTop = Math.max(0, i * rowH - (scroller.clientHeight - rowH) / 2);
    keep.scroll = scroller.scrollTop;
  };
  revealSelected();
  paint(true);
  // Sized after the panel is laid out.
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => (revealSelected(), paint())) : null;
  ro?.observe(scroller);
  el.fpUndo = () => ro?.disconnect();
  return () => el.fpUndo?.();
}
