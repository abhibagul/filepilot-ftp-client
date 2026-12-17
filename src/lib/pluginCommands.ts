/** Running plugin commands from the app's menus, with feedback. */
import { runPluginCommand, type CommandFile } from './pluginBridge';
import { useToastStore } from '../stores/toastStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';

/** Run a command on files of a pane and say how it went. */
export async function runCommandOnFiles(pluginId: string, commandId: string, title: string, files: CommandFile[], connectionId: string | null) {
  const toast = useToastStore.getState().addToast;
  toast(`${title}…`, 'info', 2000);
  try {
    const message = await runPluginCommand(pluginId, commandId, files, connectionId);
    toast(message || `${title}: done`, 'success', 5000);
    // A command may have saved files next to the ones it was given.
    const fs = useFileSystemStore.getState();
    if (connectionId === null || connectionId === fs.leftConnectionId) void fs.refreshLocal();
    else void fs.refreshRemote(connectionId);
  } catch (err) {
    toast(`${title}: ${err instanceof Error ? err.message : String(err)}`, 'error', 9000);
  }
}

/** The selected files of the pane in front, for commands run from the palette. */
export function activeSelection(): { files: CommandFile[]; connectionId: string | null } {
  const fs = useFileSystemStore.getState();
  const local = fs.activePane === 'local';
  const selected = local ? fs.selectedLocalPaths : fs.selectedRemotePaths;
  const entries = local ? fs.localEntries : fs.remoteEntries;
  const files = entries
    .filter((e) => selected.has(e.path))
    .map((e) => ({ name: e.name, path: e.path, isDir: e.entry_type === 'directory', size: e.size ?? 0 }));
  const connectionId = local ? fs.leftConnectionId : (useConnectionStore.getState().activeConnection?.connection_id ?? null);
  return { files, connectionId };
}
