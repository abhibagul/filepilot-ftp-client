import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';

export interface LogEntry {
  timestamp: string;
  level: 'status' | 'command' | 'response' | 'error';
  message: string;
  /** Set when added: a stable key for the log's rows. */
  seq?: number;
}

let nextSeq = 1;
const numbered = (e: LogEntry): LogEntry => ({ ...e, seq: nextSeq++ });

interface LogState {
  logs: LogEntry[];
  addLog: (entry: LogEntry) => void;
  /** Several at once: one change (one redraw) for the lot. */
  addLogs: (entries: LogEntry[]) => void;
  clearLogs: () => void;
}

/** The newest messages kept. */
const MAX_LOGS = 500;

export const useLogStore = create<LogState>((set) => ({
  logs: [],
  addLog: (entry) => set((state) => ({ logs: [...state.logs.slice(-(MAX_LOGS - 1)), numbered(entry)] })),
  addLogs: (entries) => set((state) => ({ logs: [...state.logs, ...entries.map(numbered)].slice(-MAX_LOGS) })),
  clearLogs: () => set({ logs: [] }),
}));

let listening = false;

/**
 * Collect backend log messages for the whole app lifetime. Called once at
 * startup: subscribing from the log panel lost messages while the panel was
 * hidden, and a panel unmounted before its subscription finished leaked it,
 * so every message then appeared several times.
 */
export function startLogListener(): void {
  if (listening) return;
  listening = true;
  // A folder transfer sends a message per file: added in batches (up to ten
  // times a second), not one redraw of the whole log each.
  let pending: LogEntry[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  listen<LogEntry>('log-message', (event) => {
    pending.push(event.payload);
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const batch = pending;
      pending = [];
      useLogStore.getState().addLogs(batch);
    }, 100);
  }).catch(() => {
    listening = false; // not running inside Tauri
  });
}
