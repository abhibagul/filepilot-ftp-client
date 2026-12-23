// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachTips, placeTip } from './panelTips';

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
const view = { width: 1000, height: 800 };

describe('where a tooltip goes', () => {
  it('above and centered when there is room', () => {
    expect(placeTip(rect(400, 300, 40, 20), { width: 80, height: 24 }, view)).toEqual({ top: 270, left: 380, below: false });
  });
  it('below when there is no room above, or when asked', () => {
    expect(placeTip(rect(400, 10, 40, 20), { width: 80, height: 24 }, view)).toMatchObject({ top: 36, below: true });
    expect(placeTip(rect(400, 300, 40, 20), { width: 80, height: 24 }, view, true)).toMatchObject({ top: 326, below: true });
    // Asked for below, but no room there: above after all.
    expect(placeTip(rect(400, 780, 40, 16), { width: 80, height: 24 }, view, true)).toMatchObject({ below: false });
  });
  it('kept inside the window at both edges (the button at the right edge of a card)', () => {
    expect(placeTip(rect(975, 300, 24, 24), { width: 80, height: 24 }, view).left).toBe(912);
    expect(placeTip(rect(2, 300, 24, 24), { width: 80, height: 24 }, view).left).toBe(8);
  });
});

describe('tooltips in a panel', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function panel() {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    // A card that hides what overflows, the button at its edge.
    root.innerHTML = '<div class="fp-root"><div style="overflow:hidden"><button data-tip="Remove">x</button></div></div>';
    const stop = attachTips(root);
    return { root, stop, button: root.querySelector('button')! };
  }

  it('shows the text in one box outside the panel’s boxes, after a moment on hover', () => {
    vi.useFakeTimers();
    const { root, button } = panel();
    button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, composed: true }));
    expect(root.querySelector('.fp-tipbox[data-show]')).toBeNull();
    vi.advanceTimersByTime(150);
    const box = root.querySelector<HTMLElement>('.fp-tipbox')!;
    expect(box.hasAttribute('data-show')).toBe(true);
    expect(box.textContent).toBe('Remove');
    expect(box.getAttribute('role')).toBe('tooltip');
    // Not inside the card that would cut it off: directly in the panel's root.
    expect(box.parentNode).toBe(root);
  });

  it('hides when the pointer leaves, on scroll, on a click and on Escape; stops when the panel goes', () => {
    vi.useFakeTimers();
    const { root, button, stop } = panel();
    const shown = () => root.querySelector('.fp-tipbox[data-show]') !== null;
    const hover = () => {
      button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
      vi.advanceTimersByTime(150);
    };
    hover();
    button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    expect(shown()).toBe(false);
    hover();
    root.querySelector('.fp-root')!.dispatchEvent(new Event('scroll'));
    expect(shown()).toBe(false);
    hover();
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(shown()).toBe(false);
    hover();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(shown()).toBe(false);
    stop();
    hover();
    expect(shown()).toBe(false);
  });
});
