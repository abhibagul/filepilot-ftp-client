import { createContext, useContext, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  FolderPlus, Trash2, Search, Link2, GitCompare, Globe,
  Terminal, RefreshCw, Upload, Download, Puzzle
} from 'lucide-react';
import { usePluginStore } from '../../stores/pluginStore';
import { commandPlaces } from '../../lib/pluginContributions';
import { CommandIcon, PluginMenuIcon, commandsFor, groupByPlugin } from '../plugins/PluginActions';
import { activeSelection, hereFolder, placeOf, runCommandOnFiles } from '../../lib/pluginCommands';
import { commandOn } from '../../lib/pluginContributions';
import { ContextMenu, type MenuItem } from './sidebar/ContextMenu';
import { useFileSystemStore, toolInFront } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import * as api from '../../lib/tauri-api';
import { useModalStore } from '../../stores/modalStore';
import { deleteSelection, transferSelection } from '../../lib/fileActions';

/** True while the connection chip takes room on the right of the toolbar. */
const ChipShown = createContext(false);

export function Toolbar() {
  const { activePane, localPath, remotePath, selectedLocalPaths, selectedRemotePaths, refreshLocal, refreshRemote, createDirectory, compareActive, synchronizedBrowsing, toggleCompareActive, toggleSynchronizedBrowsing, setSearchOpen, showMessageLog, showTransferPanel, toggleMessageLog, toggleTransferPanel } = useFileSystemStore(useShallow((s) => ({ activePane: s.activePane, localPath: s.localPath, remotePath: s.remotePath, selectedLocalPaths: s.selectedLocalPaths, selectedRemotePaths: s.selectedRemotePaths, refreshLocal: s.refreshLocal, refreshRemote: s.refreshRemote, createDirectory: s.createDirectory, compareActive: s.compareActive, synchronizedBrowsing: s.synchronizedBrowsing, toggleCompareActive: s.toggleCompareActive, toggleSynchronizedBrowsing: s.toggleSynchronizedBrowsing, setSearchOpen: s.setSearchOpen, showMessageLog: s.showMessageLog, showTransferPanel: s.showTransferPanel, toggleMessageLog: s.toggleMessageLog, toggleTransferPanel: s.toggleTransferPanel })));

  const activeConnection = useConnectionStore((s) => s.activeConnection);
  // A plugin page, workflow or guide in front: the file buttons have no
  // folder to act on (it would be the hidden one of that tab).
  const noFiles = useFileSystemStore((s) => toolInFront(s));
  const disconnect = useConnectionStore((s) => s.disconnect);
  const leftConnectionId = useFileSystemStore((s) => s.leftConnectionId);
  const { confirm, prompt } = useModalStore();
  const notify = useToastStore.getState().addToast;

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

  const queueTransfer = (isUpload: boolean) => {
    transferSelection(isUpload ? 'local' : 'remote');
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
      void useFileSystemStore.getState().refreshPlace(connId);
    } catch (err) {
      notify('Failed to download URL: ' + err, 'error', 10000);
    }
  };

  const handleDelete = () => deleteSelection(activePane);

  return (
    <ChipShown.Provider value={!!activeConnection}>
    <div
      role="toolbar"
      aria-label="File actions"
      data-region="Toolbar"
      className="@container h-11 bg-surface-2 flex items-center px-3 gap-1 shrink-0 select-none text-xs text-text-primary border-b border-border relative z-50"
    >
      <ToolbarButton
        icon={RefreshCw}
        label="Refresh"
        onClick={handleRefresh}
        disabled={noFiles}
      />
      <ToolbarButton icon={Search} label="Search Files" secondary onClick={() => setSearchOpen(true)} disabled={noFiles} />
      <ToolbarButton icon={Globe} label="Fetch URL" secondary onClick={handleFetchUrl} disabled={noFiles} />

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
        disabled={noFiles}
      />
      <ToolbarButton
        icon={Link2}
        label="Synchronized Browsing" secondary
        active={synchronizedBrowsing}
        onClick={toggleSynchronizedBrowsing}
        disabled={noFiles}
      />

      <div className="w-px h-4 bg-border mx-1" />

      <ToolbarButton
        icon={Upload}
        label="Upload"
        onClick={() => queueTransfer(true)}
        disabled={noFiles || !activeConnection || selectedLocalPaths.size === 0}
      />
      <ToolbarButton
        icon={Download}
        label="Download"
        onClick={() => queueTransfer(false)}
        disabled={noFiles || !activeConnection || selectedRemotePaths.size === 0}
      />

      <div className="w-px h-4 bg-border mx-1" />

      <ToolbarButton
        icon={FolderPlus}
        label="New Folder"
        onClick={handleNewFolder}
        disabled={noFiles || (!activeConnection && activePane === 'remote')}
      />
      <ToolbarButton
        icon={Trash2}
        label="Delete"
        variant="danger"
        onClick={handleDelete}
        disabled={noFiles || (activePane === 'local' ? selectedLocalPaths.size === 0 : selectedRemotePaths.size === 0)}
      />

      {!noFiles && <PluginCommandsMenu />}

      <div className="flex-1" />

      {/* Connection indicator: of the files tab in front. */}
      {activeConnection && !noFiles && (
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

/**
 * What plugins can do with the selected files: the button shows the plugin
 * (its icon and name) when one fits the selection, e.g. "Image tools" while
 * pictures are selected; its menu lists the commands, by plugin.
 */
function PluginCommandsMenu() {
  const all = usePluginStore((s) => s.registeredCommands);
  // Drawn again when the selection or the pane in front changes.
  useFileSystemStore((s) => (s.activePane === 'local' ? s.selectedLocalPaths : s.selectedRemotePaths));
  useFileSystemStore((s) => s.activePane);
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  // The menu closes on any click outside it, the button's too: that click
  // must not open it again.
  const closedAt = useRef(0);
  const offered = all.filter((c) => commandPlaces(c).includes('toolbar') || commandPlaces(c).includes('file-menu'));
  if (offered.length === 0) return null;
  const { files: selected, connectionId, pane } = activeSelection();
  const place = placeOf(connectionId);
  // Nothing selected: commands that work on the folder you are in ("here") still fit.
  const here = selected.length === 0;
  const files = here ? [hereFolder(pane)] : selected;
  const fitting = groupByPlugin(commandsFor(here ? all.filter((c) => c.here) : all, files, place));
  const one = fitting.length === 1 ? fitting[0] : null;
  const close = () => {
    closedAt.current = Date.now();
    setOpen(null);
  };

  const show = () => {
    const items: MenuItem[] = [];
    if (fitting.length) {
      for (const g of fitting) {
        if (fitting.length > 1) items.push({ kind: 'header', label: g.pluginName });
        for (const c of g.commands) {
          items.push({
            kind: 'item',
            label: c.title,
            icon: <CommandIcon cmd={c} />,
            hint: `${g.pluginName}: ${here ? `this folder (${files[0].name})` : files.length === 1 ? files[0].name : `${files.length} selected`}`,
            onSelect: () => void runCommandOnFiles(c.pluginId, c.id, c.title, files, connectionId, pane),
          });
        }
      }
    } else {
      // Nothing fits: what there is, and what it needs.
      items.push({ kind: 'header', label: !here ? 'Nothing here for these files' : 'Select files to use these' });
      for (const g of groupByPlugin(offered)) {
        for (const c of g.commands) {
          items.push({
            kind: 'item',
            label: `${g.pluginName}: ${c.title}`,
            icon: <PluginMenuIcon pluginId={g.pluginId} />,
            disabled: true,
            hint: !commandOn(c, place)
              ? `Only on ${(c.on ?? []).map((o) => (o === 'local' ? 'this computer' : o.toUpperCase())).join(', ')} connections`.replace('this computer connections', 'this computer')
              : c.files
                ? `For ${c.files}${c.folders ? ' and folders' : ''}`
                : c.folders
                  ? 'For files and folders'
                  : 'For any file',
            onSelect: () => {},
          });
        }
      }
    }
    const r = anchor.current?.getBoundingClientRect();
    setOpen({ x: r?.left ?? 0, y: (r?.bottom ?? 0) + 4, items });
  };
  const Mark = one ? ({ size = 13 }: { size?: number }) => <PluginMenuIcon pluginId={one.pluginId} size={size + 2} /> : Puzzle;

  return (
    <>
      <div className="w-px h-4 bg-border mx-1" />
      <span ref={anchor} className="inline-flex shrink-0">
        <ToolbarButton
          icon={Mark}
          label={one ? one.pluginName : 'Plugins'}
          secondary={!one}
          menu
          expanded={!!open}
          onClick={() => (open ? close() : Date.now() - closedAt.current > 300 && show())}
        />
      </span>
      {open && <ContextMenu x={open.x} y={open.y} items={open.items} onClose={close} />}
    </>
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
  menu,
  expanded,
}: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  label: string;
  onClick?: () => void;
  variant?: 'danger';
  disabled?: boolean;
  active?: boolean;
  /** Its label is hidden first when the toolbar is narrow (icon + tooltip). */
  secondary?: boolean;
  /** It opens a menu. */
  menu?: boolean;
  expanded?: boolean;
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
      aria-haspopup={menu ? 'menu' : undefined}
      aria-expanded={menu ? !!expanded : undefined}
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
