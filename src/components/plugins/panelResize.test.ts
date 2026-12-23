// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { applyResizers } from './panelResize';

/** A row with a part to resize, drawn as a plugin draws it; sizes as a browser would measure them. */
function draw(attrs: string, parentWidth = 1000) {
  const root = document.createElement('div');
  root.innerHTML = `<div class="row" style="display:flex"><div class="side" ${attrs}>list</div><div class="main">rest</div></div>`;
  document.body.append(root);
  const side = root.querySelector<HTMLElement>('.side')!;
  const row = root.querySelector<HTMLElement>('.row')!;
  Object.defineProperty(row, 'clientWidth', { value: parentWidth, configurable: true });
  Object.defineProperty(row, 'clientHeight', { value: parentWidth, configurable: true });
  // As measured: its inline size when it has one, else 300.
  side.getBoundingClientRect = () => {
    const w = parseFloat(side.style.width) || 300;
    const h = parseFloat(side.style.height) || 200;
    return { width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  applyResizers(root, 'com.example.db.browser');
  return { root, side, handle: root.querySelector<HTMLElement>('.fp-resize')! };
}

const pointer = (type: string, x: number, y = 0) => new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });

describe('resizable parts of plugin panels', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });

  it('puts a handle beside the part, not in it, and drags its width', () => {
    const { side, handle } = draw('data-resize="tables"');
    expect(handle.previousElementSibling).toBe(side);
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.className).toContain('fp-resize-x');
    handle.dispatchEvent(pointer('pointerdown', 300));
    handle.dispatchEvent(pointer('pointermove', 420));
    handle.dispatchEvent(pointer('pointerup', 420));
    expect(side.style.width).toBe('420px');
    expect(side.style.flex).toMatch(/^(none|0 0 auto)$/);
    expect(localStorage.getItem('fp.pluginResize.com.example.db.browser.tables')).toBe('420');
  });

  it('keeps within its bounds and leaves the rest of the row room', () => {
    const { side, handle } = draw('data-resize="tables" data-resize-min="200" data-resize-max="560"');
    handle.dispatchEvent(pointer('pointerdown', 300));
    handle.dispatchEvent(pointer('pointermove', 50));
    expect(side.style.width).toBe('200px');
    handle.dispatchEvent(pointer('pointermove', 900));
    expect(side.style.width).toBe('560px');
    const narrow = draw('data-resize="wide"', 500);
    narrow.handle.dispatchEvent(pointer('pointerdown', 300));
    narrow.handle.dispatchEvent(pointer('pointermove', 900));
    expect(narrow.side.style.width).toBe('420px'); // 500 less 80 for the rest
  });

  it('a part sized from its left or bottom edge grows the other way', () => {
    const left = draw('data-resize="panel" data-resize-edge="left"');
    expect(left.handle.nextElementSibling).toBe(left.side);
    left.handle.dispatchEvent(pointer('pointerdown', 500));
    left.handle.dispatchEvent(pointer('pointermove', 400));
    expect(left.side.style.width).toBe('400px');
    const bottom = draw('data-resize="sql" data-resize-edge="bottom"');
    expect(bottom.handle.className).toContain('fp-resize-y');
    bottom.handle.dispatchEvent(pointer('pointerdown', 0, 200));
    bottom.handle.dispatchEvent(pointer('pointermove', 0, 330));
    expect(bottom.side.style.height).toBe('330px');
  });

  it('keeps the size when the panel is drawn again, and per panel', () => {
    localStorage.setItem('fp.pluginResize.com.example.db.browser.tables', '380');
    expect(draw('data-resize="tables"').side.style.width).toBe('380px');
    const other = document.createElement('div');
    other.innerHTML = '<div style="display:flex"><div data-resize="tables">x</div><div>y</div></div>';
    applyResizers(other, 'com.example.other.panel');
    expect(other.querySelector<HTMLElement>('[data-resize]')!.style.width).toBe('');
  });

  it('arrow keys size it; a double-click gives the plugin its own size back', () => {
    const { side, handle } = draw('data-resize="tables"');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(side.style.width).toBe('316px');
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(side.style.width).toBe('300px');
    handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(side.style.width).toBe('');
    expect(localStorage.getItem('fp.pluginResize.com.example.db.browser.tables')).toBeNull();
  });
});
