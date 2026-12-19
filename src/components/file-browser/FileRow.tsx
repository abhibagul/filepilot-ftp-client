import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  File,
  Folder,
  FileText,
  FileImage,
  FileVideo,
  FileAudio,
  FileCode,
  FileArchive,
  Link2,
  Globe,
  ExternalLink,
  FilePen,
  ArrowUpRight,
  ArrowDownLeft,
  Edit2,
  Trash2,
  FolderPlus,
  FilePlus,
  Info,
  ShieldCheck,
  Eye,
  RefreshCw,
  Type,
  Pin,
  Copy,
  GitCompare,
} from 'lucide-react';
import type { RemoteEntry } from '../../types/file';
import { formatBytes, formatDate, getFileExtension } from '../../lib/formatters';
import { useFileSystemStore, joinPath, getParentPath } from '../../stores/fileSystemStore';
import { useToastStore } from '../../stores/toastStore';
import { useConnectionStore } from '../../stores/connectionStore';
import { useBookmarkStore } from '../../stores/bookmarkStore';
import * as api from '../../lib/tauri-api';
import { FileEditorModal } from './FileEditorModal';
import { useModalStore } from '../../stores/modalStore';
import { DiffViewerModal } from './DiffViewerModal';
import { openTerminalHere } from '../../lib/terminalHere';
import { createLink } from '../../lib/links';
import { downloadPacked } from '../../lib/packedDownload';
import { dragOutValue } from '../../lib/dragOut';
import { openChanged } from './ChangedDialog';
import { cellText, DEFAULT_COLUMNS, type IdNames } from './columns';
import type { ShownColumn } from '../../lib/viewPrefs';
import { ChangePermissionsModal } from './ChangePermissionsModal';
import { ImagePreviewModal } from './ImagePreviewModal';
import { SinglePropertiesModal } from './SinglePropertiesModal';
import { invoke } from '@tauri-apps/api/core';
import { productionWarning, guardProduction } from '../../lib/productionGuard';
import { deleteQuestion, scopeLine } from '../../lib/safeDelete';
import { useExternalEditStore } from '../../stores/externalEditStore';
import { webUrlFor } from '../../lib/connectionMeta';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Workflow as WorkflowIcon, Puzzle, SquareTerminal, History, PackageOpen } from 'lucide-react';
import { useWorkflowStore } from '../../stores/workflowStore';
import { usePluginStore } from '../../stores/pluginStore';
import { commandApplies, commandPlaces } from '../../lib/pluginContributions';
import { runCommandOnFiles } from '../../lib/pluginCommands';
import { runOnFiles } from '../workflows/WorkflowEditorTabPane';
import type { Workflow } from '../../lib/workflows/types';

const NO_WORKFLOWS: Workflow[] = [];
import { useClampedPosition, useMenuKeys } from '../../lib/useMenuKeys';
import type { RowAction } from '../../lib/fileActions';

interface FileRowProps {
  pane: 'local' | 'remote';
  entry: RemoteEntry;
  index: number;
  /** Id for the list's aria-activedescendant. */
  rowId: string;
  /** The keyboard cursor is on this row. */
  isCursor: boolean;
  /** Rows in the list (it is virtualized: most are not in the page). */
  setSize: number;
  isSelected: boolean;
  onSelect: (entry: RemoteEntry, index: number, e: React.MouseEvent) => void;
  onOpen: (entry: RemoteEntry) => void;
  compareActive?: boolean;
  opposingEntries?: RemoteEntry[];
  onBatchRename?: () => void;
  /** The columns after the name, with their widths. */
  columns?: ShownColumn[];
  /** User and group names by id (SFTP lists ids only). */
  idNames?: IdNames;
}

