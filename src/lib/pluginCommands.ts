/** Running plugin commands from the app's menus, with feedback. */
import { runPluginCommandOutcome, type CommandFile } from './pluginBridge';
import { isRich, showResult, usePluginUi } from './pluginUi';
import { usePluginStore } from '../stores/pluginStore';
import { useToastStore } from '../stores/toastStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';

/** Run a command on files of a pane and say how it went. */
export async function runCommandOnFiles(pluginId: string, commandId: string, title: string, files: CommandFile[], connectionId: string | null) {
  const toast = useToastStore.getState().addToast;
  // "Working…" only for a command that shows nothing itself (no question, no progress card).
  const quiet = setTimeout(() => {
    const ui = usePluginUi.getState();
    if (!ui.ask && !ui.runs.some((r) => r.pluginId === pluginId && (r.total || r.done || r.text))) toast(`${title}…`, 'info', 2000);
  }, 700);
  try {
    const outcome = await runPluginCommandOutcome(pluginId, commandId, files, connectionId);
    if (!outcome) return; // Not run (a question was declined).
    const name = usePluginStore.getState().plugins.find((p) => p.manifest.id === pluginId)?.manifest.name ?? pluginId;
    if (isRich(outcome)) showResult(pluginId, name, title, outcome);
    else toast(outcome.message || `${title}: done`, outcome.status === 'error' ? 'error' : outcome.status === 'warn' ? 'info' : 'success', outcome.status === 'error' ? 9000 : 5000);
    // A command may have saved files next to the ones it was given.
    void useFileSystemStore.getState().refreshPlace(connectionId ?? 'local').catch(() => {});
  } catch (err) {
    toast(`${title}: ${err instanceof Error ? err.message : String(err)}`, 'error', 9000);
  } finally {
    clearTimeout(quiet);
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
