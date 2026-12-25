/**
 * Tooltips of plugin panels (data-tip="…"), drawn by FilePilot above the whole
 * panel: no card, table or scrolling box of the plugin can cut them off. Above
 * the element, or below when there is no room (or with class tip-below); kept
 * inside the window. On hover (after a moment) and on keyboard focus.
 */

const GAP = 6;
const MARGIN = 8;
const DELAY = 120;

/** Where the tip goes: above or below `target`, centered, inside the window. */
export function placeTip(target: DOMRect, tip: { width: number; height: number }, view: { width: number; height: number }, below = false) {
  const roomAbove = target.top - GAP - MARGIN;
  const under = below ? target.bottom + GAP + tip.height <= view.height - MARGIN || roomAbove < tip.height : roomAbove < tip.height;
  const top = under ? target.bottom + GAP : target.top - GAP - tip.height;
  const centered = target.left + target.width / 2 - tip.width / 2;
  const left = Math.max(MARGIN, Math.min(view.width - MARGIN - tip.width, centered));
  return { top: Math.round(Math.max(MARGIN, top)), left: Math.round(left), below: under };
}

/** A card tooltip's parts besides data-tip: data-tip-title, -sub, -tone, -tags, and -part (a part the plugin drew). */
export interface TipCard {
  title?: string | null;
  sub?: string | null;
  tone?: string | null;
  tags?: string | null;
  part?: Element | null;
}

/** What a copy shown in a tooltip loses: what would make it a second copy (ids), hidden, or something to click. */
const PART_DROP = ['id', 'hidden', 'name', 'tabindex', 'data-action', 'data-tip', 'data-tip-part', 'contenteditable', 'autofocus'];

/** A copy of a panel's part for a tooltip: drawn like it, nothing in it to click or focus. */
function partCopy(part: Element) {
  const copy = part.cloneNode(true) as Element;
  for (const el of [copy, ...Array.from(copy.querySelectorAll('*'))]) for (const a of PART_DROP) el.removeAttribute(a);
  for (const el of Array.from(copy.querySelectorAll('button, input, select, textarea, a, fp-grid, fp-code'))) el.setAttribute('inert', '');
  return copy;
}

const TONES: Record<string, string> = { ok: 'var(--fp-ok)', warn: 'var(--fp-warn)', error: 'var(--fp-error)', info: 'var(--fp-info)', brand: 'var(--fp-brand)' };

/**
 * A tooltip's content, as text only (never HTML). One line and nothing else: as it is. Else a card: a title
 * (data-tip-title) with a line under it (data-tip-sub), its colour (data-tip-tone: ok, warn, error, info, brand
 * or #rrggbb), tags (data-tip-tags, "a, b"), then data-tip's lines: "Label\tvalue" a row, any other line a note.
 * With a part (data-tip-part="id": a hidden element of the panel, already cleaned like the rest of it) the card
 * shows a copy of that part in place of data-tip's lines, which stay what older apps and screen readers get.
 */