export function FileRow({
  pane,
  entry,
  index,
  rowId,
  isCursor,
  setSize,
  isSelected,
  onSelect,
  onOpen,
  compareActive,
  opposingEntries,
  onBatchRename,
  columns = DEFAULT_COLUMNS,
  idNames,
}: FileRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });
  const [editorOpen, setEditorOpen] = useState(false);
  const [isDiffOpen, setIsDiffOpen] = useState(false);
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
  const [permissionsModalOpen, setPermissionsModalOpen] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const isImage = /\.(png|jpe?g|gif|webp|svg|ico|bmp)$/i.test(entry.name);
  const menuRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const closeMenu = () => setMenuOpen(false);
  useMenuKeys(menuRef, closeMenu, menuOpen);
  const menuAt = useClampedPosition(menuRef, menuPos.x, menuPos.y, menuOpen);

  const {
    refreshLocal,
    refreshRemote,
    renameEntry,
    setDraggedItem,
    selectedLocalPaths,
    selectedRemotePaths,
    localGitStatuses,
    leftConnectionId,
  } = useFileSystemStore();

  const gitStatus = (pane === 'local' && !leftConnectionId)
    ? localGitStatuses[entry.name] || null
    : null;

  const activeConnection = useConnectionStore((s) => s.activeConnection);
  const lastConnectRequest = useConnectionStore((s) => s.lastConnectRequest);
  // The left pane can also be attached to a server (leftConnectionId).
  const isLocalFs = pane === 'local' && !leftConnectionId;
  const isSftpSupported = isLocalFs || (pane === 'remote' && !!lastConnectRequest && lastConnectRequest.protocol.toLowerCase() === 'sftp');
  const connectionId = pane === 'local' ? (leftConnectionId || 'local') : activeConnection?.connection_id || '';
  const notify = useToastStore.getState().addToast;
  const refreshPane = () => (pane === 'local' ? refreshLocal() : refreshRemote(connectionId));

  const pinItem = useBookmarkStore((s) => s.pinItem);
  const { confirm, prompt } = useModalStore();
  const unpinItem = useBookmarkStore((s) => s.unpinItem);
  // Bookmarks name the server of the pane this row is in (the left pane may
  // show a different server than the right one).
  const paneSession = useConnectionStore((s) => (isLocalFs ? undefined : s.sessions[connectionId]));
  const paneProfileId = paneSession?.profileId ?? null;
  const paneProfile = useConnectionStore((s) => (paneProfileId ? s.profiles.find((p) => p.id === paneProfileId) : undefined));
  const paneHost = paneSession?.info.host ?? null;
  const isPinned = useBookmarkStore((s) => s.isPinned)(
    entry.path,
    isLocalFs,
    isLocalFs ? null : paneProfileId || paneHost
  );
  const pinnedItems = useBookmarkStore((s) => s.pinnedItems);
  const allWorkflows = useWorkflowStore((s) => s.workflows);
  const pluginCommands = usePluginStore((s) => s.registeredCommands);
  /** The files a menu action is for: the selection if this row is in it, else this row. */
  const selectedFiles = () => {
    const fs = useFileSystemStore.getState();
    const selected = pane === 'local' ? fs.selectedLocalPaths : fs.selectedRemotePaths;
    const entries = pane === 'local' ? fs.localEntries : fs.remoteEntries;
    const paths = selected.has(entry.path) && selected.size > 1 ? Array.from(selected) : [entry.path];
    return paths
      .map((p) => entries.find((e) => e.path === p) ?? (p === entry.path ? entry : undefined))
      .filter((e): e is RemoteEntry => !!e && e.path !== 'PARENT_DIR')
      .map((e) => ({ name: e.name, path: e.path, isDir: e.entry_type === 'directory', size: e.size ?? 0 }));
  };
  const menuPluginCommands = menuOpen
    ? pluginCommands.filter((c) => commandPlaces(c).includes('file-menu') && commandApplies(c, selectedFiles()))
    : [];
  const fileMenuWorkflows = menuOpen
    ? allWorkflows.filter((w) => w.enabled && w.trigger.type === 'manual' && w.trigger.inFileMenu)
    : NO_WORKFLOWS;

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    if (menuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [menuOpen]);

  const handleClick = (e: React.MouseEvent) => {
    if (entry.path === 'PARENT_DIR') return;
    onSelect(entry, index, e);
  };

  const handleDoubleClick = async () => {
    if (entry.entry_type === 'directory') {
      onOpen(entry);
    } else if (entry.entry_type === 'symlink') {
      // A link may point at a folder or a file: if it lists, it is a folder.
      try {
        if (isLocalFs) await api.listLocalDirectory(entry.path);
        else await api.listDirectory(connectionId, entry.path);
        onOpen({ ...entry, entry_type: 'directory' });
      } catch {
        if (isImage) setImagePreviewOpen(true);
        else setEditorOpen(true);
      }
    } else if (entry.entry_type === 'file') {
      if (compareActive && opposingEntries) {
        const entryName = entry.name.replace(/[/\\]$/, '').toLowerCase();
        const opposing = opposingEntries.find((o) => {
          const opposingName = o.name.replace(/[/\\]$/, '').toLowerCase();
          return opposingName === entryName && o.entry_type === entry.entry_type;
        });
        if (opposing) {
          setIsDiffOpen(true);
          return;
        }
      }
      
      if (isImage) {
        setImagePreviewOpen(true);
      } else {
        setEditorOpen(true);
      }
    }
  };

  // Keys pressed in the list (Enter, F2, the menu key) for this row.
  useEffect(() => {
    const onAction = (e: Event) => {
      const { pane: p, path, action } = (e as CustomEvent<{ pane: string; path: string; action: RowAction }>).detail;
      if (p !== pane || path !== entry.path) return;
      if (action === 'open') void handleDoubleClick();
      else if (action === 'rename') void handleRename();
      else if (action === 'menu') {
        const box = rowRef.current?.getBoundingClientRect();
        setMenuPos({ x: (box?.left ?? 0) + 32, y: (box?.bottom ?? 0) - 4 });
        setMenuOpen(true);
      }
    };
    window.addEventListener('file-row-action', onAction);
    return () => window.removeEventListener('file-row-action', onAction);
  });

  const handleDragStart = (e: React.DragEvent) => {
    if (entry.path === 'PARENT_DIR') {
      e.preventDefault();
      return;
    }
    const dragPayload = { pane, entry };
    setDraggedItem(dragPayload);

    e.dataTransfer.setData('application/json', JSON.stringify(dragPayload));
    e.dataTransfer.setData('text/plain', JSON.stringify(dragPayload));
    e.dataTransfer.effectAllowed = 'copyMove';

    if (isLocalFs && entry.entry_type === 'file') {
      const fileUrl = `file:///${entry.path.replace(/\\/g, '/')}`;
      e.dataTransfer.setData('DownloadURL', `application/octet-stream:${entry.name}:${fileUrl}`);
    }
    // A server file dropped on Explorer or the desktop downloads there (Windows).
    if (!isLocalFs && entry.entry_type === 'file' && connectionId) {
      const value = dragOutValue(connectionId, entry.path, entry.name);
      if (value) e.dataTransfer.setData('DownloadURL', value);
    }

    // Create a visual Windows-style drag image
    const selectedPaths = pane === 'local' ? selectedLocalPaths : selectedRemotePaths;
    const dragCount = selectedPaths.size;
    const fileCount = isSelected && dragCount > 1 ? dragCount : 1;

    const dragImage = document.createElement('div');
    dragImage.id = 'custom-drag-image';
    dragImage.style.position = 'absolute';
    dragImage.style.top = '-1000px';
    dragImage.style.left = '-1000px';
    dragImage.style.padding = '6px 12px';
    dragImage.style.background = '#001e2b'; // MongoDB Dark Slate
    dragImage.style.color = '#ffffff';
    dragImage.style.border = '1px solid #00b857'; // MongoDB Green border
    dragImage.style.borderRadius = '8px';
    dragImage.style.boxShadow = '0 4px 12px rgba(0, 0, 0, 0.15)';
    dragImage.style.display = 'flex';
    dragImage.style.alignItems = 'center';
    dragImage.style.gap = '8px';
    dragImage.style.fontFamily = "'Inter', sans-serif";
    dragImage.style.fontSize = '11px';
    dragImage.style.fontWeight = '700';
    dragImage.style.zIndex = '99999';
    dragImage.style.pointerEvents = 'none';

    dragImage.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#00b857" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <rect width="14" height="14" x="8" y="8" rx="2" ry="2"/>
        <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>
      </svg>
      <span>Copying ${fileCount} ${fileCount === 1 ? 'item' : 'items'}</span>
    `;

    document.body.appendChild(dragImage);
    e.dataTransfer.setDragImage(dragImage, 15, 15);
  };

  const handleDragEnd = () => {
    const elem = document.getElementById('custom-drag-image');
    if (elem) {
      elem.remove();
    }
    setTimeout(() => {
      setDraggedItem(null);
    }, 200);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (entry.path === 'PARENT_DIR') return;
    
    // If the right-clicked item is not selected, select it exclusively.
    // If it is already selected, keep the selection!
    if (!isSelected) {
      onSelect(entry, index, e);
    }
    setMenuPos({ x: e.clientX, y: e.clientY });
    setMenuOpen(true);
  };

  const getFilename = (path: string) => path.split(/[/\\]/).pop() || '';

  const handleTransfer = async () => {
    setMenuOpen(false);
    if (!activeConnection) return;
    const name = getFilename(entry.path);
    const isUpload = pane === 'local';

    const selectedPaths = pane === 'local' ? selectedLocalPaths : selectedRemotePaths;
    let files = [{
      name,
      path: entry.path,
      size: entry.size || 0
    }];

    if (selectedPaths.has(entry.path) && selectedPaths.size > 1) {
      if (isUpload) {
        const localEntries = useFileSystemStore.getState().localEntries;
        files = Array.from(selectedLocalPaths).map(path => {
          const e = localEntries.find(le => le.path === path);
          if (!e) return null;
          return {
            name: getFilename(e.path),
            path: e.path,
            size: e.size || 0
          };
        }).filter((f): f is { name: string; path: string; size: number } => !!f);
      } else {
        const remoteEntries = useFileSystemStore.getState().remoteEntries;
        files = Array.from(selectedRemotePaths).map(path => {
          const e = remoteEntries.find(re => re.path === path);
          if (!e) return null;
          return {
            name: getFilename(e.path),
            path: e.path,
            size: e.size || 0
          };
        }).filter((f): f is { name: string; path: string; size: number } => !!f);
      }
    }

    window.dispatchEvent(new CustomEvent('trigger-transfer-queue', {
      detail: { isUpload, files }
    }));
  };

  const handleRename = async () => {
    setMenuOpen(false);
    const newName = await prompt('Rename Item', 'Enter new name:', entry.name);
    if (!newName || newName === entry.name) return;

    if (/[/\\]/.test(newName)) {
      notify('A name cannot contain / or \\.', 'error', 5000);
      return;
    }
    const newPath = joinPath(getParentPath(entry.path, isLocalFs), newName, isLocalFs);

    try {
      await renameEntry(connectionId, entry.path, newPath);
    } catch (err) {
      notify('Rename failed: ' + err, 'error', 8000);
    }
  };

  const handleDelete = async () => {
    setMenuOpen(false);
    const selectedPaths = pane === 'local' ? selectedLocalPaths : selectedRemotePaths;
    
    // Determine which files to delete
    const pathsToDelete = selectedPaths.has(entry.path) && selectedPaths.size > 1
      ? Array.from(selectedPaths)
      : [entry.path];

    const warning = productionWarning(connectionId);
    const listed = pane === 'local' ? useFileSystemStore.getState().localEntries : useFileSystemStore.getState().remoteEntries;
    const targets = pathsToDelete.map((p) => ({ path: p, isDir: listed.find((e) => e.path === p)?.entry_type === 'directory' }));
    // What will happen: to the bin, to the Recycle Bin, or erased (Settings → Safety).
    const q = deleteQuestion(connectionId, targets, !!warning);
    // Folders or many items: say how much that is (counted on the server).
    const scope = await scopeLine(connectionId, targets);
    if (!await confirm(q.title, q.message + (scope ? `\n\n${scope}` : '') + warning, { danger: q.danger, confirmLabel: q.confirmLabel })) return;

    // Make the store's selection match what is being deleted, then let it
    // delete item by item (it carries on past failures and reports them).
    const store = useFileSystemStore.getState();
    if (pane === 'local') store.selectLocalPaths(pathsToDelete, true);
    else store.selectRemotePaths(pathsToDelete, true);
    try {
      await store.deleteSelected(connectionId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed: ' + err, 'error', 10000);
    }
  };

  const handleNewFolder = async () => {
    setMenuOpen(false);
    const name = await prompt('New Folder', 'Enter name for the new folder:');
    if (!name) return;

    const parentPath = entry.entry_type === 'directory' ? entry.path : getParentPath(entry.path, isLocalFs);
    const newPath = joinPath(parentPath, name, isLocalFs);
    try {
      await api.createDirectory(connectionId, newPath, true);
      await refreshPane();
    } catch (err) {
      notify('Failed to create folder: ' + err, 'error', 8000);
    }
  };

  const handleNewFile = async () => {
    setMenuOpen(false);
    const name = await prompt('New File', 'Enter name for the new file:');
    if (!name) return;

    const parentPath = entry.entry_type === 'directory' ? entry.path : getParentPath(entry.path, isLocalFs);
    const newPath = joinPath(parentPath, name, isLocalFs);
    try {
      await api.writeFileContent(connectionId, newPath, '');
      await refreshPane();
    } catch (err) {
      notify('Failed to create file: ' + err, 'error', 8000);
    }
  };

  const handleProperties = () => {
    setMenuOpen(false);
    setPropertiesOpen(true);
  };

  const handleRefresh = () => {
    setMenuOpen(false);
    refreshPane();
  };

  const handlePermissions = () => {
    setMenuOpen(false);
    setPermissionsModalOpen(true);
  };

  const handleCompress = async () => {
    setMenuOpen(false);
    const selectedPaths = pane === 'local' ? selectedLocalPaths : selectedRemotePaths;
    const { localPath, remotePath } = useFileSystemStore.getState();
    
    let itemsToCompress = [entry.path];
    if (selectedPaths.has(entry.path)) {
      itemsToCompress = Array.from(selectedPaths);
    }

    const defaultArchiveName = (itemsToCompress.length === 1 ? entry.name : 'archive') + '.zip';
    const archiveName = await prompt(
      'Compress to Archive',
      'Enter name of destination archive (must end in .zip or .tar.gz):',
      defaultArchiveName
    );
    if (!archiveName) return;

    if (!archiveName.endsWith('.zip') && !archiveName.endsWith('.tar.gz') && !archiveName.endsWith('.tgz')) {
      notify('The archive name must end with .zip, .tar.gz or .tgz.', 'error', 6000);
      return;
    }

    try {
      if (isLocalFs) {
        const destPath = joinPath(localPath, archiveName, true);
        notify('Compressing…', 'info', 3000);
        await invoke('compress_local', { sources: itemsToCompress, destArchive: destPath });
        notify('Archive created.', 'success');
        await refreshLocal();
      } else {
        const lastConnectRequest = useConnectionStore.getState().lastConnectRequest;
        if (!lastConnectRequest) {
          notify('SSH credentials not found. Reconnect to enable remote compression.', 'error', 8000);
          return;
        }

        if (lastConnectRequest.protocol.toLowerCase() !== 'sftp') {
          notify('Remote compression and extraction need an SFTP (SSH) connection.', 'error', 8000);
          return;
        }

        const credentials = useConnectionStore.getState().sshCredentials()!;

        const destArchive = archiveName;
        notify(`Compressing on ${credentials.host}…`, 'info', 3000);
        
        const sourcesBasenames = itemsToCompress.map((p) => {
          return p.split(/[/\\]/).pop() || p;
        });

        await invoke('compress_remote', {
          credentials,
          parentDir: remotePath,
          sources: sourcesBasenames,
          destArchiveName: destArchive,
        });
        notify('Archive created.', 'success');
        await refreshRemote(connectionId);
      }
    } catch (err) {
      notify('Compression failed: ' + err, 'error', 10000);
    }
  };

  const handleExtract = async () => {
    setMenuOpen(false);
    const { localPath, remotePath } = useFileSystemStore.getState();
    const defaultDest = pane === 'local' ? localPath : remotePath;
    const destDir = await prompt(
      'Extract Archive',
      'Enter destination directory path for extraction:',
      defaultDest
    );
    if (!destDir) return;

    try {
      if (isLocalFs) {
        notify('Extracting…', 'info', 3000);
        await invoke('decompress_local', { archivePath: entry.path, destDir });
        notify('Archive extracted.', 'success');
        await refreshLocal();
      } else {
        const lastConnectRequest = useConnectionStore.getState().lastConnectRequest;
        if (!lastConnectRequest) {
          notify('SSH credentials not found. Reconnect to enable remote extraction.', 'error', 8000);
          return;
        }

        if (lastConnectRequest.protocol.toLowerCase() !== 'sftp') {
          notify('Remote compression and extraction need an SFTP (SSH) connection.', 'error', 8000);
          return;
        }

        const credentials = useConnectionStore.getState().sshCredentials()!;

        notify(`Extracting on ${credentials.host}…`, 'info', 3000);
        await invoke('decompress_remote', {
          credentials,
          archivePath: entry.path,
          destDir,
        });
        notify('Archive extracted.', 'success');
        await refreshRemote(connectionId);
      }
    } catch (err) {
      notify('Extraction failed: ' + err, 'error', 10000);
    }
  };

  // Calculate comparison visual highlight (ignoring parent navigation folders)
  let compareClass = '';
  if (compareActive && opposingEntries && entry.name !== '..' && entry.name !== '.') {
    const entryName = entry.name.replace(/[/\\]$/, '').toLowerCase();
    const opposing = opposingEntries.find((o) => {
      const opposingName = o.name.replace(/[/\\]$/, '').toLowerCase();
      return opposingName === entryName && o.entry_type === entry.entry_type;
    });
    if (!opposing) {
      compareClass = 'bg-accent-green/5 border-l-2 border-accent-green/50 hover:bg-accent-green/10';
    } else if (entry.entry_type === 'file' && entry.size !== opposing.size) {
      compareClass = 'bg-accent-amber/5 border-l-2 border-accent-amber/50 hover:bg-accent-amber/10';
    } else if (entry.entry_type === 'file' && entry.size === opposing.size) {
      compareClass = 'opacity-40 hover:opacity-90 transition-opacity duration-150';
    }
  }

  const rowLabel =
    entry.path === 'PARENT_DIR'
      ? 'Up to the parent folder'
      : [
          entry.name,
          entry.entry_type === 'directory' ? 'folder' : entry.entry_type === 'symlink' ? 'link' : formatBytes(entry.size),
          entry.modified ? `modified ${formatDate(entry.modified)}` : '',
          gitStatus ? `git ${gitStatus}` : '',
        ]
          .filter(Boolean)
          .join(', ');

  return (
    <>
      <div
        ref={rowRef}
        id={rowId}
        role="option"
        aria-selected={isSelected}
        aria-setsize={setSize}
        aria-posinset={index + 1}
        aria-label={rowLabel}
        data-cursor={isCursor ? 'true' : undefined}
        data-path={entry.path}
        draggable={entry.path !== 'PARENT_DIR' ? 'true' : 'false'}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragOver={(e) => {
          e.preventDefault();
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'copy';
          }
        }}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        // One height for every row (the list is virtual: a taller row would run into the next).
        className={`draggable-row flex items-center gap-2 px-3 h-8 whitespace-nowrap cursor-pointer transition-all duration-75 group select-none
                    ${isSelected
                      ? 'bg-brand-600/15 border-l-2 border-brand-500'
                      : compareClass
                      ? compareClass
                      : 'border-l-2 border-transparent hover:bg-surface-hover'
                    }`}
      >
        {/* Icon */}
        <div className="shrink-0">
          <FileIcon entry={entry} />
        </div>

        {/* Name */}
        <div className="flex-1 min-w-0 flex items-center gap-1.5">
          <span
            className={`text-xs truncate block
                        ${entry.entry_type === 'directory' ? 'font-medium' : ''}
                        ${isSelected ? 'text-brand-600 dark:text-brand-300 font-medium' : 'text-text-primary'}`}
          >
            {entry.name}
          </span>
          {gitStatus && (
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                gitStatus === 'staged'
                  ? 'bg-emerald-500 shadow-sm shadow-emerald-500/30'
                  : gitStatus === 'modified'
                  ? 'bg-amber-500 shadow-sm shadow-amber-500/30'
                  : 'bg-slate-400 dark:bg-slate-500'
              }`}
              title={`Git: ${gitStatus}`}
            />
          )}
        </div>

        {columns.map((c) => {
          const text = entry.path === 'PARENT_DIR' ? '' : cellText(c.id, entry, idNames);
          return (
            <div key={c.id} style={{ width: c.width }} className="text-right shrink-0 truncate" title={text}>
              <span className={`text-[11px] text-text-muted ${c.id === 'perms' ? 'font-mono' : c.id === 'modified' ? 'tabular-nums' : ''}`}>
                {text}
              </span>
            </div>
          );
        })}
      </div>

      {/* Context Menu Portal (Simplified absolute layout) */}
      {menuOpen && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${entry.name}`}
          onContextMenu={(e) => e.preventDefault()}
          className="file-menu fixed z-50 min-w-[160px] bg-surface-1/95 backdrop-blur-md border border-border shadow-2xl rounded-lg py-1 text-xs"
          style={{ top: menuAt.top, left: menuAt.left }}
        >
          {activeConnection && (
            <button
              role="menuitem"
              type="button"
              onClick={handleTransfer}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
            >
              {pane === 'local' ? (
                <>
                  <ArrowUpRight size={12} />
                  <span>Upload</span>
                </>
              ) : (
                <>
                  <ArrowDownLeft size={12} />
                  <span>Download</span>
                </>
              )}
            </button>
          )}

          {entry.entry_type === 'file' && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setMenuOpen(false);
                if (isImage) {
                  setImagePreviewOpen(true);
                } else {
                  setEditorOpen(true);
                }
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
            >
              <Eye size={12} />
              <span>{isImage ? 'View Image' : 'View / Edit File'}</span>
            </button>
          )}

          {entry.entry_type === 'file' && !isLocalFs && (
            <button
              role="menuitem"
              type="button"
              onClick={async () => {
                setMenuOpen(false);
                if (!(await guardProduction(connectionId, 'edit', `Open “${entry.name}” in your editor. Every save uploads it to the server.`))) return;
                try {
                  await useExternalEditStore.getState().open(connectionId, entry.path);
                  notify(`Editing ${entry.name}: saves are uploaded automatically.`, 'info', 4000);
                } catch (err) {
                  notify(`Could not open ${entry.name}: ${err}`, 'error', 8000);
                }
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
              title="Opens a copy in your editor (set it in Settings); every save is uploaded"
            >
              <FilePen size={12} />
              <span>Edit in My Editor</span>
            </button>
          )}

          {entry.entry_type === 'file' && opposingEntries && opposingEntries.some(o => o.name.replace(/[/\\]$/, '').toLowerCase() === entry.name.replace(/[/\\]$/, '').toLowerCase() && o.entry_type === 'file') && (
            <button
              role="menuitem"
              type="button"
              onClick={() => { setMenuOpen(false); setIsDiffOpen(true); }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
            >
              <GitCompare size={12} />
              <span>Compare / View Diff</span>
            </button>
          )}

          {pane === 'remote' && isSftpSupported && !leftConnectionId && entry.entry_type === 'directory' && entry.path !== 'PARENT_DIR' && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setMenuOpen(false);
                void downloadPacked(connectionId, entry, useFileSystemStore.getState().localPath);
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
              title="The server packs the folder, it downloads as one file and is unpacked here: much faster for folders of many small files"
            >
              <PackageOpen size={12} />
              <span>Download Packed (Faster)</span>
            </button>
          )}

          {isSftpSupported && entry.path !== 'PARENT_DIR' && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setMenuOpen(false);
                void createLink(pane, entry);
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
              title="A symbolic link that opens this, for example current → releases/42"
            >
              <Link2 size={12} />
              <span>Create Link…</span>
            </button>
          )}

          {entry.entry_type === 'directory' && entry.path !== 'PARENT_DIR' && (isLocalFs || connectionId) && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setMenuOpen(false);
                openChanged({ pane, connectionId: isLocalFs ? 'local' : connectionId, root: entry.path });
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
              title="Files changed recently in this folder and the ones in it"
            >
              <History size={12} />
              <span>Find What Changed…</span>
            </button>
          )}

          {pane === 'remote' && isSftpSupported && entry.entry_type === 'directory' && entry.name !== '..' && entry.name !== '.' && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setMenuOpen(false);
                openTerminalHere(entry.path);
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
              title="Opens the SSH tab in this folder"
            >
              <SquareTerminal size={12} />
              <span>Open Terminal Here</span>
            </button>
          )}

          {entry.entry_type === 'directory' && entry.name !== '..' && entry.name !== '.' && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setMenuOpen(false);
                if (isPinned) {
                  const key = isLocalFs ? null : paneProfileId || paneHost;
                  const pin = pinnedItems.find(p => p.path === entry.path && p.isLocal === isLocalFs && (p.connectionId === key || p.host === key));
                  if (pin) unpinItem(pin.id);
                } else {
                  pinItem(
                    entry.name,
                    entry.path,
                    isLocalFs,
                    isLocalFs ? null : paneProfileId,
                    isLocalFs ? null : paneHost
                  );
                }
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
            >
              <Pin size={12} className="rotate-45" />
              <span>{isPinned ? 'Unpin Folder' : 'Pin Folder'}</span>
            </button>
          )}

          {entry.name !== '..' && entry.name !== '.' && (
            <button
              role="menuitem"
              type="button"
              disabled={!isSftpSupported}
              onClick={handleCompress}
              className={`flex items-center gap-2 w-full px-3 py-1.5 transition-colors text-left border-none bg-transparent ${
                isSftpSupported 
                  ? 'hover:bg-brand-500 hover:text-white cursor-pointer' 
                  : 'opacity-40 cursor-not-allowed text-text-muted'
              }`}
            >
              <FileArchive size={12} />
              <span>Compress to Archive{!isSftpSupported && ' (SFTP Only)'}</span>
            </button>
          )}

          {entry.entry_type === 'file' && /\.(zip|tar\.gz|tgz|tar)$/i.test(entry.name) && (
            <button
              role="menuitem"
              type="button"
              disabled={!isSftpSupported}
              onClick={handleExtract}
              className={`flex items-center gap-2 w-full px-3 py-1.5 transition-colors text-left border-none bg-transparent ${
                isSftpSupported 
                  ? 'hover:bg-brand-500 hover:text-white cursor-pointer' 
                  : 'opacity-40 cursor-not-allowed text-text-muted'
              }`}
            >
              <FolderPlus size={12} />
              <span>Extract Archive{!isSftpSupported && ' (SFTP Only)'}</span>
            </button>
          )}

          <button
            role="menuitem"
            type="button"
            onClick={() => {
              setMenuOpen(false);
              navigator.clipboard.writeText(entry.path).then(
                () => notify('Path copied to clipboard.', 'success', 2500),
                (err) => notify('Could not copy: ' + err, 'error')
              );
            }}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <Copy size={12} />
            <span>Copy Absolute Path</span>
          </button>

          {menuPluginCommands.map((cmd) => (
            <button
              role="menuitem"
              type="button"
              key={`${cmd.pluginId}/${cmd.id}`}
              onClick={() => {
                setMenuOpen(false);
                void runCommandOnFiles(cmd.pluginId, cmd.id, cmd.title, selectedFiles(), isLocalFs ? null : connectionId);
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
              title={`From the plugin ${cmd.pluginName}`}
            >
              <Puzzle size={12} />
              <span className="truncate">{cmd.title}</span>
            </button>
          ))}

          {fileMenuWorkflows.map((wf) => (
            <button
              role="menuitem"
              type="button"
              key={wf.id}
              onClick={() => {
                setMenuOpen(false);
                const selected = pane === 'local' ? selectedLocalPaths : selectedRemotePaths;
                const paths = selected.has(entry.path) && selected.size > 1 ? Array.from(selected) : [entry.path];
                const files = paths.map((p) => ({ path: p, name: p.split(/[/\\]/).pop() || p }));
                void runOnFiles(wf.id, files, isLocalFs ? null : connectionId);
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
              title={wf.description || 'Run this workflow on the selected item(s)'}
            >
              <WorkflowIcon size={12} />
              <span className="truncate">Run “{wf.name}”</span>
            </button>
          ))}

          {pane === 'remote' && activeConnection && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setMenuOpen(false);
                const link = `${activeConnection.protocol.toLowerCase()}://${activeConnection.host}${entry.path}`;
                navigator.clipboard.writeText(link).then(
                  () => notify('Link copied to clipboard.', 'success', 2500),
                  (err) => notify('Could not copy: ' + err, 'error')
                );
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
            >
              <Link2 size={12} />
              <span>Copy Connection Link</span>
            </button>
          )}

          {paneProfile && (() => {
            const url = webUrlFor(paneProfile, entry.path);
            const btn = 'flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer';
            if (!paneProfile.options?.ui_web_url) {
              return (
                <button
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    window.dispatchEvent(new CustomEvent('edit-connection-profile', { detail: paneProfile.id }));
                  }}
                  className={btn}
                  title="Tell FilePilot the website address of this server to copy file URLs"
                >
                  <Globe size={12} />
                  <span>Set up Web URL…</span>
                </button>
              );
            }
            if (!url) return null;
            return (
              <>
                <button
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    navigator.clipboard.writeText(url).then(
                      () => notify(`Copied ${url}`, 'success', 3000),
                      (err) => notify('Could not copy: ' + err, 'error')
                    );
                  }}
                  className={btn}
                >
                  <Globe size={12} />
                  <span>Copy Web URL</span>
                </button>
                <button
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    openUrl(url).catch((err) => notify('Could not open the browser: ' + err, 'error'));
                  }}
                  className={btn}
                >
                  <ExternalLink size={12} />
                  <span>Open in Browser</span>
                </button>
              </>
            );
          })()}

          {pane === 'remote' && activeConnection?.capabilities?.can_presign && entry.entry_type === 'file' && (
            <button
              role="menuitem"
              type="button"
              onClick={async () => {
                setMenuOpen(false);
                const input = window.prompt('Share link valid for how many hours? (max 168)', '24');
                if (input === null) return;
                const hours = Math.min(168, Math.max(1, parseFloat(input) || 24));
                try {
                  const url = await api.generateShareLink(
                    activeConnection.connection_id,
                    entry.path,
                    Math.round(hours * 3600)
                  );
                  await navigator.clipboard.writeText(url);
                  notify(`Share link copied (valid for ${hours} h). Anyone with the link can download this file.`, 'success', 6000);
                } catch (err) {
                  notify(`Could not create a share link: ${err}`, 'error', 8000);
                }
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
            >
              <Link2 size={12} />
              <span>Copy Share Link (pre-signed)…</span>
            </button>
          )}

          <button
            role="menuitem"
            type="button"
            onClick={handleNewFolder}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <FolderPlus size={12} />
            <span>New Folder…</span>
          </button>

          <button
            role="menuitem"
            type="button"
            onClick={handleNewFile}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <FilePlus size={12} className="text-blue-500" />
            <span>New File…</span>
          </button>

          <button
            role="menuitem"
            type="button"
            onClick={handleRename}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <Edit2 size={12} />
            <span>Rename…</span>
          </button>

          <button
            role="menuitem"
            type="button"
            onClick={() => {
              setMenuOpen(false);
              if (onBatchRename) onBatchRename();
            }}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <Type size={12} />
            <span>Batch Rename…</span>
          </button>

          <button
            role="menuitem"
            type="button"
            onClick={handlePermissions}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <ShieldCheck size={12} />
            <span>Permissions (chmod)…</span>
          </button>

          <button
            role="menuitem"
            type="button"
            onClick={handleRefresh}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <RefreshCw size={12} />
            <span>Refresh</span>
          </button>

          <button
            role="menuitem"
            type="button"
            onClick={handleProperties}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-brand-500 hover:text-white transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <Info size={12} className="text-cyan-500" />
            <span>Properties</span>
          </button>

          <div role="separator" className="border-t border-border my-1" />

          <button
            role="menuitem"
            type="button"
            onClick={handleDelete}
            className="flex items-center gap-2 w-full px-3 py-1.5 hover:bg-accent-red/20 text-accent-red hover:text-accent-red transition-colors text-left border-none bg-transparent cursor-pointer"
          >
            <Trash2 size={12} />
            <span>Delete</span>
          </button>
        </div>,
        document.body
      )}

      {editorOpen && createPortal(
        <FileEditorModal
          isOpen={editorOpen}
          onClose={() => setEditorOpen(false)}
          connectionId={connectionId}
          filePath={entry.path}
          fileName={entry.name}
        />,
        document.body
      )}

      {isDiffOpen && (() => {
        const entryName = entry.name.replace(/[/\\]$/, '').toLowerCase();
        const opposing = opposingEntries?.find((o) => o.name.replace(/[/\\]$/, '').toLowerCase() === entryName);
        if (!opposing) return null;
        return createPortal(
          <DiffViewerModal
            isOpen={isDiffOpen}
            onClose={() => setIsDiffOpen(false)}
            localFilePath={pane === 'local' ? entry.path : opposing.path}
            remoteFilePath={pane === 'local' ? opposing.path : entry.path}
            fileName={entry.name}
          />,
          document.body
        );
      })()}

      {imagePreviewOpen && createPortal(
        <ImagePreviewModal
          isOpen={imagePreviewOpen}
          onClose={() => setImagePreviewOpen(false)}
          connectionId={connectionId}
          filePath={entry.path}
          fileName={entry.name}
          fileSize={entry.size}
        />,
        document.body
      )}
      {permissionsModalOpen && createPortal(
        <ChangePermissionsModal
          isOpen={true}
          onClose={() => setPermissionsModalOpen(false)}
          connectionId={connectionId}
          entry={entry}
          onSuccess={refreshPane}
        />,
        document.body
      )}
      {propertiesOpen && createPortal(
        <SinglePropertiesModal
          isOpen={propertiesOpen}
          onClose={() => setPropertiesOpen(false)}
          entry={entry}
          pane={pane}
          connectionId={connectionId}
          protocol={isLocalFs ? 'Local' : pane === 'local' ? 'Remote' : activeConnection?.protocol.toUpperCase() || 'Remote'}
        />,
        document.body
      )}
    </>
  );
}

