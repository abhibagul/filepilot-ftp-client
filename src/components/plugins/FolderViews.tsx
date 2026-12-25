/**
 * Plugins in the folders they care about: the watcher that finds them (a
 * folder with .git, or one inside it), the plugins' bars above the file
 * list, and the comparison window plugins open (ctx.showDiff).
 */
import { useEffect } from 'react';
import { X, GitCompare, Loader2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { usePluginStore } from '../../stores/pluginStore';
import { useThemeStore } from '../../stores/themeStore';
import { matchFolder, useFolderViewStore, useTextDiffStore, type FolderMatch } from '../../lib/pluginFolders';
import { DiffEditor } from '../../lib/monacoEditor';
import { getEditorLanguage } from '../file-browser/DiffViewerModal';
import { PluginPanelView } from './PluginPanelView';

/** Looks, as you browse, for the folders plugins' views name. Renders nothing. */
export function FolderViewWatcher() {
  const views = usePluginStore((s) => s.registeredFolderViews);
  const fs = useFileSystemStore(
    useShallow((s) => ({
      localPath: s.localPath,
      remotePath: s.remotePath,
      localEntries: s.localEntries,
      remoteEntries: s.remoteEntries,
      leftConnectionId: s.leftConnectionId,
    })),
  );
  const active = useConnectionStore((s) => s.activeConnection);
  const sessions = useConnectionStore((s) => s.sessions);

  useEffect(() => {
    let live = true;
    const specs = views.map((v) => ({ pluginId: v.pluginId, id: v.id, title: v.title, has: v.has, on: v.on }));
    const run = async () => {
      if (!specs.length) {
        useFolderViewStore.getState().set('local', []);
        useFolderViewStore.getState().set('remote', []);
        return;
      }
      const left = fs.leftConnectionId;
      const leftProtocol = left ? (sessions[left]?.info.protocol ?? '') : 'local';
      const localMatches = await matchFolder(specs, 'local', left ?? null, leftProtocol, fs.localPath, fs.localEntries);
      const remoteMatches = active ? await matchFolder(specs, 'remote', active.connection_id, active.protocol, fs.remotePath, fs.remoteEntries) : [];
      if (!live) return;
      useFolderViewStore.getState().set('local', localMatches);
      useFolderViewStore.getState().set('remote', remoteMatches);
    };
    void run();
    return () => {
      live = false;
    };
  }, [views, fs.localPath, fs.remotePath, fs.localEntries, fs.remoteEntries, fs.leftConnectionId, active, sessions]);
  return null;
}

const placeOf = (m: FolderMatch) => ({ folder: { root: m.root, path: m.path, connectionId: m.connectionId, pane: m.pane } });

/** The plugins' bars for a pane's folder. */
export function FolderBars({ pane }: { pane: 'local' | 'remote' }) {
  const matches = useFolderViewStore((s) => s.matches[pane]);
  if (!matches.length) return null;
  return (
    <>
      {matches.map((m) => (
        <PluginPanelView key={`${m.pluginId}:${m.viewId}`} pluginId={m.pluginId} panelId={m.viewId} kind="folderView" place={placeOf(m)} />
      ))}
    </>
  );
}

/**
 * The folder a plugin's side panel follows (manifest panel "folderView"):
 * the one in the pane in front, else the other pane's.
 */
export function usePanelFolder(pluginId: string, viewId: string | undefined) {
  const activePane = useFileSystemStore((s) => s.activePane);
  const matches = useFolderViewStore((s) => s.matches);
  if (!viewId) return undefined;
  const find = (pane: 'local' | 'remote') => matches[pane].find((m) => m.pluginId === pluginId && m.viewId === viewId);
  const m = find(activePane) ?? find(activePane === 'local' ? 'remote' : 'local');
  return m ? placeOf(m) : { folder: null };
}

/** The comparison a plugin asked for (ctx.showDiff), in FilePilot's compare view. */
export function TextDiffHost() {
  const open = useTextDiffStore((s) => s.open);
  const theme = useThemeStore((s) => s.theme);
  if (!open) return null;
  const close = () => useTextDiffStore.getState().show(null);
  return (
    <div role="dialog" aria-modal="true" aria-label={open.title} className="fixed inset-0 z-50 flex items-center justify-center p-4" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" onClick={close} />
      <div className="relative w-full h-[90vh] bg-surface-2 border border-border rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-surface-1 border-b border-border shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="p-1.5 rounded-lg bg-[#00b857]/15 text-[#00b857] shrink-0">
              <GitCompare size={16} />
            </div>
            <div className="min-w-0">
              <h3 className="m-0 text-sm font-bold text-text-primary truncate">{open.title}</h3>
              <p className="m-0 mt-0.5 text-[11px] text-text-secondary truncate font-mono">
                {open.left.title} → {open.right.title}
              </p>
            </div>
          </div>
          <button
            aria-label="Close"
            autoFocus
            onClick={close}
            className="p-1.5 rounded-lg border border-border-hover hover:bg-surface-hover text-text-secondary hover:text-red-400 cursor-pointer bg-transparent"
          >
            <X size={13} />
          </button>
        </div>
        <div className="flex-1 min-h-0 bg-surface-0">
          <DiffEditor
            height="100%"
            language={getEditorLanguage(open.fileName)}
            theme={theme === 'light' ? 'light' : 'vs-dark'}
            original={open.left.text}
            modified={open.right.text}
            loading={
              <div className="flex items-center justify-center h-full gap-2 text-text-muted">
                <Loader2 size={16} className="animate-spin" />
              </div>
            }
            options={{ readOnly: true, fontSize: 12, minimap: { enabled: false }, automaticLayout: true, scrollBeyondLastLine: false, renderSideBySide: true }}
          />
        </div>
      </div>
    </div>
  );
}

const NO_PLACE = { folder: null };

/** A plugin's side panel; one that follows a folder view (manifest panel "folderView") gets the folder. */
export function SidebarPluginPanel({ pluginId, panelId }: { pluginId: string; panelId: string }) {
  const spec = usePluginStore(
    useShallow((s) => {
      const p = s.plugins.find((x) => x.manifest.id === pluginId)?.manifest.panels?.find((x) => x.id === panelId);
      return { viewId: p?.folderView, server: !!p?.server };
    }),
  );
  const folderPlace = usePanelFolder(pluginId, spec.viewId);
  const server = usePanelServer();
  // Every panel's actions get a ctx (openTab, …); one that follows nothing is given no files.
  const place = spec.viewId ? folderPlace : spec.server ? { folder: null, server } : NO_PLACE;
  return <PluginPanelView pluginId={pluginId} panelId={panelId} place={place} />;
}

/**
 * The SSH server a panel follows (manifest panel "server"): the one open in
 * the pane in front, else in the other pane; null when neither is SSH.
 */
export function usePanelServer(): string | null {
  const activePane = useFileSystemStore((s) => s.activePane);
  const left = useFileSystemStore((s) => s.leftConnectionId);
  const right = useConnectionStore((s) => s.activeConnection?.connection_id ?? null);
  const sessions = useConnectionStore((s) => s.sessions);
  const ssh = (id: string | null | undefined) => (id && String(sessions[id]?.info.protocol ?? '').toLowerCase() === 'sftp' ? id : null);
  const front = activePane === 'local' ? ssh(left) : ssh(right);
  return front ?? (activePane === 'local' ? ssh(right) : ssh(left));
}
