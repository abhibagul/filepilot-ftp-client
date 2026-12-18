/**
 * What a tab's right-click menu offers, by kind of tab. Every kind ends with
 * the same moving and closing (TabBar adds those); the first part is its own:
 * a folder tab can be duplicated and its path copied, a connection edited or
 * disconnected, a workflow run, a plugin page or panel shown where it lives.
 */
import { Copy, ClipboardCopy, FlaskConical, LayoutPanelLeft, Pencil, Play, Plug, Plus, Power, Puzzle, RefreshCw, Unplug, Workflow } from 'lucide-react';
import type { FileSystemTab } from '../../stores/fileSystemStore';
import type { ConnectionProfile } from '../../types/connection';
import type { MenuItem } from './sidebar/ContextMenu';
import { usePluginStore } from '../../stores/pluginStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useToastStore } from '../../stores/toastStore';

const showSection = (section: string) => window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: section }));

function copy(text: string) {
  navigator.clipboard
    .writeText(text)
    .then(() => useToastStore.getState().addToast('Path copied', 'success', 1500))
    .catch(() => useToastStore.getState().addToast('Could not copy', 'error'));
}

/** The kind of a tab, for its menu (and anything else that differs by kind). */
export type TabKind = 'local' | 'connection' | 'workflow' | 'plugin-page' | 'plugin-panel' | 'other';

export function tabKind(tab: FileSystemTab): TabKind {
  switch (tab.type ?? 'file-browser') {
    case 'file-browser':
      return tab.connectionId ? 'connection' : 'local';
    case 'workflow-editor':
      return 'workflow';
    case 'plugin-details':
      return 'plugin-page';
    case 'plugin-panel':
      return 'plugin-panel';
    default:
      return 'other';
  }
}

/** The first part of a tab's menu: what only this kind of tab can do. */
export function tabActions(tab: FileSystemTab, profile?: ConnectionProfile): MenuItem[] {
  const fs = useFileSystemStore.getState();
  const kind = tabKind(tab);
  const newTab: MenuItem = { kind: 'item', label: 'New tab', icon: <Plus size={12} />, onSelect: () => fs.addTab() };

  if (kind === 'local' || kind === 'connection') {
    // The path of the pane in front of that tab.
    const path = kind === 'connection' && tab.activePane === 'remote' ? tab.remotePath : tab.localPath;
    return [
      newTab,
      { kind: 'item', label: 'Duplicate tab', icon: <Copy size={12} />, onSelect: () => fs.duplicateTab(tab.id) },
      ...(path ? [{ kind: 'item' as const, label: 'Copy path', icon: <ClipboardCopy size={12} />, onSelect: () => copy(path) }] : []),
      ...(kind === 'connection' && tab.connectionId
        ? ([
            { kind: 'separator' },
            ...(profile
              ? [
                  {
                    kind: 'item',
                    label: 'Edit connection…',
                    icon: <Pencil size={12} />,
                    onSelect: () => window.dispatchEvent(new CustomEvent('edit-connection-profile', { detail: profile.id })),
                  },
                ]
              : []),
            {
              kind: 'item',
              label: 'Disconnect',
              icon: <Unplug size={12} />,
              onSelect: () => void useConnectionStore.getState().disconnect(tab.connectionId!),
            },
          ] as MenuItem[])
        : []),
    ];
  }

  if (kind === 'workflow' && tab.workflowId) {
    const id = tab.workflowId;
    const run = (testRun: boolean) => void import('../workflows/WorkflowEditorTabPane').then((m) => m.runByHand(id, testRun));
    return [
      { kind: 'item', label: 'Run', icon: <Play size={12} />, onSelect: () => run(false) },
      { kind: 'item', label: 'Test run', icon: <FlaskConical size={12} />, hint: 'Shows what it would do, changes nothing', onSelect: () => run(true) },
      { kind: 'item', label: 'Show in Workflows', icon: <Workflow size={12} />, onSelect: () => showSection('workflows') },
    ];
  }

  if (kind === 'plugin-page' && tab.pluginId) {
    const pluginId = tab.pluginId;
    const plugin = usePluginStore.getState().plugins.find((p) => p.manifest.id === pluginId);
    return [
      { kind: 'item', label: 'Show in Plugins', icon: <Puzzle size={12} />, onSelect: () => showSection('plugins') },
      ...(plugin?.dev
        ? [{ kind: 'item' as const, label: 'Reload plugin', icon: <RefreshCw size={12} />, onSelect: () => void usePluginStore.getState().initializePlugins() }]
        : plugin
          ? [
              {
                kind: 'item' as const,
                label: plugin.enabled ? 'Turn off' : 'Turn on',
                icon: <Power size={12} />,
                onSelect: () => void usePluginStore.getState().togglePlugin(pluginId, !plugin.enabled),
              },
            ]
          : []),
    ];
  }

  if (kind === 'plugin-panel' && tab.pluginId && tab.pluginPanelId) {
    const { pluginId, pluginPanelId } = tab;
    const name = usePluginStore.getState().plugins.find((p) => p.manifest.id === pluginId)?.manifest.name ?? pluginId;
    return [
      {
        kind: 'item',
        label: 'Show in the side panel',
        icon: <LayoutPanelLeft size={12} />,
        onSelect: () => showSection(`panel:${pluginId}:${pluginPanelId}`),
      },
      { kind: 'item', label: 'Plugin page', icon: <Plug size={12} />, onSelect: () => fs.addPluginDetailsTab(pluginId, name) },
      {
        kind: 'item',
        label: 'Redraw',
        icon: <RefreshCw size={12} />,
        onSelect: () =>
          usePluginStore.setState((s) => {
            const k = `${pluginId}:${pluginPanelId}`;
            return { panelRevisions: { ...s.panelRevisions, [k]: (s.panelRevisions[k] || 0) + 1 } };
          }),
      },
    ];
  }

  // Guides and the old script editors: only moving and closing.
  return [];
}
