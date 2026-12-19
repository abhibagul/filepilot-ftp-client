// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
const migrateFolders = vi.fn(async () => 'transfer-1');
vi.mock('../../lib/tauri-api', async (orig) => ({
  ...(await orig<object>()),
  migrateFolders: (...a: unknown[]) => migrateFolders(...(a as [])),
  listLocalDirectory: vi.fn(async () => ({ entries: [] })),
  listDirectory: vi.fn(async () => ({ entries: [] })),
}));
const resumePending = vi.fn(async (_tabId: string) => {});
vi.mock('../../lib/sessionRestore', async (orig) => ({ ...(await orig<object>()), resumePending: (id: string) => resumePending(id) }));
const confirm = vi.fn(async () => true);

import { TabBar } from './TabBar';
import { useFileSystemStore, type FileSystemTab } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useTransferStore } from '../../stores/transferStore';
import { useModalStore } from '../../stores/modalStore';
import { useRestoreStore } from '../../lib/sessionRestore';

const base = { localEntries: [], remoteEntries: [], localLoading: false, remoteLoading: false, localError: null, remoteError: null, selectedLocalPaths: new Set<string>(), selectedRemotePaths: new Set<string>(), activePane: 'local' as const, localGitStatuses: {} };
const place = (id: string, extra: Partial<FileSystemTab> = {}): FileSystemTab => ({ id, title: id, connectionId: null, leftConnectionId: null, localPath: 'C:\\Users\\me', remotePath: '/', ...base, ...extra });
const tool = (id: string, extra: Partial<FileSystemTab>): FileSystemTab => ({ ...place(id), localPath: '', remotePath: '', ...extra });

let root: Root;
let host: HTMLDivElement;
const text = () => host.textContent ?? '';
const tabEl = (name: string) =>
  Array.from(host.querySelectorAll('[role="presentation"]')).find((el) => el.textContent?.includes(name)) as HTMLElement;
const key = (type: 'keydown' | 'keyup', init: KeyboardEventInit) => act(async () => void window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, ...init })));

function setTabs(tabs: FileSystemTab[], active: string) {
  const front = tabs.find((t) => t.id === active)!;
  useFileSystemStore.setState({ tabs, activeTabId: active, ...front });
}

