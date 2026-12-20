/**
 * Copy, cut and paste for files: Ctrl+C, Ctrl+X, Ctrl+V in a file list.
 *
 * - Within one place, a cut is a rename and a copy is done by the storage or
 *   the server itself (copy_within); a server that cannot copies by transfer.
 * - Between places it is a transfer (it shows in the Transfers panel); a cut
 *   removes the source only after a complete copy.
 * - Files copied in Explorer paste too (Windows): whichever was copied last,
 *   in Explorer or here, is what Ctrl+V pastes.
 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import * as api from './tauri-api';
import { useFileSystemStore, joinPath, getParentPath } from '../stores/fileSystemStore';
import { useToastStore } from '../stores/toastStore';
import { paneConnectionId, type Pane } from './fileActions';
import { guardProduction } from './productionGuard';
import { keepBothName, replaces, type ConflictAction } from '../components/file-browser/conflictView';
import { askPasteConflict } from '../components/file-browser/PasteConflictHost';
import type { RemoteEntry } from '../types/file';

export interface ClipItem {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  /** ms since 1970, 0 when unknown */
  time: number;
}

export interface FileClip {
  mode: 'copy' | 'cut';
  /** Where the items are: "local" or a connection id. */
  conn: string;
  items: ClipItem[];
  /** The system clipboard's number when this was copied (Windows). */
  seq: number;
}

export const useFileClipboard = create<{ clip: FileClip | null }>(() => ({ clip: null }));

const notify = (msg: string, type: 'info' | 'success' | 'error' | 'warning' = 'info', ms = 3500) => useToastStore.getState().addToast(msg, type, ms);
const timeOf = (m?: string | null) => (m ? new Date(m).getTime() || 0 : 0);
const plural = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;
const isLocal = (conn: string) => conn === 'local';

const sequence = () => invoke<number>('clipboard_sequence').catch(() => 0);

/** Remember the pane's selection to paste later (cut: move it). */
export async function copyFiles(pane: Pane, mode: 'copy' | 'cut'): Promise<void> {
  const fs = useFileSystemStore.getState();
  const conn = paneConnectionId(pane);
  const selected = pane === 'local' ? fs.selectedLocalPaths : fs.selectedRemotePaths;
  const entries = pane === 'local' ? fs.localEntries : fs.remoteEntries;
  const items: ClipItem[] = entries
    .filter((e) => selected.has(e.path) && e.path !== 'PARENT_DIR')
    .map((e) => ({ path: e.path, name: e.name, isDir: e.entry_type === 'directory', size: e.size ?? 0, time: timeOf(e.modified) }));
  if (!conn || items.length === 0) {
    notify('Select files or folders first.', 'info');
    return;
  }
  // The paths as text as well, for pasting into a message or a terminal.
  await navigator.clipboard?.writeText(items.map((i) => i.path).join('\n')).catch(() => {});
  useFileClipboard.setState({ clip: { mode, conn, items, seq: await sequence() } });
  notify(mode === 'cut' ? `${plural(items.length)} cut: paste ${items.length === 1 ? 'it' : 'them'} with Ctrl+V.` : `${plural(items.length)} copied.`, 'info', 2500);
}

/** Files copied in Explorer since the last copy here (Windows), as a copy from this computer. */
async function fromExplorer(since: FileClip | null): Promise<FileClip | null> {
  const seq = await sequence();
  if (since && (!seq || seq === since.seq)) return null;
  const paths = await invoke<string[]>('clipboard_files').catch(() => []);
  if (!paths.length) return null;
  return { mode: 'copy', conn: 'local', items: await localItems(paths), seq };
}

/** Files and folders of this computer, by path, as items to place. */
async function localItems(paths: string[]): Promise<ClipItem[]> {
  const items: ClipItem[] = [];
  const listings = new Map<string, RemoteEntry[]>();
  for (const path of paths) {
    const parent = getParentPath(path, true);
    if (!listings.has(parent)) listings.set(parent, (await api.listLocalDirectory(parent).catch(() => ({ entries: [] as RemoteEntry[] }))).entries);
    const name = path.split(/[/\\]/).pop() || path;
    const e = listings.get(parent)!.find((x) => x.name === name);
    items.push({ path, name, isDir: e?.entry_type === 'directory', size: e?.size ?? 0, time: timeOf(e?.modified) });
  }
  return items;
}

/** "report - Copy.txt", then "report - Copy (2).txt": a copy pasted into its own folder. */
export function copyName(name: string, taken: string[], isDir: boolean): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; ; i++) {
    const out = `${stem} - Copy${i === 1 ? '' : ` (${i})`}${ext}`;
    if (!used.has(out.toLowerCase())) return out;
  }
}

interface Step {
  item: ClipItem;
  name: string;
  /** The destination's item of the same name, to replace. */
  replacing?: RemoteEntry;
}

/** Paste what was copied or cut into the pane's folder (or `intoFolder`). */
export async function pasteFiles(pane: Pane, intoFolder?: string): Promise<void> {
  if (!paneConnectionId(pane)) return;
  let clip = useFileClipboard.getState().clip;
  clip = (await fromExplorer(clip)) ?? clip;
  if (!clip) {
    notify('Nothing to paste: copy or cut files first (Ctrl+C, Ctrl+X).', 'info');
    return;
  }
  await placeItems(pane, clip, intoFolder);
}

