// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('../lib/tauri-api', async (orig) => ({ ...(await orig<object>()), listLocalDirectory: vi.fn(async () => ({ entries: [] })) }));

import { useFileSystemStore } from './fileSystemStore';

const fs = () => useFileSystemStore.getState();

describe('tools open as sheets over the place in front', () => {
  beforeEach(() => {
    const first = fs().tabs[0];
    useFileSystemStore.setState({ tabs: [first], activeTabId: first.id, sheetTabId: null });
  });

  it('opening a tool keeps the place in front and shows the tool over it', () => {
    const placeId = fs().activeTabId;
    fs().addWorkflowTab('w1', 'Nightly backup');
    const tool = fs().tabs.find((t) => t.type === 'workflow-editor')!;
    expect(fs().activeTabId).toBe(placeId);
    expect(fs().sheetTabId).toBe(tool.id);
    // Opening it again does not add a second one.
    fs().closeSheet();
    fs().addWorkflowTab('w1', 'Nightly backup (renamed)');
    expect(fs().tabs.filter((t) => t.type === 'workflow-editor')).toHaveLength(1);
    expect(fs().sheetTabId).toBe(tool.id);
    expect(fs().tabs.find((t) => t.id === tool.id)?.title).toBe('Nightly backup (renamed)');
  });

  it('a place closes the sheet; closing the tool closes its sheet', () => {
    const placeId = fs().activeTabId;
    fs().addPluginDocsTab();
    const tool = fs().sheetTabId!;
    fs().setActiveTabId(placeId);
    expect(fs().sheetTabId).toBeNull();
    fs().setActiveTabId(tool);
    expect(fs().sheetTabId).toBe(tool);
    fs().closeTab(tool);
    expect(fs().sheetTabId).toBeNull();
    expect(fs().activeTabId).toBe(placeId);
  });

  it('closing the place in front moves to another place, never to a tool', () => {
    const first = fs().activeTabId;
    fs().addWorkflowTab('w1', 'Nightly backup');
    fs().addTab('Second');
    const second = fs().activeTabId;
    expect(fs().sheetTabId).toBeNull();
    fs().closeTab(second);
    expect(fs().activeTabId).toBe(first);
  });

  it('with no place in front, a tool is the tab in front itself', () => {
    const placeId = fs().activeTabId;
    fs().addMacroDocsTab();
    const docs = fs().sheetTabId!;
    // Old sessions could leave only tools: make the tool the active tab.
    useFileSystemStore.setState({ activeTabId: docs, sheetTabId: null, tabs: fs().tabs.filter((t) => t.id !== placeId) });
    fs().addPluginDocsTab();
    const guide = fs().tabs.find((t) => t.type === 'plugin-docs')!;
    expect(fs().activeTabId).toBe(guide.id);
    expect(fs().sheetTabId).toBeNull();
  });
});
