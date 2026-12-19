/** "Create link": a symbolic link to a file or folder, on a server or this computer. */
import { invoke } from '@tauri-apps/api/core';
import { useModalStore } from '../stores/modalStore';
import { useToastStore } from '../stores/toastStore';
import { useFileSystemStore, joinPath } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';
import { askSudo, canSudo, isPermissionError } from './sudoUpload';
import type { RemoteEntry } from '../types/file';

const parent = (p: string) => p.replace(/\/[^/]*\/?$/, '') || '/';

/**
 * `target` as seen from the folder holding `link` (both full Unix paths), so
 * the link keeps working when the whole tree moves: /var/www/current →
 * /var/www/releases/42 gives "releases/42".
 */
export function relativeTarget(link: string, target: string): string {
  const from = parent(link).split('/').filter(Boolean);
  const to = target.split('/').filter(Boolean);
  let same = 0;
  while (same < from.length && same < to.length && from[same] === to[same]) same++;
  const up = from.slice(same).map(() => '..');
  return [...up, ...to.slice(same)].join('/') || '.';
}

/** Where the link goes: a bare name lands in `dir`, a full path stays as typed. */
export function linkPath(input: string, dir: string, isLocal: boolean): string {
  const s = input.trim();
  if (isLocal ? /^([a-zA-Z]:[\\/]|\/)/.test(s) : s.startsWith('/')) return s;
  return joinPath(dir, s, isLocal);
}

/** Ask where, then make the link (with sudo if the server refuses and that is on). */
export async function createLink(pane: 'local' | 'remote', entry: RemoteEntry): Promise<void> {
  const fs = useFileSystemStore.getState();
  const { prompt, confirm } = useModalStore.getState();
  const toast = useToastStore.getState();
  const connId = pane === 'local' ? fs.leftConnectionId || 'local' : useConnectionStore.getState().activeConnection?.connection_id;
  if (!connId) return;
  const isLocal = connId === 'local';
  const dir = pane === 'local' ? fs.localPath : fs.remotePath;
  const entries = pane === 'local' ? fs.localEntries : fs.remoteEntries;

  const input = await prompt(
    'Create link',
    `A link that opens “${entry.name}”. Name it (it goes in this folder) or give a full path:`,
    `${entry.name}-link`
  );
  if (!input?.trim()) return;
  const link = linkPath(input, dir, isLocal);
  const name = link.split(/[/\\]/).filter(Boolean).pop() ?? link;

  let replace = false;
  const existing = entries.find((e) => e.path === link);
  if (existing) {
    if (existing.entry_type !== 'symlink') {
      toast.addToast(`“${name}” already exists and is not a link: pick another name.`, 'warning', 6000);
      return;
    }
    replace = await confirm('Replace the link?', `“${name}” is already a link. Point it at “${entry.name}” instead?`, { confirmLabel: 'Replace link' });
    if (!replace) return;
  }

  const target = isLocal ? entry.path : relativeTarget(link, entry.path);
  const refresh = () => (pane === 'local' ? fs.refreshLocal() : fs.refreshRemote(connId));
  try {
    await invoke('create_symlink', { connectionId: connId, target, link, replace });
    toast.addToast(`Made the link “${name}” → ${target}`, 'success', 4000);
    await refresh();
  } catch (err) {
    if (isPermissionError(err) && canSudo(connId)) {
      const done = await askSudo(connId, `make the link “${name}”`, [link], [{ op: 'symlink', target, link, replace }]);
      if (done) await refresh();
      return;
    }
    toast.addToast(`Could not make the link: ${err}`, 'error', 8000);
  }
}