function FileIcon({ entry }: { entry: RemoteEntry }) {
  const size = 14;
  const baseClass = 'shrink-0';

  if (entry.entry_type === 'directory') {
    return <Folder size={size} className={`${baseClass} text-brand-400`} />;
  }
  if (entry.entry_type === 'symlink') {
    return <Link2 size={size} className={`${baseClass} text-accent-cyan`} />;
  }

  const ext = getFileExtension(entry.name);

  // Map extensions to icons with colors
  const imageExts = ['jpg', 'jpeg', 'png', 'gif', 'svg', 'webp', 'bmp', 'ico'];
  const videoExts = ['mp4', 'mov', 'avi', 'mkv', 'webm'];
  const audioExts = ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'];
  const codeExts = ['ts', 'tsx', 'js', 'jsx', 'rs', 'py', 'go', 'java', 'c', 'cpp', 'h', 'css', 'html', 'json', 'yaml', 'yml', 'toml', 'xml', 'sh', 'bash'];
  const archiveExts = ['zip', 'tar', 'gz', 'bz2', 'xz', '7z', 'rar'];
  const docExts = ['md', 'txt', 'pdf', 'doc', 'docx', 'rtf'];

  if (imageExts.includes(ext)) return <FileImage size={size} className={`${baseClass} text-accent-green`} />;
  if (videoExts.includes(ext)) return <FileVideo size={size} className={`${baseClass} text-accent-red`} />;
  if (audioExts.includes(ext)) return <FileAudio size={size} className={`${baseClass} text-accent-amber`} />;
  if (codeExts.includes(ext)) return <FileCode size={size} className={`${baseClass} text-accent-cyan`} />;
  if (archiveExts.includes(ext)) return <FileArchive size={size} className={`${baseClass} text-text-muted`} />;
  if (docExts.includes(ext)) return <FileText size={size} className={`${baseClass} text-text-secondary`} />;

  return <File size={size} className={`${baseClass} text-text-muted`} />;
}
