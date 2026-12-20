/**
 * Plugins with the "uploads" permission hear about changes on servers, a few
 * seconds after they stop, in one batch: onUpload gets uploads; onChange gets
 * uploads, deletes, renames and files back from the bin. Each item has its
 * path, whether it is a folder (a folder upload is one transfer), its
 * connection and its web address from the connection's website.
 */
import { usePluginStore, sendUploads } from '../stores/pluginStore';
import { useToastStore } from '../stores/toastStore';
import { cleanOutcome } from './pluginUi';
import type { FileChange } from './tauri-api';
import { describeChanges, describeUploads, type Pending } from './changedFiles';

export { describeChanges, describeUploads } from './changedFiles';
export type { ChangedFile, UploadedFile, ChangeKind } from './changedFiles';

/** Wait this long after the last change before telling plugins. */
const QUIET_MS = 3000;
/** But never longer than this while changes keep coming. */
const MOST_MS = 20000;

async function tell(items: Pending[]) {
  const store = usePluginStore.getState();
  const jobs: [string, unknown[], 'uploads' | 'changes'][] = [];
  const uploads = describeUploads(items);
  const changes = describeChanges(items);
  for (const id of store.changeListeners) if (changes.length) jobs.push([id, changes, 'changes']);
  for (const id of store.uploadListeners) if (uploads.length && !store.changeListeners.includes(id)) jobs.push([id, uploads, 'uploads']);
  for (const [pluginId, files, kind] of jobs) {
    const name = store.plugins.find((p) => p.manifest.id === pluginId)?.manifest.name ?? pluginId;
    try {
      const outcome = cleanOutcome(await sendUploads(pluginId, files, kind));
      const message = outcome.message ?? outcome.title;
      if (message) useToastStore.getState().addToast(`${name}: ${message}`, outcome.status === 'error' ? 'error' : 'success', outcome.status === 'error' ? 9000 : 5000);
    } catch (err) {
      useToastStore.getState().addToast(`${name}: ${err instanceof Error ? err.message : String(err)}`, 'error', 9000);
    }
  }
}

/** Start listening; returns the stop. */
export function installPluginUploads(): () => void {
  let pending: Pending[] = [];
  let quiet: ReturnType<typeof setTimeout> | null = null;
  let first = 0;
  const listening = () => {
    const s = usePluginStore.getState();
    return s.uploadListeners.length + s.changeListeners.length > 0;
  };
  const flush = () => {
    quiet = null;
    const items = pending;
    pending = [];
    if (items.length && listening()) void tell(items);
  };
  const add = (p: Pending) => {
    if (!listening()) return;
    if (!pending.length) first = Date.now();
    pending.push(p);
    if (quiet) clearTimeout(quiet);
    quiet = setTimeout(flush, Date.now() - first > MOST_MS ? 0 : QUIET_MS);
  };
  const onUpload = (e: Event) => {
    const ev = (e as CustomEvent).detail as { type?: string; transferId?: string; connectionId?: string | null; remotePath?: string } | undefined;
    if (ev?.type !== 'upload_completed' || !ev.connectionId || ev.connectionId === 'local' || !ev.remotePath) return;
    add({ change: 'upload', transferId: String(ev.transferId ?? ''), connectionId: ev.connectionId, path: ev.remotePath });
  };
  const onChange = (e: Event) => {
    const c = (e as CustomEvent).detail as FileChange | undefined;
    if (!c || c.connectionId === 'local') return;
    add({ change: c.change, connectionId: c.connectionId, path: c.path, isDir: c.isDir, from: c.from });
  };
  window.addEventListener('filepilot:automation', onUpload);
  window.addEventListener('filepilot:file-changed', onChange);
  return () => {
    window.removeEventListener('filepilot:automation', onUpload);
    window.removeEventListener('filepilot:file-changed', onChange);
    if (quiet) clearTimeout(quiet);
  };
}
