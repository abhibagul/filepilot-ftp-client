/**
 * Deleting, safely (Settings → Safety → "Deleting moves to a bin"):
 * - on a server, to its FilePilot bin (restorable from the Bin window);
 * - on this computer, to the system Recycle Bin.
 * What cannot be moved there (the server refuses, or it is already in the
 * bin) is erased only after asking. With the switch off, deleting erases.
 */
import * as api from './tauri-api';
import type { BinItem } from './tauri-api';
import { useSafetyStore } from './safety';
import { useModalStore } from '../stores/modalStore';
import { useToastStore } from '../stores/toastStore';
import { formatBytes } from './formatters';
import { askSudo, canSudo, isPermissionError, sudoRemove, sudoRun } from './sudoUpload';

export interface DeleteTarget {
  path: string;
  isDir: boolean;
}

export interface DeleteResult {
  /** Moved to the server's bin. */
  binned: BinItem[];
  /** Moved to the Recycle Bin. */
  recycled: number;
  /** Erased for good. */
  erased: number;
  /** Not deleted (and why). */
  failures: string[];
}

/** Inside a connection's bin: deleting there erases for good. */
export const inBin = (path: string) => /(^|\/)\.filepilot-bin(\/|$)/.test(path);

const baseName = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() || p;

/**
 * "This covers 1,240 files (3.2 GB) in 3 folders." when `targets` hold a
 * folder or many items (Settings → Safety → preview); else "".
 */
export async function scopeLine(connectionId: string, targets: DeleteTarget[]): Promise<string> {
  const { preview, previewFiles } = useSafetyStore.getState();
  if (!preview || targets.length === 0) return '';
  if (!targets.some((t) => t.isDir) && targets.length < previewFiles) return '';
  try {
    const m = await api.measurePaths(connectionId, targets);
    const n = (k: number, one: string, many: string) => `${k.toLocaleString()} ${k === 1 ? one : many}`;
    const size = formatBytes(m.bytes);
    const what = `${n(m.files, 'file', 'files')} (${m.complete ? '' : 'more than '}${size})${m.folders ? ` in ${n(m.folders, 'folder', 'folders')}` : ''}`;
    return m.complete ? `This covers ${what}.` : `This covers at least ${what}; counting stopped there.`;
  } catch {
    return '';
  }
}

export interface DeleteQuestion {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  /** With the bin on: a box to skip it and erase instead. */
  permanent?: { label: string; hint: string; confirmLabel: string };
}

/** The question before deleting: what will happen to `targets` on `connectionId`. */
export function deleteQuestion(connectionId: string, targets: DeleteTarget[], production = false): DeleteQuestion {
  const { bin, binDays } = useSafetyStore.getState();
  const what = targets.length === 1 ? `“${baseName(targets[0].path)}”` : `${targets.length} items`;
  const skip = (where: string) => ({
    label: `Delete permanently (skip ${where})`,
    hint: `${targets.length === 1 ? 'It is' : 'They are'} erased now and cannot be restored.`,
    confirmLabel: 'Delete permanently',
  });
  if (bin && connectionId === 'local') {
    return { title: 'Move to the Recycle Bin', message: `Move ${what} to the Recycle Bin?`, confirmLabel: 'Move to the Recycle Bin', danger: production, permanent: skip('the Recycle Bin') };
  }
  if (bin && !targets.every((t) => inBin(t.path))) {
    return {
      title: 'Move to the bin',
      message: `Move ${what} to this server's bin? You can restore ${targets.length === 1 ? 'it' : 'them'} for ${binDays} days.`,
      confirmLabel: 'Move to the bin',
      danger: production,
      permanent: skip('the bin'),
    };
  }
  return { title: 'Delete permanently', message: `Delete ${what} permanently? This cannot be undone.`, confirmLabel: 'Delete permanently', danger: true };
}

async function erase(connectionId: string, targets: DeleteTarget[], result: DeleteResult): Promise<void> {
  const refused: { t: DeleteTarget; e: unknown }[] = [];
  for (const t of targets) {
    try {
      await api.deleteEntry(connectionId, t.path, t.isDir);
      result.erased++;
    } catch (e) {
      if (canSudo(connectionId) && isPermissionError(e)) refused.push({ t, e });
      else result.failures.push(`${baseName(t.path)}: ${e}`);
    }
  }
  // Refused for permission on an SSH server: offer to delete as superuser.
  if (refused.length) {
    if (await sudoRemove(connectionId, refused.map((r) => r.t.path))) result.erased += refused.length;
    else result.failures.push(...refused.map((r) => `${baseName(r.t.path)}: ${r.e}`));
  }
}

