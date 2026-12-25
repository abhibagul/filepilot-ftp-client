/**
 * Overlays FilePilot draws above the panel (never cut off by a card or a scrolling box):
 *
 * <fp-dialog heading="Add a check" open data-close="cancel" data-size="sm|md|lg|full" data-placement="right"
 *   data-no-dismiss>…<footer>…</footer></fp-dialog>   (data-placement="right": a drawer from the side;
 *   data-no-dismiss: a click outside does not close it; data-wide is data-size="lg")
 *   Shown while it has `open` (the plugin decides), over the panel with the rest dimmed. Escape, the ✕ and a
 *   click on the dimmed part run data-close (without it, the dialog only hides until the next redraw).
 * <button data-menu="new">New</button> … <fp-menu id="new"><button data-action="add" data-icon="Globe"
 *   data-key="N">Website</button><hr><fp-menu label="From a template">…</fp-menu></fp-menu>
 *   A menu under its button; items take an icon, a key, aria-checked (a tick) and class="danger".
 * <tr data-context-menu="row" data-context="status"> … the same menu at the pointer on a right-click (or the
 *   menu key); the action's values.context = that element's data-context.
 * <button data-popover="filters">Filter</button> … <fp-popover id="filters">fields, buttons</fp-popover>
 *   data-align="end" on the button: the menu or popover lines up with its right edge.
 *   A small form under its button; an action in it closes it (unless data-keep-open).
 */
import { h, icon } from './dom';
import type { Part, PartsHost } from './types';

const GAP = 4;

/** Puts a fixed element next to a rect (or a point), inside the window. */
export function placeNear(el: HTMLElement, at: { left: number; top: number; bottom: number; right: number }, side: 'below' | 'right' = 'below', align: 'start' | 'end' = 'start') {
  el.style.left = '0px';
  el.style.top = '0px';
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = side === 'right' ? at.right + 2 : align === 'end' ? at.right - r.width : at.left;
  let top = side === 'right' ? at.top - 5 : at.bottom + GAP;
  if (left + r.width > vw - 8) left = side === 'right' ? at.left - r.width - 2 : Math.max(8, at.right - r.width);
  if (top + r.height > vh - 8) top = side === 'right' ? Math.max(8, vh - 8 - r.height) : Math.max(8, at.top - GAP - r.height);
  el.style.left = `${Math.max(8, left)}px`;
  el.style.top = `${Math.max(8, top)}px`;
}

const items = (menu: HTMLElement) => Array.from(menu.querySelectorAll<HTMLElement>(':scope > button:not([disabled])'));

