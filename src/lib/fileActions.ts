/**
 * Actions on the selection of a file pane, shared by the toolbar and the
 * keyboard (FileList).
 */
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { useToastStore } from '../stores/toastStore';
import { productionWarning } from './productionGuard';
import { deleteQuestion, scopeLine } from './safeDelete';

export type Pane = 'local' | 'remote';

/** Connection behind a pane: the left pane may be this computer or a server. */
export function paneConnectionId(pane: Pane): string {
  const fs = useFileSystemStore.getState();
  return pane === 'local'
    ? fs.leftConnectionId || 'local'
    : useConnectionStore.getState().activeConnection?.connection_id || '';
}

const basename = (path: string) => path.split(/[/\\]/).pop() || path;

/** Delete the selected items of a pane, after asking. */
/** A delete is being asked about or done: the Delete key held down waits for it. */
let deleting = false;

export async function deleteSelection(pane: Pane): Promise<void> {
  if (deleting) return;
  deleting = true;
  try {
    await askAndDelete(pane);
  } finally {
    deleting = false;
  }
}

async function askAndDelete(pane: Pane): Promise<void> {
  const fs = useFileSystemStore.getState();
  const paths = pane === 'local' ? fs.selectedLocalPaths : fs.selectedRemotePaths;
  const connId = paneConnectionId(pane);
  if (paths.size === 0 || !connId) return;

  const warning = productionWarning(connId);
  const entries = pane === 'local' ? fs.localEntries : fs.remoteEntries;
  const targets = Array.from(paths)
    .filter((p) => p !== 'PARENT_DIR')
    .map((p) => ({ path: p, isDir: entries.find((e) => e.path === p)?.entry_type === 'directory' }));
  if (targets.length === 0) return;
  // What will happen: to the bin, to the Recycle Bin, or erased (Settings → Safety).
  const q = deleteQuestion(connId, targets, !!warning);
  // Folders or many items: say how much that is (counted on the server).
  const scope = await scopeLine(connId, targets);
  // With the bin on, a box to skip it ("Delete permanently").
  const { ok, checked } = await useModalStore
    .getState()
    .confirmWithCheckbox(q.title, `${q.message}${scope ? `\n\n${scope}` : ''}${warning}`, { danger: q.danger, confirmLabel: q.confirmLabel, checkbox: q.permanent });
  if (!ok) return;
  try {
    // Exactly what the question named, whatever is selected by now.
    await fs.deleteSelected(connId, checked, targets);
  } catch (err) {
    useToastStore.getState().addToast(err instanceof Error ? err.message : 'Delete failed: ' + err, 'error', 10000);
  }
}

/** Copy the selected items of a pane to the other pane (upload or download). */
export function transferSelection(pane: Pane): boolean {
  const fs = useFileSystemStore.getState();
  if (!useConnectionStore.getState().activeConnection) {
    useToastStore.getState().addToast('Connect to a server first.', 'warning');
    return false;
  }
  const isUpload = pane === 'local';
  const paths = isUpload ? fs.selectedLocalPaths : fs.selectedRemotePaths;
  const entries = isUpload ? fs.localEntries : fs.remoteEntries;
  const files = Array.from(paths).map((p) => ({
    name: basename(p),
    path: p,
    size: entries.find((e) => e.path === p)?.size || 0,
  }));
  if (files.length === 0) return false;
  // DualPaneView owns transfers: name conflicts, offline queue, the panel.
  window.dispatchEvent(new CustomEvent('trigger-transfer-queue', { detail: { isUpload, files } }));
  return true;
}

/** Commands for a file list from elsewhere (global shortcuts, the palette). */
export type FileListCommand =
  | 'focus'
  | 'new-folder'
  | 'select-pattern'
  | 'deselect-pattern'
  | 'invert-selection'
  | 'toggle-hidden';

export function fileListCommand(pane: Pane, command: FileListCommand) {
  window.dispatchEvent(new CustomEvent('file-list-command', { detail: { pane, command } }));
}

/** Actions for one row, sent by the list to the row that owns its dialogs. */
export type RowAction = 'open' | 'rename' | 'menu';

export function rowAction(pane: Pane, path: string, action: RowAction) {
  window.dispatchEvent(new CustomEvent('file-row-action', { detail: { pane, path, action } }));
}

/** Focus a pane's file list (false: there is none, e.g. not connected). */
export function focusFileList(pane: Pane): boolean {
  const list = document.querySelector<HTMLElement>(`[data-file-list="${pane}"]`);
  if (!list) return false;
  list.focus();
  return true;
}