/**
 * Files dropped from Explorer / Finder: copied into the pane's folder as a
 * paste is (existing names ask; into their own folder they become "… - Copy").
 */
export async function copyLocalPathsInto(pane: Pane, paths: string[], intoFolder?: string): Promise<void> {
  if (!paneConnectionId(pane) || paths.length === 0) return;
  await placeItems(pane, { mode: 'copy', conn: 'local', items: await localItems(paths), seq: 0 }, intoFolder);
}

async function placeItems(pane: Pane, clip: FileClip, intoFolder?: string): Promise<void> {
  const fs = useFileSystemStore.getState();
  const dest = paneConnectionId(pane);
  if (!dest) return;
  const here = pane === 'local' ? fs.localPath : fs.remotePath;
  const destDir = intoFolder ?? here;
  const destLocal = isLocal(dest) || (pane === 'local' && !fs.leftConnectionId);
  const { mode, conn: src, items } = clip;
  const samePlace = src === dest;
  if (!isLocal(dest) && !(await guardProduction(dest, 'paste', `Paste ${plural(items.length)} into ${destDir}.`))) return;

  // What is in the folder already.
  const listing: RemoteEntry[] =
    intoFolder === undefined
      ? pane === 'local'
        ? fs.localEntries
        : fs.remoteEntries
      : (isLocal(dest) ? await api.listLocalDirectory(destDir) : await api.listDirectory(dest, destDir)).entries;
  const taken = listing.map((e) => e.name);
  const sameFolder = (item: ClipItem) => samePlace && getParentPath(item.path, destLocal).replace(/[/\\]+$/, '') === destDir.replace(/[/\\]+$/, '');

  // Decide each item's name; ask about names that exist.
  const steps: Step[] = [];
  const conflicts = items.filter((i) => !sameFolder(i) && listing.some((e) => e.name.toLowerCase() === i.name.toLowerCase()));
  let always: ConflictAction | null = null;
  let index = 0;
  for (const item of items) {
    if (sameFolder(item)) {
      if (mode === 'cut') continue; // already here
      const name = copyName(item.name, taken, item.isDir);
      taken.push(name);
      steps.push({ item, name });
      continue;
    }
    const there = listing.find((e) => e.name.toLowerCase() === item.name.toLowerCase());
    if (!there) {
      steps.push({ item, name: item.name });
      continue;
    }
    index++;
    let action: ConflictAction | null = always;
    if (!action) {
      const answer = await askPasteConflict({
        name: item.name,
        index,
        total: conflicts.length,
        incoming: { path: item.path, size: item.size, time: item.time },
        existing: { path: there.path, size: there.size ?? 0, time: timeOf(there.modified) },
        keepBothAs: keepBothName(item.name, taken),
      });
      if (!answer) return; // cancelled: nothing pasted
      action = answer.action;
      if (answer.all) always = action;
    }
    if (action === 'skip') continue;
    if (action === 'rename') {
      const name = keepBothName(item.name, taken);
      taken.push(name);
      steps.push({ item, name });
    } else if (replaces(action, { size: item.size, time: item.time }, { size: there.size ?? 0, time: timeOf(there.modified) })) {
      steps.push({ item, name: there.name, replacing: there });
    }
  }
  if (steps.length === 0) {
    notify('Nothing to paste here.', 'info');
    return;
  }

  let done = 0;
  let queued = 0;
  const failures: string[] = [];
  for (const { item, name, replacing } of steps) {
    const target = joinPath(destDir, name, destLocal);
    try {
      if (samePlace && mode === 'cut') {
        if (replacing) await api.deleteEntry(dest, replacing.path, replacing.entry_type === 'directory');
        await api.renameEntry(dest, item.path, target);
        done++;
      } else if (samePlace) {
        const byServer = await invoke<boolean>('copy_within', { connectionId: isLocal(dest) ? null : dest, from: item.path, to: target });
        if (byServer) done++;
        else {
          await api.migrateFolders(dest, item.path, dest, target, false);
          queued++;
        }
      } else {
        await api.migrateFolders(isLocal(src) ? null : src, item.path, isLocal(dest) ? null : dest, target, mode === 'cut');
        queued++;
      }
    } catch (e) {
      failures.push(`${item.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (mode === 'cut' && failures.length === 0) useFileClipboard.setState({ clip: null });
  const store = useFileSystemStore.getState();
  void store.refreshPlace(dest);
  // A cut also changes the place it came from, which another pane or tab may show.
  if (mode === 'cut' && src !== dest) void store.refreshPlace(src);
  if (failures.length) notify(`Could not paste ${plural(failures.length)}:\n${failures.join('\n')}`, 'error', 10000);
  else if (queued) notify(`${done ? `${plural(done)} pasted; ` : ''}${plural(queued)} ${mode === 'cut' ? 'moving' : 'copying'}: see Transfers.`, 'info', 4000);
  else notify(`${plural(done)} ${mode === 'cut' ? 'moved' : 'pasted'}.`, 'success', 2500);
}
