import { useCallback, useEffect, useState } from 'react';
import { FileBrowser } from '../components/file-browser/FileBrowser';
import { SplitPane } from '../components/layout/SplitPane';
import { useFileSystemStore, getParentPath, joinPath } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useModalStore } from '../stores/modalStore';
import { useTransferStore, waitForTransfer } from '../stores/transferStore';
import { useToastStore } from '../stores/toastStore';
import type { RemoteEntry } from '../types/file';
import { AlertTriangle, X, File, ArrowRight, GitCompare } from 'lucide-react';
import { DiffViewerModal } from '../components/file-browser/DiffViewerModal';
import { downloadNames } from '../lib/winname';
import * as api from '../lib/tauri-api';
import { formatBytes } from '../lib/formatters';
import { guardProduction } from '../lib/productionGuard';

export function DualPaneView() {
  const {
    localPath, localEntries, localLoading, localError,
    remotePath, remoteEntries, remoteLoading, remoteError,
    selectedLocalPaths, selectedRemotePaths,
    navigateLocal, navigateRemote,
    refreshLocal, refreshRemote,
    updateTabConnection,
    encryptionEnabled,
    encryptionPassword,
  } = useFileSystemStore();
  const { prompt } = useModalStore();

  const activeConnection = useConnectionStore((s) => s.activeConnection);
  

  
    
  const [dryRunActive, setDryRunActive] = useState(false);
  const [simulationData, setSimulationData] = useState<{
    isUpload: boolean;
    files: { name: string; action: 'copy' | 'overwrite'; path: string; size: number }[];
  } | null>(null);

  // Overwrite conflict resolution states
  const [conflictQueue, setConflictQueue] = useState<{
    isUpload: boolean;
    currentConflict: { name: string; path: string; size: number };
    remainingConflicts: { name: string; path: string; size: number }[];
    resolvedFiles: { name: string; action: 'copy' | 'overwrite'; path: string; size: number; renameDestName?: string }[];
  } | null>(null);
  const [conflictAction, setConflictAction] = useState<'overwrite' | 'newer' | 'differentSize' | 'differentSizeOrNewer' | 'rename' | 'skip'>('overwrite');
  const [applyToAll, setApplyToAll] = useState(false);
  /** The conflicting pair open side by side (this computer's copy left). */
  const [conflictDiff, setConflictDiff] = useState<{ local: string; remote: string; name: string } | null>(null);

  const executeTransfer = async (isUpload: boolean, files: { name: string; action: 'copy' | 'overwrite'; path: string; size: number; renameDestName?: string }[]) => {
    const leftConnectionId = useFileSystemStore.getState().leftConnectionId;
    const rightConnectionId = activeConnection?.connection_id || null;
    const isOnline = useTransferStore.getState().isOnline;

    if (!rightConnectionId && !leftConnectionId) return;

    // Replacing files on a production server asks first.
    const replacing = files.filter((f) => f.action === 'overwrite' && !f.renameDestName);
    if (replacing.length) {
      const destConn = isUpload ? rightConnectionId : leftConnectionId;
      const list = replacing.slice(0, 5).map((f) => `• ${f.name}`).join('\n') + (replacing.length > 5 ? `\n…and ${replacing.length - 5} more` : '');
      if (!(await guardProduction(destConn, 'overwrite', `Replace ${replacing.length} existing file${replacing.length !== 1 ? 's' : ''}:\n${list}`))) return;
    }

    // Downloads to this computer: names it cannot hold (a:b.txt, CON) or that
    // differ only in case get a name that works, and the user is told.
    if (!isUpload && !leftConnectionId) {
      const onWindows = navigator.userAgent.includes('Windows');
      const caseInsensitive = onWindows || navigator.userAgent.includes('Mac');
      const wanted = files.map((f) => f.renameDestName || f.name);
      const got = downloadNames(wanted, useFileSystemStore.getState().localEntries.map((e) => e.name), onWindows, caseInsensitive);
      const changed = wanted.flatMap((w, i) => (w !== got[i] ? [`${w} → ${got[i]}`] : []));
      if (changed.length) {
        files = files.map((f, i) => (wanted[i] === got[i] ? f : { ...f, renameDestName: got[i] }));
        useToastStore.getState().addToast(
          `Saved under a name this computer allows: ${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}.`,
          'info',
          8000
        );
      }
    }

    // Destination paths: the right pane is always remote; the left pane is
    // the local disk unless it shows a connection too.
    const remoteDest = (name: string) =>
      remotePath === '.' || remotePath === '' ? name : joinPath(remotePath, name, false);
    const leftDest = (name: string) =>
      leftConnectionId && (localPath === '.' || localPath === '') ? name : joinPath(localPath, name, !leftConnectionId);

    if (!isOnline) {
      // The offline queue replays plain uploads/downloads between the local
      // disk and the right-hand server.
      if (leftConnectionId || !rightConnectionId) {
        useToastStore.getState().addToast('Offline: server-to-server transfers cannot be queued. Retry when back online.', 'warning', 6000);
        return;
      }
      const addToOfflineQueue = useTransferStore.getState().addToOfflineQueue;
      for (const f of files) {
        const finalName = f.renameDestName || f.name;
        if (isUpload) {
          addToOfflineQueue(true, f.path, remoteDest(finalName), rightConnectionId, f.size);
        } else {
          addToOfflineQueue(false, leftDest(finalName), f.path, rightConnectionId, f.size);
        }
      }
      useToastStore.getState().addToast(`Offline: queued ${files.length} transfer(s); they start when you are back online.`, 'info');
      return;
    }

    try {
      if (isUpload) {
        for (const f of files) {
          const finalName = f.renameDestName || f.name;
          const dest = remoteDest(finalName);

          if (encryptionEnabled && encryptionPassword && !leftConnectionId) {
            // Encrypt to a temp file, upload it, and remove it once the upload
            // has finished (the transfer runs in the background).
            const tempEncPath = `${f.path}.tmp.enc`;
            await api.encryptFile(f.path, tempEncPath, encryptionPassword);
            const id = await api.migrateFolders(null, tempEncPath, rightConnectionId, `${dest}.enc`, false);
            void waitForTransfer(id).then(() => api.deleteEntry('local', tempEncPath, false).catch(() => {}));
          } else {
            await api.migrateFolders(leftConnectionId, f.path, rightConnectionId, dest, false);
          }
        }
      } else {
        for (const f of files) {
          const finalName = f.renameDestName || f.name;
          const dest = leftDest(finalName);

          if (encryptionEnabled && encryptionPassword && !leftConnectionId && f.name.endsWith('.enc')) {
            // Download to a temp file, then decrypt it once the download has
            // actually finished (the transfer runs in the background).
            const tempDecPath = `${dest}.tmp.enc`;
            const finalLocalPath = dest.endsWith('.enc') ? dest.slice(0, -4) : dest;
            const id = await api.migrateFolders(rightConnectionId, f.path, null, tempDecPath, false);
            void waitForTransfer(id).then(async (t) => {
              try {
                if (t.status === 'completed') {
                  await api.decryptFile(tempDecPath, finalLocalPath, encryptionPassword);
                  useFileSystemStore.getState().refreshLocal().catch(() => {});
                }
              } catch (err) {
                useToastStore.getState().addToast(`Decrypting ${f.name} failed: ${err}`, 'error', 8000);
              } finally {
                await api.deleteEntry('local', tempDecPath, false).catch(() => {});
              }
            });
          } else {
            await api.migrateFolders(rightConnectionId, f.path, leftConnectionId, dest, false);
          }
        }
      }
    } catch (err) {
      useToastStore.getState().addToast('Transfer failed: ' + err, 'error', 8000);
    }
  };

  const isActionApproved = (action: 'overwrite' | 'newer' | 'differentSize' | 'differentSizeOrNewer' | 'rename' | 'skip', conflict: any, isUpload: boolean) => {
    if (action === 'overwrite' || action === 'rename') return true;
    if (action === 'skip') return false;

    const srcEntry = isUpload 
      ? localEntries.find(e => e.path === conflict.path)
      : remoteEntries.find(e => e.path === conflict.path);
    const targetEntry = isUpload
      ? remoteEntries.find(e => e.name.toLowerCase() === conflict.name.toLowerCase())
      : localEntries.find(e => e.name.toLowerCase() === conflict.name.toLowerCase());

    const srcSize = srcEntry?.size || conflict.size;
    const targetSize = targetEntry?.size || 0;
    const srcTime = srcEntry?.modified ? new Date(srcEntry.modified).getTime() : 0;
    const targetTime = targetEntry?.modified ? new Date(targetEntry.modified).getTime() : 0;

    if (action === 'newer') {
      return srcTime > targetTime;
    }
    if (action === 'differentSize') {
      return srcSize !== targetSize;
    }
    if (action === 'differentSizeOrNewer') {
      return srcSize !== targetSize || srcTime > targetTime;
    }
    return false;
  };

  const handleResolveConflict = async () => {
    if (!conflictQueue) return;
    const { isUpload, currentConflict, remainingConflicts, resolvedFiles } = conflictQueue;

    let nextResolved = [...resolvedFiles];

    if (applyToAll) {
      if (conflictAction === 'rename') {
        // Prompt for current conflict first
        const newName = await prompt('Resolve Conflict', `Enter new name for "${currentConflict.name}":`, currentConflict.name);
        if (newName && newName.trim()) {
          nextResolved.push({ ...currentConflict, action: 'overwrite', renameDestName: newName.trim() });
        }
        // Sequential prompts for all remaining conflicts
        let remaining = [...remainingConflicts];
        while (remaining.length > 0) {
          const c = remaining[0];
          const nName = await prompt('Resolve Conflict', `Enter new name for "${c.name}":`, c.name);
          if (nName && nName.trim()) {
            nextResolved.push({ ...c, action: 'overwrite', renameDestName: nName.trim() });
          }
          remaining.shift();
        }
        setConflictQueue(null);
        await executeTransfer(isUpload, nextResolved);
      } else {
        // Apply condition rules directly to all
        if (isActionApproved(conflictAction, currentConflict, isUpload)) {
          nextResolved.push({ ...currentConflict, action: 'overwrite' });
        }
        for (const c of remainingConflicts) {
          if (isActionApproved(conflictAction, c, isUpload)) {
            nextResolved.push({ ...c, action: 'overwrite' });
          }
        }
        setConflictQueue(null);
        await executeTransfer(isUpload, nextResolved);
      }
    } else {
      // Single conflict resolution
      if (conflictAction === 'rename') {
        const newName = await prompt('Resolve Conflict', `Enter new name for "${currentConflict.name}":`, currentConflict.name);
        if (newName && newName.trim()) {
          nextResolved.push({ ...currentConflict, action: 'overwrite', renameDestName: newName.trim() });
        }
      } else {
        if (isActionApproved(conflictAction, currentConflict, isUpload)) {
          nextResolved.push({ ...currentConflict, action: 'overwrite' });
        }
      }

      if (remainingConflicts.length > 0) {
        setConflictQueue({
          isUpload,
          currentConflict: remainingConflicts[0],
          remainingConflicts: remainingConflicts.slice(1),
          resolvedFiles: nextResolved,
        });
      } else {
        setConflictQueue(null);
        await executeTransfer(isUpload, nextResolved);
      }
    }
  };

  useEffect(() => {
    const handleTriggerTransfer = async (e: Event) => {
      const customEvent = e as CustomEvent;
      const { isUpload, files } = customEvent.detail;
      if (!files || files.length === 0) return;

      const filesToSimulate = files.map((f: any) => {
        const exists = isUpload 
          ? remoteEntries.some(e => e.name.toLowerCase() === f.name.toLowerCase())
          : localEntries.some(e => e.name.toLowerCase() === f.name.toLowerCase());
        return {
          name: f.name,
          action: (exists ? 'overwrite' : 'copy') as 'copy' | 'overwrite',
          path: f.path,
          size: f.size,
        };
      });

      if (dryRunActive) {
        setSimulationData({ isUpload, files: filesToSimulate });
      } else {
        const conflicts = filesToSimulate.filter((f: any) => f.action === 'overwrite');
        const copies = filesToSimulate.filter((f: any) => f.action === 'copy');

        if (conflicts.length > 0) {
          setConflictQueue({
            isUpload,
            currentConflict: conflicts[0],
            remainingConflicts: conflicts.slice(1),
            resolvedFiles: copies,
          });
          setConflictAction('overwrite');
          setApplyToAll(false);
        } else {
          await executeTransfer(isUpload, filesToSimulate);
        }
      }
    };

    window.addEventListener('trigger-transfer-queue', handleTriggerTransfer);

    const handleToggleDryRun = () => {
      setDryRunActive(prev => !prev);
    };
    window.addEventListener('toggle-dry-run', handleToggleDryRun);

    return () => {
      window.removeEventListener('trigger-transfer-queue', handleTriggerTransfer);
      window.removeEventListener('toggle-dry-run', handleToggleDryRun);
    };
  }, [dryRunActive, localEntries, remoteEntries, executeTransfer]);

  // A connection made while this tab is focused belongs to this tab: adopt it
  // and list its home folder. (Switching tabs only re-focuses the tab's own
  // connection, which needs no reload.)
  useEffect(() => {
    const fs = useFileSystemStore.getState();
    const tab = fs.tabs.find((t) => t.id === fs.activeTabId);
    if (!tab) return;
    if (activeConnection) {
      if (tab.connectionId === activeConnection.connection_id) return;
      const previous = tab.connectionId;
      updateTabConnection(activeConnection.connection_id, activeConnection.host);
      const session = useConnectionStore.getState().sessions[activeConnection.connection_id];
      navigateRemote(activeConnection.connection_id, session?.initialPath || '.');
      // The tab's previous server is no longer shown anywhere: close it.
      if (
        previous &&
        !useFileSystemStore
          .getState()
          .tabs.some((t) => t.connectionId === previous || t.leftConnectionId === previous)
      ) {
        useConnectionStore.getState().disconnect(previous).catch(() => {});
      }
    } else if (tab.connectionId) {
      updateTabConnection(null);
    }
  }, [activeConnection, navigateRemote, updateTabConnection]);

  const handleLocalOpen = useCallback((entry: RemoteEntry) => {
    if (entry.entry_type === 'directory') {
      if (entry.path === 'PARENT_DIR') {
        // The left pane may show a server, whose paths use "/".
        const parent = getParentPath(localPath, !useFileSystemStore.getState().leftConnectionId);
        navigateLocal(parent);
      } else {
        navigateLocal(entry.path);
      }
    }
  }, [navigateLocal, localPath]);

  const handleRemoteOpen = useCallback((entry: RemoteEntry) => {
    if (entry.entry_type === 'directory' && activeConnection) {
      if (entry.path === 'PARENT_DIR') {
        const parent = getParentPath(remotePath, false);
        navigateRemote(activeConnection.connection_id, parent);
      } else {
        navigateRemote(activeConnection.connection_id, entry.path);
      }
    }
  }, [navigateRemote, activeConnection, remotePath]);

  const handleRemoteNavigate = useCallback((path: string) => {
    if (activeConnection) {
      navigateRemote(activeConnection.connection_id, path);
    }
  }, [navigateRemote, activeConnection]);

  const handleRemoteRefresh = useCallback(() => {
    if (activeConnection) {
      refreshRemote(activeConnection.connection_id);
    }
  }, [refreshRemote, activeConnection]);

  

  return (
    <div className="flex flex-col h-full overflow-hidden bg-surface-0">
      {/* Resizable Dual Panes */}
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0">
          <SplitPane direction="horizontal" initialSize={50} minSize={200}>
            {/* Local Pane */}
            <div className="h-full">
              <FileBrowser
                title="Local"
                icon="local"
                path={localPath}
                entries={localEntries}
                loading={localLoading}
                error={localError}
                selectedPaths={selectedLocalPaths}
                onNavigate={navigateLocal}
                onOpen={handleLocalOpen}
                onRefresh={refreshLocal}
              />
            </div>

            {/* Remote Pane */}
            <div className="h-full">
              <FileBrowser
                title="Remote"
                icon="remote"
                path={remotePath}
                entries={remoteEntries}
                loading={remoteLoading}
                error={remoteError}
                selectedPaths={selectedRemotePaths}
                onNavigate={handleRemoteNavigate}
                onOpen={handleRemoteOpen}
                onRefresh={handleRemoteRefresh}
              />
            </div>
          </SplitPane>
        </div>
      </div>

      {/* Simulation Preview Dialog (Dry Run Mode) */}
      {simulationData && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setSimulationData(null)} />
          
          {/* Modal content */}
          <div className="relative w-full max-w-md bg-surface-1 border border-border rounded-xl shadow-2xl p-5 text-left space-y-4 animate-fade-in text-xs">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <span className="font-bold text-text-primary text-xs uppercase tracking-wider">
                Transfer Simulation Preview
              </span>
              <span className="text-[11px] bg-[#00b857]/10 text-[#00b857] px-2.5 py-0.5 rounded-full font-bold uppercase">
                {simulationData.isUpload ? 'Upload' : 'Download'}
              </span>
            </div>

            <p className="text-text-secondary text-[11px] leading-relaxed">
              Previewing planned actions below. Overwrites will replace files on the target directory with local/remote sources.
            </p>

            {/* List area */}
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {simulationData.files.map((f, idx) => (
                <div key={idx} className="flex items-center justify-between p-2 rounded bg-surface-2 border border-border">
                  <div className="min-w-0 flex-1 pr-2">
                    <span className="font-bold text-text-primary block truncate font-mono">{f.name}</span>
                    <span className="text-[11px] text-text-muted block font-mono">{formatBytes(f.size)}</span>
                  </div>
                  <span className={`text-[11px] px-2 py-0.5 rounded font-bold uppercase shrink-0 ${
                    f.action === 'overwrite'
                      ? 'bg-amber-500/10 text-amber-500 border border-amber-500/20'
                      : 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/20'
                  }`}>
                    {f.action === 'overwrite' ? 'Overwrite' : 'Copy [New]'}
                  </span>
                </div>
              ))}
            </div>

            {/* Summary */}
            <div className="p-2.5 rounded-lg bg-surface-2 border border-border text-[11px] text-text-secondary font-semibold">
              Summary: <strong className="text-text-primary font-bold">{simulationData.files.filter(f => f.action === 'copy').length}</strong> new files will be copied, and <strong className="text-text-primary font-bold">{simulationData.files.filter(f => f.action === 'overwrite').length}</strong> existing files will be overwritten.
            </div>

            {/* Buttons */}
            <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
              <button
                onClick={() => setSimulationData(null)}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold hover:bg-surface-3 text-text-secondary cursor-pointer border-none bg-transparent"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  const data = simulationData;
                  setSimulationData(null);
                  await executeTransfer(data.isUpload, data.files);
                }}
                className="px-5 py-1.5 rounded-lg text-xs font-bold bg-[#00b857] hover:bg-[#009b46] text-white cursor-pointer border-none shadow-md hover:shadow-[#00b857]/10 transition-all"
              >
                Execute Transfer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Overwrite Conflict Resolution Prompt */}
      {conflictQueue && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setConflictQueue(null)} />
          <div className="relative w-full max-w-2xl bg-surface-1 border border-border rounded-xl shadow-2xl overflow-hidden animate-fade-in text-xs flex flex-col">
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-surface-2 shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-amber-500/10 text-amber-500">
                  <AlertTriangle size={15} />
                </div>
                <span className="font-bold text-text-primary text-xs uppercase tracking-wider">File Conflict Detected</span>
              </div>
              <button aria-label="Close"
                type="button"
                onClick={() => setConflictQueue(null)}
                className="p-1 rounded-lg hover:bg-surface-3 text-text-muted hover:text-text-primary transition-colors border-none bg-transparent cursor-pointer"
              >
                <X size={15} />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4 text-left overflow-y-auto max-h-[80vh] scrollbar-thin">
              <p className="text-text-secondary leading-relaxed">
                The file <strong className="text-text-primary font-bold font-mono">"{conflictQueue.currentConflict.name}"</strong> already exists in the target folder. What would you like to do?
              </p>

              {/* Conflict details block (Side-by-side comparison) */}
              {(() => {
                const srcEntry = conflictQueue.isUpload
                  ? localEntries.find(e => e.path === conflictQueue.currentConflict.path)
                  : remoteEntries.find(e => e.path === conflictQueue.currentConflict.path);
                const targetEntry = conflictQueue.isUpload
                  ? remoteEntries.find(e => e.name.toLowerCase() === conflictQueue.currentConflict.name.toLowerCase())
                  : localEntries.find(e => e.name.toLowerCase() === conflictQueue.currentConflict.name.toLowerCase());

                const srcSize = srcEntry?.size || conflictQueue.currentConflict.size;
                const targetSize = targetEntry?.size || 0;
                
                const srcTime = srcEntry?.modified ? new Date(srcEntry.modified).getTime() : 0;
                const targetTime = targetEntry?.modified ? new Date(targetEntry.modified).getTime() : 0;

                const sizeDiffers = srcSize !== targetSize;
                const srcNewer = srcTime > targetTime;
                const targetNewer = targetTime > srcTime;

                const comparable = !!targetEntry && srcSize <= 5 * 1024 * 1024 && !/\.(png|jpe?g|gif|webp|ico|bmp|zip|gz|tgz|rar|7z|pdf|mp[34]|mov|avi|woff2?|ttf|otf|exe|dll|so|bin|iso|sqlite|db)$/i.test(conflictQueue.currentConflict.name);
                return (
                  <>
                  <div className="flex items-center gap-3">
                    {/* Source File */}
                    <div className={`flex-1 p-4 bg-surface-2 border rounded-xl space-y-2 text-left relative transition-all ${srcNewer ? 'border-brand-500 shadow-sm shadow-brand-500/10' : 'border-border'}`}>
                      <div className="flex items-center gap-2 mb-2 pb-1.5 border-b border-border">
                        <div className="p-1 rounded bg-[#00b857]/10 text-[#00b857] shrink-0">
                          <File size={13} />
                        </div>
                        <span className="font-bold text-[11px] uppercase tracking-wider text-[#00b857]">Source File (Incoming)</span>
                      </div>
                      <div className="space-y-1">
                        <span className="block text-[11px] font-bold text-text-muted uppercase tracking-wider">Path</span>
                        <span className="block text-text-primary font-bold truncate font-mono text-[11px]" title={conflictQueue.currentConflict.path}>
                          {conflictQueue.currentConflict.path}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 mt-2">
                        <div>
                          <span className="block text-[11px] font-bold text-text-muted uppercase tracking-wider">Size</span>
                          <span className={`block text-[11px] font-bold mt-0.5 ${sizeDiffers ? 'text-amber-600 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20 w-fit' : 'text-text-primary'}`}>
                            {formatBytes(srcSize)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] font-bold text-text-muted uppercase tracking-wider">Modified</span>
                          <span className={`block text-[11px] font-bold mt-0.5 ${srcNewer ? 'text-emerald-500 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20 w-fit' : 'text-text-primary'}`}>
                            {srcEntry?.modified ? new Date(srcEntry.modified).toLocaleString() : '—'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Arrow direction */}
                    <div className="flex items-center justify-center w-8 h-8 rounded-full bg-surface-2 border border-border text-text-muted shadow-sm shrink-0">
                      <ArrowRight size={14} />
                    </div>

                    {/* Target File */}
                    <div className={`flex-1 p-4 bg-surface-2 border rounded-xl space-y-2 text-left relative transition-all ${targetNewer ? 'border-brand-500 shadow-sm shadow-brand-500/10' : 'border-border'}`}>
                      <div className="flex items-center gap-2 mb-2 pb-1.5 border-b border-border">
                        <div className="p-1 rounded bg-surface-3 text-text-muted shrink-0">
                          <File size={13} />
                        </div>
                        <span className="font-bold text-[11px] uppercase tracking-wider text-text-muted">Target File (Existing)</span>
                      </div>
                      <div className="space-y-1">
                        <span className="block text-[11px] font-bold text-text-muted uppercase tracking-wider">Path</span>
                        <span className="block text-text-primary font-bold truncate font-mono text-[11px]" title={targetEntry?.path || conflictQueue.currentConflict.name}>
                          {targetEntry?.path || conflictQueue.currentConflict.name}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 mt-2">
                        <div>
                          <span className="block text-[11px] font-bold text-text-muted uppercase tracking-wider">Size</span>
                          <span className={`block text-[11px] font-bold mt-0.5 ${sizeDiffers ? 'text-amber-600 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20 w-fit' : 'text-text-primary'}`}>
                            {targetEntry ? formatBytes(targetEntry.size) : '—'}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] font-bold text-text-muted uppercase tracking-wider">Modified</span>
                          <span className={`block text-[11px] font-bold mt-0.5 ${targetNewer ? 'text-emerald-500 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20 w-fit' : 'text-text-primary'}`}>
                            {targetEntry?.modified ? new Date(targetEntry.modified).toLocaleString() : '—'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                  {comparable && targetEntry && (
                    <button
                      type="button"
                      onClick={() => {
                        const src = conflictQueue.currentConflict.path;
                        setConflictDiff(
                          conflictQueue.isUpload
                            ? { local: src, remote: targetEntry.path, name: conflictQueue.currentConflict.name }
                            : { local: targetEntry.path, remote: src, name: conflictQueue.currentConflict.name }
                        );
                      }}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface-2 hover:bg-surface-hover text-text-primary text-[11px] font-semibold cursor-pointer"
                      title="See the two files side by side before choosing"
                    >
                      <GitCompare size={12} /> Compare contents
                    </button>
                  )}
                  </>
                );
              })()}

              {/* Actions radio selector */}
              <div className="space-y-2 text-left">
                <label className="block text-[11px] font-bold text-text-muted uppercase tracking-wider">Select Action</label>
                
                <div className="grid grid-cols-2 gap-2">
                  <label className={`flex items-center gap-2.5 px-3 py-2 border rounded-xl cursor-pointer transition-all text-[11px] font-bold select-none
                    ${conflictAction === 'overwrite'
                      ? 'border-brand-500 bg-brand-500/10 text-brand-400 dark:text-brand-300 shadow-sm'
                      : 'border-border hover:border-text-muted hover:bg-surface-2 text-text-secondary'
                    }`}
                  >
                    <input
                      type="radio"
                      name="conflict-action"
                      value="overwrite"
                      checked={conflictAction === 'overwrite'}
                      onChange={() => setConflictAction('overwrite')}
                      className="accent-brand-500 h-3.5 w-3.5 shrink-0"
                    />
                    <span>Overwrite</span>
                  </label>

                  <label className={`flex items-center gap-2.5 px-3 py-2 border rounded-xl cursor-pointer transition-all text-[11px] font-bold select-none
                    ${conflictAction === 'differentSize'
                      ? 'border-brand-500 bg-brand-500/10 text-brand-400 dark:text-brand-300 shadow-sm'
                      : 'border-border hover:border-text-muted hover:bg-surface-2 text-text-secondary'
                    }`}
                  >
                    <input
                      type="radio"
                      name="conflict-action"
                      value="differentSize"
                      checked={conflictAction === 'differentSize'}
                      onChange={() => setConflictAction('differentSize')}
                      className="accent-brand-500 h-3.5 w-3.5 shrink-0"
                    />
                    <span>Overwrite if Different Size</span>
                  </label>

                  <label className={`flex items-center gap-2.5 px-3 py-2 border rounded-xl cursor-pointer transition-all text-[11px] font-bold select-none
                    ${conflictAction === 'newer'
                      ? 'border-brand-500 bg-brand-500/10 text-brand-400 dark:text-brand-300 shadow-sm'
                      : 'border-border hover:border-text-muted hover:bg-surface-2 text-text-secondary'
                    }`}
                  >
                    <input
                      type="radio"
                      name="conflict-action"
                      value="newer"
                      checked={conflictAction === 'newer'}
                      onChange={() => setConflictAction('newer')}
                      className="accent-brand-500 h-3.5 w-3.5 shrink-0"
                    />
                    <span>Overwrite if Newer</span>
                  </label>

                  <label className={`flex items-center gap-2.5 px-3 py-2 border rounded-xl cursor-pointer transition-all text-[11px] font-bold select-none
                    ${conflictAction === 'differentSizeOrNewer'
                      ? 'border-brand-500 bg-brand-500/10 text-brand-400 dark:text-brand-300 shadow-sm'
                      : 'border-border hover:border-text-muted hover:bg-surface-2 text-text-secondary'
                    }`}
                  >
                    <input
                      type="radio"
                      name="conflict-action"
                      value="differentSizeOrNewer"
                      checked={conflictAction === 'differentSizeOrNewer'}
                      onChange={() => setConflictAction('differentSizeOrNewer')}
                      className="accent-brand-500 h-3.5 w-3.5 shrink-0"
                    />
                    <span>Overwrite if Diff Size or Newer</span>
                  </label>

                  <label className={`flex items-center gap-2.5 px-3 py-2 border rounded-xl cursor-pointer transition-all text-[11px] font-bold select-none
                    ${conflictAction === 'rename'
                      ? 'border-brand-500 bg-brand-500/10 text-brand-400 dark:text-brand-300 shadow-sm'
                      : 'border-border hover:border-text-muted hover:bg-surface-2 text-text-secondary'
                    }`}
                  >
                    <input
                      type="radio"
                      name="conflict-action"
                      value="rename"
                      checked={conflictAction === 'rename'}
                      onChange={() => setConflictAction('rename')}
                      className="accent-brand-500 h-3.5 w-3.5 shrink-0"
                    />
                    <span>Rename Destination File</span>
                  </label>

                  <label className={`flex items-center gap-2.5 px-3 py-2 border rounded-xl cursor-pointer transition-all text-[11px] font-bold select-none
                    ${conflictAction === 'skip'
                      ? 'border-brand-500 bg-brand-500/10 text-brand-400 dark:text-brand-300 shadow-sm'
                      : 'border-border hover:border-text-muted hover:bg-surface-2 text-text-secondary'
                    }`}
                  >
                    <input
                      type="radio"
                      name="conflict-action"
                      value="skip"
                      checked={conflictAction === 'skip'}
                      onChange={() => setConflictAction('skip')}
                      className="accent-brand-500 h-3.5 w-3.5 shrink-0"
                    />
                    <span>Skip / Ignore</span>
                  </label>
                </div>
              </div>

              {/* Apply to remaining queue checkbox */}
              <label className="flex items-center gap-2 px-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={applyToAll}
                  onChange={(e) => setApplyToAll(e.target.checked)}
                  className="rounded border-border text-[#00b857] focus:ring-[#00b857] h-3.5 w-3.5 accent-[#00b857]"
                />
                <span className="font-bold text-text-secondary text-[11px] uppercase tracking-wider">
                  Always use this action for the current queue ({conflictQueue.remainingConflicts.length + 1} conflicts remaining)
                </span>
              </label>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-border bg-surface-2 shrink-0">
              <button
                type="button"
                onClick={() => setConflictQueue(null)}
                className="px-4 py-1.5 rounded-lg text-xs font-bold text-text-secondary hover:bg-surface-3 transition-colors border-none bg-transparent cursor-pointer"
              >
                Abort Transfer
              </button>
              <button
                type="button"
                onClick={handleResolveConflict}
                className="px-5 py-1.5 rounded-lg bg-[#00b857] hover:bg-[#009b46] text-white font-bold transition-all border-none cursor-pointer shadow-md hover:shadow-[#00b857]/10"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}

      {conflictDiff && (
        <DiffViewerModal
          isOpen
          onClose={() => setConflictDiff(null)}
          localFilePath={conflictDiff.local}
          remoteFilePath={conflictDiff.remote}
          fileName={conflictDiff.name}
        />
      )}
    </div>
  );
}
