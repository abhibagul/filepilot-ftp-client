/**
 * Plugins with the "uploads" permission hear about files after they are
 * uploaded (FilePilotAPI.onUpload), a few seconds after uploads stop, in one
 * batch: each file's path, whether it is a folder (a folder upload is one
 * transfer), its connection and its web address from the connection's website.
 */
import { usePluginStore, sendUploads } from '../stores/pluginStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useTransferStore } from '../stores/transferStore';
import { useToastStore } from '../stores/toastStore';
import { webUrlFor } from './connectionMeta';
import { cleanOutcome } from './pluginUi';

/** Wait this long after the last upload before telling plugins. */
const QUIET_MS = 3000;
/** But never longer than this while uploads keep finishing. */
const MOST_MS = 20000;

export interface UploadedFile {
  name: string;
  path: string;
  isDir: boolean;
  url: string | null;
  connection: { id: string | null; name: string; website: { url: string; root: string } | null };
}

interface Pending {
  transferId: string;
  connectionId: string;
  path: string;
}

/** Turn the uploads into what plugins get (the connection's website and the file's address). */
export function describeUploads(items: Pending[]): UploadedFile[] {
  const cs = useConnectionStore.getState();
  const reports = useTransferStore.getState().reports;
  const seen = new Set<string>();
  const out: UploadedFile[] = [];
  for (const it of items) {
    const key = `${it.connectionId}\n${it.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const session = cs.sessions[it.connectionId];
    const profile = cs.profiles.find((p) => p.id === session?.profileId);
    const url = profile?.options?.ui_web_url?.trim();
    const website = url && /^https?:\/\//i.test(url) ? { url, root: profile?.options?.ui_web_root?.trim() || '/' } : null;
    out.push({
      name: it.path.split('/').filter(Boolean).pop() ?? it.path,
      path: it.path,
      isDir: !!reports[it.transferId],
      url: profile ? webUrlFor(profile, it.path) : null,
      connection: { id: profile?.id ?? null, name: profile?.name ?? session?.info.host ?? it.connectionId, website },
    });
  }
  return out;
}

async function tell(files: UploadedFile[]) {
  const store = usePluginStore.getState();
  for (const pluginId of store.uploadListeners) {
    const name = store.plugins.find((p) => p.manifest.id === pluginId)?.manifest.name ?? pluginId;
    try {
      const outcome = cleanOutcome(await sendUploads(pluginId, files));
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
  const flush = () => {
    quiet = null;
    const items = pending;
    pending = [];
    if (items.length && usePluginStore.getState().uploadListeners.length) void tell(describeUploads(items));
  };
  const onEvent = (e: Event) => {
    const ev = (e as CustomEvent).detail as { type?: string; transferId?: string; connectionId?: string | null; remotePath?: string } | undefined;
    if (ev?.type !== 'upload_completed' || !ev.connectionId || ev.connectionId === 'local' || !ev.remotePath) return;
    if (!usePluginStore.getState().uploadListeners.length) return;
    if (!pending.length) first = Date.now();
    pending.push({ transferId: String(ev.transferId ?? ''), connectionId: ev.connectionId, path: ev.remotePath });
    if (quiet) clearTimeout(quiet);
    quiet = setTimeout(flush, Date.now() - first > MOST_MS ? 0 : QUIET_MS);
  };
  window.addEventListener('filepilot:automation', onEvent);
  return () => {
    window.removeEventListener('filepilot:automation', onEvent);
    if (quiet) clearTimeout(quiet);
  };
}
