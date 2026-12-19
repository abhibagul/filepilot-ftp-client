/**
 * Uploads refused for lack of permission, finished with sudo.
 *
 * When an upload to an SSH server fails because the login user may not write
 * there, FilePilot offers to finish it as root: the file goes to a fresh
 * private folder in /tmp (which the user can write), then is moved into place
 * with sudo, keeping the owner and mode of the file it replaces. The password
 * is the connection's saved one (or one typed in the dialog) and goes to sudo
 * on the SSH channel's input, never in a command line, a log or the page.
 */
import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import * as api from './tauri-api';
import { useConnectionStore } from '../stores/connectionStore';
import { useTransferStore } from '../stores/transferStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useToastStore } from '../stores/toastStore';
import type { TransferProgress } from '../types/transfer';
import { useSafetyStore } from './safety';

/** Where uploads finished with sudo wait (the backend moves nothing else). */
export const SUDO_TEMP_PREFIX = '/tmp/.filepilot-';

export interface SudoItem {
  connectionId: string;
  localPath: string;
  destPath: string;
  /** Once uploaded to its temporary folder: retrying only moves it. */
  tempPath?: string;
}

/** Did this transfer fail because the login user may not write there? */
export function isPermissionFailure(t: TransferProgress): boolean {
  return t.status === 'failed' && t.is_upload && /permission denied|access denied|eacces|operation not permitted|not permitted|insufficient permission/i.test(t.error ?? '');
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const baseName = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() ?? 'file';
const parentOf = (p: string) => p.replace(/\/[^/]*$/, '') || '/';

/** The server's name, for the dialog. */
export function serverName(connectionId: string): string {
  const { sessions, profiles } = useConnectionStore.getState();
  const s = sessions[connectionId];
  return (s?.profileId && profiles.find((p) => p.id === s.profileId)?.name) || s?.info.host || 'this server';
}

// ── The dialog's state ────────────────────────────────────────────────

export type SudoAsk = 'confirm' | 'password' | 'wrong-password';

interface SudoState {
  /** Uploads waiting for an answer, by server. */
  pending: SudoItem[];
  ask: SudoAsk;
  busy: boolean;
  error: string | null;
  /** Servers the user said to finish with sudo without asking (until FilePilot closes). */
  always: Set<string>;
  offer: (items: SudoItem[]) => void;
  dismiss: () => void;
  run: (opts: { password?: string; always?: boolean }) => Promise<void>;
}

export const useSudoStore = create<SudoState>((set, get) => ({
  pending: [],
  ask: 'confirm',
  busy: false,
  error: null,
  always: new Set(),

  offer: (items) => {
    // Settings → Safety → Offer to use sudo.
    if (!useSafetyStore.getState().sudo) return;
    const auto = items.filter((i) => get().always.has(i.connectionId));
    const askFor = items.filter((i) => !get().always.has(i.connectionId));
    // Said "don't ask" for this server: go ahead; if sudo says no, ask after all.
    if (auto.length) void finish(auto).catch((e) => set((s) => ({ pending: [...s.pending, ...auto], ...refusal(e) })));
    if (!askFor.length) return;
    set((s) => ({ pending: [...s.pending, ...askFor], ...(s.pending.length ? {} : { ask: 'confirm' as const, error: null }) }));
  },

  dismiss: () => {
    // Uploaded copies not moved: remove them (and their folders).
    for (const i of get().pending) {
      const credentials = i.tempPath ? useConnectionStore.getState().sshCredentials(i.connectionId) : null;
      if (credentials && i.tempPath) void api.executeSshCommand(credentials, `rm -rf -- ${quote(parentOf(i.tempPath))}`).catch(() => {});
    }
    set({ pending: [], ask: 'confirm', busy: false, error: null });
  },

  run: async ({ password, always }) => {
    // One server at a time (one password).
    const server = get().pending[0]?.connectionId;
    const items = get().pending.filter((i) => i.connectionId === server);
    if (!items.length) return;
    if (always) set((s) => ({ always: new Set([...s.always, server!]) }));
    set({ busy: true, error: null });
    try {
      await finish(items, password);
      set({ ask: 'confirm', busy: false });
    } catch (e) {
      set({ busy: false, ...refusal(e) });
    }
  },
}));

/** What the dialog asks next after sudo (or the upload) said no. */
function refusal(e: unknown): { ask?: SudoAsk; error: string | null } {
  const msg = String(e instanceof Error ? e.message : e);
  if (msg.startsWith('SUDO_PASSWORD_NEEDED')) return { ask: 'password', error: null };
  if (msg.startsWith('SUDO_WRONG_PASSWORD')) return { ask: 'wrong-password', error: null };
  return { error: msg.replace(/^SUDO_NOT_ALLOWED:\s*/, '') };
}

// ── Doing it ──────────────────────────────────────────────────────────

/** Resolve when transfer `id` finishes; reject if it fails or is cancelled. */
export function waitForTransfer(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = (): boolean => {
      const done = useTransferStore.getState().history.find((h) => h.id === id);
      if (!done) return false;
      if (done.status === 'completed') resolve();
      else reject(new Error(done.error || `The upload ${done.status}`));
      return true;
    };
    if (check()) return;
    const stop = useTransferStore.subscribe(() => {
      if (check()) stop();
    });
  });
}

