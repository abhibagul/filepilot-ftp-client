// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PluginGrid, changesOf, cleanGridSpec, nextZoom, pendingCount, type Pending } from './PluginGrid';
import { useModalStore } from '../../stores/modalStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const spec = (over: Record<string, unknown> = {}) =>
  cleanGridSpec({
    columns: [{ name: 'id', type: 'int', key: true }, { name: 'name', type: 'varchar(50)' }, { name: 'email', type: 'varchar(100)' }],
    rows: [
      [1, 'Ana', 'ana@example.com'],
      [2, 'Ben', null],
      [3, 'Cy', 'cy@example.com'],
    ],
    version: 'v1',
    editable: true,
    insert: true,
    delete: true,
    ...over,
  });

describe('a grid’s data', () => {
  it('is checked and cut to size', () => {
    const s = cleanGridSpec({ columns: ['a', { name: 'b', width: 5 }], rows: [[1, { $bytes: 'AA==', size: 1 }, 'extra']], version: 3, editable: 'yes' });
    expect(s.columns.map((c) => c.name)).toEqual(['a', 'b']);
    expect(s.columns[1].width).toBeUndefined();
    expect(s.rows).toEqual([[1, { $bytes: 'AA==', size: 1 }]]);
    expect(s.editable).toBe(false);
    expect(s.version).toBe('3');
  });

  it('zooms in steps, as a spreadsheet does', () => {
    expect(nextZoom(1, 1)).toBe(1.1);
    expect(nextZoom(1, -1)).toBe(0.9);
    expect(nextZoom(2, 1)).toBe(2);
    expect(nextZoom(0.5, -1)).toBe(0.5);
    expect(nextZoom(1.05, 1)).toBe(1.1);
  });

  it('gives its changes by row and column', () => {
    const p: Pending = { version: 'v', edits: { '0:2': 'x', '0:1': 'y', '1:1': 'z' }, inserts: [[undefined, 'new', null]], deletes: [1] };
    expect(pendingCount(p)).toBe(5);
    expect(changesOf(p)).toEqual({ version: 'v', updates: [{ row: 0, values: { 1: 'y', 2: 'x' } }], inserts: [{ values: { 1: 'new', 2: null } }], deletes: [1] });
  });
});

