/** Running plugin commands from the app's menus, with feedback. */
import { runPluginCommandOutcome, type CommandFile, type OtherPane } from './pluginBridge';
import { isRich, showResult, usePluginUi } from './pluginUi';
import { usePluginStore } from '../stores/pluginStore';
import { useToastStore } from '../stores/toastStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';

/** Where a pane is, as commands' "on" names it: "local", or the connection's type ("sftp", "ftp"…). */
export function placeOf(connectionId: string | null | undefined): string {
  if (!connectionId || connectionId === 'local') return 'local';
  return useConnectionStore.getState().sessions[connectionId]?.info.protocol.toLowerCase() ?? 'remote';
}

export type PaneSide = 'local' | 'remote';

/** The pane's connection (null: this computer) and the folder open in it. */
export function paneState(pane: PaneSide): { connectionId: string | null; path: string } {
  const fs = useFileSystemStore.getState();
  if (pane === 'local') return { connectionId: fs.leftConnectionId ?? null, path: fs.localPath };
  return { connectionId: useConnectionStore.getState().activeConnection?.connection_id ?? null, path: fs.remotePath };
}

/** The pane beside `pane` (null when the server pane shows no connection). */
export function otherPaneOf(pane: PaneSide | undefined): OtherPane | null {
  if (!pane) return null;
  const other = paneState(pane === 'local' ? 'remote' : 'local');
  if (pane === 'local' && !other.connectionId) return null;
  return other.path ? other : null;
}

/** The folder open in a pane, as a command's file ("here" commands). */
export function hereFolder(pane: PaneSide): CommandFile {
  const { path } = paneState(pane);
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
  return { name, path, isDir: true, size: 0 };
}

/** Run a command on files of a pane and say how it went. */
export async function runCommandOnFiles(pluginId: string, commandId: string, title: string, files: CommandFile[], connectionId: string | null, pane?: PaneSide) {
  const toast = useToastStore.getState().addToast;
  // "Working…" only for a command that shows nothing itself (no question, no progress card).
  const quiet = setTimeout(() => {
    const ui = usePluginUi.getState();
    // Nor while FilePilot asks something first (production server, a program to allow).
    if (useModalStore.getState().confirmConfig) return;
    if (!ui.ask && !ui.runs.some((r) => r.pluginId === pluginId && (r.total || r.done || r.text))) toast(`${title}…`, 'info', 2000);
  }, 700);
  try {
    const outcome = await runPluginCommandOutcome(pluginId, commandId, files, connectionId, otherPaneOf(pane));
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
export function activeSelection(): { files: CommandFile[]; connectionId: string | null; pane: PaneSide } {
  const fs = useFileSystemStore.getState();
  const local = fs.activePane === 'local';
  const selected = local ? fs.selectedLocalPaths : fs.selectedRemotePaths;
  const entries = local ? fs.localEntries : fs.remoteEntries;
  const files = entries
    .filter((e) => selected.has(e.path))
    .map((e) => ({ name: e.name, path: e.path, isDir: e.entry_type === 'directory', size: e.size ?? 0 }));
  const connectionId = local ? fs.leftConnectionId : (useConnectionStore.getState().activeConnection?.connection_id ?? null);
  return { files, connectionId, pane: fs.activePane };
}
