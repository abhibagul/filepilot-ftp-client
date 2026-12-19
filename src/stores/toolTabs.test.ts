// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('../lib/tauri-api', async (orig) => ({ ...(await orig<object>()), listLocalDirectory: vi.fn(async () => ({ entries: [] })) }));

import { useFileSystemStore } from './fileSystemStore';

const fs = () => useFileSystemStore.getState();

describe('tools open as tabs', () => {
  beforeEach(() => {
    const first = fs().tabs[0];
    useFileSystemStore.setState({ tabs: [first], activeTabId: first.id });
  });

  it('opening a tool makes it the tab in front; opening it again reuses it', () => {
    fs().addWorkflowTab('w1', 'Nightly backup');
    const tool = fs().tabs.find((t) => t.type === 'workflow-editor')!;
    expect(fs().activeTabId).toBe(tool.id);
    fs().setActiveTabId(fs().tabs[0].id);
    fs().addWorkflowTab('w1', 'Nightly backup (renamed)');
    expect(fs().tabs.filter((t) => t.type === 'workflow-editor')).toHaveLength(1);
    expect(fs().activeTabId).toBe(tool.id);
    expect(fs().tabs.find((t) => t.id === tool.id)?.title).toBe('Nightly backup (renamed)');
  });

  it('closing a tool goes back to the nearest place, not another tool', () => {
    const place = fs().activeTabId;
    fs().addPluginDocsTab();
    fs().addMacroDocsTab();
    const docs = fs().activeTabId;
    fs().closeTab(docs);
    expect(fs().activeTabId).toBe(place);
  });

  it('closing the place in front moves to another place, never to a tool', () => {
    const first = fs().activeTabId;
    fs().addWorkflowTab('w1', 'Nightly backup');
    fs().addTab('Second');
    const second = fs().activeTabId;
    fs().closeTab(second);
    expect(fs().activeTabId).toBe(first);
  });
});
