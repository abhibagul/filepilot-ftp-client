/**
 * Doing as superuser what an SSH server refused for lack of permission
 * (Settings → Safety → "Offer to use sudo"): uploads, renames, new folders,
 * deletes, saving an edited file, permissions.
 *
 * Each refusal becomes a request in one dialog ("Become superuser to …?").
 * The work runs on the file browser's own SSH connection (sudo_run); copies
 * (uploads, saves) first go to a fresh private folder in /tmp, then are moved
 * into place keeping the owner and mode of the file they replace. The
 * password is the connection's saved one (or one typed in the dialog) and
 * goes to sudo on the command's input, never in a command line, a log or the page.
 */
import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import * as api from './tauri-api';
import { useConnectionStore } from '../stores/connectionStore';
import { useTransferStore } from '../stores/transferStore';
import { useToastStore } from '../stores/toastStore';
import type { TransferProgress } from '../types/transfer';
import { useSafetyStore } from './safety';

/** Where copies finished with sudo wait (the backend moves nothing else). */
export const SUDO_TEMP_PREFIX = '/tmp/.filepilot-';

export type SudoOp =
  | { op: 'move_into_place'; temp: string; dest: string }
  | { op: 'rename'; from: string; to: string }
  | { op: 'remove'; path: string }
  | { op: 'mkdir'; path: string }
  | { op: 'chmod'; path: string; mode: string }
  | { op: 'chmod_tree'; path: string; dir_mode: string; file_mode: string }
  | { op: 'to_bin'; path: string; bin_dir: string }
  | { op: 'symlink'; target: string; link: string; replace: boolean };

export interface SudoItem {
  connectionId: string;
  localPath: string;
  destPath: string;
  /** Once uploaded to its temporary folder: retrying only moves it. */
  tempPath?: string;
}

/** One thing to do as superuser, as the dialog shows it. */
export interface SudoRequest {
  connectionId: string;
  /** "finish 2 uploads", "rename “a.txt” to “b.txt”". */
  verb: string;
  /** What it is about (shown as a list). */
  paths: string[];
  /** Do it, with a typed password (else the saved one). Throws sudo's refusals. */
  run: (password?: string) => Promise<void>;
  /** Said no: undo any preparation (temporary copies). */
  cleanup?: () => void;
  /** Settled: done (true) or not (false). */
  settle?: (done: boolean) => void;
}

/** Did this fail because the login user may not do it? */
export const isPermissionError = (e: unknown) =>
  /permission denied|access denied|eacces|operation not permitted|not permitted|insufficient permission/i.test(String(e instanceof Error ? e.message : e));

/** Did this transfer fail because the login user may not write there? */
export function isPermissionFailure(t: TransferProgress): boolean {
  return t.status === 'failed' && t.is_upload && isPermissionError(t.error ?? '');
}

/** Can a refusal on this connection be offered as superuser (SSH, and switched on)? */
export const canSudo = (connectionId: string | null | undefined) =>
  !!connectionId && connectionId !== 'local' && useSafetyStore.getState().sudo && !!useConnectionStore.getState().sshCredentials(connectionId);

const quote = (s: string) => `“${s.split('/').filter(Boolean).pop() ?? s}”`;
const baseName = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() ?? 'file';
const parentOf = (p: string) => p.replace(/\/[^/]*$/, '') || '/';

/** The server's name, for the dialog. */
export function serverName(connectionId: string): string {
  const { sessions, profiles } = useConnectionStore.getState();
  const s = sessions[connectionId];
  return (s?.profileId && profiles.find((p) => p.id === s.profileId)?.name) || s?.info.host || 'this server';
}

/** Run one operation as superuser on the connection. */
export async function sudoRun(connectionId: string, op: SudoOp, password?: string): Promise<void> {
  const credentials = useConnectionStore.getState().sshCredentials(connectionId);
  if (!credentials) throw new Error('SUDO_NOT_ALLOWED: sudo works only on SFTP (SSH) connections');
  await invoke('sudo_run', { connectionId, credentials, op, password: password || null });
}

// ── The dialog's state ────────────────────────────────────────────────

export type SudoAsk = 'confirm' | 'password' | 'wrong-password';

interface SudoState {
  /** Waiting for an answer; the first is shown. */
  queue: SudoRequest[];
  ask: SudoAsk;
  busy: boolean;
  error: string | null;
  /** Servers the user said to do as superuser without asking (until FilePilot closes). */
  always: Set<string>;
  request: (req: SudoRequest) => void;
  dismiss: () => void;
  run: (opts: { password?: string; always?: boolean }) => Promise<void>;
  /** Uploads refused for permission (one request per server). */
  offer: (items: SudoItem[]) => void;
}

/** What the dialog asks next after sudo (or the work) said no. */
function refusal(e: unknown): { ask?: SudoAsk; error: string | null } {
  const msg = String(e instanceof Error ? e.message : e);
  if (msg.startsWith('SUDO_PASSWORD_NEEDED')) return { ask: 'password', error: null };
  if (msg.startsWith('SUDO_WRONG_PASSWORD')) return { ask: 'wrong-password', error: null };
  return { error: msg.replace(/^SUDO_NOT_ALLOWED:\s*/, '') };
}

