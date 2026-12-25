// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachTips, fillTip, placeTip } from './panelTips';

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

  it('data-tip-part: a copy of a hidden part the plugin drew, with nothing in it to click, focus or find twice', () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<div class="fp-root"><span class="spot" data-tip="Exit relay, 52 MB/s" data-tip-title="Exit relay" data-tip-part="#exit-part">·</span>' +
      '<div hidden id="exit-part"><div class="meter" id="inner"><svg class="i"><circle r="3"/></svg><b>52</b> MB/s<button data-action="new" tabindex="0">New</button></div></div>' +
      '<span class="plain" data-tip="Only text" data-tip-part="missing">·</span></div>';
    attachTips(root);
    const hover = (sel: string) => {
      root.querySelector(sel)!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
      vi.advanceTimersByTime(150);
      return root.querySelector<HTMLElement>('.fp-tipbox')!;
    };
    const box = hover('.spot');
    expect(box.hasAttribute('data-card')).toBe(true);
    expect(box.querySelector('.fp-tip-title')!.textContent).toBe('Exit relay');
    const copy = box.querySelector('.fp-tip-part > div')!;
    expect(copy.querySelector('.meter b')!.textContent).toBe('52');
    expect(copy.querySelector('svg circle')).not.toBeNull();
    // Shown, not a second element with those ids; its button neither sends an action nor takes focus.
    expect(copy.hasAttribute('hidden')).toBe(false);
    expect(box.querySelectorAll('[id]').length).toBe(0);
    const button = copy.querySelector('button')!;
    expect(button.hasAttribute('data-action') || button.hasAttribute('tabindex')).toBe(false);
    expect(button.hasAttribute('inert')).toBe(true);
    // data-tip's text is not shown beside it; the part in the panel stays as it was, hidden.
    expect(box.textContent).not.toContain('Exit relay, 52 MB/s');
    expect(root.getElementById('exit-part')!.hasAttribute('hidden')).toBe(true);
    // A part that is not there: data-tip's text.
    root.querySelector('.spot')!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    expect(hover('.plain').textContent).toBe('Only text');
  });
});

describe('what a tooltip shows', () => {
  it('one line of text as it is; a title, a line under it, a colour, tags and "Label<tab>value" lines as a card, never as HTML', () => {
    const el = document.createElement('div');
    fillTip(el, null, 'Refresh the list');
    expect(el.textContent).toBe('Refresh the list');
    expect(el.hasAttribute('data-card')).toBe(false);
    fillTip(el, { title: 'Exit relay · mentoreth21', sub: 'Netherlands', tone: 'ok', tags: 'Exit, Fast, Stable' }, 'Address\t5.2.69.86\nSpeed\t52.4 MB/s\nServers see this address.\n<b>not markup</b>');
    expect(el.hasAttribute('data-card')).toBe(true);
    expect(el.querySelector('.fp-tip-title')!.textContent).toBe('Exit relay · mentoreth21');
    expect(el.querySelector('.fp-tip-sub')!.textContent).toBe('Netherlands');
    expect(el.style.getPropertyValue('--tip-tone')).toBe('var(--fp-ok)');
    expect([...el.querySelectorAll('.fp-tip-tags span')].map((t) => t.textContent)).toEqual(['Exit', 'Fast', 'Stable']);
    expect([...el.querySelectorAll('.fp-tip-k, .fp-tip-v')].map((c) => c.textContent)).toEqual(['Address', '5.2.69.86', 'Speed', '52.4 MB/s']);
    expect(el.querySelector('.fp-tip-note')!.textContent).toBe('Servers see this address. <b>not markup</b>');
    expect(el.querySelector('b')).toBeNull();
    // A colour of its own (#rrggbb), and nothing that is not one.
    fillTip(el, { title: 'Relay', tone: '#9A63BC' }, 'Knows\tyour address');
    expect(el.style.getPropertyValue('--tip-tone')).toBe('#9a63bc');
    fillTip(el, { title: 'Relay', tone: 'red; background: url(x)' }, 'Knows\tyour address');
    expect(el.style.getPropertyValue('--tip-tone')).toBe('');
    // A title alone (older calls) still makes a card; shown again plain, the card's parts go.
    fillTip(el, 'Just a title', 'Line one\nLine two');
    expect(el.querySelector('.fp-tip-title')!.textContent).toBe('Just a title');
    fillTip(el, null, 'Plain again');
    expect(el.children.length).toBe(0);
    expect(el.hasAttribute('data-card')).toBe(false);
  });
});
