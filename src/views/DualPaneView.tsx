import { useCallback, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { FileBrowser } from '../components/file-browser/FileBrowser';
import { SplitPane } from '../components/layout/SplitPane';
import { useFileSystemStore, getParentPath, joinPath, isToolTab } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useTransferStore, waitForTransfer } from '../stores/transferStore';
import { useToastStore } from '../stores/toastStore';
import type { RemoteEntry } from '../types/file';
import { ConflictDialog } from '../components/file-browser/ConflictDialog';
import { keepBothName, replaces, type ConflictAction } from '../components/file-browser/conflictView';
import { DiffViewerModal } from '../components/file-browser/DiffViewerModal';
import { downloadNames } from '../lib/winname';
import * as api from '../lib/tauri-api';
import { formatBytes } from '../lib/formatters';
import { guardProduction } from '../lib/productionGuard';

export function DualPaneView() {
  // Only what the panes show: not every change in the store.
  const {
    localPath, localEntries, localLoading, localError,
    remotePath, remoteEntries, remoteLoading, remoteError,
    selectedLocalPaths, selectedRemotePaths,
    navigateLocal, navigateRemote,
    refreshLocal, refreshRemote,
    updateTabConnection,
    encryptionEnabled,
    encryptionPassword,
  } = useFileSystemStore(
    useShallow((s) => ({
      localPath: s.localPath, localEntries: s.localEntries, localLoading: s.localLoading, localError: s.localError,
      remotePath: s.remotePath, remoteEntries: s.remoteEntries, remoteLoading: s.remoteLoading, remoteError: s.remoteError,
      selectedLocalPaths: s.selectedLocalPaths, selectedRemotePaths: s.selectedRemotePaths,
      navigateLocal: s.navigateLocal, navigateRemote: s.navigateRemote,
      refreshLocal: s.refreshLocal, refreshRemote: s.refreshRemote,
      updateTabConnection: s.updateTabConnection,
      encryptionEnabled: s.encryptionEnabled,
      encryptionPassword: s.encryptionPassword,
    }))
  );

  const activeConnection = useConnectionStore((s) => s.activeConnection);
  

  
    
  const [dryRunActive, setDryRunActive] = useState(false);
  const [simulationData, setSimulationData] = useState<{
    isUpload: boolean;
    files: { name: string; action: 'copy' | 'overwrite'; path: string; size: number }[];
  } | null>(null);

  // Overwrite conflict resolution states
  const [conflictQueue, setConflictQueue] = useState<{
    isUpload: boolean;
    /** Files that already existed in this transfer (for "2 of 5"). */
    total: number;
    currentConflict: { name: string; path: string; size: number };
    remainingConflicts: { name: string; path: string; size: number }[];
    resolvedFiles: { name: string; action: 'copy' | 'overwrite'; path: string; size: number; renameDestName?: string }[];
  } | null>(null);
  const [conflictAction, setConflictAction] = useState<ConflictAction>('overwrite');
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
                  useFileSystemStore.getState().refreshPlace('local').catch(() => {});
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

  /** Size and date of a conflicting file, incoming and already there. */
  const conflictFacts = (conflict: { name: string; path: string; size: number }, isUpload: boolean) => {
    const srcEntry = isUpload ? localEntries.find((e) => e.path === conflict.path) : remoteEntries.find((e) => e.path === conflict.path);
    const targetEntry = isUpload
      ? remoteEntries.find((e) => e.name.toLowerCase() === conflict.name.toLowerCase())
      : localEntries.find((e) => e.name.toLowerCase() === conflict.name.toLowerCase());
    const time = (m?: string | null) => (m ? new Date(m).getTime() || 0 : 0);
    return {
      incoming: { path: conflict.path, size: srcEntry?.size || conflict.size, time: time(srcEntry?.modified) },
      existing: targetEntry ? { path: targetEntry.path, size: targetEntry.size || 0, time: time(targetEntry.modified) } : null,
    };
  };

  const isActionApproved = (action: ConflictAction, conflict: { name: string; path: string; size: number }, isUpload: boolean) => {
    const f = conflictFacts(conflict, isUpload);
    return replaces(action, f.incoming, f.existing);
  };

  /** Names in the folder being copied into, for "Keep both". */
  const targetNames = (isUpload: boolean) => (isUpload ? remoteEntries : localEntries).map((e) => e.name);

  const handleResolveConflict = async () => {
    if (!conflictQueue) return;
    const { isUpload, total, currentConflict, remainingConflicts, resolvedFiles } = conflictQueue;
    const nextResolved = [...resolvedFiles];
    // "Keep both": the next free "name (2).ext", apart from names already picked.
    const taken = [...targetNames(isUpload), ...resolvedFiles.map((f) => f.renameDestName || f.name)];
    const decide = (c: { name: string; path: string; size: number }) => {
      if (conflictAction === 'rename') {
        const as = keepBothName(c.name, taken);
        taken.push(as);
        nextResolved.push({ ...c, action: 'overwrite', renameDestName: as });
      } else if (isActionApproved(conflictAction, c, isUpload)) {
        nextResolved.push({ ...c, action: 'overwrite' });
      }
    };

    decide(currentConflict);
    if (applyToAll) remainingConflicts.forEach(decide);

    if (!applyToAll && remainingConflicts.length > 0) {
      setConflictQueue({ isUpload, total, currentConflict: remainingConflicts[0], remainingConflicts: remainingConflicts.slice(1), resolvedFiles: nextResolved });
    } else {
      setConflictQueue(null);
      await executeTransfer(isUpload, nextResolved);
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
            total: conflicts.length,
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
    // A tool tab (plugin page, workflow…) in front: never put the connection
    // there. A new connection gets a new files tab; one a tab already shows
    // leaves the tool tab where it is (clicking it in the sidebar switches).
    {
      const fs = useFileSystemStore.getState();
      const front = fs.tabs.find((t) => t.id === fs.activeTabId);
      if (activeConnection && isToolTab(front)) {
        if (fs.tabs.some((t) => t.connectionId === activeConnection.connection_id)) return;
        fs.addTab();
      }
    }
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
              <span className="font-bold text-text-primary text-sm">
                Dry run: what this transfer would do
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

      {/* "This file already exists" */}
      {conflictQueue &&
        (() => {
          const { isUpload, total, currentConflict: c, remainingConflicts } = conflictQueue;
          const facts = conflictFacts(c, isUpload);
          const ex = facts.existing;
          const comparable = !!ex && facts.incoming.size <= 5 * 1024 * 1024 && !/\.(png|jpe?g|gif|webp|ico|bmp|zip|gz|tgz|rar|7z|pdf|mp[34]|mov|avi|woff2?|ttf|otf|exe|dll|so|bin|iso|sqlite|db)$/i.test(c.name);
          return (
            <ConflictDialog
              name={c.name}
              index={total - remainingConflicts.length}
              total={total}
              incoming={facts.incoming}
              existing={ex}
              keepBothAs={keepBothName(c.name, [...targetNames(isUpload), ...conflictQueue.resolvedFiles.map((f) => f.renameDestName || f.name)])}
              action={conflictAction}
              onAction={setConflictAction}
              applyToAll={applyToAll}
              onApplyToAll={setApplyToAll}
              onCompare={
                comparable && ex
                  ? () => setConflictDiff(isUpload ? { local: c.path, remote: ex.path, name: c.name } : { local: ex.path, remote: c.path, name: c.name })
                  : undefined
              }
              onCancel={() => setConflictQueue(null)}
              onConfirm={() => void handleResolveConflict()}
            />
          );
        })()}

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
