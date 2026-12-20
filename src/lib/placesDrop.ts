/**
 * Files dropped on a tab of the places bar: copied into the folder open in
 * that place, without switching to it. Rows dragged from a pane carry their
 * selection; files from Explorer or Finder work too. A production server asks
 * first. The copies show in the Transfers panel like any other.
 */
import { useFileSystemStore, joinPath, type FileSystemTab } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useToastStore } from '../stores/toastStore';
import { useModalStore } from '../stores/modalStore';
import * as api from './tauri-api';
import { isProduction } from './connectionMeta';
import { captureDrop, isOsFileDrag, stageDrop } from './osDrop';
import { baseName, dragSources, dropTargetOf } from './places';
import type { RemoteEntry } from '../types/file';

/** Whether a drag can be dropped on a place (our rows or files from the system). */
export function canDropOnPlace(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  return isOsFileDrag(dt) || Array.from(dt.types).includes('application/json');
}

/** The name a place shows (its saved connection's name, or "This computer"). */
export function placeName(tab: FileSystemTab): string {
  const { sessions, profiles } = useConnectionStore.getState();
  const conn = tab.connectionId ?? tab.leftConnectionId;
  const profileId = conn ? sessions[conn]?.profileId : null;
  return (profileId && profiles.find((p) => p.id === profileId)?.name) || (conn ? tab.title : 'This computer');
}

function profileOfConnection(connectionId: string | null) {
  if (!connectionId) return undefined;
  const { sessions, profiles } = useConnectionStore.getState();
  const id = sessions[connectionId]?.profileId;
  return id ? profiles.find((p) => p.id === id) : undefined;
}

/** Copy what was dropped on `target` into the folder open there. */
export async function dropOnPlace(target: FileSystemTab, dt: DataTransfer): Promise<void> {
  const toast = useToastStore.getState();
  const dest = dropTargetOf(target);
  if (!dest) return;
  const name = placeName(target);

  // What is copied, and from where.
  let sources: { connectionId: string | null; items: { name: string; path: string }[] };
  if (isOsFileDrag(dt)) {
    const captured = captureDrop(dt);
    if (captured.length === 0) return;
    const staged = await stageDrop(captured);
    sources = { connectionId: null, items: staged.map((f) => ({ name: f.name, path: f.path })) };
  } else {
    let payload: { pane: 'local' | 'remote'; entry: RemoteEntry } | null = null;
    try {
      const parsed = JSON.parse(dt.getData('application/json') || 'null');
      if (parsed?.entry && (parsed.pane === 'local' || parsed.pane === 'remote')) payload = parsed;
    } catch {
      payload = null;
    }
    if (!payload) return;
    const fs = useFileSystemStore.getState();
    const front = fs.tabs.find((t) => t.id === fs.activeTabId);
    if (!front) return;
    const local = payload.pane === 'local';
    const from = dragSources(payload.entry, payload.pane, front, local ? fs.selectedLocalPaths : fs.selectedRemotePaths, local ? fs.localEntries : fs.remoteEntries);
    if (!local && !from.connectionId) return;
    sources = { connectionId: from.connectionId, items: from.items.map((e) => ({ name: e.name || baseName(e.path), path: e.path })) };
  }
  if (sources.items.length === 0) return;

  // Already there: nothing to do.
  const sameFolder = (p: string) => p.replace(/[/\\]+[^/\\]*$/, '').replace(/[/\\]+$/, '') === dest.path.replace(/[/\\]+$/, '');
  if (sources.connectionId === dest.connectionId && sources.items.every((i) => sameFolder(i.path))) {
    toast.addToast(`Already in ${name}, ${dest.path}`, 'info', 3000);
    return;
  }

  const count = sources.items.length;
  const what = count === 1 ? sources.items[0].name : `${count} items`;
  const profile = profileOfConnection(dest.connectionId);
  if (profile && isProduction(profile)) {
    const ok = await useModalStore
      .getState()
      .confirm(`Copy to ${name}?`, `${name} is a production server. Copy ${what} into ${dest.path} there?`, { confirmLabel: 'Copy', danger: true });
    if (!ok) return;
  }

  // Names already there are replaced only when asked to.
  const there = await (dest.isLocal ? api.listLocalDirectory(dest.path) : api.listDirectory(dest.connectionId!, dest.path))
    .then((l) => new Set(l.entries.map((e) => e.name.toLowerCase())))
    .catch(() => new Set<string>());
  const clashing = sources.items.filter((i) => there.has(i.name.toLowerCase()));
  let items = sources.items;
  if (clashing.length > 0) {
    const names = clashing.slice(0, 3).map((i) => `“${i.name}”`).join(', ') + (clashing.length > 3 ? ` and ${clashing.length - 3} more` : '');
    const { ok, checked } = await useModalStore.getState().confirmWithCheckbox(
      `Already in ${name}`,
      `${names} ${clashing.length === 1 ? 'is' : 'are'} already in ${dest.path}. Those are kept unless you tick the box.`,
      { confirmLabel: 'Copy', checkbox: { label: `Replace ${clashing.length === 1 ? 'it' : 'them'}`, confirmLabel: 'Copy and replace' } }
    );
    if (!ok) return;
    if (!checked) items = items.filter((i) => !clashing.includes(i));
    if (items.length === 0) return;
  }

  toast.addToast(`Copying ${items.length === count ? what : `${items.length} of ${count} items`} to ${name}, ${dest.path}`, 'info', 3500);
  let failed = 0;
  for (const item of items) {
    try {
      await api.migrateFolders(sources.connectionId, item.path, dest.connectionId, joinPath(dest.path, item.name, dest.isLocal), false);
    } catch (err) {
      failed++;
      toast.addToast(`Could not copy ${item.name} to ${name}: ${err}`, 'error', 8000);
    }
  }
  if (failed === items.length) return;
  // The place shows them the next time it is in front.
  if (dest.isLocal && useFileSystemStore.getState().activeTabId === target.id) void useFileSystemStore.getState().refreshLocal();
}
