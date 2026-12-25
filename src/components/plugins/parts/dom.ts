/**
 * Small helpers for the panel kit's parts (parts/*.ts): elements made with the
 * DOM, never from a plugin's text as HTML, so nothing a plugin gives as data
 * (a tree's labels, a log's lines) can add markup to its panel.
 */

type Attrs = Record<string, string | number | boolean | null | undefined>;
type Child = Node | string | null | undefined | false;

/** An element with attributes (false/null/undefined left out, true as "") and children (text as text). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: (Child | Child[])[]) {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | null | false)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

/** An icon FilePilot draws (by name, from the panel icon list): an <i data-icon>. */
export const icon = (name: string | undefined) => (name ? h('i', { 'data-icon': name.slice(0, 40) }) : null);

export const text = (v: unknown, max = 2000) => (v === null || v === undefined ? '' : String(v).slice(0, max));

/** The colours a part may name: anything else is the default. */
export const TONES = ['ok', 'warn', 'error', 'info', 'brand', 'muted'] as const;
export type Tone = (typeof TONES)[number];
export const tone = (v: unknown): Tone | undefined => (TONES as readonly string[]).includes(String(v)) ? (v as Tone) : undefined;

/** A colour of the plugin's own, "#rrggbb"; anything else is none. */
export const hexColor = (v: unknown) => (/^#[0-9a-fA-F]{6}$/.test(String(v)) ? String(v) : undefined);

/** Text that reads on a colour: dark on light ones, white on dark ones. */
export function onColor(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35 ? '#04131b' : '#ffffff';
}

/** A row's badge: filled with its own colour (readable text on it), else in its tone's, else plain. */
export function badgeOf(label: string, color?: string, t?: Tone) {
  return h('span', { class: `fp-badge${!color && t ? ` ${t}` : ''}`, style: color ? `background:${color};color:${onColor(color)};border-color:transparent` : undefined }, label);
}

/** A value a part keeps for onAction's values (a tree's ticked ids, chips): read by collectValues. */
export function setValue(el: Element, name: string, value: unknown) {
  el.setAttribute('data-fp-name', name);
  el.setAttribute('data-fp-value', JSON.stringify(value));
}

/** Plain data only (what a worker could send): functions and cycles dropped. */
export function plain<T>(v: T): T {
  try {
    return JSON.parse(JSON.stringify(v ?? null));
  } catch {
    return null as T;
  }
}
