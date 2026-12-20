import { create } from 'zustand';
import { emitAutomationEvent } from '../lib/automationBus';
import { listen } from '@tauri-apps/api/event';
import type { TransferProgress } from '../types/transfer';
import * as api from '../lib/tauri-api';
import type { FolderTransferReport } from '../lib/tauri-api';
import { forgetOrigin, originOf } from '../lib/transferOrigins';
import { useConnectionStore } from './connectionStore';
import { useToastStore } from './toastStore';

const notify = (msg: string, type: 'info' | 'success' | 'error' = 'info') =>
  useToastStore.getState().addToast(msg, type, type === 'error' ? 6000 : 3500);

function escapeXml(unsafe: string): string {
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '\'': return '&apos;';
      case '"': return '&quot;';
      default: return c;
    }
  });
}

export interface OfflineTransferItem {
  id: string;
  is_upload: boolean;
  local_path: string;
  remote_path: string;
  connection_id: string;
  /** The saved connection: a reconnect (a new connection id) still finds it. */
  profile_id?: string | null;
  file_name: string;
  total_bytes?: number;
}

interface TransferState {
  /** Active transfers, keyed by transfer ID */
  transfers: Map<string, TransferProgress>;
  /** Completed/failed transfers for history */
  history: TransferProgress[];
  /** Total successful transfers count (not sliced) */
  successfulCount: number;
  /** Total failed transfers count (not sliced) */
  failedCount: number;
  /** Global speed limit in bytes per second (0 means no limit) */
  globalSpeedLimit: number;

  // Real-time speed analytics
  speedHistory: number[];
  lastSampleTime: number;

  /** What finished folder transfers did, by transfer ID. */
  reports: Record<string, FolderTransferReport>;

  // Offline Sync Queue state
  offlineQueue: OfflineTransferItem[];
  isOnline: boolean;

  // Actions
  updateTransfer: (progress: TransferProgress) => void;
  removeTransfer: (id: string) => void;
  clearHistory: () => void;
  /** Drop finished transfers from the history: the done ones, or the failed (and cancelled) ones. */
  clearFinished: (which: 'done' | 'failed') => void;
  /** Start a failed or cancelled transfer again (it leaves the history). False: it cannot be retried here. */
  retryTransfer: (id: string) => Promise<boolean>;
  pauseTransfer: (id: string) => Promise<void>;
  resumeTransfer: (id: string) => Promise<void>;
  cancelTransfer: (id: string) => Promise<void>;
  setTransferLimit: (id: string, limit: number) => Promise<void>;
  loadGlobalLimit: () => Promise<void>;
  setGlobalLimit: (limit: number) => Promise<void>;
  exportQueue: () => Promise<void>;
  importQueue: () => Promise<void>;

  // Offline Sync Actions
  setOnlineStatus: (online: boolean) => void;
  addToOfflineQueue: (is_upload: boolean, local_path: string, remote_path: string, connection_id: string, total_bytes?: number) => void;
  removeFromOfflineQueue: (id: string) => void;
  processOfflineQueue: () => Promise<void>;
}

/**
 * Resolve when the transfer `id` has finished (completed, failed or
 * cancelled). The transfer commands return as soon as a transfer is queued, so
 * work that needs the result on disk must wait for this.
 */
export function waitForTransfer(id: string): Promise<TransferProgress> {
  return new Promise((resolve) => {
    const finished = () => useTransferStore.getState().history.find((h) => h.id === id);
    const done = finished();
    if (done) {
      resolve(done);
      return;
    }
    const unsubscribe = useTransferStore.subscribe(() => {
      const t = finished();
      if (t) {
        unsubscribe();
        resolve(t);
      }
    });
  });
}

