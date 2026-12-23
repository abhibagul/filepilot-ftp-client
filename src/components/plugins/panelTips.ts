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
    el.textContent = text;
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
