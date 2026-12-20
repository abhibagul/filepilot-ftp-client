/**
 * Motion started from code (the Web Animations API is not slowed by the
 * stylesheet's "Reduce motion" rules, so it asks here first).
 */

/** Animations are wanted: not reduced by the system or in Settings → Accessibility. */
export function motionAllowed(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.documentElement.classList.contains('reduce-motion')) return false;
  return !(typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
}

export const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';

/** Play `keyframes` on `el` when motion is allowed; nothing otherwise. */
export function play(el: Element | null | undefined, keyframes: Keyframe[], options: KeyframeAnimationOptions = {}): void {
  if (!el || typeof (el as HTMLElement).animate !== 'function' || !motionAllowed()) return;
  (el as HTMLElement).animate(keyframes, { duration: 180, easing: EASE_OUT, ...options });
}

/** A gentle fade-in of content that just changed in place (a tab, a folder). Opacity only:
 *  a transform would shift fixed dialogs inside while it runs. */
export function settle(el: Element | null | undefined, from = 0.35, duration = 160): void {
  play(el, [{ opacity: from }, { opacity: 1 }], { duration });
}

/**
 * Leaving gently. React removes a closed dialog, menu or panel at once; this
 * notices the removal, puts a stand-in copy back where it was (it cannot be
 * clicked or read out) and lets that fade, sink or fold away. Whatever is
 * marked `data-exit` folds like that, and every modal dialog, menu, drop-down
 * and message does. Nothing happens with "Reduce motion".
 *
 *   data-exit="fade" | "pop" | "toast" | "collapse-x" | "collapse-y"
 */
const EXITING = [
  "[role='dialog'][aria-modal='true'].fixed",
  "[role='alertdialog'].fixed",
  "[role='menu']",
  '[data-select-popup]',
  '[data-exit]',
].join(',');

type ExitKind = 'dialog' | 'fade' | 'pop' | 'toast' | 'collapse-x' | 'collapse-y';

function kindOf(el: Element): ExitKind {
  const marked = el.getAttribute('data-exit');
  if (marked) return marked as ExitKind;
  if (el.matches("[role='menu'], [data-select-popup]")) return 'pop';
  return 'dialog';
}

function ghost(el: Element, parent: Node, before: Node | null): void {
  const kind = kindOf(el);
  const copy = el.cloneNode(true) as HTMLElement;
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  copy.removeAttribute('id');
  copy.removeAttribute('data-exit');
  copy.style.pointerEvents = 'none';
  // Where it was: in place when that is still in the page (keeps fixed
  // positions and the space it took), else over the page.
  const home = parent.isConnected ? parent : document.body;
  home.insertBefore(copy, home === parent && before && before.parentNode === parent ? before : null);

  const ease = EASE_OUT;
  let anims: Animation[] = [];
  const out = (target: Element | null, frames: Keyframe[], duration: number) => {
    if (target && typeof (target as HTMLElement).animate === 'function') {
      anims.push((target as HTMLElement).animate(frames, { duration, easing: ease, fill: 'forwards' }));
    }
  };
  switch (kind) {
    case 'dialog': {
      const backdrop = copy.querySelector(':scope > .absolute.inset-0:first-child');
      const panel = copy.querySelector(':scope > :not(.absolute):not(.fixed)');
      if (backdrop || panel) {
        out(backdrop, [{ opacity: 1 }, { opacity: 0 }], 160);
        out(panel, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(6px) scale(0.985)' }], 150);
      }
      out(copy, [{ opacity: 1 }, { opacity: backdrop || panel ? 1 : 0 }], 160);
      break;
    }
    case 'pop':
      out(copy, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.97)' }], 110);
      break;
    case 'toast': {
      const h = copy.getBoundingClientRect().height;
      out(copy, [
        { opacity: 1, transform: 'none', height: `${h}px`, marginTop: '0px' },
        { opacity: 0, transform: 'translateX(24px)', height: '0px', marginTop: '-8px' },
      ], 220);
      break;
    }
    case 'collapse-x': {
      const w = copy.getBoundingClientRect().width;
      copy.style.overflow = 'hidden';
      copy.style.flexShrink = '0';
      out(copy, [
        { width: `${w}px`, flexBasis: `${w}px`, minWidth: '0px', opacity: 1 },
        { width: '0px', flexBasis: '0px', minWidth: '0px', opacity: 0 },
      ], 200);
      break;
    }
    case 'collapse-y': {
      const h = copy.getBoundingClientRect().height;
      copy.style.overflow = 'hidden';
      out(copy, [{ height: `${h}px`, minHeight: '0px', opacity: 1 }, { height: '0px', minHeight: '0px', opacity: 0 }], 180);
      break;
    }
    default:
      out(copy, [{ opacity: 1 }, { opacity: 0 }], 150);
  }
  if (anims.length === 0) {
    copy.remove();
    return;
  }
  void Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => copy.remove());
  anims = [];
}

let exitsInstalled = false;

/** Start leaving gently (once, at startup). */
export function installExitAnimations(): void {
  if (exitsInstalled || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
  exitsInstalled = true;
  new MutationObserver((records) => {
    if (!motionAllowed() || document.hidden) return;
    // A dialog replaced by another in the same moment (a re-mount): no ghost.
    const added = records.some((r) => [...r.addedNodes].some((n) => n instanceof Element && (n.matches(EXITING) || !!n.querySelector(EXITING))));
    for (const r of records) {
      r.removedNodes.forEach((node) => {
        if (!(node instanceof Element) || node.hasAttribute('inert')) return;
        const found = node.matches(EXITING) ? [node] : [...node.querySelectorAll(EXITING)];
        // Only the outermost of what was removed, and not a modal swapped for another.
        for (const el of found.slice(0, 3)) {
          if (added && kindOf(el) === 'dialog') continue;
          if (el !== node && found.some((o) => o !== el && o.contains(el))) continue;
          // Only what was itself closed, not everything inside a page that went.
          if (el !== node && !el.matches("[role='dialog'], [role='alertdialog'], [role='menu'], [data-select-popup]")) continue;
          ghost(el, el === node ? r.target : r.target, el === node ? r.nextSibling : null);
        }
      });
    }
  }).observe(document.body, { childList: true, subtree: true });
}
