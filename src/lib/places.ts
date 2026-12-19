/**
 * The places bar: tabs that are places (this computer, a server) and tabs
 * that are tools (workflows, plugin pages, guides). What a tab shows about
 * its place, where files dropped on it go, and the order Ctrl+Tab follows.
 * Nothing here touches the window, so it can be tested on its own.
 */
import type { FileSystemTab } from '../stores/fileSystemStore';
import type { TransferProgress } from '../types/transfer';
import type { RemoteEntry } from '../types/file';

export const isPlace = (t: FileSystemTab) => (t.type ?? 'file-browser') === 'file-browser';

/** Where files dropped on a place go: its connection (null: this computer) and the folder open there. */
export interface DropTarget {
  connectionId: string | null;
  path: string;
  isLocal: boolean;
}

/**
 * A server tab takes files into the folder its server pane shows; a tab on
 * this computer into the folder its left pane shows (which may itself be a
 * server). Tools take none.
 */
export function dropTargetOf(tab: FileSystemTab): DropTarget | null {
  if (!isPlace(tab)) return null;
  if (tab.connectionId) return { connectionId: tab.connectionId, path: tab.remotePath || '/', isLocal: false };
  if (!tab.localPath) return null;
  return tab.leftConnectionId
    ? { connectionId: tab.leftConnectionId, path: tab.localPath, isLocal: false }
    : { connectionId: null, path: tab.localPath, isLocal: true };
}

/** The items a drag from a pane carries: the whole selection when the dragged row is in it. */
export function dragSources(
  dragged: RemoteEntry,
  pane: 'local' | 'remote',
  front: Pick<FileSystemTab, 'connectionId' | 'leftConnectionId'>,
  selection: Set<string>,
  entries: RemoteEntry[],
): { connectionId: string | null; items: RemoteEntry[] } {
  const connectionId = pane === 'local' ? (front.leftConnectionId ?? null) : front.connectionId;
  const items = selection.has(dragged.path) ? entries.filter((e) => selection.has(e.path) && e.path !== 'PARENT_DIR') : [dragged];
  return { connectionId, items };
}

/** How far the transfers on a tab's connections are: 0–100, or null when none run. */
/** The transfers going on (or waiting) on a place's servers, running ones first. */
export function placeTransfers(tab: FileSystemTab, transfers: Iterable<TransferProgress>): TransferProgress[] {
  const mine = new Set([tab.connectionId, tab.leftConnectionId].filter(Boolean));
  if (mine.size === 0) return [];
  const list: TransferProgress[] = [];
  for (const t of transfers) {
    if (!t.connection_id || !mine.has(t.connection_id)) continue;
    if (t.status !== 'inprogress' && t.status !== 'queued') continue;
    list.push(t);
  }
  return list.sort((a, b) => Number(b.status === 'inprogress') - Number(a.status === 'inprogress'));
}

export function transferShare(tab: FileSystemTab, transfers: Iterable<TransferProgress>): { percent: number; count: number } | null {
  let done = 0;
  let total = 0;
  let count = 0;
  for (const t of placeTransfers(tab, transfers)) {
    count++;
    done += t.transferred_bytes || 0;
    total += t.total_bytes || 0;
  }
  if (count === 0) return null;
  return { percent: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0, count };
}

/** The tab Ctrl+N goes to: the Nth place; 9 is the last one, as in browsers. */
export function placeForNumber(places: FileSystemTab[], n: number): FileSystemTab | undefined {
  if (n < 1 || places.length === 0) return undefined;
  return n === 9 ? places[places.length - 1] : places[n - 1];
}

/** Most recently used first: `front` moved to the start, tabs that are gone dropped. */
export function touch(mru: string[], front: string, open: string[]): string[] {
  const alive = new Set(open);
  return [front, ...mru.filter((id) => id !== front && alive.has(id)), ...open.filter((id) => id !== front && !mru.includes(id))];
}

/**
 * Ctrl+Tab while Ctrl is held: the tab `steps` places away in the order of
 * use (1: the one before, 2: the one before that, …; negative goes back).
 */
export function cycle(mru: string[], steps: number): string | undefined {
  if (mru.length < 2) return mru[0];
  const n = mru.length;
  return mru[(((steps % n) + n) % n)];
}

/** The last part of a path, local or remote. */
export function baseName(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || trimmed;
}
