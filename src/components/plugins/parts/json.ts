/**
 * <fp-json data-json="id" data-open="1" data-ejson>: a value FilePilot shows folded open to a depth, its types
 * in colour, from render()'s json[id] (or the element's own text, as JSON). With data-ejson, MongoDB's extended
 * JSON reads as mongosh shows it: ObjectId('…'), ISODate('…'), NumberLong(…); data-tools adds Expand all,
 * Collapse all and Copy. What is folded stays between
 * redraws. Long text is cut, with a button for the rest; big arrays show their first 200 items.
 */
import { h } from './dom';
import type { Part, PartsHost } from './types';

const MAX_ITEMS = 200;
const LONG = 300;

/** A MongoDB extended JSON value as mongosh writes it, or null if it is not one. */
export function ejsonText(v: unknown): { text: string; kind: string } | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 1 && !(keys.length === 2 && '$binary' in o)) return null;
  const k = keys[0];
  const x = o[k];
  if (k === '$oid') return { text: `ObjectId('${String(x)}')`, kind: 'oid' };
  if (k === '$date') {
    const ms = x && typeof x === 'object' ? Number((x as Record<string, unknown>).$numberLong) : typeof x === 'number' ? x : Date.parse(String(x));
    return { text: `ISODate('${Number.isFinite(ms) ? new Date(ms).toISOString() : String(x)}')`, kind: 'date' };
  }
  if (k === '$numberInt' || k === '$numberDouble') return { text: String(x), kind: 'number' };
  if (k === '$numberLong') return { text: `NumberLong(${String(x)})`, kind: 'number' };
  if (k === '$numberDecimal') return { text: `NumberDecimal('${String(x)}')`, kind: 'number' };
  if (k === '$binary') return { text: 'BinData(…)', kind: 'other' };
  if (k === '$regularExpression' && x && typeof x === 'object') return { text: `/${String((x as Record<string, unknown>).pattern)}/${String((x as Record<string, unknown>).options ?? '')}`, kind: 'string' };
  return null;
}

export const jsonPart: Part = (host: PartsHost) => {
  for (const el of Array.from(host.root.querySelectorAll<HTMLElement>('fp-json'))) drawJson(host, el);
};

