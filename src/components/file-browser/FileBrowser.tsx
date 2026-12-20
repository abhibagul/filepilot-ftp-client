import { useState, useEffect } from 'react';
import { RefreshCw, HardDrive, Server, Eye, Search, X, ChevronDown, Trash2, SlidersHorizontal, ArrowLeft, ArrowRight } from 'lucide-react';
import { canGo, goBack, goForward, useFolderHistory } from '../../lib/folderHistory';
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
import { Select } from '../ui/Select';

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

  const [activeConnections, setActiveConnections] = useState<any[]>([]);
  const [showConnDropdown, setShowConnDropdown] = useState(false);

  const currentConnId = icon === 'local' ? leftConnectionId : rightConnectionId;
  const binOn = useSafetyStore((s) => s.bin);
  const viewKey = viewKeyFor(icon === 'local' ? (leftConnectionId || 'local') : rightConnectionId);
  const showDotfiles = useViewPrefs((s) => !s.hideDotfiles.includes(viewKey));
  const visibleColumns = useViewPrefs((s) => s.columns[icon]);
  const unixPane = !(icon === 'local' && !leftConnectionId && navigator.userAgent.includes('Windows'));
  const [viewMenu, setViewMenu] = useState<{ x: number; y: number } | null>(null);

  const loadActiveConns = async () => {
    try {
      const status = await api.getConnectionStatus();
      setActiveConnections(status);
    } catch (_) {}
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

  const showPreview = icon === 'local' ? showLocalPreview : showRemotePreview;
  const setShowPreview = icon === 'local' ? setShowLocalPreview : setShowRemotePreview;

  const [drives, setDrives] = useState<string[]>([]);
  const [filterText, setFilterText] = useState('');

  const selectedEntry = selectedPaths.size === 1
    ? entries.find((e) => e.path === Array.from(selectedPaths)[0]) || null
    : null;

  useEffect(() => {
    // Clear filter on navigate
    setFilterText('');
  }, [path]);

  useEffect(() => {
    if (icon === 'local') {
      api.getSystemDrives()
        .then((sysDrives) => {
          setDrives(sysDrives);
        })
        .catch(console.error);
    }
  }, [icon]);

  useEffect(() => {
    loadActiveConns();
    const interval = setInterval(loadActiveConns, 3000);
    return () => clearInterval(interval);
  }, []);

  // Determine current drive (e.g. "C:\" from "C:\Users\...")
  const currentDrive = icon === 'local' && path.match(/^[a-zA-Z]:\\/)
    ? path.substring(0, 3)
    : drives[0] || 'C:\\';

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
            onClick={() => {
              setShowConnDropdown(!showConnDropdown);
              if (!showConnDropdown) {
                loadActiveConns();
              }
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

          {showConnDropdown && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowConnDropdown(false)} />
              <div className="absolute left-0 top-full mt-1.5 w-48 bg-surface-2 border border-border rounded-lg shadow-xl p-1 z-50 text-left text-[11px] animate-fade-in">
                <div className="px-2 py-1 text-[11px] uppercase tracking-wider text-text-muted font-bold border-b border-border/50 mb-1">
                  Switch Connection
                </div>
                
                <button
                  onClick={() => handleSelectConnection(null)}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-surface-hover text-text-primary font-semibold flex items-center gap-1.5 cursor-pointer border-none bg-transparent"
                >
                  <HardDrive size={10} className="text-accent-cyan" />
                  <span>Local Drive</span>
                </button>

                {activeConnections.map((c) => {
                  const isOppositeActive = icon === 'local' ? (rightConnectionId === c.connection_id) : (leftConnectionId === c.connection_id);
                  const isSelected = currentConnId === c.connection_id;

                  return (
                    <div key={c.connection_id} className="flex items-center gap-0.5 mt-0.5">
                    <button
                      disabled={isOppositeActive && !isSelected}
                      onClick={() => handleSelectConnection(c.connection_id, c.host)}
                      className={`flex-1 min-w-0 text-left px-2 py-1.5 rounded font-semibold flex items-center justify-between gap-1.5 border-none bg-transparent
                        ${isOppositeActive && !isSelected
                          ? 'text-text-muted cursor-not-allowed opacity-40'
                          : 'hover:bg-surface-hover text-text-primary cursor-pointer'
                        }`}
                      title={isOppositeActive ? `${c.host} (Active on opposite pane)` : `Switch to ${c.host}`}
                    >
                      <div className="flex items-center gap-1.5 truncate">
                        <Server size={10} className={isSelected ? 'text-brand-400' : 'text-text-secondary'} />
                        <span className="truncate">{c.host}</span>
                      </div>
                      {isOppositeActive && !isSelected ? (
                        <span className="text-[11px] text-red-400 font-bold uppercase shrink-0">In Use</span>
                      ) : (
                        <span className="text-[11px] bg-brand-500/10 text-brand-400 px-1 rounded uppercase font-mono shrink-0">
                          {c.protocol}
                        </span>
                      )}
                    </button>
                    {/* Close a connection that is no longer needed (switching
                        keeps the previous one open so you can switch back). */}
                    {!isOppositeActive && (
                      <button
                        type="button"
                        onClick={async (e) => {
                          e.stopPropagation();
                          await useConnectionStore.getState().disconnect(c.connection_id).catch(() => {});
                          loadActiveConns();
                        }}
                        title={`Disconnect ${c.host}`}
                        aria-label={`Disconnect ${c.host}`}
                        className="p-1 rounded text-text-muted hover:text-accent-red hover:bg-surface-hover border-none bg-transparent cursor-pointer shrink-0"
                      >
                        <X size={10} />
                      </button>
                    )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
          
        </div>

        {!(icon === 'remote' && !rightConnectionId) && (
          <>
        {/* Windows Drive Selector (Outside for local pane symmetry) */}
          {icon === 'local' && !leftConnectionId && drives.length > 1 && (
            <div className="relative shrink-0 flex items-center">
              <Select
                value={currentDrive}
                onChange={(v) => onNavigate(v)}
                size="sm"
                fullWidth={false}
                aria-label="Drive"
                options={drives.map((d) => ({ value: d, label: d.substring(0, 2) }))}
              />
            </div>
          )}
  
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
