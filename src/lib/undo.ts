/**
 * Undo for file changes (Settings → Safety → "Ctrl+Z undoes the last file
 * change"): renames (one or a batch) and deletes that went to a bin. Ctrl+Z
 * undoes the newest; each undo is checked when it runs (a renamed file must
 * still be where the rename put it), so it never overwrites anything.
 */
import { create } from 'zustand';
import * as api from './tauri-api';
import type { BinItem } from './tauri-api';
import { useSafetyStore } from './safety';
import { useToastStore } from '../stores/toastStore';
import { useFileSystemStore } from '../stores/fileSystemStore';

export interface UndoEntry {
  id: string;
  /** What it undoes, in words: "rename “a.txt” to “b.txt”". */
  label: string;
  connectionId: string;
  run: () => Promise<void>;
}

const MAX = 20;

interface UndoState {
  stack: UndoEntry[];
  push: (entry: Omit<UndoEntry, 'id'>) => string | null;
  /** Undo `id`, or the newest. */
  undo: (id?: string) => Promise<boolean>;
}

const baseName = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() || p;

/** Show the change where it happened. */
export function refreshConnection(connectionId: string): void {
  const fs = useFileSystemStore.getState();
  const front = fs.tabs.find((t) => t.id === fs.activeTabId);
  if (front?.connectionId === connectionId) void fs.refreshRemote(connectionId).catch(() => {});
  if (connectionId === 'local' ? !fs.leftConnectionId : fs.leftConnectionId === connectionId) void fs.refreshLocal().catch(() => {});
}

export const useUndoStore = create<UndoState>((set, get) => ({
  stack: [],

  push: (entry) => {
    if (!useSafetyStore.getState().undo) return null;
    const id = Math.random().toString(36).slice(2, 10);
    set((s) => ({ stack: [...s.stack, { ...entry, id }].slice(-MAX) }));
    return id;
  },

  undo: async (id) => {
    const stack = get().stack;
    const entry = id ? stack.find((e) => e.id === id) : stack[stack.length - 1];
    const toast = useToastStore.getState();
    if (!entry) {
      if (!id) toast.addToast('Nothing to undo.', 'info', 2000);
      return false;
    }
    set((s) => ({ stack: s.stack.filter((e) => e.id !== entry.id) }));
    try {
      await entry.run();
      toast.addToast(`Undone: ${entry.label}`, 'success', 3000);
      return true;
    } catch (e) {
      toast.addToast(`Could not undo ${entry.label}: ${e instanceof Error ? e.message : e}`, 'error', 8000);
      return false;
    } finally {
      refreshConnection(entry.connectionId);
    }
  },
}));

/** Renames done (from → to), undone newest first, each only if nothing took its old name. */
export function recordRenames(connectionId: string, pairs: { from: string; to: string }[]): string | null {
  if (pairs.length === 0) return null;
  const label = pairs.length === 1 ? `rename “${baseName(pairs[0].from)}” to “${baseName(pairs[0].to)}”` : `rename of ${pairs.length} items`;
  return useUndoStore.getState().push({
    label,
    connectionId,
    run: async () => {
      const failed: string[] = [];
      for (const p of [...pairs].reverse()) {
        // Never overwrite: some servers (and this computer) would replace a file now named so.
        const taken = await api.getFileMetadata(connectionId, p.from).then(
          () => true,
          () => false,
        );
        if (taken) {
          failed.push(`“${baseName(p.from)}” exists again, so “${baseName(p.to)}” keeps its name`);
          continue;
        }
        try {
          await api.renameEntry(connectionId, p.to, p.from);
        } catch (e) {
          failed.push(`${baseName(p.to)}: ${e}`);
        }
      }
      if (failed.length) throw new Error(failed.join('; '));
    },
  });
}

/** Deletes that went to the server's bin: undone by putting them back. */
export function recordBinned(connectionId: string, items: BinItem[]): string | null {
  if (items.length === 0) return null;
  const label = items.length === 1 ? `delete of “${items[0].name}”` : `delete of ${items.length} items`;
  return useUndoStore.getState().push({
    label,
    connectionId,
    run: async () => {
      const out = await api.binRestore(connectionId, items.map((i) => i.id));
      const bad = out.filter((o) => o.error);
      if (bad.length) throw new Error(bad.map((b) => b.error).join('; '));
    },
  });
}

/** Ctrl+Z (Cmd+Z) outside text fields and editors undoes the newest file change. */
export function installUndoKey(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
    const el = e.target as HTMLElement | null;
    if (el && typeof el.closest === 'function' && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.closest('.monaco-editor, .xterm, [role="dialog"]'))) return;
    if (!useSafetyStore.getState().undo) return;
    e.preventDefault();
    void useUndoStore.getState().undo();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
