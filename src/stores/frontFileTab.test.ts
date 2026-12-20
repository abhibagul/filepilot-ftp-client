// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { frontFileTab, useFileSystemStore } from './fileSystemStore';

const fileTab = (id: string, connectionId: string | null) => ({ id, title: id, type: 'file-browser', connectionId, leftConnectionId: null }) as never;
const pluginTab = (id: string) => ({ id, title: 'Plugin', type: 'plugin-details', pluginId: 'p', connectionId: null, leftConnectionId: null }) as never;

beforeEach(() => {
  useFileSystemStore.setState({ tabs: [fileTab('files', 'c1'), pluginTab('plugin')], activeTabId: 'plugin' });
});

describe('opening a connection while a plugin page is in front', () => {
  it('goes to the files tab that already shows it', () => {
    expect(frontFileTab('c1')).toBe(true);
    expect(useFileSystemStore.getState().activeTabId).toBe('files');
    expect(useFileSystemStore.getState().tabs).toHaveLength(2);
  });

  it('opens a new files tab for another connection, leaving the plugin page as it was', () => {
    expect(frontFileTab('c2')).toBe(false);
    const { tabs, activeTabId } = useFileSystemStore.getState();
    expect(tabs).toHaveLength(3);
    const front = tabs.find((t) => t.id === activeTabId)!;
    expect(front.type ?? 'file-browser').toBe('file-browser');
    expect(tabs.find((t) => t.id === 'plugin')).toMatchObject({ type: 'plugin-details', connectionId: null });
  });

  it('does nothing when a files tab is in front', () => {
    useFileSystemStore.setState({ activeTabId: 'files' });
    expect(frontFileTab('c2')).toBe(false);
    expect(useFileSystemStore.getState().tabs).toHaveLength(2);
    expect(useFileSystemStore.getState().activeTabId).toBe('files');
  });
});
