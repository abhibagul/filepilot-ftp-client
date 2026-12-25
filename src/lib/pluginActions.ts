/**
 * What the Plugins view, the plugin details tab and the command palette do
 * with plugins: install from a folder (after a review), make a new one, work
 * on one from its folder, turn off and remove.
 */
import { invoke } from '@tauri-apps/api/core';
import { usePluginStore, type PluginManifest } from '../stores/pluginStore';
import { useModalStore } from '../stores/modalStore';
import { useToastStore } from '../stores/toastStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { usePluginInstallStore } from '../stores/pluginInstallStore';

const toast = (m: string, kind: 'success' | 'error' | 'info' = 'info', ms?: number) => useToastStore.getState().addToast(m, kind, ms);
const failed = (err: unknown) => toast(err instanceof Error ? err.message : String(err), 'error', 8000);

/** Choose a plugin folder, then show what it adds and may do before installing. */
export async function installFromFolder() {
  try {
    const path = await invoke<string | null>('pick_plugin_folder');
    if (!path) return;
    const manifest = await invoke<PluginManifest>('inspect_plugin_folder', { path });
    usePluginInstallStore.getState().openFolder(manifest, path);
  } catch (err) {
    failed(err);
  }
}

/** Run a plugin straight from a folder, reloading it when its files change. */
export async function loadDevFolder() {
  try {
    const path = await invoke<string | null>('pick_plugin_folder');
    if (!path) return;
    await usePluginStore.getState().addDevPlugin(path);
    toast('Loaded. FilePilot reloads the plugin whenever you save its files.', 'success');
  } catch (err) {
    failed(err);
  }
}

/** Make a working plugin of a kind chosen, in a folder the user chooses, and load it (the New plugin dialog). */
export function newPlugin() {
  void import('../components/plugins/NewPluginDialog').then((m) => m.openNewPlugin());
}

/** Remove an installed plugin (asks first), or stop loading a folder being developed. */
export async function removePlugin(manifest: PluginManifest, devPath?: string) {
  try {
    if (devPath) {
      await usePluginStore.getState().removeDevPlugin(devPath);
      toast(`Stopped loading ${manifest.name} (its folder is kept).`, 'success');
    } else {
      const ok = await useModalStore
        .getState()
        .confirm('Remove plugin', `Remove ${manifest.name}? Its files are deleted; its settings stay.`, { danger: true, confirmLabel: 'Remove' });
      if (!ok) return;
      await usePluginStore.getState().deletePlugin(manifest.id);
      toast(`Removed ${manifest.name}.`, 'success');
    }
    // Its details tab has nothing left to show.
    const fs = useFileSystemStore.getState();
    const tab = fs.tabs.find((t) => t.type === 'plugin-details' && t.pluginId === manifest.id);
    if (tab && !usePluginStore.getState().plugins.some((p) => p.manifest.id === manifest.id)) fs.closeTab(tab.id);
  } catch (err) {
    failed(err);
  }
}

/** Show the Plugins view in the sidebar. */
export function showPluginsView() {
  window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: 'plugins' }));
}