/** Its icon, key and tick, once. */
function prepareMenu(menu: HTMLElement) {
  if (menu.dataset.fpReady) return;
  menu.dataset.fpReady = '1';
  menu.setAttribute('role', 'menu');
  for (const child of Array.from(menu.children)) {
    if (child instanceof HTMLButtonElement) {
      const b = child;
      const checked = b.hasAttribute('aria-checked');
      b.setAttribute('role', checked ? 'menuitemcheckbox' : 'menuitem');
      b.setAttribute('tabindex', '-1');
      const label = h('span', { class: 'fp-menu-label' });
      label.append(...Array.from(b.childNodes));
      b.append(b.dataset.icon ? icon(b.dataset.icon)! : h('span', { class: 'fp-menu-gap' }), label);
      if (checked) b.append(h('span', { class: `fp-menu-tick${b.getAttribute('aria-checked') === 'true' ? ' on' : ''}`, 'aria-hidden': 'true' }));
      if (b.dataset.key) b.append(h('span', { class: 'fp-menu-key' }, b.dataset.key));
    } else if (child instanceof HTMLHRElement) child.setAttribute('role', 'separator');
    else if (child.tagName === 'FP-MENU') {
      // A submenu: a row that opens it.
      const sub = child as HTMLElement;
      prepareMenu(sub);
      const opener = h('button', { type: 'button', class: 'fp-menu-sub', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false', tabindex: -1 }, sub.dataset.icon ? icon(sub.dataset.icon) : h('span', { class: 'fp-menu-gap' }), h('span', { class: 'fp-menu-label' }, sub.getAttribute('label') || 'More'), h('span', { class: 'fp-menu-more', 'aria-hidden': 'true' }));
      sub.before(opener);
      sub.classList.add('fp-submenu');
      (opener as HTMLElement & { fpSub?: HTMLElement }).fpSub = sub;
    }
  }
}

export const overlaysPart: Part = (host: PartsHost) => {
  const root = host.root;
  const fpRoot: HTMLElement | ShadowRoot = root.querySelector<HTMLElement>('.fp-root') ?? root;
  const undo: (() => void)[] = [];

  // ── Dialogs ──
  for (const d of Array.from(root.querySelectorAll<HTMLElement>('fp-dialog'))) {
    if (!d.hasAttribute('open')) continue;
    const close = () => {
      if (d.dataset.close) host.act(d.dataset.close, {}, d);
      else scrim.remove();
    };
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-modal', 'true');
    const heading = d.getAttribute('heading');
    if (heading) {
      d.setAttribute('aria-label', heading);
      const x = h('button', { type: 'button', class: 'small icon quiet', 'aria-label': 'Close' }, icon('X'));
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        close();
      });
      d.prepend(h('div', { class: 'fp-dialog-head' }, h('h2', {}, heading), x));
    }
    const scrim = h('div', { class: 'fp-scrim' });
    d.replaceWith(scrim);
    scrim.append(d);
    // Over the panel only: where the panel is on screen.
    const fit = () => {
      const r = host.host.getBoundingClientRect();
      Object.assign(scrim.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    fit();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    ro?.observe(host.host);
    window.addEventListener('resize', fit);
    if (d.dataset.placement === 'right') scrim.classList.add('drawer');
    scrim.addEventListener('mousedown', (e) => {
      if (e.target === scrim && !d.hasAttribute('data-no-dismiss')) close();
    });
    scrim.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
      // Tab stays in the dialog.
      if (e.key === 'Tab') {
        const f = Array.from(d.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]')).filter((x) => !x.hasAttribute('disabled'));
        if (!f.length) return;
        const i = f.indexOf(root.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) {
          e.preventDefault();
          f[f.length - 1].focus();
        } else if (!e.shiftKey && i === f.length - 1) {
          e.preventDefault();
          f[0].focus();
        }
      }
    });
    // The keys: its first field, else its main button (not the ✕).
    if (!d.querySelector('[data-autofocus]')) setTimeout(() => (d.querySelector<HTMLElement>('input, select, textarea') ?? d.querySelector<HTMLElement>('button.primary') ?? d.querySelector<HTMLElement>('footer button'))?.focus(), 0);
    undo.push(() => {
      ro?.disconnect();
      window.removeEventListener('resize', fit);
    });
  }

  // ── Menus and popovers ──
  const open: HTMLElement[] = [];
  let opener: HTMLElement | null = null;
  const closeAll = (refocus = false) => {
    for (const el of open.splice(0)) {
      el.removeAttribute('data-open');
      el.removeAttribute('data-fp-context');
      el.querySelectorAll('[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    }
    root.querySelectorAll('[data-menu][aria-expanded="true"], [data-popover][aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    if (refocus) opener?.focus();
    opener = null;
  };
  const show = (el: HTMLElement, at: { left: number; top: number; bottom: number; right: number }, side: 'below' | 'right' = 'below', context?: string, align: 'start' | 'end' = 'start') => {
    el.setAttribute('data-open', '');
    if (context !== undefined) el.setAttribute('data-fp-context', context);
    open.push(el);
    placeNear(el, at, side, align);
    if (el.tagName === 'FP-MENU') items(el)[0]?.focus();
    else el.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
  };
  const byId = (tag: string, id: string) => root.querySelector<HTMLElement>(`${tag}#${CSS.escape(id)}`);
  for (const m of Array.from(root.querySelectorAll<HTMLElement>('fp-menu[id]'))) prepareMenu(m);
  for (const p of Array.from(root.querySelectorAll<HTMLElement>('fp-popover[id]'))) p.setAttribute('role', 'dialog');
  root.querySelectorAll<HTMLElement>('[data-menu], [data-popover]').forEach((b) => {
    b.setAttribute('aria-haspopup', b.dataset.menu ? 'menu' : 'dialog');
    b.setAttribute('aria-expanded', 'false');
  });

  const onClick = (e: Event) => {
    const t = e.target as HTMLElement;
    const trigger = t.closest<HTMLElement>('[data-menu], [data-popover]');
    if (trigger) {
      const target = trigger.dataset.menu ? byId('fp-menu', trigger.dataset.menu) : byId('fp-popover', trigger.dataset.popover || '');
      e.stopPropagation();
      e.preventDefault();
      const wasOpen = !!target?.hasAttribute('data-open');
      closeAll();
      if (!target || wasOpen) return;
      opener = trigger;
      trigger.setAttribute('aria-expanded', 'true');
      show(target, trigger.getBoundingClientRect(), 'below', undefined, trigger.dataset.align === 'end' ? 'end' : 'start');
      return;
    }
    const sub = t.closest<HTMLElement & { fpSub?: HTMLElement }>('.fp-menu-sub');
    if (sub?.fpSub) {
      e.stopPropagation();
      openSub(sub);
    }
  };
  const openSub = (sub: HTMLElement & { fpSub?: HTMLElement }) => {
    const menu = sub.fpSub!;
    if (menu.hasAttribute('data-open')) return;
    // Another submenu of the same menu closes.
    sub.parentElement?.querySelectorAll<HTMLElement>(':scope > .fp-submenu[data-open]').forEach((m) => {
      m.removeAttribute('data-open');
      open.splice(open.indexOf(m), 1);
    });
    sub.setAttribute('aria-expanded', 'true');
    show(menu, sub.getBoundingClientRect(), 'right');
  };
  const onOver = (e: Event) => {
    const sub = (e.target as HTMLElement).closest<HTMLElement & { fpSub?: HTMLElement }>('.fp-menu-sub');
    if (sub?.fpSub && open.length) openSub(sub);
  };
  const onContext = (e: MouseEvent) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-context-menu]');
    const menu = t && byId('fp-menu', t.dataset.contextMenu || '');
    if (!t || !menu) return;
    e.preventDefault();
    e.stopPropagation();
    closeAll();
    opener = t;
    const at = e.clientX || e.clientY ? { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY } : t.getBoundingClientRect();
    show(menu, at, 'below', t.dataset.context ?? '');
  };
  const onDown = (e: Event) => {
    if (!open.length) return;
    const t = e.target as HTMLElement;
    if (open.some((el) => el.contains(t)) || t.closest('[data-menu], [data-popover]')) return;
    closeAll();
  };
  const onKey = (e: KeyboardEvent) => {
    // The menu key or Shift+F10 on something with a right-click menu.
    if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && !open.length) {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-context-menu]');
      if (t) {
        e.preventDefault();
        const menu = byId('fp-menu', t.dataset.contextMenu || '');
        if (menu) {
          closeAll();
          opener = t;
          show(menu, t.getBoundingClientRect(), 'below', t.dataset.context ?? '');
        }
      }
      return;
    }
    if (!open.length) return;
    const top = open[open.length - 1];
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (top.classList.contains('fp-submenu')) {
        top.removeAttribute('data-open');
        open.pop();
        const back = top.previousElementSibling as HTMLElement | null;
        back?.setAttribute('aria-expanded', 'false');
        back?.focus();
      } else closeAll(true);
      return;
    }
    if (top.tagName !== 'FP-MENU') return;
    const list = items(top).concat(Array.from(top.querySelectorAll<HTMLElement>(':scope > .fp-menu-sub')));
    list.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const i = list.indexOf(root.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus();
    } else if (e.key === 'ArrowRight' && list[i]?.classList.contains('fp-menu-sub')) {
      e.preventDefault();
      openSub(list[i] as HTMLElement & { fpSub?: HTMLElement });
    } else if (e.key === 'ArrowLeft' && top.classList.contains('fp-submenu')) {
      e.preventDefault();
      top.removeAttribute('data-open');
      open.pop();
      (top.previousElementSibling as HTMLElement | null)?.focus();
    }
  };
  const onScroll = () => open.length && closeAll();

  fpRoot.addEventListener('click', onClick, true);
  fpRoot.addEventListener('mouseover', onOver);
  fpRoot.addEventListener('contextmenu', onContext as EventListener);
  root.addEventListener('mousedown', onDown, true);
  fpRoot.addEventListener('keydown', onKey as EventListener, true);
  host.host.addEventListener('scroll', onScroll, true);
  (fpRoot as HTMLElement & { fpCloseOverlays?: () => void }).fpCloseOverlays = () => closeAll();
  undo.push(() => {
    fpRoot.removeEventListener('click', onClick, true);
    fpRoot.removeEventListener('mouseover', onOver);
    fpRoot.removeEventListener('contextmenu', onContext as EventListener);
    root.removeEventListener('mousedown', onDown, true);
    fpRoot.removeEventListener('keydown', onKey as EventListener, true);
    host.host.removeEventListener('scroll', onScroll, true);
  });
  return () => undo.forEach((u) => u());
};

/** More values for an action from inside a right-click menu: the element's data-context. */
export function actionExtra(target: HTMLElement | undefined): Record<string, unknown> {
  const menu = target?.closest<HTMLElement>('fp-menu');
  let m: HTMLElement | null = menu ?? null;
  // A submenu: the context is on the menu it came from.
  while (m && !m.hasAttribute('data-fp-context')) m = m.parentElement?.closest<HTMLElement>('fp-menu') ?? null;
  return m ? { context: m.getAttribute('data-fp-context') ?? '' } : {};
}

/** After an action from a menu or popover: it closes (a popover stays with data-keep-open). */
export function afterAction(target: HTMLElement | undefined, root: ShadowRoot) {
  if (!target) return;
  const inMenu = target.closest('fp-menu');
  const inPop = target.closest('fp-popover');
  if (!inMenu && !(inPop && !target.hasAttribute('data-keep-open'))) return;
  (root.querySelector('.fp-root') as (HTMLElement & { fpCloseOverlays?: () => void }) | null)?.fpCloseOverlays?.();
}
