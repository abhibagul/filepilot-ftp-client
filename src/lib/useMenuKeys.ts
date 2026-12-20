import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

const ITEMS = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

/** The items of this menu, not those of a submenu open inside it. */
function enabledItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(ITEMS)).filter(
    (el) =>
      !(el as HTMLButtonElement).disabled &&
      el.getAttribute('aria-disabled') !== 'true' &&
      el.parentElement?.closest('[role="menu"]') === menu
  );
}

/** The menu or open submenu the focus is in. */
function menuOf(root: HTMLElement): HTMLElement {
  const inner = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="menu"]');
  return inner && root.contains(inner) ? inner : root;
}

/** What a letter jumps to: the text, or the name of an icon-only item. */
const itemText = (el: HTMLElement) => ((el.textContent || '').trim() || el.getAttribute('aria-label') || '').toLowerCase();

/**
 * Keyboard use of a popup menu (role="menu" with role="menuitem" items):
 * the first item gets focus when it opens; ↑ ↓ Home End move; letters jump
 * to an item; Escape and Tab close it; focus goes back to where it was.
 */
export function useMenuKeys(ref: RefObject<HTMLElement | null>, onClose: () => void, open = true): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const menu = ref.current;
    if (!open || !menu) return;
    const previous = document.activeElement as HTMLElement | null;
    enabledItems(menu)[0]?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      const scope = menuOf(menu);
      // Escape in a submenu goes back to its row (the submenu handles it).
      if (e.key === 'Escape' && scope !== menu) return;
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        close.current();
        return;
      }
      if (!menu.contains(document.activeElement)) return;
      const items = enabledItems(scope);
      if (items.length === 0) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      let next: HTMLElement | undefined;
      if (e.key === 'ArrowDown') next = items[(i + 1) % items.length];
      else if (e.key === 'ArrowUp') next = items[(i - 1 + items.length) % items.length];
      else if (e.key === 'Home') next = items[0];
      else if (e.key === 'End') next = items[items.length - 1];
      else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const ch = e.key.toLowerCase();
        const order = [...items.slice(i + 1), ...items.slice(0, i + 1)];
        next = order.find((el) => itemText(el).startsWith(ch));
      }
      if (next) {
        e.preventDefault();
        e.stopPropagation();
        next.focus();
      }
    };
    // Capture: before dialogs' own Escape handling.
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      // Back to the file, tab or button the menu was opened from, unless the
      // choice moved focus somewhere on purpose (a dialog, a field).
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if ((!now || now === document.body) && previous && document.contains(previous)) {
          previous.focus({ preventScroll: true });
        }
      });
    };
  }, [open, ref]);
}

/** Keep a popup at (x, y) inside the window once its size is known. */
export function useClampedPosition(ref: RefObject<HTMLElement | null>, x: number, y: number, open = true) {
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)),
    });
  }, [x, y, open, ref]);
  return pos;
}
