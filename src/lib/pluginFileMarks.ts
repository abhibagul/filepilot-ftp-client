/**
 * Marks plugins put on files in the file list (registerDecorations, needs "files:read"; FilePilot 0.9.1).
 * When a pane shows a folder, each plugin that marks files is asked once about it (its first 2,000 entries,
 * names only), and its marks are kept for that pane until the folder or its files change. A plugin that does
 * not answer within 3 seconds marks nothing there.
 */
import { create } from 'zustand';
import { useFileSystemStore } from '../stores/fileSystemStore';
import { useConnectionStore } from '../stores/connectionStore';
import { usePluginStore, pluginDecorations } from '../stores/pluginStore';
import type { RemoteEntry } from '../types/file';

export interface FileMark {
  pluginId: string;
  badge: string;
  tone?: 'ok' | 'warn' | 'error' | 'info';
  tip?: string;
}

type Pane = 'local' | 'remote';
interface MarksState {
  /** By pane, then by file name. */
  marks: Record<Pane, Record<string, FileMark[]>>;
}
export const useFileMarks = create<MarksState>(() => ({ marks: { local: {}, remote: {} } }));

const TONES = ['ok', 'warn', 'error', 'info'];

/** A plugin's answer, cleaned: marks for files that are in the folder, short words. */
export function cleanMarks(pluginId: string, raw: unknown, names: Set<string>): Record<string, FileMark[]> {
  const out: Record<string, FileMark[]> = {};
  for (const r of (Array.isArray(raw) ? raw : []).slice(0, 2000)) {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const name = String(o.name ?? '');
    const badge = String(o.badge ?? '').slice(0, 14);
    if (!names.has(name) || !badge) continue;
    (out[name] ??= []).push({ pluginId, badge, tone: TONES.includes(String(o.tone)) ? (o.tone as FileMark['tone']) : undefined, tip: o.tip ? String(o.tip).slice(0, 200) : undefined });
  }
  return out;
}

const withTimeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error('slow')), ms))]);

/** Asks the plugins that mark files about what a pane shows now. */
async function markPane(pane: Pane) {
  const decorators = usePluginStore.getState().decorators;
  const fs = useFileSystemStore.getState();
  const entries: RemoteEntry[] = (pane === 'local' ? fs.localEntries : fs.remoteEntries).filter((e) => e.path !== 'PARENT_DIR');
  const path = pane === 'local' ? fs.localPath : fs.remotePath;
  if (!decorators.length || !entries.length) {
    useFileMarks.setState((s) => ({ marks: { ...s.marks, [pane]: {} } }));
    return;
  }
  const connectionId = pane === 'local' ? (fs.leftConnectionId ?? null) : (useConnectionStore.getState().activeConnection?.connection_id ?? null);
  const cs = useConnectionStore.getState();
  const profile = connectionId ? cs.profiles.find((p) => p.id === cs.sessions[connectionId]?.profileId) : undefined;
  const folder = {
    connection: connectionId ? { id: profile?.id ?? null, name: profile?.name ?? 'A connection' } : null,
    path,
    files: entries.slice(0, 2000).map((e) => ({ name: e.name, isDir: e.entry_type === 'directory', size: e.size ?? 0 })),
  };
  const names = new Set(folder.files.map((f) => f.name));
  const all: Record<string, FileMark[]> = {};
  await Promise.all(
    decorators.map(async (id) => {
      try {
        const marks = cleanMarks(id, await withTimeout(pluginDecorations(id, folder), 3000), names);
        for (const [n, m] of Object.entries(marks)) (all[n] ??= []).push(...m);
      } catch {
        // A plugin that fails or is slow marks nothing here.
      }
    }),
  );
  // Still the same folder: its marks.
  const now = useFileSystemStore.getState();
  if ((pane === 'local' ? now.localPath : now.remotePath) === path) useFileMarks.setState((s) => ({ marks: { ...s.marks, [pane]: all } }));
}

let started = false;
/** Watches the panes and the plugins that mark files (once, from the app shell). */
export function startFileMarks() {
  if (started) return;
  started = true;
  const timers: Record<Pane, ReturnType<typeof setTimeout> | null> = { local: null, remote: null };
  const later = (pane: Pane) => {
    if (timers[pane]) clearTimeout(timers[pane]!);
    timers[pane] = setTimeout(() => void markPane(pane), 200);
  };
  useFileSystemStore.subscribe((s, prev) => {
    if (s.localEntries !== prev.localEntries || s.localPath !== prev.localPath) later('local');
    if (s.remoteEntries !== prev.remoteEntries || s.remotePath !== prev.remotePath) later('remote');
  });
  usePluginStore.subscribe((s, prev) => {
    if (s.decorators !== prev.decorators) {
      later('local');
      later('remote');
    }
  });
}