export const useTransferStore = create<TransferState>((set, get) => ({
  transfers: new Map(),
  history: [],
  successfulCount: 0,
  failedCount: 0,
  globalSpeedLimit: 0,
  
  // Real-time speed analytics
  speedHistory: [],
  lastSampleTime: 0,
  
  reports: {},

  // Offline initial state
  offlineQueue: [],
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,

  updateTransfer: (progress: TransferProgress) => {
    set((state) => {
      const transfers = new Map(state.transfers);
      const isFinishing = progress.status === 'completed' || progress.status === 'failed' || progress.status === 'cancelled';
      
      let nextSuccessfulCount = state.successfulCount;
      let nextFailedCount = state.failedCount;

      const prev = state.transfers.get(progress.id);
      const wasActive = prev && prev.status !== 'completed' && prev.status !== 'failed' && prev.status !== 'cancelled';
      // A finish event for a transfer we never saw running (e.g. a tiny
      // file) still counts, but not a repeated one already in history.
      const alreadyRecorded = state.history.some((h) => h.id === progress.id);
      const isNewCompletion = !prev && !alreadyRecorded && isFinishing;

      if (isFinishing) {
        transfers.delete(progress.id);
        if ((wasActive || isNewCompletion) && progress.status !== 'cancelled') {
          // Run automations after this update (not inside it).
          const p = progress;
          const file = p.source_path.split(/[/\\]/).filter(Boolean).pop() ?? '';
          setTimeout(() =>
            emitAutomationEvent({
              type: p.status === 'completed' ? (p.is_upload ? 'upload_completed' : 'download_completed') : 'transfer_failed',
              transferId: p.id,
              file,
              path: p.is_upload ? p.dest_path : p.source_path,
              localPath: p.is_upload ? p.source_path : p.dest_path,
              remotePath: p.is_upload ? p.dest_path : p.source_path,
              size: p.total_bytes ?? p.transferred_bytes,
              error: p.error ?? null,
              connectionId: p.connection_id ?? null,
            })
          );
        }
        if (wasActive || isNewCompletion) {
          if (progress.status === 'completed') {
            nextSuccessfulCount += 1;
          } else if (progress.status === 'failed' || progress.status === 'cancelled') {
            nextFailedCount += 1;
          }
        }
      } else {
        transfers.set(progress.id, progress);
      }

      // Calculate aggregate speed of all active transfers
      const now = Date.now();
      let nextSpeedHistory = state.speedHistory;
      let nextLastSampleTime = state.lastSampleTime;

      if (transfers.size === 0) {
        if (state.speedHistory.length > 0 && state.speedHistory[state.speedHistory.length - 1] !== 0) {
          nextSpeedHistory = [...state.speedHistory, 0].slice(-30);
        }
      } else if (now - state.lastSampleTime >= 1000) {
        let currentTotalSpeed = 0;
        transfers.forEach((t) => {
          currentTotalSpeed += t.speed_bps || 0;
        });
        nextSpeedHistory = [...state.speedHistory, currentTotalSpeed].slice(-30);
        nextLastSampleTime = now;
      }

      const filteredHistory = isFinishing
        ? [{ ...progress, finished_at: Date.now() }, ...state.history.filter((h) => h.id !== progress.id)].slice(0, 100)
        : state.history;

      return {
        transfers,
        history: filteredHistory,
        successfulCount: nextSuccessfulCount,
        failedCount: nextFailedCount,
        speedHistory: nextSpeedHistory,
        lastSampleTime: nextLastSampleTime,
      };
    });
  },

  removeTransfer: (id: string) => {
    set((state) => {
      const transfers = new Map(state.transfers);
      transfers.delete(id);
      return { transfers };
    });
  },

  clearHistory: () => set({ history: [], successfulCount: 0, failedCount: 0, reports: {} }),

  clearFinished: (which) =>
    set((s) => {
      const gone = (h: TransferProgress) => (which === 'done' ? h.status === 'completed' : h.status === 'failed' || h.status === 'cancelled');
      const reports = { ...s.reports };
      for (const h of s.history) if (gone(h)) delete reports[h.id];
      return {
        history: s.history.filter((h) => !gone(h)),
        reports,
        ...(which === 'done' ? { successfulCount: 0 } : { failedCount: 0 }),
      };
    }),

  retryTransfer: async (id) => {
    const t = get().history.find((h) => h.id === id);
    const origin = originOf(id);
    // Only what failed, and only when we know how it was started.
    if (!t || !origin || (t.status !== 'failed' && t.status !== 'cancelled')) return false;
    set((s) => ({ history: s.history.filter((h) => h.id !== id) }));
    forgetOrigin(id);
    if (origin.kind === 'upload') await api.uploadFile(origin.connectionId, origin.localPath, origin.remotePath);
    else if (origin.kind === 'download') await api.downloadFile(origin.connectionId, origin.remotePath, origin.localPath);
    else await api.migrateFolders(origin.srcConnId, origin.srcPath, origin.destConnId, origin.destPath, origin.deleteSource, origin.options);
    return true;
  },

  pauseTransfer: async (id: string) => {
    try {
      await api.pauseTransfer(id);
      // Optimistically update status
      set((state) => {
        const transfers = new Map(state.transfers);
        const t = transfers.get(id);
        if (t) {
          transfers.set(id, { ...t, status: 'paused', speed_bps: 0 });
        }
        return { transfers };
      });
    } catch (err) {
      console.error('Failed to pause transfer:', err);
    }
  },

  resumeTransfer: async (id: string) => {
    try {
      await api.resumeTransfer(id);
      set((state) => {
        const transfers = new Map(state.transfers);
        const t = transfers.get(id);
        if (t) {
          transfers.set(id, { ...t, status: 'inprogress' });
        }
        return { transfers };
      });
    } catch (err) {
      console.error('Failed to resume transfer:', err);
    }
  },

  cancelTransfer: async (id: string) => {
    try {
      await api.cancelTransfer(id);
      // Wait, cancel will trigger an event from Tauri which moves it to history,
      // but we can also set optimistically.
    } catch (err) {
      console.error('Failed to cancel transfer:', err);
    }
  },

  setTransferLimit: async (id: string, limit: number) => {
    try {
      await api.setTransferSpeedLimit(id, limit);
    } catch (err) {
      console.error('Failed to set transfer limit:', err);
    }
  },

  loadGlobalLimit: async () => {
    try {
      set({ globalSpeedLimit: await api.getGlobalSpeedLimit() });
    } catch {
      // Older backend or not ready yet: keep "no limit".
    }
  },

  setGlobalLimit: async (limit: number) => {
    try {
      await api.setGlobalSpeedLimit(limit);
      set({ globalSpeedLimit: limit });
    } catch (err) {
      console.error('Failed to set global limit:', err);
    }
  },

  exportQueue: async () => {
    const { transfers } = get();
    if (transfers.size === 0) {
      notify('The transfer queue is empty.');
      return;
    }

    let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<FilePilot>\n  <Queue>\n';
    for (const t of transfers.values()) {
      // Uploads go local → remote, downloads remote → local.
      const localFile = t.is_upload ? t.source_path : t.dest_path;
      const remoteFile = t.is_upload ? t.dest_path : t.source_path;
      xml += `    <Transfer direction="${t.is_upload ? 'upload' : 'download'}">\n`;
      xml += `      <LocalFile>${escapeXml(localFile)}</LocalFile>\n`;
      xml += `      <RemoteFile>${escapeXml(remoteFile)}</RemoteFile>\n`;
      if (t.total_bytes) {
        xml += `      <Size>${t.total_bytes}</Size>\n`;
      }
      xml += `    </Transfer>\n`;
    }
    xml += '  </Queue>\n</FilePilot>';

    try {
      const saved = await api.exportQueueToXml(xml);
      if (saved) {
        notify('Transfer queue exported.', 'success');
      }
    } catch (err) {
      notify('Failed to export queue: ' + err, 'error');
    }
  },

  importQueue: async () => {
    const activeConnection = useConnectionStore.getState().activeConnection;
    if (!activeConnection) {
      notify('Connect to a server first: imported transfers run on the right-hand connection.', 'error');
      return;
    }

    try {
      const xml = await api.importQueueFromXml();
      if (!xml) return; // Cancelled

      const parser = new DOMParser();
      const doc = parser.parseFromString(xml, 'text/xml');
      const transferNodes = doc.getElementsByTagName('Transfer');
      if (transferNodes.length === 0) {
        notify('No transfer items found in the XML file.', 'error');
        return;
      }

      let count = 0;
      const failures: string[] = [];
      for (let i = 0; i < transferNodes.length; i++) {
        const node = transferNodes[i];
        const direction = node.getAttribute('direction');
        const localFile = node.getElementsByTagName('LocalFile')[0]?.textContent || '';
        const remoteFile = node.getElementsByTagName('RemoteFile')[0]?.textContent || '';

        if (!localFile || !remoteFile) continue;

        try {
          if (direction === 'upload') {
            await api.uploadFile(activeConnection.connection_id, localFile, remoteFile);
            count++;
          } else if (direction === 'download') {
            await api.downloadFile(activeConnection.connection_id, remoteFile, localFile);
            count++;
          }
        } catch (err) {
          failures.push(`${localFile}: ${err}`);
        }
      }

      if (failures.length > 0) {
        notify(`Started ${count} transfer(s); ${failures.length} could not start. First error: ${failures[0]}`, 'error');
      } else {
        notify(`Imported and started ${count} transfer(s).`, 'success');
      }
    } catch (err) {
      notify('Failed to import queue: ' + err, 'error');
    }
  },

  // Offline Sync Actions
  setOnlineStatus: (online: boolean) => set({ isOnline: online }),

  addToOfflineQueue: (is_upload: boolean, local_path: string, remote_path: string, connection_id: string, total_bytes?: number) => {
    const id = crypto.randomUUID();
    const file_name = local_path.split(/[/\\]/).pop() || remote_path.split('/').pop() || 'Unknown File';
    const newItem: OfflineTransferItem = {
      id,
      is_upload,
      local_path,
      remote_path,
      connection_id,
      profile_id: useConnectionStore.getState().sessions[connection_id]?.profileId ?? null,
      file_name,
      total_bytes,
    };
    
    set((state) => ({
      offlineQueue: [...state.offlineQueue, newItem]
    }));
  },

  removeFromOfflineQueue: (id: string) => {
    set((state) => ({
      offlineQueue: state.offlineQueue.filter(item => item.id !== id)
    }));
  },

  processOfflineQueue: async () => {
    // One run at a time: two would start the same items twice.
    if (offlineRunning) return;
    const { offlineQueue } = get();
    if (offlineQueue.length === 0) return;
    offlineRunning = true;
    try {
      await runOfflineQueue(get, offlineQueue);
    } finally {
      offlineRunning = false;
    }
  },
}));

