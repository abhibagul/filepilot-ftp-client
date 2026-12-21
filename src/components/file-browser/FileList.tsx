import { useRef, useState, useEffect, useMemo } from 'react';
import { motionAllowed } from '../../lib/motion';
import { useShallow } from 'zustand/react/shallow';
import { useVirtualizer } from '@tanstack/react-virtual';
import { FolderOpen, FolderPlus, FilePlus, RefreshCw, Info, Eye, ListChecks, ListX, ArrowLeftRight, SquareTerminal, History, ClipboardPaste } from 'lucide-react';
import type { RemoteEntry } from '../../types/file';
import { FileRow } from './FileRow';
import { BatchRenameModal } from './BatchRenameModal';
import { PropertiesModal } from './PropertiesModal';
import { getDefaultLocalPath, useFileSystemStore } from '../../stores/fileSystemStore';
import { protocolLabel, useConnectionStore } from '../../stores/connectionStore';
import { useToastStore } from '../../stores/toastStore';
import { captureDrop, isOsFileDrag, stageDrop } from '../../lib/osDrop';
import { useModalStore } from '../../stores/modalStore';
import { ContextMenu } from '../layout/sidebar/ContextMenu';
import { deleteSelection, rowAction, transferSelection, type FileListCommand } from '../../lib/fileActions';
import { useViewPrefs, shownColumns, fitColumns, isDotfile, COLUMNS, UNIX_ONLY, clampWidth, type ColumnId } from '../../lib/viewPrefs';
import { viewKeyFor } from '../../lib/viewKey';
import { useIdNames } from '../../lib/idNames';
import { patternMatcher } from '../../lib/pattern';
import { openTerminalHere } from '../../lib/terminalHere';
import { openChanged } from './ChangedDialog';
import { prepareDragOut } from '../../lib/dragOut';
import { copyFiles, copyLocalPathsInto, pasteFiles } from '../../lib/fileClipboard';
import { compareBy, type SortColumn } from './columns';
import type { MenuItem } from '../layout/sidebar/ContextMenu';
import { usePluginStore } from '../../stores/pluginStore';
import { commandApplies, commandPlaces } from '../../lib/pluginContributions';
import { hereFolder, placeOf, runCommandOnFiles } from '../../lib/pluginCommands';
import { CommandIcon, PluginMenuIcon, groupByPlugin } from '../plugins/PluginActions';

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

  // Only what this list shows: not every change in the store (a redraw of the whole list).
  const { localPath, remotePath, compareActive, draggedItem, setDraggedItem, leftConnectionId } = useFileSystemStore(
    useShallow((s) => ({
      localPath: s.localPath,
      remotePath: s.remotePath,
      compareActive: s.compareActive,
      draggedItem: s.draggedItem,
      setDraggedItem: s.setDraggedItem,
      leftConnectionId: s.leftConnectionId,
    }))
  );
  // Local Windows permissions are just read-only or not ("drw-" on every
  // row): the column only matters for servers and Unix systems.
  const showPerms = !(pane === 'local' && !leftConnectionId && navigator.userAgent.includes('Windows'));
  const activeConnection = useConnectionStore((s) => s.activeConnection);
  // View settings: dotfiles (per connection), columns and widths (per pane).
  const paneConnId = pane === 'local' ? (leftConnectionId || 'local') : (activeConnection?.connection_id ?? null);
  const viewKey = viewKeyFor(paneConnId);
  const showDotfiles = useViewPrefs((s) => !s.hideDotfiles.includes(viewKey));
  const visibleColumns = useViewPrefs((s) => s.columns[pane]);
  const columnWidths = useViewPrefs((s) => s.widths[pane]);
  const chosenColumns = useMemo(() => shownColumns(visibleColumns, columnWidths, showPerms), [visibleColumns, columnWidths, showPerms]);
  // A narrow pane leaves out columns, so the name always has room.
  const [paneWidth, setPaneWidth] = useState(0);
  const columns = useMemo(() => fitColumns(chosenColumns, paneWidth), [chosenColumns, paneWidth]);
  const wantsNames = columns.some((c) => c.id === 'owner' || c.id === 'group');
  const idNames = useIdNames(paneConnId, wantsNames);
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number } | null>(null);
  const opposingEntries = useFileSystemStore((s) => pane === 'local' ? s.remoteEntries : s.localEntries);

  const [renamePaths, setRenamePaths] = useState<string[]>([]);
  const [paneMenuOpen, setPaneMenuOpen] = useState(false);
  const [paneMenuPos, setPaneMenuPos] = useState<{ x: number; y: number } | null>(null);
  const prompt = useModalStore((s) => s.prompt);
  const [isPropertiesOpen, setIsPropertiesOpen] = useState(false);

  // Keyboard: the list is one focusable element (role="listbox"); the
  // "cursor" is the row the keys act on, shown with a ring.
  const listRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const typeahead = useRef({ text: '', at: 0 });
  /** After going up a folder: put the cursor on the folder we came from. */
  const cursorOnName = useRef<string | null>(null);
  const currentPath = pane === 'local' ? localPath : remotePath;
  // A folder opened: its rows cascade in (not on a refresh of the same folder).
  useEffect(() => {
    const el = parentRef.current;
    if (!el || !motionAllowed()) return;
    el.setAttribute('data-entering', '');
    const t = window.setTimeout(() => el.removeAttribute('data-entering'), 800);
    return () => window.clearTimeout(t);
  }, [currentPath]);
  const paneLabel = pane === 'local' ? (leftConnectionId ? 'Left' : 'This computer') : 'Server';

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
  const [sortColumn, setSortColumn] = useState<SortColumn>('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

  // Marquee selection states
  const [isSelecting, setIsSelecting] = useState(false);
  const [startPos, setStartPos] = useState<{ x: number; y: number } | null>(null);
  const [currentPos, setCurrentPos] = useState<{ x: number; y: number } | null>(null);
  const lastSelectedIndexRef = useRef<number | null>(null);
  // Selection when a Ctrl+drag started: the rectangle adds to it, and rows it
  // leaves again drop out.
  const marqueeBaseRef = useRef<Set<string>>(new Set());

  // Server files can be dragged out to Explorer: get the local address ready.
  useEffect(() => {
    if (paneConnId && paneConnId !== 'local') prepareDragOut();
  }, [paneConnId]);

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
    setCursor(clickedIndex);
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return; // Left click only
    
    const target = e.target as HTMLElement;
    if (target.closest('.draggable-row') || target.closest('button') || target.closest('input') || target.closest('select')) {
      return;
    }

    e.preventDefault();
    // preventDefault() keeps the list from taking focus: give it focus.
    listRef.current?.focus({ preventScroll: true });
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

  /** Resize a column by dragging its left edge (wider to the left). */
  const startResize = (e: React.MouseEvent, id: ColumnId, start: number) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const setWidth = useViewPrefs.getState().setWidth;
    const onMove = (ev: MouseEvent) => setWidth(pane, id, clampWidth(start + (x0 - ev.clientX)));
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
    };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleHeaderClick = (column: SortColumn) => {
    if (sortColumn === column) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortColumn(column);
      setSortDirection('asc');
    }
  };

  const sortLabel = (column: SortColumn, name: string) =>
    sortColumn === column
      ? `${name}, sorted ${sortDirection === 'asc' ? 'ascending' : 'descending'}. Click to reverse.`
      : `Sort by ${name.toLowerCase()}`;

  const renderSortArrow = (column: SortColumn) => {
    if (sortColumn !== column) return null;
    return (
      <span aria-hidden className="inline-block ml-1 text-brand-500 font-extrabold text-[11px]">
        {sortDirection === 'asc' ? '▲' : '▼'}
      </span>
    );
  };

  // Filtered and sorted only when one of these changes, not on every click
  // (a big folder took seconds to sort).
  const sortedEntries = useMemo(() => {
    const shown = showDotfiles ? entries : entries.filter((e) => !isDotfile(e.name));
    const needle = filterText.toLowerCase();
    const filtered = needle ? shown.filter((e) => e.name.toLowerCase().includes(needle)) : shown;
    return [...filtered].sort((a, b) => {
      const aIsDir = a.entry_type === 'directory';
      const bIsDir = b.entry_type === 'directory';
      if (aIsDir && !bIsDir) return -1;
      if (!aIsDir && bIsDir) return 1;
      const comparison = compareBy(sortColumn, a, b, idNames);
      return sortDirection === 'asc' ? comparison : -comparison;
    });
  }, [entries, showDotfiles, filterText, sortColumn, sortDirection, idNames]);

  // Hidden files must not stay selected: a delete would take what you cannot see.
  useEffect(() => {
    if (showDotfiles) return;
    const store = useFileSystemStore.getState();
    const current = pane === 'local' ? store.selectedLocalPaths : store.selectedRemotePaths;
    const hidden = new Set(entries.filter((e) => isDotfile(e.name)).map((e) => e.path));
    const keep = [...current].filter((p) => !hidden.has(p));
    if (keep.length !== current.size) (pane === 'local' ? store.selectLocalPaths : store.selectRemotePaths)(keep, true);
  }, [showDotfiles, entries, pane]);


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
  const displayEntries = useMemo(
    () => (showParentRow ? [{ name: '..', path: 'PARENT_DIR', entry_type: 'directory', size: 0 } as RemoteEntry, ...sortedEntries] : sortedEntries),
    [showParentRow, sortedEntries]
  );

  const virtualizer = useVirtualizer({
    count: displayEntries.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 32, // Row height in px
    overscan: 20,
  });

  const getFilename = (path: string) => path.split(/[/\\]/).pop() || '';

  // A new folder: the cursor goes to the top (or to the folder we came from).
  useEffect(() => {
    setCursor(null);
  }, [currentPath]);
  useEffect(() => {
    if (cursorOnName.current) {
      const i = displayEntries.findIndex((e) => e.name === cursorOnName.current);
      if (i >= 0) {
        cursorOnName.current = null;
        setCursor(i);
        virtualizer.scrollToIndex(i, { align: 'center' });
        return;
      }
    }
    setCursor((c) => (c === null ? c : Math.min(c, displayEntries.length - 1)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayEntries.length, entries]);

  // Commands from global shortcuts.
  useEffect(() => {
    const onCommand = (e: Event) => {
      const { pane: target, command } = (e as CustomEvent<{ pane: string; command: FileListCommand }>).detail;
      if (target !== pane) return;
      if (command === 'focus') listRef.current?.focus();
      else if (command === 'new-folder') handleNewFolder();
      else if (command === 'select-pattern') void selectByPattern(true);
      else if (command === 'deselect-pattern') void selectByPattern(false);
      else if (command === 'invert-selection') invertSelection();
      else if (command === 'toggle-hidden') toggleDotfiles();
    };
    window.addEventListener('file-list-command', onCommand);
    return () => window.removeEventListener('file-list-command', onCommand);
  });

  const selection = () => {
    const store = useFileSystemStore.getState();
    return pane === 'local'
      ? { paths: store.selectedLocalPaths, one: store.selectLocal, many: store.selectLocalPaths, clear: store.clearLocalSelection }
      : { paths: store.selectedRemotePaths, one: store.selectRemote, many: store.selectRemotePaths, clear: store.clearRemoteSelection };
  };

  const pathsBetween = (a: number, b: number) =>
    displayEntries
      .slice(Math.min(a, b), Math.max(a, b) + 1)
      .filter((en) => en.path !== 'PARENT_DIR')
      .map((en) => en.path);

  /** Select (or deselect) the rows whose names match a pattern such as *.php. */
  const selectByPattern = async (add: boolean) => {
    setPaneMenuOpen(false);
    const input = await prompt(
      add ? 'Select by pattern' : 'Deselect by pattern',
      'Names to match, for example *.php or *.log *.tmp (a plain word matches names containing it):'
    );
    const match = input ? patternMatcher(input) : null;
    if (!match) return;
    const sel = selection();
    const hits = displayEntries.filter((en) => en.path !== 'PARENT_DIR' && match(en.name)).map((en) => en.path);
    if (add) sel.many(hits, false);
    else sel.many([...sel.paths].filter((p) => !hits.includes(p)), true);
    if (add && hits.length === 0) useToastStore.getState().addToast(`Nothing here matches ${input}.`, 'info', 3000);
  };

  const invertSelection = () => {
    setPaneMenuOpen(false);
    const sel = selection();
    sel.many(displayEntries.filter((en) => en.path !== 'PARENT_DIR' && !sel.paths.has(en.path)).map((en) => en.path), true);
  };

  const toggleDotfiles = () => {
    setPaneMenuOpen(false);
    useViewPrefs.getState().setShowDotfiles(viewKey, !showDotfiles);
  };

  /** Move the cursor; plain keys select that row, Shift a range, Ctrl nothing. */
  const moveCursor = (index: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    if (displayEntries.length === 0) return;
    const i = Math.max(0, Math.min(displayEntries.length - 1, index));
    setCursor(i);
    virtualizer.scrollToIndex(i, { align: 'auto' });
    if (e.ctrlKey || e.metaKey) return;
    const sel = selection();
    if (e.shiftKey) {
      const anchor = lastSelectedIndexRef.current ?? cursor ?? i;
      lastSelectedIndexRef.current = anchor;
      sel.many(pathsBetween(anchor, i), true);
    } else {
      lastSelectedIndexRef.current = i;
      if (displayEntries[i].path === 'PARENT_DIR') sel.clear();
      else sel.one(displayEntries[i].path, false);
    }
  };

  const goUp = () => {
    if (!showParentRow) return;
    cursorOnName.current = getFilename(currentPath.replace(/[/\\]+$/, ''));
    onOpen(displayEntries[0]);
  };

  const onListKeyDown = (e: React.KeyboardEvent) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const count = displayEntries.length;
    const at = cursor ?? -1;
    const current = cursor !== null ? displayEntries[cursor] : undefined;
    const page = Math.max(1, Math.floor((parentRef.current?.clientHeight ?? 320) / 32) - 2);
    let handled = true;

    switch (e.key) {
      case 'ArrowDown':
        moveCursor(at + 1, e);
        break;
      case 'ArrowUp':
        if (e.altKey) goUp();
        else moveCursor(cursor === null ? count - 1 : at - 1, e);
        break;
      case 'PageDown':
        // Ctrl+PageDown/PageUp switch tabs.
        if (e.ctrlKey || e.metaKey) return;
        moveCursor(at + page, e);
        break;
      case 'PageUp':
        if (e.ctrlKey || e.metaKey) return;
        moveCursor(Math.max(0, at - page), e);
        break;
      case 'Home':
        moveCursor(0, e);
        break;
      case 'End':
        moveCursor(count - 1, e);
        break;
      case ' ':
        if (current && current.path !== 'PARENT_DIR') {
          selection().one(current.path, true);
          lastSelectedIndexRef.current = cursor;
        }
        break;
      case 'Enter':
        if (ctrl) transferSelection(pane);
        else if (current) rowAction(pane, current.path, 'open');
        break;
      case 'Backspace':
        goUp();
        break;
      case 'Delete':
        void deleteSelection(pane);
        break;
      case 'F2': {
        const paths = selection().paths;
        if (paths.size > 1) setRenamePaths(Array.from(paths));
        else if (current && current.path !== 'PARENT_DIR') rowAction(pane, current.path, 'rename');
        break;
      }
      case 'F5':
        void handleRefresh();
        break;
      case 'ContextMenu':
      case 'F10':
        if (e.key === 'F10' && !e.shiftKey) {
          handled = false;
          break;
        }
        if (current && current.path !== 'PARENT_DIR') {
          rowAction(pane, current.path, 'menu');
        } else {
          const box = listRef.current?.getBoundingClientRect();
          setPaneMenuPos({ x: (box?.left ?? 0) + 24, y: (box?.top ?? 0) + 24 });
          setPaneMenuOpen(true);
        }
        break;
      case 'Tab': {
        // Dual-pane habit: Tab jumps to the other file list.
        const other = document.querySelector<HTMLElement>(`[data-file-list="${pane === 'local' ? 'remote' : 'local'}"]`);
        if (e.shiftKey || ctrl || e.altKey || !other) handled = false;
        else other.focus();
        break;
      }
      default:
        handled = false;
    }

    // Numpad + - * select by pattern, deselect, invert (the Commander habit).
    if (!handled && !ctrl && !e.altKey) {
      if (e.code === 'NumpadAdd') { void selectByPattern(true); handled = true; }
      else if (e.code === 'NumpadSubtract') { void selectByPattern(false); handled = true; }
      else if (e.code === 'NumpadMultiply') { invertSelection(); handled = true; }
    }

    if (!handled && ctrl && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === 'a' && !e.shiftKey) {
        selection().many(pathsBetween(0, count - 1), true);
        handled = true;
      } else if (key === 'n' && e.shiftKey) {
        void handleNewFolder();
        handled = true;
      } else if ((key === 'c' || key === 'x') && !e.shiftKey) {
        // Nothing selected: the item under the keyboard cursor.
        if (selection().paths.size === 0 && current && current.path !== 'PARENT_DIR') selection().one(current.path, true);
        void copyFiles(pane, key === 'x' ? 'cut' : 'copy');
        handled = true;
      } else if (key === 'v' && !e.shiftKey) {
        void pasteFiles(pane);
        handled = true;
      }
    }

    // Type the start of a name to jump to it.
    if (!handled && e.key.length === 1 && !ctrl && !e.altKey && /\S/.test(e.key) && count > 0) {
      const now = Date.now();
      const t = typeahead.current;
      t.text = now - t.at > 800 ? e.key.toLowerCase() : t.text + e.key.toLowerCase();
      t.at = now;
      const start = t.text.length === 1 ? at + 1 : Math.max(0, at);
      const order = [...displayEntries.keys()].map((k) => (start + k) % count);
      const hit = order.find((k) => displayEntries[k].name.toLowerCase().startsWith(t.text));
      if (hit !== undefined) moveCursor(hit, { shiftKey: false, ctrlKey: false, metaKey: false });
      handled = true;
    }

    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onListFocus = () => {
    useFileSystemStore.getState().setActivePane(pane);
    if (cursor === null && displayEntries.length > 0) {
      const paths = selection().paths;
      const first = displayEntries.findIndex((en) => paths.has(en.path));
      setCursor(first >= 0 ? first : 0);
    }
  };

  const rowId = (index: number) => `${pane}-file-${index}`;
  const listLabel = `${paneLabel} files: ${currentPath}`;

  // Plugin commands for the folder you are in ("here"): one row each, with the plugin's icon.
  const herePluginItems = (): MenuItem[] => {
    if (!paneMenuOpen || !paneConnId) return [];
    const connectionId = paneConnId === 'local' ? null : paneConnId;
    const folder = hereFolder(pane);
    const fitting = usePluginStore
      .getState()
      .registeredCommands.filter((c) => c.here && commandPlaces(c).includes('file-menu') && commandApplies(c, [folder], placeOf(connectionId)));
    const items: MenuItem[] = [];
    for (const g of groupByPlugin(fitting)) {
      for (const c of g.commands) {
        items.push({
          kind: 'item',
          label: c.title,
          icon: g.commands.length > 1 ? <CommandIcon cmd={c} /> : <PluginMenuIcon pluginId={g.pluginId} />,
          hint: `${g.pluginName}, on this folder`,
          onSelect: () => {
            setPaneMenuOpen(false);
            void runCommandOnFiles(c.pluginId, c.id, c.title, [folder], connectionId, pane);
          },
        });
      }
    }
    return items.length ? [{ kind: 'separator' }, ...items] : [];
  };

  const paneMenu = paneMenuOpen && paneMenuPos && (
    <ContextMenu
      x={paneMenuPos.x}
      y={paneMenuPos.y}
      onClose={() => setPaneMenuOpen(false)}
      items={[
        { kind: 'item', label: 'Paste', icon: <ClipboardPaste size={13} />, hint: 'Ctrl+V: what you copied or cut, here or in Explorer', onSelect: () => void pasteFiles(pane) },
        { kind: 'separator' },
        { kind: 'item', label: 'New Folder…', icon: <FolderPlus size={13} />, onSelect: handleNewFolder },
        { kind: 'item', label: 'New File…', icon: <FilePlus size={13} />, onSelect: handleNewFile },
        { kind: 'item', label: 'Refresh', icon: <RefreshCw size={13} />, onSelect: handleRefresh },
        ...(pane === 'remote' && activeConnection?.protocol.toLowerCase() === 'sftp'
          ? [{ kind: 'item', label: 'Open terminal here', icon: <SquareTerminal size={13} />, hint: 'The SSH tab, in this folder', onSelect: () => openTerminalHere(remotePath) } as MenuItem]
          : []),
        ...(paneConnId
          ? [{ kind: 'item', label: 'Find what changed…', icon: <History size={13} />, hint: 'Files changed recently in this folder and the ones in it', onSelect: () => openChanged({ pane, connectionId: paneConnId, root: currentPath }) } as MenuItem]
          : []),
        ...herePluginItems(),
        { kind: 'separator' },
        { kind: 'item', label: 'Select by pattern…', icon: <ListChecks size={13} />, hint: 'Numpad +', onSelect: () => void selectByPattern(true) },
        { kind: 'item', label: 'Deselect by pattern…', icon: <ListX size={13} />, hint: 'Numpad −', onSelect: () => void selectByPattern(false) },
        { kind: 'item', label: 'Invert selection', icon: <ArrowLeftRight size={13} />, hint: 'Numpad *', onSelect: invertSelection },
        { kind: 'separator' },
        { kind: 'item', label: 'Show hidden files', icon: <Eye size={13} />, checked: showDotfiles, hint: 'Names starting with a dot, such as .htaccess', onSelect: toggleDotfiles },
        { kind: 'separator' },
        { kind: 'item', label: 'Properties', icon: <Info size={13} />, onSelect: handleProperties },
      ]}
    />
  );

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
        } else {
          // As a paste: existing names ask, and into their own folder they
          // become "… - Copy" (a copy onto itself would empty the file).
          await copyLocalPathsInto('local', files.map((f) => f.path));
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

  // The pane's width, once the list is shown (not while loading or empty).
  const listShown = !loading && !error && displayEntries.length > 0;
  useEffect(() => {
    const el = parentRef.current;
    if (!listShown || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => setPaneWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [listShown]);

  if (loading) {
    // Placeholder rows where the list will be: the page keeps its shape.
    return (
      <div role="status" aria-label="Loading the folder" className="h-full overflow-hidden px-3 pt-2">
        {[62, 48, 71, 39, 55, 66, 44, 58, 35, 50].map((w, i) => (
          <div key={i} className="flex items-center gap-3 h-8" style={{ opacity: 1 - i * 0.08 }}>
            <span className="fp-skeleton w-4 h-4 shrink-0" />
            <span className="fp-skeleton h-2.5" style={{ width: `${w}%` }} />
            <span className="fp-skeleton h-2.5 w-12 ml-auto" />
            <span className="fp-skeleton h-2.5 w-24" />
          </div>
        ))}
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
          <p className="text-[11px] text-text-muted break-words">{error}</p>
          {/* A way on: the folder may be gone, renamed or closed to this login. */}
          <div className="flex items-center gap-2 mt-2">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-surface-2 border border-border text-text-primary hover:bg-surface-3 cursor-pointer"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => {
                const fs = useFileSystemStore.getState();
                const conn = pane === 'local' ? leftConnectionId : activeConnection?.connection_id;
                if (pane === 'local' && !conn) void fs.navigateLocal(getDefaultLocalPath());
                else if (pane === 'local' && conn) void fs.navigateLocal('.');
                else if (conn) void fs.navigateRemote(conn, '.');
              }}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-surface-2 border border-border text-text-primary hover:bg-surface-3 cursor-pointer"
            >
              {pane === 'local' && !leftConnectionId ? 'Go to my home folder' : 'Go to the login folder'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (displayEntries.length === 0) {
    return (
      <div
        ref={(el) => {
          parentRef.current = el;
          listRef.current = el;
        }}
        tabIndex={0}
        role="listbox"
        aria-label={`${listLabel} (empty)`}
        data-file-list={pane}
        data-region-focus
        onKeyDown={onListKeyDown}
        onFocus={onListFocus}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onContextMenu={handlePaneContextMenu}
        className={`file-list flex-1 flex items-center justify-center h-full transition-colors duration-150 relative focus:outline-none ${
          isDragOver ? 'bg-brand-500/10' : ''
        }`}
      >
        <div className={`flex flex-col items-center gap-2 text-text-muted ${isDragOver ? 'pointer-events-none' : ''}`}>
          <FolderOpen size={24} className="opacity-40" aria-hidden />
          <span className="text-xs">{filterText ? 'No matching files' : 'Empty directory'}</span>
        </div>

        {paneMenu}

        <PropertiesModal
          isOpen={isPropertiesOpen}
          onClose={() => setIsPropertiesOpen(false)}
          currentPath={pane === 'local' ? localPath : remotePath}
          protocol={protocolLabel(paneConnId)}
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
      className={`flex-1 overflow-auto transition-[background-color,box-shadow] duration-200 relative ${
        isDragOver ? 'bg-brand-500/10 shadow-[inset_0_0_0_2px_var(--color-brand-500)]' : ''
      }`}
    >
      {/* Column headers */}
      <div
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setHeaderMenu({ x: e.clientX, y: e.clientY });
        }}
        title="Right-click to choose columns"
        className={`flex items-center gap-2 px-3 py-2 bg-surface-2 border-b border-border sticky top-0 z-10 select-none ${isDragOver ? 'pointer-events-none' : ''}`}
      >
        <div className="w-[14px] shrink-0" aria-hidden /> {/* Icon spacer */}
        <button
          type="button"
          onClick={() => handleHeaderClick('name')}
          aria-label={sortLabel('name', 'Name')}
          className="flex-1 text-left text-[11px] font-semibold text-text-muted uppercase tracking-wider hover:text-text-primary cursor-pointer transition-colors flex items-center bg-transparent border-none p-0"
        >
          Name {renderSortArrow('name')}
        </button>
        {columns.map((c) => (
          <div key={c.id} style={{ width: c.width }} className="relative shrink-0 flex items-center justify-end">
            {/* Drag the left edge to resize (the name column takes what is left). */}
            <span
              role="separator"
              aria-orientation="vertical"
              aria-label={`Resize the ${c.label} column`}
              title="Drag to resize; double-click to reset"
              onMouseDown={(e) => startResize(e, c.id, c.width)}
              onDoubleClick={() => useViewPrefs.getState().setWidth(pane, c.id, COLUMNS.find((d) => d.id === c.id)!.width)}
              className="absolute -left-1.5 top-[-4px] bottom-[-4px] w-2 cursor-col-resize group/resize flex justify-center"
            >
              <span className="w-px h-full bg-border group-hover/resize:bg-brand-500/60" />
            </span>
            <button
              type="button"
              onClick={() => handleHeaderClick(c.id)}
              aria-label={sortLabel(c.id, c.label)}
              className="w-full min-w-0 text-right text-[11px] font-semibold text-text-muted uppercase tracking-wider hover:text-text-primary cursor-pointer transition-colors flex items-center justify-end bg-transparent border-none p-0 truncate"
            >
              <span className="truncate">{c.id === 'perms' ? 'Perms' : c.label}</span> {renderSortArrow(c.id)}
            </button>
          </div>
        ))}
      </div>

      {/* Virtualized rows */}
      <div
        ref={listRef}
        tabIndex={0}
        role="listbox"
        aria-multiselectable="true"
        aria-label={listLabel}
        aria-activedescendant={cursor !== null && cursor < displayEntries.length ? rowId(cursor) : undefined}
        data-file-list={pane}
        data-region-focus
        onKeyDown={onListKeyDown}
        onFocus={onListFocus}
        className={`file-list focus:outline-none ${isDragOver ? 'pointer-events-none' : ''}`}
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
              className="fp-row"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: `${virtualRow.size}px`,
                transform: `translateY(${virtualRow.start}px)`,
                ['--i' as string]: virtualRow.index,
              }}
            >
              <FileRow
                pane={pane}
                entry={entry}
                index={virtualRow.index}
                rowId={rowId(virtualRow.index)}
                isCursor={cursor === virtualRow.index}
                setSize={displayEntries.length}
                isSelected={selectedPaths.has(entry.path)}
                onSelect={handleSelect}
                onOpen={onOpen}
                compareActive={compareActive}
                opposingEntries={opposingEntries}
                onBatchRename={() => handleBatchRename(entry.path)}
                columns={columns}
                idNames={idNames}
              />
            </div>
          );
        })}
      </div>

      {/* Spacing block at the bottom of the list to ensure empty area to right click */}
      <div 
        className="w-full h-48 cursor-default" 
        aria-hidden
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

      {paneMenu}

      {headerMenu && (
        <ContextMenu x={headerMenu.x} y={headerMenu.y} onClose={() => setHeaderMenu(null)} items={columnMenuItems(pane, visibleColumns, showPerms)} />
      )}

      <PropertiesModal
        isOpen={isPropertiesOpen}
        onClose={() => setIsPropertiesOpen(false)}
        currentPath={pane === 'local' ? localPath : remotePath}
        protocol={protocolLabel(paneConnId)}
        entries={entries}
      />
    </div>
  );
}

/** Column checkboxes for a pane (also used by the pane's view menu). */
export function columnMenuItems(pane: 'local' | 'remote', visible: ColumnId[], unix: boolean): MenuItem[] {
  const prefs = useViewPrefs.getState();
  return [
    { kind: 'header', label: 'Columns' },
    ...COLUMNS.filter((c) => unix || !UNIX_ONLY.includes(c.id)).map(
      (c): MenuItem => ({ kind: 'item', label: c.label, checked: visible.includes(c.id), onSelect: () => prefs.toggleColumn(pane, c.id) })
    ),
    { kind: 'separator' },
    { kind: 'item', label: 'Reset columns', onSelect: () => prefs.resetColumns(pane) },
  ];
}