describe('the places bar', () => {
  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    migrateFolders.mockClear();
    resumePending.mockClear();
    confirm.mockClear();
    useModalStore.setState({ confirm } as never);
    useConnectionStore.setState({
      profiles: [
        { id: 'p-prod', name: 'Shop', protocol: 'sftp', host: 'shop.example.com', port: 2222, username: 'deploy', options: { ui_production: 'true' }, tags: [] },
        { id: 'p-s3', name: 'Backups', protocol: 's3', host: 's3', options: {}, tags: [] },
      ] as never,
      sessions: { c1: { profileId: 'p-prod', info: { host: 'shop' } }, c2: { profileId: 'p-s3', info: { host: 's3' } } } as never,
    });
    useTransferStore.setState({ transfers: new Map() });
    useRestoreStore.setState({ pending: {} });
    setTabs(
      [
        place('pc'),
        tool('wf', { title: 'Nightly backup', type: 'workflow-editor', workflowId: 'w1' }),
        place('shop', { connectionId: 'c1', remotePath: '/var/www', activePane: 'remote' }),
        place('s3', { connectionId: 'c2', remotePath: '/backups', remoteEntries: [{ name: 'old.zip', path: '/backups/old.zip', entry_type: 'file' } as never] }),
      ],
      'pc',
    );
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<TabBar />));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it('shows every tab in one strip, in order, with their names', () => {
    const titles = Array.from(host.querySelectorAll('[role="tab"]')).map((t) => t.textContent);
    expect(titles).toEqual(['This computer', 'Nightly backup', 'Shop', 'Backups']);
    // Tools are tabs like the others: same shape.
    expect(tabEl('Nightly backup').className).toContain('rounded-t-[10px]');
    // The production server says so.
    expect(host.querySelector('[aria-label="Production server"]')).toBeTruthy();
    // The strip takes the row: tabs sized by their own width have none to give it,
    // and without this a lone tab shrank to its icon (its name gone).
    expect(host.querySelector('[role="tablist"]')?.className).toMatch(/(^| )flex-1( |$)/);
    // The tab in front always keeps room for its name.
    expect(tabEl('This computer').className).toContain('min-w-[140px]');
    // It is the colour of what is under it, and nothing runs under it: it flows into it.
    expect(tabEl('This computer').style.background).toBe('var(--color-surface-2)');
    expect(host.querySelector('[data-region="Tabs"]')?.className).not.toContain('border-b');
  });

  it('a tool opens as its own tab; closing it goes back to files', async () => {
    await act(async () => tabEl('Nightly backup').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
    expect(useFileSystemStore.getState().activeTabId).toBe('wf');
    await key('keydown', { key: 'w', ctrlKey: true });
    // The nearest place, not another tool.
    expect(useFileSystemStore.getState().activeTabId).toBe('shop');
    expect(useFileSystemStore.getState().tabs.some((t) => t.id === 'wf')).toBe(false);
  });

  it('Alt+1…9 go to tabs, and holding Alt shows their numbers', async () => {
    vi.useFakeTimers();
    await key('keydown', { key: 'Alt', altKey: true });
    await act(async () => void vi.advanceTimersByTime(400));
    expect(text()).toContain('1');
    expect(host.querySelectorAll('.bg-text-primary').length).toBe(4);
    await key('keydown', { key: '2', code: 'Digit2', altKey: true });
    expect(useFileSystemStore.getState().activeTabId).toBe('wf');
    await key('keydown', { key: '3', code: 'Digit3', altKey: true });
    expect(useFileSystemStore.getState().activeTabId).toBe('shop');
    await key('keydown', { key: '9', code: 'Digit9', altKey: true });
    expect(useFileSystemStore.getState().activeTabId).toBe('s3');
    await key('keyup', { key: 'Alt' });
    expect(host.querySelectorAll('.bg-text-primary').length).toBe(0);
  });

  it('Ctrl+Tab goes back to the last tab; held, further back', async () => {
    const fs = () => useFileSystemStore.getState();
    await act(async () => fs().setActiveTabId('shop'));
    await act(async () => fs().setActiveTabId('s3'));
    await key('keydown', { key: 'Tab', ctrlKey: true });
    expect(fs().activeTabId).toBe('shop');
    await key('keydown', { key: 'Tab', ctrlKey: true });
    expect(fs().activeTabId).toBe('pc');
    await key('keyup', { key: 'Control' });
    // Released: the last one is now the one before.
    await key('keydown', { key: 'Tab', ctrlKey: true });
    expect(fs().activeTabId).toBe('s3');
    await key('keyup', { key: 'Control' });
  });

  it('files dropped on a place are copied into its folder; production asks first', async () => {
    const drop = async (name: string) => {
      const dt = { types: ['application/json'], files: [], items: [], getData: () => JSON.stringify({ pane: 'local', entry: { name: 'report.pdf', path: 'C:\\Users\\me\\report.pdf', entry_type: 'file' } }) };
      const ev = new Event('drop', { bubbles: true }) as unknown as DragEvent;
      Object.defineProperty(ev, 'dataTransfer', { value: dt });
      await act(async () => void tabEl(name).dispatchEvent(ev));
      await act(async () => new Promise((r) => setTimeout(r, 0)));
    };
    await drop('Backups');
    expect(migrateFolders).toHaveBeenCalledWith(null, 'C:\\Users\\me\\report.pdf', 'c2', '/backups/report.pdf', false);
    expect(confirm).not.toHaveBeenCalled();
    await drop('Shop');
    expect(confirm).toHaveBeenCalled();
    expect(migrateFolders).toHaveBeenLastCalledWith(null, 'C:\\Users\\me\\report.pdf', 'c1', '/var/www/report.pdf', false);
  });

  it('hovering a place shows what is going up or down on it, without switching', async () => {
    vi.useFakeTimers();
    await act(async () =>
      useTransferStore.setState({
        transfers: new Map([
          ['t1', { id: 't1', connection_id: 'c2', is_upload: true, source_path: 'C:\\Users\\me\\report.pdf', dest_path: '/backups/report.pdf', status: 'inprogress', transferred_bytes: 25, total_bytes: 100, speed_bps: 0 } as never],
          ['t2', { id: 't2', connection_id: 'c2', is_upload: false, source_path: '/backups/old.zip', dest_path: 'C:\\Users\\me\\old.zip', status: 'queued', transferred_bytes: 0, speed_bps: 0 } as never],
        ]),
      }),
    );
    await act(async () => tabEl('Backups').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    await act(async () => void vi.advanceTimersByTime(500));
    const card = host.querySelector('[role="tooltip"]')!;
    expect(card.textContent).toContain('/backups');
    expect(card.textContent).toContain('report.pdf');
    expect(card.textContent).toContain('25%');
    expect(card.textContent).toContain('old.zip');
    expect(card.textContent).toContain('Waiting');
    expect(card.querySelector('[aria-label="Upload"]')).toBeTruthy();
    expect(useFileSystemStore.getState().activeTabId).toBe('pc');
  });

  it('hovering the tab in front shows which server it is, and where', async () => {
    vi.useFakeTimers();
    await act(async () => useFileSystemStore.getState().setActiveTabId('shop'));
    await act(async () => tabEl('Shop').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    await act(async () => void vi.advanceTimersByTime(500));
    const card = host.querySelector('[role="tooltip"]')!;
    expect(card.textContent).toContain('SFTP · deploy@shop.example.com:2222');
    expect(card.textContent).toContain('Production');
    expect(card.textContent).toContain('Connected');
    expect(card.textContent).toContain('/var/www');
    expect(card.textContent).toContain('You are here');
    // No browser tooltip on top of it.
    expect(tabEl('Shop').getAttribute('title')).toBeNull();
    // Moving on to the next tab: its card shows at once.
    // (React makes enter and leave from over and out.)
    await act(async () => tabEl('Shop').dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: tabEl('Backups') })));
    await act(async () => tabEl('Backups').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: tabEl('Shop') })));
    expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('Backups');
  });

  it('hovering a tool says what it is', async () => {
    vi.useFakeTimers();
    await act(async () => tabEl('Nightly backup').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    await act(async () => void vi.advanceTimersByTime(500));
    const card = host.querySelector('[role="tooltip"]')!;
    expect(card.textContent).toContain('Workflow');
    expect(card.textContent).toContain('Click to open it');
  });

  it('shows transfers on the place they run on', async () => {
    await act(async () =>
      useTransferStore.setState({ transfers: new Map([['t', { id: 't', connection_id: 'c2', status: 'inprogress', transferred_bytes: 40, total_bytes: 100 } as never]]) }),
    );
    expect(tabEl('Backups').querySelector('[role="tab"]')?.getAttribute('aria-description')).toContain('Transferring, 40%');
  });

  it('a dropped server reconnects when clicked', async () => {
    await act(async () => useRestoreStore.setState({ pending: { s3: { profileId: 'p-s3', path: '/backups' } } }));
    await act(async () => tabEl('Backups').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
    expect(resumePending).toHaveBeenCalledWith('s3');
  });
});

describe('the front tab matches the page under it', () => {
  it('takes each page’s own colour', async () => {
    const { pageColor } = await import('./TabBar');
    const t = (type?: FileSystemTab['type']) => ({ ...place('x'), type });
    expect(pageColor(t()).bg).toBe('var(--color-surface-2)');
    expect(pageColor(t('workflow-editor')).bg).toBe('var(--color-surface-1)');
    // Plugins look like the other tabs.
    expect(pageColor(t('plugin-details')).bg).toBe('var(--color-surface-2)');
    expect(pageColor(t('plugin-panel'))).toEqual({ bg: 'var(--color-surface-2)', apart: true });
  });
});
