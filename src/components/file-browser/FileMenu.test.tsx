// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IconAction, MenuRow, Submenu } from './FileMenu';
import { useMenuKeys } from '../../lib/useMenuKeys';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const picked: string[] = [];
const onClose = vi.fn();

function Menu() {
  const ref = useRef<HTMLDivElement>(null);
  useMenuKeys(ref, onClose);
  return (
    <div ref={ref} role="menu">
      <IconAction icon={null} label="Rename" name="Rename…" onSelect={() => picked.push('rename')} />
      <MenuRow icon={null} label="Batch Rename…" onSelect={() => picked.push('batch')} />
      <Submenu icon={null} label="New">
        <MenuRow icon={null} label="Folder…" onSelect={() => picked.push('folder')} />
        <MenuRow icon={null} label="File…" onSelect={() => picked.push('file')} />
      </Submenu>
      <MenuRow icon={null} label="Permissions…" onSelect={() => picked.push('perms')} />
    </div>
  );
}

let host: HTMLDivElement;
let root: Root;
const key = (k: string) =>
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
const focused = () => (document.activeElement?.textContent || document.activeElement?.getAttribute('aria-label') || '').trim();

beforeEach(async () => {
  picked.length = 0;
  onClose.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<Menu />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('the file menu', () => {
  it('moves through the small buttons and rows, not into a closed submenu', () => {
    expect(focused()).toContain('Rename');
    key('ArrowDown');
    expect(focused()).toBe('Batch Rename…');
    key('ArrowDown');
    expect(focused()).toBe('New');
    key('ArrowDown');
    expect(focused()).toBe('Permissions…');
  });

  it('opens a submenu with →, keeps the arrows inside it, and goes back with Escape', async () => {
    key('ArrowDown');
    key('ArrowDown');
    expect(focused()).toBe('New');
    key('ArrowRight');
    await act(async () => {});
    expect(focused()).toBe('Folder…');
    key('ArrowDown');
    expect(focused()).toBe('File…');
    key('ArrowDown');
    expect(focused()).toBe('Folder…');
    key('Escape');
    expect(onClose).not.toHaveBeenCalled();
    expect(focused()).toBe('New');
    expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
    key('Escape');
    expect(onClose).toHaveBeenCalled();
  });

  it('jumps to an icon-only button by its name', () => {
    key('ArrowDown');
    key('r');
    expect(focused()).toContain('Rename');
  });
});
