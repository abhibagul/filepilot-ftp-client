/**
 * The app's events for plugins (FilePilotAPI.events.on, FilePilot 0.9.1). FilePilot watches its own state once
 * and tells each plugin that listens:
 *
 *   theme-changed        { theme: 'dark' | 'light' }
 *   connection-opened    { id, name, protocol }       (a saved connection's id and name; never its address)
 *   connection-closed    { id, name, protocol }       needs files:read, ssh or proxy (what shows connections)
 *   folder-changed       { pane, connection, path }   needs files:read
 *   selection-changed    { pane, connection, paths }  needs files:read (at most 500 paths)
 */
import { useThemeStore } from '../stores/themeStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { sendPluginEvent } from '../stores/pluginStore';

export const EVENT_NAMES = ['theme-changed', 'connection-opened', 'connection-closed', 'folder-changed', 'selection-changed'] as const;
export type AppEvent = (typeof EVENT_NAMES)[number];

/** Which plugins listen to which events. */
const listeners = new Map<AppEvent, Set<string>>();
let started = false;

export function listenFor(pluginId: string, pluginName: string, perms: string[], name: AppEvent) {
  if ((name === 'folder-changed' || name === 'selection-changed') && !perms.includes('files:read')) {
    throw new Error(`${pluginName} has no permission to follow the file list (it needs "files:read")`);
  }
  if ((name === 'connection-opened' || name === 'connection-closed') && !perms.some((p) => p === 'files:read' || p === 'ssh' || p === 'proxy')) {
    throw new Error(`${pluginName} has no permission to see connections (it needs "files:read", "ssh" or "proxy")`);
  }
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name)!.add(pluginId);
  start();
}

/** A plugin turned off or removed: it hears nothing more. */
export function stopEventsOf(pluginId: string) {
  for (const set of listeners.values()) set.delete(pluginId);
}

/** Every plugin starts again: none listens until it says so. */
export function stopAllEvents() {
  listeners.clear();
}

function emit(name: AppEvent, data: unknown) {
  for (const id of listeners.get(name) ?? []) sendPluginEvent(id, name, data);
}

/** A connection as plugins see it: its saved connection's id and name, never the address. */
function described(connectionId: string | null | undefined) {
  if (!connectionId) return null;
  const cs = useConnectionStore.getState();
  const session = cs.sessions[connectionId];
  const profile = session?.profileId ? cs.profiles.find((p) => p.id === session.profileId) : undefined;
  return { id: profile?.id ?? null, name: profile?.name ?? 'A connection', protocol: String(session?.info.protocol ?? profile?.protocol ?? '').toLowerCase() };
}

/** The connection open in a pane (null: this computer). */
const paneConnection = (pane: 'local' | 'remote') =>
  pane === 'local' ? (useFileSystemStore.getState().leftConnectionId ?? null) : (useConnectionStore.getState().activeConnection?.connection_id ?? null);

function debounce(fn: () => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | null = null;
  return () => {
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = null;
      fn();
    }, ms);
  };
}

function start() {
  if (started) return;
  started = true;
  useThemeStore.subscribe((s, prev) => {
    if (s.theme !== prev.theme) emit('theme-changed', { theme: s.theme });
  });
  useConnectionStore.subscribe((s, prev) => {
    if (s.sessions === prev.sessions) return;
    for (const id of Object.keys(s.sessions)) if (!prev.sessions[id]) emit('connection-opened', described(id));
    for (const id of Object.keys(prev.sessions)) {
      if (s.sessions[id]) continue;
      const session = prev.sessions[id];
      const profile = session?.profileId ? s.profiles.find((p) => p.id === session.profileId) : undefined;
      emit('connection-closed', { id: profile?.id ?? null, name: profile?.name ?? 'A connection', protocol: String(session?.info.protocol ?? '').toLowerCase() });
    }
  });
  const folder = { local: '', remote: '' };
  const sendFolders = debounce(() => {
    const fs = useFileSystemStore.getState();
    for (const pane of ['local', 'remote'] as const) {
      const path = pane === 'local' ? fs.localPath : fs.remotePath;
      if (path === folder[pane]) continue;
      folder[pane] = path;
      emit('folder-changed', { pane, connection: described(paneConnection(pane)), path });
    }
  }, 150);
  const sendSelection = debounce(() => {
    const fs = useFileSystemStore.getState();
    const pane = fs.activePane;
    const paths = Array.from(pane === 'local' ? fs.selectedLocalPaths : fs.selectedRemotePaths).slice(0, 500);
    emit('selection-changed', { pane, connection: described(paneConnection(pane)), paths });
  }, 150);
  useFileSystemStore.subscribe((s, prev) => {
    if (s.localPath !== prev.localPath || s.remotePath !== prev.remotePath) sendFolders();
    if (s.selectedLocalPaths !== prev.selectedLocalPaths || s.selectedRemotePaths !== prev.selectedRemotePaths || s.activePane !== prev.activePane) sendSelection();
  });
}