function drawJson(host: PartsHost, el: HTMLElement) {
  const id = el.dataset.json || '';
  let value: unknown;
  if (id && host.data.json && id in host.data.json) value = host.data.json[id];
  else {
    try {
      value = JSON.parse(el.textContent || 'null');
    } catch {
      value = el.textContent || '';
    }
  }
  const ejson = el.hasAttribute('data-ejson');
  const depth = Number(el.dataset.open ?? 1);
  const key = `json:${id || el.getAttribute('aria-label') || ''}`;
  // Paths folded open or shut by the person (true: open).
  const keep: Map<string, boolean> = host.keep.get(key) ?? new Map();
  host.keep.set(key, keep);
  const box = h('div', { class: 'fp-json', role: 'tree', 'aria-label': el.getAttribute('aria-label') || 'Value' });
  el.replaceChildren(box);
  // data-tools: Expand all, Collapse all, Copy.
  if (el.hasAttribute('data-tools')) {
    const all = (open: boolean) => {
      const walk = (v: unknown, path: string) => {
        if (v === null || typeof v !== 'object' || (ejson && ejsonText(v))) return;
        keep.set(path, open);
        for (const [k, x] of Array.isArray(v) ? v.map((x, i) => [String(i), x] as const) : Object.entries(v as Record<string, unknown>)) walk(x, `${path}.${k}`);
      };
      walk(value, '$');
      draw();
    };
    const bar = h('div', { class: 'fp-json-bar' });
    const btn = (label: string, run: () => void) => {
      const b = h('button', { type: 'button', class: 'small quiet' }, label);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        run();
      });
      return b;
    };
    bar.append(btn('Expand all', () => all(true)), btn('Collapse all', () => all(false)), btn('Copy', () => host.copy(JSON.stringify(value, null, 2))));
    el.prepend(bar);
  }

  const scalar = (v: unknown): HTMLElement => {
    const e = ejson ? ejsonText(v) : null;
    if (e) return h('span', { class: `fp-j-${e.kind}` }, e.text);
    if (v === null) return h('span', { class: 'fp-j-null' }, 'null');
    if (typeof v === 'number') return h('span', { class: 'fp-j-number' }, String(v));
    if (typeof v === 'boolean') return h('span', { class: 'fp-j-bool' }, String(v));
    const s = String(v);
    if (s.length <= LONG) return h('span', { class: 'fp-j-string' }, JSON.stringify(s));
    const span = h('span', { class: 'fp-j-string' }, `${JSON.stringify(s.slice(0, LONG)).slice(0, -1)}…"`);
    const more = h('button', { class: 'fp-j-more', type: 'button' }, `${(s.length - LONG).toLocaleString('en')} more characters`);
    more.addEventListener('click', (ev) => {
      ev.stopPropagation();
      span.textContent = JSON.stringify(s);
      more.remove();
    });
    return h('span', {}, span, ' ', more);
  };

  const line = (path: string, label: HTMLElement | null, v: unknown, level: number): HTMLElement[] => {
    const isObj = v !== null && typeof v === 'object' && !(ejson && ejsonText(v));
    if (!isObj) return [h('div', { class: 'fp-j-row', style: `padding-left:${level * 16 + 16}px` }, label, scalar(v))];
    const arr = Array.isArray(v);
    const entries: [string, unknown][] = arr ? (v as unknown[]).map((x, i) => [String(i), x]) : Object.entries(v as Record<string, unknown>);
    const open = keep.get(path) ?? level < depth;
    const summary = arr ? `[ ${entries.length} ${entries.length === 1 ? 'item' : 'items'} ]` : `{ ${entries.length} ${entries.length === 1 ? 'field' : 'fields'} }`;
    const row = h(
      'div',
      { class: 'fp-j-row fp-j-node', role: 'treeitem', 'aria-expanded': String(open), tabindex: 0, 'data-path': path, style: `padding-left:${level * 16}px` },
      h('span', { class: 'fp-j-chev', 'aria-hidden': 'true' }),
      label,
      h('span', { class: 'fp-j-sum' }, open ? (arr ? '[' : '{') : summary),
    );
    const out: HTMLElement[] = [row];
    if (open) {
      for (const [k, x] of entries.slice(0, MAX_ITEMS)) out.push(...line(`${path}.${k}`, arr ? h('span', { class: 'fp-j-index' }, `${k}: `) : h('span', { class: 'fp-j-key' }, `${k}: `), x, level + 1));
      if (entries.length > MAX_ITEMS) out.push(h('div', { class: 'fp-j-row fp-muted', style: `padding-left:${level * 16 + 32}px` }, `… ${(entries.length - MAX_ITEMS).toLocaleString('en')} more`));
      out.push(h('div', { class: 'fp-j-row fp-j-sum', style: `padding-left:${level * 16 + 16}px` }, arr ? ']' : '}'));
    }
    return out;
  };

  const draw = () => box.replaceChildren(...line('$', null, value, 0));
  const flip = (row: HTMLElement) => {
    const path = row.dataset.path || '$';
    keep.set(path, row.getAttribute('aria-expanded') !== 'true');
    draw();
    box.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  };
  box.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.fp-j-node');
    if (row && !(e.target as HTMLElement).closest('.fp-j-more')) {
      e.stopPropagation();
      flip(row);
    }
  });
  box.addEventListener('keydown', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.fp-j-node');
    if (!row) return;
    const open = row.getAttribute('aria-expanded') === 'true';
    if (e.key === 'Enter' || e.key === ' ' || (e.key === 'ArrowRight' && !open) || (e.key === 'ArrowLeft' && open)) {
      e.preventDefault();
      flip(row);
    }
  });
  draw();
}

