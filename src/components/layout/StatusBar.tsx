import { useTransferStore } from '../../stores/transferStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useFileSystemStore, toolInFront } from '../../stores/fileSystemStore';
import { formatBytes, formatSpeed } from '../../lib/formatters';
import type { RemoteEntry } from '../../types/file';
import { ExternalEditsIndicator } from './ExternalEditsIndicator';
import { Waypoints } from 'lucide-react';
import { usePluginStore, type PluginStatusItem } from '../../stores/pluginStore';
import { PanelIcon } from '../plugins/PluginParts';

const TONE_CLS: Record<NonNullable<PluginStatusItem['tone']>, string> = {
  ok: 'text-accent-green',
  warn: 'text-accent-amber',
  error: 'bg-accent-red/15 text-accent-red',
  info: 'text-accent-cyan',
};

/** Items plugins put here (FilePilotAPI.statusBar): a click opens their panel or runs their command. */
function PluginStatusItems() {
  const items = usePluginStore((s) => s.statusItems);
  const plugins = usePluginStore((s) => s.plugins);
  if (!items.length) return null;
  const open = async (it: PluginStatusItem) => {
    if (it.panel) window.dispatchEvent(new CustomEvent('show-sidebar-section', { detail: `panel:${it.pluginId}:${it.panel}` }));
    else if (it.command) {
      const { runCommandOnFiles } = await import('../../lib/pluginCommands');
      const title = plugins.find((p) => p.manifest.id === it.pluginId)?.manifest.contributes?.commands?.find((c) => c.id === it.command)?.title ?? it.text;
      await runCommandOnFiles(it.pluginId, it.command, title, [], null);
    }
  };
  return (
    <>
      {items.map((it) => {
        const from = plugins.find((p) => p.manifest.id === it.pluginId)?.manifest.name ?? 'A plugin';
        const tip = `${it.tip ? `${it.tip}\n` : ''}From ${from}`;
        const cls = `inline-flex items-center gap-1 h-[18px] px-1.5 rounded ${it.tone ? TONE_CLS[it.tone] : 'text-text-secondary'}`;
        return it.panel || it.command ? (
          <button key={`${it.pluginId}:${it.id}`} type="button" title={tip} onClick={() => void open(it)} className={`${cls} border-none bg-transparent cursor-pointer hover:bg-surface-hover text-[11px] font-inherit ${it.tone === 'error' ? 'bg-accent-red/15' : ''}`}>
            {it.icon && <PanelIcon name={it.icon} size={11} fallback={() => null} />}
            {it.text}
          </button>
        ) : (
          <span key={`${it.pluginId}:${it.id}`} title={tip} className={cls}>
            {it.icon && <PanelIcon name={it.icon} size={11} fallback={() => null} />}
            {it.text}
          </span>
        );
      })}
    </>
  );
}

/** "12 items · 3 selected (4.2 MB)" for the focused pane. */
function describeFolder(entries: RemoteEntry[], selected: Set<string>): string {
  const items = entries.filter((e) => e.path !== 'PARENT_DIR');
  const folders = items.filter((e) => e.entry_type === 'directory').length;
  const files = items.length - folders;
  const parts: string[] = [];
  if (folders) parts.push(`${folders} folder${folders !== 1 ? 's' : ''}`);
  if (files || !folders) parts.push(`${files} file${files !== 1 ? 's' : ''}`);
  let text = parts.join(', ');
  if (selected.size > 0) {
    const picked = items.filter((e) => selected.has(e.path));
    const bytes = picked.reduce((sum, e) => sum + (e.entry_type === 'directory' ? 0 : e.size || 0), 0);
    text += ` · ${selected.size} selected`;
    if (bytes > 0) text += ` (${formatBytes(bytes)})`;
  }
  return text;
}

export function StatusBar() {
  const transfers = useTransferStore((s) => s.transfers);
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const activePane = useFileSystemStore((s) => s.activePane);
  const localEntries = useFileSystemStore((s) => s.localEntries);
  const remoteEntries = useFileSystemStore((s) => s.remoteEntries);
  const selectedLocal = useFileSystemStore((s) => s.selectedLocalPaths);
  const selectedRemote = useFileSystemStore((s) => s.selectedRemotePaths);

  const activeTransfers = Array.from(transfers.values());
  const totalSpeed = activeTransfers.reduce((sum, t) => sum + t.speed_bps, 0);

  // A plugin page, workflow or guide in front shows no folder to count.
  const noFiles = useFileSystemStore((s) => toolInFront(s));
  const showRemote = activePane === 'remote' && !!activeConnection;
  // The focused pane; the left one when the right pane is not connected.
  const folderInfo = noFiles
    ? ''
    : showRemote
      ? describeFolder(remoteEntries, selectedRemote)
      : describeFolder(localEntries, selectedLocal);

  return (
    <div className="flex items-center justify-between gap-4 px-3 h-6 bg-surface-1 border-t border-border text-[11px] text-text-muted select-none">
      <div className="flex items-center gap-3 min-w-0">
        <span className="truncate">{folderInfo || 'Ready'}</span>
        {activeTransfers.length > 0 && (
          <span className="flex items-center gap-1.5 shrink-0 text-text-secondary">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-accent-cyan animate-pulse" />
            {activeTransfers.length} transfer{activeTransfers.length !== 1 ? 's' : ''} · {formatSpeed(totalSpeed)}
          </span>
        )}
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <PluginStatusItems />
        <ExternalEditsIndicator />
        {activeConnection ? (
          <span className="flex items-center gap-1.5 text-text-secondary">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-accent-green" />
            {activeConnection.host}
            {activeConnection.route && (
              <span
                className="inline-flex items-center gap-1 px-1.5 rounded bg-violet-500/15 text-violet-300 text-[10.5px] font-semibold"
                title={`This connection goes through ${activeConnection.route}: servers see its address, not yours`}
              >
                <Waypoints size={10} aria-hidden /> via {activeConnection.route}
              </span>
            )}
          </span>
        ) : (
          <span>Not connected</span>
        )}
        <span>v{__APP_VERSION__}</span>
      </div>
    </div>
  );
}
