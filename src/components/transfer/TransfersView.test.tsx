// @vitest-environment happy-dom
// Nothing has a size here: draw every row (the app draws those in view).
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, getItemKey }: { count: number; getItemKey: (i: number) => string }) => ({
    getTotalSize: () => count * 48,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: getItemKey(index), start: index * 48 })),
  }),
}));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => 'new-id');
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { TransfersView, countByGroup, transferItems } from './TransfersView';
import { TransferPanel } from './TransferPanel';
import { useTransferStore } from '../../stores/transferStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useSudoStore } from '../../lib/sudoUpload';
import { rememberOrigin } from '../../lib/transferOrigins';
import type { TransferProgress } from '../../types/transfer';

const tr = (id: string, status: TransferProgress['status'], extra: Partial<TransferProgress> = {}): TransferProgress => ({
  id,
  source_path: `C:\\work\\${id}.txt`,
  dest_path: `/var/www/${id}.txt`,
  is_upload: true,
  transferred_bytes: 40,
  total_bytes: 100,
  speed_bps: 2048,
  status,
  connection_id: 'c1',
  ...extra,
});

let root: Root;
let host: HTMLDivElement;
const text = () => host.textContent ?? '';
const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim().startsWith(label)) as HTMLButtonElement;
const click = (el: Element) => act(async () => void (el as HTMLElement).click());

describe('the transfers list', () => {
  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    invoke.mockClear();
    useConnectionStore.setState({
      profiles: [
        { id: 'p1', name: 'Shop', protocol: 'sftp', host: 'shop', options: {}, tags: [] },
        { id: 'p2', name: 'Backups', protocol: 's3', host: 's3', options: {}, tags: [] },
      ] as never,
      sessions: {
        c1: { profileId: 'p1', info: { host: 'shop' }, request: { protocol: 'sftp', host: 'shop', options: {} } },
        c2: { profileId: 'p2', info: { host: 's3' }, request: { protocol: 's3', host: 's3', options: {} } },
      } as never,
    });
    useSudoStore.setState({ queue: [] });
    useTransferStore.setState({
      transfers: new Map([
        ['run', tr('run', 'inprogress')],
        ['wait', tr('wait', 'queued')],
      ]),
      history: [
        tr('ok', 'completed', { finished_at: Date.now() - 120_000, transferred_bytes: 100 }),
        tr('denied', 'failed', { error: 'Permission denied: /var/www/denied.txt' }),
        tr('copy', 'failed', { error: 'Connection reset', is_upload: false, source_path: '/backups/copy.txt', dest_path: '/var/www/copy.txt' }),
      ],
      offlineQueue: [{ id: 'off', is_upload: true, local_path: 'C:\\work\\later.txt', remote_path: '/var/www/later.txt', connection_id: 'c1', file_name: 'later.txt' }],
      reports: {},
      speedHistory: [],
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<TransfersView />));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('puts every transfer in one list, running first, with counts per kind', () => {
    const s = useTransferStore.getState();
    const items = transferItems(s.transfers, s.history, s.offlineQueue);
    expect(countByGroup(items)).toEqual({ all: 6, active: 1, waiting: 2, failed: 2, done: 1 });
    const names = Array.from(host.querySelectorAll('[role="listitem"]')).map((r) => r.querySelector('.font-semibold')?.textContent);
    expect(names).toEqual(['run.txt', 'wait.txt', 'later.txt', 'denied.txt', 'copy.txt', 'ok.txt']);
  });

  it('says where from and where to by name, and why one failed', () => {
    expect(text()).toContain('This computer → Shop · /var/www');
    expect(text()).toContain('Waits for the network');
    expect(text()).toContain('Permission denied: /var/www/denied.txt');
    expect(text()).toContain('2 min ago');
  });

  it('filters by kind', async () => {
    await click(host.querySelector('[role="radio"][aria-checked="false"]:nth-child(4)')!);
    const rows = host.querySelectorAll('[role="listitem"]');
    expect(rows).toHaveLength(2);
    expect(text()).toContain('Clear failed');
  });

  it('offers sudo for an upload refused for permission on an SSH server', async () => {
    await click(button('Sudo'));
    expect(useSudoStore.getState().queue[0]).toMatchObject({ connectionId: 'c1', paths: ['/var/www/denied.txt'] });
  });

  it('retries exactly as it was started: a copy between servers stays one', async () => {
    rememberOrigin('copy', { kind: 'migrate', srcConnId: 'c2', srcPath: '/backups/copy.txt', destConnId: 'c1', destPath: '/var/www/copy.txt', deleteSource: false, options: {} });
    await act(async () => root.render(<TransfersView />));
    const retries = Array.from(host.querySelectorAll('button')).filter((b) => b.textContent?.trim() === 'Retry');
    // Only the one we know how to start again.
    expect(retries).toHaveLength(1);
    await click(retries[0]);
    expect(invoke).toHaveBeenCalledWith('migrate_folders', expect.objectContaining({ srcConnId: 'c2', destConnId: 'c1', srcPath: '/backups/copy.txt', destPath: '/var/www/copy.txt' }));
    expect(useTransferStore.getState().history.some((h) => h.id === 'copy')).toBe(false);
  });

  it('clears what is done, keeping the rest', async () => {
    await click(button('Clear done'));
    expect(useTransferStore.getState().history.map((h) => h.id)).toEqual(['denied', 'copy']);
  });
});

