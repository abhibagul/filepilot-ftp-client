import { useTransferStore } from '../stores/transferStore';
import type { TransferProgress } from '../types/transfer';

/**
 * Transfer progress on the app's taskbar button (Windows), dock icon (macOS)
 * or launcher (Linux, where the desktop supports it), as installers show it:
 * one bar for everything running, filling up as the batch goes.
 */

export type BarStatus = 'none' | 'normal' | 'indeterminate' | 'paused' | 'error';
export interface Bar {
  status: BarStatus;
  /** 0 to 100, whole numbers. */
  progress: number;
}

/** What has finished since the transfers started: their bytes stay in the bar. */
export interface Batch {
  doneBytes: number;
  failed: boolean;
}

export const emptyBatch = (): Batch => ({ doneBytes: 0, failed: false });

const running = (t: TransferProgress) => t.status === 'queued' || t.status === 'inprogress' || t.status === 'paused';

/** The bar for the transfers still going, plus what the batch already finished. */
export function barFor(active: TransferProgress[], batch: Batch): Bar {
  const live = active.filter(running);
  if (live.length === 0) return batch.failed ? { status: 'error', progress: 100 } : { status: 'none', progress: 0 };
  let total = batch.doneBytes;
  let done = batch.doneBytes;
  let unknown = false;
  for (const t of live) {
    if (t.total_bytes && t.total_bytes > 0) {
      total += t.total_bytes;
      done += Math.min(t.transferred_bytes, t.total_bytes);
    } else {
      unknown = true;
    }
  }
  // Nothing has a size yet (a folder still being listed): the moving bar.
  if (total === 0 || (unknown && total === batch.doneBytes)) return { status: 'indeterminate', progress: 0 };
  // Never shown full while something still runs.
  const progress = Math.min(99, Math.max(1, Math.floor((done / total) * 100)));
  if (live.every((t) => t.status === 'paused')) return { status: 'paused', progress };
  return { status: batch.failed ? 'error' : 'normal', progress };
}

/** Starts showing transfers on the taskbar button; returns the stop. */
export function installTaskbarProgress(): () => void {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return () => {};
  let batch = emptyBatch();
  let shown = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSent = 0;

  const send = async (bar: Bar) => {
    const key = `${bar.status}:${bar.progress}`;
    if (key === shown) return;
    shown = key;
    try {
      const { getCurrentWindow, ProgressBarStatus } = await import('@tauri-apps/api/window');
      const status = {
        none: ProgressBarStatus.None,
        normal: ProgressBarStatus.Normal,
        indeterminate: ProgressBarStatus.Indeterminate,
        paused: ProgressBarStatus.Paused,
        error: ProgressBarStatus.Error,
      }[bar.status];
      await getCurrentWindow().setProgressBar(bar.status === 'none' ? { status } : { status, progress: bar.progress });
    } catch {
      // Not offered on this system: the app works the same without it.
    }
  };

  const update = () => {
    timer = null;
    lastSent = Date.now();
    void send(barFor([...useTransferStore.getState().transfers.values()], batch));
  };
  // Progress events come many times a second: a few updates a second are enough.
  const soon = () => {
    if (timer) return;
    timer = setTimeout(update, Math.max(0, 250 - (Date.now() - lastSent)));
  };

  const unsubscribe = useTransferStore.subscribe((state, prev) => {
    if (state.transfers === prev.transfers) return;
    // What left the list since: finished ones keep their bytes in the bar.
    for (const [id, before] of prev.transfers) {
      if (state.transfers.has(id) || !running(before)) continue;
      const end = state.history.find((h) => h.id === id);
      if (end?.status === 'completed') batch.doneBytes += end.total_bytes ?? end.transferred_bytes;
      else if (end?.status === 'failed') batch.failed = true;
      // Cancelled or removed: no longer part of the batch.
    }
    const anyRunning = [...state.transfers.values()].some(running);
    if (!anyRunning) {
      // The batch is over. A failure stays red until the window is looked at.
      const failed = batch.failed;
      batch = emptyBatch();
      if (timer) clearTimeout(timer);
      timer = null;
      void send(failed && !document.hasFocus() ? { status: 'error', progress: 100 } : { status: 'none', progress: 0 });
      return;
    }
    soon();
  });

  // Seen: the red bar of a failed batch goes away.
  const seen = () => {
    if (shown.startsWith('error') && ![...useTransferStore.getState().transfers.values()].some(running)) void send({ status: 'none', progress: 0 });
  };
  window.addEventListener('focus', seen);

  return () => {
    unsubscribe();
    window.removeEventListener('focus', seen);
    if (timer) clearTimeout(timer);
    void send({ status: 'none', progress: 0 });
  };
}