/**
 * Upload each file to its own private temporary folder (once), then move it
 * into place with sudo. Throws on the first refusal, keeping what is done:
 * items already in place are dropped from the dialog, uploaded ones keep their
 * temporary path so a retry only moves them.
 */
async function finish(items: SudoItem[], password?: string): Promise<void> {
  const conn = useConnectionStore.getState();
  const refreshed = new Set<string>();
  for (const item of [...items]) {
    const credentials = conn.sshCredentials(item.connectionId);
    if (!credentials) throw new Error('SUDO_NOT_ALLOWED: sudo works only on SFTP (SSH) connections');
    if (!item.tempPath) {
      const dir = `${SUDO_TEMP_PREFIX}${crypto.randomUUID()}`;
      // Private to the user until it is moved.
      await api.executeSshCommand(credentials, `mkdir -m 700 -- ${quote(dir)}`);
      const tempPath = `${dir}/${baseName(item.destPath)}`;
      await waitForTransfer(await api.uploadFile(item.connectionId, item.localPath, tempPath));
      item.tempPath = tempPath;
    }
    await invoke('sudo_move_into_place', { credentials, tempPath: item.tempPath, destPath: item.destPath, password: password || null });
    // Done: out of the dialog.
    useSudoStore.setState((s) => ({ pending: s.pending.filter((p) => p !== item) }));
    refreshed.add(`${item.connectionId}\n${parentOf(item.destPath)}`);
  }
  // Show the new files where they landed.
  const fs = useFileSystemStore.getState();
  const front = fs.tabs.find((t) => t.id === fs.activeTabId);
  for (const key of refreshed) {
    const [connId, folder] = key.split('\n');
    if (front?.connectionId === connId && fs.remotePath === folder) void fs.refreshRemote(connId);
  }
  const n = items.length;
  useToastStore.getState().addToast(`${n === 1 ? baseName(items[0].destPath) : `${n} files`} uploaded with sudo`, 'success', 3000);
}

// ── Watching uploads ──────────────────────────────────────────────────

/** Offer sudo for uploads refused for permission (several at once: one question). */
export function watchRefusedUploads(): () => void {
  const seen = new Set(useTransferStore.getState().history.map((h) => h.id));
  let batch: SudoItem[] = [];
  let timer: number | undefined;
  return useTransferStore.subscribe((state) => {
    for (const t of state.history) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      if (!isPermissionFailure(t) || !t.connection_id || t.dest_path.startsWith(SUDO_TEMP_PREFIX)) continue;
      // SSH servers only: sudo needs a shell.
      if (!useConnectionStore.getState().sshCredentials(t.connection_id)) continue;
      batch.push({ connectionId: t.connection_id, localPath: t.source_path, destPath: t.dest_path });
    }
    if (batch.length) {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const items = batch;
        batch = [];
        useSudoStore.getState().offer(items);
      }, 400);
    }
  });
}