describe('the grid', () => {
  let host: HTMLDivElement;
  let root: Root;
  let onAction: ReturnType<typeof vi.fn>;
  const cell = (r: number, c: number) => host.querySelector(`[data-cell="${r}:${c}"]`) as HTMLElement;
  const mouse = (el: Element, type: string, init: MouseEventInit = {}) => act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, ...init })));
  const key = (el: Element, k: string, init: KeyboardEventInit = {}) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init })));
  const draw = (s = spec(), storeKey = `k${Math.random()}`) => act(() => root.render(<PluginGrid spec={s} storeKey={storeKey} title="Rows" onAction={onAction} />));

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    onAction = vi.fn(async () => {});
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('the cell panel is made taller by its top edge, kept for every grid; a double-click gives it back its height', async () => {
    localStorage.removeItem('fp.gridCellHeight');
    await draw();
    await mouse(cell(0, 1), 'mousedown');
    const panel = () => host.querySelector('.fpg-cell') as HTMLElement;
    const handle = host.querySelector('[role="separator"][aria-label="Height of the cell panel"]') as HTMLElement;
    expect(panel().style.height).toBe('128px');
    expect(handle.nextElementSibling).toBe(panel());
    // Dragged up 90 px: 90 px taller.
    await act(async () => {
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientY: 500 }));
      handle.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientY: 410 }));
      handle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientY: 410 }));
    });
    expect(panel().style.height).toBe('218px');
    expect(localStorage.getItem('fp.gridCellHeight')).toBe('218');
    await key(handle, 'ArrowDown');
    expect(panel().style.height).toBe('202px');
    // Not smaller than a few lines.
    for (let i = 0; i < 12; i++) await key(handle, 'ArrowDown');
    expect(panel().style.height).toBe('72px');
    // Another grid (another table) opens with the same height.
    await act(() => root.render(<PluginGrid spec={spec()} storeKey="other" title="Other" onAction={onAction} />));
    await mouse(cell(0, 1), 'mousedown');
    expect(panel().style.height).toBe('72px');
    await mouse(handle.isConnected ? handle : (host.querySelector('[aria-label="Height of the cell panel"]') as HTMLElement), 'dblclick');
    expect(panel().style.height).toBe('128px');
    expect(localStorage.getItem('fp.gridCellHeight')).toBeNull();
  });

  it('edits a cell by double-click and Enter, then saves the changes together', async () => {
    await draw();
    expect(cell(0, 1).textContent).toBe('Ana');
    expect(cell(1, 2).className).toContain('null');
    await mouse(cell(0, 1), 'mousedown');
    await mouse(cell(0, 1), 'dblclick');
    const input = host.querySelector('input.fpg-input') as HTMLInputElement;
    expect(input.value).toBe('Ana');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'Anna');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await key(input, 'Enter');
    expect(cell(0, 1).textContent).toBe('Anna');
    expect(cell(0, 1).className).toContain('edited');
    // Enter moved down a row.
    expect(cell(1, 1).className).toContain('current');
    expect(host.textContent).toContain('1 change not saved');
    const save = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Save 1')!;
    await act(async () => save.click());
    expect(onAction).toHaveBeenCalledWith('grid-save', { changes: JSON.stringify({ version: 'v1', updates: [{ row: 0, values: { 1: 'Anna' } }], inserts: [], deletes: [] }) });
  });

  it('typing replaces a cell; a number stays a number; Ctrl+Z undoes', async () => {
    await draw();
    await mouse(cell(2, 0), 'mousedown');
    const grid = host.querySelector('[role="grid"]')!;
    await key(grid, '7');
    const input = host.querySelector('input.fpg-input') as HTMLInputElement;
    expect(input.value).toBe('7');
    await key(input, 'Enter');
    const save = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Save'))!;
    await act(async () => save().click());
    expect(JSON.parse(onAction.mock.calls[0][1].changes).updates).toEqual([{ row: 2, values: { 0: 7 } }]);
    await key(grid, 'z', { ctrlKey: true });
    expect(host.textContent).not.toContain('not saved');
  });

  it('fills down by dragging the corner square, and deletes rows', async () => {
    await draw();
    await mouse(cell(0, 2), 'mousedown');
    await mouse(window as unknown as Element, 'mouseup');
    const handle = host.querySelector('.fpg-handle')!;
    await mouse(handle, 'mousedown');
    await mouse(cell(2, 2), 'mouseover');
    expect(cell(1, 2).className).toContain('fill');
    await act(async () => void window.dispatchEvent(new MouseEvent('mouseup')));
    expect(cell(1, 2).textContent).toBe('ana@example.com');
    expect(cell(2, 2).textContent).toBe('ana@example.com');
    expect(host.textContent).toContain('2 changes not saved');
    // Right-click → Delete row.
    await mouse(cell(1, 0), 'mousedown');
    await act(async () => void cell(1, 0).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })));
    const del = [...host.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Delete row') as HTMLButtonElement;
    await act(async () => del.click());
    expect(host.querySelector('tr.fpg-deleted')).not.toBeNull();
    const save = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Save'))!;
    await act(async () => save.click());
    const ch = JSON.parse(onAction.mock.calls[0][1].changes);
    expect(ch.deletes).toEqual([1]);
    expect(ch.updates).toEqual([{ row: 2, values: { 2: 'ana@example.com' } }]);
  });

  it('asks first when rows deleted take others with them (confirmDelete); not for other changes', async () => {
    const asked: string[] = [];
    let answer = false;
    const original = useModalStore.getState().confirm;
    useModalStore.setState({ confirm: (async (_t: string, text: string) => (asked.push(text), answer)) as typeof original });
    await draw(spec({ confirmDelete: 'Deleting rows also deletes theirs in posts.' }));
    await mouse(cell(1, 0), 'mousedown');
    await act(async () => void cell(1, 0).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })));
    const del = [...host.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Delete row') as HTMLButtonElement;
    await act(async () => del.click());
    const save = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Save'))!;
    await act(async () => save().click());
    expect(asked).toEqual(['Deleting rows also deletes theirs in posts.']);
    expect(onAction).not.toHaveBeenCalled();
    answer = true;
    await act(async () => save().click());
    expect(JSON.parse(onAction.mock.calls[0][1].changes).deletes).toEqual([1]);
    useModalStore.setState({ confirm: original });
  });

  it('pastes from a spreadsheet', async () => {
    await draw();
    await mouse(cell(0, 1), 'mousedown');
    const grid = host.querySelector('[role="grid"]')!;
    const ev = new Event('paste', { bubbles: true }) as Event & { clipboardData: { getData: () => string } };
    ev.clipboardData = { getData: () => 'X\tx@example.com\nY\ty@example.com\n' };
    await act(async () => void grid.dispatchEvent(ev));
    expect(cell(0, 1).textContent).toBe('X');
    expect(cell(1, 2).textContent).toBe('y@example.com');
  });

  it('keeps changes while drawn again, and drops them for new rows', async () => {
    const k = 'same';
    await draw(spec(), k);
    await mouse(cell(0, 1), 'mousedown');
    await key(host.querySelector('[role="grid"]')!, 'Delete');
    expect(host.textContent).toContain('1 change not saved');
    await act(() => root.unmount());
    root = createRoot(host);
    await draw(spec(), k);
    expect(host.textContent).toContain('1 change not saved');
    await draw(spec({ version: 'v2' }), k);
    expect(host.textContent).not.toContain('not saved');
  });

  it('a yes / no column turns over on double-click; JSON is checked; a row shows as a form', async () => {
    await draw(cleanGridSpec({ columns: [{ name: 'on', type: 'tinyint(1)' }, { name: 'meta', type: 'json' }], rows: [[1, '{"a":1}']], version: 'j', editable: true }));
    expect(cell(0, 0).querySelector('.fpg-check.on')).not.toBeNull();
    await mouse(cell(0, 0), 'dblclick');
    expect(cell(0, 0).querySelector('.fpg-check.on')).toBeNull();
    await mouse(cell(0, 1), 'mousedown');
    await key(host.querySelector('[role="grid"]')!, '{');
    const input = host.querySelector('input.fpg-input') as HTMLInputElement;
    await key(input, 'Enter');
    expect(host.querySelector('.fpg-err')?.textContent).toMatch(/Not valid JSON/);
    await key(input, 'Escape');
    const form = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Form view')!;
    await act(async () => form.click());
    expect(host.querySelector('.fpg-form')?.textContent).toContain('meta');
    expect((host.querySelector('.fpg-form input[type=checkbox]') as HTMLInputElement).checked).toBe(false);
  });

  it('read-only grids do not edit; binary values are not editable', async () => {
    await draw(spec({ editable: false }));
    await mouse(cell(0, 1), 'mousedown');
    await mouse(cell(0, 1), 'dblclick');
    expect(host.querySelector('input.fpg-input')).toBeNull();
    await draw(cleanGridSpec({ columns: [{ name: 'b' }], rows: [[{ $bytes: 'AA==', size: 2048 }]], version: 'b', editable: true }));
    expect(cell(0, 0).textContent).toBe('binary · 2.0 KB');
    await mouse(cell(0, 0), 'dblclick');
    expect(host.querySelector('input.fpg-input')).toBeNull();
  });
});
