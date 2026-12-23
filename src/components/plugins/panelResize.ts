/**
 * Parts of a plugin's panel people resize: an element with data-resize="list"
 * (in a flex row or column) gets a handle on one edge, done here, without a
 * round trip to the plugin. data-resize-edge: right (default), left, bottom
 * or top; data-resize-min / data-resize-max in pixels. The size is kept per
 * plugin, panel and name, and put back each time the panel is drawn again;
 * a double-click on the handle gives the plugin's own size back.
 */

export type ResizeEdge = 'right' | 'left' | 'bottom' | 'top';

const MIN_DEFAULT = 80;
const STEP = 16;

const storageKey = (scope: string, name: string) => `fp.pluginResize.${scope}.${name}`;

function readSize(scope: string, name: string): number | null {
  try {
    const v = Number(localStorage.getItem(storageKey(scope, name)));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

function writeSize(scope: string, name: string, size: number | null) {
  try {
    if (size === null) localStorage.removeItem(storageKey(scope, name));
    else localStorage.setItem(storageKey(scope, name), String(Math.round(size)));
  } catch {
    // Storage full or off: the size lasts until the panel is drawn again.
  }
}

const edgeOf = (el: HTMLElement): ResizeEdge => {
  const e = el.dataset.resizeEdge;
  return e === 'left' || e === 'bottom' || e === 'top' ? e : 'right';
};

/** The size within its bounds: data-resize-min / -max, and room left in its parent. */
export function clampSize(el: HTMLElement, size: number): number {
  const vertical = edgeOf(el) === 'bottom' || edgeOf(el) === 'top';
  const min = Math.max(24, Number(el.dataset.resizeMin) || MIN_DEFAULT);
  let max = Number(el.dataset.resizeMax) || Infinity;
  const parent = el.parentElement;
  if (parent) {
    const room = vertical ? parent.clientHeight : parent.clientWidth;
    // Leave the rest of the row (or column) at least the minimum too.
    if (room > 0) max = Math.min(max, room - MIN_DEFAULT);
  }
  return Math.round(Math.max(min, Math.min(max, size)));
}

function setSize(el: HTMLElement, size: number | null) {
  const vertical = edgeOf(el) === 'bottom' || edgeOf(el) === 'top';
  const prop = vertical ? 'height' : 'width';
  if (size === null) {
    el.style.removeProperty(prop);
    el.style.removeProperty('flex');
  } else {
    el.style.setProperty(prop, `${size}px`);
    // A size of its own: the rest of the row takes what is left.
    el.style.setProperty('flex', 'none');
  }
}

/**
 * Give each [data-resize] element in `root` its handle and its kept size.
 * `scope` names the panel (plugin id and panel id). Call after each draw.
 */
export function applyResizers(root: ShadowRoot | HTMLElement, scope: string) {
  root.querySelectorAll<HTMLElement>('[data-resize]').forEach((el) => {
    const name = el.dataset.resize || '';
    if (!name || !el.parentElement) return;
    const edge = edgeOf(el);
    const vertical = edge === 'bottom' || edge === 'top';
    const kept = readSize(scope, name);
    if (kept !== null) setSize(el, clampSize(el, kept));

    const handle = document.createElement('div');
    handle.className = `fp-resize ${vertical ? 'fp-resize-y' : 'fp-resize-x'}`;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
    handle.setAttribute('aria-label', el.dataset.resizeLabel || 'Drag to resize');
    handle.tabIndex = 0;
    handle.title = 'Drag to resize (double-click: as it was)';
    // Beside the element, not in it: it stays put when the element scrolls.
    if (edge === 'right' || edge === 'bottom') el.after(handle);
    else el.before(handle);

    const current = () => (vertical ? el.getBoundingClientRect().height : el.getBoundingClientRect().width);
    // Dragging away from the element makes it bigger.
    const sign = edge === 'right' || edge === 'bottom' ? 1 : -1;
    const commit = (size: number) => {
      const s = clampSize(el, size);
      setSize(el, s);
      writeSize(scope, name, s);
      handle.setAttribute('aria-valuenow', String(s));
    };

    handle.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      const start = vertical ? ev.clientY : ev.clientX;
      const startSize = current();
      handle.setPointerCapture?.(ev.pointerId);
      handle.classList.add('fp-resizing');
      const move = (m: PointerEvent) => commit(startSize + sign * ((vertical ? m.clientY : m.clientX) - start));
      const up = () => {
        handle.classList.remove('fp-resizing');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('dblclick', () => {
      writeSize(scope, name, null);
      setSize(el, null);
    });
    handle.addEventListener('keydown', (ev) => {
      const grow: Record<string, number> = vertical ? { ArrowDown: 1, ArrowUp: -1 } : { ArrowRight: 1, ArrowLeft: -1 };
      const d = grow[ev.key];
      if (!d) return;
      ev.preventDefault();
      commit(current() + d * sign * STEP);
    });
  });
}
