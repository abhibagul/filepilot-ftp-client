// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const reads: string[] = [];
vi.mock('../../lib/tauri-api', () => ({
  readFileBinary: vi.fn(async (_c: string, path: string) => {
    reads.push(path);
    return 'AAAA';
  }),
}));

import { ImagePreviewModal } from './ImagePreviewModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pics = ['a.png', 'b.jpg', 'c.webp'].map((n) => ({ path: `/www/${n}`, name: n, size: 100 }));
let host: HTMLDivElement;
let root: Root;
let closed = 0;
const key = (k: string) => act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, cancelable: true })));
const shown = () => host.querySelector('img')?.getAttribute('alt');

beforeEach(async () => {
  reads.length = 0;
  closed = 0;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root.render(<ImagePreviewModal isOpen onClose={() => closed++} connectionId="c1" filePath="/www/b.jpg" fileName="b.jpg" fileSize={100} siblings={pics} />)
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('the picture viewer', () => {
  it('opens on the picture asked for and loads its neighbours ahead', () => {
    expect(shown()).toBe('b.jpg');
    expect(host.textContent).toContain('2 / 3');
    expect(reads.sort()).toEqual(['/www/a.png', '/www/b.jpg', '/www/c.webp']);
  });

  it('steps with the arrow keys and stops at the ends', async () => {
    await key('ArrowRight');
    expect(shown()).toBe('c.webp');
    await key('ArrowRight');
    expect(shown()).toBe('c.webp');
    await key('Home');
    expect(shown()).toBe('a.png');
    expect(host.textContent).toContain('1 / 3');
  });

  it('steps with its buttons, and Escape closes it', async () => {
    await act(async () => (host.querySelector('[aria-label="Previous picture (←)"]') as HTMLButtonElement).click());
    expect(shown()).toBe('a.png');
    await key('Escape');
    expect(closed).toBe(1);
  });
});
