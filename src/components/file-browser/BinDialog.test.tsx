// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const now = Date.now() / 1000;
vi.mock('../../lib/tauri-api', () => ({
  binList: vi.fn(async () => ({
    root: '/home/u/.filepilot-bin',
    items: [
      { id: '1', name: 'index.html', original_path: '/home/u/domains/shop/public_html/index.html', deleted_at: now - 120, is_dir: false, size: 2048 },
      { id: '2', name: 'old-theme', original_path: '/home/u/domains/shop/themes/old-theme', deleted_at: now - 28.5 * 86400, is_dir: true, size: null },
    ],
  })),
  binRestore: vi.fn(async () => []),
  binErase: vi.fn(async () => 0),
}));

import { BinDialog, openBin } from './BinDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? '';

beforeEach(async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<BinDialog />));
  await act(async () => openBin('c1'));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('the bin window', () => {
  it('lists by day with short paths and the days left', () => {
    expect(text()).toContain('Today');
    expect(text()).toContain('Older');
    expect(text()).toContain('~/domains/shop/public_html');
    expect(text()).toContain('erased in 30 days');
    expect(text()).toContain('erased in 2 days');
    expect(text()).toContain('2 items');
  });

  it('selects all, then offers to put back or delete them', async () => {
    const all = host.querySelector<HTMLInputElement>('input[aria-label="Select all"]')!;
    await act(async () => all.click());
    expect(text()).toContain('2 selected');
    expect(text()).toContain('Put back 2');
    expect(text()).not.toContain('Empty the bin');
  });

  it('searches by name or where it came from', async () => {
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(search, 'theme');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(text()).toContain('old-theme');
    expect(text()).not.toContain('index.html');
  });
});