describe('the bottom panel', () => {
  it('has five places instead of nine tabs', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const el = document.createElement('div');
    document.body.appendChild(el);
    const r = createRoot(el);
    await act(async () => r.render(<TransferPanel />));
    const tabs = Array.from(el.querySelectorAll('[role="tab"]')).map((t) => t.getAttribute('title'));
    expect(tabs).toHaveLength(5);
    expect(el.textContent).not.toContain('Scheduler');
    await act(async () => r.unmount());
    el.remove();
  });
});

describe('arranging the bottom panel tabs', () => {
  const tabNames = (el: HTMLElement) => Array.from(el.querySelectorAll('[role="tab"]')).map((t) => t.textContent?.replace(/\d+/g, '').trim());
  const mount = async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useTransferStore.setState({ transfers: new Map(), history: [], offlineQueue: [] });
    const el = document.createElement('div');
    document.body.appendChild(el);
    const r = createRoot(el);
    await act(async () => r.render(<TransferPanel />));
    return { el, r };
  };

  it('moves a tab by dragging it, and keeps the order for next time', async () => {
    localStorage.removeItem('filepilot_panel_tab_order');
    const { el, r } = await mount();
    const tabs = Array.from(el.querySelectorAll<HTMLElement>('[role="tab"]'));
    // Five tabs side by side, 100 px each.
    tabs.forEach((t, i) => (t.getBoundingClientRect = () => ({ left: i * 100, width: 100, right: i * 100 + 100, top: 0, bottom: 40, height: 40, x: i * 100, y: 0, toJSON: () => ({}) })));
    const ssh = tabs[4];
    await act(async () => void ssh.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 450 })));
    await act(async () => void ssh.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 30 })));
    await act(async () => void ssh.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 30 })));
    expect(tabNames(el)).toEqual(['SSH', 'Transfers', 'Sync', 'Logs', 'Console']);
    expect(JSON.parse(localStorage.getItem('filepilot_panel_tab_order')!)).toEqual(['ssh', 'transfers', 'sync', 'logs', 'terminal']);
    await act(async () => r.unmount());
    el.remove();
    // Opened again: the same order.
    const again = await mount();
    expect(tabNames(again.el)).toEqual(['SSH', 'Transfers', 'Sync', 'Logs', 'Console']);
    await act(async () => again.r.unmount());
    again.el.remove();
  });

  it('can move a tab from its menu, and go back to the usual order', async () => {
    localStorage.removeItem('filepilot_panel_tab_order');
    const { el, r } = await mount();
    const menuItem = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
    await act(async () => void el.querySelector('[role="tab"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })));
    await act(async () => menuItem('Move right').click());
    expect(tabNames(el)).toEqual(['Sync', 'Transfers', 'Logs', 'Console', 'SSH']);
    await act(async () => void el.querySelector('[role="tab"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 })));
    await act(async () => menuItem('Reset tab order').click());
    expect(tabNames(el)).toEqual(['Transfers', 'Sync', 'Logs', 'Console', 'SSH']);
    await act(async () => r.unmount());
    el.remove();
  });
});
