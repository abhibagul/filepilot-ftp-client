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