export const useSudoStore = create<SudoState>((set, get) => ({
  queue: [],
  ask: 'confirm',
  busy: false,
  error: null,
  always: new Set(),

  request: (req) => {
    // Settings → Safety → Offer to use sudo.
    if (!useSafetyStore.getState().sudo) {
      req.cleanup?.();
      req.settle?.(false);
      return;
    }
    // Said "don't ask" for this server: go ahead; if sudo says no, ask after all.
    if (get().always.has(req.connectionId)) {
      void req
        .run()
        .then(() => req.settle?.(true))
        .catch((e) => set((s) => ({ queue: [...s.queue, req], ...(s.queue.length ? {} : { ask: 'confirm' as const }), ...refusal(e) })));
      return;
    }
    set((s) => ({ queue: [...s.queue, req], ...(s.queue.length ? {} : { ask: 'confirm' as const, error: null }) }));
  },

  dismiss: () => {
    const [current, ...rest] = get().queue;
    current?.cleanup?.();
    current?.settle?.(false);
    set({ queue: rest, ask: 'confirm', busy: false, error: null });
  },

  run: async ({ password, always }) => {
    const current = get().queue[0];
    if (!current) return;
    if (always) set((s) => ({ always: new Set([...s.always, current.connectionId]) }));
    set({ busy: true, error: null });
    try {
      await current.run(password);
      set((s) => ({ queue: s.queue.slice(1), ask: 'confirm', busy: false }));
      current.settle?.(true);
    } catch (e) {
      set({ busy: false, ...refusal(e) });
    }
  },

  offer: (items) => {
    for (const connectionId of [...new Set(items.map((i) => i.connectionId))]) {
      get().request(uploadRequest(connectionId, items.filter((i) => i.connectionId === connectionId)));
    }
  },
}));

/** Ask to do `ops` as superuser; resolves true once done, false if not. */
export function askSudo(connectionId: string, verb: string, paths: string[], ops: SudoOp[] | ((password?: string) => Promise<void>)): Promise<boolean> {
  return new Promise((resolve) => {
    useSudoStore.getState().request({
      connectionId,
      verb,
      paths,
      run:
        typeof ops === 'function'
          ? ops
          : async (password) => {
              for (const op of ops) await sudoRun(connectionId, op, password);
            },
      settle: resolve,
    });
  });
}

export const sudoRename = (connectionId: string, pairs: { from: string; to: string }[]) =>
  askSudo(
    connectionId,
    pairs.length === 1 ? `rename ${quote(pairs[0].from)} to ${quote(pairs[0].to)}` : `rename ${pairs.length} items`,
    pairs.map((p) => p.from),
    pairs.map((p) => ({ op: 'rename' as const, from: p.from, to: p.to })),
  );

export const sudoMkdir = (connectionId: string, path: string) => askSudo(connectionId, `make the folder ${quote(path)}`, [path], [{ op: 'mkdir', path }]);

export const sudoChmod = (connectionId: string, paths: string[], mode: string) =>
  askSudo(connectionId, `set permissions ${mode} on ${paths.length === 1 ? quote(paths[0]) : `${paths.length} items`}`, paths, paths.map((path) => ({ op: 'chmod' as const, path, mode })));

export const sudoChmodTree = (connectionId: string, path: string, dirMode: string, fileMode: string) =>
  askSudo(connectionId, `set folders to ${dirMode} and files to ${fileMode} in ${quote(path)}`, [path], [{ op: 'chmod_tree', path, dir_mode: dirMode, file_mode: fileMode }]);

export const sudoRemove = (connectionId: string, paths: string[]) =>
  askSudo(connectionId, `delete ${paths.length === 1 ? quote(paths[0]) : `${paths.length} items`} permanently`, paths, paths.map((path) => ({ op: 'remove' as const, path })));

/** Save `content` to `dest` as superuser: a private copy, moved into place keeping owner and mode. */
export const sudoSave = (connectionId: string, dest: string, content: string) =>
  askSudo(connectionId, `save ${quote(dest)}`, [dest], async (password) => {
    const dir = await invoke<string>('sudo_temp_dir', { connectionId });
    const temp = `${dir}/${baseName(dest)}`;
    await api.writeFileContent(connectionId, temp, content);
    await sudoRun(connectionId, { op: 'move_into_place', temp, dest }, password);
  });

// ── Uploads ───────────────────────────────────────────────────────────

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

/** Uploads refused on one server: upload each to its private folder (once), then move it into place. */
function uploadRequest(connectionId: string, items: SudoItem[]): SudoRequest {
  const n = items.length;
  return {
    connectionId,
    verb: n === 1 ? 'finish this upload' : `finish these ${n} uploads`,
    paths: items.map((i) => i.destPath),
    run: async (password) => {
      for (const item of items) {
        if (!item.tempPath) {
          const dir = await invoke<string>('sudo_temp_dir', { connectionId });
          const tempPath = `${dir}/${baseName(item.destPath)}`;
          await waitForTransfer(await api.uploadFile(connectionId, item.localPath, tempPath));
          item.tempPath = tempPath;
        }
        await sudoRun(connectionId, { op: 'move_into_place', temp: item.tempPath, dest: item.destPath }, password);
      }
      void import('./undo').then((m) => m.refreshConnection(connectionId));
      useToastStore.getState().addToast(`${n === 1 ? baseName(items[0].destPath) : `${n} files`} uploaded as superuser`, 'success', 3000);
    },
    // Uploaded copies not moved: remove them (and their folders).
    cleanup: () => {
      for (const i of items) {
        if (i.tempPath) void api.deleteEntry(connectionId, parentOf(i.tempPath), true).catch(() => {});
      }
    },
  };
}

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
      if (!canSudo(t.connection_id)) continue;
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