let offlineRunning = false;

/** Start what was queued while offline (see processOfflineQueue). */
async function runOfflineQueue(get: () => TransferState, offlineQueue: OfflineTransferItem[]): Promise<void> {
  // Run queued transfers sequentially. Only items that started are removed:
  // failures stay queued for the next attempt, and items queued meanwhile
  // are kept.
  const { sessions, profiles } = useConnectionStore.getState();
  const waiting = new Map<string, number>();
  const failed: string[] = [];
  for (const item of offlineQueue) {
    // The connection it was queued on, else one open to the same saved server.
    const connId = sessions[item.connection_id]
      ? item.connection_id
      : Object.values(sessions).find((s) => item.profile_id && s.profileId === item.profile_id)?.info.connection_id;
    if (!connId) {
      const name = profiles.find((p) => p.id === item.profile_id)?.name ?? 'its server';
      waiting.set(name, (waiting.get(name) ?? 0) + 1);
      continue;
    }
    try {
      if (item.is_upload) {
        await api.uploadFile(connId, item.local_path, item.remote_path);
      } else {
        await api.downloadFile(connId, item.remote_path, item.local_path);
      }
      get().removeFromOfflineQueue(item.id);
    } catch (err) {
      failed.push(`${item.file_name}: ${err}`);
    }
  }
  const toast = useToastStore.getState().addToast;
  for (const [name, n] of waiting) {
    toast(`${n} queued ${n === 1 ? 'transfer waits' : 'transfers wait'} until you connect to ${name}.`, 'info', 8000);
  }
  if (failed.length) toast(`${failed.length} queued ${failed.length === 1 ? 'transfer' : 'transfers'} could not start: ${failed[0]}`, 'error', 10000);
}

// Connected again to a server something was queued for: start it.
useConnectionStore.subscribe((state, prev) => {
  if (state.sessions === prev.sessions) return;
  const s = useTransferStore.getState();
  if (!s.isOnline || s.offlineQueue.length === 0) return;
  const added = Object.values(state.sessions).filter((x) => !prev.sessions[x.info.connection_id]);
  if (added.some((x) => s.offlineQueue.some((q) => q.profile_id && q.profile_id === x.profileId))) void s.processOfflineQueue();
});

let reportsListening = false;

/** Keep the reports of folder transfers (one "transfer-report" event each). */
export function startTransferReportListener(): void {
  if (reportsListening) return;
  reportsListening = true;
  listen<{ id: string; report: FolderTransferReport }>('transfer-report', (event) => {
    const { id, report } = event.payload;
    useTransferStore.setState((s) => {
      // Keep the 100 most recent reports.
      const keys = Object.keys(s.reports);
      const reports = { ...s.reports, [id]: report };
      if (keys.length >= 100) delete reports[keys[0]];
      return { reports };
    });
  }).catch(() => {
    reportsListening = false;
  });
}
