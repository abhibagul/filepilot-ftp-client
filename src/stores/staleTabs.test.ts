// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const listed: string[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: { connectionId?: string; path?: string }) => {
    if (cmd === 'list_directory' || cmd === 'list_local_directory') {
      listed.push(`${args.connectionId ?? 'local'}:${args.path}`);
      return { resolved_path: args.path, entries: [] };
    }
    return null;
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { useFileSystemStore } from './fileSystemStore';

const tab = (id: string, connectionId: string | null, remotePath = '/www', leftConnectionId: string | null = null) =>
  ({ id, title: id, type: 'file-browser', connectionId, leftConnectionId, localPath: 'C:/work', remotePath, localEntries: [], remoteEntries: [] }) as never;
const pluginTab = (id: string) => ({ id, title: 'Plugin', type: 'plugin-details', pluginId: 'p', connectionId: null, leftConnectionId: null, localPath: 'C:/hidden', remotePath: '/hidden' }) as never;

const show = (id: string) => {
  const t = useFileSystemStore.getState().tabs.find((x) => x.id === id)!;
  useFileSystemStore.setState({ activeTabId: id, ...t });
};
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  listed.length = 0;
  useFileSystemStore.setState({ tabs: [tab('a', 'c1', '/www'), tab('b', 'c1', '/logs'), tab('c', 'c2'), pluginTab('plugin')] });
  show('a');
});

describe('refreshing after a change', () => {
  it('lists the tab in front, and a tab behind showing the same server lists again when shown', async () => {
    await useFileSystemStore.getState().refreshRemote('c1');
    expect(listed).toEqual(['c1:/www']);
    listed.length = 0;
    useFileSystemStore.getState().setActiveTabId('b');
    await settle();
    expect(listed).toContain('c1:/logs');
    // Only once: shown again, it does not list again.
    listed.length = 0;
    useFileSystemStore.getState().setActiveTabId('a');
    useFileSystemStore.getState().setActiveTabId('b');
    await settle();
    expect(listed).toEqual([]);
  });

  it('leaves tabs showing other servers alone', async () => {
    await useFileSystemStore.getState().refreshRemote('c1');
    listed.length = 0;
    useFileSystemStore.getState().setActiveTabId('c');
    await settle();
    expect(listed).toEqual([]);
  });

  it('does not list another server into the right pane of the tab in front', async () => {
    await useFileSystemStore.getState().refreshRemote('c2');
    expect(listed).toEqual([]);
    expect(useFileSystemStore.getState().tabs.find((t) => t.id === 'a')).toMatchObject({ connectionId: 'c1', remotePath: '/www' });
  });

  it('refreshes the left pane when it is the one showing that server', async () => {
    useFileSystemStore.setState({ tabs: [tab('a', 'c1', '/www', 'c2')] });
    show('a');
    await useFileSystemStore.getState().refreshRemote('c2');
    expect(listed).toEqual(['c2:C:/work']);
  });

  it('lists nothing with a plugin page in front, and the files tab lists again when shown', async () => {
    show('plugin');
    await useFileSystemStore.getState().refreshRemote('c1');
    await useFileSystemStore.getState().refreshLocal();
    expect(listed).toEqual([]);
    useFileSystemStore.getState().setActiveTabId('a');
    await settle();
    expect(listed).toEqual(expect.arrayContaining(['local:C:/work', 'c1:/www']));
  });

  it('re-lists both panes when both show that server', async () => {
    useFileSystemStore.setState({ tabs: [tab('a', 'c1', '/www', 'c1')] });
    show('a');
    await useFileSystemStore.getState().refreshPlace('c1');
    expect(listed.sort()).toEqual(['c1:/www', 'c1:C:/work']);
  });

  it('a folder made in one tab shows there even if another tab came forward meanwhile', async () => {
    const pending = useFileSystemStore.getState().createDirectory('c1', 'new');
    show('c');
    await pending;
    expect(listed).toEqual([]); // tab c shows another server: nothing to list there
    useFileSystemStore.getState().setActiveTabId('a');
    await settle();
    expect(listed).toContain('c1:/www');
  });
});
