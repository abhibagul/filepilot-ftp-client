import { useState, useEffect, useMemo, useRef } from 'react';
import { FolderBars } from '../plugins/FolderViews';
import { createPortal } from 'react-dom';
import { formatBytes } from '../../lib/formatters';
import { useBookmarkStore } from '../../stores/bookmarkStore';
import { PlaceIcon } from './PlaceIcon';
import { useLocalPlaces, samePath } from '../../lib/localPlaces';
import { RefreshCw, HardDrive, Server, Eye, Search, X, Pin, Check, Usb, Network, Disc, ChevronDown, Trash2, SlidersHorizontal, ArrowLeft, ArrowRight, ArrowUp, Plus } from 'lucide-react';
import { canGo, goBack, goForward, goUp, parentOf, useFolderHistory } from '../../lib/folderHistory';
import { openBin } from './BinDialog';
import { useSafetyStore } from '../../lib/safety';
import { PathBar } from './PathBar';
import { NotConnected } from './NotConnected';
import { FileList, columnMenuItems } from './FileList';
import { ContextMenu } from '../layout/sidebar/ContextMenu';
import { useViewPrefs } from '../../lib/viewPrefs';
import { viewKeyFor } from '../../lib/viewKey';
import type { RemoteEntry } from '../../types/file';
import { useFileSystemStore } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { PreviewSidebar } from './PreviewSidebar';
import { PaneConnectionBanner } from './PaneConnectionBanner';
import * as api from '../../lib/tauri-api';

interface FileBrowserProps {
  title: string;
  icon: 'local' | 'remote';
  path: string;
  entries: RemoteEntry[];
  loading: boolean;
  error: string | null;
  selectedPaths: Set<string>;
  onNavigate: (path: string) => void;
  onOpen: (entry: RemoteEntry) => void;
  onRefresh: () => void;
}

