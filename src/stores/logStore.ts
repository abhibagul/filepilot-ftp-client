import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';

export interface LogEntry {
  timestamp: string;
  level: 'status' | 'command' | 'response' | 'error';
  message: string;
}

interface LogState {
  logs: LogEntry[];
  addLog: (entry: LogEntry) => void;
  clearLogs: () => void;
}

export const useLogStore = create<LogState>((set) => ({
  logs: [],
  addLog: (entry) => set((state) => ({ logs: [...state.logs.slice(-499), entry] })), // Cap at 500 logs for performance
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
  listen<LogEntry>('log-message', (event) => {
    useLogStore.getState().addLog(event.payload);
  }).catch(() => {
    listening = false; // not running inside Tauri
  });
}
