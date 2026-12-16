import { createContext, useContext } from 'react';
import {
  FolderPlus, Trash2, Search, Link2, GitCompare, Globe,
  Terminal, RefreshCw, Upload, Download
} from 'lucide-react';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import * as api from '../../lib/tauri-api';
import { useModalStore } from '../../stores/modalStore';
import { productionWarning } from '../../lib/productionGuard';

/** True while the connection chip takes room on the right of the toolbar. */
const ChipShown = createContext(false);

export function Toolbar() {
  const {
    activePane,
    localPath,
    remotePath,
    localEntries,
    remoteEntries,
    selectedLocalPaths,
    selectedRemotePaths,
    refreshLocal,
    refreshRemote,
    createDirectory,
    deleteSelected,
    compareActive,
    synchronizedBrowsing,
    toggleCompareActive,
    toggleSynchronizedBrowsing,
    setSearchOpen,
    showMessageLog,
    showTransferPanel,
    toggleMessageLog,
    toggleTransferPanel,
  } = useFileSystemStore();

  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const disconnect = useConnectionStore((s) => s.disconnect);
  const leftConnectionId = useFileSystemStore((s) => s.leftConnectionId);
  const { confirm, prompt } = useModalStore();
  const notify = useToastStore.getState().addToast;

  const getFilename = (path: string) => path.split(/[/\\]/).pop() || '';

  /** Connection behind a pane: the left pane may be local or a server. */
  const paneConnId = (pane: 'local' | 'remote') =>
    pane === 'local' ? (leftConnectionId || 'local') : (activeConnection?.connection_id || '');

  const handleRefresh = () => {
    if (activePane === 'local') {
      refreshLocal();
    } else if (activeConnection) {
      refreshRemote(activeConnection.connection_id);
    }
  };

  // DualPaneView owns transfers: it resolves name conflicts and queues the
  // work for later when offline.
  const queueTransfer = (isUpload: boolean) => {
    if (!activeConnection) return;
    const paths = isUpload ? selectedLocalPaths : selectedRemotePaths;
    const entries = isUpload ? localEntries : remoteEntries;
    const files = Array.from(paths).map((p) => ({
      name: getFilename(p),
      path: p,
      size: entries.find((e) => e.path === p)?.size || 0,
    }));
    if (files.length === 0) return;
    window.dispatchEvent(new CustomEvent('trigger-transfer-queue', { detail: { isUpload, files } }));
  };

  const handleNewFolder = async () => {
    const connId = paneConnId(activePane);
    if (!connId) return;
    const name = await prompt('New Folder', 'Enter new folder name:');
    if (!name) return;
    try {
      await createDirectory(connId, name);
    } catch (err) {
      notify('Failed to create folder: ' + err, 'error', 8000);
    }
  };

  const handleFetchUrl = async () => {
    const connId = paneConnId(activePane);
    if (!connId) {
      notify('Connect the active pane to a server first.', 'warning');
      return;
    }
    const url = await prompt('Direct URL Download', 'Enter Web URL to download directly into current active directory:');
    if (!url) return;

    const isLeft = activePane === 'local';
    const destPath = isLeft ? localPath : remotePath;

    try {
      notify(`Downloading ${url}…`, 'info', 3000);
      await api.downloadUrlToPath(url, connId === 'local' ? null : connId, destPath);
      notify('Download complete.', 'success');
      if (isLeft) refreshLocal();
      else refreshRemote(connId);
    } catch (err) {
      notify('Failed to download URL: ' + err, 'error', 10000);
    }
  };

  const handleDelete = async () => {
    const paths = activePane === 'local' ? selectedLocalPaths : selectedRemotePaths;
    const connId = paneConnId(activePane);
    if (paths.size === 0 || !connId) return;

    const warning = productionWarning(connId);
    const confirmMsg = `Are you sure you want to delete ${paths.size} item(s)?${warning}`;
    if (!await confirm('Delete Confirmation', confirmMsg, warning ? { danger: true, confirmLabel: 'Delete' } : undefined)) return;

    try {
      await deleteSelected(connId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed: ' + err, 'error', 10000);
    }
  };

  return (
    <ChipShown.Provider value={!!activeConnection}>
    <div className="@container h-11 bg-surface-2 flex items-center px-3 gap-1 shrink-0 select-none text-xs text-text-primary border-b border-border relative z-50">
      <ToolbarButton
        icon={RefreshCw}
        label="Refresh"
        onClick={handleRefresh}
      />
      <ToolbarButton icon={Search} label="Search Files" secondary onClick={() => setSearchOpen(true)} />
      <ToolbarButton icon={Globe} label="Fetch URL" secondary onClick={handleFetchUrl} />

      <ToolbarButton
        icon={Terminal}
        label="Console"
        active={showMessageLog || showTransferPanel}
        onClick={() => {
          const isOpen = showMessageLog || showTransferPanel;
          if (isOpen) {
            if (showMessageLog) toggleMessageLog();
            if (showTransferPanel) toggleTransferPanel();
          } else {
            toggleTransferPanel();
          }
        }}
      />

      <div className="w-px h-4 bg-border mx-1" />

      <ToolbarButton
        icon={GitCompare}
        label="Compare Folders" secondary
        active={compareActive}
        onClick={toggleCompareActive}
      />
      <ToolbarButton
        icon={Link2}
        label="Synchronized Browsing" secondary
        active={synchronizedBrowsing}
        onClick={toggleSynchronizedBrowsing}
      />

      <div className="w-px h-4 bg-border mx-1" />

      <ToolbarButton
        icon={Upload}
        label="Upload"
        onClick={() => queueTransfer(true)}
        disabled={!activeConnection || selectedLocalPaths.size === 0}
      />
      <ToolbarButton
        icon={Download}
        label="Download"
        onClick={() => queueTransfer(false)}
        disabled={!activeConnection || selectedRemotePaths.size === 0}
      />

      <div className="w-px h-4 bg-border mx-1" />

      <ToolbarButton
        icon={FolderPlus}
        label="New Folder"
        onClick={handleNewFolder}
        disabled={!activeConnection && activePane === 'remote'}
      />
      <ToolbarButton
        icon={Trash2}
        label="Delete"
        variant="danger"
        onClick={handleDelete}
        disabled={activePane === 'local' ? selectedLocalPaths.size === 0 : selectedRemotePaths.size === 0}
      />

      <div className="flex-1" />

      {/* Connection indicator */}
      {activeConnection && (
        <div
          className="flex items-center gap-2.5 px-3 py-1 rounded-full bg-surface-2 border border-brand-500 shadow-[0_0_8px_rgba(0,184,87,0.25)] animate-fade-in min-w-0 select-none"
          title={`${activeConnection.protocol}://${activeConnection.host}`}
        >
          <div className="w-1.5 h-1.5 rounded-full bg-[#00b857] animate-pulse shadow-sm shadow-[#00b857]/50 shrink-0" />
          <span className="text-[11px] font-bold uppercase tracking-wider font-mono truncate min-w-0">
            <span className="hidden @4xl:inline">
              <span className="text-brand-400 font-extrabold">{activeConnection.protocol}</span>
              <span className="text-text-muted mx-1">://</span>
            </span>
            <span className="text-text-primary font-semibold">{activeConnection.host}</span>
          </span>
          <button
            type="button"
            onClick={async () => {
              if (await confirm('Disconnect', 'Disconnect from server?')) {
                disconnect();
              }
            }}
            className="shrink-0 text-[11px] font-bold text-white px-2.5 py-0.5 rounded bg-red-600 hover:bg-red-500 transition-all cursor-pointer ml-1.5 shadow-md shadow-red-600/15 active:scale-95 border-none"
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
    </ChipShown.Provider>
  );
}

function ToolbarButton({
  icon: Icon,
  label,
  onClick,
  variant,
  disabled,
  active,
  secondary,
}: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  label: string;
  onClick?: () => void;
  variant?: 'danger';
  disabled?: boolean;
  active?: boolean;
  /** Its label is hidden first when the toolbar is narrow (icon + tooltip). */
  secondary?: boolean;
}) {
  // Labels show only when the toolbar has room for them; the connection chip
  // needs about 250px of that room.
  const chip = useContext(ChipShown);
  const labelClass = secondary
    ? 'hidden @7xl:inline'
    : chip
      ? 'hidden @5xl:inline'
      : 'hidden @3xl:inline';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-transparent cursor-pointer whitespace-nowrap shrink-0
                  transition-all duration-100 active:scale-95
                  disabled:opacity-30 disabled:pointer-events-none disabled:active:scale-100
                  ${active
                    ? 'text-brand-500 bg-brand-500/10 border-brand-500/20'
                    : variant === 'danger'
                    ? 'text-text-secondary hover:text-accent-red hover:bg-surface-hover'
                    : 'text-text-secondary hover:text-text-primary hover:bg-surface-hover'
                  }`}
    >
      <Icon size={13} />
      <span className={labelClass}>{label}</span>
    </button>
  );
}