/** Move to the bin as superuser what the server refused to move: then the item is given back to the user. */
async function binAsSuperuser(connectionId: string, targets: DeleteTarget[], result: DeleteResult): Promise<boolean> {
  const { root } = await api.binList(connectionId);
  const now = Math.floor(Date.now() / 1000);
  const moved: BinItem[] = [];
  const ok = await askSudo(connectionId, `move ${targets.length === 1 ? `“${baseName(targets[0].path)}”` : `${targets.length} items`} to the bin`, targets.map((t) => t.path), async (password) => {
    for (const t of targets.filter((x) => !moved.some((m) => m.original_path === x.path))) {
      const id = `${now}-${Math.random().toString(36).slice(2, 8)}`;
      const binDir = `${root}/${id}`;
      await sudoRun(connectionId, { op: 'to_bin', path: t.path, bin_dir: binDir }, password);
      const item: BinItem = { id, name: baseName(t.path), original_path: t.path, deleted_at: now, is_dir: t.isDir, size: null };
      // Its note, so it can be put back (the folder is the user's again).
      await api.writeFileContent(connectionId, `${binDir}/.filepilot-item.json`, JSON.stringify(item)).catch(() => {});
      moved.push(item);
    }
  });
  result.binned.push(...moved);
  return ok;
}

/**
 * Delete `targets` on `connectionId` (after the caller asked), the safe way
 * when switched on; `permanent` (the user ticked "Delete permanently") erases.
 */
export async function deleteSafely(connectionId: string, targets: DeleteTarget[], permanent = false): Promise<DeleteResult> {
  const { bin, binDays } = useSafetyStore.getState();
  const result: DeleteResult = { binned: [], recycled: 0, erased: 0, failures: [] };
  if (targets.length === 0) return result;
  const askToErase = (n: number, why: string) =>
    useModalStore
      .getState()
      .confirm('Delete permanently?', `${n === 1 ? 'This item' : `${n} items`} could not be moved to the bin (${why}).\n\nDelete ${n === 1 ? 'it' : 'them'} permanently instead? This cannot be undone.`, {
        danger: true,
        confirmLabel: 'Delete permanently',
      });

  if (!bin || permanent) {
    await erase(connectionId, targets, result);
    return result;
  }

  if (connectionId === 'local') {
    try {
      await api.moveToRecycleBin(targets.map((t) => t.path));
      result.recycled = targets.length;
    } catch (e) {
      if (await askToErase(targets.length, String(e))) await erase(connectionId, targets, result);
      else result.failures.push(...targets.map((t) => `${baseName(t.path)}: kept (not moved to the Recycle Bin)`));
    }
    return result;
  }

  // Already in the bin: the question said "permanently".
  const already = targets.filter((t) => inBin(t.path));
  const toBin = targets.filter((t) => !inBin(t.path));
  await erase(connectionId, already, result);
  if (toBin.length) {
    const outcomes = await api.binDelete(connectionId, toBin.map((t) => t.path), binDays);
    const notMoved: DeleteTarget[] = [];
    for (const o of outcomes) {
      if (o.item) result.binned.push(o.item);
      else notMoved.push(toBin.find((t) => t.path === o.path) ?? { path: o.path, isDir: false });
    }
    // Refused for permission on an SSH server: offer to move them as superuser.
    const permission = notMoved.filter((t) => isPermissionError(outcomes.find((o) => o.path === t.path)?.error ?? ''));
    if (permission.length && canSudo(connectionId) && (await binAsSuperuser(connectionId, permission, result).catch(() => false))) {
      notMoved.splice(0, notMoved.length, ...notMoved.filter((t) => !permission.includes(t)));
    }
    if (notMoved.length) {
      const why = outcomes.find((o) => !o.item)?.error ?? 'the server refused';
      if (await askToErase(notMoved.length, why)) await erase(connectionId, notMoved, result);
      else result.failures.push(...notMoved.map((t) => `${baseName(t.path)}: kept (not moved to the bin)`));
    }
  }
  return result;
}

/** Say what happened, with Undo (put back from the bin) and Open bin. */
export function announceDelete(
  connectionId: string,
  result: DeleteResult,
  onRestored: () => void,
  openBin: (connectionId: string) => void,
  /** Undo through the undo history (so Ctrl+Z and this button are one). */
  undo?: () => void,
): void {
  const toast = useToastStore.getState();
  const n = (k: number) => `${k} item${k === 1 ? '' : 's'}`;
  if (result.binned.length) {
    const ids = result.binned.map((i) => i.id);
    const label = result.binned.length === 1 ? `“${result.binned[0].name}”` : n(result.binned.length);
    toast.addToast(`Moved ${label} to the bin`, 'success', 8000, [
      {
        label: 'Undo',
        onClick: () => {
          if (undo) return undo();
          void api
            .binRestore(connectionId, ids)
            .then((r) => {
              const bad = r.filter((x) => x.error);
              if (bad.length) toast.addToast(`Could not put back ${n(bad.length)}: ${bad[0].error}`, 'error');
              else toast.addToast(`Put back ${label}`, 'success', 2500);
              onRestored();
            })
            .catch((e) => toast.addToast(`Could not put back: ${e}`, 'error'));
        },
      },
      { label: 'Open bin', onClick: () => openBin(connectionId) },
    ]);
  }
  if (result.recycled) toast.addToast(`Moved ${n(result.recycled)} to the Recycle Bin`, 'success', 4000);
  if (result.erased && !result.binned.length && !result.recycled) toast.addToast(`Deleted ${n(result.erased)} permanently`, 'success', 3000);
}