export function FileBrowser({
  title: _title,
  icon,
  path,
  entries,
  loading,
  error,
  selectedPaths,
  onNavigate,
  onOpen,
  onRefresh,
}: FileBrowserProps) {
  const activePane = useFileSystemStore((s) => s.activePane);
  const setActivePane = useFileSystemStore((s) => s.setActivePane);
  const isFocused = activePane === icon;

  const activeConnection = useConnectionStore((s) => s.activeConnection);

  const leftConnectionId = useFileSystemStore((s) => s.leftConnectionId);
  const rightConnectionId = activeConnection?.connection_id || null;
  const setLeftConnectionId = useFileSystemStore((s) => s.setLeftConnectionId);
  const updateTabConnection = useFileSystemStore((s) => s.updateTabConnection);
  const navigateRemote = useFileSystemStore((s) => s.navigateRemote);

  // The open connections, from the app's own list (asking the backend every
  // few seconds sent an FTP server a NOOP each time and redrew the pane).
  const sessions = useConnectionStore((s) => s.sessions);
  const activeConnections = useMemo(() => Object.values(sessions).map((x) => x.info), [sessions]);
  const [showConnDropdown, setShowConnDropdown] = useState(false);

  const currentConnId = icon === 'local' ? leftConnectionId : rightConnectionId;
  const binOn = useSafetyStore((s) => s.bin);
  const viewKey = viewKeyFor(icon === 'local' ? (leftConnectionId || 'local') : rightConnectionId);
  const showDotfiles = useViewPrefs((s) => !s.hideDotfiles.includes(viewKey));
  const visibleColumns = useViewPrefs((s) => s.columns[icon]);
  const unixPane = !(icon === 'local' && !leftConnectionId && navigator.userAgent.includes('Windows'));
  const [viewMenu, setViewMenu] = useState<{ x: number; y: number } | null>(null);


  // The pane's menu opens under its button, drawn over the page.
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuPlace = (): React.CSSProperties => {
    const r = menuButtonRef.current?.getBoundingClientRect();
    if (!r) return { left: 0, top: 0 };
    const top = r.bottom + 6;
    return { left: Math.max(8, Math.min(r.left, window.innerWidth - 272)), top, maxHeight: Math.max(200, window.innerHeight - top - 12) };
  };
  useEffect(() => {
    if (!showConnDropdown) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setShowConnDropdown(false);
      }
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [showConnDropdown]);

  // The usual folders of this computer and the pinned ones, for the pane's menu.
  const places = useLocalPlaces();
  const localPins = useBookmarkStore((s) => s.pinnedItems).filter((p) => p.isLocal);
  /** Keep the folder this pane shows in the menu's Pinned list. */
  const pinHere = () => {
    const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
    useBookmarkStore.getState().pinItem(name, path, true, null, null);
  };
  /** Show a folder of this computer here (switching back from a server first). */
  const openLocal = async (to: string) => {
    setShowConnDropdown(false);
    if (useFileSystemStore.getState().leftConnectionId) await setLeftConnectionId(null);
    await useFileSystemStore.getState().navigateLocal(to);
  };

  const handleSelectConnection = async (connId: string | null, host?: string) => {
    setShowConnDropdown(false);
    if (icon === 'local') {
      await setLeftConnectionId(connId);
    } else {
      updateTabConnection(connId, host);
      if (connId) {
        await navigateRemote(connId, '.');
      }
    }
  };

  const showLocalPreview = useFileSystemStore((s) => s.showLocalPreview);
  const showRemotePreview = useFileSystemStore((s) => s.showRemotePreview);
  const setShowLocalPreview = useFileSystemStore((s) => s.setShowLocalPreview);
  const setShowRemotePreview = useFileSystemStore((s) => s.setShowRemotePreview);
  
  // Back and forward through the folders visited in this pane.
  const activeTabId = useFileSystemStore((s) => s.activeTabId);
  useFolderHistory((s) => s.rev);
  const history = canGo(activeTabId, icon);
  // The folder above (none at a drive or "/"): the Up button.
  const upTo = useFileSystemStore((s) => (s.activeTabId && (icon === 'local' ? s.localPath : s.remotePath) ? parentOf(icon) : null));

  const showPreview = icon === 'local' ? showLocalPreview : showRemotePreview;
  const setShowPreview = icon === 'local' ? setShowLocalPreview : setShowRemotePreview;

  // This computer's drives, for the pane's menu (looked up again each time it opens: USB sticks come and go).
  const [drives, setDrives] = useState<api.DriveInfo[]>([]);
  const [filterText, setFilterText] = useState('');

  const selectedEntry = selectedPaths.size === 1
    ? entries.find((e) => e.path === Array.from(selectedPaths)[0]) || null
    : null;

  useEffect(() => {
    // Clear filter on navigate
    setFilterText('');
  }, [path]);

  useEffect(() => {
    if (icon === 'local' && showConnDropdown) api.driveDetails().then(setDrives).catch(() => {});
  }, [icon, showConnDropdown]);

  return (
    <div
      onClick={() => setActivePane(icon)}
      onFocusCapture={() => {
        if (!isFocused) setActivePane(icon);
      }}
      role="region"
      aria-label={icon === 'local' ? 'Left pane' : 'Right pane'}
      data-region={icon === 'local' ? 'Left file list' : 'Right file list'}
      data-pane={icon}
      data-focused={isFocused ? 'true' : undefined}
      className="@container flex flex-col h-full bg-surface-1 overflow-hidden transition-colors duration-150"
    >
      {/* Header */}
      <div className={`flex flex-wrap @lg:flex-nowrap items-center gap-1.5 px-2 py-1.5 border-b shrink-0 relative transition-colors duration-150 ${
        isFocused ? 'bg-surface-2 border-brand-500/60' : 'bg-surface-2 border-border'
      }`}>
        {/* The focused pane shows by its header's green bottom line: a line across the
            top would cut the front tab off from the pane it runs into. */}
        <div className="flex items-center gap-1.5 shrink-0 relative">
          <button
            ref={menuButtonRef}
            aria-haspopup="menu"
            aria-expanded={showConnDropdown}
            onClick={() => {
              setShowConnDropdown(!showConnDropdown);
            }}
            className="flex items-center gap-1.5 h-7 px-2 rounded-md bg-surface-1/60 hover:bg-surface-hover border border-border hover:border-brand-500/40 text-text-primary text-[11px] font-semibold cursor-pointer transition-all"
          >
            {currentConnId ? (
              <>
                <Server size={11} className="text-brand-400" />
                <span className="max-w-[100px] truncate text-text-primary">
                  {activeConnections.find(c => c.connection_id === currentConnId)?.host || 'Remote Site'}
                </span>
              </>
            ) : (
              <>
                <HardDrive size={11} className={isFocused ? 'text-brand-400' : 'text-accent-cyan'} />
                <span className="text-text-primary">{icon === 'remote' ? 'Not connected' : 'This computer'}</span>
              </>
            )}
            <ChevronDown size={8} className="text-text-secondary shrink-0" />
          </button>

          {showConnDropdown && createPortal(
            <>
              <div className="fixed inset-0 z-[140]" onClick={() => setShowConnDropdown(false)} />
              <div
                role="menu"
                aria-label="Show in this pane"
                // Over everything (the bottom panel must not cut it), as tall as the window allows.
                style={menuPlace()}
                className={`fixed ${icon === 'local' ? 'w-60' : 'w-64'} overflow-y-auto bg-surface-1 border border-border rounded-lg shadow-xl p-1 z-[150] text-left text-[11.5px]`}
              >
                {icon === 'local' && (
                  <>
                    <MenuHeading>Folders</MenuHeading>
                    <div className="grid grid-cols-2 gap-0.5 pb-0.5">
                      {places.map((pl) => (
                        <PlaceTile
                          key={pl.id}
                          icon={<PlaceIcon id={pl.id} size={13} />}
                          label={pl.label}
                          title={pl.path}
                          current={!leftConnectionId && samePath(path, pl.path)}
                          onClick={() => void openLocal(pl.path)}
                        />
                      ))}
                    </div>
                    {places.length === 0 && (
                      <PlaceRow icon={<HardDrive size={13} />} label="This computer" current={!leftConnectionId} onClick={() => void handleSelectConnection(null)} />
                    )}
                    {drives.length > 0 && <MenuHeading>Drives</MenuHeading>}
                    {drives.map((d) => (
                      <DriveRow
                        key={d.path}
                        drive={d}
                        current={!leftConnectionId && path.toLowerCase().startsWith(d.path.toLowerCase()) && (d.path !== '/' || !drives.some((o) => o.path !== '/' && path.startsWith(o.path)))}
                        onClick={() => void openLocal(d.path)}
                      />
                    ))}
                    <MenuHeading>Pinned</MenuHeading>
                    {localPins.map((pin) => (
                      <PlaceRow
                        key={pin.id}
                        icon={<Pin size={13} />}
                        label={pin.name}
                        title={pin.path}
                        current={!leftConnectionId && samePath(path, pin.path)}
                        onClick={() => void openLocal(pin.path)}
                        onRemove={() => useBookmarkStore.getState().unpinItem(pin.id)}
                      />
                    ))}
                    {!leftConnectionId && path && !localPins.some((p) => samePath(p.path, path)) && (
                      <PlaceRow icon={<Plus size={13} />} label="Pin this folder" title={path} muted onClick={pinHere} />
                    )}
                  </>
                )}

                {/* The left pane is for this computer here (a server can still be put there from the command palette). */}
                {icon === 'remote' && <MenuHeading>Show in this pane</MenuHeading>}
                {icon === 'remote' && activeConnections.length === 0 && (
                  <p className="px-2.5 py-2 text-[11.5px] text-text-muted">No server is connected.</p>
                )}
                {(icon === 'remote' ? activeConnections : []).map((c) => {
                  const isOppositeActive = icon === 'local' ? (rightConnectionId === c.connection_id) : (leftConnectionId === c.connection_id);
                  const isSelected = currentConnId === c.connection_id;
                  const blocked = isOppositeActive && !isSelected;
                  return (
                    <div key={c.connection_id} className="group flex items-center gap-0.5">
                      <button
                        type="button"
                        role="menuitem"
                        disabled={blocked}
                        onClick={() => handleSelectConnection(c.connection_id, c.host)}
                        className={`flex-1 min-w-0 text-left h-7 px-2 rounded-md flex items-center gap-1.5 border-none bg-transparent ${
                          blocked ? 'text-text-muted cursor-not-allowed opacity-50' : `cursor-pointer hover:bg-surface-hover ${isSelected ? 'text-text-primary font-semibold' : 'text-text-primary'}`
                        }`}
                        title={blocked ? `${c.host} is shown in the other pane` : `Show ${c.host} here`}
                      >
                        <Server size={13} className={isSelected ? 'text-brand-500' : 'text-text-muted'} />
                        <span className="truncate flex-1">{c.host}</span>
                        <span className="text-[10.5px] text-text-muted uppercase shrink-0">{blocked ? 'other pane' : c.protocol}</span>
                        {isSelected && <Check size={13} className="text-brand-500 shrink-0" />}
                      </button>
                      {/* Close a connection that is no longer needed (switching
                          keeps the previous one open so you can switch back). */}
                      {!isOppositeActive && (
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            await useConnectionStore.getState().disconnect(c.connection_id).catch(() => {});
                          }}
                          title={`Disconnect ${c.host}`}
                          aria-label={`Disconnect ${c.host}`}
                          className="w-7 h-7 rounded-md inline-flex items-center justify-center text-text-muted hover:text-accent-red hover:bg-surface-hover border-none bg-transparent cursor-pointer shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>,
            document.body
          )}
          
        </div>

        {!(icon === 'remote' && !rightConnectionId) && (
          <>
  
          {/* Path and filter. In a narrow pane they get a row of their own. */}
          <div className="order-last basis-full @lg:order-none @lg:basis-auto flex-1 min-w-0 flex items-center gap-1.5">
            <div className="flex items-center shrink-0">
              <button
                type="button"
                onClick={() => void goBack(icon)}
                disabled={!history.back}
                aria-label="Back"
                title="Back (Alt+←)"
                className="w-6 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer disabled:opacity-30 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <ArrowLeft size={13} />
              </button>
              <button
                type="button"
                onClick={() => void goForward(icon)}
                disabled={!history.forward}
                aria-label="Forward"
                title="Forward (Alt+→)"
                className="w-6 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer disabled:opacity-30 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <ArrowRight size={13} />
              </button>
              <button
                type="button"
                onClick={() => void goUp(icon)}
                disabled={!upTo}
                aria-label="Up one folder"
                title={upTo ? `Up to ${upTo} (Alt+↑)` : 'Already at the top'}
                className="w-6 h-7 rounded-md flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-hover border-none bg-transparent cursor-pointer disabled:opacity-30 disabled:cursor-default disabled:hover:bg-transparent"
              >
                <ArrowUp size={13} />
              </button>
            </div>
            <PathBar path={path} onNavigate={onNavigate} placeholder={icon === 'local' ? 'Local path' : 'Remote path'} />
          <div className="w-24 @lg:w-28 @3xl:w-40 h-7 flex items-center gap-1.5 bg-surface-1/60 border border-border rounded-md px-2 focus-within:border-brand-500/60 shrink-0">
            <Search size={11} className="text-text-muted shrink-0" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter"
              aria-label="Filter files in this folder"
              className="flex-1 min-w-0 bg-transparent border-none text-text-primary text-xs focus:outline-none"
            />
            {filterText && (
              <button aria-label="Clear filter" title="Clear filter"
                onClick={() => setFilterText('')}
                className="text-[11px] text-text-muted hover:text-accent-red font-bold cursor-pointer border-none bg-transparent flex items-center"
              >
                <X size={10} />
              </button>
            )}
          </div>
          </div>
          </>
        )}
        <div className="flex-1 @lg:hidden" />
        {icon === 'remote' && !rightConnectionId && <div className="hidden @lg:block flex-1" />}

        <button
          onClick={() => setShowPreview(!showPreview)}
          disabled={!selectedEntry}
          className={`p-1 rounded hover:bg-surface-3 transition-colors duration-100 shrink-0 border-none bg-transparent cursor-pointer mr-1
                     ${showPreview && selectedEntry ? 'text-brand-400 bg-brand-600/10' : 'text-text-muted hover:text-text-primary disabled:opacity-30 disabled:pointer-events-none'}`}
          title="Preview (Ctrl+Alt+P)"
          aria-label="Preview"
          aria-pressed={showPreview && !!selectedEntry}
        >
          <Eye size={12} />
        </button>

        {/* View: hidden files and columns */}
        {!(icon === 'remote' && !rightConnectionId) && (
          <button
            type="button"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setViewMenu({ x: r.left, y: r.bottom + 4 });
            }}
            className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors duration-100 shrink-0 border-none bg-transparent cursor-pointer mr-1"
            title="View: hidden files and columns"
            aria-label="View options"
            aria-haspopup="menu"
          >
            <SlidersHorizontal size={12} />
          </button>
        )}
        {viewMenu && (
          <ContextMenu
            x={viewMenu.x}
            y={viewMenu.y}
            onClose={() => setViewMenu(null)}
            items={[
              {
                kind: 'item',
                label: 'Show hidden files',
                checked: showDotfiles,
                hint: 'Names starting with a dot, such as .htaccess and .env. Remembered for this connection.',
                onSelect: () => useViewPrefs.getState().setShowDotfiles(viewKey, !showDotfiles),
              },
              { kind: 'separator' },
              ...columnMenuItems(icon, visibleColumns, unixPane),
            ]}
          />
        )}

        {/* This server's bin: what was deleted here, to put back */}
        {binOn && currentConnId && (
          <button
            type="button"
            onClick={() => openBin(currentConnId)}
            className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors duration-100 shrink-0 border-none bg-transparent cursor-pointer mr-1"
            title="Bin: put back deleted files"
            aria-label="Open this server's bin"
          >
            <Trash2 size={12} />
          </button>
        )}

        <button
          onClick={onRefresh}
          className="p-1 rounded hover:bg-surface-3 text-text-muted hover:text-text-primary
                     transition-colors duration-100 shrink-0 border-none bg-transparent cursor-pointer"
          title="Refresh"
        >
          <RefreshCw size={12} />
        </button>
      </div>

      {(() => {
        const profiles = useConnectionStore.getState().profiles;
        const activeProfileId = useConnectionStore.getState().activeProfileId;
        const activeProfile = icon === 'remote' ? profiles.find(p => p.id === activeProfileId) : null;
        const isLegalHold = activeProfile?.options?.legal_hold === 'true';
        const isFreezeWrites = activeProfile?.options?.legal_hold_freeze_writes === 'true';

        if (!isLegalHold) return null;

        return (
          <div className={`px-4 py-2 border-b text-[11px] font-semibold flex items-center justify-between text-left shrink-0 transition-all duration-300
                           ${isFreezeWrites 
                             ? 'bg-accent-red/10 border-accent-red/25 text-accent-red animate-pulse'
                             : 'bg-brand-500/10 border-brand-500/25 text-brand-400'}`}>
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${isFreezeWrites ? 'bg-accent-red animate-ping' : 'bg-brand-400'}`} />
              <span>
                {isFreezeWrites 
                  ? '⚠️ LEGAL HOLD ENABLED (Writes Frozen): All file uploads, deletions, renames, and permissions modifications are blocked.'
                  : '⚖️ LEGAL HOLD ACTIVE: Data in this group is protected. Deletion and modification actions are tracked under preservation hold.'}
              </span>
            </div>
          </div>
        );
      })()}

      <PaneConnectionBanner connectionId={currentConnId} />

      {/* Plugins' bars for this folder (e.g. Git: branch, last commit, History) */}
      <FolderBars pane={icon} />

      {/* File list & Preview sidebar */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {icon === 'remote' && !rightConnectionId ? (
          <NotConnected />
        ) : (
        <div className="flex-1 flex flex-col min-h-0 min-w-0">
          <FileList
            pane={icon}
            entries={entries}
            loading={loading}
            error={error}
            selectedPaths={selectedPaths}
            onOpen={onOpen}
            filterText={filterText}
          />
        </div>
        )}
        {showPreview && selectedEntry && (
          <PreviewSidebar
            entry={selectedEntry}
            connectionId={icon === 'local' ? (leftConnectionId || 'local') : (activeConnection?.connection_id || '')}
            onClose={() => setShowPreview(false)}
          />
        )}
      </div>
    </div>
  );
}

function MenuHeading({ children }: { children: React.ReactNode }) {
  return <div className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold text-text-muted first:pt-0.5">{children}</div>;
}

function PlaceRow({ icon, label, title, current, muted, onClick, onRemove }: {
  icon: React.ReactNode;
  label: string;
  title?: string;
  current?: boolean;
  muted?: boolean;
  onClick: () => void;
  /** Shows an × at the end of the row (a pinned folder: unpin it). */
  onRemove?: () => void;
}) {
  const row = (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      title={title}
      className={`${onRemove ? 'flex-1 min-w-0' : 'w-full'} h-7 px-2 rounded-md flex items-center gap-1.5 text-left border-none bg-transparent cursor-pointer hover:bg-surface-hover ${
        current ? 'text-text-primary font-semibold' : muted ? 'text-text-secondary' : 'text-text-primary'
      }`}
    >
      <span className={current ? 'text-brand-500' : 'text-text-muted'}>{icon}</span>
      <span className="truncate flex-1">{label}</span>
      {current && <Check size={13} className="text-brand-500 shrink-0" />}
    </button>
  );
  if (!onRemove) return row;
  return (
    <div className="group flex items-center gap-0.5">
      {row}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        title={`Unpin ${label}`}
        aria-label={`Unpin ${label}`}
        className="w-7 h-7 rounded-md inline-flex items-center justify-center text-text-muted hover:text-accent-red hover:bg-surface-hover border-none bg-transparent cursor-pointer shrink-0 opacity-0 group-hover:opacity-100 focus:opacity-100"
      >
        <X size={12} />
      </button>
    </div>
  );
}

/** A usual folder as a tile in the menu's grid. */
function PlaceTile({ icon, label, title, current, onClick }: { icon: React.ReactNode; label: string; title?: string; current?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      title={title}
      aria-current={current ? 'location' : undefined}
      className={`h-7 px-2 rounded-md flex items-center gap-1.5 text-left border cursor-pointer text-[11.5px] ${
        current ? 'bg-brand-500/10 border-brand-500/40 text-text-primary font-semibold' : 'bg-transparent border-transparent hover:bg-surface-hover text-text-primary'
      }`}
    >
      <span className={current ? 'text-brand-500' : 'text-text-muted'}>{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  );
}

/** A drive: its name, and how full it is. */
function DriveRow({ drive, current, onClick }: { drive: api.DriveInfo; current?: boolean; onClick: () => void }) {
  const Icon = drive.kind === 'removable' ? Usb : drive.kind === 'network' ? Network : drive.kind === 'cdrom' ? Disc : HardDrive;
  const used = drive.total && drive.free != null ? 1 - drive.free / drive.total : null;
  const tone = used == null ? '' : used > 0.95 ? 'bg-accent-red' : used > 0.85 ? 'bg-amber-500' : 'bg-brand-500';
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      title={drive.path}
      aria-current={current ? 'location' : undefined}
      className="w-full px-2 py-1 rounded-md flex items-center gap-2 text-left border-none bg-transparent cursor-pointer hover:bg-surface-hover"
    >
      <Icon size={13} className={current ? 'text-brand-500 shrink-0' : 'text-text-muted shrink-0'} />
      <span className="flex-1 min-w-0">
        <span className="flex items-baseline gap-2">
          <span className={`truncate text-[11.5px] text-text-primary ${current ? 'font-semibold' : ''}`}>{drive.label}</span>
          {used != null && <span className="ml-auto shrink-0 text-[10px] text-text-muted tabular-nums">{formatBytes(drive.free)} free</span>}
        </span>
        {used != null && (
          <span className="block h-[3px] mt-1 rounded-full bg-surface-3 overflow-hidden" title={`${formatBytes(drive.free)} free of ${formatBytes(drive.total)}`}>
            <span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.max(2, Math.round(used * 100))}%` }} />
          </span>
        )}
      </span>
      {current && <Check size={13} className="text-brand-500 shrink-0" />}
    </button>
  );
}