export function fillTip(el: HTMLElement, card: TipCard | string | null, text: string) {
  const c: TipCard = typeof card === 'string' || card === null ? { title: card } : card;
  el.textContent = '';
  el.style.removeProperty('--tip-tone');
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const plain = !c.part && !c.title && !c.sub && !c.tags && lines.length <= 1 && !text.includes('\t');
  el.toggleAttribute('data-card', !plain);
  if (plain) {
    el.textContent = text;
    return;
  }
  const tone = String(c.tone || '').trim().toLowerCase();
  const color = TONES[tone] || (/^#[0-9a-f]{3,8}$/.test(tone) ? tone : '');
  if (color) el.style.setProperty('--tip-tone', color);
  const part = (cls: string, words?: string | null) => {
    const d = document.createElement('div');
    d.className = cls;
    if (words !== undefined && words !== null) d.textContent = words;
    return d;
  };
  if (c.title || c.sub) {
    const head = part('fp-tip-head');
    head.append(part('fp-tip-dot'));
    const words = part('fp-tip-words');
    if (c.title) words.append(part('fp-tip-title', c.title));
    if (c.sub) words.append(part('fp-tip-sub', c.sub));
    head.append(words);
    el.append(head);
  }
  const tags = String(c.tags || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 8);
  if (tags.length) {
    const row = part('fp-tip-tags');
    for (const t of tags) {
      const tag = document.createElement('span');
      tag.textContent = t;
      row.append(tag);
    }
    el.append(row);
  }
  if (c.part) {
    const box = part('fp-tip-part');
    box.append(partCopy(c.part));
    el.append(box);
    return;
  }
  const rows = lines.filter((l) => l.includes('\t'));
  if (rows.length) {
    const grid = part('fp-tip-rows');
    for (const line of rows) {
      const at = line.indexOf('\t');
      grid.append(part('fp-tip-k', line.slice(0, at).trim()), part('fp-tip-v', line.slice(at + 1).trim()));
    }
    el.append(grid);
  }
  const notes = lines.filter((l) => !l.includes('\t'));
  if (notes.length) el.append(part('fp-tip-note', notes.join(' ')));
}

/** Tooltips for everything in `root` with data-tip, now and after each redraw. Returns a stop function. */
export function attachTips(root: ShadowRoot): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let shownFor: HTMLElement | null = null;
  // The box, kept here: each redraw of the panel replaces what is in the root, the box with it.
  let tip: HTMLElement | null = null;

  const box = () => {
    if (!tip || tip.parentNode !== root) {
      tip = document.createElement('div');
      tip.className = 'fp-tipbox';
      tip.setAttribute('role', 'tooltip');
      root.append(tip);
    }
    return tip;
  };
  const hide = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    shownFor = null;
    tip?.removeAttribute('data-show');
  };
  const show = (target: HTMLElement) => {
    const text = target.getAttribute('data-tip');
    if (!text || !target.isConnected) return hide();
    const el = box();
    const partId = (target.getAttribute('data-tip-part') || '').replace(/^#/, '');
    const part = partId ? root.getElementById(partId) : null;
    fillTip(el, { title: target.getAttribute('data-tip-title'), sub: target.getAttribute('data-tip-sub'), tone: target.getAttribute('data-tip-tone'), tags: target.getAttribute('data-tip-tags'), part }, text);
    el.setAttribute('data-show', '');
    el.style.left = '0px';
    el.style.top = '0px';
    const t = target.getBoundingClientRect();
    const size = el.getBoundingClientRect();
    const p = placeTip(t, size, { width: window.innerWidth, height: window.innerHeight }, target.classList.contains('tip-below'));
    // A transformed ancestor moves "fixed" boxes: measure where it landed and correct.
    el.style.left = `${p.left - size.left}px`;
    el.style.top = `${p.top - size.top}px`;
    el.toggleAttribute('data-below', p.below);
    shownFor = target;
  };
  const tipOf = (n: EventTarget | null) => (n instanceof Element ? (n.closest('[data-tip]') as HTMLElement | null) : null);

  const over = (e: Event) => {
    const t = tipOf(e.target);
    if (!t || t === shownFor) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => show(t), DELAY);
  };
  const out = (e: Event) => {
    const t = tipOf(e.target);
    const to = tipOf((e as PointerEvent).relatedTarget);
    if (t && t !== to) hide();
  };
  const focus = (e: Event) => {
    const t = tipOf(e.target);
    if (t && (t as HTMLElement).matches(':focus-visible')) show(t);
  };
  const key = (e: Event) => {
    if ((e as KeyboardEvent).key === 'Escape') hide();
  };
  const listeners: Array<[string, EventListener, boolean]> = [
    ['pointerover', over, false],
    ['pointerout', out, false],
    ['focusin', focus, false],
    ['focusout', hide, false],
    ['pointerdown', hide, false],
    ['keydown', key, false],
    ['scroll', hide, true],
    ['wheel', hide, true],
  ];
  for (const [type, fn, capture] of listeners) root.addEventListener(type, fn, capture);
  return () => {
    hide();
    for (const [type, fn, capture] of listeners) root.removeEventListener(type, fn, capture);
  };
}
