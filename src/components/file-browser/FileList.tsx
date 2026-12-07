import { useRef, useState, useEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Loader2, FolderOpen, FolderPlus, FilePlus, RefreshCw, Info } from 'lucide-react';
import type { RemoteEntry } from '../../types/file';
import { FileRow } from './FileRow';
import { BatchRenameModal } from './BatchRenameModal';
import { PropertiesModal } from './PropertiesModal';
import { useFileSystemStore, joinPath } from '../../stores/fileSystemStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { captureDrop, isOsFileDrag, stageDrop } from '../../lib/osDrop';
import { useModalStore } from '../../stores/modalStore';
import * as api from '../../lib/tauri-api';

interface FileListProps {
  pane: 'local' | 'remote';
  entries: RemoteEntry[];
  loading: boolean;
  error: string | null;
  selectedPaths: Set<string>;
  onOpen: (entry: RemoteEntry) => void;
  filterText?: string;
}

export function FileList({
  pane,
  entries,
  loading,
  error,
  selectedPaths,
  onOpen,
  filterText = '',
}: FileListProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const { localPath, remotePath, compareActive, draggedItem, setDraggedItem, leftConnectionId } = useFileSystemStore();
  // Local Windows permissions are just read-only or not ("drw-" on every
  // row): the column only matters for servers and Unix systems.
  const showPerms = !(pane === 'local' && !leftConnectionId && navigator.userAgent.includes('Windows'));
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const opposingEntries = useFileSystemStore((s) => pane === 'local' ? s.remoteEntries : s.localEntries);

  const [renamePaths, setRenamePaths] = useState<string[]>([]);
  const [paneMenuOpen, setPaneMenuOpen] = useState(false);
  const [paneMenuPos, setPaneMenuPos] = useState<{ x: number; y: number } | null>(null);
  const { prompt } = useModalStore();
  const paneMenuRef = useRef<HTMLDivElement>(null);
  const [isPropertiesOpen, setIsPropertiesOpen] = useState(false);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (paneMenuRef.current && !paneMenuRef.current.contains(event.target as Node)) {
        setPaneMenuOpen(false);
      }
    }
    if (paneMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [paneMenuOpen]);

  const handlePaneContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setPaneMenuPos({ x: e.clientX, y: e.clientY });
    setPaneMenuOpen(true);
  };

  const handleNewFolder = async () => {
    setPaneMenuOpen(false);
    const name = await prompt('New Folder', 'Enter folder name:');
    if (!name) return;
    const connId = pane === 'local' ? (leftConnectionId || 'local') : (activeConnection?.connection_id || '');
    if (!connId) return;
    try {
      const createDirectory = useFileSystemStore.getState().createDirectory;
      await createDirectory(connId, name);
    } catch (err: any) {
      useToastStore.getState().addToast('Failed to create folder: ' + err, 'error', 6000);
    }
  };

  const handleNewFile = async () => {
    setPaneMenuOpen(false);
    const name = await prompt('New File', 'Enter file name:');
    if (!name) return;
    const connId = pane === 'local' ? (leftConnectionId || 'local') : (activeConnection?.connection_id || '');
    if (!connId) return;
    try {
      const createFile = useFileSystemStore.getState().createFile;
      await createFile(connId, name);
    } catch (err: any) {
      useToastStore.getState().addToast('Failed to create file: ' + err, 'error', 6000);
    }
  };

  const handleRefresh = async () => {
    setPaneMenuOpen(false);
    if (pane === 'local') {
      const refreshLocal = useFileSystemStore.getState().refreshLocal;
      await refreshLocal();
    } else {
      const refreshRemote = useFileSystemStore.getState().refreshRemote;
      const connId = activeConnection?.connection_id;
      if (connId) {
        await refreshRemote(connId);
      }
    }
  };

  const handleProperties = () => {
    setPaneMenuOpen(false);
    setIsPropertiesOpen(true);
  };
  const dragCounter = useRef(0);
  const [sortColumn, setSortColumn] = useState<'name' | 'size' | 'modified' | 'perms'>('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

  // Marquee selection states
  const [isSelecting, setIsSelecting] = useState(false);
  const [startPos, setStartPos] = useState<{ x: number; y: number } | null>(null);
  const [currentPos, setCurrentPos] = useState<{ x: number; y: number } | null>(null);
  const lastSelectedIndexRef = useRef<number | null>(null);
  // Selection when a Ctrl+drag started: the rectangle adds to it, and rows it
  // leaves again drop out.
  const marqueeBaseRef = useRef<Set<string>>(new Set());

  // A new listing invalidates the shift-click anchor.
  useEffect(() => {
    lastSelectedIndexRef.current = null;
  }, [entries]);

  useEffect(() => {
    if (isSelecting) {
      const handleMouseUp = () => {
        setIsSelecting(false);
        setStartPos(null);
        setCurrentPos(null);
      };
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [isSelecting]);

  const handleSelect = (clickedEntry: RemoteEntry, clickedIndex: number, e: React.MouseEvent) => {
    const isLocal = pane === 'local';
    const store = useFileSystemStore.getState();
    const selectPaths = isLocal ? store.selectLocalPaths : store.selectRemotePaths;
    const selectSingle = isLocal ? store.selectLocal : store.selectRemote;

    if (e.shiftKey && lastSelectedIndexRef.current !== null) {
      const start = Math.min(lastSelectedIndexRef.current, clickedIndex);
      const end = Math.max(lastSelectedIndexRef.current, clickedIndex);
      
      const pathsToSelect: string[] = [];
      for (let i = start; i <= end; i++) {
        const item = displayEntries[i];
        if (item && item.path !== 'PARENT_DIR') {
          pathsToSelect.push(item.path);
        }
      }
      
      selectPaths(pathsToSelect, !e.ctrlKey && !e.metaKey);
    } else {
      selectSingle(clickedEntry.path, e.ctrlKey || e.metaKey);
      lastSelectedIndexRef.current = clickedIndex;
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return; // Left click only
    
    const target = e.target as HTMLElement;
    if (target.closest('.draggable-row') || target.closest('button') || target.closest('input') || target.closest('select')) {
      return;
    }

    e.preventDefault();
    setIsSelecting(true);
    
    const rect = parentRef.current?.getBoundingClientRect();
    if (!rect || !parentRef.current) return;
    
    const scrollLeft = parentRef.current.scrollLeft;
    const scrollTop = parentRef.current.scrollTop;
    
    const startX = e.clientX - rect.left + scrollLeft;
    const startY = e.clientY - rect.top + scrollTop;
    
    setStartPos({ x: startX, y: startY });
    setCurrentPos({ x: startX, y: startY });
    
    if (!e.ctrlKey && !e.metaKey) {
      marqueeBaseRef.current = new Set();
      if (pane === 'local') {
        useFileSystemStore.getState().clearLocalSelection();
      } else {
        useFileSystemStore.getState().clearRemoteSelection();
      }
    } else {
      const store = useFileSystemStore.getState();
      marqueeBaseRef.current = new Set(pane === 'local' ? store.selectedLocalPaths : store.selectedRemotePaths);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isSelecting || !startPos || !parentRef.current) return;
    
    const rect = parentRef.current.getBoundingClientRect();
    const scrollLeft = parentRef.current.scrollLeft;
    const scrollTop = parentRef.current.scrollTop;
    
    const currentX = e.clientX - rect.left + scrollLeft;
    const currentY = e.clientY - rect.top + scrollTop;
    
    setCurrentPos({ x: currentX, y: currentY });

    const x1 = Math.min(startPos.x - scrollLeft + rect.left, currentX - scrollLeft + rect.left);
    const y1 = Math.min(startPos.y - scrollTop + rect.top, currentY - scrollTop + rect.top);
    const x2 = Math.max(startPos.x - scrollLeft + rect.left, currentX - scrollLeft + rect.left);
    const y2 = Math.max(startPos.y - scrollTop + rect.top, currentY - scrollTop + rect.top);

    const rowElements = parentRef.current.querySelectorAll('.draggable-row');
    const selectedPaths = new Set<string>();
    
    rowElements.forEach((el) => {
      const elRect = el.getBoundingClientRect();
      const intersect = !(elRect.left > x2 || 
                          elRect.right < x1 || 
                          elRect.top > y2 || 
                          elRect.bottom < y1);
      
      if (intersect) {
        const path = el.getAttribute('data-path');
        if (path && path !== 'PARENT_DIR') {
          selectedPaths.add(path);
        }
      }
    });

    if (pane === 'local') {
      const store = useFileSystemStore.getState();
      const next = new Set(marqueeBaseRef.current);
      selectedPaths.forEach(p => next.add(p));
      useFileSystemStore.setState({
        tabs: store.tabs.map(t => t.id === store.activeTabId ? { ...t, selectedLocalPaths: next } : t),
        selectedLocalPaths: next
      });
    } else {
      const store = useFileSystemStore.getState();
      const next = new Set(marqueeBaseRef.current);
      selectedPaths.forEach(p => next.add(p));
      useFileSystemStore.setState({
        tabs: store.tabs.map(t => t.id === store.activeTabId ? { ...t, selectedRemotePaths: next } : t),
        selectedRemotePaths: next
      });
    }
  };

  const handleBatchRename = (entryPath: string) => {
    if (selectedPaths.has(entryPath)) {
      setRenamePaths(Array.from(selectedPaths));
    } else {
      setRenamePaths([entryPath]);
    }
  };

  const handleHeaderClick = (column: 'name' | 'size' | 'modified' | 'perms') => {
    if (sortColumn === column) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortColumn(column);
      setSortDirection('asc');
    }
  };

  const renderSortArrow = (column: 'name' | 'size' | 'modified' | 'perms') => {
    if (sortColumn !== column) return null;
    return (
      <span className="inline-block ml-1 text-brand-500 font-extrabold text-[11px]">
        {sortDirection === 'asc' ? '▲' : '▼'}
      </span>
    );
  };

  const filteredEntries = filterText
    ? entries.filter((e) => e.name.toLowerCase().includes(filterText.toLowerCase()))
    : entries;

  const sortedEntries = [...filteredEntries].sort((a, b) => {
    const aIsDir = a.entry_type === 'directory';
    const bIsDir = b.entry_type === 'directory';
    if (aIsDir && !bIsDir) return -1;
    if (!aIsDir && bIsDir) return 1;

    let comparison = 0;
    if (sortColumn === 'name') {
      comparison = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    } else if (sortColumn === 'size') {
      const aSize = a.size || 0;
      const bSize = b.size || 0;
      comparison = aSize - bSize;
    } else if (sortColumn === 'modified') {
      const aTime = a.modified ? new Date(a.modified).getTime() : 0;
      const bTime = b.modified ? new Date(b.modified).getTime() : 0;
      comparison = aTime - bTime;
    } else if (sortColumn === 'perms') {
      const aPerm = a.permissions || '';
      const bPerm = b.permissions || '';
      comparison = aPerm.localeCompare(bPerm);
    }

    return sortDirection === 'asc' ? comparison : -comparison;
  });

  const isRootPath = (path: string, isLocal: boolean): boolean => {
    if (isLocal) {
      const isWindows = path.includes('\\') || (typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows'));
      if (isWindows) {
        return /^[a-zA-Z]:\\?$/.test(path);
      }
      return path === '/';
    }
    return path === '/' || path === '.' || path === '';
  };

  const showParentRow = !isRootPath(pane === 'local' ? localPath : remotePath, pane === 'local' && !leftConnectionId);
  const displayEntries = showParentRow
    ? [
        {
          name: '..',
          path: 'PARENT_DIR',
          entry_type: 'directory',
          size: 0,
        } as RemoteEntry,
        ...sortedEntries,
      ]
    : sortedEntries;

  const virtualizer = useVirtualizer({
    count: displayEntries.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 32, // Row height in px
    overscan: 20,
  });

  const getFilename = (path: string) => path.split(/[/\\]/).pop() || '';

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    dragCounter.current++;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current = Math.max(0, dragCounter.current - 1);
    if (dragCounter.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current = 0;
    setIsDragOver(false);

    // Files dropped from the operating system (Explorer / Finder).
    if (isOsFileDrag(e.dataTransfer)) {
      const captured = captureDrop(e.dataTransfer);
      setDraggedItem(null);
      if (captured.length === 0) return;
      if (pane === 'remote' && !activeConnection) {
        useToastStore.getState().addToast('Connect to a server before dropping files on the remote pane.', 'warning', 5000);
        return;
      }
      const toast = useToastStore.getState();
      toast.addToast(`Preparing ${captured.length} dropped item(s)…`, 'info', 3000);
      try {
        const staged = await stageDrop(captured);
        const files = staged.map((f) => ({ name: f.name, path: f.path, size: f.size }));
        if (pane === 'remote') {
          // Same path as an upload from the left pane: conflict checks,
          // offline queue and the transfer panel all apply.
          window.dispatchEvent(new CustomEvent('trigger-transfer-queue', { detail: { isUpload: true, files } }));
        } else if (leftConnectionId) {
          for (const f of files) {
            await api.migrateFolders(null, f.path, leftConnectionId, joinPath(localPath, f.name, false), false);
          }
        } else {
          await api.copyLocalFiles(files.map((f) => f.path), localPath);
          await useFileSystemStore.getState().refreshLocal();
        }
      } catch (err) {
        toast.addToast(`Drop failed: ${err}`, 'error', 8000);
      }
      return;
    }

    // A row dragged from the other pane.
    let dragData: { pane: 'local' | 'remote'; entry: RemoteEntry } | null = null;
    const dragDataStr = e.dataTransfer.getData('application/json') || e.dataTransfer.getData('text/plain');
    if (dragDataStr) {
      try {
        const parsed = JSON.parse(dragDataStr);
        if (parsed && parsed.entry && (parsed.pane === 'local' || parsed.pane === 'remote')) dragData = parsed;
      } catch {
        // Not one of our rows (e.g. text dragged from elsewhere).
      }
    }
    if (!dragData && draggedItem) dragData = draggedItem;
    setDraggedItem(null);
    if (!dragData || dragData.pane === pane) return;
    if (!activeConnection && !leftConnectionId) return;

    const isUpload = pane === 'remote';
    const store = useFileSystemStore.getState();
    const sourceSelection = isUpload ? store.selectedLocalPaths : store.selectedRemotePaths;
    const sourceEntries = isUpload ? store.localEntries : store.remoteEntries;
    // Dragging one item of a selection transfers the whole selection.
    const sources = sourceSelection.has(dragData.entry.path)
      ? sourceEntries.filter((en) => sourceSelection.has(en.path))
      : [dragData.entry];
    const files = sources.map((en) => ({ name: getFilename(en.path) || en.name, path: en.path, size: en.size || 0 }));

    window.dispatchEvent(new CustomEvent('trigger-transfer-queue', { detail: { isUpload, files } }));
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="flex flex-col items-center gap-2 text-text-muted">
          <Loader2 size={24} className="animate-spin text-brand-500" />
          <span className="text-xs">Loading…</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full px-6">
        <div className="flex flex-col items-center gap-2 text-center max-w-xs">
          <div className="p-3 rounded-full bg-accent-red/10">
            <FolderOpen size={20} className="text-accent-red" />
          </div>
          <p className="text-xs text-text-primary font-medium">Error loading directory</p>
          <p className="text-[11px] text-text-muted">{error}</p>
        </div>
      </div>
    );
  }

  if (displayEntries.length === 0) {
    return (
      <div
        ref={parentRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onContextMenu={handlePaneContextMenu}
        className={`flex-1 flex items-center justify-center h-full transition-colors duration-150 relative ${
          isDragOver ? 'bg-brand-500/10' : ''
        }`}
      >
        <div className={`flex flex-col items-center gap-2 text-text-muted ${isDragOver ? 'pointer-events-none' : ''}`}>
          <FolderOpen size={24} className="opacity-40" />
          <span className="text-xs">{filterText ? 'No matching files' : 'Empty directory'}</span>
        </div>

        {paneMenuOpen && paneMenuPos && (
          <div
            ref={paneMenuRef}
            className="fixed z-50 min-w-[160px] bg-surface-1 border border-border rounded-lg shadow-lg py-1 text-xs select-none"
            style={{ left: paneMenuPos.x, top: paneMenuPos.y }}
          >
            <button
              onClick={handleNewFolder}
              className="w-full text-left px-3 py-2 hover:bg-surface-hover hover:text-brand-500 font-semibold transition-all border-none bg-transparent cursor-pointer flex items-center gap-2 text-text-primary"
            >
              <FolderPlus size={14} className="text-brand-500" />
              New Folder
            </button>
            <button
              onClick={handleNewFile}
              className="w-full text-left px-3 py-2 hover:bg-surface-hover hover:text-brand-500 font-semibold transition-all border-none bg-transparent cursor-pointer flex items-center gap-2 text-text-primary"
            >
              <FilePlus size={14} className="text-blue-500" />
              New File
            </button>
            <button
              onClick={handleRefresh}
              className="w-full text-left px-3 py-2 hover:bg-surface-hover hover:text-brand-500 font-semibold transition-all border-none bg-transparent cursor-pointer flex items-center gap-2 text-text-primary"
            >
              <RefreshCw size={14} className="text-purple-500" />
              Refresh
            </button>
            <div className="h-[1px] bg-border my-1"></div>
            <button
              onClick={handleProperties}
              className="w-full text-left px-3 py-2 hover:bg-surface-hover hover:text-brand-500 font-semibold transition-all border-none bg-transparent cursor-pointer flex items-center gap-2 text-text-primary"
            >
              <Info size={14} className="text-cyan-500" />
              Properties
            </button>
          </div>
        )}

        <PropertiesModal
          isOpen={isPropertiesOpen}
          onClose={() => setIsPropertiesOpen(false)}
          currentPath={pane === 'local' ? localPath : remotePath}
          protocol={pane === 'local' ? 'Local' : activeConnection?.protocol.toUpperCase() || 'Remote'}
          entries={entries}
        />
      </div>
    );
  }

  return (
    <div
      ref={parentRef}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onContextMenu={handlePaneContextMenu}
      className={`flex-1 overflow-auto transition-colors duration-150 relative ${
        isDragOver ? 'bg-brand-500/10' : ''
      }`}
    >
      {/* Column headers */}
      <div className={`flex items-center gap-2 px-3 py-2 bg-surface-2 border-b border-border sticky top-0 z-10 select-none ${isDragOver ? 'pointer-events-none' : ''}`}>
        <div className="w-[14px] shrink-0" /> {/* Icon spacer */}
        <div
          onClick={() => handleHeaderClick('name')}
          className="flex-1 text-[11px] font-semibold text-text-muted uppercase tracking-wider hover:text-text-primary cursor-pointer transition-colors flex items-center"
        >
          Name {renderSortArrow('name')}
        </div>
        <div
          onClick={() => handleHeaderClick('size')}
          className="w-20 text-right text-[11px] font-semibold text-text-muted uppercase tracking-wider shrink-0 hover:text-text-primary cursor-pointer transition-colors flex items-center justify-end"
        >
          Size {renderSortArrow('size')}
        </div>
        <div
          onClick={() => handleHeaderClick('modified')}
          className="w-32 text-right text-[11px] font-semibold text-text-muted uppercase tracking-wider shrink-0 hidden lg:flex items-center justify-end hover:text-text-primary cursor-pointer transition-colors"
        >
          Modified {renderSortArrow('modified')}
        </div>
        {showPerms && <div
          onClick={() => handleHeaderClick('perms')}
          className="w-20 text-right text-[11px] font-semibold text-text-muted uppercase tracking-wider shrink-0 hidden xl:flex items-center justify-end hover:text-text-primary cursor-pointer transition-colors"
        >
          Perms {renderSortArrow('perms')}
        </div>}
      </div>

      {/* Virtualized rows */}
      <div
        className={isDragOver ? 'pointer-events-none' : ''}
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative',
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const entry = displayEntries[virtualRow.index];
          return (
            <div
              key={entry.path}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: `${virtualRow.size}px`,
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              <FileRow
                pane={pane}
                entry={entry}
                index={virtualRow.index}
                isSelected={selectedPaths.has(entry.path)}
                onSelect={handleSelect}
                onOpen={onOpen}
                compareActive={compareActive}
                opposingEntries={opposingEntries}
                onBatchRename={() => handleBatchRename(entry.path)}
              />
            </div>
          );
        })}
      </div>

      {/* Spacing block at the bottom of the list to ensure empty area to right click */}
      <div 
        className="w-full h-48 cursor-default" 
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            if (pane === 'local') {
              useFileSystemStore.getState().clearLocalSelection();
            } else {
              useFileSystemStore.getState().clearRemoteSelection();
            }
          }
        }}
      />

      <BatchRenameModal
        isOpen={renamePaths.length > 0}
        onClose={() => setRenamePaths([])}
        pane={pane}
        selectedPaths={renamePaths}
      />

      {/* Visual Marquee Box */}
      {isSelecting && startPos && currentPos && (
        <div
          style={{
            position: 'absolute',
            left: `${Math.min(startPos.x, currentPos.x)}px`,
            top: `${Math.min(startPos.y, currentPos.y)}px`,
            width: `${Math.abs(startPos.x - currentPos.x)}px`,
            height: `${Math.abs(startPos.y - currentPos.y)}px`,
            pointerEvents: 'none',
            zIndex: 40,
          }}
          className="border border-[#00b857] bg-[#00b857]/10 rounded"
        />
      )}

      {paneMenuOpen && paneMenuPos && (
        <div
          ref={paneMenuRef}
          className="fixed z-50 min-w-[160px] bg-surface-1 border border-border rounded-lg shadow-lg py-1 text-xs select-none"
          style={{ left: paneMenuPos.x, top: paneMenuPos.y }}
        >
          <button
            onClick={handleNewFolder}
            className="w-full text-left px-3 py-2 hover:bg-surface-hover hover:text-brand-500 font-semibold transition-all border-none bg-transparent cursor-pointer flex items-center gap-2 text-text-primary"
          >
            <FolderPlus size={14} className="text-brand-500" />
            New Folder
          </button>
          <button
            onClick={handleNewFile}
            className="w-full text-left px-3 py-2 hover:bg-surface-hover hover:text-brand-500 font-semibold transition-all border-none bg-transparent cursor-pointer flex items-center gap-2 text-text-primary"
          >
            <FilePlus size={14} className="text-blue-500" />
            New File
          </button>
          <button
            onClick={handleRefresh}
            className="w-full text-left px-3 py-2 hover:bg-surface-hover hover:text-brand-500 font-semibold transition-all border-none bg-transparent cursor-pointer flex items-center gap-2 text-text-primary"
          >
            <RefreshCw size={14} className="text-purple-500" />
            Refresh
          </button>
          <div className="h-[1px] bg-border my-1"></div>
          <button
            onClick={handleProperties}
            className="w-full text-left px-3 py-2 hover:bg-surface-hover hover:text-brand-500 font-semibold transition-all border-none bg-transparent cursor-pointer flex items-center gap-2 text-text-primary"
          >
            <Info size={14} className="text-cyan-500" />
            Properties
          </button>
        </div>
      )}

      <PropertiesModal
        isOpen={isPropertiesOpen}
        onClose={() => setIsPropertiesOpen(false)}
        currentPath={pane === 'local' ? localPath : remotePath}
        protocol={pane === 'local' ? 'Local' : activeConnection?.protocol.toUpperCase() || 'Remote'}
        entries={entries}
      />
    </div>
  );
}
