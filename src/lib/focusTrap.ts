/**
 * Keyboard focus for modal dialogs (elements with role="dialog" and
 * aria-modal="true"):
 *  - when a dialog opens, focus moves into it (unless something inside it
 *    already has focus, e.g. an autoFocus input);
 *  - Tab / Shift+Tab cycle within the top-most dialog instead of reaching
 *    the app behind it;
 *  - when it closes, focus returns to where it was before.
 */

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

function visible(el: HTMLElement): boolean {
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function openDialogs(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).filter(visible);
}

/** The dialog the user is working in: the highest z-index, then the last in the page. */
function topDialog(): HTMLElement | null {
  const dialogs = openDialogs();
  if (dialogs.length === 0) return null;
  let best = dialogs[0];
  let bestZ = Number(getComputedStyle(best).zIndex) || 0;
  for (const d of dialogs.slice(1)) {
    const z = Number(getComputedStyle(d).zIndex) || 0;
    if (z >= bestZ) {
      best = d;
      bestZ = z;
    }
  }
  return best;
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => visible(el) && !el.closest('[inert]')
  );
}

/** The control that dismisses a dialog: marked, labelled Close, or Cancel. */
function closeControl(dialog: HTMLElement): HTMLElement | null {
  const usable = (el: Element | null): el is HTMLElement =>
    !!el && el instanceof HTMLElement && visible(el) && !(el as HTMLButtonElement).disabled;
  const candidates = [
    ...Array.from(dialog.querySelectorAll('[data-dialog-close]')),
    ...Array.from(
      dialog.querySelectorAll(
        'button[aria-label^="Close"], button[aria-label^="Dismiss"], button[title^="Close"]'
      )
    ),
    ...Array.from(dialog.querySelectorAll('button')).filter((b) =>
      /^(cancel|close)$/i.test((b.textContent || '').trim())
    ),
  ];
  return (candidates.find(usable) as HTMLElement | undefined) ?? null;
}

let dialogIds = 0;

/**
 * A screen reader announces a dialog by its name: dialogs that don't set
 * one are named after their first heading (or title-like text).
 */
function nameDialog(d: HTMLElement) {
  if (d.getAttribute('aria-label') || d.getAttribute('aria-labelledby')) return;
  requestAnimationFrame(() => {
    if (d.getAttribute('aria-label') || d.getAttribute('aria-labelledby')) return;
    const title =
      d.querySelector<HTMLElement>('[data-dialog-title]') ||
      d.querySelector<HTMLElement>('h1, h2, h3, h4') ||
      d.querySelector<HTMLElement>('.font-bold, .font-extrabold, .font-semibold');
    const text = title?.textContent?.trim();
    if (!title || !text) return;
    if (!title.id) title.id = `dialog-title-${++dialogIds}`;
    d.setAttribute('aria-labelledby', title.id);
  });
}

let installed = false;
const returnFocus = new WeakMap<HTMLElement, HTMLElement>();
const known = new Set<HTMLElement>();

export function installFocusTrap(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Tab') return;
      const dialog = topDialog();
      if (!dialog) return;
      // Tab is typed text in the code editor and in terminals.
      const current = document.activeElement as HTMLElement | null;
      if (current?.closest('.monaco-editor, .xterm')) return;
      const items = focusables(dialog);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    },
    true
  );

  // Escape closes the top-most dialog only (not every dialog of the app at
  // once), by pressing its own Close/Cancel control — the same as a click.
  // Dialogs without one keep their own Escape handling.
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const current = document.activeElement as HTMLElement | null;
      // Escape belongs to the editor (find widget, suggestions) and to
      // terminal programs (vim).
      if (current?.closest('.monaco-editor, .xterm')) return;
      // An open dropdown list closes itself first.
      if (current?.closest('[data-select-popup]')) return;
      const dialog = topDialog();
      if (!dialog) return;
      const close = closeControl(dialog);
      if (!close) return;
      e.preventDefault();
      e.stopPropagation();
      close.click();
    },
    true
  );

  // Move focus into dialogs as they appear and give it back when they go.
  const sync = () => {
    const now = new Set(openDialogs());
    for (const d of now) {
      if (known.has(d)) continue;
      known.add(d);
      nameDialog(d);
      const prev = document.activeElement as HTMLElement | null;
      if (prev && prev !== document.body && !d.contains(prev)) returnFocus.set(d, prev);
      // Let the dialog render (and autoFocus run) first.
      requestAnimationFrame(() => {
        if (!document.contains(d) || d.contains(document.activeElement)) return;
        const items = focusables(d);
        // Prefer a text field that is already in view, else the first
        // control; never scroll the dialog to reach it.
        const box = d.getBoundingClientRect();
        const inView = (el: HTMLElement) => {
          const b = el.getBoundingClientRect();
          return b.height > 0 && b.top >= box.top && b.bottom <= box.bottom;
        };
        const target = items.find((el) => el.matches('input, textarea, select') && inView(el)) || items[0];
        target?.focus({ preventScroll: true });
      });
    }
    for (const d of Array.from(known)) {
      if (now.has(d) && document.contains(d)) continue;
      known.delete(d);
      const prev = returnFocus.get(d);
      if (prev && document.contains(prev) && !topDialog()) prev.focus();
    }
  };
  new MutationObserver(sync).observe(document.body, { childList: true, subtree: true });
}
