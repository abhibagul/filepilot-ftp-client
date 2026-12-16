/**
 * App-wide keyboard navigation:
 *  - F6 / Shift+F6 move focus between the parts of the window, which are
 *    marked `data-region="Name"` (sidebar, toolbar, tabs, file lists, panel);
 *    inside one, `data-region-focus` marks what gets focus (else the first
 *    control);
 *  - Shift+F10 and the Menu key open the right-click menu of the focused
 *    element, at that element.
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function visible(el: Element): boolean {
  return (el as HTMLElement).getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function regions(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-region]')).filter(
    (el) => visible(el) && !el.closest('[inert]') && !el.parentElement?.closest('[data-region]')
  );
}

/** The element to focus when moving into a region. */
function entryPoint(region: HTMLElement): HTMLElement {
  const marked = Array.from(region.querySelectorAll<HTMLElement>('[data-region-focus]')).find(visible);
  if (marked) return marked;
  // The control that was last used there, when it's still around.
  const remembered = lastFocused.get(region);
  if (remembered && region.contains(remembered) && visible(remembered)) return remembered;
  const first = Array.from(region.querySelectorAll<HTMLElement>(FOCUSABLE)).find(visible);
  if (first) return first;
  if (!region.hasAttribute('tabindex')) region.tabIndex = -1;
  return region;
}

const lastFocused = new WeakMap<HTMLElement, HTMLElement>();

/** Move focus to the next (or previous) region. */
export function cycleRegion(backwards = false): void {
  const all = regions();
  if (all.length === 0) return;
  const active = document.activeElement as HTMLElement | null;
  const current = all.findIndex((r) => r.contains(active));
  const next =
    current === -1
      ? backwards
        ? all.length - 1
        : 0
      : (current + (backwards ? all.length - 1 : 1)) % all.length;
  entryPoint(all[next]).focus();
}

/** Focus a region by name, e.g. focusRegion('Left file list'). */
export function focusRegion(name: string): boolean {
  const region = regions().find((r) => r.dataset.region === name);
  if (!region) return false;
  entryPoint(region).focus();
  return true;
}

let installed = false;

export function installKeyboardNav(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;

  document.addEventListener('focusin', (e) => {
    const target = e.target as HTMLElement;
    const region = target.closest<HTMLElement>('[data-region]');
    if (region) lastFocused.set(region, target);
  });

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;

    if (e.key === 'F6' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // Not while a dialog is open: its own controls are what matters.
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return;
      e.preventDefault();
      cycleRegion(e.shiftKey);
      return;
    }

    const menuKey = e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey && !e.ctrlKey && !e.altKey);
    if (menuKey) {
      const target = document.activeElement as HTMLElement | null;
      if (!target || target === document.body) return;
      if (target.closest('.monaco-editor, .xterm')) return;
      e.preventDefault();
      // A right-click at the element: what each part of the app already handles.
      const box = target.getBoundingClientRect();
      const x = Math.round(box.left + Math.min(24, box.width / 2));
      const y = Math.round(box.top + Math.min(box.height, 28));
      target.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 })
      );
    }
  });
}
