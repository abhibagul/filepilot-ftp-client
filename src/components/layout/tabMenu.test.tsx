// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

import { tabActions, tabKind } from './tabMenu';
import { usePluginStore } from '../../stores/pluginStore';
import type { FileSystemTab } from '../../stores/fileSystemStore';

const tab = (extra: Partial<FileSystemTab>) => ({ id: 't', title: 'T', localPath: 'C:/Users', remotePath: '/var/www', activePane: 'remote', ...extra }) as FileSystemTab;
const labels = (t: FileSystemTab, profile?: object) =>
  tabActions(t, profile as never).flatMap((i) => (i.kind === 'item' ? [i.label] : i.kind === 'separator' ? ['—'] : []));

describe('tab menus by kind of tab', () => {
  it('folders: duplicate and copy the path', () => {
    expect(tabKind(tab({}))).toBe('local');
    expect(labels(tab({}))).toEqual(['New tab', 'Duplicate tab', 'Copy path']);
  });

  it('connections: also edit and disconnect', () => {
    const t = tab({ connectionId: 'c1' });
    expect(tabKind(t)).toBe('connection');
    expect(labels(t, { id: 'p1', name: 'Shop' })).toEqual(['New tab', 'Duplicate tab', 'Copy path', '—', 'Edit connection…', 'Disconnect']);
  });

  it('workflows: run, test run, show in the sidebar; never duplicate', () => {
    const t = tab({ type: 'workflow-editor', workflowId: 'w1' });
    expect(labels(t)).toEqual(['Run', 'Test run', 'Show in Workflows']);
  });

  it('plugin pages: show in Plugins, turn off or on (reload when developing)', () => {
    usePluginStore.setState({
      plugins: [
        { manifest: { id: 'p.on', name: 'On', version: '1.0.0' }, enabled: true },
        { manifest: { id: 'p.dev', name: 'Dev', version: '0.1.0' }, enabled: true, dev: 'C:/dev' },
      ],
    });
    expect(labels(tab({ type: 'plugin-details', pluginId: 'p.on' }))).toEqual(['Show in Plugins', 'Turn off']);
    expect(labels(tab({ type: 'plugin-details', pluginId: 'p.dev' }))).toEqual(['Show in Plugins', 'Reload plugin']);
    // A catalogue plugin not installed: nothing to turn off.
    expect(labels(tab({ type: 'plugin-details', pluginId: 'p.none' }))).toEqual(['Show in Plugins']);
  });

  it('plugin panels: back to the side panel, the plugin’s page, redraw', () => {
    const t = tab({ type: 'plugin-panel', pluginId: 'p.on', pluginPanelId: 'stats' });
    expect(labels(t)).toEqual(['Show in the side panel', 'Plugin page', 'Redraw']);
  });

  it('guides: only moving and closing', () => {
    expect(labels(tab({ type: 'plugin-docs' }))).toEqual([]);
    expect(labels(tab({ type: 'macro-docs' }))).toEqual([]);
  });
});
